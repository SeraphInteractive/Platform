import {
    DifficultyTier,
    NotificationType,
    ReviewDecision,
    type NotificationOf,
    type ShotDetailDto,
    type ShotReference
} from "@platform/contracts";
import { ButtonStyle } from "discord.js";
import {
    Accent,
    actionButton,
    capitalize,
    card,
    linkButton,
    notice,
    person,
    plain,
    richMarkdown,
    richQuote,
    when,
    type V2Message
} from "../Discord/Ui.js";

const defaultWebAppUrl = "https://dev-app.projectstairway.net";

function taskUrl(code: string, webAppUrl?: string): string {
    const base = (webAppUrl ?? defaultWebAppUrl).replace(/\/+$/u, "");
    return `${base}/grabbox/${encodeURIComponent(code)}`;
}

function taskLink(shot: Pick<ShotReference, "code" | "title">, webAppUrl?: string): string {
    return `[${plain(shot.code, 50)}](${taskUrl(shot.code, webAppUrl)}) - **${plain(shot.title, 140)}**`;
}

export const claimButtonPrefix = "claim-task";
export const reviewButtonPrefix = "review";
export const deliverablesButtonPrefix = "deliverables";

const tierDays: Readonly<Record<DifficultyTier, number>> = {
    [DifficultyTier.Easy]: 5,
    [DifficultyTier.Medium]: 7,
    [DifficultyTier.Hard]: 10,
    [DifficultyTier.Complex]: 14
};

export function threadStarter(shot: ShotReference, description: string | null, webAppUrl?: string, showClaimButton = true): V2Message {
    const scope = shot.sceneNumber === null ? "Entity Task" : `Scene ${shot.sceneNumber}`;
    const details = `${capitalize(shot.difficulty)} · ${scope} · ${tierDays[shot.difficulty]} days once claimed`;
    return card(
        Accent.Cyan,
        [
            `## [${plain(shot.code, 50)}](${taskUrl(shot.code, webAppUrl)}) - ${plain(shot.title, 160)}`,
            `-# ${details}`,
            description === null ? null : richMarkdown(description, 1500),
            showClaimButton ? "-# Click Claim Task or use /take-task to claim." : null
        ],
        {
            actions: showClaimButton ? [actionButton(`${claimButtonPrefix}:${shot.id}`, "Claim Task", ButtonStyle.Primary)] : [],
            link: { label: "Open Task", url: taskUrl(shot.code, webAppUrl) }
        }
    );
}

export function threadUpdate(
    notification: NotificationOf<
        | NotificationType.ShotClaimed
        | NotificationType.ShotReleased
        | NotificationType.ShotExpired
        | NotificationType.SubmissionCreated
        | NotificationType.SubmissionReviewed
    >,
    webAppUrl?: string
): V2Message {
    const url = taskUrl(notification.shot.code, webAppUrl);
    switch (notification.type) {
        case NotificationType.ShotClaimed:
            return card(
                Accent.Cyan,
                [
                    "## Task Claimed",
                    taskLink(notification.shot, webAppUrl),
                    `Claimed by ${person(notification.claimant)} · Due ${when(notification.deadlineAt, "f")} (${when(notification.deadlineAt)}).`
                ],
                { link: { label: "Open Task", url } }
            );
        case NotificationType.ShotReleased:
            return card(
                Accent.Amber,
                [
                    "## Task Released",
                    taskLink(notification.shot, webAppUrl),
                    `Released by ${person(notification.actor)}. Task is open again.`,
                    notification.reason === null ? null : richQuote(notification.reason, 500)
                ],
                { link: { label: "Open Task", url } }
            );
        case NotificationType.ShotExpired:
            return card(
                Accent.Crimson,
                [
                    "## Claim Expired",
                    taskLink(notification.shot, webAppUrl),
                    notification.claimant === null
                        ? "The claim expired. The task is open again."
                        : `The claim by ${person(notification.claimant)} expired. The task is open again.`
                ],
                { link: { label: "Open Task", url } }
            );
        case NotificationType.SubmissionCreated:
            return card(
                Accent.Cyan,
                [
                    `## Deliverable Submitted (v${notification.version})`,
                    taskLink(notification.shot, webAppUrl),
                    `${person(notification.contributor)} submitted version ${notification.version} for review.`,
                    notification.notes === null ? null : richQuote(notification.notes, 800)
                ],
                { link: { label: "Open Task", url } }
            );
        case NotificationType.SubmissionReviewed: {
            const approved = notification.decision === ReviewDecision.Approved;
            const headline = approved
                ? `Version ${notification.version} approved by ${person(notification.reviewer)}.`
                : `${person(notification.reviewer)} asked for changes to version ${notification.version}.`;
            const next = approved ? null : "-# Upload a new version from the Grab-Box task page or Blender Sync when ready.";
            return card(
                approved ? Accent.Emerald : Accent.Amber,
                [
                    `## ${approved ? "Deliverable Approved" : "Revisions Requested"} (v${notification.version})`,
                    taskLink(notification.shot, webAppUrl),
                    headline,
                    notification.notes === null ? null : richQuote(notification.notes, 1000),
                    next
                ],
                { link: { label: "Open Task", url } }
            );
        }
    }
}

export function reviewCard(
    notification: NotificationOf<NotificationType.SubmissionCreated>,
    threadId: string | undefined,
    webAppUrl?: string
): V2Message {
    const url = taskUrl(notification.shot.code, webAppUrl);
    return card(
        Accent.Cyan,
        [
            `## Deliverable Review (v${notification.version})`,
            taskLink(notification.shot, webAppUrl),
            `Submitted by ${person(notification.contributor)}${threadId === undefined ? "" : ` in <#${threadId}>`}`,
            notification.notes === null ? null : richQuote(notification.notes, 800)
        ],
        {
            actions: [
                actionButton(
                    `${reviewButtonPrefix}:${notification.submissionId}:${ReviewDecision.Approved}`,
                    "Approve",
                    ButtonStyle.Success
                ),
                actionButton(
                    `${reviewButtonPrefix}:${notification.submissionId}:${ReviewDecision.RevisionRequested}`,
                    "Request changes",
                    ButtonStyle.Secondary
                ),
                actionButton(
                    `${deliverablesButtonPrefix}:${notification.shot.id}:${notification.submissionId}`,
                    "Get files",
                    ButtonStyle.Secondary
                )
            ],
            link: { label: "Open Task", url }
        }
    );
}

export function reviewOutcome(decision: ReviewDecision, reviewerId: string): string {
    return `-# ${decision === ReviewDecision.Approved ? "Approved" : "Changes requested"} by <@${reviewerId}> ${when(new Date().toISOString())}`;
}

export function deliverableLinks(shot: ShotDetailDto, submissionId: string, webAppUrl?: string): V2Message {
    const submission = shot.submissions.find((item) => item.id === submissionId);
    if (submission === undefined || (submission.videoUrl === null && submission.blendUrl === null)) {
        return notice("Those files aren't available to you.", Accent.Amber);
    }
    const links = [];
    if (submission.videoUrl !== null) {
        links.push(linkButton("Video", submission.videoUrl));
    }
    if (submission.blendUrl !== null) {
        links.push(linkButton("Blend file", submission.blendUrl));
    }
    return card(
        Accent.Cyan,
        [
            `## Deliverables (v${submission.version})`,
            `[${plain(shot.shotCode, 50)}](${taskUrl(shot.shotCode, webAppUrl)}) - **${plain(shot.title, 120)}**`,
            "-# Download links expire in an hour."
        ],
        {
            ephemeral: true,
            actions: links
        }
    );
}
