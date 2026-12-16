import {
    DifficultyTier,
    DocumentSlug,
    EntryStatus,
    NotificationType,
    platformNotificationSchema,
    PollType,
    RaidFlag,
    RaidSeverity,
    ReviewDecision,
    Role,
    RoundStatus,
    Specialty,
    TicketEventKind,
    type PlatformNotification
} from "@platform/contracts";
import { MessageFlags } from "discord.js";
import { describe, expect, it } from "vitest";
import type { V2Message } from "../src/Discord/Ui.js";
import { ChannelPurpose } from "../src/State/SettingsStore.js";
import {
    htmlToDiscordMarkdown,
    renderNotification,
    renderRulesMessage,
    type RenderedNotification
} from "../src/Views/NotificationViews.js";
import { deliverableLinks, reviewCard, threadStarter, threadUpdate } from "../src/Views/TaskViews.js";

const occurredAt = "2026-09-27T01:08:00.000Z";
const round = { id: "5d2d7d9a-2c1f-4d4e-9d7e-0a7b3c1f9e11", title: "Binary Test Round", pollType: PollType.Binary };
const voter = { discordId: "215537065863938049", username: "TestVoterBL" };
const admin = { discordId: "212401207694721024", username: "AdminBL" };
const supervisor = { discordId: "364539598942240768", username: "yancovert" };
const shot = {
    id: "0c6f0a53-7d47-4a36-9d4e-5a1d2e3f4b5c",
    code: "SC01_A1B2",
    title: "Opening pan",
    sceneNumber: 1,
    difficulty: DifficultyTier.Hard
};
const context = { threadFor: (): string | undefined => "1100000000000000001" };

interface ComponentJson {
    readonly type: number;
    readonly content?: string;
    readonly components?: readonly ComponentJson[];
    readonly accent_color?: number;
}

function texts(payload: V2Message): string[] {
    const collected: string[] = [];
    const visit = (component: ComponentJson): void => {
        if (typeof component.content === "string") {
            collected.push(component.content);
        }
        component.components?.forEach(visit);
    };
    for (const component of payload.components) {
        visit(component.toJSON() as ComponentJson);
    }
    return collected;
}

function only(notification: PlatformNotification): { purpose: ChannelPurpose; text: string; payload: V2Message } {
    const rendered = renderNotification(notification, context);
    expect(rendered).toHaveLength(1);
    const [first] = rendered;
    if (first === undefined) {
        throw new Error("nothing rendered");
    }
    return { purpose: first.purpose, text: texts(first.message).join("\n"), payload: first.message };
}

