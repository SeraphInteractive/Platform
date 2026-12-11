import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, randomUUID, type KeyObject } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { ForbiddenError, NotFoundError } from "../../Common/Errors/ApplicationError.js";
import { PiiCipher } from "../../Common/Security/PiiCipher.js";
import type { AuthenticatedUser } from "../../Common/Security/Principal.js";
import { constantTimeEquals, hmacHex, sha256Hex, verifyPkceS256 } from "../../Common/Security/Secrets.js";
import type { ApplicationConfiguration } from "../../Configuration/ApplicationConfiguration.js";
import type { KeyValueStore } from "../../Infrastructure/Cache/KeyValueStore.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import {
    integrationClients,
    oidcRefreshTokens,
    oidcSigningKeys,
    users,
    type IntegrationClientRecord
} from "../../Infrastructure/Database/Schema.js";
import type { AccessTokenClaims, AccessTokenVerifier } from "../External/ExternalAuthenticator.js";
import { externalScopes, isExternalScope, machineScopes } from "../External/ExternalTypes.js";
import { isJwtAlgorithm, parseJwt, publicKeyFromJwk, signEs256, verifySignature } from "./Jwt.js";
import { OAuthError } from "./OidcErrors.js";

export const accessTokenTtlSeconds = 600;
export const authorizationCodeTtlSeconds = 60;
const consentTtlSeconds = 600;
const refreshIdleMs = 7 * 86_400_000;
const refreshAbsoluteMs = 30 * 86_400_000;
const signingKeyLifetimeMs = 30 * 86_400_000;
const signingKeyPublishGraceMs = 86_400_000;
const signingKeyRotateAheadMs = 7 * 86_400_000;
const signingKeyPublishDelayMs = 5 * 60_000;
const keyCacheMs = 30_000;
const clockSkewSeconds = 30;
const maximumAssertionLifetimeSeconds = 300;
const clientFailureLimit = 20;
const clientFailureWindowSeconds = 300;
const ipFailureLimit = 30;
const ipFailureWindowSeconds = 60;
const maximumParameterLength = 4096;
const clientAssertionType = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

const identityScopes: readonly string[] = ["openid", "profile"];

export const scopeDescriptions: Readonly<Record<string, string>> = {
    openid: "Confirm that it is you (no email or Discord identifiers are shared).",
    profile: "See your Stairway username.",
    "catalog:read": "Read projects, scenes, task types, statuses and departments.",
    "tasks:read": "Read tasks, comments and previews you can see.",
    "tasks:write": "Claim, assign, release and submit tasks on your behalf.",
    "tasks:review": "Approve tasks or request revisions on your behalf.",
    "entities:write": "Create, update and delete project entities and tasks.",
    "comments:write": "Post comments on tasks as you.",
    "files:write": "Upload preview files on your behalf.",
    offline_access: "Stay connected until you revoke access."
};

type ClientEndpoint = "token" | "revocation" | "introspection";

interface OidcEndpoints {
    readonly issuer: string;
    readonly audience: string;
    readonly authorization: string;
    readonly token: string;
    readonly revocation: string;
    readonly introspection: string;
    readonly userinfo: string;
    readonly jwks: string;
}

interface SigningKey {
    readonly kid: string;
    readonly publicJwk: Record<string, unknown>;
    readonly publicKey: KeyObject;
    readonly encryptedPrivateKey: string;
    readonly createdAt: Date;
    readonly retireAt: Date;
    readonly expiresAt: Date;
    privateKey?: KeyObject;
}

interface ConsentRecord {
    readonly clientId: string;
    readonly redirectUri: string;
    readonly scopes: readonly string[];
    readonly state: string;
    readonly nonce: string;
    readonly codeChallenge: string;
    readonly createdAt: number;
}

interface CodeRecord extends ConsentRecord {
    readonly userId: string;
    readonly authTime: number;
}

export interface ConsentRequestView {
    readonly id: string;
    readonly client: { readonly clientId: string; readonly name: string; readonly isSandbox: boolean };
    readonly redirectHost: string;
    readonly scopes: { readonly scope: string; readonly description: string }[];
    readonly expiresAt: string;
}

export interface TokenResponse {
    access_token: string;
    token_type: "Bearer";
    expires_in: number;
    scope: string;
    refresh_token?: string;
    id_token?: string;
}

export interface ClientRequest {
    readonly authorization: string | undefined;
    readonly body: Readonly<Record<string, string>>;
    readonly ip: string;
}

export interface IntrospectionResult {
    readonly active: boolean;
    readonly scope?: string;
    readonly client_id?: string;
    readonly sub?: string;
    readonly aud?: string;
    readonly iss?: string;
    readonly exp?: number;
    readonly iat?: number;
    readonly token_type?: string;
}

interface DecodedAccessToken {
    readonly claims: AccessTokenClaims;
    readonly subject: string;
    readonly issuedAt: number;
    readonly expiresAt: number;
}

function nowSeconds(): number {
    return Math.floor(Date.now() / 1000);
}

export function parseScopeList(raw: string | undefined): string[] {
    if (raw === undefined) {
        return [];
    }
    return [...new Set(raw.split(" ").filter((scope) => scope.length > 0))];
}

