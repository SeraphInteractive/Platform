"use client";

import React, { useState } from "react";
import { Film, ChevronLeft, ChevronRight, Search, Plus, ArrowUp, ArrowDown, Trash2 } from "lucide-react";
import { useConfirm } from "@/components/Dialog";
import { announce } from "@/lib/a11y";

export interface SceneItem {
    id: string;
    number: number;
    slugline: string;
    pos: number;
    page?: number;
}

interface SceneNavigatorProps {
    scenes: SceneItem[];
    scenePages?: Record<number, number>;
    characters?: string[];
    isOpen: boolean;
    setIsOpen: (val: boolean) => void;
    onSelectScene: (pos: number) => void;
    onAddScene?: () => void;
    onDeleteScene?: (pos: number) => void;
    onMoveSceneUp?: (index: number) => void;
    onMoveSceneDown?: (index: number) => void;
    totalPages: number;
}

export function SceneNavigator({
    scenes,
    scenePages,
    isOpen,
    setIsOpen,
    onSelectScene,
    onAddScene,
    onDeleteScene,
    onMoveSceneUp,
    onMoveSceneDown,
    totalPages
}: SceneNavigatorProps) {
    const [filterQuery, setFilterQuery] = useState("");
    const { confirm, confirmDialog } = useConfirm();

    const handleDelete = async (scene: SceneItem) => {
        if (!onDeleteScene) return;
        const ok = await confirm({
            title: "Delete scene?",
            message: `Scene ${scene.number} "${scene.slugline}" and its heading will be removed from the script. You can undo with Ctrl+Z.`,
            confirmLabel: "Delete scene",
            destructive: true
        });
        if (!ok) return;
        onDeleteScene(scene.pos);
        announce(`Scene ${scene.number} deleted`);
    };

    const handleSelect = (pos: number) => {
        onSelectScene(pos);
        // automatically close drawer on mobile screen widths after selection
        if (typeof window !== "undefined" && window.innerWidth < 768) {
            setIsOpen(false);
        }
    };

    if (!isOpen) {
        return (
            <button
                type="button"
                onClick={() => setIsOpen(true)}
                aria-label="Open scenes outline"
                aria-expanded={false}
                className="no-print absolute left-3 top-12 z-20 p-2 bg-[#16171a] hover:bg-[#212326] border border-[#33353a] rounded text-zinc-300 hover:text-white transition-colors shadow-md"
                title="Open Scenes Outline"
            >
                <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
        );
    }

    const filteredScenes = scenes.filter((s) => s.slugline.toLowerCase().includes(filterQuery.toLowerCase()));

    return (
        <>
            {/* Mobile dark backdrop overlay */}
            <div
                aria-hidden="true"
                onClick={() => setIsOpen(false)}
                className="no-print md:hidden fixed inset-0 z-40 bg-black/70 backdrop-blur-sm transition-opacity"
            />

            <aside
                aria-labelledby="scene-navigator-title"
                onKeyDown={(e) => {
                    // on small screens the outline overlays the editor; escape closes it like a drawer
                    if (e.key === "Escape" && typeof window !== "undefined" && window.innerWidth < 768) {
                        e.stopPropagation();
                        setIsOpen(false);
                    }
                }}
                className="no-print fixed inset-y-0 left-0 z-50 w-full max-w-xs md:max-w-none md:static flex flex-col min-h-0 md:w-72 h-full bg-[#16171a] border-r border-[#33353a] text-xs select-none shrink-0 shadow-2xl md:shadow-none animate-in slide-in-from-left duration-200"
            >
                {/* Header */}
                <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-[#33353a] bg-[#16171a]">
                    <h2
                        id="scene-navigator-title"
                        className="flex items-center gap-2 font-medium text-zinc-200 uppercase tracking-wider text-xs"
                    >
                        <Film className="w-4 h-4 text-zinc-400" aria-hidden="true" />
                        <span>Scenes ({scenes.length})</span>
                    </h2>
                    <div className="flex items-center gap-1">
                        {onAddScene && (
                            <button
                                type="button"
                                onClick={onAddScene}
                                className="text-zinc-400 hover:text-zinc-200 p-1.5 rounded hover:bg-[#27292c] transition-colors"
                                title="Add Scene Heading"
                                aria-label="Add scene heading"
                            >
                                <Plus className="w-4 h-4" aria-hidden="true" />
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => setIsOpen(false)}
                            className="text-zinc-400 hover:text-zinc-300 p-1.5 rounded hover:bg-[#27292c] transition-colors"
                            title="Collapse Outline"
                            aria-label="Collapse scenes outline"
                        >
                            <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                        </button>
                    </div>
                </div>

                {/* Telemetry info */}
                <div className="shrink-0 flex items-center justify-between px-4 py-2 border-b border-[#33353a] bg-[#1a1c1f]/40 text-xs font-mono text-zinc-400">
                    <span>
                        {totalPages} {totalPages === 1 ? "page" : "pages"} (~{totalPages} min)
                    </span>
                    <span>
                        {scenes.length} {scenes.length === 1 ? "scene" : "scenes"}
                    </span>
                </div>

                {/* Filter Input */}
                <div className="shrink-0 p-2.5 border-b border-[#33353a]">
                    <div className="flex items-center gap-2 px-2.5 py-1.5 bg-[#1a1c1f] border border-[#33353a] rounded text-zinc-300">
                        <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" aria-hidden="true" />
                        <input
                            id="filterScenes"
                            name="filterScenes"
                            type="search"
                            aria-label="Filter scenes"
                            value={filterQuery}
                            onChange={(e) => setFilterQuery(e.target.value)}
                            placeholder="Filter scenes..."
                            className="w-full bg-transparent text-xs placeholder-zinc-400 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] font-mono"
                        />
                    </div>
                </div>

                {/* Scene Headings List with Arc Studio page markers */}
                <nav aria-label="Scenes" className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
                    {filteredScenes.length === 0 ? (
                        <div role="status" className="p-6 text-center text-zinc-400 text-xs font-mono">
                            {filterQuery ? "No matching scenes" : "No scenes yet."}
                        </div>
                    ) : (
                        filteredScenes.map((scene, idx) => {
                            const pageNum = scene.page || scenePages?.[scene.pos] || 1;
                            const prevScene = idx > 0 ? filteredScenes[idx - 1] : null;
                            const prevPageNum = prevScene ? prevScene.page || scenePages?.[prevScene.pos] || 1 : 1;
                            const isNewPage = idx === 0 ? false : pageNum > prevPageNum;

                            return (
                                <React.Fragment key={scene.id}>
                                    {isNewPage && (
                                        <div className="flex items-center gap-2 py-1.5 px-1.5 my-1.5 border-t border-dashed border-[#33353a] text-[11px] font-mono text-zinc-400">
                                            <span className="bg-[#16171a] pr-1 uppercase tracking-widest">p. {pageNum}</span>
                                        </div>
                                    )}
                                    <div className="flex items-center justify-between w-full px-2.5 py-2 rounded hover:bg-[#212326] border border-transparent hover:border-[#33353a] transition-colors group">
                                        <button
                                            type="button"
                                            onClick={() => handleSelect(scene.pos)}
                                            className="flex items-start gap-2.5 text-left flex-1 min-w-0 rounded"
                                        >
                                            <span className="font-mono text-xs text-zinc-400 group-hover:text-zinc-200 pt-0.5 shrink-0">
                                                {String(scene.number).padStart(2, "0")}
                                            </span>
                                            <span className="text-[13px] text-zinc-200 group-hover:text-white uppercase tracking-tight truncate font-mono font-medium">
                                                {scene.slugline}
                                            </span>
                                        </button>

                                        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 transition-opacity shrink-0 ml-1.5">
                                            {onMoveSceneUp && idx > 0 && (
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        onMoveSceneUp(idx);
                                                    }}
                                                    className="flex items-center justify-center min-w-6 min-h-6 p-1 text-zinc-400 hover:text-zinc-200 hover:bg-[#27292c] rounded transition-colors"
                                                    title="Move up"
                                                    aria-label={`Move scene ${scene.number} up`}
                                                >
                                                    <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
                                                </button>
                                            )}
                                            {onMoveSceneDown && idx < filteredScenes.length - 1 && (
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        onMoveSceneDown(idx);
                                                    }}
                                                    className="flex items-center justify-center min-w-6 min-h-6 p-1 text-zinc-400 hover:text-zinc-200 hover:bg-[#27292c] rounded transition-colors"
                                                    title="Move down"
                                                    aria-label={`Move scene ${scene.number} down`}
                                                >
                                                    <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
                                                </button>
                                            )}
                                            {onDeleteScene && (
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        void handleDelete(scene);
                                                    }}
                                                    className="flex items-center justify-center min-w-6 min-h-6 p-1 text-zinc-400 hover:text-rose-400 hover:bg-rose-500/10 rounded transition-colors"
                                                    title="Delete scene"
                                                    aria-label={`Delete scene ${scene.number}: ${scene.slugline}`}
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                </React.Fragment>
                            );
                        })
                    )}
                </nav>
            </aside>
            {confirmDialog}
        </>
    );
}
