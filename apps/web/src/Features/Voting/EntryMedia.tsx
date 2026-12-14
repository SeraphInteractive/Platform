import type { ReactNode } from "react";
import { cn } from "@/Lib/Utils";

const imagePattern = /\.(?:png|jpe?g|gif|webp)$/iu;
const videoPattern = /\.(?:mp4|webm|mov)$/iu;

function mediaKind(url: string, hint?: "image" | "video" | null): "image" | "video" | null {
    let pathname: string;
    try {
        const parsed = new URL(url);
        if (parsed.protocol === "blob:") {
            return hint ?? null;
        }
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
            return null;
        }
        pathname = parsed.pathname;
    } catch {
        return null;
    }
    if (imagePattern.test(pathname)) {
        return "image";
    }
    if (videoPattern.test(pathname)) {
        return "video";
    }
    return hint ?? null;
}

function safeCaptionsTrackUrl(url: string | null): string | null {
    if (url === null) {
        return null;
    }
    if (url.startsWith("blob:")) {
        return url;
    }
    if (url.startsWith("/")) {
        return url;
    }
    return null;
}

interface EntryMediaProps {
    readonly url: string | null;
    readonly title: string;
    readonly mediaKindHint?: "image" | "video" | null;
    readonly className?: string;
    readonly controls?: boolean;
    /** Same-origin (API path or blob:) WebVTT captions for a video. */
    readonly captionsUrl?: string | null;
}

export function EntryMedia({ url, title, mediaKindHint, className, controls = true, captionsUrl = null }: EntryMediaProps): ReactNode {
    if (url === null) {
        return null;
    }
    const kind = mediaKind(url, mediaKindHint);
    const frame = cn("bg-muted aspect-video w-full overflow-hidden border object-cover", className);
    const safeCaptionsUrl = safeCaptionsTrackUrl(captionsUrl);
    if (kind === "image") {
        return <img src={url} alt={title} loading="lazy" decoding="async" referrerPolicy="no-referrer" className={frame} />;
    }
    if (kind === "video") {
        // captions are optional for community uploads, so the track is conditional and the rule cannot see it
        return (
            // eslint-disable-next-line jsx-a11y/media-has-caption
            <video src={url} controls={controls} preload="metadata" playsInline className={frame} aria-label={title}>
                {safeCaptionsUrl !== null && <track kind="captions" src={safeCaptionsUrl} srcLang="en" label="English" default />}
            </video>
        );
    }
    return null;
}

export function EntryThumbnail({
    url,
    title,
    mediaKindHint,
    className
}: {
    readonly url: string | null;
    readonly title: string;
    readonly mediaKindHint?: "image" | "video" | null;
    readonly className?: string;
}): ReactNode {
    if (url === null) {
        return null;
    }
    const kind = mediaKind(url, mediaKindHint);
    const frame = cn("bg-muted size-full object-cover", className);
    if (kind === "image") {
        return <img src={url} alt={title} loading="lazy" decoding="async" referrerPolicy="no-referrer" className={frame} />;
    }
    if (kind === "video") {
        return <video src={url} preload="metadata" muted playsInline className={frame} aria-label={title} />;
    }
    return null;
}
