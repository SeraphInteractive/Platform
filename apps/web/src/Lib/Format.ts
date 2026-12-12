import {
    DepartmentSlug,
    DifficultyTier,
    EntryStatus,
    PollType,
    RoundStatus,
    ShotStatus,
    ShotType,
    SubmissionStatus,
    Specialty
} from "@platform/contracts";

const timeFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const dayNames: Readonly<Record<number, string>> = { [-1]: "Yesterday", 0: "Today", 1: "Tomorrow" };

function calendarDayOffset(date: Date, now: Date): number {
    const start = (value: Date): number => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
    return Math.round((start(date) - start(now)) / (24 * 3600 * 1000));
}

const relativeFormat = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

const relativeUnits: readonly [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 365 * 24 * 3600],
    ["month", 30 * 24 * 3600],
    ["week", 7 * 24 * 3600],
    ["day", 24 * 3600],
    ["hour", 3600],
    ["minute", 60],
    ["second", 1]
];

export function formatDate(value: string | null): string {
    return value === null ? "Not set" : dateFormat.format(new Date(value));
}

export function formatDateTime(value: string | null, now: Date = new Date()): string {
    if (value === null) {
        return "Not set";
    }
    const date = new Date(value);
    const time = timeFormat.format(date);
    const named = dayNames[calendarDayOffset(date, now)];
    if (named !== undefined) {
        return `${named}, ${time}`;
    }
    return `${date.getFullYear() === now.getFullYear() ? dayFormat.format(date) : dateFormat.format(date)}, ${time}`;
}

export function formatRelative(value: string, now: number = Date.now()): string {
    const seconds = Math.round((new Date(value).getTime() - now) / 1000);
    for (const [unit, size] of relativeUnits) {
        if (Math.abs(seconds) >= size || unit === "second") {
            return relativeFormat.format(Math.round(seconds / size), unit);
        }
    }
    return relativeFormat.format(0, "second");
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
    return `${count.toLocaleString("en-US")} ${count === 1 ? singular : plural}`;
}

export function formatPercent(value: number, digits = 1): string {
    return `${value.toFixed(digits)}%`;
}

export function formatNumber(value: number, digits = 2): string {
    return Number.isInteger(value) ? value.toLocaleString("en-US") : value.toFixed(digits);
}

export function formatBytes(bytes: number): string {
    const units = ["B", "KB", "MB", "GB"];
    let size = bytes;
    let index = 0;
    while (size >= 1024 && index < units.length - 1) {
        size /= 1024;
        index++;
    }
    return `${size.toFixed(index === 0 ? 0 : 1)} ${units[index] ?? "B"}`;
}

export function toLocalInputValue(value: string | null): string {
    if (value === null) {
        return "";
    }
    const date = new Date(value);
    const offsetMs = date.getTimezoneOffset() * 60_000;
    return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
}

