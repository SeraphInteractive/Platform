import { Extension } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { canSplit } from "@tiptap/pm/transform";
import { removePageBreak } from "../nodes/PageBreak";
import { announce } from "@/lib/a11y";
import { blankLineTypeFor, isBlankBlock } from "./blankLine";
import { isUntouchedPair, wrapEmptyParenthetical } from "./autoParentheses";

function preservedAttrsForType(node: any, targetTypeName: string): Record<string, unknown> {
    if (!node) return {};
    if (node.type?.name === targetTypeName) return { ...node.attrs };
    if (node.attrs?.textAlign) return { textAlign: node.attrs.textAlign };
    return {};
}

// atomic split into fresh block type avoiding schema attribute pollution
function splitToType(editor: any, targetTypeName: string): boolean {
    const { state, view } = editor;
    const targetType = state.schema.nodes[targetTypeName];
    if (!targetType) return false;

    const { selection } = state;
    if (selection instanceof NodeSelection) {
        const afterPos = Math.min(selection.to, state.doc.content.size);
        const newBlock = targetType.createAndFill();
        if (!newBlock) return false;
        const tr = state.tr.insert(afterPos, newBlock);
        tr.setSelection(TextSelection.create(tr.doc, afterPos + 1));
        view.dispatch(tr.scrollIntoView());
        return true;
    }

    const tr = state.tr;
    if (!selection.empty) {
        tr.deleteSelection();
    }

    const $from = tr.selection.$from;
    const pos = $from.pos;
    const isAtStart = $from.parentOffset === 0 && $from.parent.content.size > 0;

    if (isAtStart) {
        // use neutral blank line type (action) above so Enter at start never spawns a ghost sceneHeading
        const aboveTypeName = blankLineTypeFor($from.parent.type.name);
        const aboveType = state.schema.nodes[aboveTypeName] || $from.parent.type;
        const newBlock = aboveType.createAndFill();
        if (newBlock) {
            const insertPos = $from.before();
            tr.insert(insertPos, newBlock);
            tr.setSelection(TextSelection.create(tr.doc, pos + newBlock.nodeSize));
            view.dispatch(tr.scrollIntoView());
            return true;
        }
    }

    const typesAfter = [{ type: targetType, attrs: {} }];
    if (canSplit(tr.doc, pos, 1, typesAfter)) {
        tr.split(pos, 1, typesAfter);
        view.dispatch(tr.scrollIntoView());
        return true;
    }

    tr.split(pos, 1);
    view.dispatch(tr.scrollIntoView());
    return true;
}

// converts target block directly while preserving attributes when type matches
export function setBlockToType(editor: any, targetTypeName: string): boolean {
    const { state, view } = editor;
    const targetType = state.schema.nodes[targetTypeName];
    if (!targetType) return false;

    const { selection } = state;
    if (selection instanceof NodeSelection) return false;

    const tr = state.tr;
    for (let i = 0; i < selection.ranges.length; i++) {
        const { $from, $to } = selection.ranges[i];
        const attrs = preservedAttrsForType($from.parent, targetTypeName);
        tr.setBlockType($from.pos, $to.pos, targetType, attrs);
    }

    if (targetTypeName === "parenthetical") {
        wrapEmptyParenthetical(tr);
    }

    view.dispatch(tr.scrollIntoView());
    return true;
}

