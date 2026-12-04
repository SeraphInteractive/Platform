import { type DepartmentSlug, ShotType, shotTypeRequiredSpecialties, shotTypeToDepartment, specialtyLabel } from "@platform/contracts";
import { and, asc, count, desc, eq, inArray, lt, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { StorageConfiguration } from "../../Configuration/ApplicationConfiguration.js";
import {
    ApplicationError,
    ConflictError,
    ErrorCode,
    ForbiddenError,
    NotFoundError,
    ServiceUnavailableError,
    UnprocessableError
} from "../../Common/Errors/ApplicationError.js";
import { createPage, offsetOf, type Page, type PaginationQuery } from "../../Common/Http/Schemas.js";
import type { AuthenticatedUser } from "../../Common/Security/Principal.js";
import { sha256Hex } from "../../Common/Security/Secrets.js";
import { DeliverableKind, type DifficultyTier, ShotStatus } from "../../Domain/Enums.js";
import { hasAtLeast, rankOf, Role } from "../../Domain/Roles.js";
import type { KeyValueStore } from "../../Infrastructure/Cache/KeyValueStore.js";
import { isUniqueViolation, type Database, type Transaction } from "../../Infrastructure/Database/Database.js";
import {
    deletedStorageObjects,
    departments,
    shots,
    submissions,
    users,
    votingRounds,
    workspaceEntries,
    type DepartmentRecord,
    type ShotRecord,
    type SubmissionRecord,
    type UserRecord
} from "../../Infrastructure/Database/Schema.js";
import { NotificationType, personOfUser, shotReferenceOf, type Notifier } from "../../Infrastructure/Notifications/Notification.js";
import { StorageBucket, type ObjectStorage, type PresignedUpload } from "../../Infrastructure/Storage/ObjectStorage.js";
import {
    assertDeliverable,
    createDeliverableKey,
    deliverableContentTypes,
    deliverablePrefix,
    sanitizeFileName,
    seniorPriorityTiers,
    tierDaysOf
} from "./DeliverablePolicy.js";
import { findUnsupportedVideoCodec } from "../Uploads/MagicBytes.js";
import { inspectMediaAiSignatures } from "../Uploads/AiMetadataDetector.js";
import type { WorkspaceService } from "../Workspace/WorkspaceService.js";

type UserSummaryRecord = Pick<UserRecord, "id" | "discordId" | "discordUsername" | "discordAvatar">;

export interface ShotListQuery extends PaginationQuery {
    readonly sceneNumber?: number;
    readonly difficultyTier?: DifficultyTier;
    readonly status?: ShotStatus;
    readonly shotType?: ShotType;
    readonly departmentId?: string;
}

export interface ShotListItem {
    readonly shot: ShotRecord;
    readonly claimer: UserSummaryRecord | null;
    readonly creator?: UserSummaryRecord | null;
    readonly latestSubmission: Pick<SubmissionRecord, "version" | "status"> | null;
    readonly isSeniorLocked: boolean;
    readonly workspaceFileCount?: number;
}

export interface SubmissionView {
    readonly submission: SubmissionRecord;
    readonly contributor: UserSummaryRecord | null;
    readonly reviewer: UserSummaryRecord | null;
    readonly videoUrl: string | null;
    readonly blendUrl: string | null;
    readonly checkpointPath?: string | null;
    readonly vaultUrl?: string | null;
}

export interface ShotDetail extends ShotListItem {
    readonly submissions: readonly SubmissionView[];
}

export interface CreateShotInput {
    readonly roundId: string | null;
    readonly sceneNumber: number;
    readonly shotCode: string;
    readonly title: string;
    readonly description: string | null;
    readonly difficultyTier: DifficultyTier;
    readonly seniorPriorityHours: number;
    readonly shotType?: ShotType;
    readonly departmentId?: string | null;
    readonly imageKeys?: readonly string[];
}

export interface UpdateShotInput {
    readonly roundId?: string | null;
    readonly sceneNumber?: number;
    readonly shotCode?: string;
    readonly title?: string;
    readonly description?: string | null;
    readonly difficultyTier?: DifficultyTier;
    readonly shotType?: ShotType;
    readonly departmentId?: string | null;
    readonly imageKeys?: readonly string[];
}

export interface DeliverableUploadInput {
    readonly kind: DeliverableKind;
    readonly fileName: string;
    readonly contentType: string;
    readonly sizeBytes: number;
}

export interface SubmitWorkInput {
    readonly videoKey: string | null;
    readonly blendKey: string | null;
    readonly checkpointId?: string | null;
    readonly useSyncedCheckpoint?: boolean;
    readonly notes: string | null;
}

export interface ReclaimResult {
    readonly reclaimedCount: number;
    readonly shotCodes: readonly string[];
}

const userSummaryColumns = {
    id: users.id,
    discordId: users.discordId,
    discordUsername: users.discordUsername,
    discordAvatar: users.discordAvatar
};

const creators = alias(users, "creators");
const creatorSummaryColumns = {
    id: creators.id,
    discordId: creators.discordId,
    discordUsername: creators.discordUsername,
    discordAvatar: creators.discordAvatar
};

const revisionGraceDays = 3;
const deliverableOwnerTtlSeconds = 14 * 24 * 60 * 60;

function deliverableOwnerCacheKey(key: string): string {
    return `deliverable-owner:${sha256Hex(key)}`;
}

function parseDeliverableOwner(raw: string | null): { readonly shotId: string; readonly userId: string } | null {
    if (raw === null) {
        return null;
    }
    try {
        const parsed = JSON.parse(raw) as { shotId?: unknown; userId?: unknown };
        if (typeof parsed.shotId === "string" && typeof parsed.userId === "string") {
            return { shotId: parsed.shotId, userId: parsed.userId };
        }
    } catch {
        return null;
    }
    return null;
}

export class ShotsService {
    public constructor(
        private readonly database: Database,
        private readonly notifier: Notifier,
        private readonly storage: ObjectStorage,
        private readonly storageConfiguration: StorageConfiguration,
        private readonly workspaceService?: WorkspaceService,
        private readonly keyValueStore?: KeyValueStore
    ) {}

    public async list(query: ShotListQuery, viewer: AuthenticatedUser | null): Promise<Page<ShotListItem>> {
        const conditions: SQL[] = [];
        if (query.sceneNumber !== undefined) {
            conditions.push(eq(shots.sceneNumber, query.sceneNumber));
        }
        if (query.difficultyTier !== undefined) {
            conditions.push(eq(shots.difficultyTier, query.difficultyTier));
        }
        if (query.status !== undefined) {
            conditions.push(eq(shots.status, query.status));
        }
        if (query.shotType !== undefined) {
            conditions.push(eq(shots.shotType, query.shotType));
        }
        if (query.departmentId !== undefined) {
            conditions.push(eq(shots.departmentId, query.departmentId));
        }
        const filter = conditions.length === 0 ? undefined : and(...conditions);

        const [rows, totals] = await Promise.all([
            this.database
                .select({ shot: shots, claimer: userSummaryColumns, creator: creatorSummaryColumns })
                .from(shots)
                .leftJoin(users, eq(users.id, shots.claimedBy))
                .leftJoin(creators, eq(creators.id, shots.createdBy))
                .where(filter)
                .orderBy(asc(shots.sceneNumber), asc(shots.shotCode))
                .limit(query.perPage)
                .offset(offsetOf(query)),
            this.database.select({ total: count() }).from(shots).where(filter)
        ]);

        const shotIds = rows.map((row) => row.shot.id);
        const [latest, fileCounts] = await Promise.all([
            shotIds.length === 0
                ? Promise.resolve([])
                : this.database
                      .selectDistinctOn([submissions.shotId], {
                          shotId: submissions.shotId,
                          version: submissions.version,
                          status: submissions.status
                      })
                      .from(submissions)
                      .where(inArray(submissions.shotId, shotIds))
                      .orderBy(submissions.shotId, desc(submissions.version)),
            this.workspaceFileCounts(shotIds)
        ]);
        const latestByShot = new Map(latest.map((row) => [row.shotId, { version: row.version, status: row.status }]));
        const now = new Date();

        return createPage(
            rows.map((row) => ({
                shot: row.shot,
                claimer: row.claimer,
                creator: row.creator?.id === null ? null : row.creator,
                latestSubmission: latestByShot.get(row.shot.id) ?? null,
                isSeniorLocked: this.isSeniorLocked(row.shot, viewer, now),
                workspaceFileCount: fileCounts.get(row.shot.id) ?? 0
            })),
            totals[0]?.total ?? 0,
            query
        );
    }

    public async getDetail(shotId: string, viewer: AuthenticatedUser | null): Promise<ShotDetail> {
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(shotId);
        const [row] = await this.database
            .select({ shot: shots, claimer: userSummaryColumns, creator: creatorSummaryColumns })
            .from(shots)
            .leftJoin(users, eq(users.id, shots.claimedBy))
            .leftJoin(creators, eq(creators.id, shots.createdBy))
            .where(isUuid ? eq(shots.id, shotId) : eq(shots.shotCode, shotId))
            .limit(1);
        if (row === undefined) {
            throw new NotFoundError("Shot");
        }

        const reviewers = alias(users, "reviewers");
        const [submissionRows, fileCounts] = await Promise.all([
            this.database
                .select({
                    submission: submissions,
                    contributor: userSummaryColumns,
                    reviewer: {
                        id: reviewers.id,
                        discordId: reviewers.discordId,
                        discordUsername: reviewers.discordUsername,
                        discordAvatar: reviewers.discordAvatar
                    }
                })
                .from(submissions)
                .leftJoin(users, eq(users.id, submissions.contributorId))
                .leftJoin(reviewers, eq(reviewers.id, submissions.reviewedBy))
                .where(eq(submissions.shotId, row.shot.id))
                .orderBy(desc(submissions.version)),
            this.workspaceFileCounts([row.shot.id])
        ]);

        const isStaff = viewer !== null && hasAtLeast(viewer.role, Role.Supervisor);
        const views = await Promise.all(
            submissionRows.map(async (item) => {
                const canViewNotes = isStaff || (viewer !== null && item.submission.contributorId === viewer.id);
                return {
                    submission: canViewNotes ? item.submission : { ...item.submission, notes: null, supervisorNotes: null },
                    contributor: item.contributor,
                    reviewer: item.reviewer,
                    ...(await this.downloadUrls(item.submission, isStaff, isStaff))
                };
            })
        );

        return {
            shot: row.shot,
            claimer: row.claimer,
            creator: row.creator?.id === null ? null : row.creator,
            latestSubmission:
                submissionRows[0] === undefined
                    ? null
                    : { version: submissionRows[0].submission.version, status: submissionRows[0].submission.status },
            isSeniorLocked: this.isSeniorLocked(row.shot, viewer, new Date()),
            workspaceFileCount: fileCounts.get(row.shot.id) ?? 0,
            submissions: views
        };
    }

    public async getByCode(shotCode: string, viewer: AuthenticatedUser | null): Promise<ShotListItem> {
        const [row] = await this.database
            .select({ shot: shots, claimer: userSummaryColumns, creator: creatorSummaryColumns })
            .from(shots)
            .leftJoin(users, eq(users.id, shots.claimedBy))
            .leftJoin(creators, eq(creators.id, shots.createdBy))
            .where(eq(shots.shotCode, shotCode))
            .limit(1);
        if (row === undefined) {
            throw new NotFoundError("Shot");
        }
        const fileCounts = await this.workspaceFileCounts([row.shot.id]);

        return {
            shot: row.shot,
            claimer: row.claimer,
            creator: row.creator?.id === null ? null : row.creator,
            latestSubmission: null,
            isSeniorLocked: this.isSeniorLocked(row.shot, viewer, new Date()),
            workspaceFileCount: fileCounts.get(row.shot.id) ?? 0
        };
    }

    private async workspaceFileCounts(shotIds: readonly string[]): Promise<Map<string, number>> {
        if (shotIds.length === 0) {
            return new Map();
        }
        const rows = await this.database
            .select({ shotId: workspaceEntries.shotId, total: count() })
            .from(workspaceEntries)
            .where(and(inArray(workspaceEntries.shotId, shotIds), eq(workspaceEntries.isDeleted, false)))
            .groupBy(workspaceEntries.shotId);
        const result = new Map<string, number>();
        for (const row of rows) {
            if (row.shotId !== null) {
                result.set(row.shotId, row.total);
            }
        }
        return result;
    }

    public async create(input: CreateShotInput, creator?: AuthenticatedUser): Promise<ShotRecord> {
        if (input.roundId !== null) {
            await this.requireRound(input.roundId);
        }
        const shotType = input.shotType ?? ShotType.Animation;
        const dept = await this.getDepartmentForShot(this.database, input.departmentId ?? null, shotType);
        const departmentId = dept?.id ?? input.departmentId ?? null;

        if (creator !== undefined && !hasAtLeast(creator.role, Role.Admin)) {
            // supervisors are restricted to their own department
            if (dept === undefined || !creator.specialties.some((s) => dept.supervisorSpecialties.includes(s))) {
                throw new ForbiddenError("You are not authorized to create tasks for this department.", ErrorCode.UnauthorizedDepartment);
            }
        }

        const seniorPriorityUntil = input.seniorPriorityHours > 0 ? new Date(Date.now() + input.seniorPriorityHours * 3_600_000) : null;
        try {
            const [shot] = await this.database
                .insert(shots)
                .values({
                    roundId: input.roundId,
                    sceneNumber: input.sceneNumber,
                    shotCode: input.shotCode,
                    title: input.title,
                    description: input.description,
                    difficultyTier: input.difficultyTier,
                    shotType,
                    departmentId,
                    createdBy: creator?.id ?? null,
                    seniorPriorityUntil,
                    imageKeys: input.imageKeys === undefined ? [] : [...input.imageKeys]
                })
                .returning();
            if (shot === undefined) {
                throw new Error("Shot insert returned no row.");
            }
            this.notifier.notify({ type: NotificationType.ShotCreated, shot: shotReferenceOf(shot) });
            return shot;
        } catch (error: unknown) {
            throw this.translateShotCodeConflict(error);
        }
    }

    public async update(shotId: string, input: UpdateShotInput, updater?: AuthenticatedUser): Promise<ShotRecord> {
        if (input.roundId !== undefined && input.roundId !== null) {
            await this.requireRound(input.roundId);
        }

        const [existing] = await this.database.select().from(shots).where(eq(shots.id, shotId)).limit(1);
        if (existing === undefined) {
            throw new NotFoundError("Shot");
        }

        let nextDepartmentId: string | null | undefined = input.departmentId;
        if (updater !== undefined && !hasAtLeast(updater.role, Role.Admin)) {
            const currentDept = await this.getDepartmentForShot(this.database, existing.departmentId, existing.shotType);
            if (currentDept === undefined || !updater.specialties.some((s) => currentDept.supervisorSpecialties.includes(s))) {
                throw new ForbiddenError("You are not authorized to modify tasks for this department.", ErrorCode.UnauthorizedDepartment);
            }
            if (input.shotType !== undefined && input.shotType !== existing.shotType) {
                const targetDept = await this.getDepartmentForShot(this.database, input.departmentId ?? null, input.shotType);
                if (targetDept === undefined || !updater.specialties.some((s) => targetDept.supervisorSpecialties.includes(s))) {
                    throw new ForbiddenError("You are not authorized to move tasks to this department.", ErrorCode.UnauthorizedDepartment);
                }
                nextDepartmentId = targetDept.id;
            }
        } else if (input.shotType !== undefined && input.departmentId === undefined) {
            const targetDept = await this.getDepartmentForShot(this.database, null, input.shotType);
            if (targetDept !== undefined) {
                nextDepartmentId = targetDept.id;
            }
        }

        const values: Partial<typeof shots.$inferInsert> = {
            ...(input.roundId !== undefined ? { roundId: input.roundId } : {}),
            ...(input.sceneNumber !== undefined ? { sceneNumber: input.sceneNumber } : {}),
            ...(input.shotCode !== undefined ? { shotCode: input.shotCode } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.difficultyTier !== undefined ? { difficultyTier: input.difficultyTier } : {}),
            ...(input.shotType !== undefined ? { shotType: input.shotType } : {}),
            ...(nextDepartmentId !== undefined ? { departmentId: nextDepartmentId } : {}),
            ...(input.imageKeys !== undefined ? { imageKeys: [...input.imageKeys] } : {})
        };
        try {
            const [shot] = await this.database.update(shots).set(values).where(eq(shots.id, shotId)).returning();
            if (shot === undefined) {
                throw new NotFoundError("Shot");
            }
            if (
                this.workspaceService !== undefined &&
                (existing.shotCode !== shot.shotCode || existing.departmentId !== shot.departmentId || existing.shotType !== shot.shotType)
            ) {
                const resolvedDept = await this.getDepartmentForShot(this.database, shot.departmentId, shot.shotType);
                const nextDeptSlug = (resolvedDept?.slug as DepartmentSlug | undefined) ?? shotTypeToDepartment[shot.shotType];
                await this.workspaceService.relocateShotEntries(shot.id, shot.shotCode, nextDeptSlug);
            }
            this.notifier.notify({ type: NotificationType.ShotUpdated, shot: shotReferenceOf(shot) });
            return shot;
        } catch (error: unknown) {
            throw this.translateShotCodeConflict(error);
        }
    }

    public async delete(shotId: string): Promise<void> {
        const [deleted] = await this.database.delete(shots).where(eq(shots.id, shotId)).returning();
        if (deleted === undefined) {
            throw new NotFoundError("Shot");
        }
        if (deleted.imageKeys && deleted.imageKeys.length > 0) {
            // hold orphaned media for 48h recovery buffer before bucket prune
            const scheduledDeleteAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
            await this.database.insert(deletedStorageObjects).values(
                deleted.imageKeys.map((key) => ({
                    bucket: StorageBucket.Media,
                    objectKey: key,
                    scheduledDeleteAt
                }))
            );
        }
        this.notifier.notify({ type: NotificationType.ShotDeleted, shot: shotReferenceOf(deleted) });
    }

    public async claim(user: AuthenticatedUser, shotId: string): Promise<ShotRecord> {
        if (user.isBlacklisted) {
            throw new ForbiddenError("Your account cannot claim tasks.", ErrorCode.UserBlacklisted);
        }
        if (!hasAtLeast(user.role, Role.Admin)) {
            // contributor parent role required to claim
            if (!hasAtLeast(user.role, Role.Contributor)) {
                throw new ForbiddenError("Contributor role is required to claim tasks.", ErrorCode.InsufficientRole);
            }
        }
        const now = new Date();
        let claimed: ShotRecord;
        try {
            claimed = await this.database.transaction(async (transaction) => {
                const [active] = await transaction
                    .select({ shotCode: shots.shotCode })
                    .from(shots)
                    .where(and(eq(shots.claimedBy, user.id), inArray(shots.status, [ShotStatus.Claimed, ShotStatus.Submitted])))
                    .limit(1);
                if (active !== undefined) {
                    throw new ConflictError(
                        `You already hold ${active.shotCode}. Complete or release it first.`,
                        ErrorCode.ActiveClaimExists
                    );
                }
                const shot = await this.lockShot(transaction, shotId);
                if (shot.status !== ShotStatus.Available) {
                    throw new ConflictError(`Shot ${shot.shotCode} is ${shot.status} and cannot be claimed.`, ErrorCode.ShotUnavailable);
                }
                if (!hasAtLeast(user.role, Role.Admin)) {
                    const requiredSpecialties = shotTypeRequiredSpecialties[shot.shotType] ?? [];
                    const hasContributorSpecialty =
                        requiredSpecialties.length === 0 || requiredSpecialties.some((s) => user.specialties.includes(s));
                    let isDeptSupervisor = false;
                    if (!hasContributorSpecialty && hasAtLeast(user.role, Role.Supervisor)) {
                        const dept = await this.getDepartmentForShot(transaction, shot.departmentId, shot.shotType);
                        isDeptSupervisor = dept !== undefined && user.specialties.some((s) => dept.supervisorSpecialties.includes(s));
                    }
                    if (!hasContributorSpecialty && !isDeptSupervisor) {
                        throw new ForbiddenError(
                            `This task requires the ${requiredSpecialties.map(specialtyLabel).join(" or ")} specialty.`,
                            ErrorCode.SpecialtyRequired
                        );
                    }
                }
                if (this.isSeniorLocked(shot, user, now) && shot.seniorPriorityUntil !== null) {
                    const hours = Math.ceil((shot.seniorPriorityUntil.getTime() - now.getTime()) / 3_600_000);
                    throw new ForbiddenError(
                        `This shot is reserved for senior contributors for another ${hours} hour(s).`,
                        ErrorCode.SeniorPriorityLock
                    );
                }
                const [updated] = await transaction
                    .update(shots)
                    .set({
                        status: ShotStatus.Claimed,
                        claimedBy: user.id,
                        claimedAt: now,
                        deadlineAt: new Date(now.getTime() + tierDaysOf(shot.difficultyTier) * 86_400_000)
                    })
                    .where(eq(shots.id, shotId))
                    .returning();
                return this.required(updated);
            });
        } catch (error: unknown) {
            if (isUniqueViolation(error, "shots_one_active_claim_per_user")) {
                throw new ConflictError("You already hold an active claim. Complete or release it first.", ErrorCode.ActiveClaimExists);
            }
            throw error;
        }

        this.notifier.notify({
            type: NotificationType.ShotClaimed,
            shot: shotReferenceOf(claimed),
            claimant: personOfUser(user),
            deadlineAt: (claimed.deadlineAt ?? now).toISOString()
        });
        return claimed;
    }

    public async release(user: AuthenticatedUser, shotId: string, reason: string | null): Promise<ShotRecord> {
        const released = await this.database.transaction(async (transaction) => {
            const shot = await this.lockShot(transaction, shotId);
            const isStaff = hasAtLeast(user.role, Role.Supervisor);
            if (shot.claimedBy !== user.id && !isStaff) {
                throw new ForbiddenError("You do not hold the claim on this shot.");
            }
            if (shot.claimedBy !== user.id && !hasAtLeast(user.role, Role.Admin)) {
                // supervisors can only release claims inside their own department
                const dept = await this.getDepartmentForShot(transaction, shot.departmentId, shot.shotType);
                if (dept === undefined || !user.specialties.some((s) => dept.supervisorSpecialties.includes(s))) {
                    throw new ForbiddenError(
                        "You are not authorized to release tasks for this department.",
                        ErrorCode.UnauthorizedDepartment
                    );
                }
            }
            if (shot.status !== ShotStatus.Claimed) {
                throw new ConflictError(`Only claimed shots can be released; this shot is ${shot.status}.`, ErrorCode.ShotUnavailable);
            }
            const [updated] = await transaction
                .update(shots)
                .set({ status: ShotStatus.Available, claimedBy: null, claimedAt: null, deadlineAt: null })
                .where(eq(shots.id, shotId))
                .returning();
            return this.required(updated);
        });
        this.notifier.notify({ type: NotificationType.ShotReleased, shot: shotReferenceOf(released), actor: personOfUser(user), reason });
        return released;
    }

    public async createDeliverableUpload(user: AuthenticatedUser, shotId: string, input: DeliverableUploadInput): Promise<PresignedUpload> {
        if (user.isBlacklisted) {
            throw new ForbiddenError("Your account cannot upload task deliverables.", ErrorCode.UserBlacklisted);
        }
        if (!this.storage.isEnabled(StorageBucket.Deliverables)) {
            throw new ServiceUnavailableError("Deliverable uploads are not configured on this server.");
        }
        if (!deliverableContentTypes[input.kind].includes(input.contentType)) {
            throw new UnprocessableError(
                `contentType must be one of ${deliverableContentTypes[input.kind].join(", ")}.`,
                ErrorCode.UnsupportedMediaType,
                [{ path: "body.contentType", message: "unsupported for this deliverable kind" }]
            );
        }
        const fileName = sanitizeFileName(input.fileName, input.kind);
        const [shot] = await this.database.select().from(shots).where(eq(shots.id, shotId)).limit(1);
        if (shot === undefined) {
            throw new NotFoundError("Shot");
        }
        this.assertActiveClaim(shot, user);
        const hardMaxBytes =
            this.workspaceService !== undefined
                ? await this.workspaceService.getEffectiveHardMaxFileBytes(user, shot)
                : this.storageConfiguration.deliverableMaxBytes;
        if (input.sizeBytes > hardMaxBytes) {
            const maxMb = Math.round(hardMaxBytes / (1024 * 1024));
            throw new ApplicationError(
                413,
                ErrorCode.PayloadTooLarge,
                `Deliverable upload exceeds your maximum allowed file size (${maxMb} MB).`
            );
        }
        const key = createDeliverableKey(shot.shotCode, fileName);
        if (this.keyValueStore !== undefined) {
            const cacheKey = deliverableOwnerCacheKey(key);
            const existingOwner = parseDeliverableOwner(await this.keyValueStore.get(cacheKey));
            if (existingOwner === null || existingOwner.userId !== user.id || existingOwner.shotId !== shotId) {
                // wipe any leftover pending upload from an earlier claim so next claimant cannot submit stale bytes
                const leftover = await this.storage.getMetadata(StorageBucket.Deliverables, key);
                if (leftover !== null) {
                    await this.storage.deleteObject(StorageBucket.Deliverables, key).catch(() => undefined);
                }
            }
            await this.keyValueStore.set(cacheKey, JSON.stringify({ shotId, userId: user.id }), deliverableOwnerTtlSeconds);
        }
        return this.storage.createUpload(StorageBucket.Deliverables, key, input.contentType, input.sizeBytes);
    }

    public async submit(user: AuthenticatedUser, shotId: string, input: SubmitWorkInput): Promise<SubmissionRecord> {
        if (user.isBlacklisted) {
            throw new ForbiddenError("Your account cannot submit tasks.", ErrorCode.UserBlacklisted);
        }
        const [shotRecord] = await this.database.select().from(shots).where(eq(shots.id, shotId)).limit(1);
        if (shotRecord === undefined) {
            throw new NotFoundError("Shot");
        }
        const policyMaxBytes =
            this.workspaceService !== undefined
                ? await this.workspaceService.getEffectiveHardMaxFileBytes(user, shotRecord)
                : this.storageConfiguration.deliverableMaxBytes;
        const maxBytes = Math.min(this.storageConfiguration.deliverableMaxBytes, policyMaxBytes);
        const cleanPrefix = deliverablePrefix(shotRecord.shotCode);
        const ownedPendingKeys: string[] = [];
        for (const [field, key] of [
            ["videoKey", input.videoKey],
            ["blendKey", input.blendKey]
        ] as const) {
            if (key !== null && key.startsWith(cleanPrefix) && this.keyValueStore !== undefined) {
                const cacheKey = deliverableOwnerCacheKey(key);
                const owner = parseDeliverableOwner(await this.keyValueStore.get(cacheKey));
                if (owner === null || owner.userId !== user.id || owner.shotId !== shotId) {
                    throw new UnprocessableError(
                        `${field} does not match an upload created by you for this task.`,
                        ErrorCode.UploadMissing,
                        [{ path: `body.${field}`, message: "upload owner mismatch" }]
                    );
                }
                ownedPendingKeys.push(cacheKey);
            }
        }
        if (input.videoKey !== null) {
            await assertDeliverable(
                this.storage,
                input.videoKey,
                DeliverableKind.Video,
                shotRecord.shotCode,
                shotId,
                user.id,
                maxBytes,
                "videoKey"
            );
        }
        if (input.blendKey !== null) {
            await assertDeliverable(
                this.storage,
                input.blendKey,
                DeliverableKind.Blend,
                shotRecord.shotCode,
                shotId,
                user.id,
                maxBytes,
                "blendKey"
            );
        }

        let checkpointId: string | null = input.checkpointId ?? null;
        if (checkpointId !== null) {
            if (this.workspaceService === undefined) {
                throw new UnprocessableError("Workspace checkpoints are unavailable.", ErrorCode.ServiceUnavailable);
            }
            const validCheckpoint = await this.workspaceService.hasCheckpointBlendForShot(shotId, checkpointId);
            if (!validCheckpoint) {
                throw new UnprocessableError(
                    "Selected workspace checkpoint does not contain a synced .blend file for this shot.",
                    ErrorCode.ValidationFailed
                );
            }
        } else if (input.useSyncedCheckpoint !== false && input.blendKey === null && this.workspaceService !== undefined) {
            const resolved = await this.workspaceService.resolveLatestShotBlendEntry(shotId);
            checkpointId = resolved?.checkpointId ?? null;
        }

        if (input.videoKey === null && input.blendKey === null && checkpointId === null) {
            throw new UnprocessableError(
                "Attach a preview video, a .blend file, or push a .blend checkpoint from Blender first.",
                ErrorCode.ValidationFailed
            );
        }

        const videoHeader =
            input.videoKey !== null ? await this.storage.getObject(StorageBucket.Deliverables, input.videoKey, 524288) : null;
        if (videoHeader !== null) {
            const badCodec = findUnsupportedVideoCodec(videoHeader);
            if (badCodec !== null) {
                throw new UnprocessableError(
                    `Unsupported video codec (${badCodec.trim()}). Render with H.264 (.mp4) or VP9/AV1 (.webm) for browser playback.`,
                    ErrorCode.UnsupportedMediaType,
                    [{ path: "body.videoKey", message: "unsupported video codec" }]
                );
            }
        }
        const detection =
            videoHeader !== null ? inspectMediaAiSignatures(videoHeader) : { flagged: false, flags: [] as string[], snippet: null };
        const aiFlags = detection.flagged ? [...detection.flags] : [];

        const { submission, shot, promotedUser } = await this.database.transaction(async (transaction) => {
            const locked = await this.lockShot(transaction, shotId);
            this.assertActiveClaim(locked, user);
            const [latest] = await transaction
                .select({ version: submissions.version })
                .from(submissions)
                .where(eq(submissions.shotId, shotId))
                .orderBy(desc(submissions.version))
                .limit(1);
            const [created] = await transaction
                .insert(submissions)
                .values({
                    shotId,
                    contributorId: user.id,
                    version: (latest?.version ?? 0) + 1,
                    videoKey: input.videoKey,
                    blendKey: input.blendKey,
                    checkpointId,
                    notes: input.notes,
                    aiFlags
                })
                .returning();
            await transaction.update(shots).set({ status: ShotStatus.Submitted }).where(eq(shots.id, shotId));
            let promotedUser: UserRecord | undefined;
            if (rankOf(user.role) < rankOf(Role.Contributor)) {
                // submitting work earns contributor standing
                const [updated] = await transaction
                    .update(users)
                    .set({ role: Role.Contributor, updatedAt: new Date() })
                    .where(eq(users.id, user.id))
                    .returning();
                promotedUser = updated;
            }
            if (created === undefined) {
                throw new Error("Submission insert returned no row.");
            }
            return { submission: created, shot: locked, promotedUser };
        });

        if (promotedUser !== undefined) {
            this.notifier.notify({
                type: NotificationType.UserRoleChanged,
                user: personOfUser(promotedUser),
                role: promotedUser.role,
                specialties: promotedUser.specialties,
                actor: personOfUser(promotedUser)
            });
        }

        for (const cacheKey of ownedPendingKeys) {
            await this.keyValueStore?.delete(cacheKey).catch(() => undefined);
        }

        this.notifier.notify({
            type: NotificationType.SubmissionCreated,
            shot: shotReferenceOf(shot),
            submissionId: submission.id,
            version: submission.version,
            contributor: personOfUser(user),
            notes: submission.notes
        });

        if (aiFlags.length > 0) {
            this.notifier.notify({
                type: NotificationType.MediaFlaggedAi,
                mediaKind: "task_submission",
                targetId: submission.id,
                title: `${shot.shotCode} (v${submission.version})`,
                author: personOfUser(user),
                flags: aiFlags,
                snippet: detection.snippet
            });
        }
        return submission;
    }

    public async reclaimExpired(): Promise<ReclaimResult> {
        const reclaimed = await this.database.transaction(async (transaction) => {
            const expired = await transaction
                .select({
                    id: shots.id,
                    shotCode: shots.shotCode,
                    title: shots.title,
                    sceneNumber: shots.sceneNumber,
                    difficultyTier: shots.difficultyTier,
                    claimantName: users.discordUsername,
                    claimantDiscordId: users.discordId
                })
                .from(shots)
                .leftJoin(users, eq(users.id, shots.claimedBy))
                .where(and(eq(shots.status, ShotStatus.Claimed), lt(shots.deadlineAt, new Date())))
                .orderBy(asc(shots.deadlineAt))
                .limit(500)
                .for("update", { of: shots, skipLocked: true });
            if (expired.length > 0) {
                await transaction
                    .update(shots)
                    .set({ status: ShotStatus.Available, claimedBy: null, claimedAt: null, deadlineAt: null })
                    .where(
                        inArray(
                            shots.id,
                            expired.map((shot) => shot.id)
                        )
                    );
            }
            return expired;
        });

        for (const shot of reclaimed) {
            this.notifier.notify({
                type: NotificationType.ShotExpired,
                shot: shotReferenceOf(shot),
                claimant:
                    shot.claimantDiscordId === null || shot.claimantName === null
                        ? null
                        : { discordId: shot.claimantDiscordId, username: shot.claimantName }
            });
        }
        return { reclaimedCount: reclaimed.length, shotCodes: reclaimed.map((shot) => shot.shotCode) };
    }

    public static revisionDeadline(current: Date | null, now: Date = new Date()): Date {
        const grace = new Date(now.getTime() + revisionGraceDays * 86_400_000);
        return current !== null && current.getTime() > grace.getTime() ? current : grace;
    }

    private async downloadUrls(
        submission: SubmissionRecord,
        allowed: boolean,
        isStaff = false
    ): Promise<{ videoUrl: string | null; blendUrl: string | null; checkpointPath: string | null; vaultUrl: string | null }> {
        let checkpointPath: string | null = null;
        let checkpointBlendUrl: string | null = null;
        if (submission.checkpointId !== null && this.workspaceService !== undefined) {
            const cp = await this.workspaceService.getCheckpointBlendDownload(submission.checkpointId);
            if (cp !== null) {
                checkpointPath = cp.path;
                checkpointBlendUrl = allowed ? cp.url : null;
            }
        }
        if (!allowed || !this.storage.isEnabled(StorageBucket.Deliverables)) {
            return { videoUrl: null, blendUrl: null, checkpointPath, vaultUrl: null };
        }
        const primaryKey = submission.videoKey ?? submission.blendKey;
        const folderPath =
            primaryKey !== null && primaryKey.includes("/")
                ? primaryKey.slice(0, primaryKey.lastIndexOf("/"))
                : "Project Stairway/Submission Reviews/Pending";
        const vaultUrl =
            isStaff && primaryKey !== null && typeof this.storage.getVaultFolderUrl === "function"
                ? this.storage.getVaultFolderUrl(StorageBucket.Deliverables, folderPath)
                : null;
        return {
            videoUrl:
                submission.videoKey === null ? null : await this.storage.createDownloadUrl(StorageBucket.Deliverables, submission.videoKey),
            blendUrl:
                submission.blendKey !== null
                    ? await this.storage.createDownloadUrl(StorageBucket.Deliverables, submission.blendKey)
                    : checkpointBlendUrl,
            checkpointPath,
            vaultUrl
        };
    }

    private isSeniorLocked(shot: ShotRecord, viewer: AuthenticatedUser | null, now: Date): boolean {
        return (
            shot.status === ShotStatus.Available &&
            shot.seniorPriorityUntil !== null &&
            shot.seniorPriorityUntil.getTime() > now.getTime() &&
            seniorPriorityTiers.has(shot.difficultyTier) &&
            (viewer === null || !hasAtLeast(viewer.role, Role.SeniorContributor))
        );
    }

    private assertActiveClaim(shot: ShotRecord, user: AuthenticatedUser): void {
        if (shot.claimedBy !== user.id) {
            throw new ForbiddenError("You do not hold the claim on this shot.");
        }
        if (shot.status !== ShotStatus.Claimed) {
            throw new ConflictError(
                `The shot is ${shot.status}; deliverables can only be submitted while it is claimed.`,
                ErrorCode.ShotUnavailable
            );
        }
    }

    private async lockShot(transaction: Transaction, shotId: string): Promise<ShotRecord> {
        const [shot] = await transaction.select().from(shots).where(eq(shots.id, shotId)).limit(1).for("update");
        if (shot === undefined) {
            throw new NotFoundError("Shot");
        }
        return shot;
    }

    private async requireRound(roundId: string): Promise<void> {
        const [round] = await this.database.select({ id: votingRounds.id }).from(votingRounds).where(eq(votingRounds.id, roundId)).limit(1);
        if (round === undefined) {
            throw new NotFoundError("Round");
        }
    }

    private translateShotCodeConflict(error: unknown): unknown {
        return isUniqueViolation(error) ? new ConflictError("A shot with this shot code already exists.") : error;
    }

    private required(shot: ShotRecord | undefined): ShotRecord {
        if (shot === undefined) {
            throw new NotFoundError("Shot");
        }
        return shot;
    }

    private async getDepartmentForShot(
        transaction: Database | Transaction,
        departmentId: string | null,
        shotType: ShotType
    ): Promise<DepartmentRecord | undefined> {
        if (departmentId !== null) {
            const [dept] = await transaction.select().from(departments).where(eq(departments.id, departmentId)).limit(1);
            if (dept !== undefined) {
                return dept;
            }
        }
        const slug = shotTypeToDepartment[shotType];
        if (slug !== undefined) {
            const [dept] = await transaction.select().from(departments).where(eq(departments.slug, slug)).limit(1);
            return dept;
        }
        return undefined;
    }
}
