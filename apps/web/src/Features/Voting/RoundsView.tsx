"use client";

import { EntryStatus, PollType, Role, RoundStatus, type RoundDto, type RoundPreviewEntryDto } from "@platform/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowRight, Clock, Eye, Pencil, Sparkles, Trophy, Vote } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { Heading, type HeadingLevel } from "@/Components/Common/Heading";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { Toolbar } from "@/Components/Common/DataList";
import { MarkdownText } from "@/Components/Common/MarkdownText";
import { PageHeader } from "@/Components/Common/PageHeader";
import { Pagination } from "@/Components/Common/Pagination";
import { RelativeTime } from "@/Components/Common/RelativeTime";
import { EmptyState, ErrorState, LoadingRows } from "@/Components/Common/States";
import { RoundStatusBadge } from "@/Components/Common/StatusBadge";
import { UserChip } from "@/Components/Common/UserChip";
import { Button } from "@/Components/Ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/Components/Ui/toggle-group";
import { useSession } from "@/Hooks/UseSession";
import { formatPercent, pluralize, pollTypeLabels } from "@/Lib/Format";
import { hasAtLeast } from "@/Lib/Roles";
import { cn } from "@/Lib/Utils";
import { EntryThumbnail } from "./EntryMedia";
import { EntryDetailDialog } from "./RoundView";
import { hasSubmittedEntry } from "./UseApprovedEntries";

type FilterTab = "all_active" | RoundStatus;

const filterLabels: Readonly<Record<FilterTab, string>> = {
    all_active: "All Active",
    [RoundStatus.Voting]: "Voting",
    [RoundStatus.Open]: "Submissions",
    [RoundStatus.UnderReview]: "Under Review",
    [RoundStatus.Finalized]: "Past Results",
    [RoundStatus.Draft]: "Drafts"
};

const filterOrder: readonly FilterTab[] = [
    "all_active",
    RoundStatus.Voting,
    RoundStatus.Open,
    RoundStatus.UnderReview,
    RoundStatus.Finalized,
    RoundStatus.Draft
];

function useRoundPreview(round: RoundDto): {
    readonly entries: readonly RoundPreviewEntryDto[];
    readonly ballotCount: number | null;
} {
    const isPreviewRound = round.status === RoundStatus.Voting || round.status === RoundStatus.Finalized;
    const hasServerPreview = round.previewEntries !== undefined;
    const needsFallback = isPreviewRound && !hasServerPreview;
    const limit = round.pollType === PollType.Binary ? 2 : 5;

    // fall back cleanly when talking to an older backend before previewEntries rolls out
    const fallbackEntries = useQuery({
        queryKey: queryKeys.entries(round.id, { status: EntryStatus.Approved, page: 1, perPage: limit }),
        queryFn: () => platformApi.entries(round.id, { status: EntryStatus.Approved, page: 1, perPage: limit }),
        enabled: needsFallback,
        staleTime: 60_000
    });
    const fallbackResult = useQuery({
        queryKey: queryKeys.results(round.id),
        queryFn: () => platformApi.results(round.id),
        enabled: needsFallback && round.status === RoundStatus.Finalized,
        staleTime: Infinity
    });

    return useMemo(() => {
        if (hasServerPreview) {
            return {
                entries: round.previewEntries ?? [],
                ballotCount: round.previewBallotCount ?? null
            };
        }
        if (!isPreviewRound) {
            return { entries: [], ballotCount: null };
        }
        const rawEntries = (fallbackEntries.data?.data ?? []).filter((entry) => !entry.isQuarantined);
        const result = fallbackResult.data;
        if (round.status === RoundStatus.Finalized && result !== undefined) {
            const standingByEntry = new Map(result.leaderboard.map((item) => [item.entryId, item]));
            const ranked: RoundPreviewEntryDto[] = rawEntries
                .map((entry) => {
                    const standing = standingByEntry.get(entry.id);
                    return {
                        ...entry,
                        rank: standing?.position ?? null,
                        voteSharePercentage: standing?.voteSharePercentage ?? null
                    };
                })
                .sort((a, b) => (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER))
                .slice(0, limit);
            return { entries: ranked, ballotCount: result.totalBallots };
        }
        return {
            entries: rawEntries.slice(0, limit).map((entry) => ({ ...entry, rank: null, voteSharePercentage: null })),
            ballotCount: null
        };
    }, [
        fallbackEntries.data?.data,
        fallbackResult.data,
        hasServerPreview,
        isPreviewRound,
        limit,
        round.previewBallotCount,
        round.previewEntries,
        round.status
    ]);
}

