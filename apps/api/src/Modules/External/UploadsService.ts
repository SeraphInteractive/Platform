import { randomUUID, createHash } from "node:crypto";
import { and, count, desc, eq, inArray, lt, ne, or, sql, sum, type SQL } from "drizzle-orm";
import {
    ApplicationError,
    ConflictError,
    ErrorCode,
    ForbiddenError,
    NotFoundError,
    PayloadTooLargeError,
    ServiceUnavailableError,
    UnprocessableError
} from "../../Common/Errors/ApplicationError.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";
import { ShotStatus } from "../../Domain/Enums.js";
import type { Database, Transaction } from "../../Infrastructure/Database/Database.js";
import {
    externalUploads,
    taskPreviews,
    type ExternalUploadRecord,
    type ShotRecord,
    type TaskCommentRecord,
    type TaskPreviewRecord
} from "../../Infrastructure/Database/Schema.js";
import { StorageBucket, type ObjectStorage } from "../../Infrastructure/Storage/ObjectStorage.js";
import type { ApplicationConfiguration } from "../../Configuration/ApplicationConfiguration.js";
import { deliverablePrefix } from "../Shots/DeliverablePolicy.js";
import { findUnsupportedVideoCodec, matchesContentType } from "../Uploads/MagicBytes.js";
import type { CursorCodec } from "./Cursor.js";
import { insertComment, type OnBehalfOfInput } from "./CommentRecords.js";
import { assertScopes } from "./ExternalGuards.js";
import { pageOf, type Paged } from "./ExternalHttp.js";
import { previewKindOf, type ExternalPresenter, type PreviewView } from "./ExternalPresenter.js";
import type { ExternalPrincipal } from "./ExternalTypes.js";
import type { TasksService } from "./TasksService.js";
import type { WebhooksService } from "./WebhooksService.js";

export const uploadContentTypes: Readonly<Record<string, readonly string[]>> = {
    "image/png": [".png"],
    "image/jpeg": [".jpg", ".jpeg"],
    "image/webp": [".webp"],
    "image/gif": [".gif"],
    "video/mp4": [".mp4", ".m4v"],
    "video/webm": [".webm"],
    "video/quicktime": [".mov"],
    "application/pdf": [".pdf"]
};

const sessionLifetimeMs = 24 * 60 * 60 * 1000;
const maxOpenSessions = 50;
const maxUnattachedBytes = 20 * 1024 ** 3;
const scanBytes = 1024 * 1024;
const maxInMemoryHashBytes = 64 * 1024 * 1024;
const expiredRetentionMs = 7 * 24 * 60 * 60 * 1000;
const eicarSignature = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
const uploadPrefix = "Project Stairway/External Uploads";

export interface UploadView {
    id: string;
    status: ExternalUploadRecord["status"];
    fileName: string;
    contentType: string;
    sizeBytes: number;
    rejectionReason: string | null;
    upload: { method: "PUT"; url: string; headers: Record<string, string>; expiresAt: string } | null;
    expiresAt: string;
    createdAt: string;
}

export interface CreateUploadInput {
    readonly fileName: string;
    readonly contentType: string;
    readonly sizeBytes: number;
    readonly sha256?: string | undefined;
    readonly taskId?: string | undefined;
}

export interface PreparedAttachment {
    readonly upload: ExternalUploadRecord;
    readonly storageKey: string;
    readonly previousKey: string | null;
}

export interface PreviewListQuery {
    readonly limit: number;
    readonly cursor?: string | undefined;
}

export function sanitizeUploadName(fileName: string): string {
    const base = fileName.split(/[/\\]/u).pop() ?? "";
    return base
        .normalize("NFKC")
        .replace(/[^A-Za-z0-9._-]/gu, "_")
        .replace(/\.{2,}/gu, ".")
        .replace(/^[.]+/u, "")
        .slice(-100);
}

function bareContentType(value: string | undefined): string | undefined {
    return value?.split(";")[0]?.trim().toLowerCase();
}

