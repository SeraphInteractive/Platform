import { departmentDefinitions, shotTypeToDepartment } from "@platform/contracts";
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { ConflictError, ErrorCode, ForbiddenError, NotFoundError } from "../../Common/Errors/ApplicationError.js";
import { createPage, offsetOf, type Page, type PaginationQuery } from "../../Common/Http/Schemas.js";
import type { UserActor } from "../../Common/Security/Principal.js";
import { ReviewDecision, ShotStatus, SubmissionStatus } from "../../Domain/Enums.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import {
    departments,
    externalUploads,
    shots,
    submissions,
    taskPreviews,
    users,
    type ShotRecord,
    type SubmissionRecord,
    type UserRecord
} from "../../Infrastructure/Database/Schema.js";
import {
    NotificationType,
    personOfActor,
    personOfUser,
    shotReferenceOf,
    type Notifier
} from "../../Infrastructure/Notifications/Notification.js";
import { StorageBucket, type ObjectStorage } from "../../Infrastructure/Storage/ObjectStorage.js";
import { submissionCaptionsPath } from "../Uploads/CaptionsPolicy.js";
import { deliverableVaultAffirmedPrefix, deliverableVaultPendingPrefix } from "./DeliverablePolicy.js";
import { ShotsService } from "./ShotsService.js";

type SummaryPerson = Pick<UserRecord, "id" | "discordId" | "discordUsername" | "discordAvatar" | "creditAnonymized" | "deletedAt">;

export interface ReviewQueueItem {
    readonly submission: SubmissionRecord;
    readonly shot: ShotRecord;
    readonly contributor: SummaryPerson | null;
    readonly reviewer: SummaryPerson | null;
    readonly videoUrl: string | null;
    readonly blendUrl: string | null;
    readonly vaultUrl: string | null;
    readonly captionsUrl: string | null;
}

export interface ReviewHistoryQuery extends PaginationQuery {
    readonly status?: SubmissionStatus;
    readonly search?: string;
}

const reviewers = alias(users, "reviewers");

const contributorColumns = {
    id: users.id,
    discordId: users.discordId,
    discordUsername: users.discordUsername,
    discordAvatar: users.discordAvatar,
    creditAnonymized: users.creditAnonymized,
    deletedAt: users.deletedAt
};

const reviewerColumns = {
    id: reviewers.id,
    discordId: reviewers.discordId,
    discordUsername: reviewers.discordUsername,
    discordAvatar: reviewers.discordAvatar,
    creditAnonymized: reviewers.creditAnonymized,
    deletedAt: reviewers.deletedAt
};

export class ReviewsService {
    public constructor(
        private readonly database: Database,
        private readonly notifier: Notifier,
        private readonly storage: ObjectStorage
    ) {}

    public async queue(query: PaginationQuery, reviewer?: UserActor): Promise<Page<ReviewQueueItem>> {
        const deptFilter = await this.departmentClause(reviewer);
        if (deptFilter === "empty") {
            return createPage([], 0, query);
        }
        const pending = eq(submissions.status, SubmissionStatus.PendingReview);
        const whereClause = deptFilter === null ? pending : (and(pending, deptFilter) ?? pending);
        return this.listItems(whereClause, [asc(submissions.createdAt), asc(submissions.id)], query);
    }

    public async history(query: ReviewHistoryQuery, reviewer?: UserActor): Promise<Page<ReviewQueueItem>> {
        const deptFilter = await this.departmentClause(reviewer);
        if (deptFilter === "empty") {
            return createPage([], 0, query);
        }
        const conditions: SQL[] = [];
        if (deptFilter !== null) {
            conditions.push(deptFilter);
        }
        if (query.status !== undefined) {
            conditions.push(eq(submissions.status, query.status));
        }
        const trimmedSearch = query.search?.trim() ?? "";
        if (trimmedSearch.length > 0) {
            const escaped = trimmedSearch.replace(/[\\%_]/gu, "\\$&");
            const pattern = `%${escaped}%`;
            const searchMatch = or(
                ilike(shots.shotCode, pattern),
                ilike(shots.title, pattern),
                ilike(users.discordUsername, pattern),
                ilike(reviewers.discordUsername, pattern)
            );
            if (searchMatch !== undefined) {
                conditions.push(searchMatch);
            }
        }
        const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
        return this.listItems(
            whereClause,
            [sql`COALESCE(${submissions.reviewedAt}, ${submissions.createdAt}) DESC`, desc(submissions.createdAt), desc(submissions.id)],
            query
        );
    }

