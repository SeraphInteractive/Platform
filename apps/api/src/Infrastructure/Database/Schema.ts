import { sql } from "drizzle-orm";
import {
    type AnyPgColumn,
    bigint,
    boolean,
    check,
    doublePrecision,
    index,
    integer,
    jsonb,
    pgEnum,
    pgTable,
    text,
    timestamp,
    unique,
    uniqueIndex,
    uuid,
    varchar
} from "drizzle-orm/pg-core";
import { RaidSeverity, type PairwiseSeparation, type RaidFlag } from "@platform/scoring";
import { ClaActorKind, ClaEventType, ClaStatus, StudioInviteStatus } from "@platform/contracts";
import {
    ApplicationStage,
    FeedbackOutcome,
    FeedbackSurveyStatus,
    PositionStatus,
    TicketEventKind,
    TicketHubStyle,
    TicketKind,
    TicketMessageSource,
    TicketStatus,
    type DiscordDirectoryChannelDto,
    type FeedbackQuestionDto,
    type DiscordDirectoryMemberDto,
    type DiscordDirectoryRoleDto,
    type InfractionDto,
    type TicketAnswerDto,
    type TicketAttachmentDto,
    type TicketListingDto,
    type TicketMessagesDto,
    type TicketQuestionDto,
    type TimeoutRecordDto
} from "@platform/contracts";
import {
    DifficultyTier,
    EntryStatus,
    enumValues,
    PollType,
    RoundStatus,
    ScreenplayRole,
    ShotStatus,
    ShotType,
    SubmissionStatus
} from "../../Domain/Enums.js";
import { Role, Specialty } from "../../Domain/Roles.js";
import type { LeaderboardItem } from "../../Modules/Leaderboards/LeaderboardTypes.js";

const timestamps = {
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow()
        .$onUpdate(() => new Date())
};

export const roleEnum = pgEnum("user_role", enumValues(Role));
export const specialtyEnum = pgEnum("user_specialty", enumValues(Specialty));
export const shotTypeEnum = pgEnum("shot_type", enumValues(ShotType));
export const roundStatusEnum = pgEnum("round_status", enumValues(RoundStatus));
export const pollTypeEnum = pgEnum("poll_type", enumValues(PollType));
export const entryStatusEnum = pgEnum("entry_status", enumValues(EntryStatus));
export const difficultyTierEnum = pgEnum("difficulty_tier", enumValues(DifficultyTier));
export const shotStatusEnum = pgEnum("shot_status", enumValues(ShotStatus));
export const submissionStatusEnum = pgEnum("submission_status", enumValues(SubmissionStatus));
export const raidSeverityEnum = pgEnum("raid_severity", enumValues(RaidSeverity));
export const screenplayRoleEnum = pgEnum("screenplay_role", enumValues(ScreenplayRole));
export const studioInviteStatusEnum = pgEnum("studio_invite_status", enumValues(StudioInviteStatus));
export const claStatusEnum = pgEnum("cla_status", enumValues(ClaStatus));
export const claEventTypeEnum = pgEnum("cla_event_type", enumValues(ClaEventType));
export const claActorKindEnum = pgEnum("cla_actor_kind", enumValues(ClaActorKind));

export const users = pgTable(
    "users",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        // nulled after permanent deletion so signed legal records remain linked without retaining discord pii
        discordId: varchar("discord_id", { length: 20 }).unique(),
        discordUsername: varchar("discord_username", { length: 64 }).notNull(),
        discordAvatar: varchar("discord_avatar", { length: 64 }),
        role: roleEnum("role").notNull(),
        specialties: specialtyEnum("specialties")
            .array()
            .notNull()
            .default(sql`'{}'`),
        isBlacklisted: boolean("is_blacklisted").notNull().default(false),
        blacklistReason: varchar("blacklist_reason", { length: 500 }),
        blacklistedAt: timestamp("blacklisted_at", { withTimezone: true }),
        onboardedAt: timestamp("onboarded_at", { withTimezone: true }),
        termsVersion: varchar("terms_version", { length: 32 }),
        termsAcceptedAt: timestamp("terms_accepted_at", { withTimezone: true }),
        verifiedEmailHash: varchar("verified_email_hash", { length: 64 }).unique(),
        emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
        deletionRequestedAt: timestamp("deletion_requested_at", { withTimezone: true }),
        deletionScheduledFor: timestamp("deletion_scheduled_for", { withTimezone: true }),
        deletedAt: timestamp("deleted_at", { withTimezone: true }),
        creditAnonymized: boolean("credit_anonymized").notNull().default(false),
        ...timestamps
    },
    (table) => [
        index("users_created_at_idx").on(table.createdAt),
        index("users_deletion_scheduled_for_idx")
            .on(table.deletionScheduledFor)
            .where(sql`${table.deletedAt} IS NULL AND ${table.deletionScheduledFor} IS NOT NULL`),
        check("users_specialties_limit", sql`cardinality(${table.specialties}) <= 3`)
    ]
);

export const accessTokens = pgTable(
    "access_tokens",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        userId: uuid("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
        expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
        lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [index("access_tokens_user_id_idx").on(table.userId), index("access_tokens_expires_at_idx").on(table.expiresAt)]
);

export const votingRounds = pgTable(
    "voting_rounds",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        title: varchar("title", { length: 255 }).notNull(),
        description: varchar("description", { length: 1500 }),
        status: roundStatusEnum("status").notNull().default(RoundStatus.Draft),
        pollType: pollTypeEnum("poll_type").notNull().default(PollType.RankedChoice),
        minFinalists: integer("min_finalists").notNull().default(5),
        maxFinalists: integer("max_finalists").notNull().default(5),
        opensAt: timestamp("opens_at", { withTimezone: true }),
        closesAt: timestamp("closes_at", { withTimezone: true }),
        createdBy: uuid("created_by")
            .notNull()
            .references(() => users.id),
        ...timestamps
    },
    (table) => [
        index("voting_rounds_status_created_at_idx").on(table.status, table.createdAt),
        check("voting_rounds_window", sql`${table.opensAt} IS NULL OR ${table.closesAt} IS NULL OR ${table.closesAt} > ${table.opensAt}`),
        check("voting_rounds_finalist_bounds", sql`${table.minFinalists} >= 3 AND ${table.maxFinalists} >= ${table.minFinalists}`)
    ]
);

export const entries = pgTable(
    "entries",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        roundId: uuid("round_id")
            .notNull()
            .references(() => votingRounds.id, { onDelete: "cascade" }),
        title: varchar("title", { length: 255 }).notNull(),
        description: varchar("description", { length: 1500 }),
        submittedBy: uuid("submitted_by").references(() => users.id, { onDelete: "set null" }),
        status: entryStatusEnum("status").notNull().default(EntryStatus.PendingReview),
        mediaKey: varchar("media_key", { length: 255 }),
        captionsKey: varchar("captions_key", { length: 255 }),
        isQuarantined: boolean("is_quarantined").notNull().default(false),
        aiFlags: jsonb("ai_flags").$type<string[]>().notNull().default([]),
        ...timestamps
    },
    (table) => [index("entries_round_status_idx").on(table.roundId, table.status, table.createdAt)]
);

