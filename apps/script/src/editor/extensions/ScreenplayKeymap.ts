import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { canSplit } from "@tiptap/pm/transform";
import { removePageBreak } from "../nodes/PageBreak";
import { announce } from "@/lib/a11y";

// atomic split into fresh block type avoiding schema attribute pollution
function splitToType(editor: any, targetTypeName: string): boolean {
    const { state, view } = editor;
    const targetType = state.schema.nodes[targetTypeName];
    if (!targetType) return false;

    const { selection } = state;
    const { $from } = selection;
    const tr = state.tr;

    if (!selection.empty) {
        tr.deleteSelection();
    }

    const pos = tr.mapping.map($from.pos);
    const isAtStart = $from.parentOffset === 0 && $from.parent.content.size > 0;

    if (isAtStart) {
        // insert blank target block above when cursor is at start of existing block
        const newBlock = targetType.createAndFill();
        if (newBlock) {
            const insertPos = $from.before();
            tr.insert(insertPos, newBlock);
            tr.setSelection(TextSelection.create(tr.doc, insertPos + 1));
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

// converts target block directly resetting attributes
function setBlockToType(editor: any, targetTypeName: string): boolean {
    const { state, view } = editor;
    const targetType = state.schema.nodes[targetTypeName];
    if (!targetType) return false;

    const { selection } = state;
    const tr = state.tr;

    for (let i = 0; i < selection.ranges.length; i++) {
        const { $from, $to } = selection.ranges[i];
        tr.setBlockType($from.pos, $to.pos, targetType, {});
    }

    view.dispatch(tr.scrollIntoView());
    return true;
}

// moves the top-level block holding the cursor one position up or down; the keyboard and single-pointer
// alternative to dragging a block by its gutter handle
export function moveCurrentBlock(editor: any, direction: -1 | 1): boolean {
    const { state, view } = editor;
    const { $from, from } = state.selection;
    if ($from.depth < 1) return false;

    const index = $from.index(0);
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= state.doc.childCount) {
        announce(direction === -1 ? "Already the first block" : "Already the last block");
        return true;
    }

    const node = state.doc.child(index);
    const target = state.doc.child(targetIndex);
    const start = $from.before(1);
    const offset = from - start;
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

    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(newStart + offset, tr.doc.content.size))));
    view.dispatch(tr.scrollIntoView());
    announce(direction === -1 ? "Block moved up" : "Block moved down");
    return true;
}

