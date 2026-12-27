import { describe, it, expect } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { SceneHeading, Action, Character, Dialogue, Parenthetical, Shot, Transition } from "../nodes";
import { ScreenplayItalic, ScreenplayTypingEnhancements, toggleSelectionCase } from "./ScreenplayTypingEnhancements";

function createTestEditor(content: Record<string, any>) {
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
                horizontalRule: false,
                italic: false
            }),
            ScreenplayItalic,
            SceneHeading,
            Action,
            Character,
            Dialogue,
            Parenthetical,
            Transition,
            Shot,
            ScreenplayTypingEnhancements
        ],
        content
    });
}

describe("ScreenplayTypingEnhancements", () => {
    it("toggles case across multi-block selections without merging blocks", () => {
        const editor = createTestEditor({
            type: "doc",
            content: [
                { type: "action", content: [{ type: "text", text: "first line" }] },
                { type: "action", content: [{ type: "text", text: "second line" }] }
            ]
        });

        editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 });
        expect(toggleSelectionCase(editor)).toBe(true);

        const json = editor.getJSON() as { content?: Array<{ content?: Array<{ text?: string }> }> };
        expect(json.content?.length).toBe(2);
        expect(json.content?.[0]?.content?.[0]?.text).toBe("FIRST LINE");
        expect(json.content?.[1]?.content?.[0]?.text).toBe("SECOND LINE");

        editor.destroy();
    });

    it("does not install a beforeinput hijacker that intercepts IME composition", () => {
        const editor = createTestEditor({
            type: "doc",
            content: [{ type: "action", content: [{ type: "text", text: "hello" }] }]
        });

        const plugin = editor.state.plugins.find((p) => (p as any).key?.startsWith("screenplayTypingEnhancements"));
        expect(plugin).toBeUndefined();

        editor.destroy();
    });
});
