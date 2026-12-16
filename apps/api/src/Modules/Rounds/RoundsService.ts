import { finalistLimits, validateFinalistLimits, validateRoundWindow } from "@platform/contracts";
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, or, type SQL } from "drizzle-orm";
import { ConflictError, ErrorCode, ForbiddenError, NotFoundError, UnprocessableError } from "../../Common/Errors/ApplicationError.js";
import { createPage, offsetOf, toIso, type Page, type PaginationQuery } from "../../Common/Http/Schemas.js";
import type { Actor, AuthenticatedUser, UserActor } from "../../Common/Security/Principal.js";
import { canSeeDrafts, canViewRound } from "./RoundVisibility.js";
import { EntryStatus, PollType, RoundStatus } from "../../Domain/Enums.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";
import type { Database, DatabaseExecutor } from "../../Infrastructure/Database/Database.js";
import {
    ballots,
    deletedStorageObjects,
    entries,
    raidTelemetry,
    roundResults,
    users,
    votingRounds,
    type EntryRecord,
    type VotingRoundRecord
} from "../../Infrastructure/Database/Schema.js";
import { NotificationType, personOfActor, roundReferenceOf, type Notifier } from "../../Infrastructure/Notifications/Notification.js";
import { StorageBucket, type ObjectStorage } from "../../Infrastructure/Storage/ObjectStorage.js";
import { entryAuthorColumns, type EntryAuthor } from "../Entries/EntriesService.js";
import { assertUploadedCaptions, captionsNeedVideo, isMediaVideoKey } from "../Uploads/CaptionsPolicy.js";
import type { LeaderboardCache } from "../Leaderboards/LeaderboardCache.js";

export interface RoundListQuery extends PaginationQuery {
    readonly status?: RoundStatus;
}

export interface BinaryEntryInput {
    readonly title: string;
    readonly description?: string | null;
    readonly mediaKey?: string | null;
    readonly captionsKey?: string | null;
}

export interface BinaryEntryUpdateInput {
    readonly id?: string;
    readonly title: string;
    readonly description?: string | null;
    readonly mediaKey?: string | null;
    readonly captionsKey?: string | null;
}

export interface CreateRoundInput {
    readonly title: string;
    readonly description?: string | null;
    readonly pollType: PollType;
    readonly minFinalists?: number;
    readonly maxFinalists?: number;
    readonly opensAt: Date | null;
    readonly closesAt: Date | null;
    readonly binaryEntries?: readonly [BinaryEntryInput, BinaryEntryInput];
}

export interface UpdateRoundInput {
    readonly title?: string;
    readonly description?: string | null;
    readonly pollType?: PollType;
    readonly minFinalists?: number;
    readonly maxFinalists?: number;
    readonly status?: RoundStatus;
    readonly opensAt?: Date | null;
    readonly closesAt?: Date | null;
    readonly binaryEntries?: readonly [BinaryEntryUpdateInput, BinaryEntryUpdateInput];
}

export interface RoundDetail {
    readonly round: VotingRoundRecord;
    readonly eligibleEntryCount: number;
    readonly ballotCount: number;
    readonly warnings: readonly string[];
}

export interface RoundPreviewEntry {
    readonly entry: EntryRecord;
    readonly author: EntryAuthor | null;
    readonly rank: number | null;
    readonly voteSharePercentage: number | null;
}

export interface RoundListItem {
    readonly round: VotingRoundRecord;
    readonly previewEntries: readonly RoundPreviewEntry[];
    readonly previewBallotCount: number | null;
}

function isAllowedTransition(pollType: PollType, from: RoundStatus, to: RoundStatus): boolean {
    if (pollType === PollType.Binary) {
        if (from === RoundStatus.Draft && (to === RoundStatus.Voting || to === RoundStatus.Open)) {
            return true;
        }
        if (from === RoundStatus.Open && to === RoundStatus.Voting) {
            return true;
        }
        if (from === RoundStatus.Voting && to === RoundStatus.Finalized) {
            return true;
        }
        return false;
    }
    if (from === RoundStatus.Draft && to === RoundStatus.Open) {
        return true;
    }
    if (from === RoundStatus.Open && to === RoundStatus.UnderReview) {
        return true;
    }
    if (from === RoundStatus.UnderReview && to === RoundStatus.Voting) {
        return true;
    }
    if (from === RoundStatus.Voting && to === RoundStatus.Finalized) {
        return true;
    }
    return false;
}

