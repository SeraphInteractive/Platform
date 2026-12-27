"use client";

import React, { useMemo, useState } from "react";
import { BookPlus, CheckCheck, EyeOff, RotateCcw, Sparkles, Trash2, X } from "lucide-react";
import type { GrammarCategory, GrammarIssue, GrammarSuggestion } from "@/lib/grammar";

interface GrammarDrawerProps {
    isOpen: boolean;
    onClose: () => void;
    issues: GrammarIssue[];
    isLoading: boolean;
    error: string | null;
    customWords: string[];
    whitelistCount: number;
    hasIgnored: boolean;
    onJumpToIssue: (issue: GrammarIssue) => void;
    onApply: (issue: GrammarIssue, suggestion: GrammarSuggestion) => void;
    onFixAll: (issues: GrammarIssue[]) => void;
    onIgnore: (issue: GrammarIssue) => void;
    onAddWord: (word: string) => void;
    onRemoveWord: (word: string) => void;
    onResetIgnored: () => void;
}

type FilterTab = "all" | GrammarCategory;

const BADGE_CLASS: Record<GrammarCategory, string> = {
    spelling: "bg-rose-500/15 text-rose-300 border-rose-500/30",
    grammar: "bg-blue-500/15 text-blue-300 border-blue-500/30",
    style: "bg-amber-500/15 text-amber-300 border-amber-500/30"
};

