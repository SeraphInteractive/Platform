import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

function gitOutput(...args: string[]): string {
    try {
        return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
        return "";
    }
}

// Build information for the footer. CI sets APP_* (see the Images workflow). Local builds read Git, if it is available.
function buildInfo(): Record<string, string> {
    const latestTag = (): string => gitOutput("tag", "--list", "v*", "--sort=-v:refname").split("\n")[0] ?? "";
    const version = (process.env.APP_VERSION || latestTag()).replace(/^v/, "");
    const commit = process.env.APP_COMMIT || gitOutput("rev-parse", "HEAD");
    const channel = process.env.APP_CHANNEL || "development";
    return {
        NEXT_PUBLIC_APP_VERSION: /^\d+\.\d+\.\d+$/.test(version) ? version : "",
        NEXT_PUBLIC_APP_COMMIT: /^[0-9a-f]{7,40}$/.test(commit) ? commit : "",
        NEXT_PUBLIC_APP_CHANNEL: ["production", "canary"].includes(channel) ? channel : "development"
    };
}

const securityHeaders = [
    { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" }
];

const nextConfig: NextConfig = {
    output: "standalone",
    outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
    poweredByHeader: false,
    reactStrictMode: true,
    typedRoutes: true,
    images: { unoptimized: true },
    env: buildInfo(),
    async redirects() {
        return [
            { source: "/admin", destination: "/studio", permanent: false },
            { source: "/docs", destination: "/guidelines", permanent: false },
            { source: "/progress", destination: "/roadmap", permanent: false }
        ];
    },
    async rewrites() {
        const scriptInternalUrl =
            process.env.SCRIPT_INTERNAL_URL || (process.env.NODE_ENV === "production" ? "http://script:3000" : "http://localhost:3002");
        return [
            {
                source: "/studio/script",
                destination: `${scriptInternalUrl}/studio/script`
            },
            {
                source: "/studio/script/:path*",
                destination: `${scriptInternalUrl}/studio/script/:path*`
            }
        ];
    },
    async headers() {
        return [{ source: "/:path*", headers: securityHeaders }];
    }
};

export default nextConfig;
