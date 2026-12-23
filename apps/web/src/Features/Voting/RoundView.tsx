"use client";

import { PollType, Role, RoundStatus, type EntryDto, type RoundDetailDto } from "@platform/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Sparkles } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { ApiError } from "@/Api/ApiClient";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { CountdownTimer } from "@/Components/Common/CountdownTimer";
import { MarkdownText } from "@/Components/Common/MarkdownText";
import { PageHeader } from "@/Components/Common/PageHeader";
import { Pagination } from "@/Components/Common/Pagination";
import { EmptyState, ErrorState, LoadingRows } from "@/Components/Common/States";
import { EntryStatusBadge, RoundStatusBadge } from "@/Components/Common/StatusBadge";
import { Alert, AlertDescription, AlertTitle } from "@/Components/Ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/Components/Ui/avatar";
import { Button } from "@/Components/Ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/Components/Ui/dialog";
import { Skeleton } from "@/Components/Ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/Components/Ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/Components/Ui/tabs";
import { useBreadcrumbLabel } from "@/Components/Layout/Breadcrumbs";
import { useSession } from "@/Hooks/UseSession";
import { formatDateTime, pluralize, pollTypeLabels } from "@/Lib/Format";
import { hasAtLeast } from "@/Lib/Roles";
import { safeHttpUrl } from "@/Lib/SafeUrl";
import { BallotPanel } from "./BallotPanel";
import { EntryCard } from "./EntryCard";
import { EntryMedia } from "./EntryMedia";
import { Standings } from "./Standings";
import { SubmitEntryDialog } from "./SubmitEntryDialog";
import { hasSubmittedEntry, submittedEntryCountForRound, useApprovedEntries } from "./UseApprovedEntries";

export function EntryDetailDialog({
    entry,
    open,
    onOpenChange,
    isMyEntry,
    hideAuthor = false,
    roundHref,
    roundActionLabel
}: {
    readonly entry: EntryDto | null;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly isMyEntry: boolean;
    readonly hideAuthor?: boolean;
    readonly roundHref?: Route;
    readonly roundActionLabel?: string;
}): ReactNode {
    const { user } = useSession();
    const isStaff = user !== null && hasAtLeast(user, Role.Supervisor);
    if (entry === null) {
        return null;
    }
    const authorAvatar = !hideAuthor && entry.author?.avatarUrl ? safeHttpUrl(entry.author.avatarUrl) : null;
    const hasTopBadges = !hideAuthor || entry.isQuarantined;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-2xl sm:max-w-3xl max-h-[90vh] overflow-y-auto">
                <DialogHeader className="space-y-2">
                    {hasTopBadges && (
                        <div className="flex flex-wrap items-center gap-2 pr-8">
                            {!hideAuthor && <EntryStatusBadge status={entry.status} />}
                            {!hideAuthor && isMyEntry && (
                                <span className="bg-primary/15 text-primary border-primary/30 border rounded-sm px-1.5 py-0.5 text-[11px] font-semibold">
                                    Your Submission
                                </span>
                            )}
                            {entry.isQuarantined && (
                                <span className="bg-destructive/15 text-destructive border-destructive/30 border rounded-sm px-1.5 py-0.5 text-[11px] font-semibold">
                                    Quarantined
                                </span>
                            )}
                        </div>
                    )}
                    <DialogTitle className="pr-8 text-lg font-bold leading-tight">{entry.title}</DialogTitle>
                    {!hideAuthor && (
                        <DialogDescription asChild>
                            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground pt-1">
                                {entry.author !== null && (
                                    <div className="flex items-center gap-1.5">
                                        <Avatar size="sm" className="size-5 border">
                                            {authorAvatar !== null && <AvatarImage src={authorAvatar} alt="" />}
                                            <AvatarFallback className="text-[9px] font-semibold">
                                                {entry.author.username.slice(0, 2).toUpperCase()}
                                            </AvatarFallback>
                                        </Avatar>
                                        <span className="font-medium text-foreground">@{entry.author.username}</span>
                                    </div>
                                )}
                                <span>Submitted {formatDateTime(entry.createdAt)}</span>
                            </div>
                        </DialogDescription>
                    )}
                </DialogHeader>

                <div className="space-y-4 pt-2">
                    {entry.mediaUrl !== null && (
                        <div className="overflow-hidden rounded-lg border bg-black/30">
                            <EntryMedia
                                url={entry.mediaUrl}
                                captionsUrl={entry.captionsUrl}
                                title={entry.title}
                                controls
                                className="max-h-96 object-contain"
                            />
                        </div>
                    )}

                    {!hideAuthor && isMyEntry && (
                        <div className="bg-primary/5 border-primary/25 text-foreground rounded-lg border p-3 text-xs flex items-center gap-2">
                            <Sparkles className="size-4 text-primary shrink-0" />
                            <span>This is your pitch submission for this voting round.</span>
                        </div>
                    )}

                    {entry.description !== null && (
                        <div className="space-y-1.5">
                            <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                                {hideAuthor ? "Details" : "Pitch Details"}
                            </h3>
                            <div className="bg-muted/30 rounded-lg p-3.5 border text-sm leading-relaxed">
                                <MarkdownText>{entry.description}</MarkdownText>
                            </div>
                        </div>
                    )}

                    {isStaff && entry.aiFlags.length > 0 && (
                        <div className="border-warning/40 bg-warning/5 rounded-lg border p-3 text-xs text-warning space-y-1">
                            <p className="font-semibold flex items-center gap-1.5">
                                <AlertTriangle className="size-3.5" /> AI Signature Flags Detected:
                            </p>
                            <p className="text-muted-foreground font-mono">{entry.aiFlags.join(", ")}</p>
                        </div>
                    )}
                </div>

                {roundHref !== undefined && (
                    <DialogFooter className="border-t pt-3">
                        <Button asChild size="sm" variant="outline">
                            <Link href={roundHref} onClick={() => onOpenChange(false)}>
                                <span>{roundActionLabel ?? "Open round"}</span>
                                <ArrowRight className="size-3.5" />
                            </Link>
                        </Button>
                    </DialogFooter>
                )}
            </DialogContent>
        </Dialog>
    );
}