function Schedule({ round, ballotCount }: { readonly round: RoundDto; readonly ballotCount: number | null }): ReactNode {
    if (round.status === RoundStatus.Voting && round.closesAt !== null) {
        return <RelativeTime value={round.closesAt} prefix="Closes" />;
    }
    if (round.status === RoundStatus.Open && round.closesAt !== null) {
        return <RelativeTime value={round.closesAt} prefix={round.pollType === PollType.Binary ? "Closes" : "Submissions close"} />;
    }
    if (round.status === RoundStatus.Draft && round.opensAt !== null) {
        return <RelativeTime value={round.opensAt} prefix="Opens" />;
    }
    if (round.status === RoundStatus.Finalized) {
        return (
            <>
                <RelativeTime value={round.updatedAt} prefix="Certified" />
                {ballotCount !== null && <span> · {pluralize(ballotCount, "ballot")}</span>}
            </>
        );
    }
    return <RelativeTime value={round.createdAt} prefix="Created" />;
}

function roundCtaLabel(round: RoundDto, hasSubmitted = false): string {
    if (round.status === RoundStatus.Voting) {
        return "Vote now";
    }
    if (round.status === RoundStatus.Open) {
        if (round.pollType === PollType.Binary) {
            return "View options";
        }
        return hasSubmitted ? "Edit entry" : "Submit entry / Pitch";
    }
    if (round.status === RoundStatus.Finalized) {
        return "View results & standings";
    }
    return "Preview draft";
}

function RoundCtaContent({ round, hasSubmitted = false }: { readonly round: RoundDto; readonly hasSubmitted?: boolean }): ReactNode {
    const label = roundCtaLabel(round, hasSubmitted);
    if (round.status === RoundStatus.Voting) {
        return (
            <>
                <Vote className="size-4 shrink-0" />
                <span>{label}</span>
            </>
        );
    }
    if (round.status === RoundStatus.Open) {
        return round.pollType === PollType.Binary ? (
            <>
                <Eye className="size-4 shrink-0" />
                <span>{label}</span>
            </>
        ) : hasSubmitted ? (
            <>
                <Pencil className="size-4 shrink-0" />
                <span>{label}</span>
            </>
        ) : (
            <>
                <Sparkles className="size-4 shrink-0" />
                <span>{label}</span>
            </>
        );
    }
    if (round.status === RoundStatus.Finalized) {
        return (
            <>
                <Trophy className="size-4 shrink-0" />
                <span>{label}</span>
            </>
        );
    }
    return (
        <>
            <Eye className="size-4 shrink-0" />
            <span>{label}</span>
        </>
    );
}

const podiumStyles: Readonly<Record<number, { readonly row: string; readonly accent: string }>> = {
    1: {
        row: "border-amber-600/50 bg-amber-500/[0.08] hover:border-amber-600/75 hover:bg-amber-500/[0.14] dark:border-amber-500/45 dark:bg-amber-950/50 dark:hover:border-amber-400/70 dark:hover:bg-amber-950/75",
        accent: "text-amber-700 dark:text-amber-400 font-semibold"
    },
    2: {
        row: "border-slate-500/50 bg-slate-400/[0.08] hover:border-slate-500/75 hover:bg-slate-400/[0.14] dark:border-slate-400/45 dark:bg-slate-800/45 dark:hover:border-slate-300/65 dark:hover:bg-slate-800/65",
        accent: "text-slate-600 dark:text-slate-300 font-semibold"
    },
    3: {
        row: "border-orange-600/50 bg-orange-600/[0.08] hover:border-orange-600/75 hover:bg-orange-600/[0.14] dark:border-orange-500/45 dark:bg-orange-950/50 dark:hover:border-orange-400/70 dark:hover:bg-orange-950/75",
        accent: "text-orange-700 dark:text-orange-400 font-semibold"
    }
};