export const ballots = pgTable(
    "ballots",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        roundId: uuid("round_id")
            .notNull()
            .references(() => votingRounds.id, { onDelete: "cascade" }),
        voterId: uuid("voter_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        rank1EntryId: uuid("rank1_entry_id")
            .notNull()
            .references(() => entries.id),
        rank2EntryId: uuid("rank2_entry_id").references(() => entries.id),
        rank3EntryId: uuid("rank3_entry_id").references(() => entries.id),
        ...timestamps
    },
    (table) => [
        unique("ballots_round_voter_unique").on(table.roundId, table.voterId),
        index("ballots_round_created_at_idx").on(table.roundId, table.createdAt),
        index("ballots_rank1_idx").on(table.rank1EntryId),
        index("ballots_rank2_idx").on(table.rank2EntryId),
        index("ballots_rank3_idx").on(table.rank3EntryId),
        check(
            "ballots_distinct_picks",
            sql`${table.rank1EntryId} IS DISTINCT FROM ${table.rank2EntryId} AND ${table.rank1EntryId} IS DISTINCT FROM ${table.rank3EntryId} AND (${table.rank2EntryId} IS NULL OR ${table.rank2EntryId} IS DISTINCT FROM ${table.rank3EntryId})`
        ),
        check("ballots_pick_shape", sql`(${table.rank2EntryId} IS NULL) = (${table.rank3EntryId} IS NULL)`)
    ]
);

export const raidTelemetry = pgTable(
    "raid_telemetry",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        entryId: uuid("entry_id")
            .notNull()
            .references(() => entries.id, { onDelete: "cascade" }),
        roundId: uuid("round_id")
            .notNull()
            .references(() => votingRounds.id, { onDelete: "cascade" }),
        compositeScore: doublePrecision("composite_score").notNull(),
        severity: raidSeverityEnum("severity").notNull(),
        skewRatio: doublePrecision("skew_ratio").notNull(),
        rankEntropy: doublePrecision("rank_entropy").notNull(),
        velocityZScore: doublePrecision("velocity_z_score").notNull(),
        flags: text("flags")
            .array()
            .$type<RaidFlag[]>()
            .notNull()
            .default(sql`'{}'`),
        breakdown: jsonb("breakdown").$type<{ topRankPoints: number; lowerRankPoints: number; topRankShare: number }>().notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [index("raid_telemetry_round_entry_created_idx").on(table.roundId, table.entryId, table.createdAt.desc())]
);

export const roundResults = pgTable("round_results", {
    id: uuid("id").primaryKey().defaultRandom(),
    roundId: uuid("round_id")
        .notNull()
        .unique()
        .references(() => votingRounds.id, { onDelete: "cascade" }),
    totalBallots: integer("total_ballots").notNull(),
    totalPoints: integer("total_points").notNull(),
    isConserved: boolean("is_conserved").notNull(),
    leaderboard: jsonb("leaderboard").$type<LeaderboardItem[]>().notNull(),
    separationResults: jsonb("separation_results").$type<PairwiseSeparation[]>().notNull(),
    finalizedAt: timestamp("finalized_at", { withTimezone: true }).notNull().defaultNow(),
    finalizedBy: uuid("finalized_by")
        .notNull()
        .references(() => users.id)
});

export const departments = pgTable("departments", {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 64 }).notNull().unique(),
    slug: varchar("slug", { length: 32 }).notNull().unique(),
    supervisorSpecialties: specialtyEnum("supervisor_specialties")
        .array()
        .notNull()
        .default(sql`'{}'::user_specialty[]`),
    contributorSpecialties: specialtyEnum("contributor_specialties")
        .array()
        .notNull()
        .default(sql`'{}'::user_specialty[]`),
    shotTypes: shotTypeEnum("shot_types")
        .array()
        .notNull()
        .default(sql`'{}'::shot_type[]`),
    ...timestamps
});

export const departmentDiscordMaps = pgTable("department_discord_maps", {
    departmentId: uuid("department_id")
        .primaryKey()
        .references(() => departments.id, { onDelete: "cascade" }),
    discordCategoryId: varchar("discord_category_id", { length: 20 }).notNull().unique(),
    discordForumId: varchar("discord_forum_id", { length: 20 }).notNull().unique(),
    discordChatChannelId: varchar("discord_chat_channel_id", { length: 20 }).unique(),
    discordInfoChannelId: varchar("discord_info_channel_id", { length: 20 }),
    discordInfoWebhookUrl: text("discord_info_webhook_url"),
    discordLogsChannelId: varchar("discord_logs_channel_id", { length: 20 }),
    discordLogsWebhookUrl: text("discord_logs_webhook_url"),
    discordApplyChannelId: varchar("discord_apply_channel_id", { length: 20 }),
    ...timestamps
});

export const shots = pgTable(
    "shots",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        roundId: uuid("round_id").references(() => votingRounds.id, { onDelete: "set null" }),
        sceneNumber: integer("scene_number"),
        shotCode: varchar("shot_code", { length: 50 }).notNull().unique(),
        title: varchar("title", { length: 255 }).notNull(),
        description: varchar("description", { length: 5000 }),
        difficultyTier: difficultyTierEnum("difficulty_tier").notNull(),
        shotType: shotTypeEnum("shot_type").notNull().default(ShotType.Animation),
        departmentId: uuid("department_id").references(() => departments.id, { onDelete: "restrict" }),
        createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
        status: shotStatusEnum("status").notNull().default(ShotStatus.Available),
        claimedBy: uuid("claimed_by").references(() => users.id, { onDelete: "set null" }),
        claimedAt: timestamp("claimed_at", { withTimezone: true }),
        deadlineAt: timestamp("deadline_at", { withTimezone: true }),
        seniorPriorityUntil: timestamp("senior_priority_until", { withTimezone: true }),
        // filled by the shots_resolve_scene trigger when sceneNumber is set
        projectId: uuid("project_id").references(() => projects.id, { onDelete: "restrict" }),
        sceneId: uuid("scene_id").references(() => scenes.id, { onDelete: "set null" }),
        entityId: uuid("entity_id").references(() => entities.id, { onDelete: "set null" }),
        starterFileKey: varchar("starter_file_key", { length: 512 }),
        starterFileName: varchar("starter_file_name", { length: 255 }),
        // bumped by the shots_touch trigger on every update; backs the external API ETag
        version: integer("version").notNull().default(1),
        imageKeys: text("image_keys")
            .array()
            .notNull()
            .default(sql`'{}'`),
        ...timestamps
    },
    (table) => [
        index("shots_listing_idx").on(table.sceneNumber, table.shotCode),
        index("shots_status_idx").on(table.status),
        index("shots_project_scene_idx").on(table.projectId, table.sceneId),
        index("shots_entity_idx").on(table.entityId),
        index("shots_updated_idx").on(table.updatedAt, table.id),
        index("shots_deadline_idx")
            .on(table.deadlineAt)
            .where(sql`${table.status} = 'claimed'`),
        uniqueIndex("shots_one_active_claim_per_user")
            .on(table.claimedBy)
            .where(sql`${table.status} IN ('claimed', 'submitted')`),
        check("shots_scene_number_positive", sql`${table.sceneNumber} IS NULL OR ${table.sceneNumber} > 0`),
        check("shots_image_keys_limit", sql`cardinality(${table.imageKeys}) <= 4`),
        check(
            "shots_active_claim_consistency",
            sql`${table.status} NOT IN ('claimed', 'submitted') OR (${table.claimedBy} IS NOT NULL AND ${table.claimedAt} IS NOT NULL)`
        )
    ]
);

export const submissions = pgTable(
    "submissions",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        shotId: uuid("shot_id")
            .notNull()
            .references(() => shots.id, { onDelete: "cascade" }),
        contributorId: uuid("contributor_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        version: integer("version").notNull(),
        videoKey: varchar("video_key", { length: 512 }),
        blendKey: varchar("blend_key", { length: 512 }),
        captionsKey: varchar("captions_key", { length: 512 }),
        notes: varchar("notes", { length: 2000 }),
        status: submissionStatusEnum("status").notNull().default(SubmissionStatus.PendingReview),
        supervisorNotes: varchar("supervisor_notes", { length: 2000 }),
        reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
        reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
        aiFlags: jsonb("ai_flags").$type<string[]>().notNull().default([]),
        ...timestamps
    },
    (table) => [
        unique("submissions_shot_version_unique").on(table.shotId, table.version),
        index("submissions_status_created_idx").on(table.status, table.createdAt),
        index("submissions_contributor_idx").on(table.contributorId),
        check("submissions_has_deliverable", sql`${table.videoKey} IS NOT NULL OR ${table.blendKey} IS NOT NULL`)
    ]
);

