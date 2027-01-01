import { DocumentSlug } from "@platform/contracts";
import type { Route } from "next";

export const documentPaths: Readonly<Record<DocumentSlug, Route>> = {
    [DocumentSlug.Guidelines]: "/guidelines",
    [DocumentSlug.Rules]: "/rules",
    [DocumentSlug.Terms]: "/legal/terms",
    [DocumentSlug.Privacy]: "/legal/privacy",
    [DocumentSlug.AcceptableUse]: "/legal/acceptable-use",
    [DocumentSlug.Cla]: "/legal/cla"
};

export const documentNames: Readonly<Record<DocumentSlug, string>> = {
    [DocumentSlug.Guidelines]: "Stairway Guidelines",
    [DocumentSlug.Rules]: "Discord Rules",
    [DocumentSlug.Terms]: "Terms of Service",
    [DocumentSlug.Privacy]: "Privacy Policy",
    [DocumentSlug.AcceptableUse]: "Acceptable Use Policy",
    [DocumentSlug.Cla]: "Contributor License Agreement"
};

export function editorPath(slug: DocumentSlug): Route {
    return `/studio/content/${slug}` as Route;
}

export type SectionHeaderKey =
    | "overview"
    | "conduct"
    | "server-rules"
    | "licensing"
    | "departments"
    | "voting"
    | "fair-play"
    | "grab-box"
    | "workspace"
    | "pipeline"
    | "credits";

const shortTitleMap: Record<string, string> = {
    "Overview & Roles": "Overview",
    "Code of Conduct & Studio Demeanor": "Conduct",
    "Intellectual Property, Licensing & Contributor Agreement": "Licensing",
    "Voting System & Mathematical Invariants": "Voting",
    "Fair Play & Anti-Cheat Telemetry": "Fair Play",
    "Grab-Box System & Deliverable Standards": "Grab-Box",
    "Production Pipeline & Supervisor QA": "Pipeline"
};

const headerAliases: Readonly<Record<string, SectionHeaderKey>> = {
    overview: "overview",
    conduct: "conduct",
    "server-rules": "server-rules",
    rules: "server-rules",
    licensing: "licensing",
    departments: "departments",
    voting: "voting",
    "fair-play": "fair-play",
    "grab-box": "grab-box",
    grabbox: "grab-box",
    workspace: "workspace",
    pipeline: "pipeline",
    credits: "credits"
};

export function getSectionName(title: string): string {
    const trimmed = title.trim();
    if (shortTitleMap[trimmed] !== undefined) {
        return shortTitleMap[trimmed];
    }
    return trimmed.replace(/^(?:\d+\.|\d+\s*[-\u2013\u2014])\s*/u, "");
}

export function resolveSectionHeaderKey(id: string, title: string): SectionHeaderKey | undefined {
    const normalizedId = id.trim().toLowerCase();
    if (headerAliases[normalizedId] !== undefined) {
        return headerAliases[normalizedId];
    }
    const slugFromTitle = getSectionName(title)
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, "-")
        .replace(/^-+|-+$/gu, "");
    return headerAliases[slugFromTitle];
}