function newOpaqueToken(prefix: string): string {
    return `${prefix}${randomBytes(32).toString("base64url")}`;
}

/** OpenID Provider for the external API: ES256 signing keys, authorization code + PKCE, refresh rotation, client credentials. */
export class OidcService implements AccessTokenVerifier {
    private readonly cipher: PiiCipher;
    private readonly endpoints: OidcEndpoints;
    private keyCache: { readonly loadedAt: number; readonly keys: SigningKey[] } | null = null;
    private keyLoad: Promise<SigningKey[]> | null = null;

    public constructor(
        protected readonly database: Database,
        protected readonly store: KeyValueStore,
        protected readonly configuration: ApplicationConfiguration,
        protected readonly logger: FastifyBaseLogger
    ) {
        this.cipher = new PiiCipher(configuration.security.piiEncryptionKey, configuration.security.appKey);
        const issuer = configuration.security.appUrl.replace(/\/+$/u, "");
        this.endpoints = {
            issuer,
            audience: `${issuer}/external`,
            authorization: `${issuer}/oauth/authorize`,
            token: `${issuer}/oauth/token`,
            revocation: `${issuer}/oauth/revoke`,
            introspection: `${issuer}/oauth/introspect`,
            userinfo: `${issuer}/oauth/userinfo`,
            jwks: `${issuer}/.well-known/jwks.json`
        };
    }

    public get issuer(): string {
        return this.endpoints.issuer;
    }

    public get audience(): string {
        return this.endpoints.audience;
    }

    // ------------------------------------------------------------------ discovery and keys

    public discovery(): Record<string, unknown> {
        const e = this.endpoints;
        return {
            issuer: e.issuer,
            authorization_endpoint: e.authorization,
            token_endpoint: e.token,
            userinfo_endpoint: e.userinfo,
            jwks_uri: e.jwks,
            revocation_endpoint: e.revocation,
            introspection_endpoint: e.introspection,
            scopes_supported: [...identityScopes, ...externalScopes],
            response_types_supported: ["code"],
            response_modes_supported: ["query"],
            grant_types_supported: ["authorization_code", "refresh_token", "client_credentials"],
            subject_types_supported: ["pairwise"],
            id_token_signing_alg_values_supported: ["ES256"],
            token_endpoint_auth_methods_supported: ["private_key_jwt", "client_secret_basic", "none"],
            token_endpoint_auth_signing_alg_values_supported: ["ES256", "RS256"],
            code_challenge_methods_supported: ["S256"],
            claims_supported: ["sub", "iss", "aud", "exp", "iat", "auth_time", "nonce", "preferred_username", "updated_at"],
            authorization_response_iss_parameter_supported: true
        };
    }

    public async jwks(): Promise<{ keys: Record<string, unknown>[] }> {
        const keys = await this.loadKeys();
        return { keys: keys.map((key) => key.publicJwk) };
    }

    /** Creates a new signing key and retires the current ones from signing. They stay published until they expire. */
    public async rotateSigningKey(): Promise<string> {
        const now = new Date();
        await this.database.update(oidcSigningKeys).set({ retireAt: now }).where(gt(oidcSigningKeys.retireAt, now));
        const kid = await this.createSigningKey(now);
        this.keyCache = null;
        return kid;
    }

    private async createSigningKey(now: Date): Promise<string> {
        const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
        const kid = randomBytes(12).toString("base64url");
        const publicJwk = { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "ES256" };
        const retireAt = new Date(now.getTime() + signingKeyLifetimeMs);
        await this.database.insert(oidcSigningKeys).values({
            kid,
            alg: "ES256",
            publicJwk,
            privateKeyEncrypted: this.cipher.encrypt(privateKey.export({ format: "jwk" }), `oidc-signing-key:${kid}`),
            createdAt: now,
            retireAt,
            expiresAt: new Date(retireAt.getTime() + signingKeyPublishGraceMs)
        });
        return kid;
    }

    private loadKeys(force = false): Promise<SigningKey[]> {
        const cache = this.keyCache;
        if (!force && cache !== null && Date.now() - cache.loadedAt < keyCacheMs) {
            return Promise.resolve(cache.keys);
        }
        this.keyLoad ??= this.readKeys().finally(() => {
            this.keyLoad = null;
        });
        return this.keyLoad;
    }

    private async readKeys(): Promise<SigningKey[]> {
        const now = new Date();
        let rows = await this.database.select().from(oidcSigningKeys).where(gt(oidcSigningKeys.expiresAt, now));
        if (!rows.some((row) => row.retireAt.getTime() > now.getTime() + signingKeyRotateAheadMs)) {
            await this.createSigningKey(now);
            rows = await this.database.select().from(oidcSigningKeys).where(gt(oidcSigningKeys.expiresAt, now));
        }
        const keys: SigningKey[] = [];
        for (const row of rows) {
            const publicKey = publicKeyFromJwk("ES256", row.publicJwk);
            if (publicKey !== null) {
                keys.push({
                    kid: row.kid,
                    publicJwk: row.publicJwk,
                    publicKey,
                    encryptedPrivateKey: row.privateKeyEncrypted,
                    createdAt: row.createdAt,
                    retireAt: row.retireAt,
                    expiresAt: row.expiresAt
                });
            }
        }
        this.keyCache = { loadedAt: Date.now(), keys };
        return keys;
    }

