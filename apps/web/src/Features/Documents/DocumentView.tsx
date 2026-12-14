"use client";

import { DocumentSlug, legalDocumentSlugs, Role, type DocumentDto } from "@platform/contracts";
import { useQuery } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import bannerImage from "@/Assets/project-stairway-what-is-it.png";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { PageHeader } from "@/Components/Common/PageHeader";
import { ErrorState, LoadingRows } from "@/Components/Common/States";
import { Button } from "@/Components/Ui/button";
import { useSession } from "@/Hooks/UseSession";
import { formatDate } from "@/Lib/Format";
import { hasAtLeast } from "@/Lib/Roles";
import { cn } from "@/Lib/Utils";
import { documentNames, documentPaths, editorPath } from "./DocumentLinks";

const shortTitleMap: Record<string, string> = {
    "Overview & Roles": "Overview",
    "Code of Conduct & Studio Demeanor": "Conduct",
    "Intellectual Property, Licensing & Contributor Agreement": "Licensing",
    "Voting System & Mathematical Invariants": "Voting",
    "Fair Play & Anti-Cheat Telemetry": "Fair Play",
    "Grab-Box System & Deliverable Standards": "Grab-Box",
    "Production Pipeline & Supervisor QA": "Pipeline"
};

function getSectionName(title: string): string {
    const trimmed = title.trim();
    if (shortTitleMap[trimmed] !== undefined) {
        return shortTitleMap[trimmed];
    }
    return trimmed.replace(/^(?:\d+\.|\d+\s*[-–—])\s*/u, "");
}

export function DocumentSections({ document }: { readonly document: Pick<DocumentDto, "sections"> }): ReactNode {
    return (
        <article className="max-w-[70ch] space-y-12 min-w-0 w-full">
            {document.sections.map((section, index) => {
                const name = getSectionName(section.title);
                return (
                    <section key={section.id} id={section.id} className="scroll-mt-20 space-y-4 min-w-0">
                        <h2 className="text-lg font-semibold tracking-tight">
                            {index + 1}. {name}
                        </h2>
                        <div className="doc-prose" dangerouslySetInnerHTML={{ __html: section.html }} />
                    </section>
                );
            })}
        </article>
    );
}

function Contents({ document }: { readonly document: DocumentDto }): ReactNode {
    const isLegal = legalDocumentSlugs.includes(document.slug);
    return (
        <nav aria-label="On this page" className="hidden space-y-6 lg:block">
            <div className="sticky top-20 space-y-6">
                {isLegal && (
                    <ul className="space-y-1.5 text-sm">
                        {legalDocumentSlugs.map((slug) => (
                            <li key={slug}>
                                <Link
                                    href={documentPaths[slug]}
                                    className={cn(
                                        "hover:text-foreground transition-colors",
                                        slug === document.slug ? "text-foreground font-medium" : "text-muted-foreground"
                                    )}
                                >
                                    {documentNames[slug]}
                                </Link>
                            </li>
                        ))}
                    </ul>
                )}
                <ol className={cn("space-y-2 text-xs", isLegal && "border-l pl-3")}>
                    {document.sections.map((section, index) => {
                        const name = getSectionName(section.title);
                        return (
                            <li key={section.id}>
                                <a
                                    href={`#${section.id}`}
                                    className="text-muted-foreground hover:text-foreground flex items-baseline gap-2.5 transition-colors leading-relaxed"
                                >
                                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                                        {String(index + 1).padStart(2, "0")}
                                    </span>
                                    <span className="leading-snug">{name}</span>
                                </a>
                            </li>
                        );
                    })}
                </ol>
            </div>
        </nav>
    );
}

