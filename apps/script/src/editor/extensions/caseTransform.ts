// ported from OpenDraft (MIT, Copyright (c) 2026 Proteus Technologies)
import type { Node as PMNode } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";

export type CaseTransform = "upper" | "lower" | "capitalize";

const LETTER = /\p{L}/u;
const WORD_CONT = /[\p{N}\p{M}]/u;
const APOSTROPHE = /['’]/;

export function shouldUpperCase(text: string): boolean {
    return text !== text.toUpperCase();
}

function stepWordCapitalization(text: string, inWord: boolean): { next: string; inWord: boolean } {
    let next = "";
    for (const ch of text) {
        if (LETTER.test(ch)) {
            next += inWord ? ch.toLowerCase() : ch.toUpperCase();
            inWord = true;
        } else if (WORD_CONT.test(ch)) {
            next += ch;
            inWord = true;
        } else if (APOSTROPHE.test(ch)) {
            next += ch;
        } else {
            next += ch;
            inWord = false;
        }
    }
    return { next, inWord };
}

function wordStateBefore(block: PMNode, targetOffset: number): boolean {
    let inWord = false;
    let offset = 0;
    for (let i = 0; i < block.childCount && offset < targetOffset; i++) {
        const child = block.child(i);
        if (child.isText && child.text) {
            const take = Math.min(child.text.length, targetOffset - offset);
            inWord = stepWordCapitalization(child.text.slice(0, take), inWord).inWord;
        } else {
            inWord = false;
        }
        offset += child.nodeSize;
    }
    return inWord;
}

// rewrite each text node in place so block boundaries, marks, and non-length-preserving transforms stay intact
export function applyCaseToRange(tr: Transaction, doc: PMNode, from: number, to: number, mode: CaseTransform | boolean): boolean {
    const resolved: CaseTransform = typeof mode === "boolean" ? (mode ? "upper" : "lower") : mode;
    let changed = false;
    let inWord = false;

    doc.nodesBetween(from, to, (node, pos) => {
        if (node.isTextblock) {
            inWord = resolved === "capitalize" && from > pos + 1 ? wordStateBefore(node, from - (pos + 1)) : false;
            return true;
        }
        if (!node.isText || !node.text) {
            if (node.isInline) inWord = false;
            return true;
        }
        const start = Math.max(pos, from);
        const end = Math.min(pos + node.nodeSize, to);
        if (start >= end) return true;
        const slice = node.text.slice(start - pos, end - pos);
        let next: string;
        if (resolved === "upper") {
            next = slice.toUpperCase();
        } else if (resolved === "lower") {
            next = slice.toLowerCase();
        } else {
            const stepped = stepWordCapitalization(slice, inWord);
            next = stepped.next;
            inWord = stepped.inWord;
        }
        if (next === slice) return true;
        tr.replaceWith(tr.mapping.map(start), tr.mapping.map(end), tr.doc.type.schema.text(next, node.marks));
        changed = true;
        return true;
    });
    return changed;
}

export function applyCaseToSelection(tr: Transaction, from: number, to: number, mode: CaseTransform | "toggle"): boolean {
    if (from >= to) return false;
    const resolved: CaseTransform = mode === "toggle" ? (shouldUpperCase(tr.doc.textBetween(from, to, "\n")) ? "upper" : "lower") : mode;
    if (!applyCaseToRange(tr, tr.doc, from, to, resolved)) return false;
    tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(from, -1), tr.mapping.map(to, 1)));
    return true;
}
