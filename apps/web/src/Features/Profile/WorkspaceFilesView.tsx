"use client";

import {
    departmentDefinitions,
    DepartmentSlug,
    Role,
    shotTypeToDepartment,
    WorkspaceRootKind,
    WorkspaceUploadRequestStatus,
    type ShotDto,
    type UserDto,
    type WorkspaceEntryDto,
    type WorkspaceManifestFileDto,
    type WorkspaceUploadRequestDto
} from "@platform/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Download, FolderOpen, RefreshCw, ShieldAlert, Upload, X } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, type ChangeEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { ApiError, describeError } from "@/Api/ApiClient";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { PageHeader } from "@/Components/Common/PageHeader";
import { RelativeTime } from "@/Components/Common/RelativeTime";
import { Section } from "@/Components/Common/Section";
import { EmptyState, ErrorState, LoadingRows, RequireRole } from "@/Components/Common/States";
import { Tone, ToneBadge } from "@/Components/Common/StatusBadge";
import { Alert, AlertDescription, AlertTitle } from "@/Components/Ui/alert";
import { Button } from "@/Components/Ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/Components/Ui/card";
import { Input } from "@/Components/Ui/input";
import { Label } from "@/Components/Ui/label";
import { Progress } from "@/Components/Ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/Components/Ui/select";
import { useSession } from "@/Hooks/UseSession";
import { hasAtLeast } from "@/Lib/Roles";
import { sha256File } from "@/Lib/Sha256";

