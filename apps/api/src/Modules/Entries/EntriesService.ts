import { and, count, desc, eq, inArray, ne, type SQL } from "drizzle-orm";
import { ConflictError, ErrorCode, ForbiddenError, NotFoundError } from "../../Common/Errors/ApplicationError.js";
import { createPage, offsetOf, type Page, type PaginationQuery } from "../../Common/Http/Schemas.js";
import type { Actor, AuthenticatedUser } from "../../Common/Security/Principal.js";
import { EntryStatus, PollType, RoundStatus } from "../../Domain/Enums.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";
import type { StorageConfiguration } from "../../Configuration/ApplicationConfiguration.js";
import { isForeignKeyViolation, type Database, type Transaction } from "../../Infrastructure/Database/Database.js";
import {
    ballots,
    deletedStorageObjects,
    entries,
    raidTelemetry,
    users,
    votingRounds,
    type EntryRecord,
    type VotingRoundRecord
} from "../../Infrastructure/Database/Schema.js";
import {
    NotificationType,
    personOfActor,
    personOfUser,
    roundReferenceOf,
    type Notifier
} from "../../Infrastructure/Notifications/Notification.js";
import { StorageBucket, type ObjectStorage } from "../../Infrastructure/Storage/ObjectStorage.js";
import type { LeaderboardCache } from "../Leaderboards/LeaderboardCache.js";
import { canViewRound } from "../Rounds/RoundVisibility.js";
import { inspectMediaAiSignatures } from "../Uploads/AiMetadataDetector.js";
import { assertUploadedCaptions, captionsNeedVideo, isMediaVideoKey } from "../Uploads/CaptionsPolicy.js";
import { assertUploadedMedia } from "../Uploads/MediaPolicy.js";

export interface EntryListQuery extends PaginationQuery {
    readonly status?: EntryStatus;
}

export interface CreateEntryInput {
    readonly title: string;
    readonly description: string | null;
    readonly mediaKey: string | null;
    readonly captionsKey: string | null;
}

export interface UpdateEntryInput {
    readonly title?: string;
    readonly description?: string | null;
    readonly mediaKey?: string | null;
    readonly captionsKey?: string | null;
}

const submissionStatuses: readonly RoundStatus[] = [RoundStatus.Open];

export interface EntryAuthor {
    readonly id: string;
    readonly discordId: string | null;
    readonly discordUsername: string;
    readonly discordAvatar: string | null;
    readonly creditAnonymized: boolean;
    readonly deletedAt: Date | null;
}

export interface EntryWithAuthor {
    readonly entry: EntryRecord;
    readonly author: EntryAuthor | null;
}

export const entryAuthorColumns = {
    id: users.id,
    discordId: users.discordId,
    discordUsername: users.discordUsername,
    discordAvatar: users.discordAvatar,
    creditAnonymized: users.creditAnonymized,
    deletedAt: users.deletedAt
};

const authorColumns = entryAuthorColumns;

export class EntriesService {
    public constructor(
        private readonly database: Database,
        private readonly notifier: Notifier,
        private readonly storage: ObjectStorage,
        private readonly storageConfiguration: StorageConfiguration,
        private readonly leaderboardCache: LeaderboardCache
    ) {}