describe("telemetry alerts", () => {
    it("renders a blocked vote with only the facts", () => {
        const { purpose, text } = only({
            type: NotificationType.BallotBlocked,
            occurredAt,
            round,
            voter,
            reason: "Suspected botting script"
        });
        expect(purpose).toBe(ChannelPurpose.VotingLogs);
        expect(text).toContain("## Ballot Blocked");
        expect(text).toContain("<@215537065863938049>");
        expect(text).toContain("[Binary Test Round](https://dev-app.projectstairway.net/voting/");
        expect(text).toContain("-# Reason: Suspected botting script");
    });

    it("renders a rejected entry without calling it a quarantine", () => {
        const { text } = only({
            type: NotificationType.EntryStatusChanged,
            occurredAt,
            round,
            entry: { id: "a0f3d5c7-1b2e-4c3d-8e9f-0a1b2c3d4e5f", title: "Option Beta" },
            status: EntryStatus.Rejected,
            author: null,
            actor: supervisor
        });
        expect(text).toContain("## Entry Rejected");
        expect(text).toContain("**Option Beta** in [Binary Test Round]");
        expect(text).toContain("-# By <@364539598942240768>");
    });

    it("renders a ballot as a single sentence with mention when in server", () => {
        const { text } = only({
            type: NotificationType.BallotSubmitted,
            occurredAt,
            round,
            voter,
            isChange: false
        });
        expect(text).toContain("## Ballot Cast");
        expect(text).toContain("<@215537065863938049> voted in [Binary Test Round]");
    });

    it("renders a ballot with plain name when voter is not in server", () => {
        const rendered = renderNotification(
            {
                type: NotificationType.BallotSubmitted,
                occurredAt,
                round,
                voter,
                isChange: false
            },
            { ...context, isMember: () => false }
        );
        expect(rendered).toHaveLength(1);
        const first = rendered[0];
        if (first === undefined) {
            throw new Error("nothing rendered");
        }
        const renderedText = texts(first.message).join("\n");
        expect(renderedText).toContain("## Ballot Cast");
        expect(renderedText).toContain("TestVoterBL voted in [Binary Test Round]");
    });

    it("renders changed votes without revealing individual picks", () => {
        const { text } = only({
            type: NotificationType.BallotSubmitted,
            occurredAt,
            round: { ...round, pollType: PollType.RankedChoice },
            voter,
            isChange: true
        });
        expect(text).toContain("## Ballot Updated");
        expect(text).toContain("<@215537065863938049> updated their vote in [Binary Test Round]");
        expect(text).not.toMatch(/rank|pick|option|entry/iu);
    });

    it("renders a ban with actor and reason", () => {
        const { text } = only({
            type: NotificationType.UserBlacklisted,
            occurredAt,
            user: voter,
            actor: admin,
            reason: "Suspected botting script"
        });
        expect(text).toContain("## Voting Ban Issued");
        expect(text).toContain("<@215537065863938049> banned by <@212401207694721024>");
        expect(text).toContain("-# Reason: Suspected botting script");
    });

    it("renders user role updates, promotions, and demotions", () => {
        const update = only({
            type: NotificationType.UserRoleChanged,
            occurredAt,
            user: voter,
            role: Role.Contributor,
            specialties: [Specialty.Animator, Specialty.Rigger],
            actor: admin
        });
        expect(update.text).toContain("## Role Updated");
        expect(update.text).toContain("<@215537065863938049>: **Contributor** (Animator, Rigger)");
        expect(update.text).toContain("-# By <@212401207694721024>");

        const demotion = only({
            type: NotificationType.UserRoleChanged,
            occurredAt,
            user: voter,
            role: Role.Voter,
            previousRole: Role.Contributor,
            specialties: [],
            actor: admin
        });
        expect(demotion.text).toContain("## Role Demoted");
        expect(demotion.text).toContain("<@215537065863938049>: **Contributor** -> **Voter**");
        expect(demotion.text).toContain("-# By <@212401207694721024>");

        const promotion = only({
            type: NotificationType.UserRoleChanged,
            occurredAt,
            user: voter,
            role: Role.Contributor,
            previousRole: Role.Voter,
            specialties: [Specialty.Animator],
            actor: admin
        });
        expect(promotion.text).toContain("## Role Promoted");
        expect(promotion.text).toContain("<@215537065863938049>: **Voter** -> **Contributor** (Animator)");
        expect(promotion.text).toContain("-# By <@212401207694721024>");
    });

    it("omits empty reasons instead of printing placeholders", () => {
        const { text } = only({ type: NotificationType.BallotBlocked, occurredAt, round, voter, reason: null });
        expect(text).not.toMatch(/reason|no reason|n\/a/iu);
    });

    it("explains raid alerts in plain language", () => {
        const { text } = only({
            type: NotificationType.RaidAlert,
            occurredAt,
            round,
            entry: { id: "a0f3d5c7-1b2e-4c3d-8e9f-0a1b2c3d4e5f", title: "Option Beta" },
            severity: RaidSeverity.CriticalRaid,
            flags: [RaidFlag.AnomalousVelocityBurst],
            velocityZScore: 4.24,
            quarantined: true
        });
        expect(text).toContain("## Entry Auto-Quarantined");
        expect(text).toContain("**Option Beta** in [Binary Test Round]");
        expect(text).toContain("Flagged because votes arrived 4.2σ above the past hour. Off the ballot until reinstated by an admin.");
    });

    it("renders AI detection telemetry alerts", () => {
        const { purpose, text } = only({
            type: NotificationType.MediaFlaggedAi,
            occurredAt,
            mediaKind: "entry",
            targetId: "a0f3d5c7-1b2e-4c3d-8e9f-0a1b2c3d4e5f",
            title: "Option Beta",
            author: voter,
            flags: ["Stable Diffusion generation parameters", "Negative prompt parameter"],
            snippet: "A high quality render of a staircase"
        });
        expect(purpose).toBe(ChannelPurpose.SecurityAlerts);
        expect(text).toContain("## AI Signatures Detected");
        expect(text).toContain("Round Entry: **Option Beta** by <@215537065863938049>");
        expect(text).toContain("- Stable Diffusion generation parameters");
        expect(text).toContain("- Negative prompt parameter");
        expect(text).toContain("> A high quality render of a staircase");
    });

    it("never lets user content ping or inject markdown", () => {
        const { text, payload } = only({
            type: NotificationType.EntrySubmitted,
            occurredAt,
            round: { ...round, title: "@everyone **free nitro**" },
            entry: { id: "a0f3d5c7-1b2e-4c3d-8e9f-0a1b2c3d4e5f", title: "<@&123456789012345678> [link](https://evil.test)" },
            status: EntryStatus.PendingReview,
            author: { discordId: null, username: "@here" }
        });
        expect(text).not.toMatch(/@everyone|@here|<@&|(?<!\\)\*\*free|(?<!\\)\[link\]\(/u);
        expect(payload.allowedMentions.parse).toEqual([]);
    });
});

describe("every notification", () => {
    const samples: PlatformNotification[] = [
        { type: NotificationType.BallotSubmitted, occurredAt, round, voter, isChange: false },
        { type: NotificationType.BallotBlocked, occurredAt, round, voter, reason: null },
        { type: NotificationType.UserBlacklisted, occurredAt, user: voter, actor: admin, reason: null },
        { type: NotificationType.UserReinstated, occurredAt, user: voter, actor: admin },
        {
            type: NotificationType.UserRoleChanged,
            occurredAt,
            user: voter,
            role: Role.Contributor,
            specialties: [Specialty.Animator],
            actor: admin
        },
        { type: NotificationType.ContributorPromoted, occurredAt, user: voter, actor: admin, specialties: [Specialty.Animator] },
        {
            type: NotificationType.RaidAlert,
            occurredAt,
            round,
            entry: { id: shot.id, title: "A" },
            severity: RaidSeverity.Suspicious,
            flags: [],
            velocityZScore: 2,
            quarantined: false
        },
        { type: NotificationType.RoundCreated, occurredAt, round, actor: admin, opensAt: null, closesAt: occurredAt },
        { type: NotificationType.RoundUpdated, occurredAt, round, actor: admin, opensAt: null, closesAt: occurredAt },
        { type: NotificationType.RoundDeleted, occurredAt, round, actor: admin },
        { type: NotificationType.RoundStatusChanged, occurredAt, round, from: RoundStatus.Draft, to: RoundStatus.Open, actor: admin },
        { type: NotificationType.RoundStatusChanged, occurredAt, round, from: RoundStatus.Open, to: RoundStatus.UnderReview, actor: admin },
        {
            type: NotificationType.RoundStatusChanged,
            occurredAt,
            round,
            from: RoundStatus.UnderReview,
            to: RoundStatus.Voting,
            actor: admin
        },
        {
            type: NotificationType.RoundVotingRestarted,
            occurredAt,
            round,
            actor: admin,
            reason: "Finalist swapped after voting started"
        },
        {
            type: NotificationType.RoundFinalized,
            occurredAt,
            round,
            totalBallots: 40,
            winner: { entryId: shot.id, title: "Option Alpha", rawScore: 25, voteSharePercentage: 62.5, regularizedTotalScore: null },
            actor: admin
        },
        {
            type: NotificationType.EntrySubmitted,
            occurredAt,
            round,
            entry: { id: shot.id, title: "A" },
            status: EntryStatus.Approved,
            author: voter
        },
        {
            type: NotificationType.EntryUpdated,
            occurredAt,
            round,
            entry: { id: shot.id, title: "A" },
            actor: admin
        },
        {
            type: NotificationType.EntryDeleted,
            occurredAt,
            round,
            entry: { id: shot.id, title: "A" },
            actor: admin
        },
        {
            type: NotificationType.EntryStatusChanged,
            occurredAt,
            round,
            entry: { id: shot.id, title: "A" },
            status: EntryStatus.Flagged,
            author: voter,
            actor: admin
        },
        { type: NotificationType.EntryReinstated, occurredAt, round, entry: { id: shot.id, title: "A" }, actor: admin },
        { type: NotificationType.ShotCreated, occurredAt, shot },
        { type: NotificationType.ShotUpdated, occurredAt, shot },
        { type: NotificationType.ShotDeleted, occurredAt, shot },
        { type: NotificationType.ShotClaimed, occurredAt, shot, claimant: voter, deadlineAt: occurredAt },
        { type: NotificationType.ShotReleased, occurredAt, shot, actor: voter, reason: "Out of time" },
        { type: NotificationType.ShotExpired, occurredAt, shot, claimant: null },
        {
            type: NotificationType.SubmissionCreated,
            occurredAt,
            shot,
            submissionId: shot.id,
            version: 2,
            contributor: voter,
            notes: "Frames 10-20"
        },
        {
            type: NotificationType.SubmissionReviewed,
            occurredAt,
            shot,
            submissionId: shot.id,
            version: 2,
            decision: ReviewDecision.Approved,
            contributor: voter,
            reviewer: supervisor,
            notes: null
        },
        {
            type: NotificationType.PipelineUpdated,
            occurredAt,
            stepId: "1.1",
            stepTitle: "Art Style",
            phaseNumber: 1,
            phaseTitle: "Phase 1: Animatic",
            progressPercent: 18,
            isPhaseTransition: true,
            actor: supervisor
        },
        {
            type: NotificationType.MediaFlaggedAi,
            occurredAt,
            mediaKind: "entry",
            targetId: shot.id,
            title: "Option Alpha",
            author: voter,
            flags: ["Stable Diffusion generation parameters"],
            snippet: "A detailed 3d render"
        },
        {
            type: NotificationType.DocumentUpdated,
            occurredAt,
            slug: DocumentSlug.Guidelines,
            revision: 4,
            title: "Community Guidelines & Invariants",
            sections: [
                {
                    id: "voting-math",
                    title: "Voting Math",
                    html: "<p>3-2-1 Borda count with <code>6 * N</code> invariant.</p>"
                }
            ],
            actor: admin,
            note: "Updated Borda point conservation invariants"
        },
        {
            type: NotificationType.AnnouncementPublished,
            occurredAt,
            title: "Production Update",
            target: "general",
            author: admin,
            channels: ["1100000000000000001"]
        },
        { type: NotificationType.TicketConfigUpdated, occurredAt, actor: admin, removedHubs: [] },
        { type: NotificationType.FeedbackSurveyOpened, occurredAt, surveyId: round.id },
        { type: NotificationType.FeedbackSurveyClosed, occurredAt, surveyId: round.id },
        { type: NotificationType.FeedbackOutcomeRecorded, occurredAt, surveyId: round.id },
        {
            type: NotificationType.TicketActivity,
            occurredAt,
            ticketId: round.id,
            eventId: round.id,
            kind: TicketEventKind.Closed,
            actor: admin,
            stage: null,
            target: null,
            note: null,
            reply: null
        }
    ];

    it("covers every notification type", () => {
        expect(new Set(samples.map((sample) => sample.type))).toEqual(new Set(Object.values(NotificationType)));
    });

    it.each(samples.map((sample) => [sample.type, sample] as const))("%s renders as a components v2 message", (_type, sample) => {
        expect(platformNotificationSchema.safeParse(sample).success).toBe(true);
        for (const rendered of renderNotification(sample, context)) {
            expect(rendered.message.flags & MessageFlags.IsComponentsV2).toBe(MessageFlags.IsComponentsV2);
            expect(rendered.message).not.toHaveProperty("embeds");
            expect(rendered.message).not.toHaveProperty("content");
            for (const line of texts(rendered.message)) {
                expect(line.length).toBeLessThanOrEqual(4000);
                expect(line).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
            }
        }
    });

    it("announces winners publicly", () => {
        const sample = samples.find((s) => s.type === NotificationType.RoundFinalized);
        expect(sample).toBeDefined();
        const [rendered] = renderNotification(sample as PlatformNotification, context);
        expect(rendered?.purpose).toBe(ChannelPurpose.Announcements);
        expect(texts(rendered?.message as V2Message).join("\n")).toContain("Winner: **Option Alpha** (62.5% of votes)");
    });

    it("announces when a round is opened for submissions and voting", () => {
        const votingSample = samples.find((s) => s.type === NotificationType.RoundStatusChanged && s.to === RoundStatus.Voting);
        expect(votingSample).toBeDefined();
        const votingRendered = renderNotification(votingSample as PlatformNotification, context);
        expect(votingRendered).toHaveLength(2);
        const votingAnnouncement = votingRendered.find((r) => r.purpose === ChannelPurpose.Announcements);
        expect(votingAnnouncement).toBeDefined();
        expect(texts((votingAnnouncement as RenderedNotification).message).join("\n")).toContain("# Voting Open: [Binary Test Round]");
        expect((votingAnnouncement as RenderedNotification).message.files?.[0]?.name).toBe("stairway-wordmark.png");

        const openSample = samples.find((s) => s.type === NotificationType.RoundStatusChanged && s.to === RoundStatus.Open);
        expect(openSample).toBeDefined();
        const openRendered = renderNotification(openSample as PlatformNotification, context);
        expect(openRendered).toHaveLength(2);
        const openAnnouncement = openRendered.find((r) => r.purpose === ChannelPurpose.Announcements);
        expect(openAnnouncement).toBeDefined();
        expect(texts((openAnnouncement as RenderedNotification).message).join("\n")).toContain("# Submissions Open: [Binary Test Round]");
        expect((openAnnouncement as RenderedNotification).message.files?.[0]?.name).toBe("stairway-wordmark.png");
    });

    it("announces phase unlocks to announcements and routes step progress to telemetry", () => {
        const rendered = renderNotification(
            {
                type: NotificationType.PipelineUpdated,
                occurredAt,
                stepId: "2.1",
                stepTitle: "3D Modelling",
                phaseNumber: 2,
                phaseTitle: "Phase 2: LookDev",
                progressPercent: 36,
                isPhaseTransition: true,
                actor: supervisor
            },
            context
        );
        expect(rendered).toHaveLength(2);
        const announcement = rendered.find((r) => r.purpose === ChannelPurpose.Announcements);
        const telemetry = rendered.find((r) => r.purpose === ChannelPurpose.SystemLogs);
        expect(announcement).toBeDefined();
        expect(telemetry).toBeDefined();
        expect(texts((announcement as RenderedNotification).message).join("\n")).toContain("# Phase 2 Unlocked: Phase 2: LookDev");
        expect((announcement as RenderedNotification).message.files?.[0]?.name).toBe("stairway-wordmark.png");
        expect(texts((announcement as RenderedNotification).message).join("\n")).toContain("3D Modelling");
        expect(texts((announcement as RenderedNotification).message).join("\n")).toContain("36% complete");
        expect(texts((telemetry as RenderedNotification).message).join("\n")).toContain("Step 2\\.1 - 3D Modelling");
        expect(texts((telemetry as RenderedNotification).message).join("\n")).toContain("Phase 2: LookDev");

        const stepProgress = only({
            type: NotificationType.PipelineUpdated,
            occurredAt,
            stepId: "2.2",
            stepTitle: "Rigging and Deformation",
            phaseNumber: 2,
            phaseTitle: "Phase 2: LookDev",
            progressPercent: 41,
            isPhaseTransition: false,
            actor: supervisor
        });
        expect(stepProgress.purpose).toBe(ChannelPurpose.SystemLogs);
        expect(stepProgress.text).toContain("Rigging and Deformation");
        expect(stepProgress.text).toContain("Phase 2: LookDev");
        expect(stepProgress.text).toContain("41%");
    });

    it("routes task lifecycle and announcement events to telemetry with clickable links", () => {
        const created = only({
            type: NotificationType.ShotCreated,
            occurredAt,
            shot
        });
        expect(created.purpose).toBe(ChannelPurpose.TaskLogs);
        expect(created.text).toContain("[SC01\\_A1B2](https://dev-app.projectstairway.net/grabbox/SC01_A1B2) - **Opening pan**");
        expect(created.text).toContain("Hard · Scene 1");

        const claimed = only({
            type: NotificationType.ShotClaimed,
            occurredAt,
            shot,
            claimant: voter,
            deadlineAt: "2026-10-01T00:00:00.000Z"
        });
        expect(claimed.purpose).toBe(ChannelPurpose.TaskLogs);
        expect(claimed.text).toContain("[SC01\\_A1B2](https://dev-app.projectstairway.net/grabbox/SC01_A1B2) - **Opening pan**");
        expect(claimed.text).toContain("Claimed by <@215537065863938049>");

        const released = only({
            type: NotificationType.ShotReleased,
            occurredAt,
            shot,
            actor: voter,
            reason: "Hardware issue"
        });
        expect(released.purpose).toBe(ChannelPurpose.TaskLogs);
        expect(released.text).toContain("[SC01\\_A1B2](https://dev-app.projectstairway.net/grabbox/SC01_A1B2)");
        expect(released.text).toContain("Hardware issue");

        const reviewed = only({
            type: NotificationType.SubmissionReviewed,
            occurredAt,
            shot,
            submissionId: shot.id,
            version: 2,
            decision: ReviewDecision.Approved,
            contributor: voter,
            reviewer: supervisor,
            notes: "Looks clean"
        });
        expect(reviewed.purpose).toBe(ChannelPurpose.TaskLogs);
        expect(reviewed.text).toContain("## Deliverable Approved (v2)");
        expect(reviewed.text).toContain("[SC01\\_A1B2](https://dev-app.projectstairway.net/grabbox/SC01_A1B2) - **Opening pan**");
        expect(reviewed.text).toContain("Reviewer: <@364539598942240768>");

        const announcement = only({
            type: NotificationType.AnnouncementPublished,
            occurredAt,
            title: "Production Milestone",
            target: "general",
            author: supervisor,
            channels: ["1100000000000000001"]
        });
        expect(announcement.purpose).toBe(ChannelPurpose.SystemLogs);
        expect(announcement.text).toContain("## Announcement Published: Production Milestone");
        expect(announcement.text).toContain("Target: 1100000000000000001");
        expect(announcement.text).toContain("Published by <@364539598942240768>");
    });

    it("shows entry and winner media as a components v2 gallery alongside the header banner", () => {
        const galleryCount = (payload: V2Message): number =>
            payload.components.reduce(
                (total, c) => total + ((c.toJSON() as ComponentJson).components ?? []).filter((child) => child.type === 12).length,
                0
            );
        const entry = only({
            type: NotificationType.EntrySubmitted,
            occurredAt,
            round,
            entry: { id: shot.id, title: "Hero Design", mediaUrl: "https://media.example.test/hero.png" },
            status: EntryStatus.PendingReview,
            author: voter
        });
        expect(galleryCount(entry.payload)).toBe(2);
        expect(entry.payload).not.toHaveProperty("embeds");
        expect(entry.payload.files?.length).toBe(1);
        expect(entry.text).toContain("Hero Design");

        const winner = only({
            type: NotificationType.RoundFinalized,
            occurredAt,
            round,
            totalBallots: 40,
            winner: {
                entryId: shot.id,
                title: "Winning Art",
                mediaUrl: "https://media.example.test/winner.webp",
                rawScore: 25,
                voteSharePercentage: 62.5,
                regularizedTotalScore: null
            },
            actor: admin
        });
        expect(galleryCount(winner.payload)).toBe(2);

        const noMedia = only({
            type: NotificationType.EntrySubmitted,
            occurredAt,
            round,
            entry: { id: shot.id, title: "Text Only", mediaUrl: null },
            status: EntryStatus.PendingReview,
            author: voter
        });
        expect(galleryCount(noMedia.payload)).toBe(1);
    });
});

describe("task views", () => {
    it("puts review actions on the review card with bounded custom ids", () => {
        const card = reviewCard(
            {
                type: NotificationType.SubmissionCreated,
                occurredAt,
                shot,
                submissionId: shot.id,
                version: 3,
                contributor: voter,
                notes: null
            },
            "1100000000000000001"
        );
        const json = card.components.map((component) => component.toJSON() as ComponentJson & { components?: { custom_id?: string }[] });
        const customIds = json
            .flatMap((component) =>
                (component.components ?? []).flatMap((child) =>
                    (child.components ?? [child]).map((inner) => (inner as { custom_id?: string }).custom_id)
                )
            )
            .filter(Boolean);
        expect(customIds).toHaveLength(3);
        for (const id of customIds) {
            expect((id ?? "").length).toBeLessThanOrEqual(100);
        }
    });

    it("tells contributors what to do after a revision request without mentioning removed /submit-task", () => {
        const update = threadUpdate({
            type: NotificationType.SubmissionReviewed,
            occurredAt,
            shot,
            submissionId: shot.id,
            version: 1,
            decision: ReviewDecision.RevisionRequested,
            contributor: voter,
            reviewer: supervisor,
            notes: "Tighten the timing"
        });
        const rendered = texts(update).join("\n");
        expect(rendered).toContain("## Revisions Requested (v1)");
        expect(rendered).toContain("<@364539598942240768> asked for changes to version 1.");
        expect(rendered).toContain("> Tighten the timing");
        expect(rendered).toContain("Upload a new version from the Grab-Box task page or Blender Sync when ready.");
        expect(rendered).not.toContain("/submit-task");
    });
});

describe("rules views", () => {
    it("converts rich html tags to discord markdown", () => {
        const html = "<p>Rule <strong>one</strong>: <code>x &gt; 0</code> and <em>two</em>.</p><ul><li>Item A</li><li>Item B</li></ul>";
        const converted = htmlToDiscordMarkdown(html);
        expect(converted).toContain("**one**");
        expect(converted).toContain("`x > 0`");
        expect(converted).toContain("*two*");
        expect(converted).toContain("• Item A");
        expect(converted).toContain("• Item B");
    });

    it("renders dynamic rules message for single-message channel pins", () => {
        const notification = {
            type: NotificationType.DocumentUpdated as const,
            occurredAt,
            slug: DocumentSlug.Guidelines,
            revision: 3,
            title: "Studio Guidelines & Math",
            sections: [
                {
                    id: "math",
                    title: "Borda Count",
                    html: "<p>Points = <code>6 * N</code></p>"
                }
            ],
            actor: admin,
            note: null
        };
        const rendered = renderRulesMessage(notification);
        const text = texts(rendered).join("\n");
        expect(text).toContain("# Studio Guidelines & Math");
        expect(text).toContain("### Borda Count");
        expect(text).toContain("Points = `6 * N`");
        expect(text).toContain("Revision 3");
    });
});

describe("optional video links", () => {
    it("returns blend deliverable link even when videoUrl is null", () => {
        const links = deliverableLinks(
            {
                id: shot.id,
                roundId: null,
                sceneNumber: 1,
                shotCode: shot.code,
                title: shot.title,
                description: null,
                difficultyTier: DifficultyTier.Easy,
                tierDays: 3,
                shotType: "animation" as never,
                departmentId: null,
                status: "submitted" as never,
                claimer: null,
                creator: null,
                claimedAt: null,
                deadlineAt: null,
                seniorPriorityUntil: null,
                isSeniorLocked: false,
                latestSubmission: null,
                imageUrls: [],
                createdAt: occurredAt,
                updatedAt: occurredAt,
                submissions: [
                    {
                        id: "22222222-2222-4222-8222-222222222222",
                        shotId: shot.id,
                        version: 1,
                        status: "pending_review" as never,
                        notes: null,
                        supervisorNotes: null,
                        contributor: null,
                        reviewer: null,
                        reviewedAt: null,
                        videoUrl: null,
                        captionsUrl: null,
                        blendUrl: "https://storage.example/shot.blend",
                        vaultUrl: null,
                        aiFlags: [],
                        createdAt: occurredAt
                    }
                ]
            },
            "22222222-2222-4222-8222-222222222222"
        );
        expect(texts(links).join("\n")).toContain("Deliverables (v1)");
    });

    it("preserves italics and bold in task descriptions and review notes while blocking pings", () => {
        const starter = threadStarter(shot, "*You wanted more tasks didn't you?*\n**Bold note** # heading @everyone");
        const starterText = texts(starter).join("\n");
        expect(starterText).toContain("*You wanted more tasks didn't you?*");
        expect(starterText).toContain("**Bold note**");
        expect(starterText).not.toContain("\\*");
        expect(starterText).not.toContain("@everyone");

        const update = threadUpdate({
            type: NotificationType.SubmissionReviewed,
            occurredAt,
            shot,
            submissionId: shot.id,
            version: 1,
            decision: ReviewDecision.RevisionRequested,
            contributor: voter,
            reviewer: supervisor,
            notes: "*Tighten* line one\n**Check** line two"
        });
        const updateText = texts(update).join("\n");
        expect(updateText).toContain("> *Tighten* line one");
        expect(updateText).toContain("> **Check** line two");
    });
});
