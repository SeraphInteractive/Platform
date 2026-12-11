import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "../src/Domain/Roles.js";
import { externalAuditLog, integrationApiKeys } from "../src/Infrastructure/Database/Schema.js";
import { developerClientQuota } from "../src/Modules/Integrations/IntegrationService.js";
import { createTestContext, type TestContext, type TestUser } from "./Support/TestApplication.js";

interface ClientData {
    id: string;
    clientId: string;
    isSandbox: boolean;
    ownerUserId: string | null;
    hasSecret: boolean;
    allowedScopes: string[];
}

interface CreatedClient {
    client: ClientData;
    clientSecret: string | null;
}

interface KeyData {
    id: string;
    prefix: string;
    revokedAt: string | null;
    expiresAt: string;
}

const apiKeyPattern = /^stw_(live|test)_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{43}$/u;
const callback = "https://clustta.example.test/callback";

describe("integration management", () => {
    let context: TestContext;
    let admin: TestUser;
    let developer: TestUser;
    let addressCounter = 0;

    beforeAll(async () => {
        context = await createTestContext();
        admin = await context.createUser(Role.Admin);
        developer = await context.createUser(Role.ExternalDeveloper);
    });

    afterAll(async () => {
        await context.close();
    });

    function api(
        user: TestUser | null,
        method: "GET" | "POST" | "PATCH",
        url: string,
        payload?: unknown,
        remoteAddress?: string
    ): Promise<LightMyRequestResponse> {
        addressCounter += 1;
        return context.application.inject({
            method,
            url: `/api/v1/integrations${url}`,
            headers: user?.headers ?? {},
            ...(payload === undefined ? {} : { payload: payload as object }),
            remoteAddress: remoteAddress ?? `10.1.${(addressCounter >> 8) & 255}.${addressCounter & 255}`
        });
    }

    async function createClient(user: TestUser, overrides: Record<string, unknown> = {}): Promise<CreatedClient> {
        const response = await api(user, "POST", "/clients", {
            name: "Clustta sync",
            redirectUris: [callback],
            allowedScopes: ["catalog:read", "tasks:read", "tasks:write"],
            allowedGrants: ["authorization_code", "client_credentials"],
            ...overrides
        });
        expect(response.statusCode, response.body).toBe(201);
        return response.json<{ data: CreatedClient }>().data;
    }

    async function createKey(
        user: TestUser,
        clientRowId: string,
        overrides: Record<string, unknown> = {}
    ): Promise<LightMyRequestResponse> {
        return api(user, "POST", `/clients/${clientRowId}/keys`, { label: "ci", scopes: ["catalog:read", "tasks:read"], ...overrides });
    }

    function whoami(apiKey: string, remoteAddress = "10.9.9.9"): Promise<LightMyRequestResponse> {
        return context.application.inject({ method: "GET", url: "/external/v1/whoami", headers: { "x-api-key": apiKey }, remoteAddress });
    }

    describe("access control", () => {
        it("requires a login and an admin or external developer role", async () => {
            expect((await api(null, "GET", "/clients")).statusCode).toBe(401);
            for (const role of [Role.Voter, Role.Contributor, Role.Supervisor]) {
                const user = await context.createUser(role);
                expect((await api(user, "GET", "/clients")).statusCode).toBe(403);
                expect((await api(user, "GET", "/capabilities")).statusCode).toBe(403);
            }
            const supervisor = await context.createUser(Role.Supervisor);
            const denied = await api(supervisor, "POST", "/clients", { name: "x", allowedScopes: [], allowedGrants: [] });
            expect(denied.statusCode).toBe(403);
        });

        it("describes what each role may configure", async () => {
            const adminView = (await api(admin, "GET", "/capabilities")).json<{
                data: { mode: string; scopes: string[]; clientQuota: number | null };
            }>().data;
            expect(adminView.mode).toBe("admin");
            expect(adminView.scopes).toContain("tasks:review");
            expect(adminView.clientQuota).toBeNull();
            const developerView = (await api(developer, "GET", "/capabilities")).json<{
                data: { mode: string; scopes: string[]; grants: string[]; clientQuota: number };
            }>().data;
            expect(developerView.mode).toBe("developer");
            expect(developerView.scopes).not.toContain("tasks:review");
            expect(developerView.scopes).not.toContain("offline_access");
            expect(developerView.grants).not.toContain("refresh_token");
            expect(developerView.clientQuota).toBe(developerClientQuota);
        });
    });

    describe("clients (admin)", () => {
        it("registers a confidential client, shows the secret once and accepts it at the token endpoint", async () => {
            const { client, clientSecret } = await createClient(admin);
            expect(clientSecret).toMatch(/^stw_cs_/u);
            expect(client.hasSecret).toBe(true);
            expect(client.isSandbox).toBe(false);
            const fetched = await api(admin, "GET", `/clients/${client.id}`);
            expect(fetched.body).not.toContain(clientSecret ?? "?");
            expect(fetched.body).not.toContain("secretHash");

            const token = await context.application.inject({
                method: "POST",
                url: "/oauth/token",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({
                    grant_type: "client_credentials",
                    client_id: client.clientId,
                    client_secret: clientSecret ?? ""
                }).toString(),
                remoteAddress: "10.2.0.1"
            });
            expect(token.statusCode).toBe(200);
            expect(token.json<{ scope: string }>().scope).toBe("catalog:read tasks:read tasks:write");

            const rotated = await api(admin, "POST", `/clients/${client.id}/secret/rotate`);
            const newSecret = rotated.json<{ data: { clientSecret: string } }>().data.clientSecret;
            expect(newSecret).not.toBe(clientSecret);
            const stale = await context.application.inject({
                method: "POST",
                url: "/oauth/token",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({
                    grant_type: "client_credentials",
                    client_id: client.clientId,
                    client_secret: clientSecret ?? ""
                }).toString(),
                remoteAddress: "10.2.0.2"
            });
            expect(stale.statusCode).toBe(401);
        });

        it("validates redirect URIs, scopes, grants and public client rules", async () => {
            const bad = async (overrides: Record<string, unknown>): Promise<number> =>
                (
                    await api(admin, "POST", "/clients", {
                        name: "Bad",
                        redirectUris: [callback],
                        allowedScopes: ["catalog:read"],
                        allowedGrants: ["authorization_code"],
                        ...overrides
                    })
                ).statusCode;
            expect(await bad({ redirectUris: ["http://clustta.example.test/cb"] })).toBe(422);
            expect(await bad({ redirectUris: ["https://clustta.example.test/*"] })).toBe(422);
            expect(await bad({ redirectUris: ["https://clustta.example.test/cb#frag"] })).toBe(422);
            expect(await bad({ redirectUris: ["https://user:pw@clustta.example.test/cb"] })).toBe(422);
            expect(await bad({ redirectUris: ["not a url"] })).toBe(422);
            expect(await bad({ redirectUris: [] })).toBe(422);
            expect(await bad({ allowedScopes: ["made:up"] })).toBe(422);
            expect(await bad({ allowedGrants: ["password"] })).toBe(422);
            expect(await bad({ allowedScopes: ["offline_access"] })).toBe(422);
            expect(await bad({ kind: "public", allowedGrants: ["client_credentials"], redirectUris: [] })).toBe(422);
            expect(await bad({ unknownProperty: true })).toBe(400);
            // loopback http is fine for native apps
            expect(await bad({ redirectUris: ["http://127.0.0.1:8123/callback", "http://[::1]:8123/callback"], kind: "public" })).toBe(201);
        });

        it("registers public clients without a secret and refresh-capable clients with offline_access", async () => {
            const publicClient = await createClient(admin, {
                kind: "public",
                allowedScopes: ["catalog:read", "offline_access"],
                allowedGrants: ["authorization_code", "refresh_token"]
            });
            expect(publicClient.clientSecret).toBeNull();
            expect(publicClient.client.hasSecret).toBe(false);
        });

        it("accepts a registered public key and normalises it", async () => {
            const { generateKeyPairSync } = await import("node:crypto");
            const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
            const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1" };
            const created = await createClient(admin, { jwks: { keys: [jwk] }, allowedGrants: ["client_credentials"], redirectUris: [] });
            expect(created.clientSecret).toBeNull();
            const stored = await api(admin, "GET", `/clients/${created.client.id}`);
            expect(stored.json<{ data: { jwks: { keys: Record<string, unknown>[] } } }>().data.jwks.keys[0]).toMatchObject({
                kid: "k1",
                alg: "ES256"
            });
            const leaked = await api(admin, "POST", "/clients", {
                name: "Leaky",
                allowedScopes: ["catalog:read"],
                allowedGrants: ["client_credentials"],
                jwks: { keys: [{ ...privateKey.export({ format: "jwk" }), kid: "k2" }] }
            });
            expect(leaked.statusCode).toBe(422);
        });

        it("updates a client and revokes it together with its keys", async () => {
            const { client } = await createClient(admin);
            const updated = await api(admin, "PATCH", `/clients/${client.id}`, { name: "Renamed", allowedScopes: ["catalog:read"] });
            expect(updated.statusCode).toBe(200);
            expect(updated.json<{ data: { name: string; allowedScopes: string[] } }>().data).toMatchObject({
                name: "Renamed",
                allowedScopes: ["catalog:read"]
            });
            const { apiKey } = (await createKey(admin, client.id, { scopes: ["catalog:read"] })).json<{ data: { apiKey: string } }>().data;
            expect((await whoami(apiKey)).statusCode).toBe(200);
            const revoked = await api(admin, "POST", `/clients/${client.id}/revoke`);
            expect(revoked.json<{ data: { revokedAt: string | null } }>().data.revokedAt).not.toBeNull();
            expect((await whoami(apiKey)).statusCode).toBe(401);
            expect((await api(admin, "PATCH", `/clients/${client.id}`, { name: "Again" })).statusCode).toBe(409);
            expect((await createKey(admin, client.id, { scopes: ["catalog:read"] })).statusCode).toBe(409);
        });

        it("dismisses revoked clients for admins and external developers only", async () => {
            const { client: adminClient } = await createClient(admin);
            const { client: devClient } = await createClient(developer);

            // active clients must be revoked before dismissing
            expect((await api(admin, "POST", `/clients/${adminClient.id}/dismiss`)).statusCode).toBe(409);

            // non-dev and non-admin roles cannot dismiss clients
            for (const role of [Role.Voter, Role.Contributor, Role.Supervisor]) {
                const user = await context.createUser(role);
                expect((await api(user, "POST", `/clients/${adminClient.id}/dismiss`)).statusCode).toBe(403);
            }

            expect((await api(admin, "POST", `/clients/${adminClient.id}/revoke`)).statusCode).toBe(200);
            expect((await api(developer, "POST", `/clients/${devClient.id}/revoke`)).statusCode).toBe(200);

            // developer cannot dismiss another client they do not own
            expect((await api(developer, "POST", `/clients/${adminClient.id}/dismiss`)).statusCode).toBe(404);

            // owner developer and admin can dismiss revoked clients
            expect((await api(developer, "POST", `/clients/${devClient.id}/dismiss`)).statusCode).toBe(204);
            expect((await api(developer, "POST", `/clients/${devClient.id}/dismiss`)).statusCode).toBe(204);
            expect((await api(admin, "POST", `/clients/${adminClient.id}/dismiss`)).statusCode).toBe(204);

            const devList = (await api(developer, "GET", "/clients")).json<{ data: ClientData[] }>().data.map((entry) => entry.id);
            const adminList = (await api(admin, "GET", "/clients")).json<{ data: ClientData[] }>().data.map((entry) => entry.id);
            expect(devList).not.toContain(devClient.id);
            expect(adminList).not.toContain(adminClient.id);
            expect(adminList).not.toContain(devClient.id);

            const auditRows = await context.database.select().from(externalAuditLog).where(eq(externalAuditLog.clientId, adminClient.id));
            expect(auditRows.map((row) => row.action)).toContain("integration.client.dismissed");
        });

        it("rejects project and department allow-lists that do not exist", async () => {
            expect(
                (
                    await api(admin, "POST", "/clients", {
                        name: "Scoped",
                        allowedScopes: ["catalog:read"],
                        allowedGrants: ["client_credentials"],
                        projectIds: [randomUUID()]
                    })
                ).statusCode
            ).toBe(422);
        });
    });

    describe("API keys", () => {
        it("creates keys in the documented format, stores only a hash and authenticates with them", async () => {
            const { client } = await createClient(admin);
            const created = await createKey(admin, client.id, { label: "production" });
            expect(created.statusCode).toBe(201);
            const { key, apiKey } = created.json<{ data: { key: KeyData; apiKey: string } }>().data;
            expect(apiKey).toMatch(apiKeyPattern);
            expect(apiKey.startsWith("stw_live_")).toBe(true);
            expect(apiKey.startsWith(key.prefix)).toBe(true);

            const [row] = await context.database.select().from(integrationApiKeys).where(eq(integrationApiKeys.id, key.id));
            expect(row?.keyHash).toBe(createHash("sha256").update(apiKey).digest("hex"));
            expect(JSON.stringify(row)).not.toContain(apiKey.split("_").at(-1) ?? "?");

            const list = await api(admin, "GET", `/clients/${client.id}/keys`);
            expect(list.body).not.toContain(apiKey);
            expect(list.body).not.toContain("keyHash");

            const identity = await whoami(apiKey);
            expect(identity.statusCode).toBe(200);
            expect(identity.json<{ data: { credential: string; scopes: string[] } }>().data).toMatchObject({
                credential: "api_key",
                scopes: ["catalog:read", "tasks:read"]
            });
            const expiry = new Date(key.expiresAt).getTime() - Date.now();
            expect(expiry).toBeGreaterThan(89 * 86_400_000);
            expect(expiry).toBeLessThanOrEqual(90 * 86_400_000);
        });

        it("restricts scopes, lifetime and CIDR ranges", async () => {
            const { client } = await createClient(admin, {
                allowedScopes: ["catalog:read", "tasks:read", "tasks:review", "offline_access"],
                allowedGrants: ["authorization_code", "refresh_token", "client_credentials"]
            });
            expect((await createKey(admin, client.id, { scopes: ["files:write"] })).statusCode).toBe(422);
            expect((await createKey(admin, client.id, { scopes: ["tasks:review"] })).statusCode).toBe(422);
            expect((await createKey(admin, client.id, { scopes: ["offline_access"] })).statusCode).toBe(422);
            expect((await createKey(admin, client.id, { scopes: [] })).statusCode).toBe(400);
            expect((await createKey(admin, client.id, { expiresInDays: 366 })).statusCode).toBe(400);
            expect((await createKey(admin, client.id, { expiresInDays: 0 })).statusCode).toBe(400);
            expect((await createKey(admin, client.id, { cidrs: ["10.0.0.0/33"] })).statusCode).toBe(422);
            expect((await createKey(admin, client.id, { cidrs: ["nope"] })).statusCode).toBe(422);

            const limited = await createKey(admin, client.id, { cidrs: ["203.0.113.0/24"], expiresInDays: 365 });
            const { apiKey } = limited.json<{ data: { apiKey: string } }>().data;
            expect((await whoami(apiKey, "203.0.113.8")).statusCode).toBe(200);
            expect((await whoami(apiKey, "198.51.100.8")).statusCode).toBe(401);
        });

        it("revokes a key immediately and allows at most two live keys per client", async () => {
            const { client } = await createClient(admin);
            const first = (await createKey(admin, client.id)).json<{ data: { key: KeyData; apiKey: string } }>().data;
            const second = (await createKey(admin, client.id)).json<{ data: { key: KeyData; apiKey: string } }>().data;
            expect((await createKey(admin, client.id)).statusCode).toBe(409);
            const revoked = await api(admin, "POST", `/clients/${client.id}/keys/${first.key.id}/revoke`);
            expect(revoked.json<{ data: KeyData }>().data.revokedAt).not.toBeNull();
            expect((await whoami(first.apiKey)).statusCode).toBe(401);
            expect((await whoami(second.apiKey)).statusCode).toBe(200);
            expect((await createKey(admin, client.id)).statusCode).toBe(201);
        });

        it("rotates a key: the replacement works at once and the old key stops after the grace period", async () => {
            const { client } = await createClient(admin);
            const original = (await createKey(admin, client.id, { label: "rotating", cidrs: ["10.0.0.0/8"] })).json<{
                data: { key: KeyData; apiKey: string };
            }>().data;
            const rotated = await api(admin, "POST", `/clients/${client.id}/keys/${original.key.id}/rotate`, { graceHours: 1 });
            expect(rotated.statusCode).toBe(201);
            const replacement = rotated.json<{
                data: { key: KeyData & { label: string; cidrs: string[] }; apiKey: string; previousKeyExpiresAt: string };
            }>().data;
            expect(replacement.apiKey).not.toBe(original.apiKey);
            expect(replacement.key.label).toBe("rotating");
            expect(replacement.key.cidrs).toEqual(["10.0.0.0/8"]);
            expect(new Date(replacement.previousKeyExpiresAt).getTime() - Date.now()).toBeLessThanOrEqual(3_600_000);
            expect((await whoami(replacement.apiKey, "10.4.4.4")).statusCode).toBe(200);
            expect((await whoami(original.apiKey, "10.4.4.4")).statusCode).toBe(200);

            await context.database
                .update(integrationApiKeys)
                .set({ expiresAt: new Date(Date.now() - 1000) })
                .where(eq(integrationApiKeys.id, original.key.id));
            expect((await whoami(original.apiKey, "10.4.4.4")).statusCode).toBe(401);
            expect((await api(admin, "POST", `/clients/${client.id}/keys/${original.key.id}/rotate`, {})).statusCode).toBe(409);
        });

        it("records audit entries for management actions", async () => {
            const { client } = await createClient(admin);
            await createKey(admin, client.id);
            const rows = await context.database.select().from(externalAuditLog).where(eq(externalAuditLog.clientId, client.id));
            expect(rows.map((row) => row.action)).toEqual(
                expect.arrayContaining(["integration.client.created", "integration.key.created"])
            );
            expect(rows.every((row) => row.principalId === admin.record.id && row.principalKind === "user")).toBe(true);
        });
    });

    describe("external developers", () => {
        it("creates sandbox clients owned by the developer, limited to developer scopes", async () => {
            const { client, clientSecret } = await createClient(developer, { isSandbox: false });
            expect(client.isSandbox).toBe(true);
            expect(client.ownerUserId).toBe(developer.record.id);
            expect(clientSecret).not.toBeNull();

            const refused = async (overrides: Record<string, unknown>): Promise<number> =>
                (
                    await api(developer, "POST", "/clients", {
                        name: "Nope",
                        redirectUris: [callback],
                        allowedScopes: ["catalog:read"],
                        allowedGrants: ["authorization_code"],
                        ...overrides
                    })
                ).statusCode;
            expect(await refused({ allowedScopes: ["tasks:review"] })).toBe(403);
            expect(await refused({ allowedScopes: ["offline_access"], allowedGrants: ["authorization_code", "refresh_token"] })).toBe(403);
            expect(await refused({ allowedGrants: ["refresh_token"] })).toBe(403);
            expect(await refused({ projectIds: [randomUUID()] })).toBe(403);
            expect(await refused({ departmentIds: [randomUUID()] })).toBe(403);
            expect(await refused({ redirectUris: ["http://example.test/cb"] })).toBe(422);

            const patched = await api(developer, "PATCH", `/clients/${client.id}`, { allowedScopes: ["catalog:read", "tasks:review"] });
            expect(patched.statusCode).toBe(403);

            // admin can grant offline_access and refresh_token on an existing public sandbox client via PATCH
            const publicSandbox = await createClient(developer, {
                kind: "public",
                allowedScopes: ["catalog:read", "tasks:read"],
                allowedGrants: ["authorization_code"]
            });
            expect(
                (
                    await api(developer, "PATCH", `/clients/${publicSandbox.client.id}`, {
                        allowedScopes: ["catalog:read", "tasks:read", "offline_access"],
                        allowedGrants: ["authorization_code", "refresh_token"]
                    })
                ).statusCode
            ).toBe(403);
            const promoted = await api(admin, "PATCH", `/clients/${publicSandbox.client.id}`, {
                allowedScopes: ["catalog:read", "tasks:read", "offline_access"],
                allowedGrants: ["authorization_code", "refresh_token"]
            });
            expect(promoted.statusCode).toBe(200);
            expect(promoted.json<{ data: ClientData & { allowedGrants: string[] } }>().data).toMatchObject({
                allowedScopes: ["catalog:read", "tasks:read", "offline_access"],
                allowedGrants: ["authorization_code", "refresh_token"]
            });
        });

        it("issues test-prefixed keys limited to developer scopes", async () => {
            const { client } = await createClient(developer);
            const { apiKey, key } = (await createKey(developer, client.id)).json<{ data: { apiKey: string; key: KeyData } }>().data;
            expect(apiKey).toMatch(/^stw_test_/u);
            expect(key.prefix.startsWith("stw_test_")).toBe(true);
            expect((await whoami(apiKey)).json<{ data: { client: { isSandbox: boolean } } }>().data.client.isSandbox).toBe(true);
            expect((await createKey(developer, client.id, { scopes: ["tasks:review"] })).statusCode).toBe(422);
        });

        it("only sees and manages their own clients", async () => {
            const other = await context.createUser(Role.ExternalDeveloper);
            const mine = await createClient(developer);
            const theirs = await createClient(other);
            const adminOwned = await createClient(admin);

            const list = (await api(developer, "GET", "/clients")).json<{ data: ClientData[] }>().data;
            const ids = list.map((entry) => entry.id);
            expect(ids).toContain(mine.client.id);
            expect(ids).not.toContain(theirs.client.id);
            expect(ids).not.toContain(adminOwned.client.id);
            expect(list.every((entry) => entry.ownerUserId === developer.record.id)).toBe(true);

            for (const target of [theirs.client.id, adminOwned.client.id]) {
                expect((await api(developer, "GET", `/clients/${target}`)).statusCode).toBe(404);
                expect((await api(developer, "PATCH", `/clients/${target}`, { name: "hijack" })).statusCode).toBe(404);
                expect((await api(developer, "POST", `/clients/${target}/revoke`)).statusCode).toBe(404);
                expect((await api(developer, "POST", `/clients/${target}/secret/rotate`)).statusCode).toBe(404);
                expect((await api(developer, "GET", `/clients/${target}/keys`)).statusCode).toBe(404);
                expect((await createKey(developer, target)).statusCode).toBe(404);
            }
            const adminList = (await api(admin, "GET", "/clients")).json<{ data: ClientData[] }>().data.map((entry) => entry.id);
            expect(adminList).toEqual(expect.arrayContaining([mine.client.id, theirs.client.id, adminOwned.client.id]));
            // admins can manage developer clients too
            expect((await api(admin, "GET", `/clients/${theirs.client.id}/keys`)).statusCode).toBe(200);
        });

        it("enforces the client quota and frees a slot when a client is revoked", async () => {
            const crowded = await context.createUser(Role.ExternalDeveloper);
            const created: string[] = [];
            for (let index = 0; index < developerClientQuota; index += 1) {
                created.push((await createClient(crowded)).client.id);
            }
            const over = await api(crowded, "POST", "/clients", {
                name: "One too many",
                allowedScopes: ["catalog:read"],
                allowedGrants: ["client_credentials"]
            });
            expect(over.statusCode).toBe(409);
            await api(crowded, "POST", `/clients/${created[0] ?? ""}/revoke`);
            const again = await api(crowded, "POST", "/clients", {
                name: "Fits now",
                allowedScopes: ["catalog:read"],
                allowedGrants: ["client_credentials"]
            });
            expect(again.statusCode).toBe(201);
        });
    });
});