    public async list(roundId: string, query: EntryListQuery, viewer: AuthenticatedUser | null): Promise<Page<EntryWithAuthor>> {
        const round = await this.requireRound(this.database, roundId);
        if (!canViewRound(round.status, viewer)) {
            throw new NotFoundError("Round");
        }
        const isStaff = viewer !== null && hasAtLeast(viewer.role, Role.Supervisor);
        // keep ranked-choice pitches hidden from the public until voting opens
        if (
            !isStaff &&
            round.pollType === PollType.RankedChoice &&
            round.status !== RoundStatus.Voting &&
            round.status !== RoundStatus.Finalized
        ) {
            return createPage([], 0, query);
        }
        const conditions: SQL[] = [eq(entries.roundId, roundId)];
        if (!isStaff) {
            conditions.push(eq(entries.status, EntryStatus.Approved), eq(entries.isQuarantined, false));
        } else if (query.status !== undefined) {
            conditions.push(eq(entries.status, query.status));
        }
        const filter = and(...conditions);
        const [rows, totals] = await Promise.all([
            this.database
                .select({ entry: entries, author: authorColumns })
                .from(entries)
                .leftJoin(users, eq(users.id, entries.submittedBy))
                .where(filter)
                .orderBy(desc(entries.createdAt), desc(entries.id))
                .limit(query.perPage)
                .offset(offsetOf(query)),
            this.database.select({ total: count() }).from(entries).where(filter)
        ]);
        return createPage(rows, totals[0]?.total ?? 0, query);
    }

    public async get(roundId: string, entryId: string, viewer: AuthenticatedUser | null): Promise<EntryWithAuthor> {
        const round = await this.requireRound(this.database, roundId);
        const [row] = await this.database
            .select({ entry: entries, author: authorColumns })
            .from(entries)
            .leftJoin(users, eq(users.id, entries.submittedBy))
            .where(and(eq(entries.roundId, roundId), eq(entries.id, entryId)))
            .limit(1);
        if (row === undefined) {
            throw new NotFoundError("Entry");
        }
        const isAuthor = viewer !== null && row.entry.submittedBy === viewer.id;
        const isStaff = viewer !== null && hasAtLeast(viewer.role, Role.Supervisor);
        const isPubliclyVisible =
            row.entry.status === EntryStatus.Approved &&
            !row.entry.isQuarantined &&
            canViewRound(round.status, viewer) &&
            (round.pollType === PollType.Binary || round.status === RoundStatus.Voting || round.status === RoundStatus.Finalized);
        if (!isPubliclyVisible && !isStaff && !isAuthor) {
            throw new NotFoundError("Entry");
        }
        return row;
    }

    public async listByAuthor(userId: string): Promise<EntryWithAuthor[]> {
        return this.database
            .select({ entry: entries, author: authorColumns })
            .from(entries)
            .leftJoin(users, eq(users.id, entries.submittedBy))
            .where(eq(entries.submittedBy, userId))
            .orderBy(desc(entries.createdAt));
    }

