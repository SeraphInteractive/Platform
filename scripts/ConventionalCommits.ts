// Conventional Commits 1.0.0 parser and release helpers. https://www.conventionalcommits.org/en/v1.0.0/
// This file has no dependencies, so Node runs it directly (node scripts/Release.ts).

export const commitTypes = ["feat", "fix", "perf", "refactor", "docs", "style", "test", "build", "ci", "chore", "revert"] as const;

export type CommitType = (typeof commitTypes)[number];

export type Bump = "major" | "minor" | "patch";

export interface ParsedCommit {
    type: CommitType;
    scope: string | null;
    subject: string;
    breaking: boolean;
}

export interface Commit {
    hash: string;
    header: string;
    body: string;
}

export interface Version {
    major: number;
    minor: number;
    patch: number;
}

export const maxHeaderLength = 100;

const headerPattern = /^(?<type>[a-z]+)(?:\((?<scope>[^()\r\n]*)\))?(?<breaking>!)?: (?<subject>.*)$/;
const scopePattern = /^[a-z0-9][a-z0-9._/-]*(?:, ?[a-z0-9][a-z0-9._/-]*)*$/;
const breakingFooterPattern = /^BREAKING[ -]CHANGE: \S/m;
const versionPattern = /^v?(\d+)\.(\d+)\.(\d+)$/;

// Commits that Git or GitHub write. They do not follow the specification and must not fail a check.
const ignoredHeaderPatterns = [
    /^Merge pull request #\d+ /,
    /^Merge (?:remote-tracking )?branch '/,
    /^Merge [0-9a-f]{7,40} into [0-9a-f]{7,40}$/
];

function isCommitType(value: string): value is CommitType {
    return (commitTypes as readonly string[]).includes(value);
}

export function isIgnoredHeader(header: string): boolean {
    return ignoredHeaderPatterns.some((pattern) => pattern.test(header));
}

export function parseHeader(header: string, body = ""): ParsedCommit | null {
    const match = headerPattern.exec(header.trim());
    const groups = match?.groups;
    if (groups === undefined) {
        return null;
    }
    const type = groups.type ?? "";
    if (!isCommitType(type)) {
        return null;
    }
    return {
        type,
        scope: groups.scope === undefined || groups.scope === "" ? null : groups.scope,
        subject: (groups.subject ?? "").trim(),
        breaking: groups.breaking === "!" || breakingFooterPattern.test(body)
    };
}

// Returns a list of problems. An empty list means the message is valid.
export function lintHeader(header: string): string[] {
    const trimmed = header.trim();
    if (trimmed.length === 0) {
        return ["The message is empty."];
    }
    if (/^(?:fixup|squash|amend)! /.test(trimmed)) {
        return ["Squash fixup commits before you request a merge (git rebase -i --autosquash)."];
    }

    const problems: string[] = [];
    const match = headerPattern.exec(trimmed);
    const groups = match?.groups;
    if (groups === undefined) {
        return [`The header must look like "type(scope): subject". Allowed types: ${commitTypes.join(", ")}.`];
    }

    const type = groups.type ?? "";
    if (!isCommitType(type)) {
        problems.push(`"${type}" is not an allowed type. Allowed types: ${commitTypes.join(", ")}.`);
    }
    if (groups.scope !== undefined && !scopePattern.test(groups.scope)) {
        problems.push(`The scope "${groups.scope}" must be lowercase words, for example "web", "api" or "discord".`);
    }
    const subject = groups.subject ?? "";
    if (subject.trim().length === 0) {
        problems.push("The subject is empty.");
    } else if (subject !== subject.trimStart()) {
        problems.push("Put exactly one space after the colon.");
    } else if (subject.endsWith(".")) {
        problems.push("Do not end the subject with a period.");
    }
    if (trimmed.length > maxHeaderLength) {
        problems.push(`The header is ${trimmed.length} characters. The maximum is ${maxHeaderLength}.`);
    }
    return problems;
}