function BinaryPreviewSplit({
    items,
    isFinalized,
    onSelect
}: {
    readonly items: readonly RoundPreviewEntryDto[];
    readonly isFinalized: boolean;
    readonly onSelect: (entry: RoundPreviewEntryDto) => void;
}): ReactNode {
    const hasAnyMedia = items.some((item) => item.mediaUrl !== null);
    return (
        <div className="grid grid-cols-2 gap-2">
            {items.map((item, index) => {
                const isWinner = isFinalized && item.rank === 1;
                const podium = isFinalized && item.rank !== null ? podiumStyles[item.rank] : undefined;
                return (
                    <button
                        key={item.id}
                        type="button"
                        onClick={() => onSelect(item)}
                        className={cn(
                            "bg-muted/20 hover:border-primary/50 hover:bg-muted/40 flex min-w-0 flex-col overflow-hidden rounded-md border text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                            podium?.row
                        )}
                    >
                        {hasAnyMedia && (
                            <div className="bg-muted/40 aspect-video w-full overflow-hidden border-b">
                                {item.mediaUrl !== null ? (
                                    <EntryThumbnail url={item.mediaUrl} title={item.title} />
                                ) : (
                                    <div className="text-muted-foreground flex size-full items-center justify-center">
                                        <Sparkles className="size-4" aria-hidden="true" />
                                    </div>
                                )}
                            </div>
                        )}
                        <div className="flex flex-1 flex-col gap-1 p-2">
                            <div className="flex items-center justify-between gap-1 text-[10px]">
                                {isWinner ? (
                                    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap", podium?.accent)}>
                                        <Trophy className="size-2.5 shrink-0" aria-hidden="true" />
                                        Winner
                                    </span>
                                ) : (
                                    <span className={cn("font-mono whitespace-nowrap", podium?.accent ?? "text-muted-foreground")}>
                                        {isFinalized && item.rank !== null ? `#${item.rank}` : `Option ${index === 0 ? "A" : "B"}`}
                                    </span>
                                )}
                                {isFinalized && item.voteSharePercentage !== null && (
                                    <span className={cn("font-mono tabular-nums", podium?.accent ?? "text-muted-foreground")}>
                                        {formatPercent(item.voteSharePercentage)}
                                    </span>
                                )}
                            </div>
                            <p className="text-foreground line-clamp-2 text-xs font-medium leading-snug break-words [overflow-wrap:anywhere]">
                                {item.title}
                            </p>
                            {item.description !== null && item.description.trim().length > 0 && (
                                <p className="text-muted-foreground line-clamp-2 text-[11px] leading-snug">{item.description}</p>
                            )}
                        </div>
                    </button>
                );
            })}
        </div>
    );
}

function RankedPreviewList({
    items,
    isFinalized,
    onSelect
}: {
    readonly items: readonly RoundPreviewEntryDto[];
    readonly isFinalized: boolean;
    readonly onSelect: (entry: RoundPreviewEntryDto) => void;
}): ReactNode {
    return (
        <div className="space-y-1.5">
            {items.map((item) => {
                const isWinner = isFinalized && item.rank === 1;
                const podium = isFinalized && item.rank !== null ? podiumStyles[item.rank] : undefined;
                return (
                    <button
                        key={item.id}
                        type="button"
                        onClick={() => onSelect(item)}
                        className={cn(
                            "bg-muted/20 hover:border-primary/50 hover:bg-muted/40 flex w-full min-w-0 items-center gap-2.5 rounded-md border px-2.5 py-1.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                            podium?.row
                        )}
                    >
                        {isFinalized && item.rank !== null && (
                            <span
                                className={cn(
                                    "inline-flex min-w-9 shrink-0 items-center gap-1 font-mono text-[11px] whitespace-nowrap tabular-nums",
                                    podium?.accent ?? "text-muted-foreground"
                                )}
                            >
                                {isWinner && <Trophy className="size-3 shrink-0" aria-hidden="true" />}#{item.rank}
                            </span>
                        )}
                        {item.mediaUrl !== null && (
                            <div className="bg-muted/40 h-8 w-12 shrink-0 overflow-hidden rounded border">
                                <EntryThumbnail url={item.mediaUrl} title={item.title} />
                            </div>
                        )}
                        <div className="min-w-0 flex-1">
                            <p className="text-foreground truncate text-xs font-medium">{item.title}</p>
                            <UserChip
                                user={item.author}
                                prefix={item.author !== null ? "@" : ""}
                                fallback="Community pitch"
                                size="xs"
                                className="text-muted-foreground mt-0.5 text-[11px] [&_span:last-child]:font-normal [&_span:last-child]:text-muted-foreground"
                            />
                        </div>
                        {isFinalized && item.voteSharePercentage !== null && (
                            <span className={cn("shrink-0 font-mono text-[11px] tabular-nums", podium?.accent ?? "text-muted-foreground")}>
                                {formatPercent(item.voteSharePercentage)}
                            </span>
                        )}
                    </button>
                );
            })}
        </div>
    );
}

