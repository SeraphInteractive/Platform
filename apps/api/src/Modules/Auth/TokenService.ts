import { and, desc, eq, gt, lt } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { SecurityConfiguration } from "../../Configuration/ApplicationConfiguration.js";
import type { Principal, TokenScope, UserPrincipal } from "../../Common/Security/Principal.js";
import { constantTimeEquals, generateSecret, sha256Hex } from "../../Common/Security/Secrets.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import { accessTokens, users } from "../../Infrastructure/Database/Schema.js";

export interface IssuedToken {
    readonly token: string;
    readonly expiresAt: Date;
}

const tokenPrefix = "plt_";
const tokenPattern = /^plt_[A-Za-z0-9_-]{43}$/u;
const lastUsedRefreshMs = 5 * 60 * 1000;

export class TokenService {
    public constructor(
        private readonly database: Database,
        private readonly configuration: SecurityConfiguration,
        private readonly logger: FastifyBaseLogger
    ) {}

    public async issue(userId: string, scope: TokenScope = "full"): Promise<IssuedToken> {
        const token = generateSecret(tokenPrefix);
        const expiresAt = new Date(Date.now() + this.configuration.sessionTtlDays * 24 * 60 * 60 * 1000);
        await this.database.insert(accessTokens).values({ userId, tokenHash: sha256Hex(token), scope, expiresAt });
        return { token, expiresAt };
    }

    public async authenticate(rawToken: string): Promise<Principal | null> {
        const serviceToken = this.configuration.serviceToken;
        if (serviceToken !== undefined && constantTimeEquals(rawToken, serviceToken)) {
            return { kind: "service" };
        }
        if (!tokenPattern.test(rawToken)) {
            return null;
        }

        const now = new Date();
        const [row] = await this.database
            .select({
                tokenId: accessTokens.id,
                tokenScope: accessTokens.scope,
                lastUsedAt: accessTokens.lastUsedAt,
                id: users.id,
                discordId: users.discordId,
                discordUsername: users.discordUsername,
                role: users.role,
                specialties: users.specialties,
                isBlacklisted: users.isBlacklisted,
                termsVersion: users.termsVersion,
                emailVerifiedAt: users.emailVerifiedAt
            })
            .from(accessTokens)
            .innerJoin(users, eq(users.id, accessTokens.userId))
            .where(and(eq(accessTokens.tokenHash, sha256Hex(rawToken)), gt(accessTokens.expiresAt, now)))
            .limit(1);

        if (row === undefined) {
            return null;
        }
        if (row.isBlacklisted && row.tokenScope === "workspace") {
            // drop blacklisted blender tokens immediately rather than waiting for revocation
            this.revoke(row.tokenId).catch((error: unknown) => {
                this.logger.warn({ err: error }, "failed to prune blacklisted workspace token");
            });
            return null;
        }

        if (row.lastUsedAt === null || now.getTime() - row.lastUsedAt.getTime() > lastUsedRefreshMs) {
            this.database
                .update(accessTokens)
                .set({ lastUsedAt: now })
                .where(eq(accessTokens.id, row.tokenId))
                .catch((error: unknown) => {
                    this.logger.warn({ err: error }, "failed to record token usage");
                });
        }

        return {
            kind: "user",
            tokenId: row.tokenId,
            tokenScope: row.tokenScope === "workspace" ? "workspace" : "full",
            isDelegated: false,
            user: {
                id: row.id,
                discordId: row.discordId,
                discordUsername: row.discordUsername,
                role: row.role,
                specialties: row.specialties,
                isBlacklisted: row.isBlacklisted,
                termsVersion: row.termsVersion,
                isVerified: row.emailVerifiedAt !== null
            }
        };
    }

    public async authenticateDelegated(discordId: string): Promise<UserPrincipal | null> {
        const [user] = await this.database
            .select({
                id: users.id,
                discordId: users.discordId,
                discordUsername: users.discordUsername,
                role: users.role,
                specialties: users.specialties,
                isBlacklisted: users.isBlacklisted,
                termsVersion: users.termsVersion,
                emailVerifiedAt: users.emailVerifiedAt
            })
            .from(users)
            .where(eq(users.discordId, discordId))
            .limit(1);
        return user === undefined
            ? null
            : {
                  kind: "user",
                  tokenId: null,
                  tokenScope: "full",
                  isDelegated: true,
                  user: {
                      id: user.id,
                      discordId: user.discordId,
                      discordUsername: user.discordUsername,
                      role: user.role,
                      specialties: user.specialties,
                      isBlacklisted: user.isBlacklisted,
                      termsVersion: user.termsVersion,
                      isVerified: user.emailVerifiedAt !== null
                  }
              };
    }

    public async revoke(tokenId: string): Promise<void> {
        await this.database.delete(accessTokens).where(eq(accessTokens.id, tokenId));
    }

    public async revokeAllForUser(userId: string): Promise<void> {
        await this.database.delete(accessTokens).where(eq(accessTokens.userId, userId));
    }

    public async listActiveWorkspaceTokens(
        userId: string
    ): Promise<{ id: string; createdAt: Date; lastUsedAt: Date | null; expiresAt: Date }[]> {
        return this.database
            .select({
                id: accessTokens.id,
                createdAt: accessTokens.createdAt,
                lastUsedAt: accessTokens.lastUsedAt,
                expiresAt: accessTokens.expiresAt
            })
            .from(accessTokens)
            .where(and(eq(accessTokens.userId, userId), eq(accessTokens.scope, "workspace"), gt(accessTokens.expiresAt, new Date())))
            .orderBy(desc(accessTokens.createdAt));
    }

    public async revokeWorkspaceTokensForUser(userId: string, tokenId?: string): Promise<number> {
        const condition =
            tokenId !== undefined
                ? and(eq(accessTokens.userId, userId), eq(accessTokens.scope, "workspace"), eq(accessTokens.id, tokenId))
                : and(eq(accessTokens.userId, userId), eq(accessTokens.scope, "workspace"));
        const removed = await this.database.delete(accessTokens).where(condition).returning({ id: accessTokens.id });
        return removed.length;
    }

    public async purgeExpired(): Promise<number> {
        const removed = await this.database
            .delete(accessTokens)
            .where(lt(accessTokens.expiresAt, new Date()))
            .returning({ id: accessTokens.id });
        return removed.length;
    }
}
