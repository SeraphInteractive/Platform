"use client";

import { PollType, RoundStatus, ShotStatus, type RoundDto, type ShotDto } from "@platform/contracts";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ChevronRight, Film, Vote } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { RelativeTime } from "@/Components/Common/RelativeTime";
import { MarkdownText } from "@/Components/Common/MarkdownText";
import { StatTile } from "@/Components/Common/StatTile";
import { RoundStatusBadge, ShotStatusBadge } from "@/Components/Common/StatusBadge";
import { Button } from "@/Components/Ui/button";
import { Card } from "@/Components/Ui/card";
import { Skeleton } from "@/Components/Ui/skeleton";
import { useMyShots } from "@/Features/Grabbox/UseMyShots";
import { useSession } from "@/Hooks/UseSession";
import { difficultyLabels, pluralize, pollTypeLabels, shotTypeLabels } from "@/Lib/Format";
import { safeHttpUrl } from "@/Lib/SafeUrl";
import { cn } from "@/Lib/Utils";
import { OverviewCarousel } from "./OverviewCarousel";

const PLACEHOLDER = "-";

interface CountPill {
    readonly label: string;
    readonly count: number | null;
    readonly highlight?: boolean;
}

interface PoolCardProps {
    readonly title: string;
    readonly subtitle: string;
    readonly href: Route;
    readonly cta: string;
    readonly counts: readonly CountPill[];
    readonly poolLabel: string;
    readonly isPending: boolean;
    readonly emptyMessage: string;
    readonly children: ReactNode;
    readonly hasItems: boolean;
}

function PoolCard({
    title,
    subtitle,
    href,
    cta,
    counts,
    poolLabel,
    isPending,
    emptyMessage,
    children,
    hasItems
}: PoolCardProps): ReactNode {
    return (
        <Card className="bezel surface-sheen flex min-h-[370px] flex-col justify-between gap-0 overflow-hidden py-0 shadow-xs transition-colors hover:border-primary/40">
            <div className="space-y-1 border-b border-border/70 px-5 py-4">
                <div className="flex items-center justify-between gap-3">
                    <h2 className="truncate text-base font-semibold tracking-tight">{title}</h2>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {counts.map((pill) => (
                            <span
                                key={pill.label}
                                className={cn(
                                    "rounded-sm px-2 py-0.5 font-mono text-[11px] tabular-nums",
                                    pill.highlight && (pill.count ?? 0) > 0
                                        ? "bg-primary/14 font-medium text-primary"
                                        : "bg-muted text-muted-foreground"
                                )}
                            >
                                {pill.count ?? PLACEHOLDER} {pill.label}
                            </span>
                        ))}
                    </div>
                </div>
                <p className="text-muted-foreground text-xs">{subtitle}</p>
            </div>

            <div className="flex flex-1 flex-col justify-center py-5">
                {isPending ? (
                    <div className="flex gap-3 overflow-hidden px-5" role="status" aria-busy="true" aria-label={`Loading ${title}`}>
                        <Skeleton className="h-[172px] w-[224px] shrink-0 rounded-md" />
                        <Skeleton className="h-[172px] w-[224px] shrink-0 rounded-md" />
                    </div>
                ) : !hasItems ? (
                    <p className="text-muted-foreground px-6 text-center text-xs">{emptyMessage}</p>
                ) : (
                    <div className="space-y-2.5">
                        <p className="text-muted-foreground px-5 text-[11px] font-medium tracking-wider uppercase">{poolLabel}</p>
                        {children}
                    </div>
                )}
            </div>

            <div className="px-5 pb-4 pt-1">
                <Button
                    asChild
                    variant="outline"
                    size="sm"
                    className="group flex w-full items-center justify-between border-border/80 bg-background/60 px-3.5 text-xs font-medium transition-all hover:border-primary/50 hover:bg-primary/10 hover:text-primary"
                >
                    <Link href={href}>
                        <span className="font-medium text-foreground transition-colors group-hover:text-primary">{cta}</span>
                        <ArrowRight
                            className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-1 group-hover:text-primary"
                            aria-hidden
                        />
                    </Link>
                </Button>
            </div>
        </Card>
    );
}

