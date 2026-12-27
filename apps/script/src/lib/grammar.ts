import type { Node as PmNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import type { GrammarDialect } from "./prefs";
import type { SerializedLint, SerializedSuggestion } from "@/workers/harperWorker";

export type GrammarCategory = "spelling" | "grammar" | "style";

export interface GrammarSuggestion extends SerializedSuggestion {}

export interface GrammarIssue {
    id: string;
    from: number;
    to: number;
    problemText: string;
    message: string;
    lintKind: string;
    lintKindPretty: string;
    category: GrammarCategory;
    contextHash: string;
    suggestions: GrammarSuggestion[];
    snippet: string;
    nodeType: string;
}

export interface LintableBlock {
    key: string;
    cacheKey: string;
    docContentStart: number;
    nodeType: string;
    text: string;
    isParenthetical: boolean;
}

export const LINTABLE_NODE_TYPES = new Set(["action", "dialogue", "parenthetical"]);

const CUSTOM_DICT_KEY = "stairway_grammar_dict_v1";
const IGNORED_LINTS_KEY = "stairway_grammar_ignored_v1";

const SPELLING_KINDS = new Set(["Spelling", "Typo"]);
const GRAMMAR_KINDS = new Set([
    "Agreement",
    "BoundaryError",
    "Capitalization",
    "Eggcorn",
    "Grammar",
    "Malapropism",
    "Nonstandard",
    "Punctuation",
    "Usage",
    "WordOrder"
]);

export function classifyLintKind(lintKind: string, message = ""): GrammarCategory {
    if (SPELLING_KINDS.has(lintKind)) return "spelling";
    if (GRAMMAR_KINDS.has(lintKind)) return "grammar";
    if (lintKind === "Miscellaneous" && /article|verb|noun|pronoun|tense|subject|plural|singular/i.test(message)) {
        return "grammar";
    }
    return "style";
}

export function collectDocCharacterNames(doc: PmNode): string[] {
    const names: string[] = [];
    doc.forEach((node) => {
        if (node.type.name === "character") {
            const text = node.textContent.trim();
            if (text) names.push(text);
        }
    });
    return names;
}

export function extractScriptWhitelist(characters: string[]): string[] {
    const words = new Set<string>();
    for (const raw of characters) {
        const cleaned = raw.replace(/\([^)]*\)/g, " ").trim();
        for (const token of cleaned.split(/[\s/]+/)) {
            const word = token.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
            if (word.length < 2) continue;
            words.add(word);
            words.add(word.toLowerCase());
            if (word.length >= 2) {
                words.add(word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
            }
        }
    }
    // common screenplay abbreviations that may appear in action/dialogue/parentheticals
    for (const abbr of ["V.O.", "O.S.", "O.C.", "CONT'D", "PRE-LAP", "SFX", "POV", "CGI", "HUD", "EMP"]) {
        words.add(abbr);
    }
    return Array.from(words);
}

export function loadCustomDictionary(): string[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = window.localStorage.getItem(CUSTOM_DICT_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((w): w is string => typeof w === "string" && w.trim().length > 0);
    } catch {
        return [];
    }
}

export function saveCustomDictionary(words: string[]): string[] {
    const unique = Array.from(new Set(words.map((w) => w.trim()).filter(Boolean)));
    if (typeof window !== "undefined") {
        try {
            window.localStorage.setItem(CUSTOM_DICT_KEY, JSON.stringify(unique));
        } catch {}
    }
    return unique;
}

export function loadIgnoredLintsJson(): string | null {
    if (typeof window === "undefined") return null;
    try {
        return window.localStorage.getItem(IGNORED_LINTS_KEY);
    } catch {
        return null;
    }
}

export function saveIgnoredLintsJson(json: string | null): void {
    if (typeof window === "undefined") return;
    try {
        if (json) {
            window.localStorage.setItem(IGNORED_LINTS_KEY, json);
        } else {
            window.localStorage.removeItem(IGNORED_LINTS_KEY);
        }
    } catch {}
}

// harper spans count unicode scalar values, while prosemirror/js strings use utf-16 offsets
export function charIndexToUtf16(text: string, charIdx: number): number {
    if (charIdx <= 0) return 0;
    let chars = 0;
    let i = 0;
    while (i < text.length && chars < charIdx) {
        const cp = text.codePointAt(i);
        i += cp !== undefined && cp > 0xffff ? 2 : 1;
        chars += 1;
    }
    return i;
}

export function buildLintableBlocks(doc: PmNode): LintableBlock[] {
    const blocks: LintableBlock[] = [];
    doc.forEach((node, offset) => {
        if (!LINTABLE_NODE_TYPES.has(node.type.name)) return;
        const parts: string[] = [];
        node.descendants((child) => {
            if (child.isText && child.text) {
                parts.push(child.text);
            } else if (child.type.name === "hardBreak") {
                parts.push("\n");
            }
        });
        const text = parts.join("");
        if (!text.trim()) return;
        const isParenthetical = node.type.name === "parenthetical";
        blocks.push({
            key: `${offset}`,
            cacheKey: `${isParenthetical ? "P" : "T"}:${text}`,
            docContentStart: offset + 1,
            nodeType: node.type.name,
            text,
            isParenthetical
        });
    });
    return blocks;
}

export function isRangeInsideActiveWord(from: number, to: number, cursorPos: number, isActivelyTyping: boolean): boolean {
    if (!isActivelyTyping) return false;
    return cursorPos >= from && cursorPos <= to + 1;
}

function makeSnippet(text: string, start: number, end: number): string {
    const pad = 18;
    const s = Math.max(0, start - pad);
    const e = Math.min(text.length, end + pad);
    const prefix = s > 0 ? "..." : "";
    const suffix = e < text.length ? "..." : "";
    return `${prefix}${text.slice(s, e).replace(/\n/g, " ")}${suffix}`;
}

export function serializeToIssues(block: LintableBlock, lints: SerializedLint[]): GrammarIssue[] {
    const out: GrammarIssue[] = [];
    for (const lint of lints) {
        const start16 = charIndexToUtf16(block.text, lint.start);
        const end16 = charIndexToUtf16(block.text, lint.end);
        const from = block.docContentStart + start16;
        const to = block.docContentStart + end16;
        if (to < from) continue;
        // zero-width spans still highlight cleanly when nudged by 1 char if inside block
        const safeFrom = from;
        const safeTo = to > from ? to : Math.min(block.docContentStart + block.text.length, from + 1);
        if (safeTo <= safeFrom) continue;
        out.push({
            id: `${block.key}:${lint.start}:${lint.end}:${lint.contextHash}`,
            from: safeFrom,
            to: safeTo,
            problemText: lint.problemText,
            message: lint.message,
            lintKind: lint.lintKind,
            lintKindPretty: lint.lintKindPretty,
            category: classifyLintKind(lint.lintKind, lint.message),
            contextHash: lint.contextHash,
            suggestions: lint.suggestions,
            snippet: makeSnippet(block.text, start16, end16),
            nodeType: block.nodeType
        });
    }
    return out;
}

export function applyGrammarSuggestion(editor: Editor, issue: GrammarIssue, suggestion: GrammarSuggestion): boolean {
    if (!editor || editor.view?.isDestroyed) return false;
    const { state, view } = editor;
    const tr = state.tr;
    if (suggestion.kind === "remove") {
        tr.delete(issue.from, issue.to);
    } else if (suggestion.kind === "insertAfter") {
        tr.insertText(suggestion.replacementText, issue.to);
    } else {
        tr.insertText(suggestion.replacementText, issue.from, issue.to);
    }
    view.dispatch(tr.scrollIntoView());
    return true;
}

export function applyAllGrammarFixes(editor: Editor, issues: GrammarIssue[]): number {
    if (!editor || editor.view?.isDestroyed || issues.length === 0) return 0;
    const fixable = issues.filter((i) => i.suggestions.length > 0).sort((a, b) => b.from - a.from || b.to - a.to);

    let lastFrom = Infinity;
    const tr = editor.state.tr;
    let applied = 0;

    for (const issue of fixable) {
        if (issue.to > lastFrom) continue;
        const suggestion = issue.suggestions[0]!;
        if (suggestion.kind === "remove") {
            tr.delete(issue.from, issue.to);
        } else if (suggestion.kind === "insertAfter") {
            tr.insertText(suggestion.replacementText, issue.to);
        } else {
            tr.insertText(suggestion.replacementText, issue.from, issue.to);
        }
        lastFrom = issue.from;
        applied += 1;
    }

    if (applied > 0) {
        editor.view.dispatch(tr);
    }
    return applied;
}

export class HarperClient {
    private worker: Worker | null = null;
    private reqId = 1;
    private pending = new Map<number, { resolve: (val: any) => void; reject: (err: Error) => void }>();
    private cache = new Map<string, SerializedLint[]>();
    private ready = false;
    private initPromise: Promise<void> | null = null;
    private dialect: GrammarDialect = "american";
    private baseWordsKey = "";
    private customWordsKey = "";

    private rpc<T>(payload: Record<string, unknown>): Promise<T> {
        const w = this.worker;
        if (!w) return Promise.reject(new Error("Harper worker not started"));
        const id = this.reqId++;
        return new Promise<T>((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            w.postMessage({ ...payload, id });
        });
    }

    async init(dialect: GrammarDialect, baseWords: string[], customWords: string[], ignoredJson: string | null): Promise<void> {
        if (this.initPromise && this.ready) return;
        if (this.initPromise) return this.initPromise;
        this.dialect = dialect;
        this.baseWordsKey = baseWords.join("\0");
        this.customWordsKey = customWords.join("\0");

        const wasmUrl = new URL("/studio/script/wasm/harper_wasm_slim_bg.wasm", window.location.origin).href;
        const worker = new Worker("/studio/script/wasm/harper-worker.js", { type: "module" });
        this.worker = worker;

        worker.onmessage = (event: MessageEvent<{ id: number; ok: boolean; data?: any; error?: string }>) => {
            const msg = event.data;
            const entry = this.pending.get(msg.id);
            if (!entry) return;
            this.pending.delete(msg.id);
            if (msg.ok) {
                entry.resolve(msg.data);
            } else {
                entry.reject(new Error(msg.error || "Harper worker error"));
            }
        };

        worker.onerror = (err) => {
            for (const entry of this.pending.values()) {
                entry.reject(new Error(err.message || "Harper worker crashed"));
            }
            this.pending.clear();
        };

        const mergedWords = Array.from(new Set([...baseWords, ...customWords].filter(Boolean)));
        this.initPromise = this.rpc({
            type: "init",
            wasmUrl,
            dialect,
            words: mergedWords,
            ignoredJson
        }).then(() => {
            this.ready = true;
        });

        return this.initPromise;
    }

    async setDialect(dialect: GrammarDialect): Promise<void> {
        if (!this.ready || dialect === this.dialect) return;
        this.dialect = dialect;
        this.cache.clear();
        await this.rpc({ type: "setDialect", dialect });
    }

    async syncWords(baseWords: string[], customWords: string[]): Promise<void> {
        if (!this.ready) return;
        const nextBase = baseWords.join("\0");
        const nextCustom = customWords.join("\0");
        if (nextBase === this.baseWordsKey && nextCustom === this.customWordsKey) return;
        this.baseWordsKey = nextBase;
        this.customWordsKey = nextCustom;
        this.cache.clear();
        await this.rpc({ type: "setWords", baseWords, words: customWords });
    }

    async ignoreHash(hash: string): Promise<string | null> {
        if (!this.ready) return null;
        this.cache.clear();
        const res = await this.rpc<{ ignoredJson: string | null }>({ type: "ignoreHash", hash });
        return res.ignoredJson ?? null;
    }

    async clearIgnored(): Promise<void> {
        if (!this.ready) return;
        this.cache.clear();
        await this.rpc({ type: "clearIgnored" });
    }

    async lintBlocks(blocks: LintableBlock[]): Promise<GrammarIssue[]> {
        if (!this.ready) return [];
        const misses: Array<{ key: string; text: string; isParenthetical: boolean }> = [];
        const seenCacheKeys = new Set<string>();

        for (const block of blocks) {
            if (!this.cache.has(block.cacheKey) && !seenCacheKeys.has(block.cacheKey)) {
                seenCacheKeys.add(block.cacheKey);
                misses.push({
                    key: block.cacheKey,
                    text: block.text,
                    isParenthetical: block.isParenthetical
                });
            }
        }

        if (misses.length > 0) {
            const res = await this.rpc<{ items: Array<{ key: string; lints: SerializedLint[] }> }>({
                type: "lintBatch",
                blocks: misses
            });
            for (const item of res.items) {
                this.cache.set(item.key, item.lints);
            }
        }

        // cap cache growth on long writing sessions
        if (this.cache.size > 4000) {
            const active = new Set(blocks.map((b) => b.cacheKey));
            for (const key of this.cache.keys()) {
                if (!active.has(key)) this.cache.delete(key);
            }
        }

        const issues: GrammarIssue[] = [];
        for (const block of blocks) {
            const lints = this.cache.get(block.cacheKey);
            if (!lints || lints.length === 0) continue;
            issues.push(...serializeToIssues(block, lints));
        }
        return issues;
    }

    dispose(): void {
        if (this.worker) {
            this.worker.terminate();
            this.worker = null;
        }
        this.pending.clear();
        this.cache.clear();
        this.ready = false;
        this.initPromise = null;
    }
}
