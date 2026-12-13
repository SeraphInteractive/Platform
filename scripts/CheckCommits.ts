// Checks that commit messages and pull request titles follow Conventional Commits.
//
//   node scripts/CheckCommits.ts --title "feat(web): show the version in the footer"
//   node scripts/CheckCommits.ts --range origin/development..HEAD
//   node scripts/CheckCommits.ts --file .git/COMMIT_EDITMSG       (commit-msg hook, see .githooks)

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { isIgnoredHeader, lintHeader } from "./ConventionalCommits.ts";

interface Subject {
    label: string;
    header: string;
}

function firstLine(message: string): string {
    // Git removes comment lines from the message file. Do the same for the hook.
    const lines = message.split(/\r?\n/).filter((line) => !line.startsWith("#"));
    return lines.find((line) => line.trim().length > 0) ?? "";
}

function commitsInRange(range: string): Subject[] {
    const log = execFileSync("git", ["log", "--no-merges", "--format=%h %s", range], { encoding: "utf8" }).trim();
    return log
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => {
            const space = line.indexOf(" ");
            return { label: `Commit ${line.slice(0, space)}`, header: line.slice(space + 1) };
        });
}

function main(): void {
    const { values } = parseArgs({
        options: {
            title: { type: "string" },
            range: { type: "string" },
            file: { type: "string" }
        }
    });

    const subjects: Subject[] = [];
    if (values.title !== undefined) {
        subjects.push({ label: "Pull request title", header: values.title });
    }
    if (values.range !== undefined) {
        subjects.push(...commitsInRange(values.range));
    }
    if (values.file !== undefined) {
        subjects.push({ label: "Commit message", header: firstLine(readFileSync(values.file, "utf8")) });
    }
    if (subjects.length === 0) {
        process.stderr.write("Give --title <text>, --range <base..head> or --file <path>.\n");
        process.exit(2);
    }

    const inGitHubActions = process.env.GITHUB_ACTIONS === "true";
    let failures = 0;
    for (const subject of subjects) {
        if (isIgnoredHeader(subject.header)) {
            continue;
        }
        const problems = lintHeader(subject.header);
        if (problems.length === 0) {
            process.stdout.write(`ok    ${subject.label}: ${subject.header}\n`);
            continue;
        }
        failures++;
        process.stdout.write(`fail  ${subject.label}: ${subject.header}\n`);
        for (const problem of problems) {
            process.stdout.write(inGitHubActions ? `::error title=${subject.label}::${problem}\n` : `        ${problem}\n`);
        }
    }

    if (failures > 0) {
        process.stdout.write(
            "\nThis project uses Conventional Commits: https://www.conventionalcommits.org/en/v1.0.0/\n" +
                "Example: fix(api): reject expired session tokens\n" +
                "See CONTRIBUTING.md for the allowed types and scopes.\n"
        );
        process.exit(1);
    }
}

main();
