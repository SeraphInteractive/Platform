"use client";

import { EntryStatus, fieldRules, PollType, problemOf, Role, RoundStatus, textLimits, type EntryDto } from "@platform/contracts";
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeftRight, Eye, Pencil } from "lucide-react";
import { useId, useState, type ReactNode, type SubmitEvent } from "react";
import { toast } from "sonner";
import { describeError } from "@/Api/ApiClient";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { ConfirmButton } from "@/Components/Common/ConfirmButton";
import { RichTextInputField, TextInputField } from "@/Components/Common/FormField";
import { MarkdownText } from "@/Components/Common/MarkdownText";
import { Pagination } from "@/Components/Common/Pagination";
import { RelativeTime } from "@/Components/Common/RelativeTime";
import { EmptyState, ErrorState, LoadingRows } from "@/Components/Common/States";
import { EntryStatusBadge, Tone, ToneBadge } from "@/Components/Common/StatusBadge";
import { UserChip } from "@/Components/Common/UserChip";
import { Alert, AlertDescription } from "@/Components/Ui/alert";
import { Button } from "@/Components/Ui/button";
import { Card } from "@/Components/Ui/card";
import { Checkbox } from "@/Components/Ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/Components/Ui/dialog";
import { Label } from "@/Components/Ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/Components/Ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/Components/Ui/tabs";
import { EntryMedia } from "@/Features/Voting/EntryMedia";
import { useSession } from "@/Hooks/UseSession";
import { entryStatusLabels } from "@/Lib/Format";
import { hasAtLeast } from "@/Lib/Roles";
import { cn } from "@/Lib/Utils";