interface RoundCardProps {
    readonly round: RoundDto;
    readonly onPreviewEntry: (round: RoundDto, entry: RoundPreviewEntryDto) => void;
    readonly headingLevel: HeadingLevel;
    readonly hasSubmitted: boolean;
}

function RoundCard({ round, onPreviewEntry, headingLevel, hasSubmitted }: RoundCardProps): ReactNode {
    const isLiveVoting = round.status === RoundStatus.Voting;
    const isFinalized = round.status === RoundStatus.Finalized;
    const isDraft = round.status === RoundStatus.Draft;
    const { entries: previews, ballotCount } = useRoundPreview(round);
    const showPreview = (isLiveVoting || isFinalized) && previews.length > 0;

    return (
        <div
            className={cn(
                "group bg-card relative flex flex-col rounded-lg border p-5 transition-all hover:border-primary/50 hover:shadow-md",
                isLiveVoting && "border-primary/40 bg-gradient-to-b from-primary/5 to-transparent"
            )}
        >
            <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                    <RoundStatusBadge status={round.status} />
                    <div className="flex items-center gap-1.5 flex-wrap justify-end">
                        <span className="text-muted-foreground bg-muted/60 rounded px-2 py-0.5 text-xs font-medium">
                            {pollTypeLabels[round.pollType]}
                        </span>
                    </div>
                </div>

                <div className="space-y-1.5">
                    <Heading level={headingLevel} className="text-base font-semibold leading-snug tracking-tight sm:text-lg">
                        <Link href={`/voting/${round.id}` as Route} className="hover:text-primary line-clamp-2 transition-colors">
                            {round.title}
                        </Link>
                    </Heading>
                    {round.description !== null && round.description.trim().length > 0 && (
                        <MarkdownText compact disableLinks className="text-muted-foreground text-xs leading-relaxed">
                            {round.description}
                        </MarkdownText>
                    )}
                    <div className="text-muted-foreground flex items-center gap-1.5 text-xs">
                        <Clock className="size-3.5 shrink-0" />
                        <span>
                            <Schedule round={round} ballotCount={ballotCount} />
                        </span>
                    </div>
                </div>

                {showPreview && (
                    <div className="pt-1">
                        {round.pollType === PollType.Binary ? (
                            <BinaryPreviewSplit
                                items={previews}
                                isFinalized={isFinalized}
                                onSelect={(entry) => onPreviewEntry(round, entry)}
                            />
                        ) : (
                            <RankedPreviewList
                                items={previews}
                                isFinalized={isFinalized}
                                onSelect={(entry) => onPreviewEntry(round, entry)}
                            />
                        )}
                    </div>
                )}
            </div>

            <div className="mt-4 pt-3.5 border-t border-border/50">
                <Button
                    asChild
                    variant={isLiveVoting ? "default" : isFinalized ? "outline" : isDraft ? "secondary" : "default"}
                    size="sm"
                    className="w-full justify-between font-medium group/btn"
                >
                    <Link href={`/voting/${round.id}` as Route}>
                        <span className="flex items-center gap-1.5 truncate">
                            <RoundCtaContent round={round} hasSubmitted={hasSubmitted} />
                        </span>
                        <ArrowRight className="size-3.5 shrink-0 opacity-70 group-hover/btn:translate-x-0.5 transition-transform ml-2" />
                    </Link>
                </Button>
            </div>
        </div>
    );
}

