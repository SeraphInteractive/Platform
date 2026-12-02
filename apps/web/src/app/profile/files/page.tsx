import type { Metadata } from "next";
import type { ReactNode } from "react";
import { WorkspaceFilesView } from "@/Features/Profile/WorkspaceFilesView";

export const metadata: Metadata = { title: "Workspace files" };

export default function ProfileFilesPage(): ReactNode {
    return <WorkspaceFilesView />;
}
