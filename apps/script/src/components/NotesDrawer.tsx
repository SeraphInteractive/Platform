"use client";

import React, { useState, useEffect, useRef } from "react";
import { X, Upload, FileText } from "lucide-react";

interface NotesDrawerProps {
    scriptId: string | null;
    isOpen: boolean;
    onClose: () => void;
}

export function NotesDrawer({ scriptId, isOpen, onClose }: NotesDrawerProps) {
    const key = `stairway_notes_${scriptId || "default"}`;
    const fileKey = `stairway_notes_name_${scriptId || "default"}`;
    const [text, setText] = useState("");
    const [docName, setDocName] = useState("Beatmap / Notes");
    const fileRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (typeof window === "undefined") return;
        setText(window.localStorage.getItem(key) || "");
        setDocName(window.localStorage.getItem(fileKey) || "Beatmap / Notes");
    }, [key, fileKey]);

    const handleChange = (val: string) => {
        setText(val);
        try {
            window.localStorage.setItem(key, val);
        } catch {}
    };

    const handleLoadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const content = await file.text();
        setText(content);
        setDocName(file.name);
        try {
            window.localStorage.setItem(key, content);
            window.localStorage.setItem(fileKey, file.name);
        } catch {}
        e.target.value = "";
    };

    if (!isOpen) return null;

    return (
        <aside
            aria-label="Reference notes and beatmap"
            className="wd-drawer-right no-print w-80 lg:w-96 shrink-0 bg-[#16171a] border-l border-[#33353a] flex flex-col min-h-0 h-full z-20"
        >
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-[#33353a] shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                    <FileText className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" />
                    <span className="text-xs font-medium text-zinc-200 truncate">{docName}</span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                    <button
                        type="button"
                        onClick={() => fileRef.current?.click()}
                        title="Open local .md or .txt file"
                        aria-label="Open reference file"
                        className="p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-[#25262a] rounded-lg transition-colors"
                    >
                        <Upload className="w-3.5 h-3.5" />
                    </button>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close notes drawer"
                        className="p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-[#25262a] rounded-lg transition-colors"
                    >
                        <X className="w-3.5 h-3.5" />
                    </button>
                </div>
                <input ref={fileRef} type="file" accept=".md,.txt,.fountain" onChange={handleLoadFile} className="hidden" />
            </div>

            <textarea
                aria-label="Reference notes"
                value={text}
                onChange={(e) => handleChange(e.target.value)}
                spellCheck={false}
                className="flex-1 w-full bg-transparent text-zinc-200 text-xs font-mono leading-relaxed p-3 resize-none focus:outline-none"
            />
        </aside>
    );
}
