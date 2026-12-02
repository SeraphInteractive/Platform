"use client";

import {
    deliverableContentTypes,
    DeliverableKind,
    fieldRules,
    problemOf,
    Role,
    SubmissionStatus,
    type ShotDetailDto,
    textLimits
} from "@platform/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type SubmitEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { describeError } from "@/Api/ApiClient";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { uploadToStorage } from "@/Api/Uploads";
import { FilePicker } from "@/Components/Common/FilePicker";
import { RichTextInputField } from "@/Components/Common/FormField";
import { Button } from "@/Components/Ui/button";
import { Checkbox } from "@/Components/Ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/Components/Ui/dialog";
import { Label } from "@/Components/Ui/label";
import { Progress } from "@/Components/Ui/progress";
import { useSession } from "@/Hooks/UseSession";
import { hasAtLeast } from "@/Lib/Roles";

const blendContentType = "application/octet-stream";

interface WorkDraft {
    readonly video: File | null;
    readonly blend: File | null;
    readonly useSyncedCheckpoint: boolean;
    readonly notes: string;
}

function videoProblem(video: File | null): string | null {
    return video !== null && !deliverableContentTypes[DeliverableKind.Video].includes(video.type)
        ? "The video must be MP4, WebM or MOV."
        : null;
}

function blendProblem(blend: File | null): string | null {
    return blend !== null && !blend.name.toLowerCase().endsWith(".blend") ? "The project file must be a .blend file." : null;
}

function validate(draft: WorkDraft, hasSyncedCheckpoint: boolean): string | null {
    const vProblem = videoProblem(draft.video);
    if (vProblem !== null) {
        return vProblem;
    }
    const bProblem = blendProblem(draft.blend);
    if (bProblem !== null) {
        return bProblem;
    }
    const usingSynced = draft.blend === null && draft.useSyncedCheckpoint && hasSyncedCheckpoint;
    if (draft.video === null && draft.blend === null && !usingSynced) {
        return "Attach a rendered video, a .blend file, or push a synced .blend checkpoint first.";
    }
    return problemOf(fieldRules.workNotes, draft.notes);
}

export function SubmitWorkDialog({ shot }: { readonly shot: ShotDetailDto }): ReactNode {
    const formId = useId();
    const { user } = useSession();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState<WorkDraft>({ video: null, blend: null, useSyncedCheckpoint: true, notes: "" });
    const [progress, setProgress] = useState<{ readonly label: string; readonly value: number } | null>(null);

    const canUseWorkspace = hasAtLeast(user, Role.Contributor);
    const manifest = useQuery({
        queryKey: queryKeys.workspaceManifest({ shotId: shot.id }),
        queryFn: () => platformApi.workspaceManifest({ shotId: shot.id }),
        enabled: open && canUseWorkspace,
        retry: false
    });
    const syncedBlend =
        manifest.data?.entries.find(
            (entry) => !entry.isDeleted && entry.shotId === shot.id && entry.path.toLowerCase().endsWith(".blend")
        ) ?? null;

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
                useSyncedCheckpoint: blendKey === null && input.useSyncedCheckpoint && syncedBlend !== null,
                notes: notes.length === 0 ? null : notes
            });
        },
        onSuccess: (submission) => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.shot(shot.id) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.shotsAll });
            toast.success(`Version ${submission.version} submitted for review.`);
            setDraft({ video: null, blend: null, useSyncedCheckpoint: true, notes: "" });
            setOpen(false);
        },
        onError: (error) => {
            toast.error(describeError(error));
        },
        onSettled: () => {
            setProgress(null);
        }
    });

    const problem = validate(draft, syncedBlend !== null);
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
                        Use your synced Blender workspace checkpoint or attach a rendered video and .blend file for supervisor review.
                    </DialogDescription>
                </DialogHeader>
                <form onSubmit={onSubmit} className="space-y-4">
                    {syncedBlend !== null && (
                        <div className="bg-muted/40 space-y-2 rounded-md border p-3">
                            <div className="flex items-start gap-2.5">
                                <Checkbox
                                    id={`${formId}-synced`}
                                    checked={draft.useSyncedCheckpoint && draft.blend === null}
                                    disabled={submit.isPending || draft.blend !== null}
                                    onCheckedChange={(checked) => {
                                        setDraft((current) => ({ ...current, useSyncedCheckpoint: checked === true }));
                                    }}
                                />
                                <div className="space-y-0.5 text-xs">
                                    <Label htmlFor={`${formId}-synced`} className="font-medium">
                                        Attach latest synced Blender file (v{syncedBlend.version})
                                    </Label>
                                    <p className="text-muted-foreground font-mono">{syncedBlend.path}</p>
                                </div>
                            </div>
                        </div>
                    )}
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
                    <div className="space-y-2">
                        <Label htmlFor={`${formId}-blend`}>Project file (.blend{syncedBlend !== null ? ", optional override" : ""})</Label>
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
                            Push your scene directly from the Blender add-on, or attach a standalone .blend file here.
                        </p>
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
                    {problem !== null && (draft.video !== null || draft.blend !== null) && (
                        <p className="text-destructive text-xs">{problem}</p>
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
