// Optional WebVTT caption files that uploaders attach to their videos (WCAG 2.2 success criterion 1.2.2).
export const captionsContentType = "text/vtt";
export const captionsExtension = ".vtt";
export const captionsMaxBytes = 512 * 1024;

const webVttSignature = /^\uFEFF?WEBVTT(?:[ \t\r\n]|$)/u;

/** True when the text opens with the WebVTT signature line, optionally after a byte order mark. */
export function isWebVtt(text: string): boolean {
    return webVttSignature.test(text);
}
