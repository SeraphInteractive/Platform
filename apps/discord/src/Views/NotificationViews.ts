import {
    DocumentSlug,
    EntryStatus,
    NotificationType,
    PollType,
    RaidFlag,
    rankOfRole,
    ReviewDecision,
    RoundStatus,
    roleLabel,
    specialtyLabel,
    type NotificationOf,
    type PlatformNotification,
    type RoundReference,
    type ShotReference
} from "@platform/contracts";
import type { MediaGalleryBuilder } from "discord.js";
import { ChannelPurpose } from "../State/SettingsStore.js";
import {
    Accent,
    capitalize,
    card,
    humanize,
    image,
    person,
    plain,
    quote,
    richQuote,
    when,
    type CardBlock,
    type CardLink,
    type V2Message
} from "../Discord/Ui.js";

export interface RenderedNotification {
    readonly purpose: ChannelPurpose;
    readonly message: V2Message;
}

export interface NotificationContext {
    readonly threadFor: (shotId: string) => string | undefined;
    readonly isMember?: (discordId: string) => boolean;
    readonly webAppUrl?: string;
}

const defaultWebAppUrl = "https://dev-app.projectstairway.net";

function baseUrl(webAppUrl?: string): string {
    return (webAppUrl ?? defaultWebAppUrl).replace(/\/+$/u, "");
}

export function roundPublicUrl(roundId: string, webAppUrl?: string): string {
    return `${baseUrl(webAppUrl)}/voting/${encodeURIComponent(roundId)}`;
}

export function roundStudioUrl(roundId: string, webAppUrl?: string): string {
    return `${baseUrl(webAppUrl)}/studio/rounds/${encodeURIComponent(roundId)}`;
}

export function taskPublicUrl(code: string, webAppUrl?: string): string {
    return `${baseUrl(webAppUrl)}/grabbox/${encodeURIComponent(code)}`;
}

function roundLink(round: Pick<RoundReference, "id" | "title">, webAppUrl?: string): string {
    return `[${plain(round.title, 120)}](${roundPublicUrl(round.id, webAppUrl)})`;
}

function taskLink(code: string, webAppUrl?: string): string {
    return `[${plain(code, 50)}](${taskPublicUrl(code, webAppUrl)})`;
}

function notifyCard(
    purpose: ChannelPurpose,
    accent: Accent,
    blocks: readonly CardBlock[],
    link?: CardLink,
    banner: "compact" | "wordmark" = "compact"
): RenderedNotification {
    return { purpose, message: card(accent, blocks, { link, banner }) };
}

function announcementCard(accent: Accent, blocks: readonly CardBlock[], link: CardLink): RenderedNotification {
    return notifyCard(ChannelPurpose.Announcements, accent, blocks, link, "wordmark");
}

function preview(url: string | null | undefined, title: string): MediaGalleryBuilder | null {
    return url === null || url === undefined || !/\.(png|jpe?g|gif|webp|mp4|webm|mov)$/iu.test(url) ? null : image(url, title);
}

function reasonLine(value: string | null): string | null {
    return value === null || value.trim().length === 0 ? null : `-# Reason: ${plain(value, 300)}`;
}

function pollLabel(pollType: PollType): string {
    return pollType === PollType.Binary ? "Binary" : "Ranked choice";
}

function describeRaid(notification: NotificationOf<NotificationType.RaidAlert>): string {
    const reasons: string[] = [];
    if (notification.flags.includes(RaidFlag.AnomalousVelocityBurst)) {
        reasons.push(`votes arrived ${notification.velocityZScore.toFixed(1)}σ above the past hour`);
    }
    if (notification.flags.includes(RaidFlag.UnnaturalRank1HyperSkew) || notification.flags.includes(RaidFlag.CollapsedRankEntropy)) {
        reasons.push("nearly all ballots rank it first");
    }
    const summary = reasons.length === 0 ? "Unusual voting pattern detected." : `Flagged because ${reasons.join(" and ")}.`;
    return notification.quarantined ? `${summary} Off the ballot until reinstated by an admin.` : summary;
}

function describeSchedule(opensAt: string | null, closesAt: string | null): string {
    const parts = [opensAt === null ? null : `opens ${when(opensAt)}`, closesAt === null ? null : `closes ${when(closesAt)}`].filter(
        (part): part is string => part !== null
    );
    return parts.length === 0 ? "unscheduled" : parts.join(" · ");
}