    public async create(author: AuthenticatedUser, roundId: string, input: CreateEntryInput): Promise<EntryWithAuthor> {
        if (author.isBlacklisted) {
            throw new ForbiddenError("Your account is blacklisted from participating in rounds.", ErrorCode.UserBlacklisted);
        }
        let aiFlags: string[] = [];
        let aiSnippet: string | null = null;
        if (input.mediaKey !== null) {
            await assertUploadedMedia(this.storage, input.mediaKey, author.id, this.storageConfiguration.mediaMaxBytes);
            const buffer = await this.storage.getObject(StorageBucket.Media, input.mediaKey, 524288);
            const detection = inspectMediaAiSignatures(buffer);
            if (detection.flagged) {
                aiFlags = [...detection.flags];
                aiSnippet = detection.snippet;
            }
        }
        if (input.captionsKey !== null) {
            if (!isMediaVideoKey(input.mediaKey)) {
                throw captionsNeedVideo();
            }
            await assertUploadedCaptions(this.storage, input.captionsKey, author.id);
        }
        const { entry, round } = await this.database.transaction(async (transaction) => {
            const lockedRound = await this.requireRound(transaction, roundId, true);
            if (lockedRound.pollType === PollType.Binary) {
                throw new ForbiddenError("Binary rounds do not accept external entry proposals.", ErrorCode.Forbidden);
            }
            if (!submissionStatuses.includes(lockedRound.status)) {
                throw new ConflictError("Entries can only be submitted once the round is open.", ErrorCode.RoundNotOpen);
            }
            // lock the author row so parallel requests from the same user serialize and read a fresh role
            const [lockedAuthor] = await transaction
                .select({ id: users.id, role: users.role, isBlacklisted: users.isBlacklisted })
                .from(users)
                .where(eq(users.id, author.id))
                .limit(1)
                .for("update");
            if (lockedAuthor === undefined) {
                throw new NotFoundError("User");
            }
            if (lockedAuthor.isBlacklisted) {
                throw new ForbiddenError("Your account is blacklisted from participating in rounds.", ErrorCode.UserBlacklisted);
            }
            if (!hasAtLeast(lockedAuthor.role, Role.Admin)) {
                const [existingActive] = await transaction
                    .select({ id: entries.id })
                    .from(entries)
                    .where(
                        and(
                            eq(entries.roundId, roundId),
                            eq(entries.submittedBy, author.id),
                            inArray(entries.status, [EntryStatus.PendingReview, EntryStatus.Approved])
                        )
                    )
                    .limit(1);
                if (existingActive !== undefined) {
                    throw new ConflictError("You already have an active entry for this round.", ErrorCode.Conflict);
                }
            }
            const [created] = await transaction
                .insert(entries)
                .values({
                    roundId,
                    title: input.title,
                    description: input.description,
                    mediaKey: input.mediaKey,
                    captionsKey: input.captionsKey,
                    submittedBy: author.id,
                    status: EntryStatus.PendingReview,
                    aiFlags
                })
                .returning();
            if (created === undefined) {
                throw new Error("Entry insert returned no row.");
            }
            return { entry: created, round: lockedRound };
        });

        const mediaUrl = entry.mediaKey === null ? null : this.storage.getPublicUrl(StorageBucket.Media, entry.mediaKey);

        this.notifier.notify({
            type: NotificationType.EntrySubmitted,
            round: roundReferenceOf(round),
            entry: { id: entry.id, title: entry.title, mediaUrl },
            status: entry.status,
            author: personOfUser(author)
        });

        if (aiFlags.length > 0) {
            this.notifier.notify({
                type: NotificationType.MediaFlaggedAi,
                mediaKind: "entry",
                targetId: entry.id,
                title: entry.title,
                author: personOfUser(author),
                flags: aiFlags,
                snippet: aiSnippet
            });
        }
        return { entry, author: await this.authorOf(entry) };
    }

