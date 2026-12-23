import { BlockList, isIP } from "node:net";
import { and, eq } from "drizzle-orm";
import type { FastifyBaseLogger, FastifyRequest } from "fastify";
import { ApplicationError, BadRequestError, ErrorCode, UnauthorizedError } from "../../Common/Errors/ApplicationError.js";
import { constantTimeEquals, sha256Hex } from "../../Common/Security/Secrets.js";
import type { KeyValueStore } from "../../Infrastructure/Cache/KeyValueStore.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import { integrationApiKeys, integrationClients, users } from "../../Infrastructure/Database/Schema.js";
import { isExternalScope, type ExternalPrincipal, type ExternalScope } from "./ExternalTypes.js";

export interface AccessTokenClaims {
    /** Token id, used for revocation. */
    readonly jti: string;
    /** Public OAuth `client_id` of the integration client the token was issued to. */
    readonly clientId: string;
    /** Stairway user id when the token was issued through the authorization-code flow. */
    readonly userId: string | null;
    readonly scopes: readonly string[];
}

/** Implemented by the OIDC provider: verifies signature, issuer, audience, expiry and the revocation list. */
export interface AccessTokenVerifier {
    verifyAccessToken(token: string): Promise<AccessTokenClaims | null>;
}

export const apiKeyPattern = /^stw_(?:live|test)_([A-Za-z0-9]{8})_([A-Za-z0-9_-]{43})$/u;
const bearerPattern = /^Bearer ([A-Za-z0-9._~+/=-]{1,4096})$/iu;
const failureLimit = 30;
const failureWindowSeconds = 60;
const lastUsedRefreshMs = 5 * 60 * 1000;

export function ipAllowed(ip: string, cidrs: readonly string[]): boolean {
    if (cidrs.length === 0) {
        return true;
    }
    const normalised = ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
    const family = isIP(normalised);
    if (family === 0) {
        return false;
    }
    const list = new BlockList();
    for (const cidr of cidrs) {
        const [address, prefix] = cidr.split("/");
        const cidrFamily = address === undefined ? 0 : isIP(address);
        if (address === undefined || prefix === undefined || cidrFamily === 0) {
            continue;
        }
        list.addSubnet(address, Number(prefix), cidrFamily === 6 ? "ipv6" : "ipv4");
    }
    return list.check(normalised, family === 6 ? "ipv6" : "ipv4");
}

function intersect(requested: readonly string[], allowed: readonly string[]): Set<ExternalScope> {
    const result = new Set<ExternalScope>();
    for (const scope of requested) {
        if (isExternalScope(scope) && allowed.includes(scope)) {
            result.add(scope);
        }
    }
    return result;
}

export class ExternalAuthenticator {
    public constructor(
        private readonly database: Database,
        private readonly verifier: AccessTokenVerifier,
        private readonly store: KeyValueStore,
        private readonly logger: FastifyBaseLogger
    ) {}

    public async authenticate(request: FastifyRequest): Promise<ExternalPrincipal> {
        const failureKey = `ext-auth-failures:${request.ip}`;
        const failures = Number((await this.store.get(failureKey)) ?? "0");
        if (failures >= failureLimit) {
            throw new ApplicationError(429, ErrorCode.TooManyRequests, "Too many failed authentication attempts.", [], {
                "Retry-After": String(failureWindowSeconds)
            });
        }
        try {
            return await this.resolve(request);
        } catch (error: unknown) {
            if (error instanceof UnauthorizedError) {
                await this.store.incrementWithin(failureKey, failureWindowSeconds);
            }
            throw error;
        }
    }

    private async resolve(request: FastifyRequest): Promise<ExternalPrincipal> {
        const authorization = request.headers.authorization;
        const apiKey = request.headers["x-api-key"];
        if (authorization !== undefined && apiKey !== undefined) {
            throw new BadRequestError("Send either Authorization or X-API-Key, not both.");
        }
        if (typeof apiKey === "string") {
            return this.fromApiKey(apiKey, request.ip);
        }
        if (Array.isArray(apiKey)) {
            throw new BadRequestError("X-API-Key must be sent once.");
        }
        if (authorization === undefined) {
            throw new UnauthorizedError("Authentication is required.");
        }
        const match = bearerPattern.exec(authorization);
        if (match?.[1] === undefined) {
            throw new UnauthorizedError("The authorization header must use the Bearer scheme.");
        }
        return this.fromAccessToken(match[1]);
    }

