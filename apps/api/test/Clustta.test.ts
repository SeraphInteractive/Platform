import { DepartmentSlug, ReviewDecision, ShotType } from "@platform/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DifficultyTier } from "../src/Domain/Enums.js";
import { Role, Specialty } from "../src/Domain/Roles.js";
import { submissions, users } from "../src/Infrastructure/Database/Schema.js";
import { StorageBucket } from "../src/Infrastructure/Storage/ObjectStorage.js";
import type {
    ClusttaBridge,
    ClusttaCheckpointResult,
    ClusttaConnectKeyResult,
    ClusttaSyncShotPayload,
    ClusttaSyncUserPayload
} from "../src/Modules/Clustta/ClusttaBridgeClient.js";
import { resolveDefaultClusttaPermissions } from "../src/Modules/Clustta/ClusttaPolicy.js";
import { createTestContext, json, type TestContext, type TestUser } from "./Support/TestApplication.js";

interface Envelope<T> {
    readonly data: T;
}

class FakeClusttaBridge implements ClusttaBridge {
    public readonly projectName = "Project Stairway";
    public readonly publicUrl = "https://clustta.example.test";
    public syncedUsers: ClusttaSyncUserPayload[] = [];
    public syncedShots: ClusttaSyncShotPayload[] = [];
    public qaActions: { readonly shotId: string; readonly action: "approve" | "retake"; readonly checkpointId?: string | null }[] = [];
    public checkpointsByShot = new Map<string, ClusttaCheckpointResult>();
    public bootstrapCount = 0;

    public isEnabled(): boolean {
        return true;
    }

    public async syncUser(payload: ClusttaSyncUserPayload): Promise<void> {
        this.syncedUsers.push(payload);
    }

    public async createConnectKey(userId: string): Promise<ClusttaConnectKeyResult> {
        return {
            user_id: userId,
            username: `user_${userId.slice(0, 6)}`,
            connect_key: `stwy_key_${userId.slice(0, 8)}`,
            expires_at: Math.floor(Date.now() / 1000) + 300,
            studio_url: this.publicUrl
        };
    }

    public async bootstrapProject(): Promise<void> {
        this.bootstrapCount += 1;
    }

    public async syncShot(payload: ClusttaSyncShotPayload): Promise<void> {
        this.syncedShots.push(payload);
    }

    public async getLatestShotCheckpoint(shotId: string): Promise<ClusttaCheckpointResult | null> {
        return this.checkpointsByShot.get(shotId) ?? null;
    }

    public async sendShotQa(shotId: string, action: "approve" | "retake", checkpointId?: string | null): Promise<void> {
        this.qaActions.push({ shotId, action, checkpointId });
    }

    public reset(): void {
        this.syncedUsers = [];
        this.syncedShots = [];
        this.qaActions = [];
        this.checkpointsByShot.clear();
        this.bootstrapCount = 0;
    }
}

