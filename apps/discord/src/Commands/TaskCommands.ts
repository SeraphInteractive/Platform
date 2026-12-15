import {
    departmentDefinitions,
    DifficultyTier,
    ReviewDecision,
    Role,
    ShotStatus,
    shotTypeToDepartment,
    type ShotDetailDto
} from "@platform/contracts";
import {
    ChannelType,
    LabelBuilder,
    MessageFlags,
    ModalBuilder,
    SlashCommandBuilder,
    TextInputBuilder,
    TextInputStyle,
    type AutocompleteInteraction,
    type ButtonInteraction,
    type ChatInputCommandInteraction,
    type ModalSubmitInteraction
} from "discord.js";
import { Accent, asEdit, capitalize, card, notice, plain, text, when } from "../Discord/Ui.js";
import { claimButtonPrefix, deliverableLinks, deliverablesButtonPrefix, reviewButtonPrefix, reviewOutcome } from "../Views/TaskViews.js";
import {
    actingAs,
    hasAtLeast,
    UserFacingError,
    type BotContext,
    type ComponentHandler,
    type ComponentInteraction,
    type SlashCommand
} from "./Command.js";

const reviewModalPrefix = "review-modal";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const defaultWebAppUrl = "https://dev-app.projectstairway.net";

function taskPageUrl(code: string, webAppUrl?: string): string {
    const base = (webAppUrl ?? defaultWebAppUrl).replace(/\/+$/u, "");
    return `${base}/grabbox/${encodeURIComponent(code)}`;
}

function grabboxUrl(webAppUrl?: string): string {
    return `${(webAppUrl ?? defaultWebAppUrl).replace(/\/+$/u, "")}/grabbox`;
}

async function resolveShotTarget(
    interaction: ChatInputCommandInteraction,
    context: BotContext,
    taskOption?: string | null
): Promise<ShotDetailDto> {
    const raw = taskOption?.trim();
    if (raw) {
        if (uuidPattern.test(raw)) {
            return context.api.getShot(raw);
        }
        // direct lookup by shot code avoids paginating all shots
        const byCode = await context.api.getShotByCode(raw);
        if (byCode === null) {
            throw new UserFacingError(`No task found matching "${raw}".`);
        }
        return context.api.getShot(byCode.id);
    }
    const channel = interaction.channel;
    const inForum = channel !== null && channel.isThread() && channel.parent?.type === ChannelType.GuildForum;
    const shotId = inForum ? await context.forum.resolveShotFor(channel.id) : undefined;
    if (shotId === undefined) {
        throw new UserFacingError("Specify a task code (e.g. /take-task task:SC01_A1B2) or run this inside a task post.");
    }
    return context.api.getShot(shotId);
}

export const takeTaskCommand: SlashCommand = {
    definition: new SlashCommandBuilder()
        .setName("take-task")
        .setDescription("Claim the task in this post or by code")
        .addStringOption((option) =>
            option
                .setName("task")
                .setDescription("Task code (e.g. SC01_A1B2), defaults to current post")
                .setMaxLength(50)
                .setAutocomplete(true)
        )
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction, context: BotContext): Promise<void> {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const target = await resolveShotTarget(interaction, context, interaction.options.getString("task"));
        if (target.status !== ShotStatus.Available) {
            throw new UserFacingError(`Task ${target.shotCode} is ${target.status} and cannot be claimed.`);
        }
        const shot = await actingAs(interaction, context).claimShot(target.id);
        const url = taskPageUrl(shot.shotCode, context.configuration.webAppUrl);
        const due = shot.deadlineAt === null ? "" : ` Due ${when(shot.deadlineAt, "f")} (${when(shot.deadlineAt)}).`;
        await interaction.editReply(
            asEdit(
                card(
                    Accent.Emerald,
                    [
                        "## Task Claimed",
                        `[${plain(shot.shotCode, 50)}](${url}) - **${plain(shot.title, 120)}** is yours.${due}`,
                        "-# Upload deliverables from the Grab-Box task page or Blender Sync when ready."
                    ],
                    { ephemeral: true, link: { label: "Open Task", url } }
                )
            )
        );
    },
    async autocomplete(interaction: AutocompleteInteraction, context: BotContext): Promise<void> {
        const focused = interaction.options.getFocused().toLowerCase();
        try {
            const shots = typeof context.api.searchShots === "function" ? await context.api.searchShots({ q: focused, limit: 10 }) : [];
            const matches = shots
                .filter((s) => s.shotCode.toLowerCase().includes(focused) || s.title.toLowerCase().includes(focused))
                .slice(0, 10)
                .map((s) => ({ name: `[${s.shotCode}] ${s.title}`.slice(0, 100), value: s.id }));
            await interaction.respond(matches);
        } catch {
            await interaction.respond([]);
        }
    }
};

