"use client";

import { PollType, RoundStatus, type EntryDto, type RoundDetailDto } from "@platform/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Check, Maximize2, X } from "lucide-react";
import { useId, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { toast } from "sonner";
import { ApiError, describeError } from "@/Api/ApiClient";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { MarkdownText } from "@/Components/Common/MarkdownText";
import { EmptyState, ErrorState, LoadingRows, SignInPrompt } from "@/Components/Common/States";
import { Alert, AlertDescription } from "@/Components/Ui/alert";
import { Button } from "@/Components/Ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/Components/Ui/card";
import { loginHref, useSession } from "@/Hooks/UseSession";
import { focusAfterRender } from "@/Lib/Focus";
import { formatDateTime } from "@/Lib/Format";
import { movePick, samePicks, togglePick } from "@/Lib/Ranking";
import { cn } from "@/Lib/Utils";
import { EntryMedia } from "./EntryMedia";
import { isEligible, requiredPicks, useApprovedEntries } from "./UseApprovedEntries";

async function fetchMyBallot(roundId: string): Promise<string[] | null> {
    try {
        return (await platformApi.myBallot(roundId)).picks;
    } catch (error: unknown) {
        if (error instanceof ApiError && error.status === 404) {
            return null;
        }
        throw error;
    }
}

interface BallotEditorProps {
    readonly round: RoundDetailDto;
    readonly entries: readonly EntryDto[];
    readonly savedPicks: readonly string[] | null;
}

function useCastBallot(roundId: string, savedPicks: readonly string[] | null) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: (selection: readonly string[]) => platformApi.castBallot(roundId, selection),
        onSuccess: (ballot) => {
            queryClient.setQueryData(queryKeys.myBallot(roundId), ballot.picks);
            void queryClient.invalidateQueries({ queryKey: queryKeys.leaderboard(roundId) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.round(roundId) });
            toast.success(savedPicks === null ? "Your vote is in." : "Your ballot was updated.");
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });
}

