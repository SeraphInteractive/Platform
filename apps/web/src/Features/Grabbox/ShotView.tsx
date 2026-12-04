"use client";

import {
    ClaStatus,
    departmentDefinitions,
    isBlenderShotType,
    Role,
    ShotStatus,
    shotTypeRequiredSpecialties,
    shotTypeToDepartment,
    SubmissionStatus,
    type ShotDetailDto,
    type SubmissionDto,
    type UserDto
} from "@platform/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, ExternalLink, FolderOpen, Lock } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { toast } from "sonner";
import { ApiError, describeError } from "@/Api/ApiClient";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { ConfirmButton } from "@/Components/Common/ConfirmButton";
import { CountdownTimer } from "@/Components/Common/CountdownTimer";
import { PageHeader } from "@/Components/Common/PageHeader";
import { RelativeTime } from "@/Components/Common/RelativeTime";
import { Section } from "@/Components/Common/Section";
import { EmptyState, ErrorState, LoadingRows } from "@/Components/Common/States";
import { ShotStatusBadge, SubmissionStatusBadge } from "@/Components/Common/StatusBadge";
import { useBreadcrumbLabel } from "@/Components/Layout/Breadcrumbs";
import { discordThreadUrl, useSiteConfig } from "@/Components/SiteConfig";
import { MarkdownText } from "@/Components/Common/MarkdownText";
import { TaskImageCarousel } from "@/Components/Common/TaskImageCarousel";
import { Button } from "@/Components/Ui/button";
import { Card, CardContent } from "@/Components/Ui/card";
import { Checkbox } from "@/Components/Ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/Components/Ui/dialog";
import { Label } from "@/Components/Ui/label";
import { useNow } from "@/Hooks/UseNow";
import { loginHref, useSession } from "@/Hooks/UseSession";
import { difficultyLabels, formatBytes, formatDateTime, pluralize, shotTypeLabels, specialtyLabel } from "@/Lib/Format";
import { hasAtLeast } from "@/Lib/Roles";
import { safeHttpUrl } from "@/Lib/SafeUrl";
import { openWorkspaceDownload } from "@/Lib/WorkspaceUpload";
import { SubmitWorkDialog } from "./SubmitWorkDialog";

function ClaimDialog({ shot }: { readonly shot: ShotDetailDto }): ReactNode {
    const checkboxId = useId();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [committed, setCommitted] = useState(false);
    const now = useNow(60_000);
    const deadline = new Date(now + shot.tierDays * 86_400_000).toISOString();
    const claim = useMutation({
        mutationFn: () => platformApi.claimShot(shot.id),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.shot(shot.id) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.shotsAll });
            toast.success(`Claimed ${shot.shotCode}.`);
            setOpen(false);
        }
    });
    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (!next) {
                    setCommitted(false);
                }
            }}
        >
            <DialogTrigger asChild>
                <Button>Claim this task</Button>
            </DialogTrigger>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Claim {shot.shotCode}?</DialogTitle>
                    <DialogDescription>
                        You&apos;ll have {pluralize(shot.tierDays, "day")}, until {formatDateTime(deadline)}. While it&apos;s yours, nobody
                        else can work on it.
                    </DialogDescription>
                </DialogHeader>
                <ul className="text-muted-foreground list-inside list-[square] space-y-1.5 text-sm">
                    <li>Deliver a rendered video and the .blend project file before the deadline.</li>
                    <li>Follow the brief. Ask in the task&apos;s Discord thread if something is unclear.</li>
                    <li>If you get blocked, release the task so someone else can pick it up.</li>
                </ul>
                <div className="flex items-start gap-2">
                    <Checkbox
                        id={checkboxId}
                        checked={committed}
                        onCheckedChange={(value) => {
                            setCommitted(value === true);
                        }}
                    />
                    <Label htmlFor={checkboxId} className="leading-snug">
                        I can commit to this.
                    </Label>
                </div>
                <DialogFooter>
                    <Button
                        disabled={!committed || claim.isPending}
                        onClick={() => {
                            claim.mutate();
                        }}
                    >
                        {claim.isPending ? "Claiming…" : "Claim task"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

interface ReleaseButtonProps {
    readonly shot: ShotDetailDto;
    readonly isClaimant: boolean;
    // match the size of a neighbouring primary action when shown as a pair
    readonly size?: ComponentProps<typeof Button>["size"];
}

function ReleaseButton({ shot, isClaimant, size = "sm" }: ReleaseButtonProps): ReactNode {
    const queryClient = useQueryClient();
    const release = useMutation({
        mutationFn: () => platformApi.releaseShot(shot.id, null),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.shot(shot.id) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.shotsAll });
            toast.success(`Released ${shot.shotCode}.`);
        }
    });
    return (
        <ConfirmButton
            title={isClaimant ? "Hand this task back?" : `Release ${shot.shotCode} from ${shot.claimer?.username ?? "its claimant"}?`}
            description={isClaimant ? "It goes back into the grab-box." : "The claimant loses the task and it returns to the grab-box."}
            confirmLabel="Release"
            destructive
            size={size}
            disabled={release.isPending}
            onConfirm={() => {
                release.mutate();
            }}
        >
            Release
        </ConfirmButton>
    );
}

