"use client";

import {
    departmentDefinitions,
    type EffectivePermissionsDto,
    type ModeratedUserDto,
    type PermissionCapabilitiesDto,
    type UpsertPermissionOverrideDto
} from "@platform/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { describeError } from "@/Api/ApiClient";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { EmptyState, ErrorState, LoadingRows } from "@/Components/Common/States";
import { Tone, ToneBadge } from "@/Components/Common/StatusBadge";
import { Button } from "@/Components/Ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/Components/Ui/dialog";
import { Input } from "@/Components/Ui/input";
import { GroupLabel, Label } from "@/Components/Ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/Components/Ui/select";
import { cn } from "@/Lib/Utils";

type TriState = boolean | null;
type DeptState = "inherit" | "grant" | "deny";
type CapabilityKey = keyof PermissionCapabilitiesDto;

const capabilityItems: readonly { readonly key: CapabilityKey; readonly label: string }[] = [
    { key: "allDepartments", label: "Access all departments" },
    { key: "browseDepartment", label: "Browse department tasks" },
    { key: "softLockExempt", label: "Bypass senior priority lock" },
    { key: "canDownload", label: "Download files & references" },
    { key: "canUpload", label: "Upload work & deliverables" },
    { key: "canManageDependencies", label: "Manage asset dependencies" },
    { key: "canCreateAssets", label: "Create entities & tasks" },
    { key: "canManageTags", label: "Manage tags" },
    { key: "canAssignAssets", label: "Assign tasks to others" },
    { key: "canSetReviewStatus", label: "Approve or request revisions" },
    { key: "canDelete", label: "Delete entities & tasks" }
];

interface OverrideDraft {
    readonly capabilities: Record<CapabilityKey, TriState>;
    readonly grantDepartments: readonly string[];
    readonly denyDepartments: readonly string[];
    readonly grantCollectionIds: string;
    readonly denyCollectionIds: string;
    readonly grantAssetIds: string;
    readonly denyAssetIds: string;
    readonly notes: string;
}

function emptyDraft(): OverrideDraft {
    return {
        capabilities: {
            allDepartments: null,
            browseDepartment: null,
            softLockExempt: null,
            canDownload: null,
            canUpload: null,
            canManageDependencies: null,
            canCreateAssets: null,
            canManageTags: null,
            canAssignAssets: null,
            canSetReviewStatus: null,
            canDelete: null
        },
        grantDepartments: [],
        denyDepartments: [],
        grantCollectionIds: "",
        denyCollectionIds: "",
        grantAssetIds: "",
        denyAssetIds: "",
        notes: ""
    };
}

function draftFromEffective(effective: EffectivePermissionsDto): OverrideDraft {
    const override = effective.override;
    if (override === null) {
        return emptyDraft();
    }
    return {
        capabilities: {
            allDepartments: override.allDepartments,
            browseDepartment: override.browseDepartment,
            softLockExempt: override.softLockExempt,
            canDownload: override.canDownload,
            canUpload: override.canUpload,
            canManageDependencies: override.canManageDependencies,
            canCreateAssets: override.canCreateAssets,
            canManageTags: override.canManageTags,
            canAssignAssets: override.canAssignAssets,
            canSetReviewStatus: override.canSetReviewStatus,
            canDelete: override.canDelete
        },
        grantDepartments: [...override.grantDepartments],
        denyDepartments: [...override.denyDepartments],
        grantCollectionIds: override.grantCollectionIds.join(", "),
        denyCollectionIds: override.denyCollectionIds.join(", "),
        grantAssetIds: override.grantAssetIds.join(", "),
        denyAssetIds: override.denyAssetIds.join(", "),
        notes: override.notes ?? ""
    };
}

function parseIdList(raw: string): string[] {
    return raw
        .split(/[\s,]+/u)
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
}

function deptStateOf(draft: OverrideDraft, slug: string): DeptState {
    if (draft.denyDepartments.includes(slug)) {
        return "deny";
    }
    if (draft.grantDepartments.includes(slug)) {
        return "grant";
    }
    return "inherit";
}

