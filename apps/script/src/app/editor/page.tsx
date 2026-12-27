"use client";

import { useEffect, useMemo, useState, useCallback, useRef, Suspense } from "react";
import type React from "react";
import { useSearchParams } from "next/navigation";
import { useEditor, EditorContent } from "@tiptap/react";
import { Selection, TextSelection } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import CharacterCount from "@tiptap/extension-character-count";
import TextAlign from "@tiptap/extension-text-align";

import { SceneHeading, Action, Character, Dialogue, Parenthetical, Transition, Shot, ScriptImage, PageBreak } from "@/editor/nodes";
import { UnderlineMark, HighlightMark } from "@/editor/marks";
import { ScreenplayKeymap, setBlockToType } from "@/editor/extensions/ScreenplayKeymap";
import { ScreenplayPagination } from "@/editor/extensions/ScreenplayPagination";
import { HardBreakLeafText } from "@/editor/extensions/HardBreakLeafText";
import { ScreenplayTypingEnhancements, ScreenplayItalic } from "@/editor/extensions/ScreenplayTypingEnhancements";
import { AutoParentheses } from "@/editor/extensions/autoParentheses";
import { SceneNumbers } from "@/editor/extensions/SceneNumbers";
import {
    buildScriptIndex,
    collectScriptBlocks,
    emptyScriptIndex,
    isLocalSmartTypeUpdate,
    isNonLatinComposition,
    smartTypeKeyAction,
    smartTypeMove,
    suggestSmartType,
    type ScriptIndex
} from "@/editor/extensions/smartType";
import { extractScriptContext, COMMON_PREFIXES } from "@/editor/extensions/suggestions";
import { exportToFdx, parseFdx } from "@/editor/format/fdx";
import { exportToFountain, parseFountain } from "@/editor/format/fountain";
import { downloadPdfWithFonts } from "@/editor/format/pdf";

import { ScreenplayToolbar, type ViewLayoutMode } from "@/components/ScreenplayToolbar";
import { SceneNavigator, type SceneItem } from "@/components/SceneNavigator";
import { BeatBoard, applyRemoteBeatBoard, loadBeatBoard } from "@/components/BeatBoard";
import { OutlineView } from "@/components/OutlineView";
import { AutocompleteMenu, AUTOCOMPLETE_LIST_ID, autocompleteOptionId } from "@/components/AutocompleteMenu";
import { announce } from "@/lib/a11y";
import { CommandPalette } from "@/components/CommandPalette";
import { FindReplaceBar } from "@/components/FindReplaceBar";
import { ArcShortcutDock } from "@/components/ArcShortcutDock";
import { ArcFormattingMenu } from "@/components/ArcFormattingMenu";
import { ArcGutterHandle } from "@/components/ArcGutterHandle";
import { ArcMarginRuler, type MarginSettings } from "@/components/ArcMarginRuler";
import { ArcPasteHandler, parseScreenplayPlainText } from "@/editor/extensions/ArcPasteHandler";
import { ScriptStash, type StashItem } from "@/components/ScriptStash";
import { VersionHistoryDrawer, type VersionSnapshot } from "@/components/VersionHistoryDrawer";
import { TitlePage, type TitlePageData } from "@/components/TitlePage";
import { InsertImageDialog } from "@/components/InsertImageDialog";
import { MobileKeyboardToolbar } from "@/components/MobileKeyboardToolbar";
import { MobileFormatRail } from "@/components/MobileFormatRail";
import { StairwayLoader } from "@/components/StairwayLoader";
import { GrammarCheck, grammarPluginKey } from "@/editor/extensions/GrammarCheck";
import { GrammarPopover } from "@/components/GrammarPopover";
import { GrammarDrawer } from "@/components/GrammarDrawer";
import {
    HarperClient,
    applyAllGrammarFixes,
    applyGrammarSuggestion,
    buildLintableBlocks,
    collectDocCharacterNames,
    extractScriptWhitelist,
    isRangeInsideActiveWord,
    loadCustomDictionary,
    loadIgnoredLintsJson,
    saveCustomDictionary,
    saveIgnoredLintsJson,
    type GrammarIssue,
    type GrammarSuggestion
} from "@/lib/grammar";
import { NotesDrawer } from "@/components/NotesDrawer";
import { loadPrefs, savePrefs, getFontCss, DEFAULT_PREFS, type EditorPrefs } from "@/lib/prefs";
import { InviteUserModal } from "@/components/InviteUserModal";
import { AccessGuard, useStudioAuth, canAccessScript } from "@/components/AccessGuard";
import { getScriptById, updateScript, getStoredPageTheme, setStoredPageTheme, type PageTheme } from "@/lib/ScriptStorage";
import {
    SCRIPT_SYNC_TIMESTAMP_EVENT,
    ScriptApiClient,
    flushBeatBoardSync,
    isBeatBoardBusy,
    scheduleBeatBoardSync,
    subscribeToScriptEvents
} from "@/lib/ScriptApiClient";
import type { ScreenplayEventDto, ScreenplayVersionDto } from "@platform/contracts";