function BallotEditor({ round, entries, savedPicks }: BallotEditorProps): ReactNode {
    const required = requiredPicks[round.pollType];
    const eligibleIds = useMemo(() => new Set(entries.map((entry) => entry.id)), [entries]);
    const [picks, setPicks] = useState<string[]>(() => (savedPicks ?? []).filter((pick) => eligibleIds.has(pick)));
    const entriesById = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries]);
    const cast = useCastBallot(round.id, savedPicks);

    const toggle = (entryId: string): void => {
        setPicks((current) => togglePick(current, entryId, required));
    };

    const isUnchanged = samePicks(savedPicks, picks);

    return (
        <div className="space-y-6">
            {round.pollType === PollType.RankedChoice && (
                <Card>
                    <CardHeader>
                        <CardTitle level={2} className="text-sm">
                            Your ranking
                        </CardTitle>
                        <CardDescription>Pick exactly {required} entries, best first. Use arrows to reorder.</CardDescription>
                    </CardHeader>
                    <CardContent>
                        <ol className="space-y-2">
                            {Array.from({ length: required }, (_, index) => {
                                const pick = picks[index];
                                const entry = pick === undefined ? undefined : entriesById.get(pick);
                                return (
                                    <li key={index} className="flex items-center gap-2 border px-3 py-2 text-sm border-border">
                                        <span className="text-muted-foreground w-6 tabular-nums">#{index + 1}</span>
                                        <span className={cn("flex-1 truncate", entry === undefined && "text-muted-foreground")}>
                                            {entry?.title ?? "Empty"}
                                        </span>
                                        {pick !== undefined && (
                                            <div className="flex items-center gap-1">
                                                <Button
                                                    size="icon-xs"
                                                    variant="ghost"
                                                    aria-label={`Move ${entry?.title ?? "entry"} up`}
                                                    data-focus={`${pick}-up`}
                                                    disabled={index === 0}
                                                    onClick={() => {
                                                        setPicks((current) => movePick(current, index, -1));
                                                        focusAfterRender(`${pick}-up`, `${pick}-down`);
                                                    }}
                                                >
                                                    <ArrowUp />
                                                </Button>
                                                <Button
                                                    size="icon-xs"
                                                    variant="ghost"
                                                    aria-label={`Move ${entry?.title ?? "entry"} down`}
                                                    data-focus={`${pick}-down`}
                                                    disabled={index === picks.length - 1}
                                                    onClick={() => {
                                                        setPicks((current) => movePick(current, index, 1));
                                                        focusAfterRender(`${pick}-down`, `${pick}-up`);
                                                    }}
                                                >
                                                    <ArrowDown />
                                                </Button>
                                                <Button
                                                    size="icon-xs"
                                                    variant="ghost"
                                                    aria-label={`Remove ${entry?.title ?? "entry"} from ranking`}
                                                    onClick={() => {
                                                        toggle(pick);
                                                        const next = picks[index + 1] ?? picks[index - 1];
                                                        focusAfterRender(next === undefined ? null : `${next}-remove`, `${pick}-toggle`);
                                                    }}
                                                    data-focus={`${pick}-remove`}
                                                >
                                                    <X />
                                                </Button>
                                            </div>
                                        )}
                                    </li>
                                );
                            })}
                        </ol>
                    </CardContent>
                </Card>
            )}
            <ul className="grid gap-4 sm:grid-cols-2">
                {entries.map((entry) => {
                    const position = picks.indexOf(entry.id);
                    const isPicked = position >= 0;
                    return (
                        <li key={entry.id} className="min-w-0">
                            <Card className={cn("h-full min-w-0 overflow-hidden transition-all", isPicked && "border-foreground")}>
                                <CardHeader className="min-w-0 overflow-hidden break-words [overflow-wrap:anywhere]">
                                    <CardTitle
                                        level={2}
                                        className="text-sm min-w-0 break-words [overflow-wrap:anywhere] [word-break:break-word]"
                                    >
                                        {entry.title}
                                    </CardTitle>
                                    {entry.description !== null && (
                                        <MarkdownText className="text-muted-foreground text-sm min-w-0 break-words [overflow-wrap:anywhere] [word-break:break-word]">
                                            {entry.description}
                                        </MarkdownText>
                                    )}
                                </CardHeader>
                                <CardContent className="space-y-3 min-w-0 break-words [overflow-wrap:anywhere] [word-break:break-word]">
                                    <EntryMedia url={entry.mediaUrl} captionsUrl={entry.captionsUrl} title={entry.title} />
                                    <Button
                                        size="sm"
                                        className="w-full"
                                        variant={isPicked ? "default" : "outline"}
                                        aria-pressed={isPicked}
                                        data-focus={`${entry.id}-toggle`}
                                        disabled={!isPicked && required > 1 && picks.length >= required}
                                        onClick={() => {
                                            toggle(entry.id);
                                        }}
                                    >
                                        {isPicked ? (
                                            <>
                                                <Check />
                                                {required === 1 ? "Selected" : `Ranked #${position + 1}`}
                                            </>
                                        ) : required === 1 ? (
                                            "Select"
                                        ) : (
                                            "Add to ranking"
                                        )}
                                        <span className="sr-only">: {entry.title}</span>
                                    </Button>
                                </CardContent>
                            </Card>
                        </li>
                    );
                })}
            </ul>
            <div className="bg-background/95 sticky bottom-0 flex items-center justify-between gap-3 border-t py-3">
                <span role="status" className="text-muted-foreground text-xs">
                    {picks.length}/{required} selected{savedPicks !== null && " · you have already voted"}
                </span>
                <Button
                    disabled={picks.length !== required || cast.isPending || isUnchanged}
                    onClick={() => {
                        cast.mutate(picks);
                    }}
                >
                    {savedPicks === null ? "Cast vote" : "Update vote"}
                </Button>
            </div>
        </div>
    );
}

interface BinaryOptionCardProps {
    readonly optionLabel: string;
    readonly entry: EntryDto;
    readonly groupName: string;
    readonly canVote: boolean;
    readonly isPicked: boolean;
    readonly onSelect: (entryId: string) => void;
    readonly onInspect?: (entryId: string) => void;
}