    private async fromApiKey(rawKey: string, ip: string): Promise<ExternalPrincipal> {
        const match = apiKeyPattern.exec(rawKey);
        if (match?.[1] === undefined) {
            throw new UnauthorizedError("The API key is invalid.");
        }
        const [row] = await this.database
            .select({ key: integrationApiKeys, client: integrationClients })
            .from(integrationApiKeys)
            .innerJoin(integrationClients, eq(integrationClients.id, integrationApiKeys.clientId))
            .where(eq(integrationApiKeys.keyId, match[1]))
            .limit(1);
        const now = new Date();
        if (
            row === undefined ||
            !constantTimeEquals(sha256Hex(rawKey), row.key.keyHash) ||
            row.key.revokedAt !== null ||
            row.key.expiresAt.getTime() <= now.getTime() ||
            row.client.revokedAt !== null
        ) {
            throw new UnauthorizedError("The API key is invalid, expired or revoked.");
        }
        if (!ipAllowed(ip, row.key.cidrs)) {
            throw new UnauthorizedError("The API key cannot be used from this address.");
        }
        this.touchKey(row.key.id, row.key.lastUsedAt, now);
        return {
            kind: "integration",
            credential: "api_key",
            credentialId: row.key.id,
            principalKey: `client:${row.client.id}`,
            displayName: row.client.name,
            scopes: intersect(row.key.scopes, row.client.allowedScopes),
            client: row.client,
            user: null
        };
    }

    private async fromAccessToken(token: string): Promise<ExternalPrincipal> {
        const claims = await this.verifier.verifyAccessToken(token);
        if (claims === null) {
            throw new UnauthorizedError("The access token is invalid, expired or revoked.");
        }
        const [client] = await this.database
            .select()
            .from(integrationClients)
            .where(and(eq(integrationClients.clientId, claims.clientId)))
            .limit(1);
        if (client === undefined || client.revokedAt !== null) {
            throw new UnauthorizedError("The client for this token is no longer active.");
        }
        const scopes = intersect(claims.scopes, client.allowedScopes);
        if (claims.userId === null) {
            return {
                kind: "integration",
                credential: "client_credentials",
                credentialId: claims.jti,
                principalKey: `client:${client.id}`,
                displayName: client.name,
                scopes,
                client,
                user: null
            };
        }
        const [user] = await this.database.select().from(users).where(eq(users.id, claims.userId)).limit(1);
        if (
            user === undefined ||
            user.isBlacklisted ||
            user.deletedAt !== null ||
            user.discordId === null ||
            user.deletionRequestedAt !== null
        ) {
            throw new UnauthorizedError("The user for this token is no longer active.");
        }
        return {
            kind: "user",
            credential: "oidc",
            credentialId: claims.jti,
            principalKey: `user:${user.id}`,
            displayName: user.discordUsername,
            scopes,
            client,
            user: {
                id: user.id,
                discordId: user.discordId,
                discordUsername: user.discordUsername,
                role: user.role,
                specialties: user.specialties,
                isBlacklisted: user.isBlacklisted,
                isPendingDeletion: false,
                termsVersion: user.termsVersion,
                isVerified: user.emailVerifiedAt !== null
            }
        };
    }

    private touchKey(id: string, lastUsedAt: Date | null, now: Date): void {
        if (lastUsedAt === null || now.getTime() - lastUsedAt.getTime() > lastUsedRefreshMs) {
            this.database
                .update(integrationApiKeys)
                .set({ lastUsedAt: now })
                .where(eq(integrationApiKeys.id, id))
                .catch((error: unknown) => {
                    this.logger.warn({ err: error }, "failed to record API key usage");
                });
        }
    }
}
