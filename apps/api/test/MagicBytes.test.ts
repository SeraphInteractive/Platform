import { gzipSync, zstdCompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { findUnsupportedVideoCodec, matchesContentType, matchesDeliverableKind } from "../src/Modules/Uploads/MagicBytes.js";

function makeMp4WithCodec(fourcc: string): Buffer {
    const ftyp = Buffer.from([
        0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d
    ]);
    const stsdPayload = Buffer.alloc(24);
    stsdPayload.writeUInt32BE(0, 0);
    stsdPayload.writeUInt32BE(1, 4);
    stsdPayload.writeUInt32BE(16, 8);
    stsdPayload.write(fourcc, 12, 4, "ascii");
    const stsd = Buffer.concat([Buffer.from([0, 0, 0, 8 + stsdPayload.length]), Buffer.from("stsd", "ascii"), stsdPayload]);
    const stbl = Buffer.concat([Buffer.from([0, 0, 0, 8 + stsd.length]), Buffer.from("stbl", "ascii"), stsd]);
    const minf = Buffer.concat([Buffer.from([0, 0, 0, 8 + stbl.length]), Buffer.from("minf", "ascii"), stbl]);
    const mdia = Buffer.concat([Buffer.from([0, 0, 0, 8 + minf.length]), Buffer.from("mdia", "ascii"), minf]);
    const trak = Buffer.concat([Buffer.from([0, 0, 0, 8 + mdia.length]), Buffer.from("trak", "ascii"), mdia]);
    const moov = Buffer.concat([Buffer.from([0, 0, 0, 8 + trak.length]), Buffer.from("moov", "ascii"), trak]);
    return Buffer.concat([ftyp, moov]);
}

describe("MagicBytes", () => {
    it("accepts raw, zstd, and gzip .blend signatures and rejects fake files", async () => {
        expect(await matchesDeliverableKind(Buffer.from("BLENDER-v300SUBM"), "blend")).toBe(true);
        expect(await matchesDeliverableKind(Buffer.from("BLENDER17-01v050"), "blend")).toBe(true);
        expect(await matchesDeliverableKind(zstdCompressSync(Buffer.from("BLENDER17-01v050_TEST")), "blend")).toBe(true);
        expect(await matchesDeliverableKind(gzipSync(Buffer.from("BLENDER-v300_TEST")), "blend")).toBe(true);
        expect(await matchesDeliverableKind(zstdCompressSync(Buffer.from("NOT_A_BLEND_PAYLOAD")), "blend")).toBe(false);
        expect(await matchesDeliverableKind(gzipSync(Buffer.from("NOT_A_BLEND_PAYLOAD")), "blend")).toBe(false);
        expect(await matchesDeliverableKind(Buffer.from("MZ\x90\x00not-a-blend"), "blend")).toBe(false);
        expect(await matchesDeliverableKind(Buffer.from([0x01, 0x02, 0x03]), "blend")).toBe(false);
    });

    it("rejects empty or null blend files", async () => {
        expect(await matchesDeliverableKind(Buffer.alloc(0), "blend")).toBe(false);
        expect(await matchesDeliverableKind(null, "blend")).toBe(false);
    });

    it("recognizes valid video formats", async () => {
        const mp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
        expect(await matchesDeliverableKind(mp4, "video")).toBe(true);
        expect(matchesContentType(mp4, "video/mp4")).toBe(true);
    });

    it("rejects browser-incompatible video codecs while allowing H.264", () => {
        expect(findUnsupportedVideoCodec(makeMp4WithCodec("avc1"))).toBeNull();
        expect(findUnsupportedVideoCodec(makeMp4WithCodec("apch"))).toBe("apch");
        expect(findUnsupportedVideoCodec(makeMp4WithCodec("hvc1"))).toBe("hvc1");
    });
});