function BinaryOptionCard({ optionLabel, entry, groupName, canVote, isPicked, onSelect, onInspect }: BinaryOptionCardProps): ReactNode {
    const radioId = useId();

    return (
        <article
            className={cn(
                "group bg-card relative flex min-w-0 flex-col overflow-hidden rounded-xl border-2 transition-[border-color,background-color,box-shadow] [&_a]:relative [&_a]:z-10 [&_video]:relative [&_video]:z-10",
                canVote && "cursor-pointer hover:border-primary/60 has-[input:focus-visible]:ring-ring has-[input:focus-visible]:ring-2",
                isPicked ? "border-primary bg-primary/[0.04] ring-primary/20 shadow-md ring-2" : "border-border/75"
            )}
        >
            <div className="relative aspect-video w-full overflow-hidden border-b bg-muted/35">
                {entry.mediaUrl !== null ? (
                    <EntryMedia url={entry.mediaUrl} title={entry.title} controls={false} className="size-full border-0 object-cover" />
                ) : (
                    <div className="text-muted-foreground flex size-full items-center justify-center text-xs font-semibold tracking-widest uppercase">
                        {optionLabel}
                    </div>
                )}
                {onInspect !== undefined && (
                    <Button
                        type="button"
                        size="icon-xs"
                        variant="secondary"
                        aria-label={`Inspect ${optionLabel}: ${entry.title}`}
                        onClick={() => {
                            onInspect(entry.id);
                        }}
                        className="bg-background/85 hover:bg-background absolute top-2.5 right-2.5 z-10 size-7 border shadow-xs backdrop-blur-xs"
                    >
                        <Maximize2 className="size-3.5" aria-hidden="true" />
                    </Button>
                )}
            </div>

            <div className="flex flex-1 flex-col gap-3 p-4">
                <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground font-mono text-[11px] font-semibold tracking-wider uppercase">
                        {optionLabel}
                    </span>
                </div>

                <h2 className="text-base leading-snug font-semibold break-words [overflow-wrap:anywhere]">{entry.title}</h2>

                {entry.description !== null && (
                    <MarkdownText className="text-muted-foreground text-sm leading-relaxed">{entry.description}</MarkdownText>
                )}

                {canVote && (
                    <div className="mt-auto pt-2">
                        <input
                            id={radioId}
                            type="radio"
                            name={groupName}
                            value={entry.id}
                            checked={isPicked}
                            onChange={() => {
                                onSelect(entry.id);
                            }}
                            className="sr-only"
                        />
                        <label
                            htmlFor={radioId}
                            className={cn(
                                "inline-flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors after:absolute after:inset-0 after:content-['']",
                                isPicked
                                    ? "bg-primary text-primary-foreground border-primary"
                                    : "bg-background hover:bg-accent text-foreground border-border"
                            )}
                        >
                            {isPicked ? (
                                <>
                                    <Check className="size-3.5" aria-hidden="true" />
                                    Selected
                                </>
                            ) : (
                                `Select ${optionLabel}`
                            )}
                        </label>
                    </div>
                )}
            </div>
        </article>
    );
}

interface BinaryBallotContentProps {
    readonly round: RoundDetailDto;
    readonly optionA: EntryDto;
    readonly optionB: EntryDto;
    readonly savedPicks: readonly string[] | null;
    readonly onInspectEntry?: (entryId: string) => void;
}

function BinaryBallotContent({ round, optionA, optionB, savedPicks, onInspectEntry }: BinaryBallotContentProps): ReactNode {
    const pathname = usePathname();
    const { user, isLoading } = useSession();
    const groupName = useId();
    const cast = useCastBallot(round.id, savedPicks);
    const eligibleIds = new Set([optionA.id, optionB.id]);
    const initialPick = savedPicks?.find((pick) => eligibleIds.has(pick)) ?? null;
    const [pickedId, setPickedId] = useState<string | null>(initialPick);

    const canVote = round.isAcceptingVotes && !isLoading && user !== null && !user.isBlacklisted && user.isVerified;
    const selectedEntry = pickedId === optionA.id ? optionA : pickedId === optionB.id ? optionB : null;
    const currentPicks = pickedId === null ? [] : [pickedId];
    const isUnchanged = samePicks(savedPicks, currentPicks);

    const matchupGrid = (
        <div className="grid items-stretch gap-4 md:grid-cols-[1fr_auto_1fr]">
            <BinaryOptionCard
                optionLabel="Option A"
                entry={optionA}
                groupName={groupName}
                canVote={canVote}
                isPicked={canVote && pickedId === optionA.id}
                onSelect={setPickedId}
                onInspect={onInspectEntry}
            />
            <div aria-hidden="true" className="flex items-center justify-center py-0.5 md:px-1">
                <span className="bg-muted/60 text-muted-foreground border-border/70 rounded-full border px-2.5 py-1 font-mono text-[11px] font-bold tracking-widest">
                    VS
                </span>
            </div>
            <BinaryOptionCard
                optionLabel="Option B"
                entry={optionB}
                groupName={groupName}
                canVote={canVote}
                isPicked={canVote && pickedId === optionB.id}
                onSelect={setPickedId}
                onInspect={onInspectEntry}
            />
        </div>
    );

    return (
        <div className="space-y-5">
            {canVote ? (
                <fieldset className="min-w-0">
                    <legend className="sr-only">Choose between Option A and Option B</legend>
                    {matchupGrid}
                </fieldset>
            ) : (
                matchupGrid
            )}

            <div className="bg-background/95 sticky bottom-0 z-20 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 backdrop-blur-xs">
                {!round.isAcceptingVotes ? (
                    <span className="text-muted-foreground text-xs">
                        {round.status === RoundStatus.Finalized
                            ? "Voting has ended - see results in Standings."
                            : round.opensAt !== null
                              ? `Voting opens ${formatDateTime(round.opensAt)}.`
                              : "Voting is not open yet."}
                    </span>
                ) : isLoading ? (
                    <span className="text-muted-foreground text-xs">Checking session...</span>
                ) : user === null ? (
                    <>
                        <span className="text-muted-foreground text-xs">Sign in with Discord to cast your vote.</span>
                        <Button asChild size="sm">
                            <a href={loginHref(pathname)}>Sign in with Discord</a>
                        </Button>
                    </>
                ) : user.isBlacklisted ? (
                    <span className="text-destructive text-xs font-medium">Your account is blacklisted from voting.</span>
                ) : !user.isVerified ? (
                    <>
                        <span className="text-muted-foreground text-xs">Verify your email once to vote in every round.</span>
                        <Button asChild size="sm">
                            <Link href="/verify">Verify to vote</Link>
                        </Button>
                    </>
                ) : (
                    <>
                        <span className="text-muted-foreground text-xs">
                            {selectedEntry !== null ? (
                                <>
                                    Selected: <span className="text-foreground font-medium">{selectedEntry.title}</span>
                                </>
                            ) : (
                                "Choose an option above"
                            )}
                            {savedPicks !== null && " · vote recorded"}
                        </span>
                        <Button
                            size="sm"
                            disabled={pickedId === null || cast.isPending || isUnchanged}
                            onClick={() => {
                                if (pickedId !== null) {
                                    cast.mutate([pickedId]);
                                }
                            }}
                        >
                            {savedPicks === null ? "Cast vote" : "Update vote"}
                        </Button>
                    </>
                )}
            </div>
        </div>
    );
}

