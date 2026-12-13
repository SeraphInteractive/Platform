import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// WCAG 2.2 contrast checks for the theme tokens in globals.css (1.4.3 text, 1.4.11 non-text).
// Tokens are oklch(L C H); they are converted to sRGB and compared with the WCAG relative-luminance formula.

type Rgb = readonly [number, number, number];
type Tokens = ReadonlyMap<string, Rgb>;

const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");

function tokensOf(selector: string): Map<string, Rgb> {
    const start = css.indexOf(`${selector} {`);
    if (start < 0) {
        throw new Error(`No ${selector} block in globals.css`);
    }
    const body = css.slice(start, css.indexOf("}", start));
    const tokens = new Map<string, Rgb>();
    for (const match of body.matchAll(/--([\w-]+):\s*oklch\(([^)]+)\)/gu)) {
        const [l, c, h] = (match[2] ?? "").trim().split(/\s+/u).map(Number);
        tokens.set(match[1] ?? "", oklchToLinearSrgb(l ?? 0, c ?? 0, h ?? 0));
    }
    return tokens;
}

function oklchToLinearSrgb(lightness: number, chroma: number, hue: number): Rgb {
    const a = chroma * Math.cos((hue * Math.PI) / 180);
    const b = chroma * Math.sin((hue * Math.PI) / 180);
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const clamp = (value: number): number => Math.min(1, Math.max(0, value));
    return [
        clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
    ];
}

const encode = (value: number): number => (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055);
const decode = (value: number): number => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);

/** Colour `front` at `alpha` over `back`, blended in sRGB like the browser does. */
function over(front: Rgb, alpha: number, back: Rgb): Rgb {
    const mix = (index: 0 | 1 | 2): number => decode(encode(front[index]) * alpha + encode(back[index]) * (1 - alpha));
    return [mix(0), mix(1), mix(2)];
}

function luminance([r, g, b]: Rgb): number {
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(first: Rgb, second: Rgb): number {
    const [light, dark] = [luminance(first), luminance(second)].sort((x, y) => y - x) as [number, number];
    return (light + 0.05) / (dark + 0.05);
}

function token(tokens: Tokens, name: string): Rgb {
    const value = tokens.get(name);
    if (value === undefined) {
        throw new Error(`Missing token --${name}`);
    }
    return value;
}

const light = tokensOf(":root");
const themes: [string, Tokens][] = [
    ["light", light],
    ["dark", new Map([...light, ...tokensOf(".dark")])]
];

// [foreground, background, minimum ratio]
const textPairs: [string, string, number][] = [
    ["foreground", "background", 4.5],
    ["foreground", "card", 4.5],
    ["card-foreground", "card", 4.5],
    ["popover-foreground", "popover", 4.5],
    ["muted-foreground", "background", 4.5],
    ["muted-foreground", "card", 4.5],
    ["muted-foreground", "popover", 4.5],
    ["muted-foreground", "muted", 4.5],
    ["muted-foreground", "secondary", 4.5],
    ["muted-foreground", "accent", 4.5],
    ["muted-foreground", "sidebar", 4.5],
    ["primary-foreground", "primary", 4.5],
    ["secondary-foreground", "secondary", 4.5],
    ["accent-foreground", "accent", 4.5],
    ["primary", "background", 4.5],
    ["primary", "card", 4.5],
    ["destructive", "background", 4.5],
    ["destructive", "card", 4.5],
    ["success", "background", 4.5],
    ["success", "card", 4.5],
    ["warning", "background", 4.5],
    ["warning", "card", 4.5],
    ["info", "background", 4.5],
    ["info", "card", 4.5],
    ["sidebar-foreground", "sidebar", 4.5],
    ["sidebar-accent-foreground", "sidebar-accent", 4.5],
    ["sidebar-primary-foreground", "sidebar-primary", 4.5],
    // non-text: focus ring and form control borders need 3:1 against the page
    ["ring", "background", 3],
    ["ring", "card", 3],
    ["input", "background", 3],
    ["input", "card", 3]
];

describe.each(themes)("%s theme contrast", (_name, tokens) => {
    it.each(textPairs)("--%s on --%s reaches %s:1", (front, back, minimum) => {
        expect(ratio(token(tokens, front), token(tokens, back))).toBeGreaterThanOrEqual(minimum);
    });

    it("keeps primary button text readable on hover (bg-primary/90)", () => {
        const hovered = over(token(tokens, "primary"), 0.9, token(tokens, "background"));
        expect(ratio(token(tokens, "primary-foreground"), hovered)).toBeGreaterThanOrEqual(4.5);
    });
});

describe("destructive buttons (white text)", () => {
    const white: Rgb = [1, 1, 1];
    it("light: bg-destructive and its hover", () => {
        const destructive = token(light, "destructive");
        expect(ratio(white, destructive)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(white, over(destructive, 0.9, token(light, "background")))).toBeGreaterThanOrEqual(4.5);
    });
    it("dark: dark:bg-destructive/60", () => {
        const dark = themes[1]![1];
        expect(ratio(white, over(token(dark, "destructive"), 0.6, token(dark, "background")))).toBeGreaterThanOrEqual(4.5);
    });
});
