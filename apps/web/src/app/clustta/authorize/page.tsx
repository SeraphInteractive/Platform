import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import { LoadingRows } from "@/Components/Common/States";
import { ClusttaAuthorizeView } from "@/Features/Grabbox/ClusttaAuthorizeView";

export const metadata: Metadata = {
    title: "Authorize Clustta Desktop",
    robots: { index: false, follow: false }
};

export default function ClusttaAuthorizePage(): ReactNode {
    return (
        <Suspense fallback={<LoadingRows rows={4} />}>
            <ClusttaAuthorizeView />
        </Suspense>
    );
}
