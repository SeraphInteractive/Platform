import {
    departmentDefinitions,
    DepartmentSlug,
    NotificationType,
    ReviewDecision,
    shotTypeToDepartment,
    workspaceDirectUploadLimitBytes,
    workspaceMultipartPartSizeBytes,
    workspaceMultipartThresholdBytes,
    type WorkspaceRootKind,
    WorkspaceUploadRequestStatus,
    type ShotDto,
    type WorkspaceCheckpointDto,
    type WorkspaceEntryDto,
    type WorkspaceManifestFileDto,
    type WorkspaceManifestResponseDto,
    type WorkspacePrepareResponseDto,
    type WorkspaceUploadRequestDto
} from "@platform/contracts";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import {
    ConflictError,
    ErrorCode,
    ForbiddenError,
    NotFoundError,
    ServiceUnavailableError,
    UnprocessableError
} from "../../Common/Errors/ApplicationError.js";
import type { Actor, AuthenticatedUser } from "../../Common/Security/Principal.js";
import { ShotStatus } from "../../Domain/Enums.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import {
    departments,
    shots,
    users,
    workspaceCheckpoints,
    workspaceEntries,
    workspaceObjects,
    workspaceUploadRequests,
    type ShotRecord,
    type UserRecord,
    type WorkspaceCheckpointRecord,
    type WorkspaceEntryRecord,
    type WorkspaceUploadRequestRecord
} from "../../Infrastructure/Database/Schema.js";
import {
    NotificationType as ApiNotificationType,
    personOfActor,
    personOfUser,
    shotReferenceOf,
    type Notifier
} from "../../Infrastructure/Notifications/Notification.js";
import { StorageBucket, type CompletedMultipartPart, type ObjectStorage } from "../../Infrastructure/Storage/ObjectStorage.js";
import { toUserSummary } from "../Users/UserPresenter.js";
import { tierDaysOf } from "../Shots/DeliverablePolicy.js";
import {
    assertCanReadWorkspace,
    assertCanWriteClassifiedPath,
    classifyWorkspacePath,
    normalizeWorkspacePath,
    supervisedDepartmentSlugsOf,
    syncStorageKeyForSha,
    type ClassifiedWorkspacePath,
    type WorkspaceShotContext
} from "./WorkspacePolicy.js";

const requestLifetimeMs = 24 * 60 * 60 * 1000;
const deptDefBySlug = new Map(departmentDefinitions.map((d) => [d.slug, d]));

type UserSummaryRow = Pick<UserRecord, "id" | "discordId" | "discordUsername" | "discordAvatar">;

export interface PrepareUploadsInput {
    readonly departmentSlug?: DepartmentSlug;
    readonly shotId?: string | null;
    readonly uploadRequestId?: string | null;
    readonly files: readonly WorkspaceManifestFileDto[];
}

export interface CreateUploadRequestInput {
    readonly departmentSlug: DepartmentSlug;
    readonly shotId?: string | null;
    readonly note?: string | null;
    readonly files: readonly WorkspaceManifestFileDto[];
}

export interface CommitCheckpointInput {
    readonly departmentSlug?: DepartmentSlug;
    readonly shotId?: string | null;
    readonly message: string;
    readonly uploadRequestId?: string | null;
    readonly warnings?: readonly string[];
    readonly files: readonly WorkspaceManifestFileDto[];
    readonly deletedPaths?: readonly string[];
}

export interface CompleteMultipartInput {
    readonly key: string;
    readonly uploadId: string;
    readonly sha256: string;
    readonly parts: readonly CompletedMultipartPart[];
}

export interface AbortMultipartInput {
    readonly key: string;
    readonly uploadId: string;
}

function toShotDto(shot: ShotRecord, claimer: UserSummaryRow | null, storage: ObjectStorage): ShotDto {
    return {
        id: shot.id,
        roundId: shot.roundId,
        sceneNumber: shot.sceneNumber,
        shotCode: shot.shotCode,
        title: shot.title,
        description: shot.description,
        difficultyTier: shot.difficultyTier,
        tierDays: tierDaysOf(shot.difficultyTier),
        shotType: shot.shotType,
        departmentId: shot.departmentId,
        status: shot.status,
        claimer: claimer === null ? null : toUserSummary(claimer),
        creator: null,
        claimedAt: shot.claimedAt?.toISOString() ?? null,
        deadlineAt: shot.deadlineAt?.toISOString() ?? null,
        seniorPriorityUntil: shot.seniorPriorityUntil?.toISOString() ?? null,
        isSeniorLocked: false,
        latestSubmission: null,
        imageUrls: (shot.imageKeys ?? [])
            .map((key) => storage.getPublicUrl(StorageBucket.Media, key))
            .filter((url): url is string => url !== null),
        createdAt: shot.createdAt.toISOString(),
        updatedAt: shot.updatedAt.toISOString()
    };
}

