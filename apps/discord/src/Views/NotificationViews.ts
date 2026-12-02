import {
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
    type PlatformNotification
} from "@platform/contracts";
import type { MediaGalleryBuilder } from "discord.js";
import { ChannelPurpose } from "../State/SettingsStore.js";
import { Accent, capitalize, image, message, panel, person, plain, pluralize, quote, when, type V2Message } from "../Discord/Ui.js";

export interface RenderedNotification {
    readonly purpose: ChannelPurpose;
    readonly message: V2Message;
}

export interface NotificationContext {
    readonly threadFor: (shotId: string) => string | undefined;
    readonly isMember?: (discordId: string) => boolean;
    readonly webAppUrl?: string;
}

function taskLink(code: string, webAppUrl?: string): string {
    const base = webAppUrl ?? "https://dev-app.projectstairway.net";
    return `[${plain(code)}](${base}/grabbox/${encodeURIComponent(code)})`;
}

type Line = string | MediaGalleryBuilder | null;

// consecutive text lines share one text display; media galleries sit between them
function post(purpose: ChannelPurpose, accent: Accent | null, ...lines: readonly Line[]): RenderedNotification {
    const blocks: (string | MediaGalleryBuilder)[] = [];
    for (const line of lines) {
        const previous = blocks.at(-1);
        if (line === null) {
            continue;
        }
        if (typeof line === "string" && typeof previous === "string") {
            blocks[blocks.length - 1] = `${previous}
${line}`;
        } else {
            blocks.push(line);
        }
    }
    return { purpose, message: message(panel(accent, ...blocks)) };
}

function preview(url: string | null | undefined, title: string): MediaGalleryBuilder | null {
    return url === null || url === undefined || !/\.(png|jpe?g|gif|webp|mp4|webm|mov)$/iu.test(url) ? null : image(url, title);
}

function reason(value: string | null): string | null {
    return value === null || value.trim().length === 0 ? null : `-# Reason: ${plain(value, 300)}`;
}

function describeBallot(notification: NotificationOf<NotificationType.BallotSubmitted>, context: NotificationContext): string {
    const action = notification.isChange ? "updated their ballot." : "cast a ballot.";
    return `${person(notification.voter, context.isMember)} ${action}`;
}

function describeRaid(notification: NotificationOf<NotificationType.RaidAlert>): string {
    const reasons: string[] = [];
    if (notification.flags.includes(RaidFlag.AnomalousVelocityBurst)) {
        reasons.push(`votes are coming in ${notification.velocityZScore.toFixed(1)}σ above the past hour`);
    }
    if (notification.flags.includes(RaidFlag.UnnaturalRank1HyperSkew) || notification.flags.includes(RaidFlag.CollapsedRankEntropy)) {
        reasons.push("nearly every ballot ranks it first");
    }
    const because = reasons.length === 0 ? "Its voting pattern looks unusual." : `Flagged because ${reasons.join(" and ")}.`;
    return notification.quarantined ? `${because} It is off the ballot until someone reinstates it.` : because;
}

function describeSchedule(opensAt: string | null, closesAt: string | null): string {
    const parts = [opensAt === null ? null : `opens ${when(opensAt)}`, closesAt === null ? null : `closes ${when(closesAt)}`].filter(
        (part): part is string => part !== null
    );
    return parts.length === 0 ? "not scheduled yet" : parts.join(", ");
}

const statusVerbs: Readonly<Record<RoundStatus, string>> = {
    [RoundStatus.Draft]: "moved to draft",
    [RoundStatus.Open]: "is open for submissions",
    [RoundStatus.Voting]: "is open for voting",
    [RoundStatus.Finalized]: "was finalized"
};

const entryStatusHeadlines: Readonly<Record<EntryStatus, { title: string; accent: Accent | null }>> = {
    [EntryStatus.Approved]: { title: "Entry approved", accent: Accent.Success },
    [EntryStatus.Rejected]: { title: "Entry rejected", accent: Accent.Danger },
    [EntryStatus.Flagged]: { title: "Entry flagged", accent: Accent.Warning },
    [EntryStatus.PendingReview]: { title: "Entry sent back to review", accent: null }
};

export function describeWinner(notification: NotificationOf<NotificationType.RoundFinalized>): string {
    const winner = notification.winner;
    if (winner === null) {
        return "Voting ended without an eligible entry.";
    }
    if (notification.round.pollType === PollType.Binary) {
        return `**${plain(winner.title, 120)}** wins with ${winner.voteSharePercentage.toFixed(1)}% of the vote.`;
    }
    return `**${plain(winner.title, 120)}** wins with ${(winner.regularizedTotalScore ?? winner.rawScore).toFixed(1)} points.`;
}