export function fromLocalInputValue(value: string): string | null {
    if (value.trim().length === 0) {
        return null;
    }
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export const pollTypeLabels: Readonly<Record<PollType, string>> = {
    [PollType.RankedChoice]: "Ranked choice",
    [PollType.Binary]: "Binary"
};

export const roundStatusLabels: Readonly<Record<RoundStatus, string>> = {
    [RoundStatus.Draft]: "Draft",
    [RoundStatus.Open]: "Open",
    [RoundStatus.UnderReview]: "Under Review",
    [RoundStatus.Voting]: "Voting",
    [RoundStatus.Finalized]: "Finalized"
};

export const entryStatusLabels: Readonly<Record<EntryStatus, string>> = {
    [EntryStatus.PendingReview]: "Pending review",
    [EntryStatus.Approved]: "Approved",
    [EntryStatus.Rejected]: "Rejected",
    [EntryStatus.Flagged]: "Flagged"
};

export const shotStatusLabels: Readonly<Record<ShotStatus, string>> = {
    [ShotStatus.Available]: "Available",
    [ShotStatus.Claimed]: "Claimed",
    [ShotStatus.Submitted]: "Submitted",
    [ShotStatus.Approved]: "Approved"
};

export const submissionStatusLabels: Readonly<Record<SubmissionStatus, string>> = {
    [SubmissionStatus.PendingReview]: "Pending review",
    [SubmissionStatus.RevisionRequested]: "Revision requested",
    [SubmissionStatus.Approved]: "Approved"
};

export const difficultyLabels: Readonly<Record<DifficultyTier, string>> = {
    [DifficultyTier.Easy]: "Easy",
    [DifficultyTier.Medium]: "Medium",
    [DifficultyTier.Hard]: "Hard",
    [DifficultyTier.Complex]: "Complex"
};

const specialtyLabelOverrides: Readonly<Partial<Record<Specialty, string>>> = {
    [Specialty.ModelingAndSurfacingSupervisor]: "Modeling and Surfacing Supervisor",
    [Specialty.LayoutPrevisSupervisor]: "Layout / Previs Supervisor",
    [Specialty.CfxVfxSupervisor]: "CFX and VFX Supervisor",
    [Specialty.LightingCompositingSupervisor]: "Lighting and Compositing Supervisor",
    [Specialty.LightingAndVfxLead]: "Lighting and VFX Lead",
    [Specialty.ModelingAndSurfacingLead]: "Modeling and Surfacing Lead"
};

export function specialtyLabel(specialty: Specialty): string {
    const override = specialtyLabelOverrides[specialty];
    if (override !== undefined) {
        return override;
    }
    const words = specialty.split("_").map((word) => {
        if (word === "3d") {
            return "3D";
        }
        if (word === "cfx" || word === "vfx") {
            return word.toUpperCase();
        }
        return `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
    });
    return words.join(" ");
}

export const shotTypeLabels: Readonly<Record<ShotType, string>> = {
    [ShotType.ConceptArt]: "Concept Art",
    [ShotType.Modelling3d]: "3D Modelling",
    [ShotType.Rigging]: "Rigging",
    [ShotType.SurfaceTextureArt]: "Surface / Texture Art",
    [ShotType.Animation]: "Animation",
    [ShotType.Lighting]: "Lighting",
    [ShotType.Vfx]: "VFX",
    [ShotType.VideoEditing]: "Video Editing",
    [ShotType.SoundDesign]: "Sound Design",
    [ShotType.VoiceActing]: "Voice Acting"
};

export const departmentSlugLabels: Readonly<Record<DepartmentSlug, string>> = {
    [DepartmentSlug.ArtAndWriting]: "Art and Writing",
    [DepartmentSlug.Assets]: "Assets",
    [DepartmentSlug.Animation]: "Animation",
    [DepartmentSlug.LightingAndVfx]: "Lighting and VFX",
    [DepartmentSlug.PostProduction]: "Post-Production"
};

export interface CountdownParts {
    readonly prefix: string | undefined;
    readonly value: string;
}

interface NarrowDurationFormatter {
    format(duration: { days?: number; hours?: number; minutes?: number; seconds?: number }): string;
}

type IntlWithDurationFormat = typeof Intl & {
    DurationFormat?: new (locale: string, options: { style: "narrow" }) => NarrowDurationFormatter;
};

const durationFormatter: NarrowDurationFormatter | null = (() => {
    const intl = typeof Intl === "undefined" ? undefined : (Intl as IntlWithDurationFormat);
    return typeof intl?.DurationFormat === "function" ? new intl.DurationFormat("en-US", { style: "narrow" }) : null;
})();

function formatDurationValue(diffMs: number): string {
    const totalSeconds = Math.max(0, Math.floor(diffMs / 1000));
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (durationFormatter !== null) {
        const units = days >= 1 ? { days, hours } : hours >= 1 ? { hours, minutes } : { minutes, seconds };
        const formatted = durationFormatter.format(units);
        if (formatted.length > 0) {
            return formatted;
        }
    }
    if (days >= 1) {
        return `${days}d ${hours}h`;
    }
    if (hours >= 1) {
        return `${hours}h ${minutes}m`;
    }
    return `${minutes}m ${seconds}s`;
}

export function formatRemainingParts(diffMs: number, prefix?: string): CountdownParts {
    const cleanPrefix = prefix?.trim();
    const base = formatDurationValue(diffMs);
    // skip trailing "left" whenever prefix already reads "... in" (e.g. "Submissions close in 18d 4h")
    const hasInSuffix = cleanPrefix !== undefined && /\bin$/iu.test(cleanPrefix);
    return {
        prefix: cleanPrefix,
        value: hasInSuffix ? base : `${base} left`
    };
}
