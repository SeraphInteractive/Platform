import { isWebVtt } from "@platform/contracts";
import type { Transform } from "node:stream";
import { constants as zlibConstants, createGunzip, createZstdDecompress } from "node:zlib";

function hasPrefix(buffer: Buffer, bytes: readonly number[]): boolean {
    if (buffer.length < bytes.length) {
        return false;
    }
    return bytes.every((byte, index) => buffer[index] === byte);
}

function isPng(buffer: Buffer): boolean {
    return hasPrefix(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
}

function isJpeg(buffer: Buffer): boolean {
    return hasPrefix(buffer, [0xff, 0xd8, 0xff]);
}

function isGif(buffer: Buffer): boolean {
    if (buffer.length < 6) {
        return false;
    }
    const sig = buffer.toString("ascii", 0, 6);
    return sig === "GIF87a" || sig === "GIF89a";
}

function isWebp(buffer: Buffer): boolean {
    if (buffer.length < 12) {
        return false;
    }
    return buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP";
}

function isWebVttText(buffer: Buffer): boolean {
    return isWebVtt(buffer.subarray(0, 16).toString("utf8"));
}

function isWebm(buffer: Buffer): boolean {
    return hasPrefix(buffer, [0x1a, 0x45, 0xdf, 0xa3]);
}

function isIsoBmff(buffer: Buffer): boolean {
    if (buffer.length < 8) {
        return false;
    }
    // standard mp4/mov starts with 4-byte box size then 'ftyp'
    return buffer.toString("ascii", 4, 8) === "ftyp";
}

function isQuickTime(buffer: Buffer): boolean {
    if (isIsoBmff(buffer)) {
        return true;
    }
    if (buffer.length < 8) {
        return false;
    }
    // legacy quicktime atoms
    const tag = buffer.toString("ascii", 4, 8);
    return tag === "moov" || tag === "wide" || tag === "mdat" || tag === "free";
}

export function matchesContentType(buffer: Buffer | null, contentType: string): boolean {
    if (buffer === null || buffer.length === 0) {
        return false;
    }

    switch (contentType) {
        case "image/png":
            return isPng(buffer);
        case "image/jpeg":
            return isJpeg(buffer);
        case "image/gif":
            return isGif(buffer);
        case "image/webp":
            return isWebp(buffer);
        case "video/webm":
            return isWebm(buffer);
        case "video/mp4":
            return isIsoBmff(buffer);
        case "video/quicktime":
            return isQuickTime(buffer);
        case "text/vtt":
            return isWebVttText(buffer);
        default:
            return false;
    }
}

const containerBoxes = new Set(["moov", "trak", "mdia", "minf", "stbl"]);

// pro-intermediate and poorly supported codecs that fail in standard browser <video> players
const unplayableVideoCodecs = new Set([
    "apch",
    "apcn",
    "apcs",
    "apco",
    "ap4h",
    "ap4x",
    "hev1",
    "hvc1",
    "dvh1",
    "dvhe",
    "AVdn",
    "AVdh",
    "raw ",
    "yuv2",
    "v210",
    "v410",
    "r408",
    "CFHD",
    "mjp2",
    "Hap1",
    "Hap5",
    "HapY"
]);

function scanIsoBmffVideoCodecs(buffer: Buffer, start: number, end: number, depth: number): string | null {
    if (depth > 8) {
        return null;
    }
    let offset = start;
    while (offset + 8 <= end) {
        const boxSizeRaw = buffer.readUInt32BE(offset);
        const fourcc = buffer.toString("ascii", offset + 4, offset + 8);
        let headerSize = 8;
        let boxSize = boxSizeRaw;
        if (boxSizeRaw === 1) {
            if (offset + 16 > end) {
                break;
            }
            const hi = buffer.readUInt32BE(offset + 8);
            const lo = buffer.readUInt32BE(offset + 12);
            boxSize = hi === 0 ? lo : end - offset;
            headerSize = 16;
        } else if (boxSizeRaw === 0) {
            boxSize = end - offset;
        }
        if (boxSize < headerSize) {
            break;
        }
        const boxEnd = Math.min(end, offset + boxSize);
        if (fourcc === "stsd") {
            if (offset + headerSize + 8 <= boxEnd) {
                const entryCount = Math.min(16, buffer.readUInt32BE(offset + headerSize + 4));
                let entryPos = offset + headerSize + 8;
                for (let idx = 0; idx < entryCount && entryPos + 8 <= boxEnd; idx += 1) {
                    const entrySize = buffer.readUInt32BE(entryPos);
                    const entryFourcc = buffer.toString("ascii", entryPos + 4, entryPos + 8);
                    if (unplayableVideoCodecs.has(entryFourcc)) {
                        return entryFourcc;
                    }
                    if (entrySize < 8) {
                        break;
                    }
                    entryPos += entrySize;
                }
            }
        } else if (containerBoxes.has(fourcc)) {
            const nested = scanIsoBmffVideoCodecs(buffer, offset + headerSize, boxEnd, depth + 1);
            if (nested !== null) {
                return nested;
            }
        }
        if (boxEnd <= offset) {
            break;
        }
        offset = boxEnd;
    }
    return null;
}

export function findUnsupportedVideoCodec(buffer: Buffer | null): string | null {
    if (buffer === null || buffer.length < 16 || (!isIsoBmff(buffer) && !isQuickTime(buffer))) {
        return null;
    }
    return scanIsoBmffVideoCodecs(buffer, 0, buffer.length, 0);
}

function decompressPrefix(buffer: Buffer, factory: () => Transform): Promise<Buffer> {
    return new Promise((resolve) => {
        const stream = factory();
        const chunks: Buffer[] = [];
        let collected = 0;
        let done = false;
        const finish = (): void => {
            if (done) {
                return;
            }
            done = true;
            resolve(Buffer.concat(chunks));
        };
        stream.on("data", (chunk: Buffer) => {
            chunks.push(chunk);
            collected += chunk.length;
            if (collected >= 64) {
                finish();
                // stop early so corrupted/crafted streams cannot blow memory
                stream.destroy();
            }
        });
        stream.on("error", finish);
        stream.on("end", finish);
        stream.on("close", finish);
        stream.end(buffer);
    });
}

function isRawBlendHeader(buffer: Buffer): boolean {
    return buffer.length >= 12 && buffer.toString("ascii", 0, 7) === "BLENDER";
}

export async function isValidBlendHeader(buffer: Buffer | null): Promise<boolean> {
    if (buffer === null || buffer.length < 4) {
        return false;
    }
    if (isRawBlendHeader(buffer)) {
        return true;
    }
    if (hasPrefix(buffer, [0x1f, 0x8b, 0x08])) {
        const out = await decompressPrefix(buffer, () => createGunzip({ flush: zlibConstants.Z_SYNC_FLUSH }));
        return isRawBlendHeader(out);
    }
    if (hasPrefix(buffer, [0x28, 0xb5, 0x2f, 0xfd])) {
        const out = await decompressPrefix(buffer, () => createZstdDecompress());
        return isRawBlendHeader(out);
    }
    return false;
}

export async function matchesDeliverableKind(buffer: Buffer | null, kind: "video" | "blend" | "captions"): Promise<boolean> {
    if (buffer === null || buffer.length === 0) {
        return false;
    }
    if (kind === "video") {
        return isIsoBmff(buffer) || isWebm(buffer) || isQuickTime(buffer);
    }
    if (kind === "blend") {
        return isValidBlendHeader(buffer);
    }
    if (kind === "captions") {
        return isWebVttText(buffer);
    }
    return false;
}
