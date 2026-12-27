"use client";

import React, { useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Clapperboard, User, Parentheses, MessageCircleMore, Video, MoreHorizontal, Undo2, Redo2 } from "lucide-react";
import { setBlockToType } from "@/editor/extensions/ScreenplayKeymap";

function RunningPersonIcon({ className = "w-3.5 h-3.5" }: { className?: string; "aria-hidden"?: boolean | "true" | "false" }) {
    return (
        <svg
            className={className}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <circle cx="17" cy="4" r="1.75" />
            <path d="M15 8.5l-3.5 3.5-3.5-1-3.5 4" />
            <path d="M11.5 12l2 4.5 4.5 1" />
            <path d="M8 15.5l-2.5 5" />
        </svg>
    );
}

function TransitionSplitIcon({ className = "w-3.5 h-3.5" }: { className?: string; "aria-hidden"?: boolean | "true" | "false" }) {
    return (
        <svg
            className={className}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <rect x="2" y="6" width="14" height="12" rx="2" />
            <path d="M9 6v12" />
            <path d="M15 10l5-2v8l-5-2" />
        </svg>
    );
}

const MOBILE_ELEMENTS = [
    { id: "sceneHeading", label: "Scene", title: "Scene Heading", icon: Clapperboard, targetNode: "sceneHeading" },
    { id: "action", label: "Action", title: "Action", icon: RunningPersonIcon, targetNode: "action" },
    { id: "character", label: "Char", title: "Character", icon: User, targetNode: "character" },
    { id: "parenthetical", label: "Par", title: "Parenthetical", icon: Parentheses, targetNode: "parenthetical" },
    { id: "dialogue", label: "Dialogue", title: "Dialogue", icon: MessageCircleMore, targetNode: "dialogue" },
    { id: "shot", label: "Shot", title: "Shot", icon: Video, targetNode: "shot" },
    { id: "transition", label: "Trans", title: "Transition", icon: TransitionSplitIcon, targetNode: "transition" }
] as const;

interface MobileKeyboardToolbarProps {
    editor: Editor | null;
    isReadOnly?: boolean;
    onOpenContextMenu?: (coords: { x: number; y: number }) => void;
}

export const MobileKeyboardToolbar = React.memo(function MobileKeyboardToolbar({
    editor,
    isReadOnly = false,
    onOpenContextMenu
}: MobileKeyboardToolbarProps) {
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

    const currentType = editor.state.selection.$from.parent.type.name;

    // prevent blur on pointerDown so Android WebView keeps the soft keyboard open
    const keepEditorFocus = (e: React.PointerEvent | React.MouseEvent) => {
        e.preventDefault();
    };

    const handleSelectType = (targetNode: string) => {
        setBlockToType(editor, targetNode);
        editor.commands.focus();
    };

    const handleOpenMore = (e: React.MouseEvent<HTMLButtonElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        if (onOpenContextMenu) {
            onOpenContextMenu({ x: rect.left, y: Math.max(12, rect.top - 290) });
        }
    };

    return (
        <aside
            aria-label="Screenplay element accessory bar"
            style={{ bottom: "var(--vv-bottom, 0px)" }}
            className="no-print md:hidden fixed left-0 right-0 z-40 bg-[#16171a]/95 border-t border-[#33353a] backdrop-blur-md px-2 py-1.5 flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden select-none shadow-2xl pb-[max(0.375rem,env(safe-area-inset-bottom))]"
        >
            <div className="flex items-center gap-1 min-w-max">
                <button
                    type="button"
                    onPointerDown={keepEditorFocus}
                    onMouseDown={keepEditorFocus}
                    onClick={() => editor.chain().focus().undo().run()}
                    disabled={!editor.can().undo()}
                    aria-label="Undo"
                    className="flex items-center justify-center min-w-8 min-h-8 p-1.5 rounded text-zinc-300 hover:text-zinc-100 hover:bg-[#212326] disabled:opacity-30 transition-colors"
                >
                    <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                    type="button"
                    onPointerDown={keepEditorFocus}
                    onMouseDown={keepEditorFocus}
                    onClick={() => editor.chain().focus().redo().run()}
                    disabled={!editor.can().redo()}
                    aria-label="Redo"
                    className="flex items-center justify-center min-w-8 min-h-8 p-1.5 rounded text-zinc-300 hover:text-zinc-100 hover:bg-[#212326] disabled:opacity-30 transition-colors"
                >
                    <Redo2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <div className="w-px h-4 bg-[#33353a] mx-0.5 shrink-0" />
                {MOBILE_ELEMENTS.map((elem) => {
                    const isActive = currentType === elem.targetNode;
                    const Icon = elem.icon;
                    return (
                        <button
                            key={elem.id}
                            type="button"
                            onPointerDown={keepEditorFocus}
                            onMouseDown={keepEditorFocus}
                            onClick={() => handleSelectType(elem.targetNode)}
                            aria-pressed={isActive}
                            title={elem.title}
                            className={`wd-press flex items-center gap-1 min-h-8 px-2.5 py-1 rounded-md text-[11px] font-mono font-medium ${
                                isActive
                                    ? "bg-[#25262a] text-[#60a5fa] border border-[#3e4044] shadow-sm font-semibold"
                                    : "text-zinc-400 hover:text-zinc-100 hover:bg-[#212326]"
                            }`}
                        >
                            <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>{elem.label}</span>
                        </button>
                    );
                })}

                <button
                    type="button"
                    onPointerDown={keepEditorFocus}
                    onMouseDown={keepEditorFocus}
                    onClick={handleOpenMore}
                    aria-label="Formatting menu"
                    aria-haspopup="menu"
                    className="flex items-center justify-center p-1.5 min-w-8 min-h-8 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#212326] transition-colors"
                    title="Formatting Menu"
                >
                    <MoreHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
            </div>
        </aside>
    );
});