function EntriesGrid({
    roundId,
    onSelectEntry
}: {
    readonly roundId: string;
    readonly onSelectEntry: (entryId: string) => void;
}): ReactNode {
    const { user } = useSession();
    const entries = useApprovedEntries(roundId);

    if (entries.isPending) {
        return (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {Array.from({ length: 4 }, (_, i) => (
                    <div key={i} className="bg-card flex flex-col overflow-hidden rounded-xl border">
                        <Skeleton className="aspect-video w-full rounded-none" />
                        <div className="flex flex-1 flex-col p-3.5 gap-2.5">
                            <Skeleton className="h-4 w-4/5" />
                            <Skeleton className="h-3 w-3/5" />
                            <div className="mt-auto pt-2.5 border-t">
                                <Skeleton className="h-3.5 w-1/3" />
                            </div>
                        </div>
                    </div>
                ))}
            </div>
        );
    }
    if (entries.isError) {
        return <ErrorState error={entries.error} onRetry={() => void entries.refetch()} />;
    }
    if (entries.data.length === 0) {
        return <EmptyState title="No approved entries yet" />;
    }
    return (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {entries.data.map((entry) => (
                <EntryCard
                    key={entry.id}
                    headingLevel={2}
                    title={entry.title}
                    description={entry.description}
                    status={entry.status}
                    mediaUrl={entry.mediaUrl}
                    author={entry.author}
                    createdAt={entry.createdAt}
                    isMyEntry={user !== null && entry.submittedBy === user.id}
                    onClick={() => onSelectEntry(entry.id)}
                />
            ))}
        </div>
    );
}