function isPdf(header: Buffer): boolean {
    return header.length >= 5 && header.toString("ascii", 0, 5) === "%PDF-";
}

/** Upload sessions, verification and attaching ready files to tasks as previews. */
export class UploadsService {
    public constructor(
        private readonly database: Database,
        private readonly storage: ObjectStorage,
        private readonly configuration: ApplicationConfiguration,
        private readonly presenter: ExternalPresenter,
        private readonly tasks: TasksService,
        private readonly cursors: CursorCodec,
        private readonly webhooks: WebhooksService
    ) {}

    public async create(principal: ExternalPrincipal, input: CreateUploadInput): Promise<UploadView> {
        const contentType = bareContentType(input.contentType) ?? "";
        const extensions = uploadContentTypes[contentType];
        if (extensions === undefined) {
            throw new UnprocessableError(
                `contentType must be one of ${Object.keys(uploadContentTypes).join(", ")}.`,
                ErrorCode.UnsupportedMediaType,
                [{ path: "body.contentType", message: "unsupported content type" }]
            );
        }
        const fileName = sanitizeUploadName(input.fileName);
        const lower = fileName.toLowerCase();
        if (fileName.length === 0 || !extensions.some((extension) => lower.endsWith(extension))) {
            throw new UnprocessableError(
                `fileName must end with ${extensions.join(", ")} for ${contentType}.`,
                ErrorCode.UnsupportedMediaType,
                [{ path: "body.fileName", message: "extension does not match the content type" }]
            );
        }
        const maximum = this.configuration.storage.deliverableMaxBytes;
        if (input.sizeBytes > maximum) {
            throw new PayloadTooLargeError(`Files can be at most ${maximum} bytes (${Math.round(maximum / (1024 * 1024))} MiB).`);
        }
        if (!this.storage.isEnabled(StorageBucket.Deliverables)) {
            throw new ServiceUnavailableError("File uploads are not configured on this server.");
        }
        let shotId: string | null = null;
        if (input.taskId !== undefined) {
            const shot = await this.tasks.requireShot(principal, input.taskId);
            this.assertCanWork(principal, shot);
            shotId = shot.id;
        }
        const now = new Date();
        const [open] = await this.database
            .select({ total: count() })
            .from(externalUploads)
            .where(
                and(
                    eq(externalUploads.ownerKey, principal.principalKey),
                    inArray(externalUploads.status, ["pending", "processing"]),
                    sql`${externalUploads.expiresAt} > ${now.toISOString()}::timestamptz`
                )
            );
        if ((open?.total ?? 0) >= maxOpenSessions) {
            throw new ApplicationError(
                429,
                ErrorCode.TooManyRequests,
                `At most ${maxOpenSessions} upload sessions may be open at once.`,
                [],
                {
                    "Retry-After": "60"
                }
            );
        }
        const [unattached] = await this.database
            .select({ bytes: sum(externalUploads.sizeBytes) })
            .from(externalUploads)
            .where(
                and(
                    eq(externalUploads.ownerKey, principal.principalKey),
                    eq(externalUploads.status, "ready"),
                    sql`${externalUploads.attachedAt} is null`,
                    sql`${externalUploads.expiresAt} > ${now.toISOString()}::timestamptz`
                )
            );
        if (Number(unattached?.bytes ?? 0) + input.sizeBytes > maxUnattachedBytes) {
            throw new ApplicationError(
                429,
                ErrorCode.TooManyRequests,
                "Too much ready but unattached data. Attach or wait for it to expire.",
                [],
                {
                    "Retry-After": "300"
                }
            );
        }
        const id = randomUUID();
        const storageKey = `${uploadPrefix}/${id}/${fileName}`;
        const [row] = await this.database
            .insert(externalUploads)
            .values({
                id,
                ownerKey: principal.principalKey,
                ownerUserId: principal.user?.id ?? null,
                ownerClientId: principal.client.id,
                shotId,
                fileName,
                contentType,
                sizeBytes: input.sizeBytes,
                sha256: input.sha256?.toLowerCase() ?? null,
                storageKey,
                expiresAt: new Date(now.getTime() + sessionLifetimeMs)
            })
            .returning();
        if (row === undefined) {
            throw new Error("Upload insert returned no row.");
        }
        return this.view(row);
    }

