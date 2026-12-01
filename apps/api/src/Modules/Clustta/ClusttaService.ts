import {
    ReviewDecision,
    shotTypeToDepartment,
    type ClusttaConnectResponseDto,
    type ClusttaPermissionOverrideDto,
    type ClusttaPermissionsViewDto,
    type ClusttaRosterCandidateDto,
    type ClusttaRosterCategory,
    type ClusttaRosterMemberDto,
    type ClusttaRosterResponseDto
} from "@platform/contracts";
import { and, asc, eq, ilike, inArray, isNotNull, or } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { ForbiddenError, NotFoundError } from "../../Common/Errors/ApplicationError.js";
import type { Actor, AuthenticatedUser } from "../../Common/Security/Principal.js";
import { hasAtLeast, isGrantable, isHigherThan, rankOf, Role } from "../../Domain/Roles.js";
import { ShotStatus } from "../../Domain/Enums.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import {
    clusttaPermissions,
    departments,
    shots,
    submissions,
    users,
    type ClusttaPermissionRecord,
    type UserRecord
} from "../../Infrastructure/Database/Schema.js";
import { NotificationType, type NotificationInput } from "../../Infrastructure/Notifications/Notification.js";
import type { TokenService } from "../Auth/TokenService.js";
import { avatarUrlOf } from "../Users/UserPresenter.js";
import type { ClusttaBridge, ClusttaCheckpointResult } from "./ClusttaBridgeClient.js";
import { resolveEffectiveClusttaPermissions, toBridgeRoleCapabilities } from "./ClusttaPolicy.js";

function mapShotStatusToClustta(status: ShotStatus): string {
    switch (status) {
        case ShotStatus.Claimed:
            return "wip";
        case ShotStatus.Submitted:
            return "wfa";
        case ShotStatus.Approved:
            return "done";
        default:
            return "todo";
    }
}

function buildUserPayloadFields(user: Pick<UserRecord, "id" | "discordUsername">): {
    username: string;
    first_name: string;
    last_name: string;
    email: string;
} {
    const clean = user.discordUsername.replace(/[^a-zA-Z0-9._-]/gu, "_").replace(/^_+|_+$/gu, "");
    const username = clean.length >= 2 ? clean : `user_${user.id.slice(0, 8)}`;
    return {
        username,
        first_name: user.discordUsername || username,
        last_name: "-",
        // desktop client validates an email format before submitting studio login
        email: `${username}@users.projectstairway.net`
    };
}

const rosterCandidateRoles: readonly Role[] = [Role.Member, Role.Voter];
const rosterEligibleRoles: readonly Role[] = [Role.SuperAdmin, Role.Admin, Role.Supervisor, Role.SeniorContributor, Role.Contributor];
const orderedGrantableRoles: readonly Role[] = [
    Role.Admin,
    Role.Supervisor,
    Role.SeniorContributor,
    Role.Contributor,
    Role.Voter,
    Role.Member
];

function classifyRosterCategory(role: Role, hasOverride: boolean): ClusttaRosterCategory {
    if (hasOverride) {
        return "custom_overrides";
    }
    switch (role) {
        case Role.SuperAdmin:
        case Role.Admin:
            return "leadership";
        case Role.Supervisor:
            return "supervisors";
        case Role.SeniorContributor:
            return "senior_contributors";
        default:
            return "contributors";
    }
}

export class ClusttaService {
    private bootstrapped = false;
    private bootstrapPromise: Promise<void> | null = null;

    public constructor(
        private readonly database: Database,
        private readonly bridge: ClusttaBridge,
        private readonly logger: FastifyBaseLogger,
        private readonly tokens?: TokenService
    ) {}

    public isBridgeEnabled(): boolean {
        return this.bridge.isEnabled();
    }

    public async getPermissionsView(targetUserId: string): Promise<ClusttaPermissionsViewDto> {
        const { user, override } = await this.loadUserAndOverride(targetUserId);
        const { defaults, overrides, effective } = resolveEffectiveClusttaPermissions(user, override);
        return {
            userId: user.id,
            defaults,
            overrides,
            effective,
            updatedAt: override !== null ? override.updatedAt.toISOString() : null
        };
    }

