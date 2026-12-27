// ported from OpenDraft (MIT, Copyright (c) 2026 Proteus Technologies)
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import type { Node as PmNode } from "@tiptap/pm/model";

export const PARENTHETICAL = "parenthetical";
const PAIR = "()";

const isParenthetical = (node: PmNode) => node.type.name === PARENTHETICAL;

export function isUntouchedPair(node: PmNode): boolean {
    return isParenthetical(node) && node.childCount === 1 && node.textContent === PAIR;
}

export function wrapEmptyParenthetical(tr: Transaction): boolean {
    const { $from, empty } = tr.selection;
    if (!empty || !isParenthetical($from.parent) || $from.parent.content.size > 0) return false;
    const start = $from.start();
    tr.insertText(PAIR, start);
    tr.setSelection(TextSelection.create(tr.doc, start + 1));
    return true;
}

export function clearUntouchedPair(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
    const { $from, empty } = state.selection;
    if (!empty || !isUntouchedPair($from.parent)) return false;
    if (dispatch) {
        const start = $from.start();
        const tr = state.tr.delete(start, start + PAIR.length);
        dispatch(tr.setSelection(TextSelection.create(tr.doc, start)));
    }
    return true;
}

export function stepPastClosing(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
    const { $from, empty } = state.selection;
    const parent = $from.parent;
    if (!empty || !isParenthetical(parent)) return false;
    const rest = parent.textBetween($from.parentOffset, parent.content.size);
    if (!/^\)+$/.test(rest)) return false;
    if (dispatch) dispatch(state.tr.setSelection(TextSelection.create(state.doc, $from.end())));
    return true;
}

export function parenthesisInput(state: EditorState, from: number, to: number, text: string): Transaction | null {
    if (from !== to || (text !== "(" && text !== ")")) return null;
    const $from = state.doc.resolve(from);
    const parent = $from.parent;
    if (!isParenthetical(parent)) return null;
    const offset = $from.parentOffset;
    if (text === "(") {
        return isUntouchedPair(parent) && offset === 1 ? state.tr : null;
    }
    const closesLine = offset === parent.content.size - 1 && parent.textContent.endsWith(")");
    if (!closesLine) return null;
    return state.tr.setSelection(TextSelection.create(state.doc, from + 1));
}

export function backspaceInPair(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
    const { $from, empty } = state.selection;
    if (!empty || !isUntouchedPair($from.parent) || $from.parentOffset !== 1) return false;
    return clearUntouchedPair(state, dispatch);
}

// runs ahead of Enter/Tab keymap so untouched () clears and caret steps past closing ) before split
export const AutoParentheses = Extension.create({
    name: "autoParentheses",
    priority: 1001,

    addKeyboardShortcuts() {
        const leave = () => {
            const { view, state } = this.editor;
            if (!clearUntouchedPair(state, view.dispatch)) {
                stepPastClosing(state, view.dispatch);
            }
            return false;
        };
        return {
            Tab: leave,
            Enter: leave,
            Backspace: () => backspaceInPair(this.editor.state, this.editor.view.dispatch)
        };
    },

    addProseMirrorPlugins() {
        return [
            new Plugin({
                key: new PluginKey("autoParentheses"),
                props: {
                    handleTextInput(view, from, to, text) {
                        if (view.composing) return false;
                        const tr = parenthesisInput(view.state, from, to, text);
                        if (!tr) return false;
                        if (tr.docChanged || tr.selectionSet) view.dispatch(tr.scrollIntoView());
                        return true;
                    }
                }
            })
        ];
    }
});