describe("clustta policy defaults and bridge integration", () => {
    const fakeBridge = new FakeClusttaBridge();
    let context: TestContext;
    let superAdmin: TestUser;
    let admin: TestUser;
    let supervisor: TestUser;
    let animator: TestUser;
    let voter: TestUser;

    beforeAll(async () => {
        context = await createTestContext({ clusttaBridge: fakeBridge });
        superAdmin = await context.createUser(Role.SuperAdmin, { discordUsername: "super_dir" });
        admin = await context.createUser(Role.Admin, {
            discordUsername: "prod_admin",
            specialties: [Specialty.Producer]
        });
        supervisor = await context.createUser(Role.Supervisor, {
            discordUsername: "anim_lead",
            specialties: [Specialty.AnimationSupervisor]
        });
        animator = await context.createUser(Role.Contributor, {
            discordUsername: "maya_anim",
            specialties: [Specialty.Animator]
        });
        await context.signCla(animator);
        voter = await context.createUser(Role.Voter, { discordUsername: "fan_voter" });
    });

    beforeEach(() => {
        fakeBridge.reset();
    });

    afterAll(async () => {
        await context.close();
    });

    it("derives department and upload-without-delete defaults by role and specialty", () => {
        const contrib = resolveDefaultClusttaPermissions(Role.Contributor, [Specialty.Animator], false);
        expect(contrib.enabled).toBe(true);
        expect(contrib.studioRole).toBe("artist");
        expect(contrib.allDepartments).toBe(false);
        expect(contrib.departments).toEqual([DepartmentSlug.Animation]);
        expect(contrib.browseDepartment).toBe(false);
        expect(contrib.softLockExempt).toBe(false);
        expect(contrib.capabilities.canUpload).toBe(true);
        expect(contrib.capabilities.canDownload).toBe(true);
        expect(contrib.capabilities.canDelete).toBe(false);

        const sup = resolveDefaultClusttaPermissions(Role.Supervisor, [Specialty.RiggingSupervisor], false);
        expect(sup.departments).toEqual([DepartmentSlug.Assets]);
        expect(sup.browseDepartment).toBe(true);
        expect(sup.softLockExempt).toBe(true);
        expect(sup.capabilities.canCreateAssets).toBe(true);
        expect(sup.capabilities.canManageDependencies).toBe(true);
        expect(sup.capabilities.canDelete).toBe(false);

        const director = resolveDefaultClusttaPermissions(Role.Contributor, [Specialty.CreativeDirector], false);
        expect(director.allDepartments).toBe(true);
        expect(director.studioRole).toBe("admin");
        expect(director.capabilities.canDelete).toBe(true);

        const banned = resolveDefaultClusttaPermissions(Role.Admin, [Specialty.Producer], true);
        expect(banned.enabled).toBe(false);
        expect(banned.capabilities.canUpload).toBe(false);
    });

    it("allows admins to inspect, override, and reset Clustta permissions", async () => {
        const initialView = await context.application.inject({
            method: "GET",
            url: `/api/v1/users/${animator.record.id}/clustta-permissions`,
            headers: supervisor.headers
        });
        expect(initialView.statusCode).toBe(200);
        expect(
            json<Envelope<{ effective: { browseDepartment: boolean; capabilities: { canDelete: boolean } } }>>(initialView).data
        ).toMatchObject({
            effective: { browseDepartment: false, capabilities: { canDelete: false } }
        });

        // supervisors cannot edit Clustta account overrides
        const supAttempt = await context.application.inject({
            method: "PUT",
            url: `/api/v1/users/${animator.record.id}/clustta-permissions`,
            headers: supervisor.headers,
            payload: { enabled: true, browseDepartment: true }
        });
        expect(supAttempt.statusCode).toBe(403);

        // admin cannot override another admin
        const peerAttempt = await context.application.inject({
            method: "PUT",
            url: `/api/v1/users/${superAdmin.record.id}/clustta-permissions`,
            headers: admin.headers,
            payload: { enabled: false }
        });
        expect(peerAttempt.statusCode).toBe(403);

        // admin grants animator browse access + assets department without delete permission
        const updated = await context.application.inject({
            method: "PUT",
            url: `/api/v1/users/${animator.record.id}/clustta-permissions`,
            headers: admin.headers,
            payload: {
                enabled: true,
                allDepartments: false,
                departments: [DepartmentSlug.Animation, DepartmentSlug.Assets],
                browseDepartment: true,
                softLockExempt: false,
                capabilities: { canCreateAssets: true }
            }
        });
        expect(updated.statusCode).toBe(200);
        expect(fakeBridge.syncedUsers.at(-1)).toMatchObject({
            user_id: animator.record.id,
            studio_role: "artist",
            browse_department: true,
            departments: [DepartmentSlug.Animation, DepartmentSlug.Assets],
            role_capabilities: { create_asset: true, delete_asset: false }
        });

        // restricting an admin via superAdmin demotes Clustta studio_role to artist so restrictions hold
        const restrictedAdmin = await context.application.inject({
            method: "PUT",
            url: `/api/v1/users/${admin.record.id}/clustta-permissions`,
            headers: superAdmin.headers,
            payload: {
                enabled: true,
                allDepartments: false,
                departments: [DepartmentSlug.LightingAndVfx],
                capabilities: { canDelete: false }
            }
        });
        expect(restrictedAdmin.statusCode).toBe(200);
        expect(fakeBridge.syncedUsers.at(-1)).toMatchObject({
            user_id: admin.record.id,
            studio_role: "artist",
            all_departments: false
        });

        const resetRes = await context.application.inject({
            method: "DELETE",
            url: `/api/v1/users/${animator.record.id}/clustta-permissions`,
            headers: admin.headers
        });
        expect(resetRes.statusCode).toBe(200);
        expect(json<Envelope<{ overrides: unknown }>>(resetRes).data.overrides).toBeNull();
    });

    it("issues single-use Connect Keys for eligible users and grants overridden voters", async () => {
        const deniedVoter = await context.application.inject({
            method: "POST",
            url: "/api/v1/users/me/clustta-connect",
            headers: voter.headers
        });
        expect(deniedVoter.statusCode).toBe(403);

        // admin override unlocks Clustta with contributor upload/download capabilities
        await context.application.inject({
            method: "PUT",
            url: `/api/v1/users/${voter.record.id}/clustta-permissions`,
            headers: admin.headers,
            payload: { enabled: true, departments: [DepartmentSlug.Assets] }
        });

        const allowedVoter = await context.application.inject({
            method: "POST",
            url: "/api/v1/users/me/clustta-connect",
            headers: voter.headers
        });
        expect(allowedVoter.statusCode).toBe(200);
        const connectData =
            json<Envelope<{ connectKey: string; studioUrl: string; effective: { capabilities: { canUpload: boolean } } }>>(
                allowedVoter
            ).data;
        expect(connectData.connectKey).toContain("stwy_key_");
        expect(connectData.studioUrl).toBe("https://clustta.example.test");
        expect(connectData.effective.capabilities.canUpload).toBe(true);
    });

    it("requires a synced Clustta checkpoint for video-only QA submission and promotes on approval", async () => {
        const createdShot = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: admin.headers,
            payload: {
                sceneNumber: 3,
                shotCode: "SC03-010",
                title: "Hero walk cycle",
                description: null,
                difficultyTier: DifficultyTier.Easy,
                seniorPriorityHours: 0,
                shotType: ShotType.Animation
            }
        });
        expect(createdShot.statusCode).toBe(201);
        const shotId = json<Envelope<{ id: string }>>(createdShot).data.id;

        const claimRes = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/claim`,
            headers: animator.headers
        });
        expect(claimRes.statusCode).toBe(200);

        const uploadRes = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/uploads`,
            headers: animator.headers,
            payload: { kind: "video", fileName: "preview.mp4", contentType: "video/mp4", sizeBytes: 1024 }
        });
        const videoKey = json<Envelope<{ key: string }>>(uploadRes).data.key;
        context.storage.store(StorageBucket.Deliverables, videoKey, 1024, "video/mp4");

        // no checkpoint pushed in Clustta yet -> rejected cleanly
        const noCpSubmit = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/submissions`,
            headers: animator.headers,
            payload: { videoKey, notes: "viewport preview" }
        });
        expect(noCpSubmit.statusCode).toBe(422);
        expect(json(noCpSubmit).code).toBe("UPLOAD_MISSING");

        // once Clustta has a checkpoint, video-only submit succeeds cleanly
        fakeBridge.checkpointsByShot.set(shotId, {
            checkpoint_id: "cp-anim-001",
            asset_id: "asset-001",
            xxhash_checksum: "abc123",
            file_size: 4096,
            comment: "blocking complete",
            author_id: animator.record.id,
            created_at: new Date().toISOString()
        });

        const okSubmit = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/submissions`,
            headers: animator.headers,
            payload: { videoKey, notes: "ready for QA" }
        });
        expect(okSubmit.statusCode).toBe(201);
        const sub = json<Envelope<{ id: string; blendUrl: string | null; clusttaCheckpointId: string | null }>>(okSubmit).data;
        expect(sub.blendUrl).toBeNull();
        expect(sub.clusttaCheckpointId).toBe("cp-anim-001");

        const [storedSub] = await context.database.select().from(submissions).where(eq(submissions.id, sub.id));
        expect(storedSub?.blendKey).toBeNull();
        expect(storedSub?.clusttaCheckpointId).toBe("cp-anim-001");

        const reviewRes = await context.application.inject({
            method: "POST",
            url: `/api/v1/submissions/${sub.id}/review`,
            headers: supervisor.headers,
            payload: { decision: ReviewDecision.Approved, notes: "looks solid" }
        });
        expect(reviewRes.statusCode).toBe(200);

        // wait a microtask tick for async notification handler to trigger bridge QA hook
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(fakeBridge.qaActions).toContainEqual({
            shotId,
            action: "approve",
            checkpointId: "cp-anim-001"
        });

        // blacklisting notifies Clustta bridge to revoke tokens
        await context.application.inject({
            method: "PUT",
            url: `/api/v1/users/${animator.record.id}/blacklist`,
            headers: admin.headers,
            payload: { reason: "test revoke" }
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
        const lastSync = fakeBridge.syncedUsers.findLast((entry) => entry.user_id === animator.record.id);
        expect(lastSync?.active).toBe(false);
        expect(lastSync?.is_deleted).toBe(true);
        await context.database.update(users).set({ isBlacklisted: false }).where(eq(users.id, animator.record.id));
    });

    it("issues a desktop Stairway token only on request and serves categorized Clustta roster + candidate search", async () => {
        const plainMember = await context.createUser(Role.Member, { discordUsername: "fresh_candidate" });
        const freshContributor = await context.createUser(Role.Contributor, {
            discordUsername: "roster_animator",
            specialties: [Specialty.Animator]
        });
        const plainConnect = await context.application.inject({
            method: "POST",
            url: "/api/v1/users/me/clustta-connect",
            headers: admin.headers
        });
        expect(plainConnect.statusCode).toBe(200);
        const plainData = json<Envelope<{ connectKey: string; stairwayToken?: string }>>(plainConnect).data;
        expect(plainData.stairwayToken).toBeUndefined();

        const desktopConnect = await context.application.inject({
            method: "POST",
            url: "/api/v1/users/me/clustta-connect?includeDesktopToken=true",
            headers: admin.headers
        });
        expect(desktopConnect.statusCode).toBe(200);
        const desktopData = json<Envelope<{ stairwayToken?: string }>>(desktopConnect).data;
        expect(desktopData.stairwayToken).toMatch(/^plt_/u);

        const desktopHeaders = { authorization: `Bearer ${desktopData.stairwayToken}` };

        const rosterRes = await context.application.inject({
            method: "GET",
            url: "/api/v1/clustta/roster?search=fresh_candidate",
            headers: desktopHeaders
        });
        expect(rosterRes.statusCode).toBe(200);
        const roster = json<
            Envelope<{
                actorRole: Role;
                canManageRoles: boolean;
                canEditOverrides: boolean;
                grantableRoles: Role[];
                members: { id: string; username: string; category: string; canEditRole: boolean; canEditOverrides: boolean }[];
                candidates: { id: string; username: string; role: Role }[];
            }>
        >(rosterRes).data;

        expect(roster.actorRole).toBe(Role.Admin);
        expect(roster.canManageRoles).toBe(true);
        expect(roster.canEditOverrides).toBe(true);
        expect(roster.grantableRoles).toContain(Role.Contributor);
        expect(roster.members.find((m) => m.id === superAdmin.record.id)?.category).toBe("leadership");
        expect(roster.members.find((m) => m.id === supervisor.record.id)?.category).toBe("supervisors");
        expect(roster.members.find((m) => m.id === freshContributor.record.id)?.category).toBe("contributors");
        expect(roster.members.find((m) => m.id === voter.record.id)?.category).toBe("custom_overrides");
        expect(roster.members.find((m) => m.id === superAdmin.record.id)?.canEditOverrides).toBe(false);
        expect(roster.members.find((m) => m.id === freshContributor.record.id)?.canEditOverrides).toBe(true);
        expect(roster.candidates.some((c) => c.id === plainMember.record.id)).toBe(true);

        // contributor can view the roster (without candidate promotion search)
        const contributorRoster = await context.application.inject({
            method: "GET",
            url: "/api/v1/clustta/roster?search=fresh_candidate",
            headers: freshContributor.headers
        });
        expect(contributorRoster.statusCode).toBe(200);
        const contributorData = json<Envelope<{ canManageRoles: boolean; candidates: unknown[] }>>(contributorRoster).data;
        expect(contributorData.canManageRoles).toBe(false);
        expect(contributorData.candidates).toEqual([]);

        // ineligible member cannot access the studio roster
        const deniedRoster = await context.application.inject({
            method: "GET",
            url: "/api/v1/clustta/roster",
            headers: plainMember.headers
        });
        expect(deniedRoster.statusCode).toBe(403);
    });
});
