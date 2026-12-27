"use client";

import React, { useState, useEffect, useRef } from "react";
import type { Editor } from "@tiptap/react";
import {
    MessageSquare,
    GitBranch,
    SlidersHorizontal,
    Volume2,
    Box,
    Hash,
    Link2,
    ChevronRight,
    Check,
    Copy,
    ArrowUp,
    ArrowDown
} from "lucide-react";
import { SCREENPLAY_ELEMENT_ITEMS } from "./ArcElementMenu";
import { getMenuItems, handleMenuArrowKeys } from "@/hooks/useMenuKeyboard";
import { announce, restoreFocus } from "@/lib/a11y";
import { moveCurrentBlock, setBlockToType } from "@/editor/extensions/ScreenplayKeymap";

export interface ArcFormattingMenuProps {
    editor: Editor | null;
    isOpen: boolean;
    onClose: () => void;
    onOpenBeatBoard?: () => void;
    onOpenComments?: () => void;
    onOpenMargins?: () => void;
    position?: { x: number; y: number } | null;
    align?: "dock" | "context" | "gutter";
    currentFormatting?: {
        alignment?: "left" | "center" | "right";
        spacingBefore?: number;
        lineHeight?: number;
    };
    onUpdateFormatting?: (formatting: { alignment?: "left" | "center" | "right"; spacingBefore?: number; lineHeight?: number }) => void;
}

type ActiveSubmenu = "none" | "element" | "alts" | "formatting";
type NestedSubmenu = "none" | "alignment" | "spacing" | "lineHeight";

const SUBMENU_CLASS =
    "absolute left-full ml-1 bg-[#1d1f21] border border-white/15 rounded-lg p-1 text-xs text-zinc-300 shadow-[rgba(10,10,10,0.5)_0px_1px_4px_0px,rgba(10,10,10,0.1)_0px_2px_4px_0px] space-y-0.5 animate-in fade-in duration-75 max-sm:static max-sm:ml-3 max-sm:mt-0.5 max-sm:w-auto max-sm:shadow-none";
const ITEM_CLASS =
    "flex items-center justify-between w-full min-h-[33px] px-2 rounded text-left hover:bg-[#25252b] focus:bg-[#282830] focus:text-white focus:outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4c8aec] text-zinc-300 transition-colors";
const KBD_CLASS = "px-1.5 py-0.5 rounded text-[10px] font-mono text-zinc-300 bg-[#282a30] leading-none select-none";

function Shortcut({ keys }: { keys: string[] }) {
    return (
        <span aria-hidden="true" className="flex items-center gap-1 shrink-0 ml-2">
            {keys.map((key) => (
                <span key={key} className={KBD_CLASS}>
                    {key}
                </span>
            ))}
        </span>
    );
}

