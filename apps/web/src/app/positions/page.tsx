import type { Metadata } from "next";
import { indexable } from "@/Lib/Seo";
import type { ReactNode } from "react";
import { PositionsView } from "@/Features/Positions/PositionsView";

export const metadata: Metadata = { title: "Positions", robots: indexable };

export default function PositionsPage(): ReactNode {
    return <PositionsView />;
}
