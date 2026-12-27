export type ScriptFontId = "courier-prime" | "ibm-plex-mono" | "space-mono" | "system-mono";
export type PaperSize = "letter" | "a4";
export type GrammarDialect = "american" | "british" | "canadian" | "australian";

export interface EditorPrefs {
    scriptFont: ScriptFontId;
    paperSize: PaperSize;
    typewriterScroll: boolean;
    zoom: number;
    grammarCheck: boolean;
    grammarDialect: GrammarDialect;
}

export const GRAMMAR_DIALECTS: { id: GrammarDialect; label: string }[] = [
    { id: "american", label: "American English" },
    { id: "british", label: "British English" },
    { id: "canadian", label: "Canadian English" },
    { id: "australian", label: "Australian English" }
];

export const SCRIPT_FONTS: { id: ScriptFontId; label: string; css: string }[] = [
    { id: "courier-prime", label: "Courier Prime", css: '"Courier Prime", "Courier New", Courier, monospace' },
    { id: "ibm-plex-mono", label: "IBM Plex Mono", css: '"IBM Plex Mono", "Courier Prime", monospace' },
    { id: "space-mono", label: "Space Mono", css: '"Space Mono", "Courier Prime", monospace' },
    { id: "system-mono", label: "System Mono", css: '"Liberation Mono", "Courier New", Courier, monospace' }
];

export const DEFAULT_PREFS: EditorPrefs = {
    scriptFont: "courier-prime",
    paperSize: "letter",
    typewriterScroll: false,
    zoom: 1,
    grammarCheck: true,
    grammarDialect: "american"
};

const PREFS_KEY = "stairway_editor_prefs_v1";

export function loadPrefs(): EditorPrefs {
    if (typeof window === "undefined") return DEFAULT_PREFS;
    try {
        const raw = window.localStorage.getItem(PREFS_KEY);
        if (!raw) return DEFAULT_PREFS;
        const parsed = JSON.parse(raw) as Partial<EditorPrefs>;
        const validFont = SCRIPT_FONTS.some((f) => f.id === parsed.scriptFont) ? parsed.scriptFont! : DEFAULT_PREFS.scriptFont;
        const paperSize: PaperSize = parsed.paperSize === "a4" ? "a4" : "letter";
        const zoom = typeof parsed.zoom === "number" && Number.isFinite(parsed.zoom) ? Math.min(1.5, Math.max(0.8, parsed.zoom)) : 1;
        const grammarCheck = typeof parsed.grammarCheck === "boolean" ? parsed.grammarCheck : DEFAULT_PREFS.grammarCheck;
        const grammarDialect: GrammarDialect = GRAMMAR_DIALECTS.some((d) => d.id === parsed.grammarDialect)
            ? parsed.grammarDialect!
            : DEFAULT_PREFS.grammarDialect;
        return {
            scriptFont: validFont,
            paperSize,
            typewriterScroll: Boolean(parsed.typewriterScroll),
            zoom,
            grammarCheck,
            grammarDialect
        };
    } catch {
        return DEFAULT_PREFS;
    }
}

export function savePrefs(prefs: EditorPrefs): void {
    if (typeof window === "undefined") return;
    try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {}
}

export function getFontCss(id: ScriptFontId): string {
    return (SCRIPT_FONTS.find((f) => f.id === id) ?? SCRIPT_FONTS[0]!).css;
}
