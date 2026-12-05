import { and, eq, lt } from "drizzle-orm";
import { ApplicationError, ConflictError, ErrorCode, UnprocessableError } from "../../Common/Errors/ApplicationError.js";
import { sha256Hex } from "../../Common/Security/Secrets.js";
import { isUniqueViolation, type Database } from "../../Infrastructure/Database/Database.js";
import { idempotencyRecords } from "../../Infrastructure/Database/Schema.js";

const retentionMs = 24 * 60 * 60 * 1000;
const staleInFlightMs = 60 * 1000;
export const idempotencyKeyPattern = /^[A-Za-z0-9._:-]{16,64}$/u;

export interface IdempotentResult<T> {
    readonly status: number;
    readonly body: T;
}

export interface IdempotentOutcome<T> extends IdempotentResult<T> {
    readonly replayed: boolean;
}

export class IdempotencyService {
    public constructor(private readonly database: Database) {}

    /**
     * Runs `handler` at most once per (principal, key). A retry with the same key and fingerprint replays the stored
     * response; the same key with a different fingerprint is rejected. Failed handlers release the key.
     */
    public async execute<T>(
        principalKey: string,
        key: string | undefined,
        fingerprint: string,
        handler: () => Promise<IdempotentResult<T>>
    ): Promise<IdempotentOutcome<T>> {
        if (key === undefined) {
            return { ...(await handler()), replayed: false };
        }
        if (!idempotencyKeyPattern.test(key)) {
            throw new UnprocessableError("Idempotency-Key must be 16-64 characters of A-Z a-z 0-9 . _ : -.", ErrorCode.ValidationFailed, [
                { path: "header.idempotency-key", message: "invalid format" }
            ]);
        }
        const requestHash = sha256Hex(fingerprint);
        const now = new Date();
        let claimed = false;
        for (let attempt = 0; attempt < 2 && !claimed; attempt++) {
            try {
                await this.database
                    .insert(idempotencyRecords)
                    .values({ principalKey, idempotencyKey: key, requestHash, expiresAt: new Date(now.getTime() + retentionMs) });
                claimed = true;
            } catch (error: unknown) {
                if (!isUniqueViolation(error)) {
                    throw error;
                }
                const [existing] = await this.database
                    .select()
                    .from(idempotencyRecords)
                    .where(and(eq(idempotencyRecords.principalKey, principalKey), eq(idempotencyRecords.idempotencyKey, key)))
                    .limit(1);
                if (existing === undefined) {
                    continue;
                }
                const expired = existing.expiresAt.getTime() < now.getTime();
                const stale = existing.state === "pending" && existing.createdAt.getTime() < now.getTime() - staleInFlightMs;
                if (expired || stale) {
                    await this.database.delete(idempotencyRecords).where(eq(idempotencyRecords.id, existing.id));
                    continue;
                }
                if (existing.requestHash !== requestHash) {
                    throw new UnprocessableError(
                        "This Idempotency-Key was already used with a different request.",
                        ErrorCode.IdempotencyKeyReused
                    );
                }
                if (existing.state === "pending" || existing.responseStatus === null) {
                    throw new ConflictError("A request with this Idempotency-Key is still being processed.", ErrorCode.RequestInProgress);
                }
                return { status: existing.responseStatus, body: existing.responseBody as T, replayed: true };
            }
        }
        if (!claimed) {
            throw new ConflictError("A request with this Idempotency-Key is still being processed.", ErrorCode.RequestInProgress);
        }
        try {
            const result = await handler();
            await this.database
                .update(idempotencyRecords)
                .set({ state: "done", responseStatus: result.status, responseBody: result.body })
                .where(and(eq(idempotencyRecords.principalKey, principalKey), eq(idempotencyRecords.idempotencyKey, key)));
            return { ...result, replayed: false };
        } catch (error: unknown) {
            await this.database
                .delete(idempotencyRecords)
                .where(and(eq(idempotencyRecords.principalKey, principalKey), eq(idempotencyRecords.idempotencyKey, key)))
                .catch(() => undefined);
            if (error instanceof ApplicationError || error instanceof Error) {
                throw error;
            }
            throw new Error("Idempotent handler failed.", { cause: error });
        }
    }

    public async purgeExpired(): Promise<number> {
        const removed = await this.database
            .delete(idempotencyRecords)
            .where(lt(idempotencyRecords.expiresAt, new Date()))
            .returning({ id: idempotencyRecords.id });
        return removed.length;
    }
}