const recommendedMaximumEntries = 5;

export class RoundsService {
    public constructor(
        private readonly database: Database,
        private readonly notifier: Notifier,
        private readonly leaderboardCache: LeaderboardCache,
        private readonly storage: ObjectStorage
    ) {}

    public async list(query: RoundListQuery, viewer: AuthenticatedUser | null): Promise<Page<VotingRoundRecord>> {
        const conditions: SQL[] = [];
        if (query.status !== undefined) {
            conditions.push(eq(votingRounds.status, query.status));
        }
        if (!canSeeDrafts(viewer)) {
            conditions.push(ne(votingRounds.status, RoundStatus.Draft), ne(votingRounds.status, RoundStatus.UnderReview));
        }
        const filter = conditions.length === 0 ? undefined : and(...conditions);
        const [rows, totals] = await Promise.all([
            this.database
                .select()
                .from(votingRounds)
                .where(filter)
                .orderBy(desc(votingRounds.createdAt), desc(votingRounds.id))
                .limit(query.perPage)
                .offset(offsetOf(query)),
            this.database.select({ total: count() }).from(votingRounds).where(filter)
        ]);
        return createPage(rows, totals[0]?.total ?? 0, query);
    }

    public async listWithPreviews(query: RoundListQuery, viewer: AuthenticatedUser | null): Promise<Page<RoundListItem>> {
        const page = await this.list(query, viewer);
        const previewRoundIds = page.data
            .filter((round) => round.status === RoundStatus.Voting || round.status === RoundStatus.Finalized)
            .map((round) => round.id);
        if (previewRoundIds.length === 0) {
            return createPage(
                page.data.map((round) => ({ round, previewEntries: [], previewBallotCount: null })),
                page.meta.total,
                query
            );
        }

        const finalizedRoundIds = page.data.filter((round) => round.status === RoundStatus.Finalized).map((round) => round.id);
        const [entryRows, resultRows] = await Promise.all([
            this.database
                .select({ entry: entries, author: entryAuthorColumns })
                .from(entries)
                .leftJoin(users, eq(users.id, entries.submittedBy))
                .where(
                    and(
                        inArray(entries.roundId, previewRoundIds),
                        eq(entries.status, EntryStatus.Approved),
                        eq(entries.isQuarantined, false)
                    )
                )
                .orderBy(asc(entries.createdAt), asc(entries.id)),
            finalizedRoundIds.length > 0
                ? this.database
                      .select({
                          roundId: roundResults.roundId,
                          totalBallots: roundResults.totalBallots,
                          leaderboard: roundResults.leaderboard
                      })
                      .from(roundResults)
                      .where(inArray(roundResults.roundId, finalizedRoundIds))
                : Promise.resolve([])
        ]);

        const entriesByRound = new Map<string, { entry: EntryRecord; author: EntryAuthor | null }[]>();
        for (const row of entryRows) {
            const group = entriesByRound.get(row.entry.roundId);
            if (group === undefined) {
                entriesByRound.set(row.entry.roundId, [row]);
            } else {
                group.push(row);
            }
        }
        const resultsByRound = new Map(resultRows.map((result) => [result.roundId, result]));

        const items: RoundListItem[] = page.data.map((round) => {
            if (round.status !== RoundStatus.Voting && round.status !== RoundStatus.Finalized) {
                return { round, previewEntries: [], previewBallotCount: null };
            }
            const limit = round.pollType === PollType.Binary ? 2 : round.maxFinalists;
            const roundEntries = entriesByRound.get(round.id) ?? [];
            const certified = round.status === RoundStatus.Finalized ? resultsByRound.get(round.id) : undefined;
            if (certified === undefined) {
                return {
                    round,
                    previewEntries: roundEntries.slice(0, limit).map((row) => ({ ...row, rank: null, voteSharePercentage: null })),
                    previewBallotCount: null
                };
            }

            const standingByEntry = new Map(certified.leaderboard.map((item) => [item.entryId, item]));
            const ranked = roundEntries
                .map((row) => {
                    const standing = standingByEntry.get(row.entry.id);
                    return {
                        ...row,
                        rank: standing?.position ?? null,
                        voteSharePercentage: standing?.voteSharePercentage ?? null
                    };
                })
                .sort((a, b) => (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER));

            return {
                round,
                previewEntries: ranked.slice(0, limit),
                previewBallotCount: certified.totalBallots
            };
        });

        return createPage(items, page.meta.total, query);
    }