function OpenRoundStrip({
    round,
    headingLevel,
    hasSubmitted
}: {
    readonly round: RoundDto;
    readonly headingLevel: HeadingLevel;
    readonly hasSubmitted: boolean;
}): ReactNode {
    return (
        <div className="group bg-card hover:border-primary/50 flex flex-col gap-3 rounded-lg border px-4 py-3.5 transition-all hover:shadow-md sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                    <RoundStatusBadge status={round.status} />
                    <span className="text-muted-foreground bg-muted/60 rounded px-2 py-0.5 font-medium">
                        {pollTypeLabels[round.pollType]}
                    </span>
                    <span className="text-muted-foreground inline-flex items-center gap-1.5">
                        <Clock className="size-3.5 shrink-0" />
                        <Schedule round={round} ballotCount={null} />
                    </span>
                </div>
                <Heading level={headingLevel} className="truncate text-base font-semibold tracking-tight">
                    <Link href={`/voting/${round.id}` as Route} className="hover:text-primary transition-colors">
                        {round.title}
                    </Link>
                </Heading>
                {round.description !== null && round.description.trim().length > 0 && (
                    <MarkdownText compact disableLinks className="text-muted-foreground text-xs leading-relaxed">
                        {round.description}
                    </MarkdownText>
                )}
            </div>
            <Button asChild size="sm" className="w-full shrink-0 justify-between font-medium sm:w-auto sm:gap-2 group/btn">
                <Link href={`/voting/${round.id}` as Route}>
                    <span className="flex items-center gap-1.5">
                        <RoundCtaContent round={round} hasSubmitted={hasSubmitted} />
                    </span>
                    <ArrowRight className="size-3.5 shrink-0 opacity-70 transition-transform group-hover/btn:translate-x-0.5" />
                </Link>
            </Button>
        </div>
    );
}

function OpenRoundsList({
    rounds,
    hasSubmitted,
    headingLevel = 2
}: {
    readonly rounds: readonly RoundDto[];
    readonly hasSubmitted: (roundId: string) => boolean;
    readonly headingLevel?: HeadingLevel;
}): ReactNode {
    return (
        <div className="space-y-3">
            {rounds.map((round) => (
                <OpenRoundStrip key={round.id} round={round} headingLevel={headingLevel} hasSubmitted={hasSubmitted(round.id)} />
            ))}
        </div>
    );
}

function RoundsGrid({
    rounds,
    onPreviewEntry,
    hasSubmitted,
    headingLevel = 2
}: {
    readonly rounds: readonly RoundDto[];
    readonly onPreviewEntry: (round: RoundDto, entry: RoundPreviewEntryDto) => void;
    readonly hasSubmitted: (roundId: string) => boolean;
    readonly headingLevel?: HeadingLevel;
}): ReactNode {
    const columnsClass =
        rounds.length <= 1
            ? "grid-cols-1 sm:max-w-xl"
            : rounds.length === 2
              ? "grid-cols-1 sm:grid-cols-2"
              : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3";

    return (
        <div className={cn("grid items-start gap-4", columnsClass)}>
            {rounds.map((round) => (
                <RoundCard
                    key={round.id}
                    round={round}
                    onPreviewEntry={onPreviewEntry}
                    headingLevel={headingLevel}
                    hasSubmitted={hasSubmitted(round.id)}
                />
            ))}
        </div>
    );
}

