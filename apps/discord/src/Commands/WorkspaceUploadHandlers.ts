import type { ButtonInteraction } from "discord.js";
import { Accent, asEdit, message, notice, panel, plain, when } from "../Discord/Ui.js";
import { actingAs, type BotContext, type ComponentHandler, type ComponentInteraction } from "./Command.js";

function formatMegabytes(bytes: number): string {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const workspaceUploadButtonHandler: ComponentHandler = {
    prefix: "ws-upload",
    async handle(interaction: ComponentInteraction, context: BotContext): Promise<void> {
        if (!interaction.isButton()) {
            return;
        }
        const [, action, requestId] = interaction.customId.split(":");
        if ((action !== "approve" && action !== "deny") || !requestId) {
            await interaction.reply(notice("Invalid upload approval payload.", Accent.Danger));
            return;
        }

        const btn: ButtonInteraction = interaction;
        await btn.deferUpdate();

        const decision = action === "approve" ? "approved" : "denied";
        const result = await actingAs(btn, context).decideWorkspaceUploadRequest(requestId, decision, null);
        const approved = decision === "approved";
        const requesterName = result.requester ? plain(result.requester.username, 64) : "Contributor";

        await btn.editReply(
            asEdit(
                message(
                    panel(
                        approved ? Accent.Success : Accent.Danger,
                        approved ? "**Workspace Upload Approved**" : "**Workspace Upload Denied**",
                        `Requester: **${requesterName}**\n` +
                            `Department: \`${result.departmentSlug}\`\n` +
                            `Total upload: **${formatMegabytes(result.totalBytes)}** (${result.manifest.length} file${result.manifest.length === 1 ? "" : "s"})\n` +
                            `Decision: **${approved ? "Approved" : "Denied"}** by <@${btn.user.id}> (${when(result.decidedAt ?? new Date().toISOString())})`
                    )
                )
            )
        );
    }
};