    public async require(roundId: string, executor: DatabaseExecutor = this.database): Promise<VotingRoundRecord> {
        const [round] = await executor.select().from(votingRounds).where(eq(votingRounds.id, roundId)).limit(1);
        if (round === undefined) {
            throw new NotFoundError("Round");
        }
        return round;
    }

    public async getDetail(roundId: string, viewer: AuthenticatedUser | null): Promise<RoundDetail> {
        const round = await this.require(roundId);
        if (!canViewRound(round.status, viewer)) {
            throw new NotFoundError("Round");
        }
        const [entryTotals, ballotTotals] = await Promise.all([
            this.database
                .select({ total: count() })
                .from(entries)
                .where(and(eq(entries.roundId, roundId), eq(entries.status, EntryStatus.Approved), eq(entries.isQuarantined, false))),
            this.database
                .select({ total: count() })
                .from(ballots)
                .innerJoin(users, eq(users.id, ballots.voterId))
                .where(and(eq(ballots.roundId, roundId), eq(users.isBlacklisted, false)))
        ]);
        const hidePreVotingEntries =
            round.pollType === PollType.RankedChoice &&
            round.status !== RoundStatus.Voting &&
            round.status !== RoundStatus.Finalized &&
            !canSeeDrafts(viewer);
        const eligibleEntryCount = hidePreVotingEntries ? 0 : (entryTotals[0]?.total ?? 0);
        const warnings =
            round.pollType === PollType.RankedChoice && eligibleEntryCount > round.maxFinalists
                ? [`Round has more than ${round.maxFinalists} options. Community guidelines recommend ${round.maxFinalists} or fewer.`]
                : eligibleEntryCount > recommendedMaximumEntries && round.maxFinalists <= recommendedMaximumEntries
                  ? [
                        `Round has more than ${recommendedMaximumEntries} options. Community guidelines recommend ${recommendedMaximumEntries} or fewer.`
                    ]
                  : [];
        return { round, eligibleEntryCount, ballotCount: ballotTotals[0]?.total ?? 0, warnings };
    }

    public async create(actor: UserActor, input: CreateRoundInput): Promise<VotingRoundRecord> {
        this.assertCanInitiate(actor, input.pollType);
        this.assertWindow(input.opensAt, input.closesAt, true);
        const minFinalists =
            input.pollType === PollType.Binary ? finalistLimits.defaultCount : (input.minFinalists ?? finalistLimits.defaultCount);
        const maxFinalists =
            input.pollType === PollType.Binary ? finalistLimits.defaultCount : (input.maxFinalists ?? finalistLimits.defaultCount);
        this.assertFinalistBounds(minFinalists, maxFinalists);
        if (input.pollType === PollType.Binary) {
            if (!input.binaryEntries || input.binaryEntries.length !== 2) {
                throw new UnprocessableError("Binary rounds require exactly 2 entries upon creation.", ErrorCode.ValidationFailed);
            }
            for (const choice of input.binaryEntries) {
                if ((choice.captionsKey ?? null) !== null && !isMediaVideoKey(choice.mediaKey ?? null)) {
                    throw captionsNeedVideo();
                }
            }
            await this.assertOptionCaptions(actor, input.binaryEntries);
        }
        const round = await this.database.transaction(async (transaction) => {
            const [created] = await transaction
                .insert(votingRounds)
                .values({
                    title: input.title,
                    description: input.description ?? null,
                    pollType: input.pollType,
                    minFinalists,
                    maxFinalists,
                    opensAt: input.opensAt,
                    closesAt: input.closesAt,
                    createdBy: actor.userId
                })
                .returning();
            if (created === undefined) {
                throw new Error("Round insert returned no row.");
            }
            if (input.pollType === PollType.Binary && input.binaryEntries) {
                for (const choice of input.binaryEntries) {
                    await transaction.insert(entries).values({
                        roundId: created.id,
                        title: choice.title,
                        description: choice.description ?? null,
                        mediaKey: choice.mediaKey ?? null,
                        captionsKey: choice.captionsKey ?? null,
                        submittedBy: actor.userId,
                        status: EntryStatus.Approved,
                        isQuarantined: false
                    });
                }
            }
            return created;
        });

        this.notifier.notify({
            type: NotificationType.RoundCreated,
            round: roundReferenceOf(round),
            actor: personOfActor(actor),
            opensAt: toIso(round.opensAt),
            closesAt: toIso(round.closesAt)
        });
        return round;
    }

