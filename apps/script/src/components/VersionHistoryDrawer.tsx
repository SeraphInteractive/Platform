"use client";

import React, { useId, useState } from "react";
import { History, X, Clock, Plus, RotateCcw, Eye } from "lucide-react";
import { useConfirm } from "@/components/Dialog";
import { announce } from "@/lib/a11y";

export interface VersionSnapshot {
    id: string;
    name?: string;
    timestamp: string;
    isoDate: string;
    author: string;
    avatarUrl?: string | null;
    wordCount: number;
    sceneCount: number;
    content: unknown;
    color?: string;
}

// formats edit timestamp into clean relative day-grouped label
export function formatRelativeTime(isoDateString?: string, fallbackTimestamp?: string): string {
    if (!isoDateString) return fallbackTimestamp || "Just now";
    const date = new Date(isoDateString);
    if (isNaN(date.getTime())) return fallbackTimestamp || "Just now";

    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffSec = Math.floor(diffMs / 1000);
    const diffMin = Math.floor(diffSec / 60);

    if (diffSec < 45) return "Just now";
    if (diffMin < 60) return `${diffMin}m ago`;

    const isToday = now.getDate() === date.getDate() && now.getMonth() === date.getMonth() && now.getFullYear() === date.getFullYear();

    const timeStr = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

    if (isToday) return `Today, ${timeStr}`;

    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const isYesterday =
        yesterday.getDate() === date.getDate() &&
        yesterday.getMonth() === date.getMonth() &&
        yesterday.getFullYear() === date.getFullYear();

    if (isYesterday) return `Yesterday, ${timeStr}`;

    const isThisYear = now.getFullYear() === date.getFullYear();
    const monthName = date.toLocaleDateString([], { month: "short" });
    const day = date.getDate();

    if (isThisYear) return `${monthName} ${day}, ${timeStr}`;
    return `${monthName} ${day}, ${date.getFullYear()}`;
}

interface VersionHistoryDrawerProps {
    isOpen: boolean;
    onClose: () => void;
    versions: VersionSnapshot[];
    onRestoreVersion: (snapshot: VersionSnapshot) => void;
    onCreateNamedVersion: (name: string) => void;
    onPreviewVersion?: (snapshot: VersionSnapshot | null) => void;
    activePreviewId?: string | null;
}

