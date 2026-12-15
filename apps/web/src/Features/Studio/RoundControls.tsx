"use client";

import {
    captionsContentType,
    fieldRules,
    finalistLimits,
    MediaContentType,
    PollType,
    problemOf,
    Role,
    RoundStatus,
    textLimits,
    validateFinalistLimits,
    validateRoundWindow,
    type RoundDto
} from "@platform/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { Pencil } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode, type SubmitEvent } from "react";
import { toast } from "sonner";
import { platformApi, type BinaryChoiceInput, type CreateRoundInput, type UpdateRoundInput } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { uploadToStorage } from "@/Api/Uploads";
import { CaptionsPicker } from "@/Components/Common/CaptionsPicker";
import { ConfirmButton } from "@/Components/Common/ConfirmButton";
import { FilePicker } from "@/Components/Common/FilePicker";
import { RichTextInputField, TextInputField } from "@/Components/Common/FormField";
import { Button } from "@/Components/Ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/Components/Ui/dialog";
import { Input } from "@/Components/Ui/input";
import { Label } from "@/Components/Ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/Components/Ui/select";
import { useSession } from "@/Hooks/UseSession";
import { fromLocalInputValue, pollTypeLabels, roundStatusLabels, toLocalInputValue } from "@/Lib/Format";
import { hasAtLeast } from "@/Lib/Roles";
import { RoundStatusBadge } from "@/Components/Common/StatusBadge";

const acceptedMediaTypes: readonly string[] = Object.values(MediaContentType);

function fileProblem(file: File | null): string | null {
    return file !== null && !acceptedMediaTypes.includes(file.type)
        ? "Media must be a PNG, JPEG, GIF or WebP image, or an MP4, WebM or MOV video."
        : null;
}

