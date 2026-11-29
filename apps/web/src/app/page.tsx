import type { Metadata } from "next";
import type { ReactNode } from "react";
import { HomeView } from "@/Features/Home/HomeView";
import { indexable } from "@/Lib/Seo";

export const metadata: Metadata = { robots: indexable };

export default function HomePage(): ReactNode {
    return <HomeView />;
}