    private async signingKey(): Promise<{ kid: string; privateKey: KeyObject }> {
        const keys = await this.loadKeys();
        const now = Date.now();
        const active = keys.filter((key) => key.retireAt.getTime() > now).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        // a freshly published key is only used once relying parties have had time to fetch it
        const chosen = active.find((key) => key.createdAt.getTime() <= now - signingKeyPublishDelayMs) ?? active[0];
        if (chosen === undefined) {
            throw new Error("No active OIDC signing key.");
        }
        chosen.privateKey ??= createPrivateKey({
            key: this.cipher.decrypt(chosen.encryptedPrivateKey, `oidc-signing-key:${chosen.kid}`) as never,
            format: "jwk"
        });
        return { kid: chosen.kid, privateKey: chosen.privateKey };
    }

    private async publishedKey(kid: string): Promise<SigningKey | null> {
        const find = (keys: readonly SigningKey[]): SigningKey | null =>
            keys.find((key) => key.kid === kid && key.expiresAt.getTime() > Date.now()) ?? null;
        const cached = find(await this.loadKeys());
        if (cached !== null) {
            return cached;
        }
        const cacheAge = this.keyCache === null ? Number.POSITIVE_INFINITY : Date.now() - this.keyCache.loadedAt;
        // another instance may have created the key; unknown kids must not force a reload on every request
        return cacheAge > 5000 ? find(await this.loadKeys(true)) : null;
    }

    // ------------------------------------------------------------------ access tokens

    private pairwiseSubject(clientId: string, userId: string): string {
        return hmacHex(this.configuration.security.appKey, `oidc-sub|${clientId}|${userId}`, 48);
    }

    private async issueAccessToken(
        client: IntegrationClientRecord,
        scopes: readonly string[],
        userId: string | null
    ): Promise<{ token: string; jti: string }> {
        const key = await this.signingKey();
        const issuedAt = nowSeconds();
        const jti = randomUUID();
        const payload: Record<string, unknown> = {
            iss: this.endpoints.issuer,
            sub: userId === null ? client.clientId : this.pairwiseSubject(client.clientId, userId),
            aud: this.endpoints.audience,
            iat: issuedAt,
            nbf: issuedAt,
            exp: issuedAt + accessTokenTtlSeconds,
            jti,
            client_id: client.clientId,
            scope: scopes.join(" ")
        };
        if (userId !== null) {
            // the pairwise subject is not reversible, so the internal id travels encrypted for our own verifier
            payload.uid = this.cipher.encrypt(userId, `oidc-uid:${jti}`);
        }
        return { token: signEs256(key.privateKey, { typ: "at+jwt", kid: key.kid }, payload), jti };
    }

    private async decodeAccessToken(token: string): Promise<DecodedAccessToken | null> {
        const jwt = parseJwt(token);
        const kid = jwt?.header.kid;
        if (jwt === null || jwt.header.alg !== "ES256" || jwt.header.typ !== "at+jwt" || typeof kid !== "string") {
            return null;
        }
        const key = await this.publishedKey(kid);
        if (key === null || !verifySignature("ES256", jwt, key.publicKey)) {
            return null;
        }
        const { iss, aud, exp, nbf, iat, jti, client_id: clientId, scope, uid, sub } = jwt.payload;
        const now = nowSeconds();
        const audiences: unknown[] = Array.isArray(aud) ? aud : [aud];
        if (
            iss !== this.endpoints.issuer ||
            !audiences.includes(this.endpoints.audience) ||
            typeof exp !== "number" ||
            exp <= now ||
            (nbf !== undefined && (typeof nbf !== "number" || nbf > now + clockSkewSeconds)) ||
            typeof iat !== "number" ||
            typeof jti !== "string" ||
            typeof clientId !== "string" ||
            typeof scope !== "string" ||
            typeof sub !== "string"
        ) {
            return null;
        }
        let userId: string | null = null;
        if (uid !== undefined) {
            try {
                const decrypted = this.cipher.decrypt(typeof uid === "string" ? uid : "", `oidc-uid:${jti}`);
                if (typeof decrypted !== "string") {
                    return null;
                }
                userId = decrypted;
            } catch {
                return null;
            }
        }
        if ((await this.store.get(`oidc:revoked-jti:${jti}`)) !== null) {
            return null;
        }
        return { claims: { jti, clientId, userId, scopes: parseScopeList(scope) }, subject: sub, issuedAt: iat, expiresAt: exp };
    }

    public async verifyAccessToken(token: string): Promise<AccessTokenClaims | null> {
        return (await this.decodeAccessToken(token))?.claims ?? null;
    }

    private async denyJti(jti: string, expiresAt: number): Promise<void> {
        const ttl = Math.max(1, expiresAt - nowSeconds() + clockSkewSeconds);
        await this.store.set(`oidc:revoked-jti:${jti}`, "1", ttl);
    }

    // ------------------------------------------------------------------ authorization endpoint

