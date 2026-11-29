import type { Metadata } from "next";
import { indexable } from "@/Lib/Seo";
import type { ReactNode } from "react";
import { RoundsView } from "@/Features/Voting/RoundsView";

export const metadata: Metadata = { title: "Voting", robots: indexable };

export default function VotingPage(): ReactNode {
    return <RoundsView />;
}