function manifestMatches(expected: readonly WorkspaceManifestFileDto[], candidate: readonly WorkspaceManifestFileDto[]): boolean {
    if (expected.length === 0 || expected.length !== candidate.length) {
        return false;
    }
    const sortedExpected = [...expected].sort((a, b) => a.path.localeCompare(b.path));
    const sortedCandidate = [...candidate].sort((a, b) => a.path.localeCompare(b.path));
    return sortedExpected.every((item, idx) => {
        const other = sortedCandidate[idx];
        return other !== undefined && item.path === other.path && item.sha256 === other.sha256 && item.sizeBytes === other.sizeBytes;
    });
}

export class WorkspaceService {
    public constructor(
        private readonly database: Database,
        private readonly storage: ObjectStorage,
        private readonly notifier: Notifier
    ) {}

    public async getManifest(
        user: AuthenticatedUser,
        filter: { departmentSlug?: DepartmentSlug; shotId?: string; rootKind?: WorkspaceRootKind; includeDeleted?: boolean } = {}
    ): Promise<WorkspaceManifestResponseDto> {
        assertCanReadWorkspace(user);

        const entryConditions = [];
        if (filter.departmentSlug !== undefined) {
            entryConditions.push(eq(workspaceEntries.departmentSlug, filter.departmentSlug));
        }
        if (filter.shotId !== undefined) {
            entryConditions.push(eq(workspaceEntries.shotId, filter.shotId));
        }
        if (filter.rootKind !== undefined) {
            entryConditions.push(eq(workspaceEntries.rootKind, filter.rootKind));
        }
        if (filter.includeDeleted !== true) {
            entryConditions.push(eq(workspaceEntries.isDeleted, false));
        }

        const [entryRows, checkpointRows, requestRows, claimRows] = await Promise.all([
            this.database
                .select({
                    entry: workspaceEntries,
                    updatedBy: {
                        id: users.id,
                        discordId: users.discordId,
                        discordUsername: users.discordUsername,
                        discordAvatar: users.discordAvatar
                    }
                })
                .from(workspaceEntries)
                .leftJoin(users, eq(users.id, workspaceEntries.updatedBy))
                .where(entryConditions.length > 0 ? and(...entryConditions) : undefined)
                .orderBy(workspaceEntries.path),
            this.database
                .select({
                    checkpoint: workspaceCheckpoints,
                    author: {
                        id: users.id,
                        discordId: users.discordId,
                        discordUsername: users.discordUsername,
                        discordAvatar: users.discordAvatar
                    }
                })
                .from(workspaceCheckpoints)
                .leftJoin(users, eq(users.id, workspaceCheckpoints.authorId))
                .where(filter.shotId !== undefined ? eq(workspaceCheckpoints.shotId, filter.shotId) : undefined)
                .orderBy(desc(workspaceCheckpoints.createdAt))
                .limit(30),
            this.loadVisibleUploadRequests(user),
            this.database
                .select({
                    shot: shots,
                    claimer: {
                        id: users.id,
                        discordId: users.discordId,
                        discordUsername: users.discordUsername,
                        discordAvatar: users.discordAvatar
                    }
                })
                .from(shots)
                .leftJoin(users, eq(users.id, shots.claimedBy))
                .where(and(eq(shots.claimedBy, user.id), inArray(shots.status, [ShotStatus.Claimed, ShotStatus.Submitted])))
        ]);

        return {
            actorId: user.id,
            actorRole: user.role,
            directUploadLimitBytes: workspaceDirectUploadLimitBytes,
            canBypassApproval: hasAtLeast(user.role, Role.Supervisor),
            entries: entryRows.map((row) => this.toEntryDto(row.entry, row.updatedBy)),
            checkpoints: checkpointRows.map((row) => this.toCheckpointDto(row.checkpoint, row.author)),
            uploadRequests: requestRows,
            activeClaims: claimRows.map((row) => toShotDto(row.shot, row.claimer, this.storage))
        };
    }

    public async createDownloadUrls(
        user: AuthenticatedUser,
        paths: readonly string[]
    ): Promise<{ path: string; sha256: string; sizeBytes: number; url: string }[]> {
        assertCanReadWorkspace(user);
        this.assertStorageEnabled();

        const normalized = [...new Set(paths.map((item) => normalizeWorkspacePath(item)))];
        if (normalized.length === 0) {
            return [];
        }

        const rows = await this.database
            .select()
            .from(workspaceEntries)
            .where(and(inArray(workspaceEntries.path, normalized), eq(workspaceEntries.isDeleted, false)));

        const byPath = new Map(rows.map((row) => [row.path, row]));
        const items: { path: string; sha256: string; sizeBytes: number; url: string }[] = [];
        for (const entryPath of normalized) {
            const entry = byPath.get(entryPath);
            if (entry === undefined) {
                throw new NotFoundError(`Workspace file ${entryPath}`);
            }
            const fileName = entry.path.slice(entry.path.lastIndexOf("/") + 1);
            const url = await this.storage.createDownloadUrl(
                StorageBucket.Deliverables,
                syncStorageKeyForSha(entry.objectSha256),
                fileName
            );
            items.push({ path: entry.path, sha256: entry.objectSha256, sizeBytes: entry.sizeBytes, url });
        }
        return items;
    }