export const shotThreadMaps = pgTable("shot_thread_maps", {
    shotId: uuid("shot_id")
        .primaryKey()
        .references(() => shots.id, { onDelete: "cascade" }),
    discordThreadId: varchar("discord_thread_id", { length: 20 }).notNull().unique(),
    ...timestamps
});

export const discordSettings = pgTable("discord_settings", {
    guildId: varchar("guild_id", { length: 20 }).primaryKey(),
    channels: jsonb("channels")
        .$type<Record<string, string>>()
        .notNull()
        .default(sql`'{}'::jsonb`),
    webhooks: jsonb("webhooks")
        .$type<Record<string, string>>()
        .notNull()
        .default(sql`'{}'::jsonb`),
    roles: jsonb("roles")
        .$type<Record<string, string>>()
        .notNull()
        .default(sql`'{}'::jsonb`),
    forumTags: jsonb("forum_tags")
        .$type<Record<string, string>>()
        .notNull()
        .default(sql`'{}'::jsonb`),
    notificationCursor: varchar("notification_cursor", { length: 64 }),
    rulesMessageId: varchar("rules_message_id", { length: 20 }),
    ...timestamps
});

export const discordModerationRecords = pgTable(
    "discord_moderation_records",
    {
        userId: varchar("discord_user_id", { length: 20 }).primaryKey(),
        offenceLevel: integer("offence_level").notNull().default(0),
        stageWarnings: integer("stage_warnings").notNull().default(0),
        infractions: jsonb("infractions")
            .$type<InfractionDto[]>()
            .notNull()
            .default(sql`'[]'::jsonb`),
        timeouts: jsonb("timeouts")
            .$type<TimeoutRecordDto[]>()
            .notNull()
            .default(sql`'[]'::jsonb`),
        apologyStatus: varchar("apology_status", { length: 20 }).notNull().default("none"),
        apologyText: text("apology_text"),
        apologySubmittedAt: timestamp("apology_submitted_at", { withTimezone: true }),
        apologyReviewedBy: varchar("apology_reviewed_by", { length: 20 }),
        apologyReviewedAt: timestamp("apology_reviewed_at", { withTimezone: true }),
        ...timestamps
    },
    (table) => [
        index("discord_moderation_records_offence_level_idx").on(table.offenceLevel),
        index("discord_moderation_records_apology_status_idx").on(table.apologyStatus)
    ]
);

export const pipelineProgress = pgTable(
    "pipeline_progress",
    {
        id: integer("id").primaryKey().default(1),
        stepIndex: integer("step_index").notNull(),
        stepId: varchar("step_id", { length: 32 }).notNull(),
        stepTitle: varchar("step_title", { length: 128 }).notNull(),
        phaseNumber: integer("phase_number").notNull(),
        phaseTitle: varchar("phase_title", { length: 128 }).notNull(),
        progressPercent: doublePrecision("progress_percent").notNull(),
        isPhaseTransition: boolean("is_phase_transition").notNull(),
        updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
        ...timestamps
    },
    (table) => [
        check("pipeline_progress_singleton", sql`${table.id} = 1`),
        check("pipeline_progress_percent_range", sql`${table.progressPercent} BETWEEN 0 AND 100`)
    ]
);

export interface StoredDocumentSection {
    readonly id: string;
    readonly title: string;
    readonly html: string;
}

export const documents = pgTable("documents", {
    slug: varchar("slug", { length: 32 }).primaryKey(),
    title: varchar("title", { length: 200 }).notNull(),
    sections: jsonb("sections").$type<StoredDocumentSection[]>().notNull(),
    revision: integer("revision").notNull(),
    acceptanceVersion: varchar("acceptance_version", { length: 32 }),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    ...timestamps
});

export const documentRevisions = pgTable(
    "document_revisions",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        slug: varchar("slug", { length: 32 })
            .notNull()
            .references(() => documents.slug, { onDelete: "cascade" }),
        revision: integer("revision").notNull(),
        title: varchar("title", { length: 200 }).notNull(),
        sections: jsonb("sections").$type<StoredDocumentSection[]>().notNull(),
        requiresReacceptance: boolean("requires_reacceptance").notNull().default(false),
        note: varchar("note", { length: 500 }),
        authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [uniqueIndex("document_revisions_slug_revision").on(table.slug, table.revision)]
);

export const deletedStorageObjects = pgTable(
    "deleted_storage_objects",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        bucket: varchar("bucket", { length: 32 }).notNull(),
        objectKey: varchar("object_key", { length: 512 }).notNull(),
        scheduledDeleteAt: timestamp("scheduled_delete_at", { withTimezone: true }).notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [index("deleted_storage_objects_scheduled_idx").on(table.scheduledDeleteAt)]
);

export const automodRules = pgTable(
    "automod_rules",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        pattern: varchar("pattern", { length: 255 }).notNull(),
        isRegex: boolean("is_regex").notNull().default(false),
        createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
        ...timestamps
    },
    (table) => [index("automod_rules_created_at_idx").on(table.createdAt)]
);

