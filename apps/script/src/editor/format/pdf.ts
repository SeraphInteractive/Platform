import { jsPDF } from "jspdf";
import type { JSONContent } from "@tiptap/react";
import type { TitlePageData } from "@/types/script";
import { preloadCourierPrime, registerCourierPrime } from "./pdfFonts";

const PTS_PER_INCH = 72;
const TOP_MARGIN_PT = 1.0 * PTS_PER_INCH;
const BOTTOM_MARGIN_PT = 1.0 * PTS_PER_INCH;
const RIGHT_MARGIN_PT = 1.0 * PTS_PER_INCH;
const LINE_HEIGHT_PT = 12;

export type PdfPaperSize = "letter" | "a4";

function pageDims(size: PdfPaperSize): { width: number; height: number } {
    if (size === "a4") {
        return { width: 595.28, height: 841.89 };
    }
    return { width: 8.5 * PTS_PER_INCH, height: 11.0 * PTS_PER_INCH };
}

interface ElementSpec {
    leftPt: number;
    maxWidthPt: number;
    uppercase?: boolean;
    bold?: boolean;
    spaceBeforeLines: number;
}

// wga / final draft standard indents from left edge of page
const DEFAULT_SPEC: ElementSpec = {
    leftPt: 1.5 * PTS_PER_INCH,
    maxWidthPt: 6.0 * PTS_PER_INCH,
    spaceBeforeLines: 1
};

const ELEMENT_SPECS: Record<string, ElementSpec> = {
    sceneHeading: {
        leftPt: 1.5 * PTS_PER_INCH,
        maxWidthPt: 6.0 * PTS_PER_INCH,
        uppercase: true,
        bold: true,
        spaceBeforeLines: 2
    },
    action: {
        leftPt: 1.5 * PTS_PER_INCH,
        maxWidthPt: 6.0 * PTS_PER_INCH,
        spaceBeforeLines: 1
    },
    character: {
        leftPt: 3.7 * PTS_PER_INCH,
        maxWidthPt: 3.8 * PTS_PER_INCH,
        uppercase: true,
        bold: false,
        spaceBeforeLines: 1
    },
    parenthetical: {
        leftPt: 3.1 * PTS_PER_INCH,
        maxWidthPt: 2.4 * PTS_PER_INCH,
        spaceBeforeLines: 0
    },
    dialogue: {
        leftPt: 2.5 * PTS_PER_INCH,
        maxWidthPt: 3.5 * PTS_PER_INCH,
        spaceBeforeLines: 0
    },
    transition: {
        leftPt: 5.5 * PTS_PER_INCH,
        maxWidthPt: 2.0 * PTS_PER_INCH,
        uppercase: true,
        spaceBeforeLines: 1
    },
    shot: {
        leftPt: 1.5 * PTS_PER_INCH,
        maxWidthPt: 6.0 * PTS_PER_INCH,
        uppercase: true,
        bold: true,
        spaceBeforeLines: 1
    },
    general: DEFAULT_SPEC
};

export interface PdfExportOptions {
    includeTitlePage?: boolean;
    includeSceneNumbers?: boolean;
    headerStartingNumber?: number;
    paperSize?: PdfPaperSize;
    dialogueBreaks?: boolean;
}

export interface PdfExportResult {
    bytes: Uint8Array;
    blob: Blob;
    totalPages: number;
    save: (filename: string) => void;
}

