import { RaidSeverity } from "@platform/scoring";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EntryStatus, PollType, RoundStatus } from "../src/Domain/Enums.js";
import { Role } from "../src/Domain/Roles.js";
import { entries, users, votingRounds } from "../src/Infrastructure/Database/Schema.js";
import { NotificationType } from "../src/Infrastructure/Notifications/Notification.js";
import { StorageBucket } from "../src/Infrastructure/Storage/ObjectStorage.js";
import { createTestContext, json, type TestContext, type TestUser } from "./Support/TestApplication.js";

interface Envelope<T> {
    readonly data: T;
}

describe("voting rounds", () => {
    let context: TestContext;
    let supervisor: TestUser;
    let admin: TestUser;

    beforeAll(async () => {
        context = await createTestContext();
        supervisor = await context.createUser(Role.Supervisor);
        admin = await context.createUser(Role.Admin);
    });

    afterAll(async () => {
        await context.close();
    });

    async function createRound(pollType: PollType, binaryEntries?: [{ title: string }, { title: string }]): Promise<string> {
        const payload: Record<string, unknown> = { title: `Round ${pollType}`, pollType };
        if (pollType === PollType.Binary) {
            payload.binaryEntries = binaryEntries ?? [{ title: "Option A" }, { title: "Option B" }];
        }
        const response = await context.application.inject({
            method: "POST",
            url: "/api/v1/rounds",
            headers: supervisor.headers,
            payload
        });
        expect(response.statusCode).toBe(201);
        return json<Envelope<{ id: string }>>(response).data.id;
    }

    async function addEntry(roundId: string, author: TestUser, title: string): Promise<string> {
        const response = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: author.headers,
            payload: { title }
        });
        expect(response.statusCode).toBe(201);
        return json<Envelope<{ id: string }>>(response).data.id;
    }

    async function approveEntry(roundId: string, approver: TestUser, entryId: string): Promise<void> {
        const response = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${entryId}/status`,
            headers: approver.headers,
            payload: { status: EntryStatus.Approved }
        });
        expect(response.statusCode).toBe(200);
    }

    async function setRoundStatus(roundId: string, status: RoundStatus): Promise<number> {
        const response = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}`,
            headers: supervisor.headers,
            payload: { status }
        });
        return response.statusCode;
    }

    async function vote(voter: TestUser, roundId: string, picks: string[]): Promise<number> {
        const response = await context.application.inject({
            method: "PUT",
            url: `/api/v1/rounds/${roundId}/ballots/me`,
            headers: voter.headers,
            payload: { picks }
        });
        return response.statusCode;
    }

    it("runs a ranked-choice round from draft to certified results", async () => {
        const roundId = await createRound(PollType.RankedChoice);
        const community = await context.createUser(Role.Voter);

        // submissions are blocked while round is in draft
        const draftSubmission = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: community.headers,
            payload: { title: "Draft pitch" }
        });
        expect(draftSubmission.statusCode).toBe(409);

        const draftForPublic = await context.application.inject({ method: "GET", url: `/api/v1/rounds/${roundId}` });
        expect(draftForPublic.statusCode).toBe(404);
        const draftForStaff = await context.application.inject({
            method: "GET",
            url: `/api/v1/rounds/${roundId}`,
            headers: supervisor.headers
        });
        expect(draftForStaff.statusCode).toBe(200);

        expect(await setRoundStatus(roundId, RoundStatus.Open)).toBe(200);

        const pendingId = await addEntry(roundId, community, "Community pitch");

        // author can edit pending pitch while open, and non-owners are blocked
        const authorEdit = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${pendingId}`,
            headers: community.headers,
            payload: { title: "Community pitch v2", description: "Updated preview details" }
        });
        expect(authorEdit.statusCode).toBe(200);
        expect(json<Envelope<{ title: string }>>(authorEdit).data.title).toBe("Community pitch v2");

        const aAuthor = await context.createUser(Role.Voter);
        const nonOwnerEdit = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${pendingId}`,
            headers: aAuthor.headers,
            payload: { title: "Hijack" }
        });
        expect(nonOwnerEdit.statusCode).toBe(403);

        const bAuthor = await context.createUser(Role.Voter);
        const cAuthor = await context.createUser(Role.Voter);
        const dAuthor = await context.createUser(Role.Voter);
        const eAuthor = await context.createUser(Role.Voter);
        const a = await addEntry(roundId, aAuthor, "A");
        const b = await addEntry(roundId, bAuthor, "B");
        const c = await addEntry(roundId, cAuthor, "C");
        const d = await addEntry(roundId, dAuthor, "D");
        const e = await addEntry(roundId, eAuthor, "E");

        // staff cannot approve entries while ranked-choice submissions are still open
        const prematureReview = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${a}/status`,
            headers: supervisor.headers,
            payload: { status: EntryStatus.Approved }
        });
        expect(prematureReview.statusCode).toBe(409);

        // cannot skip under review directly from open to voting
        expect(await setRoundStatus(roundId, RoundStatus.Voting)).toBe(409);

        expect(await setRoundStatus(roundId, RoundStatus.UnderReview)).toBe(200);

        // author edits lock once round enters under review and round is hidden from public until voting
        const lockedAuthorEdit = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${pendingId}`,
            headers: community.headers,
            payload: { title: "Too late" }
        });
        expect(lockedAuthorEdit.statusCode).toBe(409);
        expect((await context.application.inject({ method: "GET", url: `/api/v1/rounds/${roundId}` })).statusCode).toBe(404);

        await approveEntry(roundId, supervisor, a);
        await approveEntry(roundId, supervisor, b);
        await approveEntry(roundId, supervisor, c);
        await approveEntry(roundId, supervisor, d);
        await approveEntry(roundId, supervisor, e);

        const voter = await context.createUser(Role.Voter);

        // voting is blocked while round is in under review stage
        expect(await vote(voter, roundId, [a, b, c])).toBe(409);

        expect(await setRoundStatus(roundId, RoundStatus.Voting)).toBe(200);

        const publicList = await context.application.inject({
            method: "GET",
            url: `/api/v1/rounds/${roundId}/entries?status=pending_review`
        });
        expect(json<{ data: { id: string }[] }>(publicList).data.map((entry) => entry.id)).not.toContain(pendingId);
        const hidden = await context.application.inject({ method: "GET", url: `/api/v1/rounds/${roundId}/entries/${pendingId}` });
        expect(hidden.statusCode).toBe(404);

        // submissions are blocked once round enters voting stage
        const lateSubmission = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: community.headers,
            payload: { title: "Late pitch" }
        });
        expect(lateSubmission.statusCode).toBe(409);

        expect(await vote(voter, roundId, [a, a, b])).toBe(422);
        expect(await vote(voter, roundId, [a, b, pendingId])).toBe(422);
        expect(await vote(voter, roundId, [a, b])).toBe(422);
        expect(await vote(voter, roundId, [a, b, c])).toBe(200);
        expect(await vote(voter, roundId, [b, a, c])).toBe(200);

        const second = await context.createUser(Role.Voter);
        expect(await vote(second, roundId, [b, c, a])).toBe(200);

        const blacklisted = await context.createUser(Role.Voter, { isBlacklisted: true, blacklistReason: "alt account" });
        expect(await vote(blacklisted, roundId, [c, a, b])).toBe(403);
        expect(context.notifier.notifications.some((notification) => notification.type === NotificationType.BallotBlocked)).toBe(true);

        const mine = await context.application.inject({
            method: "GET",
            url: `/api/v1/rounds/${roundId}/ballots/me`,
            headers: voter.headers
        });
        expect(json<Envelope<{ picks: string[] }>>(mine).data.picks).toEqual([b, a, c]);

        const leaderboard = json<Envelope<{ totalBallots: number; isConserved: boolean; items: { entryId: string; rawScore: number }[] }>>(
            await context.application.inject({ method: "GET", url: `/api/v1/rounds/${roundId}/leaderboard` })
        ).data;
        expect(leaderboard.totalBallots).toBe(2);
        expect(leaderboard.isConserved).toBe(true);
        expect(leaderboard.items[0]).toMatchObject({ entryId: b, rawScore: 6 });

        // public / non-supervisor cannot access ledger
        const unauthed = await context.application.inject({ method: "GET", url: `/api/v1/rounds/${roundId}/ballots` });
        expect(unauthed.statusCode).toBe(401);

        const voterLedger = await context.application.inject({
            method: "GET",
            url: `/api/v1/rounds/${roundId}/ballots`,
            headers: voter.headers
        });
        expect(voterLedger.statusCode).toBe(403);

        const ledger = await context.application.inject({
            method: "GET",
            url: `/api/v1/rounds/${roundId}/ballots`,
            headers: supervisor.headers
        });
        expect(ledger.statusCode).toBe(200);
        const ledgerData = json<{ data: { discordId: string; discordUsername: string; picks: string[] }[] }>(ledger).data;
        expect(ledgerData).toHaveLength(2);
        expect(
            ledgerData.some((row) => row.discordId === voter.record.discordId && row.discordUsername === voter.record.discordUsername)
        ).toBe(true);

        // updates dynamically if user changes discord username
        await context.database.update(users).set({ discordUsername: "renamed_voter" }).where(eq(users.id, voter.record.id));
        const updatedLedger = await context.application.inject({
            method: "GET",
            url: `/api/v1/rounds/${roundId}/ballots`,
            headers: supervisor.headers
        });
        const updatedData = json<{ data: { discordId: string; discordUsername: string }[] }>(updatedLedger).data;
        expect(updatedData.some((row) => row.discordId === voter.record.discordId && row.discordUsername === "renamed_voter")).toBe(true);

        // cannot backtrack state from voting to open
        expect(await setRoundStatus(roundId, RoundStatus.Open)).toBe(409);

        const finalized = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/finalize`,
            headers: supervisor.headers
        });
        expect(finalized.statusCode).toBe(200);
        const result = json<Envelope<{ leaderboard: { entryId: string }[]; separations: unknown[] }>>(finalized).data;
        expect(result.leaderboard[0]?.entryId).toBe(b);
        expect(result.separations.length).toBeGreaterThan(0);

        const results = await context.application.inject({ method: "GET", url: `/api/v1/rounds/${roundId}/results` });
        expect(results.statusCode).toBe(200);
        expect(await vote(second, roundId, [a, b, c])).toBe(409);
        expect(await setRoundStatus(roundId, RoundStatus.Open)).toBe(409);
        expect(await setRoundStatus(roundId, RoundStatus.Voting)).toBe(409);
        const deletion = await context.application.inject({
            method: "DELETE",
            url: `/api/v1/rounds/${roundId}`,
            headers: supervisor.headers
        });
        expect(deletion.statusCode).toBe(409);

        // admin can edit finalized round
        const adminUpdate = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}`,
            headers: admin.headers,
            payload: { title: "Updated Finalized Title" }
        });
        expect(adminUpdate.statusCode).toBe(200);

        // admin can delete finalized round
        const adminDeletion = await context.application.inject({
            method: "DELETE",
            url: `/api/v1/rounds/${roundId}`,
            headers: admin.headers
        });
        expect(adminDeletion.statusCode).toBe(204);
    });

    it("excludes blacklisted voters from live standings", async () => {
        const roundId = await createRound(PollType.Binary, [{ title: "Yes" }, { title: "No" }]);
        const roundEntries = await context.database
            .select()
            .from(entries)
            .where(eq(entries.roundId, roundId))
            .orderBy(entries.createdAt, entries.id);
        const yes = roundEntries[0]!.id;
        const no = roundEntries[1]!.id;
        expect(await setRoundStatus(roundId, RoundStatus.Voting)).toBe(200);
        const honest = await context.createUser(Role.Voter);
        const brigader = await context.createUser(Role.Voter);
        expect(await vote(honest, roundId, [yes])).toBe(200);
        expect(await vote(brigader, roundId, [no])).toBe(200);
        expect(await vote(brigader, roundId, [no, yes])).toBe(422);

        await context.application.inject({
            method: "PUT",
            url: `/api/v1/users/${brigader.record.id}/blacklist`,
            headers: supervisor.headers,
            payload: { reason: "brigading" }
        });
        const leaderboard = json<Envelope<{ totalBallots: number; items: { entryId: string; voteSharePercentage: number }[] }>>(
            await context.application.inject({ method: "GET", url: `/api/v1/rounds/${roundId}/leaderboard` })
        ).data;
        expect(leaderboard.totalBallots).toBe(1);
        expect(leaderboard.items[0]).toMatchObject({ entryId: yes, voteSharePercentage: 100 });

        const binaryLedger = await context.application.inject({
            method: "GET",
            url: `/api/v1/rounds/${roundId}/ballots`,
            headers: supervisor.headers
        });
        expect(binaryLedger.statusCode).toBe(200);
        const binaryData = json<{ data: { discordId: string; picks: string[] }[] }>(binaryLedger).data;
        expect(binaryData).toHaveLength(1);
        expect(binaryData[0]?.discordId).toBe(honest.record.discordId);
        expect(binaryData[0]?.picks).toEqual([yes]);
    });

    it("does not quarantine a popular binary option", async () => {
        const roundId = await createRound(PollType.Binary, [{ title: "Popular" }, { title: "Other" }]);
        const roundEntries = await context.database
            .select()
            .from(entries)
            .where(eq(entries.roundId, roundId))
            .orderBy(entries.createdAt, entries.id);
        const popular = roundEntries[0]!.id;
        expect(await setRoundStatus(roundId, RoundStatus.Voting)).toBe(200);
        for (let index = 0; index < 12; index++) {
            const voter = await context.createUser(Role.Voter);
            expect(await vote(voter, roundId, [popular])).toBe(200);
        }
        const telemetry = await context.services.raidMonitor.analyze(roundId, popular);
        expect(telemetry?.severity).not.toBe(RaidSeverity.CriticalRaid);
        const [entry] = await context.database.select().from(entries).where(eq(entries.id, popular));
        expect(entry?.isQuarantined).toBe(false);
    });

    it("blocks public users from proposing entries in binary rounds", async () => {
        const roundId = await createRound(PollType.Binary);
        const voter = await context.createUser(Role.Voter);
        const response = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: voter.headers,
            payload: { title: "Public idea" }
        });
        expect(response.statusCode).toBe(403);
    });

    it("requires exactly two choices when creating a binary round and allows updating them", async () => {
        // missing binaryEntries
        const invalidCreation = await context.application.inject({
            method: "POST",
            url: "/api/v1/rounds",
            headers: supervisor.headers,
            payload: { title: "Binary Missing Options", pollType: PollType.Binary }
        });
        expect(invalidCreation.statusCode).toBe(400);

        // supervisor creates binary round with Option A and Option B
        const validCreation = await context.application.inject({
            method: "POST",
            url: "/api/v1/rounds",
            headers: supervisor.headers,
            payload: {
                title: "Binary Choice Round",
                pollType: PollType.Binary,
                binaryEntries: [
                    { title: "Original Option A", description: "First choice" },
                    { title: "Original Option B", description: "Second choice" }
                ]
            }
        });
        expect(validCreation.statusCode).toBe(201);
        const roundId = json<Envelope<{ id: string }>>(validCreation).data.id;

        // verify the 2 entries exist and are approved
        const initialEntries = await context.database.select().from(entries).where(eq(entries.roundId, roundId));
        expect(initialEntries).toHaveLength(2);
        const optA = initialEntries.find((e) => e.title === "Original Option A");
        const optB = initialEntries.find((e) => e.title === "Original Option B");
        expect(optA).toBeDefined();
        expect(optB).toBeDefined();
        expect(optA?.status).toBe(EntryStatus.Approved);
        expect(optB?.status).toBe(EntryStatus.Approved);

        // supervisor updates binary entries while in Draft
        const draftUpdate = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}`,
            headers: supervisor.headers,
            payload: {
                binaryEntries: [
                    { id: optA?.id, title: "Updated Option A", description: "New A description" },
                    { id: optB?.id, title: "Updated Option B", description: "New B description" }
                ]
            }
        });
        expect(draftUpdate.statusCode).toBe(200);

        // supervisor transitions directly Draft -> Voting
        const votingTransition = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}`,
            headers: supervisor.headers,
            payload: { status: RoundStatus.Voting }
        });
        expect(votingTransition.statusCode).toBe(200);

        // supervisor cannot edit binary entries once voting begins; admin can override with vote reset
        const supVotingUpdate = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}`,
            headers: supervisor.headers,
            payload: {
                binaryEntries: [
                    { id: optA?.id, title: "Live Option A" },
                    { id: optB?.id, title: "Live Option B" }
                ]
            }
        });
        expect(supVotingUpdate.statusCode).toBe(403);

        const adminVotingUpdate = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}`,
            headers: admin.headers,
            payload: {
                binaryEntries: [
                    { id: optA?.id, title: "Live Option A" },
                    { id: optB?.id, title: "Live Option B" }
                ]
            }
        });
        expect(adminVotingUpdate.statusCode).toBe(200);

        // cannot delete single entry from binary round
        const entryDeletion = await context.application.inject({
            method: "DELETE",
            url: `/api/v1/rounds/${roundId}/entries/${initialEntries[0]!.id}`,
            headers: admin.headers
        });
        expect(entryDeletion.statusCode).toBe(409);
    });

    it("guards entry moderation and deletion", async () => {
        const roundId = await createRound(PollType.RankedChoice);
        await setRoundStatus(roundId, RoundStatus.Open);
        const voter = await context.createUser(Role.Voter);
        const entryId = await addEntry(roundId, voter, "Needs review");

        const forbidden = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${entryId}/status`,
            headers: voter.headers,
            payload: { status: EntryStatus.Approved }
        });
        expect(forbidden.statusCode).toBe(403);

        const bAuthor = await context.createUser(Role.Voter);
        const cAuthor = await context.createUser(Role.Voter);
        const dAuthor = await context.createUser(Role.Voter);
        const eAuthor = await context.createUser(Role.Voter);
        const b = await addEntry(roundId, bAuthor, "B");
        const c = await addEntry(roundId, cAuthor, "C");
        const d = await addEntry(roundId, dAuthor, "D");
        const e = await addEntry(roundId, eAuthor, "E");
        expect(await setRoundStatus(roundId, RoundStatus.UnderReview)).toBe(200);
        const approved = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${entryId}/status`,
            headers: supervisor.headers,
            payload: { status: EntryStatus.Approved }
        });
        expect(json<Envelope<{ status: string }>>(approved).data.status).toBe(EntryStatus.Approved);
        await approveEntry(roundId, supervisor, b);
        await approveEntry(roundId, supervisor, c);
        await approveEntry(roundId, supervisor, d);
        await approveEntry(roundId, supervisor, e);
        expect(await setRoundStatus(roundId, RoundStatus.Voting)).toBe(200);
        expect(await vote(voter, roundId, [entryId, b, c])).toBe(200);

        const deletion = await context.application.inject({
            method: "DELETE",
            url: `/api/v1/rounds/${roundId}/entries/${entryId}`,
            headers: admin.headers
        });
        expect(deletion.statusCode).toBe(409);
        expect(json(deletion).code).toBe("ENTRY_HAS_BALLOTS");

        const secondAttempt = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: voter.headers,
            payload: { title: "Second entry" }
        });
        expect(secondAttempt.statusCode).toBe(409);

        const otherVoter = await context.createUser(Role.Voter);
        const media = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: otherVoter.headers,
            payload: { title: "Sneaky", mediaKey: `media/${admin.record.id}/00000000-0000-4000-8000-000000000000.png` }
        });
        expect(media.statusCode).toBe(422);
    });

    it("blocks blacklisted users from proposing entries", async () => {
        const roundId = await createRound(PollType.RankedChoice);
        await setRoundStatus(roundId, RoundStatus.Open);
        const banned = await context.createUser(Role.Voter);
        await context.database.update(users).set({ isBlacklisted: true }).where(eq(users.id, banned.record.id));
        const response = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: banned.headers,
            payload: { title: "Nope" }
        });
        expect(response.statusCode).toBe(403);
    });

    it("enforces a maximum of 5 approved entries per round", async () => {
        const roundId = await createRound(PollType.RankedChoice);
        await setRoundStatus(roundId, RoundStatus.Open);
        const entryIds: string[] = [];
        for (let i = 0; i < 6; i++) {
            const author = await context.createUser(Role.Voter);
            entryIds.push(await addEntry(roundId, author, `Option ${i + 1}`));
        }
        expect(await setRoundStatus(roundId, RoundStatus.UnderReview)).toBe(200);

        // approve first 5 entries
        for (let i = 0; i < 5; i++) {
            await approveEntry(roundId, supervisor, entryIds[i]!);
        }

        // 6th approval should fail with 409
        const sixthApproval = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${entryIds[5]}/status`,
            headers: supervisor.headers,
            payload: { status: EntryStatus.Approved }
        });
        expect(sixthApproval.statusCode).toBe(409);
        expect(json(sixthApproval).detail).toContain("maximum of 5 approved entries");
    });

    it("scans uploaded entry media for AI metadata and notifies supervisors", async () => {
        const roundId = await createRound(PollType.RankedChoice);
        await setRoundStatus(roundId, RoundStatus.Open);
        const author = await context.createUser(Role.Voter);

        // create synthetic PNG with Stable Diffusion parameters in tEXt chunk
        const prompt = "Cyberpunk staircase\nSteps: 20, Sampler: Euler a, CFG scale: 7";
        const textPayload = Buffer.concat([Buffer.from("parameters", "latin1"), Buffer.from([0x00]), Buffer.from(prompt, "utf-8")]);
        const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const ihdr = Buffer.concat([
            Buffer.from([0x00, 0x00, 0x00, 0x0d]),
            Buffer.from("IHDR", "ascii"),
            Buffer.alloc(13),
            Buffer.alloc(4)
        ]);
        const customLen = Buffer.alloc(4);
        customLen.writeUInt32BE(textPayload.length, 0);
        const customChunk = Buffer.concat([customLen, Buffer.from("tEXt", "ascii"), textPayload, Buffer.alloc(4)]);
        const iend = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x00]), Buffer.from("IEND", "ascii"), Buffer.alloc(4)]);
        const pngBuf = Buffer.concat([signature, ihdr, customChunk, iend]);

        const mediaKey = `media/${author.record.id}/11111111-2222-3333-4444-555555555555.png`;
        context.storage.store(StorageBucket.Media, mediaKey, pngBuf.length, "image/png", pngBuf);

        const response = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: author.headers,
            payload: { title: "AI Generated Entry", mediaKey }
        });
        expect(response.statusCode).toBe(201);
        const createdEntry = json<Envelope<{ id: string; aiFlags: string[] }>>(response).data;
        expect(createdEntry.aiFlags.length).toBeGreaterThan(0);
        expect(createdEntry.aiFlags).toContain("PNG parameters chunk (Stable Diffusion / WebUI)");

        // verify notification was emitted
        const aiNotif = context.notifier.notifications.find(
            (n) => n.type === NotificationType.MediaFlaggedAi && n.targetId === createdEntry.id
        );
        expect(aiNotif).toBeDefined();
        if (aiNotif && aiNotif.type === NotificationType.MediaFlaggedAi) {
            expect(aiNotif.mediaKind).toBe("entry");
            expect(aiNotif.flags).toContain("PNG parameters chunk (Stable Diffusion / WebUI)");
        }
    });

    it("enforces single entry limit for non-admin users and allows multiple entries for admins", async () => {
        const roundId = await createRound(PollType.RankedChoice);
        await setRoundStatus(roundId, RoundStatus.Open);
        const voter = await context.createUser(Role.Voter);

        const first = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: voter.headers,
            payload: { title: "Voter Entry 1" }
        });
        expect(first.statusCode).toBe(201);

        const second = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: voter.headers,
            payload: { title: "Voter Entry 2" }
        });
        expect(second.statusCode).toBe(409);

        const supFirst = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: supervisor.headers,
            payload: { title: "Supervisor Entry 1" }
        });
        expect(supFirst.statusCode).toBe(201);

        const supSecond = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: supervisor.headers,
            payload: { title: "Supervisor Entry 2" }
        });
        expect(supSecond.statusCode).toBe(409);

        const adminFirst = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: admin.headers,
            payload: { title: "Admin Entry 1" }
        });
        expect(adminFirst.statusCode).toBe(201);

        const adminSecond = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: admin.headers,
            payload: { title: "Admin Entry 2" }
        });
        expect(adminSecond.statusCode).toBe(201);
    });

    it("serializes concurrent non-admin submissions and lets rejected authors resubmit when reopened", async () => {
        const roundId = await createRound(PollType.RankedChoice);
        await setRoundStatus(roundId, RoundStatus.Open);
        const racer = await context.createUser(Role.Voter);

        const [resA, resB] = await Promise.all([
            context.application.inject({
                method: "POST",
                url: `/api/v1/rounds/${roundId}/entries`,
                headers: racer.headers,
                payload: { title: "Race Entry A" }
            }),
            context.application.inject({
                method: "POST",
                url: `/api/v1/rounds/${roundId}/entries`,
                headers: racer.headers,
                payload: { title: "Race Entry B" }
            })
        ]);
        expect([resA.statusCode, resB.statusCode].sort()).toEqual([201, 409]);

        const createdId = (resA.statusCode === 201 ? json<Envelope<{ id: string }>>(resA) : json<Envelope<{ id: string }>>(resB)).data.id;
        expect(await setRoundStatus(roundId, RoundStatus.UnderReview)).toBe(200);

        const reject = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${createdId}/status`,
            headers: supervisor.headers,
            payload: { status: EntryStatus.Rejected }
        });
        expect(reject.statusCode).toBe(200);

        // admin reopens submissions so the rejected voter can pitch once more
        const reopen = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}`,
            headers: admin.headers,
            payload: { status: RoundStatus.Open }
        });
        expect(reopen.statusCode).toBe(200);

        const retry = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: racer.headers,
            payload: { title: "Retry Entry" }
        });
        expect(retry.statusCode).toBe(201);

        // admin can still seed all 5 ballot slots for quick dev round testing
        for (let i = 1; i <= 5; i++) {
            const extraId = await addEntry(roundId, admin, `Admin Seed ${i}`);
            await context.database.update(entries).set({ status: EntryStatus.Approved }).where(eq(entries.id, extraId));
        }
        expect(await setRoundStatus(roundId, RoundStatus.UnderReview)).toBe(200);
        expect(await setRoundStatus(roundId, RoundStatus.Voting)).toBe(200);
    });

    it("includes author username and Discord avatar URL across entry create, list, update, and status endpoints", async () => {
        const roundId = await createRound(PollType.RankedChoice);
        await setRoundStatus(roundId, RoundStatus.Open);
        const author = await context.createUser(Role.Voter, {
            discordUsername: "pixel_artist",
            discordAvatar: "0123456789abcdef0123456789abcdef"
        });
        const expectedAvatar = `https://cdn.discordapp.com/avatars/${author.record.discordId}/0123456789abcdef0123456789abcdef.png`;

        const created = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: author.headers,
            payload: { title: "Avatar Check" }
        });
        expect(created.statusCode).toBe(201);
        const createdData = json<Envelope<{ id: string; author: { username: string; avatarUrl: string | null } | null }>>(created).data;
        expect(createdData.author).toMatchObject({ username: "pixel_artist", avatarUrl: expectedAvatar });

        const listed = await context.application.inject({
            method: "GET",
            url: `/api/v1/rounds/${roundId}/entries?status=pending_review`,
            headers: supervisor.headers
        });
        expect(listed.statusCode).toBe(200);
        const listedItem = json<{ data: { id: string; author: { username: string; avatarUrl: string | null } | null }[] }>(
            listed
        ).data.find((item) => item.id === createdData.id);
        expect(listedItem?.author).toMatchObject({ username: "pixel_artist", avatarUrl: expectedAvatar });

        const updated = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${createdData.id}`,
            headers: admin.headers,
            payload: { title: "Avatar Check Edited" }
        });
        expect(updated.statusCode).toBe(200);
        expect(json<Envelope<{ author: { username: string; avatarUrl: string | null } | null }>>(updated).data.author).toMatchObject({
            username: "pixel_artist",
            avatarUrl: expectedAvatar
        });

        expect(await setRoundStatus(roundId, RoundStatus.UnderReview)).toBe(200);
        const approved = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${createdData.id}/status`,
            headers: supervisor.headers,
            payload: { status: EntryStatus.Approved }
        });
        expect(approved.statusCode).toBe(200);
        expect(json<Envelope<{ author: { username: string; avatarUrl: string | null } | null }>>(approved).data.author).toMatchObject({
            username: "pixel_artist",
            avatarUrl: expectedAvatar
        });
    });

    it("includes entry previews for voting and finalized rounds only, ordered by certified rank when finalized", async () => {
        const rankedId = await createRound(PollType.RankedChoice);
        expect(await setRoundStatus(rankedId, RoundStatus.Open)).toBe(200);
        const authors = await Promise.all(Array.from({ length: 5 }, () => context.createUser(Role.Voter)));
        const rankedEntries = await Promise.all(authors.map((user, index) => addEntry(rankedId, user, `Pitch ${index + 1}`)));
        expect(await setRoundStatus(rankedId, RoundStatus.UnderReview)).toBe(200);
        await Promise.all(rankedEntries.map((entryId) => approveEntry(rankedId, supervisor, entryId)));

        const binaryId = await createRound(PollType.Binary, [{ title: "Choice Alpha" }, { title: "Choice Beta" }]);
        const binaryRows = await context.database.select().from(entries).where(eq(entries.roundId, binaryId));
        const choiceAlpha = binaryRows.find((row) => row.title === "Choice Alpha")!.id;
        const choiceBeta = binaryRows.find((row) => row.title === "Choice Beta")!.id;

        // open ranked and draft binary should omit preview entries
        const preVotingList = await context.application.inject({
            method: "GET",
            url: "/api/v1/rounds?perPage=50",
            headers: supervisor.headers
        });
        expect(preVotingList.statusCode).toBe(200);
        const preItems = json<{ data: { id: string; previewEntries?: unknown[] }[] }>(preVotingList).data;
        expect(preItems.find((r) => r.id === rankedId)?.previewEntries).toEqual([]);
        expect(preItems.find((r) => r.id === binaryId)?.previewEntries).toEqual([]);

        expect(await setRoundStatus(rankedId, RoundStatus.Voting)).toBe(200);
        expect(await setRoundStatus(binaryId, RoundStatus.Voting)).toBe(200);

        const duringVotingList = await context.application.inject({ method: "GET", url: "/api/v1/rounds?perPage=50" });
        expect(duringVotingList.statusCode).toBe(200);
        const votingItems = json<{
            data: { id: string; previewEntries?: { id: string; rank: number | null; voteSharePercentage: number | null }[] }[];
        }>(duringVotingList).data;
        const rankedVoting = votingItems.find((r) => r.id === rankedId)?.previewEntries ?? [];
        const binaryVoting = votingItems.find((r) => r.id === binaryId)?.previewEntries ?? [];
        expect(rankedVoting).toHaveLength(5);
        expect(rankedVoting.every((item) => item.rank === null && item.voteSharePercentage === null)).toBe(true);
        expect(binaryVoting).toHaveLength(2);

        const voter = await context.createUser(Role.Voter);
        expect(await vote(voter, rankedId, [rankedEntries[2]!, rankedEntries[0]!, rankedEntries[1]!])).toBe(200);
        expect(await vote(voter, binaryId, [choiceBeta])).toBe(200);

        expect(
            (await context.application.inject({ method: "POST", url: `/api/v1/rounds/${rankedId}/finalize`, headers: supervisor.headers }))
                .statusCode
        ).toBe(200);
        expect(
            (await context.application.inject({ method: "POST", url: `/api/v1/rounds/${binaryId}/finalize`, headers: supervisor.headers }))
                .statusCode
        ).toBe(200);

        const finalizedList = await context.application.inject({ method: "GET", url: "/api/v1/rounds?status=finalized&perPage=50" });
        expect(finalizedList.statusCode).toBe(200);
        const finalizedItems = json<{
            data: {
                id: string;
                previewBallotCount?: number | null;
                previewEntries?: { id: string; rank: number | null; voteSharePercentage: number | null }[];
            }[];
        }>(finalizedList).data;
        const rankedFinal = finalizedItems.find((r) => r.id === rankedId);
        expect(rankedFinal?.previewBallotCount).toBe(1);
        expect(rankedFinal?.previewEntries).toHaveLength(5);
        expect(rankedFinal?.previewEntries?.[0]?.id).toBe(rankedEntries[2]);
        expect(rankedFinal?.previewEntries?.[0]?.rank).toBe(1);
        expect((rankedFinal?.previewEntries?.[0]?.voteSharePercentage ?? 0) > 0).toBe(true);

        const binaryFinal = finalizedItems.find((r) => r.id === binaryId);
        expect(binaryFinal?.previewBallotCount).toBe(1);
        expect(binaryFinal?.previewEntries).toHaveLength(2);
        expect(binaryFinal?.previewEntries?.[0]?.id).toBe(choiceBeta);
        expect(binaryFinal?.previewEntries?.[0]?.rank).toBe(1);
        expect(binaryFinal?.previewEntries?.[0]?.voteSharePercentage).toBe(100);
        expect(binaryFinal?.previewEntries?.[1]?.id).toBe(choiceAlpha);
        expect(binaryFinal?.previewEntries?.[1]?.rank).toBe(2);
    });

    it("lets authors edit pending entries and swap media while Open, hides pre-voting entries from public, and auto-closes expired Open rounds into UnderReview", async () => {
        const roundId = await createRound(PollType.RankedChoice);
        expect(await setRoundStatus(roundId, RoundStatus.Open)).toBe(200);
        const author = await context.createUser(Role.Voter);
        const other = await context.createUser(Role.Voter);

        const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
        const key1 = `media/${author.record.id}/11111111-1111-4111-8111-111111111111.png`;
        const key2 = `media/${author.record.id}/22222222-2222-4222-8222-222222222222.png`;
        const foreignKey = `media/${other.record.id}/33333333-3333-4333-8333-333333333333.png`;
        context.storage.store(StorageBucket.Media, key1, pngHeader.length, "image/png", pngHeader);
        context.storage.store(StorageBucket.Media, key2, pngHeader.length, "image/png", pngHeader);
        context.storage.store(StorageBucket.Media, foreignKey, pngHeader.length, "image/png", pngHeader);

        const createRes = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: author.headers,
            payload: { title: "Initial Idea", description: "Draft notes", mediaKey: key1 }
        });
        expect(createRes.statusCode).toBe(201);
        const entryId = json<Envelope<{ id: string }>>(createRes).data.id;

        // another user's media upload cannot be attached by the author
        const stolenMedia = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${entryId}`,
            headers: author.headers,
            payload: { mediaKey: foreignKey }
        });
        expect(stolenMedia.statusCode).toBe(422);

        // author replaces media and description cleanly while open
        const replaced = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${entryId}`,
            headers: author.headers,
            payload: { title: "Polished Idea", description: "Updated markdown details", mediaKey: key2 }
        });
        expect(replaced.statusCode).toBe(200);
        expect(json<Envelope<{ title: string; mediaUrl: string | null }>>(replaced).data.mediaUrl).toContain(key2);

        // author clears media to null
        const cleared = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${entryId}`,
            headers: author.headers,
            payload: { mediaKey: null }
        });
        expect(cleared.statusCode).toBe(200);
        expect(json<Envelope<{ mediaUrl: string | null }>>(cleared).data.mediaUrl).toBeNull();

        // even if an entry is marked approved in DB while Open, public list and round detail expose zero entries
        await context.database.update(entries).set({ status: EntryStatus.Approved }).where(eq(entries.id, entryId));
        const openPublicEntries = await context.application.inject({ method: "GET", url: `/api/v1/rounds/${roundId}/entries` });
        expect(openPublicEntries.statusCode).toBe(200);
        expect(json<{ data: unknown[] }>(openPublicEntries).data).toHaveLength(0);
        const openPublicDetail = await context.application.inject({ method: "GET", url: `/api/v1/rounds/${roundId}` });
        expect(json<Envelope<{ eligibleEntryCount: number }>>(openPublicDetail).data.eligibleEntryCount).toBe(0);

        // expire open round schedule and run scheduler transition -> UnderReview
        await context.database
            .update(votingRounds)
            .set({ opensAt: new Date(Date.now() - 7200_000), closesAt: new Date(Date.now() - 1000) })
            .where(eq(votingRounds.id, roundId));
        const closedResult = await context.services.roundsService.closeExpiredSubmissions();
        expect(closedResult.roundIds).toContain(roundId);

        const [afterClose] = await context.database.select().from(votingRounds).where(eq(votingRounds.id, roundId));
        expect(afterClose?.status).toBe(RoundStatus.UnderReview);
        expect(afterClose?.closesAt).toBeNull();
        expect(afterClose?.opensAt).toBeNull();

        // author cannot edit once auto-transitioned to UnderReview, and public cannot inspect UnderReview round
        await context.database.update(entries).set({ status: EntryStatus.PendingReview }).where(eq(entries.id, entryId));
        const lockedRes = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${entryId}`,
            headers: author.headers,
            payload: { title: "Late Edit" }
        });
        expect(lockedRes.statusCode).toBe(409);
        expect((await context.application.inject({ method: "GET", url: `/api/v1/rounds/${roundId}` })).statusCode).toBe(404);
    });

    it("stores, updates, and clears an optional round description", async () => {
        const overLimit = "x".repeat(1001);
        const invalidCreate = await context.application.inject({
            method: "POST",
            url: "/api/v1/rounds",
            headers: supervisor.headers,
            payload: { title: "Bad desc", pollType: PollType.RankedChoice, description: overLimit }
        });
        expect(invalidCreate.statusCode).toBe(400);

        const formattedDescription =
            "**Prompt:** Pitch *opening* frames ~~legacy~~ `v1` with [guide](https://projectstairway.net/guidelines).\n\n- Beat 1\n  - Sub-beat\n- Beat 2\n\n1. First\n2. Second\n\n> Keep lighting moody.";
        const created = await context.application.inject({
            method: "POST",
            url: "/api/v1/rounds",
            headers: supervisor.headers,
            payload: {
                title: "Described round",
                pollType: PollType.RankedChoice,
                description: formattedDescription
            }
        });
        expect(created.statusCode).toBe(201);
        const createdRound = json<Envelope<{ id: string; description: string | null }>>(created).data;
        expect(createdRound.description).toBe(formattedDescription);

        const beforeCount = context.notifier.notifications.length;
        const updated = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${createdRound.id}`,
            headers: supervisor.headers,
            payload: { description: "  Updated description  " }
        });
        expect(updated.statusCode).toBe(200);
        expect(json<Envelope<{ description: string | null }>>(updated).data.description).toBe("Updated description");
        expect(
            context.notifier.notifications.slice(beforeCount).some((notification) => notification.type === NotificationType.RoundUpdated)
        ).toBe(true);

        const cleared = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${createdRound.id}`,
            headers: supervisor.headers,
            payload: { description: "   " }
        });
        expect(cleared.statusCode).toBe(200);
        expect(json<Envelope<{ description: string | null }>>(cleared).data.description).toBeNull();

        const detail = await context.application.inject({
            method: "GET",
            url: `/api/v1/rounds/${createdRound.id}`,
            headers: supervisor.headers
        });
        expect(detail.statusCode).toBe(200);
        expect(json<Envelope<{ description: string | null }>>(detail).data.description).toBeNull();
    });

    it("enforces configurable ranked finalist limits and dynamic scoring", async () => {
        const invalidMin = await context.application.inject({
            method: "POST",
            url: "/api/v1/rounds",
            headers: supervisor.headers,
            payload: { title: "Too small", pollType: PollType.RankedChoice, minFinalists: 2, maxFinalists: 4 }
        });
        expect(invalidMin.statusCode).toBe(400);

        const inverted = await context.application.inject({
            method: "POST",
            url: "/api/v1/rounds",
            headers: supervisor.headers,
            payload: { title: "Inverted", pollType: PollType.RankedChoice, minFinalists: 6, maxFinalists: 4 }
        });
        expect(inverted.statusCode).toBe(400);

        const created = await context.application.inject({
            method: "POST",
            url: "/api/v1/rounds",
            headers: supervisor.headers,
            payload: { title: "Custom Finalists", pollType: PollType.RankedChoice, minFinalists: 3, maxFinalists: 4 }
        });
        expect(created.statusCode).toBe(201);
        const createdData = json<Envelope<{ id: string; minFinalists: number; maxFinalists: number }>>(created).data;
        expect(createdData.minFinalists).toBe(3);
        expect(createdData.maxFinalists).toBe(4);
        const roundId = createdData.id;

        expect(await setRoundStatus(roundId, RoundStatus.Open)).toBe(200);
        const entryIds: string[] = [];
        for (let i = 1; i <= 5; i++) {
            const author = await context.createUser(Role.Voter);
            entryIds.push(await addEntry(roundId, author, `Finalist Candidate ${i}`));
        }
        expect(await setRoundStatus(roundId, RoundStatus.UnderReview)).toBe(200);

        for (const id of entryIds.slice(0, 2)) {
            await approveEntry(roundId, supervisor, id);
        }
        // below minFinalists (3) cannot open voting
        expect(await setRoundStatus(roundId, RoundStatus.Voting)).toBe(409);

        await approveEntry(roundId, supervisor, entryIds[2]!);
        await approveEntry(roundId, supervisor, entryIds[3]!);

        // 5th approval exceeds maxFinalists (4)
        const fifthApprove = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${entryIds[4]!}/status`,
            headers: supervisor.headers,
            payload: { status: EntryStatus.Approved }
        });
        expect(fifthApprove.statusCode).toBe(409);

        // voting starts cleanly with 4 finalists inside [3, 4]
        expect(await setRoundStatus(roundId, RoundStatus.Voting)).toBe(200);

        const v1 = await context.createUser(Role.Voter);
        const v2 = await context.createUser(Role.Voter);
        expect(await vote(v1, roundId, [entryIds[0]!, entryIds[1]!, entryIds[2]!])).toBe(200);
        expect(await vote(v2, roundId, [entryIds[0]!, entryIds[3]!, entryIds[1]!])).toBe(200);

        // PATCH /rounds/:id rejects Finalized status
        expect(await setRoundStatus(roundId, RoundStatus.Finalized)).toBe(400);

        const finalizeRes = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/finalize`,
            headers: supervisor.headers
        });
        expect(finalizeRes.statusCode).toBe(200);
    });

    it("locks review during voting and lets admins swap finalists or override binary options with vote reset", async () => {
        const roundId = await createRound(PollType.RankedChoice);
        await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}`,
            headers: supervisor.headers,
            payload: { minFinalists: 3, maxFinalists: 4, status: RoundStatus.Open }
        });
        const entriesList: string[] = [];
        for (let i = 1; i <= 4; i++) {
            const u = await context.createUser(Role.Voter);
            entriesList.push(await addEntry(roundId, u, `Option ${i}`));
        }
        expect(await setRoundStatus(roundId, RoundStatus.UnderReview)).toBe(200);
        for (const id of entriesList.slice(0, 3)) {
            await approveEntry(roundId, supervisor, id);
        }
        expect(await setRoundStatus(roundId, RoundStatus.Voting)).toBe(200);

        const voterUser = await context.createUser(Role.Voter);
        expect(await vote(voterUser, roundId, [entriesList[0]!, entriesList[1]!, entriesList[2]!])).toBe(200);

        // standard approve/reject status changes are locked once voting begins
        const lockedReject = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${entriesList[3]!}/status`,
            headers: admin.headers,
            payload: { status: EntryStatus.Approved }
        });
        expect(lockedReject.statusCode).toBe(409);

        // supervisor cannot swap finalists once voting begins
        const supSwap = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries/${entriesList[0]!}/swap`,
            headers: supervisor.headers,
            payload: { replacementEntryId: entriesList[3]! }
        });
        expect(supSwap.statusCode).toBe(403);

        // admin swaps finalist -> wipes ballots and emits RoundVotingRestarted
        const beforeRestart = context.notifier.notifications.length;
        const adminSwap = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${roundId}/entries/${entriesList[0]!}/swap`,
            headers: admin.headers,
            payload: { replacementEntryId: entriesList[3]! }
        });
        expect(adminSwap.statusCode).toBe(200);

        const detailAfter = await context.application.inject({ method: "GET", url: `/api/v1/rounds/${roundId}` });
        expect(json<Envelope<{ ballotCount: number }>>(detailAfter).data.ballotCount).toBe(0);
        expect(context.notifier.notifications.slice(beforeRestart).some((n) => n.type === NotificationType.RoundVotingRestarted)).toBe(
            true
        );

        // binary round override during voting: supervisor forbidden, admin resets votes
        const binRoundId = await createRound(PollType.Binary);
        expect(await setRoundStatus(binRoundId, RoundStatus.Voting)).toBe(200);
        expect(await vote(voterUser, binRoundId, [])).toBe(400);
        const binEntriesRes = await context.application.inject({ method: "GET", url: `/api/v1/rounds/${binRoundId}/entries` });
        const binEntryIds = json<{ data: { id: string }[] }>(binEntriesRes).data.map((e) => e.id);
        expect(await vote(voterUser, binRoundId, [binEntryIds[0]!])).toBe(200);

        const supBinEdit = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${binRoundId}`,
            headers: supervisor.headers,
            payload: { binaryEntries: [{ title: "Hijack A" }, { title: "Hijack B" }] }
        });
        expect(supBinEdit.statusCode).toBe(403);

        const adminBinEdit = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${binRoundId}`,
            headers: admin.headers,
            payload: { binaryEntries: [{ title: "Clean Slate A" }, { title: "Clean Slate B" }] }
        });
        expect(adminBinEdit.statusCode).toBe(200);
        const binAfter = await context.application.inject({ method: "GET", url: `/api/v1/rounds/${binRoundId}` });
        expect(json<Envelope<{ ballotCount: number }>>(binAfter).data.ballotCount).toBe(0);
    });

    it("lets authors withdraw pending entries while open, restricts supervisor deletion to drafts, and auto-opens due rounds", async () => {
        const draftToDelete = await createRound(PollType.RankedChoice);
        const supDeleteDraft = await context.application.inject({
            method: "DELETE",
            url: `/api/v1/rounds/${draftToDelete}`,
            headers: supervisor.headers
        });
        expect(supDeleteDraft.statusCode).toBe(204);

        const roundId = await createRound(PollType.RankedChoice);
        expect(await setRoundStatus(roundId, RoundStatus.Open)).toBe(200);

        // supervisors cannot delete active non-draft rounds
        const supDeleteOpen = await context.application.inject({
            method: "DELETE",
            url: `/api/v1/rounds/${roundId}`,
            headers: supervisor.headers
        });
        expect(supDeleteOpen.statusCode).toBe(403);

        const author = await context.createUser(Role.Voter);
        const other = await context.createUser(Role.Voter);
        const entryId = await addEntry(roundId, author, "Withdrawable Pitch");

        // another contributor cannot withdraw someone else's entry
        const otherWithdraw = await context.application.inject({
            method: "DELETE",
            url: `/api/v1/rounds/${roundId}/entries/${entryId}`,
            headers: other.headers
        });
        expect(otherWithdraw.statusCode).toBe(403);

        // author withdraws their pending entry cleanly while Open
        const ownWithdraw = await context.application.inject({
            method: "DELETE",
            url: `/api/v1/rounds/${roundId}/entries/${entryId}`,
            headers: author.headers
        });
        expect(ownWithdraw.statusCode).toBe(204);

        // admin can delete a non-draft round
        const adminDeleteOpen = await context.application.inject({
            method: "DELETE",
            url: `/api/v1/rounds/${roundId}`,
            headers: admin.headers
        });
        expect(adminDeleteOpen.statusCode).toBe(204);

        // scheduled draft auto-opens on opensAt
        const dueRanked = await createRound(PollType.RankedChoice);
        const dueBinary = await createRound(PollType.Binary);
        const past = new Date(Date.now() - 60_000);
        const future = new Date(Date.now() + 86_400_000);
        await context.database.update(votingRounds).set({ opensAt: past, closesAt: future }).where(eq(votingRounds.id, dueRanked));
        await context.database.update(votingRounds).set({ opensAt: past, closesAt: future }).where(eq(votingRounds.id, dueBinary));

        const opened = await context.services.roundsService.openDue();
        expect(opened.roundIds).toContain(dueRanked);
        expect(opened.roundIds).toContain(dueBinary);

        const [rankedRow] = await context.database.select().from(votingRounds).where(eq(votingRounds.id, dueRanked));
        const [binaryRow] = await context.database.select().from(votingRounds).where(eq(votingRounds.id, dueBinary));
        expect(rankedRow?.status).toBe(RoundStatus.Open);
        expect(binaryRow?.status).toBe(RoundStatus.Voting);
    });
});
