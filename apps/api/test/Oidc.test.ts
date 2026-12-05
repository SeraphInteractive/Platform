import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign, type KeyObject } from "node:crypto";
import { eq } from "drizzle-orm";
import type { LightMyRequestResponse } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Role } from "../src/Domain/Roles.js";
import { integrationClients, oidcRefreshTokens, users, type IntegrationClientRecord } from "../src/Infrastructure/Database/Schema.js";
import { createTestContext, testConfiguration, type TestContext, type TestUser } from "./Support/TestApplication.js";

const redirectUri = "https://clustta.example.test/callback";
const issuer = testConfiguration.security.appUrl;
const formHeaders = { "content-type": "application/x-www-form-urlencoded" };

interface TokenBody {
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
    scope?: string;
    expires_in?: number;
    token_type?: string;
    error?: string;
}

function challengeOf(verifier: string): string {
    return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

function basic(clientId: string, secret: string): string {
    return `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(secret)}`).toString("base64")}`;
}

function segment(value: unknown): string {
    return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function clientAssertion(privateKey: KeyObject, clientId: string, overrides: Record<string, unknown> = {}): string {
    const input = `${segment({ alg: "ES256", kid: "client-key" })}.${segment({
        iss: clientId,
        sub: clientId,
        aud: `${issuer}/oauth/token`,
        exp: Math.floor(Date.now() / 1000) + 120,
        jti: randomUUID(),
        ...overrides
    })}`;
    return `${input}.${sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

describe("OIDC provider", () => {
    let context: TestContext;
    let user: TestUser;
    let secretCounter = 0;
    let addressCounter = 0;

    // the anonymous per-IP rate limit would otherwise throttle a single busy test client
    function inject(options: Parameters<TestContext["application"]["inject"]>[0] & object): Promise<LightMyRequestResponse> {
        addressCounter += 1;
        return context.application.inject({ remoteAddress: `10.${(addressCounter >> 8) & 255}.${addressCounter & 255}.1`, ...options });
    }

    beforeAll(async () => {
        context = await createTestContext();
        user = await context.createUser(Role.Voter);
    });

    afterAll(async () => {
        await context.close();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    async function confidentialClient(
        options: { scopes?: string[]; grants?: string[]; kind?: "confidential" | "public"; ownerUserId?: string; isSandbox?: boolean } = {}
    ): Promise<{ client: IntegrationClientRecord; secret: string }> {
        const { client } = await context.createIntegration({
            scopes: options.scopes ?? ["catalog:read", "tasks:read", "tasks:write", "tasks:review", "comments:write", "offline_access"],
            allowedGrants: options.grants
        });
        secretCounter += 1;
        const secret = `secret-${secretCounter}-${randomBytes(16).toString("hex")}`;
        const [updated] = await context.database
            .update(integrationClients)
            .set({
                kind: options.kind ?? "confidential",
                secretHash: createHash("sha256").update(secret).digest("hex"),
                ownerUserId: options.ownerUserId ?? null,
                isSandbox: options.isSandbox ?? false
            })
            .where(eq(integrationClients.id, client.id))
            .returning();
        return { client: updated ?? client, secret };
    }

    function form(values: Record<string, string>): string {
        return new URLSearchParams(values).toString();
    }

    function tokenRequest(
        values: Record<string, string>,
        headers: Record<string, string> = {},
        remoteAddress?: string
    ): Promise<LightMyRequestResponse> {
        return inject({
            method: "POST",
            url: "/oauth/token",
            headers: { ...formHeaders, ...headers },
            payload: form(values),
            ...(remoteAddress === undefined ? {} : { remoteAddress })
        });
    }

    function authorizeUrl(clientId: string, challenge: string, overrides: Record<string, string | undefined> = {}): string {
        const parameters: Record<string, string | undefined> = {
            response_type: "code",
            client_id: clientId,
            redirect_uri: redirectUri,
            scope: "openid profile catalog:read tasks:read tasks:write offline_access",
            state: "state-0123456789abcdef",
            nonce: "nonce-0123456789abcdef",
            code_challenge: challenge,
            code_challenge_method: "S256",
            ...overrides
        };
        const query = new URLSearchParams();
        for (const [name, value] of Object.entries(parameters)) {
            if (value !== undefined) {
                query.set(name, value);
            }
        }
        return `/oauth/authorize?${query.toString()}`;
    }

    /** Runs authorize + consent and returns the authorization code. */
    async function obtainCode(
        clientId: string,
        verifier: string,
        overrides: Record<string, string | undefined> = {},
        consenting: TestUser = user
    ): Promise<string> {
        const authorize = await inject({
            method: "GET",
            url: authorizeUrl(clientId, challengeOf(verifier), overrides)
        });
        expect(authorize.statusCode).toBe(302);
        const location = new URL(String(authorize.headers.location));
        expect(location.origin).toBe("https://app.example.test");
        expect(location.pathname).toMatch(/^\/oauth\/consent\/[A-Za-z0-9_-]{43}$/u);
        const id = location.pathname.split("/").pop() ?? "";
        const decision = await inject({
            method: "POST",
            url: `/api/v1/oauth/authorize/requests/${id}`,
            headers: consenting.headers,
            payload: { decision: "approve" }
        });
        expect(decision.statusCode).toBe(200);
        const redirect = new URL(decision.json<{ data: { redirectUrl: string } }>().data.redirectUrl);
        expect(redirect.origin + redirect.pathname).toBe(redirectUri);
        expect(redirect.searchParams.get("state")).toBe(overrides.state ?? "state-0123456789abcdef");
        expect(redirect.searchParams.get("iss")).toBe(issuer);
        return redirect.searchParams.get("code") ?? "";
    }

    async function exchange(
        client: IntegrationClientRecord,
        secret: string,
        scopeOverrides: Record<string, string | undefined> = {}
    ): Promise<{ response: LightMyRequestResponse; body: TokenBody; code: string; verifier: string }> {
        const verifier = randomBytes(32).toString("base64url");
        const code = await obtainCode(client.clientId, verifier, scopeOverrides);
        const response = await tokenRequest(
            { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier },
            { authorization: basic(client.clientId, secret) }
        );
        return { response, body: response.json<TokenBody>(), code, verifier };
    }

    function whoami(token: string): Promise<LightMyRequestResponse> {
        return inject({ method: "GET", url: "/external/v1/whoami", headers: { authorization: `Bearer ${token}` } });
    }

    it("publishes discovery metadata and a JWKS without private material", async () => {
        const discovery = await inject({ method: "GET", url: "/.well-known/openid-configuration" });
        expect(discovery.statusCode).toBe(200);
        const metadata = discovery.json<Record<string, unknown>>();
        expect(metadata.issuer).toBe(issuer);
        expect(metadata.token_endpoint).toBe(`${issuer}/oauth/token`);
        expect(metadata.code_challenge_methods_supported).toEqual(["S256"]);
        expect(metadata.subject_types_supported).toEqual(["pairwise"]);
        const jwks = await inject({ method: "GET", url: "/.well-known/jwks.json" });
        const keys = jwks.json<{ keys: Record<string, unknown>[] }>().keys;
        expect(keys.length).toBeGreaterThanOrEqual(1);
        expect(keys[0]).toMatchObject({ kty: "EC", crv: "P-256", alg: "ES256", use: "sig" });
        expect(keys[0]).not.toHaveProperty("d");
        const stored = await context.database.query.oidcSigningKeys.findMany();
        expect(stored[0]?.privateKeyEncrypted.startsWith("v1.")).toBe(true);
    });

    describe("authorization endpoint", () => {
        it("never redirects to an unregistered or non-exact redirect_uri", async () => {
            const { client } = await confidentialClient();
            for (const uri of [
                `${redirectUri}/extra`,
                `${redirectUri}?a=b`,
                "https://evil.example.test/callback",
                "http://clustta.example.test/callback"
            ]) {
                const response = await inject({
                    method: "GET",
                    url: authorizeUrl(client.clientId, challengeOf("v".repeat(43)), { redirect_uri: uri })
                });
                expect(response.statusCode).toBe(400);
                expect(response.headers.location).toBeUndefined();
                expect(response.json<TokenBody>().error).toBe("invalid_request");
            }
            const unknown = await inject({ method: "GET", url: authorizeUrl("nope", challengeOf("v".repeat(43))) });
            expect(unknown.statusCode).toBe(400);
        });

        it("requires PKCE S256, state and nonce, and reports errors through the redirect with iss", async () => {
            const { client } = await confidentialClient();
            const challenge = challengeOf("v".repeat(43));
            const cases: Record<string, string | undefined>[] = [
                { code_challenge: undefined },
                { code_challenge_method: "plain" },
                { code_challenge_method: undefined },
                { state: undefined },
                { nonce: "short" }
            ];
            for (const overrides of cases) {
                const response = await inject({
                    method: "GET",
                    url: authorizeUrl(client.clientId, challenge, overrides)
                });
                expect(response.statusCode).toBe(302);
                const location = new URL(String(response.headers.location));
                expect(location.origin + location.pathname).toBe(redirectUri);
                expect(location.searchParams.get("error")).toBe("invalid_request");
                expect(location.searchParams.get("iss")).toBe(issuer);
            }
        });

        it("validates scopes against the client's allowed scopes", async () => {
            const { client } = await confidentialClient({ scopes: ["catalog:read"] });
            const challenge = challengeOf("v".repeat(43));
            for (const scope of ["openid tasks:write", "openid made:up", "catalog:read", "openid catalog:read offline_access"]) {
                const response = await inject({
                    method: "GET",
                    url: authorizeUrl(client.clientId, challenge, { scope })
                });
                expect(response.statusCode).toBe(302);
                expect(new URL(String(response.headers.location)).searchParams.get("error")).toBe("invalid_scope");
            }
        });

        it("requires a signed-in user for consent and lets them deny once", async () => {
            const { client } = await confidentialClient();
            const authorize = await inject({
                method: "GET",
                url: authorizeUrl(client.clientId, challengeOf("v".repeat(43)))
            });
            const id = new URL(String(authorize.headers.location)).pathname.split("/").pop() ?? "";
            const anonymous = await inject({ method: "GET", url: `/api/v1/oauth/authorize/requests/${id}` });
            expect(anonymous.statusCode).toBe(401);
            const described = await inject({
                method: "GET",
                url: `/api/v1/oauth/authorize/requests/${id}`,
                headers: user.headers
            });
            expect(described.statusCode).toBe(200);
            const view = described.json<{ data: { client: { name: string }; scopes: { scope: string }[] } }>().data;
            expect(view.client.name).toBe(client.name);
            expect(view.scopes.map((entry) => entry.scope)).toContain("tasks:write");
            const denied = await inject({
                method: "POST",
                url: `/api/v1/oauth/authorize/requests/${id}`,
                headers: user.headers,
                payload: { decision: "deny" }
            });
            const redirect = new URL(denied.json<{ data: { redirectUrl: string } }>().data.redirectUrl);
            expect(redirect.searchParams.get("error")).toBe("access_denied");
            expect(redirect.searchParams.get("code")).toBeNull();
            const again = await inject({
                method: "POST",
                url: `/api/v1/oauth/authorize/requests/${id}`,
                headers: user.headers,
                payload: { decision: "approve" }
            });
            expect(again.statusCode).toBe(404);
        });

        it("keeps a developer's sandbox client private to its owner", async () => {
            const developer = await context.createUser(Role.ExternalDeveloper);
            const { client } = await confidentialClient({ ownerUserId: developer.record.id, isSandbox: true });
            const authorize = await inject({
                method: "GET",
                url: authorizeUrl(client.clientId, challengeOf("v".repeat(43)))
            });
            const id = new URL(String(authorize.headers.location)).pathname.split("/").pop() ?? "";
            const stranger = await inject({
                method: "GET",
                url: `/api/v1/oauth/authorize/requests/${id}`,
                headers: user.headers
            });
            expect(stranger.statusCode).toBe(403);
            const owner = await inject({
                method: "GET",
                url: `/api/v1/oauth/authorize/requests/${id}`,
                headers: developer.headers
            });
            expect(owner.statusCode).toBe(200);
        });
    });

    describe("authorization code grant", () => {
        it("issues pairwise user tokens that authenticate against the external API", async () => {
            const { client, secret } = await confidentialClient();
            const { response, body } = await exchange(client, secret);
            expect(response.statusCode).toBe(200);
            expect(response.headers["cache-control"]).toBe("no-store");
            expect(body.token_type).toBe("Bearer");
            expect(body.expires_in).toBe(600);
            expect(body.refresh_token).toBeDefined();
            expect(body.id_token).toBeDefined();
            const claims = JSON.parse(Buffer.from((body.access_token ?? "").split(".")[1] ?? "", "base64url").toString("utf8")) as Record<
                string,
                unknown
            >;
            expect(claims).toMatchObject({ iss: issuer, aud: `${issuer}/external`, client_id: client.clientId });
            expect(claims.exp).toBe((claims.iat as number) + 600);
            expect(claims.sub).not.toBe(user.record.id);
            expect(JSON.stringify(claims)).not.toContain(user.record.id);
            expect(JSON.stringify(claims)).not.toContain(user.record.discordId);
            const result = await whoami(body.access_token ?? "");
            expect(result.statusCode).toBe(200);
            const data = result.json<{ data: { kind: string; credential: string; user: { id: string }; scopes: string[] } }>().data;
            expect(data).toMatchObject({ kind: "user", credential: "oidc", user: { id: user.record.id } });
            expect(data.scopes).toEqual(["catalog:read", "offline_access", "tasks:read", "tasks:write"]);
        });

        it("only issues refresh tokens when offline_access was granted", async () => {
            const { client, secret } = await confidentialClient();
            const { body } = await exchange(client, secret, { scope: "openid catalog:read" });
            expect(body.access_token).toBeDefined();
            expect(body.refresh_token).toBeUndefined();
        });

        it("accepts a code exactly once", async () => {
            const { client, secret } = await confidentialClient();
            const { response, code, verifier, body } = await exchange(client, secret);
            expect(response.statusCode).toBe(200);
            const replay = await tokenRequest(
                { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier },
                { authorization: basic(client.clientId, secret) }
            );
            expect(replay.statusCode).toBe(400);
            expect(replay.json<TokenBody>().error).toBe("invalid_grant");
            // replaying a spent code also revokes what it produced
            expect((await whoami(body.access_token ?? "")).statusCode).toBe(401);
            const refreshed = await tokenRequest(
                { grant_type: "refresh_token", refresh_token: body.refresh_token ?? "" },
                { authorization: basic(client.clientId, secret) }
            );
            expect(refreshed.statusCode).toBe(400);
        });

        it("rejects a wrong PKCE verifier, redirect_uri or client, and burns the code", async () => {
            const { client, secret } = await confidentialClient();
            const other = await confidentialClient();
            const auth = { authorization: basic(client.clientId, secret) };
            const verifier = randomBytes(32).toString("base64url");

            let code = await obtainCode(client.clientId, verifier);
            let response = await tokenRequest(
                { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: randomBytes(32).toString("base64url") },
                auth
            );
            expect(response.json<TokenBody>().error).toBe("invalid_grant");
            // the code was consumed by the failed attempt
            response = await tokenRequest(
                { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier },
                auth
            );
            expect(response.json<TokenBody>().error).toBe("invalid_grant");

            code = await obtainCode(client.clientId, verifier);
            response = await tokenRequest(
                { grant_type: "authorization_code", code, redirect_uri: `${redirectUri}/other`, code_verifier: verifier },
                auth
            );
            expect(response.json<TokenBody>().error).toBe("invalid_grant");

            code = await obtainCode(client.clientId, verifier);
            response = await tokenRequest(
                { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier },
                { authorization: basic(other.client.clientId, other.secret) }
            );
            expect(response.json<TokenBody>().error).toBe("invalid_grant");

            response = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri }, auth);
            expect(response.json<TokenBody>().error).toBe("invalid_request");
        });

        it("serves public clients with PKCE alone and refuses them a secret", async () => {
            const { client } = await confidentialClient({ kind: "public", grants: ["authorization_code", "refresh_token"] });
            const verifier = randomBytes(32).toString("base64url");
            const code = await obtainCode(client.clientId, verifier);
            const response = await tokenRequest({
                grant_type: "authorization_code",
                client_id: client.clientId,
                code,
                redirect_uri: redirectUri,
                code_verifier: verifier
            });
            expect(response.statusCode).toBe(200);
            const other = await confidentialClient({ kind: "public", grants: ["authorization_code"] });
            const withSecret = await tokenRequest(
                { grant_type: "client_credentials" },
                { authorization: basic(other.client.clientId, other.secret) }
            );
            expect(withSecret.statusCode).toBe(401);
        });

        it("returns userinfo with a per-client subject and no platform identifiers", async () => {
            const first = await confidentialClient();
            const second = await confidentialClient();
            const a = (await exchange(first.client, first.secret)).body;
            const b = (await exchange(second.client, second.secret)).body;
            const infoA = await inject({
                method: "GET",
                url: "/oauth/userinfo",
                headers: { authorization: `Bearer ${a.access_token ?? ""}` }
            });
            const infoB = await inject({
                method: "GET",
                url: "/oauth/userinfo",
                headers: { authorization: `Bearer ${b.access_token ?? ""}` }
            });
            expect(infoA.statusCode).toBe(200);
            const claimsA = infoA.json<Record<string, string>>();
            expect(claimsA.preferred_username).toBe(user.record.discordUsername);
            expect(claimsA.sub).not.toBe(infoB.json<Record<string, string>>().sub);
            expect(JSON.stringify(claimsA)).not.toContain(user.record.discordId);
            const anonymous = await inject({ method: "GET", url: "/oauth/userinfo" });
            expect(anonymous.statusCode).toBe(401);
        });
    });

    describe("refresh tokens", () => {
        it("rotates on every use and revokes the whole family when a rotated token is replayed", async () => {
            const { client, secret } = await confidentialClient();
            const auth = { authorization: basic(client.clientId, secret) };
            const { body } = await exchange(client, secret);
            const first = await tokenRequest({ grant_type: "refresh_token", refresh_token: body.refresh_token ?? "" }, auth);
            expect(first.statusCode).toBe(200);
            const rotated = first.json<TokenBody>();
            expect(rotated.refresh_token).toBeDefined();
            expect(rotated.refresh_token).not.toBe(body.refresh_token);
            expect((await whoami(rotated.access_token ?? "")).statusCode).toBe(200);

            const second = await tokenRequest({ grant_type: "refresh_token", refresh_token: rotated.refresh_token ?? "" }, auth);
            expect(second.statusCode).toBe(200);
            const latest = second.json<TokenBody>();

            // replaying the first (already used) token is theft evidence
            const replay = await tokenRequest({ grant_type: "refresh_token", refresh_token: body.refresh_token ?? "" }, auth);
            expect(replay.statusCode).toBe(400);
            expect(replay.json<TokenBody>().error).toBe("invalid_grant");

            const afterReplay = await tokenRequest({ grant_type: "refresh_token", refresh_token: latest.refresh_token ?? "" }, auth);
            expect(afterReplay.statusCode).toBe(400);
            const rows = await context.database.select().from(oidcRefreshTokens).where(eq(oidcRefreshTokens.clientId, client.id));
            expect(rows.every((row) => row.revokedAt !== null)).toBe(true);
        });

        it("only narrows scope, never widens it, and is bound to the client", async () => {
            const { client, secret } = await confidentialClient();
            const other = await confidentialClient();
            const auth = { authorization: basic(client.clientId, secret) };
            const { body } = await exchange(client, secret);
            const widened = await tokenRequest(
                { grant_type: "refresh_token", refresh_token: body.refresh_token ?? "", scope: "tasks:review" },
                auth
            );
            expect(widened.json<TokenBody>().error).toBe("invalid_scope");
            const stolen = await tokenRequest(
                { grant_type: "refresh_token", refresh_token: body.refresh_token ?? "" },
                { authorization: basic(other.client.clientId, other.secret) }
            );
            expect(stolen.json<TokenBody>().error).toBe("invalid_grant");
        });

        it("stops working when the user is blacklisted", async () => {
            const target = await context.createUser(Role.Voter);
            const { client, secret } = await confidentialClient();
            const auth = { authorization: basic(client.clientId, secret) };
            const verifier = randomBytes(32).toString("base64url");
            const code = await obtainCode(client.clientId, verifier, {}, target);
            const issued = (
                await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier }, auth)
            ).json<TokenBody>();
            expect((await whoami(issued.access_token ?? "")).statusCode).toBe(200);
            await context.database.update(users).set({ isBlacklisted: true }).where(eq(users.id, target.record.id));
            expect((await whoami(issued.access_token ?? "")).statusCode).toBe(401);
            const refreshed = await tokenRequest({ grant_type: "refresh_token", refresh_token: issued.refresh_token ?? "" }, auth);
            expect(refreshed.statusCode).toBe(400);
        });
    });

    describe("client credentials", () => {
        it("issues machine tokens limited to allowed machine scopes and never tasks:review", async () => {
            const { client, secret } = await confidentialClient();
            const auth = { authorization: basic(client.clientId, secret) };
            const response = await tokenRequest({ grant_type: "client_credentials" }, auth);
            expect(response.statusCode).toBe(200);
            const body = response.json<TokenBody>();
            expect(body.refresh_token).toBeUndefined();
            expect(body.id_token).toBeUndefined();
            expect(body.scope?.split(" ")).not.toContain("tasks:review");
            expect(body.scope?.split(" ")).not.toContain("offline_access");
            const result = await whoami(body.access_token ?? "");
            expect(result.statusCode).toBe(200);
            expect(result.json<{ data: { kind: string; credential: string; user: unknown } }>().data).toMatchObject({
                kind: "integration",
                credential: "client_credentials",
                user: null
            });

            const narrowed = await tokenRequest({ grant_type: "client_credentials", scope: "catalog:read" }, auth);
            expect(narrowed.json<TokenBody>().scope).toBe("catalog:read");
            for (const scope of ["tasks:review", "offline_access", "openid", "files:write"]) {
                const rejected = await tokenRequest({ grant_type: "client_credentials", scope }, auth);
                expect(rejected.statusCode).toBe(400);
                expect(rejected.json<TokenBody>().error).toBe("invalid_scope");
            }
        });

        it("supports client_secret_post and rejects bad secrets with a Basic challenge", async () => {
            const { client, secret } = await confidentialClient();
            const post = await tokenRequest({ grant_type: "client_credentials", client_id: client.clientId, client_secret: secret });
            expect(post.statusCode).toBe(200);
            const bad = await tokenRequest({ grant_type: "client_credentials" }, { authorization: basic(client.clientId, "wrong") });
            expect(bad.statusCode).toBe(401);
            expect(bad.json<TokenBody>().error).toBe("invalid_client");
            expect(bad.headers["www-authenticate"]).toContain("Basic");
            const unknown = await tokenRequest({ grant_type: "client_credentials" }, { authorization: basic("ghost", "wrong") });
            expect(unknown.statusCode).toBe(401);
        });

        it("refuses grants the client was not registered for and unknown grant types", async () => {
            const { client, secret } = await confidentialClient({ grants: ["authorization_code"] });
            const auth = { authorization: basic(client.clientId, secret) };
            const denied = await tokenRequest({ grant_type: "client_credentials" }, auth);
            expect(denied.json<TokenBody>().error).toBe("unauthorized_client");
            const password = await tokenRequest({ grant_type: "password", username: "a", password: "b" }, auth);
            expect(password.json<TokenBody>().error).toBe("unsupported_grant_type");
            const wrongAudience = await tokenRequest({ grant_type: "authorization_code", resource: "https://other.example.test" }, auth);
            expect(wrongAudience.json<TokenBody>().error).toBe("invalid_target");
        });

        it("authenticates with private_key_jwt and rejects a replayed assertion", async () => {
            const { client } = await confidentialClient();
            const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
            await context.database
                .update(integrationClients)
                .set({
                    secretHash: null,
                    jwks: { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "client-key", use: "sig", alg: "ES256" }] }
                })
                .where(eq(integrationClients.id, client.id));
            const assertionType = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

            const assertion = clientAssertion(privateKey, client.clientId);
            const request = { grant_type: "client_credentials", client_assertion_type: assertionType, client_assertion: assertion };
            const first = await tokenRequest(request);
            expect(first.statusCode).toBe(200);
            expect((await whoami(first.json<TokenBody>().access_token ?? "")).statusCode).toBe(200);
            const replay = await tokenRequest(request);
            expect(replay.statusCode).toBe(401);
            expect(replay.json<TokenBody>().error).toBe("invalid_client");

            const strangerKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
            const forged = await tokenRequest({ ...request, client_assertion: clientAssertion(strangerKey, client.clientId) });
            expect(forged.statusCode).toBe(401);
            const wrongAudience = await tokenRequest({
                ...request,
                client_assertion: clientAssertion(privateKey, client.clientId, { aud: "https://elsewhere.example.test/oauth/token" })
            });
            expect(wrongAudience.statusCode).toBe(401);
            const expired = await tokenRequest({
                ...request,
                client_assertion: clientAssertion(privateKey, client.clientId, { exp: Math.floor(Date.now() / 1000) - 600 })
            });
            expect(expired.statusCode).toBe(401);
            const tooLong = await tokenRequest({
                ...request,
                client_assertion: clientAssertion(privateKey, client.clientId, { exp: Math.floor(Date.now() / 1000) + 3600 })
            });
            expect(tooLong.statusCode).toBe(401);
        });

        it("rate limits repeated authentication failures per client", async () => {
            const { client, secret } = await confidentialClient();
            const address = "198.51.100.77";
            let last = 0;
            for (let attempt = 0; attempt < 21; attempt += 1) {
                const response = await tokenRequest(
                    { grant_type: "client_credentials" },
                    { authorization: basic(client.clientId, "wrong") },
                    address
                );
                last = response.statusCode;
            }
            expect(last).toBe(429);
            const valid = await tokenRequest(
                { grant_type: "client_credentials" },
                { authorization: basic(client.clientId, secret) },
                address
            );
            expect(valid.statusCode).toBe(429);
            expect(valid.headers["retry-after"]).toBeDefined();
        });
    });

    describe("token lifecycle against the external API", () => {
        async function machineToken(): Promise<{ token: string; client: IntegrationClientRecord; secret: string }> {
            const { client, secret } = await confidentialClient();
            const response = await tokenRequest({ grant_type: "client_credentials" }, { authorization: basic(client.clientId, secret) });
            return { token: response.json<TokenBody>().access_token ?? "", client, secret };
        }

        it("rejects expired tokens", async () => {
            const { token } = await machineToken();
            expect((await whoami(token)).statusCode).toBe(200);
            vi.useFakeTimers({ toFake: ["Date"] });
            vi.setSystemTime(Date.now() + 11 * 60_000);
            expect((await whoami(token)).statusCode).toBe(401);
        });

        it("rejects tampered, foreign-signed and malformed tokens", async () => {
            const { token } = await machineToken();
            const [header, payload, signature] = token.split(".") as [string, string, string];
            const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
            const tampered = `${header}.${segment({ ...claims, scope: "tasks:review tasks:write" })}.${signature}`;
            expect((await whoami(tampered)).statusCode).toBe(401);
            const foreign = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
            const input = `${header}.${payload}`;
            const forged = `${input}.${sign("sha256", Buffer.from(input), { key: foreign, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
            expect((await whoami(forged)).statusCode).toBe(401);
            const none = `${segment({ alg: "none", typ: "at+jwt" })}.${payload}.`;
            expect((await whoami(none)).statusCode).toBe(401);
            expect((await whoami("not-a-jwt")).statusCode).toBe(401);
        });

        it("rejects id tokens used as access tokens", async () => {
            const { client, secret } = await confidentialClient();
            const { body } = await exchange(client, secret);
            expect((await whoami(body.id_token ?? "")).statusCode).toBe(401);
        });

        it("revokes access tokens through RFC 7009 and reports them inactive through introspection", async () => {
            const { token, client, secret } = await machineToken();
            const auth = { authorization: basic(client.clientId, secret) };
            const live = await inject({
                method: "POST",
                url: "/oauth/introspect",
                headers: { ...formHeaders, ...auth },
                payload: form({ token })
            });
            expect(live.json<{ active: boolean; client_id: string; scope: string }>()).toMatchObject({
                active: true,
                client_id: client.clientId
            });

            const other = await confidentialClient();
            const foreign = await inject({
                method: "POST",
                url: "/oauth/introspect",
                headers: { ...formHeaders, authorization: basic(other.client.clientId, other.secret) },
                payload: form({ token })
            });
            expect(foreign.json<{ active: boolean }>().active).toBe(false);

            const revoked = await inject({
                method: "POST",
                url: "/oauth/revoke",
                headers: { ...formHeaders, ...auth },
                payload: form({ token, token_type_hint: "access_token" })
            });
            expect(revoked.statusCode).toBe(200);
            expect((await whoami(token)).statusCode).toBe(401);
            const after = await inject({
                method: "POST",
                url: "/oauth/introspect",
                headers: { ...formHeaders, ...auth },
                payload: form({ token })
            });
            expect(after.json<{ active: boolean }>().active).toBe(false);
            const anonymous = await inject({
                method: "POST",
                url: "/oauth/introspect",
                headers: formHeaders,
                payload: form({ token })
            });
            expect(anonymous.statusCode).toBe(400);
        });

        it("revokes refresh tokens and their family", async () => {
            const { client, secret } = await confidentialClient();
            const auth = { authorization: basic(client.clientId, secret) };
            const { body } = await exchange(client, secret);
            const revoked = await inject({
                method: "POST",
                url: "/oauth/revoke",
                headers: { ...formHeaders, ...auth },
                payload: form({ token: body.refresh_token ?? "" })
            });
            expect(revoked.statusCode).toBe(200);
            const refreshed = await tokenRequest({ grant_type: "refresh_token", refresh_token: body.refresh_token ?? "" }, auth);
            expect(refreshed.statusCode).toBe(400);
        });

        it("stops accepting tokens once the client is revoked", async () => {
            const { token, client } = await machineToken();
            expect((await whoami(token)).statusCode).toBe(200);
            await context.database.update(integrationClients).set({ revokedAt: new Date() }).where(eq(integrationClients.id, client.id));
            expect((await whoami(token)).statusCode).toBe(401);
        });

        it("rotates signing keys with overlap: old tokens stay valid, new tokens use the new kid", async () => {
            const { token } = await machineToken();
            const oldKid = (JSON.parse(Buffer.from(token.split(".")[0] ?? "", "base64url").toString("utf8")) as { kid: string }).kid;
            const newKid = await context.services.oidcService.rotateSigningKey();
            expect(newKid).not.toBe(oldKid);
            expect((await whoami(token)).statusCode).toBe(200);
            const jwks = await inject({ method: "GET", url: "/.well-known/jwks.json" });
            const kids = jwks.json<{ keys: { kid: string }[] }>().keys.map((key) => key.kid);
            expect(kids).toEqual(expect.arrayContaining([oldKid, newKid]));
            const fresh = await machineToken();
            const freshKid = (JSON.parse(Buffer.from(fresh.token.split(".")[0] ?? "", "base64url").toString("utf8")) as { kid: string })
                .kid;
            expect(freshKid).toBe(newKid);
            expect((await whoami(fresh.token)).statusCode).toBe(200);
        });
    });
});