export function VersionHistoryDrawer({
    isOpen,
    onClose,
    versions,
    onRestoreVersion,
    onCreateNamedVersion,
    onPreviewVersion,
    activePreviewId
}: VersionHistoryDrawerProps) {
    const [filterNamedOnly, setFilterNamedOnly] = useState(false);
    const [isCreatingName, setIsCreatingName] = useState(false);
    const [newVersionName, setNewVersionName] = useState("");
    const { confirm, confirmDialog } = useConfirm();
    const baseId = useId();

    if (!isOpen) return null;

    const handleRestore = async (v: VersionSnapshot) => {
        const ok = await confirm({
            title: "Restore this version?",
            message: `Your current script text will be replaced with "${v.name || "Auto-save"}" from ${formatRelativeTime(v.isoDate, v.timestamp)}.`,
            confirmLabel: "Restore version"
        });
        if (!ok) return;
        onRestoreVersion(v);
        announce(`Restored "${v.name || "Auto-save"}"`);
    };

    const displayVersions = filterNamedOnly ? versions.filter((v) => Boolean(v.name)) : versions;

    const handleSaveNamed = (e: React.FormEvent) => {
        e.preventDefault();
        if (!newVersionName.trim()) return;
        onCreateNamedVersion(newVersionName.trim());
        announce(`Version "${newVersionName.trim()}" saved`);
        setNewVersionName("");
        setIsCreatingName(false);
    };

    return (
        <aside
            aria-labelledby={`${baseId}-title`}
            onKeyDown={(e) => {
                if (e.key === "Escape") {
                    e.stopPropagation();
                    onClose();
                }
            }}
            className="no-print fixed inset-y-0 right-0 z-40 w-full max-w-80 md:static md:z-20 md:w-80 bg-[#12141a] border-l border-[#262933] flex flex-col h-full md:h-[calc(100vh-40px)] shrink-0 select-none"
        >
            {/* Header */}
            <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-[#262933] bg-[#0e1015]">
                <div className="flex items-center gap-2">
                    <History className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                    <h2 id={`${baseId}-title`} className="font-medium text-xs text-slate-200 tracking-wider uppercase font-mono">
                        Version History
                    </h2>
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    className="flex items-center justify-center min-w-6 min-h-6 p-1 text-slate-400 hover:text-slate-200 hover:bg-[#1a1d26] rounded transition-colors"
                    title="Close version history"
                    aria-label="Close version history"
                >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
            </div>

            {/* Actions & Filter Bar */}
            <div className="p-3 border-b border-[#262933] space-y-2 bg-[#12141a]">
                <div className="flex items-center justify-between">
                    <button
                        type="button"
                        onClick={() => setIsCreatingName(!isCreatingName)}
                        aria-expanded={isCreatingName}
                        aria-controls={`${baseId}-name-form`}
                        className="flex items-center gap-1.5 px-3 py-1 bg-[#202330] hover:bg-[#282d3d] border border-[#2e3344] text-slate-200 rounded text-[11px] font-mono transition-colors"
                    >
                        <Plus className="w-3 h-3 text-slate-400" aria-hidden="true" />
                        <span>Name Version</span>
                    </button>

                    <label className="flex items-center gap-1.5 text-[10px] text-slate-400 font-mono cursor-pointer">
                        <input
                            type="checkbox"
                            checked={filterNamedOnly}
                            onChange={(e) => setFilterNamedOnly(e.target.checked)}
                            className="rounded bg-[#0e1015] border-[#262933] text-slate-400 focus:ring-0"
                        />
                        <span>Named Only</span>
                    </label>
                </div>

                {isCreatingName && (
                    <form
                        id={`${baseId}-name-form`}
                        onSubmit={handleSaveNamed}
                        className="p-2 bg-[#0e1015] border border-[#262933] rounded space-y-2 mt-2"
                    >
                        <label htmlFor={`${baseId}-name`} className="block text-[10px] text-slate-400 font-mono">
                            Version name
                        </label>
                        <input
                            id={`${baseId}-name`}
                            type="text"
                            required
                            placeholder="e.g. Table Read Draft"
                            value={newVersionName}
                            onChange={(e) => setNewVersionName(e.target.value)}
                            autoFocus
                            className="w-full bg-[#161820] border border-[#262933] rounded px-2 py-1 text-xs text-slate-200 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] focus:border-slate-500 font-mono"
                        />
                        <div className="flex justify-end gap-1.5">
                            <button
                                type="button"
                                onClick={() => setIsCreatingName(false)}
                                className="min-h-6 px-2 py-0.5 text-[10px] text-slate-400 hover:text-slate-200"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="min-h-6 px-2.5 py-0.5 bg-[#252a3a] hover:bg-[#303548] border border-[#353b50] text-slate-200 rounded text-[10px] font-mono"
                            >
                                Save
                            </button>
                        </div>
                    </form>
                )}
            </div>

            {/* Timeline List */}
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
                {displayVersions.length === 0 ? (
                    <div className="py-12 text-center text-slate-400 text-xs font-mono">
                        <Clock className="w-6 h-6 mx-auto mb-2 opacity-30 text-slate-400" aria-hidden="true" />
                        <p>No snapshots recorded yet.</p>
                    </div>
                ) : (
                    displayVersions.map((v, idx) => {
                        const isPreviewing = activePreviewId === v.id;
                        const relativeTime = formatRelativeTime(v.isoDate, v.timestamp);
                        const initialLetter = (v.author || "A")[0]?.toUpperCase() || "A";

                        // compute diff against older adjacent version in chronological history
                        const olderVersion = displayVersions[idx + 1];
                        const wordDelta = olderVersion !== undefined ? v.wordCount - olderVersion.wordCount : null;
                        const sceneDelta = olderVersion !== undefined ? v.sceneCount - olderVersion.sceneCount : null;

                        return (
                            <article
                                key={v.id}
                                aria-label={`${v.name || "Auto-save"}, ${relativeTime}`}
                                aria-current={isPreviewing ? "true" : undefined}
                                className={`p-2.5 rounded border transition-all ${
                                    isPreviewing
                                        ? "bg-[#1c202d] border-slate-500 shadow-md"
                                        : "bg-[#161820] hover:bg-[#1a1d26] border-[#262933]"
                                }`}
                            >
                                <div className="flex items-start gap-2.5">
                                    {/* Author Profile Picture / Fallback Badge */}
                                    {v.avatarUrl ? (
                                        <img
                                            src={v.avatarUrl}
                                            alt=""
                                            className="w-6 h-6 rounded-full object-cover border border-[#2e3344] shrink-0 mt-0.5"
                                        />
                                    ) : (
                                        <div
                                            aria-hidden="true"
                                            className="w-6 h-6 rounded-full bg-[#202432] border border-[#2e3344] text-slate-300 font-semibold text-[10px] flex items-center justify-center shrink-0 uppercase font-mono mt-0.5"
                                        >
                                            {initialLetter}
                                        </div>
                                    )}

                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center justify-between gap-1 mb-0.5">
                                            <span className="text-xs font-semibold text-slate-200 truncate font-mono">
                                                {v.name || "Auto-save"}
                                            </span>
                                            {v.name && (
                                                <span className="px-1.5 py-0.2 rounded bg-[#202432] border border-[#2c3244] text-[9px] font-mono text-slate-300 shrink-0">
                                                    Milestone
                                                </span>
                                            )}
                                        </div>

                                        <div className="text-[10px] text-slate-400 font-mono flex items-center justify-between gap-1">
                                            <span className="text-slate-300 font-medium truncate">{v.author}</span>
                                            <span title={v.isoDate ? new Date(v.isoDate).toLocaleString() : v.timestamp}>
                                                {relativeTime}
                                            </span>
                                        </div>

                                        <div className="text-[10px] text-slate-400 font-mono mt-1.5 flex items-center flex-wrap gap-x-2 gap-y-0.5">
                                            <span>{v.wordCount} words</span>
                                            {wordDelta !== null && wordDelta !== 0 && (
                                                <span className={wordDelta > 0 ? "text-emerald-400" : "text-rose-400"}>
                                                    {wordDelta > 0 ? `+${wordDelta}` : wordDelta}
                                                </span>
                                            )}
                                            <span>-</span>
                                            <span>{v.sceneCount} scenes</span>
                                            {sceneDelta !== null && sceneDelta !== 0 && (
                                                <span className={sceneDelta > 0 ? "text-emerald-400" : "text-rose-400"}>
                                                    ({sceneDelta > 0 ? `+${sceneDelta}` : sceneDelta})
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                {/* Restore / Preview Actions */}
                                <div className="mt-2 pt-2 border-t border-[#20242f] flex items-center justify-between">
                                    {onPreviewVersion && (
                                        <button
                                            type="button"
                                            onClick={() => onPreviewVersion(isPreviewing ? null : v)}
                                            className="flex items-center gap-1 min-h-6 text-[10px] font-mono text-slate-400 hover:text-slate-200"
                                        >
                                            <Eye className="w-3 h-3 text-slate-400" aria-hidden="true" />
                                            <span>{isPreviewing ? "Exit Preview" : "Preview"}</span>
                                        </button>
                                    )}

                                    <button
                                        type="button"
                                        onClick={() => void handleRestore(v)}
                                        className="flex items-center gap-1 min-h-6 px-2 py-0.5 bg-[#202432] hover:bg-[#2c3246] text-slate-300 hover:text-white rounded border border-[#2b3042] text-[10px] font-mono ml-auto transition-colors"
                                        title="Restore this version to editor"
                                    >
                                        <RotateCcw className="w-3 h-3 text-slate-400" aria-hidden="true" />
                                        <span>Restore</span>
                                    </button>
                                </div>
                            </article>
                        );
                    })
                )}
            </div>
            {confirmDialog}
        </aside>
    );
}