    private async findClient(clientId: string): Promise<IntegrationClientRecord | null> {
        if (clientId.length === 0 || clientId.length > 64) {
            return null;
        }
        const [client] = await this.database.select().from(integrationClients).where(eq(integrationClients.clientId, clientId)).limit(1);
        return client === undefined || client.revokedAt !== null ? null : client;
    }

    private redirectWith(redirectUri: string, parameters: Readonly<Record<string, string | undefined>>): string {
        const url = new URL(redirectUri);
        for (const [name, value] of Object.entries(parameters)) {
            if (value !== undefined) {
                url.searchParams.set(name, value);
            }
        }
        url.searchParams.set("iss", this.endpoints.issuer);
        return url.toString();
    }

    private webConsentUrl(id: string): string {
        const origin = this.configuration.security.corsOrigins[0] ?? this.endpoints.issuer;
        return `${origin.replace(/\/+$/u, "")}/oauth/consent/${id}`;
    }

    private validateAuthorizationScopes(client: IntegrationClientRecord, requested: readonly string[]): string | null {
        if (!requested.includes("openid")) {
            return "The scope parameter must include openid.";
        }
        for (const scope of requested) {
            const isIdentity = identityScopes.includes(scope);
            if (!isIdentity && !isExternalScope(scope)) {
                return `Unknown scope ${scope}.`;
            }
            if (!isIdentity && !client.allowedScopes.includes(scope)) {
                return `The client may not request the scope ${scope}.`;
            }
        }
        if (requested.includes("offline_access") && !client.allowedGrants.includes("refresh_token")) {
            return "This client may not obtain refresh tokens.";
        }
        return null;
    }

    /** Validates an authorization request and returns where to send the browser next (web consent page or an error redirect). */
    public async authorize(query: Readonly<Record<string, string | undefined>>): Promise<string> {
        const client = await this.findClient(query.client_id ?? "");
        const redirectUri = query.redirect_uri;
        // never redirect to an unverified location
        if (client === null) {
            throw OAuthError.badRequest("invalid_request", "The client_id is unknown or revoked.");
        }
        if (redirectUri === undefined || !client.redirectUris.includes(redirectUri)) {
            throw OAuthError.badRequest("invalid_request", "The redirect_uri does not match a registered redirect URI.");
        }
        const state = query.state;
        const fail = (error: string, description: string): string =>
            this.redirectWith(redirectUri, { error, error_description: description, state });

        if (!client.allowedGrants.includes("authorization_code")) {
            return fail("unauthorized_client", "This client may not use the authorization code flow.");
        }
        if (query.response_type !== "code") {
            return fail("unsupported_response_type", "Only response_type=code is supported.");
        }
        if (state === undefined || state.length < 16 || state.length > 256) {
            return fail("invalid_request", "The state parameter must be 16 to 256 characters.");
        }
        const nonce = query.nonce;
        if (nonce === undefined || nonce.length < 16 || nonce.length > 256) {
            return fail("invalid_request", "The nonce parameter must be 16 to 256 characters.");
        }
        const challenge = query.code_challenge;
        if (query.code_challenge_method !== "S256" || challenge === undefined || !/^[A-Za-z0-9_-]{43}$/u.test(challenge)) {
            return fail("invalid_request", "PKCE with code_challenge_method=S256 and a 43 character code_challenge is required.");
        }
        if (query.resource !== undefined && query.resource !== this.endpoints.audience) {
            return fail("invalid_target", "The resource must be the external API audience.");
        }
        const scopes = parseScopeList(query.scope);
        const scopeProblem = this.validateAuthorizationScopes(client, scopes);
        if (scopeProblem !== null) {
            return fail("invalid_scope", scopeProblem);
        }
        if (query.prompt === "none") {
            return fail("interaction_required", "User interaction is required.");
        }
        const id = randomBytes(32).toString("base64url");
        const record: ConsentRecord = {
            clientId: client.clientId,
            redirectUri,
            scopes,
            state,
            nonce,
            codeChallenge: challenge,
            createdAt: Date.now()
        };
        await this.store.set(`oidc:consent:${id}`, JSON.stringify(record), consentTtlSeconds);
        return this.webConsentUrl(id);
    }

    private async readConsent(id: string, take: boolean): Promise<{ record: ConsentRecord; client: IntegrationClientRecord }> {
        if (!/^[A-Za-z0-9_-]{43}$/u.test(id)) {
            throw new NotFoundError("Authorization request");
        }
        const key = `oidc:consent:${id}`;
        const raw = take ? await this.store.take(key) : await this.store.get(key);
        if (raw === null) {
            throw new NotFoundError("Authorization request");
        }
        const record = JSON.parse(raw) as ConsentRecord;
        const client = await this.findClient(record.clientId);
        if (client === null) {
            throw new NotFoundError("Authorization request");
        }
        return { record, client };
    }

    private assertMayAuthorise(client: IntegrationClientRecord, user: AuthenticatedUser): void {
        if (user.isBlacklisted) {
            throw new ForbiddenError("This account cannot authorize applications.");
        }
        if (client.isSandbox && client.ownerUserId !== null && client.ownerUserId !== user.id) {
            throw new ForbiddenError("This sandbox application can only be authorized by its developer.");
        }
    }