export const ScreenplayKeymap = Extension.create<unknown, { tabMovesFocus: boolean; escapeArmed: boolean }>({
    name: "screenplayKeymap",

    // tab is used for element switching, so it is released for focus navigation after escape, or always after ctrl+m
    addStorage() {
        return { tabMovesFocus: false, escapeArmed: false };
    },

    addProseMirrorPlugins() {
        const storage = this.storage;
        return [
            new Plugin({
                key: new PluginKey("screenplayTabRelease"),
                props: {
                    handleKeyDown: (_view, event) => {
                        if (event.key === "Escape") {
                            storage.escapeArmed = true;
                        } else if (!["Tab", "Shift", "Control", "Alt", "Meta"].includes(event.key)) {
                            storage.escapeArmed = false;
                        }
                        return false;
                    },
                    handleDOMEvents: {
                        blur: () => {
                            storage.escapeArmed = false;
                            return false;
                        }
                    }
                }
            })
        ];
    },

    addKeyboardShortcuts() {
        const releaseTab = () => {
            if (this.storage.escapeArmed || this.storage.tabMovesFocus) {
                this.storage.escapeArmed = false;
                return true;
            }
            return false;
        };

        return {
            // toggle whether tab moves focus out of the editor (wcag 2.1.2)
            "Ctrl-m": () => {
                this.storage.tabMovesFocus = !this.storage.tabMovesFocus;
                announce(
                    this.storage.tabMovesFocus
                        ? "Tab now moves focus. Press Control M to use Tab for screenplay elements again."
                        : "Tab now changes screenplay elements. Press Escape then Tab to leave the editor."
                );
                return true;
            },

            "Alt-Shift-ArrowUp": ({ editor }) => moveCurrentBlock(editor, -1),
            "Alt-Shift-ArrowDown": ({ editor }) => moveCurrentBlock(editor, 1),

            Enter: ({ editor }) => {
                const { state } = editor;
                const { selection } = state;
                const { $from } = selection;
                const parentNode = $from.parent;
                const currentType = parentNode.type.name;
                const isEmpty = parentNode.textContent.trim().length === 0;

                // empty lines convert to logical next element or action
                if (isEmpty) {
                    if (currentType === "sceneHeading" || currentType === "shot") {
                        return setBlockToType(editor, "action");
                    }
                    if (currentType === "character" || currentType === "dialogue" || currentType === "transition") {
                        return setBlockToType(editor, "action");
                    }
                    if (currentType === "parenthetical") {
                        return setBlockToType(editor, "dialogue");
                    }
                    if (currentType === "action") {
                        return splitToType(editor, "action");
                    }
                }

                if (currentType === "sceneHeading" || currentType === "shot") {
                    return splitToType(editor, "action");
                }

                if (currentType === "action") {
                    return splitToType(editor, "action");
                }

                if (currentType === "character") {
                    return splitToType(editor, "dialogue");
                }

                if (currentType === "parenthetical") {
                    return splitToType(editor, "dialogue");
                }

                if (currentType === "dialogue") {
                    return splitToType(editor, "character");
                }

                if (currentType === "transition") {
                    return splitToType(editor, "sceneHeading");
                }

                return false;
            },

            "Shift-Enter": ({ editor }) => {
                const { state } = editor;
                const { selection } = state;
                const { $from } = selection;
                const parentNode = $from.parent;
                const currentType = parentNode.type.name;

                // shift+enter on action or dialogue creates a single-spaced soft line break
                if (currentType === "action" || currentType === "dialogue") {
                    return editor.commands.setHardBreak();
                }
                if (currentType === "character") {
                    return splitToType(editor, "dialogue");
                }
                if (currentType === "parenthetical") {
                    return splitToType(editor, "dialogue");
                }
                if (currentType === "sceneHeading" || currentType === "transition" || currentType === "shot") {
                    return splitToType(editor, "action");
                }
                return splitToType(editor, currentType);
            },

            Tab: ({ editor }) => {
                if (releaseTab()) return false;
                const { state } = editor;
                const { selection } = state;
                const { $from } = selection;
                const parentNode = $from.parent;
                const currentType = parentNode.type.name;
                const isEmpty = parentNode.textContent.trim().length === 0;

                // blank lines rotate element type
                if (isEmpty) {
                    if (currentType === "action") {
                        return setBlockToType(editor, "character");
                    }
                    if (currentType === "character") {
                        return setBlockToType(editor, "transition");
                    }
                    if (currentType === "transition") {
                        return setBlockToType(editor, "sceneHeading");
                    }
                    if (currentType === "sceneHeading") {
                        return setBlockToType(editor, "action");
                    }
                    if (currentType === "dialogue") {
                        return setBlockToType(editor, "parenthetical");
                    }
                    if (currentType === "parenthetical") {
                        return setBlockToType(editor, "dialogue");
                    }
                }

                if (currentType === "action") {
                    return splitToType(editor, "character");
                }

                if (currentType === "character") {
                    return splitToType(editor, "parenthetical");
                }

                if (currentType === "parenthetical") {
                    return splitToType(editor, "dialogue");
                }

                if (currentType === "dialogue") {
                    return splitToType(editor, "parenthetical");
                }

                if (currentType === "transition") {
                    return splitToType(editor, "sceneHeading");
                }

                if (currentType === "sceneHeading") {
                    return splitToType(editor, "action");
                }

                return false;
            },

            "Shift-Tab": ({ editor }) => {
                if (releaseTab()) return false;
                const { state } = editor;
                const { selection } = state;
                const { $from } = selection;
                const currentType = $from.parent.type.name;

                if (currentType === "character") {
                    return setBlockToType(editor, "action");
                }
                if (currentType === "parenthetical") {
                    return setBlockToType(editor, "character");
                }
                if (currentType === "dialogue") {
                    return setBlockToType(editor, "character");
                }
                if (currentType === "transition") {
                    return setBlockToType(editor, "character");
                }
                if (currentType === "sceneHeading") {
                    return setBlockToType(editor, "transition");
                }
                return false;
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
                const isEmpty = parentNode.textContent.trim().length === 0;
                const isAtStart = $from.parentOffset === 0;

                // delete preceding atom block when cursor is at start
                if (isAtStart && $from.depth >= 1) {
                    const index = $from.index(0);
                    if (index > 0) {
                        const prevBlock = state.doc.child(index - 1);
                        if (prevBlock.type.name === "scriptImage" || prevBlock.type.name === "pageBreak") {
                            const prevStart = $from.before(1) - prevBlock.nodeSize;
                            const tr = state.tr.delete(prevStart, $from.before(1));
                            editor.view.dispatch(tr);
                            return true;
                        }
                    }
                }

                // convert empty specialized blocks back to standard block on backspace
                if (isEmpty) {
                    if (currentType === "parenthetical") {
                        return setBlockToType(editor, "dialogue");
                    }
                    if (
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

            // Cmd+Enter / Ctrl+Enter inserts page break
            "Mod-Enter": ({ editor }) => {
                return editor.commands.setPageBreak();
            },

            // numerical element shortcuts matching Arc Studio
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
