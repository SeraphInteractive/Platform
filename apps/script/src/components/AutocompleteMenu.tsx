"use client";

import React, { useEffect, useRef } from "react";

interface AutocompleteMenuProps {
    suggestions: string[];
    isOpen: boolean;
    selectedIndex: number;
    position: { top: number; left: number } | null;
    onSelect: (item: string) => void;
    onHover: (index: number) => void;
    onClose?: () => void;
    onReposition?: () => void;
    title: string;
    id?: string;
}

export const AUTOCOMPLETE_LIST_ID = "screenplay-autocomplete";
export const autocompleteOptionId = (index: number) => `${AUTOCOMPLETE_LIST_ID}-option-${index}`;

export function AutocompleteMenu({
    suggestions,
    isOpen,
    selectedIndex,
    position,
    onSelect,
    onHover,
    onClose,
    onReposition,
    title,
    id = AUTOCOMPLETE_LIST_ID
}: AutocompleteMenuProps) {
    const menuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!isOpen) return;

        const handlePointerDown = (e: PointerEvent) => {
            if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
                onClose?.();
            }
        };

        const handleScroll = (e: Event) => {
            // do not close when scrollIntoView scrolls the popup's own list
            if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
                return;
            }
            // keep tracking the caret so typewriter/auto-scroll does not close the menu while typing
            if (onReposition) {
                onReposition();
                return;
            }
            onClose?.();
        };

        const handleResize = () => {
            onClose?.();
        };

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.stopPropagation();
                onClose?.();
            }
        };

        document.addEventListener("pointerdown", handlePointerDown, true);
        window.addEventListener("scroll", handleScroll, true);
        window.addEventListener("resize", handleResize);
        window.addEventListener("keydown", handleKeyDown, true);

        return () => {
            document.removeEventListener("pointerdown", handlePointerDown, true);
            window.removeEventListener("scroll", handleScroll, true);
            window.removeEventListener("resize", handleResize);
            window.removeEventListener("keydown", handleKeyDown, true);
        };
    }, [isOpen, onClose, onReposition]);

    useEffect(() => {
        if (!menuRef.current) return;
        const items = menuRef.current.querySelectorAll("[data-suggestion-item]");
        const active = items[selectedIndex] as HTMLElement | undefined;
        if (active) {
            active.scrollIntoView({ block: "nearest" });
        }
    }, [selectedIndex]);

    if (!isOpen || suggestions.length === 0 || !position) return null;

    // use visualViewport so the menu flips above the caret instead of hiding behind the mobile keyboard
    const vpHeight = typeof window !== "undefined" ? (window.visualViewport?.height ?? window.innerHeight) : 800;
    const vpWidth = typeof window !== "undefined" ? (window.visualViewport?.width ?? window.innerWidth) : 1200;
    const estimatedHeight = Math.min(240, suggestions.length * 32 + 40);
    const fitsBelow = position.top + estimatedHeight <= vpHeight - 56;
    const top = fitsBelow ? Math.max(8, position.top) : Math.max(8, position.top - estimatedHeight - 28);
    const left = Math.max(8, Math.min(position.left, vpWidth - 268));

    return (
        <div
            ref={menuRef}
            id={id}
            role="listbox"
            aria-label={title || "Suggestions"}
            style={{ top: `${top}px`, left: `${left}px` }}
            className="wd-pop no-print fixed z-50 min-w-[190px] max-w-[260px] bg-[#212326] border border-[#33353a] rounded-xl shadow-2xl shadow-black/80 overflow-hidden text-xs select-none p-1"
        >
            {title && (
                <div
                    aria-hidden="true"
                    className="px-2.5 py-1 text-[10px] uppercase font-semibold tracking-wider text-zinc-400 font-sans flex items-center justify-between border-b border-[#2b2d33] mb-1"
                >
                    <span>{title}</span>
                    <span className="text-[9px] text-zinc-400 font-mono lowercase">tab</span>
                </div>
            )}

            <div role="presentation" className="max-h-48 overflow-y-auto space-y-0.5 pr-0.5">
                {suggestions.map((item, index) => {
                    const isSelected = index === selectedIndex;
                    return (
                        <div
                            key={`${item}-${index}`}
                            id={autocompleteOptionId(index)}
                            role="option"
                            aria-selected={isSelected}
                            data-suggestion-item
                            onMouseEnter={() => onHover(index)}
                            onPointerDown={(e) => {
                                e.preventDefault();
                                onSelect(item);
                            }}
                            className={`w-full text-left px-2.5 py-1.5 rounded-lg transition-colors flex items-center justify-between text-xs font-mono uppercase cursor-pointer ${
                                isSelected ? "bg-[#2f3136] text-white font-medium" : "text-zinc-300 hover:bg-[#26282c] hover:text-white"
                            }`}
                        >
                            <span className="truncate">{item}</span>
                            {isSelected && (
                                <span
                                    aria-hidden="true"
                                    className="text-[10px] text-zinc-400 font-sans normal-case tracking-normal shrink-0 ml-2"
                                >
                                    tab
                                </span>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
