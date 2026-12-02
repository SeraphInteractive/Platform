"use client";

import {
    departmentDefinitions,
    DepartmentSlug,
    type ModeratedUserDto,
    Role,
    type UserDto,
    type WorkspaceAccessOverride,
    type WorkspaceDepartmentPolicyDto,
    type WorkspacePolicyOverviewDto,
    type WorkspaceUserPolicyDto
} from "@platform/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, SlidersHorizontal } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { describeError } from "@/Api/ApiClient";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { ErrorState, LoadingRows } from "@/Components/Common/States";
import { Button } from "@/Components/Ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/Components/Ui/card";
import { Checkbox } from "@/Components/Ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/Components/Ui/dialog";
import { Input } from "@/Components/Ui/input";
import { Label } from "@/Components/Ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/Components/Ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/Components/Ui/table";
import { useSession } from "@/Hooks/UseSession";
import { hasAtLeast, outranks } from "@/Lib/Roles";

const oneMegabyte = 1024 * 1024;

function toMegabytes(bytes: number): number {
    return Math.max(1, Math.round(bytes / oneMegabyte));
}

function parseOptionalMegabytes(raw: string): number | null | "invalid" {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
        return null;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
        return "invalid";
    }
    return parsed * oneMegabyte;
}

function supervisedDepartmentSlugsOf(actor: UserDto): Set<DepartmentSlug> {
    if (hasAtLeast(actor, Role.Admin)) {
        return new Set(Object.values(DepartmentSlug));
    }
    const owned = new Set<DepartmentSlug>();
    if (!hasAtLeast(actor, Role.Supervisor)) {
        return owned;
    }
    for (const def of departmentDefinitions) {
        if (def.supervisorSpecialties.some((spec) => actor.specialties.includes(spec))) {
            owned.add(def.slug);
        }
    }
    return owned;
}

export function canManageUserWorkspace(actor: UserDto, target: ModeratedUserDto): boolean {
    if (actor.id === target.id || !hasAtLeast(actor, Role.Supervisor) || !outranks(actor.role, target.role)) {
        return false;
    }
    if (hasAtLeast(actor, Role.Admin)) {
        return true;
    }
    const supervised = supervisedDepartmentSlugsOf(actor);
    if (target.specialties.length === 0) {
        return supervised.size > 0;
    }
    const allowedSpecs = new Set(
        departmentDefinitions.filter((def) => supervised.has(def.slug)).flatMap((def) => def.contributorSpecialties)
    );
    return target.specialties.some((spec) => allowedSpecs.has(spec));
}