    public async update(actor: Actor, roundId: string, input: UpdateRoundInput): Promise<VotingRoundRecord> {
        if (input.binaryEntries !== undefined) {
            await this.assertOptionCaptions(actor, input.binaryEntries);
        }
        const orphanedCaptionsKeys: string[] = [];
        let restartedVoting = false;
        const { before, after } = await this.database.transaction(async (transaction) => {
            const [current] = await transaction.select().from(votingRounds).where(eq(votingRounds.id, roundId)).limit(1).for("update");
            if (current === undefined) {
                throw new NotFoundError("Round");
            }
            if (current.status === RoundStatus.Finalized && !hasAtLeast(actor.role, Role.Admin)) {
                throw new ConflictError("Finalized rounds cannot be modified.", ErrorCode.RoundFinalized);
            }
            if (input.status === RoundStatus.Finalized && current.status !== RoundStatus.Finalized) {
                throw new ConflictError("Use the finalize endpoint to certify voting results.", ErrorCode.InvalidStatusTransition);
            }
            if (
                input.status !== undefined &&
                input.status !== current.status &&
                !isAllowedTransition(current.pollType, current.status, input.status)
            ) {
                if (!hasAtLeast(actor.role, Role.Admin)) {
                    throw new ConflictError(
                        `A round cannot move from ${current.status} to ${input.status}. Backtracking round states is not allowed.`,
                        ErrorCode.InvalidStatusTransition
                    );
                }
            }
            const nextMinFinalists = input.minFinalists ?? current.minFinalists;
            const nextMaxFinalists = input.maxFinalists ?? current.maxFinalists;
            if ((input.minFinalists !== undefined || input.maxFinalists !== undefined) && current.status !== RoundStatus.Draft) {
                if (!hasAtLeast(actor.role, Role.Admin)) {
                    throw new ConflictError(
                        "Finalist limits cannot be modified once a round leaves draft.",
                        ErrorCode.InvalidStatusTransition
                    );
                }
            }
            this.assertFinalistBounds(nextMinFinalists, nextMaxFinalists);
            if (current.status === RoundStatus.Finalized && input.status !== undefined && input.status !== RoundStatus.Finalized) {
                // remove stale certified results when un-finalizing
                await transaction.delete(roundResults).where(eq(roundResults.roundId, roundId));
            }
            const effectiveStatus = input.status ?? current.status;
            const effectivePollType = input.pollType ?? current.pollType;
            if (
                effectiveStatus === RoundStatus.Voting &&
                (input.status === RoundStatus.Voting ||
                    current.status === RoundStatus.Voting ||
                    input.minFinalists !== undefined ||
                    input.maxFinalists !== undefined) &&
                (current.status === RoundStatus.Open ||
                    current.status === RoundStatus.UnderReview ||
                    current.status === RoundStatus.Draft ||
                    current.status === RoundStatus.Voting)
            ) {
                const [approvedCount] = await transaction
                    .select({ total: count() })
                    .from(entries)
                    .where(and(eq(entries.roundId, roundId), eq(entries.status, EntryStatus.Approved), eq(entries.isQuarantined, false)));
                const totalApproved = approvedCount?.total ?? 0;
                if (effectivePollType === PollType.Binary && totalApproved !== 2) {
                    throw new ConflictError("A binary round requires exactly 2 approved entries to proceed to voting.", ErrorCode.Conflict);
                }
                if (effectivePollType === PollType.RankedChoice && (totalApproved < nextMinFinalists || totalApproved > nextMaxFinalists)) {
                    const requirement =
                        nextMinFinalists === nextMaxFinalists
                            ? `exactly ${nextMinFinalists}`
                            : `between ${nextMinFinalists} and ${nextMaxFinalists}`;
                    throw new ConflictError(
                        `A ranked-choice round requires ${requirement} approved entries to proceed to voting.`,
                        ErrorCode.Conflict
                    );
                }
            }
            if (input.pollType !== undefined && input.pollType !== current.pollType) {
                if (current.status !== RoundStatus.Draft && !hasAtLeast(actor.role, Role.Admin)) {
                    throw new ConflictError(
                        "The poll type can only be changed while the round is a draft.",
                        ErrorCode.InvalidStatusTransition
                    );
                }
                this.assertCanInitiate(actor, input.pollType);
            }
            const clearingSubmissionSchedule =
                current.status === RoundStatus.Open &&
                input.status === RoundStatus.UnderReview &&
                input.opensAt === undefined &&
                input.closesAt === undefined;
            const startingVotingFromReview = current.status === RoundStatus.UnderReview && input.status === RoundStatus.Voting;

            if (
                input.opensAt !== undefined &&
                current.status !== RoundStatus.Draft &&
                !startingVotingFromReview &&
                input.opensAt?.getTime() !== current.opensAt?.getTime()
            ) {
                if (!hasAtLeast(actor.role, Role.Admin)) {
                    throw new ConflictError("Start date cannot be modified once a round leaves draft.", ErrorCode.InvalidStatusTransition);
                }
            }
            const closesAt = clearingSubmissionSchedule ? null : input.closesAt === undefined ? current.closesAt : input.closesAt;
            const rawOpensAt = clearingSubmissionSchedule ? null : input.opensAt === undefined ? current.opensAt : input.opensAt;
            // auto-anchor opensAt when leads transition Under Review -> Voting with a new closing time
            const opensAt = startingVotingFromReview && closesAt !== null && rawOpensAt === null ? new Date() : rawOpensAt;
            const openingExistingScheduledDraft =
                current.status === RoundStatus.Draft &&
                input.opensAt === undefined &&
                input.status !== undefined &&
                input.status !== RoundStatus.Draft &&
                opensAt !== null &&
                opensAt.getTime() <= Date.now();
            this.assertWindow(
                opensAt,
                closesAt,
                !openingExistingScheduledDraft &&
                    (current.status === RoundStatus.Draft || startingVotingFromReview || hasAtLeast(actor.role, Role.Admin))
            );

            if (input.binaryEntries !== undefined) {
                if (current.pollType !== PollType.Binary) {
                    throw new ConflictError("Option pairs can only be updated for binary rounds.", ErrorCode.Conflict);
                }
                if (current.status === RoundStatus.Voting && !hasAtLeast(actor.role, Role.Admin)) {
                    throw new ForbiddenError("Binary round options cannot be edited once voting has started.", ErrorCode.Forbidden);
                }
                if (current.status === RoundStatus.Finalized && !hasAtLeast(actor.role, Role.Admin)) {
                    throw new ConflictError("Finalized rounds cannot be modified.", ErrorCode.RoundFinalized);
                }
                const currentEntries = await transaction
                    .select()
                    .from(entries)
                    .where(eq(entries.roundId, roundId))
                    .orderBy(entries.createdAt, entries.id);

                let binaryChanged = false;
                if (currentEntries.length === 2) {
                    for (let i = 0; i < 2; i++) {
                        const entryRecord = currentEntries[i];
                        const updateItem = input.binaryEntries[i];
                        if (entryRecord && updateItem) {
                            // only options of this round can be edited; an unknown id falls back to the option in this position
                            const target = currentEntries.find((candidate) => candidate.id === updateItem.id) ?? entryRecord;
                            const nextDescription = updateItem.description ?? null;
                            const mediaReplaced = updateItem.mediaKey !== undefined && updateItem.mediaKey !== target.mediaKey;
                            const nextMediaKey = updateItem.mediaKey === undefined ? target.mediaKey : updateItem.mediaKey;
                            // captions belong to one video, so replacing or removing the video drops them unless new captions come with it
                            const nextCaptionsKey =
                                updateItem.captionsKey !== undefined ? updateItem.captionsKey : mediaReplaced ? null : target.captionsKey;
                            if (nextCaptionsKey !== null && !isMediaVideoKey(nextMediaKey)) {
                                throw captionsNeedVideo();
                            }
                            if (target.captionsKey !== null && target.captionsKey !== nextCaptionsKey) {
                                orphanedCaptionsKeys.push(target.captionsKey);
                            }
                            if (
                                updateItem.title !== target.title ||
                                nextDescription !== target.description ||
                                nextMediaKey !== target.mediaKey ||
                                nextCaptionsKey !== target.captionsKey
                            ) {
                                binaryChanged = true;
                            }
                            await transaction
                                .update(entries)
                                .set({
                                    title: updateItem.title,
                                    description: nextDescription,
                                    ...(updateItem.mediaKey !== undefined ? { mediaKey: updateItem.mediaKey } : {}),
                                    ...(nextCaptionsKey === target.captionsKey ? {} : { captionsKey: nextCaptionsKey })
                                })
                                .where(eq(entries.id, target.id));
                        }
                    }
                }
                if (binaryChanged && (input.status ?? current.status) === RoundStatus.Voting) {
                    // reset existing ballots and telemetry so voting restarts cleanly under the new options
                    await transaction.delete(ballots).where(eq(ballots.roundId, roundId));
                    await transaction.delete(raidTelemetry).where(eq(raidTelemetry.roundId, roundId));
                    restartedVoting = true;
                }
            }

            const [updated] = await transaction
                .update(votingRounds)
                .set({
                    ...(input.title === undefined ? {} : { title: input.title }),
                    ...(input.description === undefined ? {} : { description: input.description }),
                    ...(input.pollType === undefined ? {} : { pollType: input.pollType }),
                    minFinalists: nextMinFinalists,
                    maxFinalists: nextMaxFinalists,
                    ...(input.status === undefined ? {} : { status: input.status }),
                    opensAt,
                    closesAt
                })
                .where(eq(votingRounds.id, roundId))
                .returning();
            if (updated === undefined) {
                throw new NotFoundError("Round");
            }
            return { before: current, after: updated };
        });

        if (orphanedCaptionsKeys.length > 0) {
            // hold replaced captions for the same 48h recovery buffer as entry media
            const scheduledDeleteAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
            await this.database
                .insert(deletedStorageObjects)
                .values(orphanedCaptionsKeys.map((objectKey) => ({ bucket: StorageBucket.Media, objectKey, scheduledDeleteAt })));
        }
        await this.leaderboardCache.invalidateRound(roundId);
        const metadataChanged =
            before.title !== after.title ||
            before.description !== after.description ||
            before.pollType !== after.pollType ||
            before.opensAt?.getTime() !== after.opensAt?.getTime() ||
            before.closesAt?.getTime() !== after.closesAt?.getTime();

        if (metadataChanged) {
            this.notifier.notify({
                type: NotificationType.RoundUpdated,
                round: roundReferenceOf(after),
                actor: personOfActor(actor),
                opensAt: toIso(after.opensAt),
                closesAt: toIso(after.closesAt)
            });
        }
        if (before.status !== after.status) {
            this.notifier.notify({
                type: NotificationType.RoundStatusChanged,
                round: roundReferenceOf(after),
                from: before.status,
                to: after.status,
                actor: personOfActor(actor)
            });
        }
        if (restartedVoting) {
            this.notifier.notify({
                type: NotificationType.RoundVotingRestarted,
                round: roundReferenceOf(after),
                actor: personOfActor(actor),
                reason: "Binary ballot options were replaced by an administrator."
            });
        }
        return after;
    }