function Ledger({ roundId, entries }: { readonly roundId: string; readonly entries: readonly EntryDto[] }): ReactNode {
    const [page, setPage] = useState(1);
    const ledger = useQuery({
        queryKey: queryKeys.ledger(roundId, page),
        queryFn: () => platformApi.ledger(roundId, { page, perPage: 50 }),
        placeholderData: keepPreviousData
    });
    const titles = new Map(entries.map((entry) => [entry.id, entry.title]));
    if (ledger.isPending) {
        return <LoadingRows rows={4} />;
    }
    if (ledger.isError) {
        return <ErrorState error={ledger.error} onRetry={() => void ledger.refetch()} />;
    }
    if (ledger.data.data.length === 0) {
        return <EmptyState title="No ballots yet" />;
    }
    return (
        <div className="space-y-2">
            <p className="text-muted-foreground text-xs">Supervisor audit ledger displaying recorded voter Discord IDs and picks.</p>
            <div className="overflow-x-auto border">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>Discord User</TableHead>
                            <TableHead>Discord ID</TableHead>
                            <TableHead>Picks</TableHead>
                            <TableHead className="text-right">Cast</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {ledger.data.data.map((row) => (
                            <TableRow key={`${row.discordId ?? row.discordUsername}-${row.castAt}`}>
                                <TableCell className="font-medium truncate max-w-40">
                                    {row.discordId === null ? row.discordUsername : `@${row.discordUsername}`}
                                </TableCell>
                                <TableCell className="text-muted-foreground font-mono text-xs">{row.discordId ?? "Deleted user"}</TableCell>
                                <TableCell className="max-w-96">
                                    <ol className="space-y-0.5">
                                        {row.picks.map((pick, index) => (
                                            <li key={pick} className="truncate">
                                                {index + 1}. {titles.get(pick) ?? pick}
                                            </li>
                                        ))}
                                    </ol>
                                </TableCell>
                                <TableCell className="text-right whitespace-nowrap">{formatDateTime(row.castAt)}</TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </div>
            <Pagination meta={ledger.data.meta} onPageChange={setPage} />
        </div>
    );
}

function RoundDetail({ round }: { readonly round: RoundDetailDto }): ReactNode {
    const { user } = useSession();
    const entries = useApprovedEntries(round.id);
    const myEntries = useQuery({
        queryKey: queryKeys.myEntries,
        queryFn: () => platformApi.myEntries(),
        enabled: user !== null
    });
    useBreadcrumbLabel(round.id, round.title);
    const isBinary = round.pollType === PollType.Binary;
    const canPropose = user !== null && round.status === RoundStatus.Open && !isBinary;
    const isSupervisor = hasAtLeast(user, Role.Supervisor);
    const [tab, setTab] = useState(
        isBinary
            ? round.status === RoundStatus.Finalized
                ? "standings"
                : "vote"
            : round.isAcceptingVotes
              ? "vote"
              : round.status === RoundStatus.Finalized
                ? "standings"
                : "entries"
    );
    const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
    const selectedEntry = entries.data?.find((entry) => entry.id === selectedEntryId) ?? null;

    const handleSelectEntry = (entryId: string): void => {
        setSelectedEntryId(entryId);
    };

    const isAdmin = hasAtLeast(user, Role.Admin);
    const mySubmittedCount = submittedEntryCountForRound(user, round.id, entries.data, myEntries.data);
    const hasAlreadySubmitted = hasSubmittedEntry(user, round.id, entries.data, myEntries.data);

    return (
        <>
            <PageHeader
                eyebrow={pollTypeLabels[round.pollType]}
                title={round.title}
                description={
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <RoundStatusBadge status={round.status} />
                        <span>{pluralize(round.ballotCount, "ballot")}</span>
                        <span>
                            {isBinary
                                ? pluralize(round.eligibleEntryCount, "option")
                                : `${pluralize(round.eligibleEntryCount, "entry", "entries")} on the ballot`}
                        </span>
                        {round.status === RoundStatus.Open && round.closesAt !== null && (
                            <CountdownTimer targetDate={round.closesAt} prefix={isBinary ? "Closes in" : "Submissions close in"} />
                        )}
                        {round.status === RoundStatus.Voting && round.closesAt !== null && (
                            <CountdownTimer targetDate={round.closesAt} prefix="Voting closes in" />
                        )}
                        {round.status === RoundStatus.Draft && round.opensAt !== null && (
                            <CountdownTimer targetDate={round.opensAt} prefix="Opens in" />
                        )}
                    </span>
                }
                actions={
                    !canPropose ? undefined : hasAlreadySubmitted ? (
                        <Button
                            asChild
                            size="sm"
                            variant="outline"
                            title="Preview and edit your submission from your Profile until submissions close."
                        >
                            <Link href="/profile">Edit on Profile</Link>
                        </Button>
                    ) : user?.isVerified ? (
                        <div className="flex flex-wrap items-center gap-2">
                            {isAdmin && mySubmittedCount > 0 && (
                                <Button asChild size="sm" variant="outline">
                                    <Link href="/profile">Your entries ({mySubmittedCount})</Link>
                                </Button>
                            )}
                            <SubmitEntryDialog round={round} />
                        </div>
                    ) : (
                        <Button asChild size="sm" variant="outline">
                            <Link href="/verify">Verify to propose</Link>
                        </Button>
                    )
                }
            />
            {round.description !== null && round.description.trim().length > 0 && (
                <div className="bg-muted/30 mb-6 rounded-lg border p-3.5 text-sm leading-relaxed">
                    <MarkdownText>{round.description}</MarkdownText>
                </div>
            )}
            {hasAtLeast(user, Role.Supervisor) && round.warnings.length > 0 && (
                <Alert className="mb-6">
                    <AlertTriangle />
                    <AlertTitle>Staff note</AlertTitle>
                    <AlertDescription>
                        <ul className="list-inside list-disc">
                            {round.warnings.map((warning) => (
                                <li key={warning}>{warning}</li>
                            ))}
                        </ul>
                    </AlertDescription>
                </Alert>
            )}
            <Tabs value={tab} onValueChange={setTab}>
                <TabsList className="mb-6 overflow-y-hidden">
                    <TabsTrigger value="vote">
                        {isBinary ? (round.isAcceptingVotes ? "Your vote" : "Options") : round.isAcceptingVotes ? "Your vote" : "Vote"}
                    </TabsTrigger>
                    {!isBinary && <TabsTrigger value="entries">Entries</TabsTrigger>}
                    <TabsTrigger value="standings">{round.status === RoundStatus.Finalized ? "Results" : "Standings"}</TabsTrigger>
                    {isSupervisor && <TabsTrigger value="ledger">Ledger</TabsTrigger>}
                </TabsList>
                <TabsContent value="vote">
                    <BallotPanel round={round} onInspectEntry={isBinary ? setSelectedEntryId : undefined} />
                </TabsContent>
                {!isBinary && (
                    <TabsContent value="entries">
                        <EntriesGrid roundId={round.id} onSelectEntry={setSelectedEntryId} />
                    </TabsContent>
                )}
                <TabsContent value="standings">
                    <Standings round={round} onSelectEntry={handleSelectEntry} />
                </TabsContent>
                {isSupervisor && (
                    <TabsContent value="ledger">
                        <Ledger roundId={round.id} entries={entries.data ?? []} />
                    </TabsContent>
                )}
            </Tabs>
            <EntryDetailDialog
                entry={selectedEntry}
                open={selectedEntry !== null}
                onOpenChange={(open) => {
                    if (!open) {
                        setSelectedEntryId(null);
                    }
                }}
                isMyEntry={!isBinary && user !== null && selectedEntry !== null && selectedEntry.submittedBy === user.id}
                hideAuthor={isBinary}
            />
        </>
    );
}

export function RoundView({ roundId }: { readonly roundId: string }): ReactNode {
    const round = useQuery({ queryKey: queryKeys.round(roundId), queryFn: () => platformApi.round(roundId) });
    if (round.isPending) {
        return <LoadingRows rows={5} />;
    }
    if (round.isError) {
        return round.error instanceof ApiError && round.error.status === 404 ? (
            <EmptyState title="Round not found">It may have been removed, or it isn&apos;t public yet.</EmptyState>
        ) : (
            <ErrorState error={round.error} onRetry={() => void round.refetch()} />
        );
    }
    return <RoundDetail round={round.data} />;
}
