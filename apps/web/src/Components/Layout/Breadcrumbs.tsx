"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
    Breadcrumb,
    BreadcrumbItem,
    BreadcrumbLink,
    BreadcrumbList,
    BreadcrumbPage,
    BreadcrumbSeparator
} from "@/Components/Ui/breadcrumb";
import { segmentLabels } from "./Navigation";

interface BreadcrumbLabels {
    readonly labels: ReadonlyMap<string, string>;
    readonly setLabel: (segment: string, label: string | null) => void;
}

const BreadcrumbContext = createContext<BreadcrumbLabels>({ labels: new Map(), setLabel: () => undefined });

export function BreadcrumbProvider({ children }: { readonly children: ReactNode }): ReactNode {
    const [labels, setLabels] = useState<ReadonlyMap<string, string>>(new Map());
    const setLabel = useCallback((segment: string, label: string | null): void => {
        setLabels((current) => {
            if ((current.get(segment) ?? null) === label) {
                return current;
            }
            const next = new Map(current);
            if (label === null) {
                next.delete(segment);
            } else {
                next.set(segment, label);
            }
            return next;
        });
    }, []);
    const value = useMemo(() => ({ labels, setLabel }), [labels, setLabel]);
    return <BreadcrumbContext value={value}>{children}</BreadcrumbContext>;
}

export function useBreadcrumbLabel(segment: string, label: string | undefined): void {
    const { setLabel } = useContext(BreadcrumbContext);
    useEffect(() => {
        if (label === undefined) {
            return;
        }
        setLabel(segment, label);
        return () => {
            setLabel(segment, null);
        };
    }, [segment, label, setLabel]);
}

/** Render-anywhere form of useBreadcrumbLabel, for views that only know the label after early returns. */
export function BreadcrumbLabel({ segment, label }: { readonly segment: string; readonly label: string }): ReactNode {
    useBreadcrumbLabel(segment, label);
    return null;
}

/**
 * WCAG 2.4.2: dynamic routes share a static title ("Task", "Round"). When the view names the last segment,
 * put that name in front of the title so every page title is unique.
 */
function usePageTitleFromLabel(pathname: string, label: string | undefined): void {
    useEffect(() => {
        if (label === undefined) {
            return;
        }
        const original = document.title;
        document.title = `${label} · ${original}`;
        return () => {
            if (document.title === `${label} · ${original}`) {
                document.title = original;
            }
        };
    }, [pathname, label]);
}

export function Breadcrumbs(): ReactNode {
    const pathname = usePathname();
    const { labels } = useContext(BreadcrumbContext);
    const segments = pathname.split("/").filter((segment) => segment.length > 0);
    usePageTitleFromLabel(pathname, labels.get(segments.at(-1) ?? ""));
    if (segments.length === 0) {
        return <span className="text-sm font-medium">Overview</span>;
    }
    return (
        <Breadcrumb className="min-w-0">
            <BreadcrumbList className="flex-nowrap">
                {segments.map((segment, index) => {
                    const href = `/${segments.slice(0, index + 1).join("/")}`;
                    const label = labels.get(segment) ?? segmentLabels[segment];
                    const isLast = index === segments.length - 1;
                    return (
                        <Fragment key={href}>
                            {index > 0 && <BreadcrumbSeparator />}
                            <BreadcrumbItem className={isLast ? "min-w-0" : "hidden sm:inline-flex"}>
                                {isLast ? (
                                    <BreadcrumbPage className="truncate">
                                        {label ?? (
                                            <>
                                                <span aria-hidden="true">…</span>
                                                <span className="sr-only">Loading</span>
                                            </>
                                        )}
                                    </BreadcrumbPage>
                                ) : label === undefined ? (
                                    <span className="text-muted-foreground">
                                        <span aria-hidden="true">…</span>
                                        <span className="sr-only">Loading</span>
                                    </span>
                                ) : (
                                    <BreadcrumbLink asChild>
                                        <Link href={href as Route}>{label}</Link>
                                    </BreadcrumbLink>
                                )}
                            </BreadcrumbItem>
                        </Fragment>
                    );
                })}
            </BreadcrumbList>
        </Breadcrumb>
    );
}