    public async update(actor: Actor, roundId: string, entryId: string, input: UpdateEntryInput): Promise<EntryWithAuthor> {
        const isAdmin = actor.userId === null || hasAtLeast(actor.role, Role.Admin);
        const expectedOwnerId = isAdmin || actor.userId === null ? null : actor.userId;
        let aiFlags: string[] | undefined = undefined;
        let aiSnippet: string | null = null;
        if (input.mediaKey !== undefined) {
            if (input.mediaKey !== null) {
                await assertUploadedMedia(this.storage, input.mediaKey, expectedOwnerId, this.storageConfiguration.mediaMaxBytes);
                const buffer = await this.storage.getObject(StorageBucket.Media, input.mediaKey, 524288);
                const detection = inspectMediaAiSignatures(buffer);
                aiFlags = [...detection.flags];
                aiSnippet = detection.snippet;
            } else {
                aiFlags = [];
            }
        }
        if (input.captionsKey !== undefined && input.captionsKey !== null) {
            await assertUploadedCaptions(this.storage, input.captionsKey, expectedOwnerId);
        }
        const orphanedKeys: string[] = [];
        const { entry, round } = await this.mutate(roundId, entryId, async (transaction, lockedRound, existing) => {
            if (!isAdmin) {
                const actorUserId = actor.userId;
                if (actorUserId === null) {
                    throw new ForbiddenError("Only entry authors can edit their submission.");
                }
                const [authorRow] = await transaction
                    .select({ isBlacklisted: users.isBlacklisted })
                    .from(users)
                    .where(eq(users.id, actorUserId))
                    .limit(1);
                if (authorRow?.isBlacklisted) {
                    throw new ForbiddenError("Your account is blacklisted from participating in rounds.", ErrorCode.UserBlacklisted);
                }
                if (existing.submittedBy !== actorUserId) {
                    throw new ForbiddenError("You can only edit your own entry.", ErrorCode.Forbidden);
                }
                if (lockedRound.pollType === PollType.Binary) {
                    throw new ForbiddenError("Binary round entries cannot be edited by contributors.", ErrorCode.Forbidden);
                }
                if (lockedRound.status !== RoundStatus.Open) {
                    throw new ConflictError("Entries can only be edited while the round is open for submissions.", ErrorCode.Conflict);
                }
                if (existing.status !== EntryStatus.PendingReview || existing.isQuarantined) {
                    throw new ConflictError("This entry can no longer be edited.", ErrorCode.Conflict);
                }
            }
            const mediaReplaced = input.mediaKey !== undefined && existing.mediaKey !== input.mediaKey;
            if (mediaReplaced && existing.mediaKey !== null) {
                orphanedKeys.push(existing.mediaKey);
            }
            // captions belong to one video, so replacing or removing the video drops them unless new captions come with it
            const nextMediaKey = input.mediaKey === undefined ? existing.mediaKey : input.mediaKey;
            const nextCaptionsKey = input.captionsKey !== undefined ? input.captionsKey : mediaReplaced ? null : existing.captionsKey;
            if (nextCaptionsKey !== null && !isMediaVideoKey(nextMediaKey)) {
                throw captionsNeedVideo();
            }
            if (existing.captionsKey !== null && existing.captionsKey !== nextCaptionsKey) {
                orphanedKeys.push(existing.captionsKey);
            }
            const [updated] = await transaction
                .update(entries)
                .set({
                    ...(input.title === undefined ? {} : { title: input.title }),
                    ...(input.description === undefined ? {} : { description: input.description }),
                    ...(input.mediaKey === undefined ? {} : { mediaKey: input.mediaKey }),
                    ...(nextCaptionsKey === existing.captionsKey ? {} : { captionsKey: nextCaptionsKey }),
                    ...(aiFlags === undefined ? {} : { aiFlags })
                })
                .where(eq(entries.id, entryId))
                .returning();
            return updated;
        });
        if (orphanedKeys.length > 0) {
            const scheduledDeleteAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
            await this.database
                .insert(deletedStorageObjects)
                .values(orphanedKeys.map((objectKey) => ({ bucket: StorageBucket.Media, objectKey, scheduledDeleteAt })));
        }
        await this.leaderboardCache.invalidateRound(roundId);
        const mediaUrl = entry.mediaKey === null ? null : this.storage.getPublicUrl(StorageBucket.Media, entry.mediaKey);
        this.notifier.notify({
            type: NotificationType.EntryUpdated,
            round: roundReferenceOf(round),
            entry: { id: entry.id, title: entry.title, mediaUrl },
            actor: personOfActor(actor)
        });

        const entryAuthor = await this.authorOf(entry);
        if (aiFlags !== undefined && aiFlags.length > 0) {
            this.notifier.notify({
                type: NotificationType.MediaFlaggedAi,
                mediaKind: "entry",
                targetId: entry.id,
                title: entry.title,
                author: entryAuthor === null ? personOfActor(actor) : personOfUser(entryAuthor),
                flags: aiFlags,
                snippet: aiSnippet
            });
        }
        return { entry, author: entryAuthor };
    }

