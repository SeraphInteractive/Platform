"use client";

import {
    fieldRules,
    problemOf,
    ReviewDecision,
    type ReviewQueueItemDto,
    Role,
    SubmissionStatus,
    textLimits,
    WorkspaceUploadRequestStatus,
    type WorkspaceUploadRequestDto
} from "@platform/contracts";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FolderOpen } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { describeError } from "@/Api/ApiClient";
import { Input } from "@/Components/Ui/input";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { PageHeader } from "@/Components/Common/PageHeader";
import { Pagination } from "@/Components/Common/Pagination";
import { RelativeTime } from "@/Components/Common/RelativeTime";
import { EmptyState, ErrorState, LoadingRows, RequireRole } from "@/Components/Common/States";
import { RichTextInputField } from "@/Components/Common/FormField";
import { MarkdownText } from "@/Components/Common/MarkdownText";
import { Button } from "@/Components/Ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/Components/Ui/card";
import { Label } from "@/Components/Ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/Components/Ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/Components/Ui/tabs";
import { useSession } from "@/Hooks/UseSession";
import { safeHttpUrl } from "@/Lib/SafeUrl";
import { EntryModeration } from "./EntryModeration";

function ReviewCard({ item, reviewerId }: { readonly item: ReviewQueueItemDto; readonly reviewerId: string | null }): ReactNode {
    const notesId = useId();
    const queryClient = useQueryClient();
    const [notes, setNotes] = useState("");
    const notesProblem = problemOf(fieldRules.reviewNotes, notes);
    const review = useMutation({
        mutationFn: (decision: ReviewDecision) => {
            const trimmed = notes.trim();
            return platformApi.reviewSubmission(item.id, decision, trimmed.length === 0 ? null : trimmed);
        },
        onSuccess: (submission) => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.reviewsAll });
            void queryClient.invalidateQueries({ queryKey: queryKeys.shot(item.shotId) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.shotsAll });
            toast.success(
                submission.status === SubmissionStatus.Approved
                    ? `Approved ${item.shot.shotCode}.`
                    : `Revision requested for ${item.shot.shotCode}.`
            );
        }
    });
    const video = safeHttpUrl(item.videoUrl);
    const blend = safeHttpUrl(item.blendUrl);
    const vault = safeHttpUrl(item.vaultUrl ?? null);
    const isOwn = reviewerId !== null && item.contributor?.id === reviewerId;

    return (
        <Card>
            <CardHeader className="gap-1">
                <CardTitle className="text-sm">
                    <Link href={`/grabbox/${item.shotId}` as Route} className="hover:underline">
                        {item.shot.shotCode} · {item.shot.title}
                    </Link>
                </CardTitle>
                <p className="text-muted-foreground text-xs">
                    v{item.version} · {item.contributor?.username ?? "Unknown"} · <RelativeTime value={item.createdAt} />
                </p>
            </CardHeader>
            <CardContent className="grid gap-6 lg:grid-cols-[1fr_20rem]">
                <div className="space-y-3">
                    {video !== null ? (
                        <video src={video} controls preload="metadata" playsInline className="bg-muted aspect-video w-full border" />
                    ) : (
                        <div className="bg-muted text-muted-foreground flex aspect-video flex-col items-center justify-center gap-1 border px-4 text-center text-xs">
                            <span>{blend !== null ? "Submitted as .blend scene (no video preview)." : "No preview."}</span>
                            {item.checkpointPath !== undefined && item.checkpointPath !== null && (
                                <span className="font-mono text-[11px]">{item.checkpointPath}</span>
                            )}
                        </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                        {video !== null && (
                            <Button asChild size="xs" variant="outline">
                                <a href={video} target="_blank" rel="noopener noreferrer">
                                    <Download />
                                    Video
                                </a>
                            </Button>
                        )}
                        {blend !== null && (
                            <Button asChild size="xs" variant="outline">
                                <a href={blend} target="_blank" rel="noopener noreferrer">
                                    <Download />
                                    .blend
                                </a>
                            </Button>
                        )}
                        {vault !== null && (
                            <Button asChild size="xs" variant="outline">
                                <a href={vault} target="_blank" rel="noopener noreferrer">
                                    <FolderOpen />
                                    Vault
                                </a>
                            </Button>
                        )}
                    </div>
                    {item.notes !== null && (
                        <MarkdownText className="text-muted-foreground border-l-2 pl-3 text-sm">{item.notes}</MarkdownText>
                    )}
                </div>
                <div className="space-y-3">
                    <RichTextInputField
                        id={notesId}
                        label="Feedback"
                        value={notes}
                        rule={fieldRules.reviewNotes}
                        limit={textLimits.reviewNotes}
                        disabled={isOwn}
                        placeholder="Required for revisions"
                        onValueChange={setNotes}
                    />
                    {isOwn && <p className="text-muted-foreground text-xs">You can&apos;t review your own submission.</p>}
                    <div className="grid grid-cols-2 gap-2">
                        <Button
                            variant="outline"
                            disabled={review.isPending || isOwn || notes.trim().length === 0 || notesProblem !== null}
                            onClick={() => {
                                review.mutate(ReviewDecision.RevisionRequested);
                            }}
                        >
                            Request changes
                        </Button>
                        <Button
                            disabled={review.isPending || isOwn || notesProblem !== null}
                            onClick={() => {
                                review.mutate(ReviewDecision.Approved);
                            }}
                        >
                            Approve
                        </Button>
                    </div>
                </div>
            </CardContent>
        </Card>
    );
}

function ReviewQueue(): ReactNode {
    const { user } = useSession();
    const [page, setPage] = useState(1);
    const query = { page, perPage: 10 };
    const queue = useQuery({
        queryKey: queryKeys.reviewQueue(query),
        queryFn: () => platformApi.reviewQueue(query),
        placeholderData: keepPreviousData
    });

    if (queue.isPending) {
        return <LoadingRows rows={3} />;
    }
    if (queue.isError) {
        return <ErrorState error={queue.error} onRetry={() => void queue.refetch()} />;
    }
    if (queue.data.data.length === 0) {
        return <EmptyState title="Queue is empty" />;
    }
    return (
        <div className="space-y-4">
            {queue.data.data.map((item) => (
                <ReviewCard key={item.id} item={item} reviewerId={user?.id ?? null} />
            ))}
            <Pagination meta={queue.data.meta} onPageChange={setPage} />
        </div>
    );
}

function ProposalsReviewQueue(): ReactNode {
    const rounds = useQuery({
        queryKey: queryKeys.rounds({ page: 1, perPage: 100 }),
        queryFn: () => platformApi.rounds({ page: 1, perPage: 100 })
    });
    const [selectedRoundId, setSelectedRoundId] = useState<string>("");
    const roundList = rounds.data?.data ?? [];
    const activeRoundId = selectedRoundId || roundList[0]?.id || "";

    if (rounds.isPending) {
        return <LoadingRows rows={3} />;
    }
    if (rounds.isError) {
        return <ErrorState error={rounds.error} onRetry={() => void rounds.refetch()} />;
    }
    if (roundList.length === 0) {
        return <EmptyState title="No voting rounds created yet" />;
    }

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-3">
                <Label htmlFor="proposals-round-select" className="text-xs font-semibold">
                    Round:
                </Label>
                <Select value={activeRoundId} onValueChange={setSelectedRoundId}>
                    <SelectTrigger id="proposals-round-select" size="sm" className="w-64">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {roundList.map((r) => (
                            <SelectItem key={r.id} value={r.id}>
                                {r.title} ({r.pollType})
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
            {activeRoundId && <EntryModeration roundId={activeRoundId} />}
        </div>
    );
}

function UploadRequestCard({ item }: { readonly item: WorkspaceUploadRequestDto }): ReactNode {
    const queryClient = useQueryClient();
    const [note, setNote] = useState("");
    const decide = useMutation({
        mutationFn: (decision: "approved" | "denied") => {
            const trimmed = note.trim();
            return platformApi.decideWorkspaceUploadRequest(item.id, decision, trimmed.length > 0 ? trimmed : null);
        },
        onSuccess: (updated) => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceAll });
            void queryClient.invalidateQueries({ queryKey: queryKeys.workspacePolicy });
            toast.success(
                updated.status === WorkspaceUploadRequestStatus.Approved
                    ? `Approved ${item.departmentSlug} upload request.`
                    : `Denied ${item.departmentSlug} upload request.`
            );
        },
        onError: (err) => {
            toast.error(err instanceof Error ? describeError(err) : "Could not record decision.");
        }
    });

    const totalMb = (item.totalBytes / (1024 * 1024)).toFixed(1);

    return (
        <Card>
            <CardHeader className="gap-1">
                <CardTitle className="text-sm">
                    {item.departmentSlug} · {totalMb} MB ({item.manifest.length} file{item.manifest.length === 1 ? "" : "s"})
                </CardTitle>
                <p className="text-muted-foreground text-xs">
                    Requested by {item.requester?.username ?? "Unknown"} · <RelativeTime value={item.createdAt} />
                </p>
            </CardHeader>
            <CardContent className="grid gap-4 lg:grid-cols-[1fr_20rem]">
                <div className="space-y-2 text-xs">
                    <div className="bg-muted/50 space-y-1 rounded border p-2.5 font-mono">
                        {item.manifest.slice(0, 8).map((file) => (
                            <div key={file.path} className="flex items-center justify-between gap-2">
                                <span className="truncate">{file.path}</span>
                                <span className="text-muted-foreground shrink-0">{(file.sizeBytes / (1024 * 1024)).toFixed(1)} MB</span>
                            </div>
                        ))}
                        {item.manifest.length > 8 && <div className="text-muted-foreground">+{item.manifest.length - 8} more file(s)</div>}
                    </div>
                    {item.note !== null && (
                        <MarkdownText className="text-muted-foreground border-l-2 pl-3 text-sm">{item.note}</MarkdownText>
                    )}
                </div>
                <div className="space-y-3">
                    <div className="space-y-1.5">
                        <Label htmlFor={`upload-note-${item.id}`}>Decision note (optional)</Label>
                        <Input
                            id={`upload-note-${item.id}`}
                            placeholder="Reason or note"
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            maxLength={500}
                            disabled={decide.isPending}
                        />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                        <Button variant="outline" disabled={decide.isPending} onClick={() => decide.mutate("denied")}>
                            Deny
                        </Button>
                        <Button disabled={decide.isPending} onClick={() => decide.mutate("approved")}>
                            Approve
                        </Button>
                    </div>
                </div>
            </CardContent>
        </Card>
    );
}