export const screenplayShelves = pgTable(
    "screenplay_shelves",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        userId: uuid("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        name: varchar("name", { length: 100 }).notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [index("screenplay_shelves_user_id_idx").on(table.userId)]
);

export const screenplays = pgTable(
    "screenplays",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        ownerId: uuid("owner_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        title: varchar("title", { length: 200 }).notNull().default("Untitled Screenplay"),
        content: jsonb("content")
            .notNull()
            .default(sql`'{}'::jsonb`),
        titlePage: jsonb("title_page"),
        shelfId: uuid("shelf_id").references(() => screenplayShelves.id, { onDelete: "set null" }),
        category: varchar("category", { length: 100 }),
        wordCount: integer("word_count").notNull().default(0),
        sceneCount: integer("scene_count").notNull().default(0),
        ...timestamps
    },
    (table) => [
        index("screenplays_owner_id_idx").on(table.ownerId),
        index("screenplays_shelf_id_idx").on(table.shelfId),
        index("screenplays_updated_at_idx").on(table.updatedAt)
    ]
);

export const screenplayCollaborators = pgTable(
    "screenplay_collaborators",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        screenplayId: uuid("screenplay_id")
            .notNull()
            .references(() => screenplays.id, { onDelete: "cascade" }),
        userId: uuid("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        role: screenplayRoleEnum("role").notNull().default(ScreenplayRole.Editor),
        invitedBy: uuid("invited_by")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [
        uniqueIndex("screenplay_collaborators_script_user_idx").on(table.screenplayId, table.userId),
        index("screenplay_collaborators_user_id_idx").on(table.userId)
    ]
);

export const studioInvites = pgTable(
    "studio_invites",
    {
        id: varchar("id", { length: 64 }).primaryKey(),
        screenplayId: uuid("screenplay_id").references(() => screenplays.id, { onDelete: "cascade" }),
        target: varchar("target", { length: 100 }).notNull(),
        targetUserId: uuid("target_user_id").references(() => users.id, { onDelete: "cascade" }),
        discordId: varchar("discord_id", { length: 100 }).notNull(),
        username: varchar("username", { length: 100 }).notNull(),
        avatarUrl: varchar("avatar_url", { length: 512 }),
        invitedBy: varchar("invited_by", { length: 100 }).notNull(),
        role: screenplayRoleEnum("role").notNull().default(ScreenplayRole.Editor),
        status: studioInviteStatusEnum("status").notNull().default(StudioInviteStatus.Pending),
        scriptTitle: varchar("script_title", { length: 200 }),
        invitedAt: timestamp("invited_at", { withTimezone: true }).notNull().defaultNow(),
        acceptedAt: timestamp("accepted_at", { withTimezone: true })
    },
    (table) => [
        index("studio_invites_screenplay_id_idx").on(table.screenplayId),
        index("studio_invites_target_idx").on(table.target),
        index("studio_invites_discord_id_idx").on(table.discordId),
        index("studio_invites_invited_at_idx").on(table.invitedAt)
    ]
);

export const screenplayVersions = pgTable(
    "screenplay_versions",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        screenplayId: uuid("screenplay_id")
            .notNull()
            .references(() => screenplays.id, { onDelete: "cascade" }),
        userId: uuid("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        name: varchar("name", { length: 150 }).notNull(),
        content: jsonb("content").notNull(),
        wordCount: integer("word_count").notNull().default(0),
        sceneCount: integer("scene_count").notNull().default(0),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [
        index("screenplay_versions_script_id_created_at_idx").on(table.screenplayId, table.createdAt),
        index("screenplay_versions_user_id_idx").on(table.userId)
    ]
);

export const claSignatures = pgTable(
    "cla_signatures",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        userId: uuid("user_id")
            .notNull()
            .references(() => users.id),
        status: claStatusEnum("status").notNull(),
        documentRevision: integer("document_revision").notNull(),
        documentHash: varchar("document_hash", { length: 64 }).notNull(),
        country: varchar("country", { length: 2 }).notNull(),
        region: varchar("region", { length: 8 }),
        ageOfMajority: integer("age_of_majority").notNull(),
        isMinor: boolean("is_minor").notNull(),
        contributorPii: text("contributor_pii"),
        signedAt: timestamp("signed_at", { withTimezone: true }).notNull(),
        guardianPii: text("guardian_pii"),
        guardianTokenHash: varchar("guardian_token_hash", { length: 64 }).unique(),
        guardianRequestedAt: timestamp("guardian_requested_at", { withTimezone: true }),
        guardianExpiresAt: timestamp("guardian_expires_at", { withTimezone: true }),
        guardianDecidedAt: timestamp("guardian_decided_at", { withTimezone: true }),
        guardianDecisionPii: text("guardian_decision_pii"),
        activatedAt: timestamp("activated_at", { withTimezone: true }),
        revokedAt: timestamp("revoked_at", { withTimezone: true }),
        revokedBy: uuid("revoked_by").references(() => users.id),
        revocationReason: varchar("revocation_reason", { length: 300 }),
        purgeAfter: timestamp("purge_after", { withTimezone: true }),
        piiPurgedAt: timestamp("pii_purged_at", { withTimezone: true }),
        ...timestamps
    },
    (table) => [
        index("cla_signatures_user_signed_idx").on(table.userId, table.signedAt.desc()),
        index("cla_signatures_status_signed_idx").on(table.status, table.signedAt.desc()),
        uniqueIndex("cla_signatures_one_open_per_user")
            .on(table.userId)
            .where(sql`${table.status} IN ('pending_guardian', 'active')`),
        index("cla_signatures_guardian_expiry_idx")
            .on(table.guardianExpiresAt)
            .where(sql`${table.status} = 'pending_guardian'`),
        index("cla_signatures_purge_idx")
            .on(table.purgeAfter)
            .where(sql`${table.piiPurgedAt} IS NULL`),
        check("cla_signatures_active_has_activation", sql`${table.status} <> 'active' OR ${table.activatedAt} IS NOT NULL`),
        check("cla_signatures_revoked_has_time", sql`${table.status} <> 'revoked' OR ${table.revokedAt} IS NOT NULL`),
        check("cla_signatures_pending_is_minor", sql`${table.status} <> 'pending_guardian' OR ${table.isMinor}`),
        check("cla_signatures_country_code", sql`${table.country} ~ '^[A-Z]{2}$'`)
    ]
);

export type ClaEventDetails = Readonly<Record<string, string | number | boolean | null>>;

export const claEvents = pgTable(
    "cla_events",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        signatureId: uuid("signature_id")
            .notNull()
            .references(() => claSignatures.id),
        sequence: integer("sequence").notNull(),
        type: claEventTypeEnum("type").notNull(),
        actorKind: claActorKindEnum("actor_kind").notNull(),
        actorUserId: uuid("actor_user_id").references(() => users.id),
        details: jsonb("details").$type<ClaEventDetails>().notNull(),
        previousHash: varchar("previous_hash", { length: 64 }),
        hash: varchar("hash", { length: 64 }).notNull(),
        occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull()
    },
    (table) => [
        uniqueIndex("cla_events_signature_sequence").on(table.signatureId, table.sequence),
        check("cla_events_sequence_positive", sql`${table.sequence} > 0`)
    ]
);

export const claPiiAccessLog = pgTable(
    "cla_pii_access_log",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        signatureId: uuid("signature_id")
            .notNull()
            .references(() => claSignatures.id),
        accessorKind: claActorKindEnum("accessor_kind").notNull(),
        accessorUserId: uuid("accessor_user_id").references(() => users.id),
        purpose: varchar("purpose", { length: 300 }).notNull(),
        fields: text("fields").array().notNull(),
        accessedAt: timestamp("accessed_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [
        index("cla_pii_access_log_signature_idx").on(table.signatureId, table.accessedAt.desc()),
        index("cla_pii_access_log_accessed_idx").on(table.accessedAt.desc())
    ]
);

export const ticketKindEnum = pgEnum("ticket_kind", enumValues(TicketKind));
export const ticketStatusEnum = pgEnum("ticket_status", enumValues(TicketStatus));
export const applicationStageEnum = pgEnum("application_stage", enumValues(ApplicationStage));
export const positionStatusEnum = pgEnum("position_status", enumValues(PositionStatus));
export const ticketHubStyleEnum = pgEnum("ticket_hub_style", enumValues(TicketHubStyle));
export const ticketEventKindEnum = pgEnum("ticket_event_kind", enumValues(TicketEventKind));
export const ticketMessageSourceEnum = pgEnum("ticket_message_source", enumValues(TicketMessageSource));

export const ticketSettings = pgTable(
    "ticket_settings",
    {
        id: integer("id").primaryKey().default(1),
        guildId: varchar("guild_id", { length: 20 }),
        logChannelId: varchar("log_channel_id", { length: 20 }),
        logEvents: text("log_events")
            .array()
            .$type<TicketEventKind[]>()
            .notNull()
            .default(sql`'{opened,stage_changed,closed,reopened}'`),
        transcriptOnClose: boolean("transcript_on_close").notNull().default(true),
        dmApplicants: boolean("dm_applicants").notNull().default(true),
        maxOpenPerUser: integer("max_open_per_user").notNull().default(3),
        ...timestamps
    },
    (table) => [
        check("ticket_settings_singleton", sql`${table.id} = 1`),
        check("ticket_settings_max_open_range", sql`${table.maxOpenPerUser} BETWEEN 1 AND 25`)
    ]
);

export const ticketCategories = pgTable(
    "ticket_categories",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        name: varchar("name", { length: 80 }).notNull(),
        description: varchar("description", { length: 300 }),
        emoji: varchar("emoji", { length: 64 }),
        position: integer("position").notNull().default(0),
        isEnabled: boolean("is_enabled").notNull().default(true),
        threadChannelId: varchar("thread_channel_id", { length: 20 }),
        notificationChannelId: varchar("notification_channel_id", { length: 20 }),
        logChannelId: varchar("log_channel_id", { length: 20 }),
        staffRoleIds: text("staff_role_ids")
            .array()
            .notNull()
            .default(sql`'{}'`),
        mentionStaff: boolean("mention_staff").notNull().default(true),
        departmentId: uuid("department_id")
            .references(() => departments.id, { onDelete: "set null" })
            .unique(),
        ...timestamps
    },
    (table) => [index("ticket_categories_position_idx").on(table.position, table.createdAt)]
);

