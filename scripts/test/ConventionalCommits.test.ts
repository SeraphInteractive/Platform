import { describe, expect, it } from "vitest";
import {
    type Commit,
    isIgnoredHeader,
    lintHeader,
    nextVersion,
    parseHeader,
    parseVersion,
    releaseBump,
    releaseNotes
} from "../ConventionalCommits.ts";

function commit(header: string, body = "", hash = "0123456789abcdef0123456789abcdef01234567"): Commit {
    return { hash, header, body };
}

describe("parseHeader", () => {
    it("reads type, scope, subject and breaking marker", () => {
        expect(parseHeader("feat(web)!: show the version")).toEqual({
            type: "feat",
            scope: "web",
            subject: "show the version",
            breaking: true
        });
        expect(parseHeader("fix: handle empty input")).toEqual({
            type: "fix",
            scope: null,
            subject: "handle empty input",
            breaking: false
        });
    });

    it("detects a BREAKING CHANGE footer", () => {
        expect(parseHeader("refactor(api): rename route", "BREAKING CHANGE: /v1/foo is now /v1/bar")?.breaking).toBe(true);
        expect(parseHeader("refactor(api): rename route", "BREAKING-CHANGE: gone")?.breaking).toBe(true);
    });

    it("rejects unknown types and free text", () => {
        expect(parseHeader("update stuff")).toBeNull();
        expect(parseHeader("feature: add thing")).toBeNull();
    });
});

describe("lintHeader", () => {
    it.each([
        "feat(web): show the version in the footer",
        "build(deps-dev): bump the development group with 5 updates",
        "fix(api, web): share token parsing",
        "chore!: drop node 22"
    ])("accepts %s", (header) => {
        expect(lintHeader(header)).toEqual([]);
    });

    it.each([
        ["fix forums + global logs", "type(scope): subject"],
        ["Feat: add thing", "type(scope): subject"],
        ["feature: add thing", "not an allowed type"],
        ["feat(Web): add thing", "scope"],
        ["feat: add thing.", "period"],
        ["feat:  two spaces", "one space"],
        ["feat: ", "type(scope): subject"],
        ["feat(): add thing", "scope"],
        [`feat: ${"a".repeat(100)}`, "maximum"],
        ["fixup! feat: add thing", "autosquash"]
    ])("rejects %s", (header, problem) => {
        expect(lintHeader(header).join(" ")).toContain(problem);
    });
});

describe("isIgnoredHeader", () => {
    it("ignores merge commits that Git and GitHub write", () => {
        expect(isIgnoredHeader("Merge pull request #47 from SeraphInteractive/development")).toBe(true);
        expect(isIgnoredHeader("Merge branch 'development' into master")).toBe(true);
        expect(isIgnoredHeader("feat: merge things")).toBe(false);
    });
});

describe("versioning", () => {
    it("parses tags", () => {
        expect(parseVersion("v1.2.3")).toEqual({ major: 1, minor: 2, patch: 3 });
        expect(parseVersion("1.2")).toBeNull();
        expect(parseVersion("v1.2.3-rc.1")).toBeNull();
    });

    it("bumps at least a patch, minor for features and major for breaking changes", () => {
        expect(releaseBump([commit("docs: typo"), commit("random message")])).toBe("patch");
        expect(releaseBump([commit("fix: a"), commit("feat: b")])).toBe("minor");
        expect(releaseBump([commit("feat: b"), commit("fix!: c")])).toBe("major");
        expect(releaseBump([commit("fix: c", "BREAKING CHANGE: removed")])).toBe("major");
    });

    it("calculates the next version", () => {
        const current = { major: 1, minor: 4, patch: 2 };
        expect(nextVersion(current, "patch")).toEqual({ major: 1, minor: 4, patch: 3 });
        expect(nextVersion(current, "minor")).toEqual({ major: 1, minor: 5, patch: 0 });
        expect(nextVersion(current, "major")).toEqual({ major: 2, minor: 0, patch: 0 });
        expect(nextVersion({ major: 0, minor: 3, patch: 1 }, "major")).toEqual({ major: 0, minor: 4, patch: 0 });
    });
});

describe("releaseNotes", () => {
    const options = { repositoryUrl: "https://github.com/acme/repo", previousTag: "v1.0.0", tag: "v1.1.0" };

    it("groups commits into sections and links each commit", () => {
        const notes = releaseNotes(
            [
                commit("feat(web): show version", "", "aaaaaaa1111111111111111111111111111111111"),
                commit("fix(api)!: reject old tokens", "", "bbbbbbb2222222222222222222222222222222222"),
                commit("build(deps): bump next", "", "ccccccc3333333333333333333333333333333333"),
                commit("tidy things up", "", "ddddddd4444444444444444444444444444444444"),
                commit("Merge pull request #1 from acme/development", "", "eeeeeee5555555555555555555555555555555555")
            ],
            options
        );
        expect(notes).toContain("### ⚠ Breaking changes\n\n- **api:** reject old tokens");
        expect(notes).toContain(
            "### Features\n\n- **web:** show version ([aaaaaaa](https://github.com/acme/repo/commit/aaaaaaa1111111111111111111111111111111111))"
        );
        expect(notes).toContain("### Bug fixes\n\n- **api:** reject old tokens");
        expect(notes).toContain("### Dependencies\n\n- **deps:** bump next");
        expect(notes).toContain("### Other changes\n\n- tidy things up");
        expect(notes).not.toContain("Merge pull request");
        expect(notes).toContain("**Full changelog**: https://github.com/acme/repo/compare/v1.0.0...v1.1.0");
        expect(notes.indexOf("### Features")).toBeLessThan(notes.indexOf("### Bug fixes"));
    });

    it("says so when nothing user-facing changed", () => {
        expect(releaseNotes([], options)).toContain("No user-facing changes.");
    });
});
