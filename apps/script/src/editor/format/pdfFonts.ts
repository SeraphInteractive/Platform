import type { jsPDF } from "jspdf";

interface FontFiles {
    normal: string;
    bold: string;
    italic: string;
    bolditalic: string;
}

let cachedFonts: FontFiles | null = null;
let inflight: Promise<FontFiles | null> | null = null;

function bytesToBase64(bytes: Uint8Array): string {
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
}

async function fetchFontBase64(url: string): Promise<string> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`font fetch failed: ${url}`);
    const buf = await res.arrayBuffer();
    return bytesToBase64(new Uint8Array(buf));
}

export async function preloadCourierPrime(): Promise<FontFiles | null> {
    if (typeof window === "undefined" || typeof fetch === "undefined") return null;
    if (cachedFonts) return cachedFonts;
    if (inflight) return inflight;

    inflight = Promise.all([
        fetchFontBase64("/studio/script/fonts/CourierPrime-Regular.ttf"),
        fetchFontBase64("/studio/script/fonts/CourierPrime-Bold.ttf"),
        fetchFontBase64("/studio/script/fonts/CourierPrime-Italic.ttf"),
        fetchFontBase64("/studio/script/fonts/CourierPrime-BoldItalic.ttf")
    ])
        .then(([normal, bold, italic, bolditalic]) => {
            cachedFonts = { normal, bold, italic, bolditalic };
            return cachedFonts;
        })
        .catch(() => null)
        .finally(() => {
            inflight = null;
        });

    return inflight;
}

// returns the jspdf font family name to use ("CourierPrime" when loaded, else built-in "courier")
export function registerCourierPrime(pdf: jsPDF, loaded?: FontFiles | null): string {
    const fonts = loaded ?? cachedFonts;
    if (!fonts) return "courier";
    try {
        pdf.addFileToVFS("CourierPrime-Regular.ttf", fonts.normal);
        pdf.addFont("CourierPrime-Regular.ttf", "CourierPrime", "normal");
        pdf.addFileToVFS("CourierPrime-Bold.ttf", fonts.bold);
        pdf.addFont("CourierPrime-Bold.ttf", "CourierPrime", "bold");
        pdf.addFileToVFS("CourierPrime-Italic.ttf", fonts.italic);
        pdf.addFont("CourierPrime-Italic.ttf", "CourierPrime", "italic");
        pdf.addFileToVFS("CourierPrime-BoldItalic.ttf", fonts.bolditalic);
        pdf.addFont("CourierPrime-BoldItalic.ttf", "CourierPrime", "bolditalic");
        return "CourierPrime";
    } catch {
        return "courier";
    }
}