export const ticketTypes = pgTable(
    "ticket_types",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        categoryId: uuid("category_id")
            .notNull()
            .references(() => ticketCategories.id, { onDelete: "cascade" }),
        name: varchar("name", { length: 80 }).notNull(),
        description: varchar("description", { length: 100 }),
        emoji: varchar("emoji", { length: 64 }),
        kind: ticketKindEnum("kind").notNull(),
        position: integer("position").notNull().default(0),
        isEnabled: boolean("is_enabled").notNull().default(true),
        staffRoleIds: text("staff_role_ids")
            .array()
            .notNull()
            .default(sql`'{}'`),
        threadChannelId: varchar("thread_channel_id", { length: 20 }),
        mentionStaff: boolean("mention_staff").notNull().default(true),
        questions: jsonb("questions").$type<TicketQuestionDto[]>().notNull().default([]),
        positionStatus: positionStatusEnum("position_status").notNull().default(PositionStatus.Open),
        openings: integer("openings"),
        filledCount: integer("filled_count").notNull().default(0),
        opensAt: timestamp("opens_at", { withTimezone: true }),
        closesAt: timestamp("closes_at", { withTimezone: true }),
        listing: jsonb("listing").$type<TicketListingDto>(),
        messages: jsonb("messages").$type<TicketMessagesDto>().notNull().default({ interview: null, accepted: null, rejected: null }),
        ...timestamps
    },
    (table) => [
        index("ticket_types_category_position_idx").on(table.categoryId, table.position, table.createdAt),
        check("ticket_types_openings_positive", sql`${table.openings} IS NULL OR ${table.openings} > 0`),
        check("ticket_types_filled_count_non_negative", sql`${table.filledCount} >= 0`),
        check("ticket_types_window", sql`${table.opensAt} IS NULL OR ${table.closesAt} IS NULL OR ${table.closesAt} > ${table.opensAt}`)
    ]
);

export const ticketHubs = pgTable(
    "ticket_hubs",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        name: varchar("name", { length: 80 }).notNull(),
        channelId: varchar("channel_id", { length: 20 }),
        messageId: varchar("message_id", { length: 20 }),
        title: varchar("title", { length: 100 }).notNull(),
        description: varchar("description", { length: 2000 }).notNull().default(""),
        color: integer("color"),
        style: ticketHubStyleEnum("style").notNull().default(TicketHubStyle.Buttons),
        categoryIds: uuid("category_ids")
            .array()
            .notNull()
            .default(sql`'{}'`),
        isEnabled: boolean("is_enabled").notNull().default(true),
        departmentId: uuid("department_id")
            .references(() => departments.id, { onDelete: "set null" })
            .unique(),
        ...timestamps
    },
    (table) => [
        index("ticket_hubs_created_idx").on(table.createdAt),
        check("ticket_hubs_color_range", sql`${table.color} IS NULL OR ${table.color} BETWEEN 0 AND 16777215`)
    ]
);

export const tickets = pgTable(
    "tickets",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        number: integer("number").generatedAlwaysAsIdentity().notNull().unique(),
        typeId: uuid("type_id").references(() => ticketTypes.id, { onDelete: "set null" }),
        categoryId: uuid("category_id").references(() => ticketCategories.id, { onDelete: "set null" }),
        typeName: varchar("type_name", { length: 80 }).notNull(),
        categoryName: varchar("category_name", { length: 80 }).notNull(),
        kind: ticketKindEnum("kind").notNull(),
        status: ticketStatusEnum("status").notNull().default(TicketStatus.Open),
        stage: applicationStageEnum("stage"),
        openerDiscordId: varchar("opener_discord_id", { length: 20 }).notNull(),
        openerUsername: varchar("opener_username", { length: 64 }).notNull(),
        assigneeDiscordId: varchar("assignee_discord_id", { length: 20 }),
        assigneeUsername: varchar("assignee_username", { length: 64 }),
        threadId: varchar("thread_id", { length: 20 }).unique(),
        introMessageId: varchar("intro_message_id", { length: 20 }),
        notificationChannelId: varchar("notification_channel_id", { length: 20 }),
        notificationMessageId: varchar("notification_message_id", { length: 20 }),
        answers: jsonb("answers").$type<TicketAnswerDto[]>().notNull().default([]),
        decidedByDiscordId: varchar("decided_by_discord_id", { length: 20 }),
        decidedByUsername: varchar("decided_by_username", { length: 64 }),
        decidedAt: timestamp("decided_at", { withTimezone: true }),
        decisionNote: varchar("decision_note", { length: 1000 }),
        closedByDiscordId: varchar("closed_by_discord_id", { length: 20 }),
        closedByUsername: varchar("closed_by_username", { length: 64 }),
        closedAt: timestamp("closed_at", { withTimezone: true }),
        closeReason: varchar("close_reason", { length: 1000 }),
        lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
        ...timestamps
    },
    (table) => [
        index("tickets_status_activity_idx").on(table.status, table.lastActivityAt),
        index("tickets_type_status_idx").on(table.typeId, table.status),
        index("tickets_category_created_idx").on(table.categoryId, table.createdAt),
        index("tickets_opener_idx").on(table.openerDiscordId, table.status),
        index("tickets_assignee_idx").on(table.assigneeDiscordId, table.status),
        uniqueIndex("tickets_one_open_per_opener_type")
            .on(table.typeId, table.openerDiscordId)
            .where(sql`${table.status} = 'open'`),
        check("tickets_stage_matches_kind", sql`(${table.kind} = 'application') = (${table.stage} IS NOT NULL)`)
    ]
);

