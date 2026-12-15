import {
    EntryStatus,
    PollType,
    RaidFlag,
    RaidSeverity,
    RoundStatus,
    SeparationStatus,
    type EntryDto,
    type LeaderboardDto,
    type LeaderboardItemDto,
    type RaidTelemetryDto,
    type RoundDetailDto,
    type RoundDto,
    type RoundResultDto
} from "@platform/contracts";
import { ButtonStyle, StringSelectMenuBuilder } from "discord.js";
import { ActionRowBuilder, type MessageActionRowComponentBuilder } from "discord.js";
import {
    Accent,
    actionButton,
    card,
    divider,
    image,
    plain,
    pluralize,
    richMarkdown,
    truncate,
    when,
    type CardBlock,
    type V2Message
} from "../Discord/Ui.js";

const defaultWebAppUrl = "https://dev-app.projectstairway.net";

function baseUrl(webAppUrl?: string): string {
    return (webAppUrl ?? defaultWebAppUrl).replace(/\/+$/u, "");
}

function roundPublicUrl(roundId: string, webAppUrl?: string): string {
    return `${baseUrl(webAppUrl)}/voting/${encodeURIComponent(roundId)}`;
}

function roundStudioUrl(roundId: string, webAppUrl?: string): string {
    return `${baseUrl(webAppUrl)}/studio/rounds/${encodeURIComponent(roundId)}`;
}

function roundHeadingLink(round: Pick<RoundDto, "id" | "title">, webAppUrl?: string, suffix = ""): string {
    return `## [${plain(round.title, 160)}](${roundPublicUrl(round.id, webAppUrl)})${suffix}`;
}

export const roundSelectPrefix = "round-select";
export const entryPagePrefix = "entries";

export enum RoundView {
    Detail = "detail",
    Entries = "entries",
    Leaderboard = "leaderboard",
    Results = "results",
    Telemetry = "telemetry"
}

const statusLabels: Readonly<Record<RoundStatus, string>> = {
    [RoundStatus.Draft]: "Draft",
    [RoundStatus.Open]: "Open",
    [RoundStatus.UnderReview]: "Under Review",
    [RoundStatus.Voting]: "Voting",
    [RoundStatus.Finalized]: "Finalized"
};

function pollLabel(pollType: PollType): string {
    return pollType === PollType.Binary ? "binary" : "ranked choice";
}

function schedule(round: RoundDto): string {
    if (round.status === RoundStatus.Voting && round.closesAt !== null) {
        return `closes ${when(round.closesAt)}`;
    }
    if (round.status === RoundStatus.Open && round.closesAt !== null) {
        return `submissions close ${when(round.closesAt)}`;
    }
    if (round.status === RoundStatus.UnderReview) {
        return "awaiting shortlist review";
    }
    if (round.status === RoundStatus.Draft && round.opensAt !== null) {
        return `opens ${when(round.opensAt)}`;
    }
    return "";
}

