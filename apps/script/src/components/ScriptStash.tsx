"use client";

import React, { useId, useState } from "react";
import { Archive, Pin, PinOff, Plus, Trash2, CornerDownLeft, Copy, Check, Search, X } from "lucide-react";
import { useConfirm } from "@/components/Dialog";
import { announce } from "@/lib/a11y";

export interface StashItem {
    id: string;
    title: string;
    text: string;
    type: "dialogue" | "action" | "sceneHeading" | "character" | "note";
    createdAt: string;
    characterName?: string;
}

interface ScriptStashProps {
    items: StashItem[];
    isOpen: boolean;
    onClose: () => void;
    isPinned: boolean;
    onTogglePin: () => void;
    onRestore: (item: StashItem) => void;
    onDelete: (id: string) => void;
    onAddManualNote: (title: string, text: string) => void;
}

export function ScriptStash({ items, isOpen, onClose, isPinned, onTogglePin, onRestore, onDelete, onAddManualNote }: ScriptStashProps) {
    const [filterQuery, setFilterQuery] = useState("");
    const [isAddingNote, setIsAddingNote] = useState(false);
    const [newTitle, setNewTitle] = useState("");
    const [newText, setNewText] = useState("");
    const [copiedId, setCopiedId] = useState<string | null>(null);
    const { confirm, confirmDialog } = useConfirm();
    const baseId = useId();

    if (!isOpen && !isPinned) {
        return null;
    }

    const filteredItems = items.filter((item) => {
        if (!filterQuery.trim()) return true;
        const q = filterQuery.toLowerCase();
        return item.title.toLowerCase().includes(q) || item.text.toLowerCase().includes(q) || item.characterName?.toLowerCase().includes(q);
    });

    const handleCopy = (id: string, text: string) => {
        if (typeof navigator !== "undefined" && navigator.clipboard) {
            void navigator.clipboard.writeText(text);
            setCopiedId(id);
            announce("Stash text copied to clipboard");
            setTimeout(() => setCopiedId(null), 1500);
        }
    };

    const handleCreateNote = (e: React.FormEvent) => {
        e.preventDefault();
        if (!newText.trim()) return;
        onAddManualNote(newTitle.trim() || "Scratchpad Note", newText.trim());
        setNewTitle("");
        setNewText("");
        setIsAddingNote(false);
        announce("Note saved to the Stash");
    };

    const handleDelete = async (item: StashItem) => {
        const ok = await confirm({
            title: "Delete from the Stash?",
            message: `"${item.title}" will be deleted permanently.`,
            confirmLabel: "Delete",
            destructive: true
        });
        if (!ok) return;
        onDelete(item.id);
        announce(`"${item.title}" deleted from the Stash`);
    };

    return (
        <aside
            aria-labelledby={`${baseId}-title`}
            onKeyDown={(e) => {
                if (e.key === "Escape" && !isPinned) {
                    e.stopPropagation();
                    onClose();
                }
            }}
            className="no-print fixed inset-y-0 right-0 z-40 w-full max-w-80 md:static md:z-20 md:w-80 bg-[#12141a] border-l border-[#262933] flex flex-col h-full md:h-[calc(100vh-46px)] shrink-0 select-none"
        >
            {/* Header */}
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-[#262933] bg-[#0e1015]">
                <div className="flex items-center gap-2">
                    <Archive className="w-4 h-4 text-blue-400" aria-hidden="true" />
                    <h2 id={`${baseId}-title`} className="font-semibold text-xs text-slate-100 tracking-wide uppercase">
                        The Stash
                    </h2>
                    <span className="px-1.5 py-0.5 rounded-full bg-[#1e222d] text-[10px] font-mono text-slate-400">
                        {items.length}
                        <span className="sr-only"> items</span>
                    </span>
                </div>

                <div className="flex items-center gap-1">
                    <button
                        type="button"
                        onClick={onTogglePin}
                        aria-pressed={isPinned}
                        aria-label="Pin Stash sidebar"
                        className={`flex items-center justify-center min-w-6 min-h-6 p-1 rounded transition-colors ${
                            isPinned ? "bg-blue-600/20 text-blue-400" : "text-slate-400 hover:text-slate-200 hover:bg-[#1a1d26]"
                        }`}
                        title={isPinned ? "Unpin Stash sidebar" : "Pin Stash sidebar"}
                    >
                        {isPinned ? (
                            <Pin className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                            <PinOff className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                    </button>
                    {!isPinned && (
                        <button
                            type="button"
                            onClick={onClose}
                            className="flex items-center justify-center min-w-6 min-h-6 p-1 text-slate-400 hover:text-slate-200 hover:bg-[#1a1d26] rounded transition-colors"
                            title="Close Stash"
                            aria-label="Close Stash"
                        >
                            <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                    )}
                </div>
            </div>

            {/* Action bar & Search */}
            <div className="p-2.5 border-b border-[#262933] space-y-2 bg-[#12141a]">
                <div className="flex items-center gap-1.5">
                    <div className="relative flex-1">
                        <Search className="w-3 h-3 text-slate-400 absolute left-2 top-2" aria-hidden="true" />
                        <input
                            type="search"
                            aria-label="Search stashed cuts"
                            placeholder="Search stashed cuts..."
                            value={filterQuery}
                            onChange={(e) => setFilterQuery(e.target.value)}
                            className="w-full bg-[#0e1015] border border-[#262933] rounded px-2 py-1 pl-6 text-[11px] text-slate-200 placeholder-slate-400 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] focus:border-blue-500 font-mono"
                        />
                    </div>
                    <button
                        type="button"
                        onClick={() => setIsAddingNote(!isAddingNote)}
                        aria-expanded={isAddingNote}
                        aria-controls={`${baseId}-note-form`}
                        aria-label="Add scratch note"
                        className="flex items-center justify-center min-w-6 min-h-6 p-1.5 bg-[#1e222d] hover:bg-[#282d3d] border border-[#262933] rounded text-slate-300 hover:text-white transition-colors"
                        title="Add scratch note"
                    >
                        <Plus className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                    </button>
                </div>

                {/* Manual note creator */}
                {isAddingNote && (
                    <form
                        id={`${baseId}-note-form`}
                        aria-label="New scratch note"
                        onSubmit={handleCreateNote}
                        className="p-2 bg-[#0e1015] border border-[#262933] rounded space-y-2"
                    >
                        <label htmlFor={`${baseId}-note-title`} className="sr-only">
                            Note title
                        </label>
                        <input
                            id={`${baseId}-note-title`}
                            type="text"
                            autoFocus
                            placeholder="Note title (e.g. Alt Ending, Dialogue Idea)"
                            value={newTitle}
                            onChange={(e) => setNewTitle(e.target.value)}
                            className="w-full bg-[#161820] border border-[#262933] rounded px-2 py-1 text-xs text-slate-200 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] focus:border-blue-500"
                        />
                        <label htmlFor={`${baseId}-note-text`} className="sr-only">
                            Note text (required)
                        </label>
                        <textarea
                            id={`${baseId}-note-text`}
                            required
                            placeholder="Write cut prose or alternate dialogue..."
                            value={newText}
                            onChange={(e) => setNewText(e.target.value)}
                            rows={3}
                            className="w-full bg-[#161820] border border-[#262933] rounded px-2 py-1 text-xs text-slate-200 font-mono focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] focus:border-blue-500 resize-none"
                        />
                        <div className="flex items-center justify-end gap-1.5">
                            <button
                                type="button"
                                onClick={() => setIsAddingNote(false)}
                                className="px-2 py-1 text-[11px] text-slate-400 hover:text-slate-200"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="px-2.5 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded text-[11px] font-medium"
                            >
                                Save to Stash
                            </button>
                        </div>
                    </form>
                )}
            </div>

            {/* Stash Items List */}
            <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
                {filteredItems.length === 0 ? (
                    <div className="py-12 text-center text-slate-400 text-xs px-4">
                        <Archive className="w-8 h-8 mx-auto mb-2 opacity-30 text-slate-400" aria-hidden="true" />
                        <p className="font-semibold text-slate-400">Your Stash is empty</p>
                        <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                            Cut dialogue or scenes without losing them permanently. Highlight any text and press{" "}
                            <kbd className="px-1 py-0.5 bg-[#1e222d] border border-[#262933] rounded text-[10px] font-mono text-slate-300">
                                Alt+Backspace
                            </kbd>{" "}
                            to stash it here.
                        </p>
                    </div>
                ) : (
                    filteredItems.map((item) => (
                        <article
                            key={item.id}
                            aria-label={item.title}
                            className="group p-2.5 bg-[#161820] hover:bg-[#1a1d26] border border-[#262933] hover:border-[#383d4e] rounded transition-all shadow-xs"
                        >
                            <div className="flex items-center justify-between gap-1 mb-1.5">
                                <div className="flex items-center gap-1.5 min-w-0">
                                    <span
                                        className={`px-1.5 py-0.5 rounded text-[9px] font-mono uppercase tracking-wider ${
                                            item.type === "dialogue"
                                                ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                                                : item.type === "character"
                                                  ? "bg-amber-500/10 text-amber-400 border border-amber-500/20"
                                                  : item.type === "sceneHeading"
                                                    ? "bg-cyan-500/10 text-cyan-400 border border-cyan-500/20"
                                                    : "bg-slate-500/10 text-slate-400 border border-slate-500/20"
                                        }`}
                                    >
                                        {item.characterName ? item.characterName : item.type}
                                    </span>
                                    <span className="text-[11px] font-medium text-slate-200 truncate">{item.title}</span>
                                </div>

                                <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 transition-opacity">
                                    <button
                                        type="button"
                                        onClick={() => handleCopy(item.id, item.text)}
                                        className="flex items-center justify-center min-w-6 min-h-6 p-1 hover:bg-[#282d3d] rounded text-slate-400 hover:text-slate-200"
                                        title="Copy text"
                                        aria-label={`Copy text of ${item.title}`}
                                    >
                                        {copiedId === item.id ? (
                                            <Check className="w-3 h-3 text-emerald-400" aria-hidden="true" />
                                        ) : (
                                            <Copy className="w-3 h-3" aria-hidden="true" />
                                        )}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => void handleDelete(item)}
                                        className="flex items-center justify-center min-w-6 min-h-6 p-1 hover:bg-red-500/10 rounded text-slate-400 hover:text-red-400"
                                        title="Delete permanently"
                                        aria-label={`Delete ${item.title} permanently`}
                                    >
                                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                                    </button>
                                </div>
                            </div>

                            {/* Text Snippet */}
                            <div className="font-mono text-[11px] text-slate-300 leading-relaxed bg-[#0e1015]/60 p-2 rounded border border-[#20242f] max-h-28 overflow-hidden relative">
                                {item.text}
                                <div className="absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t from-[#0e1015]/90 to-transparent pointer-events-none" />
                            </div>

                            {/* Restore action bar */}
                            <div className="mt-2 pt-2 border-t border-[#20242f] flex items-center justify-between text-[10px] text-slate-400">
                                <span>{item.createdAt}</span>
                                <button
                                    type="button"
                                    onClick={() => onRestore(item)}
                                    aria-label={`Insert ${item.title} at cursor`}
                                    className="flex items-center gap-1 min-h-6 px-2 py-0.5 bg-[#1e222d] hover:bg-blue-600 text-slate-300 hover:text-white rounded border border-[#282d3d] hover:border-blue-500 transition-colors font-medium"
                                    title="Insert back into script at cursor position"
                                >
                                    <CornerDownLeft className="w-3 h-3" aria-hidden="true" />
                                    <span>Insert at Cursor</span>
                                </button>
                            </div>
                        </article>
                    ))
                )}
            </div>
            {confirmDialog}
        </aside>
    );
}