export const ticketEvents = pgTable(
    "ticket_events",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        ticketId: uuid("ticket_id")
            .notNull()
            .references(() => tickets.id, { onDelete: "cascade" }),
        kind: ticketEventKindEnum("kind").notNull(),
        actorDiscordId: varchar("actor_discord_id", { length: 20 }),
        actorUsername: varchar("actor_username", { length: 64 }),
        stage: applicationStageEnum("stage"),
        targetDiscordId: varchar("target_discord_id", { length: 20 }),
        targetUsername: varchar("target_username", { length: 64 }),
        note: varchar("note", { length: 2000 }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [index("ticket_events_ticket_created_idx").on(table.ticketId, table.createdAt)]
);

export const ticketMessages = pgTable(
    "ticket_messages",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        ticketId: uuid("ticket_id")
            .notNull()
            .references(() => tickets.id, { onDelete: "cascade" }),
        discordMessageId: varchar("discord_message_id", { length: 20 }).unique(),
        source: ticketMessageSourceEnum("source").notNull(),
        authorDiscordId: varchar("author_discord_id", { length: 20 }).notNull(),
        authorUsername: varchar("author_username", { length: 64 }).notNull(),
        authorAvatarUrl: varchar("author_avatar_url", { length: 512 }),
        content: text("content").notNull().default(""),
        attachments: jsonb("attachments").$type<TicketAttachmentDto[]>().notNull().default([]),
        editedAt: timestamp("edited_at", { withTimezone: true }),
        deletedAt: timestamp("deleted_at", { withTimezone: true }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [index("ticket_messages_ticket_created_idx").on(table.ticketId, table.createdAt)]
);

export const discordDirectory = pgTable(
    "discord_directory",
    {
        id: integer("id").primaryKey().default(1),
        guildId: varchar("guild_id", { length: 20 }).notNull(),
        channels: jsonb("channels").$type<DiscordDirectoryChannelDto[]>().notNull().default([]),
        roles: jsonb("roles").$type<DiscordDirectoryRoleDto[]>().notNull().default([]),
        members: jsonb("members").$type<DiscordDirectoryMemberDto[]>().notNull().default([]),
        ...timestamps
    },
    (table) => [check("discord_directory_singleton", sql`${table.id} = 1`)]
);

export const feedbackSurveyStatusEnum = pgEnum("feedback_survey_status", enumValues(FeedbackSurveyStatus));
export const feedbackOutcomeEnum = pgEnum("feedback_outcome", enumValues(FeedbackOutcome));

export const feedbackSettings = pgTable(
    "feedback_settings",
    {
        id: integer("id").primaryKey().default(1),
        questions: jsonb("questions").$type<FeedbackQuestionDto[]>().notNull(),
        firstAfterDays: integer("first_after_days").notNull().default(30),
        intervalDays: integer("interval_days").notNull().default(90),
        openDays: integer("open_days").notNull().default(14),
        intro: varchar("intro", { length: 1000 }).notNull().default(""),
        pingCrew: boolean("ping_crew").notNull().default(true),
        ...timestamps
    },
    (table) => [check("feedback_settings_singleton", sql`${table.id} = 1`)]
);

export const feedbackSubjects = pgTable(
    "feedback_subjects",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        supervisorDiscordId: varchar("supervisor_discord_id", { length: 20 }).notNull(),
        supervisorUsername: varchar("supervisor_username", { length: 64 }).notNull(),
        title: varchar("title", { length: 80 }).notNull(),
        channelId: varchar("channel_id", { length: 20 }),
        crewRoleIds: text("crew_role_ids")
            .array()
            .notNull()
            .default(sql`'{}'`),
        startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
        firstAfterDays: integer("first_after_days").notNull(),
        intervalDays: integer("interval_days").notNull(),
        isActive: boolean("is_active").notNull().default(true),
        endedAt: timestamp("ended_at", { withTimezone: true }),
        nextSurveyAt: timestamp("next_survey_at", { withTimezone: true }),
        sourceTicketId: uuid("source_ticket_id").references(() => tickets.id, { onDelete: "set null" }),
        ...timestamps
    },
    (table) => [
        index("feedback_subjects_due_idx").on(table.isActive, table.nextSurveyAt),
        check("feedback_subjects_days_positive", sql`${table.firstAfterDays} > 0 AND ${table.intervalDays} > 0`)
    ]
);

export const feedbackSurveys = pgTable(
    "feedback_surveys",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        subjectId: uuid("subject_id")
            .notNull()
            .references(() => feedbackSubjects.id, { onDelete: "cascade" }),
        sequence: integer("sequence").notNull(),
        status: feedbackSurveyStatusEnum("status").notNull().default(FeedbackSurveyStatus.Open),
        opensAt: timestamp("opens_at", { withTimezone: true }).notNull(),
        closesAt: timestamp("closes_at", { withTimezone: true }).notNull(),
        closedAt: timestamp("closed_at", { withTimezone: true }),
        questions: jsonb("questions").$type<FeedbackQuestionDto[]>().notNull(),
        intro: varchar("intro", { length: 1000 }).notNull().default(""),
        channelId: varchar("channel_id", { length: 20 }),
        messageId: varchar("message_id", { length: 20 }),
        outcome: feedbackOutcomeEnum("outcome"),
        outcomeMessage: text("outcome_message"),
        internalNote: text("internal_note"),
        outcomeByDiscordId: varchar("outcome_by_discord_id", { length: 20 }),
        outcomeByUsername: varchar("outcome_by_username", { length: 64 }),
        outcomeAt: timestamp("outcome_at", { withTimezone: true }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [
        unique("feedback_surveys_subject_sequence_unique").on(table.subjectId, table.sequence),
        uniqueIndex("feedback_surveys_one_open_per_subject")
            .on(table.subjectId)
            .where(sql`${table.status} = 'open'`),
        index("feedback_surveys_status_closes_idx").on(table.status, table.closesAt)
    ]
);

export const feedbackResponses = pgTable(
    "feedback_responses",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        surveyId: uuid("survey_id")
            .notNull()
            .references(() => feedbackSurveys.id, { onDelete: "cascade" }),
        respondentHash: varchar("respondent_hash", { length: 64 }).notNull(),
        answers: jsonb("answers").$type<{ questionId: string; value: string }[]>().notNull(),
        ...timestamps
    },
    (table) => [unique("feedback_responses_survey_respondent_unique").on(table.surveyId, table.respondentHash)]
);

export type UserRecord = typeof users.$inferSelect;
export type DocumentRecord = typeof documents.$inferSelect;
export type DocumentRevisionRecord = typeof documentRevisions.$inferSelect;
export type VotingRoundRecord = typeof votingRounds.$inferSelect;
export type EntryRecord = typeof entries.$inferSelect;
export type BallotRecord = typeof ballots.$inferSelect;
export type RaidTelemetryRecord = typeof raidTelemetry.$inferSelect;
export type RoundResultRecord = typeof roundResults.$inferSelect;
export type ShotRecord = typeof shots.$inferSelect;
export type SubmissionRecord = typeof submissions.$inferSelect;
export type ShotThreadMapRecord = typeof shotThreadMaps.$inferSelect;
export type DiscordSettingsRecord = typeof discordSettings.$inferSelect;
export type DiscordModerationRecord = typeof discordModerationRecords.$inferSelect;
export type PipelineProgressRecord = typeof pipelineProgress.$inferSelect;
export type DeletedStorageObjectRecord = typeof deletedStorageObjects.$inferSelect;
export type AutomodRuleRecord = typeof automodRules.$inferSelect;
export type ScreenplayShelfRecord = typeof screenplayShelves.$inferSelect;
export type ScreenplayRecord = typeof screenplays.$inferSelect;
export type ScreenplayCollaboratorRecord = typeof screenplayCollaborators.$inferSelect;
export type StudioInviteRecord = typeof studioInvites.$inferSelect;
export type ScreenplayVersionRecord = typeof screenplayVersions.$inferSelect;
export type ClaSignatureRecord = typeof claSignatures.$inferSelect;
export type ClaEventRecord = typeof claEvents.$inferSelect;
export type ClaPiiAccessLogRecord = typeof claPiiAccessLog.$inferSelect;
export type DepartmentRecord = typeof departments.$inferSelect;
export type DepartmentDiscordMapRecord = typeof departmentDiscordMaps.$inferSelect;
export type TicketSettingsRecord = typeof ticketSettings.$inferSelect;
export type TicketCategoryRecord = typeof ticketCategories.$inferSelect;
export type TicketTypeRecord = typeof ticketTypes.$inferSelect;
export type TicketRecord = typeof tickets.$inferSelect;
export type DiscordDirectoryRecord = typeof discordDirectory.$inferSelect;
export type TicketHubRecord = typeof ticketHubs.$inferSelect;
export type TicketEventRecord = typeof ticketEvents.$inferSelect;
export type TicketMessageRecord = typeof ticketMessages.$inferSelect;
export type FeedbackSettingsRecord = typeof feedbackSettings.$inferSelect;
export type FeedbackSubjectRecord = typeof feedbackSubjects.$inferSelect;
export type FeedbackSurveyRecord = typeof feedbackSurveys.$inferSelect;
export type FeedbackResponseRecord = typeof feedbackResponses.$inferSelect;

// ---------------------------------------------------------------- external API

export const projects = pgTable("projects", {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: varchar("slug", { length: 40 }).notNull().unique(),
    name: varchar("name", { length: 120 }).notNull(),
    description: varchar("description", { length: 2000 }),
    ...timestamps
});

export const scenes = pgTable(
    "scenes",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        projectId: uuid("project_id")
            .notNull()
            .references(() => projects.id, { onDelete: "cascade" }),
        number: integer("number").notNull(),
        title: varchar("title", { length: 120 }),
        description: varchar("description", { length: 2000 }),
        sortOrder: integer("sort_order").notNull().default(0),
        ...timestamps
    },
    (table) => [
        unique("scenes_project_number_unique").on(table.projectId, table.number),
        index("scenes_project_order_idx").on(table.projectId, table.sortOrder, table.number),
        check("scenes_number_positive", sql`${table.number} > 0`)
    ]
);

