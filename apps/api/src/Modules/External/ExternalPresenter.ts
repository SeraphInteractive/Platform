import { desc, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";
import { avatarUrlOf } from "../Users/UserPresenter.js";
import { ShotStatus, SubmissionStatus, TaskStatus } from "../../Domain/Enums.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import {
    entities,
    shots as shotsTable,
    submissions,
    taskComments,
    taskPreviews,
    users,
    type ShotRecord,
    type TaskCommentRecord,
    type TaskPreviewRecord
} from "../../Infrastructure/Database/Schema.js";
import { StorageBucket, type ObjectStorage } from "../../Infrastructure/Storage/ObjectStorage.js";
import { seniorPriorityTiers } from "../Shots/DeliverablePolicy.js";
import { effectiveTaskStatusOf } from "./ExternalTaskStatus.js";
import type { ExternalPrincipal } from "./ExternalTypes.js";
import type { actorSchema, commentSchema, previewSchema, TaskAction, taskSchema } from "./ExternalSchemas.js";

export type ActorView = z.infer<typeof actorSchema>;
export type PreviewView = z.infer<typeof previewSchema>;
export type TaskView = z.infer<typeof taskSchema>;
export type CommentView = z.infer<typeof commentSchema>;

/** Download URLs are valid for an hour; reported expiry leaves a safety margin. */
const signedUrlLifetimeMs = 55 * 60 * 1000;

export function allowedTransitionsOf(principal: ExternalPrincipal, status: TaskStatus): TaskStatus[] {
    const write = principal.scopes.has("tasks:write");
    const review = write && principal.scopes.has("tasks:review") && principal.user !== null;
    switch (status) {
        case TaskStatus.Available:
            return write ? [TaskStatus.Claimed] : [];
        case TaskStatus.Claimed:
        case TaskStatus.Retake:
            return write ? [TaskStatus.Available, TaskStatus.Submitted] : [];
        case TaskStatus.Submitted:
            return review ? [TaskStatus.Approved, TaskStatus.Retake] : [];
        default:
            return [];
    }
}

export function allowedActionsOf(principal: ExternalPrincipal, status: TaskStatus): TaskAction[] {
    const write = principal.scopes.has("tasks:write");
    if (!write) {
        return [];
    }
    const canAssign = principal.user === null || hasAtLeast(principal.user.role, Role.Supervisor);
    const canReview = principal.scopes.has("tasks:review") && principal.user !== null;
    switch (status) {
        case TaskStatus.Available:
            return canAssign ? ["claim", "assign"] : ["claim"];
        case TaskStatus.Claimed:
        case TaskStatus.Retake:
            return canAssign ? ["assign", "release", "submit"] : ["release", "submit"];
        case TaskStatus.Submitted:
            return canReview ? ["approve", "request-revision"] : [];
        default:
            return [];
    }
}

export function previewKindOf(contentType: string): "image" | "video" | "document" {
    if (contentType.startsWith("image/")) {
        return "image";
    }
    return contentType.startsWith("video/") ? "video" : "document";
}

/** Maps database rows onto the public representation. Never exposes storage keys or internal identifiers. */
export class ExternalPresenter {
    public constructor(
        private readonly database: Database,
        private readonly storage: ObjectStorage
    ) {}

    public async previews(rows: readonly TaskPreviewRecord[]): Promise<PreviewView[]> {
        const expiresAt = new Date(Date.now() + signedUrlLifetimeMs).toISOString();
        return Promise.all(
            rows.map(async (row) => ({
                id: row.id,
                taskId: row.shotId,
                kind: row.kind,
                fileName: row.fileName,
                contentType: row.contentType,
                sizeBytes: row.sizeBytes,
                sha256: row.sha256,
                width: null,
                height: null,
                durationSeconds: null,
                url: await this.storage.createDownloadUrl(StorageBucket.Deliverables, row.storageKey, row.fileName),
                thumbnailUrl: null,
                expiresAt,
                uploadedBy: {
                    type: row.uploadedByUserId === null ? ("integration" as const) : ("user" as const),
                    id: row.uploadedByUserId ?? row.uploadedByClientId,
                    displayName: row.uploadedByName,
                    onBehalfOf:
                        row.onBehalfOfExternalId === null || row.onBehalfOfName === null
                            ? null
                            : { externalId: row.onBehalfOfExternalId, displayName: row.onBehalfOfName }
                },
                commentId: row.commentId,
                createdAt: row.createdAt.toISOString()
            }))
        );
    }