export function renderNotification(notification: PlatformNotification, context: NotificationContext): RenderedNotification[] {
    const userLogs = ChannelPurpose.UserLogs;
    const votingLogs = ChannelPurpose.VotingLogs;
    const securityAlerts = ChannelPurpose.SecurityAlerts;
    const taskLogs = ChannelPurpose.TaskLogs;
    const systemLogs = ChannelPurpose.SystemLogs;
    const isMember = context.isMember;
    switch (notification.type) {
        case NotificationType.BallotSubmitted:
            return [post(votingLogs, null, `**Vote in ${plain(notification.round.title)}**`, describeBallot(notification, context))];
        case NotificationType.BallotBlocked:
            return [
                post(
                    votingLogs,
                    Accent.Danger,
                    `**Blocked vote in ${plain(notification.round.title)}**`,
                    `${person(notification.voter, isMember)} is banned from voting.`,
                    reason(notification.reason)
                )
            ];
        case NotificationType.UserBlacklisted:
            return [
                post(
                    userLogs,
                    Accent.Danger,
                    "**Banned from voting**",
                    `${person(notification.user, isMember)}, by ${person(notification.actor, isMember)}`,
                    reason(notification.reason)
                )
            ];
        case NotificationType.UserReinstated:
            return [
                post(
                    userLogs,
                    Accent.Success,
                    "**Voting ban lifted**",
                    `${person(notification.user, isMember)}, by ${person(notification.actor, isMember)}`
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
                    post(
                        userLogs,
                        Accent.Warning,
                        "**User Demoted**",
                        `${userText} was demoted from **${roleLabel(prev)}** to **${role}**, by ${actorText}`
                    )
                ];
            }

            if (prev !== undefined && rankOfRole(notification.role) > rankOfRole(prev)) {
                return [
                    post(
                        userLogs,
                        Accent.Success,
                        "**User Promoted**",
                        `${userText} was promoted from **${roleLabel(prev)}** to **${role}**${specialties}, by ${actorText}`
                    )
                ];
            }

            return [post(userLogs, Accent.Info, "**User Role Updated**", `${userText} is now **${role}**${specialties}, by ${actorText}`)];
        }
        case NotificationType.ContributorPromoted:
            return [post(userLogs, Accent.Success, `${person(notification.user, isMember)} is now a senior contributor.`)];
        case NotificationType.RaidAlert:
            return [
                post(
                    securityAlerts,
                    notification.quarantined ? Accent.Danger : Accent.Warning,
                    `**${notification.quarantined ? "Quarantined" : "Unusual voting on"} ${plain(notification.entry.title)}**`,
                    `In ${plain(notification.round.title)}. ${describeRaid(notification)}`
                )
            ];
        case NotificationType.RoundCreated:
            return [
                post(
                    votingLogs,
                    Accent.Info,
                    `**New round: ${plain(notification.round.title)}**`,
                    `${notification.round.pollType === PollType.Binary ? "Binary" : "Ranked choice"}, ${describeSchedule(notification.opensAt, notification.closesAt)}`,
                    `-# Created by ${person(notification.actor, isMember)}`
                )
            ];
        case NotificationType.RoundUpdated:
            return [
                post(
                    votingLogs,
                    Accent.Info,
                    `**Round updated: ${plain(notification.round.title)}**`,
                    `${notification.round.pollType === PollType.Binary ? "Binary" : "Ranked choice"}, ${describeSchedule(notification.opensAt, notification.closesAt)}`,
                    `-# Updated by ${person(notification.actor, isMember)}`
                )
            ];
        case NotificationType.RoundDeleted:
            return [
                post(
                    votingLogs,
                    Accent.Warning,
                    `**Round deleted: ${plain(notification.round.title)}**`,
                    `-# Deleted by ${person(notification.actor, isMember)}`
                )
            ];
        case NotificationType.RoundStatusChanged: {
            const posts: RenderedNotification[] = [
                post(
                    votingLogs,
                    notification.to === RoundStatus.Voting || notification.to === RoundStatus.Open ? Accent.Success : null,
                    `**${plain(notification.round.title)} ${statusVerbs[notification.to]}**`,
                    `-# By ${person(notification.actor, isMember)}`
                )
            ];
            if (notification.to === RoundStatus.Voting) {
                posts.push(
                    post(
                        ChannelPurpose.Announcements,
                        Accent.Success,
                        `## Voting is now open for ${plain(notification.round.title)}!`,
                        `Cast your vote on the platform: ${notification.round.pollType === PollType.Binary ? "Binary vote" : "Ranked choice vote"}.`,
                        `-# Opened by ${person(notification.actor, isMember)}`
                    )
                );
            } else if (notification.to === RoundStatus.Open) {
                posts.push(
                    post(
                        ChannelPurpose.Announcements,
                        Accent.Success,
                        `## Submissions are now open for ${plain(notification.round.title)}!`,
                        `Submit your entries on the platform before voting begins.`,
                        `-# Opened by ${person(notification.actor, isMember)}`
                    )
                );
            }
            return posts;
        }
        case NotificationType.RoundFinalized:
            return [
                post(
                    ChannelPurpose.Announcements,
                    Accent.Info,
                    `## ${plain(notification.round.title)}`,
                    describeWinner(notification),
                    `-# ${notification.totalBallots.toLocaleString("en-US")} ${notification.totalBallots === 1 ? "ballot" : "ballots"} counted`,
                    preview(notification.winner?.mediaUrl, notification.winner?.title ?? notification.round.title)
                )
            ];
        case NotificationType.EntrySubmitted:
            return [
                post(
                    votingLogs,
                    null,
                    `**New entry in ${plain(notification.round.title)}**`,
                    `${plain(notification.entry.title)} by ${person(notification.author, isMember)}`,
                    notification.status === EntryStatus.PendingReview ? "-# Waiting for review" : "-# Approved automatically",
                    preview(notification.entry.mediaUrl, notification.entry.title)
                )
            ];
        case NotificationType.EntryUpdated:
            return [
                post(
                    votingLogs,
                    Accent.Info,
                    `**Entry updated in ${plain(notification.round.title)}**`,
                    plain(notification.entry.title),
                    `-# Updated by ${person(notification.actor, isMember)}`,
                    preview(notification.entry.mediaUrl, notification.entry.title)
                )
            ];
        case NotificationType.EntryDeleted:
            return [
                post(
                    votingLogs,
                    Accent.Warning,
                    `**Entry deleted in ${plain(notification.round.title)}**`,
                    plain(notification.entry.title),
                    `-# Deleted by ${person(notification.actor, isMember)}`
                )
            ];
        case NotificationType.EntryStatusChanged: {
            const headline = entryStatusHeadlines[notification.status];
            return [
                post(
                    votingLogs,
                    headline.accent,
                    `**${headline.title}**`,
                    `${plain(notification.entry.title)} in ${plain(notification.round.title)}`,
                    `-# By ${person(notification.actor, isMember)}`,
                    preview(notification.entry.mediaUrl, notification.entry.title)
                )
            ];
        }
        case NotificationType.EntryReinstated:
            return [
                post(
                    votingLogs,
                    Accent.Success,
                    "**Entry reinstated**",
                    `${plain(notification.entry.title)} is back on the ballot in ${plain(notification.round.title)}.`,
                    `-# By ${person(notification.actor, isMember)}`,
                    preview(notification.entry.mediaUrl, notification.entry.title)
                )
            ];
        case NotificationType.ShotCreated: {
            const link = taskLink(notification.shot.code, context.webAppUrl);
            return [
                post(
                    taskLogs,
                    Accent.Info,
                    `**Task created: ${link} - ${plain(notification.shot.title)}**`,
                    `Difficulty: ${capitalize(notification.shot.difficulty)} | Scene: ${notification.shot.sceneNumber}`
                )
            ];
        }
        case NotificationType.ShotUpdated: {
            const link = taskLink(notification.shot.code, context.webAppUrl);
            return [
                post(
                    taskLogs,
                    Accent.Info,
                    `**Task updated: ${link} - ${plain(notification.shot.title)}**`,
                    `Difficulty: ${capitalize(notification.shot.difficulty)} | Scene: ${notification.shot.sceneNumber}`
                )
            ];
        }
        case NotificationType.ShotDeleted: {
            return [
                post(
                    taskLogs,
                    Accent.Warning,
                    `**Task deleted: ${plain(notification.shot.code)} - ${plain(notification.shot.title)}**`,
                    `Scene: ${notification.shot.sceneNumber}`
                )
            ];
        }
        case NotificationType.ShotClaimed: {
            const link = taskLink(notification.shot.code, context.webAppUrl);
            return [
                post(
                    taskLogs,
                    Accent.Info,
                    `**Task claimed: ${link} - ${plain(notification.shot.title)}**`,
                    `Claimed by ${person(notification.claimant, isMember)}.`,
                    `Due: ${when(notification.deadlineAt, "f")} (${when(notification.deadlineAt)}).`
                )
            ];
        }
        case NotificationType.ShotReleased: {
            const link = taskLink(notification.shot.code, context.webAppUrl);
            const reasonLine = notification.reason ? `\n> ${plain(notification.reason)}` : "";
            return [
                post(
                    taskLogs,
                    Accent.Warning,
                    `**Task released: ${link} - ${plain(notification.shot.title)}**`,
                    `Released by ${person(notification.actor, isMember)}. The task is open again.${reasonLine}`
                )
            ];
        }
        case NotificationType.ShotExpired: {
            const link = taskLink(notification.shot.code, context.webAppUrl);
            const who = notification.claimant ? ` Claim by ${person(notification.claimant, isMember)} expired.` : " Claim expired.";
            return [
                post(
                    taskLogs,
                    Accent.Danger,
                    `**Task claim expired: ${link} - ${plain(notification.shot.title)}**`,
                    `${who} The task is open again.`
                )
            ];
        }
        case NotificationType.SubmissionCreated: {
            const link = taskLink(notification.shot.code, context.webAppUrl);
            const notesLine = notification.notes ? `\n> ${plain(notification.notes)}` : "";
            return [
                post(
                    taskLogs,
                    Accent.Info,
                    `**Deliverable submitted: ${link} - ${plain(notification.shot.title)} (v${notification.version})**`,
                    `Submitted by ${person(notification.contributor, isMember)} for supervisor review.${notesLine}`
                )
            ];
        }
        case NotificationType.SubmissionReviewed: {
            const link = taskLink(notification.shot.code, context.webAppUrl);
            const approved = notification.decision === ReviewDecision.Approved;
            const accent = approved ? Accent.Success : Accent.Warning;
            const title = approved ? "Deliverable approved" : "Changes requested";
            const notesLine = notification.notes ? `\n> ${plain(notification.notes)}` : "";
            return [
                post(
                    taskLogs,
                    accent,
                    `**${title}: ${link} - ${plain(notification.shot.title)} (v${notification.version})**`,
                    `Reviewed by ${person(notification.reviewer, isMember)}. Contributor: ${person(notification.contributor, isMember)}.${notesLine}`
                )
            ];
        }
        case NotificationType.PipelineUpdated: {
            const telemetryPost = post(
                systemLogs,
                Accent.Info,
                `**Pipeline update: Step ${plain(notification.stepId)} - ${plain(notification.stepTitle)}**`,
                `In **${plain(notification.phaseTitle)}** (${notification.progressPercent}% completed).`,
                `-# Updated by ${person(notification.actor, isMember)}`
            );
            if (notification.isPhaseTransition) {
                return [
                    post(
                        ChannelPurpose.Announcements,
                        Accent.Success,
                        `## Phase ${notification.phaseNumber} Unlocked: ${plain(notification.phaseTitle)}`,
                        `Now entering **Step ${plain(notification.stepId)}: ${plain(notification.stepTitle)}** (${notification.progressPercent}% overall completed).`,
                        `-# Updated by ${person(notification.actor, isMember)}`
                    ),
                    telemetryPost
                ];
            }
            return [telemetryPost];
        }
        case NotificationType.MediaFlaggedAi: {
            const kindLabel = notification.mediaKind === "entry" ? "Round Entry" : "Task Deliverable";
            const flagLines = notification.flags.map((flag) => `• ${plain(flag, 120)}`).join("\n");
            return [
                post(
                    securityAlerts,
                    Accent.Warning,
                    `**AI signatures detected:** ${kindLabel} "${plain(notification.title, 80)}"`,
                    `Uploaded by ${person(notification.author, isMember)}`,
                    flagLines,
                    notification.snippet === null ? null : quote(notification.snippet, 300)
                )
            ];
        }
        case NotificationType.TicketConfigUpdated:
            return [post(systemLogs, Accent.Info, "**Desk Configuration Updated**", `Updated by ${person(notification.actor, isMember)}`)];
        case NotificationType.TicketActivity: {
            const targetDesc = notification.target !== null ? ` for ${person(notification.target, isMember)}` : "";
            const stageDesc = notification.stage !== null ? ` (Stage: ${notification.stage})` : "";
            return [
                post(
                    ChannelPurpose.ModerationLogs,
                    Accent.Info,
                    `**Desk Activity: ${notification.kind}**`,
                    `${person(notification.actor, isMember)}${targetDesc}${stageDesc}`,
                    reason(notification.note)
                )
            ];
        }
        case NotificationType.FeedbackSurveyOpened:
            return [
                post(
                    systemLogs,
                    Accent.Info,
                    "**Feedback Survey Opened**",
                    `Survey \`${notification.surveyId.slice(0, 8)}\` is now open for responses.`
                )
            ];
        case NotificationType.FeedbackSurveyClosed:
            return [
                post(
                    systemLogs,
                    Accent.Info,
                    "**Feedback Survey Closed**",
                    `Survey \`${notification.surveyId.slice(0, 8)}\` is now closed.`
                )
            ];
        case NotificationType.FeedbackOutcomeRecorded:
            return [
                post(
                    systemLogs,
                    Accent.Success,
                    "**Feedback Outcome Recorded**",
                    `Survey \`${notification.surveyId.slice(0, 8)}\` outcome has been finalized.`
                )
            ];
        case NotificationType.DocumentUpdated: {
            const noteText =
                notification.note !== null && notification.note.trim().length > 0 ? `\n-# Note: ${plain(notification.note, 200)}` : "";
            return [
                post(
                    systemLogs,
                    Accent.Info,
                    `**${plain(notification.title)} Published (Rev #${notification.revision})**`,
                    `Published by ${person(notification.actor, isMember)}${noteText}`
                )
            ];
        }
        case NotificationType.AnnouncementPublished: {
            const dest = notification.channels && notification.channels.length > 0 ? notification.channels.join(", ") : notification.target;
            return [
                post(
                    systemLogs,
                    Accent.Info,
                    `**Announcement published: ${plain(notification.title)}**`,
                    `Target: ${dest}`,
                    `-# Published by ${person(notification.author, isMember)}`
                )
            ];
        }
        case NotificationType.WorkspaceUploadRequested: {
            const sizeMb = (notification.totalBytes / (1024 * 1024)).toFixed(1);
            const shotPart = notification.shot ? ` for ${taskLink(notification.shot.code, context.webAppUrl)}` : "";
            const filesPreview = notification.previewPaths.map((p) => `\`${plain(p, 90)}\``).join(", ");
            return [
                post(
                    taskLogs,
                    Accent.Warning,
                    `**Workspace Upload Approval Needed (${sizeMb} MB)**`,
                    `${person(notification.requester, isMember)} requested permission to upload **${pluralize(notification.fileCount, "file")}** to **${plain(notification.departmentName)}**${shotPart}.`,
                    filesPreview.length > 0 ? `Files: ${filesPreview}` : null,
                    notification.note ? quote(notification.note, 200) : null
                )
            ];
        }
        case NotificationType.WorkspaceUploadDecided: {
            const approved = notification.decision === "approved";
            const sizeMb = (notification.totalBytes / (1024 * 1024)).toFixed(1);
            return [
                post(
                    taskLogs,
                    approved ? Accent.Success : Accent.Danger,
                    `**Workspace Upload ${approved ? "Approved" : "Denied"} (${sizeMb} MB)**`,
                    `${person(notification.requester, isMember)} upload request in \`${notification.departmentSlug}\` was **${notification.decision}** by ${person(notification.reviewer, isMember)}.`,
                    notification.note ? quote(notification.note, 200) : null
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
    return (
        html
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
            // single pass decoding prevents double-unescaping
            .replace(/&(?:gt|lt|quot|apos|#39|amp);/gi, (match) => htmlEntityMap[match.toLowerCase()] ?? match)
            .replace(/\n{3,}/g, "\n\n")
            .trim()
    );
}

export function renderRulesMessage(notification: NotificationOf<NotificationType.DocumentUpdated>): V2Message {
    const lines: string[] = [`# ${plain(notification.title)}`, `*Official community standards and pipeline etiquette.*`, ""];

    for (const section of notification.sections) {
        lines.push(`### ${section.title}`);
        lines.push("");
        lines.push(htmlToDiscordMarkdown(section.html));
        lines.push("");
    }

    lines.push(`-# Revision ${notification.revision} - Project Stairway Studio`);

    return message(panel(null, lines.join("\n").trim()));
}
