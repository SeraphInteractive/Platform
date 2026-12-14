import { captionsMaxBytes, entrySchema, isWebVtt, submissionSchema } from "@platform/contracts";
import { eq } from "drizzle-orm";
import type { LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PollType, RoundStatus, Specialty, SubmissionStatus } from "../src/Domain/Enums.js";
import { Role } from "../src/Domain/Roles.js";
import { deletedStorageObjects, entries, submissions } from "../src/Infrastructure/Database/Schema.js";
import { StorageBucket } from "../src/Infrastructure/Storage/ObjectStorage.js";
import { matchesContentType, matchesDeliverableKind } from "../src/Modules/Uploads/MagicBytes.js";
import { createTestContext, json, type TestContext, type TestUser } from "./Support/TestApplication.js";

interface Envelope<T> {
    readonly data: T;
}

const vtt = Buffer.from("WEBVTT\n\n00:00.000 --> 00:02.000\nHello there\n");
const mp4 = Buffer.from("\x00\x00\x00\x18ftypmp42");
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

describe("caption file rules", () => {
    it("recognises the WebVTT signature", () => {
        expect(isWebVtt("WEBVTT")).toBe(true);
        expect(isWebVtt("WEBVTT\n\n00:00.000 --> 00:01.000\nHi")).toBe(true);
        expect(isWebVtt("﻿WEBVTT - Title\r\n")).toBe(true);
        expect(isWebVtt("WEBVTTX")).toBe(false);
        expect(isWebVtt("1\n00:00:00,000 --> 00:00:01,000\nSRT")).toBe(false);
        expect(isWebVtt("")).toBe(false);
    });

    it("checks WebVTT bytes for media and deliverable uploads", async () => {
        expect(matchesContentType(vtt, "text/vtt")).toBe(true);
        expect(matchesContentType(Buffer.from("<html>WEBVTT"), "text/vtt")).toBe(false);
        expect(await matchesDeliverableKind(vtt, "captions")).toBe(true);
        expect(await matchesDeliverableKind(mp4, "captions")).toBe(false);
    });

    it("still parses entry and submission payloads that have no captions field", () => {
        const timestamp = "2026-01-01T00:00:00.000Z";
        const id = "11111111-1111-4111-8111-111111111111";
        const entry = entrySchema.parse({
            id,
            roundId: id,
            title: "Old",
            description: null,
            status: "approved",
            isQuarantined: false,
            mediaUrl: null,
            submittedBy: null,
            createdAt: timestamp,
            updatedAt: timestamp
        });
        expect(entry.captionsUrl).toBeNull();
        const submission = submissionSchema.parse({
            id,
            shotId: id,
            version: 1,
            status: SubmissionStatus.PendingReview,
            notes: null,
            supervisorNotes: null,
            contributor: null,
            reviewer: null,
            reviewedAt: null,
            videoUrl: null,
            blendUrl: null,
            createdAt: timestamp
        });
        expect(submission.captionsUrl).toBeNull();
    });
});