    private async departmentClause(reviewer?: UserActor): Promise<SQL | null | "empty"> {
        if (reviewer === undefined || hasAtLeast(reviewer.role, Role.Admin)) {
            return null;
        }
        const deptRows = await this.database.select().from(departments);
        const supervisedDepts = deptRows.filter((d) => reviewer.specialties.some((s) => d.supervisorSpecialties.includes(s)));
        const supervisedIds = supervisedDepts.map((d) => d.id);
        const supervisedSlugs = new Set(supervisedDepts.map((d) => d.slug));
        const supervisedShotTypes = departmentDefinitions.filter((def) => supervisedSlugs.has(def.slug)).flatMap((def) => def.shotTypes);
        if (supervisedIds.length === 0 && supervisedShotTypes.length === 0) {
            return "empty";
        }
        if (supervisedIds.length > 0 && supervisedShotTypes.length > 0) {
            return (
                or(
                    inArray(shots.departmentId, supervisedIds),
                    and(isNull(shots.departmentId), inArray(shots.shotType, supervisedShotTypes))
                ) ?? null
            );
        }
        return supervisedIds.length > 0
            ? inArray(shots.departmentId, supervisedIds)
            : (and(isNull(shots.departmentId), inArray(shots.shotType, supervisedShotTypes)) ?? null);
    }

    private async listItems(whereClause: SQL | undefined, orderBy: SQL[], query: PaginationQuery): Promise<Page<ReviewQueueItem>> {
        const [rows, totals] = await Promise.all([
            this.database
                .select({
                    submission: submissions,
                    shot: shots,
                    contributor: contributorColumns,
                    reviewer: reviewerColumns
                })
                .from(submissions)
                .innerJoin(shots, eq(shots.id, submissions.shotId))
                .leftJoin(users, eq(users.id, submissions.contributorId))
                .leftJoin(reviewers, eq(reviewers.id, submissions.reviewedBy))
                .where(whereClause)
                .orderBy(...orderBy)
                .limit(query.perPage)
                .offset(offsetOf(query)),
            this.database
                .select({ total: count() })
                .from(submissions)
                .innerJoin(shots, eq(shots.id, submissions.shotId))
                .leftJoin(users, eq(users.id, submissions.contributorId))
                .leftJoin(reviewers, eq(reviewers.id, submissions.reviewedBy))
                .where(whereClause)
        ]);

        const enabled = this.storage.isEnabled(StorageBucket.Deliverables);
        const items = await Promise.all(
            rows.map(async (row) => {
                const primaryKey = row.submission.videoKey ?? row.submission.blendKey;
                const folderPath =
                    primaryKey !== null && primaryKey.includes("/") ? primaryKey.slice(0, primaryKey.lastIndexOf("/")) : "Pending";
                const vaultUrl =
                    primaryKey !== null && this.storage.getVaultFolderUrl
                        ? this.storage.getVaultFolderUrl(StorageBucket.Deliverables, folderPath)
                        : null;
                return {
                    ...row,
                    videoUrl:
                        enabled && row.submission.videoKey !== null
                            ? await this.storage.createDownloadUrl(StorageBucket.Deliverables, row.submission.videoKey)
                            : null,
                    blendUrl:
                        enabled && row.submission.blendKey !== null
                            ? await this.storage.createDownloadUrl(StorageBucket.Deliverables, row.submission.blendKey)
                            : null,
                    vaultUrl,
                    captionsUrl:
                        enabled && row.submission.videoKey !== null && row.submission.captionsKey !== null
                            ? submissionCaptionsPath(row.submission.id)
                            : null
                };
            })
        );
        return createPage(items, totals[0]?.total ?? 0, query);
    }

