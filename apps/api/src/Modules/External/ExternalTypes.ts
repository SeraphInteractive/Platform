import type { AuthenticatedUser } from "../../Common/Security/Principal.js";
import type { IntegrationClientRecord } from "../../Infrastructure/Database/Schema.js";

export const externalScopes = [
    "catalog:read",
    "tasks:read",
    "tasks:write",
    "tasks:review",
    "entities:write",
    "comments:write",
    "files:write",
    "offline_access"
] as const;

export type ExternalScope = (typeof externalScopes)[number];

/** Scopes that may be granted to machine credentials (no refresh tokens without a user). */
export const machineScopes: readonly ExternalScope[] = externalScopes.filter((scope) => scope !== "offline_access");

/** Scopes an External Developer may give their own sandbox clients. Review and entity writes stay with staff. */
export const developerScopes: readonly ExternalScope[] = machineScopes.filter(
    (scope) => scope !== "tasks:review" && scope !== "entities:write"
);

export function isExternalScope(value: string): value is ExternalScope {
    return (externalScopes as readonly string[]).includes(value);
}

export type ExternalCredentialKind = "oidc" | "client_credentials" | "api_key";

export interface ExternalPrincipal {
    /** `user` when a Stairway user authorised the call, `integration` for machine credentials. */
    readonly kind: "user" | "integration";
    readonly credential: ExternalCredentialKind;
    /** Token `jti` or API key row id. */
    readonly credentialId: string;
    /** Stable key for rate limits and idempotency: `user:<uuid>` or `client:<uuid>`. */
    readonly principalKey: string;
    readonly displayName: string;
    /** Scopes actually usable: credential scopes intersected with the client's allowed scopes. */
    readonly scopes: ReadonlySet<ExternalScope>;
    readonly client: IntegrationClientRecord;
    readonly user: AuthenticatedUser | null;
}

declare module "fastify" {
    interface FastifyRequest {
        externalPrincipal: ExternalPrincipal | null;
    }
}