function ActionPanel({ shot, user }: { readonly shot: ShotDetailDto; readonly user: UserDto | null }): ReactNode {
    const pathname = usePathname();
    const agreement = useQuery({ queryKey: queryKeys.myCla, queryFn: () => platformApi.myCla(), enabled: user !== null });
    const isClaimant = user !== null && shot.claimer?.id === user.id;
    const isStaff = hasAtLeast(user, Role.Supervisor);
    const latest = shot.submissions[0];

    if (shot.status === ShotStatus.Approved) {
        return <p className="text-sm">Approved.</p>;
    }
    if (shot.status === ShotStatus.Submitted) {
        return <p className="text-sm">{isClaimant ? "Submitted. Waiting for review." : "Waiting for review."}</p>;
    }
    if (shot.status === ShotStatus.Claimed) {
        if (!isClaimant) {
            return (
                <div className="space-y-3">
                    <p className="text-sm">
                        {shot.claimer?.username ?? "Someone"} is working on this
                        {shot.deadlineAt !== null && (
                            <>
                                {", "}
                                <RelativeTime value={shot.deadlineAt} prefix="due" />
                            </>
                        )}
                        .
                    </p>
                    {isStaff && <ReleaseButton shot={shot} isClaimant={false} />}
                </div>
            );
        }
        if (user.isBlacklisted) {
            return (
                <div className="space-y-3">
                    <p className="text-sm text-destructive">
                        Your account has been blacklisted and cannot submit work on this task. Reach out to a supervisor on Discord.
                    </p>
                    <ReleaseButton shot={shot} isClaimant />
                </div>
            );
        }
        return (
            <div className="space-y-4">
                <p className="text-sm">
                    This task is yours
                    {shot.deadlineAt !== null && (
                        <>
                            {", "}
                            <RelativeTime value={shot.deadlineAt} prefix="due" />
                        </>
                    )}
                    .{latest?.status === SubmissionStatus.RevisionRequested && " Your reviewer asked for changes; their notes are below."}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                    <SubmitWorkDialog shot={shot} />
                    <ReleaseButton shot={shot} isClaimant size="default" />
                </div>
            </div>
        );
    }
    if (user === null) {
        return (
            <div className="space-y-3">
                <p className="text-sm">Sign in to claim this task.</p>
                <Button asChild>
                    <a href={loginHref(pathname)}>Sign in with Discord</a>
                </Button>
            </div>
        );
    }
    if (user.isBlacklisted) {
        return <p className="text-sm">Your account can&apos;t claim tasks right now. Reach out to a supervisor on Discord.</p>;
    }
    if (!hasAtLeast(user, Role.Contributor) && !hasAtLeast(user, Role.Admin)) {
        return <p className="text-sm">You need the Contributor role to claim tasks. Apply to contribute on Discord.</p>;
    }
    const requiredSpecialties = shotTypeRequiredSpecialties[shot.shotType] ?? [];
    const department = departmentDefinitions.find((def) => def.slug === shotTypeToDepartment[shot.shotType]);
    const isDeptSupervisor =
        hasAtLeast(user, Role.Supervisor) &&
        (department?.supervisorSpecialties.some((specialty) => user.specialties?.includes(specialty) ?? false) ?? false);
    if (
        requiredSpecialties.length > 0 &&
        !hasAtLeast(user, Role.Admin) &&
        !isDeptSupervisor &&
        !requiredSpecialties.some((specialty) => user.specialties?.includes(specialty) ?? false)
    ) {
        return (
            <p className="text-sm">
                This task requires the {requiredSpecialties.map(specialtyLabel).join(" or ")} specialty. Apply for department specialties on
                Discord.
            </p>
        );
    }
    if (shot.isSeniorLocked && !hasAtLeast(user, Role.SeniorContributor)) {
        return (
            <p className="flex items-center gap-2 text-sm">
                <Lock className="size-4" />
                Senior contributors get first pick.
                {shot.seniorPriorityUntil !== null && <RelativeTime value={shot.seniorPriorityUntil} prefix="Opens to everyone" />}
            </p>
        );
    }
    if (agreement.data !== undefined && agreement.data.current?.status !== ClaStatus.Active) {
        return (
            <div className="space-y-3">
                <p className="text-sm">Sign the contributor license agreement to claim tasks.</p>
                <Button asChild>
                    <Link href="/cla">Review and sign</Link>
                </Button>
            </div>
        );
    }
    return (
        <div className="space-y-3">
            <p className="text-muted-foreground text-sm">One active task per contributor.</p>
            <ClaimDialog shot={shot} />
        </div>
    );
}