export const releaseTaskCommand: SlashCommand = {
    definition: new SlashCommandBuilder()
        .setName("release-task")
        .setDescription("Give up your claim on the task in this post or by code")
        .addStringOption((option) =>
            option
                .setName("task")
                .setDescription("Task code (e.g. SC01_A1B2), defaults to current post")
                .setMaxLength(50)
                .setAutocomplete(true)
        )
        .addStringOption((option) => option.setName("reason").setDescription("Optional note for the team").setMaxLength(500))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction, context: BotContext): Promise<void> {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const shot = await resolveShotTarget(interaction, context, interaction.options.getString("task"));
        if (shot.status === ShotStatus.Approved) {
            throw new UserFacingError("This task is already completed and cannot be released.");
        }
        if (shot.status !== ShotStatus.Claimed) {
            throw new UserFacingError("Only claimed tasks can be released.");
        }
        const me = await actingAs(interaction, context).me();
        const isClaimant = shot.claimer?.id === me.id;
        const isAdmin = hasAtLeast(me.role, Role.Admin);
        const deptSlug = shotTypeToDepartment[shot.shotType];
        const deptDef = departmentDefinitions.find((d) => d.slug === deptSlug);
        const isDeptSupervisor =
            hasAtLeast(me.role, Role.Supervisor) &&
            deptDef !== undefined &&
            me.specialties.some((s) => deptDef.supervisorSpecialties.includes(s));
        if (!isClaimant && !isAdmin && !isDeptSupervisor) {
            throw new UserFacingError("Only the task claimant, department supervisors, or admins can release this task.");
        }
        await actingAs(interaction, context).releaseShot(shot.id, interaction.options.getString("reason")?.trim() ?? null);
        const url = taskPageUrl(shot.shotCode, context.configuration.webAppUrl);
        await interaction.editReply(
            asEdit(
                card(Accent.Amber, ["## Task Released", `[${plain(shot.shotCode, 50)}](${url}) is open for someone else again.`], {
                    ephemeral: true,
                    link: { label: "Open Task", url }
                })
            )
        );
    },
    async autocomplete(interaction: AutocompleteInteraction, context: BotContext): Promise<void> {
        const focused = interaction.options.getFocused().toLowerCase();
        try {
            const shots = typeof context.api.searchShots === "function" ? await context.api.searchShots({ q: focused, limit: 10 }) : [];
            const matches = shots
                .filter((s) => s.shotCode.toLowerCase().includes(focused) || s.title.toLowerCase().includes(focused))
                .slice(0, 10)
                .map((s) => ({ name: `[${s.shotCode}] ${s.title}`.slice(0, 100), value: s.id }));
            await interaction.respond(matches);
        } catch {
            await interaction.respond([]);
        }
    }
};

export const availableTasksCommand: SlashCommand = {
    definition: new SlashCommandBuilder()
        .setName("available-tasks")
        .setDescription("View all tasks currently available in the grab-box")
        .addStringOption((option) =>
            option
                .setName("difficulty")
                .setDescription("Filter by difficulty tier")
                .setRequired(false)
                .addChoices(
                    { name: "Easy (5 days)", value: DifficultyTier.Easy },
                    { name: "Medium (7 days)", value: DifficultyTier.Medium },
                    { name: "Hard (10 days)", value: DifficultyTier.Hard },
                    { name: "Complex (14 days)", value: DifficultyTier.Complex }
                )
        )
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction, context: BotContext): Promise<void> {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const difficulty = interaction.options.getString("difficulty") as DifficultyTier | null;
        const allShots = await context.api.listAllShots();
        const available = allShots.filter(
            (shot) => shot.status === ShotStatus.Available && (difficulty === null || shot.difficultyTier === difficulty)
        );

        const webAppUrl = context.configuration.webAppUrl;
        if (available.length === 0) {
            await interaction.editReply(
                asEdit(
                    card(
                        Accent.Slate,
                        [
                            "## Available Tasks",
                            difficulty
                                ? `No available **${difficulty}** tasks in the grab-box right now.`
                                : "No available tasks in the grab-box right now."
                        ],
                        { ephemeral: true, link: { label: "Open Grab-Box", url: grabboxUrl(webAppUrl) } }
                    )
                )
            );
            return;
        }

        const lines = available.slice(0, 15).map((shot) => {
            const threadId = context.forum.threadFor(shot.id);
            const destination =
                threadId !== undefined ? `<#${threadId}>` : shot.sceneNumber === null ? "Entity Task" : `Scene ${shot.sceneNumber}`;
            return `• [${plain(shot.shotCode, 50)}](${taskPageUrl(shot.shotCode, webAppUrl)}) - **${plain(shot.title, 80)}** (${capitalize(shot.difficultyTier)}) · ${destination}`;
        });

        const overflow = available.length > 15 ? `\n\n-# ...and ${available.length - 15} more available tasks.` : "";
        await interaction.editReply(
            asEdit(
                card(
                    Accent.Cyan,
                    [
                        `## Available Tasks (${available.length})`,
                        `${lines.join("\n")}${overflow}`,
                        "-# Use `/take-task` in a task post or claim directly on the Grab-Box."
                    ],
                    { ephemeral: true, link: { label: "Open Grab-Box", url: grabboxUrl(webAppUrl) } }
                )
            )
        );
    }
};

