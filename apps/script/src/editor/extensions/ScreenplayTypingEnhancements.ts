import { Extension, InputRule, markInputRule, markPasteRule } from "@tiptap/core";
import Italic from "@tiptap/extension-italic";
import type { Editor } from "@tiptap/react";
import { applyCaseToSelection } from "./caseTransform";

const starInputRegex = /(?:^|\s)(\*(?!\s+\*)((?:[^*]+))\*(?!\s+\*))$/;
const starPasteRegex = /(?:^|\s)(\*(?!\s+\*)((?:[^*]+))\*(?!\s+\*))/g;

// custom screenplay italic accepting only *italic* to avoid collision with _underlined_
export const ScreenplayItalic = Italic.extend({
    addInputRules() {
        return [
            markInputRule({
                find: starInputRegex,
                type: this.type
            })
        ];
    },
    addPasteRules() {
        return [
            markPasteRule({
                find: starPasteRegex,
                type: this.type
            })
        ];
    }
});

// delegates to opendraft caseTransform so marks, block boundaries, and selection survive
export function toggleSelectionCase(editor: Editor): boolean {
    const { state, view } = editor;
    const { from, to, empty } = state.selection;
    if (empty) return false;
    const tr = state.tr;
    if (!applyCaseToSelection(tr, from, to, "toggle")) return false;
    view.dispatch(tr);
    return true;
}

export const ScreenplayTypingEnhancements = Extension.create({
    name: "screenplayTypingEnhancements",

    addKeyboardShortcuts() {
        return {
            "Mod-Alt-u": () => toggleSelectionCase(this.editor),
            "Mod-Alt-U": () => toggleSelectionCase(this.editor)
        };
    },

    addInputRules() {
        const strikeMark = this.editor.schema.marks.strike;
        return [
            ...(strikeMark
                ? [
                      new InputRule({
                          find: /(?:^|\s)(~~(?!\s+~~)((?:[^~]+))~~(?!\s+~~))$/,
                          handler: ({ state, range, match }) => {
                              const capture = match[2];
                              if (!capture) return;
                              const start = range.from + match[0].indexOf("~~");
                              const end = range.to;
                              const tr = state.tr;
                              tr.replaceWith(start, end, state.schema.text(capture));
                              tr.addMark(start, start + capture.length, strikeMark.create());
                              tr.removeStoredMark(strikeMark);
                          }
                      })
                  ]
                : [])
        ];
    }
});
