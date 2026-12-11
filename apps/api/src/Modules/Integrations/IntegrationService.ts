import { randomBytes, randomInt } from "node:crypto";
import { isIP } from "node:net";
import { and, count, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import type { FastifyBaseLogger, FastifyRequest } from "fastify";
import {
    ApplicationError,
    ConflictError,
    ErrorCode,
    ForbiddenError,
    NotFoundError,
    UnprocessableError
} from "../../Common/Errors/ApplicationError.js";
import type { AuthenticatedUser } from "../../Common/Security/Principal.js";
import { sha256Hex } from "../../Common/Security/Secrets.js";
import type { ApplicationConfiguration } from "../../Configuration/ApplicationConfiguration.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import {
    departments,
    externalAuditLog,
    integrationApiKeys,
    integrationClients,
    oidcRefreshTokens,
    projects,
    type IntegrationApiKeyRecord,
    type IntegrationClientRecord
} from "../../Infrastructure/Database/Schema.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";
import { developerScopes, externalScopes, isExternalScope, machineScopes } from "../External/ExternalTypes.js";
import { publicKeyFromJwk } from "../Oidc/Jwt.js";

export const developerClientQuota = 5;
export const developerKeyQuota = 10;
export const maximumLiveKeysPerClient = 2;
export const maximumKeyLifetimeDays = 365;
export const defaultKeyLifetimeDays = 90;
export const defaultRotationGraceHours = 24;

const grantTypes = ["authorization_code", "refresh_token", "client_credentials"] as const;
const developerGrants: readonly string[] = ["authorization_code", "client_credentials"];
const maximumRedirectUris = 10;
const maximumCidrs = 20;
const maximumJwks = 10;
const keyIdAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const apiKeySecretPrefix = "stw_cs_";

/** Scopes an API key (a machine credential) may carry: no refresh tokens and never review rights. */
const apiKeyScopes: readonly string[] = machineScopes.filter((scope) => scope !== "tasks:review");

export interface ClientInput {
    readonly name: string;
    readonly kind: "confidential" | "public";
    readonly redirectUris: readonly string[];
    readonly allowedScopes: readonly string[];
    readonly allowedGrants: readonly string[];
    readonly jwks?: { readonly keys: readonly Record<string, unknown>[] } | null;
    readonly projectIds?: readonly string[];
    readonly departmentIds?: readonly string[];
    readonly requireIfMatch?: boolean;
    readonly isSandbox?: boolean;
}

export type ClientPatch = Partial<Omit<ClientInput, "kind" | "isSandbox">>;

export interface KeyInput {
    readonly label: string;
    readonly scopes: readonly string[];
    readonly cidrs?: readonly string[];
    readonly expiresInDays?: number;
}

export interface ClientView {
    readonly id: string;
    readonly clientId: string;
    readonly name: string;
    readonly kind: "confidential" | "public";
    readonly ownerUserId: string | null;
    readonly redirectUris: string[];
    readonly allowedScopes: string[];
    readonly allowedGrants: string[];
    readonly jwks: { readonly keys: Record<string, unknown>[] } | null;
    readonly hasSecret: boolean;
    readonly projectIds: string[];
    readonly departmentIds: string[];
    readonly isSandbox: boolean;
    readonly requireIfMatch: boolean;
    readonly revokedAt: string | null;
    readonly createdAt: string;
    readonly updatedAt: string;
}

export interface KeyView {
    readonly id: string;
    readonly clientId: string;
    readonly prefix: string;
    readonly label: string;
    readonly scopes: string[];
    readonly cidrs: string[];
    readonly expiresAt: string;
    readonly lastUsedAt: string | null;
    readonly revokedAt: string | null;
    readonly createdAt: string;
}

export interface Capabilities {
    readonly mode: "admin" | "developer";
    readonly scopes: string[];
    readonly apiKeyScopes: string[];
    readonly grants: string[];
    readonly clientQuota: number | null;
    readonly keyQuota: number | null;
    readonly maximumKeyLifetimeDays: number;
}

