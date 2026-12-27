"use client";

import React from "react";
import { Node, mergeAttributes } from "@tiptap/core";
import { ReactNodeViewRenderer, NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { Trash2 } from "lucide-react";
import { Selection } from "@tiptap/pm/state";

export function removePageBreak(editor: NodeViewProps["editor"], getPos: NodeViewProps["getPos"]) {
    if (!editor || typeof getPos !== "function") return;
    const pos = getPos();
    if (typeof pos !== "number") return;

    const { state, view } = editor;
    const { doc } = state;
    const node = doc.nodeAt(pos);
    if (!node) return;

    const tr = state.tr;
    tr.delete(pos, pos + node.nodeSize);

    // place cursor at nearest valid position
    const targetPos = Math.min(pos, tr.doc.content.size);
    try {
        const resolved = tr.doc.resolve(targetPos);
        tr.setSelection(Selection.near(resolved));
    } catch {}

    view.dispatch(tr);
    view.focus();
}

export function PageBreakView({ node, editor, getPos, selected }: NodeViewProps) {
    const pStorage = (editor?.storage as any)?.screenplayPagination;
    const isPageView = pStorage?.isPageView ?? true;
    const boundaries = Array.isArray(pStorage?.pageBoundaries) ? pStorage.pageBoundaries : [];
    const pos = typeof getPos === "function" ? getPos() : undefined;
    const matchedBoundary = typeof pos === "number" ? boundaries.find((b: any) => b.pos === pos) : undefined;
    const pageNumber = matchedBoundary?.pageNumber || node.attrs.pageNumber || 2;

    const handleDelete = (e: React.MouseEvent) => {
        e.stopPropagation();
        e.preventDefault();
        removePageBreak(editor, getPos);
    };

    if (!isPageView) {
        return (
            <NodeViewWrapper
                as="div"
                className={`screenplay-page-break screenplay-cont-break relative my-8 select-none group ${
                    selected ? "ring-1 ring-blue-500/80 rounded" : ""
                }`}
                data-page-break="true"
                data-page-number={pageNumber}
            >
                <div className="screenplay-cont-break-line relative flex items-center justify-between border-t border-dashed pt-2.5">
                    <span className="screenplay-cont-break-label text-[10px] uppercase tracking-widest px-1.5">
                        Page Break - Page {pageNumber}
                    </span>

                    <div className="flex items-center gap-2">
                        <span className="screenplay-cont-break-num text-xs font-semibold px-1.5">{pageNumber}.</span>

                        <button
                            onClick={handleDelete}
                            className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 p-1 text-slate-400 hover:text-red-400 rounded transition-colors"
                            title="Remove Page Break"
                        >
                            <Trash2 className="w-3.5 h-3.5" />
                        </button>
                    </div>
                </div>
            </NodeViewWrapper>
        );
    }

    return (
        <NodeViewWrapper
            as="div"
            className={`screenplay-page-break screenplay-page-break-gap relative select-none group ${
                selected ? "ring-1 ring-blue-500/80" : ""
            }`}
            data-page-break="true"
            data-page-number={pageNumber}
        >
            <div className="screenplay-page-bottom-spacer" />
            <div className="screenplay-desk-gap">
                <button
                    onClick={handleDelete}
                    className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 absolute right-6 p-1 text-zinc-400 hover:text-red-400 rounded transition-colors"
                    title="Remove Page Break"
                >
                    <Trash2 className="w-3.5 h-3.5" />
                </button>
            </div>
            <div className="screenplay-page-top-header">
                <span className="screenplay-page-number">{pageNumber}.</span>
            </div>
        </NodeViewWrapper>
    );
}

export interface PageBreakOptions {
    HTMLAttributes: Record<string, unknown>;
}

declare module "@tiptap/core" {
    interface Commands<ReturnType> {
        pageBreak: {
            setPageBreak: () => ReturnType;
        };
    }
}

export const PageBreak = Node.create<PageBreakOptions>({
    name: "pageBreak",
    group: "block",
    atom: true,
    selectable: true,
    draggable: false,
    isolating: true,

    addNodeView() {
        return ReactNodeViewRenderer(PageBreakView);
    },

    addAttributes() {
        return {
            pageNumber: {
                default: 2,
                parseHTML: (element) => {
                    const num = element.getAttribute("data-page-number");
                    return num ? parseInt(num, 10) : 2;
                },
                renderHTML: (attributes) => ({
                    "data-page-number": attributes.pageNumber
                })
            },
            manual: {
                default: true,
                parseHTML: (element) => element.getAttribute("data-manual") !== "false",
                renderHTML: (attributes) => ({
                    "data-manual": attributes.manual ? "true" : "false"
                })
            }
        };
    },

    parseHTML() {
        return [
            {
                tag: "div[data-page-break]",
                getAttrs: (dom) => {
                    if (typeof dom === "string") return false;
                    const element = dom as HTMLElement;
                    const pageNum = parseInt(element.getAttribute("data-page-number") || "2", 10);
                    return {
                        pageNumber: isNaN(pageNum) ? 2 : pageNum,
                        manual: element.getAttribute("data-manual") !== "false"
                    };
                }
            }
        ];
    },

    renderHTML({ HTMLAttributes }) {
        return [
            "div",
            mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
                "data-page-break": "true",
                class: "screenplay-page-break"
            })
        ];
    },

    addCommands() {
        return {
            setPageBreak:
                () =>
                ({ chain, state }) => {
                    const { selection } = state;
                    const currentParent = selection.$from.parent;
                    const isEmpty = currentParent.textContent.trim().length === 0;

                    // if currently on an empty line, replace it with page break; otherwise split
                    if (isEmpty) {
                        return chain().insertContent({ type: this.name }).insertContent({ type: "action", content: [] }).run();
                    }

                    return chain().splitBlock().insertContent({ type: this.name }).insertContent({ type: "action", content: [] }).run();
                }
        };
    }
});
