"use client";

import React, { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Search, Replace, X } from "lucide-react";
import { restoreFocus } from "@/lib/a11y";

interface FindReplaceBarProps {
    editor: Editor | null;
    isOpen: boolean;
    onClose: () => void;
    drawerOffset?: boolean;
}

export function FindReplaceBar({ editor, isOpen, onClose, drawerOffset = false }: FindReplaceBarProps) {
    const [searchTerm, setSearchTerm] = useState("");
    const [replaceTerm, setReplaceTerm] = useState("");
    const [matchCase, setMatchCase] = useState(false);
    const [resultCount, setResultCount] = useState<number | null>(null);
    const [statusMessage, setStatusMessage] = useState("");
    const searchInputRef = useRef<HTMLInputElement>(null);

    // move focus into the find field when the bar opens and back to where it was (usually the editor) when it closes
    useEffect(() => {
        if (!isOpen) return;
        const previouslyFocused = document.activeElement;
        const frame = window.requestAnimationFrame(() => {
            searchInputRef.current?.focus();
            searchInputRef.current?.select();
        });
        return () => {
            window.cancelAnimationFrame(frame);
            const active = document.activeElement;
            if (!active || active === document.body || !active.isConnected) {
                restoreFocus(previouslyFocused);
            }
        };
    }, [isOpen]);

    if (!isOpen || !editor) return null;

    const handleSearch = () => {
        if (!searchTerm.trim()) {
            setResultCount(null);
            setStatusMessage("Enter text to find.");
            return;
        }

        let count = 0;
        const docText = editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n");
        const flags = matchCase ? "g" : "gi";
        const regex = new RegExp(searchTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
        const matches = docText.match(regex);
        count = matches ? matches.length : 0;
        setResultCount(count);
        setStatusMessage(count === 1 ? "1 match found" : `${count} matches found`);

        // select first occurrence if found
        if (count > 0) {
            let foundPos = -1;
            editor.state.doc.descendants((node, pos) => {
                if (foundPos !== -1 || !node.isText) return;
                const text = node.text || "";
                const idx = matchCase ? text.indexOf(searchTerm) : text.toLowerCase().indexOf(searchTerm.toLowerCase());
                if (idx !== -1) {
                    foundPos = pos + idx;
                }
            });

            if (foundPos !== -1) {
                editor
                    .chain()
                    .focus()
                    .setTextSelection({ from: foundPos, to: foundPos + searchTerm.length })
                    .run();
            }
        }
    };

    const handleReplaceCurrent = () => {
        if (!searchTerm.trim()) return;
        const { selection } = editor.state;
        const selectedText = editor.state.doc.textBetween(selection.from, selection.to);

        const matches = matchCase ? selectedText === searchTerm : selectedText.toLowerCase() === searchTerm.toLowerCase();

        if (matches) {
            editor.chain().focus().insertContentAt({ from: selection.from, to: selection.to }, replaceTerm).run();
            handleSearch();
        } else {
            handleSearch();
        }
    };

    const handleReplaceAll = () => {
        if (!searchTerm.trim()) return;
        const json = editor.getJSON();

        const replaceInNode = (node: any) => {
            if (node.text && typeof node.text === "string") {
                const flags = matchCase ? "g" : "gi";
                const regex = new RegExp(searchTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
                node.text = node.text.replace(regex, replaceTerm);
            }
            if (node.content && Array.isArray(node.content)) {
                node.content.forEach(replaceInNode);
            }
        };

        const docText = editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n");
        const replaced = docText.match(new RegExp(searchTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), matchCase ? "g" : "gi"))?.length ?? 0;
        replaceInNode(json);
        editor.commands.setContent(json);
        setResultCount(0);
        setStatusMessage(replaced === 1 ? "Replaced 1 match" : `Replaced ${replaced} matches`);
    };

    return (
        <div
            role="search"
            aria-label="Find and replace"
            onKeyDown={(e) => {
                if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    onClose();
                }
            }}
            className={`no-print absolute top-14 left-2 right-2 sm:left-auto ${
                drawerOffset ? "sm:right-84" : "sm:right-6"
            } z-30 flex flex-wrap items-center gap-2 p-2.5 bg-[#141620] border border-[#262938] rounded-lg shadow-2xl text-xs text-slate-200 animate-in fade-in slide-in-from-top-2`}
        >
            <div className="flex items-center gap-1.5 bg-[#0d0f15] px-2 py-1 rounded border border-[#262938] min-w-0 flex-1 sm:flex-none">
                <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                <input
                    ref={searchInputRef}
                    id="searchTerm"
                    name="searchTerm"
                    type="text"
                    aria-label="Find text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleSearch()}
                    placeholder="Find text..."
                    className="bg-transparent text-slate-100 placeholder-slate-400 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] w-full min-w-0 sm:w-36 text-xs"
                />
                <span role="status" aria-live="polite" className="text-[10px] font-mono text-slate-400 whitespace-nowrap">
                    {resultCount !== null ? `${resultCount} found` : ""}
                    <span className="sr-only">{statusMessage ? `, ${statusMessage}` : ""}</span>
                </span>
            </div>

            <div className="flex items-center gap-1.5 bg-[#0d0f15] px-2 py-1 rounded border border-[#262938] min-w-0 flex-1 sm:flex-none">
                <Replace className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                <input
                    id="replaceTerm"
                    name="replaceTerm"
                    type="text"
                    aria-label="Replace with"
                    value={replaceTerm}
                    onChange={(e) => setReplaceTerm(e.target.value)}
                    placeholder="Replace with..."
                    className="bg-transparent text-slate-100 placeholder-slate-400 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] w-full min-w-0 sm:w-36 text-xs"
                />
            </div>

            <div className="flex flex-wrap items-center gap-2">
                <button
                    type="button"
                    onClick={() => setMatchCase(!matchCase)}
                    aria-pressed={matchCase}
                    aria-label="Match case"
                    className={`min-h-6 px-2 py-1 rounded text-[10px] font-mono transition-colors ${
                        matchCase ? "bg-slate-200 text-slate-900 font-bold" : "text-slate-400 hover:text-slate-200 bg-[#1c1f2b]"
                    }`}
                    title="Match Case"
                >
                    Aa
                </button>

                <button
                    type="button"
                    onClick={handleSearch}
                    className="min-h-6 px-2.5 py-1 bg-[#1c1f2b] hover:bg-[#252a3a] text-slate-200 rounded font-medium transition-colors"
                >
                    Find
                </button>

                <button
                    type="button"
                    onClick={handleReplaceCurrent}
                    className="min-h-6 px-2.5 py-1 bg-[#1c1f2b] hover:bg-[#252a3a] text-slate-200 rounded font-medium transition-colors"
                >
                    Replace
                </button>

                <button
                    type="button"
                    onClick={handleReplaceAll}
                    aria-label="Replace all"
                    className="min-h-6 px-2.5 py-1 bg-slate-200 hover:bg-white text-slate-900 rounded font-semibold transition-colors"
                >
                    All
                </button>

                <button
                    type="button"
                    onClick={onClose}
                    className="flex items-center justify-center min-w-6 min-h-6 p-1 text-slate-400 hover:text-slate-200 rounded ml-1"
                    title="Close (ESC)"
                    aria-label="Close find and replace"
                >
                    <X className="w-4 h-4" aria-hidden="true" />
                </button>
            </div>
        </div>
    );
}
