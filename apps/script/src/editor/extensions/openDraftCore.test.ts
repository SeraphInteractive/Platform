import { describe, it, expect } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import { Action, SceneHeading, Character, Dialogue, Parenthetical, Transition, Shot } from "../nodes";
import { ScreenplayKeymap } from "./ScreenplayKeymap";
import {
    AutoParentheses,
    backspaceInPair,
    clearUntouchedPair,
    isUntouchedPair,
    parenthesisInput,
    stepPastClosing
} from "./autoParentheses";
import { blankLineTypeFor, isBlankBlock } from "./blankLine";
import { applyCaseToSelection } from "./caseTransform";
import { isNumberableSceneHeading } from "./SceneNumbers";
import {
    buildScriptIndex,
    collectScriptBlocks,
    isNonLatinComposition,
    smartTypeKeyAction,
    smartTypeMove,
    suggestSmartType
} from "./smartType";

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
            Transition,
            Shot,
            TextAlign.configure({
                types: ["sceneHeading", "action", "character", "parenthetical", "dialogue", "shot", "transition"]
            }),
            AutoParentheses,
            ScreenplayKeymap
        ],
        content
    });
}

describe("OpenDraft core ports", () => {
    it("aligns only the selected sceneHeading via @tiptap/extension-text-align", () => {
        const editor = makeEditor({
            type: "doc",
            content: [
                { type: "sceneHeading", content: [{ type: "text", text: "PROLOGUE" }] },
                { type: "sceneHeading", content: [{ type: "text", text: "INT. HOUSE - DAY" }] }
            ]
        });

        editor.commands.setTextSelection(2);
        expect(editor.commands.setTextAlign("center")).toBe(true);

        const json = editor.getJSON() as { content?: Array<{ attrs?: { textAlign?: string | null } }> };
        expect(json.content?.[0]?.attrs?.textAlign).toBe("center");
        expect(json.content?.[1]?.attrs?.textAlign).toBeNull();
        editor.destroy();
    });

    it("defaults blank lines to action instead of sceneHeading", () => {
        const editor = makeEditor({
            type: "doc",
            content: [{ type: "sceneHeading", content: [{ type: "text", text: "PROLOGUE" }] }]
        });
        expect(editor.state.schema.nodes.action?.createAndFill()?.type.name).toBe("action");
        expect(blankLineTypeFor("sceneHeading")).toBe("action");
        expect(blankLineTypeFor("transition")).toBe("action");
        expect(blankLineTypeFor("general")).toBe("general");
        expect(isBlankBlock(editor.state.schema.nodes.action!.createAndFill())).toBe(true);
        editor.destroy();
    });

    it("skips empty and bare-prefix scene headings when numbering", () => {
        const editor = makeEditor({
            type: "doc",
            content: [
                { type: "sceneHeading", content: [{ type: "text", text: "PROLOGUE" }] },
                { type: "sceneHeading", content: [] },
                { type: "sceneHeading", content: [{ type: "text", text: "INT." }] },
                { type: "sceneHeading", content: [{ type: "text", text: "INT. LAB - NIGHT" }] }
            ]
        });
        const results: boolean[] = [];
        editor.state.doc.forEach((node) => results.push(isNumberableSceneHeading(node)));
        expect(results).toEqual([true, false, false, true]);
        editor.destroy();
    });

    it("handles untouched () parenthetical input, step-over, backspace, and clear", () => {
        const editor = makeEditor({
            type: "doc",
            content: [{ type: "parenthetical", content: [{ type: "text", text: "()" }] }]
        });
        expect(isUntouchedPair(editor.state.doc.firstChild!)).toBe(true);

        const swallowOpen = parenthesisInput(editor.state, 2, 2, "(");
        expect(swallowOpen).not.toBeNull();
        expect(swallowOpen!.docChanged).toBe(false);

        const stepClose = parenthesisInput(editor.state, 2, 2, ")");
        expect(stepClose?.selection.from).toBe(3);

        editor.commands.setTextSelection(2);
        let cleared: any = null;
        expect(backspaceInPair(editor.state, (tr) => (cleared = tr))).toBe(true);
        expect(cleared.doc.textContent).toBe("");

        expect(clearUntouchedPair(editor.state)).toBe(true);
        editor.view.dispatch(editor.state.tr.insertText("whispering", 2));
        editor.commands.setTextSelection(editor.state.doc.firstChild!.content.size);
        let stepped: any = null;
        expect(stepPastClosing(editor.state, (tr) => (stepped = tr))).toBe(true);
        expect(stepped.selection.from).toBe(editor.state.doc.firstChild!.content.size + 1);
        editor.destroy();
    });

    it("preserves marks and block boundaries when toggling case", () => {
        const editor = makeEditor({
            type: "doc",
            content: [
                { type: "action", content: [{ type: "text", text: "first", marks: [{ type: "bold" }] }] },
                { type: "action", content: [{ type: "text", text: "second" }] }
            ]
        });
        const tr = editor.state.tr;
        expect(applyCaseToSelection(tr, 1, editor.state.doc.content.size - 1, "toggle")).toBe(true);
        expect(tr.doc.childCount).toBe(2);
        expect(tr.doc.child(0).textContent).toBe("FIRST");
        expect(tr.doc.child(0).firstChild?.marks[0]?.type.name).toBe("bold");
        expect(tr.doc.child(1).textContent).toBe("SECOND");
        editor.destroy();
    });

    it("indexes script blocks and serves SmartType suggestions cleanly", () => {
        const editor = makeEditor({
            type: "doc",
            content: [
                { type: "sceneHeading", content: [{ type: "text", text: "INT./EXT. TWO-STORY HOUSE - DAY" }] },
                { type: "character", content: [{ type: "text", text: "ALEX (V.O.)" }] },
                { type: "dialogue", content: [{ type: "text", text: "Hello." }] }
            ]
        });

        const index = buildScriptIndex(collectScriptBlocks(editor.state.doc));
        expect(index.characters).toEqual(["ALEX"]);
        expect(index.locations).toEqual(["TWO-STORY HOUSE"]);

        expect(suggestSmartType("character", "AL", 2, index)?.items).toEqual(["ALEX"]);
        expect(suggestSmartType("character", "NEWNAME", 7, index)).toBeNull();
        expect(suggestSmartType("character", "ALEX (", 6, index)?.items[0]).toBe("(V.O.)");
        expect(suggestSmartType("character", "AL", 1, index)).toBeNull();
        expect(suggestSmartType("sceneHeading", "INT. TWO", 8, index)?.items).toEqual(["TWO-STORY HOUSE"]);
        expect(suggestSmartType("sceneHeading", "INT. TWO-STORY HOUSE - N", 24, index)?.items).toEqual(["NIGHT"]);

        expect(isNonLatinComposition(true, "AL")).toBe(false);
        expect(isNonLatinComposition(true, "你好")).toBe(true);
        expect(smartTypeKeyAction(true, false, "Tab")).toBe("accept");
        expect(smartTypeKeyAction(true, true, "Tab")).toBe("accept");
        expect(smartTypeKeyAction(false, false, "Tab")).toBe("accept");
        expect(smartTypeKeyAction(true, false, "Tab", { shift: true })).toBe("pass");
        expect(smartTypeKeyAction(false, false, "Tab", { shift: true })).toBe("pass");
        expect(smartTypeKeyAction(true, false, "Enter")).toBe("pass");
        expect(smartTypeKeyAction(true, true, "Enter")).toBe("accept");
        expect(smartTypeKeyAction(false, false, "Enter")).toBe("accept");
        expect(smartTypeKeyAction(false, false, "Enter", { shift: true })).toBe("pass");
        expect(smartTypeKeyAction(false, false, "Enter", { ctrl: true })).toBe("pass");
        expect(smartTypeKeyAction(false, false, "ArrowDown", { alt: true })).toBe("pass");
        expect(smartTypeKeyAction(true, false, "Escape", { shift: true })).toBe("dismiss");
        expect(suggestSmartType("sceneHeading", "IN", 2, index)?.items[0]).toBe("INT. ");
        expect(suggestSmartType("shot", "CL", 2, index)?.items[0]).toBe("CLOSE ON");
        expect(suggestSmartType("transition", "CUT", 3, index)?.items).toEqual(["CUT TO:"]);
        expect(suggestSmartType("sceneHeading", "TW", 2, index)).toEqual({
            from: 0,
            items: ["TWO-STORY HOUSE"],
            title: "Location",
            requireNavigation: true
        });
        expect(suggestSmartType("sceneHeading", "INT. HOUSE", 10, index)?.items).toEqual(["TWO-STORY HOUSE"]);
        expect(suggestSmartType("character", "EX", 2, index)?.items).toEqual(["ALEX"]);
        expect(smartTypeMove(0, false, true, "down", 3)).toBe(0);
        expect(smartTypeMove(0, false, true, "up", 3)).toBe(2);
        editor.destroy();
    });
});