function wrapMonospaceText(text: string, maxWidthPt: number, pdf: jsPDF): string[] {
    if (!text) return [""];
    const paragraphs = text.split(/\r?\n/);
    const resultLines: string[] = [];

    for (const paragraph of paragraphs) {
        if (!paragraph.trim()) {
            resultLines.push("");
            continue;
        }
        const words = paragraph.split(" ");
        let currentLine = "";

        for (const word of words) {
            const candidate = currentLine ? `${currentLine} ${word}` : word;
            if (pdf.getTextWidth(candidate) <= maxWidthPt) {
                currentLine = candidate;
            } else {
                if (currentLine) resultLines.push(currentLine);
                if (pdf.getTextWidth(word) > maxWidthPt) {
                    let remaining = word;
                    while (pdf.getTextWidth(remaining) > maxWidthPt) {
                        let sliceIndex = remaining.length - 1;
                        while (sliceIndex > 0 && pdf.getTextWidth(remaining.slice(0, sliceIndex)) > maxWidthPt) {
                            sliceIndex--;
                        }
                        resultLines.push(remaining.slice(0, sliceIndex));
                        remaining = remaining.slice(sliceIndex);
                    }
                    currentLine = remaining;
                } else {
                    currentLine = word;
                }
            }
        }
        if (currentLine) resultLines.push(currentLine);
    }

    return resultLines.length > 0 ? resultLines : [""];
}

function extractNodeText(node: JSONContent): string {
    if (!node.content || !Array.isArray(node.content)) return "";
    return node.content
        .map((child) => {
            if (child.type === "text") return child.text || "";
            if (child.type === "hardBreak") return "\n";
            return "";
        })
        .join("");
}