    public async comments(rows: readonly TaskCommentRecord[]): Promise<CommentView[]> {
        if (rows.length === 0) {
            return [];
        }
        const attachments = await this.database
            .select()
            .from(taskPreviews)
            .where(
                inArray(
                    taskPreviews.commentId,
                    rows.map((row) => row.id)
                )
            )
            .orderBy(taskPreviews.createdAt, taskPreviews.id);
        const views = await this.previews(attachments);
        return rows.map((row) => ({
            id: row.id,
            taskId: row.shotId,
            author: {
                type: row.authorUserId === null ? ("integration" as const) : ("user" as const),
                id: row.authorUserId ?? row.authorClientId,
                displayName: row.authorName,
                onBehalfOf:
                    row.onBehalfOfExternalId === null || row.onBehalfOfName === null
                        ? null
                        : { externalId: row.onBehalfOfExternalId, displayName: row.onBehalfOfName }
            },
            body: row.body,
            attachments: views.filter((view) => view.commentId === row.id),
            source: row.source,
            createdAt: row.createdAt.toISOString()
        }));
    }

    public async tasks(principal: ExternalPrincipal, shotRows: readonly ShotRecord[]): Promise<TaskView[]> {
        if (shotRows.length === 0) {
            return [];
        }
        const shotIds = shotRows.map((shot) => shot.id);
        const claimerIds = [...new Set(shotRows.map((shot) => shot.claimedBy).filter((id): id is string => id !== null))];
        const entityIds = [...new Set(shotRows.map((shot) => shot.entityId).filter((id): id is string => id !== null))];
        const [claimers, entityRows, previewCounts, commentCounts, latest, latestReviewed] = await Promise.all([
            claimerIds.length === 0
                ? Promise.resolve([])
                : this.database
                      .select({
                          id: users.id,
                          username: users.discordUsername,
                          discordId: users.discordId,
                          avatar: users.discordAvatar,
                          creditAnonymized: users.creditAnonymized,
                          deletedAt: users.deletedAt
                      })
                      .from(users)
                      .where(inArray(users.id, claimerIds)),
            entityIds.length === 0
                ? Promise.resolve([])
                : this.database
                      .select({ id: entities.id, type: entities.entityTypeId, name: entities.name })
                      .from(entities)
                      .where(inArray(entities.id, entityIds)),
            this.database
                .select({ shotId: taskPreviews.shotId, total: sql<number>`count(*)::int` })
                .from(taskPreviews)
                .where(inArray(taskPreviews.shotId, shotIds))
                .groupBy(taskPreviews.shotId),
            this.database
                .select({ shotId: taskComments.shotId, total: sql<number>`count(*)::int` })
                .from(taskComments)
                .where(inArray(taskComments.shotId, shotIds))
                .groupBy(taskComments.shotId),
            this.database
                .selectDistinctOn([taskPreviews.shotId])
                .from(taskPreviews)
                .where(inArray(taskPreviews.shotId, shotIds))
                .orderBy(taskPreviews.shotId, desc(taskPreviews.createdAt), desc(taskPreviews.id)),
            this.database
                .selectDistinctOn([submissions.shotId], {
                    shotId: submissions.shotId,
                    status: submissions.status,
                    contributorId: submissions.contributorId,
                    createdAt: submissions.createdAt,
                    supervisorNotes: submissions.supervisorNotes
                })
                .from(submissions)
                .where(inArray(submissions.shotId, shotIds))
                .orderBy(submissions.shotId, desc(submissions.version))
        ]);
        const claimerById = new Map(claimers.map((claimer) => [claimer.id, claimer]));
        const entityById = new Map(entityRows.map((row) => [row.id, row]));
        const previewCountById = new Map(previewCounts.map((row) => [row.shotId, row.total]));
        const commentCountById = new Map(commentCounts.map((row) => [row.shotId, row.total]));
        const latestSubmissionById = new Map(latestReviewed.map((row) => [row.shotId, row]));
        const reviewNoteById = new Map(
            latestReviewed
                .filter((row) => row.status !== SubmissionStatus.PendingReview && row.supervisorNotes !== null)
                .map((row) => [row.shotId, row.supervisorNotes])
        );
        const latestViews = new Map((await this.previews(latest)).map((view) => [view.taskId, view]));
        const now = Date.now();
        const mediaEnabled = this.storage.isEnabled(StorageBucket.Media);
        const deliverablesEnabled = this.storage.isEnabled(StorageBucket.Deliverables);
        const referenceExpiry = new Date(now + signedUrlLifetimeMs).toISOString();

        return Promise.all(
            shotRows.map(async (shot) => {
                const claimer = shot.claimedBy === null ? undefined : claimerById.get(shot.claimedBy);
                const entity = shot.entityId === null ? null : (entityById.get(shot.entityId) ?? null);
                const effectiveStatus = effectiveTaskStatusOf(shot, latestSubmissionById.get(shot.id));
                const referenceImages = mediaEnabled
                    ? await Promise.all(
                          (shot.imageKeys ?? []).map(async (key) => ({
                              url: await this.storage.createDownloadUrl(StorageBucket.Media, key),
                              expiresAt: referenceExpiry
                          }))
                      )
                    : [];
                const starterFileUrl =
                    deliverablesEnabled && shot.starterFileKey !== null
                        ? await this.storage.createDownloadUrl(StorageBucket.Deliverables, shot.starterFileKey)
                        : null;
                const locked =
                    shot.status === ShotStatus.Available &&
                    shot.seniorPriorityUntil !== null &&
                    shot.seniorPriorityUntil.getTime() > now &&
                    seniorPriorityTiers.has(shot.difficultyTier);
                return {
                    id: shot.id,
                    key: shot.shotCode,
                    projectId: shot.projectId ?? "",
                    sceneId: shot.sceneId,
                    sceneNumber: shot.sceneNumber,
                    entityId: shot.entityId,
                    entity,
                    title: shot.title,
                    description: shot.description,
                    taskType: shot.shotType,
                    departmentId: shot.departmentId,
                    status: effectiveStatus,
                    difficulty: shot.difficultyTier,
                    assignee:
                        claimer === undefined
                            ? null
                            : {
                                  id: claimer.id,
                                  username:
                                      claimer.deletedAt !== null || claimer.creditAnonymized
                                          ? claimer.creditAnonymized
                                              ? "Anonymous contributor"
                                              : "Deleted user"
                                          : claimer.username,
                                  avatarUrl:
                                      claimer.deletedAt !== null || claimer.creditAnonymized
                                          ? null
                                          : avatarUrlOf(claimer.discordId, claimer.avatar)
                              },
                    claimedAt: shot.claimedAt?.toISOString() ?? null,
                    deadlineAt: shot.deadlineAt?.toISOString() ?? null,
                    seniorLockedUntil: locked ? (shot.seniorPriorityUntil?.toISOString() ?? null) : null,
                    referenceImages,
                    starterFileName: shot.starterFileName,
                    starterFileUrl,
                    latestReviewNote: reviewNoteById.get(shot.id) ?? null,
                    previewCount: previewCountById.get(shot.id) ?? 0,
                    latestPreview: latestViews.get(shot.id) ?? null,
                    commentCount: commentCountById.get(shot.id) ?? 0,
                    allowedTransitions: allowedTransitionsOf(principal, effectiveStatus),
                    allowedActions: allowedActionsOf(principal, effectiveStatus),
                    version: shot.version,
                    createdAt: shot.createdAt.toISOString(),
                    updatedAt: shot.updatedAt.toISOString(),
                    deletedAt: null
                };
            })
        );
    }

