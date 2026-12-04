import {
    departmentDefinitions,
    DepartmentSlug,
    NotificationType,
    ReviewDecision,
    shotTypeToDepartment,
    workspaceDirectUploadLimitBytes,
    workspaceMultipartPartSizeBytes,
    workspaceMultipartThresholdBytes,
    WorkspaceRootKind,
    WorkspaceUploadRequestStatus,
    type ShotDto,
    type WorkspaceAccessOverride,
    type WorkspaceCheckpointDto,
    type WorkspaceClaimDto,
    type WorkspaceDeletedFileDto,
    type WorkspaceDepartmentPolicyDto,
    type WorkspaceEntryDto,
    type WorkspaceManifestFileDto,
    type WorkspaceManifestResponseDto,
    type WorkspacePolicyOverviewDto,
    type WorkspacePrepareResponseDto,
    type WorkspaceReviewFeedbackDto,
    type WorkspaceStudioPolicyDto,
    type WorkspaceUploadRequestDto,
    type WorkspaceUserPolicyDto
} from "@platform/contracts";
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, or } from "drizzle-orm";
import {
    ApplicationError,
    ConflictError,
    ErrorCode,
    ForbiddenError,
    NotFoundError,
    ServiceUnavailableError,
    UnprocessableError
} from "../../Common/Errors/ApplicationError.js";
import type { Actor, AuthenticatedUser } from "../../Common/Security/Principal.js";
import { ShotStatus } from "../../Domain/Enums.js";
import { hasAtLeast, isHigherThan, Role } from "../../Domain/Roles.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import {
    deletedStorageObjects,
    departments,
    shots,
    submissions,
    users,
    workspaceCheckpoints,
    workspaceEntries,
    workspaceObjects,
    workspaceSettings,
    workspaceUploadRequests,
    workspaceUserPolicies,
    type DepartmentRecord,
    type ShotRecord,
    type UserRecord,
    type WorkspaceCheckpointRecord,
    type WorkspaceEntryRecord,
    type WorkspaceSettingsRecord,
    type WorkspaceUploadRequestRecord,
    type WorkspaceUserPolicyRecord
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
import { matchesDeliverableKind } from "../Uploads/MagicBytes.js";
import { tierDaysOf } from "../Shots/DeliverablePolicy.js";
import {
    assertCanReadWorkspace,
    assertCanWriteClassifiedPath,
    canReadWorkspaceEntry,
    classifyWorkspacePath,
    normalizeWorkspacePath,
    resolveEffectiveWorkspacePolicy,
    stagingStorageKeyForSha,
    supervisedDepartmentSlugsOf,
    syncStorageKeyForSha,
    type ClassifiedWorkspacePath,
    type EffectiveWorkspacePolicy,
    type WorkspaceShotContext
} from "./WorkspacePolicy.js";

const requestLifetimeMs = 24 * 60 * 60 * 1000;
const serverVerifyShaMaxBytes = 256 * 1024 * 1024;
const orphanGraceMs = 48 * 60 * 60 * 1000;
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
    readonly deletedFiles?: readonly WorkspaceDeletedFileDto[];
}

export interface CompleteMultipartInput {
    readonly key: string;
    readonly uploadId: string;
    readonly sha256: string;
    readonly parts: readonly CompletedMultipartPart[];
}

export interface UpdateStudioPolicyInput {
    readonly directUploadLimitBytes?: number;
    readonly hardMaxFileBytes?: number;
    readonly requiredBlenderVersion?: string | null;
    readonly enforceLinkChecks?: boolean;
}

export interface UpdateDepartmentPolicyInput {
    readonly directUploadLimitBytes?: number | null;
    readonly hardMaxFileBytes?: number | null;
    readonly contributorsCanReadPeerWip?: boolean;
}

export interface UpdateUserPolicyInput {
    readonly isFrozen?: boolean;
    readonly writeAssetsAccess?: WorkspaceAccessOverride;
    readonly bypassApprovalAccess?: WorkspaceAccessOverride;
    readonly readAllDeptsAccess?: WorkspaceAccessOverride;
    readonly directUploadLimitBytes?: number | null;
    readonly hardMaxFileBytes?: number | null;
}