export const shotTombstones = pgTable(
    "shot_tombstones",
    {
        shotId: uuid("shot_id").primaryKey(),
        shotCode: varchar("shot_code", { length: 50 }).notNull(),
        projectId: uuid("project_id"),
        departmentId: uuid("department_id"),
        deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [index("shot_tombstones_deleted_idx").on(table.deletedAt)]
);

export const entityTypes = pgTable("entity_types", {
    id: varchar("id", { length: 32 }).primaryKey(),
    name: varchar("name", { length: 64 }).notNull(),
    allowedParents: text("allowed_parents")
        .array()
        .notNull()
        .default(sql`'{}'`),
    ...timestamps
});

export const entities = pgTable(
    "entities",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        projectId: uuid("project_id")
            .notNull()
            .references(() => projects.id, { onDelete: "cascade" }),
        entityTypeId: varchar("entity_type_id", { length: 32 })
            .notNull()
            .references(() => entityTypes.id, { onDelete: "restrict" }),
        parentId: uuid("parent_id").references((): AnyPgColumn => entities.id, { onDelete: "set null" }),
        name: varchar("name", { length: 160 }).notNull(),
        description: varchar("description", { length: 5000 }),
        data: jsonb("data")
            .$type<Record<string, unknown>>()
            .notNull()
            .default(sql`'{}'::jsonb`),
        legacySceneId: uuid("legacy_scene_id")
            .unique()
            .references(() => scenes.id, { onDelete: "set null" }),
        // bumped by the entities_touch trigger on every update; backs external API ETag
        version: integer("version").notNull().default(1),
        ...timestamps
    },
    (table) => [
        index("entities_project_type_idx").on(table.projectId, table.entityTypeId),
        index("entities_parent_idx").on(table.parentId),
        index("entities_updated_idx").on(table.updatedAt, table.id),
        uniqueIndex("entities_root_unique_idx")
            .on(table.projectId, table.entityTypeId, table.name)
            .where(sql`${table.parentId} IS NULL`),
        uniqueIndex("entities_child_unique_idx")
            .on(table.projectId, table.entityTypeId, table.parentId, table.name)
            .where(sql`${table.parentId} IS NOT NULL`)
    ]
);

export const entityTombstones = pgTable(
    "entity_tombstones",
    {
        entityId: uuid("entity_id").primaryKey(),
        projectId: uuid("project_id"),
        entityTypeId: varchar("entity_type_id", { length: 32 }),
        name: varchar("name", { length: 160 }).notNull(),
        deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [index("entity_tombstones_deleted_idx").on(table.deletedAt)]
);

export const projectUserPermissionOverrides = pgTable(
    "project_user_permission_overrides",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        projectId: uuid("project_id")
            .notNull()
            .references(() => projects.id, { onDelete: "cascade" }),
        userId: uuid("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
        allDepartments: boolean("all_departments"),
        browseDepartment: boolean("browse_department"),
        softLockExempt: boolean("soft_lock_exempt"),
        canDownload: boolean("can_download"),
        canUpload: boolean("can_upload"),
        canManageDependencies: boolean("can_manage_dependencies"),
        canCreateAssets: boolean("can_create_assets"),
        canManageTags: boolean("can_manage_tags"),
        canAssignAssets: boolean("can_assign_assets"),
        canSetReviewStatus: boolean("can_set_review_status"),
        canDelete: boolean("can_delete"),
        grantDepartments: text("grant_departments")
            .array()
            .notNull()
            .default(sql`'{}'`),
        denyDepartments: text("deny_departments")
            .array()
            .notNull()
            .default(sql`'{}'`),
        grantCollectionIds: text("grant_collection_ids")
            .array()
            .notNull()
            .default(sql`'{}'`),
        denyCollectionIds: text("deny_collection_ids")
            .array()
            .notNull()
            .default(sql`'{}'`),
        grantAssetIds: text("grant_asset_ids")
            .array()
            .notNull()
            .default(sql`'{}'`),
        denyAssetIds: text("deny_asset_ids")
            .array()
            .notNull()
            .default(sql`'{}'`),
        notes: varchar("notes", { length: 500 }),
        ...timestamps
    },
    (table) => [
        unique("project_user_perm_overrides_unique").on(table.projectId, table.userId),
        index("project_user_perm_overrides_project_idx").on(table.projectId),
        index("project_user_perm_overrides_user_idx").on(table.userId)
    ]
);

export const integrationClients = pgTable(
    "integration_clients",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        clientId: varchar("client_id", { length: 64 }).notNull().unique(),
        name: varchar("name", { length: 120 }).notNull(),
        ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "set null" }),
        kind: varchar("kind", { length: 16 }).$type<"confidential" | "public">().notNull().default("confidential"),
        secretHash: varchar("secret_hash", { length: 64 }),
        jwks: jsonb("jwks").$type<{ keys: Record<string, unknown>[] }>(),
        redirectUris: text("redirect_uris")
            .array()
            .notNull()
            .default(sql`'{}'`),
        allowedScopes: text("allowed_scopes")
            .array()
            .notNull()
            .default(sql`'{}'`),
        allowedGrants: text("allowed_grants")
            .array()
            .notNull()
            .default(sql`'{}'`),
        projectIds: uuid("project_ids")
            .array()
            .notNull()
            .default(sql`'{}'::uuid[]`),
        departmentIds: uuid("department_ids")
            .array()
            .notNull()
            .default(sql`'{}'::uuid[]`),
        isSandbox: boolean("is_sandbox").notNull().default(false),
        requireIfMatch: boolean("require_if_match").notNull().default(false),
        revokedAt: timestamp("revoked_at", { withTimezone: true }),
        dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
        ...timestamps
    },
    (table) => [index("integration_clients_owner_idx").on(table.ownerUserId)]
);

export const integrationApiKeys = pgTable(
    "integration_api_keys",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        clientId: uuid("client_id")
            .notNull()
            .references(() => integrationClients.id, { onDelete: "cascade" }),
        keyId: varchar("key_id", { length: 12 }).notNull().unique(),
        keyHash: varchar("key_hash", { length: 64 }).notNull(),
        label: varchar("label", { length: 80 }).notNull(),
        scopes: text("scopes").array().notNull(),
        cidrs: text("cidrs")
            .array()
            .notNull()
            .default(sql`'{}'`),
        expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
        lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
        revokedAt: timestamp("revoked_at", { withTimezone: true }),
        createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [index("integration_api_keys_client_idx").on(table.clientId)]
);

export const oidcSigningKeys = pgTable("oidc_signing_keys", {
    kid: varchar("kid", { length: 32 }).primaryKey(),
    alg: varchar("alg", { length: 8 }).notNull(),
    publicJwk: jsonb("public_jwk").$type<Record<string, unknown>>().notNull(),
    privateKeyEncrypted: text("private_key_encrypted").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // after this instant the key no longer signs but is still published for verification
    retireAt: timestamp("retire_at", { withTimezone: true }).notNull(),
    // after this instant the key is no longer published
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull()
});

export const oidcRefreshTokens = pgTable(
    "oidc_refresh_tokens",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        familyId: uuid("family_id").notNull(),
        tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
        clientId: uuid("client_id")
            .notNull()
            .references(() => integrationClients.id, { onDelete: "cascade" }),
        userId: uuid("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        scopes: text("scopes").array().notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        idleExpiresAt: timestamp("idle_expires_at", { withTimezone: true }).notNull(),
        absoluteExpiresAt: timestamp("absolute_expires_at", { withTimezone: true }).notNull(),
        usedAt: timestamp("used_at", { withTimezone: true }),
        revokedAt: timestamp("revoked_at", { withTimezone: true })
    },
    (table) => [index("oidc_refresh_tokens_family_idx").on(table.familyId), index("oidc_refresh_tokens_user_idx").on(table.userId)]
);