    public async describeConsent(id: string, user: AuthenticatedUser): Promise<ConsentRequestView> {
        const { record, client } = await this.readConsent(id, false);
        this.assertMayAuthorise(client, user);
        return {
            id,
            client: { clientId: client.clientId, name: client.name, isSandbox: client.isSandbox },
            redirectHost: new URL(record.redirectUri).host,
            scopes: record.scopes.map((scope) => ({ scope, description: scopeDescriptions[scope] ?? scope })),
            expiresAt: new Date(record.createdAt + consentTtlSeconds * 1000).toISOString()
        };
    }

    /** Records the user's decision and returns the URL the browser must be sent to. A request can be decided once. */
    public async decideConsent(
        id: string,
        user: AuthenticatedUser,
        approve: boolean
    ): Promise<{ redirectUrl: string; clientRowId: string }> {
        const { record, client } = await this.readConsent(id, true);
        this.assertMayAuthorise(client, user);
        if (!approve) {
            const redirectUrl = this.redirectWith(record.redirectUri, {
                error: "access_denied",
                error_description: "The user denied the request.",
                state: record.state
            });
            return { redirectUrl, clientRowId: client.id };
        }
        const code = newOpaqueToken("stw_ac_");
        const codeRecord: CodeRecord = { ...record, userId: user.id, authTime: nowSeconds() };
        await this.store.set(`oidc:code:${sha256Hex(code)}`, JSON.stringify(codeRecord), authorizationCodeTtlSeconds);
        return { redirectUrl: this.redirectWith(record.redirectUri, { code, state: record.state }), clientRowId: client.id };
    }

    // ------------------------------------------------------------------ client authentication

    private async authenticateClient(request: ClientRequest, endpoint: ClientEndpoint): Promise<IntegrationClientRecord> {
        const ipKey = `oidc:fail-ip:${request.ip}`;
        if (Number((await this.store.get(ipKey)) ?? "0") >= ipFailureLimit) {
            throw new OAuthError(429, "temporarily_unavailable", "Too many failed client authentications. Retry later.", {
                "Retry-After": String(ipFailureWindowSeconds)
            });
        }
        const { body } = request;
        let clientId = body.client_id;
        let secret = body.client_secret;
        let usedBasic = false;
        if (request.authorization !== undefined) {
            const match = /^Basic ([A-Za-z0-9+/=_-]{1,2048})$/iu.exec(request.authorization);
            const decoded = match?.[1] === undefined ? null : Buffer.from(match[1], "base64").toString("utf8");
            const separator = decoded === null ? -1 : decoded.indexOf(":");
            if (decoded === null || separator < 1) {
                throw OAuthError.badRequest("invalid_request", "The Authorization header must use the Basic scheme.");
            }
            let basicId: string;
            try {
                basicId = decodeURIComponent(decoded.slice(0, separator));
                secret = decodeURIComponent(decoded.slice(separator + 1));
            } catch {
                throw OAuthError.badRequest("invalid_request", "The Basic credentials are malformed.");
            }
            if (body.client_secret !== undefined || (clientId !== undefined && clientId !== basicId)) {
                throw OAuthError.badRequest("invalid_request", "Use one client authentication method with a consistent client_id.");
            }
            clientId = basicId;
            usedBasic = true;
        }
        const assertion = body.client_assertion;
        if (assertion !== undefined) {
            if (body.client_assertion_type !== clientAssertionType || secret !== undefined) {
                throw OAuthError.badRequest("invalid_request", "Use one client authentication method with a supported assertion type.");
            }
            const claimed = parseJwt(assertion)?.payload.iss;
            clientId ??= typeof claimed === "string" ? claimed : undefined;
        }
        if (clientId === undefined || clientId.length === 0 || clientId.length > 64) {
            throw OAuthError.badRequest("invalid_request", "Client authentication is required.");
        }
        const clientKey = `oidc:fail-client:${clientId}`;
        if (Number((await this.store.get(clientKey)) ?? "0") >= clientFailureLimit) {
            throw new OAuthError(429, "temporarily_unavailable", "Too many failed authentications for this client. Retry later.", {
                "Retry-After": String(clientFailureWindowSeconds)
            });
        }
        const challenge: Record<string, string> = usedBasic ? { "WWW-Authenticate": 'Basic realm="oauth", charset="UTF-8"' } : {};
        const reject = async (reason: string): Promise<never> => {
            this.logger.warn({ clientId, endpoint, reason, ip: request.ip }, "oauth client authentication failed");
            await this.store.incrementWithin(ipKey, ipFailureWindowSeconds);
            await this.store.incrementWithin(clientKey, clientFailureWindowSeconds);
            throw new OAuthError(401, "invalid_client", "Client authentication failed.", challenge);
        };

        const client = await this.findClient(clientId);
        if (client === null) {
            return reject("unknown or revoked client_id");
        }
        if (client.kind === "public") {
            // public clients prove nothing; PKCE protects their codes. They cannot introspect.
            if (secret !== undefined || assertion !== undefined || endpoint === "introspection") {
                return reject("public client presented a secret or assertion, or called introspection");
            }
            return client;
        }
        if (assertion !== undefined) {
            return (await this.verifyClientAssertion(client, assertion, endpoint))
                ? client
                : reject("client assertion invalid, expired, replayed or no matching jwks key");
        }
        if (secret === undefined) {
            return reject("confidential client sent no secret or assertion");
        }
        if (client.secretHash === null) {
            return reject("client has no secret (registered for private_key_jwt only)");
        }
        if (!constantTimeEquals(sha256Hex(secret), client.secretHash)) {
            return reject("client secret mismatch");
        }
        return client;
    }

