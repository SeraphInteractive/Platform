import { accountDeletionGraceDays, NotificationType, ScreenplayRole, Specialty } from "@platform/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DifficultyTier, PollType, ShotStatus } from "../src/Domain/Enums.js";
import { Role } from "../src/Domain/Roles.js";
import { ballots, claSignatures, oidcRefreshTokens, shots, studioInvites, users } from "../src/Infrastructure/Database/Schema.js";
import { createTestContext, json, type TestContext, type TestUser } from "./Support/TestApplication.js";
import { passingCaptchaToken } from "./Support/TestDoubles.js";

interface Envelope<T> {
    readonly data: T;
}

describe("account deletion", () => {
    let context: TestContext;
    let admin: TestUser;

    beforeAll(async () => {
        context = await createTestContext();
        admin = await context.createUser(Role.Admin);
    });

    afterAll(async () => {
        await context.close();
    });

    async function createVotingBinaryRound(title: string): Promise<{ roundId: string; optionAId: string; optionBId: string }> {
        const created = await context.application.inject({
            method: "POST",
            url: "/api/v1/rounds",
            headers: admin.headers,
            payload: {
                title,
                pollType: PollType.Binary,
                binaryEntries: [{ title: "Option A" }, { title: "Option B" }]
            }
        });
        expect(created.statusCode).toBe(201);
        const roundId = json<Envelope<{ id: string }>>(created).data.id;

        const opened = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}`,
            headers: admin.headers,
            payload: { status: "voting" }
        });
        expect(opened.statusCode).toBe(200);

        const entriesResponse = await context.application.inject({
            method: "GET",
            url: `/api/v1/rounds/${roundId}/entries`,
            headers: admin.headers
        });
        expect(entriesResponse.statusCode).toBe(200);
        const items = json<Envelope<{ id: string; title: string }[]>>(entriesResponse).data;
        const optionA = items.find((entry) => entry.title === "Option A");
        const optionB = items.find((entry) => entry.title === "Option B");
        if (optionA === undefined || optionB === undefined) {
            throw new Error("Expected binary choices");
        }
        return { roundId, optionAId: optionA.id, optionBId: optionB.id };
    }

    it("gates deletion behind captcha, matching username confirmation, and blacklist check", async () => {
        const voter = await context.createUser(Role.Voter);

        const badCaptcha = await context.application.inject({
            method: "POST",
            url: "/api/v1/users/me/deletion",
            headers: voter.headers,
            payload: { confirmation: voter.record.discordUsername, captchaToken: "bad-token", anonymizeCredits: false }
        });
        expect(badCaptcha.statusCode).toBe(400);

        const badConfirmation = await context.application.inject({
            method: "POST",
            url: "/api/v1/users/me/deletion",
            headers: voter.headers,
            payload: { confirmation: "wrong-name", captchaToken: passingCaptchaToken, anonymizeCredits: false }
        });
        expect(badConfirmation.statusCode).toBe(400);

        const banned = await context.createUser(Role.Voter, { isBlacklisted: true, blacklistReason: "abuse" });
        const statusResponse = await context.application.inject({
            method: "GET",
            url: "/api/v1/users/me/deletion",
            headers: banned.headers
        });
        expect(statusResponse.statusCode).toBe(200);
        expect(json<Envelope<{ canSelfDelete: boolean; blockReason: string | null }>>(statusResponse).data.canSelfDelete).toBe(false);

        const bannedDelete = await context.application.inject({
            method: "POST",
            url: "/api/v1/users/me/deletion",
            headers: banned.headers,
            payload: { confirmation: banned.record.discordUsername, captchaToken: passingCaptchaToken, anonymizeCredits: false }
        });
        expect(bannedDelete.statusCode).toBe(403);
    });

    it("removes unfinished-round ballots, releases claimed shots, revokes sessions, and allows 30-day restore", async () => {
        const contributor = await context.createUser(Role.Contributor, {
            discordUsername: "alice_anim",
            specialties: [Specialty.Animator]
        });
        await context.signCla(contributor);

        const finalizedRound = await createVotingBinaryRound("Finalized Choice");
        const activeRound = await createVotingBinaryRound("Open Binary Choice");

        expect(
            (
                await context.application.inject({
                    method: "PUT",
                    url: `/api/v1/rounds/${finalizedRound.roundId}/ballots/me`,
                    headers: contributor.headers,
                    payload: { picks: [finalizedRound.optionAId] }
                })
            ).statusCode
        ).toBe(200);
        expect(
            (
                await context.application.inject({
                    method: "POST",
                    url: `/api/v1/rounds/${finalizedRound.roundId}/finalize`,
                    headers: admin.headers
                })
            ).statusCode
        ).toBe(200);

        expect(
            (
                await context.application.inject({
                    method: "PUT",
                    url: `/api/v1/rounds/${activeRound.roundId}/ballots/me`,
                    headers: contributor.headers,
                    payload: { picks: [activeRound.optionAId] }
                })
            ).statusCode
        ).toBe(200);

        const shotCreate = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: admin.headers,
            payload: { sceneNumber: 3, shotCode: "SC03-010", title: "Walk cycle", difficultyTier: DifficultyTier.Easy }
        });
        expect(shotCreate.statusCode).toBe(201);
        const shotId = json<Envelope<{ id: string }>>(shotCreate).data.id;

        expect(
            (
                await context.application.inject({
                    method: "POST",
                    url: `/api/v1/shots/${shotId}/claim`,
                    headers: contributor.headers
                })
            ).statusCode
        ).toBe(200);

        const statusBefore = await context.application.inject({
            method: "GET",
            url: "/api/v1/users/me/deletion",
            headers: contributor.headers
        });
        expect(statusBefore.statusCode).toBe(200);
        expect(json<Envelope<{ unfinishedBallotCount: number; activeClaimCount: number }>>(statusBefore).data).toMatchObject({
            unfinishedBallotCount: 1,
            activeClaimCount: 1
        });

        context.notifier.notifications.length = 0;

        const requested = await context.application.inject({
            method: "POST",
            url: "/api/v1/users/me/deletion",
            headers: contributor.headers,
            payload: {
                confirmation: contributor.record.discordUsername,
                captchaToken: passingCaptchaToken,
                anonymizeCredits: false
            }
        });
        expect(requested.statusCode).toBe(200);
        expect(json<Envelope<{ status: string; removedBallotCount: number; releasedShotCount: number }>>(requested).data).toMatchObject({
            status: "pending",
            removedBallotCount: 1,
            releasedShotCount: 1
        });

        // active session token was revoked immediately
        expect(
            (
                await context.application.inject({
                    method: "GET",
                    url: "/api/v1/auth/me",
                    headers: contributor.headers
                })
            ).statusCode
        ).toBe(401);

        // unfinished ballot was deleted while finalized ballot remains
        const remainingActiveBallots = await context.database
            .select()
            .from(ballots)
            .where(and(eq(ballots.roundId, activeRound.roundId), eq(ballots.voterId, contributor.record.id)));
        expect(remainingActiveBallots).toHaveLength(0);

        const remainingFinalizedBallots = await context.database
            .select()
            .from(ballots)
            .where(and(eq(ballots.roundId, finalizedRound.roundId), eq(ballots.voterId, contributor.record.id)));
        expect(remainingFinalizedBallots).toHaveLength(1);

        // claimed shot was returned to available
        const [releasedShot] = await context.database.select().from(shots).where(eq(shots.id, shotId)).limit(1);
        expect(releasedShot?.status).toBe(ShotStatus.Available);
        expect(releasedShot?.claimedBy).toBeNull();
        expect(context.notifier.notifications.some((n) => n.type === NotificationType.ShotReleased && n.shot.id === shotId)).toBe(true);

        // re-signing in issues a session marked pending deletion and blocks voting until restored
        const relogin = await context.services.tokenService.issue(contributor.record.id);
        const reloginHeaders = { authorization: `Bearer ${relogin.token}` };
        const blockedVote = await context.application.inject({
            method: "PUT",
            url: `/api/v1/rounds/${activeRound.roundId}/ballots/me`,
            headers: reloginHeaders,
            payload: { picks: [activeRound.optionBId] }
        });
        expect(blockedVote.statusCode).toBe(403);

        const cancelled = await context.application.inject({
            method: "POST",
            url: "/api/v1/users/me/deletion/cancel",
            headers: reloginHeaders
        });
        expect(cancelled.statusCode).toBe(200);
        expect(json<Envelope<{ deletionRequestedAt: string | null }>>(cancelled).data.deletionRequestedAt).toBeNull();

        // after restore, voting works again
        expect(
            (
                await context.application.inject({
                    method: "PUT",
                    url: `/api/v1/rounds/${activeRound.roundId}/ballots/me`,
                    headers: reloginHeaders,
                    payload: { picks: [activeRound.optionBId] }
                })
            ).statusCode
        ).toBe(200);

        // expired recovery window rejects restore
        await context.database
            .update(users)
            .set({
                deletionRequestedAt: new Date(Date.now() - 40 * 86_400_000),
                deletionScheduledFor: new Date(Date.now() - 60_000)
            })
            .where(eq(users.id, contributor.record.id));
        const expiredCancel = await context.application.inject({
            method: "POST",
            url: "/api/v1/users/me/deletion/cancel",
            headers: reloginHeaders
        });
        expect(expiredCancel.statusCode).toBe(409);
    });

    it("anonymizes credits while preserving CLA provenance on final purge and detaches discord id for fresh re-signup", async () => {
        const artist = await context.createUser(Role.Contributor, {
            discordUsername: "carol_concept",
            verifiedEmailHash: "c".repeat(64)
        });
        const originalDiscordId = artist.record.discordId;
        expect(originalDiscordId).not.toBeNull();
        await context.signCla(artist);

        const openRound = await context.application.inject({
            method: "POST",
            url: "/api/v1/rounds",
            headers: admin.headers,
            payload: { title: "Story Pitch", pollType: PollType.RankedChoice, minFinalists: 3, maxFinalists: 5 }
        });
        expect(openRound.statusCode).toBe(201);
        const openRoundId = json<Envelope<{ id: string }>>(openRound).data.id;
        expect(
            (
                await context.application.inject({
                    method: "PATCH",
                    url: `/api/v1/rounds/${openRoundId}`,
                    headers: admin.headers,
                    payload: { status: "open" }
                })
            ).statusCode
        ).toBe(200);

        const pitch = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${openRoundId}/entries`,
            headers: artist.headers,
            payload: { title: "Foggy Bridge" }
        });
        expect(pitch.statusCode).toBe(201);
        const entryId = json<Envelope<{ id: string }>>(pitch).data.id;

        const pitch2 = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${openRoundId}/entries`,
            headers: admin.headers,
            payload: { title: "Entry Two" }
        });
        const pitch3 = await context.application.inject({
            method: "POST",
            url: `/api/v1/rounds/${openRoundId}/entries`,
            headers: admin.headers,
            payload: { title: "Entry Three" }
        });
        expect(pitch2.statusCode).toBe(201);
        expect(pitch3.statusCode).toBe(201);
        const entry2Id = json<Envelope<{ id: string }>>(pitch2).data.id;
        const entry3Id = json<Envelope<{ id: string }>>(pitch3).data.id;

        expect(
            (
                await context.application.inject({
                    method: "PATCH",
                    url: `/api/v1/rounds/${openRoundId}`,
                    headers: admin.headers,
                    payload: { status: "under_review" }
                })
            ).statusCode
        ).toBe(200);

        for (const id of [entryId, entry2Id, entry3Id]) {
            expect(
                (
                    await context.application.inject({
                        method: "PATCH",
                        url: `/api/v1/rounds/${openRoundId}/entries/${id}/status`,
                        headers: admin.headers,
                        payload: { status: "approved" }
                    })
                ).statusCode
            ).toBe(200);
        }

        await context.database.insert(studioInvites).values({
            id: "inv-del-01",
            target: artist.record.discordId ?? "",
            targetUserId: artist.record.id,
            discordId: artist.record.discordId ?? "",
            username: artist.record.discordUsername,
            invitedBy: admin.record.discordUsername,
            role: ScreenplayRole.Viewer
        });
        const integration = await context.createIntegration();
        await context.database.insert(oidcRefreshTokens).values({
            familyId: "00000000-0000-4000-8000-000000000001",
            tokenHash: "d".repeat(64),
            clientId: integration.client.id,
            userId: artist.record.id,
            scopes: ["openid"],
            idleExpiresAt: new Date(Date.now() + 86_400_000),
            absoluteExpiresAt: new Date(Date.now() + 86_400_000)
        });

        const status = await context.application.inject({
            method: "GET",
            url: "/api/v1/users/me/deletion",
            headers: artist.headers
        });
        expect(status.statusCode).toBe(200);
        expect(
            json<
                Envelope<{
                    hasSignedCla: boolean;
                    hasContributions: boolean;
                    eligibleForCreditAnonymity: boolean;
                    retainedClaRecordCount: number;
                }>
            >(status).data
        ).toMatchObject({
            hasSignedCla: true,
            hasContributions: true,
            eligibleForCreditAnonymity: true,
            retainedClaRecordCount: 1
        });

        const req = await context.application.inject({
            method: "POST",
            url: "/api/v1/users/me/deletion",
            headers: artist.headers,
            payload: {
                confirmation: artist.record.discordUsername,
                captchaToken: passingCaptchaToken,
                anonymizeCredits: true
            }
        });
        expect(req.statusCode).toBe(200);
        expect(json<Envelope<{ creditAnonymized: boolean }>>(req).data.creditAnonymized).toBe(true);

        // open the ranked round to voting so entry becomes publicly visible and verify credit anonymity
        expect(
            (
                await context.application.inject({
                    method: "PATCH",
                    url: `/api/v1/rounds/${openRoundId}`,
                    headers: admin.headers,
                    payload: { status: "voting" }
                })
            ).statusCode
        ).toBe(200);

        const entriesPublic = await context.application.inject({
            method: "GET",
            url: `/api/v1/rounds/${openRoundId}/entries`
        });
        expect(entriesPublic.statusCode).toBe(200);
        const publicEntry = json<
            Envelope<{ id: string; submittedBy: string | null; author: { username: string; avatarUrl: string | null } | null }[]>
        >(entriesPublic).data.find((e) => e.id === entryId);
        expect(publicEntry?.submittedBy).toBeNull();
        expect(publicEntry?.author).toMatchObject({ username: "Anonymous contributor", avatarUrl: null });

        // run permanent purge after 30-day window
        const future = new Date(Date.now() + (accountDeletionGraceDays + 1) * 86_400_000);
        const purgeResult = await context.services.accountDeletionService.purgeDueDeletions(future);
        expect(purgeResult.userIds).toContain(artist.record.id);

        const [tombstone] = await context.database.select().from(users).where(eq(users.id, artist.record.id)).limit(1);
        expect(tombstone?.deletedAt).not.toBeNull();
        expect(tombstone?.discordId).toBeNull();
        expect(tombstone?.discordUsername).toBe("Anonymous contributor");
        expect(tombstone?.verifiedEmailHash).toBeNull();
        expect(tombstone?.role).toBe(Role.Member);

        // CLA signature remains preserved per GDPR Art. 17(3)(e)
        const claRows = await context.database.select().from(claSignatures).where(eq(claSignatures.userId, artist.record.id));
        expect(claRows).toHaveLength(1);

        // non-legal personal records cleared
        expect(await context.database.select().from(studioInvites).where(eq(studioInvites.targetUserId, artist.record.id))).toHaveLength(0);
        expect(await context.database.select().from(oidcRefreshTokens).where(eq(oidcRefreshTokens.userId, artist.record.id))).toHaveLength(
            0
        );

        // signing in later with the same discord id creates a brand new clean account without restoring the old tombstone
        const fresh = await context.services.authService.syncUser({
            id: originalDiscordId ?? "",
            username: "carol_new",
            avatar: null
        });
        expect(fresh.id).not.toBe(artist.record.id);
        expect(fresh.deletedAt).toBeNull();
    });

    it("documents retention & disposal in default privacy policy", async () => {
        const privacy = await context.application.inject({ method: "GET", url: "/api/v1/documents/privacy" });
        expect(privacy.statusCode).toBe(200);
        const sections = json<Envelope<{ sections: { id: string; html: string }[] }>>(privacy).data.sections;
        const retention = sections.find((s) => s.id === "retention-disposal");
        expect(retention).toBeDefined();
        expect(retention?.html).toContain("30-day");
        expect(retention?.html).toContain("Article 17(3)(e)");
    });
});