interface Definition {
    readonly redirectUris: readonly string[];
    readonly allowedScopes: readonly string[];
    readonly allowedGrants: readonly string[];
    readonly jwks: ClientInput["jwks"];
    readonly projectIds: readonly string[];
    readonly departmentIds: readonly string[];
}

type Access = { readonly mode: "admin" } | { readonly mode: "developer"; readonly userId: string };

export interface Audit {
    readonly request: FastifyRequest;
    readonly user: AuthenticatedUser;
}

function randomFromAlphabet(length: number): string {
    let result = "";
    for (let index = 0; index < length; index += 1) {
        result += keyIdAlphabet.charAt(randomInt(keyIdAlphabet.length));
    }
    return result;
}

function invalid(path: string, message: string): never {
    throw new UnprocessableError(message, ErrorCode.ValidationFailed, [{ path, message }]);
}

function isLoopbackHost(hostname: string): boolean {
    return hostname === "127.0.0.1" || hostname === "[::1]";
}

export function validateRedirectUri(value: string): string {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return invalid("redirectUris", `${value} is not a valid URL.`);
    }
    const secure = url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname));
    if (
        !secure ||
        value.length > 2048 ||
        url.hash.length > 0 ||
        value.includes("#") ||
        value.includes("*") ||
        url.username !== "" ||
        url.password !== ""
    ) {
        return invalid(
            "redirectUris",
            "Redirect URIs must be https (or http on 127.0.0.1/[::1]), without wildcards, fragments or credentials."
        );
    }
    return value;
}

export function validateCidr(value: string): string {
    const [address, prefix, ...rest] = value.split("/");
    const family = address === undefined ? 0 : isIP(address);
    const maximum = family === 6 ? 128 : 32;
    if (family === 0 || prefix === undefined || rest.length > 0 || !/^\d{1,3}$/u.test(prefix) || Number(prefix) > maximum) {
        return invalid("cidrs", `${value} is not a valid CIDR range.`);
    }
    return value;
}

function unique<T>(values: readonly T[]): T[] {
    return [...new Set(values)];
}

function normaliseJwks(jwks: { readonly keys: readonly Record<string, unknown>[] }): { keys: Record<string, unknown>[] } {
    if (jwks.keys.length === 0 || jwks.keys.length > maximumJwks) {
        return invalid("jwks", `Provide between 1 and ${maximumJwks} public keys.`);
    }
    const keys = jwks.keys.map((jwk) => {
        const algorithm = jwk.kty === "EC" ? "ES256" : jwk.kty === "RSA" ? "RS256" : null;
        if (algorithm === null || publicKeyFromJwk(algorithm, jwk) === null) {
            return invalid("jwks", "Keys must be public P-256 EC or RSA (2048-bit or larger) JWKs.");
        }
        const common = { kty: jwk.kty, use: "sig", alg: algorithm, ...(typeof jwk.kid === "string" ? { kid: jwk.kid } : {}) };
        return algorithm === "ES256" ? { ...common, crv: "P-256", x: jwk.x, y: jwk.y } : { ...common, n: jwk.n, e: jwk.e };
    });
    return { keys };
}

function clientView(client: IntegrationClientRecord): ClientView {
    return {
        id: client.id,
        clientId: client.clientId,
        name: client.name,
        kind: client.kind,
        ownerUserId: client.ownerUserId,
        redirectUris: client.redirectUris,
        allowedScopes: client.allowedScopes,
        allowedGrants: client.allowedGrants,
        jwks: client.jwks,
        hasSecret: client.secretHash !== null,
        projectIds: client.projectIds,
        departmentIds: client.departmentIds,
        isSandbox: client.isSandbox,
        requireIfMatch: client.requireIfMatch,
        revokedAt: client.revokedAt?.toISOString() ?? null,
        createdAt: client.createdAt.toISOString(),
        updatedAt: client.updatedAt.toISOString()
    };
}