function formatBytes(bytes: number): string {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KB`;
    }
    if (bytes < 1024 * 1024 * 1024) {
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const requestStatusTone: Readonly<Record<WorkspaceUploadRequestStatus, Tone>> = {
    [WorkspaceUploadRequestStatus.Pending]: Tone.Warning,
    [WorkspaceUploadRequestStatus.Approved]: Tone.Positive,
    [WorkspaceUploadRequestStatus.Denied]: Tone.Negative,
    [WorkspaceUploadRequestStatus.Expired]: Tone.Neutral,
    [WorkspaceUploadRequestStatus.Consumed]: Tone.Info
};

interface PendingApprovalState {
    readonly files: readonly File[];
    readonly manifestFiles: readonly WorkspaceManifestFileDto[];
    readonly departmentSlug: DepartmentSlug;
    readonly shotId: string | null;
    readonly totalNewBytes: number;
    readonly limitBytes: number;
    readonly requestId: string | null;
}

function defaultTargetPrefix(
    claims: readonly ShotDto[],
    canWriteAssets: boolean
): { target: string; shotId: string | null; dept: DepartmentSlug } {
    const first = claims[0];
    if (first !== undefined) {
        const dept = shotTypeToDepartment[first.shotType];
        return { target: `Shots/${dept}/${first.shotCode}`, shotId: first.id, dept };
    }
    if (canWriteAssets) {
        return { target: "Assets", shotId: null, dept: DepartmentSlug.Assets };
    }
    return { target: "Assets", shotId: null, dept: DepartmentSlug.Assets };
}

function UploadPanel({
    activeClaims,
    entries,
    directLimitBytes,
    hardMaxFileBytes,
    canBypassApproval,
    canWriteAssetsFromServer,
    onCommitted
}: {
    readonly activeClaims: readonly ShotDto[];
    readonly entries: readonly WorkspaceEntryDto[];
    readonly directLimitBytes: number;
    readonly hardMaxFileBytes: number;
    readonly canBypassApproval: boolean;
    readonly canWriteAssetsFromServer: boolean;
    readonly onCommitted: () => void;
}): ReactNode {
    const hasAssetsClaim = activeClaims.some((s) => shotTypeToDepartment[s.shotType] === DepartmentSlug.Assets);
    const canWriteAssets = canWriteAssetsFromServer || hasAssetsClaim;
    const directLimitMb = Math.max(1, Math.round(directLimitBytes / (1024 * 1024)));
    const hardMaxMb = Math.max(1, Math.round(hardMaxFileBytes / (1024 * 1024)));
    const initial = useMemo(() => defaultTargetPrefix(activeClaims, canWriteAssets), [activeClaims, canWriteAssets]);

    const [targetOption, setTargetOption] = useState<string>(initial.shotId ?? (canWriteAssets ? "assets" : ""));
    const [subFolder, setSubFolder] = useState("");
    const [commitMessage, setCommitMessage] = useState("");
    const [selectedFiles, setSelectedFiles] = useState<readonly File[]>([]);
    const [uploadProgress, setUploadProgress] = useState<string | null>(null);
    const [progressFraction, setProgressFraction] = useState<number>(0);
    const [approvalNote, setApprovalNote] = useState("");
    const [pendingApproval, setPendingApproval] = useState<PendingApprovalState | null>(null);

    const resolvedTarget = useMemo(() => {
        if (targetOption === "assets") {
            return { prefix: "Assets", shotId: null as string | null, departmentSlug: DepartmentSlug.Assets };
        }
        const claim = activeClaims.find((c) => c.id === targetOption) ?? activeClaims[0];
        if (claim !== undefined) {
            const dept = shotTypeToDepartment[claim.shotType];
            return { prefix: `Shots/${dept}/${claim.shotCode}`, shotId: claim.id, departmentSlug: dept };
        }
        return { prefix: "Assets", shotId: null as string | null, departmentSlug: DepartmentSlug.Assets };
    }, [activeClaims, targetOption]);

    const polledRequest = useQuery({
        queryKey: queryKeys.workspaceUploadRequest(pendingApproval?.requestId ?? "none"),
        queryFn: () => platformApi.workspaceUploadRequest(pendingApproval!.requestId!),
        enabled: pendingApproval?.requestId !== null && pendingApproval?.requestId !== undefined,
        refetchInterval: (query) => {
            const st = query.state.data?.status;
            return st === WorkspaceUploadRequestStatus.Pending ? 4000 : false;
        }
    });

    const uploadFiles = async (
        files: readonly File[],
        manifestFiles: readonly WorkspaceManifestFileDto[],
        departmentSlug: DepartmentSlug,
        shotId: string | null,
        uploadRequestId: string | null
    ): Promise<boolean> => {
        const prepared = await platformApi.prepareWorkspaceUploads({
            departmentSlug,
            shotId,
            uploadRequestId,
            files: manifestFiles
        });
        if (prepared.status === "approval_required") {
            setPendingApproval({
                files,
                manifestFiles,
                departmentSlug: prepared.departmentSlug,
                shotId: prepared.shotId,
                totalNewBytes: prepared.totalNewBytes,
                limitBytes: prepared.limitBytes,
                requestId: null
            });
            return false;
        }

        const total = prepared.items.length;
        let done = 0;
        const fileByPath = new Map(manifestFiles.map((m, idx) => [m.path, files[idx]!]));

        for (const item of prepared.items) {
            if (item.mode === "existing") {
                done += 1;
                setProgressFraction(done / total);
                continue;
            }
            const blob = fileByPath.get(item.path);
            if (blob === undefined) {
                throw new Error(`Missing local file for ${item.path}`);
            }
            setUploadProgress(`Uploading ${item.path}`);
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
            setProgressFraction(done / total);
        }

        await platformApi.commitWorkspaceCheckpoint({
            departmentSlug,
            shotId,
            uploadRequestId,
            message: commitMessage.trim() || "Web workspace upload",
            files: manifestFiles
        });
        return true;
    };

    const pushMutation = useMutation({
        mutationFn: async (opts: { readonly reuseApprovalId?: string | null }) => {
            if (pendingApproval !== null && opts.reuseApprovalId) {
                return uploadFiles(
                    pendingApproval.files,
                    pendingApproval.manifestFiles,
                    pendingApproval.departmentSlug,
                    pendingApproval.shotId,
                    opts.reuseApprovalId
                );
            }
            if (selectedFiles.length === 0) {
                throw new Error("Select at least one file.");
            }
            setUploadProgress("Computing SHA-256 checksums...");
            setProgressFraction(0);
            const cleanSub = subFolder.replace(/\\/gu, "/").replace(/^\/+|\/+$/gu, "");
            const entryVersionByPath = new Map(entries.filter((e) => !e.isDeleted).map((e) => [e.path, e.version]));
            const manifestFiles: WorkspaceManifestFileDto[] = [];
            for (const file of selectedFiles) {
                const sha256 = await sha256File(file);
                const relPath =
                    cleanSub.length > 0 ? `${resolvedTarget.prefix}/${cleanSub}/${file.name}` : `${resolvedTarget.prefix}/${file.name}`;
                manifestFiles.push({
                    path: relPath,
                    sha256,
                    sizeBytes: file.size,
                    contentType: file.type || "application/octet-stream",
                    baseVersion: entryVersionByPath.get(relPath) ?? 0
                });
            }
            return uploadFiles(selectedFiles, manifestFiles, resolvedTarget.departmentSlug, resolvedTarget.shotId, null);
        },
        onSuccess: (committed) => {
            setUploadProgress(null);
            if (committed) {
                setSelectedFiles([]);
                setCommitMessage("");
                setPendingApproval(null);
                toast.success("Files synced to studio storage.");
                onCommitted();
            }
        },
        onError: (err) => {
            setUploadProgress(null);
            toast.error(err instanceof ApiError ? err.message : err instanceof Error ? err.message : describeError(err));
        }
    });

    const requestApprovalMutation = useMutation({
        mutationFn: async () => {
            if (pendingApproval === null) {
                throw new Error("No pending upload to approve.");
            }
            return platformApi.createWorkspaceUploadRequest({
                departmentSlug: pendingApproval.departmentSlug,
                shotId: pendingApproval.shotId,
                note: approvalNote.trim() || null,
                files: pendingApproval.manifestFiles
            });
        },
        onSuccess: (created) => {
            setPendingApproval((prev) => (prev === null ? null : { ...prev, requestId: created.id }));
            toast.success("Approval request sent to your department supervisors via Discord DM.");
            onCommitted();
        },
        onError: (err) => {
            toast.error(describeError(err));
        }
    });

    const onFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
        const list = Array.from(event.target.files ?? []);
        setSelectedFiles(list);
        setPendingApproval(null);
    };

    const canUploadAnywhere = canWriteAssets || activeClaims.length > 0;
    const reqStatus = polledRequest.data?.status;

    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-base">Upload files</CardTitle>
                <CardDescription>
                    Upload directly into your active shot folder{canWriteAssets ? " or shared Assets/" : ""}. Max file size: {hardMaxMb} MB.
                    {!canBypassApproval && ` New uploads over ${directLimitMb} MB require Department Supervisor approval.`}
                </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                {!canUploadAnywhere ? (
                    <p className="text-muted-foreground text-xs">
                        Claim a task in the{" "}
                        <Link href="/grabbox" className="underline">
                            Grab-box
                        </Link>{" "}
                        first to unlock folder uploads here or from Blender.
                    </p>
                ) : (
                    <>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <div className="space-y-1.5">
                                <Label>Target directory</Label>
                                <Select value={targetOption} onValueChange={setTargetOption}>
                                    <SelectTrigger>
                                        <SelectValue placeholder="Choose folder" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {activeClaims.map((shot) => {
                                            const dept = shotTypeToDepartment[shot.shotType];
                                            return (
                                                <SelectItem key={shot.id} value={shot.id}>
                                                    Shots/{dept}/{shot.shotCode}
                                                </SelectItem>
                                            );
                                        })}
                                        {canWriteAssets && <SelectItem value="assets">Assets/</SelectItem>}
                                    </SelectContent>
                                </Select>
                            </div>
                            <div className="space-y-1.5">
                                <Label>Subfolder (optional)</Label>
                                <Input
                                    value={subFolder}
                                    onChange={(e) => setSubFolder(e.target.value)}
                                    placeholder="e.g. textures"
                                    disabled={pushMutation.isPending}
                                />
                            </div>
                        </div>

                        <div className="grid gap-4 sm:grid-cols-2">
                            <div className="space-y-1.5">
                                <Label>Files</Label>
                                <Input type="file" multiple onChange={onFileChange} disabled={pushMutation.isPending} />
                            </div>
                            <div className="space-y-1.5">
                                <Label>Checkpoint note</Label>
                                <Input
                                    value={commitMessage}
                                    onChange={(e) => setCommitMessage(e.target.value)}
                                    placeholder="Describe what changed"
                                    disabled={pushMutation.isPending}
                                />
                            </div>
                        </div>

                        {uploadProgress !== null && (
                            <div className="space-y-1">
                                <p className="text-muted-foreground text-xs">{uploadProgress}</p>
                                <Progress value={progressFraction * 100} />
                            </div>
                        )}

                        {pendingApproval !== null && (
                            <Alert className="border-amber-500/40 bg-amber-500/5">
                                <ShieldAlert className="size-4 text-amber-500" />
                                <AlertTitle>Supervisor approval required ({formatBytes(pendingApproval.totalNewBytes)})</AlertTitle>
                                <AlertDescription className="mt-2 space-y-3 text-xs">
                                    <p>
                                        Uploading over {formatBytes(pendingApproval.limitBytes)} requires approval from a{" "}
                                        {pendingApproval.departmentSlug} supervisor.
                                    </p>
                                    {pendingApproval.requestId === null ? (
                                        <div className="flex flex-col gap-2 sm:flex-row">
                                            <Input
                                                value={approvalNote}
                                                onChange={(e) => setApprovalNote(e.target.value)}
                                                placeholder="Optional note for your supervisor"
                                                className="h-8 text-xs"
                                            />
                                            <Button
                                                size="sm"
                                                onClick={() => requestApprovalMutation.mutate()}
                                                disabled={requestApprovalMutation.isPending}
                                            >
                                                {requestApprovalMutation.isPending ? "Sending..." : "Request approval in Discord"}
                                            </Button>
                                        </div>
                                    ) : (
                                        <div className="flex flex-wrap items-center gap-3">
                                            <ToneBadge tone={reqStatus ? requestStatusTone[reqStatus] : Tone.Warning}>
                                                Status: {reqStatus ?? "pending"}
                                            </ToneBadge>
                                            {reqStatus === WorkspaceUploadRequestStatus.Approved && (
                                                <Button
                                                    size="sm"
                                                    onClick={() => pushMutation.mutate({ reuseApprovalId: pendingApproval.requestId })}
                                                    disabled={pushMutation.isPending}
                                                >
                                                    Upload now
                                                </Button>
                                            )}
                                        </div>
                                    )}
                                </AlertDescription>
                            </Alert>
                        )}

                        <div className="flex justify-end">
                            <Button
                                size="sm"
                                disabled={selectedFiles.length === 0 || pushMutation.isPending || pendingApproval !== null}
                                onClick={() => pushMutation.mutate({})}
                            >
                                <Upload />
                                {pushMutation.isPending
                                    ? "Uploading..."
                                    : `Upload ${selectedFiles.length > 0 ? `(${selectedFiles.length})` : ""}`}
                            </Button>
                        </div>
                    </>
                )}
            </CardContent>
        </Card>
    );
}

function UploadRequestsList({
    requests,
    user,
    onChanged
}: {
    readonly requests: readonly WorkspaceUploadRequestDto[];
    readonly user: UserDto;
    readonly onChanged: () => void;
}): ReactNode {
    const isSupervisor = hasAtLeast(user, Role.Supervisor);
    const decide = useMutation({
        mutationFn: ({ id, decision }: { readonly id: string; readonly decision: "approved" | "denied" }) =>
            platformApi.decideWorkspaceUploadRequest(id, decision, null),
        onSuccess: (updated) => {
            toast.success(`Upload request ${updated.status}.`);
            onChanged();
        },
        onError: (err) => {
            toast.error(describeError(err));
        }
    });

    if (requests.length === 0) {
        return null;
    }

    return (
        <Section title="Large upload requests">
            <div className="bg-card divide-y rounded-md border">
                {requests.map((req) => (
                    <div key={req.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                                <ToneBadge tone={requestStatusTone[req.status]}>{req.status}</ToneBadge>
                                <span className="text-sm font-medium">{req.requester?.username ?? "Contributor"}</span>
                                <span className="text-muted-foreground text-xs">
                                    {req.departmentSlug} - {formatBytes(req.totalBytes)} ({req.manifest.length} file
                                    {req.manifest.length === 1 ? "" : "s"})
                                </span>
                            </div>
                            <p className="text-muted-foreground truncate font-mono text-xs">{req.manifest.map((f) => f.path).join(", ")}</p>
                            {req.note !== null && <p className="text-muted-foreground text-xs">Note: {req.note}</p>}
                        </div>
                        {isSupervisor && req.status === WorkspaceUploadRequestStatus.Pending && (
                            <div className="flex shrink-0 items-center gap-2">
                                <Button
                                    size="xs"
                                    disabled={decide.isPending}
                                    onClick={() => decide.mutate({ id: req.id, decision: "approved" })}
                                >
                                    <Check />
                                    Approve
                                </Button>
                                <Button
                                    size="xs"
                                    variant="destructive"
                                    disabled={decide.isPending}
                                    onClick={() => decide.mutate({ id: req.id, decision: "denied" })}
                                >
                                    <X />
                                    Deny
                                </Button>
                            </div>
                        )}
                    </div>
                ))}
            </div>
        </Section>
    );
}

function FilesTree({ entries }: { readonly entries: readonly WorkspaceEntryDto[] }): ReactNode {
    const [rootFilter, setRootFilter] = useState<"all" | WorkspaceRootKind>("all");
    const [deptFilter, setDeptFilter] = useState<"all" | DepartmentSlug>("all");
    const [search, setSearch] = useState("");
    const [downloadingPath, setDownloadingPath] = useState<string | null>(null);

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        return entries.filter((entry) => {
            if (entry.isDeleted) {
                return false;
            }
            if (rootFilter !== "all" && entry.rootKind !== rootFilter) {
                return false;
            }
            if (deptFilter !== "all" && entry.departmentSlug !== deptFilter) {
                return false;
            }
            if (q.length > 0 && !entry.path.toLowerCase().includes(q)) {
                return false;
            }
            return true;
        });
    }, [entries, rootFilter, deptFilter, search]);

    const grouped = useMemo(() => {
        const groups = new Map<string, WorkspaceEntryDto[]>();
        for (const entry of filtered) {
            const idx = entry.path.lastIndexOf("/");
            const folder = idx > 0 ? entry.path.slice(0, idx) : "(root)";
            const list = groups.get(folder) ?? [];
            list.push(entry);
            groups.set(folder, list);
        }
        return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));
    }, [filtered]);

    const handleDownload = async (path: string): Promise<void> => {
        setDownloadingPath(path);
        try {
            const res = await platformApi.workspaceDownloadUrls([path]);
            const target = res.items[0]?.url;
            if (!target) {
                throw new Error("No download link returned.");
            }
            window.open(target, "_blank", "noopener,noreferrer");
        } catch (err) {
            toast.error(describeError(err));
        } finally {
            setDownloadingPath(null);
        }
    };

    return (
        <Section title="Synced workspace tree">
            <div className="mb-4 flex flex-wrap items-center gap-2">
                <Select value={rootFilter} onValueChange={(v) => setRootFilter(v as "all" | WorkspaceRootKind)}>
                    <SelectTrigger className="w-36">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="all">All folders</SelectItem>
                        <SelectItem value={WorkspaceRootKind.Assets}>Assets</SelectItem>
                        <SelectItem value={WorkspaceRootKind.Shots}>Shots</SelectItem>
                    </SelectContent>
                </Select>
                <Select value={deptFilter} onValueChange={(v) => setDeptFilter(v as "all" | DepartmentSlug)}>
                    <SelectTrigger className="w-44">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="all">All departments</SelectItem>
                        {departmentDefinitions.map((dept) => (
                            <SelectItem key={dept.slug} value={dept.slug}>
                                {dept.name}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter by file or shot path..."
                    className="max-w-xs"
                />
            </div>

            {grouped.length === 0 ? (
                <EmptyState title="No synced files yet">
                    Install the Blender add-on and push from your local ~/Stairway/ directory, or upload files above.
                </EmptyState>
            ) : (
                <div className="space-y-4">
                    {grouped.map(([folder, files]) => (
                        <div key={folder} className="bg-card overflow-hidden rounded-md border">
                            <div className="bg-muted/40 flex items-center justify-between border-b px-4 py-2 text-xs font-medium">
                                <span className="flex items-center gap-2 font-mono">
                                    <FolderOpen className="text-muted-foreground size-3.5" />
                                    {folder}
                                </span>
                                <span className="text-muted-foreground">
                                    {files.length} file{files.length === 1 ? "" : "s"}
                                </span>
                            </div>
                            <ul className="divide-y">
                                {files.map((entry) => {
                                    const fileName = entry.path.slice(entry.path.lastIndexOf("/") + 1);
                                    return (
                                        <li key={entry.path} className="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
                                            <div className="min-w-0 space-y-0.5">
                                                <div className="flex items-center gap-2">
                                                    <span className="truncate font-mono text-xs font-medium">{fileName}</span>
                                                    <ToneBadge tone={Tone.Neutral}>v{entry.version}</ToneBadge>
                                                </div>
                                                <p className="text-muted-foreground text-xs">
                                                    {formatBytes(entry.sizeBytes)} - {entry.updatedBy?.username ?? "Unknown"} -{" "}
                                                    <RelativeTime value={entry.updatedAt} />
                                                </p>
                                            </div>
                                            <Button
                                                size="xs"
                                                variant="outline"
                                                disabled={downloadingPath === entry.path}
                                                onClick={() => void handleDownload(entry.path)}
                                            >
                                                <Download />
                                                Download
                                            </Button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    ))}
                </div>
            )}
        </Section>
    );
}

function WorkspaceFilesContent({ user }: { readonly user: UserDto }): ReactNode {
    const queryClient = useQueryClient();
    const manifest = useQuery({
        queryKey: queryKeys.workspaceManifest(),
        queryFn: () => platformApi.workspaceManifest(),
        retry: false
    });

    const invalidateAll = (): void => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceAll });
    };

    if (manifest.isPending) {
        return <LoadingRows rows={6} />;
    }

    if (manifest.error !== null) {
        const isClaRequired = manifest.error instanceof ApiError && manifest.error.status === 403;
        if (isClaRequired) {
            return (
                <Alert variant="destructive">
                    <ShieldAlert />
                    <AlertTitle>Workspace access requires a signed agreement</AlertTitle>
                    <AlertDescription className="mt-2 flex flex-col items-start gap-2">
                        <span>{manifest.error.message}</span>
                        <Button asChild size="sm" variant="outline">
                            <Link href="/cla">Review and sign contributor agreement</Link>
                        </Button>
                    </AlertDescription>
                </Alert>
            );
        }
        return <ErrorState error={manifest.error} onRetry={manifest.refetch} />;
    }

    const data = manifest.data;

    return (
        <div className="space-y-10">
            <Card>
                <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                        <CardTitle className="text-base">Project Stairway Blender Add-on (Blender 4 & 5)</CardTitle>
                        <CardDescription>
                            Syncs Assets/ and your active shot folder into a single local workspace (default ~/Stairway/) with relative-link
                            validation.
                        </CardDescription>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <Button asChild variant="outline" size="sm">
                            <a href="https://github.com/SeraphInteractive/stairway-sync" target="_blank" rel="noopener noreferrer">
                                GitHub repo
                            </a>
                        </Button>
                        <Button variant="outline" size="sm" onClick={invalidateAll}>
                            <RefreshCw />
                            Refresh
                        </Button>
                        <Button asChild size="sm">
                            <a href="/api/v1/workspace/addon" download>
                                <Download />
                                Download add-on (.zip)
                            </a>
                        </Button>
                    </div>
                </CardHeader>
                <CardContent className="text-muted-foreground space-y-1 text-xs">
                    <p>
                        1. In Blender 4 or 5, go to Edit &gt; Preferences &gt; Add-ons &gt; Install from Disk and choose the downloaded
                        stairway_sync-*.zip file.
                    </p>
                    <p>2. Enable Project Stairway Workspace Sync and set your workspace folder (default ~/Stairway).</p>
                    <p>3. Open the 3D View N-panel &gt; Stairway tab and click Sign in with Discord.</p>
                </CardContent>
            </Card>

            <UploadPanel
                activeClaims={data.activeClaims}
                entries={data.entries}
                directLimitBytes={data.directUploadLimitBytes}
                hardMaxFileBytes={data.hardMaxFileBytes}
                canBypassApproval={data.canBypassApproval}
                canWriteAssetsFromServer={data.canWriteAssets}
                onCommitted={invalidateAll}
            />

            <UploadRequestsList requests={data.uploadRequests} user={user} onChanged={invalidateAll} />

            <FilesTree entries={data.entries} />

            {data.checkpoints.length > 0 && (
                <Section title="Recent checkpoints">
                    <div className="bg-card divide-y rounded-md border">
                        {data.checkpoints.slice(0, 12).map((cp) => (
                            <div key={cp.id} className="space-y-1 px-4 py-3 text-sm">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="font-medium">{cp.message}</span>
                                    <span className="text-muted-foreground text-xs">
                                        {cp.author?.username ?? "Unknown"} - <RelativeTime value={cp.createdAt} />
                                    </span>
                                </div>
                                <p className="text-muted-foreground text-xs">
                                    {cp.files.length} file change{cp.files.length === 1 ? "" : "s"}
                                    {cp.departmentSlug ? ` in ${cp.departmentSlug}` : ""}
                                </p>
                                {cp.warnings.length > 0 && (
                                    <p className="text-xs text-amber-600 dark:text-amber-400">Linking warnings: {cp.warnings.join("; ")}</p>
                                )}
                            </div>
                        ))}
                    </div>
                </Section>
            )}
        </div>
    );
}

export function WorkspaceFilesView(): ReactNode {
    const { user } = useSession();
    return (
        <>
            <PageHeader
                title="Studio workspace files"
                description="Private contributor storage for shared assets, active shot directories, and the Blender sync add-on."
            />
            <RequireRole role={Role.Contributor}>{user !== null && <WorkspaceFilesContent user={user} />}</RequireRole>
        </>
    );
}
