import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import { LoadingRows } from "@/Components/Common/States";
import { BlenderAuthorizeView } from "@/Features/Profile/BlenderAuthorizeView";

export const metadata: Metadata = { title: "Connect Blender" };

export default function BlenderAuthorizePage(): ReactNode {
    return (
        <Suspense fallback={<LoadingRows rows={3} />}>
            <BlenderAuthorizeView />
        </Suspense>
    );
}
