import { Role, ShotStatus, type ShotDetailDto } from "@platform/contracts";
import type { ChatInputCommandInteraction } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { releaseTaskCommand } from "../../src/Commands/TaskCommands.js";
import { slashCommands } from "../../src/Interactions/InteractionRouter.js";

// b12: task release authorization enforcement between discord bot and backend api
describe("b12: Task authorization checks", () => {
    const mockShot: ShotDetailDto = {
        id: "00000000-0000-0000-0000-000000000001",
        shotCode: "SC01_A1",
        title: "Hero Character Modeling",
        departmentId: "dept-assets",
        status: ShotStatus.Claimed,
        sequence: 1,
        cutOrder: 1,
        description: null,
        frameRange: null,
        deadlineAt: null,
        complexityScore: 1,
        difficultyTier: "tier1" as never,
        version: 1,
        claimer: {
            id: "claimant-user-id",
            discordId: "claimant-discord-id"
        },
        claimedAt: new Date().toISOString(),
        deliverables: [],
        reviewThreads: []
    } as unknown as ShotDetailDto;

    it("does not register legacy /submit-task command in slash commands", () => {
        expect(slashCommands.some((cmd) => cmd.definition.name === "submit-task")).toBe(false);
    });

    it("releaseTaskCommand must enforce department supervisor authorization before calling releaseShot", async () => {
        const mockInteraction = {
            user: { id: "foreign-supervisor-discord-id", username: "animation_lead" },
            options: {
                getString: vi.fn().mockImplementation((opt: string) => {
                    if (opt === "task") {
                        return mockShot.id;
                    }
                    if (opt === "reason") {
                        return "Needs reassignment";
                    }
                    return null;
                })
            },
            channel: null,
            deferReply: vi.fn().mockResolvedValue(undefined),
            editReply: vi.fn().mockResolvedValue(undefined)
        } as unknown as ChatInputCommandInteraction;

        // backend rejects supervisors outside the task's assigned department
        const mockApi = {
            as: vi.fn(),
            me: vi.fn().mockResolvedValue({
                id: "foreign-supervisor-id",
                role: Role.Supervisor,
                departmentId: "dept-animation" // task belongs to dept-assets
            }),
            getShot: vi.fn().mockResolvedValue(mockShot),
            releaseShot: vi.fn().mockRejectedValue(new Error("UnauthorizedDepartment"))
        };
        mockApi.as.mockReturnValue(mockApi);

        const mockContext = {
            api: mockApi,
            configuration: { webAppUrl: "https://platform.example.com" }
        };

        // bot should check department authorization and provide a user-facing error rather than raw 403
        await expect(releaseTaskCommand.execute(mockInteraction, mockContext as never)).rejects.toThrow(/department supervisor/i);
        expect(mockApi.releaseShot).not.toHaveBeenCalled();
    });
});
