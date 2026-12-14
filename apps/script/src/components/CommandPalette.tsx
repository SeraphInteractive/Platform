"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import { Search, FileText, Download, Printer, Columns, Maximize2, Film, Sparkles, Sun, Moon, X, Keyboard, Menu } from "lucide-react";
import { Dialog } from "@/components/Dialog";

interface CommandItem {
    id: string;
    title: string;
    shortcut?: string;
    category: "Formatting" | "Navigation" | "Export & Files" | "View";
    icon: React.ReactNode;
    action: () => void;
}

interface CommandPaletteProps {
    isOpen: boolean;
    onClose: () => void;
    onSetElement: (type: string) => void;
    onInsertPageBreak?: () => void;
    onJumpToScene: (pos: number) => void;
    scenes: Array<{ slugline: string; pos: number; number: number }>;
    onExportPdf?: () => void;
    onExportFdx: () => void;
    onExportFountain: () => void;
    onPrintPdf: () => void;
    onTogglePageView: () => void;
    onToggleSplitView: () => void;
    onToggleFocusMode: () => void;
    pageTheme?: "dark" | "light";
    onTogglePageTheme?: () => void;
    onOpenFormattingMenu?: () => void;
}

export function CommandPalette({
    isOpen,
    onClose,
    onSetElement,
    onInsertPageBreak,
    onJumpToScene,
    scenes,
    onExportPdf,
    onExportFdx,
    onExportFountain,
    onPrintPdf,
    onTogglePageView,
    onToggleSplitView,
    onToggleFocusMode,
    pageTheme = "dark",
    onTogglePageTheme,
    onOpenFormattingMenu
}: CommandPaletteProps) {
    const [query, setQuery] = useState("");
    const [activeIndex, setActiveIndex] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLUListElement>(null);
    const baseId = useId();
    const listboxId = `${baseId}-list`;
    const titleId = `${baseId}-title`;

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
                e.preventDefault();
                if (isOpen) onClose();
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [isOpen, onClose]);

    // keep the highlighted option visible while moving through the list with the arrow keys
    useEffect(() => {
        listRef.current?.querySelector<HTMLElement>("[aria-selected='true']")?.scrollIntoView({ block: "nearest" });
    }, [activeIndex]);

    if (!isOpen) return null;

    const baseCommands: CommandItem[] = [
        {
            id: "elem-page-break",
            title: "Insert Page Break",
            shortcut: "⌘↵",
            category: "Formatting",
            icon: <FileText className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onInsertPageBreak?.();
                onClose();
            }
        },
        {
            id: "elem-scene",
            title: "Set to Scene Heading",
            shortcut: "⌘1",
            category: "Formatting",
            icon: <Film className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onSetElement("sceneHeading");
                onClose();
            }
        },
        {
            id: "elem-action",
            title: "Set to Action",
            shortcut: "⌘2",
            category: "Formatting",
            icon: <FileText className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onSetElement("action");
                onClose();
            }
        },
        {
            id: "elem-char",
            title: "Set to Character",
            shortcut: "⌘3",
            category: "Formatting",
            icon: <Sparkles className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onSetElement("character");
                onClose();
            }
        },
        {
            id: "elem-paren",
            title: "Set to Parenthetical",
            shortcut: "⌘4",
            category: "Formatting",
            icon: <FileText className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onSetElement("parenthetical");
                onClose();
            }
        },
        {
            id: "elem-dialogue",
            title: "Set to Dialogue",
            shortcut: "⌘5",
            category: "Formatting",
            icon: <FileText className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onSetElement("dialogue");
                onClose();
            }
        },
        {
            id: "elem-shot",
            title: "Set to Shot",
            shortcut: "⌘6",
            category: "Formatting",
            icon: <Film className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onSetElement("sceneHeading");
                onClose();
            }
        },
        {
            id: "elem-trans",
            title: "Set to Transition",
            shortcut: "⌘7",
            category: "Formatting",
            icon: <FileText className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onSetElement("transition");
                onClose();
            }
        },
        {
            id: "view-split",
            title: "Toggle Side-by-Side Outline View",
            category: "View",
            icon: <Columns className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onToggleSplitView();
                onClose();
            }
        },
        {
            id: "view-focus",
            title: "Toggle Zen Focus Mode",
            shortcut: "F11",
            category: "View",
            icon: <Maximize2 className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onToggleFocusMode();
                onClose();
            }
        },
        {
            id: "view-page",
            title: "Toggle Page View vs Continuous View",
            category: "View",
            icon: <FileText className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onTogglePageView();
                onClose();
            }
        },
        {
            id: "view-page-theme",
            title: pageTheme === "light" ? "Switch to Dark Page Theme" : "Switch to Light Page Theme",
            shortcut: "⌥T",
            category: "View",
            icon:
                pageTheme === "light" ? (
                    <Moon className="w-4 h-4 text-zinc-400" aria-hidden="true" />
                ) : (
                    <Sun className="w-4 h-4 text-zinc-400" aria-hidden="true" />
                ),
            action: () => {
                onTogglePageTheme?.();
                onClose();
            }
        },
        {
            id: "export-fdx",
            title: "Export Final Draft (.fdx)",
            category: "Export & Files",
            icon: <Download className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onExportFdx();
                onClose();
            }
        },
        {
            id: "export-fountain",
            title: "Export Fountain (.fountain)",
            category: "Export & Files",
            icon: <Download className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onExportFountain();
                onClose();
            }
        },
        {
            id: "export-pdf-direct",
            title: "Export PDF (.pdf)",
            shortcut: "⇧⌘E",
            category: "Export & Files",
            icon: <Download className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onExportPdf?.();
                onClose();
            }
        },
        {
            id: "export-pdf",
            title: "Print Screenplay",
            shortcut: "⌘P",
            category: "Export & Files",
            icon: <Printer className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onPrintPdf();
                onClose();
            }
        }
    ];

    baseCommands.push({
        id: "help-tab-focus",
        title: "Leave the editor with the keyboard: press Esc then Tab, or Ctrl+M to make Tab move focus",
        shortcut: "Esc Tab",
        category: "Navigation",
        icon: <Keyboard className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
        action: () => {
            onClose();
        }
    });
    if (onOpenFormattingMenu) {
        baseCommands.push({
            id: "view-formatting-menu",
            title: "Open block formatting menu (change element, move block up or down)",
            shortcut: "Ctrl+/",
            category: "Formatting",
            icon: <Menu className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
            action: () => {
                onClose();
                onOpenFormattingMenu();
            }
        });
    }

    // Dynamic scene search items
    const sceneCommands: CommandItem[] = scenes.map((s) => ({
        id: `scene-jump-${s.pos}`,
        title: `Jump to Scene ${s.number}: ${s.slugline}`,
        category: "Navigation",
        icon: <Film className="w-4 h-4 text-zinc-400" aria-hidden="true" />,
        action: () => {
            onJumpToScene(s.pos);
            onClose();
        }
    }));

    const allItems = [...baseCommands, ...sceneCommands];
    const filtered = allItems.filter(
        (item) => item.title.toLowerCase().includes(query.toLowerCase()) || item.category.toLowerCase().includes(query.toLowerCase())
    );

    const safeActiveIndex = filtered.length === 0 ? -1 : Math.min(activeIndex, filtered.length - 1);
    const activeItem = safeActiveIndex >= 0 ? filtered[safeActiveIndex] : undefined;
    const optionId = (id: string) => `${baseId}-opt-${id}`;

    const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (filtered.length === 0) return;
        if (e.key === "ArrowDown") {
            e.preventDefault();
            setActiveIndex((safeActiveIndex + 1) % filtered.length);
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActiveIndex((safeActiveIndex - 1 + filtered.length) % filtered.length);
        } else if (e.key === "Home" && e.ctrlKey) {
            e.preventDefault();
            setActiveIndex(0);
        } else if (e.key === "End" && e.ctrlKey) {
            e.preventDefault();
            setActiveIndex(filtered.length - 1);
        } else if (e.key === "Enter" && activeItem) {
            e.preventDefault();
            activeItem.action();
        }
    };

    return (
        <Dialog
            open={isOpen}
            onClose={onClose}
            labelledBy={titleId}
            initialFocus={inputRef}
            overlayClassName="bg-black/70 backdrop-blur-xs items-start pt-24 animate-in fade-in duration-100"
            className="max-w-xl bg-[#141721] border border-[#272d42] rounded-lg shadow-2xl overflow-hidden flex flex-col text-slate-200"
        >
            <h2 id={titleId} className="sr-only">
                Command palette
            </h2>
            <div className="flex items-center px-4 py-3 border-b border-[#272d42] bg-[#1b1f2e]">
                <Search className="w-4 h-4 text-slate-400 mr-3 shrink-0" aria-hidden="true" />
                <input
                    ref={inputRef}
                    id="commandQuery"
                    name="commandQuery"
                    type="text"
                    role="combobox"
                    aria-label="Search commands and scenes"
                    aria-expanded={filtered.length > 0}
                    aria-controls={listboxId}
                    aria-autocomplete="list"
                    aria-activedescendant={activeItem ? optionId(activeItem.id) : undefined}
                    autoComplete="off"
                    value={query}
                    onChange={(e) => {
                        setQuery(e.target.value);
                        setActiveIndex(0);
                    }}
                    onKeyDown={handleInputKeyDown}
                    placeholder="Type a command or scene name (e.g. Scene 2, Export FDX, Dialogue)..."
                    className="flex-1 min-w-0 bg-transparent text-sm text-slate-100 placeholder-slate-400 focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec]"
                />
                <button
                    type="button"
                    aria-label="Close"
                    onClick={onClose}
                    className="flex items-center justify-center min-w-6 min-h-6 p-1 text-slate-400 hover:text-slate-200 rounded"
                >
                    <X className="w-4 h-4" aria-hidden="true" />
                </button>
            </div>

            <div className="max-h-80 overflow-y-auto p-2">
                <ul ref={listRef} id={listboxId} role="listbox" aria-label="Commands and scenes" className="space-y-1">
                    {filtered.map((item, index) => {
                        const isActive = index === safeActiveIndex;
                        return (
                            <li
                                key={item.id}
                                id={optionId(item.id)}
                                role="option"
                                aria-selected={isActive}
                                onClick={item.action}
                                onMouseMove={() => {
                                    if (!isActive) setActiveIndex(index);
                                }}
                                className={`flex items-center justify-between gap-3 w-full px-3 py-2 text-xs rounded cursor-pointer transition-colors group text-left ${
                                    isActive ? "bg-[#252b40] outline outline-1 outline-[#4c8aec]" : "hover:bg-[#1b1f2e]"
                                }`}
                            >
                                <span className="flex items-center gap-3 min-w-0">
                                    <span className="shrink-0">{item.icon}</span>
                                    <span className="font-medium text-slate-200 group-hover:text-slate-100 break-words">{item.title}</span>
                                    <span className="text-[10px] text-slate-400 font-mono">[{item.category}]</span>
                                </span>
                                {item.shortcut && (
                                    <span className="text-[10px] font-mono text-slate-400 bg-[#0b0d13] px-1.5 py-0.5 rounded border border-[#272d42] shrink-0">
                                        {item.shortcut}
                                    </span>
                                )}
                            </li>
                        );
                    })}
                </ul>
                {filtered.length === 0 && (
                    <p role="status" className="p-6 text-center text-xs text-slate-400">
                        No matching commands or scenes found.
                    </p>
                )}
            </div>

            <div className="flex flex-wrap gap-x-4 gap-y-1 items-center justify-between px-4 py-2 border-t border-[#272d42] bg-[#0b0d13] text-[11px] font-mono text-slate-400">
                <span>Arrow keys to move, Enter to run</span>
                <span>Esc to close</span>
            </div>
        </Dialog>
    );
}
