"use client";

import {
    captionsContentType,
    EntryStatus,
    fieldRules,
    MediaContentType,
    problemOf,
    textLimits,
    type EntryDto,
    type RoundDetailDto,
    type UserSummaryDto
} from "@platform/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useMemo, useState, type ReactNode, type SubmitEvent } from "react";
import { toast } from "sonner";
import { describeError } from "@/Api/ApiClient";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { uploadToStorage } from "@/Api/Uploads";
import { CaptionsPicker } from "@/Components/Common/CaptionsPicker";
import { FilePicker } from "@/Components/Common/FilePicker";
import { RichTextInputField, TextInputField } from "@/Components/Common/FormField";
import { MarkdownText } from "@/Components/Common/MarkdownText";
import { UserChip } from "@/Components/Common/UserChip";
import { Button } from "@/Components/Ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/Components/Ui/dialog";
import { Label } from "@/Components/Ui/label";
import { Progress } from "@/Components/Ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/Components/Ui/tabs";
import { useSession } from "@/Hooks/UseSession";
import { EntryCard } from "./EntryCard";
import { EntryMedia } from "./EntryMedia";

const acceptedMediaTypes: readonly string[] = Object.values(MediaContentType);
const videoUrlPattern = /\.(?:mp4|webm|mov)(?:$|[?#])/iu;

interface EntryDraft {
    readonly title: string;
    readonly description: string;
    readonly file: File | null;
    readonly removeMedia: boolean;
    readonly captions: File | null;
    readonly captionsProblem: string | null;
    readonly removeCaptions: boolean;
}

function emptyDraft(entry: EntryDto | undefined): EntryDraft {
    return {
        title: entry?.title ?? "",
        description: entry?.description ?? "",
        file: null,
        removeMedia: false,
        captions: null,
        captionsProblem: null,
        removeCaptions: false
    };
}

// the video the entry will have after saving: a newly picked one, or the current one if it is kept
function hasVideoAfterSave(draft: EntryDraft, entry: EntryDto | undefined): boolean {
    if (draft.file !== null) {
        return draft.file.type.startsWith("video/");
    }
    return !draft.removeMedia && entry?.mediaUrl !== null && entry?.mediaUrl !== undefined && videoUrlPattern.test(entry.mediaUrl);
}

function fileProblem(file: File | null): string | null {
    return file !== null && !acceptedMediaTypes.includes(file.type)
        ? "Media must be a PNG, JPEG, GIF or WebP image, or an MP4, WebM or MOV video."
        : null;
}

function validate(draft: EntryDraft): string | null {
    return (
        problemOf(fieldRules.entryTitle, draft.title) ??
        problemOf(fieldRules.entryDescription, draft.description) ??
        fileProblem(draft.file) ??
        draft.captionsProblem
    );
}

interface EntryFormDialogProps {
    readonly mode: "create" | "edit";
    readonly roundId: string;
    readonly entry?: EntryDto;
    readonly trigger: ReactNode;
}

function EntryFormDialog({ mode, roundId, entry, trigger }: EntryFormDialogProps): ReactNode {
    const formId = useId();
    const { user } = useSession();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState<EntryDraft>(() => emptyDraft(entry));
    const [formKey, setFormKey] = useState(0);
    const [uploadProgress, setUploadProgress] = useState<number | null>(null);
    const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
    const [localCaptionsUrl, setLocalCaptionsUrl] = useState<string | null>(null);

    useEffect(() => {
        if (draft.file === null) {
            setLocalPreviewUrl(null);
            return;
        }
        const objectUrl = URL.createObjectURL(draft.file);
        setLocalPreviewUrl(objectUrl);
        return () => {
            URL.revokeObjectURL(objectUrl);
        };
    }, [draft.file]);

    useEffect(() => {
        if (draft.captions === null || draft.captionsProblem !== null) {
            setLocalCaptionsUrl(null);
            return;
        }
        const objectUrl = URL.createObjectURL(draft.captions);
        setLocalCaptionsUrl(objectUrl);
        return () => {
            URL.revokeObjectURL(objectUrl);
        };
    }, [draft.captions, draft.captionsProblem]);

    const resetForm = (): void => {
        setDraft(emptyDraft(entry));
        setUploadProgress(null);
        setFormKey((k) => k + 1);
    };

    const submit = useMutation({
        mutationFn: async (input: EntryDraft) => {
            let uploadedKey: string | undefined = undefined;
            if (input.file !== null) {
                const upload = await platformApi.requestMediaUpload(input.file.type as MediaContentType, input.file.size);
                setUploadProgress(0);
                await uploadToStorage(upload, input.file, setUploadProgress);
                uploadedKey = upload.key;
            }
            const withVideo = hasVideoAfterSave(input, entry);
            let uploadedCaptionsKey: string | undefined = undefined;
            if (withVideo && input.captions !== null) {
                const captions =
                    input.captions.type === captionsContentType
                        ? input.captions
                        : new Blob([input.captions], { type: captionsContentType });
                const upload = await platformApi.requestCaptionsUpload(captions.size);
                setUploadProgress(0);
                await uploadToStorage(upload, captions, setUploadProgress);
                uploadedCaptionsKey = upload.key;
            }
            const trimmedDescription = input.description.trim();
            const description = trimmedDescription.length === 0 ? null : trimmedDescription;

            if (mode === "edit" && entry !== undefined) {
                const mediaKey = uploadedKey !== undefined ? uploadedKey : input.removeMedia ? null : undefined;
                const captionsKey = uploadedCaptionsKey !== undefined ? uploadedCaptionsKey : input.removeCaptions ? null : undefined;
                return platformApi.updateEntry(roundId, entry.id, {
                    title: input.title.trim(),
                    description,
                    ...(mediaKey === undefined ? {} : { mediaKey }),
                    ...(captionsKey === undefined ? {} : { captionsKey })
                });
            }
            return platformApi.createEntry(roundId, {
                title: input.title.trim(),
                description,
                mediaKey: uploadedKey ?? null,
                captionsKey: uploadedCaptionsKey ?? null
            });
        },
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.round(roundId) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.myEntries });
            void queryClient.invalidateQueries({ queryKey: queryKeys.approvedEntries(roundId) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.entriesAll(roundId) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.roundsAll });
            toast.success(
                mode === "edit"
                    ? "Entry updated. Changes remain private until staff review after submissions close."
                    : "Entry submitted. You can preview and edit it on your Profile until submissions close."
            );
            resetForm();
            setOpen(false);
        },
        onError: (error) => {
            toast.error(describeError(error));
        },
        onSettled: () => {
            setUploadProgress(null);
        }
    });

    const handleOpenChange = (next: boolean): void => {
        if (submit.isPending) {
            return;
        }
        if (next) {
            resetForm();
        }
        setOpen(next);
    };

    const problem = validate(draft);
    const onSubmit = (event: SubmitEvent<HTMLFormElement>): void => {
        event.preventDefault();
        if (problem === null && !submit.isPending) {
            submit.mutate(draft);
        }
    };

    const previewMediaUrl = localPreviewUrl ?? (!draft.removeMedia && entry?.mediaUrl !== undefined ? entry.mediaUrl : null);
    const withVideo = hasVideoAfterSave(draft, entry);
    // a new video drops the current captions on save unless new ones are picked
    const keepsCurrentCaptions = mode === "edit" && draft.file === null && !draft.removeMedia && !draft.removeCaptions;
    const currentCaptionsUrl = entry?.captionsUrl ?? null;
    const previewCaptionsUrl = !withVideo ? null : (localCaptionsUrl ?? (keepsCurrentCaptions ? currentCaptionsUrl : null));
    const previewMediaKindHint: "image" | "video" | null =
        draft.file !== null ? (draft.file.type.startsWith("video/") ? "video" : "image") : null;
    const previewTitle = draft.title.trim().length > 0 ? draft.title.trim() : "Untitled proposal";
    const previewDescription = draft.description.trim().length > 0 ? draft.description.trim() : null;
    const previewAuthor: UserSummaryDto | null = useMemo(() => {
        if (entry?.author !== undefined && entry.author !== null) {
            return entry.author;
        }
        if (user === null) {
            return null;
        }
        return { id: user.id, username: user.username, avatarUrl: user.avatarUrl };
    }, [entry?.author, user]);

    const hasExistingMedia =
        mode === "edit" && entry?.mediaUrl !== null && entry?.mediaUrl !== undefined && !draft.removeMedia && draft.file === null;

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogTrigger asChild>{trigger}</DialogTrigger>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
                <DialogHeader>
                    <DialogTitle>{mode === "edit" ? "Edit proposed entry" : "Propose an entry"}</DialogTitle>
                    <DialogDescription>
                        {mode === "edit"
                            ? "Update your proposal and preview how it will appear once staff shortlist finalists for voting."
                            : "Submissions stay private until supervisors review finalists in Under Review. You can edit on your Profile while the round is open."}
                    </DialogDescription>
                </DialogHeader>

                <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,300px)]">
                    <form key={formKey} id={formId} onSubmit={onSubmit} className="space-y-4">
                        <TextInputField
                            id={`${formId}-title`}
                            label="Title"
                            value={draft.title}
                            rule={fieldRules.entryTitle}
                            limit={textLimits.entryTitle}
                            hint="Keep it short. Put the detail in the description."
                            required
                            autoComplete="off"
                            disabled={submit.isPending}
                            onValueChange={(title) => {
                                setDraft((current) => ({ ...current, title }));
                            }}
                        />
                        <RichTextInputField
                            id={`${formId}-description`}
                            label="Description (optional)"
                            hint="For a video, describe what happens in it for people who can't see or hear it."
                            value={draft.description}
                            rule={fieldRules.entryDescription}
                            limit={textLimits.entryDescription}
                            disabled={submit.isPending}
                            onValueChange={(description) => {
                                setDraft((current) => ({ ...current, description }));
                            }}
                        />
                        <div className="space-y-2">
                            <Label htmlFor={`${formId}-media`}>Media (optional)</Label>
                            {hasExistingMedia && (
                                <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/20 px-3 py-2 text-xs">
                                    <span className="text-muted-foreground truncate">
                                        Current media attached. Pick a file below to replace it.
                                    </span>
                                    <Button
                                        type="button"
                                        size="xs"
                                        variant="ghost"
                                        disabled={submit.isPending}
                                        onClick={() => {
                                            setDraft((current) => ({ ...current, removeMedia: true }));
                                        }}
                                    >
                                        <Trash2 className="size-3.5" />
                                        Remove<span className="sr-only"> current media</span>
                                    </Button>
                                </div>
                            )}
                            {mode === "edit" && draft.removeMedia && entry?.mediaUrl !== null && draft.file === null && (
                                <div className="flex items-center justify-between gap-2 rounded-md border border-dashed px-3 py-2 text-xs">
                                    <span className="text-muted-foreground">Current media will be removed on save.</span>
                                    <Button
                                        type="button"
                                        size="xs"
                                        variant="ghost"
                                        disabled={submit.isPending}
                                        onClick={() => {
                                            setDraft((current) => ({ ...current, removeMedia: false }));
                                        }}
                                    >
                                        Undo
                                    </Button>
                                </div>
                            )}
                            <FilePicker
                                id={`${formId}-media`}
                                file={draft.file}
                                accept={acceptedMediaTypes.join(",")}
                                disabled={submit.isPending}
                                invalid={fileProblem(draft.file) !== null}
                                onChange={(file) => {
                                    setDraft((current) => ({ ...current, file, removeMedia: file !== null ? false : current.removeMedia }));
                                }}
                            />
                            {fileProblem(draft.file) !== null && <p className="text-destructive text-xs">{fileProblem(draft.file)}</p>}
                        </div>
                        {withVideo && (
                            <CaptionsPicker
                                id={`${formId}-captions`}
                                file={draft.captions}
                                problem={draft.captionsProblem}
                                disabled={submit.isPending}
                                onChange={(captions, captionsProblem) => {
                                    setDraft((current) => ({
                                        ...current,
                                        captions,
                                        captionsProblem,
                                        removeCaptions: captions !== null ? false : current.removeCaptions
                                    }));
                                }}
                            >
                                {currentCaptionsUrl !== null && keepsCurrentCaptions && draft.captions === null && (
                                    <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/20 px-3 py-2 text-xs">
                                        <span className="text-muted-foreground truncate">
                                            Current captions attached. Pick a file below to replace them.
                                        </span>
                                        <Button
                                            type="button"
                                            size="xs"
                                            variant="ghost"
                                            disabled={submit.isPending}
                                            onClick={() => {
                                                setDraft((current) => ({ ...current, removeCaptions: true }));
                                            }}
                                        >
                                            <Trash2 className="size-3.5" />
                                            Remove<span className="sr-only"> current captions</span>
                                        </Button>
                                    </div>
                                )}
                                {currentCaptionsUrl !== null && draft.removeCaptions && draft.captions === null && (
                                    <div className="flex items-center justify-between gap-2 rounded-md border border-dashed px-3 py-2 text-xs">
                                        <span className="text-muted-foreground">Current captions will be removed on save.</span>
                                        <Button
                                            type="button"
                                            size="xs"
                                            variant="ghost"
                                            disabled={submit.isPending}
                                            onClick={() => {
                                                setDraft((current) => ({ ...current, removeCaptions: false }));
                                            }}
                                        >
                                            Undo
                                        </Button>
                                    </div>
                                )}
                                {currentCaptionsUrl !== null && mode === "edit" && draft.file !== null && draft.captions === null && (
                                    <p className="text-muted-foreground text-xs">
                                        Replacing the video removes its current captions. Pick captions for the new video.
                                    </p>
                                )}
                            </CaptionsPicker>
                        )}
                        {uploadProgress !== null && <Progress value={uploadProgress * 100} aria-label="Upload progress" />}
                    </form>

                    <div className="space-y-2.5">
                        <p className="text-muted-foreground text-xs font-medium uppercase tracking-wider">Web preview</p>
                        <Tabs defaultValue="card" className="space-y-3">
                            <TabsList className="w-full">
                                <TabsTrigger value="card" className="flex-1 text-xs">
                                    Grid card
                                </TabsTrigger>
                                <TabsTrigger value="detail" className="flex-1 text-xs">
                                    Detail view
                                </TabsTrigger>
                            </TabsList>
                            <TabsContent value="card" className="mt-0">
                                <EntryCard
                                    title={previewTitle}
                                    description={previewDescription}
                                    status={entry?.status ?? EntryStatus.PendingReview}
                                    mediaUrl={previewMediaUrl}
                                    mediaKindHint={previewMediaKindHint}
                                    author={previewAuthor}
                                    createdAt={entry?.createdAt}
                                    isMyEntry
                                />
                            </TabsContent>
                            <TabsContent value="detail" className="mt-0">
                                <div className="bg-card space-y-3 rounded-xl border p-3.5 text-sm">
                                    {previewMediaUrl !== null && (
                                        <div className="overflow-hidden rounded-lg border bg-black/30">
                                            <EntryMedia
                                                url={previewMediaUrl}
                                                mediaKindHint={previewMediaKindHint}
                                                title={previewTitle}
                                                controls
                                                captionsUrl={previewCaptionsUrl}
                                                className="max-h-48 object-contain"
                                            />
                                        </div>
                                    )}
                                    <div className="space-y-1">
                                        <h3 className="font-semibold leading-snug break-words">{previewTitle}</h3>
                                        {previewAuthor !== null && <UserChip user={previewAuthor} prefix="@" size="xs" />}
                                    </div>
                                    {previewDescription !== null ? (
                                        <div className="bg-muted/30 rounded-lg border p-2.5 text-xs leading-relaxed">
                                            <MarkdownText>{previewDescription}</MarkdownText>
                                        </div>
                                    ) : (
                                        <p className="text-muted-foreground text-xs italic">No pitch description added yet.</p>
                                    )}
                                </div>
                            </TabsContent>
                        </Tabs>
                    </div>
                </div>

                <DialogFooter>
                    <Button type="submit" form={formId} disabled={problem !== null || submit.isPending}>
                        {submit.isPending
                            ? mode === "edit"
                                ? "Saving..."
                                : "Submitting..."
                            : mode === "edit"
                              ? "Save changes"
                              : "Submit entry"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function SubmitEntryDialog({ round }: { readonly round: RoundDetailDto }): ReactNode {
    return (
        <EntryFormDialog
            mode="create"
            roundId={round.id}
            trigger={
                <Button size="sm">
                    <Plus />
                    Propose entry
                </Button>
            }
        />
    );
}

export function EditEntryProposalDialog({ entry }: { readonly entry: EntryDto }): ReactNode {
    return (
        <EntryFormDialog
            mode="edit"
            roundId={entry.roundId}
            entry={entry}
            trigger={
                <Button size="xs" variant="outline">
                    <Pencil className="size-3" />
                    Edit
                </Button>
            }
        />
    );
}