    public async setStatus(actor: Actor, roundId: string, entryId: string, status: EntryStatus): Promise<EntryWithAuthor> {
        const { entry, round } = await this.mutate(roundId, entryId, async (transaction, lockedRound) => {
            if (lockedRound.status === RoundStatus.Voting) {
                throw new ConflictError(
                    "Entries cannot be approved or rejected once voting starts. Use finalist swap instead.",
                    ErrorCode.Conflict
                );
            }
            if (
                lockedRound.pollType === PollType.RankedChoice &&
                (lockedRound.status === RoundStatus.Draft || lockedRound.status === RoundStatus.Open)
            ) {
                throw new ConflictError(
                    "Entries in a ranked-choice round can only be reviewed once submissions close and the round is Under Review.",
                    ErrorCode.Conflict
                );
            }
            const maxApproved = lockedRound.pollType === PollType.Binary ? 2 : lockedRound.maxFinalists;
            if (status === EntryStatus.Approved) {
                const [approvedCount] = await transaction
                    .select({ total: count() })
                    .from(entries)
                    .where(and(eq(entries.roundId, roundId), eq(entries.status, EntryStatus.Approved), ne(entries.id, entryId)));
                if ((approvedCount?.total ?? 0) >= maxApproved) {
                    throw new ConflictError(`A round can have a maximum of ${maxApproved} approved entries.`, ErrorCode.Conflict);
                }
            }
            const [updated] = await transaction.update(entries).set({ status }).where(eq(entries.id, entryId)).returning();
            return updated;
        });
        await this.leaderboardCache.invalidateRound(roundId);
        const author = await this.authorOf(entry);
        const mediaUrl = entry.mediaKey === null ? null : this.storage.getPublicUrl(StorageBucket.Media, entry.mediaKey);
        this.notifier.notify({
            type: NotificationType.EntryStatusChanged,
            round: roundReferenceOf(round),
            entry: { id: entry.id, title: entry.title, mediaUrl },
            status,
            author: author === null ? null : personOfUser(author),
            actor: personOfActor(actor)
        });
        return { entry, author };
    }

    public async reinstate(actor: Actor, roundId: string, entryId: string): Promise<EntryWithAuthor> {
        const { entry, round } = await this.mutate(roundId, entryId, async (transaction, lockedRound) => {
            const maxApproved = lockedRound.pollType === PollType.Binary ? 2 : lockedRound.maxFinalists;
            const [approvedCount] = await transaction
                .select({ total: count() })
                .from(entries)
                .where(and(eq(entries.roundId, roundId), eq(entries.status, EntryStatus.Approved), ne(entries.id, entryId)));
            if ((approvedCount?.total ?? 0) >= maxApproved) {
                throw new ConflictError(`A round can have a maximum of ${maxApproved} approved entries.`, ErrorCode.Conflict);
            }
            const [updated] = await transaction
                .update(entries)
                .set({ status: EntryStatus.Approved, isQuarantined: false })
                .where(eq(entries.id, entryId))
                .returning();
            return updated;
        });
        await this.leaderboardCache.invalidateRound(roundId);
        const mediaUrl = entry.mediaKey === null ? null : this.storage.getPublicUrl(StorageBucket.Media, entry.mediaKey);
        this.notifier.notify({
            type: NotificationType.EntryReinstated,
            round: roundReferenceOf(round),
            entry: { id: entry.id, title: entry.title, mediaUrl },
            actor: personOfActor(actor)
        });
        return { entry, author: await this.authorOf(entry) };
    }

