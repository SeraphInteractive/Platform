import {
    captionsMaxBytes,
    grabBoxShotTypes,
    isGrabBoxShotType,
    ShotType,
    shotTypeRequiredSpecialties,
    shotTypeToDepartment,
    specialtyLabel
} from "@platform/contracts";
import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, inArray, isNotNull, lt, type SQL } from "drizzle-orm";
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
import { DeliverableKind, type DifficultyTier, ShotStatus, SubmissionStatus } from "../../Domain/Enums.js";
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
import { captionsNeedVideo, submissionCaptionsPath } from "../Uploads/CaptionsPolicy.js";
import { findUnsupportedVideoCodec } from "../Uploads/MagicBytes.js";
import { inspectMediaAiSignatures } from "../Uploads/AiMetadataDetector.js";

type UserSummaryRecord = Pick<UserRecord, "id" | "discordId" | "discordUsername" | "discordAvatar" | "creditAnonymized" | "deletedAt">;

export interface ShotListQuery extends PaginationQuery {
    readonly sceneNumber?: number;
    readonly difficultyTier?: DifficultyTier;
    readonly status?: ShotStatus;
    readonly shotType?: ShotType;
    readonly departmentId?: string;
    readonly includeInternal?: boolean;
}

export interface ShotListItem {
    readonly shot: ShotRecord;
    readonly claimer: UserSummaryRecord | null;
    readonly creator?: UserSummaryRecord | null;
    readonly latestSubmission: Pick<SubmissionRecord, "version" | "status"> | null;
    readonly isRetake: boolean;
    readonly isSeniorLocked: boolean;
    readonly starterFileUrl?: string | null;
}

function isRetakeSubmission(
    shot: Pick<ShotRecord, "status" | "claimedBy" | "claimedAt">,
    latest: Pick<SubmissionRecord, "status" | "contributorId" | "createdAt"> | undefined
): boolean {
    return (
        shot.status === ShotStatus.Claimed &&
        latest !== undefined &&
        latest.status === SubmissionStatus.RevisionRequested &&
        latest.contributorId === shot.claimedBy &&
        (shot.claimedAt === null || latest.createdAt.getTime() >= shot.claimedAt.getTime())
    );
}

export interface SubmissionView {
    readonly submission: SubmissionRecord;
    readonly contributor: UserSummaryRecord | null;
    readonly reviewer: UserSummaryRecord | null;
    readonly videoUrl: string | null;
    readonly blendUrl: string | null;
    readonly vaultUrl?: string | null;
    readonly captionsUrl?: string | null;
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
    readonly starterFileKey?: string | null;
    readonly starterFileName?: string | null;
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
    readonly starterFileKey?: string | null;
    readonly starterFileName?: string | null;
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
    readonly captionsKey?: string | null;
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
    discordAvatar: users.discordAvatar,
    creditAnonymized: users.creditAnonymized,
    deletedAt: users.deletedAt
};

const creators = alias(users, "creators");
const creatorSummaryColumns = {
    id: creators.id,
    discordId: creators.discordId,
    discordUsername: creators.discordUsername,
    discordAvatar: creators.discordAvatar,
    creditAnonymized: creators.creditAnonymized,
    deletedAt: creators.deletedAt
};

const revisionGraceDays = 3;
export const deliverableOwnerTtlSeconds = 14 * 24 * 60 * 60;

