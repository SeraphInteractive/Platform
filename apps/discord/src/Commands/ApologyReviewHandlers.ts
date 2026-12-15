import {
    ActionRowBuilder,
    ApplicationIntegrationType,
    ButtonBuilder,
    ButtonStyle,
    type Client,
    InteractionContextType,
    MessageFlags,
    ModalBuilder,
    PermissionFlagsBits,
    SlashCommandBuilder,
    TextInputBuilder,
    TextInputStyle,
    type ButtonInteraction,
    type ChatInputCommandInteraction,
    type ModalSubmitInteraction,
    type SendableChannels,
    type User
} from "discord.js";
import { Accent, asEdit, card, notice, plain, quote, type V2Message } from "../Discord/Ui.js";
import { isLeadership, studioRoles } from "../Services/StudioRoles.js";
import { ChannelPurpose } from "../State/SettingsStore.js";
import type { BotContext, ComponentHandler, SlashCommand } from "./Command.js";

const defaultWebAppUrl = "https://dev-app.projectstairway.net";

function rulesUrl(webAppUrl?: string): string {
    return `${(webAppUrl ?? defaultWebAppUrl).replace(/\/+$/u, "")}/rules`;
}

function peopleUrl(webAppUrl?: string): string {
    return `${(webAppUrl ?? defaultWebAppUrl).replace(/\/+$/u, "")}/studio/people`;
}

async function postApologyReviewCard(client: Client, context: BotContext, user: User, apologyText: string): Promise<void> {
    const modChannelId = context.settings.channel(ChannelPurpose.ModerationLogs);
    if (modChannelId === undefined) {
        return;
    }
    const ch = await client.channels.fetch(modChannelId).catch(() => null);
    if (ch === null || !ch.isSendable() || ch.isDMBased()) {
        return;
    }
    const approveButton = new ButtonBuilder()
        .setCustomId(`apology_decision:approve:${user.id}`)
        .setLabel("Approve & Unban")
        .setStyle(ButtonStyle.Success);
    const rejectButton = new ButtonBuilder()
        .setCustomId(`apology_decision:reject:${user.id}`)
        .setLabel("Reject Apology")
        .setStyle(ButtonStyle.Danger);

    await (ch as SendableChannels).send(
        card(
            Accent.Amber,
            [
                "## Ban Apology Review Request",
                `**User:** <@${user.id}> (${plain(user.tag ?? user.username)})\n` +
                    `**User ID:** \`${user.id}\`\n` +
                    `**Submitted:** <t:${Math.floor(Date.now() / 1000)}:f>`,
                `**Apology statement:**\n${quote(apologyText, 1400)}`
            ],
            {
                actions: [approveButton, rejectButton],
                link: { label: "Manage People", url: peopleUrl(context.configuration.webAppUrl) }
            }
        )
    );
}

export const banApologyCommand: SlashCommand = {
    definition: new SlashCommandBuilder()
        .setName("ban-apology")
        .setDescription("Submit a ban apology review request if you were banned from Project Stairway")
        .setContexts(InteractionContextType.BotDM, InteractionContextType.Guild)
        .setIntegrationTypes(ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall)
        .addStringOption((option) =>
            option
                .setName("apology")
                .setDescription("Your apology statement and commitment to follow community rules")
                .setRequired(true)
                .setMinLength(20)
                .setMaxLength(1500)
        )
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction, context: BotContext): Promise<void> {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const respond = async (payload: V2Message): Promise<void> => {
            if (typeof interaction.editReply === "function") {
                await interaction.editReply(asEdit(payload));
            } else {
                await interaction.reply(payload);
            }
        };

        const apologyText = interaction.options.getString("apology", true).trim();
        const guild =
            interaction.client.guilds.cache.get(context.configuration.guildId) ??
            (await interaction.client.guilds.fetch(context.configuration.guildId).catch(() => null));

        if (guild === null) {
            await respond(notice("Server could not be reached.", Accent.Crimson));
            return;
        }

        const isBannedOnDiscord = await guild.bans
            .fetch(interaction.user.id)
            .then(() => true)
            .catch(() => false);
        if (!isBannedOnDiscord) {
            await respond(notice("You are not currently banned from the server.", Accent.Amber));
            return;
        }

        const record = context.warnings.getRecord(interaction.user.id);
        if (record === undefined || record.offenceLevel < 3) {
            await respond(notice("Only members with an active ban can submit an apology review.", Accent.Amber));
            return;
        }

        if (record.apology.status === "pending") {
            await respond(notice("You already have an apology review pending supervisor evaluation.", Accent.Amber));
            return;
        }

        try {
            context.warnings.submitApology(interaction.user.id, apologyText);
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : "Failed to submit apology.";
            await respond(notice(msg, Accent.Crimson));
            return;
        }

        await respond(
            card(
                Accent.Emerald,
                [
                    "## Ban Apology Submitted",
                    "Your apology has been forwarded to the Project Stairway supervisor team for review.\n" +
                        "You will receive a direct message when a decision has been reached."
                ],
                { ephemeral: true }
            )
        );

        await postApologyReviewCard(interaction.client, context, interaction.user, apologyText);
    }
};