    public async review(
        reviewer: UserActor,
        submissionId: string,
        decision: ReviewDecision,
        notes: string | null
    ): Promise<SubmissionRecord> {
        const { submission, shot } = await this.database.transaction(async (transaction) => {
            const [current] = await transaction.select().from(submissions).where(eq(submissions.id, submissionId)).limit(1).for("update");
            if (current === undefined) {
                throw new NotFoundError("Submission");
            }
            if (current.status !== SubmissionStatus.PendingReview) {
                throw new ConflictError("This submission has already been reviewed.", ErrorCode.SubmissionNotPending);
            }
            const [lockedShot] = await transaction.select().from(shots).where(eq(shots.id, current.shotId)).limit(1).for("update");
            if (lockedShot === undefined) {
                throw new NotFoundError("Shot");
            }

            if (!hasAtLeast(reviewer.role, Role.Admin)) {
                // review authority is scoped to the shot's department
                const [dept] = await transaction
                    .select({ supervisorSpecialties: departments.supervisorSpecialties })
                    .from(departments)
                    .where(
                        lockedShot.departmentId !== null
                            ? eq(departments.id, lockedShot.departmentId)
                            : eq(departments.slug, shotTypeToDepartment[lockedShot.shotType])
                    )
                    .limit(1);

                if (dept === undefined || !reviewer.specialties.some((s) => dept.supervisorSpecialties.includes(s))) {
                    throw new ForbiddenError(
                        "You are not authorized to review tasks for this department.",
                        ErrorCode.UnauthorizedDepartment
                    );
                }
            }

            const approved = decision === ReviewDecision.Approved;
            let videoKey = current.videoKey;
            let blendKey = current.blendKey;
            let captionsKey = current.captionsKey;

            if (approved) {
                // promote approved deliverables from pending to affirmed vault
                const promoteKey = (key: string): string => {
                    if (key.startsWith(deliverableVaultPendingPrefix)) {
                        return `${deliverableVaultAffirmedPrefix}${key.slice(deliverableVaultPendingPrefix.length)}`;
                    }
                    if (key.startsWith("Pending/")) {
                        return `${deliverableVaultAffirmedPrefix}${key.slice("Pending/".length)}`;
                    }
                    return `${deliverableVaultAffirmedPrefix}${key}`;
                };
                if (current.videoKey !== null) {
                    videoKey = promoteKey(current.videoKey);
                }
                if (current.blendKey !== null) {
                    blendKey = promoteKey(current.blendKey);
                }
                if (current.captionsKey !== null) {
                    captionsKey = promoteKey(current.captionsKey);
                }

                if (typeof this.storage.moveObject === "function" && this.storage.isEnabled(StorageBucket.Deliverables)) {
                    if (current.videoKey !== null && videoKey !== null) {
                        await this.storage.moveObject(StorageBucket.Deliverables, current.videoKey, videoKey);
                    }
                    if (current.blendKey !== null && blendKey !== null) {
                        await this.storage.moveObject(StorageBucket.Deliverables, current.blendKey, blendKey);
                    }
                    if (current.captionsKey !== null && captionsKey !== null) {
                        await this.storage.moveObject(StorageBucket.Deliverables, current.captionsKey, captionsKey);
                    }
                }
                // external API previews reference the video by storage key; keep them pointing at the moved object
                if (current.videoKey !== null && videoKey !== null && videoKey !== current.videoKey) {
                    await transaction
                        .update(taskPreviews)
                        .set({ storageKey: videoKey })
                        .where(eq(taskPreviews.storageKey, current.videoKey));
                    await transaction
                        .update(externalUploads)
                        .set({ storageKey: videoKey })
                        .where(eq(externalUploads.storageKey, current.videoKey));
                }
            }

            const [updated] = await transaction
                .update(submissions)
                .set({
                    status: approved ? SubmissionStatus.Approved : SubmissionStatus.RevisionRequested,
                    supervisorNotes: notes,
                    reviewedBy: reviewer.userId,
                    reviewedAt: new Date(),
                    ...(approved ? { videoKey, blendKey, captionsKey } : {})
                })
                .where(eq(submissions.id, submissionId))
                .returning();
            await transaction
                .update(shots)
                .set(
                    approved
                        ? { status: ShotStatus.Approved, deadlineAt: null }
                        : { status: ShotStatus.Claimed, deadlineAt: ShotsService.revisionDeadline(lockedShot.deadlineAt) }
                )
                .where(eq(shots.id, lockedShot.id));
            if (updated === undefined) {
                throw new NotFoundError("Submission");
            }
            return { submission: updated, shot: lockedShot };
        });

        const [contributor] = await this.database
            .select({ discordId: users.discordId, discordUsername: users.discordUsername })
            .from(users)
            .where(eq(users.id, submission.contributorId))
            .limit(1);
        this.notifier.notify({
            type: NotificationType.SubmissionReviewed,
            shot: shotReferenceOf(shot),
            submissionId: submission.id,
            version: submission.version,
            decision,
            contributor: contributor === undefined ? { discordId: null, username: "Unknown" } : personOfUser(contributor),
            reviewer: personOfActor(reviewer),
            notes
        });
        return submission;
    }
}
