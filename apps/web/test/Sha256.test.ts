import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { StreamingSha256 } from "../src/Lib/Sha256";

describe("StreamingSha256", () => {
    it("matches node crypto sha256 across arbitrary chunk splits", () => {
        const samples = [
            Buffer.alloc(0),
            Buffer.from("abc"),
            Buffer.from("a".repeat(55)),
            Buffer.from("b".repeat(56)),
            Buffer.from("c".repeat(64)),
            Buffer.from("stairway-sync-streaming-chunk-payload-".repeat(500))
        ];

        for (const payload of samples) {
            const expected = createHash("sha256").update(payload).digest("hex");
            const hasher = new StreamingSha256();
            for (let offset = 0; offset < payload.byteLength; offset += 17) {
                hasher.update(payload.subarray(offset, offset + 17));
            }
            expect(hasher.digestHex()).toBe(expected);
        }
    });
});
