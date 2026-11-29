import type { Metadata } from "next";
import { indexable } from "@/Lib/Seo";
import type { ReactNode } from "react";
import { DocumentSlug } from "@platform/contracts";
import { DocumentView } from "@/Features/Documents/DocumentView";

export const metadata: Metadata = { title: "Contributor License Agreement", robots: indexable };

export default function ClaDocumentPage(): ReactNode {
    return <DocumentView slug={DocumentSlug.Cla} />;
}
