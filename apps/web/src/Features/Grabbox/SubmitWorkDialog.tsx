"use client";

import {
    captionsContentType,
    deliverableContentTypes,
    DeliverableKind,
    fieldRules,
    problemOf,
    SubmissionStatus,
    type ShotDetailDto,
    textLimits
} from "@platform/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type SubmitEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { describeError } from "@/Api/ApiClient";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { uploadToStorage } from "@/Api/Uploads";
import { CaptionsPicker } from "@/Components/Common/CaptionsPicker";
import { FilePicker } from "@/Components/Common/FilePicker";
import { RichTextInputField } from "@/Components/Common/FormField";
import { Button } from "@/Components/Ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/Components/Ui/dialog";
import { Label } from "@/Components/Ui/label";
import { Progress } from "@/Components/Ui/progress";

const blendContentType = "application/octet-stream";

interface WorkDraft {
    readonly video: File | null;
    readonly blend: File | null;
    readonly notes: string;
    readonly captions: File | null;
    readonly captionsProblem: string | null;
}

const emptyDraft: WorkDraft = { video: null, blend: null, notes: "", captions: null, captionsProblem: null };

function videoProblem(video: File | null): string | null {
    return video !== null && !deliverableContentTypes[DeliverableKind.Video].includes(video.type)
        ? "The video must be MP4, WebM or MOV."
        : null;
}

function blendProblem(blend: File | null): string | null {
    return blend !== null && !blend.name.toLowerCase().endsWith(".blend") ? "The project file must be a .blend file." : null;
}

function validate(draft: WorkDraft): string | null {
    const vProblem = videoProblem(draft.video);
    if (vProblem !== null) {
        return vProblem;
    }
    const bProblem = blendProblem(draft.blend);
    if (bProblem !== null) {
        return bProblem;
    }
    if (draft.video === null && draft.blend === null) {
        return "Attach a rendered video or a .blend file first.";
    }
    if (draft.video !== null && draft.captionsProblem !== null) {
        return draft.captionsProblem;
    }
    return problemOf(fieldRules.workNotes, draft.notes);
}