    public async prepareUploads(user: AuthenticatedUser, input: PrepareUploadsInput): Promise<WorkspacePrepareResponseDto> {
        assertCanReadWorkspace(user);
        this.assertStorageEnabled();

        const { normalizedFiles, classifiedByPath, existingHashes, totalNewBytes, inferredDept, inferredShotId } =
            await this.validateAndMeasureFiles(user, input.files);

        const canBypass = hasAtLeast(user.role, Role.Supervisor);
        if (!canBypass && totalNewBytes > workspaceDirectUploadLimitBytes) {
            const approved =
                input.uploadRequestId !== undefined && input.uploadRequestId !== null
                    ? await this.findReusableApproval(user.id, input.uploadRequestId, normalizedFiles)
                    : null;
            if (approved === null) {
                return {
                    status: "approval_required",
                    totalNewBytes,
                    limitBytes: workspaceDirectUploadLimitBytes,
                    departmentSlug: input.departmentSlug ?? inferredDept ?? DepartmentSlug.Assets,
                    shotId: input.shotId ?? inferredShotId ?? null
                };
            }
        }

        const items: Extract<WorkspacePrepareResponseDto, { status: "ready" }>["items"][number][] = [];
        for (const file of normalizedFiles) {
            const cleanPath = classifiedByPath.get(file.path)!.path;
            const key = syncStorageKeyForSha(file.sha256);
            if (existingHashes.has(file.sha256)) {
                items.push({ mode: "existing", path: cleanPath, sha256: file.sha256, key, alreadyExists: true });
                continue;
            }
            if (file.sizeBytes >= workspaceMultipartThresholdBytes && typeof this.storage.createMultipartUpload === "function") {
                const session = await this.storage.createMultipartUpload(
                    StorageBucket.Deliverables,
                    key,
                    file.contentType,
                    file.sizeBytes,
                    workspaceMultipartPartSizeBytes
                );
                items.push({
                    mode: "multipart",
                    path: cleanPath,
                    sha256: file.sha256,
                    key: session.key,
                    alreadyExists: false,
                    uploadId: session.uploadId,
                    partSizeBytes: workspaceMultipartPartSizeBytes,
                    parts: [...session.parts],
                    expiresAt: session.expiresAt.toISOString()
                });
            } else {
                const upload = await this.storage.createUpload(StorageBucket.Deliverables, key, file.contentType, file.sizeBytes);
                items.push({
                    mode: "single",
                    path: cleanPath,
                    sha256: file.sha256,
                    key: upload.key,
                    alreadyExists: false,
                    upload: {
                        method: upload.method,
                        url: upload.url,
                        headers: { ...upload.headers },
                        expiresAt: upload.expiresAt.toISOString()
                    }
                });
            }
        }

        return {
            status: "ready",
            totalNewBytes,
            limitBytes: workspaceDirectUploadLimitBytes,
            items
        };
    }

    public async completeMultipartUpload(user: AuthenticatedUser, input: CompleteMultipartInput): Promise<void> {
        assertCanReadWorkspace(user);
        this.assertStorageEnabled();
        if (typeof this.storage.completeMultipartUpload !== "function") {
            throw new ServiceUnavailableError("Multipart storage uploads are not supported on this server.");
        }
        const expectedKey = syncStorageKeyForSha(input.sha256);
        if (input.key !== expectedKey) {
            throw new UnprocessableError("Multipart key does not match expected content SHA-256.", ErrorCode.ValidationFailed);
        }
        await this.storage.completeMultipartUpload(StorageBucket.Deliverables, input.key, input.uploadId, input.parts);
    }

    public async abortMultipartUpload(user: AuthenticatedUser, input: AbortMultipartInput): Promise<void> {
        assertCanReadWorkspace(user);
        this.assertStorageEnabled();
        if (!input.key.startsWith("sync/objects/")) {
            throw new UnprocessableError("Invalid sync object key.", ErrorCode.ValidationFailed);
        }
        if (typeof this.storage.abortMultipartUpload === "function") {
            await this.storage.abortMultipartUpload(StorageBucket.Deliverables, input.key, input.uploadId);
        }
    }