export function ArcFormattingMenu({
    editor,
    isOpen,
    onClose,
    onOpenBeatBoard,
    onOpenComments,
    onOpenMargins,
    position,
    align = "dock",
    currentFormatting,
    onUpdateFormatting
}: ArcFormattingMenuProps) {
    const [activeSubmenu, setActiveSubmenu] = useState<ActiveSubmenu>("none");
    const [nestedSubmenu, setNestedSubmenu] = useState<NestedSubmenu>("none");
    const [copiedText, setCopiedText] = useState(false);
    const [copiedLink, setCopiedLink] = useState(false);
    const [isSpeaking, setIsSpeaking] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);
    // submenu whose first item should receive focus after it renders (keyboard opening)
    const pendingFocusRef = useRef<string | null>(null);

    useEffect(() => {
        if (!isOpen) {
            setActiveSubmenu("none");
            setNestedSubmenu("none");
            setCopiedText(false);
            setCopiedLink(false);
            return;
        }

        const previouslyFocused = document.activeElement;
        const frame = window.requestAnimationFrame(() => {
            const menu = menuRef.current;
            if (menu && !menu.contains(document.activeElement)) {
                getMenuItems(menu)[0]?.focus({ preventScroll: true });
            }
        });

        const handleOutsideClick = (e: MouseEvent) => {
            if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
                onClose();
            }
        };

        window.addEventListener("mousedown", handleOutsideClick);
        return () => {
            window.cancelAnimationFrame(frame);
            window.removeEventListener("mousedown", handleOutsideClick);
            // return focus to where the menu was opened from (editor or gutter handle) when it was lost with the menu
            const active = document.activeElement;
            if (!active || active === document.body || !active.isConnected) {
                restoreFocus(previouslyFocused);
            }
        };
    }, [isOpen, onClose]);

    // move focus into a submenu opened from the keyboard
    useEffect(() => {
        const pending = pendingFocusRef.current;
        if (!pending || !menuRef.current) return;
        const submenu = menuRef.current.querySelector<HTMLElement>(`[data-submenu='${pending}']`);
        if (!submenu) return;
        pendingFocusRef.current = null;
        const items = getMenuItems(submenu);
        (items.find((item) => item.getAttribute("aria-checked") === "true") ?? items[0])?.focus();
    }, [activeSubmenu, nestedSubmenu]);

    if (!isOpen || !editor) return null;

    const currentType = editor.state.selection.$from.parent.type.name;

    const setElementType = (type: string) => {
        setBlockToType(editor, type);
        editor.commands.focus();
        onClose();
    };

    const openSubmenu = (level: "top" | "nested", id: string, focusFirst: boolean) => {
        if (focusFirst) pendingFocusRef.current = id;
        if (level === "top") {
            setActiveSubmenu(id as ActiveSubmenu);
            setNestedSubmenu("none");
        } else {
            setNestedSubmenu(id as NestedSubmenu);
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const target = e.target as HTMLElement;
        const owningMenu = target.closest<HTMLElement>("[role='menu']");
        const submenuId = owningMenu?.dataset.submenu;

        if (e.key === "Escape" || (e.key === "ArrowLeft" && submenuId)) {
            e.preventDefault();
            e.stopPropagation();
            if (submenuId) {
                // close only this submenu level and return to its trigger
                const isNested = submenuId === "alignment" || submenuId === "spacing" || submenuId === "lineHeight";
                if (isNested) setNestedSubmenu("none");
                else setActiveSubmenu("none");
                menuRef.current?.querySelector<HTMLElement>(`[aria-controls='fmt-submenu-${submenuId}']`)?.focus();
            } else {
                onClose();
            }
            return;
        }

        if (e.key === "Tab") {
            onClose();
            return;
        }

        if ((e.key === "ArrowRight" || e.key === "Enter" || e.key === " ") && target.getAttribute("aria-haspopup") === "menu") {
            e.preventDefault();
            const id = target.dataset.opens;
            const level = target.dataset.level as "top" | "nested" | undefined;
            if (id && level) openSubmenu(level, id, true);
            return;
        }

        handleMenuArrowKeys(e);
    };

    const handleReadParagraph = () => {
        if (typeof window === "undefined" || !("speechSynthesis" in window)) return;

        if (isSpeaking) {
            window.speechSynthesis.cancel();
            setIsSpeaking(false);
            onClose();
            return;
        }

        const { from, to, empty } = editor.state.selection;
        let textToRead = "";
        if (!empty) {
            textToRead = editor.state.doc.textBetween(from, to, " ");
        } else {
            textToRead = editor.state.selection.$from.parent.textContent;
        }

        if (!textToRead.trim()) return;

        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(textToRead);
        utterance.rate = 1.0;
        utterance.onend = () => setIsSpeaking(false);
        utterance.onerror = () => setIsSpeaking(false);
        setIsSpeaking(true);
        window.speechSynthesis.speak(utterance);
        onClose();
    };

    const handleAddBeat = () => {
        if (onOpenBeatBoard) {
            onOpenBeatBoard();
        }
        onClose();
    };

    const handleOpenComments = () => {
        if (onOpenComments) {
            onOpenComments();
        }
        onClose();
    };

    const handleAddSceneNumber = () => {
        const { $from } = editor.state.selection;
        const parentNode = $from.parent;
        if (parentNode.type.name === "sceneHeading") {
            const currentNum = parentNode.attrs.sceneNumber;
            const newNum = currentNum ? null : "1";
            editor.chain().focus().updateAttributes("sceneHeading", { sceneNumber: newNum }).run();
        } else {
            editor.chain().focus().setNode("sceneHeading", { sceneNumber: "1" }).run();
        }
        onClose();
    };

    const handleMoveBlock = (direction: -1 | 1) => {
        editor.commands.focus();
        moveCurrentBlock(editor, direction);
        onClose();
    };

    const handleCopyText = async () => {
        if (typeof window === "undefined" || !editor) return;
        try {
            const { from, to, empty } = editor.state.selection;
            let textToCopy = "";
            if (!empty) {
                textToCopy = editor.state.doc.textBetween(from, to, "\n");
            } else {
                textToCopy = editor.state.selection.$from.parent.textContent;
            }
            if (!textToCopy) return;
            await navigator.clipboard.writeText(textToCopy);
            setCopiedText(true);
            announce("Text copied to clipboard");
            setTimeout(() => {
                setCopiedText(false);
                onClose();
            }, 700);
        } catch {
            onClose();
        }
    };

    const handleCopyLink = () => {
        if (typeof window === "undefined") return;
        try {
            void navigator.clipboard.writeText(window.location.href);
            setCopiedLink(true);
            announce("Link copied to clipboard");
            setTimeout(() => {
                setCopiedLink(false);
                onClose();
            }, 700);
        } catch {}
    };

    const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.userAgent);
    const cmdKey = isMac ? "⌘" : "Ctrl";
    const altKey = isMac ? "⌥" : "Alt";

    // positioning: gutter-anchored, context-anchored, or dock-anchored (kept inside the viewport)
    const style: React.CSSProperties =
        (align === "context" || align === "gutter") && position
            ? {
                  position: "fixed",
                  left: Math.max(8, Math.min(position.x, window.innerWidth - 260)),
                  top: Math.max(8, Math.min(position.y, window.innerHeight - 420)),
                  zIndex: 30000
              }
            : {
                  position: "absolute",
                  bottom: "48px",
                  left: "64px",
                  zIndex: 30000
              };

    // find current element item icon
    const currentItem = SCREENPLAY_ELEMENT_ITEMS.find((item) => item.id === currentType) || SCREENPLAY_ELEMENT_ITEMS[4];
    const ElementIcon = currentItem.icon;

    const alignment = currentFormatting?.alignment || "left";
    const spacingBefore = currentFormatting?.spacingBefore ?? 1;
    const lineHeight = currentFormatting?.lineHeight ?? 1;

    const closeSubmenusOnHover = () => {
        setActiveSubmenu("none");
        setNestedSubmenu("none");
    };

    // trigger for a submenu: opens on hover, click, enter, space and arrow right
    const renderSubmenuTrigger = (
        level: "top" | "nested",
        id: string,
        label: string,
        icon: React.ReactNode,
        isActive: boolean
    ): React.ReactNode => (
        <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={isActive}
            aria-controls={`fmt-submenu-${id}`}
            data-opens={id}
            data-level={level}
            onMouseEnter={() => openSubmenu(level, id, false)}
            onClick={(e) => openSubmenu(level, id, e.detail === 0)}
            className={`${ITEM_CLASS} ${isActive ? "bg-[#282830] text-white" : ""}`}
        >
            <span className="flex items-center gap-2 min-w-0">
                {icon}
                <span className="font-normal text-[12px] truncate">{label}</span>
            </span>
            <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0 max-sm:rotate-90" aria-hidden="true" />
        </button>
    );

    return (
        <div
            ref={menuRef}
            style={style}
            role="menu"
            aria-label="Formatting"
            onKeyDown={handleKeyDown}
            className="no-print w-[238px] max-w-[calc(100vw-1rem)] bg-[#1d1f21] border border-white/15 rounded-lg p-1 text-xs text-zinc-300 shadow-[rgba(10,10,10,0.5)_0px_1px_4px_0px,rgba(10,10,10,0.1)_0px_2px_4px_0px] select-none z-[30000] animate-in fade-in duration-75 max-sm:max-h-[calc(100dvh-1rem)] max-sm:overflow-y-auto"
        >
            <div className="relative" role="none">
                {/* 1. Change element */}
                {renderSubmenuTrigger(
                    "top",
                    "element",
                    "Change element",
                    <ElementIcon className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />,
                    activeSubmenu === "element"
                )}

                {activeSubmenu === "element" && (
                    <div
                        id="fmt-submenu-element"
                        role="menu"
                        aria-label="Change element"
                        data-submenu="element"
                        onMouseLeave={() => setActiveSubmenu("none")}
                        className={`${SUBMENU_CLASS} top-0 w-[210px] z-[30001]`}
                    >
                        {SCREENPLAY_ELEMENT_ITEMS.map((item) => {
                            const Icon = item.icon;
                            const isSelected = currentType === item.id;
                            return (
                                <button
                                    key={item.id}
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={isSelected}
                                    onClick={() => setElementType(item.targetNode)}
                                    className={`${ITEM_CLASS} group cursor-pointer ${isSelected ? "bg-[#282830] text-white font-medium" : "hover:text-white"}`}
                                >
                                    <span className="flex items-center gap-2 min-w-0">
                                        <Icon className="w-4 h-4 shrink-0 text-zinc-400 group-hover:text-zinc-200" aria-hidden="true" />
                                        <span className="text-[12px] truncate">{item.label}</span>
                                    </span>
                                    <Shortcut keys={[cmdKey, String(item.num)]} />
                                </button>
                            );
                        })}
                    </div>
                )}

                {/* 2. Alts */}
                {renderSubmenuTrigger(
                    "top",
                    "alts",
                    "Alts",
                    <GitBranch className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />,
                    activeSubmenu === "alts"
                )}

                {activeSubmenu === "alts" && (
                    <div
                        id="fmt-submenu-alts"
                        role="menu"
                        aria-label="Alts"
                        data-submenu="alts"
                        onMouseLeave={() => setActiveSubmenu("none")}
                        className={`${SUBMENU_CLASS} top-[34px] w-[200px] z-[30001]`}
                    >
                        <button type="button" role="menuitem" onClick={handleOpenComments} className={ITEM_CLASS}>
                            <span className="text-[12px]">Show Alts</span>
                        </button>
                        <button type="button" role="menuitem" onClick={handleOpenComments} className={ITEM_CLASS}>
                            <span className="text-[12px]">Save as Alt</span>
                            <Shortcut keys={[altKey, cmdKey, "A"]} />
                        </button>
                        <button type="button" role="menuitem" onClick={handleOpenComments} className={ITEM_CLASS}>
                            <span className="text-[12px]">Show History</span>
                            <Shortcut keys={[altKey, cmdKey, "H"]} />
                        </button>
                    </div>
                )}

                {/* 3. Formatting */}
                {renderSubmenuTrigger(
                    "top",
                    "formatting",
                    "Formatting",
                    <SlidersHorizontal className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />,
                    activeSubmenu === "formatting"
                )}

                {activeSubmenu === "formatting" && (
                    <div
                        id="fmt-submenu-formatting"
                        role="menu"
                        aria-label="Formatting options"
                        data-submenu="formatting"
                        onMouseLeave={() => {
                            setActiveSubmenu("none");
                            setNestedSubmenu("none");
                        }}
                        className={`${SUBMENU_CLASS} top-[68px] w-[200px] z-[30001]`}
                    >
                        <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                                if (onOpenMargins) onOpenMargins();
                                onClose();
                            }}
                            onMouseEnter={() => setNestedSubmenu("none")}
                            className={ITEM_CLASS}
                        >
                            <span className="text-[12px]">Margins</span>
                            <Shortcut keys={[altKey, cmdKey, "F"]} />
                        </button>

                        {renderSubmenuTrigger("nested", "alignment", "Alignment", null, nestedSubmenu === "alignment")}
                        {nestedSubmenu === "alignment" && (
                            <div
                                id="fmt-submenu-alignment"
                                role="menu"
                                aria-label="Alignment"
                                data-submenu="alignment"
                                className={`${SUBMENU_CLASS} top-[34px] w-[160px] z-[30002]`}
                            >
                                {(["left", "center", "right"] as const).map((alignVal) => (
                                    <button
                                        key={alignVal}
                                        type="button"
                                        role="menuitemradio"
                                        aria-checked={alignment === alignVal}
                                        onClick={() => {
                                            if (onUpdateFormatting) {
                                                onUpdateFormatting({ alignment: alignVal });
                                            }
                                            onClose();
                                        }}
                                        className={ITEM_CLASS}
                                    >
                                        <span className="flex items-center gap-2">
                                            {alignment === alignVal ? (
                                                <Check className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                                            ) : (
                                                <span className="w-3.5" />
                                            )}
                                            <span className="text-[12px] capitalize">{alignVal}</span>
                                        </span>
                                    </button>
                                ))}
                            </div>
                        )}

                        {renderSubmenuTrigger("nested", "spacing", "Spacing before", null, nestedSubmenu === "spacing")}
                        {nestedSubmenu === "spacing" && (
                            <div
                                id="fmt-submenu-spacing"
                                role="menu"
                                aria-label="Spacing before"
                                data-submenu="spacing"
                                className={`${SUBMENU_CLASS} top-[68px] w-[160px] z-[30002]`}
                            >
                                {[
                                    { label: "0 lines", value: 0 },
                                    { label: "1 line", value: 1 },
                                    { label: "1½ lines", value: 1.5 },
                                    { label: "2 lines", value: 2 }
                                ].map((sp) => (
                                    <button
                                        key={sp.label}
                                        type="button"
                                        role="menuitemradio"
                                        aria-checked={spacingBefore === sp.value}
                                        onClick={() => {
                                            if (onUpdateFormatting) {
                                                onUpdateFormatting({ spacingBefore: sp.value });
                                            }
                                            onClose();
                                        }}
                                        className={ITEM_CLASS}
                                    >
                                        <span className="flex items-center gap-2">
                                            {spacingBefore === sp.value ? (
                                                <Check className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                                            ) : (
                                                <span className="w-3.5" />
                                            )}
                                            <span className="text-[12px]">{sp.label}</span>
                                        </span>
                                    </button>
                                ))}
                            </div>
                        )}

                        {renderSubmenuTrigger("nested", "lineHeight", "Line Height", null, nestedSubmenu === "lineHeight")}
                        {nestedSubmenu === "lineHeight" && (
                            <div
                                id="fmt-submenu-lineHeight"
                                role="menu"
                                aria-label="Line height"
                                data-submenu="lineHeight"
                                className={`${SUBMENU_CLASS} top-[102px] w-[160px] z-[30002]`}
                            >
                                {[1, 1.25, 1.5, 1.75, 2].map((lh) => (
                                    <button
                                        key={lh}
                                        type="button"
                                        role="menuitemradio"
                                        aria-checked={lineHeight === lh}
                                        onClick={() => {
                                            if (onUpdateFormatting) {
                                                onUpdateFormatting({ lineHeight: lh });
                                            }
                                            onClose();
                                        }}
                                        className={ITEM_CLASS}
                                    >
                                        <span className="flex items-center gap-2">
                                            {lineHeight === lh ? (
                                                <Check className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                                            ) : (
                                                <span className="w-3.5" />
                                            )}
                                            <span className="text-[12px]">{lh}</span>
                                        </span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                <div role="separator" className="border-t border-white/10 my-1" />

                {/* move block: keyboard and single-pointer alternative to dragging the gutter handle */}
                <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleMoveBlock(-1)}
                    onMouseEnter={closeSubmenusOnHover}
                    className={ITEM_CLASS}
                >
                    <span className="flex items-center gap-2 min-w-0">
                        <ArrowUp className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
                        <span className="text-[12px] truncate">Move block up</span>
                    </span>
                    <Shortcut keys={[altKey, "⇧", "↑"]} />
                </button>
                <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleMoveBlock(1)}
                    onMouseEnter={closeSubmenusOnHover}
                    className={ITEM_CLASS}
                >
                    <span className="flex items-center gap-2 min-w-0">
                        <ArrowDown className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
                        <span className="text-[12px] truncate">Move block down</span>
                    </span>
                    <Shortcut keys={[altKey, "⇧", "↓"]} />
                </button>

                <div role="separator" className="border-t border-white/10 my-1" />

                {/* 4. Read paragraph */}
                <button
                    type="button"
                    role="menuitem"
                    onClick={handleReadParagraph}
                    onMouseEnter={closeSubmenusOnHover}
                    className={ITEM_CLASS}
                >
                    <span className="flex items-center gap-2 min-w-0">
                        <Volume2 className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
                        <span className="text-[12px] truncate">{isSpeaking ? "Stop reading" : "Read paragraph"}</span>
                    </span>
                    <Shortcut keys={[altKey, cmdKey, "R"]} />
                </button>

                {/* 5. Add beat */}
                <button type="button" role="menuitem" onClick={handleAddBeat} onMouseEnter={closeSubmenusOnHover} className={ITEM_CLASS}>
                    <span className="flex items-center gap-2 min-w-0">
                        <Box className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
                        <span className="text-[12px] truncate">Add beat</span>
                    </span>
                    <Shortcut keys={["⇧", cmdKey, "B"]} />
                </button>

                {/* 6. Comments */}
                <button
                    type="button"
                    role="menuitem"
                    onClick={handleOpenComments}
                    onMouseEnter={closeSubmenusOnHover}
                    className={ITEM_CLASS}
                >
                    <span className="flex items-center gap-2 min-w-0">
                        <MessageSquare className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
                        <span className="text-[12px] truncate">Comments</span>
                    </span>
                    <Shortcut keys={[altKey, cmdKey, "M"]} />
                </button>

                {/* 7. Add scene number */}
                <button
                    type="button"
                    role="menuitem"
                    onClick={handleAddSceneNumber}
                    onMouseEnter={closeSubmenusOnHover}
                    className={ITEM_CLASS}
                >
                    <span className="flex items-center gap-2 min-w-0">
                        <Hash className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
                        <span className="text-[12px] truncate">Add scene number</span>
                    </span>
                </button>

                {/* 8. Copy text */}
                <button type="button" role="menuitem" onClick={handleCopyText} onMouseEnter={closeSubmenusOnHover} className={ITEM_CLASS}>
                    <span className="flex items-center gap-2 min-w-0">
                        {copiedText ? (
                            <Check className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
                        ) : (
                            <Copy className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
                        )}
                        <span className="text-[12px] truncate">{copiedText ? "Copied!" : "Copy"}</span>
                    </span>
                    <Shortcut keys={[cmdKey, "C"]} />
                </button>

                {/* 9. Copy link */}
                <button type="button" role="menuitem" onClick={handleCopyLink} onMouseEnter={closeSubmenusOnHover} className={ITEM_CLASS}>
                    <span className="flex items-center gap-2 min-w-0">
                        {copiedLink ? (
                            <Check className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
                        ) : (
                            <Link2 className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
                        )}
                        <span className="text-[12px] truncate">{copiedLink ? "Link copied!" : "Copy link"}</span>
                    </span>
                </button>
            </div>
        </div>
    );
}
