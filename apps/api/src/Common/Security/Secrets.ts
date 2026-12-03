import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export function generateSecret(prefix: string, byteLength = 32): string {
    return `${prefix}${randomBytes(byteLength).toString("base64url")}`;
}

export function sha256Hex(value: string): string {
    return createHash("sha256").update(value, "utf8").digest("hex");
}

export function hmacHex(key: string, value: string, length = 64): string {
    return createHmac("sha256", key).update(value, "utf8").digest("hex").slice(0, length);
}

export const pkceChallengePattern = /^[A-Za-z0-9_-]{43}$/u;
export const pkceVerifierPattern = /^[A-Za-z0-9\-._~]{43,128}$/u;

export function constantTimeEquals(left: string, right: string): boolean {
    const leftDigest = createHash("sha256").update(left, "utf8").digest();
    const rightDigest = createHash("sha256").update(right, "utf8").digest();
    return timingSafeEqual(leftDigest, rightDigest);
}

export function verifyPkceS256(codeVerifier: string, expectedChallenge: string): boolean {
    if (!pkceVerifierPattern.test(codeVerifier) || !pkceChallengePattern.test(expectedChallenge)) {
        return false;
    }
    const derived = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
    return constantTimeEquals(derived, expectedChallenge);
}