    public async createUploadRequest(user: AuthenticatedUser, input: CreateUploadRequestInput): Promise<WorkspaceUploadRequestDto> {
        assertCanReadWorkspace(user);

        const { normalizedFiles, totalNewBytes, inferredDept, inferredShotId, shotRecordsById } = await this.validateAndMeasureFiles(
            user,
            input.files
        );
        const deptSlug = input.departmentSlug ?? inferredDept ?? DepartmentSlug.Assets;
        const shotId = input.shotId ?? inferredShotId ?? null;
        const totalBytes = totalNewBytes > 0 ? totalNewBytes : normalizedFiles.reduce((sum, item) => sum + item.sizeBytes, 0);
        const expiresAt = new Date(Date.now() + requestLifetimeMs);

        const trimmedNote = input.note?.trim() ?? "";

        const [created] = await this.database
            .insert(workspaceUploadRequests)
            .values({
                requesterId: user.id,
                departmentSlug: deptSlug,
                shotId,
                totalBytes,
                note: trimmedNote.length > 0 ? trimmedNote : null,
                manifest: normalizedFiles,
                status: WorkspaceUploadRequestStatus.Pending,
                expiresAt
            })
            .returning();

        if (created === undefined) {
            throw new Error("Failed to create upload request.");
        }

        const approverDiscordIds = await this.resolveDepartmentApprovers(deptSlug, user.id);
        const linkedShot = shotId !== null ? (shotRecordsById.get(shotId) ?? null) : null;
        const deptName = deptDefBySlug.get(deptSlug)?.name ?? deptSlug;

        this.notifier.notify({
            type: NotificationType.WorkspaceUploadRequested,
            requestId: created.id,
            requester: personOfUser(user),
            departmentSlug: deptSlug,
            departmentName: deptName,
            shot: linkedShot === null ? null : shotReferenceOf(linkedShot),
            totalBytes,
            fileCount: normalizedFiles.length,
            previewPaths: normalizedFiles.slice(0, 6).map((item) => item.path),
            note: created.note,
            approverDiscordIds
        });

        return this.loadUploadRequestDto(created.id);
    }

    public async getUploadRequest(user: AuthenticatedUser, requestId: string): Promise<WorkspaceUploadRequestDto> {
        assertCanReadWorkspace(user);
        const [row] = await this.database.select().from(workspaceUploadRequests).where(eq(workspaceUploadRequests.id, requestId)).limit(1);
        if (row === undefined) {
            throw new NotFoundError("Upload request");
        }
        if (row.requesterId !== user.id && !hasAtLeast(user.role, Role.Supervisor)) {
            throw new ForbiddenError("You can only view your own upload requests.");
        }
        return this.loadUploadRequestDto(row.id);
    }

    public async decideUploadRequest(
        actor: Actor,
        requestId: string,
        rawDecision: ReviewDecision | "approved" | "denied",
        note: string | null
    ): Promise<WorkspaceUploadRequestDto> {
        const approvedValues: ReadonlySet<string> = new Set([ReviewDecision.Approved, "approved"]);
        const normalizedDecision = approvedValues.has(rawDecision)
            ? WorkspaceUploadRequestStatus.Approved
            : WorkspaceUploadRequestStatus.Denied;

        const { updated, requester, shotRecord, actingActor } = await this.database.transaction(async (transaction) => {
            const [current] = await transaction
                .select()
                .from(workspaceUploadRequests)
                .where(eq(workspaceUploadRequests.id, requestId))
                .limit(1)
                .for("update");
            if (current === undefined) {
                throw new NotFoundError("Upload request");
            }
            if (current.status !== WorkspaceUploadRequestStatus.Pending) {
                throw new ConflictError("This upload request has already been resolved.");
            }
            if (current.expiresAt.getTime() < Date.now()) {
                await transaction
                    .update(workspaceUploadRequests)
                    .set({ status: WorkspaceUploadRequestStatus.Expired, updatedAt: new Date() })
                    .where(eq(workspaceUploadRequests.id, current.id));
                throw new ConflictError("This upload request has expired.");
            }

            let actorRecord: UserRecord | undefined;
            if (actor.userId !== null) {
                const [found] = await transaction.select().from(users).where(eq(users.id, actor.userId)).limit(1);
                actorRecord = found;
                if (actorRecord === undefined || actorRecord.isBlacklisted) {
                    throw new ForbiddenError("Your account cannot approve workspace uploads.");
                }
                if (actorRecord.id === current.requesterId && !hasAtLeast(actorRecord.role, Role.Admin)) {
                    throw new ForbiddenError("You cannot approve your own upload request.");
                }
                if (!hasAtLeast(actorRecord.role, Role.Admin)) {
                    if (!hasAtLeast(actorRecord.role, Role.Supervisor)) {
                        throw new ForbiddenError("Only supervisors or administrators can decide upload requests.");
                    }
                    const supervised = supervisedDepartmentSlugsOf({
                        role: actorRecord.role,
                        specialties: actorRecord.specialties
                    });
                    if (!supervised.has(current.departmentSlug)) {
                        throw new ForbiddenError("Only supervisors in the target department or admins can decide this upload request.");
                    }
                }
            }

            const now = new Date();
            const [saved] = await transaction
                .update(workspaceUploadRequests)
                .set({
                    status: normalizedDecision,
                    decidedBy: actor.userId,
                    decidedAt: now,
                    decisionNote: note,
                    expiresAt:
                        normalizedDecision === WorkspaceUploadRequestStatus.Approved
                            ? new Date(Date.now() + requestLifetimeMs)
                            : current.expiresAt,
                    updatedAt: now
                })
                .where(eq(workspaceUploadRequests.id, current.id))
                .returning();

            const [reqUser] = await transaction.select().from(users).where(eq(users.id, current.requesterId)).limit(1);
            const [linkedShot] =
                current.shotId !== null ? await transaction.select().from(shots).where(eq(shots.id, current.shotId)).limit(1) : [undefined];

            return {
                updated: saved!,
                requester: reqUser ?? null,
                shotRecord: linkedShot ?? null,
                actingActor: actorRecord ?? null
            };
        });

        if (requester !== null) {
            this.notifier.notify({
                type: ApiNotificationType.WorkspaceUploadDecided,
                requestId: updated.id,
                decision: normalizedDecision === WorkspaceUploadRequestStatus.Approved ? "approved" : "denied",
                requester: personOfUser(requester),
                reviewer: actingActor !== null ? personOfUser(actingActor) : personOfActor(actor),
                departmentSlug: updated.departmentSlug,
                shot: shotRecord === null ? null : shotReferenceOf(shotRecord),
                totalBytes: updated.totalBytes,
                note: updated.decisionNote
            });
        }

        return this.loadUploadRequestDto(updated.id);
    }

