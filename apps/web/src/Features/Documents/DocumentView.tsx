"use client";

import { DocumentSlug, legalDocumentSlugs, Role, type DocumentDto } from "@platform/contracts";
import { useQuery } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import type { StaticImageData } from "next/image";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import conductHeader from "@/Assets/headers/conduct.png";
import creditsHeader from "@/Assets/headers/credits.png";
import departmentsHeader from "@/Assets/headers/departments.png";
import fairPlayHeader from "@/Assets/headers/fair-play.png";
import grabBoxHeader from "@/Assets/headers/grab-box.png";
import licensingHeader from "@/Assets/headers/licensing.png";
import overviewHeader from "@/Assets/headers/overview.png";
import pipelineHeader from "@/Assets/headers/pipeline.png";
import serverRulesHeader from "@/Assets/headers/server-rules.png";
import votingHeader from "@/Assets/headers/voting.png";
import workspaceHeader from "@/Assets/headers/workspace.png";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { PageHeader } from "@/Components/Common/PageHeader";
import { ErrorState, LoadingRows } from "@/Components/Common/States";
import { Button } from "@/Components/Ui/button";
import { useSession } from "@/Hooks/UseSession";
import { formatDate } from "@/Lib/Format";
import { hasAtLeast } from "@/Lib/Roles";
import { cn } from "@/Lib/Utils";
import { documentNames, documentPaths, editorPath, getSectionName, resolveSectionHeaderKey, type SectionHeaderKey } from "./DocumentLinks";

const sectionHeaders: Readonly<Record<SectionHeaderKey, StaticImageData>> = {
    overview: overviewHeader,
    conduct: conductHeader,
    "server-rules": serverRulesHeader,
    licensing: licensingHeader,
    departments: departmentsHeader,
    voting: votingHeader,
    "fair-play": fairPlayHeader,
    "grab-box": grabBoxHeader,
    workspace: workspaceHeader,
    pipeline: pipelineHeader,
    credits: creditsHeader
};

export function DocumentSections({
    document,
    showHeaders = false
}: {
    readonly document: Pick<DocumentDto, "sections">;
    readonly showHeaders?: boolean;
}): ReactNode {
    return (
        <article className="max-w-[72ch] space-y-7 min-w-0 w-full">
            {document.sections.map((section, index) => {
                const name = getSectionName(section.title);
                const headerKey = showHeaders ? resolveSectionHeaderKey(section.id, section.title) : undefined;
                const headerImg = headerKey === undefined ? undefined : sectionHeaders[headerKey];
                const numberLabel = String(index + 1).padStart(2, "0");
                return (
                    <section
                        key={section.id}
                        id={section.id}
                        className="scroll-mt-20 space-y-3 border-t pt-6 first:border-t-0 first:pt-0 min-w-0"
                    >
                        <div className="space-y-1.5">
                            {showHeaders && (
                                <span className="text-muted-foreground block font-mono text-[11px] font-medium tabular-nums tracking-wider">
                                    {numberLabel}
                                </span>
                            )}
                            {headerImg !== undefined ? (
                                <h2 className="flex items-center" aria-label={`${index + 1}. ${name}`}>
                                    {/* uniform height keeps cap sizes consistent across different word lengths */}
                                    <Image
                                        src={headerImg}
                                        alt=""
                                        aria-hidden="true"
                                        loading="eager"
                                        className="h-6 w-auto max-w-full object-contain object-left sm:h-7 select-none"
                                    />
                                </h2>
                            ) : (
                                <h2 className="text-lg font-semibold tracking-tight">
                                    {index + 1}. {name}
                                </h2>
                            )}
                        </div>
                        <div className="doc-prose overflow-x-auto" dangerouslySetInnerHTML={{ __html: section.html }} />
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
    [DocumentSlug.Guidelines]: "Stairway Guidelines",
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
    const isRules = slug === DocumentSlug.Rules;
    const editAction = hasAtLeast(user, Role.Admin) ? (
        <Button asChild size="sm" variant="outline">
            <Link href={editorPath(slug)}>
                <Pencil />
                Edit
            </Link>
        </Button>
    ) : undefined;

    return (
        <>
            {isGuidelines ? (
                <PageHeader
                    title={data.title}
                    description={data.updatedAt === null ? undefined : `Updated ${formatDate(data.updatedAt)}`}
                    actions={
                        <div className="flex flex-wrap items-center gap-2">
                            <Button asChild size="sm" variant="ghost">
                                <Link href="/rules">Discord Rules</Link>
                            </Button>
                            {editAction}
                        </div>
                    }
                />
            ) : isRules ? (
                <header className="mb-8 space-y-4 border-b pb-5">
                    <div className="flex flex-wrap items-center justify-between gap-4">
                        <div className="min-w-0 space-y-1.5">
                            <h1 className="sr-only">{data.title}</h1>
                            <Image
                                src={serverRulesHeader}
                                alt=""
                                priority
                                className="h-6 w-auto max-w-full object-contain object-left sm:h-7 select-none"
                            />
                            <p className="text-muted-foreground text-xs">
                                Community standards synced to Discord.
                                {data.updatedAt !== null && ` Updated ${formatDate(data.updatedAt)}`}
                            </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            <Button asChild size="sm" variant="ghost">
                                <Link href="/guidelines#server-rules">Guidelines</Link>
                            </Button>
                            {editAction}
                        </div>
                    </div>
                </header>
            ) : (
                <PageHeader
                    title={data.title}
                    description={data.updatedAt === null ? undefined : `Updated ${formatDate(data.updatedAt)}`}
                    actions={editAction}
                />
            )}
            <div className="grid gap-10 lg:grid-cols-[14rem_1fr] min-w-0">
                <Contents document={data} />
                <div className="min-w-0 w-full">
                    <MobileContents document={data} />
                    <DocumentSections document={data} showHeaders={isGuidelines} />
                </div>
            </div>
        </>
    );
}