    private async verifyClientAssertion(client: IntegrationClientRecord, assertion: string, endpoint: ClientEndpoint): Promise<boolean> {
        const jwt = parseJwt(assertion);
        const algorithm = jwt?.header.alg;
        if (jwt === null || !isJwtAlgorithm(algorithm) || client.jwks === null) {
            return false;
        }
        const kid = jwt.header.kid;
        const candidates = client.jwks.keys.filter(
            (jwk) =>
                (kid === undefined || jwk.kid === kid) &&
                (jwk.use === undefined || jwk.use === "sig") &&
                (jwk.alg === undefined || jwk.alg === algorithm)
        );
        const verified = candidates.some((jwk) => {
            const key = publicKeyFromJwk(algorithm, jwk);
            return key !== null && verifySignature(algorithm, jwt, key);
        });
        if (!verified) {
            return false;
        }
        const { iss, sub, aud, exp, iat, jti } = jwt.payload;
        const now = nowSeconds();
        const audiences: unknown[] = Array.isArray(aud) ? aud : [aud];
        const accepted = [this.endpoints.issuer, this.endpoints[endpoint]];
        if (
            iss !== client.clientId ||
            sub !== client.clientId ||
            !audiences.some((value) => typeof value === "string" && accepted.includes(value)) ||
            typeof exp !== "number" ||
            exp <= now - clockSkewSeconds ||
            exp > now + maximumAssertionLifetimeSeconds + clockSkewSeconds ||
            (iat !== undefined && (typeof iat !== "number" || iat > now + clockSkewSeconds)) ||
            typeof jti !== "string" ||
            jti.length === 0 ||
            jti.length > 128
        ) {
            return false;
        }
        const ttl = Math.min(maximumAssertionLifetimeSeconds + 2 * clockSkewSeconds, Math.max(1, exp - now + clockSkewSeconds));
        // a replayed assertion is rejected; the first presentation wins
        return this.store.setIfAbsent(`oidc:assertion:${client.clientId}:${sha256Hex(jti)}`, "1", ttl);
    }

    // ------------------------------------------------------------------ token endpoint

    private parameter(body: Readonly<Record<string, string>>, name: string): string | undefined {
        const value = body[name];
        if (value === undefined || value.length === 0) {
            return undefined;
        }
        if (value.length > maximumParameterLength) {
            throw OAuthError.badRequest("invalid_request", `The ${name} parameter is too long.`);
        }
        return value;
    }

    private required(body: Readonly<Record<string, string>>, name: string): string {
        const value = this.parameter(body, name);
        if (value === undefined) {
            throw OAuthError.badRequest("invalid_request", `The ${name} parameter is required.`);
        }
        return value;
    }

    public async token(request: ClientRequest): Promise<TokenResponse> {
        const grantType = this.required(request.body, "grant_type");
        const client = await this.authenticateClient(request, "token");
        const resource = this.parameter(request.body, "resource");
        if (resource !== undefined && resource !== this.endpoints.audience) {
            throw OAuthError.badRequest("invalid_target", "The resource must be the external API audience.");
        }
        if (!["authorization_code", "refresh_token", "client_credentials"].includes(grantType)) {
            throw OAuthError.badRequest("unsupported_grant_type", "The grant_type is not supported.");
        }
        if (!client.allowedGrants.includes(grantType)) {
            throw OAuthError.badRequest("unauthorized_client", "This client may not use that grant type.");
        }
        switch (grantType) {
            case "authorization_code":
                return this.exchangeCode(client, request.body);
            case "refresh_token":
                return this.refresh(client, request.body);
            default:
                return this.clientCredentials(client, request.body);
        }
    }

    private async exchangeCode(client: IntegrationClientRecord, body: Readonly<Record<string, string>>): Promise<TokenResponse> {
        const code = this.required(body, "code");
        const redirectUri = this.required(body, "redirect_uri");
        const verifier = this.required(body, "code_verifier");
        const codeHash = sha256Hex(code);
        const raw = await this.store.take(`oidc:code:${codeHash}`);
        if (raw === null) {
            // presenting a spent code again suggests it leaked: kill what it produced
            const spent = await this.store.get(`oidc:code-spent:${codeHash}`);
            if (spent !== null) {
                const { jti, familyId } = JSON.parse(spent) as { jti: string; familyId: string | null };
                await this.denyJti(jti, nowSeconds() + accessTokenTtlSeconds);
                if (familyId !== null) {
                    await this.revokeFamily(familyId);
                }
            }
            throw OAuthError.badRequest("invalid_grant", "The authorization code is invalid, expired or already used.");
        }
        const record = JSON.parse(raw) as CodeRecord;
        if (record.clientId !== client.clientId || record.redirectUri !== redirectUri || !verifyPkceS256(verifier, record.codeChallenge)) {
            throw OAuthError.badRequest("invalid_grant", "The authorization code does not match this request.");
        }
        const user = await this.activeUser(record.userId);
        if (user === null) {
            throw OAuthError.badRequest("invalid_grant", "The user is no longer active.");
        }
        const scopes = record.scopes.filter((scope) => identityScopes.includes(scope) || client.allowedScopes.includes(scope));
        const access = await this.issueAccessToken(client, scopes, user.id);
        const response: TokenResponse = {
            access_token: access.token,
            token_type: "Bearer",
            expires_in: accessTokenTtlSeconds,
            scope: scopes.join(" ")
        };
        let familyId: string | null = null;
        if (scopes.includes("offline_access") && client.allowedGrants.includes("refresh_token")) {
            familyId = randomUUID();
            response.refresh_token = await this.storeRefreshToken(
                client.id,
                user.id,
                scopes,
                familyId,
                new Date(Date.now() + refreshAbsoluteMs)
            );
        }
        if (scopes.includes("openid")) {
            response.id_token = await this.issueIdToken(client, user, scopes, record, access.token);
        }
        await this.store.set(`oidc:code-spent:${codeHash}`, JSON.stringify({ jti: access.jti, familyId }), 600);
        return response;
    }