    public async swapFinalist(actor: Actor, roundId: string, entryId: string, replacementEntryId: string): Promise<EntryWithAuthor> {
        if (actor.userId !== null && !hasAtLeast(actor.role, Role.Admin)) {
            throw new ForbiddenError("Only administrators can swap finalists once voting starts.", ErrorCode.Forbidden);
        }
        if (entryId === replacementEntryId) {
            throw new ConflictError("Choose a different candidate entry to swap in.", ErrorCode.Conflict);
        }
        const { round, outgoing, updatedIncoming } = await this.database.transaction(async (transaction) => {
            const [lockedRound] = await transaction.select().from(votingRounds).where(eq(votingRounds.id, roundId)).limit(1).for("update");
            if (lockedRound === undefined) {
                throw new NotFoundError("Round");
            }
            if (lockedRound.pollType !== PollType.RankedChoice) {
                throw new ConflictError("Finalist swap applies only to ranked-choice rounds.", ErrorCode.Conflict);
            }
            if (lockedRound.status !== RoundStatus.Voting) {
                throw new ConflictError("Finalist swap is only available while voting is active.", ErrorCode.Conflict);
            }
            const outgoingEntry = await this.requireEntry(transaction, roundId, entryId);
            const incomingEntry = await this.requireEntry(transaction, roundId, replacementEntryId);
            if (outgoingEntry.status !== EntryStatus.Approved) {
                throw new ConflictError("Only an approved finalist can be swapped out.", ErrorCode.Conflict);
            }
            if (incomingEntry.status === EntryStatus.Approved) {
                throw new ConflictError("Replacement entry is already an approved finalist.", ErrorCode.Conflict);
            }
            if (incomingEntry.isQuarantined) {
                throw new ConflictError("Quarantined entries cannot be swapped onto the ballot.", ErrorCode.Conflict);
            }
            await transaction
                .update(entries)
                .set({ status: EntryStatus.Rejected, isQuarantined: false })
                .where(eq(entries.id, outgoingEntry.id));
            const [approvedIncoming] = await transaction
                .update(entries)
                .set({ status: EntryStatus.Approved, isQuarantined: false })
                .where(eq(entries.id, incomingEntry.id))
                .returning();
            if (approvedIncoming === undefined) {
                throw new NotFoundError("Entry");
            }
            const [eligibleAfter] = await transaction
                .select({ total: count() })
                .from(entries)
                .where(and(eq(entries.roundId, roundId), eq(entries.status, EntryStatus.Approved), eq(entries.isQuarantined, false)));
            const totalEligible = eligibleAfter?.total ?? 0;
            if (totalEligible < lockedRound.minFinalists || totalEligible > lockedRound.maxFinalists) {
                throw new ConflictError(
                    `Swapped finalists must remain within ${lockedRound.minFinalists} to ${lockedRound.maxFinalists} approved entries.`,
                    ErrorCode.Conflict
                );
            }
            // clear votes and raid velocity history so restarted voting begins cleanly
            await transaction.delete(ballots).where(eq(ballots.roundId, roundId));
            await transaction.delete(raidTelemetry).where(eq(raidTelemetry.roundId, roundId));
            return { round: lockedRound, outgoing: outgoingEntry, updatedIncoming: approvedIncoming };
        });

        await this.leaderboardCache.invalidateRound(roundId);
        this.notifier.notify({
            type: NotificationType.RoundVotingRestarted,
            round: roundReferenceOf(round),
            actor: personOfActor(actor),
            reason: `Finalist "${outgoing.title}" replaced by "${updatedIncoming.title}".`
        });
        return { entry: updatedIncoming, author: await this.authorOf(updatedIncoming) };
    }