export function sortRounds(rounds: readonly RoundDto[]): RoundDto[] {
    return [...rounds].sort((a, b) => {
        const aActive = a.status === RoundStatus.Voting || a.status === RoundStatus.Open;
        const bActive = b.status === RoundStatus.Voting || b.status === RoundStatus.Open;
        if (aActive !== bActive) {
            return aActive ? -1 : 1;
        }
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
}

export function roundList(rounds: readonly RoundDto[], webAppUrl?: string): V2Message {
    const base = baseUrl(webAppUrl);
    if (rounds.length === 0) {
        return card(Accent.Slate, ["## Voting Rounds", "No rounds yet."], {
            link: { label: "Open Voting", url: `${base}/voting` }
        });
    }
    const shown = sortRounds(rounds).slice(0, 15);
    const lines = shown.map((round) => {
        const suffix = schedule(round);
        return `**[${plain(round.title, 100)}](${roundPublicUrl(round.id, base)})**\n-# ${statusLabels[round.status]} · ${pollLabel(round.pollType)}${suffix.length > 0 ? ` · ${suffix}` : ""}`;
    });
    const more = rounds.length > shown.length ? `\n-# and ${rounds.length - shown.length} more` : "";
    return card(Accent.Cyan, ["## Voting Rounds", lines.join("\n\n") + more], {
        link: { label: "Open Voting", url: `${base}/voting` }
    });
}

export function roundSelect(action: RoundView, rounds: readonly RoundDto[], prompt: string): V2Message {
    const menu = new StringSelectMenuBuilder()
        .setCustomId(`${roundSelectPrefix}:${action}`)
        .setPlaceholder("Choose a round")
        .addOptions(
            sortRounds(rounds)
                .slice(0, 25)
                .map((round) => ({
                    label: truncate(round.title, 90),
                    description: `${statusLabels[round.status]}, ${pollLabel(round.pollType)}`,
                    value: round.id
                }))
        );
    return card(Accent.Cyan, [`## ${plain(prompt, 120)}`, new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(menu)]);
}

export function roundDetail(round: RoundDetailDto, webAppUrl?: string): V2Message {
    const base = baseUrl(webAppUrl);
    const times = [
        round.opensAt === null ? null : `Opens ${when(round.opensAt, "f")}`,
        round.closesAt === null ? null : `Closes ${when(round.closesAt, "f")}`
    ].filter((line): line is string => line !== null);
    const accent =
        round.status === RoundStatus.Open || round.status === RoundStatus.Voting
            ? Accent.Emerald
            : round.status === RoundStatus.Finalized
              ? Accent.Violet
              : round.status === RoundStatus.UnderReview
                ? Accent.Amber
                : Accent.Cyan;
    const blocks: CardBlock[] = [
        roundHeadingLink(round, base),
        round.description === null ? null : richMarkdown(round.description, 1500),
        divider(),
        `-# ${statusLabels[round.status]} · ${pollLabel(round.pollType)}${round.isAcceptingVotes ? " · accepting votes" : ""}`,
        times.length > 0 ? times.join(" · ") : null,
        `-# ${pluralize(round.eligibleEntryCount, "entry", "entries")} · ${pluralize(round.ballotCount, "ballot")}`,
        ...round.warnings.map((warning) => `-# ${plain(warning, 200)}`)
    ];
    return card(accent, blocks, {
        link: {
            label: round.isAcceptingVotes ? "Vote Now" : "Open Round",
            url: roundPublicUrl(round.id, base)
        }
    });
}

export function entryPage(round: RoundDetailDto, entries: readonly EntryDto[], index: number, webAppUrl?: string): V2Message {
    const base = baseUrl(webAppUrl);
    const entry = entries[index];
    if (entry === undefined) {
        return card(Accent.Slate, [roundHeadingLink(round, base), "No entries in this round yet."], {
            link: { label: "Open Round", url: roundPublicUrl(round.id, base) }
        });
    }
    const status = entry.isQuarantined ? "quarantined" : entry.status === EntryStatus.Approved ? null : entry.status.replace(/_/gu, " ");
    const blocks: CardBlock[] = [
        `## ${plain(entry.title, 200)}`,
        entry.description === null ? "-# No description" : richMarkdown(entry.description, 1500),
        `-# [${plain(round.title, 100)}](${roundPublicUrl(round.id, base)}) · entry ${index + 1} of ${entries.length} · submitted ${when(entry.createdAt)}${status === null ? "" : ` · ${status}`}`,
        entry.mediaUrl !== null && /\.(png|jpe?g|gif|webp)$/iu.test(entry.mediaUrl) ? image(entry.mediaUrl, entry.title) : null
    ];
    return card(entry.isQuarantined ? Accent.Crimson : Accent.Cyan, blocks, {
        actions: [
            actionButton(`${entryPagePrefix}:${round.id}:${Math.max(0, index - 1)}`, "Previous", ButtonStyle.Secondary, index === 0),
            actionButton(
                `${entryPagePrefix}:${round.id}:${Math.min(entries.length - 1, index + 1)}`,
                "Next",
                ButtonStyle.Secondary,
                index >= entries.length - 1
            )
        ],
        link: { label: "Open Round", url: roundPublicUrl(round.id, base) }
    });
}

function standingLine(item: LeaderboardItemDto, pollType: PollType): string {
    if (pollType === PollType.Binary) {
        return `${item.position}. **${plain(item.title, 100)}** ${item.voteSharePercentage.toFixed(1)}%, ${pluralize(item.rawScore, "vote")}`;
    }
    const points = (item.regularizedTotalScore ?? item.rawScore).toFixed(1);
    const counts = item.rankCounts.map((count, position) => `${count}× ${["1st", "2nd", "3rd"][position] ?? ""}`).join(", ");
    return `${item.position}. **${plain(item.title, 100)}** ${points} pts\n-# ${counts}`;
}

export function leaderboard(round: RoundDto, board: LeaderboardDto, webAppUrl?: string): V2Message {
    const base = baseUrl(webAppUrl);
    if (board.items.length === 0) {
        return card(Accent.Slate, [roundHeadingLink(round, base), "No votes yet."], {
            link: { label: "Open Round", url: roundPublicUrl(round.id, base) }
        });
    }
    const lines = board.items.slice(0, 10).map((item) => standingLine(item, board.pollType));
    const footer = `-# ${pluralize(board.totalBallots, "ballot")} · updated ${when(board.computedAt)}${board.isConserved ? "" : " · point totals do not add up, check audit"}`;
    return card(Accent.Cyan, [roundHeadingLink(round, base), lines.join("\n"), footer], {
        link: { label: round.status === RoundStatus.Voting ? "Vote Now" : "Open Round", url: roundPublicUrl(round.id, base) }
    });
}

export function results(round: RoundDto, result: RoundResultDto, webAppUrl?: string): V2Message {
    const base = baseUrl(webAppUrl);
    const titles = new Map(result.leaderboard.map((item) => [item.entryId, item.title]));
    const standings = result.leaderboard.slice(0, 5).map((item) => standingLine(item, round.pollType));
    const lead = result.separations[0];
    const verdict =
        lead === undefined
            ? null
            : lead.status === SeparationStatus.DecisiveLead
              ? `-# The lead of ${plain(titles.get(lead.entryA) ?? "first place", 80)} is statistically clear (p = ${lead.pValue.toFixed(3)}).`
              : `-# First and second place are too close to call (p = ${lead.pValue.toFixed(3)}). A runoff is recommended.`;
    return card(
        Accent.Violet,
        [
            roundHeadingLink(round, base, " - Results"),
            standings.join("\n"),
            verdict,
            `-# ${pluralize(result.totalBallots, "ballot")} · finalized ${when(result.finalizedAt, "D")}`
        ],
        { link: { label: "View Results", url: roundPublicUrl(round.id, base) } }
    );
}

const flagDescriptions: Readonly<Record<RaidFlag, string>> = {
    [RaidFlag.InsufficientSampleSize]: "too few votes to judge",
    [RaidFlag.UnnaturalRank1HyperSkew]: "almost only first-place votes",
    [RaidFlag.CollapsedRankEntropy]: "rankings barely vary",
    [RaidFlag.AnomalousVelocityBurst]: "sudden burst of votes"
};

export function telemetry(
    round: RoundDto,
    snapshots: readonly RaidTelemetryDto[],
    entries: readonly EntryDto[],
    webAppUrl?: string
): V2Message {
    const base = baseUrl(webAppUrl);
    const studioUrl = roundStudioUrl(round.id, base);
    const heading = `## [${plain(round.title, 160)}](${studioUrl}) - Telemetry`;
    if (snapshots.length === 0) {
        return card(Accent.Slate, [heading, "No telemetry yet. It is recorded as votes come in."], {
            link: { label: "Open Telemetry", url: studioUrl }
        });
    }
    const titles = new Map(entries.map((entry) => [entry.id, entry.title]));
    const ordered = [...snapshots].sort((a, b) => b.compositeScore - a.compositeScore).slice(0, 15);
    const lines = ordered.map((snapshot) => {
        const flags = snapshot.flags.filter((flag) => flag !== RaidFlag.InsufficientSampleSize).map((flag) => flagDescriptions[flag]);
        const state =
            snapshot.severity === RaidSeverity.Normal
                ? "normal"
                : snapshot.severity === RaidSeverity.Suspicious
                  ? "suspicious"
                  : "critical";
        return `**${plain(titles.get(snapshot.entryId) ?? "Unknown entry", 100)}** (${state})\n-# ${flags.length > 0 ? flags.join(", ") : "no anomalies"} · velocity ${snapshot.velocityZScore.toFixed(1)}σ`;
    });
    const worst = ordered[0]?.severity ?? RaidSeverity.Normal;
    const accent = worst === RaidSeverity.CriticalRaid ? Accent.Crimson : worst === RaidSeverity.Suspicious ? Accent.Amber : Accent.Cyan;
    return card(accent, [heading, lines.join("\n")], {
        link: { label: "Open Telemetry", url: studioUrl }
    });
}