export function deliverableOwnerCacheKey(key: string): string {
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
        private readonly keyValueStore?: KeyValueStore
    ) {}

    public async list(query: ShotListQuery, viewer: AuthenticatedUser | null): Promise<Page<ShotListItem>> {
        const conditions: SQL[] = [];
        if (query.includeInternal !== true) {
            conditions.push(inArray(shots.shotType, [...grabBoxShotTypes]));
            conditions.push(isNotNull(shots.sceneNumber));
        }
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
        const [latest] = await Promise.all([
            shotIds.length === 0
                ? Promise.resolve([])
                : this.database
                      .selectDistinctOn([submissions.shotId], {
                          shotId: submissions.shotId,
                          version: submissions.version,
                          status: submissions.status,
                          contributorId: submissions.contributorId,
                          createdAt: submissions.createdAt
                      })
                      .from(submissions)
                      .where(inArray(submissions.shotId, shotIds))
                      .orderBy(submissions.shotId, desc(submissions.version))
        ]);
        const latestByShot = new Map(latest.map((row) => [row.shotId, row]));
        const now = new Date();

        return createPage(
            await Promise.all(
                rows.map(async (row) => {
                    const latestRow = latestByShot.get(row.shot.id);
                    return {
                        shot: row.shot,
                        claimer: row.claimer,
                        creator: row.creator?.id === null ? null : row.creator,
                        latestSubmission: latestRow === undefined ? null : { version: latestRow.version, status: latestRow.status },
                        isRetake: isRetakeSubmission(row.shot, latestRow),
                        isSeniorLocked: this.isSeniorLocked(row.shot, viewer, now),
                        starterFileUrl: await this.starterDownloadUrl(row.shot, viewer)
                    };
                })
            ),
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
        const [submissionRows] = await Promise.all([
            this.database
                .select({
                    submission: submissions,
                    contributor: userSummaryColumns,
                    reviewer: {
                        id: reviewers.id,
                        discordId: reviewers.discordId,
                        discordUsername: reviewers.discordUsername,
                        discordAvatar: reviewers.discordAvatar,
                        creditAnonymized: reviewers.creditAnonymized,
                        deletedAt: reviewers.deletedAt
                    }
                })
                .from(submissions)
                .leftJoin(users, eq(users.id, submissions.contributorId))
                .leftJoin(reviewers, eq(reviewers.id, submissions.reviewedBy))
                .where(eq(submissions.shotId, row.shot.id))
                .orderBy(desc(submissions.version))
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
            isRetake: isRetakeSubmission(row.shot, submissionRows[0]?.submission),
            isSeniorLocked: this.isSeniorLocked(row.shot, viewer, new Date()),
            starterFileUrl: await this.starterDownloadUrl(row.shot, viewer),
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
        const [latestRow] = await this.database
            .select({
                version: submissions.version,
                status: submissions.status,
                contributorId: submissions.contributorId,
                createdAt: submissions.createdAt
            })
            .from(submissions)
            .where(eq(submissions.shotId, row.shot.id))
            .orderBy(desc(submissions.version))
            .limit(1);
        return {
            shot: row.shot,
            claimer: row.claimer,
            creator: row.creator?.id === null ? null : row.creator,
            latestSubmission: latestRow === undefined ? null : { version: latestRow.version, status: latestRow.status },
            isRetake: isRetakeSubmission(row.shot, latestRow),
            isSeniorLocked: this.isSeniorLocked(row.shot, viewer, new Date()),
            starterFileUrl: await this.starterDownloadUrl(row.shot, viewer)
        };
    }

    public async create(input: CreateShotInput, creator?: AuthenticatedUser): Promise<ShotRecord> {
        if (input.roundId !== null) {
            await this.requireRound(input.roundId);
        }
        const shotType = input.shotType ?? ShotType.Animation;
        if (!isGrabBoxShotType(shotType)) {
            throw new UnprocessableError("Internal post-production task types cannot be created in Grab-box.", ErrorCode.ValidationFailed, [
                { path: "body.shotType", message: "internal task types are managed via Clustta / external API" }
            ]);
        }
        const dept = await this.getDepartmentForShot(this.database, input.departmentId ?? null, shotType);
        const departmentId = dept?.id ?? input.departmentId ?? null;

        if (creator !== undefined && !hasAtLeast(creator.role, Role.Admin)) {
            // supervisors are restricted to their own department
            if (dept === undefined || !creator.specialties.some((s) => dept.supervisorSpecialties.includes(s))) {
                throw new ForbiddenError("You are not authorized to create tasks for this department.", ErrorCode.UnauthorizedDepartment);
            }
        }

        const starter = await this.validateStarterKey(input.starterFileKey ?? null, input.starterFileName ?? null);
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
                    imageKeys: input.imageKeys === undefined ? [] : [...input.imageKeys],
                    starterFileKey: starter.key,
                    starterFileName: starter.fileName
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

        if (input.shotType !== undefined && !isGrabBoxShotType(input.shotType)) {
            throw new UnprocessableError(
                "Internal post-production task types cannot be assigned in Grab-box.",
                ErrorCode.ValidationFailed,
                [{ path: "body.shotType", message: "internal task types are managed via Clustta / external API" }]
            );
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

        const starter =
            input.starterFileKey === undefined
                ? undefined
                : await this.validateStarterKey(input.starterFileKey, input.starterFileName ?? null);

        const values: Partial<typeof shots.$inferInsert> = {
            ...(input.roundId !== undefined ? { roundId: input.roundId } : {}),
            ...(input.sceneNumber !== undefined ? { sceneNumber: input.sceneNumber } : {}),
            ...(input.shotCode !== undefined ? { shotCode: input.shotCode } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.difficultyTier !== undefined ? { difficultyTier: input.difficultyTier } : {}),
            ...(input.shotType !== undefined ? { shotType: input.shotType } : {}),
            ...(nextDepartmentId !== undefined ? { departmentId: nextDepartmentId } : {}),
            ...(input.imageKeys !== undefined ? { imageKeys: [...input.imageKeys] } : {}),
            ...(starter !== undefined ? { starterFileKey: starter.key, starterFileName: starter.fileName } : {})
        };
        try {
            const [shot] = await this.database.update(shots).set(values).where(eq(shots.id, shotId)).returning();
            if (shot === undefined) {
                throw new NotFoundError("Shot");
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
        const scheduledDeleteAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
        const orphanedObjects = [
            ...(deleted.imageKeys ?? []).map((key) => ({ bucket: StorageBucket.Media, objectKey: key, scheduledDeleteAt })),
            ...(deleted.starterFileKey === null
                ? []
                : [{ bucket: StorageBucket.Deliverables, objectKey: deleted.starterFileKey, scheduledDeleteAt }])
        ];
        if (orphanedObjects.length > 0) {
            await this.database.insert(deletedStorageObjects).values(orphanedObjects);
        }
        this.notifier.notify({ type: NotificationType.ShotDeleted, shot: shotReferenceOf(deleted) });
    }

    public async claim(
        user: AuthenticatedUser,
        shotId: string,
        options: { readonly allowInternal?: boolean; readonly bypassSeniorLock?: boolean } = {}
    ): Promise<ShotRecord> {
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
                if (options.allowInternal !== true && (!isGrabBoxShotType(shot.shotType) || shot.sceneNumber === null)) {
                    throw new ConflictError(
                        "Internal department tasks are assigned via Clustta rather than claimed in Grab-box.",
                        ErrorCode.ShotUnavailable
                    );
                }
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
                if (options.bypassSeniorLock !== true && this.isSeniorLocked(shot, user, now) && shot.seniorPriorityUntil !== null) {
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
        if (input.kind === DeliverableKind.Captions && input.sizeBytes > captionsMaxBytes) {
            throw new ApplicationError(
                413,
                ErrorCode.PayloadTooLarge,
                `Captions files can be at most ${String(captionsMaxBytes / 1024)} KB.`
            );
        }
        const hardMaxBytes = this.storageConfiguration.deliverableMaxBytes;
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
        const maxBytes = this.storageConfiguration.deliverableMaxBytes;
        const captionsKey = input.captionsKey ?? null;
        if (captionsKey !== null && input.videoKey === null) {
            throw captionsNeedVideo();
        }
        const cleanPrefix = deliverablePrefix(shotRecord.shotCode);
        const ownedPendingKeys: string[] = [];
        for (const [field, key] of [
            ["videoKey", input.videoKey],
            ["blendKey", input.blendKey],
            ["captionsKey", captionsKey]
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
        if (captionsKey !== null) {
            await assertDeliverable(
                this.storage,
                captionsKey,
                DeliverableKind.Captions,
                shotRecord.shotCode,
                shotId,
                user.id,
                captionsMaxBytes,
                "captionsKey"
            );
        }

        if (input.videoKey === null && input.blendKey === null) {
            throw new UnprocessableError("Attach a preview video or a .blend file first.", ErrorCode.ValidationFailed);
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
                    captionsKey,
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
    ): Promise<{ videoUrl: string | null; blendUrl: string | null; vaultUrl: string | null; captionsUrl: string | null }> {
        if (!allowed || !this.storage.isEnabled(StorageBucket.Deliverables)) {
            return { videoUrl: null, blendUrl: null, vaultUrl: null, captionsUrl: null };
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
                submission.blendKey === null ? null : await this.storage.createDownloadUrl(StorageBucket.Deliverables, submission.blendKey),
            vaultUrl,
            captionsUrl: submission.videoKey === null || submission.captionsKey === null ? null : submissionCaptionsPath(submission.id)
        };
    }

    /** Captions key of a submission; callers must restrict this to the people who get the video link (staff). */
    public async submissionCaptionsKey(submissionId: string): Promise<string | null> {
        const [row] = await this.database
            .select({ captionsKey: submissions.captionsKey })
            .from(submissions)
            .where(eq(submissions.id, submissionId))
            .limit(1);
        if (row === undefined) {
            throw new NotFoundError("Submission");
        }
        return row.captionsKey;
    }

    public async sweepDeletedStorageObjects(limit = 200): Promise<number> {
        const due = await this.database
            .select()
            .from(deletedStorageObjects)
            .where(lt(deletedStorageObjects.scheduledDeleteAt, new Date()))
            .limit(limit);
        const purgedIds: string[] = [];
        for (const item of due) {
            const bucket = item.bucket === (StorageBucket.Media as string) ? StorageBucket.Media : StorageBucket.Deliverables;
            if (!this.storage.isEnabled(bucket)) {
                continue;
            }
            await this.storage.deleteObject(bucket, item.objectKey);
            purgedIds.push(item.id);
        }
        if (purgedIds.length > 0) {
            await this.database.delete(deletedStorageObjects).where(inArray(deletedStorageObjects.id, purgedIds));
        }
        return purgedIds.length;
    }

    public async createStarterUpload(fileName: string, contentType: string, sizeBytes: number): Promise<PresignedUpload> {
        if (!this.storage.isEnabled(StorageBucket.Deliverables)) {
            throw new ServiceUnavailableError("Deliverable uploads are not configured on this server.");
        }
        if (!deliverableContentTypes[DeliverableKind.Blend].includes(contentType)) {
            throw new UnprocessableError(
                `contentType must be one of ${deliverableContentTypes[DeliverableKind.Blend].join(", ")}.`,
                ErrorCode.UnsupportedMediaType,
                [{ path: "body.contentType", message: "unsupported starter file content type" }]
            );
        }
        const safeName = sanitizeFileName(fileName, DeliverableKind.Blend);
        const hardMaxBytes = this.storageConfiguration.deliverableMaxBytes;
        if (sizeBytes > hardMaxBytes) {
            const maxMb = Math.round(hardMaxBytes / (1024 * 1024));
            throw new ApplicationError(413, ErrorCode.PayloadTooLarge, `Starter file exceeds maximum allowed size (${maxMb} MB).`);
        }
        const key = `Project Stairway/Starters/${randomUUID()}/${safeName}`;
        return this.storage.createUpload(StorageBucket.Deliverables, key, contentType, sizeBytes);
    }

    private async validateStarterKey(
        key: string | null,
        explicitName: string | null
    ): Promise<{ key: string | null; fileName: string | null }> {
        if (key === null) {
            return { key: null, fileName: null };
        }
        if (!key.startsWith("Project Stairway/Starters/")) {
            throw new UnprocessableError("Starter file key is invalid.", ErrorCode.UploadMissing, [
                { path: "body.starterFileKey", message: "must reference a valid starter upload" }
            ]);
        }
        const meta = await this.storage.getMetadata(StorageBucket.Deliverables, key);
        if (meta === null) {
            throw new UnprocessableError("Starter file upload was not found in storage.", ErrorCode.UploadMissing, [
                { path: "body.starterFileKey", message: "upload missing" }
            ]);
        }
        const fallbackName = key.slice(key.lastIndexOf("/") + 1);
        const fileName = sanitizeFileName(explicitName ?? fallbackName, DeliverableKind.Blend);
        return { key, fileName };
    }

    private async starterDownloadUrl(shot: ShotRecord, viewer: AuthenticatedUser | null): Promise<string | null> {
        if (shot.starterFileKey === null || !this.storage.isEnabled(StorageBucket.Deliverables) || viewer === null) {
            return null;
        }
        const canDownload = hasAtLeast(viewer.role, Role.Supervisor) || shot.claimedBy === viewer.id;
        if (!canDownload) {
            return null;
        }
        return this.storage.createDownloadUrl(StorageBucket.Deliverables, shot.starterFileKey);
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