function isStaffMember(interaction: ButtonInteraction): boolean {
    if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
        return true;
    }
    const member = interaction.member;
    if (member !== null && "roles" in member && member.roles && "cache" in member.roles) {
        return member.roles.cache.some((role: { name: string }) => {
            const studio = studioRoles.find((r) => r.name === role.name);
            return studio !== undefined && isLeadership(studio.tier);
        });
    }
    return false;
}

export const apologyRequestButtonHandler: ComponentHandler = {
    prefix: "apology_request",
    async handle(interaction: ButtonInteraction, context: BotContext): Promise<void> {
        const guild =
            interaction.client.guilds.cache.get(context.configuration.guildId) ??
            (await interaction.client.guilds.fetch(context.configuration.guildId).catch(() => null));
        const isBannedOnDiscord =
            guild !== null &&
            (await guild.bans
                .fetch(interaction.user.id)
                .then(() => true)
                .catch(() => false));
        if (!isBannedOnDiscord) {
            await interaction.reply(notice("You are not currently banned from the server.", Accent.Amber));
            return;
        }

        const record = context.warnings.getRecord(interaction.user.id);
        if (record === undefined || record.offenceLevel < 3) {
            await interaction.reply(notice("Only members with an active ban can request an apology review.", Accent.Amber));
            return;
        }

        if (record.apology.status === "pending") {
            await interaction.reply(notice("You already have an apology review pending supervisor evaluation.", Accent.Amber));
            return;
        }

        const modal = new ModalBuilder()
            .setCustomId("apology_modal")
            .setTitle("Ban Apology Review Request")
            .addComponents(
                new ActionRowBuilder<TextInputBuilder>().addComponents(
                    new TextInputBuilder()
                        .setCustomId("apology_text")
                        .setLabel("Your Apology & Explanation")
                        .setStyle(TextInputStyle.Paragraph)
                        .setPlaceholder("Explain why you broke rules, apologize, and commit to following community standards...")
                        .setRequired(true)
                        .setMinLength(20)
                        .setMaxLength(1500)
                )
            );

        await interaction.showModal(modal);
    }
};

export const apologyModalHandler: ComponentHandler = {
    prefix: "apology_modal",
    async handle(interaction: ModalSubmitInteraction, context: BotContext): Promise<void> {
        const apologyText = interaction.fields.getTextInputValue("apology_text").trim();
        const guild =
            interaction.client.guilds.cache.get(context.configuration.guildId) ??
            (await interaction.client.guilds.fetch(context.configuration.guildId).catch(() => null));
        const isBannedOnDiscord =
            guild !== null &&
            (await guild.bans
                .fetch(interaction.user.id)
                .then(() => true)
                .catch(() => false));
        if (!isBannedOnDiscord) {
            await interaction.reply(notice("You are not currently banned from the server.", Accent.Amber));
            return;
        }

        try {
            context.warnings.submitApology(interaction.user.id, apologyText);
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : "Failed to submit apology.";
            await interaction.reply(notice(msg, Accent.Crimson));
            return;
        }

        await interaction.reply(
            card(
                Accent.Emerald,
                [
                    "## Ban Apology Submitted",
                    "Your ban apology has been forwarded to the Project Stairway supervisor team for review.\n" +
                        "You will receive a direct message when a decision is made."
                ],
                { ephemeral: true }
            )
        );

        await postApologyReviewCard(interaction.client, context, interaction.user, apologyText);
    }
};

