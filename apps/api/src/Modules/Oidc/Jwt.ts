import { createPublicKey, sign, verify, type KeyObject } from "node:crypto";

export interface ParsedJwt {
    readonly header: Readonly<Record<string, unknown>>;
    readonly payload: Readonly<Record<string, unknown>>;
    readonly signingInput: string;
    readonly signature: Buffer;
}

const maximumJwtLength = 8192;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeSegment(segment: string): Record<string, unknown> | null {
    try {
        const parsed: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
        return isRecord(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

export function encodeSegment(value: unknown): string {
    return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

/** Splits and decodes a compact JWS without verifying it. */
export function parseJwt(token: string): ParsedJwt | null {
    if (token.length > maximumJwtLength) {
        return null;
    }
    const parts = token.split(".");
    const [headerPart, payloadPart, signaturePart] = parts;
    if (
        parts.length !== 3 ||
        headerPart === undefined ||
        payloadPart === undefined ||
        signaturePart === undefined ||
        signaturePart.length === 0
    ) {
        return null;
    }
    const header = decodeSegment(headerPart);
    const payload = decodeSegment(payloadPart);
    if (header === null || payload === null) {
        return null;
    }
    return { header, payload, signingInput: `${headerPart}.${payloadPart}`, signature: Buffer.from(signaturePart, "base64url") };
}

export function signEs256(
    privateKey: KeyObject,
    header: Readonly<Record<string, unknown>>,
    payload: Readonly<Record<string, unknown>>
): string {
    const signingInput = `${encodeSegment({ ...header, alg: "ES256" })}.${encodeSegment(payload)}`;
    const signature = sign("sha256", Buffer.from(signingInput, "ascii"), { key: privateKey, dsaEncoding: "ieee-p1363" });
    return `${signingInput}.${signature.toString("base64url")}`;
}

export type JwtAlgorithm = "ES256" | "RS256";

export function isJwtAlgorithm(value: unknown): value is JwtAlgorithm {
    return value === "ES256" || value === "RS256";
}

export function verifySignature(algorithm: JwtAlgorithm, jwt: ParsedJwt, publicKey: KeyObject): boolean {
    try {
        const data = Buffer.from(jwt.signingInput, "ascii");
        return algorithm === "ES256"
            ? verify("sha256", data, { key: publicKey, dsaEncoding: "ieee-p1363" }, jwt.signature)
            : verify("sha256", data, publicKey, jwt.signature);
    } catch {
        return false;
    }
}

/** Imports a public JWK that matches the algorithm. Returns null for anything malformed or too weak. */
export function publicKeyFromJwk(algorithm: JwtAlgorithm, jwk: Readonly<Record<string, unknown>>): KeyObject | null {
    if ("d" in jwk || "p" in jwk || "q" in jwk) {
        return null;
    }
    if (algorithm === "ES256" && (jwk.kty !== "EC" || jwk.crv !== "P-256")) {
        return null;
    }
    if (algorithm === "RS256") {
        if (jwk.kty !== "RSA" || typeof jwk.n !== "string" || Buffer.from(jwk.n, "base64url").length < 256) {
            return null;
        }
    }
    try {
        return createPublicKey({ key: jwk, format: "jwk" });
    } catch {
        return null;
    }
}
