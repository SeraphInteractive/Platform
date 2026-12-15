import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { Accent, card, when } from "../Discord/Ui.js";
import { ChannelPurpose } from "../State/SettingsStore.js";
import { requireManageGuild, type BotContext, type SlashCommand } from "./Command.js";

const defaultWebAppUrl = "https://dev-app.projectstairway.net";

const helpText = [
    "## Commands",
    "**Voting**",
    "`/rounds` · `/round` · `/entries` · `/leaderboard` · `/results` · `/telemetry`",
    "**Tasks & Grab-Box**",
    "`/available-tasks` · `/take-task` · `/release-task`",
    "**Staff & Production**",
    "`/blacklist` · `/mod-status` · `/ticket`",
    "**Personal**",
    "`/reminder set` · `/reminder list` · `/reminder cancel` · `/ban-apology`",
    "**Server Administration**",
    "`/bot-setup` · `/set-announcements` · `/test-logs` · `/sync-roles` · `/bot-status` · `/help` · `/docs`"
].join("\n");

const docsText = [
    "## How Voting Works",
    "**Binary rounds** have two options. Each ballot is one vote, and results show each option's share.",
    "**Ranked choice rounds** take your top three: 3 points for first, 2 for second, 1 for third. Scores are smoothed so an entry with only a few votes cannot jump to the top.",
    "**Fair play.** Accounts caught botting or brigading are banned from voting and their ballots stop counting. Entries under a suspected raid are pulled from the ballot until staff review them."
].join("\n\n");

function baseUrl(webAppUrl?: string): string {
    return (webAppUrl ?? defaultWebAppUrl).replace(/\/+$/u, "");
}

export const helpCommand: SlashCommand = {
    definition: new SlashCommandBuilder().setName("help").setDescription("List the bot's commands").toJSON(),
    async execute(interaction: ChatInputCommandInteraction, context: BotContext): Promise<void> {
        const base = baseUrl(context.configuration.webAppUrl);
        await interaction.reply(
            card(Accent.Cyan, [helpText], {
                ephemeral: true,
                link: { label: "Open Platform", url: base }
            })
        );
    }
};

export const docsCommand: SlashCommand = {
    definition: new SlashCommandBuilder().setName("docs").setDescription("How voting and scoring work").toJSON(),
    async execute(interaction: ChatInputCommandInteraction, context: BotContext): Promise<void> {
        const base = baseUrl(context.configuration.webAppUrl);
        await interaction.reply(
            card(Accent.Cyan, [docsText], {
                link: { label: "Full Guidelines", url: `${base}/guidelines` }
            })
        );
    }
};

export const statusCommand: SlashCommand = {
    definition: new SlashCommandBuilder()
        .setName("bot-status")
        .setDescription("Check the bot's connection to Discord and the platform")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .toJSON(),
    async execute(interaction: ChatInputCommandInteraction, context: BotContext): Promise<void> {
        requireManageGuild(interaction);
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const health = await context.api.isHealthy();
        const stream = context.consumer.status;
        const channel = (purpose: ChannelPurpose): string => {
            const id = context.settings.channel(purpose);
            return id === undefined ? "not set" : `<#${id}>`;
        };
        const base = baseUrl(context.configuration.webAppUrl);
        const lines = [
            "## Bot Status",
            `Discord gateway: ${interaction.client.ws.ping >= 0 ? `${interaction.client.ws.ping} ms` : "connecting"}`,
            `Platform API: ${health.healthy ? `healthy (${health.latencyMs} ms)` : "unreachable"}`,
            `Notification stream: ${stream.connected ? "connected" : "disconnected"}${stream.lastEventAt === null ? "" : ` · last event ${when(stream.lastEventAt.toISOString())}`}`,
            "",
            `Announcements: ${channel(ChannelPurpose.Announcements)}`,
            `Telemetry: ${context.configuration.telemetryWebhookUrl ? "webhook configured" : channel(ChannelPurpose.Telemetry)}`,
            `Moderation logs: ${context.configuration.moderationLogsWebhookUrl ? "webhook configured" : channel(ChannelPurpose.ModerationLogs)}`
        ];
        await interaction.editReply(
            card(health.healthy ? Accent.Emerald : Accent.Crimson, [lines.join("\n")], {
                ephemeral: true,
                link: { label: "Open Studio", url: `${base}/studio` }
            })
        );
    }
};
