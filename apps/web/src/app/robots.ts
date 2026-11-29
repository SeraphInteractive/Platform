import type { MetadataRoute } from "next";
import { privatePaths } from "@/Lib/Seo";
import { env } from "@/Server/Environment";

// WEB_APP_URL is only known at runtime
export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
    const { WEB_APP_URL } = env();
    return {
        rules: { userAgent: "*", allow: "/", disallow: [...privatePaths] },
        sitemap: `${WEB_APP_URL}/sitemap.xml`
    };
}
