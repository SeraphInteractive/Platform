import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DifficultyTier, ShotStatus, ShotType, Specialty, SubmissionStatus } from "../src/Domain/Enums.js";
import { Role } from "../src/Domain/Roles.js";
import { shots, submissions, users } from "../src/Infrastructure/Database/Schema.js";
import { NotificationType } from "../src/Infrastructure/Notifications/Notification.js";
import { StorageBucket } from "../src/Infrastructure/Storage/ObjectStorage.js";
import { createTestContext, json, nextSnowflake, serviceToken, type TestContext, type TestUser } from "./Support/TestApplication.js";

interface Envelope<T> {
    readonly data: T;
}

describe("shot grab-box", () => {
    let context: TestContext;
    let supervisor: TestUser;

    beforeAll(async () => {
        context = await createTestContext();
        supervisor = await context.createUser(Role.Supervisor);
    });

    afterAll(async () => {
        await context.close();
    });

    async function createShot(code: string, tier: DifficultyTier = DifficultyTier.Easy, seniorPriorityHours = 0): Promise<string> {
        const response = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: supervisor.headers,
            payload: { sceneNumber: 1, shotCode: code, title: code, difficultyTier: tier, seniorPriorityHours }
        });
        expect(response.statusCode).toBe(201);
        return json<Envelope<{ id: string }>>(response).data.id;
    }

    it("runs claim, upload, submit and review", async () => {
        const shotId = await createShot("SC01-010");
        const voter = await context.createUser(Role.Voter);
        await context.signCla(voter);

        // users without contributor role cannot claim tasks
        const nonContributorClaim = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/claim`,
            headers: voter.headers
        });
        expect(nonContributorClaim.statusCode).toBe(403);
        expect(json(nonContributorClaim).code).toBe("INSUFFICIENT_ROLE");

        // contributors without required specialty cannot claim tasks
        const wrongSpecialtyUser = await context.createUser(Role.Contributor, {
            specialties: [Specialty.Rigger]
        });
        await context.signCla(wrongSpecialtyUser);
        const wrongClaim = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/claim`,
            headers: wrongSpecialtyUser.headers
        });
        expect(wrongClaim.statusCode).toBe(403);
        expect(json(wrongClaim).code).toBe("SPECIALTY_REQUIRED");

        const contributor = await context.createUser(Role.Contributor, {
            specialties: [Specialty.Animator]
        });
        await context.signCla(contributor);
        const claim = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/claim`,
            headers: contributor.headers
        });
        expect(claim.statusCode).toBe(200);
        expect(json<Envelope<{ status: string; deadlineAt: string }>>(claim).data.status).toBe(ShotStatus.Claimed);

        const otherShot = await createShot("SC01-020");
        const second = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${otherShot}/claim`,
            headers: contributor.headers
        });
        expect(json(second).code).toBe("ACTIVE_CLAIM_EXISTS");

        const badExtension = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/uploads`,
            headers: contributor.headers,
            payload: { kind: "video", fileName: "../../evil.sh", contentType: "video/mp4", sizeBytes: 100 }
        });
        expect(badExtension.statusCode).toBe(422);

        const upload = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/uploads`,
            headers: contributor.headers,
            payload: { kind: "video", fileName: "../../final cut.mp4", contentType: "video/mp4", sizeBytes: 1024 }
        });
        expect(upload.statusCode).toBe(201);
        const { key } = json<Envelope<{ key: string }>>(upload).data;
        expect(key).toBe("Project Stairway/Submission Reviews/Pending/SC01-010/final_cut.mp4");

        const blendUpload = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/uploads`,
            headers: contributor.headers,
            payload: { kind: "blend", fileName: "project.blend", contentType: "application/octet-stream", sizeBytes: 2048 }
        });
        expect(blendUpload.statusCode).toBe(201);
        const blendKey = json<Envelope<{ key: string }>>(blendUpload).data.key;
        expect(blendKey).toBe("Project Stairway/Submission Reviews/Pending/SC01-010/project.blend");

        const missing = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/submissions`,
            headers: contributor.headers,
            payload: { videoKey: key, blendKey }
        });
        expect(json(missing).code).toBe("UPLOAD_MISSING");

        context.storage.store(StorageBucket.Deliverables, key, 1024, "video/mp4");
        context.storage.store(StorageBucket.Deliverables, blendKey, 2048, "application/octet-stream");
        const submitted = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/submissions`,
            headers: contributor.headers,
            payload: { videoKey: key, blendKey, notes: "v1" }
        });
        expect(submitted.statusCode).toBe(201);
        const submission = json<Envelope<{ id: string; version: number; videoUrl: string | null }>>(submitted).data;
        expect(submission.version).toBe(1);
        expect(submission.videoUrl).toBeNull();

        const publicDetail = await context.application.inject({ method: "GET", url: `/api/v1/shots/${shotId}` });
        expect(json<Envelope<{ submissions: { videoUrl: string | null }[] }>>(publicDetail).data.submissions[0]?.videoUrl).toBeNull();

        const claimantDetail = await context.application.inject({
            method: "GET",
            url: `/api/v1/shots/${shotId}`,
            headers: contributor.headers
        });
        expect(json<Envelope<{ submissions: { videoUrl: string | null }[] }>>(claimantDetail).data.submissions[0]?.videoUrl).toBeNull();

        const supervisorDetail = await context.application.inject({
            method: "GET",
            url: `/api/v1/shots/${shotId}`,
            headers: supervisor.headers
        });
        expect(
            json<Envelope<{ submissions: { videoUrl: string | null }[] }>>(supervisorDetail).data.submissions[0]?.videoUrl
        ).not.toBeNull();

        const queue = await context.application.inject({ method: "GET", url: "/api/v1/reviews", headers: supervisor.headers });
        const queueItems = json<{ data: { id: string; vaultUrl: string | null }[] }>(queue).data;
        expect(queueItems.map((item) => item.id)).toContain(submission.id);
        const queueEntry = queueItems.find((item) => item.id === submission.id);
        expect(queueEntry?.vaultUrl).toBe(
            `https://vault.test/apps/files/folders?dir=/Project%20Stairway/Submission%20Reviews/Pending/SC01-010`
        );

        const revision = await context.application.inject({
            method: "POST",
            url: `/api/v1/submissions/${submission.id}/review`,
            headers: supervisor.headers,
            payload: { decision: "revision_requested", notes: "tighten timing" }
        });
        expect(revision.statusCode).toBe(200);
        const again = await context.application.inject({
            method: "POST",
            url: `/api/v1/submissions/${submission.id}/review`,
            headers: supervisor.headers,
            payload: { decision: "approved" }
        });
        expect(json(again).code).toBe("SUBMISSION_NOT_PENDING");

        const [afterRevision] = await context.database.select().from(shots).where(eq(shots.id, shotId));
        expect(afterRevision?.status).toBe(ShotStatus.Claimed);
    });

    it("promotes approved submission deliverables from Pending to Affirmed vault", async () => {
        const shotId = await createShot("SC01-099");
        const contributor = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        await context.signCla(contributor);
        await context.application.inject({ method: "POST", url: `/api/v1/shots/${shotId}/claim`, headers: contributor.headers });

        const upload = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/uploads`,
            headers: contributor.headers,
            payload: { kind: "video", fileName: "shot.mp4", contentType: "video/mp4", sizeBytes: 1024 }
        });
        const { key: videoKey } = json<Envelope<{ key: string }>>(upload).data;

        const blendUpload = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/uploads`,
            headers: contributor.headers,
            payload: { kind: "blend", fileName: "shot.blend", contentType: "application/octet-stream", sizeBytes: 2048 }
        });
        const { key: blendKey } = json<Envelope<{ key: string }>>(blendUpload).data;

        context.storage.store(StorageBucket.Deliverables, videoKey, 1024, "video/mp4");
        context.storage.store(StorageBucket.Deliverables, blendKey, 2048, "application/octet-stream");

        const submitted = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/submissions`,
            headers: contributor.headers,
            payload: { videoKey, blendKey, notes: "ready for review" }
        });
        const { id: submissionId } = json<Envelope<{ id: string }>>(submitted).data;

        const approved = await context.application.inject({
            method: "POST",
            url: `/api/v1/submissions/${submissionId}/review`,
            headers: supervisor.headers,
            payload: { decision: "approved" }
        });
        expect(approved.statusCode).toBe(200);

        // pending keys should be moved to affirmed prefix
        expect(await context.storage.getMetadata(StorageBucket.Deliverables, videoKey)).toBeNull();
        expect(await context.storage.getMetadata(StorageBucket.Deliverables, blendKey)).toBeNull();

        const affirmedVideoKey = videoKey.replace(
            /^Project Stairway\/Submission Reviews\/Pending\//u,
            "Project Stairway/Submission Reviews/Affirmed/"
        );
        const affirmedBlendKey = blendKey.replace(
            /^Project Stairway\/Submission Reviews\/Pending\//u,
            "Project Stairway/Submission Reviews/Affirmed/"
        );
        expect(await context.storage.getMetadata(StorageBucket.Deliverables, affirmedVideoKey)).not.toBeNull();
        expect(await context.storage.getMetadata(StorageBucket.Deliverables, affirmedBlendKey)).not.toBeNull();

        const [dbSubmission] = await context.database.select().from(submissions).where(eq(submissions.id, submissionId));
        expect(dbSubmission?.videoKey).toBe(affirmedVideoKey);
        expect(dbSubmission?.blendKey).toBe(affirmedBlendKey);
        expect(dbSubmission?.status).toBe(SubmissionStatus.Approved);
    });

    it("allows department supervisors to claim department tasks without contributor specialties and self-review within their department", async () => {
        const taskCreator = await context.createUser(Role.Admin);
        const animShotId = await createShot("SC02-010");
        const lightingRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: taskCreator.headers,
            payload: {
                sceneNumber: 2,
                shotCode: "SC02-015",
                title: "Lighting shot",
                shotType: ShotType.Lighting,
                difficultyTier: DifficultyTier.Easy,
                seniorPriorityHours: 0
            }
        });
        expect(lightingRes.statusCode).toBe(201);
        const lightingShotId = json<Envelope<{ id: string }>>(lightingRes).data.id;

        const animSupervisor = await context.createUser(Role.Supervisor, {
            specialties: [Specialty.AnimationSupervisor]
        });
        await context.signCla(animSupervisor);

        // animation supervisor cannot claim a shot from another department
        const claimOtherDept = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${lightingShotId}/claim`,
            headers: animSupervisor.headers
        });
        expect(claimOtherDept.statusCode).toBe(403);
        expect(json(claimOtherDept).code).toBe("SPECIALTY_REQUIRED");

        // animation supervisor can claim an animation shot without holding Animator specialty
        const claimOwnDept = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${animShotId}/claim`,
            headers: animSupervisor.headers
        });
        expect(claimOwnDept.statusCode).toBe(200);

        const upload = json<Envelope<{ key: string }>>(
            await context.application.inject({
                method: "POST",
                url: `/api/v1/shots/${animShotId}/uploads`,
                headers: animSupervisor.headers,
                payload: { kind: "video", fileName: "a.mp4", contentType: "video/mp4", sizeBytes: 12 }
            })
        ).data;
        context.storage.store(StorageBucket.Deliverables, upload.key, 12, "video/mp4", Buffer.from("\x00\x00\x00\x18ftypmp42"));
        const submission = json<Envelope<{ id: string }>>(
            await context.application.inject({
                method: "POST",
                url: `/api/v1/shots/${animShotId}/submissions`,
                headers: animSupervisor.headers,
                payload: { videoKey: upload.key }
            })
        ).data;

        // supervisor can see and approve their own submission inside their department
        const queueRes = await context.application.inject({
            method: "GET",
            url: "/api/v1/reviews",
            headers: animSupervisor.headers
        });
        expect(queueRes.statusCode).toBe(200);
        const queueIds = json<Envelope<{ id: string }[]>>(queueRes).data.map((item) => item.id);
        expect(queueIds).toContain(submission.id);

        const review = await context.application.inject({
            method: "POST",
            url: `/api/v1/submissions/${submission.id}/review`,
            headers: animSupervisor.headers,
            payload: { decision: "approved" }
        });
        expect(review.statusCode).toBe(200);

        // lighting contributor submission is hidden from animation supervisor review queue and blocked from review
        const lighter = await context.createUser(Role.Contributor, { specialties: [Specialty.LightingArtist] });
        await context.signCla(lighter);
        expect(
            (
                await context.application.inject({
                    method: "POST",
                    url: `/api/v1/shots/${lightingShotId}/claim`,
                    headers: lighter.headers
                })
            ).statusCode
        ).toBe(200);
        const lightUp = json<Envelope<{ key: string }>>(
            await context.application.inject({
                method: "POST",
                url: `/api/v1/shots/${lightingShotId}/uploads`,
                headers: lighter.headers,
                payload: { kind: "video", fileName: "l.mp4", contentType: "video/mp4", sizeBytes: 12 }
            })
        ).data;
        context.storage.store(StorageBucket.Deliverables, lightUp.key, 12, "video/mp4", Buffer.from("\x00\x00\x00\x18ftypmp42"));
        const lightSub = json<Envelope<{ id: string }>>(
            await context.application.inject({
                method: "POST",
                url: `/api/v1/shots/${lightingShotId}/submissions`,
                headers: lighter.headers,
                payload: { videoKey: lightUp.key }
            })
        ).data;

        const scopedQueue = json<Envelope<{ id: string }[]>>(
            await context.application.inject({ method: "GET", url: "/api/v1/reviews", headers: animSupervisor.headers })
        ).data.map((item) => item.id);
        expect(scopedQueue).not.toContain(lightSub.id);

        const crossReview = await context.application.inject({
            method: "POST",
            url: `/api/v1/submissions/${lightSub.id}/review`,
            headers: animSupervisor.headers,
            payload: { decision: "approved" }
        });
        expect(crossReview.statusCode).toBe(403);
    });

    it("allows admins without specialties to create, edit, claim, and review tasks across all departments", async () => {
        const plainAdmin = await context.createUser(Role.Admin, { specialties: [] });
        await context.signCla(plainAdmin);

        const created = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: plainAdmin.headers,
            payload: {
                sceneNumber: 9,
                shotCode: "SC09-099",
                title: "Admin cross-dept lighting task",
                shotType: ShotType.Lighting,
                difficultyTier: DifficultyTier.Easy,
                seniorPriorityHours: 0
            }
        });
        expect(created.statusCode).toBe(201);
        const shotId = json<Envelope<{ id: string }>>(created).data.id;

        const patched = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/shots/${shotId}`,
            headers: plainAdmin.headers,
            payload: { title: "Updated by base admin" }
        });
        expect(patched.statusCode).toBe(200);

        const claimed = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/claim`,
            headers: plainAdmin.headers
        });
        expect(claimed.statusCode).toBe(200);

        const videoUp = json<Envelope<{ key: string }>>(
            await context.application.inject({
                method: "POST",
                url: `/api/v1/shots/${shotId}/uploads`,
                headers: plainAdmin.headers,
                payload: { kind: "video", fileName: "admin_prev.mp4", contentType: "video/mp4", sizeBytes: 12 }
            })
        ).data;
        context.storage.store(StorageBucket.Deliverables, videoUp.key, 12, "video/mp4", Buffer.from("\x00\x00\x00\x18ftypmp42"));

        const sub = json<Envelope<{ id: string }>>(
            await context.application.inject({
                method: "POST",
                url: `/api/v1/shots/${shotId}/submissions`,
                headers: plainAdmin.headers,
                payload: { videoKey: videoUp.key }
            })
        ).data;

        const adminQueue = await context.application.inject({
            method: "GET",
            url: "/api/v1/reviews",
            headers: plainAdmin.headers
        });
        expect(adminQueue.statusCode).toBe(200);
        expect(json<Envelope<{ id: string }[]>>(adminQueue).data.map((i) => i.id)).toContain(sub.id);

        const selfReview = await context.application.inject({
            method: "POST",
            url: `/api/v1/submissions/${sub.id}/review`,
            headers: plainAdmin.headers,
            payload: { decision: "approved" }
        });
        expect(selfReview.statusCode).toBe(200);
    });

    it("enforces the senior priority window", async () => {
        const shotId = await createShot("SC03-010", DifficultyTier.Complex, 24);
        const contributor = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        await context.signCla(contributor);
        const senior = await context.createUser(Role.SeniorContributor, { specialties: [Specialty.Animator] });
        await context.signCla(senior);
        const listed = await context.application.inject({
            method: "GET",
            url: "/api/v1/shots?difficultyTier=complex",
            headers: contributor.headers
        });
        expect(
            json<{ data: { id: string; isSeniorLocked: boolean }[] }>(listed).data.find((shot) => shot.id === shotId)?.isSeniorLocked
        ).toBe(true);
        const blocked = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/claim`,
            headers: contributor.headers
        });
        expect(json(blocked).code).toBe("SENIOR_PRIORITY_LOCK");
        const allowed = await context.application.inject({ method: "POST", url: `/api/v1/shots/${shotId}/claim`, headers: senior.headers });
        expect(allowed.statusCode).toBe(200);
    });

    it("reclaims expired claims", async () => {
        const shotId = await createShot("SC04-010");
        const contributor = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        await context.signCla(contributor);
        await context.application.inject({ method: "POST", url: `/api/v1/shots/${shotId}/claim`, headers: contributor.headers });
        await context.database
            .update(shots)
            .set({ deadlineAt: new Date(Date.now() - 1000) })
            .where(eq(shots.id, shotId));
        const sweep = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots/reclaim-expired",
            headers: supervisor.headers
        });
        expect(json<Envelope<{ shotCodes: string[] }>>(sweep).data.shotCodes).toContain("SC04-010");
        const [shot] = await context.database.select().from(shots).where(eq(shots.id, shotId));
        expect(shot?.status).toBe(ShotStatus.Available);
        expect(shot?.claimedBy).toBeNull();
    });

    it("requires service or staff credentials to bind Discord threads", async () => {
        const shotId = await createShot("SC05-010");
        const threadId = nextSnowflake();
        const anonymous = await context.application.inject({
            method: "PUT",
            url: `/api/v1/shot-thread-maps/${shotId}`,
            payload: { discordThreadId: threadId }
        });
        expect(anonymous.statusCode).toBe(401);
        const bound = await context.application.inject({
            method: "PUT",
            url: `/api/v1/shot-thread-maps/${shotId}`,
            headers: { authorization: `Bearer ${serviceToken}` },
            payload: { discordThreadId: threadId }
        });
        expect(bound.statusCode).toBe(200);
        const lookup = await context.application.inject({
            method: "GET",
            url: `/api/v1/shot-thread-maps/by-thread/${threadId}`,
            headers: { authorization: `Bearer ${serviceToken}` }
        });
        expect(json<Envelope<{ shotId: string }>>(lookup).data.shotId).toBe(shotId);
        const unknownShot = await context.application.inject({
            method: "PUT",
            url: "/api/v1/shot-thread-maps/00000000-0000-4000-8000-000000000000",
            headers: { authorization: `Bearer ${serviceToken}` },
            payload: { discordThreadId: nextSnowflake() }
        });
        expect(unknownShot.statusCode).toBe(404);
    });

    it("attaches and resolves up to 4 reference images", async () => {
        const key1 = "media/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.png";
        const key2 = "media/11111111-1111-4111-8111-111111111111/33333333-3333-4333-8333-333333333333.jpg";

        const response = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: supervisor.headers,
            payload: {
                sceneNumber: 2,
                shotCode: "SC06-010",
                title: "Ref test",
                difficultyTier: DifficultyTier.Easy,
                imageKeys: [key1, key2]
            }
        });
        expect(response.statusCode).toBe(201);
        const created = json<Envelope<{ id: string; imageUrls: string[] }>>(response).data;
        expect(created.imageUrls).toHaveLength(2);
        expect(created.imageUrls[0]).toContain(key1);
        expect(created.imageUrls[1]).toContain(key2);

        // reject more than 4 images
        const tooMany = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: supervisor.headers,
            payload: {
                sceneNumber: 2,
                shotCode: "SC06-020",
                title: "Too many images",
                difficultyTier: DifficultyTier.Easy,
                imageKeys: ["key1", "key2", "key3", "key4", "key5"]
            }
        });
        expect(tooMany.statusCode).toBe(400);

        // update images
        const updated = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/shots/${created.id}`,
            headers: supervisor.headers,
            payload: {
                imageKeys: [key1]
            }
        });
        expect(updated.statusCode).toBe(200);
        expect(json<Envelope<{ imageUrls: string[] }>>(updated).data.imageUrls).toHaveLength(1);
    });

    it("scans task deliverables for AI video signatures and notifies supervisors", async () => {
        const shotId = await createShot("SC07-010");
        const worker = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        await context.signCla(worker);

        await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/claim`,
            headers: worker.headers
        });

        // create synthetic MP4 with Runway Gen-3 metadata in moov atom
        const moovPayload = Buffer.from("Rendered with Runway Gen-3 Alpha model", "utf-8");
        const atomLen = Buffer.alloc(4);
        atomLen.writeUInt32BE(moovPayload.length + 8, 0);
        const ftyp = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x14]), Buffer.from("ftypisom", "ascii"), Buffer.alloc(8)]);
        const mp4Buf = Buffer.concat([ftyp, atomLen, Buffer.from("moov", "ascii"), moovPayload]);

        const videoKey = `shots/${shotId}/${worker.record.id}/11111111-2222-3333-4444-555555555555-video_ai.mp4`;
        const blendKey = `shots/${shotId}/${worker.record.id}/11111111-2222-3333-4444-555555555555-project.blend`;
        context.storage.store(StorageBucket.Deliverables, videoKey, mp4Buf.length, "video/mp4", mp4Buf);
        context.storage.store(StorageBucket.Deliverables, blendKey, 100, "application/octet-stream");

        const submitted = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/submissions`,
            headers: worker.headers,
            payload: { videoKey, blendKey, notes: "AI generated test shot" }
        });
        expect(submitted.statusCode).toBe(201);
        const submission = json<Envelope<{ id: string; aiFlags: string[] }>>(submitted).data;
        expect(submission.aiFlags).toContain("Runway AI video signature");

        // verify telemetry alert notification
        const aiNotif = context.notifier.notifications.find(
            (n) => n.type === NotificationType.MediaFlaggedAi && n.targetId === submission.id
        );
        expect(aiNotif).toBeDefined();
        if (aiNotif && aiNotif.type === NotificationType.MediaFlaggedAi) {
            expect(aiNotif.mediaKind).toBe("task_submission");
            expect(aiNotif.flags).toContain("Runway AI video signature");
        }
    });

    it("prevents blacklisted users from claiming or submitting tasks", async () => {
        const shotId = await createShot("SC08-010");
        const worker = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        await context.signCla(worker);
        await context.database.update(users).set({ isBlacklisted: true }).where(eq(users.id, worker.record.id));

        const claimAttempt = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/claim`,
            headers: worker.headers
        });
        expect(claimAttempt.statusCode).toBe(403);
        expect(json(claimAttempt).code).toBe("USER_BLACKLISTED");

        const submitAttempt = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/submissions`,
            headers: worker.headers,
            payload: { videoKey: "dummy-video", blendKey: "dummy-blend", notes: null }
        });
        expect(submitAttempt.statusCode).toBe(403);
        expect(json(submitAttempt).code).toBe("USER_BLACKLISTED");
    });

    it("enforces department isolation on task creation and review", async () => {
        const assetsSupervisor = await context.createUser(Role.Supervisor, {
            specialties: [Specialty.ModelingAndSurfacingSupervisor]
        });
        await context.signCla(assetsSupervisor);

        // assets supervisor cannot create animation shot
        const wrongDeptCreate = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: assetsSupervisor.headers,
            payload: {
                sceneNumber: 1,
                shotCode: "SC09-010",
                title: "Animation Shot",
                shotType: ShotType.Animation,
                difficultyTier: DifficultyTier.Easy
            }
        });
        expect(wrongDeptCreate.statusCode).toBe(403);
        expect(json(wrongDeptCreate).code).toBe("UNAUTHORIZED_DEPARTMENT");

        // assets supervisor can create 3D modeling shot
        const validCreate = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: assetsSupervisor.headers,
            payload: {
                sceneNumber: 1,
                shotCode: "SC09-020",
                title: "3D Modeling Shot",
                shotType: ShotType.Modelling3d,
                difficultyTier: DifficultyTier.Easy
            }
        });
        expect(validCreate.statusCode).toBe(201);
        const modelingShotId = json<Envelope<{ id: string }>>(validCreate).data.id;

        // animator cannot claim 3D modeling shot
        const animator = await context.createUser(Role.Contributor, {
            specialties: [Specialty.Animator]
        });
        await context.signCla(animator);
        const animatorClaim = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${modelingShotId}/claim`,
            headers: animator.headers
        });
        expect(animatorClaim.statusCode).toBe(403);
        expect(json(animatorClaim).code).toBe("SPECIALTY_REQUIRED");

        // modeler can claim 3D modeling shot
        const modeler = await context.createUser(Role.Contributor, {
            specialties: [Specialty.Modeler3d]
        });
        await context.signCla(modeler);
        const modelerClaim = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${modelingShotId}/claim`,
            headers: modeler.headers
        });
        expect(modelerClaim.statusCode).toBe(200);

        // submit deliverables
        const upload = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${modelingShotId}/uploads`,
            headers: modeler.headers,
            payload: { kind: "video", fileName: "model.mp4", contentType: "video/mp4", sizeBytes: 1024 }
        });
        const blendUpload = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${modelingShotId}/uploads`,
            headers: modeler.headers,
            payload: { kind: "blend", fileName: "model.blend", contentType: "application/octet-stream", sizeBytes: 2048 }
        });
        const videoKey = json<Envelope<{ key: string }>>(upload).data.key;
        const blendKey = json<Envelope<{ key: string }>>(blendUpload).data.key;
        context.storage.store(StorageBucket.Deliverables, videoKey, 1024, "video/mp4");
        context.storage.store(StorageBucket.Deliverables, blendKey, 2048, "application/octet-stream");

        const submitted = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${modelingShotId}/submissions`,
            headers: modeler.headers,
            payload: { videoKey, blendKey, notes: "mesh ready" }
        });
        expect(submitted.statusCode).toBe(201);
        const submissionId = json<Envelope<{ id: string }>>(submitted).data.id;

        // animation supervisor cannot review assets submission
        const animSupervisorReview = await context.application.inject({
            method: "POST",
            url: `/api/v1/submissions/${submissionId}/review`,
            headers: supervisor.headers,
            payload: { decision: "approved" }
        });
        expect(animSupervisorReview.statusCode).toBe(403);
        expect(json(animSupervisorReview).code).toBe("UNAUTHORIZED_DEPARTMENT");

        // assets supervisor can approve assets submission
        const assetsReview = await context.application.inject({
            method: "POST",
            url: `/api/v1/submissions/${submissionId}/review`,
            headers: assetsSupervisor.headers,
            payload: { decision: "approved" }
        });
        expect(assetsReview.statusCode).toBe(200);
    });

    it("excludes post-production internal task types from Grab-Box while allowing optional starter .blend files", async () => {
        const editorialSupervisor = await context.createUser(Role.Supervisor, {
            specialties: [Specialty.EditorialSupervisor]
        });
        await context.signCla(editorialSupervisor);

        const blockedPostShot = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: editorialSupervisor.headers,
            payload: {
                sceneNumber: 2,
                shotCode: "SC02-POST-01",
                title: "Scene Assembly & Rough Cut",
                shotType: ShotType.VideoEditing,
                difficultyTier: DifficultyTier.Medium
            }
        });
        expect(blockedPostShot.statusCode).toBe(422);

        const animSupervisor = await context.createUser(Role.Supervisor, {
            specialties: [Specialty.AnimationSupervisor]
        });
        await context.signCla(animSupervisor);

        const starterMint = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots/starter-uploads",
            headers: animSupervisor.headers,
            payload: { fileName: "shot_base.blend", contentType: "application/octet-stream", sizeBytes: 512 }
        });
        expect(starterMint.statusCode).toBe(201);
        const starterUpload = json<Envelope<{ key: string }>>(starterMint).data;
        const starterBytes = Buffer.from("BLENDER-v305_STARTER");
        context.storage.store(StorageBucket.Deliverables, starterUpload.key, starterBytes.length, "application/octet-stream", starterBytes);

        const createdWithStarter = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: animSupervisor.headers,
            payload: {
                sceneNumber: 2,
                shotCode: "SC02-ANIM-01",
                title: "Starter Blockout",
                shotType: ShotType.Animation,
                difficultyTier: DifficultyTier.Easy,
                starterFileKey: starterUpload.key,
                starterFileName: "shot_base.blend"
            }
        });
        expect(createdWithStarter.statusCode).toBe(201);
        const shotData =
            json<Envelope<{ id: string; starterFileName: string | null; starterFileUrl: string | null }>>(createdWithStarter).data;
        expect(shotData.starterFileName).toBe("shot_base.blend");
        expect(shotData.starterFileUrl).toContain(starterUpload.key);

        const cleared = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/shots/${shotData.id}`,
            headers: animSupervisor.headers,
            payload: { starterFileKey: null, starterFileName: null }
        });
        expect(cleared.statusCode).toBe(200);
        expect(json<Envelope<{ starterFileName: string | null; starterFileUrl: string | null }>>(cleared).data).toMatchObject({
            starterFileName: null,
            starterFileUrl: null
        });
    });

    it("prevents submitting another claimant's leftover Pending upload or invalid .blend signature", async () => {
        const supervisor = await context.createUser(Role.Supervisor, { specialties: [Specialty.AnimationSupervisor] });
        const artistA = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        const artistB = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        await context.signCla(artistA);
        await context.signCla(artistB);

        const shotRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: supervisor.headers,
            payload: { sceneNumber: 9, shotCode: "SC09-010", title: "Ownership lock", difficultyTier: "easy", seniorPriorityHours: 0 }
        });
        const lockShotId = json<Envelope<{ id: string }>>(shotRes).data.id;

        const claimARes = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${lockShotId}/claim`,
            headers: artistA.headers
        });
        expect(claimARes.statusCode).toBe(200);
        const upARes = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${lockShotId}/uploads`,
            headers: artistA.headers,
            payload: { kind: "blend", fileName: "shot.blend", contentType: "application/octet-stream", sizeBytes: 1024 }
        });
        expect(upARes.statusCode).toBe(201);
        const upA = json<Envelope<{ key: string }>>(upARes).data;
        context.storage.store(StorageBucket.Deliverables, upA.key, 1024, "application/octet-stream");
        const relARes = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${lockShotId}/release`,
            headers: artistA.headers,
            payload: { reason: "reassigned" }
        });
        expect(relARes.statusCode).toBe(200);

        // artistB claims next and tries to hijack artistA's leftover Pending/<shot>/shot.blend
        const claimBRes = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${lockShotId}/claim`,
            headers: artistB.headers
        });
        expect(claimBRes.statusCode).toBe(200);
        const hijackAttempt = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${lockShotId}/submissions`,
            headers: artistB.headers,
            payload: { blendKey: upA.key }
        });
        expect(hijackAttempt.statusCode).toBe(422);

        // minting a fresh upload for the same clean Pending path clears artistA's stale file first
        const upBRes = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${lockShotId}/uploads`,
            headers: artistB.headers,
            payload: { kind: "blend", fileName: "shot.blend", contentType: "application/octet-stream", sizeBytes: 1024 }
        });
        expect(upBRes.statusCode).toBe(201);
        const upB = json<Envelope<{ key: string }>>(upBRes).data;
        expect(upB.key).toBe(upA.key);
        expect(await context.storage.getMetadata(StorageBucket.Deliverables, upB.key)).toBeNull();

        // invalid .blend signature (e.g. an executable disguised as .blend) is rejected
        const fakeBlend = Buffer.from("MZ\x90\x00not_blender");
        context.storage.store(StorageBucket.Deliverables, upB.key, fakeBlend.length, "application/octet-stream", fakeBlend);
        const badSig = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${lockShotId}/submissions`,
            headers: artistB.headers,
            payload: { blendKey: upB.key }
        });
        expect(badSig.statusCode).toBe(422);

        // uploading a genuine .blend header succeeds cleanly
        const realBlend = Buffer.from("BLENDER17-01v050_VALID");
        context.storage.store(StorageBucket.Deliverables, upB.key, realBlend.length, "application/octet-stream", realBlend);
        const okSub = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${lockShotId}/submissions`,
            headers: artistB.headers,
            payload: { blendKey: upB.key }
        });
        expect(okSub.statusCode).toBe(201);
    });

    it("lists review ledger history with reviewer metadata, filters, and department scoping", async () => {
        const animSup = await context.createUser(Role.Supervisor, { specialties: [Specialty.AnimationSupervisor] });
        const modelSup = await context.createUser(Role.Supervisor, { specialties: [Specialty.ModelingAndSurfacingSupervisor] });
        const admin = await context.createUser(Role.Admin);
        const animator = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        const modeler = await context.createUser(Role.Contributor, { specialties: [Specialty.Modeler3d] });
        await context.signCla(animator);
        await context.signCla(modeler);

        const animShotId = await createShot("SC10-010");
        const modelShotRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: admin.headers,
            payload: {
                sceneNumber: 10,
                shotCode: "SC10-020",
                title: "Oak Bridge Kit",
                shotType: ShotType.Modelling3d,
                difficultyTier: DifficultyTier.Medium
            }
        });
        expect(modelShotRes.statusCode).toBe(201);
        const modelShotId = json<Envelope<{ id: string }>>(modelShotRes).data.id;

        // contributor cannot view staff review history
        const denied = await context.application.inject({
            method: "GET",
            url: "/api/v1/reviews/history",
            headers: animator.headers
        });
        expect(denied.statusCode).toBe(403);

        // pass 1 animation submission -> revision requested
        expect(
            (await context.application.inject({ method: "POST", url: `/api/v1/shots/${animShotId}/claim`, headers: animator.headers }))
                .statusCode
        ).toBe(200);
        const animUp = json<Envelope<{ key: string }>>(
            await context.application.inject({
                method: "POST",
                url: `/api/v1/shots/${animShotId}/uploads`,
                headers: animator.headers,
                payload: { kind: "video", fileName: "anim_v1.mp4", contentType: "video/mp4", sizeBytes: 12 }
            })
        ).data;
        context.storage.store(StorageBucket.Deliverables, animUp.key, 12, "video/mp4", Buffer.from("\x00\x00\x00\x18ftypmp42"));
        const animSub = json<Envelope<{ id: string }>>(
            await context.application.inject({
                method: "POST",
                url: `/api/v1/shots/${animShotId}/submissions`,
                headers: animator.headers,
                payload: { videoKey: animUp.key, notes: "First block pass" }
            })
        ).data;
        expect(
            (
                await context.application.inject({
                    method: "POST",
                    url: `/api/v1/submissions/${animSub.id}/review`,
                    headers: animSup.headers,
                    payload: { decision: "revision_requested", notes: "Tighten step arcs on frame 42" }
                })
            ).statusCode
        ).toBe(200);

        // modelling submission -> approved by modelling supervisor
        expect(
            (await context.application.inject({ method: "POST", url: `/api/v1/shots/${modelShotId}/claim`, headers: modeler.headers }))
                .statusCode
        ).toBe(200);
        const modelUp = json<Envelope<{ key: string }>>(
            await context.application.inject({
                method: "POST",
                url: `/api/v1/shots/${modelShotId}/uploads`,
                headers: modeler.headers,
                payload: { kind: "blend", fileName: "oak_bridge.blend", contentType: "application/octet-stream", sizeBytes: 24 }
            })
        ).data;
        context.storage.store(
            StorageBucket.Deliverables,
            modelUp.key,
            24,
            "application/octet-stream",
            Buffer.from("BLENDER17-01v050_BRIDGE")
        );
        const modelSub = json<Envelope<{ id: string }>>(
            await context.application.inject({
                method: "POST",
                url: `/api/v1/shots/${modelShotId}/submissions`,
                headers: modeler.headers,
                payload: { blendKey: modelUp.key, notes: "UVs packed" }
            })
        ).data;
        expect(
            (
                await context.application.inject({
                    method: "POST",
                    url: `/api/v1/submissions/${modelSub.id}/review`,
                    headers: modelSup.headers,
                    payload: { decision: "approved", notes: "Clean bevel topology" }
                })
            ).statusCode
        ).toBe(200);

        // animation supervisor sees only animation history
        const animSupHistory = json<
            Envelope<
                {
                    id: string;
                    status: string;
                    supervisorNotes: string | null;
                    reviewer: { id: string } | null;
                    reviewedAt: string | null;
                    shot: { shotCode: string };
                }[]
            >
        >(
            await context.application.inject({
                method: "GET",
                url: "/api/v1/reviews/history",
                headers: animSup.headers
            })
        ).data;
        const animEntry = animSupHistory.find((entry) => entry.id === animSub.id);
        expect(animEntry).toBeDefined();
        expect(animEntry?.status).toBe("revision_requested");
        expect(animEntry?.supervisorNotes).toBe("Tighten step arcs on frame 42");
        expect(animEntry?.reviewer?.id).toBe(animSup.record.id);
        expect(animEntry?.reviewedAt).not.toBeNull();
        expect(animSupHistory.some((entry) => entry.shot.shotCode === "SC10-020")).toBe(false);

        // admin sees all departments and can filter by status and search
        const approvedOnly = json<Envelope<{ id: string; shot: { shotCode: string } }[]>>(
            await context.application.inject({
                method: "GET",
                url: "/api/v1/reviews/history?status=approved&search=Bridge",
                headers: admin.headers
            })
        ).data;
        expect(approvedOnly.map((entry) => entry.id)).toEqual([modelSub.id]);
    });
});