const videoUrlPattern = /\.(?:mp4|webm|mov)(?:$|[?#])/iu;

interface ChoiceDraft {
    readonly id?: string;
    readonly title: string;
    readonly description: string;
    readonly file: File | null;
    readonly existingMediaUrl?: string | null;
    readonly mediaKey?: string | null;
    readonly captions: File | null;
    readonly captionsProblem: string | null;
    readonly existingCaptionsUrl?: string | null;
    readonly removeCaptions: boolean;
}

const emptyChoice: ChoiceDraft = { title: "", description: "", file: null, captions: null, captionsProblem: null, removeCaptions: false };

// the option keeps or gains a video after saving, so captions apply to it
function choiceHasVideo(choice: ChoiceDraft): boolean {
    if (choice.file !== null) {
        return choice.file.type.startsWith("video/");
    }
    return typeof choice.existingMediaUrl === "string" && videoUrlPattern.test(choice.existingMediaUrl);
}

function choiceCaptionsProblem(choice: ChoiceDraft): string | null {
    return choiceHasVideo(choice) ? choice.captionsProblem : null;
}

// uploads picked captions and returns the captionsKey to send: undefined keeps the current value
async function uploadChoiceCaptions(choice: ChoiceDraft): Promise<string | null | undefined> {
    if (!choiceHasVideo(choice)) {
        return undefined;
    }
    if (choice.captions !== null) {
        const captions = new Blob([choice.captions], { type: captionsContentType });
        const upload = await platformApi.requestCaptionsUpload(captions.size);
        await uploadToStorage(upload, captions);
        return upload.key;
    }
    return choice.removeCaptions ? null : undefined;
}

interface ChoiceCaptionsFieldProps {
    readonly id: string;
    readonly choice: ChoiceDraft;
    readonly disabled: boolean;
    readonly onChange: (update: (previous: ChoiceDraft) => ChoiceDraft) => void;
}

function ChoiceCaptionsField({ id, choice, disabled, onChange }: ChoiceCaptionsFieldProps): ReactNode {
    if (!choiceHasVideo(choice)) {
        return null;
    }
    // a new video drops the current captions on save unless new ones are picked
    const hasCurrent = typeof choice.existingCaptionsUrl === "string" && choice.file === null && choice.captions === null;
    return (
        <CaptionsPicker
            id={id}
            file={choice.captions}
            problem={choice.captionsProblem}
            disabled={disabled}
            onChange={(captions, captionsProblem) => {
                onChange((previous) => ({
                    ...previous,
                    captions,
                    captionsProblem,
                    removeCaptions: captions !== null ? false : previous.removeCaptions
                }));
            }}
        >
            {hasCurrent && (
                <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
                    <span className="text-muted-foreground">
                        {choice.removeCaptions
                            ? "Current captions will be removed on save."
                            : "Current captions attached. Pick a file below to replace them."}
                    </span>
                    <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() => {
                            onChange((previous) => ({ ...previous, removeCaptions: !previous.removeCaptions }));
                        }}
                    >
                        {choice.removeCaptions ? "Undo" : "Remove"}
                    </Button>
                </div>
            )}
            {typeof choice.existingCaptionsUrl === "string" && choice.file !== null && choice.captions === null && (
                <p className="text-muted-foreground text-xs">
                    Replacing the media removes the current captions. Pick captions for the new video.
                </p>
            )}
        </CaptionsPicker>
    );
}

interface RoundFormDialogProps {
    readonly round?: RoundDto;
    readonly trigger: ReactNode;
}

export function RoundFormDialog({ round, trigger }: RoundFormDialogProps): ReactNode {
    const { user } = useSession();
    const canCreateBinary = hasAtLeast(user, Role.Supervisor);
    const formId = useId();
    const router = useRouter();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [title, setTitle] = useState(round?.title ?? "");
    const [description, setDescription] = useState(round?.description ?? "");
    const [pollType, setPollType] = useState<PollType>(round?.pollType ?? PollType.RankedChoice);
    const [minFinalistsInput, setMinFinalistsInput] = useState(String(round?.minFinalists ?? finalistLimits.defaultCount));
    const [maxFinalistsInput, setMaxFinalistsInput] = useState(String(round?.maxFinalists ?? finalistLimits.defaultCount));
    const [opensAt, setOpensAt] = useState(toLocalInputValue(round?.opensAt ?? null));
    const [closesAt, setClosesAt] = useState(toLocalInputValue(round?.closesAt ?? null));
    const [choiceA, setChoiceA] = useState<ChoiceDraft>(emptyChoice);
    const [choiceB, setChoiceB] = useState<ChoiceDraft>(emptyChoice);

    const existingEntries = useQuery({
        queryKey: queryKeys.entriesAll(round?.id ?? ""),
        queryFn: () => platformApi.entries(round?.id ?? "", { perPage: 10 }),
        enabled: round !== undefined && round.pollType === PollType.Binary && open
    });

    const initialRoundKeyRef = useRef<string | null>(null);

    useEffect(() => {
        if (!open) {
            initialRoundKeyRef.current = null;
            return;
        }

        const isInitialOpen = initialRoundKeyRef.current !== (round?.id ?? "new");
        if (isInitialOpen) {
            initialRoundKeyRef.current = round?.id ?? "new";
            setTitle(round?.title ?? "");
            setDescription(round?.description ?? "");
            setPollType(round?.pollType ?? PollType.RankedChoice);
            setMinFinalistsInput(String(round?.minFinalists ?? finalistLimits.defaultCount));
            setMaxFinalistsInput(String(round?.maxFinalists ?? finalistLimits.defaultCount));
            setOpensAt(toLocalInputValue(round?.opensAt ?? null));
            setClosesAt(toLocalInputValue(round?.closesAt ?? null));
            if (round === undefined) {
                setChoiceA(emptyChoice);
                setChoiceB(emptyChoice);
            }
        }

        if (round?.pollType === PollType.Binary && existingEntries.data?.data && existingEntries.data.data.length >= 2) {
            const [first, second] = existingEntries.data.data;
            if (first) {
                setChoiceA((prev) => ({
                    ...prev,
                    id: first.id,
                    title: prev.id ? prev.title : first.title,
                    description: prev.id ? prev.description : (first.description ?? ""),
                    file: prev.file,
                    existingMediaUrl: first.mediaUrl,
                    existingCaptionsUrl: first.captionsUrl,
                    mediaKey: prev.mediaKey
                }));
            }
            if (second) {
                setChoiceB((prev) => ({
                    ...prev,
                    id: second.id,
                    title: prev.id ? prev.title : second.title,
                    description: prev.id ? prev.description : (second.description ?? ""),
                    file: prev.file,
                    existingMediaUrl: second.mediaUrl,
                    existingCaptionsUrl: second.captionsUrl,
                    mediaKey: prev.mediaKey
                }));
            }
        }
    }, [open, round, existingEntries.data]);

    const opens = fromLocalInputValue(opensAt);
    const closes = fromLocalInputValue(closesAt);
    const isAdmin = hasAtLeast(user, Role.Admin);
    const isDraft = round === undefined || round.status === RoundStatus.Draft;
    const canEditLockedFields = isDraft || isAdmin;
    const canEditBinaryEntries =
        round === undefined || (round.status !== RoundStatus.Voting && round.status !== RoundStatus.Finalized) || isAdmin;
    const scheduleProblem = validateRoundWindow(opens, closes, { isDraft: canEditLockedFields });
    const parsedMinFinalists = Number(minFinalistsInput);
    const parsedMaxFinalists = Number(maxFinalistsInput);
    const limitsProblem =
        pollType === PollType.RankedChoice && canEditLockedFields ? validateFinalistLimits(parsedMinFinalists, parsedMaxFinalists) : null;

    const binaryProblem =
        pollType === PollType.Binary
            ? ((problemOf(fieldRules.entryTitle, choiceA.title) ? `Option A: ${problemOf(fieldRules.entryTitle, choiceA.title)}` : null) ??
              problemOf(fieldRules.entryDescription, choiceA.description) ??
              fileProblem(choiceA.file) ??
              choiceCaptionsProblem(choiceA) ??
              (problemOf(fieldRules.entryTitle, choiceB.title) ? `Option B: ${problemOf(fieldRules.entryTitle, choiceB.title)}` : null) ??
              problemOf(fieldRules.entryDescription, choiceB.description) ??
              fileProblem(choiceB.file) ??
              choiceCaptionsProblem(choiceB))
            : null;

    const problem =
        problemOf(fieldRules.roundTitle, title) ??
        problemOf(fieldRules.roundDescription, description) ??
        scheduleProblem ??
        limitsProblem ??
        binaryProblem;

    const save = useMutation({
        mutationFn: async (): Promise<RoundDto> => {
            let binaryEntries: [BinaryChoiceInput, BinaryChoiceInput] | undefined;
            if (pollType === PollType.Binary) {
                let mediaKeyA: string | null | undefined = undefined;
                if (choiceA.file !== null) {
                    const uploadA = await platformApi.requestMediaUpload(choiceA.file.type as MediaContentType, choiceA.file.size);
                    await uploadToStorage(uploadA, choiceA.file);
                    mediaKeyA = uploadA.key;
                }
                let mediaKeyB: string | null | undefined = undefined;
                if (choiceB.file !== null) {
                    const uploadB = await platformApi.requestMediaUpload(choiceB.file.type as MediaContentType, choiceB.file.size);
                    await uploadToStorage(uploadB, choiceB.file);
                    mediaKeyB = uploadB.key;
                }
                const captionsKeyA = await uploadChoiceCaptions(choiceA);
                const captionsKeyB = await uploadChoiceCaptions(choiceB);
                const descA = choiceA.description.trim();
                const descB = choiceB.description.trim();
                binaryEntries = [
                    {
                        ...(choiceA.id ? { id: choiceA.id } : {}),
                        title: choiceA.title.trim(),
                        description: descA.length === 0 ? null : descA,
                        ...(mediaKeyA !== undefined ? { mediaKey: mediaKeyA } : {}),
                        ...(captionsKeyA !== undefined ? { captionsKey: captionsKeyA } : {})
                    },
                    {
                        ...(choiceB.id ? { id: choiceB.id } : {}),
                        title: choiceB.title.trim(),
                        description: descB.length === 0 ? null : descB,
                        ...(mediaKeyB !== undefined ? { mediaKey: mediaKeyB } : {}),
                        ...(captionsKeyB !== undefined ? { captionsKey: captionsKeyB } : {})
                    }
                ];
            }

            const trimmedDescription = description.trim();
            const normalizedDescription = trimmedDescription.length === 0 ? null : trimmedDescription;

            if (round === undefined) {
                const input: CreateRoundInput = {
                    title: title.trim(),
                    description: normalizedDescription,
                    pollType,
                    ...(pollType === PollType.RankedChoice ? { minFinalists: parsedMinFinalists, maxFinalists: parsedMaxFinalists } : {}),
                    opensAt: opens,
                    closesAt: closes,
                    ...(binaryEntries ? { binaryEntries } : {})
                };
                return platformApi.createRound(input);
            }
            const input: UpdateRoundInput = {
                title: title.trim(),
                description: normalizedDescription,
                opensAt: opens,
                closesAt: closes,
                ...(canEditLockedFields ? { pollType } : {}),
                ...(pollType === PollType.RankedChoice && canEditLockedFields
                    ? { minFinalists: parsedMinFinalists, maxFinalists: parsedMaxFinalists }
                    : {}),
                ...(binaryEntries && canEditBinaryEntries ? { binaryEntries } : {})
            };
            return platformApi.updateRound(round.id, input);
        },
        onSuccess: (saved) => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.roundsAll });
            void queryClient.invalidateQueries({ queryKey: queryKeys.round(saved.id) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.entriesAll(saved.id) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.leaderboard(saved.id) });
            setOpen(false);
            if (round === undefined) {
                toast.success("Round created.");
                router.push(`/studio/rounds/${saved.id}` as Route);
            } else {
                toast.success("Round updated.");
            }
        },
        onError: (err) => {
            toast.error(err instanceof Error ? err.message : "Failed to save round.");
        }
    });

    const onSubmit = (event: SubmitEvent<HTMLFormElement>): void => {
        event.preventDefault();
        if (problem === null && !save.isPending) {
            save.mutate();
        }
    };

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>{trigger}</DialogTrigger>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
                <DialogHeader className="pr-8">
                    <DialogTitle className="pr-8">{round === undefined ? "New round" : "Edit round"}</DialogTitle>
                    <DialogDescription>
                        {round === undefined
                            ? "Starts as a draft."
                            : round.status === RoundStatus.Finalized
                              ? "Editing finalized round (Admin override)."
                              : "Changes are visible to voters immediately."}
                    </DialogDescription>
                </DialogHeader>
                <form id={formId} onSubmit={onSubmit} className="space-y-4">
                    <TextInputField
                        id={`${formId}-title`}
                        label="Question or title"
                        value={title}
                        rule={fieldRules.roundTitle}
                        limit={textLimits.roundTitle}
                        placeholder="Which story should we make?"
                        required
                        autoComplete="off"
                        onValueChange={setTitle}
                    />
                    <RichTextInputField
                        id={`${formId}-description`}
                        label="Description (optional)"
                        value={description}
                        rule={fieldRules.roundDescription}
                        limit={textLimits.roundDescription}
                        placeholder="Explain the prompt, criteria, or context for voters and contributors"
                        onValueChange={setDescription}
                    />
                    <div className="space-y-1.5">
                        <Label htmlFor={`${formId}-poll`}>Poll type</Label>
                        <Select
                            value={pollType}
                            disabled={round !== undefined && !canEditLockedFields}
                            onValueChange={(value) => {
                                setPollType(value as PollType);
                            }}
                        >
                            <SelectTrigger id={`${formId}-poll`} className="w-full">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value={PollType.RankedChoice}>
                                    {pollTypeLabels[PollType.RankedChoice]}: rank top three
                                </SelectItem>
                                {canCreateBinary && (
                                    <SelectItem value={PollType.Binary}>{pollTypeLabels[PollType.Binary]}: pick one of two</SelectItem>
                                )}
                            </SelectContent>
                        </Select>
                        {!canCreateBinary && round === undefined && (
                            <p className="text-muted-foreground text-xs">
                                Binary voting rounds can only be initiated by supervisors and administrators.
                            </p>
                        )}
                        {round !== undefined && !canEditLockedFields && (
                            <p className="text-muted-foreground text-xs">The poll type is locked once a round leaves draft.</p>
                        )}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                            <Label htmlFor={`${formId}-opens`}>Opens (optional)</Label>
                            <Input
                                id={`${formId}-opens`}
                                type="datetime-local"
                                value={opensAt}
                                disabled={!canEditLockedFields}
                                onChange={(event) => {
                                    setOpensAt(event.target.value);
                                }}
                            />
                            {!canEditLockedFields && (
                                <p className="text-muted-foreground text-xs">Start date is locked once a round leaves draft.</p>
                            )}
                        </div>
                        <div className="space-y-1.5">
                            <Label htmlFor={`${formId}-closes`}>Closes (optional)</Label>
                            <Input
                                id={`${formId}-closes`}
                                type="datetime-local"
                                value={closesAt}
                                aria-invalid={scheduleProblem !== null || undefined}
                                onChange={(event) => {
                                    setClosesAt(event.target.value);
                                }}
                            />
                        </div>
                    </div>
                    {scheduleProblem !== null && <p className="text-destructive text-xs">{scheduleProblem}</p>}

                    {pollType === PollType.RankedChoice && (
                        <div className="space-y-3 rounded-lg border p-3.5 bg-muted/10">
                            <div className="text-xs font-semibold text-foreground">Finalist limits</div>
                            <div className="grid gap-3 sm:grid-cols-2">
                                <div className="space-y-1.5">
                                    <Label htmlFor={`${formId}-min-finalists`}>Minimum finalists</Label>
                                    <Input
                                        id={`${formId}-min-finalists`}
                                        type="number"
                                        min={finalistLimits.minimum}
                                        max={finalistLimits.maximum}
                                        value={minFinalistsInput}
                                        disabled={!canEditLockedFields || save.isPending}
                                        onChange={(event) => {
                                            setMinFinalistsInput(event.target.value);
                                        }}
                                    />
                                </div>
                                <div className="space-y-1.5">
                                    <Label htmlFor={`${formId}-max-finalists`}>Maximum finalists</Label>
                                    <Input
                                        id={`${formId}-max-finalists`}
                                        type="number"
                                        min={finalistLimits.minimum}
                                        max={finalistLimits.maximum}
                                        value={maxFinalistsInput}
                                        disabled={!canEditLockedFields || save.isPending}
                                        onChange={(event) => {
                                            setMaxFinalistsInput(event.target.value);
                                        }}
                                    />
                                </div>
                            </div>
                            <p className="text-muted-foreground text-xs">
                                Ranked voting needs at least {finalistLimits.minimum} finalists for 3-2-1 ballots (default{" "}
                                {finalistLimits.defaultCount} min / {finalistLimits.defaultCount} max).
                            </p>
                            {limitsProblem !== null && <p className="text-destructive text-xs">{limitsProblem}</p>}
                        </div>
                    )}

                    {pollType === PollType.Binary && (
                        <div className="space-y-4 pt-3 border-t">
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                    Binary choices (required)
                                </span>
                            </div>
                            {round?.status === RoundStatus.Voting && (
                                <p className="text-muted-foreground text-xs">
                                    {isAdmin
                                        ? "Voting is live: saving modified Choice A or Choice B options resets cast ballots to 0 and restarts voting on Discord."
                                        : "Binary options lock once voting begins. Only an admin can override them."}
                                </p>
                            )}

                            <div className="space-y-3 rounded-lg border p-3.5 bg-muted/10">
                                <div className="text-xs font-semibold text-foreground">Choice A</div>
                                <TextInputField
                                    id={`${formId}-optA-title`}
                                    label="Title"
                                    value={choiceA.title}
                                    rule={fieldRules.entryTitle}
                                    limit={textLimits.entryTitle}
                                    placeholder="Option A title"
                                    required
                                    autoComplete="off"
                                    disabled={!canEditBinaryEntries || save.isPending}
                                    onValueChange={(t) => setChoiceA((prev) => ({ ...prev, title: t }))}
                                />
                                <RichTextInputField
                                    id={`${formId}-optA-desc`}
                                    label="Description (optional)"
                                    hint="For a video, describe what happens in it for people who can't see or hear it."
                                    value={choiceA.description}
                                    rule={fieldRules.entryDescription}
                                    limit={textLimits.entryDescription}
                                    disabled={!canEditBinaryEntries || save.isPending}
                                    onValueChange={(d) => setChoiceA((prev) => ({ ...prev, description: d }))}
                                />
                                <div className="space-y-1.5">
                                    <Label htmlFor={`${formId}-optA-media`}>Media image (optional)</Label>
                                    {choiceA.existingMediaUrl && !choiceA.file && (
                                        <p className="text-muted-foreground text-xs">
                                            Current media attached. Uploading a file will replace it.
                                        </p>
                                    )}
                                    <FilePicker
                                        id={`${formId}-optA-media`}
                                        file={choiceA.file}
                                        accept={acceptedMediaTypes.join(",")}
                                        disabled={!canEditBinaryEntries || save.isPending}
                                        invalid={fileProblem(choiceA.file) !== null}
                                        onChange={(file) => setChoiceA((prev) => ({ ...prev, file }))}
                                    />
                                </div>
                                <ChoiceCaptionsField
                                    id={`${formId}-optA-captions`}
                                    choice={choiceA}
                                    disabled={!canEditBinaryEntries || save.isPending}
                                    onChange={setChoiceA}
                                />
                            </div>

                            <div className="space-y-3 rounded-lg border p-3.5 bg-muted/10">
                                <div className="text-xs font-semibold text-foreground">Choice B</div>
                                <TextInputField
                                    id={`${formId}-optB-title`}
                                    label="Title"
                                    value={choiceB.title}
                                    rule={fieldRules.entryTitle}
                                    limit={textLimits.entryTitle}
                                    placeholder="Option B title"
                                    required
                                    autoComplete="off"
                                    disabled={!canEditBinaryEntries || save.isPending}
                                    onValueChange={(t) => setChoiceB((prev) => ({ ...prev, title: t }))}
                                />
                                <RichTextInputField
                                    id={`${formId}-optB-desc`}
                                    label="Description (optional)"
                                    hint="For a video, describe what happens in it for people who can't see or hear it."
                                    value={choiceB.description}
                                    rule={fieldRules.entryDescription}
                                    limit={textLimits.entryDescription}
                                    disabled={!canEditBinaryEntries || save.isPending}
                                    onValueChange={(d) => setChoiceB((prev) => ({ ...prev, description: d }))}
                                />
                                <div className="space-y-1.5">
                                    <Label htmlFor={`${formId}-optB-media`}>Media image (optional)</Label>
                                    {choiceB.existingMediaUrl && !choiceB.file && (
                                        <p className="text-muted-foreground text-xs">
                                            Current media attached. Uploading a file will replace it.
                                        </p>
                                    )}
                                    <FilePicker
                                        id={`${formId}-optB-media`}
                                        file={choiceB.file}
                                        accept={acceptedMediaTypes.join(",")}
                                        disabled={!canEditBinaryEntries || save.isPending}
                                        invalid={fileProblem(choiceB.file) !== null}
                                        onChange={(file) => setChoiceB((prev) => ({ ...prev, file }))}
                                    />
                                </div>
                                <ChoiceCaptionsField
                                    id={`${formId}-optB-captions`}
                                    choice={choiceB}
                                    disabled={!canEditBinaryEntries || save.isPending}
                                    onChange={setChoiceB}
                                />
                            </div>
                        </div>
                    )}
                </form>
                <DialogFooter>
                    <Button type="submit" form={formId} disabled={problem !== null || save.isPending}>
                        {save.isPending ? "Saving…" : round === undefined ? "Create draft" : "Save changes"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function RoundStatusSelect({ round }: { readonly round: RoundDto }): ReactNode {
    const { user } = useSession();
    const queryClient = useQueryClient();
    const isSupervisor = hasAtLeast(user, Role.Supervisor);
    const isAdmin = hasAtLeast(user, Role.Admin);

    const refresh = (): void => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.roundsAll });
        void queryClient.invalidateQueries({ queryKey: queryKeys.round(round.id) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.leaderboard(round.id) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.results(round.id) });
    };

    const update = useMutation({
        mutationFn: (status: RoundStatus) => platformApi.updateRound(round.id, { status }),
        onSuccess: (updated) => {
            refresh();
            toast.success(`"${updated.title}" is now ${roundStatusLabels[updated.status].toLowerCase()}.`);
        },
        onError: (err) => {
            toast.error(err instanceof Error ? err.message : "Failed to update round status.");
        }
    });

    if (!isSupervisor || (round.status === RoundStatus.Finalized && !isAdmin)) {
        return <RoundStatusBadge status={round.status} />;
    }

    const allowedOptions: RoundStatus[] = isAdmin
        ? [RoundStatus.Draft, RoundStatus.Open, RoundStatus.UnderReview, RoundStatus.Voting]
        : round.pollType === PollType.Binary
          ? round.status === RoundStatus.Draft
              ? [RoundStatus.Draft, RoundStatus.Voting]
              : [RoundStatus.Voting]
          : round.status === RoundStatus.Draft
            ? [RoundStatus.Draft, RoundStatus.Open]
            : round.status === RoundStatus.Open
              ? [RoundStatus.Open, RoundStatus.UnderReview]
              : round.status === RoundStatus.UnderReview
                ? [RoundStatus.UnderReview, RoundStatus.Voting]
                : [RoundStatus.Voting];

    return (
        <Select
            value={round.status}
            disabled={update.isPending}
            onValueChange={(val) => {
                const nextStatus = val as RoundStatus;
                if (nextStatus !== round.status) {
                    update.mutate(nextStatus);
                }
            }}
        >
            <SelectTrigger size="sm" className="h-7 w-32 text-xs font-medium" aria-label={`Status of ${round.title}`}>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                {allowedOptions.map((st) => (
                    <SelectItem key={st} value={st}>
                        {roundStatusLabels[st]}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

function StartVotingDialog({
    round,
    size,
    compact,
    disabled,
    onStart
}: {
    readonly round: RoundDto;
    readonly size: "xs" | "sm";
    readonly compact: boolean;
    readonly disabled: boolean;
    readonly onStart: (closesAt: string | null) => void;
}): ReactNode {
    const inputId = useId();
    const [open, setOpen] = useState(false);
    const [closesAt, setClosesAt] = useState("");
    const parsedClose = fromLocalInputValue(closesAt);
    const scheduleProblem =
        closesAt.trim().length > 0 ? validateRoundWindow(new Date().toISOString(), parsedClose, { isDraft: true }) : null;

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (next) {
                    setClosesAt("");
                }
                setOpen(next);
            }}
        >
            <DialogTrigger asChild>
                <Button size={size} variant={compact ? "outline" : "default"} disabled={disabled}>
                    Start Voting
                </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
                <DialogHeader className="pr-8">
                    <DialogTitle className="pr-8">Publish finalists &amp; start voting?</DialogTitle>
                    <DialogDescription>
                        {round.pollType === PollType.Binary
                            ? `The 2 approved choices for "${round.title}" will go live on the ballot immediately.`
                            : round.minFinalists === round.maxFinalists
                              ? `The ${round.minFinalists} approved finalists for "${round.title}" will go live on the ballot immediately.`
                              : `Your ${round.minFinalists}-${round.maxFinalists} approved finalists for "${round.title}" will go live on the ballot immediately.`}
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-2 py-1">
                    <Label htmlFor={inputId}>Voting closes at (optional)</Label>
                    <Input
                        id={inputId}
                        type="datetime-local"
                        value={closesAt}
                        disabled={disabled}
                        onChange={(event) => {
                            setClosesAt(event.target.value);
                        }}
                    />
                    <p className="text-muted-foreground text-xs">Leave blank to keep voting open until finalized manually.</p>
                    {scheduleProblem !== null && <p className="text-destructive text-xs">{scheduleProblem}</p>}
                </div>
                <DialogFooter>
                    <Button
                        type="button"
                        disabled={disabled || scheduleProblem !== null}
                        onClick={() => {
                            onStart(parsedClose);
                            setOpen(false);
                        }}
                    >
                        Start Voting
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function RoundActions({ round, compact = false }: { readonly round: RoundDto; readonly compact?: boolean }): ReactNode {
    const router = useRouter();
    const { user } = useSession();
    const queryClient = useQueryClient();
    const refresh = (): void => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.roundsAll });
        void queryClient.invalidateQueries({ queryKey: queryKeys.round(round.id) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.leaderboard(round.id) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.results(round.id) });
    };
    const update = useMutation({
        mutationFn: (payload: UpdateRoundInput) => platformApi.updateRound(round.id, payload),
        onSuccess: (updated) => {
            refresh();
            toast.success(`"${updated.title}" is now ${roundStatusLabels[updated.status].toLowerCase()}.`);
        },
        onError: (err) => {
            toast.error(err instanceof Error ? err.message : "Failed to update round status.");
        }
    });
    const finalize = useMutation({
        mutationFn: () => platformApi.finalizeRound(round.id),
        onSuccess: () => {
            refresh();
            toast.success(`"${round.title}" is certified.`);
        },
        onError: (err) => {
            toast.error(err instanceof Error ? err.message : "Failed to finalize round.");
        }
    });
    const remove = useMutation({
        mutationFn: () => platformApi.deleteRound(round.id),
        onSuccess: () => {
            queryClient.removeQueries({ queryKey: queryKeys.round(round.id) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.roundsAll });
            toast.success(`"${round.title}" deleted.`);
            router.push("/studio/rounds");
        }
    });
    if (!hasAtLeast(user, Role.Supervisor)) {
        return null;
    }
    const isAdmin = hasAtLeast(user, Role.Admin);
    const busy = update.isPending || finalize.isPending || remove.isPending;
    const size = compact ? "xs" : "sm";

    return (
        <div className="flex flex-wrap justify-end gap-1.5">
            {(round.status !== RoundStatus.Finalized || isAdmin) && (
                <RoundFormDialog
                    round={round}
                    trigger={
                        <Button size={size} variant="outline" disabled={busy}>
                            <Pencil />
                            Edit
                            <span className="sr-only"> {round.title}</span>
                        </Button>
                    }
                />
            )}
            {round.status === RoundStatus.Draft && round.pollType === PollType.Binary && (
                <ConfirmButton
                    title={`Start voting for "${round.title}"?`}
                    description="Voters can begin casting ballots for the two options immediately."
                    confirmLabel="Start Voting"
                    size={size}
                    variant={compact ? "outline" : "default"}
                    disabled={busy}
                    onConfirm={() => {
                        update.mutate({ status: RoundStatus.Voting });
                    }}
                >
                    Start Voting
                </ConfirmButton>
            )}
            {round.status === RoundStatus.Draft && round.pollType !== PollType.Binary && (
                <ConfirmButton
                    title={`Open "${round.title}" for submissions?`}
                    description="Community members can begin submitting and editing proposal entries."
                    confirmLabel="Open Submissions"
                    size={size}
                    variant={compact ? "outline" : "default"}
                    disabled={busy}
                    onConfirm={() => {
                        update.mutate({ status: RoundStatus.Open });
                    }}
                >
                    Open Submissions
                </ConfirmButton>
            )}
            {round.status === RoundStatus.Open && round.pollType === PollType.Binary && (
                <ConfirmButton
                    title={`Start voting for "${round.title}"?`}
                    description="Voters can begin casting ballots for the two options immediately."
                    confirmLabel="Start Voting"
                    size={size}
                    variant={compact ? "outline" : "default"}
                    disabled={busy}
                    onConfirm={() => {
                        update.mutate({ status: RoundStatus.Voting });
                    }}
                >
                    Start Voting
                </ConfirmButton>
            )}
            {round.status === RoundStatus.Open && round.pollType !== PollType.Binary && (
                <ConfirmButton
                    title={`Close submissions and move "${round.title}" to Under Review?`}
                    description={`New pitches and contributor edits will lock so supervisors can review and select up to ${round.maxFinalists} finalists.`}
                    confirmLabel="Close & Review"
                    size={size}
                    variant={compact ? "outline" : "default"}
                    disabled={busy}
                    onConfirm={() => {
                        update.mutate({ status: RoundStatus.UnderReview });
                    }}
                >
                    Close &amp; Review
                </ConfirmButton>
            )}
            {round.status === RoundStatus.UnderReview && (
                <StartVotingDialog
                    round={round}
                    size={size}
                    compact={compact}
                    disabled={busy}
                    onStart={(closesAt) => {
                        update.mutate({ status: RoundStatus.Voting, opensAt: null, closesAt });
                    }}
                />
            )}
            {round.status === RoundStatus.Voting && (
                <ConfirmButton
                    title={`Finalize and certify "${round.title}"?`}
                    description="Voting will close permanently and certified standings will be recorded."
                    confirmLabel="Finalize"
                    requireCheckbox={true}
                    checkboxLabel="I confirm that I want to finalize and certify this round. This action cannot be undone."
                    size={size}
                    variant={compact ? "outline" : "default"}
                    disabled={busy}
                    onConfirm={() => {
                        finalize.mutate();
                    }}
                >
                    Finalize
                </ConfirmButton>
            )}
            {(round.status === RoundStatus.Draft || isAdmin) && (
                <ConfirmButton
                    title={`Delete "${round.title}"?`}
                    description={
                        round.status === RoundStatus.Finalized
                            ? "This will delete the finalized round, certified results, all entries and ballots."
                            : "Deletes the round, its entries and ballots."
                    }
                    confirmLabel="Delete round"
                    requireCheckbox={round.status === RoundStatus.Finalized}
                    checkboxLabel={
                        round.status === RoundStatus.Finalized
                            ? "I confirm that I want to delete this finalized round and all certified results."
                            : undefined
                    }
                    destructive
                    size={size}
                    variant="ghost"
                    disabled={busy}
                    onConfirm={() => {
                        remove.mutate();
                    }}
                >
                    Delete
                    <span className="sr-only"> {round.title}</span>
                </ConfirmButton>
            )}
        </div>
    );
}