    public async commitCheckpoint(user: AuthenticatedUser, input: CommitCheckpointInput): Promise<WorkspaceCheckpointDto> {
        assertCanReadWorkspace(user);
        this.assertStorageEnabled();

        const {
            normalizedFiles,
            classifiedByPath,
            existingHashes,
            totalNewBytes,
            inferredDept,
            inferredShotId,
            hasActiveAssetsClaim,
            shotsByCode
        } = await this.validateAndMeasureFiles(user, input.files);

        const cleanDeleted: { classified: ClassifiedWorkspacePath }[] = [];
        for (const rawDel of input.deletedPaths ?? []) {
            const classified = classifyWorkspacePath(rawDel, shotsByCode);
            assertCanWriteClassifiedPath(user, classified, hasActiveAssetsClaim);
            cleanDeleted.push({ classified });
        }

        if (normalizedFiles.length === 0 && cleanDeleted.length === 0) {
            throw new UnprocessableError("Checkpoint must contain at least one file change or deletion.", ErrorCode.ValidationFailed);
        }

        const canBypass = hasAtLeast(user.role, Role.Supervisor);
        let consumedRequestId: string | null = null;
        if (!canBypass && totalNewBytes > workspaceDirectUploadLimitBytes) {
            const approved =
                input.uploadRequestId !== undefined && input.uploadRequestId !== null
                    ? await this.findReusableApproval(user.id, input.uploadRequestId, normalizedFiles)
                    : null;
            if (approved === null) {
                throw new ForbiddenError("Uploads larger than 25 MB require Department Supervisor approval first.");
            }
            consumedRequestId = approved.id;
        }

        // confirm every newly uploaded sha256 exists in R2 with the declared byte size
        for (const file of normalizedFiles) {
            if (existingHashes.has(file.sha256)) {
                continue;
            }
            const meta = await this.storage.getMetadata(StorageBucket.Deliverables, syncStorageKeyForSha(file.sha256));
            if (meta === null || meta.sizeBytes !== file.sizeBytes) {
                throw new UnprocessableError(
                    `Uploaded object for ${file.path} is missing or size-mismatched in storage.`,
                    ErrorCode.UploadMissing
                );
            }
        }

        const checkpointId = await this.database.transaction(async (transaction) => {
            if (consumedRequestId !== null) {
                await transaction
                    .update(workspaceUploadRequests)
                    .set({ status: WorkspaceUploadRequestStatus.Consumed, updatedAt: new Date() })
                    .where(eq(workspaceUploadRequests.id, consumedRequestId));
            }

            const checkpointFiles: { path: string; sha256: string; sizeBytes: number; version: number; action: "upsert" | "delete" }[] = [];
            for (const file of normalizedFiles) {
                const info = classifiedByPath.get(file.path)!;
                await transaction
                    .insert(workspaceObjects)
                    .values({
                        sha256: file.sha256,
                        sizeBytes: file.sizeBytes,
                        contentType: file.contentType,
                        storageKey: syncStorageKeyForSha(file.sha256),
                        createdBy: user.id
                    })
                    .onConflictDoNothing();

                const [existingEntry] = await transaction
                    .select()
                    .from(workspaceEntries)
                    .where(eq(workspaceEntries.path, info.path))
                    .limit(1);
                const nextVersion = existingEntry !== undefined ? existingEntry.version + 1 : 1;

                await transaction
                    .insert(workspaceEntries)
                    .values({
                        path: info.path,
                        rootKind: info.rootKind,
                        departmentSlug: info.departmentSlug,
                        shotId: info.shot?.id ?? null,
                        objectSha256: file.sha256,
                        sizeBytes: file.sizeBytes,
                        version: nextVersion,
                        isDeleted: false,
                        updatedBy: user.id
                    })
                    .onConflictDoUpdate({
                        target: workspaceEntries.path,
                        set: {
                            rootKind: info.rootKind,
                            departmentSlug: info.departmentSlug,
                            shotId: info.shot?.id ?? null,
                            objectSha256: file.sha256,
                            sizeBytes: file.sizeBytes,
                            version: nextVersion,
                            isDeleted: false,
                            updatedBy: user.id,
                            updatedAt: new Date()
                        }
                    });

                checkpointFiles.push({
                    path: info.path,
                    sha256: file.sha256,
                    sizeBytes: file.sizeBytes,
                    version: nextVersion,
                    action: "upsert"
                });
            }

            for (const item of cleanDeleted) {
                const [existingEntry] = await transaction
                    .select()
                    .from(workspaceEntries)
                    .where(eq(workspaceEntries.path, item.classified.path))
                    .limit(1);
                if (existingEntry === undefined || existingEntry.isDeleted) {
                    continue;
                }
                const nextVersion = existingEntry.version + 1;
                await transaction
                    .update(workspaceEntries)
                    .set({ isDeleted: true, version: nextVersion, updatedBy: user.id, updatedAt: new Date() })
                    .where(eq(workspaceEntries.path, existingEntry.path));
                checkpointFiles.push({
                    path: existingEntry.path,
                    sha256: existingEntry.objectSha256,
                    sizeBytes: existingEntry.sizeBytes,
                    version: nextVersion,
                    action: "delete"
                });
            }

            const [checkpoint] = await transaction
                .insert(workspaceCheckpoints)
                .values({
                    authorId: user.id,
                    departmentSlug: input.departmentSlug ?? inferredDept ?? null,
                    shotId: input.shotId ?? inferredShotId ?? null,
                    message: input.message.trim() || "Workspace update",
                    files: checkpointFiles,
                    warnings: (input.warnings ?? []).slice(0, 30)
                })
                .returning();

            if (checkpoint === undefined) {
                throw new Error("Failed to insert workspace checkpoint.");
            }
            return checkpoint.id;
        });

        const [row] = await this.database
            .select({
                checkpoint: workspaceCheckpoints,
                author: {
                    id: users.id,
                    discordId: users.discordId,
                    discordUsername: users.discordUsername,
                    discordAvatar: users.discordAvatar
                }
            })
            .from(workspaceCheckpoints)
            .leftJoin(users, eq(users.id, workspaceCheckpoints.authorId))
            .where(eq(workspaceCheckpoints.id, checkpointId))
            .limit(1);

        return this.toCheckpointDto(row!.checkpoint, row!.author);
    }