function StudioDefaultsCard({
    overview,
    isAdmin
}: {
    readonly overview: WorkspacePolicyOverviewDto;
    readonly isAdmin: boolean;
}): ReactNode {
    const queryClient = useQueryClient();
    const [directMb, setDirectMb] = useState(String(toMegabytes(overview.studio.directUploadLimitBytes)));
    const [hardMb, setHardMb] = useState(String(toMegabytes(overview.studio.hardMaxFileBytes)));
    const [blenderVersion, setBlenderVersion] = useState(overview.studio.requiredBlenderVersion ?? "");
    const [enforceLinks, setEnforceLinks] = useState(overview.studio.enforceLinkChecks);

    const save = useMutation({
        mutationFn: () => {
            const directBytes = parseOptionalMegabytes(directMb);
            const hardBytes = parseOptionalMegabytes(hardMb);
            if (directBytes === null || directBytes === "invalid") {
                throw new Error("24h direct sync threshold must be a whole number of MB (>= 1).");
            }
            if (hardBytes === null || hardBytes === "invalid") {
                throw new Error("Hard max file limit must be a whole number of MB (>= 1).");
            }
            const trimmedVersion = blenderVersion.trim();
            return platformApi.updateWorkspaceStudioPolicy({
                directUploadLimitBytes: directBytes,
                hardMaxFileBytes: hardBytes,
                requiredBlenderVersion: trimmedVersion.length === 0 ? null : trimmedVersion,
                enforceLinkChecks: enforceLinks
            });
        },
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.workspacePolicy });
            void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceAll });
            toast.success("Updated studio workspace defaults.");
        },
        onError: (err) => {
            toast.error(err instanceof Error ? describeError(err) : "Could not save studio policy.");
        }
    });

    const serverCapMb = toMegabytes(overview.serverHardMaxBytes);

    return (
        <Card>
            <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <CardTitle className="text-base">Studio Workspace Defaults</CardTitle>
                        <CardDescription>
                            Baseline 24h sync threshold, single-file hard limit, Blender version pin, and link checks. Server ceiling:{" "}
                            {serverCapMb} MB.
                        </CardDescription>
                    </div>
                    {overview.pendingUploadRequestCount > 0 && (
                        <Button asChild size="sm" variant="outline">
                            <Link href={"/studio/reviews?tab=uploads" as Route}>
                                Pending approvals ({overview.pendingUploadRequestCount})
                            </Link>
                        </Button>
                    )}
                </div>
            </CardHeader>
            <CardContent className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-3">
                    <div className="space-y-1.5">
                        <Label htmlFor="ws-studio-direct-mb">24h Soft Quota (MB)</Label>
                        <Input
                            id="ws-studio-direct-mb"
                            type="number"
                            min={1}
                            max={serverCapMb}
                            disabled={!isAdmin || save.isPending}
                            value={directMb}
                            onChange={(e) => setDirectMb(e.target.value)}
                        />
                        <p className="text-muted-foreground text-xs">Rolling 24h sync bytes before Supervisor approval.</p>
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor="ws-studio-hard-mb">Hard Max File Size (MB)</Label>
                        <Input
                            id="ws-studio-hard-mb"
                            type="number"
                            min={1}
                            max={serverCapMb}
                            disabled={!isAdmin || save.isPending}
                            value={hardMb}
                            onChange={(e) => setHardMb(e.target.value)}
                        />
                        <p className="text-muted-foreground text-xs">Applies to workspace sync and Grab-box deliverables.</p>
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor="ws-studio-blender-ver">Blender Version Pin (optional)</Label>
                        <Input
                            id="ws-studio-blender-ver"
                            placeholder="e.g. 5.2 or 5.3"
                            disabled={!isAdmin || save.isPending}
                            value={blenderVersion}
                            onChange={(e) => setBlenderVersion(e.target.value)}
                            maxLength={16}
                        />
                        <p className="text-muted-foreground text-xs">Warns contributors using a different Blender release.</p>
                    </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-3">
                    <label className="flex items-center gap-2 text-sm">
                        <Checkbox
                            checked={enforceLinks}
                            disabled={!isAdmin || save.isPending}
                            onCheckedChange={(checked) => setEnforceLinks(checked === true)}
                        />
                        <span>Strict external-asset checks (block Blender pushes and submits until outside/missing links are fixed)</span>
                    </label>
                    {isAdmin ? (
                        <Button size="sm" disabled={save.isPending} onClick={() => save.mutate()}>
                            {save.isPending ? "Saving..." : "Save defaults"}
                        </Button>
                    ) : (
                        <span className="text-muted-foreground text-xs">Only Admins can edit studio-wide defaults.</span>
                    )}
                </div>
            </CardContent>
        </Card>
    );
}

