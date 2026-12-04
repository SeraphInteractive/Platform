import { departmentDefinitions, shotTypeToDepartment } from "@platform/contracts";
import { and, asc, count, eq, inArray, isNull, or } from "drizzle-orm";
import { ConflictError, ErrorCode, ForbiddenError, NotFoundError } from "../../Common/Errors/ApplicationError.js";
import { createPage, offsetOf, type Page, type PaginationQuery } from "../../Common/Http/Schemas.js";
import type { UserActor } from "../../Common/Security/Principal.js";
import { ReviewDecision, ShotStatus, SubmissionStatus } from "../../Domain/Enums.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import {
    departments,
    shots,
    submissions,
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
import { deliverableVaultAffirmedPrefix, deliverableVaultPendingPrefix } from "./DeliverablePolicy.js";
import { ShotsService } from "./ShotsService.js";
import type { WorkspaceService } from "../Workspace/WorkspaceService.js";

export interface ReviewQueueItem {
    readonly submission: SubmissionRecord;
    readonly shot: ShotRecord;
    readonly contributor: Pick<UserRecord, "id" | "discordId" | "discordUsername" | "discordAvatar"> | null;
    readonly videoUrl: string | null;
    readonly blendUrl: string | null;
    readonly checkpointPath?: string | null;
    readonly vaultUrl: string | null;
}

export class ReviewsService {
    public constructor(
        private readonly database: Database,
        private readonly notifier: Notifier,
        private readonly storage: ObjectStorage,
        private readonly workspaceService?: WorkspaceService
    ) {}

    public async queue(query: PaginationQuery, reviewer?: UserActor): Promise<Page<ReviewQueueItem>> {
        const pending = eq(submissions.status, SubmissionStatus.PendingReview);
        let whereClause = pending;
        if (reviewer !== undefined && !hasAtLeast(reviewer.role, Role.Admin)) {
            const deptRows = await this.database.select().from(departments);
            const supervisedDepts = deptRows.filter((d) => reviewer.specialties.some((s) => d.supervisorSpecialties.includes(s)));
            const supervisedIds = supervisedDepts.map((d) => d.id);
            const supervisedSlugs = new Set(supervisedDepts.map((d) => d.slug));
            const supervisedShotTypes = departmentDefinitions
                .filter((def) => supervisedSlugs.has(def.slug))
                .flatMap((def) => def.shotTypes);
            if (supervisedIds.length === 0 && supervisedShotTypes.length === 0) {
                return createPage([], 0, query);
            }
            const deptFilter =
                supervisedIds.length > 0 && supervisedShotTypes.length > 0
                    ? or(
                          inArray(shots.departmentId, supervisedIds),
                          and(isNull(shots.departmentId), inArray(shots.shotType, supervisedShotTypes))
                      )
                    : supervisedIds.length > 0
                      ? inArray(shots.departmentId, supervisedIds)
                      : and(isNull(shots.departmentId), inArray(shots.shotType, supervisedShotTypes));
            whereClause = and(pending, deptFilter) ?? pending;
        }

        const [rows, totals] = await Promise.all([
            this.database
                .select({
                    submission: submissions,
                    shot: shots,
                    contributor: {
                        id: users.id,
                        discordId: users.discordId,
                        discordUsername: users.discordUsername,
                        discordAvatar: users.discordAvatar
                    }
                })
                .from(submissions)
                .innerJoin(shots, eq(shots.id, submissions.shotId))
                .leftJoin(users, eq(users.id, submissions.contributorId))
                .where(whereClause)
                .orderBy(asc(submissions.createdAt), asc(submissions.id))
                .limit(query.perPage)
                .offset(offsetOf(query)),
            this.database.select({ total: count() }).from(submissions).innerJoin(shots, eq(shots.id, submissions.shotId)).where(whereClause)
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
                let checkpointPath: string | null = null;
                let checkpointBlendUrl: string | null = null;
                if (row.submission.checkpointId !== null && this.workspaceService !== undefined) {
                    const cp = await this.workspaceService.getCheckpointBlendDownload(row.submission.checkpointId);
                    if (cp !== null) {
                        checkpointPath = cp.path;
                        checkpointBlendUrl = cp.url;
                    }
                }
                return {
                    ...row,
                    videoUrl:
                        enabled && row.submission.videoKey !== null
                            ? await this.storage.createDownloadUrl(StorageBucket.Deliverables, row.submission.videoKey)
                            : null,
                    blendUrl:
                        enabled && row.submission.blendKey !== null
                            ? await this.storage.createDownloadUrl(StorageBucket.Deliverables, row.submission.blendKey)
                            : enabled
                              ? checkpointBlendUrl
                              : null,
                    checkpointPath,
                    vaultUrl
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

                if (typeof this.storage.moveObject === "function" && this.storage.isEnabled(StorageBucket.Deliverables)) {
                    if (current.videoKey !== null && videoKey !== null) {
                        await this.storage.moveObject(StorageBucket.Deliverables, current.videoKey, videoKey);
                    }
                    if (current.blendKey !== null && blendKey !== null) {
                        await this.storage.moveObject(StorageBucket.Deliverables, current.blendKey, blendKey);
                    }
                }
            }

            const [updated] = await transaction
                .update(submissions)
                .set({
                    status: approved ? SubmissionStatus.Approved : SubmissionStatus.RevisionRequested,
                    supervisorNotes: notes,
                    reviewedBy: reviewer.userId,
                    reviewedAt: new Date(),
                    ...(approved ? { videoKey, blendKey } : {})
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