    public async get(principal: ExternalPrincipal, id: string): Promise<UploadView> {
        return this.view(await this.owned(principal, id));
    }

    /** Verifies size, declared content type, magic bytes, checksum and a malware signature scan. */
    public async complete(principal: ExternalPrincipal, id: string): Promise<UploadView> {
        const row = await this.owned(principal, id);
        if (row.status !== "pending") {
            return this.view(row);
        }
        if (row.expiresAt.getTime() < Date.now()) {
            throw new ConflictError("This upload session has expired.", ErrorCode.UploadNotReady);
        }
        const [locked] = await this.database
            .update(externalUploads)
            .set({ status: "processing" })
            .where(and(eq(externalUploads.id, id), eq(externalUploads.status, "pending")))
            .returning();
        if (locked === undefined) {
            return this.get(principal, id);
        }
        try {
            const verdict = await this.verify(locked);
            if (verdict === "missing") {
                await this.database.update(externalUploads).set({ status: "pending" }).where(eq(externalUploads.id, id));
                throw new UnprocessableError("The file has not been uploaded yet.", ErrorCode.UploadMissing, [
                    { path: "path.uploadId", message: "no bytes received" }
                ]);
            }
            if (verdict !== null) {
                await this.storage.deleteObject(StorageBucket.Deliverables, locked.storageKey).catch(() => undefined);
            }
            const [updated] = await this.database
                .update(externalUploads)
                .set(verdict === null ? { status: "ready" } : { status: "rejected", rejectionReason: verdict })
                .where(eq(externalUploads.id, id))
                .returning();
            return await this.view(updated ?? locked);
        } catch (error: unknown) {
            if (!(error instanceof UnprocessableError)) {
                await this.database
                    .update(externalUploads)
                    .set({ status: "pending" })
                    .where(and(eq(externalUploads.id, id), eq(externalUploads.status, "processing")));
            }
            throw error;
        }
    }

    /** Checks every upload and moves videos next to the task's other deliverables so they can be submitted. */
    public async prepareAttachments(
        principal: ExternalPrincipal,
        shot: ShotRecord,
        uploadIds: readonly string[]
    ): Promise<PreparedAttachment[]> {
        if (uploadIds.length === 0) {
            return [];
        }
        if (shot.status !== ShotStatus.Claimed && shot.status !== ShotStatus.Submitted) {
            throw new ConflictError(
                `Previews can only be attached while a task is claimed or submitted; this task is ${shot.status}.`,
                ErrorCode.InvalidStatusTransition
            );
        }
        this.assertCanWork(principal, shot);
        const rows = await this.database
            .select()
            .from(externalUploads)
            .where(and(inArray(externalUploads.id, [...uploadIds]), eq(externalUploads.ownerKey, principal.principalKey)));
        const byId = new Map(rows.map((row) => [row.id, row]));
        const prepared: PreparedAttachment[] = [];
        for (const uploadId of uploadIds) {
            const upload = byId.get(uploadId);
            if (upload === undefined) {
                throw new NotFoundError("Upload");
            }
            if (upload.attachedAt !== null) {
                throw new ConflictError("This upload is already attached.", ErrorCode.UploadAlreadyAttached);
            }
            if (upload.status === "rejected") {
                throw new UnprocessableError("This upload was rejected during verification.", ErrorCode.UploadRejected, [
                    { path: "body.uploadId", code: upload.rejectionReason ?? undefined, message: "upload rejected" }
                ]);
            }
            if (upload.status !== "ready" || upload.expiresAt.getTime() < Date.now()) {
                throw new ConflictError(
                    "The upload is not ready. Complete it and wait until its status is ready.",
                    ErrorCode.UploadNotReady
                );
            }
            if (upload.shotId !== null && upload.shotId !== shot.id) {
                throw new UnprocessableError("This upload was created for a different task.", ErrorCode.ValidationFailed, [
                    { path: "body.uploadId", message: "bound to another task" }
                ]);
            }
            prepared.push(await this.placeFor(shot, upload));
        }
        return prepared;
    }

