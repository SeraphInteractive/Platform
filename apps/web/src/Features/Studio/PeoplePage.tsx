"use client";

import {
    adminSpecialties,
    assignableSpecialties,
    contributorSpecialties,
    fieldRules,
    type ModeratedUserDto,
    problemOf,
    Role,
    selfSelectableSpecialties,
    type Specialty,
    type SpecialtyHolderDto,
    supervisorGrantableSpecialties,
    supervisorSpecialties,
    teamSpecialties,
    textLimits,
    type UserDto,
    type WorkspaceUserPolicyDto
} from "@platform/contracts";
import { canManageUserWorkspace, WorkspaceUserPolicyDialog } from "./WorkspacePolicy";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, UserPlus } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { ConfirmButton } from "@/Components/Common/ConfirmButton";
import { Toolbar } from "@/Components/Common/DataList";
import { PageHeader } from "@/Components/Common/PageHeader";
import { Pagination } from "@/Components/Common/Pagination";
import { EmptyState, ErrorState, LoadingRows, RequireRole } from "@/Components/Common/States";
import { Tone, ToneBadge } from "@/Components/Common/StatusBadge";
import { Avatar, AvatarFallback, AvatarImage } from "@/Components/Ui/avatar";
import { RichTextInputField } from "@/Components/Common/FormField";
import { MarkdownText } from "@/Components/Common/MarkdownText";
import { Button } from "@/Components/Ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/Components/Ui/dialog";
import { Input } from "@/Components/Ui/input";
import { Label } from "@/Components/Ui/label";
import { RadioGroup, RadioGroupItem } from "@/Components/Ui/radio-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/Components/Ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/Components/Ui/table";
import { useSession } from "@/Hooks/UseSession";
import { splitSpecialties } from "@/Features/Profile/SpecialtyPicker";
import { formatDate, specialtyLabel } from "@/Lib/Format";
import { hasAtLeast, isGrantable, outranks, roleLabels, rolesByRank } from "@/Lib/Roles";
import { safeHttpUrl } from "@/Lib/SafeUrl";
import { cn } from "@/Lib/Utils";

const anyRole = "any";
const anySpecialty = "any";

function grantableRoles(actor: UserDto): Role[] {
    return rolesByRank.filter((role) => isGrantable(role) && (hasAtLeast(actor, Role.Admin) || outranks(actor.role, role)));
}

// senior contributor is coupled under contributor in the table selector
function grantablePrimaryRoles(actor: UserDto): Role[] {
    return grantableRoles(actor).filter((role) => role !== Role.SeniorContributor);
}

function canManage(actor: UserDto, target: ModeratedUserDto): boolean {
    return actor.id !== target.id && hasAtLeast(actor, Role.Supervisor) && outranks(actor.role, target.role);
}

function canManageSecondary(actor: UserDto, target: ModeratedUserDto): boolean {
    return hasAtLeast(actor, Role.Admin) || canManage(actor, target);
}

interface SpecialtySelectContentProps {
    readonly actor: UserDto;
    readonly holders: Record<Specialty, SpecialtyHolderDto | null>;
    readonly currentSpecialty?: Specialty | null;
    readonly targetId?: string;
    readonly targetRole?: Role;
}