function keyView(key: IntegrationApiKeyRecord, sandbox: boolean): KeyView {
    return {
        id: key.id,
        clientId: key.clientId,
        prefix: `stw_${sandbox ? "test" : "live"}_${key.keyId}`,
        label: key.label,
        scopes: key.scopes,
        cidrs: key.cidrs,
        expiresAt: key.expiresAt.toISOString(),
        lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
        revokedAt: key.revokedAt?.toISOString() ?? null,
        createdAt: key.createdAt.toISOString()
    };
}

/** Manages integration clients and API keys for admins and, within quotas, for External Developers' own sandbox clients. */
export class IntegrationService {
    public constructor(
        protected readonly database: Database,
        protected readonly configuration: ApplicationConfiguration,
        protected readonly logger: FastifyBaseLogger
    ) {}

    private accessFor(user: AuthenticatedUser): Access {
        if (hasAtLeast(user.role, Role.Admin)) {
            return { mode: "admin" };
        }
        if (user.role === Role.ExternalDeveloper) {
            return { mode: "developer", userId: user.id };
        }
        throw new ForbiddenError("Managing integrations requires the admin or external developer role.", ErrorCode.InsufficientRole);
    }

    public capabilities(user: AuthenticatedUser): Capabilities {
        const access = this.accessFor(user);
        return access.mode === "admin"
            ? {
                  mode: "admin",
                  scopes: [...externalScopes],
                  apiKeyScopes: [...apiKeyScopes],
                  grants: [...grantTypes],
                  clientQuota: null,
                  keyQuota: null,
                  maximumKeyLifetimeDays
              }
            : {
                  mode: "developer",
                  scopes: [...developerScopes],
                  apiKeyScopes: apiKeyScopes.filter((scope) => developerScopes.includes(scope as never)),
                  grants: [...developerGrants],
                  clientQuota: developerClientQuota,
                  keyQuota: developerKeyQuota,
                  maximumKeyLifetimeDays
              };
    }

    public async audit(context: Audit, action: string, clientRowId: string, target: { type: string; id: string }): Promise<void> {
        try {
            await this.database.insert(externalAuditLog).values({
                principalKind: "user",
                principalId: context.user.id,
                clientId: clientRowId,
                action,
                targetType: target.type,
                targetId: target.id,
                ip: context.request.ip,
                requestId: context.request.id
            });
        } catch (error: unknown) {
            this.logger.error({ err: error, action }, "failed to write integration audit record");
        }
    }

    // ------------------------------------------------------------------ clients

    private async loadClient(access: Access, id: string): Promise<IntegrationClientRecord> {
        const [client] = await this.database.select().from(integrationClients).where(eq(integrationClients.id, id)).limit(1);
        // other developers' clients are reported as missing so their existence is not disclosed
        if (client === undefined || (access.mode === "developer" && (client.ownerUserId !== access.userId || !client.isSandbox))) {
            throw new NotFoundError("Integration client");
        }
        return client;
    }

    public async listClients(user: AuthenticatedUser): Promise<ClientView[]> {
        const access = this.accessFor(user);
        const rows = await this.database
            .select()
            .from(integrationClients)
            .where(
                and(
                    isNull(integrationClients.dismissedAt),
                    access.mode === "developer" ? eq(integrationClients.ownerUserId, access.userId) : undefined
                )
            )
            .orderBy(desc(integrationClients.createdAt));
        return rows.map(clientView);
    }

    public async getClient(user: AuthenticatedUser, id: string): Promise<ClientView> {
        return clientView(await this.loadClient(this.accessFor(user), id));
    }

