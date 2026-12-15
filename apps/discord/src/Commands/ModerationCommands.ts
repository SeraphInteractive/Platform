import { Role } from "@platform/contracts";
import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { Accent, asEdit, card } from "../Discord/Ui.js";
import { actingAs, requirePlatformRole, UserFacingError, type BotContext, type SlashCommand } from "./Command.js";

const defaultWebAppUrl = "https://dev-app.projectstairway.net";

export const blacklistCommand: SlashCommand = {
    definition: new SlashCommandBuilder()
        .setName("blacklist")
        .setDescription("Ban or unban someone from voting (supervisors)")
        .addStringOption((option) =>
            option
                .setName("action")
                .setDescription("What to do")
                .setRequired(true)
                .addChoices({ name: "Ban from voting", value: "ban" }, { name: "Lift ban", value: "unban" })
        )
        .addUserOption((option) => option.setName("user").setDescription("Member to act on"))
        .addStringOption((option) => option.setName("discord_id").setDescription("Discord ID, for people who left the server"))
        .addStringOption((option) => option.setName("reason").setDescription("Why (shown to staff)").setMaxLength(500))
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction, context: BotContext): Promise<void> {
        const target = interaction.options.getUser("user")?.id ?? interaction.options.getString("discord_id")?.trim();
        if (target === undefined || !/^\d{17,20}$/u.test(target)) {
            throw new UserFacingError("Pick a member or give a valid Discord ID.");
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await requirePlatformRole(interaction, context, Role.Supervisor);
        const api = actingAs(interaction, context);
        const ban = interaction.options.getString("action", true) === "ban";
        const user = ban ? await api.blacklist(target, interaction.options.getString("reason")) : await api.reinstate(target);
        const base = (context.configuration.webAppUrl ?? defaultWebAppUrl).replace(/\/+$/u, "");
        await interaction.editReply(
            asEdit(
                card(
                    ban ? Accent.Crimson : Accent.Emerald,
                    [
                        ban ? "## Voting Ban Applied" : "## Voting Access Restored",
                        ban
                            ? `<@${user.discordId}> can no longer vote. Their existing ballots no longer count.`
                            : `<@${user.discordId}> can vote again.`
                    ],
                    { ephemeral: true, link: { label: "Manage People", url: `${base}/studio/people` } }
                )
            )
        );
    }
};