const statusVerbs: Readonly<Record<RoundStatus, string>> = {
    [RoundStatus.Draft]: "moved to draft",
    [RoundStatus.Open]: "opened for submissions",
    [RoundStatus.UnderReview]: "closed submissions and entered review",
    [RoundStatus.Voting]: "opened for voting",
    [RoundStatus.Finalized]: "was finalized"
};

const roundStatusAccents: Readonly<Record<RoundStatus, Accent>> = {
    [RoundStatus.Draft]: Accent.Slate,
    [RoundStatus.Open]: Accent.Emerald,
    [RoundStatus.UnderReview]: Accent.Amber,
    [RoundStatus.Voting]: Accent.Emerald,
    [RoundStatus.Finalized]: Accent.Violet
};

const entryStatusHeadlines: Readonly<Record<EntryStatus, { readonly title: string; readonly accent: Accent }>> = {
    [EntryStatus.Approved]: { title: "Entry Approved", accent: Accent.Emerald },
    [EntryStatus.Rejected]: { title: "Entry Rejected", accent: Accent.Crimson },
    [EntryStatus.Flagged]: { title: "Entry Flagged", accent: Accent.Amber },
    [EntryStatus.PendingReview]: { title: "Entry Sent Back to Review", accent: Accent.Slate }
};

export function describeWinner(notification: NotificationOf<NotificationType.RoundFinalized>): string {
    const winner = notification.winner;
    if (winner === null) {
        return "Voting closed without an eligible finalist.";
    }
    if (notification.round.pollType === PollType.Binary) {
        return `Winner: **${plain(winner.title, 120)}** (${winner.voteSharePercentage.toFixed(1)}% of votes)`;
    }
    return `Winner: **${plain(winner.title, 120)}** (${(winner.regularizedTotalScore ?? winner.rawScore).toFixed(1)} pts)`;
}