function DownloadLink({ href, label }: { readonly href: string | null; readonly label: string }): ReactNode {
    const url = safeHttpUrl(href);
    if (url === null) {
        return null;
    }
    return (
        <Button asChild size="xs" variant="outline">
            <a href={url} target="_blank" rel="noopener noreferrer">
                <Download />
                {label}
            </a>
        </Button>
    );
}

function SubmissionTimeline({
    submissions,
    isStaff
}: {
    readonly submissions: readonly SubmissionDto[];
    readonly isStaff: boolean;
}): ReactNode {
    if (submissions.length === 0) {
        return <p className="text-muted-foreground text-sm">No submissions.</p>;
    }
    return (
        <ol className="border-border space-y-6 border-l pl-6">
            {submissions.map((submission) => (
                <li key={submission.id} className="relative space-y-2">
                    <span
                        className="bg-background border-foreground absolute top-1 -left-[1.8rem] size-2.5 rounded-full border"
                        aria-hidden="true"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold">Version {submission.version}</span>
                        <SubmissionStatusBadge status={submission.status} />
                    </div>
                    <p className="text-muted-foreground text-xs">
                        {submission.contributor?.username ?? "Unknown"} · <RelativeTime value={submission.createdAt} />
                    </p>
                    {submission.notes !== null && <MarkdownText className="text-sm">{submission.notes}</MarkdownText>}
                    {submission.supervisorNotes !== null && (
                        <div className="bg-muted/50 border-l-2 px-3 py-2 text-sm">
                            <p className="text-muted-foreground mb-1 text-xs">
                                Feedback from {submission.reviewer?.username ?? "the reviewer"}
                            </p>
                            <p className="whitespace-pre-line">{submission.supervisorNotes}</p>
                        </div>
                    )}
                    {submission.checkpointPath !== undefined && submission.checkpointPath !== null && (
                        <p className="text-muted-foreground font-mono text-xs">Workspace file: {submission.checkpointPath}</p>
                    )}
                    {isStaff && (
                        <div className="flex flex-wrap gap-2">
                            <DownloadLink href={submission.videoUrl} label="Video" />
                            <DownloadLink href={submission.blendUrl} label="Project file" />
                            {safeHttpUrl(submission.vaultUrl ?? null) !== null && (
                                <Button asChild size="xs" variant="outline">
                                    <a href={safeHttpUrl(submission.vaultUrl ?? null)!} target="_blank" rel="noopener noreferrer">
                                        <FolderOpen />
                                        Vault
                                    </a>
                                </Button>
                            )}
                        </div>
                    )}
                </li>
            ))}
        </ol>
    );
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }): ReactNode {
    return (
        <div className="space-y-0.5">
            <dt className="text-muted-foreground text-xs">{label}</dt>
            <dd className="text-sm">{children}</dd>
        </div>
    );
}