    public async delete(actor: Actor, roundId: string): Promise<void> {
        let deletedRound: VotingRoundRecord | undefined;
        await this.database.transaction(async (transaction) => {
            const [current] = await transaction.select().from(votingRounds).where(eq(votingRounds.id, roundId)).limit(1).for("update");
            if (current === undefined) {
                throw new NotFoundError("Round");
            }
            if (current.status === RoundStatus.Finalized && !hasAtLeast(actor.role, Role.Admin)) {
                throw new ConflictError(
                    "Finalized rounds are part of the permanent record and cannot be deleted.",
                    ErrorCode.RoundFinalized
                );
            }
            if (current.status !== RoundStatus.Draft && !hasAtLeast(actor.role, Role.Admin)) {
                throw new ForbiddenError("Only administrators can delete a round after it has left draft.", ErrorCode.Forbidden);
            }
            await transaction.delete(votingRounds).where(eq(votingRounds.id, roundId));
            deletedRound = current;
        });
        await this.leaderboardCache.invalidateRound(roundId);
        if (deletedRound !== undefined) {
            this.notifier.notify({
                type: NotificationType.RoundDeleted,
                round: roundReferenceOf(deletedRound),
                actor: personOfActor(actor)
            });
        }
    }

    public async openDue(): Promise<{ openedCount: number; roundIds: string[] }> {
        const now = new Date();
        const due = await this.database
            .select({ id: votingRounds.id, pollType: votingRounds.pollType, createdBy: votingRounds.createdBy })
            .from(votingRounds)
            .where(
                and(
                    eq(votingRounds.status, RoundStatus.Draft),
                    isNotNull(votingRounds.opensAt),
                    lte(votingRounds.opensAt, now),
                    or(isNull(votingRounds.closesAt), gt(votingRounds.closesAt, now))
                )
            );

        const openedRoundIds: string[] = [];
        for (const round of due) {
            try {
                const systemActor: UserActor = {
                    userId: round.createdBy,
                    role: Role.Admin,
                    specialties: [],
                    displayName: "System",
                    discordId: "0"
                };
                const nextStatus = round.pollType === PollType.Binary ? RoundStatus.Voting : RoundStatus.Open;
                await this.update(systemActor, round.id, { status: nextStatus });
                openedRoundIds.push(round.id);
            } catch {
                // skip if already transitioned concurrently
            }
        }
        return { openedCount: openedRoundIds.length, roundIds: openedRoundIds };
    }

