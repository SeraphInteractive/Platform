import { Dialect, LocalLinter, SuggestionKind, createBinaryModuleFromUrl } from "harper.js";

export type WorkerDialectName = "american" | "british" | "canadian" | "australian";

export interface SerializedSuggestion {
    kind: "replace" | "remove" | "insertAfter";
    replacementText: string;
}

export interface SerializedLint {
    start: number;
    end: number;
    problemText: string;
    message: string;
    lintKind: string;
    lintKindPretty: string;
    contextHash: string;
    suggestions: SerializedSuggestion[];
}

export interface SerializedLintBatchItem {
    key: string;
    lints: SerializedLint[];
}

type WorkerRequest =
    | { id: number; type: "init"; wasmUrl: string; dialect: WorkerDialectName; words: string[]; ignoredJson: string | null }
    | { id: number; type: "setDialect"; dialect: WorkerDialectName }
    | { id: number; type: "setWords"; words: string[]; baseWords: string[] }
    | { id: number; type: "ignoreHash"; hash: string }
    | { id: number; type: "clearIgnored" }
    | { id: number; type: "lintBatch"; blocks: Array<{ key: string; text: string; isParenthetical?: boolean }> };

function toDialect(name: WorkerDialectName): Dialect {
    switch (name) {
        case "british":
            return Dialect.British;
        case "canadian":
            return Dialect.Canadian;
        case "australian":
            return Dialect.Australian;
        default:
            return Dialect.American;
    }
}

function toSuggestionKind(kind: SuggestionKind): SerializedSuggestion["kind"] {
    if (kind === SuggestionKind.Remove) return "remove";
    if (kind === SuggestionKind.InsertAfter) return "insertAfter";
    return "replace";
}

let linter: LocalLinter | null = null;
let wasmUrlCached = "";
let currentDialect: WorkerDialectName = "american";
let currentIgnoredJson: string | null = null;
let currentWords: string[] = [];

async function buildLinter(wasmUrl: string, dialect: WorkerDialectName, words: string[], ignoredJson: string | null): Promise<LocalLinter> {
    const binary = createBinaryModuleFromUrl(wasmUrl, "slim");
    const next = new LocalLinter({ binary, dialect: toDialect(dialect) });
    await next.setup();
    if (words.length > 0) {
        await next.importWords(words);
    }
    if (ignoredJson) {
        await next.importIgnoredLints(ignoredJson).catch(() => {});
    }
    return next;
}

async function ensureLinter(): Promise<LocalLinter> {
    if (!linter) {
        throw new Error("Harper worker not initialized");
    }
    return linter;
}

async function handleRequest(req: WorkerRequest): Promise<unknown> {
    if (req.type === "init") {
        wasmUrlCached = req.wasmUrl;
        currentDialect = req.dialect;
        currentWords = req.words;
        currentIgnoredJson = req.ignoredJson;
        if (linter) {
            await linter.dispose().catch(() => {});
        }
        linter = await buildLinter(req.wasmUrl, req.dialect, req.words, req.ignoredJson);
        return { ok: true };
    }

    const active = await ensureLinter();

    if (req.type === "setDialect") {
        if (req.dialect !== currentDialect) {
            currentDialect = req.dialect;
            // recreate linter when changing dialect so curated dictionary switches cleanly
            const exportedIgnored = await active.exportIgnoredLints().catch(() => currentIgnoredJson);
            currentIgnoredJson = exportedIgnored;
            await active.dispose().catch(() => {});
            linter = await buildLinter(wasmUrlCached, currentDialect, currentWords, currentIgnoredJson);
        }
        return { ok: true };
    }

    if (req.type === "setWords") {
        const merged = Array.from(new Set([...req.baseWords, ...req.words].filter(Boolean)));
        currentWords = merged;
        await active.clearWords();
        if (merged.length > 0) {
            await active.importWords(merged);
        }
        return { ok: true };
    }

    if (req.type === "ignoreHash") {
        await active.ignoreLintHash(BigInt(req.hash));
        currentIgnoredJson = await active.exportIgnoredLints().catch(() => currentIgnoredJson);
        return { ignoredJson: currentIgnoredJson };
    }

    if (req.type === "clearIgnored") {
        await active.clearIgnoredLints();
        currentIgnoredJson = null;
        return { ok: true };
    }

    if (req.type === "lintBatch") {
        // return pairs instead of indexing a plain object by block.key to avoid prototype/property injection
        const items: SerializedLintBatchItem[] = [];
        for (const block of req.blocks) {
            const text = block.text;
            if (!text.trim()) {
                items.push({ key: block.key, lints: [] });
                continue;
            }
            const lints = await active.lint(text, { language: "plaintext" });
            const serialized: SerializedLint[] = [];
            for (const lint of lints) {
                const span = lint.span();
                const lintKind = lint.lint_kind();
                const problemText = lint.get_problem_text();
                const message = lint.message();
                const lintKindPretty = lint.lint_kind_pretty();
                const hash = (await active.contextHash(text, lint)).toString();
                const rawSuggestions = lint.suggestions();
                const suggestions: SerializedSuggestion[] = [];
                for (const s of rawSuggestions) {
                    suggestions.push({
                        kind: toSuggestionKind(s.kind()),
                        replacementText: s.get_replacement_text()
                    });
                    s.free();
                }

                // parentheticals like (whispering) are intentionally lowercase in screenplays
                const skipParentheticalNoise =
                    block.isParenthetical &&
                    (lintKind === "Capitalization" || lintKind === "Punctuation" || message.toLowerCase().includes("capital"));

                if (!skipParentheticalNoise) {
                    serialized.push({
                        start: span.start,
                        end: span.end,
                        problemText,
                        message,
                        lintKind,
                        lintKindPretty,
                        contextHash: hash,
                        suggestions
                    });
                }

                span.free();
                lint.free();
            }
            items.push({ key: block.key, lints: serialized });
        }
        return { items };
    }

    return null;
}

if (typeof self !== "undefined") {
    self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
        // dedicated workers receive "" from their owning document, so reject any mismatching non-empty origin
        if (event.origin !== "" && event.origin !== self.location.origin) {
            return;
        }
        const req = event.data;
        if (!req || typeof req !== "object") {
            return;
        }
        try {
            const data = await handleRequest(req);
            self.postMessage({ id: req.id, ok: true, data });
        } catch (err) {
            self.postMessage({
                id: req.id,
                ok: false,
                error: err instanceof Error ? err.message : String(err)
            });
        }
    };
}
