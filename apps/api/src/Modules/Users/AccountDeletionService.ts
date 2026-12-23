import {
    accountDeletionGraceDays,
    ClaStatus,
    deleteAccountCaptchaAction,
    NotificationType,
    RoundStatus,
    ShotStatus,
    type AccountDeletionResultDto,
    type AccountDeletionStatusDto
} from "@platform/contracts";
import { and, count, eq, inArray, isNotNull, isNull, lte, ne, or } from "drizzle-orm";
import { BadRequestError, ConflictError, ErrorCode, ForbiddenError, NotFoundError } from "../../Common/Errors/ApplicationError.js";
import { toIso } from "../../Common/Http/Schemas.js";
import { Role } from "../../Domain/Roles.js";
import type { CaptchaVerifier } from "../../Infrastructure/Captcha/CaptchaVerifier.js";
import type { Database, DatabaseExecutor } from "../../Infrastructure/Database/Database.js";
import {
    accessTokens,
    ballots,
    claSignatures,
    entries,
    oidcRefreshTokens,
    projectUserPermissionOverrides,
    screenplayCollaborators,
    screenplayShelves,
    shots,
    studioInvites,
    submissions,
    users,
    votingRounds,
    type ShotRecord,
    type UserRecord
} from "../../Infrastructure/Database/Schema.js";
import { RoundEventType, type EventBus } from "../../Infrastructure/Events/EventBus.js";
import { personOfUser, shotReferenceOf, type Notifier } from "../../Infrastructure/Notifications/Notification.js";
import type { LeaderboardCache } from "../Leaderboards/LeaderboardCache.js";

export interface RequestAccountDeletionInput {
    readonly confirmation: string;
    readonly captchaToken: string;
    readonly anonymizeCredits: boolean;
}

interface LegalAndContributionSummary {
    readonly hasSignedCla: boolean;
    readonly hasContributions: boolean;
    readonly eligibleForCreditAnonymity: boolean;
    readonly retainedClaRecordCount: number;
}

const signedClaStatuses: readonly ClaStatus[] = [ClaStatus.Active, ClaStatus.Superseded, ClaStatus.Revoked];
const retainedClaStatuses: readonly ClaStatus[] = [ClaStatus.Active, ClaStatus.PendingGuardian, ClaStatus.Superseded, ClaStatus.Revoked];

function addDays(date: Date, days: number): Date {
    return new Date(date.getTime() + days * 86_400_000);
}

export class AccountDeletionService {
    public constructor(
        private readonly database: Database,
        private readonly captcha: CaptchaVerifier,
        private readonly leaderboardCache: LeaderboardCache,
        private readonly eventBus: EventBus,
        private readonly notifier: Notifier
    ) {}

    public async status(userId: string): Promise<AccountDeletionStatusDto> {
        const [user] = await this.database.select().from(users).where(eq(users.id, userId)).limit(1);
        if (user === undefined || user.deletedAt !== null) {
            throw new NotFoundError("User");
        }

        const [unfinishedBallots, activeClaims, legal] = await Promise.all([
            this.database
                .select({ total: count() })
                .from(ballots)
                .innerJoin(votingRounds, eq(votingRounds.id, ballots.roundId))
                .where(and(eq(ballots.voterId, userId), ne(votingRounds.status, RoundStatus.Finalized))),
            this.database
                .select({ total: count() })
                .from(shots)
                .where(and(eq(shots.claimedBy, userId), eq(shots.status, ShotStatus.Claimed))),
            this.inspectLegalAndContributions(this.database, userId)
        ]);

        return {
            status: user.deletionRequestedAt === null ? "active" : "pending",
            canSelfDelete: !user.isBlacklisted,
            blockReason: user.isBlacklisted
                ? "Accounts with an active blacklist sanction cannot use self-service deletion. Contact studio staff for moderation or data requests."
                : null,
            deletionRequestedAt: toIso(user.deletionRequestedAt),
            deletionScheduledFor: toIso(user.deletionScheduledFor),
            gracePeriodDays: accountDeletionGraceDays,
            creditAnonymized: user.creditAnonymized,
            unfinishedBallotCount: unfinishedBallots[0]?.total ?? 0,
            activeClaimCount: activeClaims[0]?.total ?? 0,
            hasSignedCla: legal.hasSignedCla,
            hasContributions: legal.hasContributions,
            eligibleForCreditAnonymity: legal.eligibleForCreditAnonymity,
            retainedClaRecordCount: legal.retainedClaRecordCount
        };
    }