// moves the top-level block holding the cursor one position up or down; the keyboard and single-pointer
// alternative to dragging a block by its gutter handle
export function moveCurrentBlock(editor: any, direction: -1 | 1): boolean {
    const { state, view } = editor;
    const { selection } = state;
    const isNodeSel = selection instanceof NodeSelection;
    const $from = selection.$from;
    const index = isNodeSel ? state.doc.resolve(selection.from).index(0) : $from.index(0);
    if (!isNodeSel && $from.depth < 1) return false;

    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= state.doc.childCount) {
        announce(direction === -1 ? "Already the first block" : "Already the last block");
        return true;
    }

    const node = state.doc.child(index);
    const target = state.doc.child(targetIndex);
    const start = isNodeSel ? selection.from : $from.before(1);
    const offset = selection.from - start;
    const tr = state.tr;
    let newStart: number;

    if (direction === -1) {
        newStart = start - target.nodeSize;
        tr.delete(start, start + node.nodeSize);
        tr.insert(newStart, node);
    } else {
        const afterTarget = start + node.nodeSize + target.nodeSize;
        tr.insert(afterTarget, node);
        tr.delete(start, start + node.nodeSize);
        newStart = start + target.nodeSize;
    }

    if (isNodeSel) {
        tr.setSelection(NodeSelection.create(tr.doc, newStart));
    } else {
        tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(newStart + offset, tr.doc.content.size))));
    }
    view.dispatch(tr.scrollIntoView());
    announce(direction === -1 ? "Block moved up" : "Block moved down");
    return true;
}

const TAB_CYCLE: Record<string, string> = {
    action: "character",
    character: "transition",
    transition: "sceneHeading",
    sceneHeading: "shot",
    shot: "action",
    dialogue: "parenthetical",
    parenthetical: "dialogue"
};

const SHIFT_TAB_CYCLE: Record<string, string> = {
    character: "action",
    parenthetical: "character",
    dialogue: "character",
    transition: "character",
    sceneHeading: "transition",
    shot: "sceneHeading",
    action: "shot"
};