describe("video captions", () => {
    let context: TestContext;
    let supervisor: TestUser;

    beforeAll(async () => {
        context = await createTestContext();
        supervisor = await context.createUser(Role.Supervisor);
    });

    afterAll(async () => {
        await context.close();
    });

    async function openRankedRound(): Promise<string> {
        const created = await context.application.inject({
            method: "POST",
            url: "/api/v1/rounds",
            headers: supervisor.headers,
            payload: { title: "Captions round", pollType: PollType.RankedChoice }
        });
        expect(created.statusCode).toBe(201);
        const roundId = json<Envelope<{ id: string }>>(created).data.id;
        const opened = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}`,
            headers: supervisor.headers,
            payload: { status: RoundStatus.Open }
        });
        expect(opened.statusCode).toBe(200);
        return roundId;
    }

    async function requestCaptionsKey(user: TestUser, sizeBytes = vtt.length): Promise<string> {
        const response = await context.application.inject({
            method: "POST",
            url: "/api/v1/uploads/captions",
            headers: user.headers,
            payload: { sizeBytes }
        });
        expect(response.statusCode).toBe(201);
        return json<Envelope<{ key: string }>>(response).data.key;
    }

    it("issues caption upload keys, accepts WebVTT through the stream fallback and enforces the size limit", async () => {
        const author = await context.createUser(Role.Voter);
        const key = await requestCaptionsKey(author);
        expect(key).toMatch(new RegExp(`^media/${author.record.id}/[0-9a-f-]{36}\\.vtt$`, "u"));

        const tooLarge = await context.application.inject({
            method: "POST",
            url: "/api/v1/uploads/captions",
            headers: author.headers,
            payload: { sizeBytes: captionsMaxBytes + 1 }
        });
        expect(tooLarge.statusCode).toBe(400);

        const notVtt = await context.application.inject({
            method: "POST",
            url: `/api/v1/uploads/stream?key=${encodeURIComponent(key)}`,
            headers: { ...author.headers, "content-type": "text/vtt" },
            payload: Buffer.from("1\n00:00:00,000 --> 00:00:01,000\nSRT")
        });
        expect(notVtt.statusCode).toBe(400);

        const streamed = await context.application.inject({
            method: "POST",
            url: `/api/v1/uploads/stream?key=${encodeURIComponent(key)}`,
            headers: { ...author.headers, "content-type": "text/vtt" },
            payload: vtt
        });
        expect(streamed.statusCode).toBe(200);
        expect((await context.storage.getMetadata(StorageBucket.Media, key))?.contentType).toBe("text/vtt");
    });

    it("attaches captions to entry videos, serves them with the entry's visibility and drops them with the video", async () => {
        const roundId = await openRankedRound();
        const author = await context.createUser(Role.Voter);
        const stranger = await context.createUser(Role.Voter);
        const videoKey = `media/${author.record.id}/11111111-1111-4111-8111-111111111111.mp4`;
        const imageKey = `media/${author.record.id}/22222222-2222-4222-8222-222222222222.png`;
        const otherVideoKey = `media/${author.record.id}/33333333-3333-4333-8333-333333333333.mp4`;
        context.storage.store(StorageBucket.Media, videoKey, mp4.length, "video/mp4", mp4);
        context.storage.store(StorageBucket.Media, imageKey, png.length, "image/png", png);
        context.storage.store(StorageBucket.Media, otherVideoKey, mp4.length, "video/mp4", mp4);
        const captionsKey = await requestCaptionsKey(author);
        context.storage.store(StorageBucket.Media, captionsKey, vtt.length, "text/vtt", vtt);
        const fakeKey = await requestCaptionsKey(author);
        context.storage.store(StorageBucket.Media, fakeKey, 5, "text/vtt", Buffer.from("<svg>"));
        const strangerKey = await requestCaptionsKey(stranger);
        context.storage.store(StorageBucket.Media, strangerKey, vtt.length, "text/vtt", vtt);

        const create = async (payload: Record<string, unknown>): Promise<LightMyRequestResponse> =>
            context.application.inject({
                method: "POST",
                url: `/api/v1/rounds/${roundId}/entries`,
                headers: author.headers,
                payload: { title: "Captioned", ...payload }
            });

        // captions need a video, must be WebVTT and must be the author's own upload
        expect((await create({ mediaKey: imageKey, captionsKey })).statusCode).toBe(422);
        expect((await create({ mediaKey: null, captionsKey })).statusCode).toBe(422);
        expect((await create({ mediaKey: videoKey, captionsKey: fakeKey })).statusCode).toBe(422);
        expect((await create({ mediaKey: videoKey, captionsKey: strangerKey })).statusCode).toBe(422);

        const created = await create({ mediaKey: videoKey, captionsKey });
        expect(created.statusCode).toBe(201);
        const entry = json<Envelope<{ id: string; captionsUrl: string | null }>>(created).data;
        const captionsPath = `/api/v1/rounds/${roundId}/entries/${entry.id}/captions`;
        expect(entry.captionsUrl).toBe(captionsPath);

        const ownView = await context.application.inject({ method: "GET", url: captionsPath, headers: author.headers });
        expect(ownView.statusCode).toBe(200);
        expect(ownView.headers["content-type"]).toContain("text/vtt");
        expect(ownView.body).toBe(vtt.toString());

        // a pending entry is private, and so are its captions
        expect((await context.application.inject({ method: "GET", url: captionsPath })).statusCode).toBe(404);
        expect((await context.application.inject({ method: "GET", url: captionsPath, headers: stranger.headers })).statusCode).toBe(404);

        // replacing the video without new captions drops the old ones
        const replaced = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${entry.id}`,
            headers: author.headers,
            payload: { mediaKey: otherVideoKey }
        });
        expect(replaced.statusCode).toBe(200);
        expect(json<Envelope<{ captionsUrl: string | null }>>(replaced).data.captionsUrl).toBeNull();
        const scheduled = await context.database
            .select({ objectKey: deletedStorageObjects.objectKey })
            .from(deletedStorageObjects)
            .where(eq(deletedStorageObjects.objectKey, captionsKey));
        expect(scheduled).toHaveLength(1);
        expect((await context.application.inject({ method: "GET", url: captionsPath, headers: author.headers })).statusCode).toBe(404);

        // new captions can be attached to the current video, but not kept when switching to an image
        const newCaptionsKey = await requestCaptionsKey(author);
        context.storage.store(StorageBucket.Media, newCaptionsKey, vtt.length, "text/vtt", vtt);
        const attached = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${entry.id}`,
            headers: author.headers,
            payload: { captionsKey: newCaptionsKey }
        });
        expect(attached.statusCode).toBe(200);
        expect(json<Envelope<{ captionsUrl: string | null }>>(attached).data.captionsUrl).toBe(captionsPath);
        const toImage = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/rounds/${roundId}/entries/${entry.id}`,
            headers: author.headers,
            payload: { mediaKey: imageKey, captionsKey: newCaptionsKey }
        });
        expect(toImage.statusCode).toBe(422);

        // deleting the entry schedules its captions for removal with the video
        const deleted = await context.application.inject({
            method: "DELETE",
            url: `/api/v1/rounds/${roundId}/entries/${entry.id}`,
            headers: (await context.createUser(Role.Admin)).headers
        });
        expect(deleted.statusCode).toBe(204);
        const [row] = await context.database.select().from(entries).where(eq(entries.id, entry.id));
        expect(row).toBeUndefined();
        const scheduledAfterDelete = await context.database
            .select({ objectKey: deletedStorageObjects.objectKey })
            .from(deletedStorageObjects)
            .where(eq(deletedStorageObjects.objectKey, newCaptionsKey));
        expect(scheduledAfterDelete).toHaveLength(1);
    });

    it("attaches captions to binary round options and drops them when an option's video changes", async () => {
        const videoA = `media/${supervisor.record.id}/44444444-4444-4444-8444-444444444444.mp4`;
        const videoB = `media/${supervisor.record.id}/55555555-5555-4555-8555-555555555555.webm`;
        const imageB = `media/${supervisor.record.id}/66666666-6666-4666-8666-666666666666.png`;
        context.storage.store(StorageBucket.Media, videoA, mp4.length, "video/mp4", mp4);
        context.storage.store(StorageBucket.Media, imageB, png.length, "image/png", png);
        const captionsA = await requestCaptionsKey(supervisor);
        context.storage.store(StorageBucket.Media, captionsA, vtt.length, "text/vtt", vtt);
        const fakeKey = await requestCaptionsKey(supervisor);
        context.storage.store(StorageBucket.Media, fakeKey, 5, "text/vtt", Buffer.from("<svg>"));
        const other = await context.createUser(Role.Supervisor);
        const foreignKey = await requestCaptionsKey(other);
        context.storage.store(StorageBucket.Media, foreignKey, vtt.length, "text/vtt", vtt);

        const createRound = async (optionA: Record<string, unknown>): Promise<LightMyRequestResponse> =>
            context.application.inject({
                method: "POST",
                url: "/api/v1/rounds",
                headers: supervisor.headers,
                payload: {
                    title: "Binary captions",
                    pollType: PollType.Binary,
                    binaryEntries: [
                        { title: "Option A", ...optionA },
                        { title: "Option B", mediaKey: imageB }
                    ]
                }
            });

        // captions need a video, must be WebVTT and must be the supervisor's own upload
        expect((await createRound({ mediaKey: null, captionsKey: captionsA })).statusCode).toBe(422);
        expect((await createRound({ mediaKey: imageB, captionsKey: captionsA })).statusCode).toBe(422);
        expect((await createRound({ mediaKey: videoA, captionsKey: fakeKey })).statusCode).toBe(422);
        expect((await createRound({ mediaKey: videoA, captionsKey: foreignKey })).statusCode).toBe(422);

        const created = await createRound({ mediaKey: videoA, captionsKey: captionsA });
        expect(created.statusCode).toBe(201);
        const roundId = json<Envelope<{ id: string }>>(created).data.id;
        const listOptions = async (): Promise<{ id: string; title: string; captionsUrl: string | null }[]> =>
            json<{ data: { id: string; title: string; captionsUrl: string | null }[] }>(
                await context.application.inject({ method: "GET", url: `/api/v1/rounds/${roundId}/entries`, headers: supervisor.headers })
            ).data;
        const optionA = (await listOptions()).find((option) => option.title === "Option A");
        const optionB = (await listOptions()).find((option) => option.title === "Option B");
        expect(optionA?.captionsUrl).toBe(`/api/v1/rounds/${roundId}/entries/${optionA?.id ?? ""}/captions`);
        const served = await context.application.inject({ method: "GET", url: optionA?.captionsUrl ?? "", headers: supervisor.headers });
        expect(served.statusCode).toBe(200);
        expect(served.body).toBe(vtt.toString());

        const update = async (optionAChanges: Record<string, unknown>, optionBChanges: Record<string, unknown> = {}): Promise<number> =>
            (
                await context.application.inject({
                    method: "PATCH",
                    url: `/api/v1/rounds/${roundId}`,
                    headers: supervisor.headers,
                    payload: {
                        binaryEntries: [
                            // both options share a creation time, so updates name them by id as the web form does
                            { id: optionA?.id, title: "Option A", ...optionAChanges },
                            { id: optionB?.id, title: "Option B", ...optionBChanges }
                        ]
                    }
                })
            ).statusCode;

        // editing titles keeps captions; captions cannot go on an image option
        expect(await update({})).toBe(200);
        expect((await listOptions()).find((option) => option.title === "Option A")?.captionsUrl).not.toBeNull();
        const captionsB = await requestCaptionsKey(supervisor);
        context.storage.store(StorageBucket.Media, captionsB, vtt.length, "text/vtt", vtt);
        expect(await update({}, { captionsKey: captionsB })).toBe(422);

        // replacing option A's video drops its captions and schedules the file for deletion
        context.storage.store(StorageBucket.Media, videoB, mp4.length, "video/webm", mp4);
        expect(await update({ mediaKey: videoB })).toBe(200);
        expect((await listOptions()).find((option) => option.title === "Option A")?.captionsUrl).toBeNull();
        const scheduled = await context.database
            .select({ objectKey: deletedStorageObjects.objectKey })
            .from(deletedStorageObjects)
            .where(eq(deletedStorageObjects.objectKey, captionsA));
        expect(scheduled).toHaveLength(1);

        // new captions can be attached to the new video, then removed explicitly
        expect(await update({ captionsKey: captionsB })).toBe(200);
        expect((await listOptions()).find((option) => option.title === "Option A")?.captionsUrl).not.toBeNull();
        expect(await update({ captionsKey: null })).toBe(200);
        expect((await listOptions()).find((option) => option.title === "Option A")?.captionsUrl).toBeNull();
    });

    it("attaches captions to submission videos for staff only and promotes them on approval", async () => {
        const created = await context.application.inject({
            method: "POST",
            url: "/api/v1/shots",
            headers: supervisor.headers,
            payload: { sceneNumber: 1, shotCode: "SC09-010", title: "Captions", difficultyTier: "easy", seniorPriorityHours: 0 }
        });
        expect(created.statusCode).toBe(201);
        const shotId = json<Envelope<{ id: string }>>(created).data.id;
        const contributor = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        await context.signCla(contributor);
        const claim = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/claim`,
            headers: contributor.headers
        });
        expect(claim.statusCode).toBe(200);

        const requestUpload = async (payload: Record<string, unknown>): Promise<string> => {
            const response = await context.application.inject({
                method: "POST",
                url: `/api/v1/shots/${shotId}/uploads`,
                headers: contributor.headers,
                payload
            });
            expect(response.statusCode).toBe(201);
            return json<Envelope<{ key: string }>>(response).data.key;
        };
        const tooLarge = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/uploads`,
            headers: contributor.headers,
            payload: { kind: "captions", fileName: "shot.vtt", contentType: "text/vtt", sizeBytes: captionsMaxBytes + 1 }
        });
        expect(tooLarge.statusCode).toBe(413);
        const wrongExtension = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/uploads`,
            headers: contributor.headers,
            payload: { kind: "captions", fileName: "shot.srt", contentType: "text/vtt", sizeBytes: vtt.length }
        });
        expect(wrongExtension.statusCode).toBe(422);

        const videoKey = await requestUpload({ kind: "video", fileName: "shot.mp4", contentType: "video/mp4", sizeBytes: mp4.length });
        const captionsKey = await requestUpload({ kind: "captions", fileName: "shot.vtt", contentType: "text/vtt", sizeBytes: vtt.length });
        context.storage.store(StorageBucket.Deliverables, videoKey, mp4.length, "video/mp4", mp4);
        context.storage.store(StorageBucket.Deliverables, captionsKey, vtt.length, "text/vtt", vtt);

        const blendOnly = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/submissions`,
            headers: contributor.headers,
            payload: { videoKey: null, blendKey: null, captionsKey }
        });
        expect(blendOnly.statusCode).toBe(422);

        const submitted = await context.application.inject({
            method: "POST",
            url: `/api/v1/shots/${shotId}/submissions`,
            headers: contributor.headers,
            payload: { videoKey, captionsKey, notes: "Narrated walk cycle" }
        });
        expect(submitted.statusCode).toBe(201);
        const submissionId = json<Envelope<{ id: string }>>(submitted).data.id;
        const captionsPath = `/api/v1/submissions/${submissionId}/captions`;

        const queue = await context.application.inject({ method: "GET", url: "/api/v1/reviews", headers: supervisor.headers });
        const queued = json<{ data: { id: string; captionsUrl: string | null }[] }>(queue).data.find((item) => item.id === submissionId);
        expect(queued?.captionsUrl).toBe(captionsPath);

        const staffView = await context.application.inject({ method: "GET", url: captionsPath, headers: supervisor.headers });
        expect(staffView.statusCode).toBe(200);
        expect(staffView.body).toBe(vtt.toString());
        expect((await context.application.inject({ method: "GET", url: captionsPath, headers: contributor.headers })).statusCode).toBe(403);

        const approved = await context.application.inject({
            method: "POST",
            url: `/api/v1/submissions/${submissionId}/review`,
            headers: supervisor.headers,
            payload: { decision: "approved" }
        });
        expect(approved.statusCode).toBe(200);
        const [row] = await context.database.select().from(submissions).where(eq(submissions.id, submissionId));
        expect(row?.captionsKey).toBe(
            captionsKey.replace(/^Project Stairway\/Submission Reviews\/Pending\//u, "Project Stairway/Submission Reviews/Affirmed/")
        );
        const afterApproval = await context.application.inject({ method: "GET", url: captionsPath, headers: supervisor.headers });
        expect(afterApproval.statusCode).toBe(200);
        expect(afterApproval.body).toBe(vtt.toString());
    });
});