    private async validateDefinition(access: Access, input: Definition): Promise<void> {
        const permittedScopes: readonly string[] = access.mode === "admin" ? externalScopes : developerScopes;
        for (const scope of input.allowedScopes) {
            if (!isExternalScope(scope)) {
                invalid("allowedScopes", `Unknown scope ${scope}.`);
            }
            if (!permittedScopes.includes(scope)) {
                throw new ForbiddenError(`The scope ${scope} cannot be granted by an external developer.`, ErrorCode.InsufficientRole);
            }
        }
        const grants: readonly string[] = access.mode === "admin" ? grantTypes : developerGrants;
        for (const grant of input.allowedGrants) {
            if (!(grantTypes as readonly string[]).includes(grant)) {
                invalid("allowedGrants", `Unknown grant type ${grant}.`);
            }
            if (!grants.includes(grant)) {
                throw new ForbiddenError(`The grant ${grant} cannot be enabled by an external developer.`, ErrorCode.InsufficientRole);
            }
        }
        if (input.allowedScopes.includes("offline_access") && !input.allowedGrants.includes("refresh_token")) {
            invalid("allowedScopes", "offline_access requires the refresh_token grant.");
        }
        if (input.allowedGrants.includes("refresh_token") && !input.allowedGrants.includes("authorization_code")) {
            invalid("allowedGrants", "refresh_token requires the authorization_code grant.");
        }
        if (input.allowedGrants.includes("authorization_code") && input.redirectUris.length === 0) {
            invalid("redirectUris", "The authorization_code grant needs at least one redirect URI.");
        }
        if (access.mode === "developer" && (input.projectIds.length > 0 || input.departmentIds.length > 0)) {
            throw new ForbiddenError("Only administrators may set project and department allow-lists.", ErrorCode.InsufficientRole);
        }
        if (input.projectIds.length > 0) {
            const found = await this.database
                .select({ id: projects.id })
                .from(projects)
                .where(inArray(projects.id, [...input.projectIds]));
            if (found.length !== input.projectIds.length) {
                invalid("projectIds", "Unknown project.");
            }
        }
        if (input.departmentIds.length > 0) {
            const found = await this.database
                .select({ id: departments.id })
                .from(departments)
                .where(inArray(departments.id, [...input.departmentIds]));
            if (found.length !== input.departmentIds.length) {
                invalid("departmentIds", "Unknown department.");
            }
        }
    }

    private async assertClientQuota(access: Access): Promise<void> {
        if (access.mode !== "developer") {
            return;
        }
        const [row] = await this.database
            .select({ total: count() })
            .from(integrationClients)
            .where(and(eq(integrationClients.ownerUserId, access.userId), isNull(integrationClients.revokedAt)));
        if ((row?.total ?? 0) >= developerClientQuota) {
            throw new ApplicationError(409, ErrorCode.Conflict, `You can have at most ${developerClientQuota} active sandbox clients.`);
        }
    }

    public async createClient(
        user: AuthenticatedUser,
        input: ClientInput,
        context: Audit
    ): Promise<{ client: ClientView; clientSecret: string | null }> {
        const access = this.accessFor(user);
        await this.assertClientQuota(access);
        const redirectUris = unique(input.redirectUris.map(validateRedirectUri));
        if (redirectUris.length > maximumRedirectUris) {
            invalid("redirectUris", `At most ${maximumRedirectUris} redirect URIs are allowed.`);
        }
        const definition = {
            redirectUris,
            allowedScopes: unique(input.allowedScopes),
            allowedGrants: unique(input.allowedGrants),
            jwks: input.jwks ?? null,
            projectIds: unique(input.projectIds ?? []),
            departmentIds: unique(input.departmentIds ?? []),
            requireIfMatch: input.requireIfMatch ?? false
        };
        if (input.kind === "public" && (definition.allowedGrants.includes("client_credentials") || definition.jwks !== null)) {
            invalid("kind", "Public clients cannot use client credentials or registered keys.");
        }
        await this.validateDefinition(access, definition);
        const jwks = definition.jwks === null ? null : normaliseJwks(definition.jwks);
        // confidential clients without registered keys authenticate with a generated secret
        const secret =
            input.kind === "confidential" && jwks === null ? `${apiKeySecretPrefix}${randomBytes(32).toString("base64url")}` : null;
        const [created] = await this.database
            .insert(integrationClients)
            .values({
                clientId: `stw_${randomBytes(12).toString("base64url")}`,
                name: input.name,
                ownerUserId: access.mode === "developer" ? access.userId : null,
                kind: input.kind,
                secretHash: secret === null ? null : sha256Hex(secret),
                jwks,
                redirectUris: definition.redirectUris,
                allowedScopes: definition.allowedScopes,
                allowedGrants: definition.allowedGrants,
                projectIds: definition.projectIds,
                departmentIds: definition.departmentIds,
                isSandbox: access.mode === "developer" ? true : (input.isSandbox ?? false),
                requireIfMatch: definition.requireIfMatch
            })
            .returning();
        if (created === undefined) {
            throw new Error("client insert failed");
        }
        await this.audit(context, "integration.client.created", created.id, { type: "integration_client", id: created.id });
        return { client: clientView(created), clientSecret: secret };
    }