    public async updatePermissions(
        actor: Actor,
        targetUserId: string,
        input: ClusttaPermissionOverrideDto
    ): Promise<ClusttaPermissionsViewDto> {
        const saved = await this.database.transaction(async (transaction) => {
            await this.assertCanEditOverrides(transaction, actor, targetUserId);
            const [row] = await transaction
                .insert(clusttaPermissions)
                .values({
                    userId: targetUserId,
                    enabled: input.enabled,
                    allDepartments: input.allDepartments,
                    departments: input.departments === null ? null : [...new Set(input.departments)],
                    browseDepartment: input.browseDepartment,
                    softLockExempt: input.softLockExempt,
                    capabilities: input.capabilities,
                    updatedBy: actor.userId
                })
                .onConflictDoUpdate({
                    target: clusttaPermissions.userId,
                    set: {
                        enabled: input.enabled,
                        allDepartments: input.allDepartments,
                        departments: input.departments === null ? null : [...new Set(input.departments)],
                        browseDepartment: input.browseDepartment,
                        softLockExempt: input.softLockExempt,
                        capabilities: input.capabilities,
                        updatedBy: actor.userId,
                        updatedAt: new Date()
                    }
                })
                .returning();
            return row;
        });

        await this.syncUserSafe(targetUserId);
        const user = await this.requireUserRecord(targetUserId);
        const { defaults, overrides, effective } = resolveEffectiveClusttaPermissions(user, saved ?? null);
        return {
            userId: user.id,
            defaults,
            overrides,
            effective,
            updatedAt: saved !== undefined ? saved.updatedAt.toISOString() : null
        };
    }

    public async resetPermissions(actor: Actor, targetUserId: string): Promise<ClusttaPermissionsViewDto> {
        await this.database.transaction(async (transaction) => {
            await this.assertCanEditOverrides(transaction, actor, targetUserId);
            await transaction.delete(clusttaPermissions).where(eq(clusttaPermissions.userId, targetUserId));
        });

        await this.syncUserSafe(targetUserId);
        return this.getPermissionsView(targetUserId);
    }

    public async issueConnectKey(
        user: AuthenticatedUser,
        options?: { readonly includeDesktopToken?: boolean }
    ): Promise<ClusttaConnectResponseDto> {
        if (user.isBlacklisted) {
            throw new ForbiddenError("Your account cannot connect to Clustta.");
        }
        const { user: record, override } = await this.loadUserAndOverride(user.id);
        const { effective } = resolveEffectiveClusttaPermissions(record, override);
        if (!effective.enabled) {
            throw new ForbiddenError("Clustta studio access requires Contributor standing or an admin override.");
        }

        await this.ensureProjectBootstrapped();
        await this.syncUserByRecord(record, override);
        const keyResult = await this.bridge.createConnectKey(record.id);
        const identity = buildUserPayloadFields(record);
        const stairwayToken =
            options?.includeDesktopToken === true && this.tokens !== undefined ? (await this.tokens.issue(record.id)).token : undefined;

        return {
            studioUrl: this.bridge.publicUrl ?? keyResult.studio_url,
            projectName: this.bridge.projectName,
            username: keyResult.username,
            email: keyResult.email ?? identity.email,
            connectKey: keyResult.connect_key,
            ...(stairwayToken === undefined ? {} : { stairwayToken }),
            expiresAt: new Date(keyResult.expires_at * 1000).toISOString(),
            effective
        };
    }

