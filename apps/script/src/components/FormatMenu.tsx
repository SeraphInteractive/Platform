"use client";

import React, { useState, useRef, useEffect } from "react";
import { SlidersHorizontal, ChevronDown } from "lucide-react";
import { GRAMMAR_DIALECTS, SCRIPT_FONTS, type EditorPrefs, type GrammarDialect, type PaperSize, type ScriptFontId } from "@/lib/prefs";

interface FormatMenuProps {
    prefs: EditorPrefs;
    onChange: (next: Partial<EditorPrefs>) => void;
}

export function FormatMenu({ prefs, onChange }: FormatMenuProps) {
    const [open, setOpen] = useState(false);
    const wrapRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) return;
        const onClick = (e: MouseEvent) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") setOpen(false);
        };
        window.addEventListener("mousedown", onClick);
        window.addEventListener("keydown", onKey);
        return () => {
            window.removeEventListener("mousedown", onClick);
            window.removeEventListener("keydown", onKey);
        };
    }, [open]);

    return (
        <div ref={wrapRef} className="relative">
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-label="Formatting and view settings"
                aria-expanded={open}
                title="Font, paper size, zoom, typewriter scroll"
                className={`p-1.5 rounded-lg transition-colors ${
                    open ? "text-white bg-[#27292c]" : "text-zinc-400 hover:text-zinc-100 hover:bg-[#25262a]"
                }`}
            >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            </button>

            {open && (
                <div className="wd-pop absolute right-0 top-8 z-50 w-64 max-w-[calc(100vw-2rem)] bg-[#212326] border border-[#33353a] rounded-xl shadow-2xl p-3 space-y-3 text-xs text-zinc-200">
                    <div>
                        <label
                            htmlFor="stairway-font-select"
                            className="block text-[10px] font-mono uppercase tracking-wider text-zinc-400 mb-1"
                        >
                            Script font (offline)
                        </label>
                        <div className="relative">
                            <select
                                id="stairway-font-select"
                                value={prefs.scriptFont}
                                onChange={(e) => onChange({ scriptFont: e.target.value as ScriptFontId })}
                                className="w-full appearance-none pl-2.5 pr-7 py-1.5 bg-[#16171a] border border-[#33353a] rounded-lg text-xs text-zinc-100 focus:outline-none focus:border-[#4c8aec] cursor-pointer"
                            >
                                {SCRIPT_FONTS.map((f) => (
                                    <option key={f.id} value={f.id} className="bg-[#16171a] text-zinc-100">
                                        {f.label}
                                    </option>
                                ))}
                            </select>
                            <ChevronDown className="w-3.5 h-3.5 text-zinc-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                        </div>
                    </div>

                    <div>
                        <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-400 mb-1">Paper size</div>
                        <div className="grid grid-cols-2 gap-1 bg-[#16171a] p-0.5 rounded-lg border border-[#33353a]">
                            {(["letter", "a4"] as PaperSize[]).map((size) => (
                                <button
                                    key={size}
                                    type="button"
                                    onClick={() => onChange({ paperSize: size })}
                                    className={`py-1 rounded-md font-medium transition-colors ${
                                        prefs.paperSize === size ? "bg-[#27292c] text-[#60a5fa]" : "text-zinc-400 hover:text-zinc-200"
                                    }`}
                                >
                                    {size === "letter" ? "US Letter" : "A4"}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div>
                        <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-zinc-400 mb-1">
                            <label htmlFor="stairway-zoom">Zoom</label>
                            <span className="text-zinc-200">{Math.round(prefs.zoom * 100)}%</span>
                        </div>
                        <input
                            id="stairway-zoom"
                            type="range"
                            min={0.8}
                            max={1.5}
                            step={0.05}
                            value={prefs.zoom}
                            onChange={(e) => onChange({ zoom: Number(e.target.value) })}
                            className="w-full accent-[#4c8aec]"
                        />
                    </div>

                    <button
                        type="button"
                        onClick={() => onChange({ typewriterScroll: !prefs.typewriterScroll })}
                        aria-pressed={prefs.typewriterScroll}
                        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[#16171a] border border-[#33353a] hover:border-zinc-500 transition-colors"
                    >
                        <span>Typewriter scroll</span>
                        <span
                            className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded ${
                                prefs.typewriterScroll ? "bg-[#4c8aec]/20 text-[#60a5fa]" : "text-zinc-500"
                            }`}
                        >
                            {prefs.typewriterScroll ? "On" : "Off"}
                        </span>
                    </button>

                    <div className="pt-2 border-t border-[#33353a] space-y-2">
                        <button
                            type="button"
                            onClick={() => onChange({ grammarCheck: !prefs.grammarCheck })}
                            aria-pressed={prefs.grammarCheck}
                            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[#16171a] border border-[#33353a] hover:border-zinc-500 transition-colors"
                        >
                            <span>Grammar check (offline)</span>
                            <span
                                className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded ${
                                    prefs.grammarCheck ? "bg-[#4c8aec]/20 text-[#60a5fa]" : "text-zinc-500"
                                }`}
                            >
                                {prefs.grammarCheck ? "On" : "Off"}
                            </span>
                        </button>

                        {prefs.grammarCheck && (
                            <div>
                                <label
                                    htmlFor="stairway-grammar-dialect"
                                    className="block text-[10px] font-mono uppercase tracking-wider text-zinc-400 mb-1"
                                >
                                    English dialect
                                </label>
                                <div className="relative">
                                    <select
                                        id="stairway-grammar-dialect"
                                        value={prefs.grammarDialect}
                                        onChange={(e) => onChange({ grammarDialect: e.target.value as GrammarDialect })}
                                        className="w-full appearance-none pl-2.5 pr-7 py-1.5 bg-[#16171a] border border-[#33353a] rounded-lg text-xs text-zinc-100 focus:outline-none focus:border-[#4c8aec] cursor-pointer"
                                    >
                                        {GRAMMAR_DIALECTS.map((d) => (
                                            <option key={d.id} value={d.id} className="bg-[#16171a] text-zinc-100">
                                                {d.label}
                                            </option>
                                        ))}
                                    </select>
                                    <ChevronDown className="w-3.5 h-3.5 text-zinc-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