function ShotPreviewTile({
    shot,
    isClone,
    isStatic
}: {
    readonly shot: ShotDto;
    readonly isClone: boolean;
    readonly isStatic: boolean;
}): ReactNode {
    const thumbnail = safeHttpUrl(shot.imageUrls[0] ?? null);
    const [imageFailed, setImageFailed] = useState(false);
    const showThumbnail = thumbnail !== null && !imageFailed;

    return (
        <Link
            href={`/grabbox/${shot.id}` as Route}
            tabIndex={isClone ? -1 : undefined}
            className={cn(
                "group/tile flex flex-col overflow-hidden rounded-md border border-border/80 bg-background/65 transition-colors hover:border-primary/60 hover:bg-accent/35 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                isStatic ? "w-full" : "w-[236px] shrink-0"
            )}
        >
            {showThumbnail && (
                <div
                    className={cn(
                        "relative w-full overflow-hidden border-b border-border/60 bg-black/30",
                        isStatic ? "aspect-video max-h-44" : "h-28"
                    )}
                >
                    <img
                        src={thumbnail}
                        alt=""
                        onError={() => setImageFailed(true)}
                        className="size-full object-cover transition-transform duration-300 group-hover/tile:scale-[1.03]"
                    />
                    <span className="absolute top-2 left-2 rounded-sm border border-border/70 bg-background/85 px-1.5 py-0.5 font-mono text-[10px] font-medium text-foreground backdrop-blur-xs">
                        {shot.shotCode}
                    </span>
                </div>
            )}
            <div className="flex flex-1 flex-col justify-between space-y-2 p-3.5">
                <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                            {!showThumbnail && (
                                <span className="font-mono text-[11px] font-medium text-muted-foreground">{shot.shotCode}</span>
                            )}
                            <ShotStatusBadge status={shot.status} />
                        </div>
                        <span className="text-muted-foreground truncate text-[11px]">{shotTypeLabels[shot.shotType]}</span>
                    </div>
                    <h3 className="truncate text-sm font-medium text-foreground">{shot.title}</h3>
                </div>
                <p className="text-muted-foreground text-[11px]">
                    {difficultyLabels[shot.difficultyTier]} · {pluralize(shot.tierDays, "day")}
                </p>
            </div>
        </Link>
    );
}

function roundScheduleNode(round: RoundDto): ReactNode {
    if (round.status === RoundStatus.Voting && round.closesAt !== null) {
        return <RelativeTime value={round.closesAt} prefix="Closes" />;
    }
    if (round.status === RoundStatus.Open && round.closesAt !== null) {
        return <RelativeTime value={round.closesAt} prefix={round.pollType === PollType.Binary ? "Closes" : "Submissions close"} />;
    }
    if (round.status === RoundStatus.Finalized) {
        return <RelativeTime value={round.updatedAt} prefix="Certified" />;
    }
    return <RelativeTime value={round.createdAt} prefix="Created" />;
}

function RoundPreviewTile({
    round,
    isClone,
    isStatic
}: {
    readonly round: RoundDto;
    readonly isClone: boolean;
    readonly isStatic: boolean;
}): ReactNode {
    const isLiveVoting = round.status === RoundStatus.Voting;

    return (
        <Link
            href={`/voting/${round.id}` as Route}
            tabIndex={isClone ? -1 : undefined}
            className={cn(
                "flex min-h-[168px] flex-col justify-between rounded-md border border-border/80 bg-background/65 p-4 transition-colors hover:border-primary/60 hover:bg-accent/35 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                isStatic ? "w-full" : "w-[236px] shrink-0",
                isLiveVoting && "border-primary/35 bg-linear-to-b from-primary/8 to-background/65"
            )}
        >
            <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                    <RoundStatusBadge status={round.status} />
                    <span className="text-muted-foreground truncate font-mono text-[10px]">{pollTypeLabels[round.pollType]}</span>
                </div>
                <h3 className="line-clamp-2 text-sm font-medium leading-snug text-foreground">{round.title}</h3>
                {round.description !== null && round.description.trim().length > 0 && (
                    <MarkdownText compact disableLinks className="text-muted-foreground line-clamp-2 text-xs leading-snug">
                        {round.description}
                    </MarkdownText>
                )}
            </div>
            <div className="text-muted-foreground border-t border-border/60 pt-2.5 text-[11px]">{roundScheduleNode(round)}</div>
        </Link>
    );
}

