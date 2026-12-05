import { createHmac, timingSafeEqual } from "node:crypto";
import { BadRequestError, ErrorCode } from "../../Common/Errors/ApplicationError.js";
import { sha256Hex } from "../../Common/Security/Secrets.js";

const defaultTtlSeconds = 15 * 60;

/** Opaque, signed, expiring pagination cursors bound to the filters that produced them. */
export class CursorCodec {
    public constructor(private readonly secret: string) {}

    public encode(payload: unknown, bindTo: string, ttlSeconds = defaultTtlSeconds): string {
        const body = Buffer.from(
            JSON.stringify({ p: payload, b: sha256Hex(bindTo).slice(0, 16), e: Math.floor(Date.now() / 1000) + ttlSeconds }),
            "utf8"
        ).toString("base64url");
        return `${body}.${this.sign(body)}`;
    }

    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- caller states the cursor payload shape
    public decode<T>(cursor: string, bindTo: string): T {
        const invalid = new BadRequestError("The cursor is invalid or has expired.", ErrorCode.BadRequest, [
            { path: "query.cursor", message: "invalid or expired cursor" }
        ]);
        const [body, signature] = cursor.split(".");
        if (body === undefined || signature === undefined) {
            throw invalid;
        }
        const expected = Buffer.from(this.sign(body));
        const actual = Buffer.from(signature);
        if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
            throw invalid;
        }
        try {
            const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { p: T; b: string; e: number };
            if (parsed.e < Math.floor(Date.now() / 1000) || parsed.b !== sha256Hex(bindTo).slice(0, 16)) {
                throw invalid;
            }
            return parsed.p;
        } catch {
            throw invalid;
        }
    }

    private sign(body: string): string {
        return createHmac("sha256", this.secret).update(`external-cursor:${body}`).digest("base64url");
    }
}