function DepartmentPolicyRow({
    row,
    overview,
    editable
}: {
    readonly row: WorkspaceDepartmentPolicyDto;
    readonly overview: WorkspacePolicyOverviewDto;
    readonly editable: boolean;
}): ReactNode {
    const queryClient = useQueryClient();
    const [directMb, setDirectMb] = useState(row.directUploadLimitBytes === null ? "" : String(toMegabytes(row.directUploadLimitBytes)));
    const [hardMb, setHardMb] = useState(row.hardMaxFileBytes === null ? "" : String(toMegabytes(row.hardMaxFileBytes)));
    const [peerRead, setPeerRead] = useState(row.contributorsCanReadPeerWip);

    const save = useMutation({
        mutationFn: () => {
            const directBytes = parseOptionalMegabytes(directMb);
            const hardBytes = parseOptionalMegabytes(hardMb);
            if (directBytes === "invalid") {
                throw new Error(`${row.name}: soft quota must be blank or whole MB (>= 1).`);
            }
            if (hardBytes === "invalid") {
                throw new Error(`${row.name}: hard limit must be blank or whole MB (>= 1).`);
            }
            return platformApi.updateWorkspaceDepartmentPolicy(row.departmentId, {
                directUploadLimitBytes: directBytes,
                hardMaxFileBytes: hardBytes,
                contributorsCanReadPeerWip: peerRead
            });
        },
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.workspacePolicy });
            void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceAll });
            toast.success(`Saved ${row.name} workspace limits.`);
        },
        onError: (err) => {
            toast.error(err instanceof Error ? describeError(err) : "Failed to save department limits.");
        }
    });

    const studioDirectMb = toMegabytes(overview.studio.directUploadLimitBytes);
    const studioHardMb = toMegabytes(overview.studio.hardMaxFileBytes);

    return (
        <TableRow>
            <TableCell>
                <div className="font-medium">{row.name}</div>
                <div className="text-muted-foreground font-mono text-xs">{row.slug}</div>
            </TableCell>
            <TableCell>
                <Input
                    type="number"
                    min={1}
                    placeholder={`Inherit (${studioDirectMb} MB)`}
                    disabled={!editable || save.isPending}
                    value={directMb}
                    onChange={(e) => setDirectMb(e.target.value)}
                    className="h-8 w-40 text-xs"
                    aria-label={`${row.name} 24h soft quota in MB`}
                />
            </TableCell>
            <TableCell>
                <Input
                    type="number"
                    min={1}
                    placeholder={`Inherit (${studioHardMb} MB)`}
                    disabled={!editable || save.isPending}
                    value={hardMb}
                    onChange={(e) => setHardMb(e.target.value)}
                    className="h-8 w-40 text-xs"
                    aria-label={`${row.name} hard file limit in MB`}
                />
            </TableCell>
            <TableCell>
                <label className="flex items-center gap-2 text-xs">
                    <Checkbox
                        checked={peerRead}
                        disabled={!editable || save.isPending}
                        onCheckedChange={(checked) => setPeerRead(checked === true)}
                    />
                    <span>Contributors can read peer WIP</span>
                </label>
            </TableCell>
            <TableCell className="text-right">
                {editable ? (
                    <Button size="xs" variant="outline" disabled={save.isPending} onClick={() => save.mutate()}>
                        {save.isPending ? "Saving..." : "Save"}
                    </Button>
                ) : (
                    <span className="text-muted-foreground text-xs">Read-only</span>
                )}
            </TableCell>
        </TableRow>
    );
}

export function WorkspacePolicyPanel(): ReactNode {
    const { user } = useSession();
    const policy = useQuery({
        queryKey: queryKeys.workspacePolicy,
        queryFn: () => platformApi.workspacePolicy()
    });

    if (policy.isPending) {
        return <LoadingRows rows={4} />;
    }
    if (policy.isError) {
        return <ErrorState error={policy.error} onRetry={() => void policy.refetch()} />;
    }

    const overview = policy.data;
    const isAdmin = hasAtLeast(user, Role.Admin);
    const supervised = user !== null ? supervisedDepartmentSlugsOf(user) : new Set<DepartmentSlug>();

    return (
        <div className="space-y-6">
            <StudioDefaultsCard key={overview.studio.updatedAt} overview={overview} isAdmin={isAdmin} />
            <div className="bg-card overflow-x-auto rounded-md border">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>Department</TableHead>
                            <TableHead>24h Soft Quota (MB)</TableHead>
                            <TableHead>Hard Max File (MB)</TableHead>
                            <TableHead>Read Visibility</TableHead>
                            <TableHead className="w-28" />
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {overview.departments.map((row) => (
                            <DepartmentPolicyRow
                                key={`${row.departmentId}:${row.updatedAt}`}
                                row={row}
                                overview={overview}
                                editable={isAdmin || supervised.has(row.slug)}
                            />
                        ))}
                    </TableBody>
                </Table>
            </div>
        </div>
    );
}

function PermissionRow({
    id,
    label,
    description,
    value,
    disabled,
    onChange
}: {
    readonly id: string;
    readonly label: string;
    readonly description: string;
    readonly value: WorkspaceAccessOverride;
    readonly disabled: boolean;
    readonly onChange: (value: WorkspaceAccessOverride) => void;
}): ReactNode {
    return (
        <div className="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="min-w-0">
                <Label htmlFor={id} className="text-xs font-medium">
                    {label}
                </Label>
                <p className="text-muted-foreground text-xs">{description}</p>
            </div>
            <Select value={value} disabled={disabled} onValueChange={(v) => onChange(v as WorkspaceAccessOverride)}>
                <SelectTrigger id={id} className="h-8 w-full shrink-0 text-xs sm:w-36">
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value="inherit">Inherit from role</SelectItem>
                    <SelectItem value="allow">Allow</SelectItem>
                    <SelectItem value="deny">Deny</SelectItem>
                </SelectContent>
            </Select>
        </div>
    );
}