    public async delete(actor: Actor, roundId: string, entryId: string): Promise<void> {
        const isAdmin = actor.userId === null || hasAtLeast(actor.role, Role.Admin);
        let deletedEntry: EntryRecord | undefined;
        let parentRound: VotingRoundRecord | undefined;
        try {
            const result = await this.mutate(roundId, entryId, async (transaction, round, existing) => {
                if (round.pollType === PollType.Binary) {
                    throw new ConflictError(
                        "Entries cannot be individually deleted from binary rounds. Edit the options or delete the round.",
                        ErrorCode.Conflict
                    );
                }
                if (!isAdmin) {
                    const actorUserId = actor.userId;
                    if (actorUserId === null) {
                        throw new ForbiddenError("Only entry authors can withdraw their submission.", ErrorCode.Forbidden);
                    }
                    const [authorRow] = await transaction
                        .select({ isBlacklisted: users.isBlacklisted })
                        .from(users)
                        .where(eq(users.id, actorUserId))
                        .limit(1);
                    if (authorRow?.isBlacklisted) {
                        throw new ForbiddenError("Your account is blacklisted from participating in rounds.", ErrorCode.UserBlacklisted);
                    }
                    if (existing.submittedBy !== actorUserId) {
                        throw new ForbiddenError("You can only withdraw your own entry.", ErrorCode.Forbidden);
                    }
                    if (round.status !== RoundStatus.Open) {
                        throw new ConflictError(
                            "Entries can only be withdrawn while the round is open for submissions.",
                            ErrorCode.Conflict
                        );
                    }
                    if (existing.status !== EntryStatus.PendingReview || existing.isQuarantined) {
                        throw new ConflictError("This entry can no longer be withdrawn.", ErrorCode.Conflict);
                    }
                }
                const [target] = await transaction.select().from(entries).where(eq(entries.id, entryId)).limit(1);
                const [deleted] = await transaction.delete(entries).where(eq(entries.id, entryId)).returning();
                return target ?? deleted;
            });
            deletedEntry = result.entry;
            parentRound = result.round;
        } catch (error: unknown) {
            if (isForeignKeyViolation(error)) {
                throw new ConflictError(
                    "Entries that have received votes cannot be deleted. Reject the entry instead.",
                    ErrorCode.EntryHasBallots
                );
            }
            throw error;
        }
        await this.leaderboardCache.invalidateRound(roundId);
        if (deletedEntry !== undefined && parentRound !== undefined) {
            const orphanedKeys = [deletedEntry.mediaKey, deletedEntry.captionsKey].filter((key): key is string => key !== null);
            if (orphanedKeys.length > 0) {
                // hold orphaned media and captions for 48h recovery buffer before bucket prune
                const scheduledDeleteAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
                await this.database
                    .insert(deletedStorageObjects)
                    .values(orphanedKeys.map((objectKey) => ({ bucket: StorageBucket.Media, objectKey, scheduledDeleteAt })));
            }
            this.notifier.notify({
                type: NotificationType.EntryDeleted,
                round: roundReferenceOf(parentRound),
                entry: { id: deletedEntry.id, title: deletedEntry.title, mediaUrl: null },
                actor: personOfActor(actor)
            });
        }
    }

    private async authorOf(entry: EntryRecord): Promise<EntryAuthor | null> {
        if (entry.submittedBy === null) {
            return null;
        }
        const [author] = await this.database.select(authorColumns).from(users).where(eq(users.id, entry.submittedBy)).limit(1);
        return author ?? null;
    }

    private async mutate(
        roundId: string,
        entryId: string,
        operation: (transaction: Transaction, round: VotingRoundRecord, existing: EntryRecord) => Promise<EntryRecord | undefined>
    ): Promise<{ entry: EntryRecord; round: VotingRoundRecord }> {
        return this.database.transaction(async (transaction) => {
            const round = await this.requireRound(transaction, roundId, true);
            if (round.status === RoundStatus.Finalized) {
                throw new ConflictError("Entries of a finalized round cannot be changed.", ErrorCode.RoundFinalized);
            }
            const existing = await this.requireEntry(transaction, roundId, entryId);
            const entry = await operation(transaction, round, existing);
            if (entry === undefined) {
                throw new NotFoundError("Entry");
            }
            return { entry, round };
        });
    }

    private async requireRound(executor: Database | Transaction, roundId: string, lock = false): Promise<VotingRoundRecord> {
        const query = executor.select().from(votingRounds).where(eq(votingRounds.id, roundId)).limit(1);
        const [round] = lock ? await query.for("share") : await query;
        if (round === undefined) {
            throw new NotFoundError("Round");
        }
        return round;
    }

    private async requireEntry(executor: Database | Transaction, roundId: string, entryId: string): Promise<EntryRecord> {
        const [entry] = await executor
            .select()
            .from(entries)
            .where(and(eq(entries.id, entryId), eq(entries.roundId, roundId)))
            .limit(1);
        if (entry === undefined) {
            throw new NotFoundError("Entry");
        }
        return entry;
    }
}