function toClientVersionSnapshot(dto: ScreenplayVersionDto): VersionSnapshot {
    return {
        id: dto.id,
        name: dto.name,
        timestamp: new Date(dto.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        isoDate: dto.createdAt,
        author: dto.user?.username || "Writer",
        avatarUrl: dto.user?.avatarUrl || null,
        wordCount: dto.wordCount,
        sceneCount: dto.sceneCount,
        content: dto.content
    };
}

const DEFAULT_SCRIPT_CONTENT = {
    type: "doc",
    content: [
        {
            type: "sceneHeading",
            content: [{ type: "text", text: "INT. SCENE - DAY" }]
        }
    ]
};

const DEFAULT_TITLE_PAGE: TitlePageData = {
    title: "UNTITLED SCREENPLAY",
    author: "",
    basedOn: "",
    contact: "",
    draftInfo: "",
    epigraph: ""
};

const STASH_STORAGE_KEY = "stairway_screenplay_stash_v1";
const VERSIONS_STORAGE_KEY = "stairway_screenplay_versions_v1";

function ScreenplayEditorContent() {
    const searchParams = useSearchParams();
    const scriptId = searchParams.get("id");
    const { user, isAdmin } = useStudioAuth();

    const [serverRole, setServerRole] = useState<"owner" | "editor" | "viewer" | null>(null);

    const userRole = useMemo(() => {
        if (isAdmin) return "admin";
        if (serverRole) return serverRole;
        const invite = user?.acceptedInvites?.find((i: any) => !i.scriptId || i.scriptId === scriptId);
        return invite?.role || (user?.isInvited ? "editor" : "viewer");
    }, [isAdmin, serverRole, user, scriptId]);

    const isReadOnly = !isAdmin && userRole === "viewer";
    const isReadOnlyRef = useRef(isReadOnly);
    useEffect(() => {
        isReadOnlyRef.current = isReadOnly;
    }, [isReadOnly]);

    const userRef = useRef(user);
    useEffect(() => {
        userRef.current = user;
    }, [user]);

    const [mounted, setMounted] = useState(false);
    const [layoutMode, setLayoutMode] = useState<ViewLayoutMode>("script");
    const [isPageView, setIsPageView] = useState(true);
    const [pageTheme, setPageTheme] = useState<PageTheme>("dark");
    const [isFocusMode, setIsFocusMode] = useState(false);
    const [isNavOpen, setIsNavOpen] = useState(true);
    useEffect(() => {
        const mq = window.matchMedia("(max-width: 767px)");
        if (mq.matches) {
            setIsNavOpen(false);
            // phones read cleanly in continuous reflow view; users can still toggle page view from the toolbar
            setIsPageView(false);
        }
        const onChange = (e: MediaQueryListEvent) => {
            if (e.matches) {
                setIsNavOpen(false);
            }
        };
        mq.addEventListener("change", onChange);
        return () => mq.removeEventListener("change", onChange);
    }, []);
    const [isStashOpen, setIsStashOpen] = useState(false);
    const [isHistoryOpen, setIsHistoryOpen] = useState(false);
    const [isNotesOpen, setIsNotesOpen] = useState(false);
    const [isGrammarOpen, setIsGrammarOpen] = useState(false);
    const [grammarIssues, setGrammarIssues] = useState<GrammarIssue[]>([]);
    const [grammarLoading, setGrammarLoading] = useState(false);
    const [grammarError, setGrammarError] = useState<string | null>(null);
    const [activeGrammar, setActiveGrammar] = useState<{ issue: GrammarIssue; rect: DOMRect } | null>(null);
    const [customWords, setCustomWords] = useState<string[]>([]);
    const [hasIgnoredGrammar, setHasIgnoredGrammar] = useState(false);
    const harperRef = useRef<HarperClient | null>(null);
    const grammarRunRef = useRef(0);
    const grammarTimerRef = useRef<number | null>(null);
    const lastTypedRef = useRef(0);
    const scheduleGrammarRef = useRef<(delayMs?: number) => void>(() => {});
    const onActivateGrammarRef = useRef<(issue: GrammarIssue, rect: DOMRect) => void>(() => {});
    const [prefs, setPrefs] = useState<EditorPrefs>(DEFAULT_PREFS);
    const zoomRef = useRef(DEFAULT_PREFS.zoom || 1);
    const scrollRef = useRef<HTMLElement>(null);
    const [insertImageOpen, setInsertImageOpen] = useState(false);
    const [isInviteOpen, setIsInviteOpen] = useState(false);
    const [scriptTitle, setScriptTitle] = useState("Untitled Screenplay");

    // WCAG 2.4.2: name the tab after the open screenplay
    useEffect(() => {
        document.title = `${scriptTitle} · Studio · Project Stairway`;
    }, [scriptTitle]);
    const [titlePageData, setTitlePageData] = useState<TitlePageData>(DEFAULT_TITLE_PAGE);

    useEffect(() => {
        const loaded = loadPrefs();
        setPrefs(loaded);
        zoomRef.current = loaded.zoom || 1;
    }, []);

    useEffect(() => {
        zoomRef.current = prefs.zoom || 1;
    }, [prefs.zoom]);

    // track mobile software keyboard via visualViewport and scale discrete page view to fit phones
    useEffect(() => {
        if (typeof window === "undefined") return;
        const root = document.documentElement;
        const updateViewportMetrics = () => {
            const vv = window.visualViewport;
            if (vv) {
                const inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
                root.style.setProperty("--vv-bottom", `${inset}px`);
            } else {
                root.style.setProperty("--vv-bottom", "0px");
            }
            const vw = window.innerWidth;
            const pagePx = 816; // 8.5in at 96dpi
            const scale = vw < 768 ? Math.min(1, Math.max(0.36, (vw - 24) / pagePx)) : 1;
            root.style.setProperty("--mobile-page-scale", scale.toFixed(4));
        };
        updateViewportMetrics();
        const vv = window.visualViewport;
        vv?.addEventListener("resize", updateViewportMetrics);
        vv?.addEventListener("scroll", updateViewportMetrics);
        window.addEventListener("resize", updateViewportMetrics);
        return () => {
            vv?.removeEventListener("resize", updateViewportMetrics);
            vv?.removeEventListener("scroll", updateViewportMetrics);
            window.removeEventListener("resize", updateViewportMetrics);
            root.style.removeProperty("--vv-bottom");
            root.style.removeProperty("--mobile-page-scale");
        };
    }, []);

    const handleChangePrefs = useCallback((patch: Partial<EditorPrefs>) => {
        setPrefs((prev) => {
            const next = { ...prev, ...patch };
            savePrefs(next);
            return next;
        });
    }, []);

    const handleTogglePageTheme = useCallback(() => {
        setPageTheme((prev) => {
            const next = prev === "light" ? "dark" : "light";
            setStoredPageTheme(next);
            return next;
        });
    }, []);

    const [scenes, setScenes] = useState<SceneItem[]>([]);
    const [characters, setCharacters] = useState<string[]>([]);
    const [wordCount, setWordCount] = useState(0);
    const [currentPage, setCurrentPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [scenePages, setScenePages] = useState<Record<number, number>>({});
    const [stashItems, setStashItems] = useState<StashItem[]>([]);
    const [versions, setVersions] = useState<VersionSnapshot[]>([]);
    const [activePreviewId, setActivePreviewId] = useState<string | null>(null);

    const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
    const [findReplaceOpen, setFindReplaceOpen] = useState(false);
    const [isContextMenuOpen, setIsContextMenuOpen] = useState(false);
    const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null);

    const [isMarginModeOpen, setIsMarginModeOpen] = useState(false);
    const [elementFormatting, setElementFormatting] = useState<Record<string, MarginSettings>>({
        sceneHeading: { left: 0, width: 6.0, right: 0, alignment: "left", spacingBefore: 2 },
        action: { left: 0, width: 6.0, right: 0, alignment: "left", spacingBefore: 0.75 },
        character: { left: 2.2, width: 3.5, right: 0.3, alignment: "left", spacingBefore: 1.1 },
        parenthetical: { left: 1.6, width: 2.8, right: 1.6, alignment: "left", spacingBefore: 0 },
        dialogue: { left: 1.0, width: 3.6, right: 1.4, alignment: "left", spacingBefore: 0 },
        shot: { left: 0, width: 6.0, right: 0, alignment: "left", spacingBefore: 1.0 },
        transition: { left: 4.0, width: 2.0, right: 0, alignment: "right", spacingBefore: 1.5 }
    });

    const defaultMargin: MarginSettings = {
        left: 0,
        width: 6.0,
        right: 0,
        alignment: "left",
        spacingBefore: 1
    };

    const getElementMargins = (nodeType: string): MarginSettings => {
        return elementFormatting[nodeType] || elementFormatting.dialogue || defaultMargin;
    };

    const [gutterPos, setGutterPos] = useState<{
        visible: boolean;
        nodeType: string;
        nodePos: number;
        top: number;
        left: number;
    }>({ visible: false, nodeType: "dialogue", nodePos: 0, top: 0, left: 0 });

    const [activeNodeInfo, setActiveNodeInfo] = useState<{
        pos: number;
        nodeType: string;
    } | null>(null);

    const [dropIndicator, setDropIndicator] = useState<{ top: number; left: number; width: number } | null>(null);
    const updateActiveBlockRef = useRef<(ed: any) => void>(() => {});

    const [suggestions, setSuggestions] = useState<string[]>([]);
    const [suggestionTitle, setSuggestionTitle] = useState("");
    const [showSuggestions, setShowSuggestions] = useState(false);
    const [suggestionIndex, setSuggestionIndex] = useState(0);
    const [suggestionCoords, setSuggestionCoords] = useState<{ top: number; left: number } | null>(null);

    const smartTypeIndexRef = useRef<ScriptIndex>(emptyScriptIndex());
    const smartTypeIndexBlockRef = useRef<number | null>(null);
    const smartTypeHiddenForRef = useRef<string | null>(null);
    const suggestionsStateRef = useRef<{
        isOpen: boolean;
        items: string[];
        index: number;
        title: string;
        from: number;
        requireNavigation: boolean;
        coords: { top: number; left: number } | null;
        userInteracted: boolean;
    }>({
        isOpen: false,
        items: [],
        index: 0,
        title: "",
        from: 0,
        requireNavigation: true,
        coords: null,
        userInteracted: false
    });

    const handleSelectSuggestionRef = useRef<(item: string, opts?: { advance?: boolean }) => void>(() => {});
    const analyzeScriptRef = useRef<(ed: any) => void>(() => {});
    const updateActiveSuggestionsRef = useRef<(ed: any) => void>(() => {});

    const lastSnapshotTime = useRef<number>(Date.now());
    const [isSaving, setIsSaving] = useState(false);
    const isSavingRef = useRef(false);
    const remoteSaveInFlightRef = useRef(false);
    const dirtyRef = useRef(false);
    const localEditSeqRef = useRef(0);
    const lastRemoteUpdatedAtRef = useRef<string | null>(null);
    const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const debouncedSaveRef = useRef<NodeJS.Timeout | null>(null);
    const debouncedPersistRef = useRef<NodeJS.Timeout | null>(null);
    const titlePageSaveRef = useRef<NodeJS.Timeout | null>(null);
    const titleSaveRef = useRef<NodeJS.Timeout | null>(null);
    const isComposingRef = useRef(false);
    const editorRef = useRef<any>(null);

    const triggerSaveIndicator = useCallback(() => {
        isSavingRef.current = true;
        setIsSaving(true);
        if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
        saveTimeoutRef.current = setTimeout(() => {
            isSavingRef.current = false;
            setIsSaving(false);
        }, 600);
    }, []);

    const scriptIdRef = useRef(scriptId);
    useEffect(() => {
        scriptIdRef.current = scriptId;
    }, [scriptId]);

    const currentStorageKey = useMemo(() => {
        return scriptId ? `stairway_script_doc_${scriptId}` : "stairway_screenplay_draft_v1";
    }, [scriptId]);

    const currentStorageKeyRef = useRef(currentStorageKey);
    useEffect(() => {
        currentStorageKeyRef.current = currentStorageKey;
    }, [currentStorageKey]);

    const isHydratedRef = useRef(false);
    const loadedScriptIdRef = useRef<string | null>(null);

    // sync script metadata when script id changes
    useEffect(() => {
        if (!scriptId) return;
        const doc = getScriptById(scriptId);
        if (doc) {
            setScriptTitle(doc.title);
            if (doc.titlePage) {
                setTitlePageData((prev) => ({
                    ...prev,
                    title: doc.titlePage?.title || doc.title || prev.title,
                    author: doc.titlePage?.author || doc.author || prev.author,
                    basedOn: doc.titlePage?.basedOn ?? prev.basedOn,
                    contact: doc.titlePage?.contact ?? prev.contact,
                    draftInfo: doc.titlePage?.draftInfo ?? prev.draftInfo,
                    epigraph: doc.titlePage?.epigraph ?? prev.epigraph
                }));
            } else {
                setTitlePageData((prev) => ({
                    ...prev,
                    title: doc.title,
                    author: doc.author || ""
                }));
            }
        }
    }, [scriptId]);

    const initialContent = useMemo(() => {
        if (typeof window === "undefined") return DEFAULT_SCRIPT_CONTENT;
        try {
            const key = scriptId ? `stairway_script_doc_${scriptId}` : "stairway_screenplay_draft_v1";
            const saved = localStorage.getItem(key);
            if (saved) {
                const parsed = JSON.parse(saved);
                if (parsed && typeof parsed === "object" && parsed.type === "doc" && Array.isArray(parsed.content)) {
                    return parsed;
                }
            }
        } catch {}
        return DEFAULT_SCRIPT_CONTENT;
    }, [scriptId]);

    const editor = useEditor({
        immediatelyRender: false,
        extensions: [
            StarterKit.configure({
                paragraph: false,
                heading: false,
                codeBlock: false,
                bulletList: false,
                orderedList: false,
                listItem: false,
                blockquote: false,
                horizontalRule: false,
                italic: false,
                underline: false,
                trailingNode: false
            }),
            ScreenplayItalic,
            UnderlineMark,
            HighlightMark,
            // keep Action first so ProseMirror's default block type is never sceneHeading
            Action,
            SceneHeading,
            Character,
            Dialogue,
            Parenthetical,
            Transition,
            Shot,
            ScriptImage,
            PageBreak,
            HardBreakLeafText,
            TextAlign.configure({
                types: ["sceneHeading", "action", "character", "parenthetical", "dialogue", "shot", "transition"]
            }),
            ScreenplayTypingEnhancements,
            AutoParentheses,
            SceneNumbers,
            ScreenplayPagination,
            ScreenplayKeymap,
            GrammarCheck.configure({
                onActivateIssue: (issue, rect) => onActivateGrammarRef.current(issue, rect)
            }),
            ArcPasteHandler,
            Placeholder.configure({
                placeholder: ({ node }) => {
                    if (node.type.name === "sceneHeading") return "INT. LOCATION - TIME";
                    if (node.type.name === "shot") return "ANGLE ON / SHOT DESCRIPTION";
                    if (node.type.name === "character") return "CHARACTER NAME";
                    if (node.type.name === "parenthetical") return "(direction)";
                    if (node.type.name === "dialogue") return "Dialogue...";
                    if (node.type.name === "transition") return "CUT TO:";
                    return "Action description...";
                }
            }),
            CharacterCount
        ],
        content: initialContent,
        editable: !isReadOnlyRef.current,
        editorProps: {
            attributes: {
                class: "screenplay-container focus:outline-none",
                role: "textbox",
                "aria-multiline": "true",
                "aria-label": "Screenplay",
                "aria-describedby": "screenplay-editor-help",
                spellcheck: "true",
                "data-gramm": "true",
                "data-gramm_editor": "true",
                "data-grammarly-editor": "true",
                "data-enable-grammarly": "true"
            },
            handleDOMEvents: {
                blur: () => {
                    if (suggestionsStateRef.current.isOpen) {
                        suggestionsStateRef.current.isOpen = false;
                        suggestionsStateRef.current.items = [];
                        suggestionsStateRef.current.userInteracted = false;
                        setShowSuggestions(false);
                    }
                    return false;
                },
                compositionstart: () => {
                    isComposingRef.current = true;
                    return false;
                },
                compositionend: () => {
                    isComposingRef.current = false;
                    return false;
                }
            },
            handleKeyDown: (_view, event) => {
                if (isNonLatinComposition(event.isComposing || event.keyCode === 229, event.key)) return false;
                if (suggestionsStateRef.current.isOpen && suggestionsStateRef.current.items.length > 0) {
                    const st = suggestionsStateRef.current;
                    const action = smartTypeKeyAction(st.requireNavigation, st.userInteracted, event.key, {
                        shift: event.shiftKey,
                        ctrl: event.ctrlKey,
                        meta: event.metaKey,
                        alt: event.altKey
                    });
                    if (action === "down" || action === "up") {
                        event.preventDefault();
                        const nextIdx = smartTypeMove(st.index, st.userInteracted, st.requireNavigation, action, st.items.length);
                        st.index = nextIdx;
                        st.userInteracted = true;
                        setSuggestionIndex(nextIdx);
                        return true;
                    }
                    if (action === "accept") {
                        const selectedItem = st.items[st.index];
                        if (selectedItem) {
                            event.preventDefault();
                            handleSelectSuggestionRef.current(selectedItem, { advance: event.key !== "Tab" });
                            return true;
                        }
                    }
                    if (action === "dismiss") {
                        event.preventDefault();
                        const ed = editorRef.current;
                        if (ed) smartTypeHiddenForRef.current = ed.state.selection.$from.parent.textContent;
                        st.isOpen = false;
                        st.userInteracted = false;
                        setShowSuggestions(false);
                        return true;
                    }
                    if (event.key === "Enter" || event.key === "Tab") {
                        st.isOpen = false;
                        st.userInteracted = false;
                        setShowSuggestions(false);
                    }
                }
                return false;
            }
        },
        onUpdate: ({ editor: ed, transaction }) => {
            if (isReadOnlyRef.current || !isHydratedRef.current) return;
            if (transaction.docChanged) {
                localEditSeqRef.current += 1;
                dirtyRef.current = true;
                lastTypedRef.current = Date.now();
            }
            triggerSaveIndicator();

            // convert action to scene heading immediately on slugline prefix
            try {
                const { selection } = ed.state;
                const parentNode = selection.$from.parent;
                if (parentNode.type.name === "action") {
                    const text = parentNode.textContent.trim().toUpperCase();
                    if (
                        text === "INT." ||
                        text === "EXT." ||
                        text === "INT./EXT." ||
                        text === "I/E." ||
                        text.startsWith("INT. ") ||
                        text.startsWith("EXT. ") ||
                        text.startsWith("INT./EXT. ") ||
                        text.startsWith("I/E. ")
                    ) {
                        const sceneHeadingType = ed.state.schema.nodes.sceneHeading;
                        if (sceneHeadingType) {
                            const tr = ed.state.tr;
                            tr.setBlockType(selection.$from.start(), selection.$from.end(), sceneHeadingType, {});
                            ed.view.dispatch(tr);
                            return;
                        }
                    }
                }
            } catch {}

            // debounce expensive json serialization, localStorage writes, and full-doc scans
            if (debouncedPersistRef.current) clearTimeout(debouncedPersistRef.current);
            debouncedPersistRef.current = setTimeout(() => {
                debouncedPersistRef.current = null;
                try {
                    const json = ed.getJSON();
                    const storageKey = currentStorageKeyRef.current;
                    localStorage.setItem(storageKey, JSON.stringify(json));

                    const words = ed.storage.characterCount?.words?.() || 0;
                    let detectedSceneCount = 0;
                    ed.state.doc.descendants((node) => {
                        if (node.type.name === "sceneHeading") detectedSceneCount++;
                    });

                    const activeId = scriptIdRef.current;
                    const editSeq = localEditSeqRef.current;
                    if (activeId) {
                        updateScript(activeId, {
                            wordCount: words,
                            sceneCount: detectedSceneCount
                        });

                        if (debouncedSaveRef.current) clearTimeout(debouncedSaveRef.current);
                        debouncedSaveRef.current = setTimeout(async () => {
                            debouncedSaveRef.current = null;
                            remoteSaveInFlightRef.current = true;
                            try {
                                const saved = await ScriptApiClient.updateScript(activeId, {
                                    content: json,
                                    wordCount: words,
                                    sceneCount: detectedSceneCount
                                });
                                if (activeId === scriptIdRef.current) {
                                    if (saved?.updatedAt) {
                                        lastRemoteUpdatedAtRef.current = saved.updatedAt;
                                    }
                                    if (editSeq === localEditSeqRef.current) {
                                        dirtyRef.current = false;
                                    }
                                }
                            } catch {
                                // keep dirtyRef true so background poll never reverts unsaved edits
                            } finally {
                                remoteSaveInFlightRef.current = false;
                            }
                        }, 800);
                    }

                    const now = Date.now();
                    if (now - lastSnapshotTime.current > 5 * 60 * 1000) {
                        lastSnapshotTime.current = now;
                        if (activeId) {
                            ScriptApiClient.createVersion(activeId, {
                                name: `Auto-save (${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})`,
                                content: json,
                                wordCount: words,
                                sceneCount: detectedSceneCount
                            })
                                .then(() => ScriptApiClient.listVersions(activeId))
                                .then((dtos) => setVersions(dtos.map(toClientVersionSnapshot)))
                                .catch(() => {});
                        }
                    }
                } catch {}

                analyzeScriptRef.current(ed);
            }, 350);

            const sel = ed.state.selection;
            const blockStart = sel.$from.depth >= 1 ? sel.$from.before(1) : 0;
            const blockEnd = sel.$from.depth >= 1 ? sel.$from.after(1) : ed.state.doc.content.size;
            if (isLocalSmartTypeUpdate(transaction, blockStart, blockEnd)) {
                updateActiveSuggestionsRef.current(ed);
            }
            if (transaction.docChanged) {
                lastTypedRef.current = Date.now();
                scheduleGrammarRef.current(600);
            }
            updateActiveBlockRef.current(ed);
        },
        onSelectionUpdate: ({ editor: ed }) => {
            if (suggestionsStateRef.current.isOpen) {
                if (!ed.state.selection.empty || ed.state.selection.$from.parentOffset !== ed.state.selection.$from.parent.content.size) {
                    suggestionsStateRef.current.isOpen = false;
                    suggestionsStateRef.current.userInteracted = false;
                    setShowSuggestions(false);
                }
            }
            const pStorage = (ed.storage as any).screenplayPagination;
            if (pStorage) {
                setCurrentPage(pStorage.currentPage || 1);
            }
            updateActiveBlockRef.current(ed);
        }
    });

    useEffect(() => {
        if (editor) {
            editor.setEditable(!isReadOnly);
        }
    }, [editor, isReadOnly]);

    const analyzeScript = useCallback((ed: typeof editor) => {
        if (!ed) return;

        const pStorage = (ed.storage as any).screenplayPagination;
        const computedScenePages: Record<number, number> = pStorage?.scenePages || {};
        if (pStorage) {
            const nextTotal = pStorage.totalPages || 1;
            const nextCur = pStorage.currentPage || 1;
            setTotalPages((prev) => (prev === nextTotal ? prev : nextTotal));
            setCurrentPage((prev) => (prev === nextCur ? prev : nextCur));
            setScenePages((prev) => {
                const prevKeys = Object.keys(prev);
                const nextKeys = Object.keys(computedScenePages);
                if (prevKeys.length === nextKeys.length && nextKeys.every((k) => prev[Number(k)] === computedScenePages[Number(k)])) {
                    return prev;
                }
                return computedScenePages;
            });
        }

        const detectedScenes: SceneItem[] = [];
        let sceneCounter = 1;

        ed.state.doc.descendants((node, pos) => {
            if (node.type.name === "sceneHeading") {
                const slug = node.textContent.trim();
                // filter out bare prefixes that are not yet established scenes
                const normalized = slug.toUpperCase().replace(/\.$/, "");
                const isBarePrefix = COMMON_PREFIXES.map((p) => p.toUpperCase().replace(/\.$/, "")).includes(normalized);
                if (slug && !isBarePrefix) {
                    detectedScenes.push({
                        id: `scene-${pos}`,
                        number: sceneCounter++,
                        slugline: slug,
                        pos,
                        page: computedScenePages[pos] || 1
                    });
                }
            }
        });

        setScenes((prev) => {
            if (
                prev.length === detectedScenes.length &&
                prev.every((s, i) => {
                    const next = detectedScenes[i];
                    return next && s.id === next.id && s.slugline === next.slugline && s.page === next.page;
                })
            ) {
                return prev;
            }
            return detectedScenes;
        });
        const ctx = extractScriptContext(ed);
        setCharacters((prev) => {
            if (prev.length === ctx.characters.length && prev.every((c, i) => c === ctx.characters[i])) {
                return prev;
            }
            return ctx.characters;
        });
        const nextWords = ed.storage.characterCount?.words?.() || 0;
        setWordCount((prev) => (prev === nextWords ? prev : nextWords));

        const excludePos = ed.state.selection.$from.depth >= 1 ? ed.state.selection.$from.before(1) : null;
        smartTypeIndexRef.current = buildScriptIndex(collectScriptBlocks(ed.state.doc, excludePos));
        smartTypeIndexBlockRef.current = excludePos;
    }, []);

    const getCursorCoords = (ed: NonNullable<typeof editor>) => {
        try {
            const { selection } = ed.state;
            const coords = ed.view.coordsAtPos(selection.from);
            if (coords && coords.bottom > 0) {
                return {
                    top: coords.bottom + 6,
                    left: Math.max(20, coords.left)
                };
            }
            const dom = ed.view.nodeDOM(selection.$from.before(1)) as HTMLElement | null;
            if (dom && typeof dom.getBoundingClientRect === "function") {
                const rect = dom.getBoundingClientRect();
                return {
                    top: rect.bottom + 6,
                    left: Math.max(20, rect.left)
                };
            }
            return null;
        } catch {
            return null;
        }
    };

    const updateActiveSuggestions = useCallback((ed: typeof editor) => {
        if (!ed) return;
        const { selection } = ed.state;
        const { $from, empty } = selection;
        if (!empty) {
            if (suggestionsStateRef.current.isOpen) {
                suggestionsStateRef.current.isOpen = false;
                suggestionsStateRef.current.userInteracted = false;
                setShowSuggestions(false);
            }
            return;
        }
        const currentParent = $from.parent;
        const currentType = currentParent.type.name;
        const text = currentParent.textContent;

        if (isNonLatinComposition(isComposingRef.current, text)) {
            if (suggestionsStateRef.current.isOpen) {
                suggestionsStateRef.current.isOpen = false;
                suggestionsStateRef.current.userInteracted = false;
                setShowSuggestions(false);
            }
            return;
        }

        if (smartTypeHiddenForRef.current !== null) {
            if (smartTypeHiddenForRef.current === text) return;
            smartTypeHiddenForRef.current = null;
        }

        const blockPos = $from.depth >= 1 ? $from.before(1) : null;
        // rebuild index immediately on entering a new block so just-written characters/locations show up right away
        if (smartTypeIndexBlockRef.current !== blockPos) {
            smartTypeIndexRef.current = buildScriptIndex(collectScriptBlocks(ed.state.doc, blockPos));
            smartTypeIndexBlockRef.current = blockPos;
        }
        const index = smartTypeIndexRef.current;

        const result = suggestSmartType(currentType, text, $from.parentOffset, index);
        if (result) {
            const coords = getCursorCoords(ed);
            if (coords) {
                suggestionsStateRef.current = {
                    isOpen: true,
                    items: result.items,
                    index: 0,
                    title: result.title,
                    from: result.from,
                    requireNavigation: result.requireNavigation,
                    coords,
                    userInteracted: false
                };
                setSuggestions(result.items);
                setSuggestionTitle(result.title);
                setSuggestionIndex(0);
                setSuggestionCoords(coords);
                setShowSuggestions(true);
                return;
            }
        }

        suggestionsStateRef.current.isOpen = false;
        suggestionsStateRef.current.items = [];
        suggestionsStateRef.current.userInteracted = false;
        setShowSuggestions(false);
    }, []);

    // expose the autocomplete list to assistive technology: the editor points at the highlighted option
    // and the number of suggestions is announced when the list opens
    const suggestionCount = showSuggestions ? suggestions.length : 0;
    useEffect(() => {
        if (!editor || editor.isDestroyed) return;
        const dom = editor.view.dom;
        if (suggestionCount > 0) {
            dom.setAttribute("aria-controls", AUTOCOMPLETE_LIST_ID);
            dom.setAttribute("aria-activedescendant", autocompleteOptionId(suggestionIndex));
        } else {
            dom.removeAttribute("aria-controls");
            dom.removeAttribute("aria-activedescendant");
        }
    }, [editor, suggestionCount, suggestionIndex]);

    useEffect(() => {
        if (suggestionCount > 0) {
            announce(
                `${suggestionCount} ${suggestionCount === 1 ? "suggestion" : "suggestions"}. Up and down arrows to choose, Tab to accept, Escape to dismiss.`
            );
        }
    }, [suggestionCount]);

    useEffect(() => {
        if (!editor || editor.isDestroyed) return;
        editor.view.dom.setAttribute("aria-readonly", String(isReadOnly));
    }, [editor, isReadOnly]);

    const handleCloseSuggestions = useCallback(() => {
        suggestionsStateRef.current.isOpen = false;
        suggestionsStateRef.current.items = [];
        suggestionsStateRef.current.userInteracted = false;
        setShowSuggestions(false);
    }, []);

    const handleRepositionSuggestions = useCallback(() => {
        const ed = editorRef.current;
        if (!ed || !suggestionsStateRef.current.isOpen) return;
        const coords = getCursorCoords(ed);
        const vpHeight = window.visualViewport?.height ?? window.innerHeight;
        if (!coords || coords.top < 0 || coords.top > vpHeight) {
            suggestionsStateRef.current.isOpen = false;
            suggestionsStateRef.current.items = [];
            suggestionsStateRef.current.userInteracted = false;
            setShowSuggestions(false);
            return;
        }
        suggestionsStateRef.current.coords = coords;
        setSuggestionCoords(coords);
    }, []);

    const handleSelectSuggestion = useCallback(
        (item: string, opts?: { advance?: boolean }) => {
            if (!editor) return;
            const { state } = editor;
            const { $from } = state.selection;
            const parentNode = $from.parent;
            const currentType = parentNode.type.name;
            const start = $from.start();
            const end = $from.end();
            const fromOffset = Math.min(Math.max(0, suggestionsStateRef.current.from), parentNode.content.size);
            const replaceFrom = start + fromOffset;
            const acceptedTitle = suggestionsStateRef.current.title;
            const finalText = parentNode.textContent.slice(0, fromOffset) + item;
            smartTypeHiddenForRef.current = finalText;

            const shouldAdvance = opts?.advance ?? true;
            let advanceToType: string | undefined;
            let insertText = item;
            if (shouldAdvance && currentType === "character") {
                advanceToType = "dialogue";
            } else if (shouldAdvance && currentType === "sceneHeading" && acceptedTitle === "Time of Day") {
                advanceToType = "action";
            } else if (currentType === "sceneHeading" && acceptedTitle === "Location" && !item.endsWith(" ")) {
                insertText = `${item} - `;
                smartTypeHiddenForRef.current = parentNode.textContent.slice(0, fromOffset) + insertText;
            } else if (shouldAdvance && currentType === "transition") {
                advanceToType = "sceneHeading";
            }

            let tr = state.tr.replaceWith(replaceFrom, end, state.schema.text(insertText));
            const endPos = replaceFrom + insertText.length;
            if (advanceToType) {
                const targetType = state.schema.nodes[advanceToType];
                if (targetType) {
                    tr = tr.split(endPos, 1, [{ type: targetType, attrs: {} }]);
                    const nextInsidePos = Math.min(tr.doc.content.size, endPos + 2);
                    tr = tr.setSelection(Selection.near(tr.doc.resolve(nextInsidePos)));
                } else {
                    tr = tr.setSelection(TextSelection.create(tr.doc, endPos));
                }
            } else {
                tr = tr.setSelection(TextSelection.create(tr.doc, endPos));
            }
            editor.view.dispatch(tr.scrollIntoView());
            suggestionsStateRef.current.isOpen = false;
            suggestionsStateRef.current.userInteracted = false;
            setShowSuggestions(false);
        },
        [editor]
    );

    useEffect(() => {
        analyzeScriptRef.current = analyzeScript;
    }, [analyzeScript]);

    useEffect(() => {
        updateActiveSuggestionsRef.current = updateActiveSuggestions;
    }, [updateActiveSuggestions]);

    useEffect(() => {
        handleSelectSuggestionRef.current = handleSelectSuggestion;
    }, [handleSelectSuggestion]);

    useEffect(() => {
        editorRef.current = editor;
        if (typeof window !== "undefined") {
            (window as any).__screenplayEditor = editor;
        }
    }, [editor]);

    useEffect(() => {
        if (!editor) return;
        editor.setEditable(!isReadOnly);
    }, [editor, isReadOnly]);

    useEffect(() => {
        if (!editor || !prefs.typewriterScroll) return;
        let rafId: number | null = null;
        const syncScroll = () => {
            if (isComposingRef.current || !editor.state.selection.empty) return;
            if (rafId !== null) cancelAnimationFrame(rafId);
            rafId = requestAnimationFrame(() => {
                rafId = null;
                const scroller = scrollRef.current;
                if (!scroller || !editor.isFocused || isComposingRef.current || !editor.state.selection.empty) return;
                try {
                    const coords = editor.view.coordsAtPos(editor.state.selection.head);
                    const rect = scroller.getBoundingClientRect();
                    const targetY = rect.top + rect.height * 0.42;
                    const delta = coords.top - targetY;
                    if (Math.abs(delta) > 8) {
                        scroller.scrollTop += delta;
                    }
                } catch {}
            });
        };
        editor.on("selectionUpdate", syncScroll);
        return () => {
            if (rafId !== null) cancelAnimationFrame(rafId);
            editor.off("selectionUpdate", syncScroll);
        };
    }, [editor, prefs.typewriterScroll]);

    const scriptWhitelist = useMemo(() => extractScriptWhitelist(characters), [characters]);

    const pushGrammarIssuesToEditor = useCallback((ed: typeof editor, nextIssues: GrammarIssue[]) => {
        if (!ed || ed.isDestroyed) return;
        const tr = ed.state.tr.setMeta(grammarPluginKey, { issues: nextIssues }).setMeta("addToHistory", false);
        ed.view.dispatch(tr);
    }, []);

    const runGrammarCheck = useCallback(async () => {
        const ed = editorRef.current;
        const client = harperRef.current;
        if (!ed || ed.isDestroyed || !client || !prefs.grammarCheck || isReadOnlyRef.current) return;
        if (isComposingRef.current) {
            scheduleGrammarRef.current(500);
            return;
        }
        const runId = ++grammarRunRef.current;
        try {
            // read character names straight from the live doc so new cues are whitelisted before debounced React state updates
            const liveWhitelist = extractScriptWhitelist(collectDocCharacterNames(ed.state.doc));
            const liveCustom = loadCustomDictionary();
            await client.syncWords(liveWhitelist, liveCustom);

            const blocks = buildLintableBlocks(ed.state.doc);
            const allIssues = await client.lintBlocks(blocks);
            if (runId !== grammarRunRef.current || ed.isDestroyed) return;

            const allowedWords = new Set<string>([...liveWhitelist.map((w) => w.toLowerCase()), ...liveCustom.map((w) => w.toLowerCase())]);
            const filteredByDict = allIssues.filter((issue) => {
                if (issue.category !== "spelling") return true;
                return !allowedWords.has(issue.problemText.trim().toLowerCase());
            });

            const cursorPos = ed.state.selection.head;
            const activelyTyping = Date.now() - lastTypedRef.current < 1200;
            const visible = activelyTyping
                ? filteredByDict.filter((issue) => !isRangeInsideActiveWord(issue.from, issue.to, cursorPos, true))
                : filteredByDict;

            setGrammarIssues(visible);
            pushGrammarIssuesToEditor(ed, visible);

            // re-run once typing pause clears so the just-typed word gets checked cleanly
            if (activelyTyping && visible.length !== filteredByDict.length) {
                const remaining = Math.max(200, 1250 - (Date.now() - lastTypedRef.current));
                scheduleGrammarRef.current(remaining);
            }
        } catch (err) {
            if (runId !== grammarRunRef.current) return;
            setGrammarError(err instanceof Error ? err.message : "Offline grammar check failed.");
        }
    }, [prefs.grammarCheck, pushGrammarIssuesToEditor]);

    const scheduleGrammarCheck = useCallback(
        (delayMs = 550) => {
            if (grammarTimerRef.current !== null) window.clearTimeout(grammarTimerRef.current);
            grammarTimerRef.current = window.setTimeout(() => {
                grammarTimerRef.current = null;
                void runGrammarCheck();
            }, delayMs);
        },
        [runGrammarCheck]
    );

    useEffect(() => {
        scheduleGrammarRef.current = scheduleGrammarCheck;
    }, [scheduleGrammarCheck]);

    useEffect(() => {
        onActivateGrammarRef.current = (issue, rect) => {
            setActiveGrammar({ issue, rect });
        };
    }, []);

    useEffect(() => {
        const storedWords = loadCustomDictionary();
        setCustomWords(storedWords);
        setHasIgnoredGrammar(Boolean(loadIgnoredLintsJson()));
    }, []);

    // spin up dedicated Harper worker only when grammar check is enabled
    useEffect(() => {
        if (!editor || !mounted) return;
        if (!prefs.grammarCheck) {
            if (grammarTimerRef.current !== null) {
                window.clearTimeout(grammarTimerRef.current);
                grammarTimerRef.current = null;
            }
            grammarRunRef.current += 1;
            harperRef.current?.dispose();
            harperRef.current = null;
            setGrammarIssues([]);
            setGrammarLoading(false);
            setGrammarError(null);
            setActiveGrammar(null);
            pushGrammarIssuesToEditor(editor, []);
            return;
        }

        let cancelled = false;
        const client = new HarperClient();
        harperRef.current = client;
        setGrammarLoading(true);
        setGrammarError(null);

        client
            .init(prefs.grammarDialect, scriptWhitelist, loadCustomDictionary(), loadIgnoredLintsJson())
            .then(() => {
                if (cancelled) return;
                setGrammarLoading(false);
                scheduleGrammarCheck(150);
            })
            .catch((err) => {
                if (cancelled) return;
                setGrammarLoading(false);
                setGrammarError(err instanceof Error ? err.message : "Could not load offline grammar engine.");
            });

        return () => {
            cancelled = true;
            if (grammarTimerRef.current !== null) {
                window.clearTimeout(grammarTimerRef.current);
                grammarTimerRef.current = null;
            }
            client.dispose();
            if (harperRef.current === client) {
                harperRef.current = null;
            }
        };
        // dialect and wordlist changes are handled incrementally in the effect below
    }, [editor, mounted, prefs.grammarCheck]);

    useEffect(() => {
        const client = harperRef.current;
        if (!client || !prefs.grammarCheck) return;
        client
            .setDialect(prefs.grammarDialect)
            .then(() => scheduleGrammarCheck(120))
            .catch(() => {});
    }, [prefs.grammarDialect, prefs.grammarCheck, scheduleGrammarCheck]);

    useEffect(() => {
        const client = harperRef.current;
        if (!client || !prefs.grammarCheck) return;
        client
            .syncWords(scriptWhitelist, customWords)
            .then(() => scheduleGrammarCheck(150))
            .catch(() => {});
    }, [scriptWhitelist, customWords, prefs.grammarCheck, scheduleGrammarCheck]);

    const handleApplyGrammarSuggestion = useCallback(
        (issue: GrammarIssue, suggestion: GrammarSuggestion) => {
            if (!editor || isReadOnly) return;
            applyGrammarSuggestion(editor, issue, suggestion);
            setActiveGrammar(null);
            scheduleGrammarCheck(180);
        },
        [editor, isReadOnly, scheduleGrammarCheck]
    );

    const handleFixAllGrammar = useCallback(
        (issuesToFix: GrammarIssue[]) => {
            if (!editor || isReadOnly) return;
            applyAllGrammarFixes(editor, issuesToFix);
            setActiveGrammar(null);
            scheduleGrammarCheck(180);
        },
        [editor, isReadOnly, scheduleGrammarCheck]
    );

    const handleIgnoreGrammar = useCallback(
        async (issue: GrammarIssue) => {
            const client = harperRef.current;
            setActiveGrammar(null);
            if (!client) return;
            const json = await client.ignoreHash(issue.contextHash).catch(() => null);
            if (json !== null) {
                saveIgnoredLintsJson(json);
                setHasIgnoredGrammar(true);
            }
            scheduleGrammarCheck(80);
        },
        [scheduleGrammarCheck]
    );

    const handleAddCustomWord = useCallback((word: string) => {
        setActiveGrammar(null);
        setCustomWords((prev) => saveCustomDictionary([...prev, word]));
    }, []);

    const handleRemoveCustomWord = useCallback((word: string) => {
        setCustomWords((prev) => saveCustomDictionary(prev.filter((w) => w !== word)));
    }, []);

    const handleResetIgnoredGrammar = useCallback(async () => {
        const client = harperRef.current;
        saveIgnoredLintsJson(null);
        setHasIgnoredGrammar(false);
        if (client) {
            await client.clearIgnored().catch(() => {});
            scheduleGrammarCheck(120);
        }
    }, [scheduleGrammarCheck]);

    const handleJumpToGrammarIssue = useCallback(
        (issue: GrammarIssue) => {
            if (!editor || editor.isDestroyed) return;
            const maxPos = editor.state.doc.content.size;
            const from = Math.max(1, Math.min(issue.from, maxPos));
            const to = Math.max(from, Math.min(issue.to, maxPos));
            editor.chain().focus().setTextSelection({ from, to }).scrollIntoView().run();
        },
        [editor]
    );

    const grammarDotClass = useMemo(() => {
        if (grammarLoading) return "bg-zinc-400 animate-pulse";
        if (grammarError) return "bg-rose-500";
        if (grammarIssues.some((i) => i.category === "spelling")) return "bg-rose-400";
        if (grammarIssues.some((i) => i.category === "grammar")) return "bg-blue-400";
        if (grammarIssues.some((i) => i.category === "style")) return "bg-amber-400";
        return "bg-emerald-400";
    }, [grammarIssues, grammarLoading, grammarError]);

    // move selected text or current paragraph into the stash buffer
    const handleStashCut = useCallback(() => {
        if (isReadOnly || !editor) return;
        const { state } = editor;
        const { from, to, empty } = state.selection;

        let textToStash = "";
        let itemType: StashItem["type"] = "action";
        let characterName: string | undefined;

        if (!empty) {
            textToStash = state.doc.textBetween(from, to, " ");
            const parentNode = state.selection.$from.parent;
            itemType = parentNode.type.name as StashItem["type"];
            if (itemType === "character" || itemType === "dialogue") {
                characterName = parentNode.type.name === "character" ? textToStash : undefined;
            }
            editor.chain().focus().deleteRange({ from, to }).run();
        } else {
            const parent = state.selection.$from.parent;
            textToStash = parent.textContent.trim();
            if (!textToStash) return;
            itemType = parent.type.name as StashItem["type"];
            const start = state.selection.$from.start();
            const end = state.selection.$from.end();
            editor.chain().focus().deleteRange({ from: start, to: end }).run();
        }

        if (!textToStash.trim()) return;

        const newItem: StashItem = {
            id: `stash-${Date.now()}`,
            title: textToStash.slice(0, 32) + (textToStash.length > 32 ? "..." : ""),
            text: textToStash,
            type: itemType || "action",
            characterName,
            createdAt: "Just now"
        };

        setStashItems((prev) => {
            const updated = [newItem, ...prev];
            try {
                localStorage.setItem(STASH_STORAGE_KEY, JSON.stringify(updated));
            } catch {}
            return updated;
        });

        setIsStashOpen(true);
    }, [editor, isReadOnly]);

    // paste stashed item into editor at cursor
    const handleRestoreStashItem = useCallback(
        (item: StashItem) => {
            if (isReadOnly || !editor) return;
            // parse plain text into individual screenplay blocks to prevent formatting overrides
            const parsedNodes = parseScreenplayPlainText(item.text);
            if (parsedNodes && parsedNodes.length > 0) {
                editor.chain().focus().insertContent(parsedNodes).run();
            } else {
                editor
                    .chain()
                    .focus()
                    .insertContent({
                        type: item.type === "note" ? "action" : item.type,
                        content: [{ type: "text", text: item.text }]
                    })
                    .run();
            }
        },
        [editor, isReadOnly]
    );

    const handleDeleteStashItem = useCallback((id: string) => {
        setStashItems((prev) => {
            const updated = prev.filter((i) => i.id !== id);
            try {
                localStorage.setItem(STASH_STORAGE_KEY, JSON.stringify(updated));
            } catch {}
            return updated;
        });
    }, []);

    const handleAddManualStashNote = useCallback(
        (title: string, text: string) => {
            if (isReadOnly) return;
            const newItem: StashItem = {
                id: `stash-${Date.now()}`,
                title,
                text,
                type: "note",
                createdAt: "Just now"
            };
            setStashItems((prev) => {
                const updated = [newItem, ...prev];
                try {
                    localStorage.setItem(STASH_STORAGE_KEY, JSON.stringify(updated));
                } catch {}
                return updated;
            });
        },
        [isReadOnly]
    );

    // snapshot current canvas state to version history
    const handleCreateNamedVersion = useCallback(
        async (name: string) => {
            if (isReadOnly || !editor) return;
            const activeId = scriptIdRef.current;
            const currentJson = editor.getJSON();

            if (activeId) {
                try {
                    await ScriptApiClient.createVersion(activeId, {
                        name,
                        content: currentJson,
                        wordCount,
                        sceneCount: scenes.length
                    });
                    const dtos = await ScriptApiClient.listVersions(activeId);
                    setVersions(dtos.map(toClientVersionSnapshot));
                    return;
                } catch {}
            }

            // keep local offline fallback snapshots free of user profile metadata
            const snapshot: VersionSnapshot = {
                id: `milestone-${Date.now()}`,
                name,
                timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
                isoDate: new Date().toISOString(),
                author: "Local",
                avatarUrl: null,
                wordCount: wordCount,
                sceneCount: scenes.length,
                content: currentJson
            };

            setVersions((prev) => {
                const updated = [snapshot, ...prev];
                try {
                    localStorage.setItem(VERSIONS_STORAGE_KEY, JSON.stringify(updated));
                } catch {}
                return updated;
            });
        },
        [editor, wordCount, scenes.length, isReadOnly]
    );

    // restore canvas to selected historical version
    const handleRestoreVersion = useCallback(
        async (snapshot: VersionSnapshot) => {
            if (isReadOnly || !editor) return;
            const activeId = scriptIdRef.current;

            if (
                activeId &&
                !snapshot.id.startsWith("snap-") &&
                !snapshot.id.startsWith("auto-backup-") &&
                !snapshot.id.startsWith("milestone-")
            ) {
                try {
                    const restored = await ScriptApiClient.restoreVersion(activeId, snapshot.id);
                    editor.commands.setContent(restored.content as object, { emitUpdate: false });
                    localStorage.setItem(currentStorageKeyRef.current, JSON.stringify(restored.content));
                    lastRemoteUpdatedAtRef.current = restored.updatedAt ?? lastRemoteUpdatedAtRef.current;
                    dirtyRef.current = false;
                    setActivePreviewId(null);
                    setIsHistoryOpen(false);
                    analyzeScript(editor);
                    const dtos = await ScriptApiClient.listVersions(activeId);
                    setVersions(dtos.map(toClientVersionSnapshot));
                    return;
                } catch {}
            }

            const currentJson = editor.getJSON();
            // keep local offline fallback backups free of user profile metadata
            const backup: VersionSnapshot = {
                id: `auto-backup-${Date.now()}`,
                name: `Pre-restore Backup (${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})`,
                timestamp: "Just now",
                isoDate: new Date().toISOString(),
                author: "Local",
                avatarUrl: null,
                wordCount: wordCount,
                sceneCount: scenes.length,
                content: currentJson
            };

            editor.commands.setContent(snapshot.content as object);
            setActivePreviewId(null);
            setIsHistoryOpen(false);
            analyzeScript(editor);

            setVersions((prev) => {
                const updated = [backup, ...prev];
                try {
                    localStorage.setItem(VERSIONS_STORAGE_KEY, JSON.stringify(updated));
                } catch {}
                return updated;
            });
        },
        [editor, wordCount, scenes.length, isReadOnly, analyzeScript]
    );

    const handlePreviewVersion = useCallback(
        (snapshot: VersionSnapshot | null) => {
            if (!editor) return;
            if (snapshot) {
                setActivePreviewId(snapshot.id);
                editor.commands.setContent(snapshot.content as object, { emitUpdate: false });
            } else {
                setActivePreviewId(null);
                try {
                    const storageKey = currentStorageKeyRef.current;
                    const saved = localStorage.getItem(storageKey);
                    if (saved) {
                        editor.commands.setContent(JSON.parse(saved), { emitUpdate: false });
                    }
                } catch {}
            }
        },
        [editor]
    );

    // embed storyboard still at cursor
    const handleInsertImage = useCallback(
        (src: string, caption?: string) => {
            if (isReadOnly || !editor) return;
            const { state } = editor;
            const { selection } = state;
            const parentNode = selection.$from.parent;
            const isEmpty = parentNode.isBlock && parentNode.textContent.trim().length === 0;
            const start = selection.$from.start();
            const end = selection.$from.end();

            const contentToInsert = [
                {
                    type: "scriptImage",
                    attrs: { src, caption: caption || "" }
                },
                {
                    type: "action",
                    content: []
                }
            ];

            if (isEmpty) {
                editor.chain().focus().deleteRange({ from: start, to: end }).insertContent(contentToInsert).run();
            } else {
                editor.chain().focus().insertContent(contentToInsert).run();
            }
        },
        [editor]
    );

    // keyboard way to open the block formatting menu (change element, move block) at the cursor
    const openFormattingMenuAtCursor = useCallback(() => {
        if (!editor || isReadOnly) return;
        let coords = { x: 120, y: 120 };
        try {
            const rect = editor.view.coordsAtPos(editor.state.selection.from);
            coords = { x: rect.left, y: rect.bottom + 6 };
        } catch {}
        setContextMenuPos(coords);
        setIsContextMenuOpen(true);
    }, [editor, isReadOnly]);

    useEffect(() => {
        const handleGlobalKey = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === "/") {
                e.preventDefault();
                openFormattingMenuAtCursor();
                return;
            }

            if (e.altKey && e.key === "Backspace") {
                e.preventDefault();
                handleStashCut();
                return;
            }

            if (e.altKey && e.key.toLowerCase() === "t") {
                e.preventDefault();
                handleTogglePageTheme();
                return;
            }

            if (e.altKey && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
                e.preventDefault();
                setIsMarginModeOpen((prev) => !prev);
                return;
            }

            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
                e.preventDefault();
                setFindReplaceOpen(true);
            } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
                e.preventDefault();
                setCommandPaletteOpen(true);
            } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
                e.preventDefault();
                setIsNavOpen((prev) => !prev);
            } else if (e.key === "F11") {
                e.preventDefault();
                setIsFocusMode((prev) => !prev);
            } else if (e.key === "Escape") {
                if (isMarginModeOpen) setIsMarginModeOpen(false);
                if (findReplaceOpen) setFindReplaceOpen(false);
                if (commandPaletteOpen) setCommandPaletteOpen(false);
                if (insertImageOpen) setInsertImageOpen(false);
                if (isFocusMode) setIsFocusMode(false);
            }
        };

        window.addEventListener("keydown", handleGlobalKey);
        return () => window.removeEventListener("keydown", handleGlobalKey);
    }, [
        findReplaceOpen,
        commandPaletteOpen,
        insertImageOpen,
        isFocusMode,
        handleStashCut,
        handleTogglePageTheme,
        openFormattingMenuAtCursor
    ]);

    // sync element formatting to css variables
    useEffect(() => {
        if (typeof document === "undefined") return;
        const root = document.documentElement;
        Object.entries(elementFormatting).forEach(([key, val]) => {
            const prefix = `--margin-${key.toLowerCase()}`;
            root.style.setProperty(`${prefix}-left`, `${val.left}in`);
            root.style.setProperty(`${prefix}-width`, `${val.width}in`);
            root.style.setProperty(`${prefix}-align`, val.alignment);
            root.style.setProperty(`${prefix}-spacing-before`, String(val.spacingBefore));
        });
    }, [elementFormatting]);

    const calculateGutterCoords = useCallback((element: HTMLElement) => {
        // exclude ProseMirror from closest search to anchor coordinates to the relative page container
        const pageSheet = element.closest(".screenplay-page-sheet, .screenplay-continuous-mode") as HTMLElement | null;
        if (!pageSheet) return null;

        const zoom = zoomRef.current || 1;
        const sheetRect = pageSheet.getBoundingClientRect();
        const domRect = element.getBoundingClientRect();
        const isContinuous = pageSheet.classList.contains("screenplay-continuous-mode");
        const proseMirror = pageSheet.querySelector(".ProseMirror") as HTMLElement | null;
        const textStartX = proseMirror ? (proseMirror.getBoundingClientRect().left - sheetRect.left) / zoom : isContinuous ? 80 : 144;
        const left = isContinuous ? Math.max(8, Math.round(textStartX - 72)) : Math.max(48, Math.round(textStartX - 88));

        // align with first line center for both single-line and multi-line blocks
        const unzoomedHeight = domRect.height / zoom;
        const lineOffset = unzoomedHeight > 28 ? -1 : Math.round((unzoomedHeight - 24) / 2);
        const top = (domRect.top - sheetRect.top) / zoom + lineOffset;

        return { top, left };
    }, []);

    const updateActiveBlock = useCallback(
        (ed: any) => {
            if (!ed || ed.isDestroyed) return;
            const { selection } = ed.state;
            const { $from } = selection;
            if ($from.depth < 1) return;

            const node = $from.node(1);
            const pos = $from.before(1);
            const nodeType = node.type.name;

            setActiveNodeInfo((prev) => (prev && prev.pos === pos && prev.nodeType === nodeType ? prev : { pos, nodeType }));

            try {
                // resolve dom element via domAtPos since standard block nodes lack NodeView instances
                const nodeDom = ed.view.nodeDOM(pos);
                const domAt = ed.view.domAtPos(selection.from);
                const targetEl = (domAt.node.nodeType === 1 ? domAt.node : domAt.node.parentElement) as HTMLElement | null;
                const blockDom = (
                    nodeDom instanceof HTMLElement ? nodeDom : targetEl?.closest(".screenplay-element")
                ) as HTMLElement | null;

                if (blockDom) {
                    document.querySelectorAll(".is-active-block").forEach((el) => {
                        if (el !== blockDom) el.classList.remove("is-active-block");
                    });
                    blockDom.classList.add("is-active-block");

                    const coords = calculateGutterCoords(blockDom);
                    if (coords) {
                        setGutterPos((prev) =>
                            prev.visible &&
                            prev.nodeType === nodeType &&
                            prev.nodePos === pos &&
                            Math.abs(prev.top - coords.top) < 1 &&
                            Math.abs(prev.left - coords.left) < 1
                                ? prev
                                : {
                                      visible: true,
                                      nodeType,
                                      nodePos: pos,
                                      top: coords.top,
                                      left: coords.left
                                  }
                        );
                    }
                }
            } catch {}
        },
        [calculateGutterCoords]
    );

    useEffect(() => {
        updateActiveBlockRef.current = updateActiveBlock;
    }, [updateActiveBlock]);

    const hoverRafRef = useRef<number | null>(null);
    const dragRafRef = useRef<number | null>(null);

    const handleEditorMouseMove = useCallback(
        (e: React.MouseEvent) => {
            const target = (e.target as HTMLElement).closest(".screenplay-element") as HTMLElement | null;
            if (!target || !editor) return;
            if (hoverRafRef.current !== null) cancelAnimationFrame(hoverRafRef.current);
            hoverRafRef.current = requestAnimationFrame(() => {
                hoverRafRef.current = null;
                try {
                    const pos = editor.view.posAtDOM(target, 0);
                    if (typeof pos !== "number" || pos < 0) return;

                    const $pos = editor.state.doc.resolve(pos);
                    const node = $pos.node(1) || $pos.parent;
                    const startPos = $pos.before(1);

                    const coords = calculateGutterCoords(target);
                    if (coords) {
                        setGutterPos((prev) =>
                            prev.visible &&
                            prev.nodeType === node.type.name &&
                            prev.nodePos === startPos &&
                            Math.abs(prev.top - coords.top) < 1 &&
                            Math.abs(prev.left - coords.left) < 1
                                ? prev
                                : {
                                      visible: true,
                                      nodeType: node.type.name,
                                      nodePos: startPos,
                                      top: coords.top,
                                      left: coords.left
                                  }
                        );
                    }
                } catch {}
            });
        },
        [editor, calculateGutterCoords]
    );

    const handleEditorMouseLeave = useCallback(() => {
        if (hoverRafRef.current !== null) {
            cancelAnimationFrame(hoverRafRef.current);
            hoverRafRef.current = null;
        }
        setGutterPos((prev) => (prev.visible ? { ...prev, visible: false } : prev));
    }, []);

    const handleMoveBlock = useCallback(
        (sourcePos: number, targetPos: number) => {
            if (!editor) return;
            const { doc } = editor.state;
            const sourceNode = doc.nodeAt(sourcePos);
            if (!sourceNode) return;

            const tr = editor.state.tr;
            tr.delete(sourcePos, sourcePos + sourceNode.nodeSize);
            const adjustedTarget = targetPos > sourcePos ? targetPos - sourceNode.nodeSize : targetPos;
            tr.insert(adjustedTarget, sourceNode);
            editor.view.dispatch(tr);
            setDropIndicator(null);
        },
        [editor]
    );

    const handleDragOver = useCallback(
        (e: React.DragEvent) => {
            if (!e.dataTransfer.types.includes("text/plain")) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";

            const target = (e.target as HTMLElement).closest(".screenplay-element") as HTMLElement | null;
            const clientY = e.clientY;
            if (target && editor) {
                if (dragRafRef.current !== null) cancelAnimationFrame(dragRafRef.current);
                dragRafRef.current = requestAnimationFrame(() => {
                    dragRafRef.current = null;
                    const zoom = zoomRef.current || 1;
                    const targetRect = target.getBoundingClientRect();
                    const pageSheet = target.closest(".screenplay-page-sheet, .screenplay-continuous-mode") as HTMLElement | null;
                    if (pageSheet) {
                        const sheetRect = pageSheet.getBoundingClientRect();
                        const isBottomHalf = clientY > targetRect.top + targetRect.height / 2;
                        const top = (isBottomHalf ? targetRect.bottom - sheetRect.top : targetRect.top - sheetRect.top) / zoom;

                        setDropIndicator({
                            top,
                            left: (targetRect.left - sheetRect.left) / zoom,
                            width: targetRect.width / zoom
                        });
                    }
                });
            }
        },
        [editor]
    );

    const handleDrop = useCallback(
        (e: React.DragEvent) => {
            const droppedFile = e.dataTransfer.files?.[0];
            if (droppedFile && /\.(fountain|fdx|txt)$/i.test(droppedFile.name) && editor && !isReadOnly) {
                e.preventDefault();
                droppedFile.text().then((content) => {
                    if (!content) return;
                    if (droppedFile.name.toLowerCase().endsWith(".fdx")) {
                        editor.commands.setContent(parseFdx(content));
                        setScriptTitle(droppedFile.name.replace(/\.fdx$/i, ""));
                    } else {
                        editor.commands.setContent(parseFountain(content));
                        setScriptTitle(droppedFile.name.replace(/\.(fountain|txt)$/i, ""));
                    }
                    announce(`Imported ${droppedFile.name}`);
                });
                return;
            }
            const data = e.dataTransfer.getData("text/plain");
            if (!data.startsWith("screenplay-node:") || !editor) return;
            e.preventDefault();

            const sourcePos = parseInt(data.replace("screenplay-node:", ""), 10);
            const target = (e.target as HTMLElement).closest(".screenplay-element") as HTMLElement | null;
            if (target) {
                const targetPos = editor.view.posAtDOM(target, 0);
                const $targetPos = editor.state.doc.resolve(targetPos);
                const targetRect = target.getBoundingClientRect();
                const isBottomHalf = e.clientY > targetRect.top + targetRect.height / 2;
                const insertPos = isBottomHalf ? $targetPos.after(1) : $targetPos.before(1);

                handleMoveBlock(sourcePos, insertPos);
            }
            setDropIndicator(null);
        },
        [editor, handleMoveBlock, isReadOnly]
    );

    // load initial script content from server or local draft on mount
    useEffect(() => {
        setMounted(true);
        setPageTheme(getStoredPageTheme());
        if (!editor) return;

        let isCancelled = false;

        async function initScript() {
            try {
                let targetScriptId = scriptId;

                // fallback to server screenplays or migrate local draft
                if (!targetScriptId) {
                    const serverScripts = await ScriptApiClient.listScripts().catch(() => []);
                    if (!isCancelled && serverScripts.length > 0 && serverScripts[0]) {
                        targetScriptId = serverScripts[0].id;
                        window.history.replaceState(null, "", `?id=${encodeURIComponent(targetScriptId)}`);
                    } else if (!isCancelled) {
                        if (!isAdmin) {
                            window.location.href = "/studio/script";
                            return;
                        }

                        // check if user has existing local draft to migrate
                        let localDraftJson: any = null;
                        try {
                            const saved = localStorage.getItem("stairway_screenplay_draft_v1");
                            if (saved) {
                                const parsed = JSON.parse(saved);
                                if (parsed?.type === "doc" && Array.isArray(parsed?.content) && parsed.content.length > 0) {
                                    localDraftJson = parsed;
                                }
                            }
                        } catch {}

                        try {
                            const created = await ScriptApiClient.createScript({
                                title: localDraftJson ? "Recovered Screenplay" : "Untitled Screenplay",
                                content: localDraftJson ?? undefined
                            });
                            if (!isCancelled && created) {
                                targetScriptId = created.id;
                                window.history.replaceState(null, "", `?id=${encodeURIComponent(targetScriptId)}`);
                            }
                        } catch {}
                    }
                }

                if (isCancelled) return;

                // fetch script and revision log from server
                if (targetScriptId) {
                    loadedScriptIdRef.current = targetScriptId;
                    try {
                        const script = await ScriptApiClient.getScript(targetScriptId);
                        if (!isCancelled && script) {
                            lastRemoteUpdatedAtRef.current = script.updatedAt ?? null;
                            dirtyRef.current = false;
                            setScriptTitle(script.title);
                            if (script.titlePage) {
                                const tp = script.titlePage as any;
                                setTitlePageData({
                                    title: tp?.title || script.title || DEFAULT_TITLE_PAGE.title,
                                    author: tp?.author ?? "",
                                    basedOn: tp?.basedOn ?? "",
                                    contact: tp?.contact ?? "",
                                    draftInfo: tp?.draftInfo ?? "",
                                    epigraph: tp?.epigraph ?? ""
                                });
                            } else {
                                setTitlePageData({
                                    ...DEFAULT_TITLE_PAGE,
                                    title: script.title || DEFAULT_TITLE_PAGE.title
                                });
                            }

                            if (script.content && typeof script.content === "object" && (script.content as any).type === "doc") {
                                editor?.commands.setContent(script.content as any, { emitUpdate: false });
                            }

                            if (script.userRole) {
                                setServerRole(script.userRole);
                            }

                            const effectiveReadOnly = !isAdmin && script.userRole === "viewer";
                            if (Array.isArray(script.beatBoard)) {
                                applyRemoteBeatBoard(targetScriptId, script.beatBoard);
                            } else if (script.beatBoard === null && !effectiveReadOnly) {
                                // backfill pre-sync local beats into postgres once
                                const localCols = loadBeatBoard(targetScriptId);
                                if (localCols.length > 0) {
                                    scheduleBeatBoardSync(targetScriptId, localCols);
                                }
                            }

                            const serverVersions = await ScriptApiClient.listVersions(targetScriptId).catch(() => []);
                            if (!isCancelled && serverVersions.length > 0) {
                                setVersions(serverVersions.map(toClientVersionSnapshot));
                            }
                        }
                    } catch {
                        if (!isAdmin) {
                            window.location.href = "/studio/script";
                            return;
                        }
                        const storageKey = `stairway_script_doc_${targetScriptId}`;
                        const saved = localStorage.getItem(storageKey) || localStorage.getItem("stairway_screenplay_draft_v1");
                        if (saved) {
                            try {
                                const parsed = JSON.parse(saved);
                                if (parsed?.type === "doc") {
                                    editor?.commands.setContent(parsed, { emitUpdate: false });
                                }
                            } catch {}
                        }
                    }
                } else {
                    if (!isAdmin) {
                        window.location.href = "/studio/script";
                        return;
                    }
                    const saved = localStorage.getItem("stairway_screenplay_draft_v1");
                    if (saved) {
                        try {
                            const parsed = JSON.parse(saved);
                            if (parsed?.type === "doc") {
                                editor?.commands.setContent(parsed, { emitUpdate: false });
                            }
                        } catch {}
                    }
                }

                if (!isCancelled) {
                    try {
                        const savedStash = localStorage.getItem(STASH_STORAGE_KEY);
                        if (savedStash) setStashItems(JSON.parse(savedStash));
                    } catch {}

                    isHydratedRef.current = true;
                    analyzeScript(editor);
                }
            } catch {
                isHydratedRef.current = true;
            }
        }

        void initScript();

        return () => {
            isCancelled = true;
        };
    }, [editor, scriptId, analyzeScript]);

    const applyRemoteContent = useCallback((ed: typeof editor, remoteDoc: any, remoteUpdatedAt?: string | null) => {
        if (!ed || !remoteDoc || typeof remoteDoc !== "object" || remoteDoc.type !== "doc") return;

        // never overwrite local state while edits are unsaved, saving, or within the idle grace window
        const isLocallyActive =
            dirtyRef.current ||
            remoteSaveInFlightRef.current ||
            debouncedPersistRef.current !== null ||
            debouncedSaveRef.current !== null ||
            isComposingRef.current ||
            Date.now() - lastTypedRef.current < 10_000;
        if (isLocallyActive) {
            return;
        }

        const currentDocJson = ed.getJSON();
        if (JSON.stringify(currentDocJson) === JSON.stringify(remoteDoc)) {
            if (remoteUpdatedAt) lastRemoteUpdatedAtRef.current = remoteUpdatedAt;
            return;
        }

        const { selection } = ed.state;
        const from = selection.from;
        const to = selection.to;
        const scrollContainer = scrollRef.current;
        const prevScroll = scrollContainer ? scrollContainer.scrollTop : window.scrollY;

        ed.commands.setContent(remoteDoc, { emitUpdate: false });
        if (remoteUpdatedAt) lastRemoteUpdatedAtRef.current = remoteUpdatedAt;

        const docSize = ed.state.doc.content.size;
        const safeFrom = Math.min(Math.max(1, from), docSize);
        const safeTo = Math.min(Math.max(1, to), docSize);
        try {
            ed.commands.setTextSelection({ from: safeFrom, to: safeTo });
        } catch {}

        if (scrollContainer) {
            scrollContainer.scrollTop = prevScroll;
        }

        const storageKey = currentStorageKeyRef.current;
        localStorage.setItem(storageKey, JSON.stringify(remoteDoc));
        analyzeScriptRef.current(ed);
    }, []);

    // live real-time collaborative autosync stream
    useEffect(() => {
        const activeId = scriptId;
        if (!activeId || !editor) return;

        const unsubscribe = subscribeToScriptEvents(activeId, (event: ScreenplayEventDto) => {
            if (event.scriptId !== activeId) return;
            // ignore echo from own keystrokes
            if (userRef.current?.id && event.userId === userRef.current.id) return;

            if (event.type === "script.updated") {
                if (titleSaveRef.current === null && event.title && event.title !== scriptTitle) {
                    setScriptTitle(event.title);
                }
                if (titlePageSaveRef.current === null && event.titlePage) {
                    const tp = event.titlePage as any;
                    setTitlePageData((prev) => ({
                        ...prev,
                        title: tp?.title || prev.title,
                        author: tp?.author ?? prev.author,
                        basedOn: tp?.basedOn ?? prev.basedOn,
                        contact: tp?.contact ?? prev.contact,
                        draftInfo: tp?.draftInfo ?? prev.draftInfo,
                        epigraph: tp?.epigraph ?? prev.epigraph
                    }));
                }
                if (event.content && typeof event.content === "object" && (event.content as any).type === "doc") {
                    applyRemoteContent(editor, event.content, event.updatedAt);
                }
                if (Array.isArray(event.beatBoard) && !isBeatBoardBusy(activeId)) {
                    applyRemoteBeatBoard(activeId, event.beatBoard);
                    if (event.updatedAt) {
                        lastRemoteUpdatedAtRef.current = event.updatedAt;
                    }
                }
            } else if (event.type === "script.version_created") {
                ScriptApiClient.listVersions(activeId)
                    .then((dtos) => setVersions(dtos.map(toClientVersionSnapshot)))
                    .catch(() => {});
            }
        });

        return () => {
            unsubscribe();
        };
    }, [scriptId, editor, scriptTitle, applyRemoteContent]);

    // keep pagination extension storage synced with page view and paper size
    useEffect(() => {
        if (!editor || editor.isDestroyed) return;
        const pStorage = (editor.storage as any).screenplayPagination;
        if (!pStorage) return;
        const paper = prefs.paperSize === "a4" ? "a4" : "letter";
        if (pStorage.isPageView === isPageView && pStorage.paperSize === paper) return;
        pStorage.isPageView = isPageView;
        pStorage.paperSize = paper;
        editor.view.dispatch(editor.state.tr.setMeta("screenplayLayoutChanged", true));
        analyzeScriptRef.current(editor);
    }, [editor, isPageView, prefs.paperSize]);

    // keep lastRemoteUpdatedAtRef aligned with debounced beat board saves
    useEffect(() => {
        const onRemoteTimestamp = (event: Event) => {
            const detail = (event as CustomEvent<{ scriptId?: string; updatedAt?: string }>).detail;
            if (detail?.scriptId && detail.scriptId === scriptIdRef.current && detail.updatedAt) {
                lastRemoteUpdatedAtRef.current = detail.updatedAt;
            }
        };
        window.addEventListener(SCRIPT_SYNC_TIMESTAMP_EVENT, onRemoteTimestamp);
        return () => window.removeEventListener(SCRIPT_SYNC_TIMESTAMP_EVENT, onRemoteTimestamp);
    }, []);

    // flush pending debounced local/remote saves before backgrounding or closing
    useEffect(() => {
        const flushPending = () => {
            const ed = editorRef.current;
            if (!ed || ed.isDestroyed || isReadOnlyRef.current || !isHydratedRef.current) return;
            const activeBeatId = scriptIdRef.current;
            if (activeBeatId) {
                void flushBeatBoardSync(activeBeatId);
            }
            const hadPending = debouncedPersistRef.current !== null || debouncedSaveRef.current !== null || dirtyRef.current;
            if (debouncedPersistRef.current) {
                clearTimeout(debouncedPersistRef.current);
                debouncedPersistRef.current = null;
            }
            if (debouncedSaveRef.current) {
                clearTimeout(debouncedSaveRef.current);
                debouncedSaveRef.current = null;
            }
            // skip pushing unchanged docs on background/close so an idle client never clobbers newer remote edits
            if (!hadPending) return;
            try {
                const json = ed.getJSON();
                localStorage.setItem(currentStorageKeyRef.current, JSON.stringify(json));
                const words = ed.storage.characterCount?.words?.() || 0;
                let detectedSceneCount = 0;
                ed.state.doc.descendants((node: any) => {
                    if (node.type.name === "sceneHeading") detectedSceneCount++;
                });
                const activeId = scriptIdRef.current;
                if (activeId) {
                    const editSeq = localEditSeqRef.current;
                    remoteSaveInFlightRef.current = true;
                    updateScript(activeId, { wordCount: words, sceneCount: detectedSceneCount });
                    ScriptApiClient.updateScript(activeId, {
                        content: json,
                        wordCount: words,
                        sceneCount: detectedSceneCount
                    })
                        .then((saved) => {
                            if (activeId === scriptIdRef.current) {
                                if (saved?.updatedAt) lastRemoteUpdatedAtRef.current = saved.updatedAt;
                                if (editSeq === localEditSeqRef.current) dirtyRef.current = false;
                            }
                        })
                        .catch(() => {})
                        .finally(() => {
                            remoteSaveInFlightRef.current = false;
                        });
                }
            } catch {}
        };
        const onVisibilityChange = () => {
            if (document.visibilityState === "hidden") flushPending();
        };
        document.addEventListener("visibilitychange", onVisibilityChange);
        window.addEventListener("pagehide", flushPending);
        return () => {
            document.removeEventListener("visibilitychange", onVisibilityChange);
            window.removeEventListener("pagehide", flushPending);
            flushPending();
        };
    }, []);

    // fallback background synchronization (only after user has been idle with no unsaved edits)
    useEffect(() => {
        const activeId = scriptId;
        if (!activeId || !editor) return;

        const isEditingBusy = () =>
            debouncedPersistRef.current !== null ||
            debouncedSaveRef.current !== null ||
            remoteSaveInFlightRef.current ||
            dirtyRef.current ||
            isSavingRef.current ||
            isComposingRef.current ||
            Date.now() - lastTypedRef.current < 10_000;

        const interval = setInterval(async () => {
            if (isEditingBusy() || document.visibilityState !== "visible") return;

            try {
                const script = await ScriptApiClient.getScript(activeId);
                if (!script || isEditingBusy()) return;

                if (script.updatedAt && lastRemoteUpdatedAtRef.current) {
                    const remoteMs = new Date(script.updatedAt).getTime();
                    const localMs = new Date(lastRemoteUpdatedAtRef.current).getTime();
                    if (Number.isFinite(remoteMs) && Number.isFinite(localMs) && remoteMs <= localMs) {
                        return;
                    }
                }

                if (titleSaveRef.current === null && script.title && script.title !== scriptTitle) {
                    setScriptTitle(script.title);
                }
                if (titlePageSaveRef.current === null && script.titlePage) {
                    const tp = script.titlePage as any;
                    setTitlePageData((prev) => ({
                        ...prev,
                        title: tp?.title || script.title || prev.title,
                        author: tp?.author ?? prev.author,
                        basedOn: tp?.basedOn ?? prev.basedOn,
                        contact: tp?.contact ?? prev.contact,
                        draftInfo: tp?.draftInfo ?? prev.draftInfo,
                        epigraph: tp?.epigraph ?? prev.epigraph
                    }));
                }
                if (script.content && typeof script.content === "object" && (script.content as any).type === "doc") {
                    applyRemoteContent(editor, script.content, script.updatedAt);
                }
                if (Array.isArray(script.beatBoard) && !isBeatBoardBusy(activeId)) {
                    applyRemoteBeatBoard(activeId, script.beatBoard);
                }
                if (script.updatedAt) {
                    lastRemoteUpdatedAtRef.current = script.updatedAt;
                }
            } catch {}
        }, 5000);

        return () => clearInterval(interval);
    }, [scriptId, editor, scriptTitle, applyRemoteContent]);

    const handleUpdateTitlePage = (updates: Partial<TitlePageData>) => {
        if (isReadOnly) return;
        const updated = { ...titlePageData, ...updates };
        setTitlePageData(updated);
        if (updates.title !== undefined && updates.title !== scriptTitle) {
            setScriptTitle(updates.title);
        }
        triggerSaveIndicator();
        const activeId = scriptIdRef.current;
        if (activeId) {
            updateScript(activeId, {
                title: updated.title,
                author: updated.author,
                titlePage: updated
            });
            if (titlePageSaveRef.current) clearTimeout(titlePageSaveRef.current);
            titlePageSaveRef.current = setTimeout(() => {
                titlePageSaveRef.current = null;
                ScriptApiClient.updateScript(activeId, {
                    title: updated.title,
                    titlePage: updated
                }).catch(() => {});
            }, 500);
        }
    };

    const handleSelectScene = (pos: number) => {
        if (!editor) return;
        const target = Math.min(pos + 1, editor.state.doc.content.size);
        editor.chain().focus().setTextSelection(target).scrollIntoView().run();
    };

    const handleDeleteScene = useCallback(
        (scenePos: number) => {
            if (isReadOnly || !editor) return;
            const { doc } = editor.state;
            let targetPos: number | null = null;
            let targetSize = 0;

            const directNode = doc.nodeAt(scenePos);
            if (directNode && directNode.type.name === "sceneHeading") {
                targetPos = scenePos;
                targetSize = directNode.nodeSize;
            } else {
                doc.descendants((n, p) => {
                    if (targetPos !== null) return false;
                    if (n.type.name === "sceneHeading" && (p === scenePos || Math.abs(p - scenePos) <= 2)) {
                        targetPos = p;
                        targetSize = n.nodeSize;
                        return false;
                    }
                });
            }

            if (targetPos !== null) {
                if (doc.childCount <= 1) {
                    editor.commands.setContent([{ type: "action", content: [] }]);
                } else {
                    const tr = editor.state.tr.delete(targetPos, targetPos + targetSize);
                    editor.view.dispatch(tr);
                }
                editor.commands.focus();
                analyzeScript(editor);
            }
        },
        [editor, analyzeScript, isReadOnly]
    );

    const handleAddScene = () => {
        if (isReadOnly || !editor) return;
        editor
            .chain()
            .focus()
            .insertContent([
                {
                    type: "sceneHeading",
                    content: [{ type: "text", text: "INT. NEW LOCATION - DAY" }]
                },
                {
                    type: "action",
                    content: [{ type: "text", text: "" }]
                }
            ])
            .run();
    };

    const handleInsertBeat = (title: string, synopsis: string) => {
        if (isReadOnly || !editor) return;
        editor
            .chain()
            .focus()
            .insertContent([
                {
                    type: "sceneHeading",
                    content: [{ type: "text", text: `INT. ${title.toUpperCase()} - CONTINUOUS` }]
                },
                {
                    type: "action",
                    content: [{ type: "text", text: synopsis }]
                }
            ])
            .run();
    };

    const handleExportPdf = () => {
        if (!editor) return;
        void downloadPdfWithFonts(editor.getJSON(), scriptTitle, titlePageData, {
            includeTitlePage: true,
            paperSize: prefs.paperSize
        });
    };

    const handleExportFdx = () => {
        if (!editor) return;
        const xml = exportToFdx(editor.getJSON(), scriptTitle, titlePageData.author);
        const blob = new Blob([xml], { type: "application/xml" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${scriptTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.fdx`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const handleExportFountain = () => {
        if (!editor) return;
        const text = exportToFountain(editor.getJSON(), scriptTitle, titlePageData.author);
        const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${scriptTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.fountain`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (isReadOnly) return;
        const file = e.target.files?.[0];
        if (!file || !editor) return;

        const reader = new FileReader();
        reader.onload = (event) => {
            const content = event.target?.result as string;
            if (!content) return;

            if (file.name.endsWith(".fdx")) {
                const json = parseFdx(content);
                editor.commands.setContent(json);
                setScriptTitle(file.name.replace(/\.fdx$/i, ""));
            } else {
                const json = parseFountain(content);
                editor.commands.setContent(json);
                setScriptTitle(file.name.replace(/\.(fountain|txt)$/i, ""));
            }
        };
        reader.readAsText(file);
    };

    const handleTitleChange = (newTitle: string) => {
        if (isReadOnly) return;
        setScriptTitle(newTitle);
        setTitlePageData((prev) => ({ ...prev, title: newTitle }));
        triggerSaveIndicator();
        const activeId = scriptIdRef.current;
        if (activeId) {
            updateScript(activeId, { title: newTitle });
            if (titleSaveRef.current) clearTimeout(titleSaveRef.current);
            titleSaveRef.current = setTimeout(() => {
                titleSaveRef.current = null;
                ScriptApiClient.updateScript(activeId, { title: newTitle }).catch(() => {});
            }, 500);
        }
    };

    if (!mounted) {
        return (
            <div className="flex flex-col items-center justify-center gap-3 min-h-dvh bg-[#1a1c1f] text-zinc-400 font-mono text-xs select-none">
                <StairwayLoader size="md" />
                <span>Initializing Studio...</span>
            </div>
        );
    }

    // verify authorization for individual screenplay if script id is provided
    const isPermittedScript = !scriptId || canAccessScript(user, scriptId);
    if (!isPermittedScript) {
        return (
            <div className="flex flex-col items-center justify-center min-h-screen bg-[#0e1015] p-6 text-center select-none text-zinc-300 font-mono">
                <div className="w-12 h-12 rounded-full bg-red-950/40 border border-red-500/30 flex items-center justify-center text-red-400 mb-4 font-semibold text-lg">
                    !
                </div>
                <h1 className="text-sm font-semibold tracking-wider text-zinc-200 uppercase mb-2">Access Restricted</h1>
                <p className="text-xs text-zinc-400 max-w-md mb-6 leading-relaxed">
                    You do not have access to this screenplay. Access to individual scripts requires an administrator role or an explicit
                    invite from the author.
                </p>
                <div className="flex items-center gap-3">
                    <a
                        href="/studio/script"
                        className="px-4 py-2 bg-[#1c1f2b] hover:bg-[#252a3a] border border-[#262933] hover:border-zinc-500 rounded text-xs text-zinc-200 transition-colors"
                    >
                        Return to Dashboard
                    </a>
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col h-dvh overflow-hidden bg-[#1a1c1f] script-editor-page">
            <p id="screenplay-editor-help" className="sr-only">
                Tab and Shift+Tab change the screenplay element. To leave the editor with the keyboard, press Escape then Tab, or press
                Control+M to make Tab move focus. Control+Slash opens the block menu; Alt+Shift+Up or Down moves the current block.
            </p>
            {/* Arc Studio Pure Minimalist Header */}
            <ScreenplayToolbar
                editor={editor}
                scriptTitle={scriptTitle}
                setScriptTitle={handleTitleChange}
                isSaving={isSaving}
                layoutMode={layoutMode}
                setLayoutMode={setLayoutMode}
                isFocusMode={isFocusMode}
                setIsFocusMode={setIsFocusMode}
                isNavOpen={isNavOpen}
                setIsNavOpen={setIsNavOpen}
                isStashOpen={isStashOpen}
                setIsStashOpen={setIsStashOpen}
                isHistoryOpen={isHistoryOpen}
                setIsHistoryOpen={setIsHistoryOpen}
                isAdmin={isAdmin}
                isReadOnly={isReadOnly}
                user={user}
                onOpenInviteModal={() => setIsInviteOpen(true)}
                isPageView={isPageView}
                onTogglePageView={() => setIsPageView((v) => !v)}
                pageTheme={pageTheme}
                onTogglePageTheme={handleTogglePageTheme}
                prefs={prefs}
                onChangePrefs={handleChangePrefs}
                isNotesOpen={isNotesOpen}
                onToggleNotes={() => setIsNotesOpen((v) => !v)}
                onOpenCommandPalette={() => setCommandPaletteOpen(true)}
                onOpenFindReplace={() => setFindReplaceOpen(true)}
                onInsertImageModal={() => setInsertImageOpen(true)}
                onExportPdf={handleExportPdf}
                onExportFdx={handleExportFdx}
                onExportFountain={handleExportFountain}
                onImportFile={handleImportFile}
            />

            <div className="flex flex-1 min-h-0 overflow-hidden relative">
                {/* Left Scenes Outline Navigator */}
                {!isFocusMode && layoutMode !== "beatboard" && layoutMode !== "outline" && (
                    <SceneNavigator
                        scenes={scenes}
                        characters={characters}
                        isOpen={isNavOpen}
                        setIsOpen={setIsNavOpen}
                        onSelectScene={handleSelectScene}
                        onAddScene={isReadOnly ? undefined : handleAddScene}
                        onDeleteScene={isReadOnly ? undefined : handleDeleteScene}
                        totalPages={totalPages}
                        scenePages={scenePages}
                    />
                )}

                {/* Center Main Stage */}
                {layoutMode === "outline" && !isFocusMode ? (
                    <main id="main" tabIndex={-1} className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden outline-none">
                        <OutlineView
                            scriptId={scriptId || undefined}
                            readOnly={isReadOnly}
                            onInsertBeatToScript={isReadOnly ? undefined : handleInsertBeat}
                            onJumpToScene={(slugline) => {
                                const matched = scenes.find((s) => s.slugline.toLowerCase() === slugline.toLowerCase());
                                setLayoutMode("script");
                                if (matched) setTimeout(() => handleSelectScene(matched.pos), 50);
                            }}
                            sceneHeadings={scenes.map((s) => s.slugline)}
                        />
                    </main>
                ) : layoutMode === "beatboard" && !isFocusMode ? (
                    <main id="main" tabIndex={-1} className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden outline-none">
                        <BeatBoard
                            scriptId={scriptId || undefined}
                            readOnly={isReadOnly}
                            onInsertBeatToScript={isReadOnly ? undefined : handleInsertBeat}
                            sceneHeadings={scenes.map((s) => s.slugline)}
                        />
                    </main>
                ) : layoutMode === "split" && !isFocusMode ? (
                    <div className="flex flex-1 min-w-0 min-h-0 overflow-hidden">
                        {/* Left half: Screenplay Canvas */}
                        <div className="flex-1 min-w-0 min-h-0 flex flex-col relative overflow-hidden bg-[#1a1c1f] border-r border-[#33353a]">
                            <main
                                ref={scrollRef}
                                id="main"
                                tabIndex={-1}
                                onDragOver={(e) => {
                                    if (e.dataTransfer.types.includes("Files")) e.preventDefault();
                                }}
                                onDrop={handleDrop}
                                onContextMenu={(e) => {
                                    // allow native context menu inside editor / touch sheets so OS Copy/Select All and spellcheck work
                                    const target = e.target as HTMLElement | null;
                                    const isTouch = window.matchMedia("(pointer: coarse)").matches;
                                    if (
                                        target?.closest(".ProseMirror") ||
                                        (isTouch && target?.closest(".screenplay-page-sheet, .screenplay-continuous-mode"))
                                    ) {
                                        return;
                                    }
                                    e.preventDefault();
                                    setContextMenuPos({ x: e.clientX, y: e.clientY });
                                    setIsContextMenuOpen(true);
                                }}
                                onScroll={() => {
                                    // skip synthetic scroll events on touch so Android/iOS selection handles stay anchored
                                    if (window.matchMedia("(pointer: coarse)").matches) return;
                                    window.dispatchEvent(new Event("scroll"));
                                    document.dispatchEvent(new Event("scroll"));
                                }}
                                style={{ scrollPaddingBottom: "calc(120px + var(--vv-bottom, 0px))" }}
                                className="flex-1 overflow-y-auto relative"
                            >
                                {isPageView ? (
                                    <div
                                        className={`screenplay-zoom-wrap flex flex-col items-center min-w-0 w-full md:min-w-fit pt-6 md:pt-8 pb-[65vh] px-3 md:px-4 space-y-6 md:space-y-8 select-text ${
                                            prefs.paperSize === "a4" ? "paper-a4" : ""
                                        }`}
                                        style={
                                            {
                                                "--courier-font": getFontCss(prefs.scriptFont),
                                                "--editor-zoom": String(prefs.zoom)
                                            } as React.CSSProperties
                                        }
                                    >
                                        <div className={`screenplay-page-sheet ${pageTheme === "light" ? "screenplay-page-light" : ""}`}>
                                            <TitlePage
                                                data={titlePageData}
                                                onChange={handleUpdateTitlePage}
                                                isContinuous={false}
                                                theme={pageTheme}
                                                readOnly={isReadOnly}
                                            />
                                        </div>
                                        <div
                                            className={`screenplay-page-sheet relative ${pageTheme === "light" ? "screenplay-page-light" : ""}`}
                                            style={{
                                                minHeight: `calc(${Math.max(1, totalPages)} * ${
                                                    prefs.paperSize === "a4" ? "297mm" : "11in"
                                                } + ${Math.max(0, totalPages - 1)} * 24px)`
                                            }}
                                            onMouseMove={handleEditorMouseMove}
                                            onMouseLeave={handleEditorMouseLeave}
                                            onDragOver={handleDragOver}
                                            onDrop={handleDrop}
                                            onClick={(e) => {
                                                // focus editor at end or insert fresh action line if clicking empty bottom paper space
                                                if (e.target === e.currentTarget && editor) {
                                                    const editorDom = editor.view.dom;
                                                    const rect = editorDom.getBoundingClientRect();
                                                    if (e.clientY > rect.bottom) {
                                                        const { doc } = editor.state;
                                                        const lastChild = doc.lastChild;
                                                        if (lastChild && lastChild.textContent.trim().length > 0) {
                                                            editor
                                                                .chain()
                                                                .insertContentAt(doc.content.size, { type: "action", content: [] })
                                                                .focus("end")
                                                                .run();
                                                        } else {
                                                            editor.commands.focus("end");
                                                        }
                                                    } else {
                                                        editor.commands.focus();
                                                    }
                                                }
                                            }}
                                        >
                                            {/* Left Gutter Handle */}
                                            <ArcGutterHandle
                                                editor={editor}
                                                nodeType={gutterPos.nodeType}
                                                nodePos={gutterPos.nodePos}
                                                top={gutterPos.top}
                                                left={gutterPos.left}
                                                visible={gutterPos.visible && !isReadOnly}
                                                onOpenMenu={({ x, y }) => {
                                                    setContextMenuPos({ x, y });
                                                    setIsContextMenuOpen(true);
                                                }}
                                                onMoveBlock={handleMoveBlock}
                                            />

                                            {/* Drag Drop Insertion Indicator */}
                                            {dropIndicator && (
                                                <div
                                                    className="screenplay-drop-indicator absolute"
                                                    style={{
                                                        top: `${dropIndicator.top}px`,
                                                        left: `${dropIndicator.left}px`,
                                                        width: `${dropIndicator.width}px`
                                                    }}
                                                />
                                            )}

                                            {/* Interactive Visual Margin Ruler */}
                                            {isMarginModeOpen && activeNodeInfo && (
                                                <ArcMarginRuler
                                                    isOpen={isMarginModeOpen}
                                                    onClose={() => setIsMarginModeOpen(false)}
                                                    elementType={activeNodeInfo.nodeType}
                                                    margins={getElementMargins(activeNodeInfo.nodeType)}
                                                    onUpdateMargins={(newMargins) => {
                                                        setElementFormatting((prev) => ({
                                                            ...prev,
                                                            [activeNodeInfo.nodeType]: newMargins
                                                        }));
                                                    }}
                                                />
                                            )}

                                            <EditorContent editor={editor} />
                                        </div>
                                    </div>
                                ) : (
                                    <div
                                        className={`screenplay-zoom-wrap screenplay-continuous-mode relative ${pageTheme === "light" ? "screenplay-page-light" : ""}`}
                                        style={
                                            {
                                                "--courier-font": getFontCss(prefs.scriptFont),
                                                "--editor-zoom": String(prefs.zoom)
                                            } as React.CSSProperties
                                        }
                                        onMouseMove={handleEditorMouseMove}
                                        onMouseLeave={handleEditorMouseLeave}
                                        onDragOver={handleDragOver}
                                        onDrop={handleDrop}
                                    >
                                        <TitlePage
                                            data={titlePageData}
                                            onChange={handleUpdateTitlePage}
                                            isContinuous={true}
                                            theme={pageTheme}
                                            readOnly={isReadOnly}
                                        />
                                        <div
                                            className={`relative my-8 border-t flex items-center justify-center ${
                                                pageTheme === "light" ? "border-zinc-300" : "border-[#33353a]"
                                            }`}
                                        >
                                            <span
                                                className={`px-3 text-[10px] font-mono uppercase tracking-widest ${
                                                    pageTheme === "light" ? "bg-white text-zinc-600" : "bg-[#1a1c1f] text-zinc-400"
                                                }`}
                                            >
                                                Screenplay Start - Page 1
                                            </span>
                                        </div>

                                        {/* Left Gutter Handle in continuous view */}
                                        <ArcGutterHandle
                                            editor={editor}
                                            nodeType={gutterPos.nodeType}
                                            nodePos={gutterPos.nodePos}
                                            top={gutterPos.top}
                                            left={gutterPos.left}
                                            visible={gutterPos.visible && !isReadOnly}
                                            onOpenMenu={({ x, y }) => {
                                                setContextMenuPos({ x, y });
                                                setIsContextMenuOpen(true);
                                            }}
                                            onMoveBlock={handleMoveBlock}
                                        />

                                        {/* Drag Drop Insertion Indicator */}
                                        {dropIndicator && (
                                            <div
                                                className="screenplay-drop-indicator absolute"
                                                style={{
                                                    top: `${dropIndicator.top}px`,
                                                    left: `${dropIndicator.left}px`,
                                                    width: `${dropIndicator.width}px`
                                                }}
                                            />
                                        )}

                                        {/* Interactive Visual Margin Ruler */}
                                        {isMarginModeOpen && activeNodeInfo && (
                                            <ArcMarginRuler
                                                isOpen={isMarginModeOpen}
                                                onClose={() => setIsMarginModeOpen(false)}
                                                elementType={activeNodeInfo.nodeType}
                                                margins={getElementMargins(activeNodeInfo.nodeType)}
                                                onUpdateMargins={(newMargins) => {
                                                    setElementFormatting((prev) => ({
                                                        ...prev,
                                                        [activeNodeInfo.nodeType]: newMargins
                                                    }));
                                                }}
                                            />
                                        )}

                                        <EditorContent editor={editor} />
                                    </div>
                                )}
                            </main>

                            {/* Floating Arc Studio Format Dock (Centered to screenplay page canvas) */}
                            {!isReadOnly && !isFocusMode && (
                                <ArcShortcutDock
                                    editor={editor}
                                    isPageView={isPageView}
                                    onTogglePageView={() => setIsPageView((v) => !v)}
                                    pageTheme={pageTheme}
                                    onTogglePageTheme={handleTogglePageTheme}
                                    onOpenImageModal={() => setInsertImageOpen(true)}
                                    onStashSelection={handleStashCut}
                                    onTogglePlotBoard={() => setLayoutMode((m) => (m === "beatboard" ? "script" : "beatboard"))}
                                    onToggleStash={() => setIsStashOpen((v) => !v)}
                                />
                            )}

                            {/* Right-click & Gutter Context Menu */}
                            {!isReadOnly && (
                                <ArcFormattingMenu
                                    editor={editor}
                                    isOpen={isContextMenuOpen}
                                    onClose={() => setIsContextMenuOpen(false)}
                                    onOpenBeatBoard={() => setLayoutMode("beatboard")}
                                    onOpenComments={() => setIsStashOpen(true)}
                                    onOpenMargins={() => setIsMarginModeOpen(true)}
                                    position={contextMenuPos}
                                    align="context"
                                    currentFormatting={
                                        activeNodeInfo
                                            ? {
                                                  alignment:
                                                      (editor?.state.doc.nodeAt(activeNodeInfo.pos)?.attrs?.textAlign as
                                                          "left" | "center" | "right" | undefined) ||
                                                      elementFormatting[activeNodeInfo.nodeType]?.alignment,
                                                  spacingBefore: elementFormatting[activeNodeInfo.nodeType]?.spacingBefore
                                              }
                                            : undefined
                                    }
                                    onUpdateFormatting={(fmt) => {
                                        if (!activeNodeInfo) return;
                                        if (fmt.alignment) {
                                            editor?.chain().focus().setTextAlign(fmt.alignment).run();
                                        }
                                        if (fmt.spacingBefore !== undefined) {
                                            setElementFormatting((prev) => {
                                                const curr = prev[activeNodeInfo.nodeType] || prev.dialogue || defaultMargin;
                                                const updated: MarginSettings = {
                                                    ...curr,
                                                    spacingBefore: fmt.spacingBefore as number
                                                };
                                                return {
                                                    ...prev,
                                                    [activeNodeInfo.nodeType]: updated
                                                };
                                            });
                                        }
                                    }}
                                />
                            )}
                        </div>

                        {/* Right half: Arc Studio Plot Board */}
                        <aside className="w-1/2 flex flex-col min-w-0 min-h-0 overflow-hidden bg-[#16171a]">
                            <BeatBoard
                                scriptId={scriptId || undefined}
                                readOnly={isReadOnly}
                                onInsertBeatToScript={isReadOnly ? undefined : handleInsertBeat}
                                sceneHeadings={scenes.map((s) => s.slugline)}
                            />
                        </aside>
                    </div>
                ) : (
                    /* Script Full Mode */
                    <div className="flex-1 min-w-0 min-h-0 flex flex-col relative overflow-hidden bg-[#1a1c1f]">
                        <main
                            ref={scrollRef}
                            id="main"
                            tabIndex={-1}
                            onDragOver={(e) => {
                                if (e.dataTransfer.types.includes("Files")) e.preventDefault();
                            }}
                            onDrop={handleDrop}
                            onContextMenu={(e) => {
                                // allow native context menu inside editor / touch sheets so OS Copy/Select All and spellcheck work
                                const target = e.target as HTMLElement | null;
                                const isTouch = window.matchMedia("(pointer: coarse)").matches;
                                if (
                                    target?.closest(".ProseMirror") ||
                                    (isTouch && target?.closest(".screenplay-page-sheet, .screenplay-continuous-mode"))
                                ) {
                                    return;
                                }
                                e.preventDefault();
                                setContextMenuPos({ x: e.clientX, y: e.clientY });
                                setIsContextMenuOpen(true);
                            }}
                            onScroll={() => {
                                // skip synthetic scroll events on touch so Android/iOS selection handles stay anchored
                                if (window.matchMedia("(pointer: coarse)").matches) return;
                                window.dispatchEvent(new Event("scroll"));
                                document.dispatchEvent(new Event("scroll"));
                            }}
                            style={{ scrollPaddingBottom: "calc(120px + var(--vv-bottom, 0px))" }}
                            className="flex-1 overflow-y-auto relative"
                        >
                            {activePreviewId && (
                                <div className="no-print sticky top-0 z-20 flex flex-wrap gap-2 items-center justify-between px-4 py-2 bg-[#16171a] border-b border-[#33353a] text-zinc-300 text-xs backdrop-blur-md font-mono">
                                    <span role="status">Viewing historical snapshot preview (Read-only)</span>
                                    <button
                                        type="button"
                                        onClick={() => handlePreviewVersion(null)}
                                        className="min-h-6 px-2.5 py-0.5 bg-[#27292c] hover:bg-[#25262a] border border-[#33353a] text-zinc-200 rounded text-[11px]"
                                    >
                                        Exit Preview
                                    </button>
                                </div>
                            )}

                            {isPageView ? (
                                <div
                                    className={`screenplay-zoom-wrap flex flex-col items-center min-w-0 w-full md:min-w-fit pt-6 md:pt-8 pb-[65vh] px-3 md:px-4 space-y-6 md:space-y-8 select-text ${
                                        prefs.paperSize === "a4" ? "paper-a4" : ""
                                    }`}
                                    style={
                                        {
                                            "--courier-font": getFontCss(prefs.scriptFont),
                                            "--editor-zoom": String(prefs.zoom)
                                        } as React.CSSProperties
                                    }
                                >
                                    <div className={`screenplay-page-sheet ${pageTheme === "light" ? "screenplay-page-light" : ""}`}>
                                        <TitlePage
                                            data={titlePageData}
                                            onChange={handleUpdateTitlePage}
                                            isContinuous={false}
                                            theme={pageTheme}
                                            readOnly={isReadOnly}
                                        />
                                    </div>
                                    <div
                                        className={`screenplay-page-sheet relative ${pageTheme === "light" ? "screenplay-page-light" : ""}`}
                                        style={{
                                            minHeight: `calc(${Math.max(1, totalPages)} * ${
                                                prefs.paperSize === "a4" ? "297mm" : "11in"
                                            } + ${Math.max(0, totalPages - 1)} * 24px)`
                                        }}
                                        onMouseMove={handleEditorMouseMove}
                                        onMouseLeave={handleEditorMouseLeave}
                                        onDragOver={handleDragOver}
                                        onDrop={handleDrop}
                                        onClick={(e) => {
                                            // focus editor at end or insert fresh action line if clicking empty bottom paper space
                                            if (e.target === e.currentTarget && editor) {
                                                const editorDom = editor.view.dom;
                                                const rect = editorDom.getBoundingClientRect();
                                                if (e.clientY > rect.bottom) {
                                                    const { doc } = editor.state;
                                                    const lastChild = doc.lastChild;
                                                    if (lastChild && lastChild.textContent.trim().length > 0) {
                                                        editor
                                                            .chain()
                                                            .insertContentAt(doc.content.size, { type: "action", content: [] })
                                                            .focus("end")
                                                            .run();
                                                    } else {
                                                        editor.commands.focus("end");
                                                    }
                                                } else {
                                                    editor.commands.focus();
                                                }
                                            }
                                        }}
                                    >
                                        {/* Left Gutter Handle */}
                                        <ArcGutterHandle
                                            editor={editor}
                                            nodeType={gutterPos.nodeType}
                                            nodePos={gutterPos.nodePos}
                                            top={gutterPos.top}
                                            left={gutterPos.left}
                                            visible={gutterPos.visible && !isReadOnly}
                                            onOpenMenu={({ x, y }) => {
                                                setContextMenuPos({ x, y });
                                                setIsContextMenuOpen(true);
                                            }}
                                            onMoveBlock={handleMoveBlock}
                                        />

                                        {/* Drag Drop Insertion Indicator */}
                                        {dropIndicator && (
                                            <div
                                                className="screenplay-drop-indicator absolute"
                                                style={{
                                                    top: `${dropIndicator.top}px`,
                                                    left: `${dropIndicator.left}px`,
                                                    width: `${dropIndicator.width}px`
                                                }}
                                            />
                                        )}

                                        {/* Interactive Visual Margin Ruler */}
                                        {isMarginModeOpen && activeNodeInfo && (
                                            <ArcMarginRuler
                                                isOpen={isMarginModeOpen}
                                                onClose={() => setIsMarginModeOpen(false)}
                                                elementType={activeNodeInfo.nodeType}
                                                margins={getElementMargins(activeNodeInfo.nodeType)}
                                                onUpdateMargins={(newMargins) => {
                                                    setElementFormatting((prev) => ({
                                                        ...prev,
                                                        [activeNodeInfo.nodeType]: newMargins
                                                    }));
                                                }}
                                            />
                                        )}

                                        <EditorContent editor={editor} />
                                    </div>
                                </div>
                            ) : (
                                <div
                                    className={`screenplay-zoom-wrap screenplay-continuous-mode relative ${pageTheme === "light" ? "screenplay-page-light" : ""}`}
                                    style={
                                        {
                                            "--courier-font": getFontCss(prefs.scriptFont),
                                            "--editor-zoom": String(prefs.zoom)
                                        } as React.CSSProperties
                                    }
                                    onMouseMove={handleEditorMouseMove}
                                    onMouseLeave={handleEditorMouseLeave}
                                    onDragOver={handleDragOver}
                                    onDrop={handleDrop}
                                >
                                    <TitlePage
                                        data={titlePageData}
                                        onChange={handleUpdateTitlePage}
                                        isContinuous={true}
                                        theme={pageTheme}
                                        readOnly={isReadOnly}
                                    />
                                    <div
                                        className={`relative my-8 border-t flex items-center justify-center ${
                                            pageTheme === "light" ? "border-zinc-300" : "border-[#33353a]"
                                        }`}
                                    >
                                        <span
                                            className={`px-3 text-[10px] font-mono uppercase tracking-widest ${
                                                pageTheme === "light" ? "bg-white text-zinc-600" : "bg-[#1a1c1f] text-zinc-400"
                                            }`}
                                        >
                                            Screenplay Start - Page 1
                                        </span>
                                    </div>

                                    {/* Left Gutter Handle in continuous view */}
                                    <ArcGutterHandle
                                        editor={editor}
                                        nodeType={gutterPos.nodeType}
                                        nodePos={gutterPos.nodePos}
                                        top={gutterPos.top}
                                        left={gutterPos.left}
                                        visible={gutterPos.visible && !isReadOnly}
                                        onOpenMenu={({ x, y }) => {
                                            setContextMenuPos({ x, y });
                                            setIsContextMenuOpen(true);
                                        }}
                                        onMoveBlock={handleMoveBlock}
                                    />

                                    {/* Drag Drop Insertion Indicator */}
                                    {dropIndicator && (
                                        <div
                                            className="screenplay-drop-indicator absolute"
                                            style={{
                                                top: `${dropIndicator.top}px`,
                                                left: `${dropIndicator.left}px`,
                                                width: `${dropIndicator.width}px`
                                            }}
                                        />
                                    )}

                                    {/* Interactive Visual Margin Ruler */}
                                    {isMarginModeOpen && activeNodeInfo && (
                                        <ArcMarginRuler
                                            isOpen={isMarginModeOpen}
                                            onClose={() => setIsMarginModeOpen(false)}
                                            elementType={activeNodeInfo.nodeType}
                                            margins={getElementMargins(activeNodeInfo.nodeType)}
                                            onUpdateMargins={(newMargins) => {
                                                setElementFormatting((prev) => ({
                                                    ...prev,
                                                    [activeNodeInfo.nodeType]: newMargins
                                                }));
                                            }}
                                        />
                                    )}

                                    <EditorContent editor={editor} />
                                </div>
                            )}
                        </main>

                        {/* Floating Arc Studio Format Dock (Centered to screenplay page canvas) */}
                        {!isReadOnly && !isFocusMode && (
                            <ArcShortcutDock
                                editor={editor}
                                isPageView={isPageView}
                                onTogglePageView={() => setIsPageView((v) => !v)}
                                pageTheme={pageTheme}
                                onTogglePageTheme={handleTogglePageTheme}
                                onOpenImageModal={() => setInsertImageOpen(true)}
                                onStashSelection={handleStashCut}
                                onTogglePlotBoard={() => setLayoutMode((m) => (m === "beatboard" ? "script" : "beatboard"))}
                                onToggleStash={() => setIsStashOpen((v) => !v)}
                            />
                        )}

                        {/* Right-click & Gutter Context Menu */}
                        {!isReadOnly && (
                            <ArcFormattingMenu
                                editor={editor}
                                isOpen={isContextMenuOpen}
                                onClose={() => setIsContextMenuOpen(false)}
                                onOpenBeatBoard={() => setLayoutMode("beatboard")}
                                onOpenComments={() => setIsStashOpen(true)}
                                onOpenMargins={() => setIsMarginModeOpen(true)}
                                position={contextMenuPos}
                                align="context"
                                currentFormatting={
                                    activeNodeInfo
                                        ? {
                                              alignment:
                                                  (editor?.state.doc.nodeAt(activeNodeInfo.pos)?.attrs?.textAlign as
                                                      "left" | "center" | "right" | undefined) ||
                                                  elementFormatting[activeNodeInfo.nodeType]?.alignment,
                                              spacingBefore: elementFormatting[activeNodeInfo.nodeType]?.spacingBefore
                                          }
                                        : undefined
                                }
                                onUpdateFormatting={(fmt) => {
                                    if (!activeNodeInfo) return;
                                    if (fmt.alignment) {
                                        editor?.chain().focus().setTextAlign(fmt.alignment).run();
                                    }
                                    if (fmt.spacingBefore !== undefined) {
                                        setElementFormatting((prev) => {
                                            const curr = prev[activeNodeInfo.nodeType] || prev.dialogue || defaultMargin;
                                            const updated: MarginSettings = {
                                                ...curr,
                                                spacingBefore: fmt.spacingBefore as number
                                            };
                                            return {
                                                ...prev,
                                                [activeNodeInfo.nodeType]: updated
                                            };
                                        });
                                    }
                                }}
                            />
                        )}
                    </div>
                )}

                {/* Autocomplete Popup */}
                <AutocompleteMenu
                    suggestions={suggestions}
                    title={suggestionTitle}
                    isOpen={showSuggestions}
                    selectedIndex={suggestionIndex}
                    position={suggestionCoords}
                    onHover={(idx) => {
                        setSuggestionIndex(idx);
                        suggestionsStateRef.current.index = idx;
                        suggestionsStateRef.current.userInteracted = true;
                    }}
                    onSelect={handleSelectSuggestion}
                    onClose={handleCloseSuggestions}
                    onReposition={handleRepositionSuggestions}
                />

                {/* Right Drawers */}
                {!isFocusMode && <NotesDrawer scriptId={scriptId} isOpen={isNotesOpen} onClose={() => setIsNotesOpen(false)} />}

                {!isFocusMode && prefs.grammarCheck && (
                    <GrammarDrawer
                        isOpen={isGrammarOpen}
                        onClose={() => setIsGrammarOpen(false)}
                        issues={grammarIssues}
                        isLoading={grammarLoading}
                        error={grammarError}
                        customWords={customWords}
                        whitelistCount={scriptWhitelist.length}
                        hasIgnored={hasIgnoredGrammar}
                        onJumpToIssue={handleJumpToGrammarIssue}
                        onApply={handleApplyGrammarSuggestion}
                        onFixAll={handleFixAllGrammar}
                        onIgnore={(issue) => void handleIgnoreGrammar(issue)}
                        onAddWord={handleAddCustomWord}
                        onRemoveWord={handleRemoveCustomWord}
                        onResetIgnored={() => void handleResetIgnoredGrammar()}
                    />
                )}

                {!isFocusMode && (
                    <VersionHistoryDrawer
                        versions={versions}
                        isOpen={isHistoryOpen}
                        onClose={() => setIsHistoryOpen(false)}
                        activePreviewId={activePreviewId}
                        onPreviewVersion={handlePreviewVersion}
                        onRestoreVersion={handleRestoreVersion}
                        onCreateNamedVersion={handleCreateNamedVersion}
                    />
                )}

                {!isFocusMode && (
                    <ScriptStash
                        items={stashItems}
                        isOpen={isStashOpen}
                        onClose={() => setIsStashOpen(false)}
                        isPinned={false}
                        onTogglePin={() => {}}
                        onRestore={handleRestoreStashItem}
                        onDelete={handleDeleteStashItem}
                        onAddManualNote={handleAddManualStashNote}
                    />
                )}

                {/* In-script Storyboard Image Dialog */}
                <InsertImageDialog isOpen={insertImageOpen} onClose={() => setInsertImageOpen(false)} onInsert={handleInsertImage} />

                {/* Invite Collaborator Modal */}
                <InviteUserModal
                    isOpen={isInviteOpen}
                    onClose={() => setIsInviteOpen(false)}
                    scriptId={scriptId || undefined}
                    scriptTitle={titlePageData.title || scriptTitle || "Untitled Screenplay"}
                />

                {/* Find & Replace Drawer */}
                {layoutMode !== "beatboard" && layoutMode !== "outline" && (
                    <FindReplaceBar
                        editor={editor}
                        isOpen={findReplaceOpen}
                        onClose={() => setFindReplaceOpen(false)}
                        drawerOffset={isHistoryOpen || isStashOpen || isGrammarOpen}
                    />
                )}

                {/* Inline Grammar Quick-Fix Popover */}
                {prefs.grammarCheck && !isReadOnly && (
                    <GrammarPopover
                        issue={activeGrammar?.issue ?? null}
                        anchorRect={activeGrammar?.rect ?? null}
                        onApply={handleApplyGrammarSuggestion}
                        onIgnore={(issue) => void handleIgnoreGrammar(issue)}
                        onAddToDict={handleAddCustomWord}
                        onClose={() => setActiveGrammar(null)}
                    />
                )}

                {/* Command Palette Modal (Cmd+K) */}
                <CommandPalette
                    isOpen={commandPaletteOpen}
                    onClose={() => setCommandPaletteOpen(false)}
                    onSetElement={(t) => {
                        if (!isReadOnly && editor) {
                            setBlockToType(editor, t);
                            editor.commands.focus();
                        }
                    }}
                    onInsertPageBreak={() => {
                        if (!isReadOnly) editor?.chain().focus().setPageBreak().run();
                    }}
                    onJumpToScene={handleSelectScene}
                    scenes={scenes}
                    onExportPdf={handleExportPdf}
                    onExportFdx={handleExportFdx}
                    onExportFountain={handleExportFountain}
                    onPrintPdf={() => typeof window !== "undefined" && window.print()}
                    onTogglePageView={() => setIsPageView((v) => !v)}
                    onToggleSplitView={() => setLayoutMode((m) => (m === "split" ? "script" : "split"))}
                    onToggleFocusMode={() => setIsFocusMode((f) => !f)}
                    pageTheme={pageTheme}
                    onTogglePageTheme={handleTogglePageTheme}
                    onOpenFormattingMenu={isReadOnly ? undefined : () => window.setTimeout(openFormattingMenuAtCursor, 0)}
                />

                {/* Bottom-Right Status Capsule */}
                {!isFocusMode && layoutMode !== "beatboard" && layoutMode !== "outline" && (
                    <div
                        className={`no-print fixed bottom-[calc(3.6rem+var(--vv-bottom,0px)+env(safe-area-inset-bottom))] md:bottom-[4.25rem] xl:bottom-5 z-30 flex items-center gap-2 px-2.5 md:px-3 py-1 md:py-1.5 bg-[#16171a]/95 hover:bg-[#212326] border border-[#33353a] rounded-full text-[11px] md:text-xs font-mono text-zinc-400 shadow-xl backdrop-blur-md select-none transition-all ${
                            isGrammarOpen || isNotesOpen || isHistoryOpen || isStashOpen
                                ? "right-3 md:right-[21.5rem] lg:right-[23.5rem]"
                                : "right-3 md:right-6"
                        }`}
                    >
                        {prefs.grammarCheck && !isReadOnly && (
                            <>
                                <button
                                    type="button"
                                    onClick={() => setIsGrammarOpen((v) => !v)}
                                    aria-label={
                                        grammarLoading
                                            ? "Loading grammar checker"
                                            : `${grammarIssues.length} grammar or spelling issues. Open grammar drawer.`
                                    }
                                    aria-expanded={isGrammarOpen}
                                    title={grammarError || "Open offline grammar check"}
                                    className="inline-flex items-center gap-1.5 text-zinc-200 hover:text-white transition-colors"
                                >
                                    <span className={`w-2 h-2 rounded-full shrink-0 ${grammarDotClass}`} aria-hidden="true" />
                                    <span className="font-semibold">{grammarLoading ? "..." : grammarIssues.length}</span>
                                </button>
                                <span className="text-zinc-600">|</span>
                            </>
                        )}
                        <span className="hidden sm:inline">{wordCount} words</span>
                        <span className="hidden sm:inline text-zinc-400">|</span>
                        <span className="text-zinc-200 font-semibold">
                            Page {currentPage} / {totalPages}
                        </span>
                    </div>
                )}

                {/* Mobile Side Formatting Rail */}
                {!isFocusMode && layoutMode !== "beatboard" && layoutMode !== "outline" && (
                    <MobileFormatRail editor={editor} isReadOnly={isReadOnly} />
                )}

                {/* Mobile Keyboard Accessory Toolbar */}
                {!isFocusMode && layoutMode !== "beatboard" && layoutMode !== "outline" && (
                    <MobileKeyboardToolbar
                        editor={editor}
                        isReadOnly={isReadOnly}
                        onOpenContextMenu={(coords) => {
                            setContextMenuPos(coords);
                            setIsContextMenuOpen(true);
                        }}
                    />
                )}
            </div>
        </div>
    );
}

export default function ScreenplayEditorPage() {
    return (
        <Suspense
            fallback={
                <div className="flex items-center justify-center min-h-dvh bg-[#1a1c1f] text-zinc-400 font-mono text-xs select-none">
                    Loading Screenplay Editor...
                </div>
            }
        >
            <AccessGuard>
                <ScreenplayEditorContent />
            </AccessGuard>
        </Suspense>
    );
}