function MobileContents({ document }: { readonly document: DocumentDto }): ReactNode {
    const isLegal = legalDocumentSlugs.includes(document.slug);
    return (
        <nav aria-label="On this page" className="lg:hidden rounded-md border bg-muted/20 p-3 mb-6 space-y-3">
            {isLegal && (
                <div className="flex flex-wrap gap-1.5 border-b pb-2 text-xs">
                    {legalDocumentSlugs.map((slug) => (
                        <Link
                            key={slug}
                            href={documentPaths[slug]}
                            className={cn(
                                "rounded px-2 py-0.5 transition-colors",
                                slug === document.slug
                                    ? "bg-accent text-foreground font-medium"
                                    : "text-muted-foreground hover:text-foreground"
                            )}
                        >
                            {documentNames[slug]}
                        </Link>
                    ))}
                </div>
            )}
            <details className="group">
                <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground list-none flex items-center justify-between">
                    <span>On this page ({document.sections.length} sections)</span>
                    <span className="text-[10px] text-muted-foreground transition-transform group-open:rotate-180">▼</span>
                </summary>
                <ol className="mt-2.5 space-y-2 text-xs border-t pt-2">
                    {document.sections.map((section, index) => {
                        const name = getSectionName(section.title);
                        return (
                            <li key={section.id}>
                                <a
                                    href={`#${section.id}`}
                                    className="text-muted-foreground hover:text-foreground flex items-baseline gap-2.5 transition-colors leading-relaxed"
                                >
                                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                                        {String(index + 1).padStart(2, "0")}
                                    </span>
                                    <span className="leading-snug">{name}</span>
                                </a>
                            </li>
                        );
                    })}
                </ol>
            </details>
        </nav>
    );
}

/** Heading for the loading and error states, before the document's own title is known. */
const fallbackTitles: Readonly<Record<DocumentSlug, string>> = {
    [DocumentSlug.Guidelines]: "Guidelines",
    [DocumentSlug.Rules]: "Rules",
    [DocumentSlug.Terms]: "Terms of Service",
    [DocumentSlug.Privacy]: "Privacy Policy",
    [DocumentSlug.AcceptableUse]: "Acceptable Use Policy",
    [DocumentSlug.Cla]: "Contributor License Agreement"
};

export function DocumentView({ slug }: { readonly slug: DocumentSlug }): ReactNode {
    const { user } = useSession();
    const document = useQuery({ queryKey: queryKeys.document(slug), queryFn: () => platformApi.document(slug) });

    if (document.isPending || document.isError) {
        return (
            <>
                <h1 className="sr-only">{fallbackTitles[slug]}</h1>
                {document.isPending ? (
                    <LoadingRows rows={6} />
                ) : (
                    <ErrorState error={document.error} onRetry={() => void document.refetch()} />
                )}
            </>
        );
    }
    const data = document.data;
    const isGuidelines = slug === DocumentSlug.Guidelines;

    return (
        <>
            {isGuidelines ? (
                <div className="relative mb-6 flex flex-col items-center justify-center pt-2">
                    <h1 className="sr-only">{data.title}</h1>
                    {hasAtLeast(user, Role.Admin) && (
                        <div className="absolute right-0 top-0">
                            <Button asChild size="sm" variant="outline">
                                <Link href={editorPath(slug)}>
                                    <Pencil />
                                    Edit
                                </Link>
                            </Button>
                        </div>
                    )}
                    <Image src={bannerImage} alt="" priority className="h-auto w-full max-w-md sm:max-w-lg md:max-w-2xl select-none" />
                </div>
            ) : (
                <PageHeader
                    title={data.title}
                    description={data.updatedAt === null ? undefined : `Updated ${formatDate(data.updatedAt)}`}
                    actions={
                        hasAtLeast(user, Role.Admin) ? (
                            <Button asChild size="sm" variant="outline">
                                <Link href={editorPath(slug)}>
                                    <Pencil />
                                    Edit
                                </Link>
                            </Button>
                        ) : undefined
                    }
                />
            )}
            <div className="grid gap-10 lg:grid-cols-[14rem_1fr] min-w-0">
                <Contents document={data} />
                <div className="min-w-0 w-full">
                    <MobileContents document={data} />
                    <DocumentSections document={data} />
                </div>
            </div>
        </>
    );
}
