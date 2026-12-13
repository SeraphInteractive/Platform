// Calculates the next release version from Conventional Commits and writes the release notes.
// The script reads Git and does not change it. The Images workflow creates the tag and the GitHub release.
//
//   node scripts/Release.ts --dry-run                    Show the next version and notes.
//   node scripts/Release.ts --notes-file <path>          Write the notes to <path> and set GitHub Actions outputs.
//
// Outputs: released ("true" or "false"), version ("1.2.3"), tag ("v1.2.3"), previous_tag.

import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { type Commit, type Version, formatVersion, nextVersion, parseVersion, releaseBump, releaseNotes } from "./ConventionalCommits.ts";

// The first release when no tag exists. Workspace packages are at 2.0.0.
const initialVersion: Version = { major: 2, minor: 0, patch: 0 };
const fieldSeparator = "\u001f";
const recordSeparator = "\u001e";

function git(...args: string[]): string {
    return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
}

function latestTag(): { tag: string; version: Version } | null {
    const tags = git("tag", "--list", "v*", "--merged", "HEAD", "--sort=-v:refname").split("\n");
    for (const tag of tags) {
        const version = parseVersion(tag);
        if (version !== null) {
            return { tag, version };
        }
    }
    return null;
}

function commitsSince(tag: string | null): Commit[] {
    const range = tag === null ? ["HEAD"] : [`${tag}..HEAD`];
    const log = git("log", "--no-merges", `--format=%H${fieldSeparator}%s${fieldSeparator}%b${recordSeparator}`, ...range);
    return log
        .split(recordSeparator)
        .map((record) => record.trim())
        .filter((record) => record.length > 0)
        .map((record) => {
            const [hash = "", header = "", body = ""] = record.split(fieldSeparator);
            return { hash, header, body };
        });
}

function repositoryUrl(): string {
    const server = process.env.GITHUB_SERVER_URL ?? "https://github.com";
    const repository = process.env.GITHUB_REPOSITORY ?? "SeraphInteractive/Platform";
    return `${server}/${repository}`;
}

function setOutputs(outputs: Record<string, string>): void {
    const file = process.env.GITHUB_OUTPUT;
    const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}`);
    if (file !== undefined && file !== "") {
        appendFileSync(file, `${lines.join("\n")}\n`);
    }
    process.stdout.write(`${lines.join("\n")}\n`);
}

function main(): void {
    const { values } = parseArgs({
        options: {
            "dry-run": { type: "boolean", default: false },
            "notes-file": { type: "string" }
        }
    });

    const previous = latestTag();
    const commits = commitsSince(previous?.tag ?? null);

    if (previous !== null && commits.length === 0) {
        process.stdout.write(`HEAD is already released as ${previous.tag}.\n`);
        setOutputs({ released: "false", version: formatVersion(previous.version), tag: previous.tag, previous_tag: previous.tag });
        return;
    }

    const version = previous === null ? initialVersion : nextVersion(previous.version, releaseBump(commits));
    const tag = `v${formatVersion(version)}`;
    const notes =
        previous === null
            ? `First tagged release.\n\n**Commits**: ${repositoryUrl()}/commits/${tag}\n`
            : releaseNotes(commits, { repositoryUrl: repositoryUrl(), previousTag: previous.tag, tag });

    if (values["dry-run"]) {
        process.stdout.write(`Next release: ${tag} (previous: ${previous?.tag ?? "none"}, ${commits.length} commits)\n\n${notes}`);
        return;
    }

    const notesFile = values["notes-file"];
    if (notesFile === undefined) {
        process.stderr.write("Give --notes-file <path>, or --dry-run.\n");
        process.exit(1);
    }
    writeFileSync(notesFile, notes);
    setOutputs({ released: "true", version: formatVersion(version), tag, previous_tag: previous?.tag ?? "" });
}

main();
