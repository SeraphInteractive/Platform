import { useCallback, type ReactNode, type RefCallback } from "react";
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

// captions from the api are same-origin paths; anything else (including protocol-relative "//host") is dropped
function sameOriginPath(url: string | null): string | null {
    return url !== null && url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\") ? url : null;
}

type FileSourceElement = HTMLImageElement | HTMLVideoElement | HTMLTrackElement;

// shows a picked file without passing its object url around as a string: the url is made, attached and revoked here
function useFileSource<T extends FileSourceElement>(file: Blob | null): RefCallback<T> {
    return useCallback(
        (element: T | null) => {
            if (element === null || file === null) {
                return undefined;
            }
            const objectUrl = URL.createObjectURL(file);
            element.src = objectUrl;
            return () => {
                URL.revokeObjectURL(objectUrl);
            };
        },
        [file]
    );
}

interface EntryMediaProps {
    /** Media url from the api. Ignored when `file` is given. */
    readonly url: string | null;
    /** A file the user just picked, previewed in place of `url`. */
    readonly file?: File | null;
    readonly title: string;
    readonly mediaKindHint?: "image" | "video" | null;
    readonly className?: string;
    readonly controls?: boolean;
    /** Same-origin WebVTT captions for a video, from the api. Ignored when `captionsFile` is given. */
    readonly captionsUrl?: string | null;
    /** A WebVTT file the user just picked, previewed in place of `captionsUrl`. */
    readonly captionsFile?: Blob | null;
}

export function EntryMedia({
    url,
    file = null,
    title,
    mediaKindHint,
    className,
    controls = true,
    captionsUrl = null,
    captionsFile = null
}: EntryMediaProps): ReactNode {
    const imageRef = useFileSource<HTMLImageElement>(file);
    const videoRef = useFileSource<HTMLVideoElement>(file);
    const trackRef = useFileSource<HTMLTrackElement>(captionsFile);
    const remoteUrl = file === null ? url : null;
    if (file === null && remoteUrl === null) {
        return null;
    }
    const kind =
        file !== null
            ? file.type.startsWith("video/")
                ? "video"
                : file.type.startsWith("image/")
                  ? "image"
                  : null
            : mediaKind(remoteUrl ?? "", mediaKindHint);
    const remoteCaptions = captionsFile === null ? sameOriginPath(captionsUrl) : null;
    const frame = cn("bg-muted aspect-video w-full overflow-hidden border object-cover", className);
    if (kind === "image") {
        return (
            <img
                ref={imageRef}
                src={remoteUrl ?? undefined}
                alt={title}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                className={frame}
            />
        );
    }
    if (kind === "video") {
        // captions are optional for community uploads, so the track is conditional and the rule cannot see it
        return (
            // eslint-disable-next-line jsx-a11y/media-has-caption
            <video
                ref={videoRef}
                src={remoteUrl ?? undefined}
                controls={controls}
                preload="metadata"
                playsInline
                className={frame}
                aria-label={title}
            >
                {captionsFile !== null ? (
                    <track ref={trackRef} kind="captions" srcLang="en" label="English" default />
                ) : (
                    remoteCaptions !== null && <track kind="captions" src={remoteCaptions} srcLang="en" label="English" default />
                )}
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