export const ScreenplayKeymap = Extension.create<unknown, { tabMovesFocus: boolean }>({
    name: "screenplayKeymap",
    priority: 1000,

    // tab is used for element switching; ctrl+m toggles focus navigation (wcag 2.1.2)
    addStorage() {
        return { tabMovesFocus: false };
    },

    addProseMirrorPlugins() {
        return [
            new Plugin({
                key: new PluginKey("screenplayTabFocus")
            })
        ];
    },

    addKeyboardShortcuts() {
        return {
            // toggle whether tab moves focus out of the editor (wcag 2.1.2)
            "Ctrl-m": () => {
                this.storage.tabMovesFocus = !this.storage.tabMovesFocus;
                announce(
                    this.storage.tabMovesFocus
                        ? "Tab now moves focus. Press Control M to use Tab for screenplay elements again."
                        : "Tab now changes screenplay elements."
                );
                return true;
            },

            "Alt-Shift-ArrowUp": ({ editor }) => moveCurrentBlock(editor, -1),
            "Alt-Shift-ArrowDown": ({ editor }) => moveCurrentBlock(editor, 1),

            Enter: ({ editor }) => {
                const { state } = editor;
                const { selection } = state;
                if (selection instanceof NodeSelection) {
                    return splitToType(editor, "action");
                }
                const { $from } = selection;
                const parentNode = $from.parent;
                const currentType = parentNode.type.name;
                const isEmpty = isBlankBlock(parentNode) || isUntouchedPair(parentNode);

                if (isEmpty) {
                    if (currentType === "parenthetical") {
                        return setBlockToType(editor, "dialogue");
                    }
                    if (
                        currentType === "sceneHeading" ||
                        currentType === "shot" ||
                        currentType === "character" ||
                        currentType === "dialogue" ||
                        currentType === "transition"
                    ) {
                        return setBlockToType(editor, "action");
                    }
                    if (currentType === "action") {
                        return splitToType(editor, "action");
                    }
                }

                // Arc Studio / Final Draft standard Enter transitions
                if (currentType === "character" || currentType === "parenthetical") {
                    return splitToType(editor, "dialogue");
                }
                if (currentType === "transition") {
                    return splitToType(editor, "sceneHeading");
                }
                // sceneHeading, shot, action, dialogue -> action
                return splitToType(editor, "action");
            },

            "Shift-Enter": ({ editor }) => {
                const { state } = editor;
                const { selection } = state;
                if (selection instanceof NodeSelection) {
                    return splitToType(editor, "action");
                }
                const currentType = selection.$from.parent.type.name;
                if (currentType === "action" || currentType === "dialogue") {
                    return editor.commands.setHardBreak();
                }
                if (currentType === "character" || currentType === "parenthetical") {
                    return splitToType(editor, "dialogue");
                }
                return splitToType(editor, "action");
            },

            Tab: ({ editor }) => {
                if (this.storage.tabMovesFocus) return false;
                const { selection } = editor.state;
                if (selection instanceof NodeSelection) return true;
                const currentType = selection.$from.parent.type.name;
                const nextType = TAB_CYCLE[currentType];
                if (!nextType) return true;
                return setBlockToType(editor, nextType);
            },

            "Shift-Tab": ({ editor }) => {
                if (this.storage.tabMovesFocus) return false;
                const { selection } = editor.state;
                if (selection instanceof NodeSelection) return true;
                const currentType = selection.$from.parent.type.name;
                const prevType = SHIFT_TAB_CYCLE[currentType];
                if (!prevType) return true;
                return setBlockToType(editor, prevType);
            },

            Backspace: ({ editor }) => {
                const { state } = editor;
                const sel = state.selection as any;
                if (sel.node?.type?.name === "scriptImage") {
                    return editor.commands.deleteSelection();
                }
                if (sel.node?.type?.name === "pageBreak") {
                    removePageBreak(editor, () => sel.from);
                    return true;
                }

                const { selection } = state;
                const { $from, empty } = selection;
                if (!empty) return false;

                const parentNode = $from.parent;
                const currentType = parentNode.type.name;
                const trimmed = parentNode.textContent.trim();
                const isEmpty = trimmed.length === 0 || (currentType === "parenthetical" && trimmed === "()");
                const isAtStart = $from.parentOffset === 0;

                // select preceding atom block on first backspace so users do not wipe stills or page breaks by accident
                if (isAtStart && $from.depth >= 1) {
                    const index = $from.index(0);
                    if (index > 0) {
                        const prevBlock = state.doc.child(index - 1);
                        if (prevBlock.type.name === "scriptImage" || prevBlock.type.name === "pageBreak") {
                            const prevStart = $from.before(1) - prevBlock.nodeSize;
                            const tr = state.tr.setSelection(NodeSelection.create(state.doc, prevStart));
                            editor.view.dispatch(tr.scrollIntoView());
                            return true;
                        }
                    }
                }

                if (isEmpty) {
                    if (currentType === "parenthetical") {
                        return setBlockToType(editor, "dialogue");
                    }
                    if (
                        currentType === "dialogue" ||
                        currentType === "character" ||
                        currentType === "transition" ||
                        currentType === "sceneHeading" ||
                        currentType === "shot"
                    ) {
                        return setBlockToType(editor, "action");
                    }
                }
                return false;
            },

            Delete: ({ editor }) => {
                const { state } = editor;
                const sel = state.selection as any;
                if (sel.node?.type?.name === "scriptImage") {
                    return editor.commands.deleteSelection();
                }
                if (sel.node?.type?.name === "pageBreak") {
                    removePageBreak(editor, () => sel.from);
                    return true;
                }
                return false;
            },

            "Mod-Enter": ({ editor }) => {
                return editor.commands.setPageBreak();
            },

            // numerical element shortcuts matching ArcElementMenu
            "Mod-1": ({ editor }) => setBlockToType(editor, "sceneHeading"),
            "Mod-2": ({ editor }) => setBlockToType(editor, "action"),
            "Mod-3": ({ editor }) => setBlockToType(editor, "character"),
            "Mod-4": ({ editor }) => setBlockToType(editor, "parenthetical"),
            "Mod-5": ({ editor }) => setBlockToType(editor, "dialogue"),
            "Mod-6": ({ editor }) => setBlockToType(editor, "shot"),
            "Mod-7": ({ editor }) => setBlockToType(editor, "transition")
        };
    }
});
