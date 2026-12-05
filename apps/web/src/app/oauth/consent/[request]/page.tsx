import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ConsentView } from "@/Features/Oauth/ConsentView";

export const metadata: Metadata = { title: "Authorize application", referrer: "no-referrer", robots: { index: false, follow: false } };

export default async function OauthConsentPage({ params }: PageProps<"/oauth/consent/[request]">): Promise<ReactNode> {
    const { request } = await params;
    return <ConsentView requestId={request} />;
}
