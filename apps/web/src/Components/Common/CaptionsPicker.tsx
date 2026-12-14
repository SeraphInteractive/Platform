"use client";

import { captionsContentType, captionsExtension, captionsMaxBytes, isWebVtt } from "@platform/contracts";
import type { ReactNode } from "react";
import { FilePicker } from "@/Components/Common/FilePicker";
import { Label } from "@/Components/Ui/label";

/** Plain-language problem with a picked captions file, or null when it is a WebVTT file within the size limit. */
export async function captionsProblem(file: File): Promise<string | null> {
    if (!file.name.toLowerCase().endsWith(captionsExtension) || (file.type !== "" && file.type !== captionsContentType)) {
        return "Captions must be a WebVTT file ending in .vtt.";
    }
    if (file.size > captionsMaxBytes) {
        return `Captions must be ${String(captionsMaxBytes / 1024)} KB or smaller.`;
    }
    if (!isWebVtt(await file.slice(0, 16).text())) {
        return "This file is not WebVTT. The first line must be WEBVTT.";
    }
    return null;
}

interface CaptionsPickerProps {
    readonly id: string;
    readonly file: File | null;
    readonly problem: string | null;
    readonly disabled?: boolean;
    readonly onChange: (file: File | null, problem: string | null) => void;
    readonly children?: ReactNode;
}

/** Optional WebVTT captions input for an uploaded video, with a hint and an inline error tied to the input. */
export function CaptionsPicker({ id, file, problem, disabled, onChange, children }: CaptionsPickerProps): ReactNode {
    const hintId = `${id}-hint`;
    const errorId = `${id}-error`;
    return (
        <div className="space-y-2">
            <Label htmlFor={id}>Captions (.vtt, optional)</Label>
            {children}
            <FilePicker
                id={id}
                file={file}
                accept={`${captionsExtension},${captionsContentType}`}
                disabled={disabled}
                invalid={problem !== null}
                describedBy={problem === null ? hintId : `${hintId} ${errorId}`}
                onChange={(next) => {
                    if (next === null) {
                        onChange(null, null);
                        return;
                    }
                    void captionsProblem(next).then((found) => {
                        onChange(next, found);
                    });
                }}
            />
            <p id={hintId} className="text-muted-foreground text-xs">
                A WebVTT file of the speech and important sounds in the video, up to {String(captionsMaxBytes / 1024)} KB. Captions let
                people who are deaf or hard of hearing follow along.
            </p>
            {problem !== null && (
                <p id={errorId} role="alert" className="text-destructive text-xs">
                    {problem}
                </p>
            )}
        </div>
    );
}
