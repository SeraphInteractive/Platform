"use client";

import {
    fieldRules,
    PollType,
    problemOf,
    ReviewDecision,
    Role,
    RoundStatus,
    SubmissionStatus,
    textLimits,
    type ReviewQueueItemDto,
    type RoundDto
} from "@platform/contracts";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Download, ExternalLink, Eye, FolderOpen, Search } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useId, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { describeError } from "@/Api/ApiClient";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { RichTextInputField } from "@/Components/Common/FormField";
import { MarkdownText } from "@/Components/Common/MarkdownText";
import { PageHeader } from "@/Components/Common/PageHeader";
import { Pagination } from "@/Components/Common/Pagination";
import { RelativeTime } from "@/Components/Common/RelativeTime";
import { EmptyState, ErrorState, LoadingRows, RequireRole } from "@/Components/Common/States";
import { RoundStatusBadge, SubmissionStatusBadge, Tone, ToneBadge } from "@/Components/Common/StatusBadge";
import { UserChip } from "@/Components/Common/UserChip";
import { Button } from "@/Components/Ui/button";
import { Card } from "@/Components/Ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/Components/Ui/dialog";
import { Input } from "@/Components/Ui/input";
import { Label } from "@/Components/Ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/Components/Ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/Components/Ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/Components/Ui/tabs";
import { useSession } from "@/Hooks/UseSession";
import { difficultyLabels, formatDateTime, roundStatusLabels, shotTypeLabels, submissionStatusLabels } from "@/Lib/Format";
import { safeHttpUrl } from "@/Lib/SafeUrl";
import { EntryModeration } from "./EntryModeration";

