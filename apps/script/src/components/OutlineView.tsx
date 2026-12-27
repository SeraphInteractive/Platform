"use client";

import React, { useState, useEffect } from "react";
import { Plus, Trash2, ArrowUp, ArrowDown, ChevronDown, ChevronRight, CornerDownLeft, Search } from "lucide-react";
import { BEAT_BOARD_UPDATED_EVENT, loadBeatBoard, saveBeatBoard, type BeatColumn, type BeatCard } from "./BeatBoard";
import { useConfirm } from "@/components/Dialog";
import { announce } from "@/lib/a11y";
import { scheduleBeatBoardSync } from "@/lib/ScriptApiClient";

interface OutlineViewProps {
    scriptId?: string;
    onInsertBeatToScript?: (title: string, synopsis: string) => void;
    onJumpToScene?: (slugline: string) => void;
    sceneHeadings?: string[];
    readOnly?: boolean;
}

const ACT_COLOR_CLASSES = ["border-l-[#4c8aec]", "border-l-amber-500", "border-l-emerald-500", "border-l-purple-500", "border-l-rose-500"];

export function OutlineView({ scriptId, onInsertBeatToScript, onJumpToScene, sceneHeadings = [], readOnly = false }: OutlineViewProps) {
    const [acts, setActs] = useState<BeatColumn[]>([]);
    const [filterQuery, setFilterQuery] = useState("");
    const [collapsedActs, setCollapsedActs] = useState<Record<string, boolean>>({});
    const { confirm, confirmDialog } = useConfirm();

    // load saved acts and refresh whenever remote SSE/poll updates arrive
    useEffect(() => {
        setActs(loadBeatBoard(scriptId));
        const onUpdated = (event: Event) => {
            const detail = (event as CustomEvent<{ scriptId?: string }>).detail;
            if (detail?.scriptId === scriptId) {
                setActs(loadBeatBoard(scriptId));
            }
        };
        window.addEventListener(BEAT_BOARD_UPDATED_EVENT, onUpdated);
        return () => window.removeEventListener(BEAT_BOARD_UPDATED_EVENT, onUpdated);
    }, [scriptId]);

    // persist locally immediately and debounce remote sync so beat board and outline share server state
    const updateActs = (newActs: BeatColumn[] | ((prev: BeatColumn[]) => BeatColumn[])) => {
        if (readOnly) return;
        setActs((prev) => {
            const resolved = typeof newActs === "function" ? newActs(prev) : newActs;
            saveBeatBoard(scriptId, resolved);
            scheduleBeatBoardSync(scriptId, resolved);
            return resolved;
        });
    };

    const toggleCollapse = (actId: string) => {
        setCollapsedActs((prev) => ({ ...prev, [actId]: !prev[actId] }));
    };

    const toggleCollapseAll = () => {
        const allCollapsed = acts.every((a) => collapsedActs[a.id]);
        const next: Record<string, boolean> = {};
        for (const act of acts) {
            next[act.id] = !allCollapsed;
        }
        setCollapsedActs(next);
    };

    const handleAddAct = () => {
        const num = acts.length + 1;
        const newAct: BeatColumn = {
            id: `act-${Date.now()}`,
            title: `Act ${num}`,
            cards: []
        };
        updateActs((prev) => [...prev, newAct]);
    };

    const handleDeleteAct = async (act: BeatColumn) => {
        const ok = await confirm({
            title: "Delete act?",
            message:
                act.cards.length > 0
                    ? `"${act.title}" and its ${act.cards.length} ${act.cards.length === 1 ? "beat" : "beats"} will be deleted.`
                    : `"${act.title}" will be deleted.`,
            confirmLabel: "Delete act",
            destructive: true
        });
        if (!ok) return;
        updateActs((prev) => prev.filter((a) => a.id !== act.id));
        announce(`Act "${act.title}" deleted`);
    };

    const handleUpdateActTitle = (actId: string, title: string) => {
        updateActs((prev) => prev.map((a) => (a.id === actId ? { ...a, title } : a)));
    };

    const handleAddBeat = (actId: string) => {
        const newCard: BeatCard = {
            id: `beat-${Date.now()}`,
            title: "",
            synopsis: "",
            sceneHeading: ""
        };
        updateActs((prev) =>
            prev.map((a) => {
                if (a.id !== actId) return a;
                return { ...a, cards: [...a.cards, newCard] };
            })
        );
    };

    const handleDeleteBeat = async (actId: string, card: BeatCard) => {
        const ok = await confirm({
            title: "Delete beat?",
            message: `"${card.title || "Untitled beat"}" will be removed from the outline and plot board.`,
            confirmLabel: "Delete beat",
            destructive: true
        });
        if (!ok) return;
        const cardId = card.id;
        announce(`Beat "${card.title || "Untitled beat"}" deleted`);
        updateActs((prev) =>
            prev.map((a) => {
                if (a.id !== actId) return a;
                return { ...a, cards: a.cards.filter((c) => c.id !== cardId) };
            })
        );
    };

    const handleUpdateBeat = (actId: string, cardId: string, updates: Partial<BeatCard>) => {
        updateActs((prev) =>
            prev.map((a) => {
                if (a.id !== actId) return a;
                return {
                    ...a,
                    cards: a.cards.map((c) => (c.id === cardId ? { ...c, ...updates } : c))
                };
            })
        );
    };

    const handleMoveBeat = (actId: string, cardIndex: number, direction: -1 | 1) => {
        const movedTitle = acts.find((a) => a.id === actId)?.cards[cardIndex]?.title;
        if (movedTitle !== undefined) announce(`Moved "${movedTitle || "Untitled beat"}" ${direction === -1 ? "up" : "down"}`);
        updateActs((prev) =>
            prev.map((a) => {
                if (a.id !== actId) return a;
                const targetIdx = cardIndex + direction;
                if (targetIdx < 0 || targetIdx >= a.cards.length) return a;
                const nextCards = [...a.cards];
                const [moved] = nextCards.splice(cardIndex, 1);
                if (!moved) return a;
                nextCards.splice(targetIdx, 0, moved);
                return { ...a, cards: nextCards };
            })
        );
    };

    const totalBeats = acts.reduce((acc, a) => acc + a.cards.length, 0);

    return (
        <div className="flex-1 min-h-0 h-full overflow-y-auto bg-[#1a1c1f] text-zinc-200 select-text">
            {/* Top Outline Controls Sub-toolbar */}
            <div className="no-print sticky top-0 z-20 flex flex-wrap gap-2 items-center justify-between px-3 sm:px-6 py-2.5 bg-[#16171a]/95 border-b border-[#33353a] backdrop-blur-md text-xs font-mono">
                <div className="flex items-center gap-3 min-w-0">
                    <h2 className="sr-only">Outline</h2>
                    <div className="relative min-w-0">
                        <Search className="w-3.5 h-3.5 absolute left-2.5 top-2 text-zinc-400 pointer-events-none" aria-hidden="true" />
                        <input
                            type="search"
                            aria-label="Filter outline beats"
                            value={filterQuery}
                            onChange={(e) => setFilterQuery(e.target.value)}
                            className="pl-8 pr-3 py-1 bg-[#27292c] border border-[#33353a] rounded-lg text-xs text-zinc-200 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] focus:border-[#4c8aec] w-full max-w-48 sm:max-w-none sm:w-64 transition-colors"
                        />
                    </div>
                    <span className="text-zinc-400 hidden sm:inline">
                        {acts.length} acts - {totalBeats} beats
                    </span>
                </div>

                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={toggleCollapseAll}
                        className="px-2.5 py-1 rounded bg-[#27292c] hover:bg-[#33353a] border border-[#33353a] text-zinc-300 transition-colors"
                    >
                        Toggle All
                    </button>
                    {!readOnly && (
                        <button
                            type="button"
                            onClick={handleAddAct}
                            className="flex items-center gap-1 px-3 py-1 bg-[#2f6fd6] hover:bg-[#2a68d0] text-white rounded font-medium transition-colors"
                        >
                            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Add Act</span>
                        </button>
                    )}
                </div>
            </div>

            {/* Document Outline Sheet */}
            <div className="max-w-3xl mx-auto py-10 px-3 sm:px-6 space-y-8 pb-32">
                {acts.length === 0 ? (
                    <div className="text-center py-20 text-xs font-mono text-zinc-400 space-y-3">
                        <p>No acts or beats in outline.</p>
                        {!readOnly && (
                            <button
                                type="button"
                                onClick={handleAddAct}
                                className="px-3 py-1.5 bg-[#2f6fd6] hover:bg-[#2a68d0] text-white rounded text-xs font-medium"
                            >
                                Create First Act
                            </button>
                        )}
                    </div>
                ) : (
                    acts.map((act, actIndex) => {
                        const isCollapsed = Boolean(collapsedActs[act.id]);
                        const colorClass = ACT_COLOR_CLASSES[actIndex % ACT_COLOR_CLASSES.length];
                        const filteredCards = act.cards.filter((c) => {
                            if (!filterQuery.trim()) return true;
                            const q = filterQuery.toLowerCase();
                            return (
                                c.title.toLowerCase().includes(q) ||
                                c.synopsis.toLowerCase().includes(q) ||
                                (c.sceneHeading && c.sceneHeading.toLowerCase().includes(q))
                            );
                        });

                        return (
                            <section
                                key={act.id}
                                aria-label={act.title || `Act ${actIndex + 1}`}
                                className="bg-[#212326] border border-[#33353a] rounded-2xl shadow-xl overflow-hidden transition-all"
                            >
                                {/* Act Header */}
                                <div className="flex flex-wrap gap-2 items-center justify-between px-3 sm:px-5 py-3.5 bg-[#16171a] border-b border-[#33353a]">
                                    <div className="flex items-center gap-2.5 flex-1 min-w-0 pr-3">
                                        <button
                                            type="button"
                                            onClick={() => toggleCollapse(act.id)}
                                            className="flex items-center justify-center min-w-6 min-h-6 text-zinc-400 hover:text-zinc-200 p-0.5 rounded transition-colors"
                                            title={isCollapsed ? "Expand Act" : "Collapse Act"}
                                            aria-label={act.title || `Act ${actIndex + 1}`}
                                            aria-expanded={!isCollapsed}
                                            aria-controls={`outline-act-${act.id}`}
                                        >
                                            {isCollapsed ? (
                                                <ChevronRight className="w-4 h-4" aria-hidden="true" />
                                            ) : (
                                                <ChevronDown className="w-4 h-4" aria-hidden="true" />
                                            )}
                                        </button>
                                        <input
                                            type="text"
                                            aria-label="Act title"
                                            maxLength={200}
                                            readOnly={readOnly}
                                            value={act.title}
                                            onChange={(e) => handleUpdateActTitle(act.id, e.target.value)}
                                            className="bg-transparent font-mono font-bold text-sm text-zinc-100 uppercase tracking-wider focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] focus:bg-[#27292c] focus-visible:ring-2 focus-visible:ring-[#4c8aec] px-1.5 py-0.5 rounded truncate flex-1 min-w-0"
                                        />
                                        <span className="text-[10px] font-mono text-zinc-400 px-1.5 py-0.5 rounded bg-[#27292c] shrink-0">
                                            {act.cards.length} beats
                                        </span>
                                    </div>

                                    {!readOnly && (
                                        <div className="flex items-center gap-1.5 shrink-0">
                                            <button
                                                type="button"
                                                onClick={() => handleAddBeat(act.id)}
                                                aria-label={`Add beat to ${act.title}`}
                                                className="flex items-center gap-1 px-2.5 py-1 text-xs bg-[#27292c] hover:bg-[#33353a] text-zinc-200 rounded border border-[#33353a] transition-colors"
                                                title="Add beat to this act"
                                            >
                                                <Plus className="w-3 h-3 text-[#60a5fa]" aria-hidden="true" />
                                                <span>Beat</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => void handleDeleteAct(act)}
                                                aria-label={`Delete act ${act.title}`}
                                                className="flex items-center justify-center min-w-6 min-h-6 p-1 text-zinc-400 hover:text-rose-400 hover:bg-rose-500/10 rounded transition-colors"
                                                title="Delete act"
                                            >
                                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {/* Beats List */}
                                {!isCollapsed && (
                                    <div id={`outline-act-${act.id}`} className="p-3 sm:p-4 space-y-3">
                                        {filteredCards.length === 0 ? (
                                            <div className="py-6 text-center text-xs font-mono text-zinc-400">
                                                {filterQuery ? "No matching beats." : "No beats in this act yet."}
                                            </div>
                                        ) : (
                                            filteredCards.map((card, cardIdx) => (
                                                <article
                                                    key={card.id}
                                                    aria-label={card.title || "Untitled beat"}
                                                    className={`p-3.5 rounded-xl bg-[#27292c] border border-[#33353a] border-l-4 ${colorClass} space-y-2 hover:border-[#4c8aec]/50 transition-colors group`}
                                                >
                                                    <div className="flex items-start justify-between gap-2">
                                                        <div className="flex-1 min-w-0">
                                                            <label
                                                                htmlFor={`outline-title-${card.id}`}
                                                                className="block text-[10px] font-mono uppercase text-zinc-400 mb-1"
                                                            >
                                                                Title
                                                            </label>
                                                            <input
                                                                id={`outline-title-${card.id}`}
                                                                type="text"
                                                                maxLength={300}
                                                                readOnly={readOnly}
                                                                value={card.title}
                                                                onChange={(e) =>
                                                                    handleUpdateBeat(act.id, card.id, { title: e.target.value })
                                                                }
                                                                className="w-full bg-[#1e2023] border border-[#33353a] focus:border-[#4c8aec] rounded-lg px-2 py-1 font-mono font-bold text-xs text-zinc-100 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] transition-colors"
                                                            />
                                                        </div>

                                                        {/* Actions Toolbar */}
                                                        {!readOnly && (
                                                            <div className="flex items-center gap-1 shrink-0 pt-4">
                                                                {onInsertBeatToScript && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() =>
                                                                            onInsertBeatToScript(
                                                                                card.title || "Untitled Beat",
                                                                                card.synopsis
                                                                            )
                                                                        }
                                                                        aria-label={`Insert ${card.title || "beat"} into screenplay`}
                                                                        className="flex items-center justify-center min-w-6 min-h-6 p-1 text-zinc-400 hover:text-[#60a5fa] hover:bg-[#33353a] rounded transition-colors"
                                                                        title="Insert beat into screenplay"
                                                                    >
                                                                        <CornerDownLeft className="w-3 h-3" aria-hidden="true" />
                                                                    </button>
                                                                )}
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleMoveBeat(act.id, cardIdx, -1)}
                                                                    disabled={cardIdx === 0}
                                                                    aria-label={`Move ${card.title || "beat"} up`}
                                                                    className="flex items-center justify-center min-w-6 min-h-6 p-1 text-zinc-400 hover:text-zinc-200 disabled:opacity-20 hover:bg-[#33353a] rounded transition-colors"
                                                                    title="Move up"
                                                                >
                                                                    <ArrowUp className="w-3 h-3" aria-hidden="true" />
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleMoveBeat(act.id, cardIdx, 1)}
                                                                    disabled={cardIdx === act.cards.length - 1}
                                                                    aria-label={`Move ${card.title || "beat"} down`}
                                                                    className="flex items-center justify-center min-w-6 min-h-6 p-1 text-zinc-400 hover:text-zinc-200 disabled:opacity-20 hover:bg-[#33353a] rounded transition-colors"
                                                                    title="Move down"
                                                                >
                                                                    <ArrowDown className="w-3 h-3" aria-hidden="true" />
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => void handleDeleteBeat(act.id, card)}
                                                                    aria-label={`Delete beat ${card.title || "Untitled beat"}`}
                                                                    className="flex items-center justify-center min-w-6 min-h-6 p-1 text-zinc-400 hover:text-rose-400 hover:bg-rose-500/10 rounded transition-colors"
                                                                    title="Delete beat"
                                                                >
                                                                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                                                </button>
                                                            </div>
                                                        )}
                                                    </div>

                                                    {/* Beat Synopsis */}
                                                    <div>
                                                        <label
                                                            htmlFor={`outline-synopsis-${card.id}`}
                                                            className="block text-[10px] font-mono uppercase text-zinc-400 mb-1"
                                                        >
                                                            Synopsis
                                                        </label>
                                                        <textarea
                                                            id={`outline-synopsis-${card.id}`}
                                                            maxLength={5000}
                                                            readOnly={readOnly}
                                                            value={card.synopsis}
                                                            onChange={(e) =>
                                                                handleUpdateBeat(act.id, card.id, { synopsis: e.target.value })
                                                            }
                                                            rows={2}
                                                            className="w-full bg-[#1e2023] border border-[#33353a] focus:border-[#4c8aec] rounded-lg p-2 text-xs font-mono text-zinc-300 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] resize-none leading-relaxed transition-colors"
                                                        />
                                                    </div>

                                                    {/* Linked Scene Tag & Jump */}
                                                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] font-mono text-zinc-400">
                                                        <div className="flex items-center gap-1.5 flex-1 min-w-0">
                                                            <label htmlFor={`outline-scene-${card.id}`} className="text-zinc-400 shrink-0">
                                                                Scene:
                                                            </label>
                                                            <select
                                                                id={`outline-scene-${card.id}`}
                                                                disabled={readOnly}
                                                                value={card.sceneHeading || ""}
                                                                onChange={(e) =>
                                                                    handleUpdateBeat(act.id, card.id, { sceneHeading: e.target.value })
                                                                }
                                                                className="appearance-none bg-[#1e2023] border border-[#33353a] focus:border-[#4c8aec] rounded px-2 py-0.5 text-[11px] text-zinc-200 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] truncate max-w-full sm:max-w-xs min-w-0 cursor-pointer disabled:cursor-default disabled:opacity-80"
                                                            >
                                                                <option value="">(Unlinked)</option>
                                                                {sceneHeadings.map((h, i) => (
                                                                    <option key={i} value={h}>
                                                                        {h}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                        </div>

                                                        {card.sceneHeading && onJumpToScene && (
                                                            <button
                                                                type="button"
                                                                onClick={() => onJumpToScene(card.sceneHeading!)}
                                                                className="px-2 py-0.5 bg-[#16171a] hover:bg-[#33353a] border border-[#33353a] hover:border-[#4c8aec] text-zinc-300 hover:text-white rounded text-[10px] shrink-0 transition-colors"
                                                            >
                                                                Jump to Scene
                                                            </button>
                                                        )}
                                                    </div>
                                                </article>
                                            ))
                                        )}

                                        {!readOnly && (
                                            <button
                                                type="button"
                                                onClick={() => handleAddBeat(act.id)}
                                                className="w-full py-2 border border-dashed border-[#33353a] hover:border-[#4c8aec] rounded-xl text-xs font-mono text-zinc-400 hover:text-zinc-300 transition-colors flex items-center justify-center gap-1.5"
                                            >
                                                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                                                <span>Add Beat to {act.title}</span>
                                            </button>
                                        )}
                                    </div>
                                )}
                            </section>
                        );
                    })
                )}
            </div>
            {confirmDialog}
        </div>
    );
}