function baseCharacterName(raw: string): string {
    return raw
        .trim()
        .toUpperCase()
        .replace(/\s*\(CONT['’]D\)\s*$/i, "")
        .trim();
}

export function exportToPdf(
    doc: JSONContent,
    title = "Untitled Script",
    titlePage?: TitlePageData,
    options: PdfExportOptions = {}
): PdfExportResult {
    const paperSize: PdfPaperSize = options.paperSize ?? "letter";
    const { width: pageW, height: pageH } = pageDims(paperSize);
    const usableBottomPt = pageH - BOTTOM_MARGIN_PT;
    const rightEdgePt = pageW - RIGHT_MARGIN_PT;
    const contentWidthPt = rightEdgePt - 1.5 * PTS_PER_INCH;
    const enableDialogueBreaks = options.dialogueBreaks !== false;

    const pdf = new jsPDF({ unit: "pt", format: [pageW, pageH] });
    const fontFamily = registerCourierPrime(pdf);

    const setStyle = (style: "normal" | "bold" | "italic" = "normal", size = 12) => {
        pdf.setFont(fontFamily, style);
        pdf.setFontSize(size);
    };

    setStyle("normal", 12);

    const hasTitlePage = options.includeTitlePage !== false && !!(titlePage && (titlePage.title || titlePage.author));
    const hasEpigraphPage = hasTitlePage && Boolean(titlePage?.epigraph?.trim());
    let currentY = TOP_MARGIN_PT;
    let isFirstScriptElement = true;
    let activeCharacter = "";

    const newPage = () => {
        pdf.addPage([pageW, pageH]);
        currentY = TOP_MARGIN_PT;
        isFirstScriptElement = true;
    };

    if (hasTitlePage && titlePage) {
        const centerX = pageW / 2;
        const leftIndentPt = 1.5 * PTS_PER_INCH;

        const displayTitle = (titlePage.title || title).trim().toUpperCase();
        setStyle("bold", 16);
        const titleLines = pdf.splitTextToSize(displayTitle, Math.min(5.0 * PTS_PER_INCH, contentWidthPt));
        let titleY = pageH * 0.35;
        for (const line of titleLines) {
            pdf.text(line, centerX, titleY, { align: "center" });
            titleY += 20;
        }

        setStyle("normal", 12);
        pdf.text("Written by", centerX, titleY + 24, { align: "center" });
        pdf.text((titlePage.author || "").trim(), centerX, titleY + 48, { align: "center" });

        if (titlePage.basedOn?.trim()) {
            const basedLines = pdf.splitTextToSize(titlePage.basedOn.trim(), Math.min(4.8 * PTS_PER_INCH, contentWidthPt));
            let by = titleY + 84;
            for (const bl of basedLines) {
                pdf.text(bl, centerX, by, { align: "center" });
                by += 14;
            }
        }

        const bottomBaseY = pageH - 1.3 * PTS_PER_INCH;
        if (titlePage.contact?.trim()) {
            const contactLines = titlePage.contact.trim().split(/\r?\n/);
            let cy = bottomBaseY - (contactLines.length - 1) * 14;
            for (const line of contactLines) {
                pdf.text(line, leftIndentPt, cy);
                cy += 14;
            }
        }
        if (titlePage.draftInfo?.trim()) {
            const draft = titlePage.draftInfo.trim();
            pdf.text(draft, rightEdgePt - pdf.getTextWidth(draft), bottomBaseY);
        }

        if (hasEpigraphPage && titlePage.epigraph?.trim()) {
            newPage();
            setStyle("italic", 12);
            const epLines = wrapMonospaceText(titlePage.epigraph.trim(), contentWidthPt - 36, pdf);
            let ey = (pageH - epLines.length * 16) / 2;
            for (const el of epLines) {
                pdf.text(el, centerX, ey, { align: "center" });
                ey += 16;
            }
            setStyle("normal", 12);
        }

        newPage();
    }

    const docNodes = doc.content ?? [];

    for (let i = 0; i < docNodes.length; i++) {
        const node = docNodes[i];
        if (!node) continue;
        const type = node.type || "action";

        if (type === "pageBreak") {
            newPage();
            continue;
        }

        if (type === "scriptImage") {
            const src = (node.attrs?.src as string) || "";
            const caption = (node.attrs?.caption as string) || "";
            const imgWidthPt = Math.min(4.5 * PTS_PER_INCH, contentWidthPt);
            const imgHeightPt = 180;
            const requiredHeight = imgHeightPt + (caption ? 24 : 12);

            if (currentY + requiredHeight > usableBottomPt && !isFirstScriptElement) {
                newPage();
            }

            const imgX = 1.5 * PTS_PER_INCH + (contentWidthPt - imgWidthPt) / 2;
            if (src && (src.startsWith("data:image/") || src.startsWith("http"))) {
                try {
                    const format = src.includes("png") ? "PNG" : "JPEG";
                    pdf.addImage(src, format, imgX, currentY, imgWidthPt, imgHeightPt);
                } catch {
                    pdf.setDrawColor(180, 180, 180);
                    pdf.rect(imgX, currentY, imgWidthPt, imgHeightPt);
                }
            } else {
                pdf.setDrawColor(180, 180, 180);
                pdf.rect(imgX, currentY, imgWidthPt, imgHeightPt);
            }

            currentY += imgHeightPt + 12;
            if (caption) {
                setStyle("italic", 10);
                pdf.text(caption, 1.5 * PTS_PER_INCH + contentWidthPt / 2, currentY, { align: "center" });
                setStyle("normal", 12);
                currentY += 14;
            }
            isFirstScriptElement = false;
            continue;
        }

        const spec: ElementSpec = ELEMENT_SPECS[type] ?? DEFAULT_SPEC;
        const maxWidthPt = type === "action" || type === "sceneHeading" || type === "shot" ? contentWidthPt : spec.maxWidthPt;
        let text = extractNodeText(node);
        if (spec.uppercase) text = text.toUpperCase();

        if (!text.trim() && type !== "sceneHeading") continue;

        if (type === "character") {
            activeCharacter = baseCharacterName(text);
        } else if (type !== "parenthetical" && type !== "dialogue") {
            activeCharacter = "";
        }

        setStyle(spec.bold ? "bold" : "normal", 12);

        const lines = wrapMonospaceText(text, maxWidthPt, pdf);
        const spaceBeforePt = isFirstScriptElement ? 0 : spec.spaceBeforeLines * LINE_HEIGHT_PT;

        // widow/orphan protection: keep scene headings with >=2 lines below,
        // and character cues glued to parenthetical + first dialogue line
        let orphanReservePt = LINE_HEIGHT_PT;
        if (type === "sceneHeading") orphanReservePt = 4 * LINE_HEIGHT_PT;
        else if (type === "character") orphanReservePt = 3 * LINE_HEIGHT_PT;
        else if (type === "parenthetical") orphanReservePt = 2 * LINE_HEIGHT_PT;
        else if (type === "dialogue" && lines.length >= 2) orphanReservePt = 2 * LINE_HEIGHT_PT;

        if (
            currentY +
                spaceBeforePt +
                Math.max(orphanReservePt, type === "action" && lines.length <= 2 ? lines.length * LINE_HEIGHT_PT : 0) >
                usableBottomPt &&
            !isFirstScriptElement
        ) {
            newPage();
        } else {
            currentY += spaceBeforePt;
        }

        if (type === "sceneHeading" && options.includeSceneNumbers && node.attrs?.sceneNumber) {
            const sceneNum = String(node.attrs.sceneNumber);
            setStyle("bold", 12);
            pdf.text(sceneNum, 1.0 * PTS_PER_INCH, currentY + LINE_HEIGHT_PT);
            pdf.text(sceneNum, rightEdgePt - pdf.getTextWidth(sceneNum), currentY + LINE_HEIGHT_PT);
        }

        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
            const line = lines[lineIdx]!;
            const isLastLine = lineIdx === lines.length - 1;

            // reserve bottom slot for (MORE) when splitting dialogue mid-block
            const needsSplitCheck = enableDialogueBreaks && type === "dialogue" && !isLastLine;
            const bottomLimit = needsSplitCheck ? usableBottomPt - LINE_HEIGHT_PT : usableBottomPt;

            if (currentY + LINE_HEIGHT_PT > bottomLimit) {
                if (enableDialogueBreaks && type === "dialogue" && activeCharacter) {
                    setStyle("normal", 12);
                    pdf.text("(MORE)", 3.5 * PTS_PER_INCH, currentY + LINE_HEIGHT_PT);
                    newPage();
                    const contd = `${activeCharacter} (CONT'D)`;
                    pdf.text(contd, ELEMENT_SPECS.character!.leftPt, currentY + LINE_HEIGHT_PT);
                    currentY += LINE_HEIGHT_PT;
                } else {
                    newPage();
                }
                setStyle(spec.bold ? "bold" : "normal", 12);
            }

            const yBaseline = currentY + LINE_HEIGHT_PT;

            if (type === "transition") {
                pdf.text(line, rightEdgePt - pdf.getTextWidth(line), yBaseline);
            } else {
                pdf.text(line, spec.leftPt, yBaseline);
            }

            currentY += LINE_HEIGHT_PT;
        }

        isFirstScriptElement = false;
    }

    const totalSheets = pdf.getNumberOfPages();
    const frontSheets = (hasTitlePage ? 1 : 0) + (hasEpigraphPage ? 1 : 0);

    for (let sheet = 1; sheet <= totalSheets; sheet++) {
        if (sheet <= frontSheets) continue;
        const scriptPageNumber = sheet - frontSheets;
        if (scriptPageNumber <= 1) continue;

        pdf.setPage(sheet);
        setStyle("normal", 12);
        const pageLabel = `${scriptPageNumber}.`;
        pdf.text(pageLabel, rightEdgePt - pdf.getTextWidth(pageLabel), 0.5 * PTS_PER_INCH);
    }

    const outputBuffer = pdf.output("arraybuffer");
    const bytes = new Uint8Array(outputBuffer);
    const blob = new Blob([bytes], { type: "application/pdf" });

    return {
        bytes,
        blob,
        totalPages: Math.max(1, totalSheets - frontSheets),
        save: (filename: string) => {
            const safeName = filename.toLowerCase().replace(/[^a-z0-9]+/g, "-");
            pdf.save(`${safeName}.pdf`);
        }
    };
}

export function downloadPdf(doc: JSONContent, title: string, titlePage?: TitlePageData, options?: PdfExportOptions): void {
    const result = exportToPdf(doc, title, titlePage, options);
    const url = URL.createObjectURL(result.blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
}

export async function downloadPdfWithFonts(
    doc: JSONContent,
    title: string,
    titlePage?: TitlePageData,
    options?: PdfExportOptions
): Promise<void> {
    await preloadCourierPrime();
    downloadPdf(doc, title, titlePage, options);
}
