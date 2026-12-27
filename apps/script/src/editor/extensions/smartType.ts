// ported from OpenDraft (MIT, Copyright (c) 2026 Proteus Technologies)
import { DEFAULT_SMARTTYPE_LISTS, characterKey, matchScenePrefixChain, parseHeading, type SmartTypeLists } from "./smartTypeLists";

export const SCENE_PREFIXES = DEFAULT_SMARTTYPE_LISTS.scenePrefixes;
export const TIMES_OF_DAY = DEFAULT_SMARTTYPE_LISTS.times;
export const CHARACTER_EXTENSIONS = DEFAULT_SMARTTYPE_LISTS.characterExtensions;
export const TRANSITIONS = DEFAULT_SMARTTYPE_LISTS.transitions;
export const MAX_ITEMS = 12;

export interface ScriptIndex {
    characters: string[];
    locations: string[];
    times: string[];
    transitions: string[];
    shots: string[];
}

export interface BlockLike {
    type: string;
    text: string;
}

export interface SmartTypeSuggestion {
    from: number;
    items: string[];
    title: string;
    requireNavigation: boolean;
}

export function emptyScriptIndex(): ScriptIndex {
    return { characters: [], locations: [], times: [], transitions: [], shots: [] };
}

export type SmartTypeKeyAction = "down" | "up" | "accept" | "dismiss" | "pass";

export interface SmartTypeTransactionLike {
    docChanged: boolean;
    mapping: {
        maps: ReadonlyArray<{
            forEach: (callback: (oldStart: number, oldEnd: number, newStart: number, newEnd: number) => void) => void;
        }>;
    };
    getMeta: (key: string) => unknown;
}

// skip popups triggered by undo, remote sync, or programmatic edits outside the active block
export function isLocalSmartTypeUpdate(transaction: SmartTypeTransactionLike, blockStart: number, blockEnd: number): boolean {
    if (!transaction.docChanged) return false;
    if (transaction.getMeta("y-sync$")) return false;
    if (transaction.getMeta("history$")) return false;
    if (transaction.getMeta("addToHistory") === false) return false;
    return transaction.mapping.maps.some((map) => {
        let touched = false;
        map.forEach((oldStart, oldEnd) => {
            if (oldStart <= blockEnd && oldEnd >= blockStart) touched = true;
        });
        return touched;
    });
}

const NON_LATIN_INPUT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;

// gboard keeps latin words in composition until space, so only suppress popup for non-latin ime scripts
export function isNonLatinComposition(composing: boolean, text: string): boolean {
    return composing && NON_LATIN_INPUT.test(text);
}

export interface SmartTypeKeyModifiers {
    shift?: boolean;
    ctrl?: boolean;
    meta?: boolean;
    alt?: boolean;
}

export function smartTypeKeyAction(
    requireNavigation: boolean,
    navigated: boolean,
    key: string,
    modifiers: SmartTypeKeyModifiers = {}
): SmartTypeKeyAction {
    if (modifiers.ctrl || modifiers.meta || modifiers.alt) return "pass";
    if (key === "Escape") return "dismiss";
    if (modifiers.shift) return "pass";
    if (key === "ArrowDown") return "down";
    if (key === "ArrowUp") return "up";
    // popup always shows a tab hint on row 0, so plain tab accepts instead of falling through to TAB_CYCLE
    if (key === "Tab") return "accept";
    if (key === "Enter") {
        return requireNavigation && !navigated ? "pass" : "accept";
    }
    return "pass";
}

export function smartTypeMove(
    selected: number,
    navigated: boolean,
    requireNavigation: boolean,
    direction: "down" | "up",
    count: number
): number {
    if (count <= 0) return 0;
    if (requireNavigation && !navigated) return direction === "down" ? 0 : count - 1;
    return direction === "down" ? Math.min(selected + 1, count - 1) : Math.max(selected - 1, 0);
}

export interface BlockNodeLike {
    isTextblock: boolean;
    type: { name: string };
    textContent: string;
}

export interface BlockDocLike {
    descendants: (callback: (node: BlockNodeLike, pos: number) => boolean | void) => void;
}

export function collectScriptBlocks(doc: BlockDocLike, excludePos: number | null = null): BlockLike[] {
    const blocks: BlockLike[] = [];
    doc.descendants((node, pos) => {
        if (excludePos !== null && pos === excludePos) return false;
        if (node.isTextblock) {
            blocks.push({ type: node.type.name, text: node.textContent });
        }
        return true;
    });
    return blocks;
}

function pushUnique(list: string[], value: string): void {
    if (value && !list.includes(value)) list.push(value);
}

function splitHeading(raw: string, lists: SmartTypeLists): { location: string; time: string } {
    const text = raw.trim();
    const dash = text.lastIndexOf(" - ");
    if (dash < 0) {
        const { location, timeOfDay } = parseHeading(text, lists.scenePrefixes, lists.times);
        return { location, time: timeOfDay };
    }
    const { location } = parseHeading(text.slice(0, dash), lists.scenePrefixes, lists.times);
    const time = text
        .slice(dash + 3)
        .replace(/(\s*(?:\([^)]*\)|\[[^\]]*\]))*\s*$/, "")
        .trim()
        .toUpperCase();
    return { location, time };
}

