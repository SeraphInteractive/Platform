import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarkdownText } from "@/Components/Common/MarkdownText";

describe("MarkdownText", () => {
    it("renders italics, bold, strikethrough, inline code, lists, and blockquotes instead of plaintext", () => {
        const html = renderToStaticMarkup(
            MarkdownText({
                children: "*You wanted more tasks didn't you?* **Bold** ~~nope~~ `code`\n\n- item one\n\n> quoted"
            }) as ReactElement
        );
        expect(html).toContain("<em>You wanted more tasks didn&#x27;t you?</em>");
        expect(html).toContain("<strong>Bold</strong>");
        expect(html).toContain("<del>nope</del>");
        expect(html).toContain("<code>code</code>");
        expect(html).toContain("<ul>");
        expect(html).toContain("<li>item one</li>");
        expect(html).toContain("<blockquote>");
    });

    it("preserves single line breaks in full mode and flattens them cleanly in compact mode", () => {
        const fullHtml = renderToStaticMarkup(MarkdownText({ children: "First line\n*Second line*" }) as ReactElement);
        expect(fullHtml).toContain("<br/>");
        expect(fullHtml).toContain("<em>Second line</em>");

        const compactHtml = renderToStaticMarkup(
            MarkdownText({
                compact: true,
                disableLinks: true,
                className: "line-clamp-3",
                children: "First line\n*Second line* with [a link](https://example.com)"
            }) as ReactElement
        );
        expect(compactHtml).toContain("md-text-compact");
        expect(compactHtml).toContain("line-clamp-3");
        expect(compactHtml).not.toContain("line-clamp-2");
        expect(compactHtml).not.toContain("<br/>");
        expect(compactHtml).not.toContain("<a ");
        expect(compactHtml).toContain("<em>Second line</em>");
        expect(compactHtml).toContain("underline underline-offset-4");
    });

    it("renders ordered lists, nested lists, and external vs internal links cleanly", () => {
        const fullHtml = renderToStaticMarkup(
            MarkdownText({
                children:
                    "1. First item\n2. Second item\n\n- Bullet\n  - Nested\n\nSee [rules](/guidelines) or [site](https://projectstairway.net)."
            }) as ReactElement
        );
        expect(fullHtml).toContain("<ol>");
        expect(fullHtml).toContain("<li>First item</li>");
        expect(fullHtml).toContain("<li>Nested</li>");
        expect(fullHtml).toContain('href="/guidelines"');
        expect(fullHtml).toContain('href="https://projectstairway.net"');
        expect(fullHtml).toContain('rel="noopener noreferrer nofollow"');
    });
});