export const apologyDecisionButtonHandler: ComponentHandler = {
    prefix: "apology_decision",
    async handle(interaction: ButtonInteraction, context: BotContext): Promise<void> {
        if (!isStaffMember(interaction)) {
            await interaction.reply(notice("Only department supervisors and administrators can review ban apologies.", Accent.Crimson));
            return;
        }

        const parts = interaction.customId.split(":");
        const action = parts[1];
        const targetUserId = parts[2];

        if (targetUserId === undefined || (action !== "approve" && action !== "reject")) {
            await interaction.reply(notice("Invalid apology review payload.", Accent.Crimson));
            return;
        }

        await interaction.deferUpdate();

        const guild =
            interaction.client.guilds.cache.get(context.configuration.guildId) ??
            (await interaction.client.guilds.fetch(context.configuration.guildId).catch(() => null));

        const targetUser = await interaction.client.users.fetch(targetUserId).catch(() => null);

        if (action === "approve") {
            const isBannedOnDiscord =
                guild !== null &&
                (await guild.bans
                    .fetch(targetUserId)
                    .then(() => true)
                    .catch(() => false));
            if (!isBannedOnDiscord) {
                await interaction.followUp(notice("User is not currently banned on Discord.", Accent.Amber));
                return;
            }

            try {
                context.warnings.reviewApology(targetUserId, true, interaction.user.id);
            } catch (error: unknown) {
                const msg = error instanceof Error ? error.message : "Failed to approve apology.";
                await interaction.followUp(notice(msg, Accent.Crimson));
                return;
            }

            if (guild !== null) {
                await guild.bans.remove(targetUserId, `Ban apology approved by ${interaction.user.tag}`).catch(() => undefined);
            }

            const rules = rulesUrl(context.configuration.webAppUrl);
            // notify target user in DM
            if (targetUser !== null) {
                await targetUser
                    .send(
                        card(
                            Accent.Emerald,
                            [
                                "## Ban Apology Approved - Welcome Back",
                                `Your ban apology has been reviewed and **APPROVED** by <@${interaction.user.id}>.\n\n` +
                                    "Your offences and warnings have been **automatically reset**.\n" +
                                    `Please review our [Discord Rules](${rules}) before returning to chat.`
                            ],
                            { link: { label: "Discord Rules", url: rules } }
                        )
                    )
                    .catch(() => undefined);
            }

            await interaction.editReply(
                asEdit(
                    card(
                        Accent.Emerald,
                        [
                            "## Ban Apology Review - APPROVED",
                            `**User:** <@${targetUserId}>\n` +
                                `**Reviewed By:** <@${interaction.user.id}>\n` +
                                "**Result:** User was unbanned and offences were reset to 0.\n" +
                                `**Reviewed:** <t:${Math.floor(Date.now() / 1000)}:R>`
                        ],
                        { link: { label: "Manage People", url: peopleUrl(context.configuration.webAppUrl) } }
                    )
                )
            );
        } else {
            try {
                context.warnings.reviewApology(targetUserId, false, interaction.user.id);
            } catch (error: unknown) {
                const msg = error instanceof Error ? error.message : "Failed to reject apology.";
                await interaction.followUp(notice(msg, Accent.Crimson));
                return;
            }

            // notify target user in DM
            if (targetUser !== null) {
                await targetUser
                    .send(
                        card(Accent.Crimson, [
                            "## Ban Apology Rejected",
                            "Your ban apology review was evaluated by the supervisor team and **REJECTED**.\n" +
                                "Your server ban remains in effect."
                        ])
                    )
                    .catch(() => undefined);
            }

            await interaction.editReply(
                asEdit(
                    card(
                        Accent.Crimson,
                        [
                            "## Ban Apology Review - REJECTED",
                            `**User:** <@${targetUserId}>\n` +
                                `**Reviewed By:** <@${interaction.user.id}>\n` +
                                "**Result:** Apology was rejected. Ban remains in effect.\n" +
                                `**Reviewed:** <t:${Math.floor(Date.now() / 1000)}:R>`
                        ],
                        { link: { label: "Manage People", url: peopleUrl(context.configuration.webAppUrl) } }
                    )
                )
            );
        }
    }
};
