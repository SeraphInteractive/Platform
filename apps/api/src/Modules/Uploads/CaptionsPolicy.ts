import { captionsContentType, captionsMaxBytes } from "@platform/contracts";
import { randomUUID } from "node:crypto";
import type { FastifyReply } from "fastify";
import { ErrorCode, NotFoundError, UnprocessableError } from "../../Common/Errors/ApplicationError.js";
import { StorageBucket, type ObjectStorage } from "../../Infrastructure/Storage/ObjectStorage.js";
import { matchesContentType } from "./MagicBytes.js";

// mirrors apiPrefix in App.ts; caption links are same-origin API paths so <track> needs no storage CORS
const captionsPathPrefix = "/api/v1";

const captionsKeyPattern = /^media\/([0-9a-f-]{36})\/[0-9a-f-]{36}\.vtt$/u;
const mediaVideoKeyPattern = /\.(?:mp4|webm|mov)$/u;

export function createCaptionsKey(ownerId: string): string {
    return `media/${ownerId}/${randomUUID()}.vtt`;
}

// true only for keys shaped like createCaptionsKey output, owned by ownerId, declared as WebVTT
export function isCaptionsKeyFor(key: string, ownerId: string, contentType: string): boolean {
    const match = captionsKeyPattern.exec(key);
    return match !== null && match[1] === ownerId && contentType === captionsContentType;
}

export function isMediaVideoKey(key: string | null): boolean {
    return key !== null && mediaVideoKeyPattern.test(key);
}

export async function assertUploadedCaptions(storage: ObjectStorage, key: string, ownerId: string | null): Promise<void> {
    const match = captionsKeyPattern.exec(key);
    if (match === null || (ownerId !== null && match[1] !== ownerId)) {
        throw new UnprocessableError("captionsKey does not reference one of your caption uploads.", ErrorCode.UploadMissing, [
            { path: "body.captionsKey", message: "invalid upload key" }
        ]);
    }
    const metadata = await storage.getMetadata(StorageBucket.Media, key);
    if (
        metadata === null ||
        metadata.sizeBytes <= 0 ||
        metadata.sizeBytes > captionsMaxBytes ||
        metadata.contentType !== captionsContentType ||
        !matchesContentType(await storage.getObject(StorageBucket.Media, key, 16), captionsContentType)
    ) {
        throw new UnprocessableError("The captions file is missing or is not a WebVTT file.", ErrorCode.UploadMissing, [
            { path: "body.captionsKey", message: "invalid captions file" }
        ]);
    }
}

export function captionsNeedVideo(): UnprocessableError {
    return new UnprocessableError("Captions can only be attached to a video.", ErrorCode.ValidationFailed, [
        { path: "body.captionsKey", message: "captions need a video" }
    ]);
}

export function entryCaptionsPath(roundId: string, entryId: string): string {
    return `${captionsPathPrefix}/rounds/${roundId}/entries/${entryId}/captions`;
}

export function submissionCaptionsPath(submissionId: string): string {
    return `${captionsPathPrefix}/submissions/${submissionId}/captions`;
}

export async function sendCaptions(
    reply: FastifyReply,
    storage: ObjectStorage,
    bucket: StorageBucket,
    key: string | null
): Promise<FastifyReply> {
    const body = key === null || !storage.isEnabled(bucket) ? null : await storage.getObject(bucket, key, captionsMaxBytes);
    if (body === null) {
        throw new NotFoundError("Captions");
    }
    return reply.header("Cache-Control", "private, max-age=300").type(`${captionsContentType}; charset=utf-8`).send(body);
}