    private async issueIdToken(
        client: IntegrationClientRecord,
        user: { readonly id: string; readonly discordUsername: string },
        scopes: readonly string[],
        record: CodeRecord,
        accessToken: string
    ): Promise<string> {
        const key = await this.signingKey();
        const issuedAt = nowSeconds();
        const payload: Record<string, unknown> = {
            iss: this.endpoints.issuer,
            sub: this.pairwiseSubject(client.clientId, user.id),
            aud: client.clientId,
            iat: issuedAt,
            exp: issuedAt + accessTokenTtlSeconds,
            auth_time: record.authTime,
            nonce: record.nonce,
            at_hash: createHash("sha256").update(accessToken, "ascii").digest().subarray(0, 16).toString("base64url")
        };
        if (scopes.includes("profile")) {
            payload.preferred_username = user.discordUsername;
        }
        return signEs256(key.privateKey, { typ: "JWT", kid: key.kid }, payload);
    }

    private async activeUser(userId: string): Promise<{ id: string; discordUsername: string; updatedAt: Date } | null> {
        const [user] = await this.database.select().from(users).where(eq(users.id, userId)).limit(1);
        return user === undefined || user.isBlacklisted ? null : user;
    }

    private async storeRefreshToken(
        clientRowId: string,
        userId: string,
        scopes: readonly string[],
        familyId: string,
        absoluteExpiresAt: Date
    ): Promise<string> {
        const token = newOpaqueToken("stw_rt_");
        await this.database.insert(oidcRefreshTokens).values({
            familyId,
            tokenHash: sha256Hex(token),
            clientId: clientRowId,
            userId,
            scopes: [...scopes],
            idleExpiresAt: new Date(Math.min(Date.now() + refreshIdleMs, absoluteExpiresAt.getTime())),
            absoluteExpiresAt
        });
        return token;
    }

    private async revokeFamily(familyId: string): Promise<void> {
        await this.database
            .update(oidcRefreshTokens)
            .set({ revokedAt: new Date() })
            .where(and(eq(oidcRefreshTokens.familyId, familyId), isNull(oidcRefreshTokens.revokedAt)));
    }

    /** Revokes every refresh token a user has granted, optionally for one client only. */
    public async revokeUserGrants(userId: string): Promise<void> {
        await this.database
            .update(oidcRefreshTokens)
            .set({ revokedAt: new Date() })
            .where(and(eq(oidcRefreshTokens.userId, userId), isNull(oidcRefreshTokens.revokedAt)));
    }

    private async refresh(client: IntegrationClientRecord, body: Readonly<Record<string, string>>): Promise<TokenResponse> {
        const presented = this.required(body, "refresh_token");
        const [row] = await this.database
            .select()
            .from(oidcRefreshTokens)
            .where(eq(oidcRefreshTokens.tokenHash, sha256Hex(presented)))
            .limit(1);
        const invalid = (): OAuthError => OAuthError.badRequest("invalid_grant", "The refresh token is invalid, expired or revoked.");
        if (row === undefined || row.clientId !== client.id || row.revokedAt !== null) {
            throw invalid();
        }
        if (row.usedAt !== null) {
            await this.revokeFamily(row.familyId);
            throw invalid();
        }
        const now = new Date();
        if (row.idleExpiresAt <= now || row.absoluteExpiresAt <= now) {
            throw invalid();
        }
        // claim the token atomically so two racing refreshes cannot both succeed
        const claimed = await this.database
            .update(oidcRefreshTokens)
            .set({ usedAt: now })
            .where(and(eq(oidcRefreshTokens.id, row.id), isNull(oidcRefreshTokens.usedAt), isNull(oidcRefreshTokens.revokedAt)))
            .returning({ id: oidcRefreshTokens.id });
        if (claimed.length === 0) {
            await this.revokeFamily(row.familyId);
            throw invalid();
        }
        const user = await this.activeUser(row.userId);
        if (user === null) {
            await this.revokeFamily(row.familyId);
            throw invalid();
        }
        const requested = parseScopeList(this.parameter(body, "scope"));
        if (requested.some((scope) => !row.scopes.includes(scope))) {
            throw OAuthError.badRequest("invalid_scope", "A refreshed token may only narrow the original scope.");
        }
        const granted = (requested.length === 0 ? [...row.scopes] : requested).filter(
            (scope) => identityScopes.includes(scope) || client.allowedScopes.includes(scope)
        );
        const access = await this.issueAccessToken(client, granted, user.id);
        const refreshToken = await this.storeRefreshToken(row.clientId, row.userId, row.scopes, row.familyId, row.absoluteExpiresAt);
        return {
            access_token: access.token,
            token_type: "Bearer",
            expires_in: accessTokenTtlSeconds,
            scope: granted.join(" "),
            refresh_token: refreshToken
        };
    }