function SpecialtySelectContent({ actor, holders, currentSpecialty, targetId, targetRole }: SpecialtySelectContentProps): ReactNode {
    const isAdmin = hasAtLeast(actor, Role.Admin);
    const supervisorAllowed = new Set(actor.specialties.flatMap((s) => supervisorGrantableSpecialties[s] ?? []));
    const isCommunity = targetRole === Role.Voter || targetRole === Role.Member;
    const isExecutiveTarget = targetRole === Role.Admin || targetRole === Role.SuperAdmin;
    const isSupervisorTarget = targetRole === Role.Supervisor;
    const isContributorTarget = targetRole === Role.Contributor || targetRole === Role.SeniorContributor;

    const showAdminRoles = isAdmin && (targetRole === undefined || isExecutiveTarget);
    const showSupervisorRoles = isAdmin && (targetRole === undefined || isSupervisorTarget);
    const showTeamRoles = isAdmin && (targetRole === undefined || !isCommunity);
    const showContributorRoles = !isCommunity && (targetRole === undefined || isContributorTarget);

    const visibleContributorRoles = isAdmin ? contributorSpecialties : contributorSpecialties.filter((s) => supervisorAllowed.has(s));

    return (
        <SelectContent>
            <SelectItem value="__none__">None</SelectItem>
            {showAdminRoles && (
                <SelectGroup>
                    <SelectLabel>Admin Roles</SelectLabel>
                    {adminSpecialties.map((s) => {
                        const holder = holders[s];
                        const isHeldElsewhere = holder !== null && holder !== undefined && holder.id !== targetId;
                        return (
                            <SelectItem key={s} value={s}>
                                {specialtyLabel(s)}
                                {isHeldElsewhere && ` (held by @${holder.username})`}
                            </SelectItem>
                        );
                    })}
                </SelectGroup>
            )}
            {showSupervisorRoles && (
                <SelectGroup>
                    <SelectLabel>Supervisor Roles</SelectLabel>
                    {supervisorSpecialties.map((s) => {
                        const holder = holders[s];
                        const isHeldElsewhere = holder !== null && holder !== undefined && holder.id !== targetId;
                        return (
                            <SelectItem key={s} value={s}>
                                {specialtyLabel(s)}
                                {isHeldElsewhere && ` (held by @${holder.username})`}
                            </SelectItem>
                        );
                    })}
                </SelectGroup>
            )}
            {showTeamRoles && (
                <SelectGroup>
                    <SelectLabel>Team Roles</SelectLabel>
                    {teamSpecialties.map((s) => (
                        <SelectItem key={s} value={s}>
                            {specialtyLabel(s)}
                        </SelectItem>
                    ))}
                </SelectGroup>
            )}
            {showContributorRoles && visibleContributorRoles.length > 0 && (
                <SelectGroup>
                    <SelectLabel>Contributor Roles</SelectLabel>
                    {visibleContributorRoles.map((s) => (
                        <SelectItem key={s} value={s}>
                            {specialtyLabel(s)}
                        </SelectItem>
                    ))}
                </SelectGroup>
            )}
        </SelectContent>
    );
}

