import {
    isBlockedWorkspaceExtension,
    shotTypeToDepartment,
    type DepartmentSlug,
    type ShotDto,
    type WorkspaceEntryDto,
    type WorkspaceManifestFileDto
} from "@platform/contracts";
import { platformApi } from "@/Api/PlatformApi";
import { sha256File } from "./Sha256";

export function shotDepartmentSlugOf(
    shot: Pick<ShotDto, "departmentId" | "shotType">,
    deptSlugById: ReadonlyMap<string, DepartmentSlug>
): DepartmentSlug {
    return (shot.departmentId ? deptSlugById.get(shot.departmentId) : undefined) ?? shotTypeToDepartment[shot.shotType];
}

export async function openWorkspaceDownload(filePath: string): Promise<void> {
    const res = await platformApi.workspaceDownloadUrls([filePath]);
    const target = res.items[0]?.url;
    if (!target) {
        throw new Error("No download link returned.");
    }
    window.open(target, "_blank", "noopener,noreferrer");
}

export type WorkspaceUploadOutcome =
    | { readonly status: "committed" }
    | {
          readonly status: "approval_required";
          readonly files: readonly File[];
          readonly manifestFiles: readonly WorkspaceManifestFileDto[];
          readonly departmentSlug: DepartmentSlug;
          readonly shotId: string | null;
          readonly totalNewBytes: number;
          readonly limitBytes: number;
      };

export function normalizeSubfolder(raw: string): string {
    return raw.replace(/\\/gu, "/").replace(/^\/+|\/+$/gu, "");
}

async function assertSafeWorkspaceFile(file: File): Promise<void> {
    if (isBlockedWorkspaceExtension(file.name)) {
        throw new Error(`Executable or unsafe file type is blocked from workspace sync: ${file.name}`);
    }
    if (file.name.toLowerCase().endsWith(".blend")) {
        const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
        const isRaw =
            head.length >= 12 &&
            head[0] === 0x42 &&
            head[1] === 0x4c &&
            head[2] === 0x45 &&
            head[3] === 0x4e &&
            head[4] === 0x44 &&
            head[5] === 0x45 &&
            head[6] === 0x52;
        const isGzip = head.length >= 3 && head[0] === 0x1f && head[1] === 0x8b && head[2] === 0x08;
        const isZstd = head.length >= 4 && head[0] === 0x28 && head[1] === 0xb5 && head[2] === 0x2f && head[3] === 0xfd;
        if (!isRaw && !isGzip && !isZstd) {
            throw new Error(`Invalid Blender (.blend) file header: ${file.name}`);
        }
    }
}

export async function buildWorkspaceManifestFiles(
    files: readonly File[],
    targetPrefix: string,
    subFolder: string,
    entries: readonly WorkspaceEntryDto[],
    onFileHashed?: (index: number, total: number, file: File) => void
): Promise<WorkspaceManifestFileDto[]> {
    const cleanSub = normalizeSubfolder(subFolder);
    const cleanPrefix = targetPrefix.replace(/\/+$/gu, "");
    const entryVersionByPath = new Map(entries.filter((e) => !e.isDeleted).map((e) => [e.path, e.version]));
    const manifestFiles: WorkspaceManifestFileDto[] = [];

    for (let i = 0; i < files.length; i++) {
        const file = files[i]!;
        await assertSafeWorkspaceFile(file);
        onFileHashed?.(i, files.length, file);
        const sha256 = await sha256File(file);
        const relPath = cleanSub.length > 0 ? `${cleanPrefix}/${cleanSub}/${file.name}` : `${cleanPrefix}/${file.name}`;
        manifestFiles.push({
            path: relPath,
            sha256,
            sizeBytes: file.size,
            contentType: file.type || "application/octet-stream",
            baseVersion: entryVersionByPath.get(relPath) ?? 0
        });
    }
    return manifestFiles;
}

export async function uploadWorkspaceFiles(options: {
    readonly files: readonly File[];
    readonly manifestFiles: readonly WorkspaceManifestFileDto[];
    readonly departmentSlug: DepartmentSlug;
    readonly shotId: string | null;
    readonly message: string;
    readonly uploadRequestId?: string | null;
    readonly onProgress?: (fraction: number, label: string) => void;
}): Promise<WorkspaceUploadOutcome> {
    const { files, manifestFiles, departmentSlug, shotId, message, uploadRequestId = null, onProgress } = options;
    const prepared = await platformApi.prepareWorkspaceUploads({
        departmentSlug,
        shotId,
        uploadRequestId,
        files: manifestFiles
    });
    if (prepared.status === "approval_required") {
        return {
            status: "approval_required",
            files,
            manifestFiles,
            departmentSlug: prepared.departmentSlug,
            shotId: prepared.shotId,
            totalNewBytes: prepared.totalNewBytes,
            limitBytes: prepared.limitBytes
        };
    }

    const total = Math.max(1, prepared.items.length);
    const fileByPath = new Map(manifestFiles.map((m, idx) => [m.path, files[idx]!]));
    let done = 0;

    for (const item of prepared.items) {
        if (item.mode === "existing") {
            done += 1;
            onProgress?.(done / total, `Verified ${item.path}`);
            continue;
        }
        const blob = fileByPath.get(item.path);
        if (blob === undefined) {
            throw new Error(`Missing local file for ${item.path}`);
        }
        onProgress?.(done / total, `Uploading ${item.path}`);
        if (item.mode === "single") {
            const res = await fetch(item.upload.url, {
                method: item.upload.method,
                headers: item.upload.headers,
                body: blob
            });
            if (!res.ok) {
                throw new Error(`Storage rejected ${item.path} (HTTP ${res.status}).`);
            }
        } else {
            const completedParts: { partNumber: number; eTag: string }[] = [];
            try {
                let offset = 0;
                for (const part of item.parts) {
                    const chunk = blob.slice(offset, offset + part.sizeBytes);
                    offset += part.sizeBytes;
                    const res = await fetch(part.url, { method: "PUT", body: chunk });
                    if (!res.ok) {
                        throw new Error(`Multipart chunk ${part.partNumber} failed (HTTP ${res.status}).`);
                    }
                    const eTag = res.headers.get("etag") ?? res.headers.get("ETag") ?? `"part-${part.partNumber}"`;
                    completedParts.push({ partNumber: part.partNumber, eTag });
                }
                await platformApi.completeWorkspaceMultipart({
                    key: item.key,
                    uploadId: item.uploadId,
                    sha256: item.sha256,
                    parts: completedParts
                });
            } catch (err) {
                await platformApi.abortWorkspaceMultipart({ key: item.key, uploadId: item.uploadId }).catch(() => undefined);
                throw err;
            }
        }
        done += 1;
        onProgress?.(done / total, `Uploaded ${item.path}`);
    }

    await platformApi.commitWorkspaceCheckpoint({
        departmentSlug,
        shotId,
        uploadRequestId,
        message: message.trim() || "Workspace upload",
        files: manifestFiles
    });
    return { status: "committed" };
}
