import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
    actingUserHeader,
    DepartmentSlug,
    NotificationType,
    ReviewDecision,
    Role,
    Specialty,
    workspaceDirectUploadLimitBytes,
    workspaceMultipartThresholdBytes
} from "@platform/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { StorageBucket } from "../src/Infrastructure/Storage/ObjectStorage.js";
import { addonBundleFiles } from "../src/Modules/Workspace/AddonBundle.js";
import { syncStorageKeyForSha } from "../src/Modules/Workspace/WorkspacePolicy.js";
import { createTestContext, json, serviceToken, type TestContext, type TestUser } from "./Support/TestApplication.js";

interface Envelope<T> {
    readonly data: T;
}

function sha256Of(text: string): string {
    return createHash("sha256").update(text).digest("hex");
}

describe("workspace sync and blender addon", () => {
    let context: TestContext;
    let animSupervisor: TestUser;
    let assetsSupervisor: TestUser;
    let admin: TestUser;
    let contributor: TestUser;
    let voter: TestUser;
    let shotId: string;
    const shotCode = "SC02-010";

    beforeAll(async () => {
        context = await createTestContext();
        animSupervisor = await context.createUser(Role.Supervisor, { specialties: [Specialty.AnimationSupervisor] });
        assetsSupervisor = await context.createUser(Role.Supervisor, { specialties: [Specialty.ModellingSupervisor] });
        admin = await context.createUser(Role.Admin);
        contributor = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        voter = await context.createUser(Role.Voter);

        await context.signCla(animSupervisor);
        await context.signCla(assetsSupervisor);
        await context.signCla(admin);
        await context.signCla(contributor);
        await context.signCla(voter);

        const created = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: animSupervisor.headers,
            payload: { sceneNumber: 2, shotCode, title: "Stairway test shot", difficultyTier: "easy", seniorPriorityHours: 0 }
        });
        expect(created.statusCode).toBe(201);
        shotId = json<Envelope<{ id: string }>>(created).data.id;

        const claim = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/claim`,
            headers: contributor.headers
        });
        expect(claim.statusCode).toBe(200);
    });

    afterAll(async () => {
        await context.close();
    });

    it("allows public addon zip downloads while gating discord auth and workspace access to signed-cla contributors", async () => {
        const publicAddon = await context.application.inject({ method: "GET", url: "/api/v1/workspace/addon" });
        expect(publicAddon.statusCode).toBe(200);
        expect(publicAddon.headers["content-type"]).toContain("application/zip");
        // zip magic bytes PK\x03\x04
        const raw = publicAddon.rawPayload;
        expect(raw.subarray(0, 4).toString("hex")).toBe("504b0304");
        expect(raw.includes(Buffer.from("stairway_sync/__init__.py"))).toBe(true);

        const unauthToken = await context.application.inject({ method: "POST", url: "/api/v1/workspace/addon-token" });
        expect(unauthToken.statusCode).toBe(401);

        const voterToken = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-token",
            headers: voter.headers
        });
        expect(voterToken.statusCode).toBe(403);

        const voterManifest = await context.application.inject({
            method: "GET",
            url: "/api/v1/workspace/manifest",
            headers: voter.headers
        });
        expect(voterManifest.statusCode).toBe(403);

        // verify embedded AddonBundle.ts matches source python files on disk
        const testDir = fileURLToPath(new URL(".", import.meta.url));
        const addonSourceDir = resolve(testDir, "../../blender-addon");
        for (const entry of addonBundleFiles) {
            const onDisk = readFileSync(resolve(addonSourceDir, entry.name), "utf-8");
            expect(Buffer.from(entry.contentBase64, "base64").toString("utf-8")).toBe(onDisk);
        }

        // addon bearer token works against workspace manifest
        const tokRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-token",
            headers: contributor.headers
        });
        expect(tokRes.statusCode).toBe(200);
        const token = json<Envelope<{ token: string }>>(tokRes).data.token;

        const manifestRes = await context.application.inject({
            method: "GET",
            url: "/api/v1/workspace/manifest",
            headers: { authorization: `Bearer ${token}` }
        });
        expect(manifestRes.statusCode).toBe(200);
        const manifest = json<Envelope<{ actorRole: string; activeClaims: { id: string }[] }>>(manifestRes).data;
        expect(manifest.actorRole).toBe(Role.Contributor);
        expect(manifest.activeClaims.map((s) => s.id)).toContain(shotId);
    });

    it("enforces path permissions, ignore patterns, sha256 dedup, and multipart URLs", async () => {
        const assetSha = sha256Of("shared-rig-v1");
        const deniedAssets = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/uploads/prepare",
            headers: contributor.headers,
            payload: {
                files: [{ path: "Assets/Characters/rig.blend", sha256: assetSha, sizeBytes: 1024 }]
            }
        });
        expect(deniedAssets.statusCode).toBe(403);

        const ignoredFile = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/uploads/prepare",
            headers: contributor.headers,
            payload: {
                files: [{ path: `Shots/animation/${shotCode}/scene.blend1`, sha256: assetSha, sizeBytes: 1024 }]
            }
        });
        expect(ignoredFile.statusCode).toBe(422);

        // supervisor writes Assets/, contributor deduplicates identical sha256 inside active shot folder
        const prepAsset = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/uploads/prepare",
            headers: assetsSupervisor.headers,
            payload: {
                files: [{ path: "Assets/Characters/rig.blend", sha256: assetSha, sizeBytes: 1024 }]
            }
        });
        expect(prepAsset.statusCode).toBe(200);
        const prepAssetData = json<Envelope<{ status: string; items: { mode: string; key: string }[] }>>(prepAsset).data;
        expect(prepAssetData.status).toBe("ready");
        expect(prepAssetData.items[0]?.mode).toBe("single");

        context.storage.store(StorageBucket.Deliverables, syncStorageKeyForSha(assetSha), 1024, "application/octet-stream");
        const commitAsset = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/checkpoints",
            headers: assetsSupervisor.headers,
            payload: {
                message: "publish base rig",
                files: [{ path: "Assets/Characters/rig.blend", sha256: assetSha, sizeBytes: 1024 }]
            }
        });
        expect(commitAsset.statusCode).toBe(201);

        // dedup check: pushing identical content at another permitted path skips upload
        const prepDup = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/uploads/prepare",
            headers: contributor.headers,
            payload: {
                shotId,
                files: [{ path: `Shots/animation/${shotCode}/copy.png`, sha256: assetSha, sizeBytes: 1024 }]
            }
        });
        expect(prepDup.statusCode).toBe(200);
        const dupData = json<Envelope<{ items: { mode: string; alreadyExists: boolean }[] }>>(prepDup).data;
        expect(dupData.items[0]?.mode).toBe("existing");
        expect(dupData.items[0]?.alreadyExists).toBe(true);

        // supervisor >= 32 MB upload mints multipart URLs
        const bigSha = sha256Of("huge-blend");
        const mpSize = workspaceMultipartThresholdBytes + 1024 * 1024;
        const prepMp = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/uploads/prepare",
            headers: admin.headers,
            payload: {
                files: [{ path: "Assets/Environments/hall.blend", sha256: bigSha, sizeBytes: mpSize }]
            }
        });
        expect(prepMp.statusCode).toBe(200);
        const mpData = json<
            Envelope<{
                status: string;
                items: { mode: string; uploadId?: string; key: string; parts?: { partNumber: number }[] }[];
            }>
        >(prepMp).data;
        expect(mpData.status).toBe("ready");
        expect(mpData.items[0]?.mode).toBe("multipart");
        expect(mpData.items[0]?.parts?.length).toBeGreaterThanOrEqual(2);
    });

    it("gates >25 MB contributor uploads behind Department Supervisor Discord DM approval", async () => {
        const heavySha = sha256Of("heavy-anim-scene");
        const heavySize = workspaceDirectUploadLimitBytes + 2 * 1024 * 1024;
        const heavyPath = `Shots/animation/${shotCode}/${shotCode}_heavy.blend`;

        const gate = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/uploads/prepare",
            headers: contributor.headers,
            payload: {
                shotId,
                files: [{ path: heavyPath, sha256: heavySha, sizeBytes: heavySize }]
            }
        });
        expect(gate.statusCode).toBe(200);
        expect(json<Envelope<{ status: string }>>(gate).data.status).toBe("approval_required");

        // bypass attempt without approved request is rejected
        context.storage.store(StorageBucket.Deliverables, syncStorageKeyForSha(heavySha), heavySize, "application/octet-stream");
        const unapprovedCommit = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/checkpoints",
            headers: contributor.headers,
            payload: {
                shotId,
                message: "skip approval",
                files: [{ path: heavyPath, sha256: heavySha, sizeBytes: heavySize }]
            }
        });
        expect(unapprovedCommit.statusCode).toBe(403);

        // create request -> notifies matching Animation supervisor
        const reqRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/upload-requests",
            headers: contributor.headers,
            payload: {
                departmentSlug: DepartmentSlug.Animation,
                shotId,
                note: "Bake caches inside shot",
                files: [{ path: heavyPath, sha256: heavySha, sizeBytes: heavySize }]
            }
        });
        expect(reqRes.statusCode).toBe(201);
        const reqId = json<Envelope<{ id: string; status: string }>>(reqRes).data.id;

        const requestedEvent = context.notifier.notifications.find(
            (n) => n.type === NotificationType.WorkspaceUploadRequested && n.requestId === reqId
        );
        expect(requestedEvent).toBeDefined();
        if (requestedEvent?.type === NotificationType.WorkspaceUploadRequested) {
            expect(requestedEvent.approverDiscordIds).toContain(animSupervisor.record.discordId);
            expect(requestedEvent.approverDiscordIds).not.toContain(assetsSupervisor.record.discordId);
        }

        // cross-department supervisor cannot approve animation request
        const crossDept = await context.application.inject({
            method: "POST",
            url: `/api/v1/internal/workspace/upload-requests/${reqId}/decision`,
            headers: {
                authorization: `Bearer ${serviceToken}`,
                [actingUserHeader]: assetsSupervisor.record.discordId
            },
            payload: { decision: ReviewDecision.Approved, note: null }
        });
        expect(crossDept.statusCode).toBe(403);

        // matching supervisor approves via Discord bot internal endpoint
        const approveRes = await context.application.inject({
            method: "POST",
            url: `/api/v1/internal/workspace/upload-requests/${reqId}/decision`,
            headers: {
                authorization: `Bearer ${serviceToken}`,
                [actingUserHeader]: animSupervisor.record.discordId
            },
            payload: { decision: "approved", note: "ok" }
        });
        expect(approveRes.statusCode).toBe(200);
        expect(json<Envelope<{ status: string }>>(approveRes).data.status).toBe("approved");

        const decidedEvent = context.notifier.notifications.find(
            (n) => n.type === NotificationType.WorkspaceUploadDecided && n.requestId === reqId
        );
        expect(decidedEvent).toBeDefined();

        // approved request unlocks prepare + commit, and is then consumed
        const unlocked = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/uploads/prepare",
            headers: contributor.headers,
            payload: {
                shotId,
                uploadRequestId: reqId,
                files: [{ path: heavyPath, sha256: heavySha, sizeBytes: heavySize }]
            }
        });
        expect(unlocked.statusCode).toBe(200);
        expect(json<Envelope<{ status: string }>>(unlocked).data.status).toBe("ready");

        const committed = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/checkpoints",
            headers: contributor.headers,
            payload: {
                shotId,
                uploadRequestId: reqId,
                message: "Heavy shot sync",
                warnings: ["External image packed: warn.png"],
                files: [{ path: heavyPath, sha256: heavySha, sizeBytes: heavySize }]
            }
        });
        expect(committed.statusCode).toBe(201);

        // cannot reuse consumed request a second time
        const secondSha = sha256Of("heavy-reuse");
        const reuseRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/uploads/prepare",
            headers: contributor.headers,
            payload: {
                shotId,
                uploadRequestId: reqId,
                files: [{ path: `Shots/animation/${shotCode}/second.blend`, sha256: secondSha, sizeBytes: heavySize }]
            }
        });
        expect(reuseRes.statusCode).toBe(200);
        expect(json<Envelope<{ status: string }>>(reuseRes).data.status).toBe("approval_required");
    });

    it("supports Grab-box submission with synced checkpoint and optional preview video", async () => {
        // empty submission with no video, blendKey, or checkpoint rejected
        const emptyShotRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: animSupervisor.headers,
            payload: { sceneNumber: 2, shotCode: "SC02-020", title: "Empty shot test", difficultyTier: "easy", seniorPriorityHours: 0 }
        });
        const emptyShotId = json<Envelope<{ id: string }>>(emptyShotRes).data.id;
        const helper = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        await context.signCla(helper);
        await context.application.inject({ method: "POST", url: `/api/v1/shots/${emptyShotId}/claim`, headers: helper.headers });

        const badSubmit = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${emptyShotId}/submissions`,
            headers: helper.headers,
            payload: { notes: "nothing attached" }
        });
        expect(badSubmit.statusCode).toBe(422);

        // contributor already pushed heavy .blend checkpoint on shotId -> submit without videoKey!
        const submit = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/submissions`,
            headers: contributor.headers,
            payload: { useSyncedCheckpoint: true, notes: "checkpoint submission without render video" }
        });
        expect(submit.statusCode).toBe(201);
        const sub = json<
            Envelope<{
                id: string;
                videoUrl: string | null;
                blendUrl: string | null;
                checkpointId: string | null;
                checkpointPath: string | null;
            }>
        >(submit).data;
        expect(sub.checkpointId).not.toBeNull();
        expect(sub.checkpointPath).toBe(`Shots/animation/${shotCode}/${shotCode}_heavy.blend`);
        expect(sub.videoUrl).toBeNull();
        // non-staff contributor does not receive direct download URL
        expect(sub.blendUrl).toBeNull();

        // supervisor sees signed blendUrl (and videoUrl null) in detail and review queue
        const supDetail = await context.application.inject({
            method: "GET",
            url: `/api/v1/shots/${shotId}`,
            headers: animSupervisor.headers
        });
        const supSub =
            json<Envelope<{ submissions: { videoUrl: string | null; blendUrl: string | null; checkpointPath: string | null }[] }>>(
                supDetail
            ).data.submissions[0];
        expect(supSub?.videoUrl).toBeNull();
        expect(supSub?.blendUrl).not.toBeNull();
        expect(supSub?.checkpointPath).toBe(`Shots/animation/${shotCode}/${shotCode}_heavy.blend`);

        const approve = await context.application.inject({
            method: "POST",
            url: `/api/v1/submissions/${sub.id}/review`,
            headers: animSupervisor.headers,
            payload: { decision: ReviewDecision.Approved, notes: "looks good" }
        });
        expect(approve.statusCode).toBe(200);
    });
});