export const taskComments = pgTable(
    "task_comments",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        shotId: uuid("shot_id")
            .notNull()
            .references(() => shots.id, { onDelete: "cascade" }),
        authorUserId: uuid("author_user_id").references(() => users.id, { onDelete: "set null" }),
        authorClientId: uuid("author_client_id").references(() => integrationClients.id, { onDelete: "set null" }),
        authorName: varchar("author_name", { length: 80 }).notNull(),
        onBehalfOfExternalId: varchar("on_behalf_of_external_id", { length: 128 }),
        onBehalfOfName: varchar("on_behalf_of_name", { length: 80 }),
        body: varchar("body", { length: 4000 }).notNull(),
        source: varchar("source", { length: 16 }).$type<"stairway" | "external">().notNull().default("external"),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [index("task_comments_shot_idx").on(table.shotId, table.createdAt, table.id)]
);

export const externalUploads = pgTable(
    "external_uploads",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        ownerKey: varchar("owner_key", { length: 80 }).notNull(),
        ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "set null" }),
        ownerClientId: uuid("owner_client_id").references(() => integrationClients.id, { onDelete: "set null" }),
        shotId: uuid("shot_id").references(() => shots.id, { onDelete: "cascade" }),
        fileName: varchar("file_name", { length: 120 }).notNull(),
        contentType: varchar("content_type", { length: 127 }).notNull(),
        sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
        sha256: varchar("sha256", { length: 64 }),
        storageKey: varchar("storage_key", { length: 512 }).notNull(),
        status: varchar("status", { length: 16 })
            .$type<"pending" | "processing" | "ready" | "rejected" | "expired">()
            .notNull()
            .default("pending"),
        rejectionReason: varchar("rejection_reason", { length: 32 }),
        attachedAt: timestamp("attached_at", { withTimezone: true }),
        expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
        ...timestamps
    },
    (table) => [
        index("external_uploads_owner_idx").on(table.ownerKey, table.status),
        index("external_uploads_expiry_idx").on(table.expiresAt)
    ]
);

export const taskPreviews = pgTable(
    "task_previews",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        shotId: uuid("shot_id")
            .notNull()
            .references(() => shots.id, { onDelete: "cascade" }),
        uploadId: uuid("upload_id")
            .notNull()
            .unique()
            .references(() => externalUploads.id, { onDelete: "cascade" }),
        commentId: uuid("comment_id").references(() => taskComments.id, { onDelete: "set null" }),
        kind: varchar("kind", { length: 16 }).$type<"image" | "video" | "document">().notNull(),
        fileName: varchar("file_name", { length: 120 }).notNull(),
        contentType: varchar("content_type", { length: 127 }).notNull(),
        sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
        sha256: varchar("sha256", { length: 64 }),
        storageKey: varchar("storage_key", { length: 512 }).notNull(),
        uploadedByUserId: uuid("uploaded_by_user_id").references(() => users.id, { onDelete: "set null" }),
        uploadedByClientId: uuid("uploaded_by_client_id").references(() => integrationClients.id, { onDelete: "set null" }),
        uploadedByName: varchar("uploaded_by_name", { length: 80 }).notNull(),
        onBehalfOfExternalId: varchar("on_behalf_of_external_id", { length: 128 }),
        onBehalfOfName: varchar("on_behalf_of_name", { length: 80 }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [index("task_previews_shot_idx").on(table.shotId, table.createdAt, table.id)]
);

export const idempotencyRecords = pgTable(
    "idempotency_records",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        principalKey: varchar("principal_key", { length: 80 }).notNull(),
        idempotencyKey: varchar("idempotency_key", { length: 64 }).notNull(),
        requestHash: varchar("request_hash", { length: 64 }).notNull(),
        state: varchar("state", { length: 12 }).$type<"pending" | "done">().notNull().default("pending"),
        responseStatus: integer("response_status"),
        responseBody: jsonb("response_body").$type<unknown>(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        expiresAt: timestamp("expires_at", { withTimezone: true }).notNull()
    },
    (table) => [
        unique("idempotency_principal_key_unique").on(table.principalKey, table.idempotencyKey),
        index("idempotency_expiry_idx").on(table.expiresAt)
    ]
);

export const externalAuditLog = pgTable(
    "external_audit_log",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        principalKind: varchar("principal_kind", { length: 16 }).notNull(),
        principalId: varchar("principal_id", { length: 64 }).notNull(),
        clientId: uuid("client_id"),
        action: varchar("action", { length: 64 }).notNull(),
        targetType: varchar("target_type", { length: 32 }),
        targetId: varchar("target_id", { length: 64 }),
        ip: varchar("ip", { length: 64 }),
        requestId: varchar("request_id", { length: 128 }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
    },
    (table) => [
        index("external_audit_created_idx").on(table.createdAt),
        index("external_audit_client_idx").on(table.clientId, table.createdAt)
    ]
);

export const webhookSubscriptions = pgTable(
    "webhook_subscriptions",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        clientId: uuid("client_id")
            .notNull()
            .references(() => integrationClients.id, { onDelete: "cascade" }),
        url: varchar("url", { length: 2048 }).notNull(),
        secretEncrypted: text("secret_encrypted").notNull(),
        events: text("events").array().notNull(),
        isActive: boolean("is_active").notNull().default(true),
        consecutiveFailures: integer("consecutive_failures").notNull().default(0),
        disabledAt: timestamp("disabled_at", { withTimezone: true }),
        ...timestamps
    },
    (table) => [index("webhook_subscriptions_client_idx").on(table.clientId)]
);

export const webhookDeliveries = pgTable(
    "webhook_deliveries",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        subscriptionId: uuid("subscription_id")
            .notNull()
            .references(() => webhookSubscriptions.id, { onDelete: "cascade" }),
        eventId: uuid("event_id").notNull(),
        eventType: varchar("event_type", { length: 48 }).notNull(),
        payload: jsonb("payload").$type<unknown>().notNull(),
        status: varchar("status", { length: 12 }).$type<"pending" | "delivered" | "failed">().notNull().default("pending"),
        attempts: integer("attempts").notNull().default(0),
        nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
        lastError: varchar("last_error", { length: 200 }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        deliveredAt: timestamp("delivered_at", { withTimezone: true })
    },
    (table) => [index("webhook_deliveries_due_idx").on(table.status, table.nextAttemptAt)]
);

export type ProjectRecord = typeof projects.$inferSelect;
export type SceneRecord = typeof scenes.$inferSelect;
export type EntityTypeRecord = typeof entityTypes.$inferSelect;
export type EntityRecord = typeof entities.$inferSelect;
export type EntityTombstoneRecord = typeof entityTombstones.$inferSelect;
export type ProjectUserPermissionOverrideRecord = typeof projectUserPermissionOverrides.$inferSelect;
export type IntegrationClientRecord = typeof integrationClients.$inferSelect;
export type IntegrationApiKeyRecord = typeof integrationApiKeys.$inferSelect;
export type OidcSigningKeyRecord = typeof oidcSigningKeys.$inferSelect;
export type OidcRefreshTokenRecord = typeof oidcRefreshTokens.$inferSelect;
export type TaskCommentRecord = typeof taskComments.$inferSelect;
export type ExternalUploadRecord = typeof externalUploads.$inferSelect;
export type TaskPreviewRecord = typeof taskPreviews.$inferSelect;
export type WebhookSubscriptionRecord = typeof webhookSubscriptions.$inferSelect;
export type WebhookDeliveryRecord = typeof webhookDeliveries.$inferSelect;
