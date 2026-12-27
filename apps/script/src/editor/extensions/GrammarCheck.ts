import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { GrammarIssue } from "@/lib/grammar";

export interface GrammarPluginState {
    issues: GrammarIssue[];
    decorations: DecorationSet;
}

export const grammarPluginKey = new PluginKey<GrammarPluginState>("grammarCheck");

export interface GrammarCheckOptions {
    onActivateIssue?: (issue: GrammarIssue, rect: DOMRect, trigger: "click" | "hover") => void;
    onClearActiveIssue?: () => void;
}

function buildDecorations(doc: any, issues: GrammarIssue[]): DecorationSet {
    const size = doc.content.size;
    const decos: Decoration[] = [];
    for (const issue of issues) {
        const from = Math.max(0, Math.min(issue.from, size));
        const to = Math.max(from, Math.min(issue.to, size));
        if (to <= from) continue;
        decos.push(
            Decoration.inline(from, to, {
                class: `grammar-issue grammar-issue-${issue.category}`,
                "data-grammar-id": issue.id
            })
        );
    }
    return DecorationSet.create(doc, decos);
}

export const GrammarCheck = Extension.create<GrammarCheckOptions>({
    name: "grammarCheck",

    addOptions() {
        return {
            onActivateIssue: undefined,
            onClearActiveIssue: undefined
        };
    },

    addProseMirrorPlugins() {
        let hoverTimer: number | null = null;
        const extension = this;

        const findIssueFromTarget = (target: EventTarget | null, state: any): { issue: GrammarIssue; el: HTMLElement } | null => {
            if (!(target instanceof HTMLElement)) return null;
            const el = target.closest("[data-grammar-id]") as HTMLElement | null;
            if (!el) return null;
            const id = el.getAttribute("data-grammar-id");
            if (!id) return null;
            const pState = grammarPluginKey.getState(state);
            const issue = pState?.issues.find((item) => item.id === id);
            if (!issue) return null;
            return { issue, el };
        };

        return [
            new Plugin<GrammarPluginState>({
                key: grammarPluginKey,
                state: {
                    init: (_config, state) => ({
                        issues: [],
                        decorations: DecorationSet.empty.map(state.tr.mapping, state.doc)
                    }),
                    apply: (tr, prev) => {
                        const meta = tr.getMeta(grammarPluginKey) as { issues?: GrammarIssue[] } | undefined;
                        if (meta?.issues) {
                            return {
                                issues: meta.issues,
                                decorations: buildDecorations(tr.doc, meta.issues)
                            };
                        }
                        if (tr.docChanged) {
                            return {
                                issues: prev.issues
                                    .map((issue) => ({
                                        ...issue,
                                        from: tr.mapping.map(issue.from, 1),
                                        to: tr.mapping.map(issue.to, -1)
                                    }))
                                    .filter((issue) => issue.to > issue.from),
                                decorations: prev.decorations.map(tr.mapping, tr.doc)
                            };
                        }
                        return prev;
                    }
                },
                props: {
                    decorations(state) {
                        return grammarPluginKey.getState(state)?.decorations;
                    },
                    handleDOMEvents: {
                        click(view, event) {
                            // leave native text selection untouched when user dragged a range
                            const sel = window.getSelection();
                            if (sel && !sel.isCollapsed) return false;
                            const hit = findIssueFromTarget(event.target, view.state);
                            if (!hit) return false;
                            extension.options.onActivateIssue?.(hit.issue, hit.el.getBoundingClientRect(), "click");
                            return false;
                        },
                        mouseover(view, event) {
                            if (window.matchMedia("(pointer: coarse)").matches) return false;
                            const hit = findIssueFromTarget(event.target, view.state);
                            if (!hit) return false;
                            if (hoverTimer !== null) window.clearTimeout(hoverTimer);
                            hoverTimer = window.setTimeout(() => {
                                hoverTimer = null;
                                extension.options.onActivateIssue?.(hit.issue, hit.el.getBoundingClientRect(), "hover");
                            }, 260);
                            return false;
                        },
                        mouseout(_view, event) {
                            if (!(event.target instanceof HTMLElement)) return false;
                            if (event.target.closest("[data-grammar-id]") && hoverTimer !== null) {
                                window.clearTimeout(hoverTimer);
                                hoverTimer = null;
                            }
                            return false;
                        }
                    }
                }
            })
        ];
    }
});