function BlacklistDialog({ target, onDone }: { readonly target: ModeratedUserDto; readonly onDone: () => void }): ReactNode {
    const reasonId = useId();
    const [open, setOpen] = useState(false);
    const [reason, setReason] = useState("");
    const blacklist = useMutation({
        mutationFn: () => {
            const trimmed = reason.trim();
            return platformApi.blacklist(target.id, trimmed.length === 0 ? null : trimmed);
        },
        onSuccess: () => {
            onDone();
            toast.success(`${target.username} can no longer vote.`);
            setOpen(false);
            setReason("");
        }
    });
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                <Button size="xs" variant="ghost">
                    Blacklist
                </Button>
            </DialogTrigger>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Blacklist {target.username}?</DialogTitle>
                    <DialogDescription>Their ballots stop counting in every round.</DialogDescription>
                </DialogHeader>
                <RichTextInputField
                    id={reasonId}
                    label="Reason (optional)"
                    value={reason}
                    rule={fieldRules.reason}
                    limit={textLimits.reason}
                    onValueChange={setReason}
                />
                <DialogFooter>
                    <Button
                        variant="destructive"
                        disabled={blacklist.isPending || problemOf(fieldRules.reason, reason) !== null}
                        onClick={() => {
                            blacklist.mutate();
                        }}
                    >
                        Blacklist
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

interface ContributorTierDialogProps {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly target: ModeratedUserDto;
    readonly busy: boolean;
    readonly onSave: (tier: Role) => void;
}

function ContributorTierDialog({ open, onOpenChange, target, busy, onSave }: ContributorTierDialogProps): ReactNode {
    const [selectedTier, setSelectedTier] = useState<Role>(
        target.role === Role.SeniorContributor ? Role.SeniorContributor : Role.Contributor
    );

    useEffect(() => {
        if (open) {
            setSelectedTier(target.role === Role.SeniorContributor ? Role.SeniorContributor : Role.Contributor);
        }
    }, [open, target.role]);

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>Assign Contributor Tier: @{target.username}</DialogTitle>
                    <DialogDescription>
                        Choose whether this contributor receives standard task access or senior priority privileges.
                    </DialogDescription>
                </DialogHeader>
                <RadioGroup value={selectedTier} onValueChange={(val) => setSelectedTier(val as Role)} className="gap-3 py-2">
                    <label
                        htmlFor={`tier-base-${target.id}`}
                        className={cn(
                            "flex items-start gap-3 rounded-lg border p-3 cursor-pointer transition-colors",
                            selectedTier === Role.Contributor ? "border-primary bg-accent/30" : "border-border hover:bg-muted/50"
                        )}
                    >
                        <RadioGroupItem value={Role.Contributor} id={`tier-base-${target.id}`} className="mt-0.5" />
                        <div className="space-y-1 text-sm">
                            <div className="font-medium text-foreground">Base Contributor</div>
                            <p className="text-muted-foreground text-xs leading-relaxed">Standard contributor access to grab-box tasks.</p>
                        </div>
                    </label>
                    <label
                        htmlFor={`tier-senior-${target.id}`}
                        className={cn(
                            "flex items-start gap-3 rounded-lg border p-3 cursor-pointer transition-colors",
                            selectedTier === Role.SeniorContributor ? "border-primary bg-accent/30" : "border-border hover:bg-muted/50"
                        )}
                    >
                        <RadioGroupItem value={Role.SeniorContributor} id={`tier-senior-${target.id}`} className="mt-0.5" />
                        <div className="space-y-1 text-sm">
                            <div className="font-medium text-foreground">Senior Contributor</div>
                            <p className="text-muted-foreground text-xs leading-relaxed">
                                Priority access to hard/senior-locked tasks during priority windows.
                            </p>
                        </div>
                    </label>
                </RadioGroup>
                <DialogFooter>
                    <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
                        Cancel
                    </Button>
                    <Button
                        disabled={busy}
                        onClick={() => {
                            onSave(selectedTier);
                        }}
                    >
                        {busy ? "Saving..." : "Save Role"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

interface UserRowProps {
    readonly actor: UserDto;
    readonly target: ModeratedUserDto;
    readonly specialtyHolders: Record<Specialty, SpecialtyHolderDto | null>;
    readonly workspacePolicy: WorkspaceUserPolicyDto | null;
}

function UserRow({ actor, target, specialtyHolders, workspacePolicy }: UserRowProps): ReactNode {
    const queryClient = useQueryClient();
    const [tierDialogOpen, setTierDialogOpen] = useState(false);
    const [pendingTransfer, setPendingTransfer] = useState<{ specialty: Specialty; holder: SpecialtyHolderDto } | null>(null);

    const refresh = (): void => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.usersAll });
        void queryClient.invalidateQueries({ queryKey: queryKeys.specialtyHolders });
    };
    const setPrimaryRole = useMutation({
        mutationFn: (role: Role) => {
            const nextSpecialties = role === Role.Voter || role === Role.Member ? [] : target.specialties;
            return platformApi.setRole(target.id, role, nextSpecialties);
        },
        onSuccess: (updated) => {
            refresh();
            toast.success(`${updated.username} is now ${roleLabels[updated.role]}.`);
        }
    });
    const setSecondaryRole = useMutation({
        mutationFn: ({ specialties, transfer }: { specialties: Specialty[]; transfer?: boolean }) =>
            platformApi.setRole(target.id, target.role, specialties, transfer),
        onSuccess: () => {
            refresh();
            setPendingTransfer(null);
            toast.success(`Updated @${target.username}'s secondary role.`);
        },
        onError: (err) => {
            toast.error(err instanceof Error ? err.message : "Failed to update secondary role.");
        }
    });
    const promote = useMutation({
        mutationFn: () => platformApi.promote(target.id),
        onSuccess: (updated) => {
            refresh();
            toast.success(`${updated.username} promoted.`);
        }
    });
    const lift = useMutation({
        mutationFn: () => platformApi.liftBlacklist(target.id),
        onSuccess: (updated) => {
            refresh();
            toast.success(`${updated.username} can vote again.`);
        }
    });
    const manageable = canManage(actor, target);
    const manageableSecondary = canManageSecondary(actor, target);
    const busy = setPrimaryRole.isPending || setSecondaryRole.isPending || promote.isPending || lift.isPending;
    const avatar = safeHttpUrl(target.avatarUrl);
    const [pendingContributorSpecialty, setPendingContributorSpecialty] = useState<Specialty | null>(null);
    const [pendingContributorTier, setPendingContributorTier] = useState<Role>(Role.Contributor);
    const activeSpecialty = target.specialties[0] ?? null;
    const currentSpecialty = activeSpecialty ?? "__none__";

    const onSecondaryRoleChange = (value: string): void => {
        if (value === "__none__") {
            setSecondaryRole.mutate({ specialties: [] });
            return;
        }
        const next = value as Specialty;

        // prompt to assign contributor level first if user is Member or Voter
        if (contributorSpecialties.includes(next) && (target.role === Role.Member || target.role === Role.Voter)) {
            setPendingContributorTier(Role.Contributor);
            setPendingContributorSpecialty(next);
            return;
        }

        const holder = specialtyHolders[next];
        if (holder !== null && holder !== undefined && holder.id !== target.id) {
            setPendingTransfer({ specialty: next, holder });
            return;
        }
        setSecondaryRole.mutate({ specialties: [next] });
    };

    return (
        <TableRow>
            <TableCell>
                <div className="flex items-center gap-2">
                    <Avatar className="size-7 shrink-0">
                        {avatar !== null && <AvatarImage src={avatar} alt="" />}
                        <AvatarFallback className="text-[10px]">{target.username.slice(0, 2).toUpperCase()}</AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                        <span className="truncate font-medium block">{target.username}</span>
                        <span className="text-muted-foreground font-mono text-[11px] block truncate">{target.discordId}</span>
                        {target.specialties.length > 0 && (
                            <span className="text-muted-foreground text-xs truncate block">
                                {target.specialties.map(specialtyLabel).join(", ")}
                            </span>
                        )}
                    </div>
                </div>
            </TableCell>
            <TableCell>
                {manageable ? (
                    <>
                        <Select
                            value={target.role === Role.SeniorContributor ? Role.Contributor : target.role}
                            disabled={busy}
                            onValueChange={(value) => {
                                const next = value as Role;
                                if (next === Role.Contributor) {
                                    setTierDialogOpen(true);
                                    return;
                                }
                                if (next !== target.role) {
                                    setPrimaryRole.mutate(next);
                                }
                            }}
                        >
                            <SelectTrigger size="sm" className="w-44" aria-label={`Primary role for ${target.username}`}>
                                <SelectValue>{roleLabels[target.role]}</SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                                {grantablePrimaryRoles(actor).map((role) => (
                                    <SelectItem
                                        key={role}
                                        value={role}
                                        disabled={role === Role.Voter && !target.isVerified}
                                        onPointerUp={() => {
                                            // re-selecting contributor tier when already contributor
                                            if (
                                                role === Role.Contributor &&
                                                (target.role === Role.Contributor || target.role === Role.SeniorContributor)
                                            ) {
                                                setTierDialogOpen(true);
                                            }
                                        }}
                                        onKeyDown={(e) => {
                                            if (
                                                (e.key === "Enter" || e.key === " ") &&
                                                role === Role.Contributor &&
                                                (target.role === Role.Contributor || target.role === Role.SeniorContributor)
                                            ) {
                                                setTierDialogOpen(true);
                                            }
                                        }}
                                    >
                                        {roleLabels[role]}
                                        {role === Role.Voter && !target.isVerified ? " (requires email verification)" : ""}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        <ContributorTierDialog
                            open={tierDialogOpen}
                            onOpenChange={setTierDialogOpen}
                            target={target}
                            busy={setPrimaryRole.isPending}
                            onSave={(tier) => {
                                if (tier === target.role) {
                                    setTierDialogOpen(false);
                                    return;
                                }
                                setPrimaryRole.mutate(tier, {
                                    onSuccess: () => {
                                        setTierDialogOpen(false);
                                    }
                                });
                            }}
                        />
                    </>
                ) : (
                    roleLabels[target.role]
                )}
            </TableCell>
            <TableCell>
                {manageableSecondary ? (
                    <>
                        <Select value={currentSpecialty} disabled={busy} onValueChange={onSecondaryRoleChange}>
                            <SelectTrigger size="sm" className="w-48" aria-label={`Secondary role for ${target.username}`}>
                                <SelectValue />
                            </SelectTrigger>
                            <SpecialtySelectContent
                                actor={actor}
                                holders={specialtyHolders}
                                currentSpecialty={activeSpecialty}
                                targetId={target.id}
                                targetRole={target.role}
                            />
                        </Select>
                        {pendingTransfer !== null && (
                            <Dialog open={true} onOpenChange={(open) => !open && setPendingTransfer(null)}>
                                <DialogContent>
                                    <DialogHeader>
                                        <DialogTitle>Transfer {specialtyLabel(pendingTransfer.specialty)}?</DialogTitle>
                                        <DialogDescription>
                                            This role is currently assigned to @{pendingTransfer.holder.username}. Transferring will remove
                                            it from them and assign it to @{target.username}.
                                        </DialogDescription>
                                    </DialogHeader>
                                    <DialogFooter>
                                        <Button
                                            variant="ghost"
                                            onClick={() => setPendingTransfer(null)}
                                            disabled={setSecondaryRole.isPending}
                                        >
                                            Cancel
                                        </Button>
                                        <Button
                                            disabled={setSecondaryRole.isPending}
                                            onClick={() => {
                                                setSecondaryRole.mutate({
                                                    specialties: [pendingTransfer.specialty],
                                                    transfer: true
                                                });
                                            }}
                                        >
                                            Transfer Role
                                        </Button>
                                    </DialogFooter>
                                </DialogContent>
                            </Dialog>
                        )}
                        {pendingContributorSpecialty !== null && (
                            <Dialog open={true} onOpenChange={(open) => !open && setPendingContributorSpecialty(null)}>
                                <DialogContent className="sm:max-w-md">
                                    <DialogHeader>
                                        <DialogTitle>Assign Contributor Tier: @{target.username}</DialogTitle>
                                        <DialogDescription>
                                            To assign {specialtyLabel(pendingContributorSpecialty)}, select their contributor tier.
                                        </DialogDescription>
                                    </DialogHeader>
                                    <RadioGroup
                                        value={pendingContributorTier}
                                        onValueChange={(val) => setPendingContributorTier(val as Role)}
                                        className="gap-3 py-2"
                                    >
                                        <label
                                            htmlFor={`tier-prompt-base-${target.id}`}
                                            className={cn(
                                                "flex items-start gap-3 rounded-lg border p-3 cursor-pointer transition-colors",
                                                pendingContributorTier === Role.Contributor
                                                    ? "border-primary bg-accent/30"
                                                    : "border-border hover:bg-muted/50"
                                            )}
                                        >
                                            <RadioGroupItem
                                                value={Role.Contributor}
                                                id={`tier-prompt-base-${target.id}`}
                                                className="mt-0.5"
                                            />
                                            <div className="space-y-1 text-sm">
                                                <div className="font-medium text-foreground">Base Contributor</div>
                                                <p className="text-muted-foreground text-xs leading-relaxed">
                                                    Standard contributor access to grab-box tasks.
                                                </p>
                                            </div>
                                        </label>
                                        <label
                                            htmlFor={`tier-prompt-senior-${target.id}`}
                                            className={cn(
                                                "flex items-start gap-3 rounded-lg border p-3 cursor-pointer transition-colors",
                                                pendingContributorTier === Role.SeniorContributor
                                                    ? "border-primary bg-accent/30"
                                                    : "border-border hover:bg-muted/50"
                                            )}
                                        >
                                            <RadioGroupItem
                                                value={Role.SeniorContributor}
                                                id={`tier-prompt-senior-${target.id}`}
                                                className="mt-0.5"
                                            />
                                            <div className="space-y-1 text-sm">
                                                <div className="font-medium text-foreground">Senior Contributor</div>
                                                <p className="text-muted-foreground text-xs leading-relaxed">
                                                    Priority access to hard/senior-locked tasks during priority windows.
                                                </p>
                                            </div>
                                        </label>
                                    </RadioGroup>
                                    <DialogFooter>
                                        <Button variant="ghost" onClick={() => setPendingContributorSpecialty(null)} disabled={busy}>
                                            Cancel
                                        </Button>
                                        <Button
                                            disabled={busy}
                                            onClick={() => {
                                                const spec = pendingContributorSpecialty;
                                                const tier = pendingContributorTier;
                                                platformApi.setRole(target.id, tier, [spec]).then(
                                                    (updated) => {
                                                        refresh();
                                                        setPendingContributorSpecialty(null);
                                                        toast.success(
                                                            `Promoted @${updated.username} to ${roleLabels[tier]} as ${specialtyLabel(spec)}.`
                                                        );
                                                    },
                                                    (err) => {
                                                        toast.error(err instanceof Error ? err.message : "Failed to assign role.");
                                                    }
                                                );
                                            }}
                                        >
                                            {busy ? "Saving..." : "Save Role"}
                                        </Button>
                                    </DialogFooter>
                                </DialogContent>
                            </Dialog>
                        )}
                    </>
                ) : (
                    <span className="text-muted-foreground text-xs">
                        {activeSpecialty !== null ? specialtyLabel(activeSpecialty) : "None"}
                    </span>
                )}
            </TableCell>
            <TableCell>
                {target.isBlacklisted ? (
                    <span className="space-y-0.5">
                        <ToneBadge tone={Tone.Negative}>Blacklisted</ToneBadge>
                        {target.blacklistReason !== null && (
                            <MarkdownText className="text-muted-foreground text-xs">{target.blacklistReason}</MarkdownText>
                        )}
                    </span>
                ) : (
                    <ToneBadge tone={Tone.Neutral}>Active</ToneBadge>
                )}
            </TableCell>
            <TableCell className="text-muted-foreground text-xs whitespace-nowrap">{formatDate(target.createdAt)}</TableCell>
            <TableCell className="whitespace-nowrap">
                {manageable && (
                    <div className="flex items-center justify-end gap-1.5">
                        {canManageUserWorkspace(actor, target) && (
                            <WorkspaceUserPolicyDialog actor={actor} target={target} existing={workspacePolicy} />
                        )}
                        {target.role === Role.Contributor && (
                            <ConfirmButton
                                title={`Promote ${target.username}?`}
                                description="Senior contributors get first pick of hard tasks."
                                confirmLabel="Promote"
                                size="xs"
                                disabled={busy}
                                onConfirm={() => {
                                    promote.mutate();
                                }}
                            >
                                Promote
                            </ConfirmButton>
                        )}
                        {target.isBlacklisted ? (
                            <Button
                                size="xs"
                                variant="outline"
                                disabled={busy}
                                onClick={() => {
                                    lift.mutate();
                                }}
                            >
                                Lift blacklist
                            </Button>
                        ) : (
                            <BlacklistDialog target={target} onDone={refresh} />
                        )}
                    </div>
                )}
            </TableCell>
        </TableRow>
    );
}

function PeopleTable({ actor }: { readonly actor: UserDto }): ReactNode {
    const [role, setRole] = useState<Role | typeof anyRole>(anyRole);
    const [specialty, setSpecialty] = useState<Specialty | "none" | typeof anySpecialty>(anySpecialty);
    const [discordIdInput, setDiscordIdInput] = useState("");
    const [debouncedDiscordId, setDebouncedDiscordId] = useState("");
    const [page, setPage] = useState(1);

    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedDiscordId(discordIdInput.trim());
            setPage(1);
        }, 250);
        return () => clearTimeout(timer);
    }, [discordIdInput]);

    const query = {
        page,
        perPage: 20,
        role: role === anyRole ? undefined : role,
        specialty: specialty === anySpecialty ? undefined : specialty,
        discordId: debouncedDiscordId.length === 0 ? undefined : debouncedDiscordId
    };
    const users = useQuery({
        queryKey: queryKeys.users(query),
        queryFn: () => platformApi.users(query),
        placeholderData: keepPreviousData
    });
    const specialtyHoldersQuery = useQuery({
        queryKey: queryKeys.specialtyHolders,
        queryFn: () => platformApi.specialtyHolders()
    });
    const specialtyHolders = specialtyHoldersQuery.data ?? ({} as Record<Specialty, SpecialtyHolderDto | null>);
    const userPoliciesQuery = useQuery({
        queryKey: queryKeys.workspaceUserPolicies,
        queryFn: () => platformApi.workspaceUserPolicies()
    });
    const policyByUser = new Map((userPoliciesQuery.data ?? []).map((item) => [item.userId, item]));

    return (
        <>
            <Toolbar
                trailing={
                    users.data === undefined ? undefined : (
                        <span className="text-muted-foreground text-xs">{users.data.meta.total} people</span>
                    )
                }
            >
                <div className="relative">
                    <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
                    <Input
                        placeholder="Search Discord ID..."
                        value={discordIdInput}
                        onChange={(e) => setDiscordIdInput(e.target.value)}
                        className="h-8 pl-8 text-xs w-44 sm:w-56"
                        aria-label="Search Discord ID"
                    />
                </div>
                <Select
                    value={role}
                    onValueChange={(value) => {
                        setRole(value as Role | typeof anyRole);
                        setPage(1);
                    }}
                >
                    <SelectTrigger size="sm" className="w-40" aria-label="Role">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value={anyRole}>Any primary role</SelectItem>
                        {rolesByRank.map((item) => (
                            <SelectItem key={item} value={item}>
                                {roleLabels[item]}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Select
                    value={specialty}
                    onValueChange={(value) => {
                        setSpecialty(value as Specialty | "none" | typeof anySpecialty);
                        setPage(1);
                    }}
                >
                    <SelectTrigger size="sm" className="w-48" aria-label="Secondary Role">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value={anySpecialty}>Any secondary role</SelectItem>
                        <SelectItem value="none">No secondary role</SelectItem>
                        <SelectGroup>
                            <SelectLabel>Admin Roles</SelectLabel>
                            {adminSpecialties.map((item) => (
                                <SelectItem key={item} value={item}>
                                    {specialtyLabel(item)}
                                </SelectItem>
                            ))}
                        </SelectGroup>
                        <SelectGroup>
                            <SelectLabel>Supervisor Roles</SelectLabel>
                            {supervisorSpecialties.map((item) => (
                                <SelectItem key={item} value={item}>
                                    {specialtyLabel(item)}
                                </SelectItem>
                            ))}
                        </SelectGroup>
                        <SelectGroup>
                            <SelectLabel>Team Roles</SelectLabel>
                            {teamSpecialties.map((item) => (
                                <SelectItem key={item} value={item}>
                                    {specialtyLabel(item)}
                                </SelectItem>
                            ))}
                        </SelectGroup>
                        <SelectGroup>
                            <SelectLabel>Craft Specialties</SelectLabel>
                            {selfSelectableSpecialties.map((item) => (
                                <SelectItem key={item} value={item}>
                                    {specialtyLabel(item)}
                                </SelectItem>
                            ))}
                        </SelectGroup>
                    </SelectContent>
                </Select>
            </Toolbar>
            {users.isPending ? (
                <LoadingRows rows={6} />
            ) : users.isError ? (
                <ErrorState error={users.error} onRetry={() => void users.refetch()} />
            ) : users.data.data.length === 0 ? (
                <EmptyState title="No people" />
            ) : (
                <>
                    <div className="bg-card overflow-x-auto rounded-md border">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Person</TableHead>
                                    <TableHead className="w-44">Primary Role</TableHead>
                                    <TableHead className="w-48">Secondary Role</TableHead>
                                    <TableHead className="w-32">Voting</TableHead>
                                    <TableHead className="w-32">Joined</TableHead>
                                    <TableHead className="w-px whitespace-nowrap" />
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {users.data.data.map((target) => (
                                    <UserRow
                                        key={target.id}
                                        actor={actor}
                                        target={target}
                                        specialtyHolders={specialtyHolders}
                                        workspacePolicy={policyByUser.get(target.id) ?? null}
                                    />
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                    <Pagination meta={users.data.meta} onPageChange={setPage} />
                </>
            )}
        </>
    );
}

interface AssignDiscordRoleDialogProps {
    readonly actor: UserDto;
    readonly trigger: ReactNode;
}

function AssignDiscordRoleDialog({ actor, trigger }: AssignDiscordRoleDialogProps): ReactNode {
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [discordId, setDiscordId] = useState("");
    const [discordUsername, setDiscordUsername] = useState("");
    const [role, setRole] = useState<Role>(Role.Contributor);
    const [secondaryRole, setSecondaryRole] = useState<string>("__none__");

    const specialtyHoldersQuery = useQuery({
        queryKey: queryKeys.specialtyHolders,
        queryFn: () => platformApi.specialtyHolders(),
        enabled: open
    });
    const specialtyHolders = specialtyHoldersQuery.data ?? ({} as Record<Specialty, SpecialtyHolderDto | null>);

    const roles = grantableRoles(actor);
    const validId = /^\d{17,20}$/u.test(discordId.trim());

    const assign = useMutation({
        mutationFn: () => {
            const trimmedUsername = discordUsername.trim();
            const isCommunityRole = role === Role.Voter || role === Role.Member;
            return platformApi.setRoleByDiscord(discordId.trim(), {
                role,
                specialties: isCommunityRole || secondaryRole === "__none__" ? [] : [secondaryRole as Specialty],
                discordUsername: trimmedUsername.length === 0 ? undefined : trimmedUsername
            });
        },
        onSuccess: (updated) => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.usersAll });
            void queryClient.invalidateQueries({ queryKey: queryKeys.specialtyHolders });
            toast.success(`Assigned ${roleLabels[updated.role]} to ${updated.username}.`);
            setOpen(false);
            setDiscordId("");
            setDiscordUsername("");
            setRole(Role.Contributor);
            setSecondaryRole("__none__");
        }
    });

    const onSubmit = (event: React.FormEvent): void => {
        event.preventDefault();
        if (validId && !assign.isPending) {
            assign.mutate();
        }
    };

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>{trigger}</DialogTrigger>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>Assign role by Discord</DialogTitle>
                    <DialogDescription>Pre-assign a role and specialties to a user before they log in.</DialogDescription>
                </DialogHeader>
                <form onSubmit={onSubmit} className="space-y-4">
                    <div className="space-y-1.5">
                        <Label htmlFor="discord-snowflake">Discord Snowflake ID</Label>
                        <Input
                            id="discord-snowflake"
                            placeholder="e.g. 965511204372086814"
                            value={discordId}
                            onChange={(e) => setDiscordId(e.target.value)}
                            maxLength={20}
                        />
                        {discordId.length > 0 && !validId && <p className="text-destructive text-xs">Must be a 17-20 digit Discord ID.</p>}
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor="discord-username">Username (optional hint)</Label>
                        <Input
                            id="discord-username"
                            placeholder="e.g. Lunasa"
                            value={discordUsername}
                            onChange={(e) => setDiscordUsername(e.target.value)}
                            maxLength={64}
                        />
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor="discord-role">Studio Role</Label>
                        <Select value={role} onValueChange={(val) => setRole(val as Role)}>
                            <SelectTrigger id="discord-role">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {roles.map((r) => (
                                    <SelectItem key={r} value={r} disabled={r === Role.Voter}>
                                        {roleLabels[r]}
                                        {r === Role.Voter ? " (requires email verification)" : ""}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor="discord-secondary-role">Secondary Role (Specialty)</Label>
                        <Select value={secondaryRole} onValueChange={setSecondaryRole}>
                            <SelectTrigger id="discord-secondary-role">
                                <SelectValue />
                            </SelectTrigger>
                            <SpecialtySelectContent actor={actor} holders={specialtyHolders} currentSpecialty={null} targetRole={role} />
                        </Select>
                    </div>
                    <DialogFooter>
                        <Button type="submit" disabled={!validId || assign.isPending}>
                            {assign.isPending ? "Assigning..." : "Assign role"}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

function PeopleContent(): ReactNode {
    const { user } = useSession();
    return user === null ? null : <PeopleTable actor={user} />;
}

export function PeoplePage(): ReactNode {
    const { user } = useSession();
    return (
        <RequireRole role={Role.Supervisor}>
            <PageHeader
                title="People"
                actions={
                    user !== null && hasAtLeast(user, Role.Supervisor) ? (
                        <AssignDiscordRoleDialog
                            actor={user}
                            trigger={
                                <Button size="sm">
                                    <UserPlus className="size-4" />
                                    Assign by Discord
                                </Button>
                            }
                        />
                    ) : undefined
                }
            />
            <PeopleContent />
        </RequireRole>
    );
}
