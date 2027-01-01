import { DocumentSlug } from "@platform/contracts";
import type { LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "../src/Domain/Roles.js";
import { defaultDocuments } from "../src/Modules/Documents/DefaultDocuments.js";
import { sanitizeDocumentHtml } from "../src/Modules/Documents/DocumentSanitizer.js";
import { createTestContext, json, type TestContext, type TestUser } from "./Support/TestApplication.js";

describe("document sanitizer", () => {
    it("keeps formatting and strips anything executable", () => {
        expect(sanitizeDocumentHtml("<p><strong>Hi</strong><script>alert(1)</script></p>")).toBe("<p><strong>Hi</strong></p>");
        expect(sanitizeDocumentHtml('<p onclick="x()">a</p><img src=x onerror=alert(1)>')).toBe("<p>a</p>");
        expect(sanitizeDocumentHtml('<a href="javascript:alert(1)">x</a>')).toBe("x");
        expect(sanitizeDocumentHtml('<a href="//evil.example">x</a>')).toBe("x");
        expect(sanitizeDocumentHtml('<a href="/grabbox">x</a>')).toBe('<a href="/grabbox">x</a>');
        expect(sanitizeDocumentHtml('<a href="https://example.org">x</a>')).toBe(
            '<a href="https://example.org" target="_blank" rel="noopener noreferrer nofollow">x</a>'
        );
        expect(sanitizeDocumentHtml('<p><img src="/branding/banner.png" alt="Banner" class="max-w-md"></p>')).toBe(
            '<p><img src="/branding/banner.png" alt="Banner" class="max-w-md" /></p>'
        );
    });
    it("preserves every default guidelines and rules section cleanly under sanitization", () => {
        const guidelines = defaultDocuments[DocumentSlug.Guidelines];
        expect(guidelines.sections.map((section) => section.id)).toEqual([
            "overview",
            "conduct",
            "server-rules",
            "licensing",
            "departments",
            "voting",
            "fair-play",
            "grab-box",
            "workspace",
            "pipeline",
            "credits"
        ]);
        for (const doc of [guidelines, defaultDocuments[DocumentSlug.Rules]]) {
            const ids = new Set<string>();
            for (const section of doc.sections) {
                expect(ids.has(section.id)).toBe(false);
                ids.add(section.id);
                expect(sanitizeDocumentHtml(section.html).length).toBeGreaterThan(20);
            }
        }
    });
});

describe("documents", () => {
    let context: TestContext;
    let superAdmin: TestUser;

    beforeAll(async () => {
        context = await createTestContext();
        superAdmin = await context.createUser(Role.SuperAdmin);
    });

    afterAll(async () => {
        await context.close();
    });

    const publish = (user: TestUser, slug: DocumentSlug, payload: Record<string, unknown>): Promise<LightMyRequestResponse> =>
        context.application.inject({ method: "PUT", url: `/api/v1/documents/${slug}`, headers: user.headers, payload });

    const body = {
        title: "Guidelines",
        sections: [{ id: "intro", title: "Intro", html: "<p>Hello<script>x</script></p>" }],
        expectedRevision: 0
    };

    it("serves defaults to anyone before the first publish", async () => {
        const response = await context.application.inject({ method: "GET", url: "/api/v1/documents/terms" });
        expect(response.statusCode).toBe(200);
        expect(json<{ data: { revision: number; sections: unknown[] } }>(response).data.revision).toBe(0);
    });

    it("only lets supervisors and above publish", async () => {
        const contributor = await context.createUser(Role.Contributor);
        expect((await publish(contributor, DocumentSlug.Guidelines, body)).statusCode).toBe(403);
    });

    it("publishes sanitized revisions and rejects stale edits", async () => {
        const first = await publish(superAdmin, DocumentSlug.Guidelines, body);
        expect(first.statusCode).toBe(200);
        expect(json<{ data: { revision: number; sections: { html: string }[] } }>(first).data).toMatchObject({
            revision: 1,
            sections: [{ html: "<p>Hello</p>" }]
        });
        expect((await publish(superAdmin, DocumentSlug.Guidelines, body)).statusCode).toBe(409);

        const revisions = await context.application.inject({
            method: "GET",
            url: "/api/v1/documents/guidelines/revisions",
            headers: superAdmin.headers
        });
        expect(json<{ data: { revision: number }[] }>(revisions).data.map((item) => item.revision)).toEqual([1]);
    });

    it("rejects duplicate section anchors", async () => {
        const duplicate = {
            ...body,
            expectedRevision: 0,
            sections: [
                { id: "a", title: "A", html: "" },
                { id: "a", title: "B", html: "" }
            ]
        };
        expect((await publish(superAdmin, DocumentSlug.Privacy, duplicate)).statusCode).toBe(400);
    });

    it("makes everyone re-accept when a legal change requires it", async () => {
        const voter = await context.createUser(Role.Voter);
        const published = await publish(superAdmin, DocumentSlug.Terms, {
            ...body,
            title: "Terms",
            requireReacceptance: true
        });
        expect(published.statusCode).toBe(200);

        const ballot = await context.application.inject({
            method: "PUT",
            url: "/api/v1/rounds/00000000-0000-4000-8000-000000000000/ballots/me",
            headers: voter.headers,
            payload: { picks: ["00000000-0000-4000-8000-000000000001"] }
        });
        expect(json<{ code: string }>(ballot).code).toBe("TERMS_NOT_ACCEPTED");

        const acceptance = await context.application.inject({ method: "GET", url: "/api/v1/legal/acceptance" });
        const { version } = json<{ data: { version: string } }>(acceptance).data;
        const accepted = await context.application.inject({
            method: "PUT",
            url: "/api/v1/users/me/terms",
            headers: voter.headers,
            payload: { version }
        });
        expect(json<{ data: { termsVersion: string } }>(accepted).data.termsVersion).toBe(version);
    });

    it("does not let guidelines demand re-acceptance", async () => {
        const response = await publish(superAdmin, DocumentSlug.Guidelines, { ...body, expectedRevision: 1, requireReacceptance: true });
        expect(response.statusCode).toBe(400);
    });

    it("serves default discord rules and rejects re-acceptance requirement", async () => {
        const response = await context.application.inject({ method: "GET", url: "/api/v1/documents/rules" });
        expect(response.statusCode).toBe(200);
        const data = json<{ data: { title: string; revision: number; sections: { id: string }[] } }>(response).data;
        expect(data.title).toBe("Discord Rules");
        expect(data.revision).toBe(0);
        expect(data.sections.length).toBeGreaterThan(0);

        const invalidReacceptance = await publish(superAdmin, DocumentSlug.Rules, {
            ...body,
            title: "Discord Rules",
            expectedRevision: 0,
            requireReacceptance: true
        });
        expect(invalidReacceptance.statusCode).toBe(400);
    });
});
