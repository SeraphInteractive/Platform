// adapted from OpenDraft ElementNumbers.ts (MIT, Copyright (c) 2026 Proteus Technologies)
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PmNode } from "@tiptap/pm/model";
import { DEFAULT_SMARTTYPE_LISTS } from "./smartTypeLists";

export const sceneNumbersPluginKey = new PluginKey<DecorationSet>("sceneNumbers");

const BARE_PREFIXES = new Set(DEFAULT_SMARTTYPE_LISTS.scenePrefixes.map((p) => p.trim().toUpperCase().replace(/\.$/, "")));

export function isNumberableSceneHeading(node: PmNode): boolean {
    if (node.type.name !== "sceneHeading") return false;
    const raw = node.textContent.trim();
    if (!raw) return false;
    const normalized = raw.toUpperCase().replace(/\.$/, "");
    return !BARE_PREFIXES.has(normalized);
}

function buildSceneNumberDecorations(doc: PmNode): DecorationSet {
    const decorations: Decoration[] = [];
    let counter = 0;

    doc.descendants((node, pos) => {
        if (!isNumberableSceneHeading(node)) return true;
        counter += 1;
        const explicit = node.attrs?.sceneNumber;
        const label =
            explicit !== null && explicit !== undefined && String(explicit).trim() !== "" ? String(explicit).trim() : String(counter);

        const widget = Decoration.widget(
            pos + 1,
            () => {
                const span = document.createElement("span");
                span.className = "screenplay-scene-number";
                span.setAttribute("aria-hidden", "true");
                span.setAttribute("contenteditable", "false");
                span.textContent = label;
                return span;
            },
            { side: -1, key: `scene-num-${pos}-${label}`, ignoreSelection: true }
        );
        decorations.push(widget);
        return false;
    });

    return DecorationSet.create(doc, decorations);
}

// decoration-based scene numbering skips empty/bare-prefix headings so ghost numbers never show up
export const SceneNumbers = Extension.create({
    name: "sceneNumbers",

    addProseMirrorPlugins() {
        return [
            new Plugin<DecorationSet>({
                key: sceneNumbersPluginKey,
                state: {
                    init: (_config, state) => buildSceneNumberDecorations(state.doc),
                    apply: (tr, prev) => {
                        if (!tr.docChanged) return prev;
                        return buildSceneNumberDecorations(tr.doc);
                    }
                },
                props: {
                    decorations(state) {
                        return sceneNumbersPluginKey.getState(state);
                    }
                }
            })
        ];
    }
});