function ShotDetail({ shot }: { readonly shot: ShotDetailDto }): ReactNode {
    const { user } = useSession();
    const siteConfig = useSiteConfig();
    useBreadcrumbLabel(shot.id, shot.shotCode);
    const isStaff = hasAtLeast(user, Role.Supervisor);
    const isClaimant = user !== null && shot.claimer?.id === user.id;
    const threads = useQuery({ queryKey: queryKeys.threadMaps, queryFn: () => platformApi.threadMaps(), staleTime: 300_000 });
    const shotWorkspace = useQuery({
        queryKey: queryKeys.workspaceManifest({ shotId: shot.id }),
        queryFn: () => platformApi.workspaceManifest({ shotId: shot.id }),
        enabled: user !== null && (isClaimant || isStaff),
        retry: false
    });
    const [downloadingPath, setDownloadingPath] = useState<string | null>(null);
    const workspaceFiles = (shotWorkspace.data?.entries ?? []).filter((entry) => !entry.isDeleted && entry.shotId === shot.id);
    const threadId = threads.data?.find((map) => map.shotId === shot.id)?.discordThreadId;
    const threadUrl = threadId === undefined ? null : discordThreadUrl(siteConfig, threadId);

    const handleWorkspaceDownload = async (filePath: string): Promise<void> => {
        setDownloadingPath(filePath);
        try {
            await openWorkspaceDownload(filePath);
        } catch (error) {
            toast.error(describeError(error));
        } finally {
            setDownloadingPath(null);
        }
    };

    return (
        <>
            <PageHeader
                eyebrow={`${shot.shotCode} · Scene ${shot.sceneNumber} · ${shotTypeLabels[shot.shotType]}`}
                title={shot.title}
                description={
                    <span className="flex items-center gap-2 flex-wrap">
                        <ShotStatusBadge status={shot.status} />
                        {shot.isSeniorLocked && shot.seniorPriorityUntil !== null && (
                            <CountdownTimer targetDate={shot.seniorPriorityUntil} prefix="Senior lock:" icon="lock" />
                        )}
                    </span>
                }
                actions={
                    threadUrl === null ? undefined : (
                        <Button asChild variant="outline" size="sm">
                            <a href={threadUrl} target="_blank" rel="noopener noreferrer">
                                <ExternalLink />
                                Discord thread
                            </a>
                        </Button>
                    )
                }
            />
            <div className="grid gap-10 lg:grid-cols-[1fr_18rem]">
                <div className="space-y-10">
                    {shot.imageUrls.length > 0 && <TaskImageCarousel images={shot.imageUrls} alt={shot.title} />}
                    <Section title="The brief">
                        {shot.description === null ? (
                            <p className="text-muted-foreground text-sm">No brief.</p>
                        ) : (
                            <MarkdownText className="max-w-[70ch] text-sm leading-relaxed">{shot.description}</MarkdownText>
                        )}
                    </Section>
                    {workspaceFiles.length > 0 && (
                        <Section title="Starter & workspace files">
                            <p className="text-muted-foreground mb-3 text-xs">
                                Use Pull Latest in the Blender add-on to sync these into your local shot folder.
                            </p>
                            <ul className="divide-y rounded-md border">
                                {workspaceFiles.map((entry) => {
                                    const fileName = entry.path.slice(entry.path.lastIndexOf("/") + 1);
                                    return (
                                        <li key={entry.path} className="flex items-center justify-between gap-4 px-3.5 py-2.5 text-sm">
                                            <div className="min-w-0">
                                                <p className="truncate font-mono text-xs font-medium">{fileName}</p>
                                                <p className="text-muted-foreground text-xs">
                                                    {formatBytes(entry.sizeBytes)} · v{entry.version}
                                                </p>
                                            </div>
                                            <Button
                                                size="xs"
                                                variant="outline"
                                                disabled={downloadingPath === entry.path}
                                                onClick={() => void handleWorkspaceDownload(entry.path)}
                                            >
                                                <Download />
                                                Download
                                            </Button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </Section>
                    )}
                    <Section title="Submissions">
                        <SubmissionTimeline submissions={shot.submissions} isStaff={isStaff} />
                    </Section>
                </div>
                <aside className="space-y-6 lg:sticky lg:top-20 lg:self-start">
                    <Card>
                        <CardContent>
                            <ActionPanel shot={shot} user={user} />
                        </CardContent>
                    </Card>
                    <dl className="grid grid-cols-2 gap-4">
                        <Fact label="Task type">{shotTypeLabels[shot.shotType]}</Fact>
                        <Fact label="Required expertise">
                            {(shotTypeRequiredSpecialties[shot.shotType] ?? []).map(specialtyLabel).join(" or ")}
                        </Fact>
                        <Fact label="Difficulty">{difficultyLabels[shot.difficultyTier]}</Fact>
                        <Fact label="Time to deliver">{pluralize(shot.tierDays, "day")}</Fact>
                        <Fact label="Claimed by">{shot.claimer?.username ?? "Nobody yet"}</Fact>
                        <Fact label="Due">{shot.deadlineAt === null ? "-" : <RelativeTime value={shot.deadlineAt} />}</Fact>
                        {isBlenderShotType(shot.shotType) && (
                            <Fact label="Initial scene">
                                {shot.workspaceFileCount > 0
                                    ? `Starter scene (${pluralize(shot.workspaceFileCount, "file")})`
                                    : "Starts from scratch"}
                            </Fact>
                        )}
                    </dl>
                </aside>
            </div>
        </>
    );
}

export function ShotView({ shotId }: { readonly shotId: string }): ReactNode {
    const shot = useQuery({ queryKey: queryKeys.shot(shotId), queryFn: () => platformApi.shot(shotId) });
    if (shot.isPending) {
        return <LoadingRows rows={5} />;
    }
    if (shot.isError) {
        return shot.error instanceof ApiError && shot.error.status === 404 ? (
            <EmptyState title="Task not found">It may have been removed from the grab-box.</EmptyState>
        ) : (
            <ErrorState error={shot.error} onRetry={() => void shot.refetch()} />
        );
    }
    return <ShotDetail shot={shot.data} />;
}