export const reviewButtonHandler: ComponentHandler = {
    prefix: reviewButtonPrefix,
    async handle(interaction: ComponentInteraction): Promise<void> {
        if (!interaction.isButton()) {
            return;
        }
        const button: ButtonInteraction = interaction;
        const [, submissionId, decision] = button.customId.split(":");
        if (
            submissionId === undefined ||
            !uuidPattern.test(submissionId) ||
            !Object.values(ReviewDecision).includes(decision as ReviewDecision)
        ) {
            return;
        }
        const approving = decision === ReviewDecision.Approved;
        const notes = new TextInputBuilder()
            .setCustomId("notes")
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(2000)
            .setRequired(!approving)
            .setPlaceholder(approving ? "Optional" : "What needs to change?");
        await button.showModal(
            new ModalBuilder()
                .setCustomId(`${reviewModalPrefix}:${submissionId}:${decision}`)
                .setTitle(approving ? "Approve submission" : "Request changes")
                .addLabelComponents(
                    new LabelBuilder().setLabel(approving ? "Notes for the contributor" : "Feedback").setTextInputComponent(notes)
                )
        );
    }
};

export const reviewModalHandler: ComponentHandler = {
    prefix: reviewModalPrefix,
    async handle(interaction: ComponentInteraction, context: BotContext): Promise<void> {
        if (!interaction.isModalSubmit()) {
            return;
        }
        const modal: ModalSubmitInteraction = interaction;
        const [, submissionId, rawDecision] = modal.customId.split(":");
        const decision = rawDecision as ReviewDecision;
        if (submissionId === undefined || !uuidPattern.test(submissionId) || !Object.values(ReviewDecision).includes(decision)) {
            return;
        }
        const notes = modal.fields.getTextInputValue("notes").trim();
        if (modal.isFromMessage()) {
            // acknowledge interaction immediately to avoid 3-second discord 10062 timeout
            await modal.deferUpdate();
            await actingAs(modal, context).reviewSubmission(submissionId, decision, notes.length === 0 ? null : notes);
            const existing = modal.message.components[0];
            await modal.editReply({
                components:
                    existing === undefined
                        ? [text(reviewOutcome(decision, modal.user.id))]
                        : [existing.toJSON(), text(reviewOutcome(decision, modal.user.id))],
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: { parse: [] }
            });
            return;
        }
        // acknowledge interaction immediately to avoid 3-second discord 10062 timeout
        await modal.deferReply({ flags: MessageFlags.Ephemeral });
        await actingAs(modal, context).reviewSubmission(submissionId, decision, notes.length === 0 ? null : notes);
        await modal.editReply(asEdit(notice("Review saved.", Accent.Emerald)));
    }
};

export const deliverablesButtonHandler: ComponentHandler = {
    prefix: deliverablesButtonPrefix,
    async handle(interaction: ComponentInteraction, context: BotContext): Promise<void> {
        if (!interaction.isButton()) {
            return;
        }
        const [, shotId, submissionId] = interaction.customId.split(":");
        if (shotId === undefined || submissionId === undefined || !uuidPattern.test(shotId) || !uuidPattern.test(submissionId)) {
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const shot = await actingAs(interaction, context).getShot(shotId);
        await interaction.editReply(asEdit(deliverableLinks(shot, submissionId, context.configuration.webAppUrl)));
    }
};

export const claimTaskButtonHandler: ComponentHandler = {
    prefix: claimButtonPrefix,
    async handle(interaction: ComponentInteraction, context: BotContext): Promise<void> {
        if (!interaction.isButton()) {
            return;
        }
        const [, shotId] = interaction.customId.split(":");
        if (shotId === undefined || !uuidPattern.test(shotId)) {
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const shot = await actingAs(interaction, context).claimShot(shotId);
        const url = taskPageUrl(shot.shotCode, context.configuration.webAppUrl);
        const due = shot.deadlineAt === null ? "" : ` Due ${when(shot.deadlineAt, "f")} (${when(shot.deadlineAt)}).`;
        await interaction.editReply(
            asEdit(
                card(
                    Accent.Emerald,
                    [
                        "## Task Claimed",
                        `[${plain(shot.shotCode, 50)}](${url}) - **${plain(shot.title, 120)}** is yours.${due}`,
                        "-# Upload deliverables from the Grab-Box task page or Blender Sync when ready."
                    ],
                    { ephemeral: true, link: { label: "Open Task", url } }
                )
            )
        );
    }
};
