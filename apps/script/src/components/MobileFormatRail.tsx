"use client";

import React, { useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";
import {
    Bold,
    Italic,
    Underline,
    Strikethrough,
    Highlighter,
    AlignLeft,
    AlignCenter,
    AlignRight,
    RemoveFormatting,
    Copy,
    Check,
    ChevronRight,
    ChevronLeft
} from "lucide-react";
import { toggleSelectionCase } from "@/editor/extensions/ScreenplayTypingEnhancements";

interface MobileFormatRailProps {
    editor: Editor | null;
    isReadOnly?: boolean;
}

export const MobileFormatRail = React.memo(function MobileFormatRail({ editor, isReadOnly = false }: MobileFormatRailProps) {
    const [collapsed, setCollapsed] = useState(false);
    const [copied, setCopied] = useState(false);
    const [, setRevision] = useState(0);

    useEffect(() => {
        if (!editor) return;
        const bump = () => setRevision((r) => (r + 1) % 10000);
        editor.on("selectionUpdate", bump);
        editor.on("transaction", bump);
        return () => {
            editor.off("selectionUpdate", bump);
            editor.off("transaction", bump);
        };
    }, [editor]);

    if (!editor || isReadOnly) return null;

    // prevent blur on pointerDown so mobile keyboard and selection stay intact
    const keepFocus = (e: React.PointerEvent | React.MouseEvent) => {
        e.preventDefault();
    };

    const isBold = editor.isActive("bold");
    const isItalic = editor.isActive("italic");
    const isUnderline = editor.isActive("underline");
    const isStrike = editor.isActive("strike");
    const isHighlight = editor.isActive("highlight");
    const activeAlign = (editor.state.selection.$from.parent.attrs?.textAlign as string | null) || "left";

    const btnClass = (active: boolean) =>
        `flex items-center justify-center w-8 h-8 rounded-lg transition-colors shrink-0 ${
            active ? "bg-[#3b82f6]/25 text-[#93c5fd] border border-[#3b82f6]/50" : "text-zinc-300 hover:text-white active:bg-[#2a2d33]"
        }`;

    const railBandStyle: React.CSSProperties = {
        top: "calc(env(safe-area-inset-top, 0px) + 5.75rem)",
        bottom: "calc(var(--vv-bottom, 0px) + env(safe-area-inset-bottom, 0px) + 5.75rem)"
    };

    if (collapsed) {
        return (
            <div style={railBandStyle} className="no-print md:hidden fixed right-1 z-40 flex items-center pointer-events-none select-none">
                <button
                    type="button"
                    aria-label="Show formatting bar"
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => setCollapsed(false)}
                    className="wd-press pointer-events-auto flex items-center justify-center w-6 h-12 rounded-l-lg bg-[#16171a]/95 border border-r-0 border-[#33353a] text-zinc-400 hover:text-zinc-100 shadow-lg backdrop-blur-md"
                >
                    <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
            </div>
        );
    }

    return (
        <div style={railBandStyle} className="no-print md:hidden fixed right-1.5 z-40 flex items-center pointer-events-none select-none">
            <aside
                aria-label="Mobile text formatting bar"
                className="wd-pop pointer-events-auto max-h-full flex flex-col items-center gap-0.5 p-1 rounded-xl bg-[#16171a]/95 border border-[#33353a] shadow-2xl backdrop-blur-md overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
                <button
                    type="button"
                    aria-label="Hide formatting bar"
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => setCollapsed(true)}
                    className="flex items-center justify-center w-8 h-5 rounded text-zinc-500 hover:text-zinc-200 shrink-0"
                >
                    <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>

                <button
                    type="button"
                    aria-label="Bold"
                    aria-pressed={isBold}
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => editor.chain().focus().toggleBold().run()}
                    className={btnClass(isBold)}
                >
                    <Bold className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                    type="button"
                    aria-label="Italic"
                    aria-pressed={isItalic}
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => editor.chain().focus().toggleItalic().run()}
                    className={btnClass(isItalic)}
                >
                    <Italic className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                    type="button"
                    aria-label="Underline"
                    aria-pressed={isUnderline}
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => editor.chain().focus().toggleUnderline().run()}
                    className={btnClass(isUnderline)}
                >
                    <Underline className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                    type="button"
                    aria-label="Strikethrough"
                    aria-pressed={isStrike}
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => editor.chain().focus().toggleStrike().run()}
                    className={btnClass(isStrike)}
                >
                    <Strikethrough className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                    type="button"
                    aria-label="Toggle case"
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => toggleSelectionCase(editor)}
                    className="flex items-center justify-center w-8 h-8 rounded-lg text-[11px] font-mono font-semibold text-zinc-300 hover:text-white active:bg-[#2a2d33] shrink-0"
                >
                    Aa
                </button>
                <button
                    type="button"
                    aria-label="Highlight"
                    aria-pressed={isHighlight}
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => editor.chain().focus().toggleHighlight().run()}
                    className={btnClass(isHighlight)}
                >
                    <Highlighter className="w-3.5 h-3.5" aria-hidden="true" />
                </button>

                <div className="w-5 h-px bg-[#2c2e33] my-0.5 shrink-0" />

                <button
                    type="button"
                    aria-label="Align left"
                    aria-pressed={activeAlign === "left"}
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => editor.chain().focus().setTextAlign("left").run()}
                    className={btnClass(activeAlign === "left")}
                >
                    <AlignLeft className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                    type="button"
                    aria-label="Align center"
                    aria-pressed={activeAlign === "center"}
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => editor.chain().focus().setTextAlign("center").run()}
                    className={btnClass(activeAlign === "center")}
                >
                    <AlignCenter className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                    type="button"
                    aria-label="Align right"
                    aria-pressed={activeAlign === "right"}
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => editor.chain().focus().setTextAlign("right").run()}
                    className={btnClass(activeAlign === "right")}
                >
                    <AlignRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>

                <div className="w-5 h-px bg-[#2c2e33] my-0.5 shrink-0" />

                <button
                    type="button"
                    aria-label="Copy selection"
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => {
                        const { from, to, empty } = editor.state.selection;
                        const text = empty ? editor.state.selection.$from.parent.textContent : editor.state.doc.textBetween(from, to, "\n");
                        if (!text) return;
                        navigator.clipboard
                            ?.writeText(text)
                            .then(() => {
                                setCopied(true);
                                window.setTimeout(() => setCopied(false), 1200);
                            })
                            .catch(() => {});
                    }}
                    className={btnClass(copied)}
                >
                    {copied ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                </button>
                <button
                    type="button"
                    aria-label="Clear formatting"
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => editor.chain().focus().unsetAllMarks().run()}
                    className="flex items-center justify-center w-8 h-8 rounded-lg text-zinc-400 hover:text-zinc-100 active:bg-[#2a2d33] shrink-0"
                >
                    <RemoveFormatting className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
            </aside>
        </div>
    );
});
