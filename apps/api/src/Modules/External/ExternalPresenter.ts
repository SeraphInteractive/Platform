import { desc, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";
import { avatarUrlOf } from "../Users/UserPresenter.js";
import { ShotStatus } from "../../Domain/Enums.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import {
    shots as shotsTable,
    taskComments,
    taskPreviews,
    users,
    type ShotRecord,
    type TaskCommentRecord,
    type TaskPreviewRecord
} from "../../Infrastructure/Database/Schema.js";
import { StorageBucket, type ObjectStorage } from "../../Infrastructure/Storage/ObjectStorage.js";
import { seniorPriorityTiers } from "../Shots/DeliverablePolicy.js";
import type { ExternalPrincipal } from "./ExternalTypes.js";
import type { actorSchema, commentSchema, previewSchema, taskSchema } from "./ExternalSchemas.js";

export type ActorView = z.infer<typeof actorSchema>;
export type PreviewView = z.infer<typeof previewSchema>;
export type TaskView = z.infer<typeof taskSchema>;
export type CommentView = z.infer<typeof commentSchema>;

/** Download URLs are valid for an hour; reported expiry leaves a safety margin. */
const signedUrlLifetimeMs = 55 * 60 * 1000;

export function allowedTransitionsOf(principal: ExternalPrincipal, status: ShotStatus): ShotStatus[] {
    const write = principal.scopes.has("tasks:write");
    const review = write && principal.scopes.has("tasks:review") && principal.user !== null;
    switch (status) {
        case ShotStatus.Available:
            return write ? [ShotStatus.Claimed] : [];
        case ShotStatus.Claimed:
            return write ? [ShotStatus.Available, ShotStatus.Submitted] : [];
        case ShotStatus.Submitted:
            return review ? [ShotStatus.Approved, ShotStatus.Claimed] : [];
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
        const [claimers, previewCounts, commentCounts, latest] = await Promise.all([
            claimerIds.length === 0
                ? Promise.resolve([])
                : this.database
                      .select({ id: users.id, username: users.discordUsername, discordId: users.discordId, avatar: users.discordAvatar })
                      .from(users)
                      .where(inArray(users.id, claimerIds)),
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
                .orderBy(taskPreviews.shotId, desc(taskPreviews.createdAt), desc(taskPreviews.id))
        ]);
        const claimerById = new Map(claimers.map((claimer) => [claimer.id, claimer]));
        const previewCountById = new Map(previewCounts.map((row) => [row.shotId, row.total]));
        const commentCountById = new Map(commentCounts.map((row) => [row.shotId, row.total]));
        const latestViews = new Map((await this.previews(latest)).map((view) => [view.taskId, view]));
        const now = Date.now();
        const mediaEnabled = this.storage.isEnabled(StorageBucket.Media);
        const referenceExpiry = new Date(now + signedUrlLifetimeMs).toISOString();

        return Promise.all(
            shotRows.map(async (shot) => {
                const claimer = shot.claimedBy === null ? undefined : claimerById.get(shot.claimedBy);
                const referenceImages = mediaEnabled
                    ? await Promise.all(
                          (shot.imageKeys ?? []).map(async (key) => ({
                              url: await this.storage.createDownloadUrl(StorageBucket.Media, key),
                              expiresAt: referenceExpiry
                          }))
                      )
                    : [];
                const locked =
                    shot.status === ShotStatus.Available &&
                    shot.seniorPriorityUntil !== null &&
                    shot.seniorPriorityUntil.getTime() > now &&
                    seniorPriorityTiers.has(shot.difficultyTier);
                return {
                    id: shot.id,
                    key: shot.shotCode,
                    projectId: shot.projectId ?? "",
                    sceneId: shot.sceneId ?? "",
                    sceneNumber: shot.sceneNumber,
                    title: shot.title,
                    description: shot.description,
                    taskType: shot.shotType,
                    departmentId: shot.departmentId,
                    status: shot.status,
                    difficulty: shot.difficultyTier,
                    assignee:
                        claimer === undefined
                            ? null
                            : { id: claimer.id, username: claimer.username, avatarUrl: avatarUrlOf(claimer.discordId, claimer.avatar) },
                    claimedAt: shot.claimedAt?.toISOString() ?? null,
                    deadlineAt: shot.deadlineAt?.toISOString() ?? null,
                    seniorLockedUntil: locked ? (shot.seniorPriorityUntil?.toISOString() ?? null) : null,
                    referenceImages,
                    previewCount: previewCountById.get(shot.id) ?? 0,
                    latestPreview: latestViews.get(shot.id) ?? null,
                    commentCount: commentCountById.get(shot.id) ?? 0,
                    allowedTransitions: allowedTransitionsOf(principal, shot.status),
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
        const [shot] = await this.database.select().from(shotsTable).where(eq(shotsTable.id, shotId)).limit(1);
        if (shot === undefined) {
            return null;
        }
        return {
            id: shot.id,
            key: shot.shotCode,
            projectId: shot.projectId,
            sceneId: shot.sceneId,
            sceneNumber: shot.sceneNumber,
            title: shot.title,
            taskType: shot.shotType,
            departmentId: shot.departmentId,
            status: shot.status,
            difficulty: shot.difficultyTier,
            assigneeId: shot.claimedBy,
            claimedAt: shot.claimedAt?.toISOString() ?? null,
            deadlineAt: shot.deadlineAt?.toISOString() ?? null,
            version: shot.version,
            updatedAt: shot.updatedAt.toISOString()
        };
    }
}