function renderTaskNotification(
    purpose: ChannelPurpose,
    notification:
        | NotificationOf<NotificationType.ShotCreated>
        | NotificationOf<NotificationType.ShotUpdated>
        | NotificationOf<NotificationType.ShotDeleted>
        | NotificationOf<NotificationType.ShotClaimed>
        | NotificationOf<NotificationType.ShotReleased>
        | NotificationOf<NotificationType.ShotExpired>
        | NotificationOf<NotificationType.SubmissionCreated>
        | NotificationOf<NotificationType.SubmissionReviewed>,
    webAppUrl?: string,
    isMember?: (discordId: string) => boolean
): RenderedNotification {
    const base = baseUrl(webAppUrl);
    const scope = (shot: ShotReference): string => (shot.sceneNumber === null ? "Entity Task" : `Scene ${shot.sceneNumber}`);

    switch (notification.type) {
        case NotificationType.ShotCreated:
            return notifyCard(
                purpose,
                Accent.Cyan,
                [
                    "## Task Created",
                    `${taskLink(notification.shot.code, base)} - **${plain(notification.shot.title, 120)}**`,
                    `-# ${capitalize(notification.shot.difficulty)} · ${scope(notification.shot)}`
                ],
                { label: "Open Task", url: taskPublicUrl(notification.shot.code, base) }
            );
        case NotificationType.ShotUpdated:
            return notifyCard(
                purpose,
                Accent.Cyan,
                [
                    "## Task Updated",
                    `${taskLink(notification.shot.code, base)} - **${plain(notification.shot.title, 120)}**`,
                    `-# ${capitalize(notification.shot.difficulty)} · ${scope(notification.shot)}`
                ],
                { label: "Open Task", url: taskPublicUrl(notification.shot.code, base) }
            );
        case NotificationType.ShotDeleted:
            return notifyCard(
                purpose,
                Accent.Amber,
                [
                    "## Task Deleted",
                    `**${plain(notification.shot.code, 50)}** - ${plain(notification.shot.title, 120)}`,
                    `-# ${scope(notification.shot)}`
                ],
                { label: "Open Grab-Box", url: `${base}/grabbox` }
            );
        case NotificationType.ShotClaimed:
            return notifyCard(
                purpose,
                Accent.Cyan,
                [
                    "## Task Claimed",
                    `${taskLink(notification.shot.code, base)} - **${plain(notification.shot.title, 120)}**`,
                    `Claimed by ${person(notification.claimant, isMember)} · Due ${when(notification.deadlineAt, "f")} (${when(notification.deadlineAt)})`
                ],
                { label: "Open Task", url: taskPublicUrl(notification.shot.code, base) }
            );
        case NotificationType.ShotReleased:
            return notifyCard(
                purpose,
                Accent.Amber,
                [
                    "## Task Released",
                    `${taskLink(notification.shot.code, base)} - **${plain(notification.shot.title, 120)}**`,
                    `Released by ${person(notification.actor, isMember)} · Task open in pool`,
                    notification.reason === null ? null : richQuote(notification.reason, 400)
                ],
                { label: "Open Task", url: taskPublicUrl(notification.shot.code, base) }
            );
        case NotificationType.ShotExpired: {
            const holder =
                notification.claimant === null ? "Claim expired." : `Claim by ${person(notification.claimant, isMember)} expired.`;
            return notifyCard(
                purpose,
                Accent.Crimson,
                [
                    "## Task Claim Expired",
                    `${taskLink(notification.shot.code, base)} - **${plain(notification.shot.title, 120)}**`,
                    `${holder} Task returned to pool.`
                ],
                { label: "Open Task", url: taskPublicUrl(notification.shot.code, base) }
            );
        }
        case NotificationType.SubmissionCreated:
            return notifyCard(
                purpose,
                Accent.Cyan,
                [
                    `## Deliverable Submitted (v${notification.version})`,
                    `${taskLink(notification.shot.code, base)} - **${plain(notification.shot.title, 120)}**`,
                    `Submitted by ${person(notification.contributor, isMember)}`,
                    notification.notes === null ? null : richQuote(notification.notes, 400)
                ],
                { label: "Open Reviews", url: `${base}/studio/reviews` }
            );
        case NotificationType.SubmissionReviewed: {
            const approved = notification.decision === ReviewDecision.Approved;
            return notifyCard(
                purpose,
                approved ? Accent.Emerald : Accent.Amber,
                [
                    `## ${approved ? "Deliverable Approved" : "Changes Requested"} (v${notification.version})`,
                    `${taskLink(notification.shot.code, base)} - **${plain(notification.shot.title, 120)}**`,
                    `Reviewer: ${person(notification.reviewer, isMember)} · Contributor: ${person(notification.contributor, isMember)}`,
                    notification.notes === null ? null : richQuote(notification.notes, 400)
                ],
                { label: "Open Reviews", url: `${base}/studio/reviews` }
            );
        }
    }
}

export function renderDepartmentLog(
    notification:
        | NotificationOf<NotificationType.ShotCreated>
        | NotificationOf<NotificationType.ShotClaimed>
        | NotificationOf<NotificationType.ShotReleased>
        | NotificationOf<NotificationType.ShotExpired>
        | NotificationOf<NotificationType.SubmissionCreated>
        | NotificationOf<NotificationType.SubmissionReviewed>,
    webAppUrl?: string
): V2Message {
    return renderTaskNotification(ChannelPurpose.TaskLogs, notification, webAppUrl).message;
}

export function entryApprovedDm(round: RoundReference, entryTitle: string, webAppUrl?: string): V2Message {
    const base = baseUrl(webAppUrl);
    return card(
        Accent.Emerald,
        ["## Entry Approved", `**${plain(entryTitle, 120)}** in ${roundLink(round, base)} was approved as a finalist.`],
        { link: { label: "View Round", url: roundPublicUrl(round.id, base) } }
    );
}

export function submissionReviewedDm(notification: NotificationOf<NotificationType.SubmissionReviewed>, webAppUrl?: string): V2Message {
    const base = baseUrl(webAppUrl);
    const approved = notification.decision === ReviewDecision.Approved;
    return card(
        approved ? Accent.Emerald : Accent.Amber,
        [
            `## ${approved ? "Deliverable Approved" : "Changes Requested"}`,
            `${taskLink(notification.shot.code, base)} - **${plain(notification.shot.title, 120)}** (v${notification.version})`,
            `Reviewed by ${person(notification.reviewer, false)}`,
            notification.notes === null ? null : richQuote(notification.notes, 600),
            approved ? null : "-# Upload a revised pass on Grab-Box when ready."
        ],
        { link: { label: "Open Task", url: taskPublicUrl(notification.shot.code, base) } }
    );
}