    private async clientCredentials(client: IntegrationClientRecord, body: Readonly<Record<string, string>>): Promise<TokenResponse> {
        if (client.kind !== "confidential") {
            throw OAuthError.badRequest("unauthorized_client", "Only confidential clients may use client credentials.");
        }
        const requested = this.parameter(body, "scope");
        const permitted: readonly string[] = machineScopes.filter(
            (scope) => scope !== "tasks:review" && client.allowedScopes.includes(scope)
        );
        let scopes: string[];
        if (requested === undefined) {
            scopes = [...permitted];
        } else {
            scopes = parseScopeList(requested);
            const rejected = scopes.filter((scope) => !permitted.includes(scope));
            if (rejected.length > 0) {
                throw OAuthError.badRequest(
                    "invalid_scope",
                    `These scopes cannot be granted to a machine credential: ${rejected.join(" ")}.`
                );
            }
        }
        if (scopes.length === 0) {
            throw OAuthError.badRequest("invalid_scope", "No grantable scope remains for this client.");
        }
        const access = await this.issueAccessToken(client, scopes, null);
        return { access_token: access.token, token_type: "Bearer", expires_in: accessTokenTtlSeconds, scope: scopes.join(" ") };
    }

    // ------------------------------------------------------------------ revocation, introspection, userinfo

    public async revoke(request: ClientRequest): Promise<void> {
        const token = this.required(request.body, "token");
        const client = await this.authenticateClient(request, "revocation");
        const [row] = await this.database
            .select()
            .from(oidcRefreshTokens)
            .where(eq(oidcRefreshTokens.tokenHash, sha256Hex(token)))
            .limit(1);
        if (row !== undefined) {
            if (row.clientId === client.id) {
                await this.revokeFamily(row.familyId);
            }
            return;
        }
        const decoded = await this.decodeAccessToken(token);
        if (decoded !== null && decoded.claims.clientId === client.clientId) {
            await this.denyJti(decoded.claims.jti, decoded.expiresAt);
        }
    }

    public async introspect(request: ClientRequest): Promise<IntrospectionResult> {
        const token = this.required(request.body, "token");
        const client = await this.authenticateClient(request, "introspection");
        const [row] = await this.database
            .select()
            .from(oidcRefreshTokens)
            .where(eq(oidcRefreshTokens.tokenHash, sha256Hex(token)))
            .limit(1);
        if (row !== undefined) {
            const now = new Date();
            const live =
                row.clientId === client.id &&
                row.usedAt === null &&
                row.revokedAt === null &&
                row.idleExpiresAt > now &&
                row.absoluteExpiresAt > now;
            if (!live || (await this.activeUser(row.userId)) === null) {
                return { active: false };
            }
            return {
                active: true,
                scope: row.scopes.join(" "),
                client_id: client.clientId,
                sub: this.pairwiseSubject(client.clientId, row.userId),
                exp: Math.floor(row.idleExpiresAt.getTime() / 1000),
                iat: Math.floor(row.createdAt.getTime() / 1000),
                token_type: "refresh_token"
            };
        }
        const decoded = await this.decodeAccessToken(token);
        if (decoded === null || decoded.claims.clientId !== client.clientId) {
            return { active: false };
        }
        if (decoded.claims.userId !== null && (await this.activeUser(decoded.claims.userId)) === null) {
            return { active: false };
        }
        return {
            active: true,
            scope: decoded.claims.scopes.join(" "),
            client_id: client.clientId,
            sub: decoded.subject,
            aud: this.endpoints.audience,
            iss: this.endpoints.issuer,
            exp: decoded.expiresAt,
            iat: decoded.issuedAt,
            token_type: "Bearer"
        };
    }

    /** Claims for the OIDC UserInfo endpoint, or null when the bearer token is not valid for it. */
    public async userInfo(token: string): Promise<Record<string, unknown> | null> {
        const decoded = await this.decodeAccessToken(token);
        if (decoded === null || decoded.claims.userId === null || !decoded.claims.scopes.includes("openid")) {
            return null;
        }
        const user = await this.activeUser(decoded.claims.userId);
        if (user === null) {
            return null;
        }
        const claims: Record<string, unknown> = { sub: decoded.subject };
        if (decoded.claims.scopes.includes("profile")) {
            claims.preferred_username = user.discordUsername;
            claims.updated_at = Math.floor(user.updatedAt.getTime() / 1000);
        }
        return claims;
    }
}