    /** Marks each upload attached and records its preview, inside the caller's transaction. */
    public async commitAttachments(
        transaction: Transaction,
        principal: ExternalPrincipal,
        shot: ShotRecord,
        prepared: readonly PreparedAttachment[],
        comment: TaskCommentRecord | null,
        onBehalfOf: OnBehalfOfInput | undefined
    ): Promise<TaskPreviewRecord[]> {
        const previews: TaskPreviewRecord[] = [];
        for (const item of prepared) {
            const [claimed] = await transaction
                .update(externalUploads)
                .set({ attachedAt: new Date(), storageKey: item.storageKey, shotId: shot.id })
                .where(and(eq(externalUploads.id, item.upload.id), sql`${externalUploads.attachedAt} is null`))
                .returning({ id: externalUploads.id });
            if (claimed === undefined) {
                throw new ConflictError("This upload is already attached.", ErrorCode.UploadAlreadyAttached);
            }
            const [preview] = await transaction
                .insert(taskPreviews)
                .values({
                    shotId: shot.id,
                    uploadId: item.upload.id,
                    commentId: comment?.id ?? null,
                    kind: previewKindOf(item.upload.contentType),
                    fileName: item.upload.fileName,
                    contentType: item.upload.contentType,
                    sizeBytes: item.upload.sizeBytes,
                    sha256: item.upload.sha256,
                    storageKey: item.storageKey,
                    uploadedByUserId: principal.user?.id ?? null,
                    uploadedByClientId: principal.client.id,
                    uploadedByName: (principal.user?.discordUsername ?? principal.client.name).slice(0, 80),
                    onBehalfOfExternalId: onBehalfOf?.externalId ?? null,
                    onBehalfOfName: onBehalfOf?.displayName ?? null
                })
                .returning();
            if (preview === undefined) {
                throw new Error("Preview insert returned no row.");
            }
            previews.push(preview);
        }
        return previews;
    }

    /** Puts moved objects back after a failed commit. */
    public async rollbackAttachments(prepared: readonly PreparedAttachment[]): Promise<void> {
        for (const item of prepared) {
            if (item.previousKey !== null) {
                await this.storage.moveObject?.(StorageBucket.Deliverables, item.storageKey, item.previousKey).catch(() => undefined);
            }
        }
    }

    public async attachPreview(
        principal: ExternalPrincipal,
        reference: string,
        input: { uploadId: string; comment?: string | undefined; onBehalfOf?: OnBehalfOfInput | undefined }
    ): Promise<{ preview: TaskPreviewRecord; comment: TaskCommentRecord | null; shot: ShotRecord }> {
        const shot = await this.tasks.requireShot(principal, reference);
        if (input.comment !== undefined) {
            assertScopes(principal, "comments:write");
        }
        const prepared = await this.prepareAttachments(principal, shot, [input.uploadId]);
        try {
            const result = await this.database.transaction(async (transaction) => {
                const comment =
                    input.comment === undefined
                        ? null
                        : await insertComment(transaction, principal, shot.id, input.comment, input.onBehalfOf);
                const [preview] = await this.commitAttachments(transaction, principal, shot, prepared, comment, input.onBehalfOf);
                if (preview === undefined) {
                    throw new Error("Preview was not created.");
                }
                return { preview, comment };
            });
            await this.announce(shot, result.preview, result.comment);
            return { ...result, shot };
        } catch (error: unknown) {
            await this.rollbackAttachments(prepared);
            throw error;
        }
    }