    public async requestDeletion(userId: string, input: RequestAccountDeletionInput): Promise<AccountDeletionResultDto> {
        if (!(await this.captcha.verify(input.captchaToken, deleteAccountCaptchaAction))) {
            throw new BadRequestError("The captcha check failed. Try again.", ErrorCode.VerificationFailed);
        }

        const now = new Date();
        const scheduledFor = addDays(now, accountDeletionGraceDays);

        const outcome = await this.database.transaction(async (tx) => {
            const [user] = await tx.select().from(users).where(eq(users.id, userId)).limit(1).for("update");
            if (user === undefined || user.deletedAt !== null) {
                throw new NotFoundError("User");
            }
            if (user.isBlacklisted) {
                throw new ForbiddenError(
                    "Accounts with an active blacklist sanction cannot use self-service deletion.",
                    ErrorCode.UserBlacklisted
                );
            }
            if (user.deletionRequestedAt !== null) {
                throw new ConflictError("Account deletion is already scheduled.");
            }
            if (input.confirmation !== user.discordUsername) {
                throw new BadRequestError("Confirmation must match your Discord username.", ErrorCode.ValidationFailed);
            }

            const legal = await this.inspectLegalAndContributions(tx, userId);
            const creditAnonymized = legal.eligibleForCreditAnonymity && input.anonymizeCredits;

            await tx
                .update(users)
                .set({
                    deletionRequestedAt: now,
                    deletionScheduledFor: scheduledFor,
                    creditAnonymized,
                    updatedAt: now
                })
                .where(eq(users.id, userId));

            const { removedBallots, releasedShots } = await this.clearActiveParticipation(tx, userId, now);

            // revoke all active bearer sessions and oauth refresh tokens immediately
            await tx.delete(accessTokens).where(eq(accessTokens.userId, userId));
            await tx
                .update(oidcRefreshTokens)
                .set({ revokedAt: now })
                .where(and(eq(oidcRefreshTokens.userId, userId), isNull(oidcRefreshTokens.revokedAt)));

            return { user, creditAnonymized, removedBallots, releasedShots };
        });

        await this.emitCleanupEffects(outcome.user, outcome.removedBallots, outcome.releasedShots, now);

        return {
            status: "pending",
            deletionRequestedAt: now.toISOString(),
            deletionScheduledFor: scheduledFor.toISOString(),
            creditAnonymized: outcome.creditAnonymized,
            removedBallotCount: outcome.removedBallots.length,
            releasedShotCount: outcome.releasedShots.length
        };
    }

    public async cancelDeletion(userId: string): Promise<UserRecord> {
        const now = new Date();
        return this.database.transaction(async (tx) => {
            const [user] = await tx.select().from(users).where(eq(users.id, userId)).limit(1).for("update");
            if (user === undefined) {
                throw new NotFoundError("User");
            }
            if (user.deletedAt !== null) {
                throw new ConflictError("This account has already been permanently deleted.");
            }
            if (user.deletionRequestedAt === null) {
                throw new ConflictError("Account deletion is not currently scheduled.");
            }
            if (user.deletionScheduledFor !== null && user.deletionScheduledFor.getTime() <= now.getTime()) {
                throw new ConflictError("The 30-day recovery window has already expired.");
            }
            const [restored] = await tx
                .update(users)
                .set({
                    deletionRequestedAt: null,
                    deletionScheduledFor: null,
                    creditAnonymized: false,
                    updatedAt: now
                })
                .where(eq(users.id, userId))
                .returning();
            if (restored === undefined) {
                throw new NotFoundError("User");
            }
            return restored;
        });
    }

    public async purgeDueDeletions(now = new Date()): Promise<{ readonly purgedCount: number; readonly userIds: readonly string[] }> {
        const due = await this.database
            .select({ id: users.id })
            .from(users)
            .where(and(isNull(users.deletedAt), isNotNull(users.deletionScheduledFor), lte(users.deletionScheduledFor, now)));

        const purgedUserIds: string[] = [];
        for (const candidate of due) {
            const result = await this.database.transaction(async (tx) => {
                const [locked] = await tx.select().from(users).where(eq(users.id, candidate.id)).limit(1).for("update");
                if (
                    locked === undefined ||
                    locked.deletedAt !== null ||
                    locked.deletionScheduledFor === null ||
                    locked.deletionScheduledFor.getTime() > now.getTime()
                ) {
                    return null;
                }

                const { removedBallots, releasedShots } = await this.clearActiveParticipation(tx, locked.id, now);

                await tx.delete(accessTokens).where(eq(accessTokens.userId, locked.id));
                await tx.delete(oidcRefreshTokens).where(eq(oidcRefreshTokens.userId, locked.id));
                await tx
                    .delete(studioInvites)
                    .where(
                        locked.discordId !== null
                            ? or(eq(studioInvites.targetUserId, locked.id), eq(studioInvites.discordId, locked.discordId))
                            : eq(studioInvites.targetUserId, locked.id)
                    );
                await tx.delete(screenplayCollaborators).where(eq(screenplayCollaborators.userId, locked.id));
                await tx.delete(screenplayShelves).where(eq(screenplayShelves.userId, locked.id));
                await tx.delete(projectUserPermissionOverrides).where(eq(projectUserPermissionOverrides.userId, locked.id));

                // tombstone account while preserving signed cla records (gdpr art. 17(3)(e)) and finalized ballots
                const tombstoneName = locked.creditAnonymized ? "Anonymous contributor" : "Deleted user";
                await tx
                    .update(users)
                    .set({
                        discordId: null,
                        discordUsername: tombstoneName,
                        discordAvatar: null,
                        role: Role.Member,
                        specialties: [],
                        verifiedEmailHash: null,
                        emailVerifiedAt: null,
                        onboardedAt: null,
                        termsVersion: null,
                        termsAcceptedAt: null,
                        deletedAt: now,
                        updatedAt: now
                    })
                    .where(eq(users.id, locked.id));

                return { user: locked, removedBallots, releasedShots };
            });

            if (result !== null) {
                purgedUserIds.push(candidate.id);
                await this.emitCleanupEffects(result.user, result.removedBallots, result.releasedShots, now);
            }
        }

        return { purgedCount: purgedUserIds.length, userIds: purgedUserIds };
    }

