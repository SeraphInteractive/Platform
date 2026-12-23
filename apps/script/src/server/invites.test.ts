import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/DiscordBot", () => ({
    sendDiscordDm: vi.fn(async () => ({ ok: false, error: "disabled" })),
    fetchDiscordUser: vi.fn(async () => null)
}));

import { DELETE as deleteInvite, PATCH as patchInvite, POST as postInvite } from "@/app/api/invites/route";
import { DELETE as deleteScript, PATCH as patchScript, POST as postScript } from "@/app/api/scripts/[[...path]]/route";
import { DELETE as deleteSession, POST as postSession } from "@/app/api/session/route";
import { isSameOrigin } from "@/server/Session";

const scriptUuid = "11111111-1111-4111-8111-111111111111";
const victimUuid = "22222222-2222-4222-8222-222222222222";
const attackerUuid = "33333333-3333-4333-8333-333333333333";
const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };

function makeRequest(url: string, method: string, headers: Record<string, string>, body?: unknown): NextRequest {
    return new NextRequest(url, {
        method,
        headers: {
            ...(body === undefined ? {} : { "content-type": "application/json" }),
            ...headers
        },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
}

describe("script origin checks", () => {
    beforeEach(() => {
        process.env.WEB_APP_URL = "https://app.projectstairway.net";
        process.env.CORS_ORIGINS = "https://dev-app.projectstairway.net";
        process.env.API_INTERNAL_URL = "http://api:3333";
        process.env.SERVICE_TOKEN = "test-service-token";
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        process.env = { ...originalEnv };
    });

    it("accepts configured same-origin proxied requests and explicit same-origin fetch signals", () => {
        const proxied = makeRequest("http://script:3000/studio/script/api/invites", "POST", {
            origin: "https://app.projectstairway.net"
        });
        expect(isSameOrigin(proxied)).toBe(true);

        const secondaryCors = makeRequest("http://script:3000/studio/script/api/invites", "POST", {
            origin: "https://dev-app.projectstairway.net"
        });
        expect(isSameOrigin(secondaryCors)).toBe(true);

        const sameOriginFetch = makeRequest("http://script:3000/studio/script/api/invites", "PATCH", {
            "sec-fetch-site": "same-origin"
        });
        expect(isSameOrigin(sameOriginFetch)).toBe(true);

        const sameOriginReferer = makeRequest("http://script:3000/studio/script/api/invites", "DELETE", {
            referer: "https://app.projectstairway.net/studio/script/editor"
        });
        expect(isSameOrigin(sameOriginReferer)).toBe(true);
    });

    it("rejects sibling subdomains, cross-site origins, null origin, spoofed hosts, and missing origin headers", () => {
        const siblingOrigin = makeRequest("http://script:3000/studio/script/api/invites", "POST", {
            origin: "https://evil.projectstairway.net",
            host: "evil.projectstairway.net",
            "x-forwarded-host": "evil.projectstairway.net",
            "x-forwarded-proto": "https"
        });
        expect(isSameOrigin(siblingOrigin)).toBe(false);

        const siblingSameSiteNoOrigin = makeRequest("http://script:3000/studio/script/api/invites", "POST", {
            "sec-fetch-site": "same-site",
            referer: "https://app.projectstairway.net/studio/script"
        });
        expect(isSameOrigin(siblingSameSiteNoOrigin)).toBe(false);

        const crossSite = makeRequest("http://script:3000/studio/script/api/invites", "POST", {
            origin: "https://attacker.example"
        });
        expect(isSameOrigin(crossSite)).toBe(false);

        const nullOrigin = makeRequest("http://script:3000/studio/script/api/invites", "POST", {
            origin: "null"
        });
        expect(isSameOrigin(nullOrigin)).toBe(false);

        const bareRequest = makeRequest("http://script:3000/studio/script/api/invites", "POST", {});
        expect(isSameOrigin(bareRequest)).toBe(false);
    });

    it("supports forwarded local dev host when configured env origins are absent", () => {
        delete process.env.WEB_APP_URL;
        delete process.env.NEXT_PUBLIC_APP_URL;
        delete process.env.CORS_ORIGINS;

        const proxiedLocal = makeRequest("http://localhost:3002/studio/script/api/invites", "POST", {
            origin: "http://localhost:3000",
            "x-forwarded-host": "localhost:3000",
            "x-forwarded-proto": "http"
        });
        expect(isSameOrigin(proxiedLocal)).toBe(true);

        const siblingLocal = makeRequest("http://localhost:3002/studio/script/api/invites", "POST", {
            origin: "http://evil.localhost:3000",
            "x-forwarded-host": "localhost:3000",
            "x-forwarded-proto": "http"
        });
        expect(isSameOrigin(siblingLocal)).toBe(false);
    });

    it("blocks cross-origin and same-site sibling requests across all state-changing script endpoints", async () => {
        const fetchSpy = vi.fn();
        globalThis.fetch = fetchSpy as unknown as typeof fetch;

        const evilHeaders = {
            origin: "https://evil.projectstairway.net",
            cookie: "script_session=valid_token_1234567890"
        };

        const responses = await Promise.all([
            postInvite(makeRequest("http://script:3000/studio/script/api/invites", "POST", evilHeaders, { targetId: "user" })),
            patchInvite(
                makeRequest("http://script:3000/studio/script/api/invites", "PATCH", evilHeaders, { inviteId: "inv-1", action: "accept" })
            ),
            deleteInvite(makeRequest("http://script:3000/studio/script/api/invites", "DELETE", evilHeaders, { id: "inv-1" })),
            postScript(makeRequest("http://script:3000/studio/script/api/scripts", "POST", evilHeaders, { title: "x" }), {
                params: Promise.resolve({ path: [] })
            }),
            patchScript(makeRequest(`http://script:3000/studio/script/api/scripts/${scriptUuid}`, "PATCH", evilHeaders, { title: "y" }), {
                params: Promise.resolve({ path: [scriptUuid] })
            }),
            deleteScript(makeRequest(`http://script:3000/studio/script/api/scripts/${scriptUuid}`, "DELETE", evilHeaders), {
                params: Promise.resolve({ path: [scriptUuid] })
            }),
            postSession(makeRequest("http://script:3000/studio/script/api/session", "POST", evilHeaders, { code: "abc" })),
            deleteSession(makeRequest("http://script:3000/studio/script/api/session", "DELETE", evilHeaders))
        ]);

        for (const response of responses) {
            expect(response.status).toBe(403);
        }
        expect(fetchSpy).not.toHaveBeenCalled();
    });
});

function requestUrl(input: RequestInfo | URL): string {
    return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}

describe("invite decline authorization", () => {
    beforeEach(() => {
        process.env.WEB_APP_URL = "https://app.projectstairway.net";
        process.env.API_INTERNAL_URL = "http://api:3333";
        process.env.SERVICE_TOKEN = "test-service-token";
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        process.env = { ...originalEnv };
    });

    it("rejects declining another user's invite or passing another user's id", async () => {
        const calls: Array<{ url: string; method: string; body?: string }> = [];
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = requestUrl(input);
            const method = init?.method ?? "GET";
            calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });

            if (url === "http://api:3333/api/v1/auth/me") {
                return new Response(
                    JSON.stringify({
                        data: { id: attackerUuid, username: "attacker", discordId: "900000000000000001", role: "member" }
                    }),
                    { status: 200 }
                );
            }
            if (url.startsWith("http://api:3333/api/v1/studio-invites/for-user")) {
                return new Response(JSON.stringify({ data: [] }), { status: 200 });
            }
            throw new Error(`unexpected fetch: ${method} ${url}`);
        }) as unknown as typeof fetch;

        const baseHeaders = {
            origin: "https://app.projectstairway.net",
            cookie: "script_session=attacker_token_123456789"
        };

        const stealById = await patchInvite(
            makeRequest("https://app.projectstairway.net/studio/script/api/invites", "PATCH", baseHeaders, {
                inviteId: "inv-victim-1",
                action: "decline"
            })
        );
        expect(stealById.status).toBe(404);

        const stealByVictimUuid = await patchInvite(
            makeRequest("https://app.projectstairway.net/studio/script/api/invites", "PATCH", baseHeaders, {
                inviteId: victimUuid,
                action: "decline"
            })
        );
        expect(stealByVictimUuid.status).toBe(404);

        expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    });

    it("passes verified recipient identity on server-side invite removal and cleans up caller collaborator access", async () => {
        const deletePayloads: Array<Record<string, unknown>> = [];
        const collaboratorDeletes: string[] = [];

        globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = requestUrl(input);
            const method = init?.method ?? "GET";

            if (url === "http://api:3333/api/v1/auth/me") {
                return new Response(
                    JSON.stringify({
                        data: { id: victimUuid, username: "writer", discordId: "800000000000000001", role: "member" }
                    }),
                    { status: 200 }
                );
            }
            if (url.startsWith("http://api:3333/api/v1/studio-invites/for-user")) {
                return new Response(
                    JSON.stringify({
                        data: [
                            {
                                id: "inv-own-1",
                                targetId: victimUuid,
                                discordId: "800000000000000001",
                                username: "writer",
                                invitedBy: "admin",
                                invitedAt: "2026-12-01T00:00:00.000Z",
                                role: "editor",
                                status: "pending",
                                scriptId: scriptUuid,
                                scriptTitle: "Draft"
                            }
                        ]
                    }),
                    { status: 200 }
                );
            }
            if (url === "http://api:3333/api/v1/studio-invites" && method === "DELETE") {
                const rawBody = typeof init?.body === "string" ? init.body : "{}";
                deletePayloads.push(JSON.parse(rawBody) as Record<string, unknown>);
                return new Response(JSON.stringify({ data: { removed: true } }), { status: 200 });
            }
            if (url.includes(`/api/v1/scripts/${scriptUuid}/collaborators/${victimUuid}`) && method === "DELETE") {
                collaboratorDeletes.push(url);
                return new Response(null, { status: 204 });
            }
            throw new Error(`unexpected fetch: ${method} ${url}`);
        }) as unknown as typeof fetch;

        const res = await patchInvite(
            makeRequest(
                "https://app.projectstairway.net/studio/script/api/invites",
                "PATCH",
                {
                    origin: "https://app.projectstairway.net",
                    cookie: "script_session=writer_token_1234567890"
                },
                { inviteId: "inv-own-1", action: "decline" }
            )
        );

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, action: "decline" });
        expect(deletePayloads).toEqual([
            {
                target: "inv-own-1",
                scriptId: null,
                recipient: {
                    userId: victimUuid,
                    discordId: "800000000000000001"
                }
            }
        ]);
        expect(collaboratorDeletes).toHaveLength(1);
    });

    it("returns 404 without removing collaborator if server-side removal rejects recipient mismatch", async () => {
        const collaboratorDeletes: string[] = [];

        globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = requestUrl(input);
            const method = init?.method ?? "GET";

            if (url === "http://api:3333/api/v1/auth/me") {
                return new Response(
                    JSON.stringify({
                        data: { id: victimUuid, username: "writer", discordId: "800000000000000001", role: "member" }
                    }),
                    { status: 200 }
                );
            }
            if (url.startsWith("http://api:3333/api/v1/studio-invites/for-user")) {
                return new Response(
                    JSON.stringify({
                        data: [
                            {
                                id: "inv-own-1",
                                targetId: victimUuid,
                                discordId: "800000000000000001",
                                username: "writer",
                                invitedBy: "admin",
                                invitedAt: "2026-12-01T00:00:00.000Z",
                                role: "editor",
                                status: "pending",
                                scriptId: scriptUuid,
                                scriptTitle: "Draft"
                            }
                        ]
                    }),
                    { status: 200 }
                );
            }
            if (url === "http://api:3333/api/v1/studio-invites" && method === "DELETE") {
                return new Response(JSON.stringify({ data: { removed: false } }), { status: 200 });
            }
            if (url.includes("/collaborators/") && method === "DELETE") {
                collaboratorDeletes.push(url);
                return new Response(null, { status: 204 });
            }
            throw new Error(`unexpected fetch: ${method} ${url}`);
        }) as unknown as typeof fetch;

        const res = await patchInvite(
            makeRequest(
                "https://app.projectstairway.net/studio/script/api/invites",
                "PATCH",
                {
                    origin: "https://app.projectstairway.net",
                    cookie: "script_session=writer_token_1234567890"
                },
                { inviteId: "inv-own-1", action: "decline" }
            )
        );

        expect(res.status).toBe(404);
        expect(collaboratorDeletes).toHaveLength(0);
    });
});