    public async getRoster(actor: AuthenticatedUser, search?: string): Promise<ClusttaRosterResponseDto> {
        if (actor.isBlacklisted) {
            throw new ForbiddenError("Your account cannot view the Clustta studio roster.");
        }
        const { user: actorRecord, override: actorOverride } = await this.loadUserAndOverride(actor.id);
        const actorEffective = resolveEffectiveClusttaPermissions(actorRecord, actorOverride).effective;
        if (!actorEffective.enabled && !hasAtLeast(actorRecord.role, Role.Supervisor)) {
            throw new ForbiddenError("Clustta studio access requires Contributor standing or an admin override.");
        }

        const rows = await this.database
            .select({ user: users, override: clusttaPermissions })
            .from(users)
            .leftJoin(clusttaPermissions, eq(clusttaPermissions.userId, users.id))
            .where(and(eq(users.isBlacklisted, false), or(inArray(users.role, rosterEligibleRoles), isNotNull(clusttaPermissions.userId))))
            .orderBy(asc(users.discordUsername));

        const members: ClusttaRosterMemberDto[] = [];
        for (const row of rows) {
            const { defaults, overrides, effective } = resolveEffectiveClusttaPermissions(row.user, row.override);
            if (!effective.enabled && overrides === null) {
                continue;
            }
            const identity = buildUserPayloadFields(row.user);
            const hasOverride = overrides !== null;
            const canManageTarget = actorRecord.id !== row.user.id && isHigherThan(actorRecord.role, row.user.role);
            members.push({
                id: row.user.id,
                discordId: row.user.discordId,
                username: row.user.discordUsername,
                clusttaUsername: identity.username,
                avatarUrl: avatarUrlOf(row.user.discordId, row.user.discordAvatar),
                role: row.user.role,
                specialties: row.user.specialties,
                category: classifyRosterCategory(row.user.role, hasOverride),
                hasOverride,
                defaults,
                overrides,
                effective,
                canEditRole: hasAtLeast(actorRecord.role, Role.Supervisor) && canManageTarget,
                canEditOverrides: hasAtLeast(actorRecord.role, Role.Admin) && canManageTarget
            });
        }

        members.sort((a, b) => rankOf(b.role) - rankOf(a.role) || a.username.localeCompare(b.username));

        const candidates: ClusttaRosterCandidateDto[] = [];
        const trimmedSearch = search?.trim().replace(/^@/u, "") ?? "";
        if (trimmedSearch.length > 0 && hasAtLeast(actorRecord.role, Role.Supervisor)) {
            const matchedRows = await this.database
                .select({ user: users, override: clusttaPermissions })
                .from(users)
                .leftJoin(clusttaPermissions, eq(clusttaPermissions.userId, users.id))
                .where(
                    and(
                        eq(users.isBlacklisted, false),
                        inArray(users.role, rosterCandidateRoles),
                        or(ilike(users.discordUsername, `%${trimmedSearch}%`), ilike(users.discordId, `%${trimmedSearch}%`))
                    )
                )
                .orderBy(asc(users.discordUsername))
                .limit(25);

            for (const row of matchedRows) {
                if (row.override !== null) {
                    continue;
                }
                const canManageTarget = actorRecord.id !== row.user.id && isHigherThan(actorRecord.role, row.user.role);
                candidates.push({
                    id: row.user.id,
                    discordId: row.user.discordId,
                    username: row.user.discordUsername,
                    avatarUrl: avatarUrlOf(row.user.discordId, row.user.discordAvatar),
                    role: row.user.role,
                    specialties: row.user.specialties,
                    canEditRole: canManageTarget,
                    canEditOverrides: hasAtLeast(actorRecord.role, Role.Admin) && canManageTarget
                });
            }
        }

        const grantableRoles = orderedGrantableRoles.filter(
            (role) => isGrantable(role) && (hasAtLeast(actorRecord.role, Role.Admin) || isHigherThan(actorRecord.role, role))
        );

        return {
            actorId: actorRecord.id,
            actorRole: actorRecord.role,
            canManageRoles: hasAtLeast(actorRecord.role, Role.Supervisor),
            canEditOverrides: hasAtLeast(actorRecord.role, Role.Admin),
            grantableRoles,
            members,
            candidates
        };
    }

    public async verifyShotCheckpointForSubmit(shotId: string): Promise<ClusttaCheckpointResult | null> {
        if (!this.bridge.isEnabled()) {
            return null;
        }
        await this.ensureProjectBootstrapped();
        await this.syncShotById(shotId);
        return this.bridge.getLatestShotCheckpoint(shotId);
    }

    public async syncUserById(userId: string): Promise<void> {
        if (!this.bridge.isEnabled()) {
            return;
        }
        const { user, override } = await this.loadUserAndOverride(userId);
        await this.syncUserByRecord(user, override);
    }

    public async syncUserByDiscordId(discordId: string): Promise<void> {
        if (!this.bridge.isEnabled()) {
            return;
        }
        const [user] = await this.database.select().from(users).where(eq(users.discordId, discordId)).limit(1);
        if (user === undefined) {
            return;
        }
        const [override] = await this.database.select().from(clusttaPermissions).where(eq(clusttaPermissions.userId, user.id)).limit(1);
        await this.syncUserByRecord(user, override ?? null);
    }

    public async syncShotById(shotId: string): Promise<void> {
        if (!this.bridge.isEnabled()) {
            return;
        }
        await this.ensureProjectBootstrapped();
        const [row] = await this.database
            .select({ shot: shots, departmentSlug: departments.slug })
            .from(shots)
            .leftJoin(departments, eq(departments.id, shots.departmentId))
            .where(eq(shots.id, shotId))
            .limit(1);
        if (row === undefined) {
            return;
        }
        const shot = row.shot;
        if (shot.claimedBy !== null) {
            await this.syncUserSafe(shot.claimedBy);
        }
        const departmentSlug = row.departmentSlug ?? shotTypeToDepartment[shot.shotType];
        await this.bridge.syncShot({
            shot_id: shot.id,
            shot_code: shot.shotCode,
            scene_number: shot.sceneNumber,
            shot_type: shot.shotType,
            department_slug: departmentSlug,
            description: shot.description ?? "",
            assignee_id: shot.claimedBy ?? "",
            assigner_id: "",
            status_name: mapShotStatusToClustta(shot.status)
        });
    }