    public async updateClient(user: AuthenticatedUser, id: string, patch: ClientPatch, context: Audit): Promise<ClientView> {
        const access = this.accessFor(user);
        const existing = await this.loadClient(access, id);
        if (existing.revokedAt !== null) {
            throw new ConflictError("This client has been revoked.");
        }
        const definition = {
            redirectUris: unique((patch.redirectUris ?? existing.redirectUris).map(validateRedirectUri)),
            allowedScopes: unique(patch.allowedScopes ?? existing.allowedScopes),
            allowedGrants: unique(patch.allowedGrants ?? existing.allowedGrants),
            jwks: patch.jwks === undefined ? existing.jwks : patch.jwks,
            projectIds: unique(patch.projectIds ?? existing.projectIds),
            departmentIds: unique(patch.departmentIds ?? existing.departmentIds),
            requireIfMatch: patch.requireIfMatch ?? existing.requireIfMatch
        };
        if (definition.redirectUris.length > maximumRedirectUris) {
            invalid("redirectUris", `At most ${maximumRedirectUris} redirect URIs are allowed.`);
        }
        if (existing.kind === "public" && (definition.allowedGrants.includes("client_credentials") || definition.jwks !== null)) {
            invalid("kind", "Public clients cannot use client credentials or registered keys.");
        }
        await this.validateDefinition(access, definition);
        const [updated] = await this.database
            .update(integrationClients)
            .set({
                ...(patch.name === undefined ? {} : { name: patch.name }),
                redirectUris: definition.redirectUris,
                allowedScopes: definition.allowedScopes,
                allowedGrants: definition.allowedGrants,
                jwks: definition.jwks === null ? null : normaliseJwks(definition.jwks),
                projectIds: definition.projectIds,
                departmentIds: definition.departmentIds,
                requireIfMatch: definition.requireIfMatch,
                updatedAt: new Date()
            })
            .where(eq(integrationClients.id, id))
            .returning();
        if (updated === undefined) {
            throw new NotFoundError("Integration client");
        }
        await this.audit(context, "integration.client.updated", updated.id, { type: "integration_client", id });
        return clientView(updated);
    }

    public async revokeClient(user: AuthenticatedUser, id: string, context: Audit): Promise<ClientView> {
        const existing = await this.loadClient(this.accessFor(user), id);
        const now = new Date();
        const [updated] = await this.database
            .update(integrationClients)
            .set({ revokedAt: existing.revokedAt ?? now, updatedAt: now })
            .where(eq(integrationClients.id, id))
            .returning();
        await this.database
            .update(integrationApiKeys)
            .set({ revokedAt: now })
            .where(and(eq(integrationApiKeys.clientId, id), isNull(integrationApiKeys.revokedAt)));
        await this.database
            .update(oidcRefreshTokens)
            .set({ revokedAt: now })
            .where(and(eq(oidcRefreshTokens.clientId, id), isNull(oidcRefreshTokens.revokedAt)));
        await this.audit(context, "integration.client.revoked", existing.id, { type: "integration_client", id });
        return clientView(updated ?? existing);
    }

    public async dismissClient(user: AuthenticatedUser, id: string, context: Audit): Promise<void> {
        const existing = await this.loadClient(this.accessFor(user), id);
        if (existing.revokedAt === null) {
            throw new ConflictError("Revoke this client before dismissing it.");
        }
        const now = new Date();
        await this.database
            .update(integrationClients)
            .set({ dismissedAt: existing.dismissedAt ?? now, updatedAt: now })
            .where(eq(integrationClients.id, id));
        await this.audit(context, "integration.client.dismissed", existing.id, { type: "integration_client", id });
    }