const roundStatusOrder: Readonly<Record<RoundStatus, number>> = {
    [RoundStatus.UnderReview]: 0,
    [RoundStatus.Open]: 1,
    [RoundStatus.Voting]: 2,
    [RoundStatus.Draft]: 3,
    [RoundStatus.Finalized]: 4
};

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
            setNotes("");
            void queryClient.invalidateQueries({ queryKey: queryKeys.reviewsAll });
            void queryClient.invalidateQueries({ queryKey: queryKeys.shot(item.shotId) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.shotsAll });
            toast.success(
                submission.status === SubmissionStatus.Approved
                    ? `Approved ${item.shot.shotCode}.`
                    : `Revision requested for ${item.shot.shotCode}.`
            );
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });
    const video = safeHttpUrl(item.videoUrl);
    const blend = safeHttpUrl(item.blendUrl);
    const vault = safeHttpUrl(item.vaultUrl ?? null);
    // captions are served by the platform API on this origin, so only accept that path shape
    const captions = item.captionsUrl !== null && item.captionsUrl.startsWith("/api/v1/") ? item.captionsUrl : null;
    const isOwn = reviewerId !== null && item.contributor?.id === reviewerId;
    const hasContributorNotes = item.notes !== null && item.notes.trim().length > 0;

    return (
        <Card className="gap-0 py-0">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b bg-muted/15 px-5 py-3.5">
                <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="bg-muted text-foreground rounded px-1.5 py-0.5 font-mono text-[11px] font-medium">
                            {item.shot.shotCode}
                        </span>
                        <Link
                            href={`/grabbox/${item.shotId}` as Route}
                            className="text-sm font-semibold leading-snug break-words [overflow-wrap:anywhere] hover:underline"
                        >
                            {item.shot.title}
                        </Link>
                        <ToneBadge tone={Tone.Neutral}>v{item.version}</ToneBadge>
                        {isOwn && <ToneBadge tone={Tone.Info}>Your submission</ToneBadge>}
                    </div>
                    <div className="text-muted-foreground flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                        <UserChip user={item.contributor} fallback="Unknown contributor" size="sm" />
                        <span aria-hidden="true">·</span>
                        <span>
                            {shotTypeLabels[item.shot.shotType]} · {difficultyLabels[item.shot.difficultyTier]}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                            Submitted <RelativeTime value={item.createdAt} />
                        </span>
                    </div>
                </div>
                <Button asChild size="xs" variant="ghost" className="shrink-0">
                    <Link href={`/grabbox/${item.shotId}` as Route}>
                        Open task
                        <ExternalLink className="size-3.5" />
                    </Link>
                </Button>
            </div>

            <div className="grid gap-5 p-5 lg:grid-cols-[minmax(0,1fr)_21rem]">
                <div className="min-w-0 space-y-3">
                    {video !== null ? (
                        <div className="overflow-hidden rounded-lg border bg-black/20">
                            {/* captions are optional for submissions, so the track is conditional and the rule cannot see it */}
                            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                            <video src={video} controls preload="metadata" playsInline className="aspect-video w-full">
                                {captions !== null && <track kind="captions" src={captions} srcLang="en" label="English" default />}
                            </video>
                        </div>
                    ) : (
                        <div className="bg-muted/30 text-muted-foreground flex aspect-video flex-col items-center justify-center gap-1 rounded-lg border px-4 text-center text-xs">
                            <span>{blend !== null ? "Submitted as .blend scene (no video preview)." : "No preview."}</span>
                        </div>
                    )}
                    {(video !== null || blend !== null || vault !== null) && (
                        <div className="flex flex-wrap gap-2">
                            {video !== null && (
                                <Button asChild size="xs" variant="outline">
                                    <a href={video} target="_blank" rel="noopener noreferrer">
                                        <Download className="size-3.5" />
                                        Video
                                    </a>
                                </Button>
                            )}
                            {blend !== null && (
                                <Button asChild size="xs" variant="outline">
                                    <a href={blend} target="_blank" rel="noopener noreferrer">
                                        <Download className="size-3.5" />
                                        .blend
                                    </a>
                                </Button>
                            )}
                            {vault !== null && (
                                <Button asChild size="xs" variant="outline">
                                    <a href={vault} target="_blank" rel="noopener noreferrer">
                                        <FolderOpen className="size-3.5" />
                                        Vault
                                    </a>
                                </Button>
                            )}
                        </div>
                    )}
                    {hasContributorNotes && item.notes !== null && (
                        <div className="bg-muted/20 space-y-1 rounded-lg border p-3">
                            <p className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">Contributor notes</p>
                            <MarkdownText className="text-sm leading-relaxed">{item.notes}</MarkdownText>
                        </div>
                    )}
                    {item.aiFlags.length > 0 && (
                        <div className="border-warning/40 bg-warning/5 text-warning space-y-1 rounded-lg border p-3 text-xs">
                            <p className="flex items-center gap-1.5 font-semibold">
                                <AlertTriangle className="size-3.5 shrink-0" />
                                AI signature flags
                            </p>
                            <p className="text-muted-foreground font-mono text-[11px]">{item.aiFlags.join(", ")}</p>
                        </div>
                    )}
                </div>

                <div className="flex flex-col justify-between gap-4 rounded-lg border bg-muted/15 p-4">
                    <RichTextInputField
                        id={notesId}
                        label="Supervisor feedback"
                        value={notes}
                        rule={fieldRules.reviewNotes}
                        limit={textLimits.reviewNotes}
                        placeholder="Add review notes (required for revisions)"
                        disabled={review.isPending}
                        onValueChange={setNotes}
                    />
                    <div className="grid grid-cols-2 gap-2">
                        <Button
                            variant="outline"
                            disabled={review.isPending || notes.trim().length === 0 || notesProblem !== null}
                            onClick={() => {
                                review.mutate(ReviewDecision.RevisionRequested);
                            }}
                        >
                            Request changes
                        </Button>
                        <Button
                            disabled={review.isPending || notesProblem !== null}
                            onClick={() => {
                                review.mutate(ReviewDecision.Approved);
                            }}
                        >
                            {review.isPending ? "Saving..." : "Approve"}
                        </Button>
                    </div>
                </div>
            </div>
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
        return <EmptyState title="No task deliverables awaiting review" />;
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

function sortCandidateRounds(rounds: readonly RoundDto[]): readonly RoundDto[] {
    return [...rounds]
        .filter((round) => round.pollType === PollType.RankedChoice)
        .sort((a, b) => roundStatusOrder[a.status] - roundStatusOrder[b.status]);
}

function ProposalsReviewQueue(): ReactNode {
    const rounds = useQuery({
        queryKey: queryKeys.rounds({ page: 1, perPage: 100 }),
        queryFn: () => platformApi.rounds({ page: 1, perPage: 100 })
    });
    const [selectedRoundId, setSelectedRoundId] = useState<string>("");
    const proposalRounds = useMemo(() => sortCandidateRounds(rounds.data?.data ?? []), [rounds.data?.data]);
    const activeRound = proposalRounds.find((r) => r.id === selectedRoundId) ?? proposalRounds[0];

    if (rounds.isPending) {
        return <LoadingRows rows={3} />;
    }
    if (rounds.isError) {
        return <ErrorState error={rounds.error} onRetry={() => void rounds.refetch()} />;
    }
    if (activeRound === undefined) {
        return <EmptyState title="No ranked-choice rounds available to moderate" />;
    }

    return (
        <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/15 px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-3">
                    <Label htmlFor="proposals-round-select" className="text-muted-foreground text-xs font-medium">
                        Round
                    </Label>
                    <Select value={activeRound.id} onValueChange={setSelectedRoundId}>
                        <SelectTrigger id="proposals-round-select" size="sm" className="bg-background w-72 max-w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {proposalRounds.map((r) => (
                                <SelectItem key={r.id} value={r.id}>
                                    {r.title} ({roundStatusLabels[r.status]})
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <RoundStatusBadge status={activeRound.status} />
                </div>
                <Button asChild size="xs" variant="ghost">
                    <Link href={`/studio/rounds/${activeRound.id}` as Route}>
                        Open round
                        <ExternalLink className="size-3.5" />
                    </Link>
                </Button>
            </div>
            <EntryModeration roundId={activeRound.id} roundStatus={activeRound.status} pollType={activeRound.pollType} />
        </div>
    );
}

function ReviewLedgerDetailDialog({ item }: { readonly item: ReviewQueueItemDto }): ReactNode {
    const videoHref = safeHttpUrl(item.videoUrl);
    const blendHref = safeHttpUrl(item.blendUrl);
    const vaultHref = safeHttpUrl(item.vaultUrl ?? null);
    const reviewedLabel = item.reviewedAt !== null ? ` - Reviewed ${formatDateTime(item.reviewedAt)}` : "";

    return (
        <Dialog>
            <DialogTrigger asChild>
                <Button variant="outline" size="sm">
                    <Eye className="size-3.5" />
                    Details<span className="sr-only"> for {item.shot.shotCode}</span>
                </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-xl">
                <DialogHeader className="pr-8 text-left">
                    <div className="flex flex-wrap items-center gap-2 pr-8 text-xs">
                        <SubmissionStatusBadge status={item.status} />
                        <span className="font-mono">{item.shot.shotCode}</span>
                        <span className="text-muted-foreground">v{item.version}</span>
                        <span className="text-muted-foreground">{shotTypeLabels[item.shot.shotType]}</span>
                        <span className="text-muted-foreground">{difficultyLabels[item.shot.difficultyTier]}</span>
                    </div>
                    <DialogTitle className="pr-8">{item.shot.title}</DialogTitle>
                    <DialogDescription>
                        Submitted {formatDateTime(item.createdAt)}
                        {reviewedLabel}
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-4 text-sm">
                    <div className="grid gap-3 rounded-md border p-3 sm:grid-cols-2">
                        <div className="space-y-1">
                            <p className="text-muted-foreground text-xs">Submitted by</p>
                            {item.contributor !== null ? (
                                <UserChip user={item.contributor} />
                            ) : (
                                <span className="text-muted-foreground text-xs">Deleted user</span>
                            )}
                        </div>
                        <div className="space-y-1">
                            <p className="text-muted-foreground text-xs">Reviewed by</p>
                            {item.reviewer !== null ? (
                                <UserChip user={item.reviewer} />
                            ) : (
                                <span className="text-muted-foreground text-xs">Awaiting review</span>
                            )}
                        </div>
                    </div>

                    {item.notes !== null && item.notes !== "" && (
                        <div className="space-y-1">
                            <p className="text-muted-foreground text-xs">Contributor notes</p>
                            <p className="bg-muted/30 rounded-md border p-2.5 whitespace-pre-wrap">{item.notes}</p>
                        </div>
                    )}

                    {item.supervisorNotes !== null && item.supervisorNotes !== "" && (
                        <div className="space-y-1">
                            <p className="text-muted-foreground text-xs">Supervisor notes</p>
                            <p className="bg-muted/30 rounded-md border p-2.5 whitespace-pre-wrap">{item.supervisorNotes}</p>
                        </div>
                    )}

                    {item.aiFlags.length > 0 && (
                        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-warning">
                            <p className="mb-1 flex items-center gap-1.5 font-medium">
                                <AlertTriangle className="size-3.5" />
                                Metadata / AI flags ({item.aiFlags.length})
                            </p>
                            <ul className="list-disc space-y-0.5 pl-4">
                                {item.aiFlags.map((flag) => (
                                    <li key={flag}>{flag}</li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {(videoHref !== null || blendHref !== null || vaultHref !== null) && (
                        <div className="flex flex-wrap gap-2 pt-1">
                            {videoHref !== null && (
                                <Button asChild size="sm" variant="outline">
                                    <a href={videoHref} target="_blank" rel="noreferrer noopener">
                                        <ExternalLink className="size-3.5" />
                                        Video
                                    </a>
                                </Button>
                            )}
                            {blendHref !== null && (
                                <Button asChild size="sm" variant="outline">
                                    <a href={blendHref} target="_blank" rel="noreferrer noopener">
                                        <Download className="size-3.5" />
                                        Project file
                                    </a>
                                </Button>
                            )}
                            {vaultHref !== null && (
                                <Button asChild size="sm" variant="outline">
                                    <a href={vaultHref} target="_blank" rel="noreferrer noopener">
                                        <FolderOpen className="size-3.5" />
                                        Vault
                                    </a>
                                </Button>
                            )}
                        </div>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}

function ReviewLedger(): ReactNode {
    const [page, setPage] = useState(1);
    const [status, setStatus] = useState<"all" | SubmissionStatus>("all");
    const [search, setSearch] = useState("");
    const trimmedSearch = search.trim();
    const queryParams = {
        page,
        perPage: 15,
        status: status === "all" ? undefined : status,
        search: trimmedSearch !== "" ? trimmedSearch : undefined
    };

    const { data, isLoading, isError, error } = useQuery({
        queryKey: queryKeys.reviewHistory(queryParams),
        queryFn: () => platformApi.reviewHistory(queryParams),
        placeholderData: keepPreviousData
    });

    return (
        <section aria-labelledby="review-ledger-heading" className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h2 id="review-ledger-heading" className="text-lg font-medium tracking-tight">
                        Review Ledger
                    </h2>
                    <p className="text-muted-foreground text-sm">Full review history and supervisor feedback across task submissions</p>
                </div>
                {data !== undefined && (
                    <span role="status" className="text-muted-foreground text-xs tabular-nums">
                        {data.meta.total} {data.meta.total === 1 ? "record" : "records"}
                    </span>
                )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
                <div className="relative min-w-60 flex-1 sm:max-w-sm">
                    <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
                    <Input
                        value={search}
                        onChange={(event) => {
                            setSearch(event.target.value);
                            setPage(1);
                        }}
                        placeholder="Search task code, title, artist, reviewer..."
                        aria-label="Search review ledger"
                        className="pl-8"
                    />
                </div>
                <Select
                    value={status}
                    onValueChange={(value) => {
                        setStatus(value as "all" | SubmissionStatus);
                        setPage(1);
                    }}
                >
                    <SelectTrigger className="w-48" aria-label="Filter by review status">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="all">All statuses</SelectItem>
                        <SelectItem value={SubmissionStatus.Approved}>{submissionStatusLabels[SubmissionStatus.Approved]}</SelectItem>
                        <SelectItem value={SubmissionStatus.RevisionRequested}>
                            {submissionStatusLabels[SubmissionStatus.RevisionRequested]}
                        </SelectItem>
                        <SelectItem value={SubmissionStatus.PendingReview}>
                            {submissionStatusLabels[SubmissionStatus.PendingReview]}
                        </SelectItem>
                    </SelectContent>
                </Select>
            </div>

            {isLoading && <LoadingRows rows={5} />}
            {isError && <ErrorState error={error} />}
            {data !== undefined && data.data.length === 0 && <EmptyState title="No review records match the current filters" />}
            {data !== undefined && data.data.length > 0 && (
                <div className="space-y-2">
                    <div className="overflow-hidden rounded-lg border">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Task</TableHead>
                                    <TableHead>Pass</TableHead>
                                    <TableHead>Status</TableHead>
                                    <TableHead>Contributor</TableHead>
                                    <TableHead>Reviewer</TableHead>
                                    <TableHead>Feedback</TableHead>
                                    <TableHead>Updated</TableHead>
                                    <TableHead className="text-right">Pass details</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {data.data.map((item) => {
                                    const feedback = item.supervisorNotes ?? item.notes;
                                    return (
                                        <TableRow key={item.id}>
                                            <TableCell className="max-w-56 whitespace-normal">
                                                <div className="space-y-0.5">
                                                    <Link
                                                        href={`/grabbox/${item.shot.shotCode}` as Route}
                                                        className="font-mono text-xs font-medium hover:underline"
                                                    >
                                                        {item.shot.shotCode}
                                                    </Link>
                                                    <p className="text-muted-foreground truncate text-xs">{item.shot.title}</p>
                                                </div>
                                            </TableCell>
                                            <TableCell>
                                                <div className="flex items-center gap-1.5 text-xs">
                                                    <span className="font-mono font-medium tabular-nums">v{item.version}</span>
                                                    <span className="text-muted-foreground">{shotTypeLabels[item.shot.shotType]}</span>
                                                    {item.aiFlags.length > 0 && (
                                                        <AlertTriangle
                                                            className="text-warning size-3.5"
                                                            role="img"
                                                            aria-label={`${item.aiFlags.length} flagged metadata warning(s)`}
                                                        />
                                                    )}
                                                </div>
                                            </TableCell>
                                            <TableCell>
                                                <SubmissionStatusBadge status={item.status} />
                                            </TableCell>
                                            <TableCell>
                                                {item.contributor !== null ? (
                                                    <UserChip user={item.contributor} />
                                                ) : (
                                                    <span className="text-muted-foreground text-xs">Deleted user</span>
                                                )}
                                            </TableCell>
                                            <TableCell>
                                                {item.reviewer !== null ? (
                                                    <UserChip user={item.reviewer} />
                                                ) : (
                                                    <span className="text-muted-foreground text-xs">Unreviewed</span>
                                                )}
                                            </TableCell>
                                            <TableCell className="max-w-60 whitespace-normal">
                                                {feedback !== null && feedback !== "" ? (
                                                    <p className="line-clamp-2 text-xs">{feedback}</p>
                                                ) : (
                                                    <span className="text-muted-foreground text-xs">-</span>
                                                )}
                                            </TableCell>
                                            <TableCell className="text-muted-foreground text-xs tabular-nums">
                                                {formatDateTime(item.reviewedAt ?? item.createdAt)}
                                            </TableCell>
                                            <TableCell className="text-right">
                                                <ReviewLedgerDetailDialog item={item} />
                                            </TableCell>
                                        </TableRow>
                                    );
                                })}
                            </TableBody>
                        </Table>
                    </div>
                    <Pagination meta={data.meta} onPageChange={setPage} />
                </div>
            )}
        </section>
    );
}

function ReviewsTabsView(): ReactNode {
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const tabParam = searchParams.get("tab") === "proposals" ? "proposals" : "tasks";
    const [tab, setTab] = useState(tabParam);
    const pendingPreview = useQuery({
        queryKey: queryKeys.reviewQueue({ page: 1, perPage: 10 }),
        queryFn: () => platformApi.reviewQueue({ page: 1, perPage: 10 })
    });
    const pendingCount = pendingPreview.data?.meta.total ?? 0;

    const handleTabChange = (nextTab: string): void => {
        setTab(nextTab);
        const params = new URLSearchParams(searchParams.toString());
        if (nextTab === "proposals") {
            params.set("tab", "proposals");
        } else {
            params.delete("tab");
        }
        const queryString = params.toString();
        router.replace((queryString.length > 0 ? `${pathname}?${queryString}` : pathname) as Route, { scroll: false });
    };

    return (
        <Tabs value={tab} onValueChange={handleTabChange} className="space-y-6">
            <div className="border-b">
                <TabsList variant="line" className="justify-start overflow-visible pb-0 sm:justify-start">
                    <TabsTrigger value="tasks" className="flex-none px-3">
                        <span>Task Deliverables</span>
                        {pendingCount > 0 && (
                            <span className="bg-muted text-foreground rounded-full px-1.5 py-0.5 text-[11px] leading-none tabular-nums">
                                {pendingCount}
                            </span>
                        )}
                    </TabsTrigger>
                    <TabsTrigger value="proposals" className="flex-none px-3">
                        Entry Proposals
                    </TabsTrigger>
                </TabsList>
            </div>
            <TabsContent value="tasks">
                <div className="space-y-8">
                    <ReviewQueue />
                    <ReviewLedger />
                </div>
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
            <PageHeader title="Reviews" description="Supervisor feedback on task deliverables and candidate proposals" />
            <Suspense fallback={<LoadingRows rows={3} />}>
                <ReviewsTabsView />
            </Suspense>
        </RequireRole>
    );
}