    public async resolveLatestShotBlendEntry(shotId: string): Promise<{ checkpointId: string | null; entry: WorkspaceEntryRecord } | null> {
        const entries = await this.database
            .select()
            .from(workspaceEntries)
            .where(and(eq(workspaceEntries.shotId, shotId), eq(workspaceEntries.isDeleted, false)))
            .orderBy(desc(workspaceEntries.updatedAt));
        const blendEntry = entries.find((item) => item.path.toLowerCase().endsWith(".blend"));
        if (blendEntry === undefined) {
            return null;
        }
        const checkpoints = await this.database
            .select()
            .from(workspaceCheckpoints)
            .where(eq(workspaceCheckpoints.shotId, shotId))
            .orderBy(desc(workspaceCheckpoints.createdAt))
            .limit(25);
        const matchingCheckpoint = checkpoints.find((cp) =>
            cp.files.some((file) => file.action === "upsert" && file.path === blendEntry.path)
        );
        return { checkpointId: matchingCheckpoint?.id ?? null, entry: blendEntry };
    }

    public async hasCheckpointBlendForShot(shotId: string, checkpointId: string): Promise<boolean> {
        const [checkpoint] = await this.database
            .select()
            .from(workspaceCheckpoints)
            .where(and(eq(workspaceCheckpoints.id, checkpointId), eq(workspaceCheckpoints.shotId, shotId)))
            .limit(1);
        if (checkpoint === undefined) {
            return false;
        }
        return checkpoint.files.some((file) => file.action === "upsert" && file.path.toLowerCase().endsWith(".blend"));
    }

