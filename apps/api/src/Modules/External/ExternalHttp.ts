import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ApplicationError, ErrorCode } from "../../Common/Errors/ApplicationError.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import type { IdempotentResult } from "./IdempotencyService.js";
import { externalPrincipalOf } from "./ExternalGuards.js";

export const limitQuery = z.coerce.number().int().min(1).max(100).default(25);
export const cursorQuery = z.string().min(1).max(512).optional();

/** `a,b,c` (or a repeated parameter) split into trimmed strings; pipe into `z.array(...)` to validate. Combines with OR. */
export const csvStrings = z.unknown().transform((value): unknown[] => {
    const parts: unknown[] = Array.isArray(value) ? (value as unknown[]) : [value];
    return parts
        .filter((part): part is string => typeof part === "string")
        .flatMap((part) => part.split(","))
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
});

export function weakEtag(body: unknown): string {
    return `W/"${createHash("sha256").update(JSON.stringify(body)).digest("base64url").slice(0, 27)}"`;
}

function normaliseTag(tag: string): string {
    return tag.trim().replace(/^W\//u, "");
}

export function etagMatches(header: string | undefined, etag: string): boolean {
    if (header === undefined) {
        return false;
    }
    if (header.trim() === "*") {
        return true;
    }
    return header.split(",").some((candidate) => normaliseTag(candidate) === normaliseTag(etag));
}

export function taskEtag(version: number): string {
    return `"v${version}"`;
}

/** Catalogue responses: ETag from the body, `304` when `If-None-Match` already matches. */
export function sendCacheable(request: FastifyRequest, reply: FastifyReply, body: unknown): FastifyReply {
    const etag = weakEtag(body);
    void reply.header("ETag", etag);
    if (etagMatches(request.headers["if-none-match"], etag)) {
        return reply.status(304).send();
    }
    return reply.send(body);
}

export function checkIfMatch(request: FastifyRequest, requireIfMatch: boolean, version: number): void {
    const header = request.headers["if-match"];
    if (header === undefined) {
        if (requireIfMatch) {
            throw new ApplicationError(428, ErrorCode.PreconditionRequired, "This credential must send If-Match with the task ETag.");
        }
        return;
    }
    if (!etagMatches(header, taskEtag(version))) {
        throw new ApplicationError(412, ErrorCode.PreconditionFailed, "The task changed since you last read it. Re-fetch it and retry.");
    }
}

export interface Paged<T> {
    data: T[];
    page: { limit: number; hasMore: boolean; nextCursor: string | null };
}

export function pageOf<T>(rows: readonly T[], limit: number, cursorOf: (row: T) => string): Paged<T> {
    const hasMore = rows.length > limit;
    const data = rows.slice(0, limit);
    const last = data.at(-1);
    return { data, page: { limit, hasMore, nextCursor: hasMore && last !== undefined ? cursorOf(last) : null } };
}

export function escapeLike(value: string): string {
    return value.replace(/[\\%_]/gu, (character) => `\\${character}`);
}

export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Runs a write through the idempotency store and shapes the reply (`Idempotent-Replayed`, status). */
export async function runIdempotent<T>(
    services: ServiceContainer,
    request: FastifyRequest,
    reply: FastifyReply,
    handler: () => Promise<IdempotentResult<T>>
): Promise<T> {
    const principal = externalPrincipalOf(request);
    const rawKey = request.headers["idempotency-key"];
    const key = Array.isArray(rawKey) ? rawKey.join(",") : rawKey;
    const path = request.url.split("?")[0] ?? request.url;
    const fingerprint = `${request.method} ${path}\n${JSON.stringify(request.body ?? null)}`;
    const outcome = await services.idempotency.execute(principal.principalKey, key, fingerprint, handler);
    if (outcome.replayed) {
        void reply.header("Idempotent-Replayed", "true");
    }
    void reply.status(outcome.status);
    return outcome.body;
}