    /** Compact task state embedded in webhook payloads (no signed URLs). */
    public async summary(shotId: string): Promise<Record<string, unknown> | null> {
        const [[shot], [latest]] = await Promise.all([
            this.database.select().from(shotsTable).where(eq(shotsTable.id, shotId)).limit(1),
            this.database
                .select({ status: submissions.status, contributorId: submissions.contributorId, createdAt: submissions.createdAt })
                .from(submissions)
                .where(eq(submissions.shotId, shotId))
                .orderBy(desc(submissions.version))
                .limit(1)
        ]);
        if (shot === undefined) {
            return null;
        }
        return {
            id: shot.id,
            key: shot.shotCode,
            projectId: shot.projectId,
            sceneId: shot.sceneId,
            sceneNumber: shot.sceneNumber,
            entityId: shot.entityId,
            title: shot.title,
            taskType: shot.shotType,
            departmentId: shot.departmentId,
            status: effectiveTaskStatusOf(shot, latest ?? null),
            difficulty: shot.difficultyTier,
            assigneeId: shot.claimedBy,
            claimedAt: shot.claimedAt?.toISOString() ?? null,
            deadlineAt: shot.deadlineAt?.toISOString() ?? null,
            version: shot.version,
            updatedAt: shot.updatedAt.toISOString()
        };
    }
}