function EmptyTabState({ tab, onSwitchTab }: { readonly tab: FilterTab; readonly onSwitchTab: (tab: FilterTab) => void }): ReactNode {
    if (tab === "all_active") {
        return (
            <div className="bg-card flex flex-col items-center justify-center rounded-lg border border-dashed p-10 text-center">
                <div className="bg-muted rounded-full p-3 text-muted-foreground mb-3">
                    <Vote className="size-6" />
                </div>
                <h2 className="font-semibold text-base">No active rounds right now</h2>
                <p className="text-muted-foreground mt-1 max-w-sm text-sm">
                    There are no voting or submission rounds running at the moment. Check past results or check back soon!
                </p>
                <div className="mt-4 flex gap-2">
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                            onSwitchTab(RoundStatus.Finalized);
                        }}
                    >
                        <Trophy className="size-4 mr-1.5" />
                        View past results
                    </Button>
                </div>
            </div>
        );
    }
    if (tab === RoundStatus.Voting) {
        return (
            <div className="bg-card flex flex-col items-center justify-center rounded-lg border border-dashed p-10 text-center">
                <div className="bg-muted rounded-full p-3 text-muted-foreground mb-3">
                    <Vote className="size-6" />
                </div>
                <h2 className="font-semibold text-base">No active voting rounds</h2>
                <p className="text-muted-foreground mt-1 max-w-sm text-sm">
                    No rounds are currently accepting ballots. You can check open submissions or explore past results.
                </p>
                <div className="mt-4 flex gap-2">
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                            onSwitchTab(RoundStatus.Open);
                        }}
                    >
                        <Sparkles className="size-4 mr-1.5" />
                        Check submissions
                    </Button>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                            onSwitchTab(RoundStatus.Finalized);
                        }}
                    >
                        <Trophy className="size-4 mr-1.5" />
                        Past results
                    </Button>
                </div>
            </div>
        );
    }
    if (tab === RoundStatus.Open) {
        return (
            <div className="bg-card flex flex-col items-center justify-center rounded-lg border border-dashed p-10 text-center">
                <div className="bg-muted rounded-full p-3 text-muted-foreground mb-3">
                    <Sparkles className="size-6" />
                </div>
                <h2 className="font-semibold text-base">No open submissions</h2>
                <p className="text-muted-foreground mt-1 max-w-sm text-sm">No rounds are currently accepting new entries or pitches.</p>
                <div className="mt-4 flex gap-2">
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                            onSwitchTab(RoundStatus.Voting);
                        }}
                    >
                        <Vote className="size-4 mr-1.5" />
                        View live voting
                    </Button>
                </div>
            </div>
        );
    }
    return <EmptyState title="No rounds found" />;
}