export function WorkspaceUserPolicyDialog({
    actor,
    target,
    existing
}: {
    readonly actor: UserDto;
    readonly target: ModeratedUserDto;
    readonly existing: WorkspaceUserPolicyDto | null;
}): ReactNode {
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [isFrozen, setIsFrozen] = useState(existing?.isFrozen ?? false);
    const [writeAssets, setWriteAssets] = useState<WorkspaceAccessOverride>(existing?.writeAssetsAccess ?? "inherit");
    const [bypassApproval, setBypassApproval] = useState<WorkspaceAccessOverride>(existing?.bypassApprovalAccess ?? "inherit");
    const [readAllDepts, setReadAllDepts] = useState<WorkspaceAccessOverride>(existing?.readAllDeptsAccess ?? "inherit");
    const [directMb, setDirectMb] = useState(
        existing?.directUploadLimitBytes !== null && existing?.directUploadLimitBytes !== undefined
            ? String(toMegabytes(existing.directUploadLimitBytes))
            : ""
    );
    const [hardMb, setHardMb] = useState(
        existing?.hardMaxFileBytes !== null && existing?.hardMaxFileBytes !== undefined
            ? String(toMegabytes(existing.hardMaxFileBytes))
            : ""
    );

    const syncFromProps = (): void => {
        setIsFrozen(existing?.isFrozen ?? false);
        setWriteAssets(existing?.writeAssetsAccess ?? "inherit");
        setBypassApproval(existing?.bypassApprovalAccess ?? "inherit");
        setReadAllDepts(existing?.readAllDeptsAccess ?? "inherit");
        setDirectMb(
            existing?.directUploadLimitBytes !== null && existing?.directUploadLimitBytes !== undefined
                ? String(toMegabytes(existing.directUploadLimitBytes))
                : ""
        );
        setHardMb(
            existing?.hardMaxFileBytes !== null && existing?.hardMaxFileBytes !== undefined
                ? String(toMegabytes(existing.hardMaxFileBytes))
                : ""
        );
    };

    const isAdmin = hasAtLeast(actor, Role.Admin);

    const save = useMutation({
        mutationFn: (reset: boolean) => {
            if (reset) {
                return platformApi.updateWorkspaceUserPolicy(target.id, {
                    isFrozen: false,
                    bypassApprovalAccess: "inherit",
                    directUploadLimitBytes: null,
                    hardMaxFileBytes: null,
                    ...(isAdmin ? { writeAssetsAccess: "inherit", readAllDeptsAccess: "inherit" } : {})
                });
            }
            const directBytes = parseOptionalMegabytes(directMb);
            const hardBytes = parseOptionalMegabytes(hardMb);
            if (directBytes === "invalid") {
                throw new Error("Soft quota must be blank or whole MB (>= 1).");
            }
            if (hardBytes === "invalid") {
                throw new Error("Hard file limit must be blank or whole MB (>= 1).");
            }
            return platformApi.updateWorkspaceUserPolicy(target.id, {
                isFrozen,
                bypassApprovalAccess: bypassApproval,
                directUploadLimitBytes: directBytes,
                hardMaxFileBytes: hardBytes,
                ...(isAdmin ? { writeAssetsAccess: writeAssets, readAllDeptsAccess: readAllDepts } : {})
            });
        },
        onSuccess: (saved) => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceUserPolicies });
            void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceAll });
            toast.success(
                saved.isFrozen ? `Froze workspace sync for @${target.username}.` : `Updated workspace policy for @${target.username}.`
            );
            setOpen(false);
        },
        onError: (err) => {
            toast.error(err instanceof Error ? describeError(err) : "Could not save workspace override.");
        }
    });

    const isCustomized =
        existing !== null &&
        (existing.isFrozen ||
            existing.writeAssetsAccess !== "inherit" ||
            existing.bypassApprovalAccess !== "inherit" ||
            existing.readAllDeptsAccess !== "inherit" ||
            existing.directUploadLimitBytes !== null ||
            existing.hardMaxFileBytes !== null);

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (next) {
                    syncFromProps();
                }
                setOpen(next);
            }}
        >
            <DialogTrigger asChild>
                <Button
                    size="xs"
                    variant={existing?.isFrozen ? "destructive" : isCustomized ? "secondary" : "outline"}
                    className="shrink-0"
                >
                    {existing?.isFrozen ? <Lock className="size-3" /> : <SlidersHorizontal className="size-3" />}
                    {existing?.isFrozen ? "Frozen" : isCustomized ? "Custom" : "Workspace"}
                </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="pr-8">Workspace - @{target.username}</DialogTitle>
                    <DialogDescription>Leave quotas blank to inherit department and studio defaults.</DialogDescription>
                </DialogHeader>
                <div className="space-y-4">
                    <label className="hover:bg-muted/30 flex cursor-pointer items-start gap-3 rounded-lg border p-3.5 text-sm transition-colors">
                        <Checkbox
                            checked={isFrozen}
                            disabled={save.isPending}
                            onCheckedChange={(checked) => setIsFrozen(checked === true)}
                            className="mt-0.5"
                        />
                        <div className="space-y-0.5">
                            <div className="font-medium leading-none">Freeze workspace sync</div>
                            <div className="text-muted-foreground text-xs">
                                Blocks R2 pull/push, manifest reads, and add-on tokens. Grab-box claims remain active.
                            </div>
                        </div>
                    </label>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                            <Label htmlFor={`ws-user-direct-${target.id}`} className="text-xs">
                                24h Soft Quota (MB)
                            </Label>
                            <Input
                                id={`ws-user-direct-${target.id}`}
                                type="number"
                                min={1}
                                placeholder="Inherit"
                                disabled={save.isPending}
                                value={directMb}
                                onChange={(e) => setDirectMb(e.target.value)}
                            />
                        </div>
                        <div className="space-y-1.5">
                            <Label htmlFor={`ws-user-hard-${target.id}`} className="text-xs">
                                Hard File Max (MB)
                            </Label>
                            <Input
                                id={`ws-user-hard-${target.id}`}
                                type="number"
                                min={1}
                                placeholder="Inherit"
                                disabled={save.isPending}
                                value={hardMb}
                                onChange={(e) => setHardMb(e.target.value)}
                            />
                        </div>
                    </div>
                    <div className="divide-y rounded-lg border">
                        <PermissionRow
                            id={`ws-user-bypass-${target.id}`}
                            label="Bypass 24h approval"
                            description="Skip supervisor approval for large sync pushes"
                            value={bypassApproval}
                            disabled={save.isPending}
                            onChange={setBypassApproval}
                        />
                        <PermissionRow
                            id={`ws-user-assets-${target.id}`}
                            label="Write Assets/"
                            description={isAdmin ? "Modify shared characters, rigs, and textures" : "Modify shared Assets/ (Admin only)"}
                            value={writeAssets}
                            disabled={!isAdmin || save.isPending}
                            onChange={setWriteAssets}
                        />
                        <PermissionRow
                            id={`ws-user-readall-${target.id}`}
                            label="Read all departments"
                            description={isAdmin ? "View shots outside claimed tasks" : "View all department folders (Admin only)"}
                            value={readAllDepts}
                            disabled={!isAdmin || save.isPending}
                            onChange={setReadAllDepts}
                        />
                    </div>
                </div>
                <DialogFooter className="border-t pt-4 sm:justify-between">
                    {isCustomized ? (
                        <Button type="button" variant="ghost" size="sm" disabled={save.isPending} onClick={() => save.mutate(true)}>
                            Reset defaults
                        </Button>
                    ) : (
                        <span />
                    )}
                    <div className="flex gap-2">
                        <Button type="button" variant="ghost" size="sm" disabled={save.isPending} onClick={() => setOpen(false)}>
                            Cancel
                        </Button>
                        <Button type="button" size="sm" disabled={save.isPending} onClick={() => save.mutate(false)}>
                            {save.isPending ? "Saving..." : "Save"}
                        </Button>
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
