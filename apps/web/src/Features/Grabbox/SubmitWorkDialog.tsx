"use client";

import {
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
import { FilePicker } from "@/Components/Common/FilePicker";
import { RichTextInputField } from "@/Components/Common/FormField";
import { Button } from "@/Components/Ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/Components/Ui/dialog";
import { Label } from "@/Components/Ui/label";
import { Progress } from "@/Components/Ui/progress";
import { ClusttaConnectDialog } from "./ClusttaConnectDialog";

interface WorkDraft {
    readonly video: File | null;
    readonly notes: string;
}

function videoProblem(video: File | null): string | null {
    return video !== null && !deliverableContentTypes[DeliverableKind.Video].includes(video.type)
        ? "The video must be MP4, WebM or MOV."
        : null;
}

function validate(draft: WorkDraft): string | null {
    if (draft.video === null) {
        return "Attach the rendered video.";
    }
    return videoProblem(draft.video) ?? problemOf(fieldRules.workNotes, draft.notes);
}

export function SubmitWorkDialog({ shot }: { readonly shot: ShotDetailDto }): ReactNode {
    const formId = useId();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState<WorkDraft>({ video: null, notes: "" });
    const [progress, setProgress] = useState<{ readonly label: string; readonly value: number } | null>(null);

    const isRevision = shot.submissions[0]?.status === SubmissionStatus.RevisionRequested;

    const submit = useMutation({
        mutationFn: async (input: WorkDraft) => {
            if (input.video === null) {
                throw new Error("Missing video.");
            }
            const videoUpload = await platformApi.requestDeliverableUpload(shot.id, {
                kind: DeliverableKind.Video,
                fileName: input.video.name,
                contentType: input.video.type,
                sizeBytes: input.video.size
            });
            await uploadToStorage(videoUpload, input.video, (value) => {
                setProgress({ label: "Uploading video", value });
            });
            const notes = input.notes.trim();
            return platformApi.submitWork(shot.id, {
                videoKey: videoUpload.key,
                notes: notes.length === 0 ? null : notes
            });
        },
        onSuccess: (submission) => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.shot(shot.id) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.shotsAll });
            toast.success(`Version ${submission.version} submitted for review.`);
            setDraft({ video: null, notes: "" });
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
                        Push your .blend checkpoint in Clustta first (using relative-linked assets), then attach a compressed viewport
                        preview video for supervisor QA.
                    </DialogDescription>
                </DialogHeader>
                <div className="flex items-center justify-between gap-3 rounded-md border bg-muted/30 px-3 py-2 text-xs">
                    <span className="text-muted-foreground">Need credentials for Clustta Desktop?</span>
                    <ClusttaConnectDialog size="xs" variant="outline" label="Connect Clustta" />
                </div>
                <form onSubmit={onSubmit} className="space-y-4">
                    <div className="space-y-2">
                        <Label htmlFor={`${formId}-video`}>Rendered preview video</Label>
                        <FilePicker
                            id={`${formId}-video`}
                            file={draft.video}
                            required
                            accept={deliverableContentTypes[DeliverableKind.Video].join(",")}
                            disabled={submit.isPending}
                            invalid={videoProblem(draft.video) !== null}
                            onChange={(video) => {
                                setDraft((current) => ({ ...current, video }));
                            }}
                        />
                        <p className="text-muted-foreground text-xs">Accepted formats: MP4, WebM, MOV.</p>
                    </div>
                    <RichTextInputField
                        id={`${formId}-notes`}
                        label="Notes for the reviewer (optional)"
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
                    {problem !== null && draft.video !== null && <p className="text-destructive text-xs">{problem}</p>}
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
