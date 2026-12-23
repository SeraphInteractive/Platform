"use client";

import { accountDeletionGraceDays, deleteAccountCaptchaAction, type AccountDeletionStatusDto, type UserDto } from "@platform/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import Link from "next/link";
import { useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { Section } from "@/Components/Common/Section";
import { ActionError, ErrorState, LoadingRows } from "@/Components/Common/States";
import { useSiteConfig } from "@/Components/SiteConfig";
import { Alert, AlertDescription, AlertTitle } from "@/Components/Ui/alert";
import { Button } from "@/Components/Ui/button";
import { Checkbox } from "@/Components/Ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/Components/Ui/dialog";
import { Input } from "@/Components/Ui/input";
import { Label } from "@/Components/Ui/label";
import { Turnstile } from "@/Features/Verification/Turnstile";
import { useNow } from "@/Hooks/UseNow";
import { useLogout } from "@/Hooks/UseSession";
import { formatDate, formatDateTime, pluralize } from "@/Lib/Format";

const developmentToken = "development";

interface DeleteDialogProps {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly user: UserDto;
    readonly status: AccountDeletionStatusDto;
}

function DeleteAccountDialog({ open, onOpenChange, user, status }: DeleteDialogProps): ReactNode {
    const queryClient = useQueryClient();
    const logout = useLogout();
    const { turnstileSiteKey } = useSiteConfig();
    const inputId = useId();
    const checkboxId = useId();
    const [confirmation, setConfirmation] = useState("");
    const [anonymizeCredits, setAnonymizeCredits] = useState(false);
    const [captchaToken, setCaptchaToken] = useState<string | null>(turnstileSiteKey === null ? developmentToken : null);
    const [widgetKey, setWidgetKey] = useState(0);

    const now = useNow(60_000);
    const estimatedPurgeDate = new Date(now + status.gracePeriodDays * 86_400_000).toISOString();
    const matchesUsername = confirmation.trim() === user.username;
    const ready = matchesUsername && captchaToken !== null;

    const resetDialogState = (): void => {
        setConfirmation("");
        setAnonymizeCredits(false);
        setCaptchaToken(turnstileSiteKey === null ? developmentToken : null);
        setWidgetKey((k) => k + 1);
    };

    const scheduleDeletion = useMutation({
        mutationFn: async () => {
            if (captchaToken === null) {
                throw new Error("Complete the verification check.");
            }
            return platformApi.requestAccountDeletion({
                confirmation: confirmation.trim(),
                captchaToken,
                anonymizeCredits: status.eligibleForCreditAnonymity ? anonymizeCredits : false
            });
        },
        onSuccess: (result) => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.accountDeletion });
            toast.success(
                `Account deletion scheduled for ${formatDate(result.deletionScheduledFor)}. Sign back in within ${accountDeletionGraceDays} days to restore it.`
            );
            onOpenChange(false);
            logout.mutate();
        },
        onError: () => {
            if (turnstileSiteKey !== null) {
                setCaptchaToken(null);
                setWidgetKey((k) => k + 1);
            }
        }
    });

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (!scheduleDeletion.isPending) {
                    if (!next) {
                        resetDialogState();
                    }
                    onOpenChange(next);
                }
            }}
        >
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
                <DialogHeader className="pr-8">
                    <DialogTitle className="pr-8">Delete account</DialogTitle>
                    <DialogDescription>
                        Review what is deleted immediately, what waits {status.gracePeriodDays} days, and what legal records remain before
                        confirming.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-4 text-sm">
                    <div className="space-y-2 rounded-md border p-3 text-xs leading-relaxed">
                        <p className="font-semibold text-foreground">Immediate actions on confirmation</p>
                        <ul className="text-muted-foreground list-disc space-y-1 pl-4">
                            <li>
                                Removes your active ballots from unfinished voting rounds immediately (
                                {pluralize(status.unfinishedBallotCount, "active ballot")} affected).
                            </li>
                            <li>
                                Releases your active claimed Grab-Box tasks back to available (
                                {pluralize(status.activeClaimCount, "active claim")} released).
                            </li>
                            <li>Signs you out and revokes active API and OAuth refresh tokens.</li>
                        </ul>
                    </div>

                    <div className="space-y-2 rounded-md border p-3 text-xs leading-relaxed">
                        <p className="font-semibold text-foreground">Retained records, scope, purpose & duration</p>
                        <ul className="text-muted-foreground list-disc space-y-1 pl-4">
                            <li>
                                <strong>{status.gracePeriodDays}-day recovery window:</strong> Your account profile, Discord ID link, email
                                verification hash, specialties, and overrides are permanently erased or anonymized on{" "}
                                <span className="font-medium text-foreground">{formatDate(estimatedPurgeDate)}</span>. You can sign back in
                                before then to restore your account.
                            </li>
                            <li>
                                <strong>Contributor License Agreements ({pluralize(status.retainedClaRecordCount, "record")}):</strong>{" "}
                                Signed CLA terms, encrypted legal identity/guardian consent records, and immutable audit logs are preserved
                                under GDPR Article 17(3)(e) to establish licensing chain-of-title and legal claims while contributed work
                                depends on them plus statutory limitation periods (or purged 90 days after closure when unused).
                            </li>
                            <li>
                                <strong>Finalized rounds & production archive:</strong> Anonymized historical ballots in finalized rounds
                                and submitted/approved film deliverables remain archived for vote verification and film continuity. Read the{" "}
                                <Link href="/legal/privacy" className="text-foreground underline underline-offset-2">
                                    Privacy Policy
                                </Link>{" "}
                                for full details.
                            </li>
                        </ul>
                    </div>

                    {status.eligibleForCreditAnonymity && (
                        <div className="rounded-md border border-border bg-muted/30 p-3">
                            <label htmlFor={checkboxId} className="flex cursor-pointer items-start gap-2.5 text-xs leading-relaxed">
                                <Checkbox
                                    id={checkboxId}
                                    className="mt-0.5"
                                    checked={anonymizeCredits}
                                    onCheckedChange={(checked) => {
                                        setAnonymizeCredits(checked === true);
                                    }}
                                />
                                <span>
                                    <strong className="text-foreground block">
                                        Hide my public contributor credits (Anonymous contributor)
                                    </strong>
                                    Because you signed a CLA and have film contributions, check this to replace your public credit on round
                                    entries and Grab-Box deliverables with Anonymous contributor while keeping your sealed legal CLA record
                                    intact.
                                </span>
                            </label>
                        </div>
                    )}

                    <div className="space-y-2">
                        <Label htmlFor={inputId} className="text-xs">
                            Type <span className="font-mono font-semibold">{user.username}</span> to confirm deletion
                        </Label>
                        <Input
                            id={inputId}
                            value={confirmation}
                            autoComplete="off"
                            placeholder={user.username}
                            disabled={scheduleDeletion.isPending}
                            onChange={(event) => {
                                setConfirmation(event.target.value);
                            }}
                        />
                    </div>

                    {turnstileSiteKey !== null && (
                        <Turnstile
                            key={widgetKey}
                            siteKey={turnstileSiteKey}
                            action={deleteAccountCaptchaAction}
                            onToken={setCaptchaToken}
                        />
                    )}

                    <ActionError error={scheduleDeletion.error} />
                </div>

                <DialogFooter className="gap-2 sm:justify-end">
                    <Button
                        type="button"
                        variant="outline"
                        disabled={scheduleDeletion.isPending}
                        onClick={() => {
                            resetDialogState();
                            onOpenChange(false);
                        }}
                    >
                        Cancel
                    </Button>
                    <Button
                        type="button"
                        variant="destructive"
                        disabled={!ready || scheduleDeletion.isPending}
                        onClick={() => {
                            scheduleDeletion.mutate();
                        }}
                    >
                        {scheduleDeletion.isPending ? "Scheduling..." : "Schedule account deletion"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function DeleteAccountSection({ user }: { readonly user: UserDto }): ReactNode {
    const queryClient = useQueryClient();
    const [dialogOpen, setDialogOpen] = useState(false);

    const status = useQuery({
        queryKey: queryKeys.accountDeletion,
        queryFn: () => platformApi.accountDeletionStatus()
    });

    const restore = useMutation({
        mutationFn: () => platformApi.cancelAccountDeletion(),
        onSuccess: (restoredUser) => {
            queryClient.setQueryData(queryKeys.me, restoredUser);
            void queryClient.invalidateQueries({ queryKey: queryKeys.accountDeletion });
            toast.success("Account deletion cancelled. Your account is restored.");
        }
    });

    return (
        <Section title="Delete account" description="Remove your account and personal profile data.">
            {status.isPending ? (
                <LoadingRows rows={2} />
            ) : status.error !== null ? (
                <ErrorState error={status.error} onRetry={status.refetch} />
            ) : !status.data.canSelfDelete ? (
                <Alert>
                    <AlertTitle>Self-service deletion unavailable</AlertTitle>
                    <AlertDescription>
                        {status.data.blockReason ?? "Contact studio staff for assistance with your account."}
                    </AlertDescription>
                </Alert>
            ) : status.data.status === "pending" ? (
                <Alert className="border-amber-500/40 bg-amber-500/5">
                    <AlertTitle>Deletion scheduled for {formatDateTime(status.data.deletionScheduledFor)}</AlertTitle>
                    <AlertDescription className="space-y-3">
                        <p className="text-xs">
                            Your active ballots from unfinished rounds were removed and claimed tasks released. Cancel before{" "}
                            {formatDateTime(status.data.deletionScheduledFor)} to keep your account.
                        </p>
                        <div className="flex flex-wrap gap-2">
                            <Button
                                type="button"
                                size="sm"
                                disabled={restore.isPending}
                                onClick={() => {
                                    restore.mutate();
                                }}
                            >
                                {restore.isPending ? "Restoring..." : "Cancel deletion and restore account"}
                            </Button>
                        </div>
                        <ActionError error={restore.error} />
                    </AlertDescription>
                </Alert>
            ) : (
                <div className="flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1 text-sm">
                        <p className="font-medium">Permanently delete your account</p>
                        <p className="text-muted-foreground text-xs">
                            Removes active ballots in unfinished rounds immediately and permanently erases profile data after a{" "}
                            {status.data.gracePeriodDays}-day recovery window.
                        </p>
                    </div>
                    <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        className="shrink-0 gap-1.5"
                        onClick={() => {
                            setDialogOpen(true);
                        }}
                    >
                        <Trash2 className="size-4" />
                        Delete account
                    </Button>
                    <DeleteAccountDialog open={dialogOpen} onOpenChange={setDialogOpen} user={user} status={status.data} />
                </div>
            )}
        </Section>
    );
}