export function SubmitWorkDialog({ shot }: { readonly shot: ShotDetailDto }): ReactNode {
    const formId = useId();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState<WorkDraft>(emptyDraft);
    const [progress, setProgress] = useState<{ readonly label: string; readonly value: number } | null>(null);

    const isRevision = shot.submissions[0]?.status === SubmissionStatus.RevisionRequested;

    const submit = useMutation({
        mutationFn: async (input: WorkDraft) => {
            let videoKey: string | null = null;
            if (input.video !== null) {
                const videoUpload = await platformApi.requestDeliverableUpload(shot.id, {
                    kind: DeliverableKind.Video,
                    fileName: input.video.name,
                    contentType: input.video.type,
                    sizeBytes: input.video.size
                });
                await uploadToStorage(videoUpload, input.video, (value) => {
                    setProgress({ label: "Uploading video", value });
                });
                videoKey = videoUpload.key;
            }
            let captionsKey: string | null = null;
            if (input.video !== null && input.captions !== null) {
                const captionsUpload = await platformApi.requestDeliverableUpload(shot.id, {
                    kind: DeliverableKind.Captions,
                    fileName: input.captions.name,
                    contentType: captionsContentType,
                    sizeBytes: input.captions.size
                });
                await uploadToStorage(captionsUpload, new Blob([input.captions], { type: captionsContentType }), (value) => {
                    setProgress({ label: "Uploading captions", value });
                });
                captionsKey = captionsUpload.key;
            }
            let blendKey: string | null = null;
            if (input.blend !== null) {
                const blendUpload = await platformApi.requestDeliverableUpload(shot.id, {
                    kind: DeliverableKind.Blend,
                    fileName: input.blend.name,
                    contentType: blendContentType,
                    sizeBytes: input.blend.size
                });
                await uploadToStorage(blendUpload, input.blend, (value) => {
                    setProgress({ label: "Uploading project file", value });
                });
                blendKey = blendUpload.key;
            }
            const notes = input.notes.trim();
            return platformApi.submitWork(shot.id, {
                videoKey,
                blendKey,
                captionsKey,
                notes: notes.length === 0 ? null : notes
            });
        },
        onSuccess: (submission) => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.shot(shot.id) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.shotsAll });
            toast.success(`Version ${submission.version} submitted for review.`);
            setDraft(emptyDraft);
            setOpen(false);
        },
        onError: (error) => {
            toast.error(describeError(error));
        },
        onSettled: () => {
            setProgress(null);
        }
    });

    const problem = validate(draft);
    const onSubmit = (event: SubmitEvent<HTMLFormElement>): void => {
        event.preventDefault();
        if (problem === null && !submit.isPending) {
            submit.mutate(draft);
        }
    };

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                // prevent closing mid-upload
                if (!submit.isPending) {
                    setOpen(next);
                }
            }}
        >
            <DialogTrigger asChild>
                <Button>{isRevision ? "Submit revision" : "Submit work"}</Button>
            </DialogTrigger>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{isRevision ? `Submit revision: ${shot.shotCode}` : `Submit work: ${shot.shotCode}`}</DialogTitle>
                    <DialogDescription>
                        Attach a rendered video (and optionally a .blend file if not managed via Clustta) for supervisor review.
                    </DialogDescription>
                </DialogHeader>
                <form onSubmit={onSubmit} className="space-y-4">
                    <div className="space-y-2">
                        <Label htmlFor={`${formId}-video`}>Rendered video (optional)</Label>
                        <FilePicker
                            id={`${formId}-video`}
                            file={draft.video}
                            accept={deliverableContentTypes[DeliverableKind.Video].join(",")}
                            disabled={submit.isPending}
                            invalid={videoProblem(draft.video) !== null}
                            onChange={(video) => {
                                setDraft((current) => ({ ...current, video }));
                            }}
                        />
                        <p className="text-muted-foreground text-xs">
                            Accepted formats: H.264 MP4/MOV or VP9/AV1 WebM. Optional when submitting a .blend file.
                        </p>
                    </div>
                    {draft.video !== null && (
                        <CaptionsPicker
                            id={`${formId}-captions`}
                            file={draft.captions}
                            problem={draft.captionsProblem}
                            disabled={submit.isPending}
                            onChange={(captions, captionsProblem) => {
                                setDraft((current) => ({ ...current, captions, captionsProblem }));
                            }}
                        />
                    )}
                    <div className="space-y-2">
                        <Label htmlFor={`${formId}-blend`}>Project file (.blend, optional)</Label>
                        <FilePicker
                            id={`${formId}-blend`}
                            file={draft.blend}
                            accept=".blend"
                            disabled={submit.isPending}
                            invalid={draft.blend !== null && blendProblem(draft.blend) !== null}
                            onChange={(blend) => {
                                setDraft((current) => ({ ...current, blend }));
                            }}
                        />
                        <p className="text-muted-foreground text-xs">
                            Optional when working in Clustta. Attach a .blend only if requested.
                        </p>
                    </div>
                    <RichTextInputField
                        id={`${formId}-notes`}
                        label="Notes for the reviewer (optional)"
                        hint="If you attach a video, describe what happens in it for reviewers who can't see or hear it."
                        value={draft.notes}
                        rule={fieldRules.workNotes}
                        limit={textLimits.workNotes}
                        disabled={submit.isPending}
                        onValueChange={(notes) => {
                            setDraft((current) => ({ ...current, notes }));
                        }}
                    />
                    {progress !== null && (
                        <div className="space-y-1">
                            <p className="text-muted-foreground text-xs">{progress.label}...</p>
                            <Progress value={progress.value * 100} aria-label={progress.label} />
                        </div>
                    )}
                    {problem !== null && problem !== draft.captionsProblem && (draft.video !== null || draft.blend !== null) && (
                        <p role="status" className="text-destructive text-xs">
                            {problem}
                        </p>
                    )}
                    <DialogFooter>
                        <Button
                            type="button"
                            variant="outline"
                            disabled={submit.isPending}
                            onClick={() => {
                                setOpen(false);
                            }}
                        >
                            Cancel
                        </Button>
                        <Button type="submit" disabled={problem !== null || submit.isPending}>
                            {submit.isPending ? "Submitting..." : "Submit for review"}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

// backward compatibility export
export { SubmitWorkDialog as SubmitWorkForm };
