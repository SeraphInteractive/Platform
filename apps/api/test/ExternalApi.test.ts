/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-enum-comparison -- responses are inspected as untyped JSON */
import { createHash, createHmac, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DifficultyTier, ShotStatus, ShotType, Specialty, TaskStatus } from "../src/Domain/Enums.js";
import { Role } from "../src/Domain/Roles.js";
import * as schema from "../src/Infrastructure/Database/Schema.js";
import { StorageBucket } from "../src/Infrastructure/Storage/ObjectStorage.js";
import { assertSafeWebhookUrl, isBlockedAddress } from "../src/Modules/External/WebhookSecurity.js";
import type { WebhookRequest } from "../src/Modules/External/WebhooksService.js";
import { toAuthenticatedUser } from "../src/Modules/External/TasksService.js";
import { createTestContext, type TestContext, type TestIntegration, type TestUser } from "./Support/TestApplication.js";

const base = "/external/v1";
const mp4 = Buffer.concat([Buffer.from("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00", "latin1"), Buffer.alloc(64, 1)]);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 2)]);

interface CallResult {
    readonly status: number;
    readonly body: any;
    readonly headers: Record<string, unknown>;
}

describe("external API resources", () => {
    let context: TestContext;
    let reviewer: TestUser;
    let worker: TestUser;
    let integration: TestIntegration;
    let reviewIntegration: TestIntegration;
    let sent: WebhookRequest[];
    let webhookStatus = 200;
    let counter = 0;

    beforeAll(async () => {
        context = await createTestContext();
        reviewer = await context.createUser(Role.Admin);
        worker = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        integration = await context.createIntegration({
            scopes: ["catalog:read", "tasks:read", "tasks:write", "comments:write", "files:write"]
        });
        reviewIntegration = await context.createIntegration({
            scopes: ["catalog:read", "tasks:read", "tasks:write", "tasks:review", "comments:write", "files:write"]
        });
        // user-delegated principals need OIDC tokens; tests turn the API key's principal into a user principal instead
        const original = context.services.externalAuth.authenticate.bind(context.services.externalAuth);
        vi.spyOn(context.services.externalAuth, "authenticate").mockImplementation(async (request) => {
            const principal = await original(request);
            const userId = request.headers["x-test-user"];
            if (typeof userId !== "string") {
                return principal;
            }
            const [row] = await context.database.select().from(schema.users).where(eq(schema.users.id, userId));
            if (row === undefined) {
                throw new Error("test user missing");
            }
            return {
                ...principal,
                kind: "user",
                credential: "oidc",
                principalKey: `user:${row.id}`,
                displayName: row.discordUsername,
                user: toAuthenticatedUser(row)
            };
        });
        sent = [];
        context.services.external.webhooks.useTransport({
            resolve: (host) => Promise.resolve(host === "evil.example.test" ? ["10.0.0.5"] : ["93.184.216.34"]),
            send: (request) => {
                sent.push(request);
                return Promise.resolve({ status: webhookStatus });
            }
        });
    });

    afterAll(async () => {
        await context.close();
    });

    async function call(
        method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
        url: string,
        client: TestIntegration,
        options: { payload?: unknown; headers?: Record<string, string> } = {}
    ): Promise<CallResult> {
        const response = await context.application.inject({
            method,
            url: `${base}${url}`,
            headers: { ...client.headers, ...options.headers },
            ...(options.payload === undefined ? {} : { payload: options.payload as Record<string, unknown> })
        });
        return {
            status: response.statusCode,
            body: response.body.length === 0 ? null : response.json(),
            headers: response.headers
        };
    }

    async function createShot(overrides: Partial<typeof schema.shots.$inferInsert> = {}): Promise<typeof schema.shots.$inferSelect> {
        counter += 1;
        const [shot] = await context.database
            .insert(schema.shots)
            .values({
                sceneNumber: 1,
                shotCode: `EX${String(counter).padStart(3, "0")}-A`,
                title: `External task ${counter}`,
                difficultyTier: DifficultyTier.Easy,
                shotType: ShotType.Animation,
                ...overrides
            })
            .returning();
        if (shot === undefined) {
            throw new Error("shot insert failed");
        }
        return shot;
    }

    async function createProject(prefix: string): Promise<typeof schema.projects.$inferSelect> {
        const [project] = await context.database
            .insert(schema.projects)
            .values({ slug: `${prefix}-${randomUUID().slice(0, 8)}`, name: `Project ${prefix}` })
            .returning();
        if (project === undefined) {
            throw new Error("project insert failed");
        }
        return project;
    }

    /** Runs the upload flow (create, put bytes, complete) and returns the resulting session state. */
    async function uploadFile(
        client: TestIntegration,
        fileName: string,
        contentType: string,
        bytes: Buffer,
        options: { sha256?: string; declaredSize?: number; headers?: Record<string, string> } = {}
    ): Promise<{ id: string; status: string; reason: string | null }> {
        const created = await call("POST", "/uploads", client, {
            ...(options.headers === undefined ? {} : { headers: options.headers }),
            payload: {
                fileName,
                contentType,
                sizeBytes: options.declaredSize ?? bytes.length,
                ...(options.sha256 === undefined ? {} : { sha256: options.sha256 })
            }
        });
        expect(created.status).toBe(201);
        const id = created.body.data.id as string;
        expect(created.body.data.upload.method).toBe("PUT");
        const [row] = await context.database.select().from(schema.externalUploads).where(eq(schema.externalUploads.id, id));
        context.storage.store(StorageBucket.Deliverables, row!.storageKey, bytes.length, contentType, bytes);
        const completed = await call("POST", `/uploads/${id}/complete`, client, {
            ...(options.headers === undefined ? {} : { headers: options.headers })
        });
        expect(completed.status).toBe(202);
        return { id, status: completed.body.data.status as string, reason: completed.body.data.rejectionReason as string | null };
    }

    async function claimedTask(overrides: Partial<typeof schema.shots.$inferInsert> = {}): Promise<typeof schema.shots.$inferSelect> {
        await resetClaims();
        const shot = await createShot(overrides);
        const claim = await call("PUT", `/tasks/${shot.id}/status`, integration, {
            payload: { status: "claimed", assigneeId: worker.record.id }
        });
        expect(claim.status).toBe(200);
        return shot;
    }

    async function resetClaims(): Promise<void> {
        await context.database
            .update(schema.shots)
            .set({ status: ShotStatus.Available, claimedBy: null, claimedAt: null, deadlineAt: null })
            .where(eq(schema.shots.status, ShotStatus.Claimed));
    }

    describe("catalog", () => {
        it("serves fixed reference data with ETag and 304", async () => {
            const statuses = await call("GET", "/statuses", integration);
            expect(statuses.status).toBe(200);
            expect(statuses.body.data.map((entry: { id: string }) => entry.id)).toEqual([
                "available",
                "claimed",
                "retake",
                "submitted",
                "approved"
            ]);
            const etag = statuses.headers.etag as string;
            expect(etag).toBeTruthy();
            const cached = await call("GET", "/statuses", integration, { headers: { "if-none-match": etag } });
            expect(cached.status).toBe(304);

            const difficulties = await call("GET", "/difficulties", integration);
            expect(difficulties.body.data.find((entry: { id: string }) => entry.id === "hard")).toMatchObject({
                deadlineDays: 10,
                seniorPriority: true
            });

            const departments = await call("GET", "/departments", integration);
            expect(departments.body.data.length).toBeGreaterThan(0);
            const animation = departments.body.data.find((entry: { slug: string }) => entry.slug === "animation");
            expect(animation.taskTypes).toContain("animation");

            const types = await call("GET", `/task-types?departmentId=${animation.id}`, integration);
            expect(types.body.data).toEqual([
                { id: "animation", name: "Animation", departmentId: animation.id, forEntity: "shot", grabBoxEnabled: true }
            ]);

            const assetTypes = await call("GET", "/task-types?forEntity=asset", integration);
            expect(assetTypes.body.data.some((entry: { id: string }) => entry.id === "3d_modelling")).toBe(true);
            expect(assetTypes.body.data.some((entry: { id: string }) => entry.id === "video_editing")).toBe(false);

            const allTypes = await call("GET", "/task-types", integration);
            expect(allTypes.body.data.find((entry: { id: string }) => entry.id === "video_editing")).toMatchObject({
                grabBoxEnabled: false
            });
        });

        it("lists projects and scenes with task counts, scoped to the allow-list", async () => {
            const shot = await createShot({ sceneNumber: 41 });
            const projects = await call("GET", "/projects?limit=100", integration);
            expect(projects.status).toBe(200);
            const project = projects.body.data.find((entry: { id: string }) => entry.id === shot.projectId);
            expect(project.taskCounts.available).toBeGreaterThan(0);
            expect((await call("GET", `/projects/${shot.projectId}`, integration)).status).toBe(200);

            const scenes = await call("GET", `/scenes?projectId=${shot.projectId}&limit=100`, integration);
            const scene = scenes.body.data.find((entry: { id: string }) => entry.id === shot.sceneId);
            expect(scene).toMatchObject({ number: 41, projectId: shot.projectId });
            expect((await call("GET", `/scenes/${shot.sceneId}`, integration)).body.data.id).toBe(shot.sceneId);

            const other = await createProject("other");
            const restricted = await context.createIntegration({ projectIds: [other.id] });
            expect((await call("GET", "/projects", restricted)).body.data.map((entry: { id: string }) => entry.id)).toEqual([other.id]);
            expect((await call("GET", `/projects/${shot.projectId}`, restricted)).status).toBe(404);
            expect((await call("GET", `/scenes/${shot.sceneId}`, restricted)).status).toBe(404);
        });

        it("paginates projects with a signed cursor", async () => {
            for (let index = 0; index < 3; index++) {
                await createProject(`page${index}`);
            }
            const first = await call("GET", "/projects?limit=2", integration);
            expect(first.body.page.hasMore).toBe(true);
            const second = await call("GET", `/projects?limit=2&cursor=${first.body.page.nextCursor}`, integration);
            expect(second.status).toBe(200);
            const ids = [...first.body.data, ...second.body.data].map((entry: { id: string }) => entry.id);
            expect(new Set(ids).size).toBe(ids.length);
            const tampered = await call("GET", `/projects?limit=2&cursor=${first.body.page.nextCursor}x`, integration);
            expect(tampered.status).toBe(400);
        });
    });

    describe("scope enforcement and visibility", () => {
        it("answers 403 INSUFFICIENT_SCOPE listing the missing scope", async () => {
            const readOnly = await context.createIntegration({ scopes: ["tasks:read"] });
            const catalog = await call("GET", "/projects", readOnly);
            expect(catalog.status).toBe(403);
            expect(catalog.body.code).toBe("INSUFFICIENT_SCOPE");
            expect(catalog.headers["www-authenticate"]).toContain('scope="catalog:read"');
            const shot = await createShot();
            const write = await call("PUT", `/tasks/${shot.id}/status`, readOnly, {
                payload: { status: "claimed", assigneeId: worker.record.id }
            });
            expect(write.status).toBe(403);
            expect(write.body.code).toBe("INSUFFICIENT_SCOPE");
            expect((await call("POST", `/tasks/${shot.id}/comments`, readOnly, { payload: { body: "hello" } })).status).toBe(403);
            const upload = await call("POST", "/uploads", readOnly, {
                payload: { fileName: "a.png", contentType: "image/png", sizeBytes: 10 }
            });
            expect(upload.status).toBe(403);
        });

        it("hides tasks outside the project allow-list", async () => {
            const other = await createProject("vis");
            const hidden = await createShot();
            const visible = await createShot({ projectId: other.id });
            const restricted = await context.createIntegration({ projectIds: [other.id] });
            const list = await call("GET", "/tasks?limit=100", restricted);
            expect(list.body.data.map((entry: { id: string }) => entry.id)).toEqual([visible.id]);
            // asking for a project outside the allow-list yields an empty page, not an error
            const foreign = await call("GET", `/tasks?projectId=${hidden.projectId}`, restricted);
            expect(foreign.status).toBe(200);
            expect(foreign.body.data).toEqual([]);
            expect((await call("GET", `/tasks/${hidden.id}`, restricted)).status).toBe(404);
            expect((await call("GET", `/tasks/${hidden.shotCode}`, restricted)).status).toBe(404);
            const claim = await call("PUT", `/tasks/${hidden.id}/status`, restricted, {
                payload: { status: "claimed", assigneeId: worker.record.id }
            });
            expect(claim.status).toBe(404);
            expect((await call("GET", `/tasks/${visible.shotCode}`, restricted)).status).toBe(200);
        });
    });

    describe("tasks", () => {
        it("filters, sorts and finds tasks by UUID or key", async () => {
            const project = await createProject("flt");
            const scoped = await context.createIntegration({ projectIds: [project.id] });
            const a = await createShot({
                projectId: project.id,
                sceneNumber: 2,
                shotCode: "FLT-A",
                difficultyTier: DifficultyTier.Hard,
                shotType: ShotType.Lighting
            });
            const b = await createShot({ projectId: project.id, sceneNumber: 2, shotCode: "FLT-B", title: "Needle in a haystack" });
            const c = await createShot({ projectId: project.id, sceneNumber: 3, shotCode: "FLT-C", difficultyTier: DifficultyTier.Medium });
            const keys = async (query: string): Promise<string[]> =>
                (await call("GET", `/tasks?${query}`, scoped)).body.data.map((entry: { key: string }) => entry.key);

            expect(await keys("")).toEqual(["FLT-A", "FLT-B", "FLT-C"]);
            expect(await keys("sort=-key")).toEqual(["FLT-C", "FLT-B", "FLT-A"]);
            expect(await keys("difficulty=hard")).toEqual(["FLT-A"]);
            expect(await keys("difficulty=hard,medium")).toEqual(["FLT-A", "FLT-C"]);
            expect(await keys("taskType=lighting")).toEqual(["FLT-A"]);
            expect(await keys("scene=3")).toEqual(["FLT-C"]);
            expect(await keys(`sceneId=${a.sceneId}`)).toEqual(["FLT-A", "FLT-B"]);
            expect(await keys("q=haystack")).toEqual(["FLT-B"]);
            expect(await keys("key=FLT-C")).toEqual(["FLT-C"]);
            expect(await keys("status=claimed")).toEqual([]);
            expect(await keys("assignee=unassigned")).toEqual(["FLT-A", "FLT-B", "FLT-C"]);
            expect(await keys(`assignee=${worker.record.id}`)).toEqual([]);
            expect((await call("GET", "/tasks?assignee=me&status=claimed", scoped)).status).toBe(400);
            expect((await call("GET", "/tasks?status=bogus", scoped)).status).toBe(400);
            expect((await call("GET", "/tasks?sort=bogus", scoped)).status).toBe(400);

            const future = new Date(Date.now() + 60_000).toISOString();
            expect(await keys(`updatedSince=${encodeURIComponent(future)}`)).toEqual([]);
            await context.database.update(schema.shots).set({ title: "Changed" }).where(eq(schema.shots.id, c.id));
            const past = new Date(Date.now() - 60_000).toISOString();
            expect(await keys(`updatedSince=${encodeURIComponent(past)}&sort=-updatedAt`)).toEqual(["FLT-C", "FLT-B", "FLT-A"]);

            const byId = await call("GET", `/tasks/${b.id}`, scoped);
            expect(byId.status).toBe(200);
            expect(byId.body.data).toMatchObject({
                id: b.id,
                key: "FLT-B",
                status: "available",
                assignee: null,
                version: 1,
                taskType: "animation"
            });
            expect(byId.headers.etag).toBe(`"v${byId.body.data.version}"`);
            expect(byId.body.data.allowedTransitions).toEqual(["claimed"]);
            expect((await call("GET", `/tasks/${b.id}`, integration)).status).toBe(200);
            expect((await call("GET", "/tasks/FLT-B", scoped)).body.data.id).toBe(b.id);
            expect((await call("GET", `/tasks/${randomUUID()}`, scoped)).status).toBe(404);
        });

        it("pages with cursors bound to the filters and reports tombstones", async () => {
            const project = await createProject("pg");
            const scoped = await context.createIntegration({ projectIds: [project.id] });
            for (let index = 0; index < 7; index++) {
                await createShot({ projectId: project.id, sceneNumber: (index % 3) + 1, shotCode: `PG-${index}` });
            }
            const seen: string[] = [];
            let cursor: string | null = null;
            let pages = 0;
            do {
                const page: CallResult = await call("GET", `/tasks?limit=3${cursor === null ? "" : `&cursor=${cursor}`}`, scoped);
                seen.push(...page.body.data.map((entry: { key: string }) => entry.key));
                cursor = page.body.page.nextCursor;
                pages += 1;
            } while (cursor !== null);
            expect(pages).toBe(3);
            expect(seen).toEqual(["PG-0", "PG-3", "PG-6", "PG-1", "PG-4", "PG-2", "PG-5"]);

            const first = await call("GET", "/tasks?limit=2&sort=-updatedAt", scoped);
            const second = await call("GET", `/tasks?limit=2&sort=-updatedAt&cursor=${first.body.page.nextCursor}`, scoped);
            const overlap = second.body.data.filter((entry: { id: string }) =>
                first.body.data.some((other: { id: string }) => other.id === entry.id)
            );
            expect(overlap).toEqual([]);
            expect(second.body.data).toHaveLength(2);
            // a cursor cannot be replayed against a different filter set or another credential
            const refiltered = await call(
                "GET",
                `/tasks?limit=2&sort=-updatedAt&status=claimed&cursor=${first.body.page.nextCursor}`,
                scoped
            );
            expect(refiltered.status).toBe(400);
            const foreign = await call("GET", `/tasks?limit=2&sort=-updatedAt&cursor=${first.body.page.nextCursor}`, integration);
            expect(foreign.status).toBe(400);

            const doomed = await createShot({ projectId: project.id, shotCode: "PG-GONE" });
            await context.database.delete(schema.shots).where(eq(schema.shots.id, doomed.id));
            const feed = await call("GET", "/tasks?include=deleted&limit=100", scoped);
            expect(feed.status).toBe(200);
            const tombstone = feed.body.data.find((entry: { id: string }) => entry.id === doomed.id);
            expect(tombstone).toMatchObject({ key: "PG-GONE", projectId: project.id });
            expect(tombstone.deletedAt).toBeTruthy();
            expect((await call("GET", "/tasks?include=deleted&sort=key", scoped)).status).toBe(400);
            const live = await call("GET", "/tasks?limit=100", scoped);
            expect(live.body.data.some((entry: { id: string }) => entry.id === doomed.id)).toBe(false);
            const paged = await call("GET", "/tasks?include=deleted&limit=3", scoped);
            expect(paged.body.page.hasMore).toBe(true);
            const rest = await call("GET", `/tasks?include=deleted&limit=3&cursor=${paged.body.page.nextCursor}`, scoped);
            expect(rest.status).toBe(200);
        });
    });

    describe("status transitions", () => {
        it("claims for an assignee, enforces If-Match and treats repeats as no-ops", async () => {
            await resetClaims();
            const shot = await createShot();
            const missingAssignee = await call("PUT", `/tasks/${shot.id}/status`, integration, { payload: { status: "claimed" } });
            expect(missingAssignee.status).toBe(422);
            const unknownProperty = await call("PUT", `/tasks/${shot.id}/status`, integration, {
                payload: { status: "claimed", surprise: true }
            });
            expect(unknownProperty.status).toBe(400);

            const stale = await call("PUT", `/tasks/${shot.id}/status`, integration, {
                payload: { status: "claimed", assigneeId: worker.record.id },
                headers: { "if-match": '"v99"' }
            });
            expect(stale.status).toBe(412);
            expect(stale.body.code).toBe("PRECONDITION_FAILED");

            const claimed = await call("PUT", `/tasks/${shot.shotCode}/status`, integration, {
                payload: { status: "claimed", assigneeId: worker.record.id },
                headers: { "if-match": '"v1"' }
            });
            expect(claimed.status).toBe(200);
            expect(claimed.body.data).toMatchObject({ status: "claimed", assignee: { id: worker.record.id } });
            expect(claimed.body.data.deadlineAt).toBeTruthy();
            expect(claimed.body.data.version).toBeGreaterThan(1);
            expect(claimed.headers.etag).toBe(`"v${claimed.body.data.version}"`);

            const again = await call("PUT", `/tasks/${shot.id}/status`, integration, {
                payload: { status: "claimed", assigneeId: worker.record.id }
            });
            expect(again.status).toBe(200);
            expect(again.body.data.version).toBe(claimed.body.data.version);

            const wrongPath = await call("PUT", `/tasks/${shot.id}/status`, integration, { payload: { status: "approved" } });
            expect(wrongPath.status).toBe(409);
            expect(wrongPath.body.code).toBe("INVALID_STATUS_TRANSITION");
            const other = await createShot();
            const secondClaim = await call("PUT", `/tasks/${other.id}/status`, integration, {
                payload: { status: "claimed", assigneeId: worker.record.id }
            });
            expect(secondClaim.status).toBe(409);
            expect(secondClaim.body.code).toBe("ACTIVE_CLAIM_EXISTS");

            const released = await call("PUT", `/tasks/${shot.id}/status`, integration, {
                payload: { status: "available", note: "Changed plans" }
            });
            expect(released.status).toBe(200);
            expect(released.body.data).toMatchObject({ status: "available", assignee: null });
        });

        it("requires If-Match when the client is configured for strict concurrency", async () => {
            await resetClaims();
            const strict = await context.createIntegration({ requireIfMatch: true });
            const shot = await createShot();
            const missing = await call("PUT", `/tasks/${shot.id}/status`, strict, {
                payload: { status: "claimed", assigneeId: worker.record.id }
            });
            expect(missing.status).toBe(428);
            expect(missing.body.code).toBe("PRECONDITION_REQUIRED");
            const ok = await call("PUT", `/tasks/${shot.id}/status`, strict, {
                payload: { status: "claimed", assigneeId: worker.record.id },
                headers: { "if-match": `"v${shot.version}"` }
            });
            expect(ok.status).toBe(200);
        });

        it("runs upload, preview, submit, revision and approval end to end", async () => {
            const shot = await claimedTask();

            const noPreview = await call("PUT", `/tasks/${shot.id}/status`, integration, {
                payload: { status: "submitted", note: "Too early" }
            });
            expect(noPreview.status).toBe(422);
            expect(noPreview.body.code).toBe("PREVIEW_REQUIRED");

            const video = await uploadFile(integration, "My Render (v1).mp4", "video/mp4", mp4);
            expect(video.status).toBe("ready");
            const attached = await call("POST", `/tasks/${shot.id}/previews`, integration, {
                payload: { uploadId: video.id, comment: "First pass" }
            });
            expect(attached.status).toBe(201);
            expect(attached.body.data).toMatchObject({ taskId: shot.id, kind: "video", contentType: "video/mp4", sizeBytes: mp4.length });
            expect(attached.body.data.url).toContain("https://storage.test/");
            expect(attached.headers.location).toBe(`/external/v1/tasks/${shot.id}/previews/${attached.body.data.id}`);
            expect(JSON.stringify(attached.body)).not.toContain("storageKey");

            const repeat = await call("POST", `/tasks/${shot.id}/previews`, integration, { payload: { uploadId: video.id } });
            expect(repeat.status).toBe(409);
            expect(repeat.body.code).toBe("UPLOAD_ALREADY_ATTACHED");

            const previews = await call("GET", `/tasks/${shot.id}/previews`, integration);
            expect(previews.body.data).toHaveLength(1);
            expect((await call("GET", `/tasks/${shot.id}/previews/${attached.body.data.id}`, integration)).status).toBe(200);
            const comments = await call("GET", `/tasks/${shot.id}/comments`, integration);
            expect(comments.body.data[0]).toMatchObject({ body: "First pass", source: "external" });
            expect(comments.body.data[0].attachments).toHaveLength(1);

            const submitted = await call("PUT", `/tasks/${shot.id}/status`, integration, {
                payload: { status: "submitted", note: "Ready for review" }
            });
            expect(submitted.status).toBe(200);
            expect(submitted.body.data.status).toBe("submitted");
            const [submission] = await context.database.select().from(schema.submissions).where(eq(schema.submissions.shotId, shot.id));
            expect(submission?.notes).toBe("Ready for review");
            const [previewRow] = await context.database.select().from(schema.taskPreviews).where(eq(schema.taskPreviews.shotId, shot.id));
            expect(submission?.videoKey).toBe(previewRow?.storageKey);

            // integrations (no user) can never review, even with the scope
            const asIntegration = await call("PUT", `/tasks/${shot.id}/status`, reviewIntegration, { payload: { status: "approved" } });
            expect(asIntegration.status).toBe(403);
            // a user-delegated credential still needs the review scope
            const noScope = await call("PUT", `/tasks/${shot.id}/status`, integration, {
                payload: { status: "approved" },
                headers: { "x-test-user": reviewer.record.id }
            });
            expect(noScope.status).toBe(403);
            expect(noScope.body.code).toBe("INSUFFICIENT_SCOPE");

            const noNote = await call("PUT", `/tasks/${shot.id}/status`, reviewIntegration, {
                payload: { status: "retake" },
                headers: { "x-test-user": reviewer.record.id }
            });
            expect(noNote.status).toBe(422);
            expect(noNote.body.code).toBe("NOTE_REQUIRED");
            const revision = await call("PUT", `/tasks/${shot.id}/status`, reviewIntegration, {
                payload: { status: "retake", note: "Tighten the timing" },
                headers: { "x-test-user": reviewer.record.id }
            });
            expect(revision.status).toBe(200);
            expect(revision.body.data.status).toBe("retake");
            const [reviewed] = await context.database.select().from(schema.submissions).where(eq(schema.submissions.shotId, shot.id));
            expect(reviewed).toMatchObject({ status: "revision_requested", supervisorNotes: "Tighten the timing" });

            const retakeListed = await call("GET", "/tasks?status=retake", integration);
            expect(retakeListed.body.data.map((entry: { id: string }) => entry.id)).toContain(shot.id);
            const claimedListed = await call("GET", "/tasks?status=claimed", integration);
            expect(claimedListed.body.data.map((entry: { id: string }) => entry.id)).not.toContain(shot.id);
            const projectAfterRevision = await call("GET", `/projects/${shot.projectId}`, integration);
            expect(projectAfterRevision.body.data.taskCounts.retake).toBeGreaterThanOrEqual(1);

            // second round with a fresh video, then approval
            const second = await uploadFile(integration, "render-v2.mp4", "video/mp4", mp4);
            await call("POST", `/tasks/${shot.id}/previews`, integration, { payload: { uploadId: second.id } });
            expect((await call("PUT", `/tasks/${shot.id}/status`, integration, { payload: { status: "submitted" } })).status).toBe(200);
            const approved = await call("PUT", `/tasks/${shot.id}/status`, reviewIntegration, {
                payload: { status: "approved" },
                headers: { "x-test-user": reviewer.record.id }
            });
            expect(approved.status).toBe(200);
            expect(approved.body.data).toMatchObject({ status: "approved", allowedTransitions: [] });

            // approval moved the video into the affirmed vault; previews follow it
            const rows = await context.database.select().from(schema.taskPreviews).where(eq(schema.taskPreviews.shotId, shot.id));
            const latest = rows.find((row) => row.fileName === "render-v2.mp4");
            expect(latest?.storageKey).toContain("/Submission Reviews/Affirmed/");
            const submissionRows = await context.database.select().from(schema.submissions).where(eq(schema.submissions.shotId, shot.id));
            expect(submissionRows.find((row) => row.status === "approved")?.videoKey).toBe(latest?.storageKey);
            const [upload] = await context.database
                .select()
                .from(schema.externalUploads)
                .where(eq(schema.externalUploads.id, latest!.uploadId));
            expect(upload?.storageKey).toBe(latest?.storageKey);
            const download = await call("GET", `/tasks/${shot.id}/previews/${latest!.id}`, integration);
            expect(download.body.data.url).toContain("Affirmed");

            const late = await uploadFile(integration, "late.png", "image/png", png);
            const closed = await call("POST", `/tasks/${shot.id}/previews`, integration, { payload: { uploadId: late.id } });
            expect(closed.status).toBe(409);
            expect(closed.body.code).toBe("INVALID_STATUS_TRANSITION");
        });

        it("lets a user-delegated credential claim only for itself", async () => {
            await resetClaims();
            const shot = await createShot();
            const foreign = await call("PUT", `/tasks/${shot.id}/status`, integration, {
                payload: { status: "claimed", assigneeId: reviewer.record.id },
                headers: { "x-test-user": worker.record.id }
            });
            expect(foreign.status).toBe(403);
            const ownClaim = await call("PUT", `/tasks/${shot.id}/status`, integration, {
                payload: { status: "claimed" },
                headers: { "x-test-user": worker.record.id }
            });
            expect(ownClaim.status).toBe(200);
            expect(ownClaim.body.data.assignee.id).toBe(worker.record.id);
            expect(ownClaim.body.data.allowedTransitions).toEqual(["available", "submitted"]);
            const mine = await call("GET", "/tasks?assignee=me&status=claimed", integration, {
                headers: { "x-test-user": worker.record.id }
            });
            expect(mine.body.data.map((entry: { id: string }) => entry.id)).toEqual([shot.id]);
        });
    });

    describe("idempotency", () => {
        it("replays the first response and rejects a changed payload", async () => {
            const shot = await createShot();
            const key = `idem-${randomUUID()}`;
            const headers = { "idempotency-key": key };
            const first = await call("POST", `/tasks/${shot.id}/comments`, integration, { payload: { body: "Once only" }, headers });
            expect(first.status).toBe(201);
            expect(first.headers["idempotent-replayed"]).toBeUndefined();
            const replay = await call("POST", `/tasks/${shot.id}/comments`, integration, { payload: { body: "Once only" }, headers });
            expect(replay.status).toBe(201);
            expect(replay.headers["idempotent-replayed"]).toBe("true");
            expect(replay.body.data.id).toBe(first.body.data.id);
            const conflict = await call("POST", `/tasks/${shot.id}/comments`, integration, { payload: { body: "Different" }, headers });
            expect(conflict.status).toBe(422);
            expect(conflict.body.code).toBe("IDEMPOTENCY_KEY_REUSED");
            const comments = await call("GET", `/tasks/${shot.id}/comments`, integration);
            expect(comments.body.data).toHaveLength(1);
            const invalid = await call("POST", `/tasks/${shot.id}/comments`, integration, {
                payload: { body: "x" },
                headers: { "idempotency-key": "short" }
            });
            expect(invalid.status).toBe(422);
        });

        it("replays status changes too", async () => {
            await resetClaims();
            const shot = await createShot();
            const headers = { "idempotency-key": `idem-${randomUUID()}` };
            const payload = { status: "claimed", assigneeId: worker.record.id };
            const first = await call("PUT", `/tasks/${shot.id}/status`, integration, { payload, headers });
            const replay = await call("PUT", `/tasks/${shot.id}/status`, integration, { payload, headers });
            expect(first.status).toBe(200);
            expect(replay.headers["idempotent-replayed"]).toBe("true");
            expect(replay.body).toEqual(first.body);
        });
    });

    describe("comments", () => {
        it("creates, lists, pages and attributes comments", async () => {
            const shot = await createShot();
            const created = await call("POST", `/tasks/${shot.id}/comments`, integration, {
                payload: { body: "Via the pipeline tool", onBehalfOf: { externalId: "u-77", displayName: "Jane Doe" } }
            });
            expect(created.status).toBe(201);
            expect(created.body.data.author).toMatchObject({
                type: "integration",
                displayName: "Test Integration",
                onBehalfOf: { externalId: "u-77", displayName: "Jane Doe" }
            });
            expect(created.headers.location).toBe(`/external/v1/tasks/${shot.id}/comments/${created.body.data.id}`);
            for (const body of ["Second", "Third"]) {
                await call("POST", `/tasks/${shot.id}/comments`, integration, { payload: { body } });
            }
            const first = await call("GET", `/tasks/${shot.shotCode}/comments?limit=2`, integration);
            expect(first.body.data.map((entry: { body: string }) => entry.body)).toEqual(["Via the pipeline tool", "Second"]);
            const next = await call("GET", `/tasks/${shot.id}/comments?limit=2&cursor=${first.body.page.nextCursor}`, integration);
            expect(next.body.data.map((entry: { body: string }) => entry.body)).toEqual(["Third"]);
            expect(next.body.page).toMatchObject({ hasMore: false, nextCursor: null });
            expect((await call("GET", `/tasks/${shot.id}/comments/${created.body.data.id}`, integration)).body.data.body).toBe(
                "Via the pipeline tool"
            );
            expect((await call("GET", `/tasks/${shot.id}/comments/${randomUUID()}`, integration)).status).toBe(404);
            expect((await call("GET", `/tasks/${shot.id}`, integration)).body.data.commentCount).toBe(3);

            const person = await call("POST", `/tasks/${shot.id}/comments`, integration, {
                payload: { body: "As a person" },
                headers: { "x-test-user": worker.record.id }
            });
            expect(person.body.data.author).toMatchObject({ type: "user", id: worker.record.id });
        });

        it("rejects control characters, empty bodies and unknown properties", async () => {
            const shot = await createShot();
            const post = (payload: unknown): Promise<CallResult> => call("POST", `/tasks/${shot.id}/comments`, integration, { payload });
            expect((await post({ body: "bad\u0007bell" })).status).toBe(400);
            expect((await post({ body: "" })).status).toBe(400);
            expect((await post({ body: "ok", extra: 1 })).status).toBe(400);
            expect((await post({ body: "line one\nline two\ttabbed" })).status).toBe(201);
        });

        it("attaches ready uploads once, and only on claimed or submitted tasks", async () => {
            const available = await createShot();
            const image = await uploadFile(integration, "ref.png", "image/png", png);
            const early = await call("POST", `/tasks/${available.id}/comments`, integration, {
                payload: { body: "see", attachmentUploadIds: [image.id] }
            });
            expect(early.status).toBe(409);
            const shot = await claimedTask();
            const comment = await call("POST", `/tasks/${shot.id}/comments`, integration, {
                payload: { body: "see attached", attachmentUploadIds: [image.id] }
            });
            expect(comment.status).toBe(201);
            expect(comment.body.data.attachments).toHaveLength(1);
            expect(comment.body.data.attachments[0]).toMatchObject({ kind: "image", commentId: comment.body.data.id });
            const reuse = await call("POST", `/tasks/${shot.id}/comments`, integration, {
                payload: { body: "again", attachmentUploadIds: [image.id] }
            });
            expect(reuse.status).toBe(409);
            expect(reuse.body.code).toBe("UPLOAD_ALREADY_ATTACHED");
            const noFiles = await context.createIntegration({ scopes: ["tasks:read", "comments:write"] });
            const denied = await call("POST", `/tasks/${shot.id}/comments`, noFiles, {
                payload: { body: "x", attachmentUploadIds: [randomUUID()] }
            });
            expect(denied.status).toBe(403);
        });
    });

    describe("uploads", () => {
        it("verifies and rejects uploads", async () => {
            const wrongMagic = await uploadFile(integration, "fake.png", "image/png", Buffer.from("this is not a png at all, honest"));
            expect(wrongMagic).toMatchObject({ status: "rejected", reason: "content_type_mismatch" });
            const shot = await claimedTask();
            const attachRejected = await call("POST", `/tasks/${shot.id}/previews`, integration, { payload: { uploadId: wrongMagic.id } });
            expect(attachRejected.status).toBe(422);
            expect(attachRejected.body.code).toBe("UPLOAD_REJECTED");

            const badSize = await uploadFile(integration, "short.png", "image/png", png, { declaredSize: png.length + 5 });
            expect(badSize).toMatchObject({ status: "rejected", reason: "size_mismatch" });
            const badHash = await uploadFile(integration, "hash.png", "image/png", png, { sha256: "0".repeat(64) });
            expect(badHash).toMatchObject({ status: "rejected", reason: "checksum_mismatch" });
            const eicar = Buffer.concat([
                png,
                Buffer.from("X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*", "latin1")
            ]);
            expect(await uploadFile(integration, "eicar.png", "image/png", eicar)).toMatchObject({
                status: "rejected",
                reason: "malware_detected"
            });
            const good = await uploadFile(integration, "good.png", "image/png", png, {
                sha256: createHash("sha256").update(png).digest("hex")
            });
            expect(good.status).toBe("ready");

            const pending = await call("POST", "/uploads", integration, {
                payload: { fileName: "later.png", contentType: "image/png", sizeBytes: 10 }
            });
            const notReady = await call("POST", `/tasks/${shot.id}/previews`, integration, { payload: { uploadId: pending.body.data.id } });
            expect(notReady.status).toBe(409);
            expect(notReady.body.code).toBe("UPLOAD_NOT_READY");
            const notSent = await call("POST", `/uploads/${pending.body.data.id}/complete`, integration);
            expect(notSent.status).toBe(422);
            expect(notSent.body.code).toBe("UPLOAD_MISSING");
            const stillPending = await call("GET", `/uploads/${pending.body.data.id}`, integration);
            expect(stillPending.body.data).toMatchObject({ status: "pending" });
            expect(stillPending.body.data.upload.url).toContain("https://storage.test/");
        });

        it("validates the request and isolates sessions between principals", async () => {
            const create = (payload: unknown): Promise<CallResult> => call("POST", "/uploads", integration, { payload });
            const unsupported = await create({ fileName: "tool.exe", contentType: "application/x-msdownload", sizeBytes: 10 });
            expect(unsupported.status).toBe(422);
            expect(unsupported.body.code).toBe("UNSUPPORTED_MEDIA_TYPE");
            expect((await create({ fileName: "scene.blend", contentType: "application/octet-stream", sizeBytes: 10 })).status).toBe(422);
            expect((await create({ fileName: "movie.exe", contentType: "video/mp4", sizeBytes: 10 })).status).toBe(422);
            const huge = await create({ fileName: "big.mp4", contentType: "video/mp4", sizeBytes: 5_000_000_000 });
            expect(huge.status).toBe(413);
            expect(huge.body.code).toBe("PAYLOAD_TOO_LARGE");
            expect((await create({ fileName: "a.png", contentType: "image/png", sizeBytes: 0 })).status).toBe(400);

            const mine = await create({ fileName: "../../etc/passwd.png", contentType: "image/png", sizeBytes: 10 });
            expect(mine.status).toBe(201);
            expect(mine.body.data.fileName).toBe("passwd.png");
            expect((await call("GET", `/uploads/${mine.body.data.id}`, reviewIntegration)).status).toBe(404);
            expect((await call("POST", `/uploads/${mine.body.data.id}/complete`, reviewIntegration)).status).toBe(404);
        });

        it("expires unattached uploads and deletes their bytes", async () => {
            const stale = await call("POST", "/uploads", integration, {
                payload: { fileName: "stale.png", contentType: "image/png", sizeBytes: png.length }
            });
            const [row] = await context.database
                .select()
                .from(schema.externalUploads)
                .where(eq(schema.externalUploads.id, stale.body.data.id));
            context.storage.store(StorageBucket.Deliverables, row!.storageKey, png.length, "image/png", png);
            await context.database
                .update(schema.externalUploads)
                .set({ expiresAt: new Date(Date.now() - 1000) })
                .where(eq(schema.externalUploads.id, row!.id));
            expect((await call("GET", `/uploads/${row!.id}`, integration)).body.data.status).toBe("expired");
            expect(await context.services.external.uploads.expireUploads()).toBeGreaterThanOrEqual(1);
            expect(await context.storage.getMetadata(StorageBucket.Deliverables, row!.storageKey)).toBeNull();
            const [after] = await context.database.select().from(schema.externalUploads).where(eq(schema.externalUploads.id, row!.id));
            expect(after?.status).toBe("expired");
        });
    });

    describe("webhooks", () => {
        it("blocks unsafe targets", async () => {
            for (const url of [
                "http://hooks.example.test/in",
                "https://127.0.0.1/in",
                "https://[::1]/in",
                "https://169.254.169.254/latest/meta-data",
                "https://10.1.2.3/in",
                "https://localhost/in",
                "https://hooks.local/in",
                "https://user:pass@hooks.example.test/in",
                "https://evil.example.test/in",
                "https://hooks.example.test:22/in",
                "ftp://hooks.example.test/in",
                "not a url"
            ]) {
                const response = await call("POST", "/webhooks", integration, { payload: { url, events: ["task.updated"] } });
                expect(response.status, url).toBe(422);
            }
            expect(isBlockedAddress("::ffff:127.0.0.1")).toBe(true);
            expect(isBlockedAddress("::ffff:7f00:1")).toBe(true);
            expect(isBlockedAddress("::ffff:93.184.216.34")).toBe(false);
            expect(isBlockedAddress("172.31.0.1")).toBe(true);
            expect(isBlockedAddress("fd00::1")).toBe(true);
            expect(isBlockedAddress("93.184.216.34")).toBe(false);
            await expect(assertSafeWebhookUrl("https://hooks.example.test/x", () => Promise.resolve(["192.168.1.1"]))).rejects.toThrow();
            await expect(
                assertSafeWebhookUrl("https://hooks.example.test/x", () => Promise.resolve(["93.184.216.34", "10.0.0.1"]))
            ).rejects.toThrow();
            const ok = await call("POST", "/webhooks", integration, {
                payload: { url: "https://hooks.example.test/in", events: ["task.updated"] }
            });
            expect(ok.status).toBe(201);
            const moved = await call("PATCH", `/webhooks/${ok.body.data.id}`, integration, { payload: { url: "https://127.0.0.1/steal" } });
            expect(moved.status).toBe(422);
            expect((await call("DELETE", `/webhooks/${ok.body.data.id}`, integration)).status).toBe(204);
        });

        it("signs deliveries, retries with backoff and keeps a log", async () => {
            await resetClaims();
            const hooked = await context.createIntegration({ scopes: ["catalog:read", "tasks:read", "tasks:write", "comments:write"] });
            const created = await call("POST", "/webhooks", hooked, {
                payload: { url: "https://hooks.example.test/in", events: ["task.status_changed", "comment.created"] }
            });
            expect(created.status).toBe(201);
            const secret = created.body.data.secret as string;
            expect(secret).toMatch(/^whsec_/u);
            const listed = await call("GET", "/webhooks", hooked);
            expect(listed.body.data[0].secret).toBeUndefined();
            expect((await call("GET", `/webhooks/${created.body.data.id}`, hooked)).body.data.secret).toBeUndefined();
            expect((await call("GET", `/webhooks/${created.body.data.id}`, integration)).status).toBe(404);

            // a client that cannot see the project never gets the event
            const other = await createProject("wh");
            const blind = await context.createIntegration({ projectIds: [other.id] });
            await call("POST", "/webhooks", blind, {
                payload: { url: "https://hooks.example.test/blind", events: ["task.status_changed"] }
            });

            sent.length = 0;
            webhookStatus = 500;
            const shot = await createShot();
            await call("PUT", `/tasks/${shot.id}/status`, hooked, { payload: { status: "claimed", assigneeId: worker.record.id } });
            await call("POST", `/tasks/${shot.id}/comments`, hooked, { payload: { body: "Webhook me" } });
            await context.services.external.runMaintenance();
            const deliveries = sent.filter((request) => request.url === "https://hooks.example.test/in");
            expect(deliveries.map((request) => request.headers["X-Stairway-Event"]).sort()).toEqual([
                "comment.created",
                "task.status_changed"
            ]);
            expect(sent.some((request) => request.url.endsWith("/blind"))).toBe(false);

            const statusDelivery = deliveries.find((request) => request.headers["X-Stairway-Event"] === "task.status_changed")!;
            const timestamp = Number(statusDelivery.headers["X-Stairway-Timestamp"]);
            const expected = `v1=${createHmac("sha256", secret).update(`${timestamp}.${statusDelivery.body}`).digest("hex")}`;
            expect(statusDelivery.headers["X-Stairway-Signature"]).toBe(expected);
            expect(Math.abs(timestamp - Date.now() / 1000)).toBeLessThan(30);
            const envelope = JSON.parse(statusDelivery.body);
            expect(envelope).toMatchObject({
                type: "task.status_changed",
                data: { from: "available", to: "claimed", task: { id: shot.id, key: shot.shotCode, status: "claimed" } }
            });
            expect(JSON.stringify(envelope)).not.toMatch(/storage|discord/iu);

            // failures back off instead of retrying immediately
            const log = await call("GET", `/webhooks/${created.body.data.id}/deliveries`, hooked);
            expect(log.body.data).toHaveLength(2);
            expect(
                log.body.data.every((entry: { status: string; attempts: number }) => entry.status === "pending" && entry.attempts === 1)
            ).toBe(true);
            expect(log.body.data[0].lastError).toContain("500");
            sent.length = 0;
            await context.services.external.runMaintenance();
            expect(sent).toHaveLength(0);

            webhookStatus = 200;
            // A past time with microseconds, which a JavaScript Date cannot hold. Postgres writes such values for now().
            await context.database
                .update(schema.webhookDeliveries)
                .set({ nextAttemptAt: sql`now() - interval '1.000123 seconds'` })
                .where(eq(schema.webhookDeliveries.subscriptionId, created.body.data.id));
            await context.services.external.runMaintenance();
            expect(sent).toHaveLength(2);
            const after = await call("GET", `/webhooks/${created.body.data.id}/deliveries?limit=1`, hooked);
            expect(after.body.page.hasMore).toBe(true);
            const rest = await call(
                "GET",
                `/webhooks/${created.body.data.id}/deliveries?limit=1&cursor=${after.body.page.nextCursor}`,
                hooked
            );
            for (const entry of [after.body.data[0], rest.body.data[0]]) {
                expect(entry).toMatchObject({ status: "delivered", attempts: 2 });
            }
            const subscription = await call("GET", `/webhooks/${created.body.data.id}`, hooked);
            expect(subscription.body.data.consecutiveFailures).toBe(0);
        });

        it("emits events for first-party changes and preview attachments", async () => {
            const hooked = await context.createIntegration({ scopes: ["tasks:read", "tasks:write", "files:write"] });
            const subscribed = await call("POST", "/webhooks", hooked, {
                payload: { url: "https://hooks.example.test/first-party", events: ["task.updated", "preview.attached"] }
            });
            const shot = await claimedTask();
            sent.length = 0;
            const image = await uploadFile(hooked, "frame.png", "image/png", png);
            await call("POST", `/tasks/${shot.id}/previews`, hooked, { payload: { uploadId: image.id } });
            await context.services.shotsService.update(shot.id, { title: "Renamed on the web" });
            // first-party events reach the outbox asynchronously through the notifier tap
            await vi.waitFor(async () => {
                const queued = await context.database
                    .select()
                    .from(schema.webhookDeliveries)
                    .where(eq(schema.webhookDeliveries.subscriptionId, subscribed.body.data.id));
                expect(queued).toHaveLength(2);
            });
            await context.services.external.runMaintenance();
            const events = sent
                .filter((request) => request.url.endsWith("/first-party"))
                .map((request) => request.headers["X-Stairway-Event"]);
            expect(events.sort()).toEqual(["preview.attached", "task.updated"]);
        });
    });

    describe("entities, task actions, and effective permissions", () => {
        it("manages entity hierarchy, syncs scenes/shots, emits entity.updated, and records tombstones", async () => {
            const entityClient = await context.createIntegration({
                scopes: ["catalog:read", "entities:write", "tasks:read", "tasks:write"],
                requireIfMatch: true
            });
            const webhookSub = await call("POST", "/webhooks", entityClient, {
                payload: { url: "https://hooks.example.test/entities", events: ["entity.updated"] }
            });
            expect(webhookSub.status).toBe(201);

            const types = await call("GET", "/entity-types", entityClient);
            expect(types.status).toBe(200);
            const typeIds = types.body.data.map((t: { id: string }) => t.id);
            expect(typeIds).toEqual(expect.arrayContaining(["sequence", "shot", "character", "prop", "environment"]));
            expect(typeIds).not.toContain("episode");

            const project = await createProject("ent");

            const rejectedEpisode = await call("POST", `/projects/${project.id}/entities`, entityClient, {
                payload: { type: "episode", name: "EP01" }
            });
            expect(rejectedEpisode.status).toBe(422);

            // integration without entities:write gets 403
            const forbidden = await call("POST", `/projects/${project.id}/entities`, integration, {
                payload: { type: "character", name: "Hero" }
            });
            expect(forbidden.status).toBe(403);
            expect(forbidden.body.code).toBe("INSUFFICIENT_SCOPE");

            const sequence = await call("POST", `/projects/${project.id}/entities`, entityClient, {
                payload: { type: "sequence", name: "Scene 1" },
                headers: { "idempotency-key": "ent-create-seq01-123456" }
            });
            expect(sequence.status).toBe(201);

            const replay = await call("POST", `/projects/${project.id}/entities`, entityClient, {
                payload: { type: "sequence", name: "Scene 1" },
                headers: { "idempotency-key": "ent-create-seq01-123456" }
            });
            expect(replay.status).toBe(201);
            expect(replay.body.data.id).toBe(sequence.body.data.id);

            const shotEnt = await call("POST", `/projects/${project.id}/entities`, entityClient, {
                payload: { type: "shot", name: "SH010", parentId: sequence.body.data.id }
            });
            expect(shotEnt.status).toBe(201);

            // character cannot be nested under shot
            const badHierarchy = await call("POST", `/projects/${project.id}/entities`, entityClient, {
                payload: { type: "character", name: "BadChild", parentId: shotEnt.body.data.id }
            });
            expect(badHierarchy.status).toBe(422);

            const hero = await call("POST", `/projects/${project.id}/entities`, entityClient, {
                payload: { type: "character", name: "Hero", description: "Main protagonist", data: { rigVersion: 2 } }
            });
            expect(hero.status).toBe(201);

            // duplicate sibling name in same project/parent conflicts
            const dup = await call("POST", `/projects/${project.id}/entities`, entityClient, {
                payload: { type: "character", name: "Hero" }
            });
            expect(dup.status).toBe(409);

            // PATCH enforces If-Match and emits entity.updated
            const missingMatch = await call("PATCH", `/entities/${hero.body.data.id}`, entityClient, {
                payload: { description: "Updated" }
            });
            expect(missingMatch.status).toBe(428);

            const patched = await call("PATCH", `/entities/${hero.body.data.id}`, entityClient, {
                payload: { description: "Updated hero rig" },
                headers: { "if-match": hero.headers.etag as string }
            });
            expect(patched.status).toBe(200);
            expect(patched.body.data.version).toBe(2);

            // entity tasks work without scenes (sceneNumber = null) and include internal post-production types
            const assetTask = await call("POST", `/entities/${hero.body.data.id}/tasks`, entityClient, {
                payload: { taskType: ShotType.Modelling3d, title: "Hero Sculpt" }
            });
            expect(assetTask.status).toBe(201);
            expect(assetTask.body.data.sceneNumber).toBeNull();
            expect(assetTask.body.data.entity).toMatchObject({ id: hero.body.data.id, type: "character", name: "Hero" });

            const editTask = await call("POST", `/entities/${shotEnt.body.data.id}/tasks`, entityClient, {
                payload: { taskType: ShotType.VideoEditing, key: "SH010-EDIT", title: "SH010 Edit" }
            });
            expect(editTask.status).toBe(201);
            expect(editTask.body.data.allowedActions).toContain("assign");

            const treeTasks = await call("GET", `/entities/${sequence.body.data.id}/tasks?includeDescendants=true`, entityClient);
            expect(treeTasks.status).toBe(200);
            expect(treeTasks.body.data.map((t: { id: string }) => t.id)).toContain(editTask.body.data.id);

            const byEntityFilter = await call("GET", `/tasks?entityId=${hero.body.data.id}`, entityClient);
            expect(byEntityFilter.body.data.map((t: { id: string }) => t.id)).toEqual([assetTask.body.data.id]);

            // first-party grab-box shot syncs sequence + shot entities and leaves tombstone on delete
            const syncedShot = await createShot({ projectId: project.id, sceneNumber: 12, shotCode: "SC12-SYNC" });
            expect(syncedShot.entityId).not.toBeNull();
            const syncedEntity = await call("GET", `/entities/${syncedShot.entityId}`, entityClient);
            expect(syncedEntity.status).toBe(200);
            expect(syncedEntity.body.data).toMatchObject({ type: "shot", name: "SC12-SYNC" });

            await context.services.shotsService.delete(syncedShot.id);
            const afterShotDelete = await call("GET", `/entities/${syncedShot.entityId}`, entityClient);
            expect(afterShotDelete.status).toBe(200);
            expect(afterShotDelete.body.data.taskCount).toBe(0);

            await context.database.delete(schema.entities).where(eq(schema.entities.id, syncedShot.entityId!));
            const withDeleted = await call("GET", `/projects/${project.id}/entities?include=deleted&sort=updatedAt`, entityClient);
            expect(
                withDeleted.body.data.some(
                    (entry: { id: string; deletedAt?: string }) => entry.id === syncedShot.entityId && entry.deletedAt
                )
            ).toBe(true);

            // DELETE /entities/:id enforces scopes, roles, If-Match, dependency conflicts, records tombstone, and emits entity.updated
            const prop = await call("POST", `/projects/${project.id}/entities`, entityClient, {
                payload: { type: "prop", name: "Crate" }
            });
            expect(prop.status).toBe(201);

            expect((await call("DELETE", `/entities/${prop.body.data.id}`, integration)).status).toBe(403);
            const sandboxEntityClient = await context.createIntegration({
                scopes: ["catalog:read", "entities:write"]
            });
            await context.database
                .update(schema.integrationClients)
                .set({ isSandbox: true })
                .where(eq(schema.integrationClients.id, sandboxEntityClient.client.id));
            expect((await call("DELETE", `/entities/${prop.body.data.id}`, sandboxEntityClient)).status).toBe(403);
            expect(
                (await call("DELETE", `/entities/${prop.body.data.id}`, entityClient, { headers: { "x-test-user": worker.record.id } }))
                    .status
            ).toBe(403);
            expect((await call("DELETE", `/entities/${prop.body.data.id}`, entityClient)).status).toBe(428);
            expect(
                (await call("DELETE", `/entities/${prop.body.data.id}`, entityClient, { headers: { "if-match": '"v99"' } })).status
            ).toBe(412);
            expect(
                (
                    await call("DELETE", `/entities/${sequence.body.data.id}`, entityClient, {
                        headers: { "if-match": sequence.headers.etag as string }
                    })
                ).status
            ).toBe(409);
            expect(
                (
                    await call("DELETE", `/entities/${hero.body.data.id}`, entityClient, {
                        headers: { "if-match": patched.headers.etag as string }
                    })
                ).status
            ).toBe(409);

            sent.length = 0;
            const deletedProp = await call("DELETE", `/entities/${prop.body.data.id}`, entityClient, {
                headers: { "if-match": prop.headers.etag as string }
            });
            expect(deletedProp.status).toBe(204);
            expect((await call("GET", `/entities/${prop.body.data.id}`, entityClient)).status).toBe(404);

            const afterApiDelete = await call("GET", `/projects/${project.id}/entities?include=deleted&sort=updatedAt`, entityClient);
            expect(
                afterApiDelete.body.data.some(
                    (entry: { id: string; deletedAt?: string }) => entry.id === prop.body.data.id && entry.deletedAt
                )
            ).toBe(true);

            await context.services.external.runMaintenance();
            expect(
                sent.some(
                    (req) =>
                        req.url.endsWith("/entities") &&
                        req.headers["X-Stairway-Event"] === "entity.updated" &&
                        JSON.parse(req.body).data.action === "deleted" &&
                        JSON.parse(req.body).data.entity.id === prop.body.data.id
                )
            ).toBe(true);
        });

        it("supports explicit /claim, /assign, /release, /submit, /approve, /request-revision and task.assigned webhook", async () => {
            await resetClaims();
            const entityClient = await context.createIntegration({
                scopes: ["catalog:read", "entities:write", "tasks:read", "tasks:write", "tasks:review", "files:write"]
            });
            const assignedSub = await call("POST", "/webhooks", entityClient, {
                payload: { url: "https://hooks.example.test/assign", events: ["task.assigned"] }
            });
            expect(assignedSub.status).toBe(201);

            const videoEditor = await context.createUser(Role.Contributor, { specialties: [Specialty.VideoEditor] });
            const project = await createProject("act");
            const shotEntity = await call("POST", `/projects/${project.id}/entities`, entityClient, {
                payload: { type: "shot", name: "SC20-010" }
            });
            const internalTask = await call("POST", `/entities/${shotEntity.body.data.id}/tasks`, entityClient, {
                payload: { taskType: ShotType.VideoEditing, key: "SC20-EDIT", difficulty: DifficultyTier.Easy }
            });
            expect(internalTask.status).toBe(201);

            // contributor cannot use /assign for another user
            const badAssign = await call("POST", `/tasks/${internalTask.body.data.id}/assign`, integration, {
                headers: { "x-test-user": worker.record.id },
                payload: { assigneeId: videoEditor.record.id }
            });
            expect(badAssign.status).toBe(403);

            // integration assigns internal video editing task to VideoEditor -> task.assigned webhook
            sent.length = 0;
            const assigned = await call("POST", `/tasks/${internalTask.body.data.id}/assign`, entityClient, {
                payload: { assigneeId: videoEditor.record.id, note: "Assigned via Clustta" }
            });
            expect(assigned.status).toBe(200);
            expect(assigned.body.data).toMatchObject({ status: ShotStatus.Claimed, assignee: { id: videoEditor.record.id } });
            await context.services.external.runMaintenance();
            expect(sent.some((req) => req.url.endsWith("/assign") && req.headers["X-Stairway-Event"] === "task.assigned")).toBe(true);

            // unassign returns to pool
            const unassigned = await call("POST", `/tasks/${internalTask.body.data.id}/assign`, entityClient, {
                payload: { assigneeId: null }
            });
            expect(unassigned.status).toBe(200);
            expect(unassigned.body.data.status).toBe(ShotStatus.Available);

            // user-delegated OIDC action sequence on Grab-Box task: /claim -> /release -> /claim -> /submit -> /request-revision -> /submit -> /approve
            const animTask = await createShot({ projectId: project.id, shotCode: "SC20-ANIM" });
            const claimed = await call("POST", `/tasks/${animTask.id}/claim`, entityClient, {
                headers: { "x-test-user": worker.record.id }
            });
            expect(claimed.status).toBe(200);
            expect(claimed.body.data.status).toBe(ShotStatus.Claimed);

            const released = await call("POST", `/tasks/${animTask.id}/release`, entityClient, {
                headers: { "x-test-user": worker.record.id },
                payload: { note: "Stepping back" }
            });
            expect(released.status).toBe(200);
            expect(released.body.data.status).toBe(ShotStatus.Available);

            await call("POST", `/tasks/${animTask.id}/claim`, entityClient, { headers: { "x-test-user": worker.record.id } });
            const video = await uploadFile(entityClient, "pass1.mp4", "video/mp4", mp4, {
                headers: { "x-test-user": worker.record.id }
            });
            const attached = await call("POST", `/tasks/${animTask.id}/previews`, entityClient, {
                headers: { "x-test-user": worker.record.id },
                payload: { uploadId: video.id }
            });
            expect(attached.status).toBe(201);

            const submitted = await call("POST", `/tasks/${animTask.id}/submit`, entityClient, {
                headers: { "x-test-user": worker.record.id },
                payload: { note: "Pass 1 ready" }
            });
            expect(submitted.status).toBe(200);
            expect(submitted.body.data.status).toBe(ShotStatus.Submitted);

            // contributor cannot approve
            const contribApprove = await call("POST", `/tasks/${animTask.id}/approve`, entityClient, {
                headers: { "x-test-user": worker.record.id }
            });
            expect(contribApprove.status).toBe(403);

            const animSup = await context.createUser(Role.Supervisor, { specialties: [Specialty.AnimationSupervisor] });
            const revision = await call("POST", `/tasks/${animTask.id}/request-revision`, entityClient, {
                headers: { "x-test-user": animSup.record.id },
                payload: { note: "Adjust arc on frame 12" }
            });
            expect(revision.status).toBe(200);
            expect(revision.body.data).toMatchObject({ status: TaskStatus.Retake, latestReviewNote: "Adjust arc on frame 12" });

            const releasedRetake = await call("POST", `/tasks/${animTask.id}/release`, entityClient, {
                headers: { "x-test-user": worker.record.id },
                payload: { note: "Stepping away during revision" }
            });
            expect(releasedRetake.status).toBe(200);
            expect(releasedRetake.body.data.status).toBe(TaskStatus.Available);

            // claiming after releasing an earlier revision starts fresh as claimed, not stale retake
            const reclaimed = await call("POST", `/tasks/${animTask.id}/claim`, entityClient, {
                headers: { "x-test-user": worker.record.id }
            });
            expect(reclaimed.status).toBe(200);
            expect(reclaimed.body.data.status).toBe(TaskStatus.Claimed);

            const video2 = await uploadFile(entityClient, "pass2.mp4", "video/mp4", mp4, {
                headers: { "x-test-user": worker.record.id }
            });
            await call("POST", `/tasks/${animTask.id}/previews`, entityClient, {
                headers: { "x-test-user": worker.record.id },
                payload: { uploadId: video2.id }
            });
            await call("POST", `/tasks/${animTask.id}/submit`, entityClient, {
                headers: { "x-test-user": worker.record.id },
                payload: { note: "Fixed arc" }
            });
            const approved = await call("POST", `/tasks/${animTask.id}/approve`, entityClient, {
                headers: { "x-test-user": animSup.record.id },
                payload: { note: "LGTM" }
            });
            expect(approved.status).toBe(200);
            expect(approved.body.data.status).toBe(ShotStatus.Approved);
        });

        it("resolves 4-layer project permissions, overrides (Deny > Allow), and enriches /whoami", async () => {
            await resetClaims();
            const soundSup = await context.createUser(Role.Supervisor, { specialties: [Specialty.SoundSupervisor] });
            const editor = await context.createUser(Role.Contributor, { specialties: [Specialty.VideoEditor] });
            const project = await createProject("perms");
            const shot = await createShot({ projectId: project.id, shotCode: "SC30-PERM" });

            // before signing CLA, canAct is false so effectiveDepartments is cleared
            const beforeCla = await call("GET", `/projects/${project.id}/permissions/effective`, integration, {
                headers: { "x-test-user": editor.record.id }
            });
            expect(beforeCla.status).toBe(200);
            expect(beforeCla.body.data).toMatchObject({
                canAct: false,
                claSigned: false,
                inheritedDepartments: ["post-production"],
                effectiveDepartments: []
            });

            await context.signCla(editor);
            await context.signCla(soundSup);

            // whoami includes role, specialties, isBlacklisted, departmentSlugs
            const whoami = await call("GET", "/whoami", integration, {
                headers: { "x-test-user": soundSup.record.id }
            });
            expect(whoami.status).toBe(200);
            expect(whoami.body.data.user).toMatchObject({
                id: soundSup.record.id,
                role: Role.Supervisor,
                specialties: [Specialty.SoundSupervisor],
                isBlacklisted: false,
                departmentSlugs: ["post-production"]
            });

            // claim links active task & synced entity IDs
            await call("PUT", `/tasks/${shot.id}/status`, integration, {
                payload: { status: "claimed", assigneeId: worker.record.id }
            });
            await context.signCla(worker);

            // admin sets per-project override: grant assets + canAssignAssets, deny post-production (Deny beats Allow)
            const projectsRes = await context.application.inject({
                method: "GET",
                url: "/api/v1/projects",
                headers: reviewer.headers
            });
            expect(projectsRes.statusCode).toBe(200);
            expect(projectsRes.json<{ data: { id: string }[] }>().data.some((p) => p.id === project.id)).toBe(true);

            const putOverride = await context.application.inject({
                method: "PUT",
                url: `/api/v1/projects/${project.id}/permissions/overrides/${editor.record.id}`,
                headers: reviewer.headers,
                payload: {
                    canAssignAssets: true,
                    canUpload: false,
                    grantDepartments: ["assets", "post-production"],
                    denyDepartments: ["post-production"],
                    grantAssetIds: ["asset-1"],
                    denyAssetIds: ["asset-2"],
                    notes: "Test override"
                }
            });
            expect(putOverride.statusCode).toBe(200);

            // non-supervisor OIDC user cannot inspect someone else's permissions
            const forbiddenInspect = await call(
                "GET",
                `/projects/${project.id}/permissions/effective?userId=${editor.record.id}`,
                integration,
                {
                    headers: { "x-test-user": worker.record.id }
                }
            );
            expect(forbiddenInspect.status).toBe(403);

            // machine credential and supervisor can inspect editor's resolved permissions
            const resolved = await call("GET", `/projects/${project.id}/permissions/effective?userId=${editor.record.id}`, integration);
            expect(resolved.status).toBe(200);
            expect(resolved.body.data).toMatchObject({
                canAct: true,
                claSigned: true,
                inheritedDepartments: ["post-production"],
                effectiveDepartments: ["assets"],
                deniedDepartments: ["post-production"],
                grantAssetIds: ["asset-1"],
                denyAssetIds: ["asset-2"],
                capabilities: {
                    canAssignAssets: true,
                    canUpload: false,
                    canDownload: true
                }
            });

            // delete override resets back to inherited post-production
            const deletedOverride = await context.application.inject({
                method: "DELETE",
                url: `/api/v1/projects/${project.id}/permissions/overrides/${editor.record.id}`,
                headers: reviewer.headers
            });
            expect(deletedOverride.statusCode).toBe(204);

            const afterReset = await call("GET", `/projects/${project.id}/permissions/effective?userId=${editor.record.id}`, integration);
            expect(afterReset.body.data).toMatchObject({
                effectiveDepartments: ["post-production"],
                override: null,
                capabilities: { canUpload: true, canAssignAssets: false }
            });
        });
    });
});
