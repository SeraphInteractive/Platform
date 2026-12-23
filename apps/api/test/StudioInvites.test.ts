import { ScreenplayRole, StudioInviteStatus, type StudioInviteDto } from "@platform/contracts";
import type { LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Role } from "../src/Domain/Roles.js";
import { studioInvites } from "../src/Infrastructure/Database/Schema.js";
import { createTestContext, json, serviceToken, type TestContext, type TestUser } from "./Support/TestApplication.js";

describe("studio invites", () => {
    let context: TestContext;
    let admin: TestUser;
    let member: TestUser;
    let scriptId: string;
    let otherScriptId: string;
    const service = { authorization: `Bearer ${serviceToken}` };

    beforeAll(async () => {
        context = await createTestContext();
        admin = await context.createUser(Role.Admin);
        member = await context.createUser(Role.Member);
        const created = await context.application.inject({
            method: "POST",
            url: "/api/v1/scripts",
            headers: admin.headers,
            payload: { title: "Invite Script" }
        });
        scriptId = json<{ data: { id: string } }>(created).data.id;
        const other = await context.application.inject({
            method: "POST",
            url: "/api/v1/scripts",
            headers: admin.headers,
            payload: { title: "Other Script" }
        });
        otherScriptId = json<{ data: { id: string } }>(other).data.id;
    });

    beforeEach(async () => {
        await context.database.delete(studioInvites);
    });

    afterAll(async () => {
        await context.close();
    });

    const save = (
        id: string,
        payload: Record<string, unknown>,
        headers: Record<string, string> = service
    ): Promise<LightMyRequestResponse> =>
        context.application.inject({ method: "PUT", url: `/api/v1/studio-invites/${id}`, headers, payload });

    const list = (query = ""): Promise<StudioInviteDto[]> =>
        context.application
            .inject({ method: "GET", url: `/api/v1/studio-invites${query}`, headers: service })
            .then((response) => json<{ data: StudioInviteDto[] }>(response).data);

    const invitePayload = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
        targetId: member.record.id,
        discordId: member.record.discordId,
        username: "member",
        invitedBy: "admin",
        role: ScreenplayRole.Editor,
        scriptId,
        scriptTitle: "Invite Script",
        ...overrides
    });

    it("is reserved for the platform service", async () => {
        const response = await save("inv-1-aaaaa", invitePayload(), admin.headers);
        expect(response.statusCode).toBe(403);
        const listing = await context.application.inject({ method: "GET", url: "/api/v1/studio-invites", headers: admin.headers });
        expect(listing.statusCode).toBe(403);
    });

    it("saves an invite and links registered recipients", async () => {
        const response = await save("inv-1-aaaaa", invitePayload());
        expect(response.statusCode).toBe(200);
        const invite = json<{ data: StudioInviteDto }>(response).data;
        expect(invite).toMatchObject({ id: "inv-1-aaaaa", status: StudioInviteStatus.Pending, scriptId, targetId: member.record.id });
        const [row] = await context.database.select().from(studioInvites);
        expect(row?.targetUserId).toBe(member.record.id);
    });

    it("replaces earlier invites for the same recipient and screenplay only", async () => {
        await save("inv-1-aaaaa", invitePayload());
        await save("inv-2-bbbbb", invitePayload({ scriptId: otherScriptId }));
        await save("inv-3-ccccc", invitePayload({ role: ScreenplayRole.Viewer }));
        const invites = await list();
        expect(invites.map((invite) => invite.id).sort()).toEqual(["inv-2-bbbbb", "inv-3-ccccc"]);
        expect(invites.find((invite) => invite.id === "inv-3-ccccc")?.role).toBe(ScreenplayRole.Viewer);
    });

    it("scopes listings to a screenplay while keeping studio-wide invites", async () => {
        await save("inv-1-aaaaa", invitePayload());
        await save("inv-2-bbbbb", invitePayload({ scriptId: otherScriptId }));
        await save("inv-3-ccccc", invitePayload({ targetId: "someone", discordId: "someone", scriptId: null }));
        const scoped = await list(`?scriptId=${scriptId}`);
        expect(scoped.map((invite) => invite.id).sort()).toEqual(["inv-1-aaaaa", "inv-3-ccccc"]);
    });

    it("rejects invites for unknown screenplays", async () => {
        const response = await save("inv-1-aaaaa", invitePayload({ scriptId: "00000000-0000-4000-8000-000000000000" }));
        expect(response.statusCode).toBe(404);
    });

    it("lists invites addressed to a recipient by user or Discord id", async () => {
        await save("inv-1-aaaaa", invitePayload());
        await save("inv-2-bbbbb", invitePayload({ targetId: "stranger", discordId: "200000000000000099" }));
        const byDiscord = await context.application.inject({
            method: "GET",
            url: `/api/v1/studio-invites/for-user?discordId=${member.record.discordId}`,
            headers: service
        });
        expect(json<{ data: StudioInviteDto[] }>(byDiscord).data.map((invite) => invite.id)).toEqual(["inv-1-aaaaa"]);
        const missing = await context.application.inject({ method: "GET", url: "/api/v1/studio-invites/for-user", headers: service });
        expect(missing.statusCode).toBe(400);
    });

    it("accepts invites only for their recipient", async () => {
        await save("inv-1-aaaaa", invitePayload({ targetId: "member", discordId: member.record.discordId }));
        const wrong = await context.application.inject({
            method: "POST",
            url: "/api/v1/studio-invites/inv-1-aaaaa/accept",
            headers: service,
            payload: { userId: admin.record.id, discordId: admin.record.discordId }
        });
        expect(wrong.statusCode).toBe(404);
        const empty = await context.application.inject({
            method: "POST",
            url: "/api/v1/studio-invites/inv-1-aaaaa/accept",
            headers: service,
            payload: { userId: null, discordId: null }
        });
        expect(empty.statusCode).toBe(400);
        const accepted = await context.application.inject({
            method: "POST",
            url: "/api/v1/studio-invites/inv-1-aaaaa/accept",
            headers: service,
            payload: { userId: member.record.id, discordId: member.record.discordId }
        });
        expect(accepted.statusCode).toBe(200);
        const invite = json<{ data: StudioInviteDto }>(accepted).data;
        expect(invite.status).toBe(StudioInviteStatus.Accepted);
        expect(invite.targetId).toBe(member.record.id);
        expect(invite.acceptedAt).not.toBeNull();
    });

    it("removes invites by target within a screenplay", async () => {
        await save("inv-1-aaaaa", invitePayload());
        await save("inv-2-bbbbb", invitePayload({ scriptId: otherScriptId }));
        const scoped = await context.application.inject({
            method: "DELETE",
            url: "/api/v1/studio-invites",
            headers: service,
            payload: { target: member.record.id, scriptId: otherScriptId }
        });
        expect(json<{ data: { removed: boolean } }>(scoped).data.removed).toBe(true);
        expect((await list()).map((invite) => invite.id)).toEqual(["inv-1-aaaaa"]);
        const missing = await context.application.inject({
            method: "DELETE",
            url: "/api/v1/studio-invites",
            headers: service,
            payload: { target: "nobody" }
        });
        expect(json<{ data: { removed: boolean } }>(missing).data.removed).toBe(false);
    });

    it("enforces recipient ownership when recipient-scoped removal is requested", async () => {
        await save("inv-1-aaaaa", invitePayload({ targetId: "member", discordId: member.record.discordId }));
        const wrongRecipient = await context.application.inject({
            method: "DELETE",
            url: "/api/v1/studio-invites",
            headers: service,
            payload: {
                target: "inv-1-aaaaa",
                recipient: { userId: admin.record.id, discordId: admin.record.discordId }
            }
        });
        expect(wrongRecipient.statusCode).toBe(200);
        expect(json<{ data: { removed: boolean } }>(wrongRecipient).data.removed).toBe(false);
        expect((await list()).map((invite) => invite.id)).toEqual(["inv-1-aaaaa"]);

        const byTargetWildcard = await context.application.inject({
            method: "DELETE",
            url: "/api/v1/studio-invites",
            headers: service,
            payload: {
                target: member.record.discordId,
                recipient: { userId: admin.record.id, discordId: admin.record.discordId }
            }
        });
        expect(json<{ data: { removed: boolean } }>(byTargetWildcard).data.removed).toBe(false);

        const emptyRecipient = await context.application.inject({
            method: "DELETE",
            url: "/api/v1/studio-invites",
            headers: service,
            payload: {
                target: "inv-1-aaaaa",
                recipient: { userId: null, discordId: null }
            }
        });
        expect(emptyRecipient.statusCode).toBe(400);

        const ownerDecline = await context.application.inject({
            method: "DELETE",
            url: "/api/v1/studio-invites",
            headers: service,
            payload: {
                target: "inv-1-aaaaa",
                recipient: { userId: member.record.id, discordId: member.record.discordId }
            }
        });
        expect(ownerDecline.statusCode).toBe(200);
        expect(json<{ data: { removed: boolean } }>(ownerDecline).data.removed).toBe(true);
        expect(await list()).toEqual([]);
    });

    it("imports invites idempotently and skips unknown screenplays", async () => {
        const payload = {
            invites: [
                { id: "inv-1-aaaaa", ...invitePayload(), status: StudioInviteStatus.Accepted, acceptedAt: "2026-11-01T00:00:00.000Z" },
                { id: "inv-2-bbbbb", ...invitePayload({ scriptId: "00000000-0000-4000-8000-000000000000" }) }
            ]
        };
        for (let attempt = 0; attempt < 2; attempt++) {
            const response = await context.application.inject({
                method: "POST",
                url: "/api/v1/studio-invites/import",
                headers: service,
                payload
            });
            expect(json<{ data: unknown }>(response).data).toEqual({
                imported: 1,
                skipped: [{ id: "inv-2-bbbbb", reason: "screenplay not found" }]
            });
        }
        const invites = await list();
        expect(invites).toHaveLength(1);
        expect(invites[0]).toMatchObject({ id: "inv-1-aaaaa", status: StudioInviteStatus.Accepted });
    });
});
