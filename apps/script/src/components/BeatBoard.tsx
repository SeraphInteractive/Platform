"use client";

import React, { useState, useEffect } from "react";
import { Plus, Trash2, CornerDownLeft, Layers, Bookmark, ArrowLeft, ArrowRight, Check, Film } from "lucide-react";
import { useConfirm } from "@/components/Dialog";
import { announce } from "@/lib/a11y";
import { scheduleBeatBoardSync } from "@/lib/ScriptApiClient";

export interface BeatCard {
    id: string;
    title: string;
    synopsis: string;
    sceneHeading?: string;
}

export interface BeatColumn {
    id: string;
    title: string;
    cards: BeatCard[];
}

interface BeatBoardProps {
    scriptId?: string;
    onInsertBeatToScript?: (title: string, synopsis: string) => void;
    sceneHeadings?: string[];
    readOnly?: boolean;
}

export const BEAT_BOARD_UPDATED_EVENT = "stairway:beatboard-updated";

export function beatBoardStorageKey(scriptId?: string): string {
    return `stairway_beatboard_${scriptId || "default"}`;
}

export function loadBeatBoard(scriptId?: string): BeatColumn[] {
    if (typeof window === "undefined") return [];
    try {
        const saved = window.localStorage.getItem(beatBoardStorageKey(scriptId));
        if (saved) {
            const parsed = JSON.parse(saved);
            return Array.isArray(parsed) ? parsed : [];
        }
    } catch {}
    return [];
}

export function saveBeatBoard(scriptId: string | undefined, columns: BeatColumn[]): void {
    if (typeof window === "undefined") return;
    try {
        window.localStorage.setItem(beatBoardStorageKey(scriptId), JSON.stringify(columns));
    } catch {}
}

export function notifyBeatBoardUpdated(scriptId?: string): void {
    if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
    window.dispatchEvent(new CustomEvent(BEAT_BOARD_UPDATED_EVENT, { detail: { scriptId } }));
}

export function applyRemoteBeatBoard(scriptId: string | undefined, columns: BeatColumn[]): boolean {
    if (typeof window === "undefined") return false;
    const current = loadBeatBoard(scriptId);
    if (JSON.stringify(current) === JSON.stringify(columns)) {
        return false;
    }
    saveBeatBoard(scriptId, columns);
    notifyBeatBoardUpdated(scriptId);
    return true;
}

