import { deflateRawSync } from "node:zlib";
import { addonBundleFiles } from "./AddonBundle.js";

const crcTable = new Uint32Array(256);
for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
        value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    crcTable[index] = value >>> 0;
}

function crc32(buffer: Buffer): number {
    let crc = 0xffffffff;
    for (const byte of buffer) {
        crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

export function buildAddonZipBuffer(): Buffer {
    const localChunks: Buffer[] = [];
    const centralChunks: Buffer[] = [];
    let offset = 0;

    for (const file of addonBundleFiles) {
        const raw = Buffer.from(file.contentBase64, "base64");
        const compressed = deflateRawSync(raw);
        const nameBuf = Buffer.from(file.name, "utf8");
        const checksum = crc32(raw);

        const local = Buffer.allocUnsafe(30 + nameBuf.byteLength);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0800, 6);
        local.writeUInt16LE(8, 8);
        local.writeUInt16LE(0, 10);
        local.writeUInt16LE(0x5421, 12);
        local.writeUInt32LE(checksum, 14);
        local.writeUInt32LE(compressed.byteLength, 18);
        local.writeUInt32LE(raw.byteLength, 22);
        local.writeUInt16LE(nameBuf.byteLength, 26);
        local.writeUInt16LE(0, 28);
        nameBuf.copy(local, 30);

        const central = Buffer.allocUnsafe(46 + nameBuf.byteLength);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0x0800, 8);
        central.writeUInt16LE(8, 10);
        central.writeUInt16LE(0, 12);
        central.writeUInt16LE(0x5421, 14);
        central.writeUInt32LE(checksum, 16);
        central.writeUInt32LE(compressed.byteLength, 20);
        central.writeUInt32LE(raw.byteLength, 24);
        central.writeUInt16LE(nameBuf.byteLength, 28);
        central.writeUInt16LE(0, 30);
        central.writeUInt16LE(0, 32);
        central.writeUInt16LE(0, 34);
        central.writeUInt16LE(0, 36);
        central.writeUInt32LE(0, 38);
        central.writeUInt32LE(offset, 42);
        nameBuf.copy(central, 46);

        localChunks.push(local, compressed);
        centralChunks.push(central);
        offset += local.byteLength + compressed.byteLength;
    }

    const centralBody = Buffer.concat(centralChunks);
    const eocd = Buffer.allocUnsafe(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(addonBundleFiles.length, 8);
    eocd.writeUInt16LE(addonBundleFiles.length, 10);
    eocd.writeUInt32LE(centralBody.byteLength, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localChunks, centralBody, eocd]);
}