    public handleNotification(notification: NotificationInput): void {
        if (!this.bridge.isEnabled()) {
            return;
        }
        const run = async (): Promise<void> => {
            switch (notification.type) {
                case NotificationType.UserRoleChanged:
                case NotificationType.ContributorPromoted:
                case NotificationType.UserBlacklisted:
                case NotificationType.UserReinstated:
                    if (notification.user.discordId !== null) {
                        await this.syncUserByDiscordId(notification.user.discordId);
                    }
                    break;
                case NotificationType.ShotCreated:
                case NotificationType.ShotUpdated:
                case NotificationType.ShotClaimed:
                case NotificationType.ShotReleased:
                case NotificationType.ShotExpired:
                    await this.syncShotById(notification.shot.id);
                    break;
                case NotificationType.SubmissionReviewed: {
                    const [sub] = await this.database
                        .select({ checkpointId: submissions.clusttaCheckpointId })
                        .from(submissions)
                        .where(eq(submissions.id, notification.submissionId))
                        .limit(1);
                    const action = notification.decision === ReviewDecision.Approved ? "approve" : "retake";
                    await this.bridge.sendShotQa(notification.shot.id, action, sub?.checkpointId ?? null);
                    break;
                }
                default:
                    break;
            }
        };

        void run().catch((error: unknown) => {
            this.logger.warn({ err: error, notificationType: notification.type }, "clustta background sync failed");
        });
    }

    private async ensureProjectBootstrapped(): Promise<void> {
        if (this.bootstrapped || !this.bridge.isEnabled()) {
            return;
        }
        if (this.bootstrapPromise !== null) {
            return this.bootstrapPromise;
        }
        this.bootstrapPromise = (async () => {
            // seed an admin user before bootstrap in case the studio DB starts empty
            const [admin] = await this.database
                .select()
                .from(users)
                .where(inArray(users.role, [Role.SuperAdmin, Role.Admin]))
                .limit(1);
            if (admin !== undefined) {
                await this.syncUserByRecord(admin, null, false);
                await this.bridge.bootstrapProject(admin.id);
            } else {
                await this.bridge.bootstrapProject();
            }
            this.bootstrapped = true;
        })().finally(() => {
            this.bootstrapPromise = null;
        });
        return this.bootstrapPromise;
    }

    private async syncUserByRecord(user: UserRecord, override: ClusttaPermissionRecord | null, includeProject = true): Promise<void> {
        const { effective } = resolveEffectiveClusttaPermissions(user, override);
        const identity = buildUserPayloadFields(user);
        await this.bridge.syncUser({
            user_id: user.id,
            ...identity,
            active: effective.enabled,
            is_deleted: user.isBlacklisted,
            studio_role: effective.studioRole,
            project_name: includeProject ? this.bridge.projectName : "",
            all_departments: effective.allDepartments,
            departments: effective.departments,
            browse_department: effective.browseDepartment,
            soft_lock_exempt: effective.softLockExempt,
            role_capabilities: toBridgeRoleCapabilities(effective)
        });
    }

    private async syncUserSafe(userId: string): Promise<void> {
        if (!this.bridge.isEnabled()) {
            return;
        }
        try {
            await this.ensureProjectBootstrapped();
            await this.syncUserById(userId);
        } catch (error: unknown) {
            this.logger.warn({ err: error, userId }, "failed to push user policy to clustta studio");
        }
    }

    private async requireUserRecord(userId: string): Promise<UserRecord> {
        const [user] = await this.database.select().from(users).where(eq(users.id, userId)).limit(1);
        if (user === undefined) {
            throw new NotFoundError("User");
        }
        return user;
    }

    private async loadUserAndOverride(userId: string): Promise<{ user: UserRecord; override: ClusttaPermissionRecord | null }> {
        const [row] = await this.database
            .select({ user: users, override: clusttaPermissions })
            .from(users)
            .leftJoin(clusttaPermissions, eq(clusttaPermissions.userId, users.id))
            .where(eq(users.id, userId))
            .limit(1);
        if (row === undefined) {
            throw new NotFoundError("User");
        }
        return { user: row.user, override: row.override };
    }

    private async assertCanEditOverrides(
        transaction: Parameters<Parameters<Database["transaction"]>[0]>[0],
        actor: Actor,
        targetUserId: string
    ): Promise<void> {
        const [target] = await transaction.select().from(users).where(eq(users.id, targetUserId)).limit(1);
        if (target === undefined) {
            throw new NotFoundError("User");
        }
        if (actor.userId !== null) {
            if (actor.userId === target.id) {
                throw new ForbiddenError("You cannot change your own Clustta permission overrides.");
            }
            const [actorRecord] = await transaction.select().from(users).where(eq(users.id, actor.userId)).limit(1);
            if (actorRecord === undefined || actorRecord.isBlacklisted) {
                throw new ForbiddenError("Your account cannot perform this action.");
            }
            if (!hasAtLeast(actorRecord.role, Role.Admin)) {
                throw new ForbiddenError("Only admins can modify Clustta permission overrides.");
            }
            if (!isHigherThan(actorRecord.role, target.role)) {
                throw new ForbiddenError("You can only modify Clustta overrides for users ranked below you.");
            }
        }
    }
}