    public async closeExpiredSubmissions(): Promise<{ closedCount: number; roundIds: string[] }> {
        const now = new Date();
        const expired = await this.database
            .select({ id: votingRounds.id, createdBy: votingRounds.createdBy })
            .from(votingRounds)
            .where(
                and(
                    eq(votingRounds.status, RoundStatus.Open),
                    eq(votingRounds.pollType, PollType.RankedChoice),
                    isNotNull(votingRounds.closesAt),
                    lte(votingRounds.closesAt, now)
                )
            );

        const closedRoundIds: string[] = [];
        for (const round of expired) {
            try {
                const systemActor: UserActor = {
                    userId: round.createdBy,
                    role: Role.Admin,
                    specialties: [],
                    displayName: "System",
                    discordId: "0"
                };
                await this.update(systemActor, round.id, { status: RoundStatus.UnderReview, opensAt: null, closesAt: null });
                closedRoundIds.push(round.id);
            } catch {
                // skip if already transitioned concurrently
            }
        }
        return { closedCount: closedRoundIds.length, roundIds: closedRoundIds };
    }

    // option captions must be WebVTT uploads of the acting user, or of anyone when an admin or service acts
    private async assertOptionCaptions(actor: Actor, options: readonly (BinaryEntryInput | BinaryEntryUpdateInput)[]): Promise<void> {
        const ownerId = actor.userId === null || hasAtLeast(actor.role, Role.Admin) ? null : actor.userId;
        for (const option of options) {
            if (option.captionsKey !== undefined && option.captionsKey !== null) {
                await assertUploadedCaptions(this.storage, option.captionsKey, ownerId);
            }
        }
    }

    private assertCanInitiate(actor: Actor, pollType: PollType): void {
        if (pollType === PollType.Binary && !hasAtLeast(actor.role, Role.Supervisor)) {
            throw new ForbiddenError("Binary voting rounds can only be initiated by supervisors and administrators.");
        }
    }

    private assertWindow(opensAt: Date | null, closesAt: Date | null, isDraft: boolean): void {
        const problem = validateRoundWindow(opensAt, closesAt, { isDraft });
        if (problem !== null) {
            throw new UnprocessableError(problem, ErrorCode.ValidationFailed, [{ path: "body.closesAt", message: problem }]);
        }
    }

    private assertFinalistBounds(minFinalists: number, maxFinalists: number): void {
        const problem = validateFinalistLimits(minFinalists, maxFinalists);
        if (problem !== null) {
            throw new UnprocessableError(problem, ErrorCode.ValidationFailed, [{ path: "body.maxFinalists", message: problem }]);
        }
    }
}