export function BallotPanel({
    round,
    onInspectEntry
}: {
    readonly round: RoundDetailDto;
    readonly onInspectEntry?: (entryId: string) => void;
}): ReactNode {
    const { user, isLoading } = useSession();
    const entries = useApprovedEntries(round.id);
    const ballot = useQuery({
        queryKey: queryKeys.myBallot(round.id),
        queryFn: () => fetchMyBallot(round.id),
        enabled: user !== null && round.isAcceptingVotes
    });

    if (round.pollType === PollType.Binary) {
        if (entries.isPending || (user !== null && round.isAcceptingVotes && ballot.isPending)) {
            return <LoadingRows rows={4} />;
        }
        if (entries.isError) {
            return <ErrorState error={entries.error} onRetry={() => void entries.refetch()} />;
        }
        if (ballot.isError) {
            return <ErrorState error={ballot.error} onRetry={() => void ballot.refetch()} />;
        }
        const eligible = entries.data.filter(isEligible);
        const [optionA, optionB] = eligible;
        if (optionA === undefined || optionB === undefined) {
            return <EmptyState title="Options not ready yet">This poll needs two approved options.</EmptyState>;
        }
        const savedPicks = round.isAcceptingVotes && user !== null ? (ballot.data ?? null) : null;
        return (
            <BinaryBallotContent
                key={savedPicks?.join(",") ?? "new"}
                round={round}
                optionA={optionA}
                optionB={optionB}
                savedPicks={savedPicks}
                onInspectEntry={onInspectEntry}
            />
        );
    }

    if (!round.isAcceptingVotes) {
        return <EmptyState title="Voting is closed">This round opens {formatDateTime(round.opensAt)}.</EmptyState>;
    }
    if (isLoading) {
        return <LoadingRows />;
    }
    if (user === null) {
        return <SignInPrompt message="Sign in with Discord to vote." />;
    }
    if (user.isBlacklisted) {
        return (
            <Alert variant="destructive">
                <AlertDescription>Your account is blacklisted from voting.</AlertDescription>
            </Alert>
        );
    }
    if (!user.isVerified) {
        return (
            <EmptyState title="Verify to vote">
                <span className="block">Verify your email once to vote in every round.</span>
                <Button asChild size="sm" className="mt-3">
                    <Link href="/verify">Verify</Link>
                </Button>
            </EmptyState>
        );
    }
    if (entries.isPending || ballot.isPending) {
        return <LoadingRows rows={4} />;
    }
    if (entries.isError) {
        return <ErrorState error={entries.error} onRetry={() => void entries.refetch()} />;
    }
    if (ballot.isError) {
        return <ErrorState error={ballot.error} onRetry={() => void ballot.refetch()} />;
    }
    const eligible = entries.data.filter(isEligible);
    if (eligible.length < requiredPicks[round.pollType]) {
        return <EmptyState title="Not enough entries yet">Voting starts once enough entries are approved.</EmptyState>;
    }
    return <BallotEditor key={ballot.data?.join(",") ?? "new"} round={round} entries={eligible} savedPicks={ballot.data} />;
}
