"use client";

import React, { useEffect, useRef } from "react";
import { BookPlus, EyeOff, X } from "lucide-react";
import type { GrammarIssue, GrammarSuggestion } from "@/lib/grammar";

interface GrammarPopoverProps {
    issue: GrammarIssue | null;
    anchorRect: DOMRect | null;
    onApply: (issue: GrammarIssue, suggestion: GrammarSuggestion) => void;
    onIgnore: (issue: GrammarIssue) => void;
    onAddToDict: (word: string) => void;
    onClose: () => void;
}

const CATEGORY_META = {
    spelling: { label: "Spelling", chip: "bg-rose-500/15 text-rose-300 border-rose-500/30" },
    grammar: { label: "Grammar", chip: "bg-blue-500/15 text-blue-300 border-blue-500/30" },
    style: { label: "Style", chip: "bg-amber-500/15 text-amber-300 border-amber-500/30" }
} as const;

export const GrammarPopover = React.memo(function GrammarPopover({
    issue,
    anchorRect,
    onApply,
    onIgnore,
    onAddToDict,
    onClose
}: GrammarPopoverProps) {
    const cardRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!issue) return;
        const onPointerDown = (e: PointerEvent) => {
            const target = e.target as HTMLElement | null;
            if (cardRef.current?.contains(target)) return;
            if (target?.closest("[data-grammar-id]")) return;
            onClose();
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.stopPropagation();
                onClose();
            }
        };
        document.addEventListener("pointerdown", onPointerDown, true);
        window.addEventListener("keydown", onKeyDown, true);
        return () => {
            document.removeEventListener("pointerdown", onPointerDown, true);
            window.removeEventListener("keydown", onKeyDown, true);
        };
    }, [issue, onClose]);

    if (!issue || !anchorRect) return null;

    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    const vpW = vv?.width ?? (typeof window !== "undefined" ? window.innerWidth : 1200);
    const vpH = vv?.height ?? (typeof window !== "undefined" ? window.innerHeight : 800);
    const cardW = Math.min(288, vpW - 16);
    const estH = 170;

    let left = anchorRect.left;
    if (left + cardW > vpW - 8) left = vpW - cardW - 8;
    if (left < 8) left = 8;

    let top = anchorRect.bottom + 8;
    if (top + estH > vpH - 12 && anchorRect.top > estH + 16) {
        top = Math.max(8, anchorRect.top - estH - 8);
    } else if (top + estH > vpH - 12) {
        top = Math.max(8, vpH - estH - 12);
    }

    const meta = CATEGORY_META[issue.category];
    const keepFocus = (e: React.PointerEvent | React.MouseEvent) => e.preventDefault();
    const canAddDict = issue.category === "spelling" && issue.problemText.trim().length > 0 && !/\s/.test(issue.problemText.trim());

    return (
        <div
            ref={cardRef}
            role="dialog"
            aria-label={`${meta.label} suggestion`}
            style={{ top: `${Math.round(top)}px`, left: `${Math.round(left)}px`, width: `${Math.round(cardW)}px` }}
            className="wd-pop no-print fixed z-[9000] rounded-xl bg-[#212326]/95 border border-[#33353a] shadow-2xl shadow-black/80 p-2.5 text-xs text-zinc-200 select-none backdrop-blur-md"
        >
            <div className="flex items-center justify-between gap-2 mb-1.5">
                <span className={`px-1.5 py-0.5 rounded border text-[10px] font-mono uppercase tracking-wider ${meta.chip}`}>
                    {issue.lintKind === "Miscellaneous" ? meta.label : issue.lintKindPretty || meta.label}
                </span>
                <button
                    type="button"
                    aria-label="Dismiss suggestion"
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={onClose}
                    className="p-0.5 text-zinc-400 hover:text-zinc-100 rounded"
                >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
            </div>

            <p className="text-[11.5px] leading-snug text-zinc-300 mb-2">{issue.message}</p>

            {issue.suggestions.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-2">
                    {issue.suggestions.slice(0, 5).map((s, idx) => {
                        const label =
                            s.kind === "remove"
                                ? "Remove"
                                : s.kind === "insertAfter"
                                  ? `+ "${s.replacementText}"`
                                  : s.replacementText || "(empty)";
                        return (
                            <button
                                key={`${idx}:${s.kind}:${s.replacementText}`}
                                type="button"
                                onPointerDown={keepFocus}
                                onMouseDown={keepFocus}
                                onClick={() => onApply(issue, s)}
                                className="px-2 py-1 rounded-lg bg-[#2f6fd6]/20 hover:bg-[#2f6fd6]/35 border border-[#4c8aec]/40 text-[#bfdbfe] text-[11.5px] font-medium transition-colors"
                            >
                                {label}
                            </button>
                        );
                    })}
                </div>
            )}

            <div className="flex items-center gap-2 pt-1.5 border-t border-[#2c2f36]">
                <button
                    type="button"
                    onPointerDown={keepFocus}
                    onMouseDown={keepFocus}
                    onClick={() => onIgnore(issue)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-zinc-400 hover:text-zinc-100 hover:bg-[#272a30] transition-colors"
                >
                    <EyeOff className="w-3 h-3" aria-hidden="true" />
                    Ignore
                </button>
                {canAddDict && (
                    <button
                        type="button"
                        onPointerDown={keepFocus}
                        onMouseDown={keepFocus}
                        onClick={() => onAddToDict(issue.problemText.trim())}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-zinc-400 hover:text-zinc-100 hover:bg-[#272a30] transition-colors"
                    >
                        <BookPlus className="w-3 h-3" aria-hidden="true" />
                        Add word
                    </button>
                )}
            </div>
        </div>
    );
});