function refreshEntryQueries(queryClient: QueryClient, roundId: string): void {
    void queryClient.invalidateQueries({ queryKey: queryKeys.round(roundId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.entriesAll(roundId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.myEntries });
    void queryClient.invalidateQueries({ queryKey: queryKeys.leaderboard(roundId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.telemetry(roundId) });
}

function SwapFinalistDialog({ roundId, entry }: { readonly roundId: string; readonly entry: EntryDto }): ReactNode {
    const selectId = useId();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [replacementId, setReplacementId] = useState("");
    const candidatesQuery = useQuery({
        queryKey: queryKeys.entries(roundId, { page: 1, perPage: 100 }),
        queryFn: () => platformApi.entries(roundId, { page: 1, perPage: 100 }),
        enabled: open
    });
    const candidates = (candidatesQuery.data?.data ?? []).filter(
        (candidate) => candidate.id !== entry.id && candidate.status !== EntryStatus.Approved && !candidate.isQuarantined
    );
    const swap = useMutation({
        mutationFn: () => platformApi.swapEntry(roundId, entry.id, replacementId),
        onSuccess: (updated) => {
            refreshEntryQueries(queryClient, roundId);
            toast.success(`Swapped "${entry.title}" with "${updated.title}". Voting restarted from a clean slate.`);
            setOpen(false);
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (swap.isPending) {
                    return;
                }
                if (next) {
                    setReplacementId("");
                }
                setOpen(next);
            }}
        >
            <DialogTrigger asChild>
                <Button size="xs" variant="outline">
                    <ArrowLeftRight className="size-3.5" />
                    Swap
                </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
                <DialogHeader className="pr-8 text-left">
                    <DialogTitle className="pr-8">Swap finalist</DialogTitle>
                    <DialogDescription>
                        Replacing &quot;{entry.title}&quot; clears all cast votes on this round and notifies Discord that voting restarted.
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-2 py-1">
                    <Label htmlFor={selectId}>Replacement candidate</Label>
                    {candidatesQuery.isPending ? (
                        <LoadingRows rows={2} />
                    ) : candidates.length === 0 ? (
                        <p className="text-muted-foreground text-xs">No eligible non-approved entries exist in this round.</p>
                    ) : (
                        <Select value={replacementId} onValueChange={setReplacementId}>
                            <SelectTrigger id={selectId} className="w-full">
                                <SelectValue placeholder="Choose a replacement entry" />
                            </SelectTrigger>
                            <SelectContent>
                                {candidates.map((candidate) => (
                                    <SelectItem key={candidate.id} value={candidate.id}>
                                        {candidate.title} ({entryStatusLabels[candidate.status]})
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    )}
                </div>
                <DialogFooter>
                    <Button
                        type="button"
                        variant="destructive"
                        disabled={swap.isPending || replacementId.length === 0}
                        onClick={() => {
                            swap.mutate();
                        }}
                    >
                        {swap.isPending ? "Swapping…" : "Swap & restart voting"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function submitterFallbackLabel(entry: EntryDto): string {
    return entry.submittedBy !== null ? "Unknown user" : "Staff option";
}

function EditEntryDialog({ roundId, entry }: { readonly roundId: string; readonly entry: EntryDto }): ReactNode {
    const formId = useId();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [title, setTitle] = useState(entry.title);
    const [description, setDescription] = useState(entry.description ?? "");
    const [formKey, setFormKey] = useState(0);
    const problem = problemOf(fieldRules.entryTitle, title) ?? problemOf(fieldRules.entryDescription, description);
    const save = useMutation({
        mutationFn: () => {
            const trimmed = description.trim();
            return platformApi.updateEntry(roundId, entry.id, { title: title.trim(), description: trimmed.length === 0 ? null : trimmed });
        },
        onSuccess: () => {
            refreshEntryQueries(queryClient, roundId);
            toast.success("Entry updated.");
            setOpen(false);
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });

    const onOpenChange = (next: boolean): void => {
        if (save.isPending) {
            return;
        }
        if (next) {
            setTitle(entry.title);
            setDescription(entry.description ?? "");
            setFormKey((k) => k + 1);
        }
        setOpen(next);
    };

    const onSubmit = (event: SubmitEvent<HTMLFormElement>): void => {
        event.preventDefault();
        if (problem === null && !save.isPending) {
            save.mutate();
        }
    };
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogTrigger asChild>
                <Button size="xs" variant="ghost">
                    <Pencil className="size-3.5" />
                    Edit
                    <span className="sr-only"> {entry.title}</span>
                </Button>
            </DialogTrigger>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle className="pr-8">Edit entry</DialogTitle>
                    <DialogDescription>Visible to voters immediately.</DialogDescription>
                </DialogHeader>
                <form key={formKey} id={formId} onSubmit={onSubmit} className="space-y-4">
                    <TextInputField
                        id={`${formId}-title`}
                        label="Title"
                        value={title}
                        rule={fieldRules.entryTitle}
                        limit={textLimits.entryTitle}
                        required
                        autoComplete="off"
                        disabled={save.isPending}
                        onValueChange={setTitle}
                    />
                    <RichTextInputField
                        id={`${formId}-description`}
                        label="Description"
                        value={description}
                        rule={fieldRules.entryDescription}
                        limit={textLimits.entryDescription}
                        disabled={save.isPending}
                        onValueChange={setDescription}
                    />
                </form>
                <DialogFooter>
                    <Button type="submit" form={formId} disabled={problem !== null || save.isPending}>
                        {save.isPending ? "Saving..." : "Save changes"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function ExamineEntryDialog({
    roundId,
    entry,
    trigger
}: {
    readonly roundId: string;
    readonly entry: EntryDto;
    readonly trigger?: ReactNode;
}): ReactNode {
    const { user } = useSession();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const review = useMutation({
        mutationFn: (status: EntryStatus) => platformApi.reviewEntry(roundId, entry.id, status),
        onSuccess: (updated) => {
            refreshEntryQueries(queryClient, roundId);
            toast.success(`"${updated.title}": ${entryStatusLabels[updated.status].toLowerCase()}.`);
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });
    const reinstate = useMutation({
        mutationFn: () => platformApi.reinstateEntry(roundId, entry.id),
        onSuccess: () => {
            refreshEntryQueries(queryClient, roundId);
            toast.success(`"${entry.title}" is back on the ballot.`);
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });
    const remove = useMutation({
        mutationFn: () => platformApi.deleteEntry(roundId, entry.id),
        onSuccess: () => {
            refreshEntryQueries(queryClient, roundId);
            toast.success(`"${entry.title}" deleted.`);
            setOpen(false);
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });
    const canReview = hasAtLeast(user, Role.Supervisor);
    const isAdmin = hasAtLeast(user, Role.Admin);
    const busy = review.isPending || reinstate.isPending || remove.isPending;

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                {trigger ?? (
                    <Button size="xs" variant="secondary">
                        <Eye className="size-3.5" />
                        Examine
                    </Button>
                )}
            </DialogTrigger>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader className="gap-2.5 text-left">
                    {/* pad header clear of the dialog close button in top-right */}
                    <div className="flex flex-wrap items-center gap-2 pr-8">
                        <EntryStatusBadge status={entry.status} />
                        {entry.isQuarantined && <ToneBadge tone={Tone.Negative}>Quarantined</ToneBadge>}
                        {entry.aiFlags.length > 0 && <ToneBadge tone={Tone.Warning}>AI flag</ToneBadge>}
                        <span className="text-muted-foreground ml-auto font-mono text-xs">ID: {entry.id.slice(0, 8)}</span>
                    </div>
                    <DialogTitle className="pr-8 text-base font-semibold leading-snug break-words [overflow-wrap:anywhere]">
                        {entry.title}
                    </DialogTitle>
                    <DialogDescription asChild>
                        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                            <UserChip
                                user={entry.author}
                                prefix={entry.author !== null ? "@" : ""}
                                fallback={submitterFallbackLabel(entry)}
                                size="sm"
                            />
                            <span aria-hidden="true">·</span>
                            <span>
                                Submitted <RelativeTime value={entry.createdAt} />
                            </span>
                        </div>
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-4 py-1">
                    {entry.mediaUrl !== null && (
                        <div className="overflow-hidden rounded-lg border bg-muted/20">
                            <EntryMedia
                                url={entry.mediaUrl}
                                captionsUrl={entry.captionsUrl}
                                title={entry.title}
                                className="max-h-96 border-0 object-contain"
                            />
                        </div>
                    )}
                    {entry.description !== null && entry.description.trim().length > 0 && (
                        <div className="bg-muted/20 rounded-lg border p-3.5">
                            <MarkdownText className="text-sm leading-relaxed">{entry.description}</MarkdownText>
                        </div>
                    )}
                    {entry.aiFlags.length > 0 && (
                        <div className="border-warning/40 bg-warning/5 text-warning space-y-1 rounded-lg border p-3 text-xs">
                            <p className="flex items-center gap-1.5 font-semibold">
                                <AlertTriangle className="size-3.5 shrink-0" />
                                AI signature flags
                            </p>
                            <p className="text-muted-foreground font-mono text-[11px]">{entry.aiFlags.join(", ")}</p>
                        </div>
                    )}
                </div>
                <DialogFooter className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                    <div className="flex flex-wrap items-center gap-2">
                        {isAdmin && (
                            <ConfirmButton
                                title={`Delete "${entry.title}"?`}
                                description="Only possible for entries without votes."
                                confirmLabel="Delete entry"
                                destructive
                                size="xs"
                                variant="ghost"
                                disabled={busy}
                                onConfirm={() => {
                                    remove.mutate();
                                }}
                            >
                                Delete
                                <span className="sr-only"> {entry.title}</span>
                            </ConfirmButton>
                        )}
                        {isAdmin && entry.isQuarantined && (
                            <ConfirmButton
                                title="Lift quarantine?"
                                description="The entry returns to the ballot."
                                confirmLabel="Reinstate"
                                size="xs"
                                disabled={busy}
                                onConfirm={() => {
                                    reinstate.mutate();
                                }}
                            >
                                Reinstate
                            </ConfirmButton>
                        )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        {canReview && entry.status !== EntryStatus.Rejected && (
                            <Button
                                size="xs"
                                variant="outline"
                                disabled={busy}
                                onClick={() => {
                                    review.mutate(EntryStatus.Rejected);
                                }}
                            >
                                Reject
                                <span className="sr-only"> {entry.title}</span>
                            </Button>
                        )}
                        {canReview && entry.status !== EntryStatus.Approved && (
                            <Button
                                size="xs"
                                disabled={busy}
                                onClick={() => {
                                    review.mutate(EntryStatus.Approved);
                                }}
                            >
                                Approve
                                <span className="sr-only"> {entry.title}</span>
                            </Button>
                        )}
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function EntryCard({
    roundId,
    entry,
    roundStatus,
    pollType,
    selected = false,
    reviewLocked = false,
    onToggleSelect
}: {
    readonly roundId: string;
    readonly entry: EntryDto;
    readonly roundStatus?: RoundStatus;
    readonly pollType?: PollType;
    readonly selected?: boolean;
    readonly reviewLocked?: boolean;
    readonly onToggleSelect?: (id: string) => void;
}): ReactNode {
    const { user } = useSession();
    const queryClient = useQueryClient();
    const review = useMutation({
        mutationFn: (status: EntryStatus) => platformApi.reviewEntry(roundId, entry.id, status),
        onSuccess: (updated) => {
            refreshEntryQueries(queryClient, roundId);
            toast.success(`"${updated.title}": ${entryStatusLabels[updated.status].toLowerCase()}.`);
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });
    const reinstate = useMutation({
        mutationFn: () => platformApi.reinstateEntry(roundId, entry.id),
        onSuccess: () => {
            refreshEntryQueries(queryClient, roundId);
            toast.success(`"${entry.title}" is back on the ballot.`);
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });
    const remove = useMutation({
        mutationFn: () => platformApi.deleteEntry(roundId, entry.id),
        onSuccess: () => {
            refreshEntryQueries(queryClient, roundId);
            toast.success(`"${entry.title}" deleted.`);
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });
    const busy = review.isPending || reinstate.isPending || remove.isPending;
    const canReview = !reviewLocked && hasAtLeast(user, Role.Supervisor);
    const isAdmin = hasAtLeast(user, Role.Admin);

    return (
        <Card className={cn("h-full gap-0 py-0 transition-colors", selected && "border-primary/60 bg-primary/[0.02]")}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/15 px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                    {onToggleSelect !== undefined && (
                        <Checkbox
                            checked={selected}
                            onCheckedChange={() => {
                                onToggleSelect(entry.id);
                            }}
                            aria-label={`Select ${entry.title}`}
                        />
                    )}
                    <EntryStatusBadge status={entry.status} />
                    {entry.isQuarantined && <ToneBadge tone={Tone.Negative}>Quarantined</ToneBadge>}
                    {entry.aiFlags.length > 0 && <ToneBadge tone={Tone.Warning}>AI flag</ToneBadge>}
                </div>
                <span className="text-muted-foreground shrink-0 text-xs">
                    <RelativeTime value={entry.createdAt} />
                </span>
            </div>

            <div className="flex flex-1 flex-col gap-3 p-4">
                <div className="space-y-1.5">
                    <h3 className="text-sm font-semibold leading-snug break-words [overflow-wrap:anywhere]">{entry.title}</h3>
                    <UserChip
                        user={entry.author}
                        prefix={entry.author !== null ? "@" : ""}
                        fallback={submitterFallbackLabel(entry)}
                        size="sm"
                        className="text-xs"
                    />
                </div>

                {entry.mediaUrl !== null && (
                    <div className="overflow-hidden rounded-lg border bg-muted/20">
                        <EntryMedia url={entry.mediaUrl} captionsUrl={entry.captionsUrl} title={entry.title} className="border-0" />
                    </div>
                )}

                {entry.description !== null && entry.description.trim().length > 0 && (
                    <MarkdownText compact className="text-muted-foreground text-xs leading-relaxed">
                        {entry.description}
                    </MarkdownText>
                )}
            </div>

            <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t bg-muted/15 px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                    <ExamineEntryDialog roundId={roundId} entry={entry} />
                    {isAdmin && <EditEntryDialog key={entry.updatedAt} roundId={roundId} entry={entry} />}
                    {isAdmin &&
                        roundStatus === RoundStatus.Voting &&
                        pollType === PollType.RankedChoice &&
                        entry.status === EntryStatus.Approved && <SwapFinalistDialog roundId={roundId} entry={entry} />}
                    {isAdmin && entry.isQuarantined && (
                        <ConfirmButton
                            title="Lift the quarantine?"
                            description="The entry returns to the ballot and its votes count again."
                            confirmLabel="Reinstate"
                            size="xs"
                            disabled={busy}
                            onConfirm={() => {
                                reinstate.mutate();
                            }}
                        >
                            Reinstate
                        </ConfirmButton>
                    )}
                    {isAdmin && (
                        <ConfirmButton
                            title={`Delete "${entry.title}"?`}
                            description="Only possible for entries without votes."
                            confirmLabel="Delete entry"
                            destructive
                            size="xs"
                            variant="ghost"
                            disabled={busy}
                            onConfirm={() => {
                                remove.mutate();
                            }}
                        >
                            Delete
                            <span className="sr-only"> {entry.title}</span>
                        </ConfirmButton>
                    )}
                </div>
                {(canReview || isAdmin) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                        {canReview && entry.status !== EntryStatus.Rejected && (
                            <Button
                                size="xs"
                                variant="outline"
                                disabled={busy}
                                onClick={() => {
                                    review.mutate(EntryStatus.Rejected);
                                }}
                            >
                                Reject
                                <span className="sr-only"> {entry.title}</span>
                            </Button>
                        )}
                        {canReview && entry.status !== EntryStatus.Approved && (
                            <Button
                                size="xs"
                                disabled={busy}
                                onClick={() => {
                                    review.mutate(EntryStatus.Approved);
                                }}
                            >
                                Approve
                                <span className="sr-only"> {entry.title}</span>
                            </Button>
                        )}
                    </div>
                )}
            </div>
        </Card>
    );
}

export function EntryModeration({
    roundId,
    roundStatus,
    pollType
}: {
    readonly roundId: string;
    readonly roundStatus?: RoundStatus;
    readonly pollType?: PollType;
}): ReactNode {
    const { user } = useSession();
    const queryClient = useQueryClient();
    const [status, setStatus] = useState<EntryStatus>(EntryStatus.PendingReview);
    const [page, setPage] = useState(1);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [isBulkOperating, setIsBulkOperating] = useState(false);

    const query = { status, page, perPage: 20 };
    const entries = useQuery({
        queryKey: queryKeys.entries(roundId, query),
        queryFn: () => platformApi.entries(roundId, query),
        placeholderData: keepPreviousData
    });

    const reviewLocked =
        roundStatus === RoundStatus.Voting ||
        (pollType === PollType.RankedChoice && (roundStatus === RoundStatus.Open || roundStatus === RoundStatus.Draft));
    const canReview = !reviewLocked && hasAtLeast(user, Role.Supervisor);
    const isAdmin = hasAtLeast(user, Role.Admin);

    const handleTabChange = (value: string): void => {
        setStatus(value as EntryStatus);
        setPage(1);
        setSelectedIds(new Set());
    };

    const handlePageChange = (nextPage: number): void => {
        setPage(nextPage);
        setSelectedIds(new Set());
    };

    const toggleSelect = (id: string): void => {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) {
                next.delete(id);
            } else {
                next.add(id);
            }
            return next;
        });
    };

    const pageEntries = entries.data?.data ?? [];
    const allOnPageSelected = pageEntries.length > 0 && pageEntries.every((e) => selectedIds.has(e.id));
    const someOnPageSelected = pageEntries.some((e) => selectedIds.has(e.id));

    const toggleSelectAll = (): void => {
        if (allOnPageSelected) {
            setSelectedIds((prev) => {
                const next = new Set(prev);
                for (const e of pageEntries) {
                    next.delete(e.id);
                }
                return next;
            });
        } else {
            setSelectedIds((prev) => {
                const next = new Set(prev);
                for (const e of pageEntries) {
                    next.add(e.id);
                }
                return next;
            });
        }
    };

    const handleBulkReject = async (): Promise<void> => {
        const ids = Array.from(selectedIds);
        if (ids.length === 0) {
            return;
        }
        setIsBulkOperating(true);
        try {
            const results = await Promise.allSettled(ids.map((id) => platformApi.reviewEntry(roundId, id, EntryStatus.Rejected)));
            const succeeded = results.filter((r) => r.status === "fulfilled").length;
            const failed = results.filter((r) => r.status === "rejected").length;
            refreshEntryQueries(queryClient, roundId);
            if (failed === 0) {
                toast.success(`Rejected ${succeeded} ${succeeded === 1 ? "entry" : "entries"}.`);
            } else {
                toast.warning(`Rejected ${succeeded} entries (${failed} failed).`);
            }
            setSelectedIds(new Set());
        } finally {
            setIsBulkOperating(false);
        }
    };

    const handleBulkDelete = async (): Promise<void> => {
        const ids = Array.from(selectedIds);
        if (ids.length === 0) {
            return;
        }
        setIsBulkOperating(true);
        try {
            const results = await Promise.allSettled(ids.map((id) => platformApi.deleteEntry(roundId, id)));
            const succeeded = results.filter((r) => r.status === "fulfilled").length;
            const failed = results.filter((r) => r.status === "rejected").length;
            refreshEntryQueries(queryClient, roundId);
            if (failed === 0) {
                toast.success(`Deleted ${succeeded} ${succeeded === 1 ? "entry" : "entries"}.`);
            } else {
                toast.warning(`Deleted ${succeeded} entries (${failed} failed, entries with votes cannot be deleted).`);
            }
            setSelectedIds(new Set());
        } finally {
            setIsBulkOperating(false);
        }
    };

    return (
        <div className="space-y-4">
            {reviewLocked && (
                <Alert>
                    <AlertDescription>
                        {roundStatus === RoundStatus.Voting
                            ? "Voting is live - Approve and Reject are locked so finalist counts cannot drop below the minimum. Administrators can use Swap on an approved finalist to replace it from a clean slate."
                            : "Submissions are still open - contributors can continue editing their pitches. Approve and Reject controls unlock once you move this round to Under Review."}
                    </AlertDescription>
                </Alert>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <Tabs value={status} onValueChange={handleTabChange}>
                    <TabsList>
                        {Object.values(EntryStatus).map((item) => (
                            <TabsTrigger key={item} value={item}>
                                {entryStatusLabels[item]}
                            </TabsTrigger>
                        ))}
                    </TabsList>
                </Tabs>
                {pageEntries.length > 0 && (canReview || isAdmin) && (
                    <div className="flex flex-wrap items-center gap-2">
                        <div className="flex h-8 items-center gap-2 rounded-md border px-2.5 text-xs">
                            <Checkbox
                                id="select-all-entries"
                                checked={allOnPageSelected ? true : someOnPageSelected ? "indeterminate" : false}
                                onCheckedChange={toggleSelectAll}
                                disabled={isBulkOperating}
                            />
                            <label htmlFor="select-all-entries" className="cursor-pointer font-medium select-none">
                                Select all
                            </label>
                            {selectedIds.size > 0 && <span className="text-muted-foreground font-mono">({selectedIds.size})</span>}
                        </div>
                        {selectedIds.size > 0 && (
                            <>
                                {canReview && status !== EntryStatus.Rejected && (
                                    <ConfirmButton
                                        title={`Reject ${selectedIds.size} ${selectedIds.size === 1 ? "entry" : "entries"}?`}
                                        description="They will be moved to the rejected tab."
                                        confirmLabel={`Reject (${selectedIds.size})`}
                                        size="xs"
                                        variant="outline"
                                        disabled={isBulkOperating}
                                        onConfirm={handleBulkReject}
                                    >
                                        Reject ({selectedIds.size})
                                    </ConfirmButton>
                                )}
                                {isAdmin && (
                                    <ConfirmButton
                                        title={`Delete ${selectedIds.size} ${selectedIds.size === 1 ? "entry" : "entries"}?`}
                                        description="Entries without votes will be permanently deleted."
                                        confirmLabel={`Delete (${selectedIds.size})`}
                                        destructive
                                        size="xs"
                                        variant="ghost"
                                        disabled={isBulkOperating}
                                        onConfirm={handleBulkDelete}
                                    >
                                        Delete ({selectedIds.size})
                                    </ConfirmButton>
                                )}
                                <Button
                                    size="xs"
                                    variant="ghost"
                                    disabled={isBulkOperating}
                                    onClick={() => {
                                        setSelectedIds(new Set());
                                    }}
                                >
                                    Clear
                                </Button>
                            </>
                        )}
                    </div>
                )}
            </div>
            {entries.isPending ? (
                <LoadingRows rows={4} />
            ) : entries.isError ? (
                <ErrorState error={entries.error} onRetry={() => void entries.refetch()} />
            ) : entries.data.data.length === 0 ? (
                <EmptyState title={`No ${entryStatusLabels[status].toLowerCase()} entries`} />
            ) : (
                <>
                    <h2 className="sr-only">{entryStatusLabels[status]} entries</h2>
                    <ul className="grid gap-4 md:grid-cols-2">
                        {entries.data.data.map((entry) => (
                            <li key={entry.id}>
                                <EntryCard
                                    roundId={roundId}
                                    entry={entry}
                                    roundStatus={roundStatus}
                                    pollType={pollType}
                                    selected={selectedIds.has(entry.id)}
                                    reviewLocked={reviewLocked}
                                    onToggleSelect={canReview || isAdmin ? toggleSelect : undefined}
                                />
                            </li>
                        ))}
                    </ul>
                    <Pagination meta={entries.data.meta} onPageChange={handlePageChange} />
                </>
            )}
        </div>
    );
}