    private async clearActiveParticipation(
        tx: DatabaseExecutor,
        userId: string,
        now: Date
    ): Promise<{
        readonly removedBallots: readonly {
            roundId: string;
            rank1EntryId: string;
            rank2EntryId: string | null;
            rank3EntryId: string | null;
        }[];
        readonly releasedShots: readonly ShotRecord[];
    }> {
        const unfinishedRounds = await tx
            .select({ id: votingRounds.id })
            .from(votingRounds)
            .where(ne(votingRounds.status, RoundStatus.Finalized));
        const unfinishedRoundIds = unfinishedRounds.map((row) => row.id);

        const removedBallots =
            unfinishedRoundIds.length === 0
                ? []
                : await tx
                      .delete(ballots)
                      .where(and(eq(ballots.voterId, userId), inArray(ballots.roundId, unfinishedRoundIds)))
                      .returning({
                          roundId: ballots.roundId,
                          rank1EntryId: ballots.rank1EntryId,
                          rank2EntryId: ballots.rank2EntryId,
                          rank3EntryId: ballots.rank3EntryId
                      });

        const releasedShots = await tx
            .update(shots)
            .set({
                status: ShotStatus.Available,
                claimedBy: null,
                claimedAt: null,
                deadlineAt: null,
                updatedAt: now
            })
            .where(and(eq(shots.claimedBy, userId), eq(shots.status, ShotStatus.Claimed)))
            .returning();

        return { removedBallots, releasedShots };
    }

    private async emitCleanupEffects(
        user: UserRecord,
        removedBallots: readonly { roundId: string; rank1EntryId: string; rank2EntryId: string | null; rank3EntryId: string | null }[],
        releasedShots: readonly ShotRecord[],
        now: Date
    ): Promise<void> {
        if (removedBallots.length > 0) {
            await this.leaderboardCache.invalidateAll();
            const entriesByRound = new Map<string, Set<string>>();
            for (const row of removedBallots) {
                const entrySet = entriesByRound.get(row.roundId) ?? new Set<string>();
                entrySet.add(row.rank1EntryId);
                if (row.rank2EntryId !== null) {
                    entrySet.add(row.rank2EntryId);
                }
                if (row.rank3EntryId !== null) {
                    entrySet.add(row.rank3EntryId);
                }
                entriesByRound.set(row.roundId, entrySet);
            }
            for (const [roundId, entryIds] of entriesByRound) {
                await this.eventBus.publish({
                    type: RoundEventType.BallotSubmitted,
                    roundId,
                    entryIds: [...entryIds],
                    occurredAt: now.toISOString()
                });
            }
        }

        const actor = personOfUser(user);
        for (const shot of releasedShots) {
            this.notifier.notify({
                type: NotificationType.ShotReleased,
                shot: shotReferenceOf(shot),
                actor,
                reason: "Account deletion requested"
            });
        }
    }

    private async inspectLegalAndContributions(executor: DatabaseExecutor, userId: string): Promise<LegalAndContributionSummary> {
        const [signedClaRows, retainedClaRows, submissionRows, entryRows, shotRows] = await Promise.all([
            executor
                .select({ total: count() })
                .from(claSignatures)
                .where(
                    and(
                        eq(claSignatures.userId, userId),
                        isNotNull(claSignatures.signedAt),
                        inArray(claSignatures.status, [...signedClaStatuses])
                    )
                ),
            executor
                .select({ total: count() })
                .from(claSignatures)
                .where(
                    and(
                        eq(claSignatures.userId, userId),
                        isNotNull(claSignatures.signedAt),
                        isNull(claSignatures.piiPurgedAt),
                        inArray(claSignatures.status, [...retainedClaStatuses])
                    )
                ),
            executor.select({ id: submissions.id }).from(submissions).where(eq(submissions.contributorId, userId)).limit(1),
            executor.select({ id: entries.id }).from(entries).where(eq(entries.submittedBy, userId)).limit(1),
            executor
                .select({ id: shots.id })
                .from(shots)
                .where(and(eq(shots.claimedBy, userId), inArray(shots.status, [ShotStatus.Submitted, ShotStatus.Approved])))
                .limit(1)
        ]);

        const hasSignedCla = (signedClaRows[0]?.total ?? 0) > 0;
        const retainedClaRecordCount = retainedClaRows[0]?.total ?? 0;
        const hasContributions = submissionRows.length > 0 || entryRows.length > 0 || shotRows.length > 0;
        return {
            hasSignedCla,
            hasContributions,
            eligibleForCreditAnonymity: hasSignedCla && hasContributions,
            retainedClaRecordCount
        };
    }
}