function WorkspaceUploadsQueue(): ReactNode {
    const manifest = useQuery({
        queryKey: queryKeys.workspaceManifest(),
        queryFn: () => platformApi.workspaceManifest()
    });
    if (manifest.isPending) {
        return <LoadingRows rows={3} />;
    }
    if (manifest.isError) {
        return <ErrorState error={manifest.error} onRetry={() => void manifest.refetch()} />;
    }
    const pending = manifest.data.uploadRequests.filter((req) => req.status === WorkspaceUploadRequestStatus.Pending);
    if (pending.length === 0) {
        return <EmptyState title="No pending workspace upload requests" />;
    }
    return (
        <div className="space-y-4">
            {pending.map((item) => (
                <UploadRequestCard key={item.id} item={item} />
            ))}
        </div>
    );
}

function ReviewsTabsView(): ReactNode {
    const searchParams = useSearchParams();
    const initialTab = searchParams.get("tab");
    const defaultTab = initialTab === "uploads" || initialTab === "proposals" ? initialTab : "tasks";
    const manifest = useQuery({
        queryKey: queryKeys.workspaceManifest(),
        queryFn: () => platformApi.workspaceManifest(),
        staleTime: 30_000
    });
    const pendingUploads = (manifest.data?.uploadRequests ?? []).filter(
        (req) => req.status === WorkspaceUploadRequestStatus.Pending
    ).length;

    return (
        <Tabs defaultValue={defaultTab} className="space-y-6">
            <TabsList>
                <TabsTrigger value="tasks">Task Deliverables</TabsTrigger>
                <TabsTrigger value="uploads">Workspace Uploads{pendingUploads > 0 ? ` (${pendingUploads})` : ""}</TabsTrigger>
                <TabsTrigger value="proposals">Entry Proposals</TabsTrigger>
            </TabsList>
            <TabsContent value="tasks">
                <ReviewQueue />
            </TabsContent>
            <TabsContent value="uploads">
                <WorkspaceUploadsQueue />
            </TabsContent>
            <TabsContent value="proposals">
                <ProposalsReviewQueue />
            </TabsContent>
        </Tabs>
    );
}

export function ReviewsPage(): ReactNode {
    return (
        <RequireRole role={Role.Supervisor}>
            <PageHeader title="Reviews" description="Supervisor feedback on submissions, workspace uploads, and candidate proposals" />
            <Suspense fallback={<LoadingRows rows={3} />}>
                <ReviewsTabsView />
            </Suspense>
        </RequireRole>
    );
}
