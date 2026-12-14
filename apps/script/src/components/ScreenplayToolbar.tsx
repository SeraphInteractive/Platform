"use client";

import React, { useState, useEffect, useRef } from "react";
import Link from "next/link";
import type { Editor } from "@tiptap/react";
import {
    ArrowLeft,
    FileText,
    Layers,
    Columns,
    Download,
    Upload,
    Printer,
    Maximize2,
    Minimize2,
    Search,
    Command,
    Archive,
    History,
    ImagePlus,
    Menu,
    ChevronDown,
    Sun,
    Moon,
    Check,
    Loader2
} from "lucide-react";
import { useMenuKeyboard } from "@/hooks/useMenuKeyboard";
import { announce } from "@/lib/a11y";

export type ViewLayoutMode = "script" | "split" | "beatboard" | "outline";

interface ScreenplayToolbarProps {
    editor: Editor | null;
    scriptTitle: string;
    setScriptTitle: (title: string) => void;
    isSaving?: boolean;
    layoutMode: ViewLayoutMode;
    setLayoutMode: (mode: ViewLayoutMode) => void;
    isFocusMode: boolean;
    setIsFocusMode: (val: boolean) => void;
    isNavOpen: boolean;
    setIsNavOpen: (val: boolean) => void;
    isStashOpen: boolean;
    setIsStashOpen: (val: boolean) => void;
    isHistoryOpen: boolean;
    setIsHistoryOpen: (val: boolean) => void;
    isAdmin?: boolean;
    isReadOnly?: boolean;
    user?: any;
    onOpenInviteModal?: () => void;
    pageTheme?: "dark" | "light";
    onTogglePageTheme?: () => void;
    onOpenCommandPalette: () => void;
    onOpenFindReplace: () => void;
    onInsertImageModal: () => void;
    onExportPdf?: () => void;
    onExportFdx: () => void;
    onExportFountain: () => void;
    onImportFile: (e: React.ChangeEvent<HTMLInputElement>) => void;
}

