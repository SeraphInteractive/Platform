// ported from OpenDraft (MIT, Copyright (c) 2026 Proteus Technologies)
export interface SmartTypeLists {
    scenePrefixes: readonly string[];
    times: readonly string[];
    characterExtensions: readonly string[];
    shots: readonly string[];
    transitions: readonly string[];
}

export const DEFAULT_SMARTTYPE_LISTS: SmartTypeLists = {
    scenePrefixes: ["INT. ", "EXT. ", "INT./EXT. ", "EST. ", "I/E. "],
    times: ["DAY", "NIGHT", "MORNING", "AFTERNOON", "EVENING", "DAWN", "DUSK", "CONTINUOUS", "LATER", "MOMENTS LATER", "SAME TIME"],
    characterExtensions: ["(V.O.)", "(O.S.)", "(O.C.)", "(CONT'D)", "(PRE-LAP)"],
    shots: ["ON SCREEN", "ON THE PHONE", "BACK TO SCENE", "ANGLE ON", "CLOSE ON", "WIDE ON", "POV", "INSERT -"],
    transitions: [
        "CUT TO:",
        "DISSOLVE TO:",
        "SMASH CUT TO:",
        "MATCH CUT TO:",
        "JUMP CUT TO:",
        "FADE TO:",
        "FADE OUT.",
        "FADE TO BLACK.",
        "INTERCUT WITH:"
    ]
};

export function matchScenePrefix(text: string, prefixes: readonly string[]): { prefix: string; length: number } | null {
    let best: { prefix: string; length: number } | null = null;
    for (const value of prefixes) {
        const prefix = value.trim();
        if (!prefix || text.slice(0, prefix.length).toUpperCase() !== prefix.toUpperCase()) continue;
        const space = /^\s+/.exec(text.slice(prefix.length));
        if (!space) continue;
        const length = prefix.length + space[0].length;
        if (!best || length > best.length) best = { prefix, length };
    }
    return best;
}

const STANDARD_SCENE_PREFIX = /^(INT\.?\/?EXT\.?|EXT\.?\/?INT\.?|INT\.?|EXT\.?|I\/E\.?|EST\.?)\s+/i;

export function isStandardScenePrefix(prefix: string): boolean {
    const text = `${prefix.trim()} `;
    return STANDARD_SCENE_PREFIX.exec(text)?.[0].length === text.length;
}

export function matchScenePrefixChain(
    text: string,
    prefixes: readonly string[]
): Array<{ prefix: string; from: number; to: number; standard: boolean }> {
    const matches: Array<{ prefix: string; from: number; to: number; standard: boolean }> = [];
    let from = 0;
    while (from < text.length) {
        const rest = text.slice(from);
        const custom = matchScenePrefix(rest, prefixes);
        const standard = STANDARD_SCENE_PREFIX.exec(rest)?.[0];
        const match =
            custom && custom.length >= (standard?.length ?? 0)
                ? custom
                : standard
                  ? { prefix: standard.trim(), length: standard.length }
                  : null;
        if (!match) break;
        const to = from + match.length;
        matches.push({ prefix: match.prefix, from, to, standard: isStandardScenePrefix(match.prefix) });
        from = to;
    }
    return matches;
}

const TIME_WORDS =
    "DAY|NIGHT|DAWN|DUSK|MORNING|AFTERNOON|EVENING|SUNSET|SUNRISE|LATER|CONTINUOUS|SAME TIME|MOMENTS LATER|SAME|MAGIC HOUR|MIDNIGHT";
const PREFIX_RE = /\b(INT\.?\/?EXT\.?|EXT\.?\/?INT\.?|INT\.?|EXT\.?|I\/E\.?|E\/I\.?|EST\.?)\s+/i;

export function parseHeading(
    raw: string,
    scenePrefixes: readonly string[] = [],
    sceneTimes: readonly string[] = []
): { prefix: string; location: string; timeOfDay: string } {
    let rest = raw.trim();
    let prefix = "";
    let timeOfDay = "";

    const chain = scenePrefixes.length ? matchScenePrefixChain(rest, scenePrefixes) : [];
    const prefixMatch = chain.length ? null : rest.match(PREFIX_RE);
    if (chain.length && chain[0]) {
        prefix = chain[0].prefix.toUpperCase();
        rest = rest.slice(chain[chain.length - 1]!.to);
    } else if (prefixMatch && prefixMatch.index !== undefined && prefixMatch[1]) {
        const p = prefixMatch[1].toUpperCase();
        if (p.includes("/")) prefix = "INT./EXT.";
        else if (p.startsWith("INT")) prefix = "INT.";
        else if (p.startsWith("EXT")) prefix = "EXT.";
        else prefix = p;
        rest = rest.slice(prefixMatch.index + prefixMatch[0].length);
    }

    const trailing = String.raw`(?:\s*(?:\([^)]*\)|\[[^\]]*\]))*`;
    const customTimes = sceneTimes
        .map((time) => time.trim())
        .filter(Boolean)
        .map((time) => time.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const timeWords = customTimes.length ? `${TIME_WORDS}|${customTimes.join("|")}` : TIME_WORDS;
    const dashTime = rest.match(new RegExp(`\\s+-\\s+(${timeWords})\\.?${trailing}\\s*$`, "i"));
    if (dashTime && dashTime[1]) {
        timeOfDay = dashTime[1].toUpperCase();
        rest = rest.slice(0, -dashTime[0].length);
    } else {
        const dotTime = rest.match(new RegExp(`\\.\\s*(${timeWords})\\.?${trailing}\\s*$`, "i"));
        if (dotTime && dotTime[1]) {
            timeOfDay = dotTime[1].toUpperCase();
            rest = rest.slice(0, -dotTime[0].length);
        }
    }

    const location = rest.replace(/^[\s.]+|[\s.]+$/g, "").toUpperCase();
    return { prefix, location, timeOfDay };
}

export function characterKey(raw: string): string {
    return raw
        .replace(/\r?\n/g, " ")
        .replace(/\s*\([^)]*\)\s*/g, "")
        .trim()
        .toUpperCase();
}