    public async rotateSecret(user: AuthenticatedUser, id: string, context: Audit): Promise<string> {
        const existing = await this.loadClient(this.accessFor(user), id);
        if (existing.revokedAt !== null) {
            throw new ConflictError("This client has been revoked.");
        }
        if (existing.kind !== "confidential") {
            throw new ConflictError("Public clients have no secret.");
        }
        const secret = `${apiKeySecretPrefix}${randomBytes(32).toString("base64url")}`;
        await this.database
            .update(integrationClients)
            .set({ secretHash: sha256Hex(secret), updatedAt: new Date() })
            .where(eq(integrationClients.id, id));
        await this.audit(context, "integration.client.secret_rotated", existing.id, { type: "integration_client", id });
        return secret;
    }

    // ------------------------------------------------------------------ API keys

    private async activeKeys(clientId: string): Promise<IntegrationApiKeyRecord[]> {
        return this.database
            .select()
            .from(integrationApiKeys)
            .where(
                and(
                    eq(integrationApiKeys.clientId, clientId),
                    isNull(integrationApiKeys.revokedAt),
                    gt(integrationApiKeys.expiresAt, new Date())
                )
            );
    }

    private async assertKeyQuota(access: Access, clientId: string, freeing = 0): Promise<void> {
        if ((await this.activeKeys(clientId)).length - freeing >= maximumLiveKeysPerClient) {
            throw new ConflictError(`A client can have at most ${maximumLiveKeysPerClient} live API keys. Revoke one first.`);
        }
        if (access.mode === "developer") {
            const [row] = await this.database
                .select({ total: count() })
                .from(integrationApiKeys)
                .innerJoin(integrationClients, eq(integrationClients.id, integrationApiKeys.clientId))
                .where(
                    and(
                        eq(integrationClients.ownerUserId, access.userId),
                        isNull(integrationApiKeys.revokedAt),
                        gt(integrationApiKeys.expiresAt, new Date())
                    )
                );
            if ((row?.total ?? 0) - freeing >= developerKeyQuota) {
                throw new ConflictError(`You can have at most ${developerKeyQuota} live API keys.`);
            }
        }
    }

    private validateKeyDefinition(
        access: Access,
        client: IntegrationClientRecord,
        input: KeyInput
    ): { scopes: string[]; cidrs: string[]; days: number } {
        const permitted = access.mode === "admin" ? apiKeyScopes : apiKeyScopes.filter((scope) => developerScopes.includes(scope as never));
        const scopes = unique(input.scopes);
        if (scopes.length === 0) {
            invalid("scopes", "A key needs at least one scope.");
        }
        for (const scope of scopes) {
            if (!permitted.includes(scope)) {
                invalid("scopes", `The scope ${scope} cannot be given to an API key.`);
            }
            if (!client.allowedScopes.includes(scope)) {
                invalid("scopes", `The client is not allowed the scope ${scope}.`);
            }
        }
        const cidrs = unique((input.cidrs ?? []).map(validateCidr));
        if (cidrs.length > maximumCidrs) {
            invalid("cidrs", `At most ${maximumCidrs} CIDR ranges are allowed.`);
        }
        return { scopes, cidrs, days: input.expiresInDays ?? defaultKeyLifetimeDays };
    }

    private async insertKey(
        client: IntegrationClientRecord,
        user: AuthenticatedUser,
        definition: { scopes: string[]; cidrs: string[]; days: number },
        label: string
    ): Promise<{ record: IntegrationApiKeyRecord; apiKey: string }> {
        const keyId = randomFromAlphabet(8);
        const apiKey = `stw_${client.isSandbox ? "test" : "live"}_${keyId}_${randomBytes(32).toString("base64url")}`;
        const [record] = await this.database
            .insert(integrationApiKeys)
            .values({
                clientId: client.id,
                keyId,
                keyHash: sha256Hex(apiKey),
                label,
                scopes: definition.scopes,
                cidrs: definition.cidrs,
                expiresAt: new Date(Date.now() + definition.days * 86_400_000),
                createdBy: user.id
            })
            .returning();
        if (record === undefined) {
            throw new Error("key insert failed");
        }
        return { record, apiKey };
    }

