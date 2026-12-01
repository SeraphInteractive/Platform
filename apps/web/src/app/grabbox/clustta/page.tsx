import type { Metadata } from "next";
import { indexable } from "@/Lib/Seo";
import { Suspense, type ReactNode } from "react";
import { LoadingRows } from "@/Components/Common/States";
import { ClusttaSetupView } from "@/Features/Grabbox/ClusttaSetupView";

export const metadata: Metadata = {
    title: "Clustta 3D Setup",
    description: "How to get Contributor access via Discord portfolio review and connect Blender with Project Stairway's Clustta server.",
    robots: indexable
};

export default function ClusttaSetupPage(): ReactNode {
    return (
        <Suspense fallback={<LoadingRows rows={4} />}>
            <ClusttaSetupView />
        </Suspense>
    );
}
