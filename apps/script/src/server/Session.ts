import "server-only";
import { randomBytes, createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

const isProduction = process.env.NODE_ENV === "production";
const loopbackHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function cookieName(base: string): string {
    return isProduction ? `__Host-${base}` : base;
}

export const sessionCookieName = (): string => cookieName("script_session");
export const verifierCookieName = (): string => cookieName("script_pkce");

const tokenPattern = /^[A-Za-z0-9_\-.~+/=]{16,512}$/u;
const verifierPattern = /^[A-Za-z0-9\-._~]{43,128}$/u;
const verifierTtlSeconds = 10 * 60;

export function readSessionToken(request: NextRequest): string | null {
    const authHeader = request.headers.get("authorization");
    if (authHeader?.startsWith("Bearer ")) {
        const token = authHeader.slice(7).trim();
        if (tokenPattern.test(token)) return token;
    }
    const value =
        request.cookies.get(sessionCookieName())?.value ??
        request.cookies.get("__Host-platform_session")?.value ??
        request.cookies.get("platform_session")?.value ??
        request.cookies.get(cookieName("platform_session"))?.value ??
        request.cookies.get("mcs_auth_token")?.value;
    return value !== undefined && tokenPattern.test(value) ? value : null;
}

export function setSessionCookie(response: NextResponse, token: string, expiresAt: Date): void {
    response.cookies.set(sessionCookieName(), token, {
        httpOnly: true,
        secure: isProduction,
        sameSite: "lax",
        path: "/",
        expires: expiresAt
    });
}

export function clearSessionCookie(response: NextResponse): void {
    response.cookies.set(sessionCookieName(), "", {
        httpOnly: true,
        secure: isProduction,
        sameSite: "lax",
        path: "/",
        maxAge: 0
    });
}

export function createPkcePair(): { verifier: string; challenge: string } {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
    return { verifier, challenge };
}

export function setVerifierCookie(response: NextResponse, verifier: string): void {
    response.cookies.set(verifierCookieName(), verifier, {
        httpOnly: true,
        secure: isProduction,
        sameSite: "lax",
        path: "/",
        maxAge: verifierTtlSeconds
    });
}

export function readVerifier(request: NextRequest): string | null {
    const value = request.cookies.get(verifierCookieName())?.value;
    return value !== undefined && verifierPattern.test(value) ? value : null;
}

export function clearVerifierCookie(response: NextResponse): void {
    response.cookies.set(verifierCookieName(), "", {
        httpOnly: true,
        secure: isProduction,
        sameSite: "lax",
        path: "/",
        maxAge: 0
    });
}

function parseOrigin(value: string | undefined | null): string | null {
    if (!value) {
        return null;
    }
    try {
        const parsed = new URL(value);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return null;
        }
        return parsed.origin;
    } catch {
        return null;
    }
}

function configuredOrigins(): Set<string> {
    const candidates = [process.env.WEB_APP_URL, process.env.NEXT_PUBLIC_APP_URL, ...(process.env.CORS_ORIGINS ?? "").split(",")];
    const origins = new Set<string>();
    for (const candidate of candidates) {
        const origin = parseOrigin(candidate?.trim());
        if (origin !== null) {
            origins.add(origin);
        }
    }
    return origins;
}

function requestOrigins(request: NextRequest): Set<string> {
    const origins = new Set<string>();
    const urlOrigin = parseOrigin(request.nextUrl.origin);
    if (urlOrigin !== null) {
        origins.add(urlOrigin);
    }
    const rawHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    const host = rawHost?.split(",")[0]?.trim();
    if (host && !/[/\\@\s]/u.test(host)) {
        const rawProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
        const proto = rawProto === "http" || rawProto === "https" ? rawProto : process.env.NODE_ENV === "production" ? "https" : "http";
        const hostOrigin = parseOrigin(`${proto}://${host}`);
        if (hostOrigin !== null) {
            origins.add(hostOrigin);
        }
    }
    return origins;
}

function allowedOrigins(request: NextRequest): Set<string> {
    const configured = configuredOrigins();
    if (configured.size === 0) {
        return requestOrigins(request);
    }
    if (process.env.NODE_ENV === "development") {
        // allow local dev loops when root .env carries a remote web url
        for (const candidate of requestOrigins(request)) {
            if (loopbackHosts.has(new URL(candidate).hostname)) {
                configured.add(candidate);
            }
        }
    }
    return configured;
}

export function isSameOrigin(request: NextRequest): boolean {
    const allowed = allowedOrigins(request);
    const originHeader = request.headers.get("origin");
    if (originHeader !== null) {
        const parsedOrigin = parseOrigin(originHeader);
        return parsedOrigin !== null && allowed.has(parsedOrigin);
    }

    const secFetchSite = request.headers.get("sec-fetch-site");
    if (secFetchSite !== null) {
        // reject same-site sibling subdomains as well as cross-site when Origin is omitted
        return secFetchSite === "same-origin";
    }

    const referer = request.headers.get("referer");
    if (referer !== null) {
        const refererOrigin = parseOrigin(referer);
        return refererOrigin !== null && allowed.has(refererOrigin);
    }

    // reject requests that omit all origin indicators to prevent null-origin CSRF bypasses
    return false;
}

export function rejectCrossOrigin(): NextResponse {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403, headers: { "Cache-Control": "no-store" } });
}
