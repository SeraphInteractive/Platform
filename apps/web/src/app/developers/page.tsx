import type { Metadata } from "next";
import type { ReactNode } from "react";
import { DevelopersView } from "@/Features/Developers/DevelopersView";

export const metadata: Metadata = { title: "Developers", robots: { index: false, follow: false } };

export default function DevelopersPage(): ReactNode {
    return <DevelopersView />;
}
