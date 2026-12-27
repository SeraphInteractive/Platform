import { describe, it, expect } from "vitest";
import { exportToPdf } from "./pdf";
import type { JSONContent } from "@tiptap/react";

describe("Screenplay PDF Exporter", () => {
    const sampleDoc: JSONContent = {
        type: "doc",
        content: [
            {
                type: "sceneHeading",
                content: [{ type: "text", text: "INT. WORKSHOP - NIGHT" }]
            },
            {
                type: "action",
                content: [{ type: "text", text: "The fluorescent tubes flicker above the work bench." }]
            },
            {
                type: "character",
                content: [{ type: "text", text: "MARCUS" }]
            },
            {
                type: "parenthetical",
                content: [{ type: "text", text: "(whispering)" }]
            },
            {
                type: "dialogue",
                content: [{ type: "text", text: "Is the render queue finished?" }]
            },
            {
                type: "transition",
                content: [{ type: "text", text: "CUT TO:" }]
            }
        ]
    };

    it("generates a valid PDF with correct magic header bytes", () => {
        const result = exportToPdf(sampleDoc, "Episode 1");
        expect(result.bytes).toBeDefined();
        expect(result.bytes.length).toBeGreaterThan(100);

        // check %PDF- magic signature
        const header = new TextDecoder().decode(result.bytes.slice(0, 5));
        expect(header).toBe("%PDF-");
        expect(result.totalPages).toBe(1);
    });

    it("creates a separate title page when title page data is present", () => {
        const titlePageData = {
            title: "Project Stairway",
            author: "Director",
            contact: "contact@projectstairway.net"
        };

        const result = exportToPdf(sampleDoc, "Project Stairway", titlePageData, { includeTitlePage: true });
        // sheet 1 is title page, sheet 2 is script page 1
        expect(result.totalPages).toBe(1); // 1 script page
        const header = new TextDecoder().decode(result.bytes.slice(0, 5));
        expect(header).toBe("%PDF-");
    });

    it("handles explicit page breaks and advances total pages", () => {
        const multiPageDoc: JSONContent = {
            type: "doc",
            content: [
                {
                    type: "sceneHeading",
                    content: [{ type: "text", text: "INT. WORKSHOP - NIGHT" }]
                },
                {
                    type: "pageBreak"
                },
                {
                    type: "sceneHeading",
                    content: [{ type: "text", text: "EXT. CITY STREET - DAY" }]
                }
            ]
        };

        const result = exportToPdf(multiPageDoc, "Multi-page Test");
        expect(result.totalPages).toBe(2);
    });

    it("adds an unnumbered epigraph page between title page and page 1", () => {
        const result = exportToPdf(
            sampleDoc,
            "Amorphous Passe",
            { title: "AMORPHOUS PASSE", author: "Lemniscate55", epigraph: "THE AGE OF WONDER IS OVER..." },
            { includeTitlePage: true, paperSize: "letter" }
        );
        expect(result.totalPages).toBe(1);
        const text = new TextDecoder().decode(result.bytes);
        expect(text).toContain("THE AGE OF WONDER IS OVER...");
    });

    it("splits long dialogue across pages with MORE and CONT'D", () => {
        const longText = Array.from({ length: 120 }, () => "Testing dialogue split flow cleanly across pages.").join(" ");
        const longDoc: JSONContent = {
            type: "doc",
            content: [
                { type: "sceneHeading", content: [{ type: "text", text: "INT. BUNKER - NIGHT" }] },
                { type: "character", content: [{ type: "text", text: "STEVE" }] },
                { type: "dialogue", content: [{ type: "text", text: longText }] }
            ]
        };
        const result = exportToPdf(longDoc, "Split Test");
        expect(result.totalPages).toBeGreaterThan(1);
        const raw = new TextDecoder("latin1").decode(result.bytes);
        expect(raw).toContain("MORE");
        expect(raw).toContain("STEVE \\(CONT'D\\)");
    });
});