export function BeatBoard({ scriptId, onInsertBeatToScript, sceneHeadings = [], readOnly = false }: BeatBoardProps) {
    const [columns, setColumns] = useState<BeatColumn[]>([]);
    const { confirm, confirmDialog } = useConfirm();

    // load saved columns and refresh whenever remote SSE/poll updates arrive
    useEffect(() => {
        setColumns(loadBeatBoard(scriptId));
        const onUpdated = (event: Event) => {
            const detail = (event as CustomEvent<{ scriptId?: string }>).detail;
            if (detail?.scriptId === scriptId) {
                setColumns(loadBeatBoard(scriptId));
            }
        };
        window.addEventListener(BEAT_BOARD_UPDATED_EVENT, onUpdated);
        return () => window.removeEventListener(BEAT_BOARD_UPDATED_EVENT, onUpdated);
    }, [scriptId]);

    // persist locally immediately and debounce remote sync
    const updateColumnsAndPersist = (newCols: BeatColumn[] | ((prev: BeatColumn[]) => BeatColumn[])) => {
        if (readOnly) return;
        setColumns((prev) => {
            const resolved = typeof newCols === "function" ? newCols(prev) : newCols;
            saveBeatBoard(scriptId, resolved);
            scheduleBeatBoardSync(scriptId, resolved);
            return resolved;
        });
    };

    const [editingCardId, setEditingCardId] = useState<string | null>(null);
    const [cardDraft, setCardDraft] = useState<{ title: string; synopsis: string; sceneHeading: string }>({
        title: "",
        synopsis: "",
        sceneHeading: ""
    });
    const [editingColumnId, setEditingColumnId] = useState<string | null>(null);
    const [columnTitleDraft, setColumnTitleDraft] = useState("");

    const startEditCard = (card: BeatCard) => {
        if (readOnly) return;
        setEditingCardId(card.id);
        setCardDraft({
            title: card.title,
            synopsis: card.synopsis,
            sceneHeading: card.sceneHeading || ""
        });
    };

    const saveEditCard = (columnId: string, cardId: string) => {
        updateColumnsAndPersist((prev) =>
            prev.map((col) =>
                col.id === columnId
                    ? {
                          ...col,
                          cards: col.cards.map((c) =>
                              c.id === cardId
                                  ? {
                                        ...c,
                                        title: cardDraft.title.trim(),
                                        synopsis: cardDraft.synopsis.trim(),
                                        sceneHeading: cardDraft.sceneHeading.trim() || undefined
                                    }
                                  : c
                          )
                      }
                    : col
            )
        );
        setEditingCardId(null);
    };

    const addCard = (columnId: string) => {
        const newCard: BeatCard = {
            id: `beat-${Date.now()}`,
            title: "",
            synopsis: ""
        };

        updateColumnsAndPersist((prev) => prev.map((col) => (col.id === columnId ? { ...col, cards: [...col.cards, newCard] } : col)));
        startEditCard(newCard);
    };

    const deleteCard = async (columnId: string, card: BeatCard) => {
        if (readOnly) return;
        const label = card.title || "Untitled Beat";
        const ok = await confirm({
            title: "Delete beat?",
            message: `"${label}" will be removed from the plot board and outline.`,
            confirmLabel: "Delete beat",
            destructive: true
        });
        if (!ok) return;
        const cardId = card.id;
        announce(`Beat "${label}" deleted`);
        updateColumnsAndPersist((prev) =>
            prev.map((col) =>
                col.id === columnId
                    ? {
                          ...col,
                          cards: col.cards.filter((c) => c.id !== cardId)
                      }
                    : col
            )
        );
        if (editingCardId === cardId) {
            setEditingCardId(null);
        }
    };

    const moveCard = (sourceColIndex: number, targetColIndex: number, cardId: string) => {
        if (targetColIndex < 0 || targetColIndex >= columns.length) return;

        updateColumnsAndPersist((prev) => {
            const sourceCol = prev[sourceColIndex];
            const targetCol = prev[targetColIndex];
            if (!sourceCol || !targetCol) return prev;
            const card = sourceCol.cards.find((c) => c.id === cardId);
            if (!card) return prev;

            return prev.map((col, idx) => {
                if (idx === sourceColIndex) {
                    return { ...col, cards: col.cards.filter((c) => c.id !== cardId) };
                }
                if (idx === targetColIndex) {
                    return { ...col, cards: [...col.cards, card] };
                }
                return col;
            });
        });
        const card = columns[sourceColIndex]?.cards.find((c) => c.id === cardId);
        const target = columns[targetColIndex];
        if (card && target) announce(`Moved "${card.title || "Untitled Beat"}" to ${target.title}`);
    };

    const addColumn = () => {
        const actNumber = columns.length + 1;
        const newCol: BeatColumn = {
            id: `act-${Date.now()}`,
            title: `Act ${actNumber}`,
            cards: []
        };
        updateColumnsAndPersist((prev) => [...prev, newCol]);
    };

    const startEditColumn = (col: BeatColumn) => {
        if (readOnly) return;
        setEditingColumnId(col.id);
        setColumnTitleDraft(col.title);
    };

    const saveEditColumn = (colId: string) => {
        if (columnTitleDraft.trim()) {
            updateColumnsAndPersist((prev) => prev.map((col) => (col.id === colId ? { ...col, title: columnTitleDraft.trim() } : col)));
        }
        setEditingColumnId(null);
    };

    // allow deleting any column including initial column
    const deleteColumn = async (column: BeatColumn) => {
        if (readOnly) return;
        const ok = await confirm({
            title: "Delete column?",
            message:
                column.cards.length > 0
                    ? `"${column.title}" and its ${column.cards.length} ${column.cards.length === 1 ? "beat" : "beats"} will be deleted.`
                    : `"${column.title}" will be deleted.`,
            confirmLabel: "Delete column",
            destructive: true
        });
        if (!ok) return;
        updateColumnsAndPersist((prev) => prev.filter((col) => col.id !== column.id));
        announce(`Column "${column.title}" deleted`);
    };

    const syncScenesAsCards = () => {
        if (sceneHeadings.length === 0) return;
        const syncedCards: BeatCard[] = sceneHeadings.map((slug, idx) => ({
            id: `scene-beat-${idx}-${Date.now()}`,
            title: slug,
            synopsis: "",
            sceneHeading: slug
        }));

        updateColumnsAndPersist((prev) => [
            {
                id: "synced-scenes",
                title: "Script Scenes",
                cards: syncedCards
            },
            ...prev.filter((c) => c.id !== "synced-scenes")
        ]);
    };

    const totalBeats = columns.reduce((acc, col) => acc + col.cards.length, 0);

    return (
        <div className="flex flex-col flex-1 h-full min-h-0 bg-[#0d0f14] text-slate-200 select-none">
            {/* Sleek Minimalist Top Header */}
            <div className="shrink-0 flex flex-wrap gap-2 items-center justify-between px-3 sm:px-6 py-2.5 border-b border-[#222533] bg-[#12141c]">
                <div className="flex items-center gap-3">
                    <Layers className="w-4 h-4 text-slate-400" aria-hidden="true" />
                    <h2 className="text-xs font-semibold tracking-wider text-slate-100 uppercase">Plot Board</h2>
                    <span className="text-[11px] text-slate-400 font-mono">
                        {totalBeats} beats across {columns.length} columns
                    </span>
                </div>
                <div className="flex items-center gap-2">
                    {!readOnly && sceneHeadings.length > 0 && (
                        <button
                            type="button"
                            onClick={syncScenesAsCards}
                            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-300 bg-[#161822] hover:bg-[#1e2230] border border-[#262a3a] hover:border-slate-500 rounded transition-colors"
                        >
                            <Bookmark className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                            Sync from Script ({sceneHeadings.length})
                        </button>
                    )}
                </div>
            </div>

            {/* Columns Container */}
            <div className="flex-1 min-h-0 p-3 sm:p-6 overflow-auto">
                {columns.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-full min-h-48 text-center text-xs font-mono text-slate-400 space-y-3">
                        <p>No acts or beats yet.</p>
                        {!readOnly && (
                            <button
                                type="button"
                                onClick={addColumn}
                                className="flex items-center gap-1.5 px-3 py-1.5 bg-[#2f6fd6] hover:bg-[#2a68d0] text-white rounded text-xs font-medium transition-colors"
                            >
                                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Create First Act</span>
                            </button>
                        )}
                    </div>
                ) : (
                    <div className="flex gap-5 min-w-max h-full min-h-0 items-start">
                        {columns.map((column, colIndex) => (
                            <section
                                key={column.id}
                                aria-labelledby={`beat-col-${column.id}`}
                                className="flex flex-col w-[min(21rem,calc(100vw-2rem))] max-h-full min-h-0 bg-[#13151e] border border-[#222533] rounded-lg shadow-xl"
                            >
                                {/* Column Header */}
                                <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-[#222533] bg-[#171a25] rounded-t-lg">
                                    {editingColumnId === column.id && !readOnly ? (
                                        <div className="flex items-center gap-1 flex-1 mr-2">
                                            <span id={`beat-col-${column.id}`} className="sr-only">
                                                {column.title}
                                            </span>
                                            <input
                                                type="text"
                                                aria-label="Column title"
                                                maxLength={200}
                                                value={columnTitleDraft}
                                                onChange={(e) => setColumnTitleDraft(e.target.value)}
                                                onKeyDown={(e) => {
                                                    if (e.key === "Enter") saveEditColumn(column.id);
                                                    if (e.key === "Escape") setEditingColumnId(null);
                                                }}
                                                autoFocus
                                                className="w-full px-2 py-0.5 text-xs bg-[#0e1017] border border-[#2a2e3f] rounded text-slate-100 font-semibold focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec]"
                                            />
                                            <button
                                                type="button"
                                                aria-label="Save column title"
                                                onClick={() => saveEditColumn(column.id)}
                                                className="flex items-center justify-center min-w-6 min-h-6 p-1 text-slate-300 hover:text-white"
                                            >
                                                <Check className="w-3 h-3" aria-hidden="true" />
                                            </button>
                                        </div>
                                    ) : (
                                        <div className="flex items-center gap-2 flex-1 min-w-0">
                                            <h3 id={`beat-col-${column.id}`} className="min-w-0">
                                                {readOnly ? (
                                                    <span className="block max-w-full text-left text-xs font-semibold text-slate-200 uppercase tracking-wider truncate">
                                                        {column.title}
                                                    </span>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        onClick={() => startEditColumn(column)}
                                                        className="block max-w-full text-left text-xs font-semibold text-slate-200 uppercase tracking-wider cursor-pointer hover:text-white truncate rounded"
                                                        title="Click to rename"
                                                        aria-label={`${column.title}, rename column`}
                                                    >
                                                        {column.title}
                                                    </button>
                                                )}
                                            </h3>
                                            <span className="text-[11px] font-mono text-slate-400 px-1.5 py-0.2 rounded bg-[#0e1017] border border-[#222533] shrink-0">
                                                {column.cards.length}
                                                <span className="sr-only"> beats</span>
                                            </span>
                                        </div>
                                    )}

                                    {!readOnly && (
                                        <div className="flex items-center gap-1">
                                            <button
                                                type="button"
                                                onClick={() => addCard(column.id)}
                                                className="flex items-center justify-center min-w-6 min-h-6 p-1 text-slate-400 hover:text-slate-200 rounded hover:bg-[#1f2230] transition-colors"
                                                title="Add beat card"
                                                aria-label={`Add beat card to ${column.title}`}
                                            >
                                                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => void deleteColumn(column)}
                                                className="flex items-center justify-center min-w-6 min-h-6 p-1 text-slate-400 hover:text-red-400 rounded hover:bg-[#1f2230] transition-colors"
                                                title="Delete column"
                                                aria-label={`Delete column ${column.title}`}
                                            >
                                                <Trash2 className="w-3 h-3" aria-hidden="true" />
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {/* Cards List */}
                                <div className="flex-1 min-h-0 p-3 overflow-y-auto space-y-3">
                                    {column.cards.map((card) => {
                                        const isEditing = editingCardId === card.id;
                                        const displayTitle = card.title || "Untitled Beat";

                                        return (
                                            <article
                                                key={card.id}
                                                aria-label={displayTitle}
                                                className="group p-4 bg-[#181a26] hover:bg-[#1d2030] border border-[#262938] hover:border-[#383d52] rounded-lg transition-all shadow-sm relative flex flex-col"
                                            >
                                                {isEditing && !readOnly ? (
                                                    <div
                                                        className="space-y-2.5"
                                                        onKeyDown={(e) => {
                                                            if (e.key === "Escape") {
                                                                e.stopPropagation();
                                                                setEditingCardId(null);
                                                            }
                                                        }}
                                                    >
                                                        <div>
                                                            <label
                                                                htmlFor={`beat-${card.id}-title`}
                                                                className="block text-[10px] font-mono uppercase text-slate-400 mb-1"
                                                            >
                                                                Title
                                                            </label>
                                                            <input
                                                                id={`beat-${card.id}-title`}
                                                                type="text"
                                                                maxLength={300}
                                                                autoFocus
                                                                value={cardDraft.title}
                                                                onChange={(e) =>
                                                                    setCardDraft((prev) => ({ ...prev, title: e.target.value }))
                                                                }
                                                                className="w-full px-2.5 py-1.5 text-xs bg-[#0e1017] border border-[#2d3142] rounded text-slate-100 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] focus:border-slate-400 font-semibold"
                                                            />
                                                        </div>

                                                        <div>
                                                            <label
                                                                htmlFor={`beat-${card.id}-slug`}
                                                                className="block text-[10px] font-mono uppercase text-slate-400 mb-1"
                                                            >
                                                                Slugline (Optional)
                                                            </label>
                                                            <input
                                                                id={`beat-${card.id}-slug`}
                                                                type="text"
                                                                maxLength={300}
                                                                value={cardDraft.sceneHeading}
                                                                onChange={(e) =>
                                                                    setCardDraft((prev) => ({ ...prev, sceneHeading: e.target.value }))
                                                                }
                                                                className="w-full px-2.5 py-1 text-[11px] font-mono bg-[#0e1017] border border-[#2d3142] rounded text-slate-300 uppercase focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] focus:border-slate-400"
                                                            />
                                                        </div>

                                                        <div>
                                                            <label
                                                                htmlFor={`beat-${card.id}-synopsis`}
                                                                className="block text-[10px] font-mono uppercase text-slate-400 mb-1"
                                                            >
                                                                Synopsis
                                                            </label>
                                                            <textarea
                                                                id={`beat-${card.id}-synopsis`}
                                                                maxLength={5000}
                                                                value={cardDraft.synopsis}
                                                                onChange={(e) =>
                                                                    setCardDraft((prev) => ({ ...prev, synopsis: e.target.value }))
                                                                }
                                                                className="w-full px-2.5 py-1.5 text-xs bg-[#0e1017] border border-[#2d3142] rounded text-slate-200 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] focus:border-slate-400 resize-none h-24 leading-relaxed"
                                                            />
                                                        </div>

                                                        <div className="flex items-center justify-end gap-2 pt-1 border-t border-[#262938]">
                                                            <button
                                                                type="button"
                                                                onClick={() => setEditingCardId(null)}
                                                                className="px-2.5 py-1 text-xs text-slate-400 hover:text-slate-200 transition-colors"
                                                            >
                                                                Cancel
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => saveEditCard(column.id, card.id)}
                                                                className="px-3 py-1 text-xs bg-slate-200 hover:bg-white text-slate-900 rounded font-medium transition-colors"
                                                            >
                                                                Save
                                                            </button>
                                                        </div>
                                                    </div>
                                                ) : (
                                                    <div>
                                                        {/* Scene Slugline */}
                                                        {card.sceneHeading && (
                                                            <div className="flex items-center gap-1.5 text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5 truncate">
                                                                <Film className="w-3 h-3 text-slate-400 shrink-0" aria-hidden="true" />
                                                                <span className="truncate">{card.sceneHeading}</span>
                                                            </div>
                                                        )}

                                                        {/* Card Title */}
                                                        {/* the title is a real button so cards can be edited from the keyboard;
                                                        the synopsis stays clickable for pointer users as before */}
                                                        <h4>
                                                            {readOnly ? (
                                                                <span
                                                                    className={`text-left text-[13px] font-semibold tracking-tight leading-snug ${
                                                                        card.title ? "text-slate-100" : "text-slate-400 italic"
                                                                    }`}
                                                                >
                                                                    {displayTitle}
                                                                </span>
                                                            ) : (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => startEditCard(card)}
                                                                    aria-label={`${displayTitle}, edit beat`}
                                                                    className={`text-left text-[13px] font-semibold cursor-pointer tracking-tight leading-snug rounded ${
                                                                        card.title
                                                                            ? "text-slate-100 group-hover:text-white"
                                                                            : "text-slate-400 italic group-hover:text-slate-200"
                                                                    }`}
                                                                >
                                                                    {displayTitle}
                                                                </button>
                                                            )}
                                                        </h4>

                                                        {/* High-Contrast Legible Synopsis */}
                                                        {card.synopsis && (
                                                            <p
                                                                onClick={readOnly ? undefined : () => startEditCard(card)}
                                                                className={`mt-2 text-xs text-slate-300 whitespace-pre-wrap leading-relaxed ${
                                                                    readOnly ? "" : "group-hover:text-slate-200 cursor-pointer"
                                                                }`}
                                                            >
                                                                {card.synopsis}
                                                            </p>
                                                        )}

                                                        {/* Footer Actions */}
                                                        <div className="flex items-center justify-between pt-3 mt-3 border-t border-[#242738] text-[11px] text-slate-400">
                                                            {onInsertBeatToScript && !readOnly ? (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => onInsertBeatToScript(displayTitle, card.synopsis)}
                                                                    className="flex items-center gap-1.5 min-h-6 text-slate-400 hover:text-slate-100 transition-colors font-medium"
                                                                    title="Insert beat to screenplay"
                                                                >
                                                                    <CornerDownLeft className="w-3 h-3" aria-hidden="true" />
                                                                    Insert to script
                                                                </button>
                                                            ) : (
                                                                <div />
                                                            )}

                                                            {!readOnly && (
                                                                <div className="flex items-center gap-1">
                                                                    {colIndex > 0 && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => moveCard(colIndex, colIndex - 1, card.id)}
                                                                            className="flex items-center justify-center min-w-6 min-h-6 p-1 text-slate-400 hover:text-slate-200 transition-colors rounded"
                                                                            title="Move to previous act"
                                                                            aria-label={`Move ${displayTitle} to previous act`}
                                                                        >
                                                                            <ArrowLeft className="w-3 h-3" aria-hidden="true" />
                                                                        </button>
                                                                    )}
                                                                    {colIndex < columns.length - 1 && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => moveCard(colIndex, colIndex + 1, card.id)}
                                                                            className="flex items-center justify-center min-w-6 min-h-6 p-1 text-slate-400 hover:text-slate-200 transition-colors rounded"
                                                                            title="Move to next act"
                                                                            aria-label={`Move ${displayTitle} to next act`}
                                                                        >
                                                                            <ArrowRight className="w-3 h-3" aria-hidden="true" />
                                                                        </button>
                                                                    )}
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => void deleteCard(column.id, card)}
                                                                        aria-label={`Delete beat ${displayTitle}`}
                                                                        className="flex items-center justify-center min-w-6 min-h-6 p-1 text-slate-400 hover:text-red-400 transition-colors opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 rounded ml-1"
                                                                        title="Delete beat"
                                                                    >
                                                                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                                                                    </button>
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>
                                                )}
                                            </article>
                                        );
                                    })}

                                    {!readOnly && (
                                        <button
                                            type="button"
                                            onClick={() => addCard(column.id)}
                                            className="flex items-center justify-center gap-1.5 w-full py-2.5 text-xs font-medium text-slate-400 hover:text-slate-200 bg-[#0e1017]/40 hover:bg-[#161822] border border-dashed border-[#242738] hover:border-slate-500 rounded-md transition-all"
                                        >
                                            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                                            Add Beat
                                        </button>
                                    )}
                                </div>
                            </section>
                        ))}

                        {/* Add Column Button */}
                        {!readOnly && (
                            <button
                                type="button"
                                onClick={addColumn}
                                className="shrink-0 flex items-center justify-center gap-2 w-[min(21rem,calc(100vw-2rem))] h-28 border border-dashed border-[#242738] hover:border-slate-500 rounded-lg text-xs font-medium text-slate-400 hover:text-slate-200 transition-colors bg-[#11131b]/40 hover:bg-[#141620]"
                            >
                                <Plus className="w-4 h-4" aria-hidden="true" />
                                Add Act Column
                            </button>
                        )}
                    </div>
                )}
            </div>
            {confirmDialog}
        </div>
    );
}