    public async listKeys(user: AuthenticatedUser, clientId: string): Promise<KeyView[]> {
        const client = await this.loadClient(this.accessFor(user), clientId);
        const rows = await this.database
            .select()
            .from(integrationApiKeys)
            .where(eq(integrationApiKeys.clientId, client.id))
            .orderBy(desc(integrationApiKeys.createdAt));
        return rows.map((row) => keyView(row, client.isSandbox));
    }

    public async createKey(
        user: AuthenticatedUser,
        clientId: string,
        input: KeyInput,
        context: Audit
    ): Promise<{ key: KeyView; apiKey: string }> {
        const access = this.accessFor(user);
        const client = await this.loadClient(access, clientId);
        if (client.revokedAt !== null) {
            throw new ConflictError("This client has been revoked.");
        }
        const definition = this.validateKeyDefinition(access, client, input);
        await this.assertKeyQuota(access, client.id);
        const { record, apiKey } = await this.insertKey(client, user, definition, input.label);
        await this.audit(context, "integration.key.created", client.id, { type: "integration_api_key", id: record.id });
        return { key: keyView(record, client.isSandbox), apiKey };
    }

    private async loadKey(client: IntegrationClientRecord, keyRowId: string): Promise<IntegrationApiKeyRecord> {
        const [key] = await this.database
            .select()
            .from(integrationApiKeys)
            .where(and(eq(integrationApiKeys.id, keyRowId), eq(integrationApiKeys.clientId, client.id)))
            .limit(1);
        if (key === undefined) {
            throw new NotFoundError("API key");
        }
        return key;
    }

    public async revokeKey(user: AuthenticatedUser, clientId: string, keyRowId: string, context: Audit): Promise<KeyView> {
        const client = await this.loadClient(this.accessFor(user), clientId);
        const key = await this.loadKey(client, keyRowId);
        const [updated] = await this.database
            .update(integrationApiKeys)
            .set({ revokedAt: key.revokedAt ?? new Date() })
            .where(eq(integrationApiKeys.id, key.id))
            .returning();
        await this.audit(context, "integration.key.revoked", client.id, { type: "integration_api_key", id: key.id });
        return keyView(updated ?? key, client.isSandbox);
    }

    /** Issues a replacement with the same scopes and CIDRs; the old key keeps working for a short grace period. */
    public async rotateKey(
        user: AuthenticatedUser,
        clientId: string,
        keyRowId: string,
        options: { readonly expiresInDays?: number; readonly graceHours?: number },
        context: Audit
    ): Promise<{ key: KeyView; apiKey: string; previousKeyExpiresAt: string }> {
        const access = this.accessFor(user);
        const client = await this.loadClient(access, clientId);
        if (client.revokedAt !== null) {
            throw new ConflictError("This client has been revoked.");
        }
        const previous = await this.loadKey(client, keyRowId);
        if (previous.revokedAt !== null || previous.expiresAt.getTime() <= Date.now()) {
            throw new ConflictError("Only a live key can be rotated.");
        }
        await this.assertKeyQuota(access, client.id);
        const definition = this.validateKeyDefinition(access, client, {
            label: previous.label,
            scopes: previous.scopes.filter((scope) => client.allowedScopes.includes(scope)),
            cidrs: previous.cidrs,
            expiresInDays: options.expiresInDays
        });
        const graceMs = (options.graceHours ?? defaultRotationGraceHours) * 3_600_000;
        const previousExpiry = new Date(Math.min(previous.expiresAt.getTime(), Date.now() + graceMs));
        const { record, apiKey } = await this.insertKey(client, user, definition, previous.label);
        await this.database.update(integrationApiKeys).set({ expiresAt: previousExpiry }).where(eq(integrationApiKeys.id, previous.id));
        await this.audit(context, "integration.key.rotated", client.id, { type: "integration_api_key", id: record.id });
        return { key: keyView(record, client.isSandbox), apiKey, previousKeyExpiresAt: previousExpiry.toISOString() };
    }
}