interface PolicySnapshot {
    readonly studio: WorkspaceSettingsRecord;
    readonly userPolicy: WorkspaceUserPolicyRecord | null;
    readonly deptRows: readonly DepartmentRecord[];
    readonly deptBySlug: ReadonlyMap<DepartmentSlug, DepartmentRecord>;
    readonly deptById: ReadonlyMap<string, DepartmentRecord>;
    readonly readablePeerWipDepts: ReadonlySet<DepartmentSlug>;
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
        workspaceFileCount: 0,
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
        private readonly notifier: Notifier,
        private readonly serverHardMaxBytes: number = 2 * 1024 * 1024 * 1024
    ) {}

    public async getManifest(
        user: AuthenticatedUser,
        filter: { departmentSlug?: DepartmentSlug; shotId?: string; rootKind?: WorkspaceRootKind; includeDeleted?: boolean } = {}
    ): Promise<WorkspaceManifestResponseDto> {
        const policyCtx = await this.loadPolicySnapshot(user.id);
        const defaultPolicy = this.resolvePolicyForDepartment(user, policyCtx, undefined);
        assertCanReadWorkspace(user, defaultPolicy.isFrozen);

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

        const isSupervisor = hasAtLeast(user.role, Role.Supervisor);
        const [entryRows, checkpointRows, requestRows, claimRows, shotMetaRows] = await Promise.all([
            this.database
                .select({
                    entry: workspaceEntries,
                    shaVerified: workspaceObjects.shaVerified,
                    updatedBy: {
                        id: users.id,
                        discordId: users.discordId,
                        discordUsername: users.discordUsername,
                        discordAvatar: users.discordAvatar
                    }
                })
                .from(workspaceEntries)
                .leftJoin(workspaceObjects, eq(workspaceObjects.sha256, workspaceEntries.objectSha256))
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
                .where(and(eq(shots.claimedBy, user.id), inArray(shots.status, [ShotStatus.Claimed, ShotStatus.Submitted]))),
            defaultPolicy.canReadAllDepts
                ? Promise.resolve([])
                : this.database.select({ id: shots.id, claimedBy: shots.claimedBy, status: shots.status }).from(shots)
        ]);

        const claimedShotIds = claimRows.map((row) => row.shot.id);
        const latestFeedbackByShotId = new Map<string, WorkspaceReviewFeedbackDto>();
        if (claimedShotIds.length > 0) {
            const feedbackRows = await this.database
                .select({
                    shotId: submissions.shotId,
                    version: submissions.version,
                    status: submissions.status,
                    supervisorNotes: submissions.supervisorNotes,
                    reviewedAt: submissions.reviewedAt,
                    reviewerUsername: users.discordUsername
                })
                .from(submissions)
                .leftJoin(users, eq(users.id, submissions.reviewedBy))
                .where(and(inArray(submissions.shotId, claimedShotIds), eq(submissions.contributorId, user.id)))
                .orderBy(desc(submissions.version));

            for (const fb of feedbackRows) {
                if (!latestFeedbackByShotId.has(fb.shotId)) {
                    latestFeedbackByShotId.set(fb.shotId, {
                        version: fb.version,
                        status: fb.status,
                        supervisorNotes: fb.supervisorNotes ?? null,
                        reviewerUsername: fb.reviewerUsername ?? null,
                        reviewedAt: fb.reviewedAt?.toISOString() ?? null
                    });
                }
            }
        }

        const primaryClaim = claimRows[0]?.shot;
        const primaryDeptSlug = primaryClaim
            ? primaryClaim.departmentId !== null
                ? policyCtx.deptById.get(primaryClaim.departmentId)?.slug
                : shotTypeToDepartment[primaryClaim.shotType]
            : undefined;
        const manifestPolicy = this.resolvePolicyForDepartment(
            user,
            policyCtx,
            (primaryDeptSlug as DepartmentSlug | undefined) ?? filter.departmentSlug
        );

        const shotsById = new Map(shotMetaRows.map((row) => [row.id, { claimedBy: row.claimedBy, status: row.status }]));
        const visibleEntries = defaultPolicy.canReadAllDepts
            ? entryRows
            : entryRows.filter((row) => canReadWorkspaceEntry(user, row.entry, shotsById, defaultPolicy));
        const visibleCheckpoints = defaultPolicy.canReadAllDepts
            ? checkpointRows
            : checkpointRows.filter((row) => {
                  const cp = row.checkpoint;
                  if (cp.shotId === null) {
                      return cp.authorId === user.id || cp.files.every((file) => file.path.startsWith("Assets/"));
                  }
                  return canReadWorkspaceEntry(
                      user,
                      { rootKind: WorkspaceRootKind.Shots, departmentSlug: cp.departmentSlug, shotId: cp.shotId },
                      shotsById,
                      defaultPolicy
                  );
              });

        return {
            actorId: user.id,
            actorRole: user.role,
            directUploadLimitBytes: manifestPolicy.directUploadLimitBytes,
            hardMaxFileBytes: manifestPolicy.hardMaxFileBytes,
            requiredBlenderVersion: policyCtx.studio.requiredBlenderVersion ?? null,
            enforceLinkChecks: policyCtx.studio.enforceLinkChecks,
            canBypassApproval: manifestPolicy.canBypassApproval,
            canWriteAssets: manifestPolicy.canWriteAssets || (isSupervisor && manifestPolicy.writeAssetsOverride !== "deny"),
            canReadAllDepts: manifestPolicy.canReadAllDepts,
            isFrozen: manifestPolicy.isFrozen,
            entries: visibleEntries.map((row) => this.toEntryDto(row.entry, row.updatedBy, row.shaVerified ?? true)),
            checkpoints: visibleCheckpoints.map((row) => this.toCheckpointDto(row.checkpoint, row.author)),
            uploadRequests: requestRows,
            activeClaims: claimRows.map((row): WorkspaceClaimDto => ({
                ...toShotDto(row.shot, row.claimer, this.storage),
                isSubmitted: row.shot.status === ShotStatus.Submitted,
                reviewFeedback: latestFeedbackByShotId.get(row.shot.id) ?? null
            }))
        };
    }

    public async createDownloadUrls(
        user: AuthenticatedUser,
        paths: readonly string[]
    ): Promise<{ path: string; sha256: string; sizeBytes: number; url: string }[]> {
        const policyCtx = await this.loadPolicySnapshot(user.id);
        const policy = this.resolvePolicyForDepartment(user, policyCtx, undefined);
        assertCanReadWorkspace(user, policy.isFrozen);
        this.assertStorageEnabled();

        const normalized = [...new Set(paths.map((item) => normalizeWorkspacePath(item)))];
        if (normalized.length === 0) {
            return [];
        }

        const [rows, shotMetaRows] = await Promise.all([
            this.database
                .select({ entry: workspaceEntries, shaVerified: workspaceObjects.shaVerified })
                .from(workspaceEntries)
                .leftJoin(workspaceObjects, eq(workspaceObjects.sha256, workspaceEntries.objectSha256))
                .where(and(inArray(workspaceEntries.path, normalized), eq(workspaceEntries.isDeleted, false))),
            policy.canReadAllDepts
                ? Promise.resolve([])
                : this.database.select({ id: shots.id, claimedBy: shots.claimedBy, status: shots.status }).from(shots)
        ]);
        const shotsById = new Map(shotMetaRows.map((row) => [row.id, { claimedBy: row.claimedBy, status: row.status }]));

        const byPath = new Map(rows.map((row) => [row.entry.path, row]));
        const items: { path: string; sha256: string; sizeBytes: number; url: string }[] = [];
        for (const entryPath of normalized) {
            const row = byPath.get(entryPath);
            if (row === undefined) {
                throw new NotFoundError(`Workspace file ${entryPath}`);
            }
            const { entry, shaVerified } = row;
            if (!policy.canReadAllDepts && !canReadWorkspaceEntry(user, entry, shotsById, policy)) {
                throw new ForbiddenError(`You cannot download unapproved shot files outside your active claims (${entryPath}).`);
            }
            if (shaVerified === false) {
                throw new ConflictError(`${entryPath} is still verifying its upload fingerprint. Try downloading again in a moment.`);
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
        const policyCtx = await this.loadPolicySnapshot(user.id);
        assertCanReadWorkspace(user, this.resolvePolicyForDepartment(user, policyCtx, input.departmentSlug).isFrozen);
        this.assertStorageEnabled();

        const { normalizedFiles, classifiedByPath, existingHashes, totalNewBytes, effectiveDept, inferredShotId } =
            await this.validateAndMeasureFiles(user, input.files, input.departmentSlug, policyCtx);

        await this.assertNoEntryConflicts(normalizedFiles, []);

        const deptPolicy = this.resolvePolicyForDepartment(user, policyCtx, effectiveDept);
        if (!deptPolicy.canBypassApproval && totalNewBytes > 0) {
            const rollingUsed = await this.measureRollingUnapprovedBytes(user.id);
            if (rollingUsed + totalNewBytes > deptPolicy.directUploadLimitBytes) {
                const approved =
                    input.uploadRequestId !== undefined && input.uploadRequestId !== null
                        ? await this.findReusableApproval(user.id, input.uploadRequestId, normalizedFiles)
                        : null;
                if (approved === null) {
                    return {
                        status: "approval_required",
                        totalNewBytes: rollingUsed + totalNewBytes,
                        limitBytes: deptPolicy.directUploadLimitBytes,
                        departmentSlug: effectiveDept,
                        shotId: input.shotId ?? inferredShotId ?? null
                    };
                }
            }
        }

        const items: Extract<WorkspacePrepareResponseDto, { status: "ready" }>["items"][number][] = [];
        const stagingKeysToSchedule: string[] = [];
        for (const file of normalizedFiles) {
            const cleanPath = classifiedByPath.get(file.path)!.path;
            const canonicalKey = syncStorageKeyForSha(file.sha256);
            if (existingHashes.has(file.sha256)) {
                items.push({ mode: "existing", path: cleanPath, sha256: file.sha256, key: canonicalKey, alreadyExists: true });
                continue;
            }
            // isolate in-flight user uploads under per-user staging keys before promotion
            const stagingKey = stagingStorageKeyForSha(user.id, file.sha256);
            stagingKeysToSchedule.push(stagingKey);
            if (file.sizeBytes >= workspaceMultipartThresholdBytes && typeof this.storage.createMultipartUpload === "function") {
                const session = await this.storage.createMultipartUpload(
                    StorageBucket.Deliverables,
                    stagingKey,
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
                const upload = await this.storage.createUpload(StorageBucket.Deliverables, stagingKey, file.contentType, file.sizeBytes);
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

        if (stagingKeysToSchedule.length > 0) {
            // expire orphaned staging objects after 24h if client crashes before commit
            const deleteAt = new Date(Date.now() + requestLifetimeMs);
            await this.database.insert(deletedStorageObjects).values(
                [...new Set(stagingKeysToSchedule)].map((objectKey) => ({
                    bucket: StorageBucket.Deliverables,
                    objectKey,
                    scheduledDeleteAt: deleteAt
                }))
            );
        }

        return {
            status: "ready",
            totalNewBytes,
            limitBytes: deptPolicy.directUploadLimitBytes,
            items
        };
    }

    public async completeMultipartUpload(user: AuthenticatedUser, input: CompleteMultipartInput): Promise<void> {
        const policyCtx = await this.loadPolicySnapshot(user.id);
        assertCanReadWorkspace(user, this.resolvePolicyForDepartment(user, policyCtx, undefined).isFrozen);
        this.assertStorageEnabled();
        if (typeof this.storage.completeMultipartUpload !== "function") {
            throw new ServiceUnavailableError("Multipart storage uploads are not supported on this server.");
        }
        const canonicalKey = syncStorageKeyForSha(input.sha256);
        const stagingKey = stagingStorageKeyForSha(user.id, input.sha256);
        if (input.key !== stagingKey && input.key !== canonicalKey) {
            throw new UnprocessableError("Multipart key does not match expected content SHA-256.", ErrorCode.ValidationFailed);
        }
        await this.storage.completeMultipartUpload(StorageBucket.Deliverables, input.key, input.uploadId, input.parts);
    }

    public async abortMultipartUpload(user: AuthenticatedUser, input: AbortMultipartInput): Promise<void> {
        const policyCtx = await this.loadPolicySnapshot(user.id);
        assertCanReadWorkspace(user, this.resolvePolicyForDepartment(user, policyCtx, undefined).isFrozen);
        this.assertStorageEnabled();
        if (!input.key.startsWith(`sync/staging/${user.id}/`) && !input.key.startsWith("sync/objects/")) {
            throw new UnprocessableError("Invalid sync object key.", ErrorCode.ValidationFailed);
        }
        if (typeof this.storage.abortMultipartUpload === "function") {
            await this.storage.abortMultipartUpload(StorageBucket.Deliverables, input.key, input.uploadId);
        }
    }

    public async createUploadRequest(user: AuthenticatedUser, input: CreateUploadRequestInput): Promise<WorkspaceUploadRequestDto> {
        const policyCtx = await this.loadPolicySnapshot(user.id);
        assertCanReadWorkspace(user, this.resolvePolicyForDepartment(user, policyCtx, input.departmentSlug).isFrozen);

        const { normalizedFiles, totalNewBytes, effectiveDept, inferredShotId, shotRecordsById } = await this.validateAndMeasureFiles(
            user,
            input.files,
            input.departmentSlug,
            policyCtx
        );
        const deptSlug = effectiveDept;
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
        const policyCtx = await this.loadPolicySnapshot(user.id);
        const policy = this.resolvePolicyForDepartment(user, policyCtx, undefined);
        assertCanReadWorkspace(user, policy.isFrozen);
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
        const policyCtx = await this.loadPolicySnapshot(user.id);
        const defaultPolicy = this.resolvePolicyForDepartment(user, policyCtx, input.departmentSlug);
        assertCanReadWorkspace(user, defaultPolicy.isFrozen);
        this.assertStorageEnabled();

        const {
            normalizedFiles,
            classifiedByPath,
            existingHashes,
            totalNewBytes,
            effectiveDept,
            inferredShotId,
            hasActiveAssetsClaim,
            shotsByCode
        } = await this.validateAndMeasureFiles(user, input.files, input.departmentSlug, policyCtx);

        const cleanDeleted: { classified: ClassifiedWorkspacePath; baseVersion: number | undefined }[] = [];
        const seenDeletePaths = new Set<string>();
        for (const item of input.deletedFiles ?? []) {
            const classified = classifyWorkspacePath(item.path, shotsByCode);
            const delPolicy = this.resolvePolicyForDepartment(user, policyCtx, classified.departmentSlug ?? undefined);
            assertCanWriteClassifiedPath(user, classified, hasActiveAssetsClaim, delPolicy);
            if (!seenDeletePaths.has(classified.path)) {
                seenDeletePaths.add(classified.path);
                cleanDeleted.push({ classified, baseVersion: item.baseVersion });
            }
        }
        for (const rawDel of input.deletedPaths ?? []) {
            const classified = classifyWorkspacePath(rawDel, shotsByCode);
            const delPolicy = this.resolvePolicyForDepartment(user, policyCtx, classified.departmentSlug ?? undefined);
            assertCanWriteClassifiedPath(user, classified, hasActiveAssetsClaim, delPolicy);
            if (!seenDeletePaths.has(classified.path)) {
                seenDeletePaths.add(classified.path);
                cleanDeleted.push({ classified, baseVersion: undefined });
            }
        }

        if (normalizedFiles.length === 0 && cleanDeleted.length === 0) {
            throw new UnprocessableError("Checkpoint must contain at least one file change or deletion.", ErrorCode.ValidationFailed);
        }

        const effectivePolicy = this.resolvePolicyForDepartment(user, policyCtx, effectiveDept);
        let consumedRequestId: string | null = null;
        if (!effectivePolicy.canBypassApproval && totalNewBytes > 0) {
            const rollingUsed = await this.measureRollingUnapprovedBytes(user.id);
            if (rollingUsed + totalNewBytes > effectivePolicy.directUploadLimitBytes) {
                const approved =
                    input.uploadRequestId !== undefined && input.uploadRequestId !== null
                        ? await this.findReusableApproval(user.id, input.uploadRequestId, normalizedFiles)
                        : null;
                if (approved === null) {
                    const limitMb = Math.round(effectivePolicy.directUploadLimitBytes / (1024 * 1024));
                    throw new ForbiddenError(
                        `Uploads larger than ${limitMb} MB (or 24h rolling quota) require Department Supervisor approval first.`
                    );
                }
                consumedRequestId = approved.id;
            }
        }

        const promotedStagingKeys: string[] = [];
        // verify uploaded bytes & sha256 in staging (or canonical for test storage), then promote into content-addressed store
        for (const file of normalizedFiles) {
            if (existingHashes.has(file.sha256)) {
                continue;
            }
            const canonicalKey = syncStorageKeyForSha(file.sha256);
            const stagingKey = stagingStorageKeyForSha(user.id, file.sha256);
            const stagingMeta = await this.storage.getMetadata(StorageBucket.Deliverables, stagingKey);
            if (stagingMeta !== null) {
                if (stagingMeta.sizeBytes !== file.sizeBytes) {
                    await this.storage.deleteObject(StorageBucket.Deliverables, stagingKey).catch(() => undefined);
                    throw new UnprocessableError(
                        `Uploaded object for ${file.path} is size-mismatched in storage.`,
                        ErrorCode.UploadMissing
                    );
                }
                if (typeof this.storage.verifyObjectSha256 === "function" && file.sizeBytes <= serverVerifyShaMaxBytes) {
                    const validHash = await this.storage.verifyObjectSha256(
                        StorageBucket.Deliverables,
                        stagingKey,
                        file.sha256,
                        file.sizeBytes
                    );
                    if (!validHash) {
                        await this.storage.deleteObject(StorageBucket.Deliverables, stagingKey).catch(() => undefined);
                        throw new UnprocessableError(`Uploaded content checksum mismatch for ${file.path}.`, ErrorCode.ValidationFailed);
                    }
                }
                await this.assertValidBlendUpload(file.path, stagingKey, file.sizeBytes);
                const canonicalExists = await this.storage.getMetadata(StorageBucket.Deliverables, canonicalKey);
                if (canonicalExists !== null && canonicalExists.sizeBytes === file.sizeBytes) {
                    await this.storage.deleteObject(StorageBucket.Deliverables, stagingKey).catch(() => undefined);
                } else if (typeof this.storage.moveObject === "function") {
                    await this.storage.moveObject(StorageBucket.Deliverables, stagingKey, canonicalKey);
                } else {
                    const bytes = await this.storage.getObject(StorageBucket.Deliverables, stagingKey);
                    if (bytes === null) {
                        throw new UnprocessableError(
                            `Uploaded object for ${file.path} could not be read from staging.`,
                            ErrorCode.UploadMissing
                        );
                    }
                    await this.storage.putObject(StorageBucket.Deliverables, canonicalKey, bytes, file.contentType);
                    await this.storage.deleteObject(StorageBucket.Deliverables, stagingKey).catch(() => undefined);
                }
                promotedStagingKeys.push(stagingKey);
                continue;
            }

            const meta = await this.storage.getMetadata(StorageBucket.Deliverables, canonicalKey);
            if (meta === null || meta.sizeBytes !== file.sizeBytes) {
                throw new UnprocessableError(
                    `Uploaded object for ${file.path} is missing or size-mismatched in storage.`,
                    ErrorCode.UploadMissing
                );
            }
            if (typeof this.storage.verifyObjectSha256 === "function" && file.sizeBytes <= serverVerifyShaMaxBytes) {
                const validHash = await this.storage.verifyObjectSha256(
                    StorageBucket.Deliverables,
                    canonicalKey,
                    file.sha256,
                    file.sizeBytes
                );
                if (!validHash) {
                    throw new UnprocessableError(`Uploaded content checksum mismatch for ${file.path}.`, ErrorCode.ValidationFailed);
                }
            }
            await this.assertValidBlendUpload(file.path, canonicalKey, file.sizeBytes);
        }

        const checkpointId = await this.database.transaction(async (transaction) => {
            if (promotedStagingKeys.length > 0) {
                await transaction
                    .delete(deletedStorageObjects)
                    .where(
                        and(
                            eq(deletedStorageObjects.bucket, StorageBucket.Deliverables),
                            inArray(deletedStorageObjects.objectKey, promotedStagingKeys)
                        )
                    );
            }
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
                        shaVerified: file.sizeBytes <= serverVerifyShaMaxBytes,
                        createdBy: user.id
                    })
                    .onConflictDoNothing();

                const [existingEntry] = await transaction
                    .select()
                    .from(workspaceEntries)
                    .where(eq(workspaceEntries.path, info.path))
                    .limit(1)
                    .for("update");
                this.assertSingleEntryVersion(info.path, file.baseVersion, file.sha256, existingEntry, false);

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
                    .limit(1)
                    .for("update");
                if (existingEntry === undefined || existingEntry.isDeleted) {
                    continue;
                }
                this.assertSingleEntryVersion(item.classified.path, item.baseVersion, null, existingEntry, true);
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
                    departmentSlug: normalizedFiles.length > 0 ? effectiveDept : (input.departmentSlug ?? null),
                    shotId: input.shotId ?? inferredShotId ?? null,
                    uploadRequestId: consumedRequestId,
                    newBytes: totalNewBytes,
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

        if (normalizedFiles.some((file) => !existingHashes.has(file.sha256) && file.sizeBytes > serverVerifyShaMaxBytes)) {
            // kick off checksum verification immediately instead of waiting for the 10-min sweep
            setImmediate(() => {
                void this.verifyPendingLargeObjects(10).catch(() => undefined);
            });
        }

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

    public async pruneOrphanedObjects(): Promise<number> {
        const cutoff = new Date(Date.now() - orphanGraceMs);
        const [candidates, entryRows, submissionRows, openRequests] = await Promise.all([
            this.database.select().from(workspaceObjects).where(lt(workspaceObjects.createdAt, cutoff)).limit(500),
            this.database.select({ sha256: workspaceEntries.objectSha256 }).from(workspaceEntries),
            this.database
                .select({ files: workspaceCheckpoints.files })
                .from(submissions)
                .innerJoin(workspaceCheckpoints, eq(workspaceCheckpoints.id, submissions.checkpointId)),
            this.database
                .select({ manifest: workspaceUploadRequests.manifest })
                .from(workspaceUploadRequests)
                .where(
                    inArray(workspaceUploadRequests.status, [WorkspaceUploadRequestStatus.Pending, WorkspaceUploadRequestStatus.Approved])
                )
        ]);

        if (candidates.length === 0) {
            return 0;
        }

        const keep = new Set<string>();
        for (const row of entryRows) {
            keep.add(row.sha256);
        }
        for (const row of submissionRows) {
            for (const file of row.files) {
                keep.add(file.sha256);
            }
        }
        for (const req of openRequests) {
            for (const file of req.manifest) {
                keep.add(file.sha256);
            }
        }

        const orphans = candidates.filter((obj) => !keep.has(obj.sha256));
        if (orphans.length === 0) {
            return 0;
        }

        const deleteAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
        const orphanShas = orphans.map((o) => o.sha256);
        await this.database.transaction(async (transaction) => {
            await transaction.delete(workspaceObjects).where(inArray(workspaceObjects.sha256, orphanShas));
            await transaction.insert(deletedStorageObjects).values(
                orphans.map((o) => ({
                    bucket: StorageBucket.Deliverables,
                    objectKey: o.storageKey,
                    scheduledDeleteAt: deleteAt
                }))
            );
        });
        return orphans.length;
    }

    public async sweepDeletedStorageObjects(limit = 200): Promise<number> {
        const now = new Date();
        const due = await this.database
            .select()
            .from(deletedStorageObjects)
            .where(lt(deletedStorageObjects.scheduledDeleteAt, now))
            .limit(limit);
        if (due.length === 0) {
            return 0;
        }
        const purgedIds: string[] = [];
        const mediaBucket: string = StorageBucket.Media;
        for (const item of due) {
            const bucket = item.bucket === mediaBucket ? StorageBucket.Media : StorageBucket.Deliverables;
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

    public async verifyPendingLargeObjects(limit = 10): Promise<{ verified: number; quarantined: number }> {
        if (!this.storage.isEnabled(StorageBucket.Deliverables) || typeof this.storage.verifyObjectSha256 !== "function") {
            return { verified: 0, quarantined: 0 };
        }
        const pending = await this.database.select().from(workspaceObjects).where(eq(workspaceObjects.shaVerified, false)).limit(limit);
        let verified = 0;
        let quarantined = 0;
        for (const obj of pending) {
            const ok = await this.storage
                .verifyObjectSha256(StorageBucket.Deliverables, obj.storageKey, obj.sha256, obj.sizeBytes)
                .catch(() => false);
            if (ok) {
                await this.database.update(workspaceObjects).set({ shaVerified: true }).where(eq(workspaceObjects.sha256, obj.sha256));
                verified += 1;
                continue;
            }
            await this.storage.deleteObject(StorageBucket.Deliverables, obj.storageKey).catch(() => undefined);
            await this.database.transaction(async (transaction) => {
                await transaction
                    .update(workspaceEntries)
                    .set({ isDeleted: true, updatedAt: new Date() })
                    .where(eq(workspaceEntries.objectSha256, obj.sha256));
                await transaction.update(workspaceObjects).set({ shaVerified: true }).where(eq(workspaceObjects.sha256, obj.sha256));
            });
            quarantined += 1;
        }
        return { verified, quarantined };
    }

    public async getEffectiveHardMaxFileBytes(
        user: AuthenticatedUser,
        shot: Pick<ShotRecord, "departmentId" | "shotType">
    ): Promise<number> {
        const policyCtx = await this.loadPolicySnapshot(user.id);
        const deptSlug =
            shot.departmentId !== null
                ? ((policyCtx.deptById.get(shot.departmentId)?.slug as DepartmentSlug | undefined) ?? shotTypeToDepartment[shot.shotType])
                : shotTypeToDepartment[shot.shotType];
        return this.resolvePolicyForDepartment(user, policyCtx, deptSlug).hardMaxFileBytes;
    }

    public async getPolicyOverview(): Promise<WorkspacePolicyOverviewDto> {
        const studio = await this.ensureStudioSettings();
        const [deptRows, pendingCountRows] = await Promise.all([
            this.database.select().from(departments).orderBy(asc(departments.name)),
            this.database
                .select({ total: count() })
                .from(workspaceUploadRequests)
                .where(eq(workspaceUploadRequests.status, WorkspaceUploadRequestStatus.Pending))
        ]);
        const minBytes = 1024 * 1024;
        const effectiveStudioHard = Math.max(minBytes, Math.min(this.serverHardMaxBytes, studio.hardMaxFileBytes));
        const effectiveStudioDirect = Math.max(minBytes, Math.min(this.serverHardMaxBytes, studio.directUploadLimitBytes));
        return {
            serverHardMaxBytes: this.serverHardMaxBytes,
            pendingUploadRequestCount: pendingCountRows[0]?.total ?? 0,
            studio: {
                directUploadLimitBytes: effectiveStudioDirect,
                hardMaxFileBytes: effectiveStudioHard,
                requiredBlenderVersion: studio.requiredBlenderVersion ?? null,
                enforceLinkChecks: studio.enforceLinkChecks,
                updatedAt: studio.updatedAt.toISOString()
            },
            departments: deptRows.map((dept) => this.toDepartmentPolicyDto(dept, effectiveStudioDirect, effectiveStudioHard))
        };
    }

    public async updateStudioPolicy(actor: AuthenticatedUser, input: UpdateStudioPolicyInput): Promise<WorkspaceStudioPolicyDto> {
        if (!hasAtLeast(actor.role, Role.Admin)) {
            throw new ForbiddenError("Only studio admins may update global workspace limits and defaults.");
        }
        const current = await this.ensureStudioSettings();
        if (input.directUploadLimitBytes !== undefined && input.directUploadLimitBytes > this.serverHardMaxBytes) {
            throw new UnprocessableError(
                `Direct upload limit cannot exceed server max (${Math.round(this.serverHardMaxBytes / (1024 * 1024))} MB).`,
                ErrorCode.ValidationFailed
            );
        }
        if (input.hardMaxFileBytes !== undefined && input.hardMaxFileBytes > this.serverHardMaxBytes) {
            throw new UnprocessableError(
                `Hard max file limit cannot exceed server ceiling (${Math.round(this.serverHardMaxBytes / (1024 * 1024))} MB).`,
                ErrorCode.ValidationFailed
            );
        }
        const nextDirect = input.directUploadLimitBytes ?? current.directUploadLimitBytes;
        const nextHard = input.hardMaxFileBytes ?? current.hardMaxFileBytes;
        const nextVersion = input.requiredBlenderVersion === undefined ? current.requiredBlenderVersion : input.requiredBlenderVersion;
        const nextEnforce = input.enforceLinkChecks ?? current.enforceLinkChecks;

        const [updated] = await this.database
            .update(workspaceSettings)
            .set({
                directUploadLimitBytes: nextDirect,
                hardMaxFileBytes: nextHard,
                requiredBlenderVersion: nextVersion,
                enforceLinkChecks: nextEnforce,
                updatedAt: new Date()
            })
            .where(eq(workspaceSettings.id, 1))
            .returning();
        const saved = updated!;
        return {
            directUploadLimitBytes: saved.directUploadLimitBytes,
            hardMaxFileBytes: saved.hardMaxFileBytes,
            requiredBlenderVersion: saved.requiredBlenderVersion ?? null,
            enforceLinkChecks: saved.enforceLinkChecks,
            updatedAt: saved.updatedAt.toISOString()
        };
    }

    public async updateDepartmentPolicy(
        actor: AuthenticatedUser,
        departmentId: string,
        input: UpdateDepartmentPolicyInput
    ): Promise<WorkspaceDepartmentPolicyDto> {
        const [dept] = await this.database.select().from(departments).where(eq(departments.id, departmentId)).limit(1);
        if (dept === undefined) {
            throw new NotFoundError("Department");
        }
        const studio = await this.ensureStudioSettings();
        const isAdmin = hasAtLeast(actor.role, Role.Admin);
        const deptSlug = dept.slug as DepartmentSlug;
        if (!isAdmin) {
            if (!hasAtLeast(actor.role, Role.Supervisor) || !supervisedDepartmentSlugsOf(actor).has(deptSlug)) {
                throw new ForbiddenError("You can only update workspace policies for departments you supervise.");
            }
            const supervisorCap = Math.min(this.serverHardMaxBytes, studio.hardMaxFileBytes);
            if (
                input.directUploadLimitBytes !== undefined &&
                input.directUploadLimitBytes !== null &&
                input.directUploadLimitBytes > supervisorCap
            ) {
                throw new ForbiddenError("Only admins may set limits above the studio hard max ceiling.");
            }
            if (input.hardMaxFileBytes !== undefined && input.hardMaxFileBytes !== null && input.hardMaxFileBytes > supervisorCap) {
                throw new ForbiddenError("Only admins may raise department hard limits above the studio hard max ceiling.");
            }
        }
        if (
            input.directUploadLimitBytes !== undefined &&
            input.directUploadLimitBytes !== null &&
            input.directUploadLimitBytes > this.serverHardMaxBytes
        ) {
            throw new UnprocessableError("Limit exceeds server ceiling.", ErrorCode.ValidationFailed);
        }
        if (input.hardMaxFileBytes !== undefined && input.hardMaxFileBytes !== null && input.hardMaxFileBytes > this.serverHardMaxBytes) {
            throw new UnprocessableError("Hard max exceeds server ceiling.", ErrorCode.ValidationFailed);
        }

        const [updated] = await this.database
            .update(departments)
            .set({
                ...(input.directUploadLimitBytes !== undefined ? { workspaceDirectUploadLimitBytes: input.directUploadLimitBytes } : {}),
                ...(input.hardMaxFileBytes !== undefined ? { workspaceHardMaxFileBytes: input.hardMaxFileBytes } : {}),
                ...(input.contributorsCanReadPeerWip !== undefined ? { contributorsCanReadPeerWip: input.contributorsCanReadPeerWip } : {}),
                updatedAt: new Date()
            })
            .where(eq(departments.id, departmentId))
            .returning();

        const effectiveStudioHard = Math.max(1024 * 1024, Math.min(this.serverHardMaxBytes, studio.hardMaxFileBytes));
        const effectiveStudioDirect = Math.max(1024 * 1024, Math.min(this.serverHardMaxBytes, studio.directUploadLimitBytes));
        return this.toDepartmentPolicyDto(updated!, effectiveStudioDirect, effectiveStudioHard);
    }

    public async listUserPolicies(): Promise<WorkspaceUserPolicyDto[]> {
        const rows = await this.database.select().from(workspaceUserPolicies);
        return rows.map((row) => this.toUserPolicyDto(row));
    }

    public async updateUserPolicy(
        actor: AuthenticatedUser,
        targetUserId: string,
        input: UpdateUserPolicyInput
    ): Promise<WorkspaceUserPolicyDto> {
        const [target] = await this.database.select().from(users).where(eq(users.id, targetUserId)).limit(1);
        if (target === undefined) {
            throw new NotFoundError("User");
        }
        if (actor.id === targetUserId && !hasAtLeast(actor.role, Role.Admin)) {
            throw new ForbiddenError("You cannot modify your own workspace permissions or upload limits.");
        }
        if (target.role === Role.SuperAdmin && actor.role !== Role.SuperAdmin) {
            throw new ForbiddenError("Only a super admin can change another super admin's workspace overrides.");
        }
        const studio = await this.ensureStudioSettings();
        const isAdmin = hasAtLeast(actor.role, Role.Admin);
        if (!isAdmin) {
            if (!hasAtLeast(actor.role, Role.Supervisor) || !isHigherThan(actor.role, target.role)) {
                throw new ForbiddenError("You can only manage workspace permissions for contributors below your role.");
            }
            if (input.writeAssetsAccess !== undefined || input.readAllDeptsAccess !== undefined) {
                throw new ForbiddenError("Only admins may override Assets/ write or cross-department read permissions.");
            }
            const supervised = supervisedDepartmentSlugsOf(actor);
            const supervisedContributorSpecs = new Set(
                departmentDefinitions.filter((def) => supervised.has(def.slug)).flatMap((def) => def.contributorSpecialties)
            );
            const inSupervisedDept =
                target.specialties.length === 0 || target.specialties.some((spec) => supervisedContributorSpecs.has(spec));
            if (!inSupervisedDept) {
                throw new ForbiddenError("You can only adjust workspace limits for contributors in your supervised department.");
            }
            const supervisorCap = Math.min(this.serverHardMaxBytes, studio.hardMaxFileBytes);
            if (
                input.directUploadLimitBytes !== undefined &&
                input.directUploadLimitBytes !== null &&
                input.directUploadLimitBytes > supervisorCap
            ) {
                throw new ForbiddenError("Only admins may set user limits above the studio hard max ceiling.");
            }
            if (input.hardMaxFileBytes !== undefined && input.hardMaxFileBytes !== null && input.hardMaxFileBytes > supervisorCap) {
                throw new ForbiddenError("Only admins may set user hard limits above the studio hard max ceiling.");
            }
        }
        if (
            input.directUploadLimitBytes !== undefined &&
            input.directUploadLimitBytes !== null &&
            input.directUploadLimitBytes > this.serverHardMaxBytes
        ) {
            throw new UnprocessableError("Limit exceeds server ceiling.", ErrorCode.ValidationFailed);
        }
        if (input.hardMaxFileBytes !== undefined && input.hardMaxFileBytes !== null && input.hardMaxFileBytes > this.serverHardMaxBytes) {
            throw new UnprocessableError("Hard max exceeds server ceiling.", ErrorCode.ValidationFailed);
        }

        const [existing] = await this.database
            .select()
            .from(workspaceUserPolicies)
            .where(eq(workspaceUserPolicies.userId, targetUserId))
            .limit(1);

        const nextIsFrozen = input.isFrozen ?? existing?.isFrozen ?? false;
        const nextWriteAssets = input.writeAssetsAccess ?? existing?.writeAssetsAccess ?? "inherit";
        const nextBypassApproval = input.bypassApprovalAccess ?? existing?.bypassApprovalAccess ?? "inherit";
        const nextReadAllDepts = input.readAllDeptsAccess ?? existing?.readAllDeptsAccess ?? "inherit";
        const nextDirect =
            input.directUploadLimitBytes === undefined ? (existing?.directUploadLimitBytes ?? null) : input.directUploadLimitBytes;
        const nextHard = input.hardMaxFileBytes === undefined ? (existing?.hardMaxFileBytes ?? null) : input.hardMaxFileBytes;
        const now = new Date();

        const [saved] = await this.database
            .insert(workspaceUserPolicies)
            .values({
                userId: targetUserId,
                isFrozen: nextIsFrozen,
                writeAssetsAccess: nextWriteAssets,
                bypassApprovalAccess: nextBypassApproval,
                readAllDeptsAccess: nextReadAllDepts,
                directUploadLimitBytes: nextDirect,
                hardMaxFileBytes: nextHard,
                updatedBy: actor.id
            })
            .onConflictDoUpdate({
                target: workspaceUserPolicies.userId,
                set: {
                    isFrozen: nextIsFrozen,
                    writeAssetsAccess: nextWriteAssets,
                    bypassApprovalAccess: nextBypassApproval,
                    readAllDeptsAccess: nextReadAllDepts,
                    directUploadLimitBytes: nextDirect,
                    hardMaxFileBytes: nextHard,
                    updatedBy: actor.id,
                    updatedAt: now
                }
            })
            .returning();

        return this.toUserPolicyDto(saved!);
    }

    private assertStorageEnabled(): void {
        if (!this.storage.isEnabled(StorageBucket.Deliverables)) {
            throw new ServiceUnavailableError("Cloudflare R2 deliverable storage is not configured on this server.");
        }
    }

    private assertSingleEntryVersion(
        filePath: string,
        expectedBaseVersion: number | undefined,
        candidateSha256: string | null,
        existingEntry: WorkspaceEntryRecord | undefined,
        isDelete: boolean
    ): void {
        if (expectedBaseVersion === undefined) {
            return;
        }
        if (isDelete) {
            if (existingEntry !== undefined && !existingEntry.isDeleted && existingEntry.version !== expectedBaseVersion) {
                throw new ConflictError(
                    `Delete conflict on ${filePath}: server is v${existingEntry.version}, local base is v${expectedBaseVersion}. Pull latest first.`
                );
            }
            return;
        }
        if (existingEntry !== undefined && !existingEntry.isDeleted) {
            if (expectedBaseVersion !== existingEntry.version && existingEntry.objectSha256 !== candidateSha256) {
                throw new ConflictError(
                    `Conflict on ${filePath}: remote is v${existingEntry.version}, your local base is v${expectedBaseVersion}. Pull latest changes first.`
                );
            }
        } else if (existingEntry !== undefined && existingEntry.isDeleted) {
            if (expectedBaseVersion !== 0 && expectedBaseVersion !== existingEntry.version) {
                throw new ConflictError(
                    `Conflict on ${filePath}: file was deleted remotely at v${existingEntry.version}. Pull latest changes first.`
                );
            }
        }
    }

    private async assertNoEntryConflicts(
        files: readonly WorkspaceManifestFileDto[],
        deletions: readonly { readonly path: string; readonly baseVersion?: number | undefined }[]
    ): Promise<void> {
        const checked = [
            ...files.filter((f) => f.baseVersion !== undefined).map((f) => f.path),
            ...deletions.filter((d) => d.baseVersion !== undefined).map((d) => d.path)
        ];
        if (checked.length === 0) {
            return;
        }
        const existingRows = await this.database
            .select()
            .from(workspaceEntries)
            .where(inArray(workspaceEntries.path, [...new Set(checked)]));
        const byPath = new Map(existingRows.map((row) => [row.path, row]));
        for (const file of files) {
            this.assertSingleEntryVersion(file.path, file.baseVersion, file.sha256, byPath.get(file.path), false);
        }
        for (const del of deletions) {
            this.assertSingleEntryVersion(del.path, del.baseVersion, null, byPath.get(del.path), true);
        }
    }

    private async measureRollingUnapprovedBytes(userId: string): Promise<number> {
        const cutoff = new Date(Date.now() - requestLifetimeMs);
        const rows = await this.database
            .select({ newBytes: workspaceCheckpoints.newBytes })
            .from(workspaceCheckpoints)
            .where(
                and(
                    eq(workspaceCheckpoints.authorId, userId),
                    isNull(workspaceCheckpoints.uploadRequestId),
                    gte(workspaceCheckpoints.createdAt, cutoff)
                )
            );
        return rows.reduce((sum, row) => sum + Math.max(0, row.newBytes), 0);
    }

    private async validateAndMeasureFiles(
        user: AuthenticatedUser,
        files: readonly WorkspaceManifestFileDto[],
        explicitDepartment: DepartmentSlug | undefined,
        policyCtx: PolicySnapshot
    ): Promise<{
        readonly normalizedFiles: WorkspaceManifestFileDto[];
        readonly classifiedByPath: Map<string, ClassifiedWorkspacePath>;
        readonly existingHashes: Set<string>;
        readonly totalNewBytes: number;
        readonly effectiveDept: DepartmentSlug;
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
        const shotDepts = new Set<DepartmentSlug>();
        let inferredShotId: string | null = null;

        for (const rawFile of files) {
            const cleanPath = normalizeWorkspacePath(rawFile.path);
            if (classifiedByPath.has(cleanPath)) {
                throw new UnprocessableError(`Duplicate workspace file in manifest: ${cleanPath}`, ErrorCode.ValidationFailed);
            }
            const classified = classifyWorkspacePath(cleanPath, shotsByCode);
            const fileDeptSlug = classified.departmentSlug ?? DepartmentSlug.Assets;
            const filePolicy = this.resolvePolicyForDepartment(user, policyCtx, fileDeptSlug);
            assertCanWriteClassifiedPath(user, classified, hasActiveAssetsClaim, filePolicy);
            if (rawFile.sizeBytes > filePolicy.hardMaxFileBytes) {
                const maxMb = Math.round(filePolicy.hardMaxFileBytes / (1024 * 1024));
                throw new ApplicationError(413, ErrorCode.PayloadTooLarge, `${cleanPath} exceeds maximum allowed file size (${maxMb} MB).`);
            }
            classifiedByPath.set(cleanPath, classified);
            normalizedFiles.push({
                path: cleanPath,
                sha256: rawFile.sha256,
                sizeBytes: rawFile.sizeBytes,
                contentType: rawFile.contentType,
                ...(rawFile.baseVersion !== undefined ? { baseVersion: rawFile.baseVersion } : {})
            });
            if (classified.departmentSlug !== null) {
                shotDepts.add(classified.departmentSlug);
            }
            if (inferredShotId === null && classified.shot !== null) {
                inferredShotId = classified.shot.id;
            }
        }

        // keep Assets/ uploads strictly routed to Assets supervisors even if client selects a shot dept
        let effectiveDept = DepartmentSlug.Assets;
        if (shotDepts.size === 1) {
            effectiveDept = [...shotDepts][0]!;
        } else if (shotDepts.size > 1) {
            effectiveDept = explicitDepartment ?? [...shotDepts][0]!;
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
            effectiveDept,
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

    private toEntryDto(entry: WorkspaceEntryRecord, updatedBy: UserSummaryRow | null, shaVerified = true): WorkspaceEntryDto {
        return {
            path: entry.path,
            rootKind: entry.rootKind,
            departmentSlug: entry.departmentSlug,
            shotId: entry.shotId,
            objectSha256: entry.objectSha256,
            sizeBytes: entry.sizeBytes,
            version: entry.version,
            isDeleted: entry.isDeleted,
            shaVerified,
            updatedBy: updatedBy === null ? null : toUserSummary(updatedBy),
            createdAt: entry.createdAt.toISOString(),
            updatedAt: entry.updatedAt.toISOString()
        };
    }

    private async assertValidBlendUpload(filePath: string, storageKey: string, sizeBytes: number): Promise<void> {
        if (!filePath.toLowerCase().endsWith(".blend") || sizeBytes <= 0 || typeof this.storage.getObject !== "function") {
            return;
        }
        const header = await this.storage.getObject(StorageBucket.Deliverables, storageKey, 65536);
        if (header === null || !(await matchesDeliverableKind(header, "blend"))) {
            await this.storage.deleteObject(StorageBucket.Deliverables, storageKey).catch(() => undefined);
            throw new UnprocessableError(
                `${filePath} does not match a valid Blender (.blend) file header.`,
                ErrorCode.UnsupportedMediaType
            );
        }
    }

    public async assertNotFrozen(user: Pick<AuthenticatedUser, "id" | "role">): Promise<void> {
        if (hasAtLeast(user.role, Role.SuperAdmin)) {
            return;
        }
        const [policy] = await this.database
            .select({ isFrozen: workspaceUserPolicies.isFrozen })
            .from(workspaceUserPolicies)
            .where(eq(workspaceUserPolicies.userId, user.id))
            .limit(1);
        if (policy?.isFrozen === true) {
            throw new ForbiddenError("Your workspace sync access is currently frozen by studio staff.");
        }
    }

    private async ensureStudioSettings(): Promise<WorkspaceSettingsRecord> {
        const [existing] = await this.database.select().from(workspaceSettings).where(eq(workspaceSettings.id, 1)).limit(1);
        if (existing !== undefined) {
            return existing;
        }
        await this.database
            .insert(workspaceSettings)
            .values({
                id: 1,
                directUploadLimitBytes: workspaceDirectUploadLimitBytes,
                hardMaxFileBytes: Math.max(1024 * 1024, this.serverHardMaxBytes),
                requiredBlenderVersion: null,
                enforceLinkChecks: false
            })
            .onConflictDoNothing();
        const [created] = await this.database.select().from(workspaceSettings).where(eq(workspaceSettings.id, 1)).limit(1);
        return created!;
    }

    private async loadPolicySnapshot(userId: string): Promise<PolicySnapshot> {
        const [studio, userPolicyRows, deptRows] = await Promise.all([
            this.ensureStudioSettings(),
            this.database.select().from(workspaceUserPolicies).where(eq(workspaceUserPolicies.userId, userId)).limit(1),
            this.database.select().from(departments).orderBy(asc(departments.name))
        ]);
        const deptBySlug = new Map<DepartmentSlug, DepartmentRecord>();
        const deptById = new Map<string, DepartmentRecord>();
        const readablePeerWipDepts = new Set<DepartmentSlug>();
        for (const dept of deptRows) {
            const slug = dept.slug as DepartmentSlug;
            deptBySlug.set(slug, dept);
            deptById.set(dept.id, dept);
            if (dept.contributorsCanReadPeerWip) {
                readablePeerWipDepts.add(slug);
            }
        }
        return {
            studio,
            userPolicy: userPolicyRows[0] ?? null,
            deptRows,
            deptBySlug,
            deptById,
            readablePeerWipDepts
        };
    }

    private resolvePolicyForDepartment(
        user: Pick<AuthenticatedUser, "role" | "specialties">,
        snapshot: PolicySnapshot,
        departmentSlug?: DepartmentSlug
    ): EffectiveWorkspacePolicy {
        const dept = departmentSlug !== undefined ? snapshot.deptBySlug.get(departmentSlug) : undefined;
        return resolveEffectiveWorkspacePolicy(user, {
            serverHardMaxBytes: this.serverHardMaxBytes,
            studioDirectLimitBytes: snapshot.studio.directUploadLimitBytes,
            studioHardMaxBytes: snapshot.studio.hardMaxFileBytes,
            deptDirectLimitBytes: dept?.workspaceDirectUploadLimitBytes ?? null,
            deptHardMaxBytes: dept?.workspaceHardMaxFileBytes ?? null,
            readablePeerWipDepts: snapshot.readablePeerWipDepts,
            userPolicy: snapshot.userPolicy
        });
    }

    private toDepartmentPolicyDto(
        dept: DepartmentRecord,
        studioDirectLimitBytes: number,
        studioHardMaxBytes: number
    ): WorkspaceDepartmentPolicyDto {
        const minBytes = 1024 * 1024;
        const effectiveHard = Math.max(minBytes, Math.min(this.serverHardMaxBytes, dept.workspaceHardMaxFileBytes ?? studioHardMaxBytes));
        const effectiveDirect = Math.max(
            minBytes,
            Math.min(this.serverHardMaxBytes, dept.workspaceDirectUploadLimitBytes ?? studioDirectLimitBytes)
        );
        return {
            departmentId: dept.id,
            slug: dept.slug as DepartmentSlug,
            name: dept.name,
            directUploadLimitBytes: dept.workspaceDirectUploadLimitBytes ?? null,
            hardMaxFileBytes: dept.workspaceHardMaxFileBytes ?? null,
            effectiveDirectUploadLimitBytes: effectiveDirect,
            effectiveHardMaxFileBytes: effectiveHard,
            contributorsCanReadPeerWip: dept.contributorsCanReadPeerWip,
            updatedAt: dept.updatedAt.toISOString()
        };
    }

    private toUserPolicyDto(row: WorkspaceUserPolicyRecord): WorkspaceUserPolicyDto {
        return {
            userId: row.userId,
            isFrozen: row.isFrozen,
            writeAssetsAccess: row.writeAssetsAccess,
            bypassApprovalAccess: row.bypassApprovalAccess,
            readAllDeptsAccess: row.readAllDeptsAccess,
            directUploadLimitBytes: row.directUploadLimitBytes ?? null,
            hardMaxFileBytes: row.hardMaxFileBytes ?? null,
            updatedAt: row.updatedAt.toISOString()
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

    public async relocateShotEntries(shotId: string, nextShotCode: string, nextDepartmentSlug: DepartmentSlug): Promise<void> {
        await this.database.transaction(async (transaction) => {
            const rows = await transaction
                .select()
                .from(workspaceEntries)
                .where(and(eq(workspaceEntries.shotId, shotId), eq(workspaceEntries.rootKind, WorkspaceRootKind.Shots)))
                .for("update");
            for (const entry of rows) {
                const parts = entry.path.split("/");
                if (parts.length < 4) {
                    continue;
                }
                const nextPath = `Shots/${nextDepartmentSlug}/${nextShotCode}/${parts.slice(3).join("/")}`;
                if (nextPath === entry.path && entry.departmentSlug === nextDepartmentSlug) {
                    continue;
                }
                const [conflict] = await transaction
                    .select({ path: workspaceEntries.path })
                    .from(workspaceEntries)
                    .where(eq(workspaceEntries.path, nextPath))
                    .limit(1);
                if (conflict !== undefined && conflict.path !== entry.path) {
                    continue;
                }
                await transaction
                    .update(workspaceEntries)
                    .set({
                        path: nextPath,
                        departmentSlug: nextDepartmentSlug,
                        version: entry.version + 1,
                        updatedAt: new Date()
                    })
                    .where(eq(workspaceEntries.path, entry.path));
            }
        });
    }
}