    public async announce(shot: ShotRecord, preview: TaskPreviewRecord, comment: TaskCommentRecord | null): Promise<void> {
        const task = await this.presenter.summary(shot.id);
        await this.webhooks
            .emit("preview.attached", shot, {
                task,
                preview: {
                    id: preview.id,
                    taskId: preview.shotId,
                    kind: preview.kind,
                    fileName: preview.fileName,
                    contentType: preview.contentType,
                    sizeBytes: preview.sizeBytes,
                    sha256: preview.sha256,
                    commentId: preview.commentId,
                    createdAt: preview.createdAt.toISOString()
                },
                comment: comment === null ? null : { id: comment.id }
            })
            .catch(() => undefined);
    }

    public async listPreviews(principal: ExternalPrincipal, reference: string, query: PreviewListQuery): Promise<Paged<PreviewView>> {
        const shot = await this.tasks.requireShot(principal, reference);
        const bind = `previews|${principal.principalKey}|${shot.id}`;
        const after = query.cursor === undefined ? null : this.cursors.decode<[string, string]>(query.cursor, bind);
        const keyText = sql<string>`to_char(${taskPreviews.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
        const conditions: (SQL | undefined)[] = [
            eq(taskPreviews.shotId, shot.id),
            after === null
                ? undefined
                : sql`(${taskPreviews.createdAt}, ${taskPreviews.id}) < (${after[0]}::timestamptz, ${after[1]}::uuid)`
        ];
        const rows = await this.database
            .select({ row: taskPreviews, at: keyText })
            .from(taskPreviews)
            .where(and(...conditions))
            .orderBy(desc(taskPreviews.createdAt), desc(taskPreviews.id))
            .limit(query.limit + 1);
        const views = await this.presenter.previews(rows.map((entry) => entry.row));
        const atById = new Map(rows.map((entry) => [entry.row.id, entry.at]));
        return pageOf(views, query.limit, (view) => this.cursors.encode([atById.get(view.id) ?? view.createdAt, view.id], bind));
    }

    public async getPreview(principal: ExternalPrincipal, reference: string, previewId: string): Promise<PreviewView> {
        const shot = await this.tasks.requireShot(principal, reference);
        const [row] = await this.database
            .select()
            .from(taskPreviews)
            .where(and(eq(taskPreviews.id, previewId), eq(taskPreviews.shotId, shot.id)))
            .limit(1);
        const [view] = row === undefined ? [] : await this.presenter.previews([row]);
        if (view === undefined) {
            throw new NotFoundError("Preview");
        }
        return view;
    }

    /** Deletes the bytes of unattached uploads once their session lapsed. Returns the number expired. */
    public async expireUploads(limit = 200): Promise<number> {
        const now = new Date();
        const lapsed = await this.database
            .select()
            .from(externalUploads)
            .where(
                and(sql`${externalUploads.attachedAt} is null`, ne(externalUploads.status, "expired"), lt(externalUploads.expiresAt, now))
            )
            .limit(limit);
        for (const row of lapsed) {
            if (row.status !== "rejected") {
                await this.storage.deleteObject(StorageBucket.Deliverables, row.storageKey).catch(() => undefined);
            }
            await this.database.update(externalUploads).set({ status: "expired" }).where(eq(externalUploads.id, row.id));
        }
        await this.database
            .delete(externalUploads)
            .where(
                and(
                    or(eq(externalUploads.status, "expired"), eq(externalUploads.status, "rejected")),
                    sql`${externalUploads.attachedAt} is null`,
                    lt(externalUploads.updatedAt, new Date(now.getTime() - expiredRetentionMs))
                )
            );
        return lapsed.length;
    }

    private assertCanWork(principal: ExternalPrincipal, shot: ShotRecord): void {
        const user = principal.user;
        if (user !== null && shot.claimedBy !== user.id && !hasAtLeast(user.role, Role.Supervisor)) {
            throw new ForbiddenError("You may only attach files to tasks you hold.");
        }
    }

    private async placeFor(shot: ShotRecord, upload: ExternalUploadRecord): Promise<PreparedAttachment> {
        const folder = deliverablePrefix(shot.shotCode);
        if (
            previewKindOf(upload.contentType) !== "video" ||
            upload.storageKey.startsWith(folder) ||
            this.storage.moveObject === undefined
        ) {
            return { upload, storageKey: upload.storageKey, previousKey: null };
        }
        const storageKey = `${folder}${upload.id.slice(0, 8)}-${upload.fileName.slice(-90)}`;
        await this.storage.moveObject(StorageBucket.Deliverables, upload.storageKey, storageKey);
        return { upload, storageKey, previousKey: upload.storageKey };
    }

    private async verify(upload: ExternalUploadRecord): Promise<string | null> {
        const metadata = await this.storage.getMetadata(StorageBucket.Deliverables, upload.storageKey);
        if (metadata === null) {
            return "missing";
        }
        if (metadata.sizeBytes !== upload.sizeBytes) {
            return "size_mismatch";
        }
        const storedType = bareContentType(metadata.contentType);
        if (storedType !== undefined && storedType !== upload.contentType) {
            return "content_type_mismatch";
        }
        const header = await this.storage.getObject(StorageBucket.Deliverables, upload.storageKey, scanBytes);
        if (header === null || header.length === 0) {
            return "unsupported_format";
        }
        const typeOk = upload.contentType === "application/pdf" ? isPdf(header) : matchesContentType(header, upload.contentType);
        if (!typeOk) {
            return "content_type_mismatch";
        }
        if (previewKindOf(upload.contentType) === "video" && findUnsupportedVideoCodec(header) !== null) {
            return "unsupported_format";
        }
        if (upload.sha256 !== null && !(await this.checksumMatches(upload))) {
            return "checksum_mismatch";
        }
        if (header.toString("latin1").includes(eicarSignature)) {
            return "malware_detected";
        }
        return null;
    }

    private async checksumMatches(upload: ExternalUploadRecord): Promise<boolean> {
        if (upload.sha256 === null) {
            return true;
        }
        if (this.storage.verifyObjectSha256 !== undefined) {
            return this.storage.verifyObjectSha256(StorageBucket.Deliverables, upload.storageKey, upload.sha256, upload.sizeBytes);
        }
        if (upload.sizeBytes > maxInMemoryHashBytes) {
            return false;
        }
        const bytes = await this.storage.getObject(StorageBucket.Deliverables, upload.storageKey);
        return bytes !== null && createHash("sha256").update(bytes).digest("hex") === upload.sha256;
    }

    private async owned(principal: ExternalPrincipal, id: string): Promise<ExternalUploadRecord> {
        const [row] = await this.database
            .select()
            .from(externalUploads)
            .where(and(eq(externalUploads.id, id), eq(externalUploads.ownerKey, principal.principalKey)))
            .limit(1);
        if (row === undefined) {
            throw new NotFoundError("Upload");
        }
        return row;
    }

    private async view(row: ExternalUploadRecord): Promise<UploadView> {
        const expired = (row.status === "pending" || row.status === "processing") && row.expiresAt.getTime() < Date.now();
        let upload: UploadView["upload"] = null;
        if (row.status === "pending" && !expired) {
            const signed = await this.storage.createUpload(StorageBucket.Deliverables, row.storageKey, row.contentType, row.sizeBytes);
            upload = { method: "PUT", url: signed.url, headers: { ...signed.headers }, expiresAt: signed.expiresAt.toISOString() };
        }
        return {
            id: row.id,
            status: expired ? "expired" : row.status,
            fileName: row.fileName,
            contentType: row.contentType,
            sizeBytes: row.sizeBytes,
            rejectionReason: row.rejectionReason,
            upload,
            expiresAt: row.expiresAt.toISOString(),
            createdAt: row.createdAt.toISOString()
        };
    }
}