export function RoundsView(): ReactNode {
    const { user, isLoading } = useSession();
    const isSupervisor = !isLoading && hasAtLeast(user, Role.Supervisor);
    const [tab, setTab] = useState<FilterTab>("all_active");
    const [page, setPage] = useState(1);
    const [preview, setPreview] = useState<{ readonly round: RoundDto; readonly entry: RoundPreviewEntryDto } | null>(null);
    const isHiddenPublicTab = tab === RoundStatus.Draft || tab === RoundStatus.UnderReview;
    const activeTab = !isSupervisor && isHiddenPublicTab ? "all_active" : tab;

    const queryStatus = activeTab === "all_active" ? undefined : activeTab;
    const query = { status: queryStatus, page, perPage: activeTab === "all_active" ? 50 : 25 };

    const rounds = useQuery({
        queryKey: queryKeys.rounds(query),
        queryFn: () => platformApi.rounds(query),
        placeholderData: keepPreviousData
    });
    const myEntries = useQuery({
        queryKey: queryKeys.myEntries,
        queryFn: () => platformApi.myEntries(),
        enabled: user !== null
    });
    const hasSubmitted = (roundId: string): boolean => hasSubmittedEntry(user, roundId, undefined, myEntries.data);

    const filters = isSupervisor
        ? filterOrder
        : filterOrder.filter((item) => item !== RoundStatus.Draft && item !== RoundStatus.UnderReview);

    const displayedRounds =
        activeTab === "all_active"
            ? (rounds.data?.data.filter((r) => r.status === RoundStatus.Voting || r.status === RoundStatus.Open) ?? [])
            : (rounds.data?.data ?? []);
    const activeVotingRounds = displayedRounds.filter((r) => r.status === RoundStatus.Voting);
    const openSubmissionRounds = displayedRounds.filter((r) => r.status === RoundStatus.Open);
    const splitActiveSections = activeTab === "all_active" && activeVotingRounds.length > 0 && openSubmissionRounds.length > 0;

    return (
        <>
            <PageHeader
                title="Voting"
                actions={
                    <Button asChild variant="ghost" size="sm">
                        <Link href="/guidelines#voting">Rules</Link>
                    </Button>
                }
            />
            <Toolbar
                trailing={
                    rounds.data === undefined ? undefined : (
                        <span role="status" className="text-muted-foreground text-xs shrink-0">
                            {displayedRounds.length} {displayedRounds.length === 1 ? "round" : "rounds"}
                        </span>
                    )
                }
            >
                <ToggleGroup
                    type="single"
                    size="sm"
                    value={activeTab}
                    onValueChange={(value) => {
                        if (value !== "") {
                            setTab(value as FilterTab);
                            setPage(1);
                        }
                    }}
                    className="flex-nowrap shrink-0"
                >
                    {filters.map((item) => (
                        <ToggleGroupItem key={item} value={item} className="px-2.5 sm:px-3 text-xs sm:text-sm whitespace-nowrap shrink-0">
                            {filterLabels[item]}
                        </ToggleGroupItem>
                    ))}
                </ToggleGroup>
            </Toolbar>
            {rounds.isPending ? (
                <LoadingRows rows={4} />
            ) : rounds.isError ? (
                <ErrorState error={rounds.error} onRetry={() => void rounds.refetch()} />
            ) : displayedRounds.length === 0 ? (
                <EmptyTabState
                    tab={activeTab}
                    onSwitchTab={(newTab) => {
                        setTab(newTab);
                    }}
                />
            ) : (
                <>
                    {activeTab === RoundStatus.Open ? (
                        <OpenRoundsList rounds={displayedRounds} hasSubmitted={hasSubmitted} />
                    ) : splitActiveSections ? (
                        <div className="space-y-8">
                            <section className="space-y-3">
                                <h2 className="text-muted-foreground text-xs font-medium tracking-wider uppercase">
                                    Accepting submissions ({openSubmissionRounds.length})
                                </h2>
                                <OpenRoundsList rounds={openSubmissionRounds} hasSubmitted={hasSubmitted} headingLevel={3} />
                            </section>
                            <section className="space-y-3">
                                <h2 className="text-muted-foreground text-xs font-medium tracking-wider uppercase">
                                    Open for voting ({activeVotingRounds.length})
                                </h2>
                                <RoundsGrid
                                    headingLevel={3}
                                    rounds={activeVotingRounds}
                                    hasSubmitted={hasSubmitted}
                                    onPreviewEntry={(targetRound, entry) => setPreview({ round: targetRound, entry })}
                                />
                            </section>
                        </div>
                    ) : activeTab === "all_active" && openSubmissionRounds.length > 0 ? (
                        <OpenRoundsList rounds={openSubmissionRounds} hasSubmitted={hasSubmitted} />
                    ) : (
                        <RoundsGrid
                            rounds={displayedRounds}
                            hasSubmitted={hasSubmitted}
                            onPreviewEntry={(targetRound, entry) => setPreview({ round: targetRound, entry })}
                        />
                    )}
                    {activeTab !== "all_active" && <Pagination meta={rounds.data.meta} onPageChange={setPage} />}
                </>
            )}
            <EntryDetailDialog
                entry={preview?.entry ?? null}
                open={preview !== null}
                onOpenChange={(open) => {
                    if (!open) {
                        setPreview(null);
                    }
                }}
                isMyEntry={preview !== null && user !== null && preview.entry.submittedBy === user.id}
                hideAuthor={preview?.round.pollType === PollType.Binary}
                roundHref={preview !== null ? (`/voting/${preview.round.id}` as Route) : undefined}
                roundActionLabel={preview !== null ? roundCtaLabel(preview.round, hasSubmitted(preview.round.id)) : undefined}
            />
        </>
    );
}
