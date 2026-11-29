import type { Metadata } from "next";
import { indexable } from "@/Lib/Seo";
import type { ReactNode } from "react";
import { RoadmapView } from "@/Features/Roadmap/RoadmapView";

export const metadata: Metadata = { title: "Roadmap", robots: indexable };

export default function RoadmapPage(): ReactNode {
    return <RoadmapView />;
}