export function ScreenplayToolbar({
    editor,
    scriptTitle,
    setScriptTitle,
    isSaving = false,
    layoutMode,
    setLayoutMode,
    isFocusMode,
    setIsFocusMode,
    isNavOpen,
    setIsNavOpen,
    isStashOpen,
    setIsStashOpen,
    isHistoryOpen,
    setIsHistoryOpen,
    isAdmin: propIsAdmin,
    isReadOnly = false,
    user,
    onOpenInviteModal,
    pageTheme = "dark",
    onTogglePageTheme,
    onOpenCommandPalette,
    onOpenFindReplace,
    onInsertImageModal,
    onExportPdf,
    onExportFdx,
    onExportFountain,
    onImportFile
}: ScreenplayToolbarProps) {
    const isAdmin = propIsAdmin ?? (user?.role === "admin" || user?.role === "super_admin");
    const [showExportMenu, setShowExportMenu] = useState(false);
    const [isEditingTitle, setIsEditingTitle] = useState(false);
    const exportButtonRef = useRef<HTMLButtonElement>(null);
    const exportMenuRef = useRef<HTMLDivElement>(null);
    const importInputRef = useRef<HTMLInputElement>(null);
    const titleButtonRef = useRef<HTMLButtonElement>(null);
    const lastSavedAnnouncementRef = useRef(0);

    useMenuKeyboard(exportMenuRef, showExportMenu, { onClose: () => setShowExportMenu(false), triggerRef: exportButtonRef });

    useEffect(() => {
        if (!showExportMenu) return;
        const handleOutside = () => setShowExportMenu(false);
        window.addEventListener("click", handleOutside);
        return () => window.removeEventListener("click", handleOutside);
    }, [showExportMenu]);

    // announce the save state now and then rather than on every keystroke, so screen reader users know work is kept
    useEffect(() => {
        if (isSaving || isReadOnly) return;
        const now = Date.now();
        if (now - lastSavedAnnouncementRef.current < 60_000) return;
        if (lastSavedAnnouncementRef.current !== 0) announce("All changes saved");
        lastSavedAnnouncementRef.current = now;
    }, [isSaving, isReadOnly]);

    const finishEditingTitle = () => {
        setIsEditingTitle(false);
        window.requestAnimationFrame(() => titleButtonRef.current?.focus());
    };

    const handlePrint = () => {
        if (typeof window !== "undefined") {
            window.print();
        }
    };

    if (isFocusMode) {
        return (
            <div className="no-print fixed top-3 right-5 z-40 opacity-75 hover:opacity-100 focus-within:opacity-100 transition-opacity select-none">
                <button
                    type="button"
                    onClick={() => setIsFocusMode(false)}
                    aria-label="Exit focus mode"
                    className="p-1.5 bg-[#16171a] hover:bg-[#25262a] border border-[#33353a] rounded-full text-zinc-300 shadow-xl"
                    title="Exit Focus Mode (F11 or Esc)"
                >
                    <Minimize2 className="w-4 h-4 text-[#60a5fa]" aria-hidden="true" />
                </button>
            </div>
        );
    }

    return (
        <header className="no-print h-[42px] flex items-center justify-between px-2 sm:px-3 bg-[#16171a] border-b border-[#33353a] text-xs text-zinc-300 select-none shrink-0 z-30">
            {/* Left: Back to Dashboard, Outline Toggle & Title */}
            <div className="flex items-center gap-1 sm:gap-2 min-w-0">
                <Link
                    href="/"
                    aria-label="Back to Dashboard"
                    className="flex items-center justify-center min-w-6 min-h-6 p-1 sm:p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-[#25262a] rounded-lg transition-colors shrink-0"
                    title="Back to Dashboard"
                >
                    <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                </Link>

                <button
                    type="button"
                    onClick={() => setIsNavOpen(!isNavOpen)}
                    aria-label="Scenes outline"
                    aria-expanded={isNavOpen}
                    className={`flex items-center justify-center min-w-6 min-h-6 p-1 sm:p-1.5 rounded-lg transition-colors shrink-0 ${
                        isNavOpen
                            ? "bg-[#25262a] text-zinc-100 border border-[#33353a]"
                            : "text-zinc-400 hover:text-zinc-100 hover:bg-[#25262a]"
                    }`}
                    title="Toggle Scenes Outline (Cmd+B)"
                >
                    <Menu className="w-3.5 h-3.5" aria-hidden="true" />
                </button>

                <div className="flex items-center gap-1.5 min-w-0 truncate">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#2f6fd6] shrink-0" aria-hidden="true" />
                    {isEditingTitle ? (
                        <input
                            type="text"
                            aria-label="Script title"
                            value={scriptTitle}
                            autoFocus
                            onBlur={() => setIsEditingTitle(false)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === "Escape") {
                                    e.stopPropagation();
                                    finishEditingTitle();
                                }
                            }}
                            onChange={(e) => setScriptTitle(e.target.value)}
                            className="bg-[#27292c] border border-[#3e4044] rounded-lg px-2 py-0.5 text-xs text-zinc-100 font-medium focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] focus:border-[#4c8aec] max-w-[120px] sm:max-w-[200px]"
                        />
                    ) : (
                        <h1 className="min-w-0 truncate font-medium text-zinc-200 tracking-wide text-xs">
                            {isReadOnly ? (
                                <span className="block truncate max-w-[110px] sm:max-w-[200px] md:max-w-[240px]" title={scriptTitle}>
                                    {scriptTitle}
                                </span>
                            ) : (
                                <button
                                    ref={titleButtonRef}
                                    type="button"
                                    onClick={() => setIsEditingTitle(true)}
                                    className="block truncate max-w-[110px] sm:max-w-[200px] md:max-w-[240px] min-h-6 text-left rounded hover:text-white cursor-pointer"
                                    title="Click to rename"
                                    aria-label={`${scriptTitle}, rename script`}
                                >
                                    {scriptTitle}
                                </button>
                            )}
                        </h1>
                    )}

                    {/* Small colourless save indicator (hidden when read-only) */}
                    {!isReadOnly && (
                        <div
                            className="hidden sm:flex items-center gap-1.5 px-1.5 py-0.5 text-zinc-400 font-mono text-[11px] select-none shrink-0"
                            title={isSaving ? "Saving changes..." : "Saved to local storage"}
                        >
                            {isSaving ? (
                                <Loader2 className="w-3 h-3 animate-spin text-zinc-400 shrink-0" aria-hidden="true" />
                            ) : (
                                <Check className="w-3 h-3 text-zinc-400 shrink-0" aria-hidden="true" />
                            )}
                            <span className="hidden md:inline" aria-hidden="true">
                                {isSaving ? "Saving..." : "Saved"}
                            </span>
                            <span className="sr-only">{isSaving ? "Saving changes" : "All changes saved"}</span>
                        </div>
                    )}
                </div>
            </div>

            {/* Center: Arc Studio Tabs (Script | Beats | Outline) */}
            <div role="group" aria-label="View" className="flex items-center gap-0.5 sm:gap-1 text-xs font-medium shrink-0">
                <button
                    type="button"
                    onClick={() => setLayoutMode("script")}
                    aria-pressed={layoutMode === "script"}
                    className={`min-h-6 px-2 sm:px-2.5 py-1 rounded transition-colors ${
                        layoutMode === "script"
                            ? "text-zinc-100 font-semibold border-b-2 border-[#4c8aec]"
                            : "text-zinc-400 hover:text-zinc-200"
                    }`}
                >
                    Script
                </button>

                <button
                    type="button"
                    onClick={() => setLayoutMode("beatboard")}
                    aria-pressed={layoutMode === "beatboard"}
                    className={`hidden sm:inline-block min-h-6 px-2 sm:px-2.5 py-1 rounded transition-colors ${
                        layoutMode === "beatboard"
                            ? "text-zinc-100 font-semibold border-b-2 border-[#4c8aec]"
                            : "text-zinc-400 hover:text-zinc-200"
                    }`}
                >
                    Beats
                </button>

                <button
                    type="button"
                    onClick={() => setLayoutMode("outline")}
                    aria-pressed={layoutMode === "outline"}
                    className={`min-h-6 px-2 sm:px-2.5 py-1 rounded transition-colors ${
                        layoutMode === "outline"
                            ? "text-zinc-100 font-semibold border-b-2 border-[#4c8aec]"
                            : "text-zinc-400 hover:text-zinc-200"
                    }`}
                >
                    Outline
                </button>
            </div>

            {/* Right: Micro Tools (Zero Text Bloat) */}
            <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
                {/* Command Palette */}
                <button
                    type="button"
                    onClick={onOpenCommandPalette}
                    aria-label="Command palette"
                    aria-keyshortcuts="Control+K Meta+K"
                    className="hidden sm:flex p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-[#25262a] rounded-lg transition-colors"
                    title="Command Palette (Cmd+K)"
                >
                    <Command className="w-3.5 h-3.5" aria-hidden="true" />
                </button>

                {/* Find & Replace */}
                <button
                    type="button"
                    onClick={onOpenFindReplace}
                    aria-label="Find and replace"
                    aria-keyshortcuts="Control+F Meta+F"
                    className="flex items-center justify-center min-w-6 min-h-6 p-1 sm:p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-[#25262a] rounded-lg transition-colors"
                    title="Find and Replace (Cmd+F)"
                >
                    <Search className="w-3.5 h-3.5" aria-hidden="true" />
                </button>

                {/* In-script Storyboard Image Embed */}
                <button
                    type="button"
                    onClick={onInsertImageModal}
                    aria-label="Embed storyboard still"
                    className="hidden sm:flex p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-[#25262a] rounded-lg transition-colors"
                    title="Embed Storyboard Still / Concept Art"
                >
                    <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                </button>

                {/* Version History Drawer */}
                <button
                    type="button"
                    aria-label="Version history"
                    aria-expanded={isHistoryOpen}
                    onClick={() => {
                        setIsHistoryOpen(!isHistoryOpen);
                        if (isStashOpen) setIsStashOpen(false);
                    }}
                    className={`p-1.5 rounded-lg transition-colors ${
                        isHistoryOpen
                            ? "bg-[#25262a] text-zinc-100 border border-[#33353a]"
                            : "text-zinc-400 hover:text-zinc-100 hover:bg-[#25262a]"
                    }`}
                    title="Version History"
                >
                    <History className="w-3.5 h-3.5" aria-hidden="true" />
                </button>

                {/* The Stash Drawer */}
                <button
                    type="button"
                    aria-label="The Stash"
                    aria-expanded={isStashOpen}
                    onClick={() => {
                        setIsStashOpen(!isStashOpen);
                        if (isHistoryOpen) setIsHistoryOpen(false);
                    }}
                    className={`hidden md:flex p-1.5 rounded-lg transition-colors ${
                        isStashOpen
                            ? "bg-[#25262a] text-zinc-100 border border-[#33353a]"
                            : "text-zinc-400 hover:text-zinc-100 hover:bg-[#25262a]"
                    }`}
                    title="The Stash (Alt+Backspace)"
                >
                    <Archive className="w-3.5 h-3.5" aria-hidden="true" />
                </button>

                {/* Focus Mode */}
                <button
                    type="button"
                    onClick={() => setIsFocusMode(true)}
                    aria-label="Focus mode"
                    className="hidden md:flex p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-[#25262a] rounded-lg transition-colors"
                    title="Focus Mode (F11)"
                >
                    <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>

                {/* Page Theme Toggle (Light / Dark Pages) */}
                {onTogglePageTheme && (
                    <button
                        type="button"
                        onClick={onTogglePageTheme}
                        aria-label="Light page theme"
                        aria-pressed={pageTheme === "light"}
                        className={`p-1.5 rounded-lg transition-colors ${
                            pageTheme === "light"
                                ? "text-amber-400 bg-[#25262a] hover:bg-[#33353a]"
                                : "text-zinc-400 hover:text-zinc-100 hover:bg-[#25262a]"
                        }`}
                        title={pageTheme === "light" ? "Switch to Dark Page Theme" : "Switch to Light Page Theme"}
                    >
                        {pageTheme === "light" ? (
                            <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                            <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                    </button>
                )}

                {/* Export / Import Dropdown */}
                <div className="relative ml-1">
                    <button
                        ref={exportButtonRef}
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            setShowExportMenu(!showExportMenu);
                        }}
                        aria-label="Export and import"
                        aria-haspopup="menu"
                        aria-expanded={showExportMenu}
                        aria-controls={showExportMenu ? "toolbar-export-menu" : undefined}
                        className="flex items-center gap-1 min-h-6 px-2 py-1 bg-[#27292c] hover:bg-[#25262a] border border-[#33353a] rounded-lg text-zinc-300 transition-colors text-[11px]"
                        title="Export Screenplay"
                    >
                        <Download className="w-3 h-3 text-[#60a5fa]" aria-hidden="true" />
                        <ChevronDown className="w-2.5 h-2.5 text-zinc-400" aria-hidden="true" />
                    </button>

                    {showExportMenu && (
                        <div
                            ref={exportMenuRef}
                            id="toolbar-export-menu"
                            role="menu"
                            aria-label="Export and import"
                            onClick={(e) => e.stopPropagation()}
                            className="absolute right-0 top-8 z-40 w-44 bg-[#212326] border border-[#33353a] rounded-xl shadow-2xl p-1 text-xs space-y-0.5 animate-in fade-in"
                        >
                            <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                    if (onExportPdf) onExportPdf();
                                    setShowExportMenu(false);
                                }}
                                className="w-full px-2.5 py-1.5 text-left rounded-lg hover:bg-[#25262a] focus:bg-[#25262a] text-zinc-200"
                            >
                                Export PDF (.pdf)
                            </button>
                            <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                    onExportFdx();
                                    setShowExportMenu(false);
                                }}
                                className="w-full px-2.5 py-1.5 text-left rounded-lg hover:bg-[#25262a] focus:bg-[#25262a] text-zinc-200"
                            >
                                Final Draft (.fdx)
                            </button>
                            <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                    onExportFountain();
                                    setShowExportMenu(false);
                                }}
                                className="w-full px-2.5 py-1.5 text-left rounded-lg hover:bg-[#25262a] focus:bg-[#25262a] text-zinc-200"
                            >
                                Fountain (.fountain)
                            </button>
                            <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                    handlePrint();
                                    setShowExportMenu(false);
                                }}
                                className="w-full px-2.5 py-1.5 text-left rounded-lg hover:bg-[#25262a] focus:bg-[#25262a] text-zinc-200"
                            >
                                Print Screenplay
                            </button>
                            {isAdmin && (
                                <>
                                    <div role="separator" className="border-t border-[#33353a] my-1" />
                                    {/* real button that opens the hidden file input, so import works from the keyboard */}
                                    <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => importInputRef.current?.click()}
                                        className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-left rounded-lg hover:bg-[#25262a] focus:bg-[#25262a] text-zinc-200"
                                    >
                                        <Upload className="w-3 h-3 text-[#60a5fa]" aria-hidden="true" />
                                        <span>Import File…</span>
                                    </button>
                                </>
                            )}
                        </div>
                    )}
                    {isAdmin && (
                        <input
                            ref={importInputRef}
                            type="file"
                            accept=".fdx,.fountain,.txt"
                            tabIndex={-1}
                            aria-hidden="true"
                            onChange={(e) => {
                                onImportFile(e);
                                const fileName = e.target.files?.[0]?.name;
                                if (fileName) announce(`Imported ${fileName}`);
                                e.target.value = "";
                                setShowExportMenu(false);
                            }}
                            className="hidden"
                        />
                    )}
                </div>

                {/* Invite Collaborator / Avatar matching Arc Studio */}
                {onOpenInviteModal && isAdmin && (
                    <button
                        type="button"
                        onClick={onOpenInviteModal}
                        aria-label="Invite collaborators"
                        className="relative p-0.5 rounded-full hover:ring-2 hover:ring-[#4c8aec]/50 transition-all ml-1 group cursor-pointer"
                        title="Invite collaborators to Studio"
                    >
                        {user?.avatarUrl ? (
                            <img src={user.avatarUrl} alt="" className="w-6 h-6 rounded-full object-cover" />
                        ) : (
                            <div
                                aria-hidden="true"
                                className="w-6 h-6 rounded-full bg-[#27292c] border border-[#3e4044] text-[#60a5fa] flex items-center justify-center font-bold text-[10px] uppercase"
                            >
                                {(user?.globalName || user?.username || "PS").slice(0, 2)}
                            </div>
                        )}
                        <span
                            aria-hidden="true"
                            className="absolute -bottom-0.5 -right-0.5 w-3 h-3 bg-[#2f6fd6] text-white rounded-full flex items-center justify-center text-[9px] font-bold border border-[#16171a]"
                        >
                            +
                        </span>
                    </button>
                )}
            </div>
        </header>
    );
}
