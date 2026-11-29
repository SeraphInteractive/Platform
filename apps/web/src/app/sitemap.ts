import type { MetadataRoute } from "next";
import { publicPaths } from "@/Lib/Seo";
import { env } from "@/Server/Environment";

// WEB_APP_URL is only known at runtime
export const dynamic = "force-dynamic";

export default function sitemap(): MetadataRoute.Sitemap {
    const { WEB_APP_URL } = env();
    return publicPaths.map((path) => ({ url: `${WEB_APP_URL}${path === "/" ? "" : path}` }));
}