export function roleOverrideBlockedCard(
    memberDiscordId: string,
    actorDiscordId: string | null,
    summary: string,
    webAppUrl?: string
): V2Message {
    const base = baseUrl(webAppUrl);
    return card(
        Accent.Amber,
        [
            "## Platform-Only Role Policy",
            `Manual Discord role changes for <@${memberDiscordId}> were reverted.`,
            summary,
            actorDiscordId === null ? null : `-# Attempted by <@${actorDiscordId}> · Grant and revoke studio roles only on /people.`
        ],
        { link: { label: "Open People", url: `${base}/studio/people` } }
    );
}

export function roleOverrideBlockedDm(memberDiscordId: string, webAppUrl?: string): V2Message {
    const base = baseUrl(webAppUrl);
    return card(
        Accent.Amber,
        [
            "## Manage Roles on the Platform",
            `Your Discord role change to <@${memberDiscordId}> was automatically reverted.`,
            "Studio and contributor roles must be granted strictly from `/studio/people` so platform permissions and records stay synced."
        ],
        { link: { label: "Open People", url: `${base}/studio/people` } }
    );
}

export function renderNotification(notification: PlatformNotification, context: NotificationContext): RenderedNotification[] {
    const userLogs = ChannelPurpose.UserLogs;
    const votingLogs = ChannelPurpose.VotingLogs;
    const securityAlerts = ChannelPurpose.SecurityAlerts;
    const taskLogs = ChannelPurpose.TaskLogs;
    const systemLogs = ChannelPurpose.SystemLogs;
    const isMember = context.isMember;
    const base = baseUrl(context.webAppUrl);

    switch (notification.type) {
        case NotificationType.BallotSubmitted:
            return [
                notifyCard(
                    votingLogs,
                    Accent.Slate,
                    [
                        `## ${notification.isChange ? "Ballot Updated" : "Ballot Cast"}`,
                        `${person(notification.voter, isMember)} ${notification.isChange ? "updated their vote" : "voted"} in ${roundLink(notification.round, base)}.`
                    ],
                    { label: "Open Round", url: roundStudioUrl(notification.round.id, base) }
                )
            ];
        case NotificationType.BallotBlocked:
            return [
                notifyCard(
                    votingLogs,
                    Accent.Crimson,
                    [
                        "## Ballot Blocked",
                        `${person(notification.voter, isMember)} tried to vote in ${roundLink(notification.round, base)} while banned.`,
                        reasonLine(notification.reason)
                    ],
                    { label: "Open Round", url: roundStudioUrl(notification.round.id, base) }
                )
            ];
        case NotificationType.UserBlacklisted:
            return [
                notifyCard(
                    userLogs,
                    Accent.Crimson,
                    [
                        "## Voting Ban Issued",
                        `${person(notification.user, isMember)} banned by ${person(notification.actor, isMember)}`,
                        reasonLine(notification.reason)
                    ],
                    { label: "Manage People", url: `${base}/studio/people` }
                )
            ];
        case NotificationType.UserReinstated:
            return [
                notifyCard(
                    userLogs,
                    Accent.Emerald,
                    [
                        "## Voting Ban Lifted",
                        `${person(notification.user, isMember)} reinstated by ${person(notification.actor, isMember)}`
                    ],
                    { label: "Manage People", url: `${base}/studio/people` }
                )
            ];
        case NotificationType.UserRoleChanged: {
            const role = roleLabel(notification.role);
            const specialties = notification.specialties.length > 0 ? ` (${notification.specialties.map(specialtyLabel).join(", ")})` : "";
            const prev = notification.previousRole;
            const userText = person(notification.user, isMember);
            const actorText = person(notification.actor, isMember);

            if (prev !== undefined && rankOfRole(notification.role) < rankOfRole(prev)) {
                return [
                    notifyCard(
                        userLogs,
                        Accent.Amber,
                        ["## Role Demoted", `${userText}: **${roleLabel(prev)}** -> **${role}**`, `-# By ${actorText}`],
                        { label: "Manage People", url: `${base}/studio/people` }
                    )
                ];
            }

            if (prev !== undefined && rankOfRole(notification.role) > rankOfRole(prev)) {
                return [
                    notifyCard(
                        userLogs,
                        Accent.Emerald,
                        ["## Role Promoted", `${userText}: **${roleLabel(prev)}** -> **${role}**${specialties}`, `-# By ${actorText}`],
                        { label: "Manage People", url: `${base}/studio/people` }
                    )
                ];
            }

            return [
                notifyCard(userLogs, Accent.Cyan, ["## Role Updated", `${userText}: **${role}**${specialties}`, `-# By ${actorText}`], {
                    label: "Manage People",
                    url: `${base}/studio/people`
                })
            ];
        }
        case NotificationType.ContributorPromoted: {
            const specialties = notification.specialties.length > 0 ? ` (${notification.specialties.map(specialtyLabel).join(", ")})` : "";
            return [
                notifyCard(
                    userLogs,
                    Accent.Emerald,
                    [
                        "## Promoted to Senior Contributor",
                        `${person(notification.user, isMember)}${specialties}`,
                        `-# By ${person(notification.actor, isMember)}`
                    ],
                    { label: "Manage People", url: `${base}/studio/people` }
                )
            ];
        }
        case NotificationType.RaidAlert:
            return [
                notifyCard(
                    securityAlerts,
                    notification.quarantined ? Accent.Crimson : Accent.Amber,
                    [
                        `## ${notification.quarantined ? "Entry Auto-Quarantined" : "Unusual Voting Activity"}`,
                        `**${plain(notification.entry.title, 120)}** in ${roundLink(notification.round, base)}`,
                        describeRaid(notification)
                    ],
                    { label: "Inspect Integrity", url: roundStudioUrl(notification.round.id, base) }
                )
            ];
        case NotificationType.RoundCreated:
            return [
                notifyCard(
                    votingLogs,
                    Accent.Cyan,
                    [
                        "## Round Created",
                        `${roundLink(notification.round, base)} - ${pollLabel(notification.round.pollType)}`,
                        `-# ${describeSchedule(notification.opensAt, notification.closesAt)} | By ${person(notification.actor, isMember)}`
                    ],
                    { label: "Open Round", url: roundStudioUrl(notification.round.id, base) }
                )
            ];
        case NotificationType.RoundUpdated:
            return [
                notifyCard(
                    votingLogs,
                    Accent.Cyan,
                    [
                        "## Round Updated",
                        `${roundLink(notification.round, base)} - ${pollLabel(notification.round.pollType)}`,
                        `-# ${describeSchedule(notification.opensAt, notification.closesAt)} | By ${person(notification.actor, isMember)}`
                    ],
                    { label: "Open Round", url: roundStudioUrl(notification.round.id, base) }
                )
            ];
        case NotificationType.RoundDeleted:
            return [
                notifyCard(
                    votingLogs,
                    Accent.Amber,
                    [
                        "## Round Deleted",
                        `**${plain(notification.round.title, 120)}**`,
                        `-# Deleted by ${person(notification.actor, isMember)}`
                    ],
                    { label: "All Rounds", url: `${base}/studio/rounds` }
                )
            ];
        case NotificationType.RoundStatusChanged: {
            const posts: RenderedNotification[] = [
                notifyCard(
                    votingLogs,
                    roundStatusAccents[notification.to],
                    [
                        "## Round Status Updated",
                        `${roundLink(notification.round, base)} ${statusVerbs[notification.to]}.`,
                        `-# By ${person(notification.actor, isMember)}`
                    ],
                    { label: "Manage Round", url: roundStudioUrl(notification.round.id, base) }
                )
            ];
            if (notification.to === RoundStatus.Voting) {
                posts.push(
                    announcementCard(
                        Accent.Emerald,
                        [
                            `# Voting Open: ${roundLink(notification.round, base)}`,
                            notification.round.pollType === PollType.Binary
                                ? "Choose between the two options on the platform."
                                : "Rank your top 3 finalists on the platform.",
                            `-# Opened by ${person(notification.actor, isMember)}`
                        ],
                        { label: "Vote Now", url: roundPublicUrl(notification.round.id, base) }
                    )
                );
            } else if (notification.to === RoundStatus.Open) {
                posts.push(
                    announcementCard(
                        Accent.Emerald,
                        [
                            `# Submissions Open: ${roundLink(notification.round, base)}`,
                            "Pitch your entry on the platform before review begins.",
                            `-# Opened by ${person(notification.actor, isMember)}`
                        ],
                        { label: "Submit Entry", url: roundPublicUrl(notification.round.id, base) }
                    )
                );
            }
            return posts;
        }
        case NotificationType.RoundVotingRestarted:
            return [
                notifyCard(
                    votingLogs,
                    Accent.Amber,
                    [
                        "## Voting Restarted",
                        `${roundLink(notification.round, base)} reset to a clean slate.`,
                        reasonLine(notification.reason),
                        `-# By ${person(notification.actor, isMember)}`
                    ],
                    { label: "Manage Round", url: roundStudioUrl(notification.round.id, base) }
                ),
                announcementCard(
                    Accent.Amber,
                    [
                        `# Voting Restarted: ${roundLink(notification.round, base)}`,
                        "A ballot option was replaced, so previous votes were cleared. Please cast your vote again.",
                        reasonLine(notification.reason),
                        `-# Updated by ${person(notification.actor, isMember)}`
                    ],
                    { label: "Vote Now", url: roundPublicUrl(notification.round.id, base) }
                )
            ];
        case NotificationType.RoundFinalized:
            return [
                announcementCard(
                    Accent.Violet,
                    [
                        `# Results Certified: ${roundLink(notification.round, base)}`,
                        describeWinner(notification),
                        `-# ${notification.totalBallots.toLocaleString("en-US")} ${notification.totalBallots === 1 ? "ballot" : "ballots"} counted`,
                        preview(notification.winner?.mediaUrl, notification.winner?.title ?? notification.round.title)
                    ],
                    { label: "View Results", url: roundPublicUrl(notification.round.id, base) }
                )
            ];
        case NotificationType.EntrySubmitted:
            return [
                notifyCard(
                    votingLogs,
                    Accent.Cyan,
                    [
                        "## Entry Submitted",
                        `**${plain(notification.entry.title, 120)}** in ${roundLink(notification.round, base)}`,
                        `-# By ${person(notification.author, isMember)} | ${notification.status === EntryStatus.PendingReview ? "Pending review" : "Approved"}`,
                        preview(notification.entry.mediaUrl, notification.entry.title)
                    ],
                    { label: "Open Reviews", url: `${base}/studio/reviews` }
                )
            ];
        case NotificationType.EntryUpdated:
            return [
                notifyCard(
                    votingLogs,
                    Accent.Cyan,
                    [
                        "## Entry Updated",
                        `**${plain(notification.entry.title, 120)}** in ${roundLink(notification.round, base)}`,
                        `-# Updated by ${person(notification.actor, isMember)}`,
                        preview(notification.entry.mediaUrl, notification.entry.title)
                    ],
                    { label: "Inspect Round", url: roundStudioUrl(notification.round.id, base) }
                )
            ];
        case NotificationType.EntryDeleted:
            return [
                notifyCard(
                    votingLogs,
                    Accent.Amber,
                    [
                        "## Entry Removed",
                        `**${plain(notification.entry.title, 120)}** in ${roundLink(notification.round, base)}`,
                        `-# Removed by ${person(notification.actor, isMember)}`
                    ],
                    { label: "Open Round", url: roundStudioUrl(notification.round.id, base) }
                )
            ];
        case NotificationType.EntryStatusChanged: {
            const headline = entryStatusHeadlines[notification.status];
            return [
                notifyCard(
                    votingLogs,
                    headline.accent,
                    [
                        `## ${headline.title}`,
                        `**${plain(notification.entry.title, 120)}** in ${roundLink(notification.round, base)}`,
                        `-# By ${person(notification.actor, isMember)}`,
                        preview(notification.entry.mediaUrl, notification.entry.title)
                    ],
                    { label: "Manage Round", url: roundStudioUrl(notification.round.id, base) }
                )
            ];
        }
        case NotificationType.EntryReinstated:
            return [
                notifyCard(
                    votingLogs,
                    Accent.Emerald,
                    [
                        "## Entry Reinstated",
                        `**${plain(notification.entry.title, 120)}** returned to the ballot in ${roundLink(notification.round, base)}.`,
                        `-# By ${person(notification.actor, isMember)}`,
                        preview(notification.entry.mediaUrl, notification.entry.title)
                    ],
                    { label: "Manage Round", url: roundStudioUrl(notification.round.id, base) }
                )
            ];
        case NotificationType.ShotCreated:
        case NotificationType.ShotUpdated:
        case NotificationType.ShotDeleted:
        case NotificationType.ShotClaimed:
        case NotificationType.ShotReleased:
        case NotificationType.ShotExpired:
        case NotificationType.SubmissionCreated:
        case NotificationType.SubmissionReviewed:
            return [renderTaskNotification(taskLogs, notification, base, isMember)];
        case NotificationType.PipelineUpdated: {
            const telemetryPost = notifyCard(
                systemLogs,
                Accent.Cyan,
                [
                    "## Pipeline Updated",
                    `[Step ${plain(notification.stepId)} - ${plain(notification.stepTitle)}](${base}/roadmap)`,
                    `-# ${plain(notification.phaseTitle)} (${notification.progressPercent}%) | By ${person(notification.actor, isMember)}`
                ],
                { label: "View Roadmap", url: `${base}/roadmap` }
            );
            if (notification.isPhaseTransition) {
                return [
                    announcementCard(
                        Accent.Emerald,
                        [
                            `# Phase ${notification.phaseNumber} Unlocked: ${plain(notification.phaseTitle)}`,
                            `Entering **Step ${plain(notification.stepId)}: ${plain(notification.stepTitle)}** (${notification.progressPercent}% complete).`,
                            `-# Updated by ${person(notification.actor, isMember)}`
                        ],
                        { label: "View Roadmap", url: `${base}/roadmap` }
                    ),
                    telemetryPost
                ];
            }
            return [telemetryPost];
        }
        case NotificationType.MediaFlaggedAi: {
            const kindLabel = notification.mediaKind === "entry" ? "Round Entry" : "Task Deliverable";
            const flagLines = notification.flags.map((flag) => `- ${plain(flag, 120)}`).join("\n");
            return [
                notifyCard(
                    securityAlerts,
                    Accent.Amber,
                    [
                        "## AI Signatures Detected",
                        `${kindLabel}: **${plain(notification.title, 80)}** by ${person(notification.author, isMember)}`,
                        flagLines,
                        notification.snippet === null ? null : quote(notification.snippet, 300)
                    ],
                    {
                        label: notification.mediaKind === "entry" ? "Open Studio Rounds" : "Open Reviews",
                        url: notification.mediaKind === "entry" ? `${base}/studio/rounds` : `${base}/studio/reviews`
                    }
                )
            ];
        }
        case NotificationType.TicketConfigUpdated:
            return [
                notifyCard(systemLogs, Accent.Cyan, ["## Ticket Desk Updated", `Updated by ${person(notification.actor, isMember)}`], {
                    label: "Open Tickets",
                    url: `${base}/studio/tickets`
                })
            ];
        case NotificationType.TicketActivity: {
            const targetDesc = notification.target !== null ? ` for ${person(notification.target, isMember)}` : "";
            const stageDesc = notification.stage !== null ? ` · Stage: ${humanize(notification.stage)}` : "";
            return [
                notifyCard(
                    ChannelPurpose.ModerationLogs,
                    Accent.Cyan,
                    [
                        `## Desk Activity: ${humanize(notification.kind)}`,
                        `${person(notification.actor, isMember)}${targetDesc}${stageDesc}`,
                        reasonLine(notification.note)
                    ],
                    { label: "Open Ticket", url: `${base}/studio/tickets/${encodeURIComponent(notification.ticketId)}` }
                )
            ];
        }
        case NotificationType.FeedbackSurveyOpened:
            return [
                notifyCard(
                    systemLogs,
                    Accent.Cyan,
                    ["## Crew Check-In Opened", `Survey \`${notification.surveyId.slice(0, 8)}\` is open for responses.`],
                    { label: "View Feedback", url: `${base}/studio/feedback` }
                )
            ];
        case NotificationType.FeedbackSurveyClosed:
            return [
                notifyCard(
                    systemLogs,
                    Accent.Slate,
                    ["## Crew Check-In Closed", `Survey \`${notification.surveyId.slice(0, 8)}\` closed.`],
                    { label: "View Feedback", url: `${base}/studio/feedback` }
                )
            ];
        case NotificationType.FeedbackOutcomeRecorded:
            return [
                notifyCard(
                    systemLogs,
                    Accent.Emerald,
                    ["## Feedback Outcome Recorded", `Survey \`${notification.surveyId.slice(0, 8)}\` outcome finalized.`],
                    { label: "View Feedback", url: `${base}/studio/feedback` }
                )
            ];
        case NotificationType.DocumentUpdated: {
            const noteText =
                notification.note !== null && notification.note.trim().length > 0 ? `-# Note: ${plain(notification.note, 200)}` : null;
            const docUrl =
                notification.slug === DocumentSlug.Rules
                    ? `${base}/rules`
                    : notification.slug === DocumentSlug.Guidelines
                      ? `${base}/guidelines`
                      : `${base}/studio/content/${notification.slug}`;
            return [
                notifyCard(
                    systemLogs,
                    Accent.Cyan,
                    [
                        `## ${plain(notification.title)} Published`,
                        `Revision #${notification.revision} by ${person(notification.actor, isMember)}`,
                        noteText
                    ],
                    { label: "View Document", url: docUrl }
                )
            ];
        }
        case NotificationType.AnnouncementPublished: {
            const dest = notification.channels && notification.channels.length > 0 ? notification.channels.join(", ") : notification.target;
            return [
                notifyCard(
                    systemLogs,
                    Accent.Cyan,
                    [
                        `## Announcement Published: ${plain(notification.title)}`,
                        `Target: ${plain(dest, 150)}`,
                        `-# Published by ${person(notification.author, isMember)}`
                    ],
                    { label: "Open Platform", url: base }
                )
            ];
        }
    }
}

