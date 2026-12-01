import type { Metadata } from "next";

// the root layout is noindex by default; public pages opt in with this so a new private page is never indexed by accident
export const indexable: NonNullable<Metadata["robots"]> = { index: true, follow: true };

// keep in sync with the pages that spread `indexable` into their metadata
export const publicPaths: readonly string[] = [
    "/",
    "/voting",
    "/grabbox",
    "/grabbox/clustta",
    "/roadmap",
    "/positions",
    "/guidelines",
    "/rules",
    "/legal/terms",
    "/legal/privacy",
    "/legal/acceptable-use",
    "/legal/cla"
];

// signed-in or one-off flows that crawlers should never fetch
export const privatePaths: readonly string[] = ["/api/", "/auth/", "/clustta/", "/studio", "/me", "/profile", "/verify", "/cla"];