function TriStateToggle<T extends string>({
    label,
    value,
    options,
    disabled,
    onChange
}: {
    readonly label: string;
    readonly value: T;
    readonly options: readonly { readonly value: T; readonly label: string; readonly tone?: "allow" | "deny" }[];
    readonly disabled?: boolean;
    readonly onChange: (next: T) => void;
}): ReactNode {
    return (
        <div role="group" aria-label={label} className="inline-flex rounded-md border bg-muted/40 p-0.5">
            {options.map((option) => {
                const active = value === option.value;
                return (
                    <button
                        key={option.value}
                        type="button"
                        disabled={disabled}
                        aria-pressed={active}
                        onClick={() => onChange(option.value)}
                        className={cn(
                            "min-h-6 rounded px-2 py-0.5 text-xs transition-colors",
                            active
                                ? option.tone === "allow"
                                    ? "bg-emerald-700 text-white"
                                    : option.tone === "deny"
                                      ? "bg-destructive text-white"
                                      : "bg-background text-foreground shadow-xs"
                                : "text-muted-foreground hover:text-foreground"
                        )}
                    >
                        {option.label}
                    </button>
                );
            })}
        </div>
    );
}

export function PermissionsDialog({ target, onDone }: { readonly target: ModeratedUserDto; readonly onDone?: () => void }): ReactNode {
    const formId = useId();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [projectId, setProjectId] = useState<string>("");
    const [draft, setDraft] = useState<OverrideDraft>(() => emptyDraft());

    const projects = useQuery({
        queryKey: queryKeys.projects,
        queryFn: () => platformApi.projects(),
        enabled: open,
        staleTime: 60_000
    });

    const activeProjectId = projectId || projects.data?.[0]?.id || "";

    const effective = useQuery({
        queryKey: queryKeys.effectivePermissions(activeProjectId, target.id),
        queryFn: () => platformApi.effectivePermissions(activeProjectId, target.id),
        enabled: open && activeProjectId.length > 0
    });

    useEffect(() => {
        if (effective.data !== undefined) {
            setDraft(draftFromEffective(effective.data));
        }
    }, [effective.data]);

    const save = useMutation({
        mutationFn: async () => {
            if (!activeProjectId) {
                throw new Error("Select a project first.");
            }
            const trimmedNotes = draft.notes.trim();
            const body: UpsertPermissionOverrideDto = {
                ...draft.capabilities,
                grantDepartments: [...draft.grantDepartments],
                denyDepartments: [...draft.denyDepartments],
                grantCollectionIds: parseIdList(draft.grantCollectionIds),
                denyCollectionIds: parseIdList(draft.denyCollectionIds),
                grantAssetIds: parseIdList(draft.grantAssetIds),
                denyAssetIds: parseIdList(draft.denyAssetIds),
                notes: trimmedNotes.length > 0 ? trimmedNotes : null
            };
            return platformApi.upsertPermissionOverride(activeProjectId, target.id, body);
        },
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.permissionsAll(activeProjectId) });
            toast.success(`Saved permission overrides for @${target.username}.`);
            onDone?.();
            setOpen(false);
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });

    const reset = useMutation({
        mutationFn: async () => {
            if (!activeProjectId) {
                return;
            }
            await platformApi.deletePermissionOverride(activeProjectId, target.id);
        },
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.permissionsAll(activeProjectId) });
            toast.success(`Reset permission overrides for @${target.username}.`);
            onDone?.();
            setOpen(false);
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });

    const busy = save.isPending || reset.isPending;

    const setCapability = (key: CapabilityKey, mode: "inherit" | "allow" | "deny"): void => {
        const next: TriState = mode === "inherit" ? null : mode === "allow";
        setDraft((cur) => ({
            ...cur,
            capabilities: { ...cur.capabilities, [key]: next }
        }));
    };

    const setDepartmentState = (slug: string, state: DeptState): void => {
        setDraft((cur) => {
            const grantDepartments = cur.grantDepartments.filter((d) => d !== slug);
            const denyDepartments = cur.denyDepartments.filter((d) => d !== slug);
            if (state === "grant") {
                grantDepartments.push(slug);
            } else if (state === "deny") {
                denyDepartments.push(slug);
            }
            return { ...cur, grantDepartments, denyDepartments };
        });
    };

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                <Button size="xs" variant="outline">
                    Permissions
                </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle className="pr-8">Permissions: @{target.username}</DialogTitle>
                    <DialogDescription>
                        Tri-state per-project overrides layer on top of role, department inheritance, and active claims (Deny beats Allow).
                    </DialogDescription>
                </DialogHeader>

                {projects.isPending ? (
                    <LoadingRows rows={3} />
                ) : projects.isError ? (
                    <ErrorState error={projects.error} onRetry={() => void projects.refetch()} />
                ) : projects.data.length === 0 ? (
                    <EmptyState title="No projects yet">Create a project before configuring project overrides.</EmptyState>
                ) : (
                    <div className="space-y-5">
                        <div className="flex flex-wrap items-end justify-between gap-3">
                            <div className="space-y-1.5">
                                <Label htmlFor={`${formId}-project`}>Project</Label>
                                <Select value={activeProjectId} onValueChange={setProjectId} disabled={busy}>
                                    <SelectTrigger id={`${formId}-project`} size="sm" className="w-60">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {projects.data.map((project) => (
                                            <SelectItem key={project.id} value={project.id}>
                                                {project.name}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>

                            {effective.data !== undefined && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <ToneBadge tone={effective.data.canAct ? Tone.Positive : Tone.Negative}>
                                        {effective.data.canAct ? "Can act" : effective.data.isBlacklisted ? "Blacklisted" : "CLA pending"}
                                    </ToneBadge>
                                    <span className="text-muted-foreground text-xs">
                                        Effective depts:{" "}
                                        {effective.data.effectiveDepartments.length > 0
                                            ? effective.data.effectiveDepartments.join(", ")
                                            : "none"}
                                    </span>
                                </div>
                            )}
                        </div>

                        {effective.isPending ? (
                            <LoadingRows rows={4} />
                        ) : effective.isError ? (
                            <ErrorState error={effective.error} onRetry={() => void effective.refetch()} />
                        ) : (
                            <>
                                <div className="space-y-2">
                                    <GroupLabel id={`${formId}-capabilities`}>Capabilities</GroupLabel>
                                    <div role="group" aria-labelledby={`${formId}-capabilities`} className="divide-y rounded-md border">
                                        {capabilityItems.map((item) => {
                                            const overrideVal = draft.capabilities[item.key];
                                            const mode = overrideVal === null ? "inherit" : overrideVal ? "allow" : "deny";
                                            const resolved = effective.data.capabilities[item.key];
                                            return (
                                                <div key={item.key} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                                                    <div className="min-w-0">
                                                        <span className="font-medium">{item.label}</span>
                                                        <span className="text-muted-foreground ml-2 text-xs">
                                                            ({resolved ? "allowed" : "denied"})
                                                        </span>
                                                    </div>
                                                    <TriStateToggle
                                                        label={item.label}
                                                        value={mode}
                                                        disabled={busy}
                                                        options={[
                                                            { value: "inherit", label: "Inherit" },
                                                            { value: "allow", label: "Allow", tone: "allow" },
                                                            { value: "deny", label: "Deny", tone: "deny" }
                                                        ]}
                                                        onChange={(next) => setCapability(item.key, next)}
                                                    />
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>

                                <div className="space-y-2">
                                    <GroupLabel id={`${formId}-departments`}>Departments</GroupLabel>
                                    <div role="group" aria-labelledby={`${formId}-departments`} className="divide-y rounded-md border">
                                        {departmentDefinitions.map((dept) => {
                                            const inherited = effective.data.inheritedDepartments.includes(dept.slug);
                                            const state = deptStateOf(draft, dept.slug);
                                            return (
                                                <div key={dept.slug} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                                                    <div className="min-w-0">
                                                        <span className="font-medium">{dept.name}</span>
                                                        {inherited && (
                                                            <span className="text-muted-foreground ml-2 text-xs">(inherited)</span>
                                                        )}
                                                    </div>
                                                    <TriStateToggle
                                                        label={dept.name}
                                                        value={state}
                                                        disabled={busy}
                                                        options={[
                                                            { value: "inherit", label: "Inherit" },
                                                            { value: "grant", label: "Grant", tone: "allow" },
                                                            { value: "deny", label: "Deny", tone: "deny" }
                                                        ]}
                                                        onChange={(next) => setDepartmentState(dept.slug, next)}
                                                    />
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>

                                <div className="grid gap-3 sm:grid-cols-2">
                                    <div className="space-y-1.5">
                                        <Label htmlFor={`${formId}-grant-col`}>Grant collection IDs</Label>
                                        <Input
                                            id={`${formId}-grant-col`}
                                            value={draft.grantCollectionIds}
                                            placeholder="comma-separated IDs"
                                            disabled={busy}
                                            onChange={(e) => setDraft((cur) => ({ ...cur, grantCollectionIds: e.target.value }))}
                                        />
                                    </div>
                                    <div className="space-y-1.5">
                                        <Label htmlFor={`${formId}-deny-col`}>Deny collection IDs</Label>
                                        <Input
                                            id={`${formId}-deny-col`}
                                            value={draft.denyCollectionIds}
                                            placeholder="comma-separated IDs"
                                            disabled={busy}
                                            onChange={(e) => setDraft((cur) => ({ ...cur, denyCollectionIds: e.target.value }))}
                                        />
                                    </div>
                                    <div className="space-y-1.5">
                                        <Label htmlFor={`${formId}-grant-asset`}>Grant asset / entity IDs</Label>
                                        <Input
                                            id={`${formId}-grant-asset`}
                                            value={draft.grantAssetIds}
                                            placeholder="comma-separated IDs"
                                            disabled={busy}
                                            onChange={(e) => setDraft((cur) => ({ ...cur, grantAssetIds: e.target.value }))}
                                        />
                                    </div>
                                    <div className="space-y-1.5">
                                        <Label htmlFor={`${formId}-deny-asset`}>Deny asset / entity IDs</Label>
                                        <Input
                                            id={`${formId}-deny-asset`}
                                            value={draft.denyAssetIds}
                                            placeholder="comma-separated IDs"
                                            disabled={busy}
                                            onChange={(e) => setDraft((cur) => ({ ...cur, denyAssetIds: e.target.value }))}
                                        />
                                    </div>
                                </div>

                                <div className="space-y-1.5">
                                    <Label htmlFor={`${formId}-notes`}>Admin notes</Label>
                                    <Input
                                        id={`${formId}-notes`}
                                        value={draft.notes}
                                        maxLength={500}
                                        placeholder="Optional rationale for this override"
                                        disabled={busy}
                                        onChange={(e) => setDraft((cur) => ({ ...cur, notes: e.target.value }))}
                                    />
                                </div>
                            </>
                        )}
                    </div>
                )}

                <DialogFooter className="gap-2 sm:justify-between">
                    <div>
                        {effective.data?.override !== null && effective.data !== undefined && (
                            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => reset.mutate()}>
                                {reset.isPending ? "Resetting..." : "Reset overrides"}
                            </Button>
                        )}
                    </div>
                    <div className="flex items-center gap-2">
                        <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
                            Cancel
                        </Button>
                        <Button
                            type="button"
                            disabled={busy || !activeProjectId || effective.data === undefined}
                            onClick={() => save.mutate()}
                        >
                            {save.isPending ? "Saving..." : "Save overrides"}
                        </Button>
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