const htmlEntityMap: Record<string, string> = {
    "&gt;": ">",
    "&lt;": "<",
    "&quot;": '"',
    "&apos;": "'",
    "&#39;": "'",
    "&amp;": "&"
};

export function htmlToDiscordMarkdown(html: string): string {
    return html
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/p>\s*<p>/gi, "\n\n")
        .replace(/<\/?p>/gi, "")
        .replace(/<strong>(.*?)<\/strong>/gi, "**$1**")
        .replace(/<b>(.*?)<\/b>/gi, "**$1**")
        .replace(/<em>(.*?)<\/em>/gi, "*$1*")
        .replace(/<i>(.*?)<\/i>/gi, "*$1*")
        .replace(/<code>(.*?)<\/code>/gi, "`$1`")
        .replace(/<pre><code>([\s\S]*?)<\/code><\/pre>/gi, "```\n$1\n```")
        .replace(/<li>(.*?)<\/li>/gi, "• $1\n\n")
        .replace(/<\/?ul>/gi, "\n")
        .replace(/<\/?ol>/gi, "\n")
        .replace(/<a\s+(?:[^>]*?\s+)?href="([^"]*)"[^>]*>(.*?)<\/a>/gi, "[$2]($1)")
        .replace(/&(?:gt|lt|quot|apos|#39|amp);/gi, (match) => htmlEntityMap[match.toLowerCase()] ?? match)
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

export function renderRulesMessage(notification: NotificationOf<NotificationType.DocumentUpdated>, webAppUrl?: string): V2Message {
    const base = baseUrl(webAppUrl);
    const lines: string[] = [`# ${plain(notification.title)}`, `*Official community standards and pipeline etiquette.*`, ""];

    for (const section of notification.sections) {
        lines.push(`### ${section.title}`);
        lines.push("");
        lines.push(htmlToDiscordMarkdown(section.html));
        lines.push("");
    }

    lines.push(`-# Revision ${notification.revision} - Project Stairway Studio`);

    const docUrl = notification.slug === DocumentSlug.Rules ? `${base}/rules` : `${base}/guidelines`;
    return card(Accent.Cyan, [lines.join("\n").trim()], { link: { label: "Read on Platform", url: docUrl } });
}