export function buildScriptIndex(blocks: Iterable<BlockLike>, lists: SmartTypeLists = DEFAULT_SMARTTYPE_LISTS): ScriptIndex {
    const index = emptyScriptIndex();
    for (const block of blocks) {
        if (block.type === "character") {
            pushUnique(index.characters, characterKey(block.text));
        } else if (block.type === "sceneHeading") {
            const { location, time } = splitHeading(block.text, lists);
            pushUnique(index.locations, location);
            pushUnique(index.times, time);
        } else if (block.type === "transition") {
            pushUnique(index.transitions, block.text.trim().toUpperCase());
        } else if (block.type === "shot") {
            pushUnique(index.shots, block.text.trim().toUpperCase());
        }
    }
    return index;
}

function filter(candidates: readonly string[], typed: string, allowContains = false): string[] {
    const needle = typed.toUpperCase();
    const seen = new Set<string>();
    const prefixMatches: string[] = [];
    const containsMatches: string[] = [];
    for (const candidate of candidates) {
        const key = candidate.toUpperCase();
        if (key === needle || seen.has(key)) continue;
        if (key.startsWith(needle)) {
            prefixMatches.push(candidate);
            seen.add(key);
            if (prefixMatches.length >= MAX_ITEMS) break;
        } else if (allowContains && needle.length > 0 && key.includes(needle)) {
            containsMatches.push(candidate);
            seen.add(key);
        }
    }
    return [...prefixMatches, ...containsMatches].slice(0, MAX_ITEMS);
}

function makeSuggestion(from: number, items: string[], title: string, requireNavigation: boolean): SmartTypeSuggestion | null {
    return items.length > 0 ? { from, items, title, requireNavigation } : null;
}

export function suggestSmartType(
    element: string,
    text: string,
    caret: number,
    index: ScriptIndex,
    lists: SmartTypeLists = DEFAULT_SMARTTYPE_LISTS
): SmartTypeSuggestion | null {
    if (caret !== text.length) return null;
    if (text.trim() === "") return null;

    if (element === "character") {
        const open = text.lastIndexOf("(");
        if (open >= 0) {
            return makeSuggestion(open, filter(lists.characterExtensions, text.slice(open)), "Extension", false);
        }
        return makeSuggestion(0, filter(index.characters, text, true), "Character", false);
    }

    if (element === "sceneHeading") {
        const dash = text.lastIndexOf(" - ");
        if (dash >= 0) {
            const from = dash + 3;
            return makeSuggestion(from, filter([...lists.times, ...index.times], text.slice(from)), "Time of Day", true);
        }
        const chain = matchScenePrefixChain(text, lists.scenePrefixes);
        if (!chain.length) {
            const prefixMatches = filter(lists.scenePrefixes, text);
            if (prefixMatches.length > 0) {
                return makeSuggestion(0, prefixMatches, "Scene Type", true);
            }
            // allow matching established locations even when no INT./EXT. prefix was typed yet
            return makeSuggestion(0, filter(index.locations, text, true), "Location", true);
        }
        const last = chain[chain.length - 1]!;
        const from = last.to;

        const continuations = lists.scenePrefixes.flatMap((candidate) => {
            if (candidate.slice(0, last.prefix.length).toUpperCase() !== last.prefix.toUpperCase()) return [];
            const tail = candidate.slice(last.prefix.length);
            return /^\s+\S/.test(tail) ? [tail.trimStart()] : [];
        });
        const prefixes = last.standard ? [] : lists.scenePrefixes;
        const prefixItems = filter([...continuations, ...prefixes], text.slice(from));
        if (prefixItems.length) {
            const locItems = filter(index.locations, text.slice(from), true);
            const combined = [...prefixItems];
            for (const loc of locItems) {
                if (!combined.includes(loc)) combined.push(loc);
            }
            return makeSuggestion(from, combined.slice(0, MAX_ITEMS), "Location", true);
        }

        for (let dot = text.indexOf(".", from); dot >= 0; dot = text.indexOf(".", dot + 1)) {
            if (!text.slice(from, dot).trim()) continue;
            const space = /^\s*/.exec(text.slice(dot + 1))?.[0].length ?? 0;
            const timeFrom = dot + 1 + space;
            const times = filter([...lists.times, ...index.times], text.slice(timeFrom));
            if (times.length) return makeSuggestion(timeFrom, times, "Time of Day", true);
        }

        return makeSuggestion(from, filter(index.locations, text.slice(from), true), "Location", true);
    }

    if (element === "shot") {
        return makeSuggestion(0, filter([...lists.shots, ...index.shots], text), "Shot", true);
    }

    if (element === "transition") {
        return makeSuggestion(0, filter([...lists.transitions, ...index.transitions], text), "Transition", true);
    }

    return null;
}
