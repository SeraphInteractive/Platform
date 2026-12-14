"use client";

import { RoundStatus, SeparationStatus, type LeaderboardItemDto, type RoundDetailDto } from "@platform/contracts";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { AutoRefreshToggle } from "@/Components/Common/AutoRefreshToggle";
import { useAutoRefresh } from "@/Hooks/UseAutoRefresh";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { EmptyState, ErrorState, LoadingRows } from "@/Components/Common/States";
import { Tone, ToneBadge } from "@/Components/Common/StatusBadge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/Components/Ui/table";
import { formatDateTime, formatNumber, formatPercent, pluralize } from "@/Lib/Format";
import { cn } from "@/Lib/Utils";

const rankAccent: Readonly<Record<number, { readonly text: string; readonly bar: string }>> = {
    1: { text: "text-amber-700 dark:text-amber-400 font-semibold", bar: "bg-amber-600 dark:bg-amber-400" },
    2: { text: "text-slate-600 dark:text-slate-300 font-semibold", bar: "bg-slate-500 dark:bg-slate-300" },
    3: { text: "text-orange-700 dark:text-orange-400 font-semibold", bar: "bg-orange-600 dark:bg-orange-400" }
};

function StandingsTable({
    items,
    onSelectEntry
}: {
    readonly items: readonly LeaderboardItemDto[];
    readonly onSelectEntry?: (entryId: string) => void;
}): ReactNode {
    if (items.length === 0) {
        return <EmptyState title="No votes yet" />;
    }
    const showRegularized = items.some((item) => item.regularizedTotalScore !== null);
    return (
        <div className="overflow-x-auto border">
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead className="w-12">#</TableHead>
                        <TableHead>Entry</TableHead>
                        <TableHead className="text-right">Score</TableHead>
                        <TableHead className="text-right">Share</TableHead>
                        {showRegularized && <TableHead className="text-right">Adjusted</TableHead>}
                        <TableHead className="text-right">Ballots</TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {items.map((item) => {
                        const accent = rankAccent[item.position];
                        return (
                            <TableRow
                                key={item.entryId}
                                className={cn("transition-colors", onSelectEntry !== undefined && "cursor-pointer hover:bg-muted/60")}
                                onClick={onSelectEntry !== undefined ? () => onSelectEntry(item.entryId) : undefined}
                            >
                                <TableCell className={cn("tabular-nums", accent?.text)}>{item.position}</TableCell>
                                <TableCell className="min-w-48">
                                    <div className="flex items-center justify-between gap-2">
                                        {onSelectEntry !== undefined ? (
                                            <button
                                                type="button"
                                                className="hover:text-primary focus-visible:ring-ring block max-w-80 truncate rounded-sm text-left font-medium transition-colors outline-none focus-visible:ring-2"
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    onSelectEntry(item.entryId);
                                                }}
                                            >
                                                {item.title}
                                            </button>
                                        ) : (
                                            <span className="block max-w-80 truncate">{item.title}</span>
                                        )}
                                        {onSelectEntry !== undefined && (
                                            <span
                                                className="text-muted-foreground hidden shrink-0 text-[11px] sm:inline"
                                                aria-hidden="true"
                                            >
                                                View &rarr;
                                            </span>
                                        )}
                                    </div>
                                    <span className="bg-muted mt-1.5 block h-1.5 w-full max-w-80 overflow-hidden" aria-hidden="true">
                                        <span
                                            className={cn("block h-full", accent?.bar ?? "bg-foreground/40")}
                                            style={{ width: `${Math.max(0, Math.min(100, item.voteSharePercentage))}%` }}
                                        />
                                    </span>
                                </TableCell>
                                <TableCell className="text-right tabular-nums">{formatNumber(item.rawScore)}</TableCell>
                                <TableCell className="text-right tabular-nums">{formatPercent(item.voteSharePercentage)}</TableCell>
                                {showRegularized && (
                                    <TableCell className="text-right tabular-nums">
                                        {item.regularizedTotalScore === null ? "-" : formatNumber(item.regularizedTotalScore)}
                                    </TableCell>
                                )}
                                <TableCell className="text-right tabular-nums">{item.appearanceCount}</TableCell>
                            </TableRow>
                        );
                    })}
                </TableBody>
            </Table>
        </div>
    );
}

