import { describe, it, expect } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Action, SceneHeading, Character, Dialogue, Parenthetical, Shot, Transition } from "@/editor/nodes";
import { HardBreakLeafText } from "@/editor/extensions/HardBreakLeafText";
import {
    applyAllGrammarFixes,
    buildLintableBlocks,
    charIndexToUtf16,
    classifyLintKind,
    extractScriptWhitelist,
    isRangeInsideActiveWord,
    serializeToIssues,
    type GrammarIssue
} from "./grammar";

function makeEditor(content: Record<string, any>) {
    return new Editor({
        extensions: [
            StarterKit.configure({
                paragraph: false,
                heading: false,
                codeBlock: false,
                bulletList: false,
                orderedList: false,
                listItem: false,
                blockquote: false,
                horizontalRule: false
            }),
            Action,
            SceneHeading,
            Character,
            Dialogue,
            Parenthetical,
            Shot,
            Transition,
            HardBreakLeafText
        ],
        content
    });
}

describe("Harper grammar helpers", () => {
    it("classifies Harper lint kinds into spelling, grammar, and style buckets", () => {
        expect(classifyLintKind("Spelling")).toBe("spelling");
        expect(classifyLintKind("Typo")).toBe("spelling");
        expect(classifyLintKind("Agreement")).toBe("grammar");
        expect(classifyLintKind("Punctuation")).toBe("grammar");
        expect(classifyLintKind("Readability")).toBe("style");
        expect(classifyLintKind("Repetition")).toBe("style");
    });

    it("extracts character names and abbreviations into the script whitelist", () => {
        const wl = extractScriptWhitelist(["ALEX (V.O.)", "SHUNJI SILE", "DROOPY"]);
        expect(wl).toContain("ALEX");
        expect(wl).toContain("Alex");
        expect(wl).toContain("Shunji");
        expect(wl).toContain("Sile");
        expect(wl).toContain("Droopy");
        expect(wl).toContain("V.O.");
        expect(wl).not.toContain("(V.O.)");
    });

    it("maps Unicode scalar indices accurately past surrogate pairs", () => {
        const sample = "a😀b teh";
        expect(charIndexToUtf16(sample, 0)).toBe(0);
        expect(charIndexToUtf16(sample, 2)).toBe(3);
        expect(charIndexToUtf16(sample, 4)).toBe(5);
    });

    it("lints only action, dialogue, and parenthetical blocks and tracks hard breaks", () => {
        const editor = makeEditor({
            type: "doc",
            content: [
                { type: "sceneHeading", content: [{ type: "text", text: "INT. LAB - DAY" }] },
                { type: "character", content: [{ type: "text", text: "SHUNJI" }] },
                { type: "parenthetical", content: [{ type: "text", text: "(whispering)" }] },
                { type: "dialogue", content: [{ type: "text", text: "One" }, { type: "hardBreak" }, { type: "text", text: "two" }] },
                { type: "shot", content: [{ type: "text", text: "CLOSE ON HAND" }] },
                { type: "transition", content: [{ type: "text", text: "CUT TO:" }] },
                { type: "action", content: [{ type: "text", text: "Teh door slams." }] }
            ]
        });

        const blocks = buildLintableBlocks(editor.state.doc);
        expect(blocks.map((b) => b.nodeType)).toEqual(["parenthetical", "dialogue", "action"]);
        expect(blocks[0]?.isParenthetical).toBe(true);
        expect(blocks[1]?.text).toBe("One\ntwo");
        expect(blocks[2]?.text).toBe("Teh door slams.");

        const issues = serializeToIssues(blocks[2]!, [
            {
                start: 0,
                end: 3,
                problemText: "Teh",
                message: "Did you mean The?",
                lintKind: "Spelling",
                lintKindPretty: "Spelling",
                contextHash: "123",
                suggestions: [{ kind: "replace", replacementText: "The" }]
            }
        ]);
        expect(editor.state.doc.textBetween(issues[0]!.from, issues[0]!.to)).toBe("Teh");
        editor.destroy();
    });

    it("pauses active-word underlines only while actively typing", () => {
        expect(isRangeInsideActiveWord(5, 8, 8, true)).toBe(true);
        expect(isRangeInsideActiveWord(5, 8, 9, true)).toBe(true);
        expect(isRangeInsideActiveWord(5, 8, 12, true)).toBe(false);
        expect(isRangeInsideActiveWord(5, 8, 8, false)).toBe(false);
    });

    it("applies multiple fixes end-to-start without shifting offsets", () => {
        const editor = makeEditor({
            type: "doc",
            content: [{ type: "action", content: [{ type: "text", text: "Teh quick brwon fox." }] }]
        });
        const issues: GrammarIssue[] = [
            {
                id: "1",
                from: 1,
                to: 4,
                problemText: "Teh",
                message: "fix",
                lintKind: "Spelling",
                lintKindPretty: "Spelling",
                category: "spelling",
                contextHash: "1",
                suggestions: [{ kind: "replace", replacementText: "The" }],
                snippet: "",
                nodeType: "action"
            },
            {
                id: "2",
                from: 11,
                to: 16,
                problemText: "brwon",
                message: "fix",
                lintKind: "Spelling",
                lintKindPretty: "Spelling",
                category: "spelling",
                contextHash: "2",
                suggestions: [{ kind: "replace", replacementText: "brown" }],
                snippet: "",
                nodeType: "action"
            }
        ];

        expect(applyAllGrammarFixes(editor, issues)).toBe(2);
        expect(editor.state.doc.textContent).toBe("The quick brown fox.");
        editor.destroy();
    });
});