    public async getCheckpointBlendDownload(checkpointId: string): Promise<{ path: string; url: string | null } | null> {
        const [checkpoint] = await this.database
            .select()
            .from(workspaceCheckpoints)
            .where(eq(workspaceCheckpoints.id, checkpointId))
            .limit(1);
        if (checkpoint === undefined) {
            return null;
        }
        const blendFile = checkpoint.files.find((file) => file.action === "upsert" && file.path.toLowerCase().endsWith(".blend"));
        if (blendFile === undefined) {
            return null;
        }
        if (!this.storage.isEnabled(StorageBucket.Deliverables)) {
            return { path: blendFile.path, url: null };
        }
        const fileName = blendFile.path.slice(blendFile.path.lastIndexOf("/") + 1);
        const url = await this.storage.createDownloadUrl(StorageBucket.Deliverables, syncStorageKeyForSha(blendFile.sha256), fileName);
        return { path: blendFile.path, url };
    }

    private assertStorageEnabled(): void {
        if (!this.storage.isEnabled(StorageBucket.Deliverables)) {
            throw new ServiceUnavailableError("Cloudflare R2 deliverable storage is not configured on this server.");
        }
    }

    private async validateAndMeasureFiles(
        user: AuthenticatedUser,
        files: readonly WorkspaceManifestFileDto[]
    ): Promise<{
        readonly normalizedFiles: WorkspaceManifestFileDto[];
        readonly classifiedByPath: Map<string, ClassifiedWorkspacePath>;
        readonly existingHashes: Set<string>;
        readonly totalNewBytes: number;
        readonly inferredDept: DepartmentSlug | null;
        readonly inferredShotId: string | null;
        readonly hasActiveAssetsClaim: boolean;
        readonly shotsByCode: Map<string, WorkspaceShotContext>;
        readonly shotRecordsById: Map<string, ShotRecord>;
    }> {
        const [allShots, allDepts] = await Promise.all([this.database.select().from(shots), this.database.select().from(departments)]);
        const deptSlugById = new Map(allDepts.map((d) => [d.id, d.slug as DepartmentSlug]));
        const shotsByCode = new Map<string, WorkspaceShotContext>();
        const shotRecordsById = new Map<string, ShotRecord>();
        let hasActiveAssetsClaim = false;

        for (const shot of allShots) {
            shotRecordsById.set(shot.id, shot);
            const deptSlug =
                shot.departmentId !== null ? (deptSlugById.get(shot.departmentId) ?? null) : shotTypeToDepartment[shot.shotType];
            const ctx: WorkspaceShotContext = {
                id: shot.id,
                shotCode: shot.shotCode,
                shotType: shot.shotType,
                departmentSlug: deptSlug ?? null,
                status: shot.status,
                claimedBy: shot.claimedBy
            };
            shotsByCode.set(shot.shotCode.toLowerCase(), ctx);
            if (
                shot.claimedBy === user.id &&
                (shot.status === ShotStatus.Claimed || shot.status === ShotStatus.Submitted) &&
                deptSlug === DepartmentSlug.Assets
            ) {
                hasActiveAssetsClaim = true;
            }
        }

        const classifiedByPath = new Map<string, ClassifiedWorkspacePath>();
        const normalizedFiles: WorkspaceManifestFileDto[] = [];
        let inferredDept: DepartmentSlug | null = null;
        let inferredShotId: string | null = null;

        for (const rawFile of files) {
            const cleanPath = normalizeWorkspacePath(rawFile.path);
            if (classifiedByPath.has(cleanPath)) {
                throw new UnprocessableError(`Duplicate workspace file in manifest: ${cleanPath}`, ErrorCode.ValidationFailed);
            }
            const classified = classifyWorkspacePath(cleanPath, shotsByCode);
            assertCanWriteClassifiedPath(user, classified, hasActiveAssetsClaim);
            classifiedByPath.set(cleanPath, classified);
            normalizedFiles.push({
                path: cleanPath,
                sha256: rawFile.sha256,
                sizeBytes: rawFile.sizeBytes,
                contentType: rawFile.contentType
            });
            if (inferredDept === null && classified.departmentSlug !== null) {
                inferredDept = classified.departmentSlug;
            }
            if (inferredShotId === null && classified.shot !== null) {
                inferredShotId = classified.shot.id;
            }
        }

        const uniqueHashes = [...new Set(normalizedFiles.map((item) => item.sha256))];
        const existingRows =
            uniqueHashes.length === 0
                ? []
                : await this.database.select().from(workspaceObjects).where(inArray(workspaceObjects.sha256, uniqueHashes));
        const existingHashes = new Set(existingRows.map((row) => row.sha256));

        const countedNewHashes = new Set<string>();
        let totalNewBytes = 0;
        for (const item of normalizedFiles) {
            if (!existingHashes.has(item.sha256) && !countedNewHashes.has(item.sha256)) {
                countedNewHashes.add(item.sha256);
                totalNewBytes += item.sizeBytes;
            }
        }

        return {
            normalizedFiles,
            classifiedByPath,
            existingHashes,
            totalNewBytes,
            inferredDept,
            inferredShotId,
            hasActiveAssetsClaim,
            shotsByCode,
            shotRecordsById
        };
    }

