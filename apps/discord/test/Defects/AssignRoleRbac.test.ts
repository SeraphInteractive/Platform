import { MessageFlags } from "discord.js";
import { describe, expect, it } from "vitest";
import { slashCommands } from "../../src/Interactions/InteractionRouter.js";
import { roleOverrideBlockedCard, roleOverrideBlockedDm } from "../../src/Views/NotificationViews.js";

describe("platform-only role management & removed slash commands", () => {
    it("excludes removed studio role and task management slash commands", () => {
        const names = slashCommands.map((cmd) => cmd.definition.name);
        expect(names).not.toContain("assign-role");
        expect(names).not.toContain("create-task");
        expect(names).not.toContain("submit-task");
        expect(names).not.toContain("sync-task");
        expect(names).toContain("take-task");
        expect(names).toContain("release-task");
        expect(names).toContain("available-tasks");
    });

    it("renders platform-only role policy notices pointing to /studio/people", () => {
        const cardPayload = roleOverrideBlockedCard(
            "215537065863938049",
            "364539598942240768",
            "Reverted to platform role **member** (stripped 1).",
            "https://app.example.test"
        );
        expect(cardPayload.flags & MessageFlags.IsComponentsV2).toBe(MessageFlags.IsComponentsV2);
        expect(JSON.stringify(cardPayload)).toContain("https://app.example.test/studio/people");
        expect(JSON.stringify(cardPayload)).toContain("Platform-Only Role Policy");

        const dmPayload = roleOverrideBlockedDm("215537065863938049", "https://app.example.test");
        expect(dmPayload.flags & MessageFlags.IsComponentsV2).toBe(MessageFlags.IsComponentsV2);
        expect(JSON.stringify(dmPayload)).toContain("https://app.example.test/studio/people");
        expect(JSON.stringify(dmPayload)).toContain("Manage Roles on the Platform");
    });
});