export function HomeView(): ReactNode {
    const { user } = useSession();
    const myShots = useMyShots(user !== null ? user.id : null);
    const active = myShots.active;

    const roundsQuery = useQuery({
        queryKey: queryKeys.roundsAll,
        queryFn: () => platformApi.rounds({ perPage: 100 })
    });

    const shotsQuery = useQuery({
        queryKey: queryKeys.shotsAll,
        queryFn: () => platformApi.shots({ perPage: 100 })
    });

    const rounds = roundsQuery.data?.data;
    const countRounds = (status: RoundStatus): number | null =>
        rounds === undefined ? null : rounds.filter((r) => r.status === status).length;
    const votingCount = countRounds(RoundStatus.Voting);
    const openCount = countRounds(RoundStatus.Open);

    const shots = shotsQuery.data?.data;
    const availableShots = shots === undefined ? [] : shots.filter((s) => s.status === ShotStatus.Available);
    const activeShots =
        shots === undefined ? [] : shots.filter((s) => s.status === ShotStatus.Claimed || s.status === ShotStatus.Submitted);
    const availableCount = shots === undefined ? null : availableShots.length;
    const inProgressCount = shots === undefined ? null : activeShots.length;

    // show strictly live open/active pool items; never fall back to closed or placeholder items
    const carouselShots = [...availableShots, ...activeShots].slice(0, 16);

    const votingRounds = rounds === undefined ? [] : rounds.filter((r) => r.status === RoundStatus.Voting);
    const submissionRounds = rounds === undefined ? [] : rounds.filter((r) => r.status === RoundStatus.Open);
    const carouselRounds = [...votingRounds, ...submissionRounds].slice(0, 16);

    return (
        <div className="mx-auto max-w-6xl space-y-6 pb-12">
            <header className="flex flex-col gap-4 border-b pb-5 sm:flex-row sm:items-end sm:justify-between">
                <div className="min-w-0">
                    <h1 className="truncate text-2xl font-semibold tracking-tight">
                        {user === null ? "Project Stairway" : `Welcome back, ${user.username}`}
                    </h1>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Button asChild variant="outline" size="sm">
                        <Link href="/voting">
                            <Vote aria-hidden />
                            Ballots
                        </Link>
                    </Button>
                    <Button asChild size="sm">
                        <Link href="/grabbox">
                            <Film aria-hidden />
                            Browse tasks
                        </Link>
                    </Button>
                </div>
            </header>

            {active !== null && (
                <div className="bg-card border-l-primary flex flex-col gap-3 rounded-md border border-l-4 px-4 py-3 shadow-xs sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                        <p className="text-muted-foreground text-xs font-medium">Your active task</p>
                        <p className="truncate text-sm font-semibold">
                            <span className="font-mono">{active.shotCode}</span> · {active.title}
                        </p>
                    </div>
                    <Button asChild size="sm" className="self-start sm:self-auto">
                        <Link href={`/grabbox/${active.id}` as Route}>
                            Open workspace
                            <ChevronRight aria-hidden />
                        </Link>
                    </Button>
                </div>
            )}

            <section aria-label="Key figures" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <StatTile
                    label="Available to claim"
                    value={availableCount ?? PLACEHOLDER}
                    hint={availableCount === null ? undefined : availableCount === 0 ? "none open" : "open in grab-box"}
                    href="/grabbox"
                    emphasis={(availableCount ?? 0) > 0}
                />
                <StatTile
                    label="In progress"
                    value={inProgressCount ?? PLACEHOLDER}
                    hint={inProgressCount === null ? undefined : inProgressCount === 0 ? "no active claims" : "claimed or in review"}
                    href="/grabbox"
                />
                <StatTile
                    label="Ballots voting"
                    value={votingCount ?? PLACEHOLDER}
                    hint={votingCount === null ? undefined : votingCount === 0 ? "no votes open" : "open to vote"}
                    href="/voting"
                    emphasis={(votingCount ?? 0) > 0}
                />
            </section>

            <section aria-label="Community pools" className="grid gap-5 lg:grid-cols-2">
                <PoolCard
                    title="Grab-Box"
                    subtitle="Claim shots matching your specialty and submit passes."
                    href="/grabbox"
                    cta="Open Grab-Box"
                    counts={[
                        { label: "open", count: availableCount, highlight: true },
                        { label: "active", count: inProgressCount }
                    ]}
                    poolLabel="Grab-Box pool"
                    isPending={shotsQuery.isPending}
                    hasItems={carouselShots.length > 0}
                    emptyMessage="No open or active tasks in the Grab-Box right now."
                >
                    <OverviewCarousel
                        items={carouselShots}
                        renderItem={(shot, key, opts) => (
                            <ShotPreviewTile key={key} shot={shot} isClone={opts.isClone} isStatic={opts.isStatic} />
                        )}
                    />
                </PoolCard>

                <PoolCard
                    title="Ballots"
                    subtitle="Submit entries and vote on creative calls."
                    href="/voting"
                    cta="Open Ballots"
                    counts={[
                        { label: "voting", count: votingCount, highlight: true },
                        { label: "open", count: openCount }
                    ]}
                    poolLabel="Ballots pool"
                    isPending={roundsQuery.isPending}
                    hasItems={carouselRounds.length > 0}
                    emptyMessage="No voting or submission rounds open right now."
                >
                    <OverviewCarousel
                        items={carouselRounds}
                        renderItem={(round, key, opts) => (
                            <RoundPreviewTile key={key} round={round} isClone={opts.isClone} isStatic={opts.isStatic} />
                        )}
                    />
                </PoolCard>
            </section>
        </div>
    );
}