export const GrammarDrawer = React.memo(function GrammarDrawer({
    isOpen,
    onClose,
    issues,
    isLoading,
    error,
    customWords,
    whitelistCount,
    hasIgnored,
    onJumpToIssue,
    onApply,
    onFixAll,
    onIgnore,
    onAddWord,
    onRemoveWord,
    onResetIgnored
}: GrammarDrawerProps) {
    const [tab, setTab] = useState<FilterTab>("all");
    const [newWord, setNewWord] = useState("");
    const [showDict, setShowDict] = useState(false);

    const counts = useMemo(() => {
        let spelling = 0;
        let grammar = 0;
        let style = 0;
        for (const item of issues) {
            if (item.category === "spelling") spelling += 1;
            else if (item.category === "grammar") grammar += 1;
            else style += 1;
        }
        return { all: issues.length, spelling, grammar, style };
    }, [issues]);

    const filtered = useMemo(() => {
        if (tab === "all") return issues;
        return issues.filter((i) => i.category === tab);
    }, [issues, tab]);

    const fixableCount = useMemo(() => filtered.filter((i) => i.suggestions.length > 0).length, [filtered]);

    if (!isOpen) return null;

    const handleAddCustom = (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = newWord.trim();
        if (!trimmed) return;
        onAddWord(trimmed);
        setNewWord("");
    };

    return (
        <aside
            aria-label="Grammar and spelling issues"
            className="wd-drawer-right no-print fixed md:static right-0 top-0 bottom-0 w-full max-w-80 lg:w-88 shrink-0 bg-[#16171a] border-l border-[#33353a] flex flex-col min-h-0 h-full z-50 md:z-20 shadow-2xl md:shadow-none"
        >
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-[#33353a] shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                    <Sparkles className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" aria-hidden="true" />
                    <span className="text-xs font-medium text-zinc-200 truncate">Grammar Check</span>
                    <span className="text-[10px] font-mono text-zinc-400">{isLoading ? "loading..." : `${issues.length}`}</span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                    {fixableCount > 0 && (
                        <button
                            type="button"
                            onClick={() => onFixAll(filtered)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#2f6fd6]/20 hover:bg-[#2f6fd6]/35 border border-[#4c8aec]/40 text-[#bfdbfe] text-[10.5px] font-medium transition-colors"
                        >
                            <CheckCheck className="w-3 h-3" aria-hidden="true" />
                            Fix all ({fixableCount})
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close grammar drawer"
                        className="p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-[#25262a] rounded-lg transition-colors"
                    >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                </div>
            </div>

            <div className="flex items-center gap-1 px-2 py-2 border-b border-[#2a2c31] shrink-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {(["all", "spelling", "grammar", "style"] as FilterTab[]).map((t) => (
                    <button
                        key={t}
                        type="button"
                        onClick={() => setTab(t)}
                        className={`px-1.5 py-1 rounded-md text-[10px] font-mono capitalize whitespace-nowrap shrink-0 transition-colors ${
                            tab === t ? "bg-[#27292e] text-white" : "text-zinc-400 hover:text-zinc-200"
                        }`}
                    >
                        {t} ({counts[t]})
                    </button>
                ))}
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
                {error && (
                    <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-200">{error}</div>
                )}

                {!error && isLoading && issues.length === 0 && (
                    <p className="text-[11px] text-zinc-400 px-1 py-4 text-center font-mono">Starting offline Harper engine...</p>
                )}

                {!error && !isLoading && filtered.length === 0 && (
                    <p className="text-[11px] text-zinc-400 px-1 py-6 text-center">
                        No {tab === "all" ? "" : `${tab} `}issues found in action, dialogue, or parentheticals.
                    </p>
                )}

                {filtered.map((issue) => (
                    <div
                        key={issue.id}
                        className="rounded-lg bg-[#1d1f24] border border-[#2d3037] p-2.5 space-y-1.5 hover:border-[#414552] transition-colors"
                    >
                        <button type="button" onClick={() => onJumpToIssue(issue)} className="w-full text-left space-y-1">
                            <div className="flex items-center justify-between gap-2">
                                <span
                                    className={`px-1.5 py-0.5 rounded border text-[9.5px] font-mono uppercase ${BADGE_CLASS[issue.category]}`}
                                >
                                    {issue.lintKind === "Miscellaneous" ? issue.category : issue.lintKindPretty || issue.category}
                                </span>
                                <span className="text-[10px] font-mono text-zinc-500">{issue.nodeType}</span>
                            </div>
                            <div className="text-xs font-mono text-zinc-100 break-words">"{issue.problemText}"</div>
                            <div className="text-[11px] text-zinc-400 leading-snug">{issue.message}</div>
                            <div className="text-[10.5px] font-mono text-zinc-500 truncate">{issue.snippet}</div>
                        </button>

                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                            {issue.suggestions.slice(0, 3).map((s, idx) => (
                                <button
                                    key={`${idx}:${s.kind}:${s.replacementText}`}
                                    type="button"
                                    onClick={() => onApply(issue, s)}
                                    className="px-2 py-0.5 rounded bg-[#2f6fd6]/20 hover:bg-[#2f6fd6]/35 border border-[#4c8aec]/40 text-[#bfdbfe] text-[11px] transition-colors"
                                >
                                    {s.kind === "remove"
                                        ? "Remove"
                                        : s.kind === "insertAfter"
                                          ? `+ "${s.replacementText}"`
                                          : s.replacementText || "(empty)"}
                                </button>
                            ))}
                            <button
                                type="button"
                                onClick={() => onIgnore(issue)}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] text-zinc-400 hover:text-zinc-100 hover:bg-[#2a2d34]"
                            >
                                <EyeOff className="w-3 h-3" aria-hidden="true" />
                                Ignore
                            </button>
                            {issue.category === "spelling" && !/\s/.test(issue.problemText.trim()) && (
                                <button
                                    type="button"
                                    onClick={() => onAddWord(issue.problemText.trim())}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] text-zinc-400 hover:text-zinc-100 hover:bg-[#2a2d34]"
                                >
                                    <BookPlus className="w-3 h-3" aria-hidden="true" />
                                    Save
                                </button>
                            )}
                        </div>
                    </div>
                ))}
            </div>

            <div className="border-t border-[#2a2c31] p-2.5 space-y-2 shrink-0">
                <div className="flex items-center justify-between gap-2 text-[10.5px] text-zinc-400">
                    <button
                        type="button"
                        onClick={() => setShowDict((v) => !v)}
                        className="hover:text-zinc-200 underline underline-offset-2"
                    >
                        Dictionary ({customWords.length} custom, {whitelistCount} script)
                    </button>
                    {hasIgnored && (
                        <button type="button" onClick={onResetIgnored} className="inline-flex items-center gap-1 hover:text-zinc-200">
                            <RotateCcw className="w-3 h-3" aria-hidden="true" />
                            Reset ignored
                        </button>
                    )}
                </div>

                {showDict && (
                    <div className="space-y-2">
                        <form onSubmit={handleAddCustom} className="flex gap-1.5">
                            <input
                                type="text"
                                value={newWord}
                                onChange={(e) => setNewWord(e.target.value)}
                                placeholder="Add word (e.g. BeaconCorp)"
                                className="flex-1 min-w-0 px-2 py-1 rounded bg-[#212328] border border-[#33353a] text-[11px] text-zinc-100 focus:outline-none focus:border-[#4c8aec]"
                            />
                            <button
                                type="submit"
                                className="px-2 py-1 rounded bg-[#27292e] hover:bg-[#32353c] text-[11px] text-zinc-200 shrink-0"
                            >
                                Add
                            </button>
                        </form>
                        {customWords.length > 0 && (
                            <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                                {customWords.map((word) => (
                                    <span
                                        key={word}
                                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#25282e] border border-[#33363f] text-[10.5px] font-mono text-zinc-300"
                                    >
                                        {word}
                                        <button
                                            type="button"
                                            aria-label={`Remove ${word}`}
                                            onClick={() => onRemoveWord(word)}
                                            className="text-zinc-500 hover:text-rose-300"
                                        >
                                            <Trash2 className="w-2.5 h-2.5" aria-hidden="true" />
                                        </button>
                                    </span>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>
        </aside>
    );
});