export function parseVersion(value: string): Version | null {
    const match = versionPattern.exec(value.trim());
    if (match === null) {
        return null;
    }
    return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

export function formatVersion(version: Version): string {
    return `${version.major}.${version.minor}.${version.patch}`;
}

// Every release is at least a patch, so each production deployment has its own version.
export function releaseBump(commits: readonly Commit[]): Bump {
    let bump: Bump = "patch";
    for (const commit of commits) {
        const parsed = parseHeader(commit.header, commit.body);
        if (parsed === null) {
            continue;
        }
        if (parsed.breaking) {
            return "major";
        }
        if (parsed.type === "feat") {
            bump = "minor";
        }
    }
    return bump;
}

export function nextVersion(current: Version, bump: Bump): Version {
    // Before 1.0.0, breaking changes bump the minor version (SemVer 2.0.0, item 4).
    if (current.major === 0 && bump === "major") {
        return { major: 0, minor: current.minor + 1, patch: 0 };
    }
    switch (bump) {
        case "major":
            return { major: current.major + 1, minor: 0, patch: 0 };
        case "minor":
            return { major: current.major, minor: current.minor + 1, patch: 0 };
        case "patch":
            return { major: current.major, minor: current.minor, patch: current.patch + 1 };
    }
}

interface Section {
    title: string;
    matches: (commit: ParsedCommit) => boolean;
}

const sections: Section[] = [
    { title: "Features", matches: (commit) => commit.type === "feat" },
    { title: "Bug fixes", matches: (commit) => commit.type === "fix" && !isDependencyScope(commit.scope) },
    { title: "Performance", matches: (commit) => commit.type === "perf" },
    { title: "Reverts", matches: (commit) => commit.type === "revert" },
    { title: "Dependencies", matches: (commit) => isDependencyScope(commit.scope) },
    { title: "Documentation", matches: (commit) => commit.type === "docs" },
    { title: "Refactoring", matches: (commit) => commit.type === "refactor" || commit.type === "style" },
    { title: "Build, CI and tests", matches: (commit) => commit.type === "build" || commit.type === "ci" || commit.type === "test" },
    { title: "Maintenance", matches: (commit) => commit.type === "chore" }
];

function isDependencyScope(scope: string | null): boolean {
    return scope === "deps" || scope === "deps-dev";
}

export interface NotesOptions {
    repositoryUrl: string;
    previousTag: string | null;
    tag: string;
}

export function releaseNotes(commits: readonly Commit[], options: NotesOptions): string {
    const commitUrl = (hash: string): string => `${options.repositoryUrl}/commit/${hash}`;
    const line = (subject: string, scope: string | null, hash: string): string =>
        `- ${scope === null ? "" : `**${scope}:** `}${subject} ([${hash.slice(0, 7)}](${commitUrl(hash)}))`;

    const breaking: string[] = [];
    const grouped = new Map<string, string[]>(sections.map((section) => [section.title, []]));
    const other: string[] = [];

    for (const commit of commits) {
        if (isIgnoredHeader(commit.header)) {
            continue;
        }
        const parsed = parseHeader(commit.header, commit.body);
        if (parsed === null) {
            other.push(line(commit.header.trim(), null, commit.hash));
            continue;
        }
        if (parsed.breaking) {
            breaking.push(line(parsed.subject, parsed.scope, commit.hash));
        }
        const section = sections.find((candidate) => candidate.matches(parsed));
        (section === undefined ? other : (grouped.get(section.title) ?? other)).push(line(parsed.subject, parsed.scope, commit.hash));
    }

    const blocks: string[] = [];
    if (breaking.length > 0) {
        blocks.push(`### ⚠ Breaking changes\n\n${breaking.join("\n")}`);
    }
    for (const [title, lines] of grouped) {
        if (lines.length > 0) {
            blocks.push(`### ${title}\n\n${lines.join("\n")}`);
        }
    }
    if (other.length > 0) {
        blocks.push(`### Other changes\n\n${other.join("\n")}`);
    }
    if (blocks.length === 0) {
        blocks.push("No user-facing changes.");
    }

    const compare =
        options.previousTag === null
            ? `**Commits**: ${options.repositoryUrl}/commits/${options.tag}`
            : `**Full changelog**: ${options.repositoryUrl}/compare/${options.previousTag}...${options.tag}`;
    return `${blocks.join("\n\n")}\n\n${compare}\n`;
}