    private async findReusableApproval(
        requesterId: string,
        requestId: string,
        manifest: readonly WorkspaceManifestFileDto[]
    ): Promise<WorkspaceUploadRequestRecord | null> {
        const [row] = await this.database.select().from(workspaceUploadRequests).where(eq(workspaceUploadRequests.id, requestId)).limit(1);
        if (
            row === undefined ||
            row.requesterId !== requesterId ||
            row.status !== WorkspaceUploadRequestStatus.Approved ||
            row.expiresAt.getTime() < Date.now()
        ) {
            return null;
        }
        return manifestMatches(row.manifest, manifest) ? row : null;
    }

    private async resolveDepartmentApprovers(departmentSlug: DepartmentSlug, requesterId: string): Promise<string[]> {
        const def = deptDefBySlug.get(departmentSlug);
        const targetSpecs = new Set(def?.supervisorSpecialties ?? []);
        const candidates = await this.database
            .select()
            .from(users)
            .where(and(eq(users.isBlacklisted, false), inArray(users.role, [Role.Supervisor, Role.Admin, Role.SuperAdmin])));
        const deptSupervisors = candidates
            .filter((u) => u.id !== requesterId && u.role === Role.Supervisor && u.specialties.some((spec) => targetSpecs.has(spec)))
            .map((u) => u.discordId);
        if (deptSupervisors.length > 0) {
            return [...new Set(deptSupervisors)];
        }
        // fall back to studio admins if no supervisor specialty is configured yet for that department
        return [...new Set(candidates.filter((u) => u.id !== requesterId && hasAtLeast(u.role, Role.Admin)).map((u) => u.discordId))];
    }

    private async loadVisibleUploadRequests(user: AuthenticatedUser): Promise<WorkspaceUploadRequestDto[]> {
        const isSupervisor = hasAtLeast(user.role, Role.Supervisor);
        const rows = await this.database
            .select()
            .from(workspaceUploadRequests)
            .where(
                isSupervisor
                    ? or(
                          eq(workspaceUploadRequests.requesterId, user.id),
                          eq(workspaceUploadRequests.status, WorkspaceUploadRequestStatus.Pending)
                      )
                    : eq(workspaceUploadRequests.requesterId, user.id)
            )
            .orderBy(desc(workspaceUploadRequests.createdAt))
            .limit(20);
        return Promise.all(rows.map((row) => this.loadUploadRequestDto(row.id)));
    }

    private async loadUploadRequestDto(requestId: string): Promise<WorkspaceUploadRequestDto> {
        const [row] = await this.database.select().from(workspaceUploadRequests).where(eq(workspaceUploadRequests.id, requestId)).limit(1);
        if (row === undefined) {
            throw new NotFoundError("Upload request");
        }
        const userIds = [row.requesterId, row.decidedBy].filter((id): id is string => id !== null);
        const userRows = userIds.length > 0 ? await this.database.select().from(users).where(inArray(users.id, userIds)) : [];
        const userById = new Map(userRows.map((u) => [u.id, u]));
        const reqUser = userById.get(row.requesterId) ?? null;
        const decUser = row.decidedBy !== null ? (userById.get(row.decidedBy) ?? null) : null;
        return {
            id: row.id,
            requester: reqUser === null ? null : toUserSummary(reqUser),
            departmentSlug: row.departmentSlug,
            shotId: row.shotId,
            totalBytes: row.totalBytes,
            note: row.note,
            manifest: row.manifest,
            status: row.status,
            decidedBy: decUser === null ? null : toUserSummary(decUser),
            decidedAt: row.decidedAt?.toISOString() ?? null,
            decisionNote: row.decisionNote,
            expiresAt: row.expiresAt.toISOString(),
            createdAt: row.createdAt.toISOString()
        };
    }

    private toEntryDto(entry: WorkspaceEntryRecord, updatedBy: UserSummaryRow | null): WorkspaceEntryDto {
        return {
            path: entry.path,
            rootKind: entry.rootKind,
            departmentSlug: entry.departmentSlug,
            shotId: entry.shotId,
            objectSha256: entry.objectSha256,
            sizeBytes: entry.sizeBytes,
            version: entry.version,
            isDeleted: entry.isDeleted,
            updatedBy: updatedBy === null ? null : toUserSummary(updatedBy),
            createdAt: entry.createdAt.toISOString(),
            updatedAt: entry.updatedAt.toISOString()
        };
    }

    private toCheckpointDto(checkpoint: WorkspaceCheckpointRecord, author: UserSummaryRow | null): WorkspaceCheckpointDto {
        return {
            id: checkpoint.id,
            author: author === null ? null : toUserSummary(author),
            departmentSlug: checkpoint.departmentSlug,
            shotId: checkpoint.shotId,
            message: checkpoint.message,
            files: checkpoint.files,
            warnings: checkpoint.warnings,
            createdAt: checkpoint.createdAt.toISOString()
        };
    }
}