function LiveStandings({
    roundId,
    onSelectEntry
}: {
    readonly roundId: string;
    readonly onSelectEntry?: (entryId: string) => void;
}): ReactNode {
    const refetchInterval = useAutoRefresh(30_000);
    const leaderboard = useQuery({
        queryKey: queryKeys.leaderboard(roundId),
        queryFn: () => platformApi.leaderboard(roundId),
        refetchInterval
    });
    if (leaderboard.isPending) {
        return <LoadingRows rows={4} />;
    }
    if (leaderboard.isError) {
        return <ErrorState error={leaderboard.error} onRetry={() => void leaderboard.refetch()} />;
    }
    return (
        <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-muted-foreground text-xs">
                    {pluralize(leaderboard.data.totalBallots, "ballot")} · updated {formatDateTime(leaderboard.data.computedAt)}
                </p>
                <AutoRefreshToggle />
            </div>
            <StandingsTable items={leaderboard.data.items} onSelectEntry={onSelectEntry} />
        </div>
    );
}

function CertifiedResults({
    roundId,
    onSelectEntry
}: {
    readonly roundId: string;
    readonly onSelectEntry?: (entryId: string) => void;
}): ReactNode {
    const results = useQuery({ queryKey: queryKeys.results(roundId), queryFn: () => platformApi.results(roundId), staleTime: Infinity });
    if (results.isPending) {
        return <LoadingRows rows={4} />;
    }
    if (results.isError) {
        return <ErrorState error={results.error} onRetry={() => void results.refetch()} />;
    }
    const [first] = results.data.separations;
    const [winner] = results.data.leaderboard;
    return (
        <div className="space-y-4">
            {winner !== undefined && (
                <div
                    role={onSelectEntry !== undefined ? "button" : undefined}
                    tabIndex={onSelectEntry !== undefined ? 0 : undefined}
                    onClick={onSelectEntry !== undefined ? () => onSelectEntry(winner.entryId) : undefined}
                    onKeyDown={
                        onSelectEntry !== undefined
                            ? (e) => {
                                  if (e.key === "Enter" || e.key === " ") {
                                      e.preventDefault();
                                      onSelectEntry(winner.entryId);
                                  }
                              }
                            : undefined
                    }
                    className={cn(
                        "border-amber-600/50 bg-amber-500/[0.08] dark:border-amber-500/45 dark:bg-amber-950/50 rounded-md border p-4 transition-colors",
                        onSelectEntry !== undefined &&
                            "cursor-pointer hover:border-amber-600/75 hover:bg-amber-500/[0.14] dark:hover:border-amber-400/70 dark:hover:bg-amber-950/75 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-2"
                    )}
                >
                    <div className="flex items-center justify-between gap-2">
                        <p className="text-amber-700 dark:text-amber-400 text-xs font-semibold tracking-wider uppercase">
                            {first?.status === SeparationStatus.StatisticalTie ? "Top of the count" : "Winner"}
                        </p>
                        {onSelectEntry !== undefined && (
                            <span className="text-amber-700 dark:text-amber-400 text-xs font-medium" aria-hidden="true">
                                View entry &rarr;
                            </span>
                        )}
                    </div>
                    <p className="mt-1 text-lg font-semibold text-balance">{winner.title}</p>
                    <p className="text-muted-foreground text-sm">
                        {formatPercent(winner.voteSharePercentage)} of the points
                        {first?.status === SeparationStatus.StatisticalTie && ", too close to call against the runner-up"}
                    </p>
                </div>
            )}
            <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
                <span>
                    Certified {formatDateTime(results.data.finalizedAt)} · {pluralize(results.data.totalBallots, "ballot")}
                </span>
                {first !== undefined &&
                    (first.status === SeparationStatus.DecisiveLead ? (
                        <ToneBadge tone={Tone.Positive}>Decisive winner</ToneBadge>
                    ) : (
                        <ToneBadge tone={Tone.Warning}>Statistical tie at the top</ToneBadge>
                    ))}
            </div>
            <StandingsTable items={results.data.leaderboard} onSelectEntry={onSelectEntry} />
        </div>
    );
}

export function Standings({
    round,
    onSelectEntry
}: {
    readonly round: RoundDetailDto;
    readonly onSelectEntry?: (entryId: string) => void;
}): ReactNode {
    return round.status === RoundStatus.Finalized ? (
        <CertifiedResults roundId={round.id} onSelectEntry={onSelectEntry} />
    ) : (
        <LiveStandings roundId={round.id} onSelectEntry={onSelectEntry} />
    );
}
