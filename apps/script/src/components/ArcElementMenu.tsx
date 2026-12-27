"use client";

import React, { useEffect, useRef, type RefObject } from "react";
import type { Editor } from "@tiptap/react";
import { Clapperboard, User, Parentheses, MessageCircleMore, Video } from "lucide-react";
import { useMenuKeyboard } from "@/hooks/useMenuKeyboard";
import { setBlockToType } from "@/editor/extensions/ScreenplayKeymap";

// custom running figure icon matching Arc Studio
function RunningPersonIcon({ className = "w-4 h-4" }: { className?: string; "aria-hidden"?: boolean | "true" | "false" }) {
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

// custom transition slide icon matching Arc Studio
function TransitionSplitIcon({ className = "w-4 h-4" }: { className?: string; "aria-hidden"?: boolean | "true" | "false" }) {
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

export const SCREENPLAY_ELEMENT_ITEMS = [
    { id: "sceneHeading", label: "Scene Heading", num: 1, icon: Clapperboard, targetNode: "sceneHeading" },
    { id: "action", label: "Action", num: 2, icon: RunningPersonIcon, targetNode: "action" },
    { id: "character", label: "Character", num: 3, icon: User, targetNode: "character" },
    { id: "parenthetical", label: "Parenthetical", num: 4, icon: Parentheses, targetNode: "parenthetical" },
    { id: "dialogue", label: "Dialogue", num: 5, icon: MessageCircleMore, targetNode: "dialogue" },
    { id: "shot", label: "Shot", num: 6, icon: Video, targetNode: "shot" },
    { id: "transition", label: "Transition", num: 7, icon: TransitionSplitIcon, targetNode: "transition" }
] as const;

export interface ArcElementMenuProps {
    editor: Editor | null;
    isOpen: boolean;
    onClose: () => void;
    position?: { x: number; y: number } | null;
    align?: "dock" | "context" | "pill";
    // button that opens the menu: focus returns to it and clicks on it are not treated as outside clicks
    triggerRef?: RefObject<HTMLElement | null>;
    id?: string;
}

export function ArcElementMenu({ editor, isOpen, onClose, position, align = "dock", triggerRef, id }: ArcElementMenuProps) {
    const menuRef = useRef<HTMLDivElement>(null);
    useMenuKeyboard(menuRef, isOpen && Boolean(editor), { onClose, ...(triggerRef ? { triggerRef } : {}) });

    useEffect(() => {
        if (!isOpen) return;

        const handleOutside = (e: PointerEvent) => {
            const target = e.target as Node;
            if (triggerRef?.current?.contains(target)) return;
            if (menuRef.current && !menuRef.current.contains(target)) {
                onClose();
            }
        };

        const handleScroll = (e: Event) => {
            if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
            if (align === "context") onClose();
        };

        window.addEventListener("pointerdown", handleOutside, true);
        window.addEventListener("scroll", handleScroll, true);
        return () => {
            window.removeEventListener("pointerdown", handleOutside, true);
            window.removeEventListener("scroll", handleScroll, true);
        };
    }, [isOpen, onClose, triggerRef, align]);

    if (!isOpen || !editor) return null;

    const currentType = editor.state.selection.$from.parent.type.name;
    const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.userAgent);
    const modKey = isMac ? "⌘" : "Ctrl";

    const handleSelect = (targetNode: string) => {
        setBlockToType(editor, targetNode);
        editor.commands.focus();
        onClose();
    };

    const vpWidth = typeof window !== "undefined" ? (window.visualViewport?.width ?? window.innerWidth) : 1200;
    const vpHeight = typeof window !== "undefined" ? (window.visualViewport?.height ?? window.innerHeight) : 800;

    // calculate position based on alignment mode
    const style: React.CSSProperties =
        align === "context" && position
            ? {
                  position: "fixed",
                  left: Math.max(8, Math.min(position.x, vpWidth - 240)),
                  top: Math.max(8, Math.min(position.y, vpHeight - 300)),
                  zIndex: 60
              }
            : align === "pill"
              ? {
                    position: "absolute",
                    bottom: "44px",
                    left: "0px",
                    zIndex: 50
                }
              : {
                    position: "absolute",
                    bottom: "48px",
                    left: "50%",
                    transform: "translateX(-50%)",
                    zIndex: 50
                };

    return (
        <div
            ref={menuRef}
            id={id}
            role="menu"
            aria-label="Screenplay element"
            style={style}
            className="wd-pop no-print w-56 max-w-[calc(100vw-1rem)] bg-[#212326] border border-[#33353a] rounded-xl shadow-2xl shadow-black/80 p-1 text-xs select-none space-y-0.5"
        >
            {SCREENPLAY_ELEMENT_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = currentType === item.id;

                return (
                    <button
                        key={item.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isActive}
                        onClick={() => handleSelect(item.targetNode)}
                        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left transition-colors group cursor-pointer focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] focus:bg-[#23242a] focus:text-white ${
                            isActive ? "bg-[#27292f] text-white" : "text-zinc-300 hover:text-white hover:bg-[#23242a]"
                        }`}
                    >
                        <div className="flex items-center gap-2.5 min-w-0">
                            <Icon
                                aria-hidden="true"
                                className={`w-4 h-4 shrink-0 ${isActive ? "text-[#60a5fa]" : "text-zinc-400 group-hover:text-zinc-300"}`}
                            />
                            <span className="text-[13px] font-medium tracking-wide truncate">{item.label}</span>
                        </div>
                        <div aria-hidden="true" className="flex items-center gap-1 shrink-0 ml-3">
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-medium text-zinc-300 bg-[#282a30] leading-none select-none">
                                {modKey}
                            </span>
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-medium text-zinc-300 bg-[#282a30] leading-none select-none">
                                {item.num}
                            </span>
                        </div>
                    </button>
                );
            })}
        </div>
    );
}
