import { createHash, randomBytes } from "node:crypto";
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
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { users, workspaceObjects } from "../src/Infrastructure/Database/Schema.js";
import { StorageBucket } from "../src/Infrastructure/Storage/ObjectStorage.js";
import { addonArchiveFilename, addonBundleFiles, addonVersion } from "../src/Modules/Workspace/AddonBundle.js";
import { syncStorageKeyForSha } from "../src/Modules/Workspace/WorkspacePolicy.js";
import { createTestContext, json, serviceToken, type TestContext, type TestUser } from "./Support/TestApplication.js";

interface Envelope<T> {
    readonly data: T;
}

const validBlendHeader = Buffer.from("BLENDER17-01v050_TEST_FIXTURE");

function makePkcePair(): { readonly codeVerifier: string; readonly codeChallenge: string } {
    const codeVerifier = randomBytes(48).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
    return { codeVerifier, codeChallenge };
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
        expect(addonArchiveFilename).toBe(`stairway_sync-${addonVersion}.zip`);
        expect(addonVersion).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
        expect(publicAddon.headers["content-disposition"]).toBe(`attachment; filename="${addonArchiveFilename}"`);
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

        context.storage.store(
            StorageBucket.Deliverables,
            syncStorageKeyForSha(assetSha),
            1024,
            "application/octet-stream",
            validBlendHeader
        );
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
        context.storage.store(
            StorageBucket.Deliverables,
            syncStorageKeyForSha(heavySha),
            heavySize,
            "application/octet-stream",
            validBlendHeader
        );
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

    it("enforces one-time code exchange, scoped workspace tokens, read isolation, Assets routing, conflicts, and 24h rolling quota", async () => {
        // 1. one-time PKCE exchange code -> scoped workspace bearer token
        const pkce = makePkcePair();
        const codeRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-code",
            headers: contributor.headers,
            payload: { codeChallenge: pkce.codeChallenge }
        });
        expect(codeRes.statusCode).toBe(200);
        const code = json<Envelope<{ code: string }>>(codeRes).data.code;

        const exRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-token/exchange",
            payload: { code, codeVerifier: pkce.codeVerifier }
        });
        expect(exRes.statusCode).toBe(200);
        const scopedToken = json<Envelope<{ token: string }>>(exRes).data.token;

        // code replay fails
        const replayRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-token/exchange",
            payload: { code, codeVerifier: pkce.codeVerifier }
        });
        expect(replayRes.statusCode).toBe(401);

        // scoped token allowed on workspace/me but denied on general account/minting routes
        const allowedMe = await context.application.inject({
            method: "GET",
            url: "/api/v1/auth/me",
            headers: { authorization: `Bearer ${scopedToken}` }
        });
        expect(allowedMe.statusCode).toBe(200);

        const deniedMint = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-token",
            headers: { authorization: `Bearer ${scopedToken}` }
        });
        expect(deniedMint.statusCode).toBe(403);

        const deniedRounds = await context.application.inject({
            method: "GET",
            url: "/api/v1/rounds",
            headers: { authorization: `Bearer ${scopedToken}` }
        });
        expect(deniedRounds.statusCode).toBe(403);

        // scoped token can request a shot deliverable upload URL
        const uploadShotRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: animSupervisor.headers,
            payload: {
                sceneNumber: 9,
                shotCode: "SC09-010",
                title: "Scoped deliverable check",
                difficultyTier: "easy",
                seniorPriorityHours: 0
            }
        });
        expect(uploadShotRes.statusCode).toBe(201);
        const uploadShotId = json<Envelope<{ id: string }>>(uploadShotRes).data.id;
        const claimedRes = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${uploadShotId}/claim`,
            headers: contributor.headers
        });
        expect(claimedRes.statusCode).toBe(200);
        const deliverableReq = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${uploadShotId}/uploads`,
            headers: { authorization: `Bearer ${scopedToken}` },
            payload: {
                kind: "video",
                fileName: "playblast.mp4",
                contentType: "video/mp4",
                sizeBytes: 1024
            }
        });
        expect(deliverableReq.statusCode).toBe(201);
        await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${uploadShotId}/release`,
            headers: contributor.headers
        });

        // scoped token can revoke itself cleanly via DELETE /auth/session
        const tempPkce = makePkcePair();
        const revokeTokenRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-code",
            headers: contributor.headers,
            payload: { codeChallenge: tempPkce.codeChallenge }
        });
        const tempCode = json<Envelope<{ code: string }>>(revokeTokenRes).data.code;
        const tempEx = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-token/exchange",
            payload: { code: tempCode, codeVerifier: tempPkce.codeVerifier }
        });
        const tempToken = json<Envelope<{ token: string }>>(tempEx).data.token;
        const delSession = await context.application.inject({
            method: "DELETE",
            url: "/api/v1/auth/session",
            headers: { authorization: `Bearer ${tempToken}` }
        });
        expect(delSession.statusCode).toBe(204);

        // 2. read isolation + senior contributor write + Assets approval routing lock
        const peerWip = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        await context.signCla(peerWip);
        const wipShotRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: animSupervisor.headers,
            payload: { sceneNumber: 3, shotCode: "SC03-010", title: "Private WIP shot", difficultyTier: "easy", seniorPriorityHours: 0 }
        });
        const wipShotId = json<Envelope<{ id: string }>>(wipShotRes).data.id;
        await context.application.inject({ method: "POST", url: `/api/v1/shots/${wipShotId}/claim`, headers: peerWip.headers });

        const wipSha = sha256Of("wip-secret-scene");
        const wipPath = "Shots/animation/SC03-010/sc03.blend";
        context.storage.store(StorageBucket.Deliverables, syncStorageKeyForSha(wipSha), 512, "application/octet-stream", validBlendHeader);
        const wipCommit = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/checkpoints",
            headers: peerWip.headers,
            payload: { shotId: wipShotId, message: "wip scene", files: [{ path: wipPath, sha256: wipSha, sizeBytes: 512 }] }
        });
        expect(wipCommit.statusCode).toBe(201);

        // contributor cannot read or sign download URLs for peer's unapproved shot
        const outsiderManifest = await context.application.inject({
            method: "GET",
            url: "/api/v1/workspace/manifest",
            headers: contributor.headers
        });
        const outsiderPaths = json<Envelope<{ entries: { path: string }[] }>>(outsiderManifest).data.entries.map((e) => e.path);
        expect(outsiderPaths).not.toContain(wipPath);
        expect(outsiderPaths).toContain("Assets/Characters/rig.blend");

        const outsiderDownload = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/download-urls",
            headers: contributor.headers,
            payload: { paths: [wipPath] }
        });
        expect(outsiderDownload.statusCode).toBe(403);

        // senior asset contributor can write Assets/, and large upload routes to Assets supervisor even if animation is sent
        const seniorModeler = await context.createUser(Role.SeniorContributor, { specialties: [Specialty.Modeler3d] });
        await context.signCla(seniorModeler);
        const seniorAssetSha = sha256Of("senior-asset-30mb");
        const seniorSize = 30 * 1024 * 1024;
        const seniorReq = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/upload-requests",
            headers: seniorModeler.headers,
            payload: {
                departmentSlug: DepartmentSlug.Animation,
                note: "route hijack check",
                files: [{ path: "Assets/Props/stair.blend", sha256: seniorAssetSha, sizeBytes: seniorSize }]
            }
        });
        expect(seniorReq.statusCode).toBe(201);
        const seniorReqData = json<Envelope<{ id: string; departmentSlug: string }>>(seniorReq).data;
        expect(seniorReqData.departmentSlug).toBe(DepartmentSlug.Assets);

        // 3. optimistic concurrency conflict (409) when baseVersion mismatches
        const v2Sha = sha256Of("wip-v2");
        context.storage.store(StorageBucket.Deliverables, syncStorageKeyForSha(v2Sha), 512, "application/octet-stream", validBlendHeader);
        const v2Ok = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/checkpoints",
            headers: peerWip.headers,
            payload: {
                shotId: wipShotId,
                message: "v2",
                files: [{ path: wipPath, sha256: v2Sha, sizeBytes: 512, baseVersion: 1 }]
            }
        });
        expect(v2Ok.statusCode).toBe(201);

        const stalePrep = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/uploads/prepare",
            headers: peerWip.headers,
            payload: {
                shotId: wipShotId,
                files: [{ path: wipPath, sha256: sha256Of("stale-v3"), sizeBytes: 512, baseVersion: 1 }]
            }
        });
        expect(stalePrep.statusCode).toBe(409);

        // 4. 24h rolling quota blocks split pushes summing > 25 MB
        const splitSha1 = sha256Of("split-15mb-a");
        const splitSha2 = sha256Of("split-15mb-b");
        const chunkBytes = 15 * 1024 * 1024;
        context.storage.store(StorageBucket.Deliverables, syncStorageKeyForSha(splitSha1), chunkBytes, "application/octet-stream");
        const firstSplit = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/checkpoints",
            headers: peerWip.headers,
            payload: {
                shotId: wipShotId,
                message: "split 1",
                files: [{ path: "Shots/animation/SC03-010/part1.bin", sha256: splitSha1, sizeBytes: chunkBytes }]
            }
        });
        expect(firstSplit.statusCode).toBe(201);

        const secondSplitPrep = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/uploads/prepare",
            headers: peerWip.headers,
            payload: {
                shotId: wipShotId,
                files: [{ path: "Shots/animation/SC03-010/part2.bin", sha256: splitSha2, sizeBytes: chunkBytes }]
            }
        });
        expect(secondSplitPrep.statusCode).toBe(200);
        expect(json<Envelope<{ status: string }>>(secondSplitPrep).data.status).toBe("approval_required");
    });

    it("enforces configurable studio, department, and per-user workspace permissions, limits, freeze, and large object verification", async () => {
        const lightingSupervisor = await context.createUser(Role.Supervisor, { specialties: [Specialty.LightingCompositingSupervisor] });
        const targetContrib = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        const peerViewer = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        await context.signCla(lightingSupervisor);
        await context.signCla(targetContrib);
        await context.signCla(peerViewer);

        // 1. studio policy: only admins can edit studio defaults
        const supStudioFail = await context.application.inject({
            method: "PUT",
            url: "/api/v1/workspace/policy",
            headers: animSupervisor.headers,
            payload: { directUploadLimitBytes: 50 * 1024 * 1024 }
        });
        expect(supStudioFail.statusCode).toBe(403);

        const adminStudioOk = await context.application.inject({
            method: "PUT",
            url: "/api/v1/workspace/policy",
            headers: admin.headers,
            payload: {
                directUploadLimitBytes: 30 * 1024 * 1024,
                hardMaxFileBytes: 100 * 1024 * 1024,
                requiredBlenderVersion: "5.3",
                enforceLinkChecks: true
            }
        });
        expect(adminStudioOk.statusCode).toBe(200);

        const policyRes = await context.application.inject({
            method: "GET",
            url: "/api/v1/workspace/policy",
            headers: animSupervisor.headers
        });
        expect(policyRes.statusCode).toBe(200);
        const overview = json<
            Envelope<{
                studio: {
                    directUploadLimitBytes: number;
                    hardMaxFileBytes: number;
                    requiredBlenderVersion: string | null;
                    enforceLinkChecks: boolean;
                };
                departments: { departmentId: string; slug: DepartmentSlug }[];
            }>
        >(policyRes).data;
        expect(overview.studio.requiredBlenderVersion).toBe("5.3");
        expect(overview.studio.enforceLinkChecks).toBe(true);

        const animDept = overview.departments.find((d) => d.slug === DepartmentSlug.Animation);
        const lightingDept = overview.departments.find((d) => d.slug === DepartmentSlug.LightingAndVfx);
        expect(animDept).toBeDefined();
        expect(lightingDept).toBeDefined();

        // 2. department policy: anim supervisor cannot edit lighting dept or exceed studio hard ceiling
        const wrongDept = await context.application.inject({
            method: "PUT",
            url: `/api/v1/workspace/departments/${lightingDept!.departmentId}/policy`,
            headers: animSupervisor.headers,
            payload: { directUploadLimitBytes: 10 * 1024 * 1024 }
        });
        expect(wrongDept.statusCode).toBe(403);

        const overCeilingDept = await context.application.inject({
            method: "PUT",
            url: `/api/v1/workspace/departments/${animDept!.departmentId}/policy`,
            headers: animSupervisor.headers,
            payload: { directUploadLimitBytes: 150 * 1024 * 1024 }
        });
        expect(overCeilingDept.statusCode).toBe(403);

        const animDeptOk = await context.application.inject({
            method: "PUT",
            url: `/api/v1/workspace/departments/${animDept!.departmentId}/policy`,
            headers: animSupervisor.headers,
            payload: {
                directUploadLimitBytes: 40 * 1024 * 1024,
                hardMaxFileBytes: 60 * 1024 * 1024,
                contributorsCanReadPeerWip: true
            }
        });
        expect(animDeptOk.statusCode).toBe(200);

        // peer WIP becomes visible in manifest when contributorsCanReadPeerWip is true
        const peerManifest = await context.application.inject({
            method: "GET",
            url: "/api/v1/workspace/manifest",
            headers: peerViewer.headers
        });
        expect(peerManifest.statusCode).toBe(200);
        const peerManifestData =
            json<Envelope<{ requiredBlenderVersion: string | null; enforceLinkChecks: boolean; entries: { path: string }[] }>>(
                peerManifest
            ).data;
        expect(peerManifestData.requiredBlenderVersion).toBe("5.3");
        expect(peerManifestData.enforceLinkChecks).toBe(true);
        expect(peerManifestData.entries.some((e) => e.path === "Shots/animation/SC03-010/sc03.blend")).toBe(true);

        // 3. per-user overrides + precedence + hard cap on deliverable uploads + writeAssets grant
        const supCrossOverrideDenied = await context.application.inject({
            method: "PUT",
            url: `/api/v1/workspace/users/${targetContrib.record.id}/policy`,
            headers: animSupervisor.headers,
            payload: { writeAssetsAccess: "allow" }
        });
        expect(supCrossOverrideDenied.statusCode).toBe(403);

        const targetShotRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: animSupervisor.headers,
            payload: { sceneNumber: 12, shotCode: "SC12-010", title: "Policy shot", difficultyTier: "easy", seniorPriorityHours: 0 }
        });
        const targetShotId = json<Envelope<{ id: string }>>(targetShotRes).data.id;
        await context.application.inject({ method: "POST", url: `/api/v1/shots/${targetShotId}/claim`, headers: targetContrib.headers });

        const userOverrideOk = await context.application.inject({
            method: "PUT",
            url: `/api/v1/workspace/users/${targetContrib.record.id}/policy`,
            headers: admin.headers,
            payload: {
                writeAssetsAccess: "allow",
                bypassApprovalAccess: "allow",
                directUploadLimitBytes: 5 * 1024 * 1024,
                hardMaxFileBytes: 4 * 1024 * 1024
            }
        });
        expect(userOverrideOk.statusCode).toBe(200);

        // user hard limit (4 MB) blocks 6 MB workspace file AND 6 MB Grab-box deliverable upload with 413
        const tooBigWs = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/uploads/prepare",
            headers: targetContrib.headers,
            payload: {
                shotId: targetShotId,
                files: [{ path: "Shots/animation/SC12-010/heavy.blend", sha256: sha256Of("too-big-6mb"), sizeBytes: 6 * 1024 * 1024 }]
            }
        });
        expect(tooBigWs.statusCode).toBe(413);

        const tooBigDeliverable = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${targetShotId}/uploads`,
            headers: targetContrib.headers,
            payload: { kind: "video", fileName: "too_big.mp4", contentType: "video/mp4", sizeBytes: 6 * 1024 * 1024 }
        });
        expect(tooBigDeliverable.statusCode).toBe(413);

        // writeAssetsAccess: allow lets base contributor push Assets/ without Assets specialty or claim
        const assetSha = sha256Of("permitted-asset-2mb");
        context.storage.store(
            StorageBucket.Deliverables,
            syncStorageKeyForSha(assetSha),
            2 * 1024 * 1024,
            "application/octet-stream",
            validBlendHeader
        );
        const assetCommit = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/checkpoints",
            headers: targetContrib.headers,
            payload: {
                departmentSlug: DepartmentSlug.Assets,
                message: "permitted assets push",
                files: [{ path: "Assets/Props/granted.blend", sha256: assetSha, sizeBytes: 2 * 1024 * 1024 }]
            }
        });
        expect(assetCommit.statusCode).toBe(201);

        // 4. workspace freeze blocks sync & add-on token routes while leaving Grab-box API operational
        const freezeRes = await context.application.inject({
            method: "PUT",
            url: `/api/v1/workspace/users/${targetContrib.record.id}/policy`,
            headers: animSupervisor.headers,
            payload: { isFrozen: true }
        });
        expect(freezeRes.statusCode).toBe(200);

        const frozenManifest = await context.application.inject({
            method: "GET",
            url: "/api/v1/workspace/manifest",
            headers: targetContrib.headers
        });
        expect(frozenManifest.statusCode).toBe(403);

        const frozenCode = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-code",
            headers: targetContrib.headers,
            payload: { codeChallenge: makePkcePair().codeChallenge }
        });
        expect(frozenCode.statusCode).toBe(403);

        const shotsWhileFrozen = await context.application.inject({
            method: "GET",
            url: `/api/v1/shots/${targetShotId}`,
            headers: targetContrib.headers
        });
        expect(shotsWhileFrozen.statusCode).toBe(200);

        // restore clean defaults
        await context.application.inject({
            method: "PUT",
            url: `/api/v1/workspace/departments/${animDept!.departmentId}/policy`,
            headers: admin.headers,
            payload: { directUploadLimitBytes: null, hardMaxFileBytes: null, contributorsCanReadPeerWip: false }
        });
        await context.application.inject({
            method: "PUT",
            url: "/api/v1/workspace/policy",
            headers: admin.headers,
            payload: {
                directUploadLimitBytes: workspaceDirectUploadLimitBytes,
                hardMaxFileBytes: 2 * 1024 * 1024 * 1024,
                requiredBlenderVersion: null,
                enforceLinkChecks: false
            }
        });
    });

    it("lets supervisors seed starter scenes on unclaimed tasks, isolates until claimed, and relocates paths on rename", async () => {
        const starterClaimant = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        await context.signCla(starterClaimant);

        const starterShotRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: animSupervisor.headers,
            payload: { sceneNumber: 14, shotCode: "SC14-010", title: "Starter seed test", difficultyTier: "easy", seniorPriorityHours: 0 }
        });
        expect(starterShotRes.statusCode).toBe(201);
        const starterShot = json<Envelope<{ id: string; workspaceFileCount: number }>>(starterShotRes).data;
        expect(starterShot.workspaceFileCount).toBe(0);
        const starterShotId = starterShot.id;

        const starterSha = sha256Of("starter-blend-v1");
        context.storage.store(
            StorageBucket.Deliverables,
            syncStorageKeyForSha(starterSha),
            2048,
            "application/octet-stream",
            validBlendHeader
        );
        const seedCommit = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/checkpoints",
            headers: animSupervisor.headers,
            payload: {
                departmentSlug: DepartmentSlug.Animation,
                shotId: starterShotId,
                message: "Initial starter scene",
                files: [{ path: "Shots/animation/SC14-010/starter.blend", sha256: starterSha, sizeBytes: 2048 }]
            }
        });
        expect(seedCommit.statusCode).toBe(201);

        // contributor cannot read or download starter files before claiming, but sees workspaceFileCount
        const publicDetail = await context.application.inject({
            method: "GET",
            url: `/api/v1/shots/${starterShotId}`,
            headers: starterClaimant.headers
        });
        expect(publicDetail.statusCode).toBe(200);
        expect(json<Envelope<{ workspaceFileCount: number }>>(publicDetail).data.workspaceFileCount).toBe(1);

        const preClaimManifest = await context.application.inject({
            method: "GET",
            url: `/api/v1/workspace/manifest?shotId=${starterShotId}`,
            headers: starterClaimant.headers
        });
        expect(preClaimManifest.statusCode).toBe(200);
        expect(json<Envelope<{ entries: { path: string }[] }>>(preClaimManifest).data.entries).toHaveLength(0);

        const preClaimDownload = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/download-urls",
            headers: starterClaimant.headers,
            payload: { paths: ["Shots/animation/SC14-010/starter.blend"] }
        });
        expect(preClaimDownload.statusCode).toBe(403);

        // renaming shotCode moves starter entries cleanly to the new shot folder
        const renameRes = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/shots/${starterShotId}`,
            headers: animSupervisor.headers,
            payload: { shotCode: "SC14-020" }
        });
        expect(renameRes.statusCode).toBe(200);

        const claimStarter = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${starterShotId}/claim`,
            headers: starterClaimant.headers
        });
        expect(claimStarter.statusCode).toBe(200);

        const postClaimManifest = await context.application.inject({
            method: "GET",
            url: `/api/v1/workspace/manifest?shotId=${starterShotId}`,
            headers: starterClaimant.headers
        });
        expect(postClaimManifest.statusCode).toBe(200);
        const claimedEntries = json<Envelope<{ entries: { path: string }[] }>>(postClaimManifest).data.entries;
        expect(claimedEntries.map((e) => e.path)).toEqual(["Shots/animation/SC14-020/starter.blend"]);

        const postClaimDownload = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/download-urls",
            headers: starterClaimant.headers,
            payload: { paths: ["Shots/animation/SC14-020/starter.blend"] }
        });
        expect(postClaimDownload.statusCode).toBe(200);
        expect(json<Envelope<{ items: { path: string }[] }>>(postClaimDownload).data.items[0]?.path).toBe(
            "Shots/animation/SC14-020/starter.blend"
        );

        // scoped workspace token can also read /departments for lead shot routing
        const deptPkce = makePkcePair();
        const codeRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-code",
            headers: starterClaimant.headers,
            payload: { codeChallenge: deptPkce.codeChallenge }
        });
        const code = json<Envelope<{ code: string }>>(codeRes).data.code;
        const exRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-token/exchange",
            payload: { code, codeVerifier: deptPkce.codeVerifier }
        });
        const scopedToken = json<Envelope<{ token: string }>>(exRes).data.token;
        const deptRes = await context.application.inject({
            method: "GET",
            url: "/api/v1/departments",
            headers: { authorization: `Bearer ${scopedToken}` }
        });
        expect(deptRes.statusCode).toBe(200);

        await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${starterShotId}/release`,
            headers: starterClaimant.headers
        });
    });

    it("enforces PKCE binding, session revocation, blacklist rejection, extension/.blend guards, and >256 MB download hold", async () => {
        // 1. wrong PKCE codeVerifier burns the one-time code and returns 401
        const pkceA = makePkcePair();
        const pkceB = makePkcePair();
        const codeRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-code",
            headers: contributor.headers,
            payload: { codeChallenge: pkceA.codeChallenge }
        });
        expect(codeRes.statusCode).toBe(200);
        const code = json<Envelope<{ code: string }>>(codeRes).data.code;

        const wrongExchange = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-token/exchange",
            payload: { code, codeVerifier: pkceB.codeVerifier }
        });
        expect(wrongExchange.statusCode).toBe(401);

        // replaying with right verifier fails because failed exchange consumed code
        const burnedRetry = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-token/exchange",
            payload: { code, codeVerifier: pkceA.codeVerifier }
        });
        expect(burnedRetry.statusCode).toBe(401);

        // 2. web user can list & revoke Blender sessions while keeping web session alive
        const pkceGood = makePkcePair();
        const goodCodeRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-code",
            headers: contributor.headers,
            payload: { codeChallenge: pkceGood.codeChallenge }
        });
        const goodCode = json<Envelope<{ code: string }>>(goodCodeRes).data.code;
        const tokenRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/addon-token/exchange",
            payload: { code: goodCode, codeVerifier: pkceGood.codeVerifier }
        });
        expect(tokenRes.statusCode).toBe(200);
        const wsToken = json<Envelope<{ token: string }>>(tokenRes).data.token;

        // workspace tokens cannot list or revoke addon sessions on /profile
        const deniedList = await context.application.inject({
            method: "GET",
            url: "/api/v1/workspace/addon-sessions",
            headers: { authorization: `Bearer ${wsToken}` }
        });
        expect(deniedList.statusCode).toBe(403);

        const webList = await context.application.inject({
            method: "GET",
            url: "/api/v1/workspace/addon-sessions",
            headers: contributor.headers
        });
        expect(webList.statusCode).toBe(200);
        expect(json<Envelope<{ items: { id: string }[] }>>(webList).data.items.length).toBeGreaterThanOrEqual(1);

        const revokeRes = await context.application.inject({
            method: "DELETE",
            url: "/api/v1/workspace/addon-sessions",
            headers: contributor.headers
        });
        expect(revokeRes.statusCode).toBe(200);
        expect(json<Envelope<{ revokedCount: number }>>(revokeRes).data.revokedCount).toBeGreaterThanOrEqual(1);

        const revokedCheck = await context.application.inject({
            method: "GET",
            url: "/api/v1/auth/me",
            headers: { authorization: `Bearer ${wsToken}` }
        });
        expect(revokedCheck.statusCode).toBe(401);

        const webStillAlive = await context.application.inject({
            method: "GET",
            url: "/api/v1/auth/me",
            headers: contributor.headers
        });
        expect(webStillAlive.statusCode).toBe(200);

        // 3. blacklisted user's workspace token is rejected immediately at authentication
        const blkUser = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        await context.signCla(blkUser);
        const blkPkce = makePkcePair();
        const blkCode = json<Envelope<{ code: string }>>(
            await context.application.inject({
                method: "POST",
                url: "/api/v1/workspace/addon-code",
                headers: blkUser.headers,
                payload: { codeChallenge: blkPkce.codeChallenge }
            })
        ).data.code;
        const blkWsToken = json<Envelope<{ token: string }>>(
            await context.application.inject({
                method: "POST",
                url: "/api/v1/workspace/addon-token/exchange",
                payload: { code: blkCode, codeVerifier: blkPkce.codeVerifier }
            })
        ).data.token;

        await context.database.update(users).set({ isBlacklisted: true }).where(eq(users.id, blkUser.record.id));
        const blkDenied = await context.application.inject({
            method: "GET",
            url: "/api/v1/auth/me",
            headers: { authorization: `Bearer ${blkWsToken}` }
        });
        expect(blkDenied.statusCode).toBe(401);

        // 4. blocked executable extensions and fake .blend bytes are rejected
        const exePrep = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/uploads/prepare",
            headers: admin.headers,
            payload: { files: [{ path: "Assets/Tools/malware.exe.", sha256: sha256Of("exe"), sizeBytes: 128 }] }
        });
        expect(exePrep.statusCode).toBe(422);

        const badBlendSha = sha256Of("not-really-blender");
        context.storage.store(
            StorageBucket.Deliverables,
            syncStorageKeyForSha(badBlendSha),
            256,
            "application/octet-stream",
            Buffer.from("MZ\x90\x00this-is-an-exe")
        );
        const badBlendCommit = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/checkpoints",
            headers: admin.headers,
            payload: {
                message: "fake blend payload",
                files: [{ path: "Assets/Props/fake.blend", sha256: badBlendSha, sizeBytes: 256 }]
            }
        });
        expect(badBlendCommit.statusCode).toBe(422);

        // 5. >256 MB workspace files hold downloads with shaVerified=false until verified
        const giantSha = sha256Of("giant-unverified-scene");
        const giantSize = 260 * 1024 * 1024;
        const giantPath = "Assets/Environments/huge_unverified.blend";
        context.storage.store(
            StorageBucket.Deliverables,
            syncStorageKeyForSha(giantSha),
            giantSize,
            "application/octet-stream",
            validBlendHeader
        );
        await context.database.insert(workspaceObjects).values({
            sha256: giantSha,
            sizeBytes: giantSize,
            contentType: "application/octet-stream",
            storageKey: syncStorageKeyForSha(giantSha),
            shaVerified: false,
            createdBy: admin.record.id
        });
        const giantCommit = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/checkpoints",
            headers: admin.headers,
            payload: {
                message: "commit >256MB unverified object",
                files: [{ path: giantPath, sha256: giantSha, sizeBytes: 50 * 1024 * 1024 }]
            }
        });
        expect(giantCommit.statusCode).toBe(201);

        const unverifiedManifest = await context.application.inject({
            method: "GET",
            url: "/api/v1/workspace/manifest",
            headers: contributor.headers
        });
        const entry = json<Envelope<{ entries: { path: string; shaVerified: boolean }[] }>>(unverifiedManifest).data.entries.find(
            (item) => item.path === giantPath
        );
        expect(entry?.shaVerified).toBe(false);

        const holdDownload = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/download-urls",
            headers: contributor.headers,
            payload: { paths: [giantPath] }
        });
        expect(holdDownload.statusCode).toBe(409);

        await context.database.update(workspaceObjects).set({ shaVerified: true }).where(eq(workspaceObjects.sha256, giantSha));
        const okDownload = await context.application.inject({
            method: "POST",
            url: "/api/v1/workspace/download-urls",
            headers: contributor.headers,
            payload: { paths: [giantPath] }
        });
        expect(okDownload.statusCode).toBe(200);
    });

    it("tracks isSubmitted and reviewFeedback on manifest activeClaims through playblast-only submit and revision notes", async () => {
        const trackShotRes = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: animSupervisor.headers,
            payload: { sceneNumber: 8, shotCode: "SC08-010", title: "Playblast track shot", difficultyTier: "easy", seniorPriorityHours: 0 }
        });
        expect(trackShotRes.statusCode).toBe(201);
        const trackShotId = json<Envelope<{ id: string }>>(trackShotRes).data.id;

        const artist = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        await context.signCla(artist);
        expect(
            (
                await context.application.inject({
                    method: "POST",
                    url: `/api/v1/shots/${trackShotId}/claim`,
                    headers: artist.headers
                })
            ).statusCode
        ).toBe(200);

        const beforeManifest = await context.application.inject({
            method: "GET",
            url: "/api/v1/workspace/manifest",
            headers: artist.headers
        });
        expect(beforeManifest.statusCode).toBe(200);
        const claimBefore = json<
            Envelope<{
                activeClaims: {
                    id: string;
                    isSubmitted: boolean;
                    reviewFeedback: { version: number; status: string; supervisorNotes: string | null } | null;
                }[];
            }>
        >(beforeManifest).data.activeClaims.find((c) => c.id === trackShotId);
        expect(claimBefore?.isSubmitted).toBe(false);
        expect(claimBefore?.reviewFeedback).toBeNull();

        // submit only a playblast video without pushing or attaching workspace scene files
        const videoUpRes = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${trackShotId}/uploads`,
            headers: artist.headers,
            payload: { kind: "video", fileName: "sc08_preview.mp4", contentType: "video/mp4", sizeBytes: 16 }
        });
        expect(videoUpRes.statusCode).toBe(201);
        const videoKey = json<Envelope<{ key: string }>>(videoUpRes).data.key;
        context.storage.store(StorageBucket.Deliverables, videoKey, 16, "video/mp4", Buffer.from("\x00\x00\x00\x18ftypmp42"));

        const submitRes = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${trackShotId}/submissions`,
            headers: artist.headers,
            payload: { videoKey, useSyncedCheckpoint: false, notes: "Playblast only WIP" }
        });
        expect(submitRes.statusCode).toBe(201);
        const submissionId = json<Envelope<{ id: string }>>(submitRes).data.id;

        const lockedManifest = await context.application.inject({
            method: "GET",
            url: "/api/v1/workspace/manifest",
            headers: artist.headers
        });
        expect(lockedManifest.statusCode).toBe(200);
        const claimLocked = json<
            Envelope<{
                activeClaims: {
                    id: string;
                    isSubmitted: boolean;
                    reviewFeedback: { version: number; status: string; supervisorNotes: string | null } | null;
                }[];
            }>
        >(lockedManifest).data.activeClaims.find((c) => c.id === trackShotId);
        expect(claimLocked?.isSubmitted).toBe(true);
        expect(claimLocked?.reviewFeedback).toMatchObject({
            version: 1,
            status: "pending_review",
            supervisorNotes: null
        });

        // supervisor requests revisions with notes, unlocking add-on submission with inline feedback
        const revisionRes = await context.application.inject({
            method: "POST",
            url: `/api/v1/submissions/${submissionId}/review`,
            headers: animSupervisor.headers,
            payload: { decision: ReviewDecision.RevisionRequested, notes: "Fix foot sliding on frame 48" }
        });
        expect(revisionRes.statusCode).toBe(200);

        const unlockedManifest = await context.application.inject({
            method: "GET",
            url: "/api/v1/workspace/manifest",
            headers: artist.headers
        });
        expect(unlockedManifest.statusCode).toBe(200);
        const claimUnlocked = json<
            Envelope<{
                activeClaims: {
                    id: string;
                    isSubmitted: boolean;
                    reviewFeedback: {
                        version: number;
                        status: string;
                        supervisorNotes: string | null;
                        reviewerUsername: string | null;
                        reviewedAt: string | null;
                    } | null;
                }[];
            }>
        >(unlockedManifest).data.activeClaims.find((c) => c.id === trackShotId);
        expect(claimUnlocked?.isSubmitted).toBe(false);
        expect(claimUnlocked?.reviewFeedback).toMatchObject({
            version: 1,
            status: "revision_requested",
            supervisorNotes: "Fix foot sliding on frame 48",
            reviewerUsername: animSupervisor.record.discordUsername
        });
        expect(claimUnlocked?.reviewFeedback?.reviewedAt).not.toBeNull();
    });
});
