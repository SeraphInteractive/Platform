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
    it("accepts any non-empty buffer for .blend files", () => {
        expect(matchesDeliverableKind(Buffer.from("BLENDER-v300SUBM"), "blend")).toBe(true);
        expect(matchesDeliverableKind(Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00]), "blend")).toBe(true);
        expect(matchesDeliverableKind(Buffer.from([0x1f, 0x8b, 0x08, 0x00]), "blend")).toBe(true);
        expect(matchesDeliverableKind(Buffer.from([0x01, 0x02, 0x03]), "blend")).toBe(true);
    });

    it("rejects empty or null blend files", () => {
        expect(matchesDeliverableKind(Buffer.alloc(0), "blend")).toBe(false);
        expect(matchesDeliverableKind(null, "blend")).toBe(false);
    });

    it("recognizes valid video formats", () => {
        const mp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
        expect(matchesDeliverableKind(mp4, "video")).toBe(true);
        expect(matchesContentType(mp4, "video/mp4")).toBe(true);
    });

    it("rejects browser-incompatible video codecs while allowing H.264", () => {
        expect(findUnsupportedVideoCodec(makeMp4WithCodec("avc1"))).toBeNull();
        expect(findUnsupportedVideoCodec(makeMp4WithCodec("apch"))).toBe("apch");
        expect(findUnsupportedVideoCodec(makeMp4WithCodec("hvc1"))).toBe("hvc1");
    });
});
