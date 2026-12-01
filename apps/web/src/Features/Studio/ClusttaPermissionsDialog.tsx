"use client";

import {
    departmentDefinitions,
    type DepartmentSlug,
    type ClusttaCapabilitiesDto,
    type ClusttaEffectivePermissionsDto,
    type ClusttaPermissionOverrideDto,
    type ModeratedUserDto
} from "@platform/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { describeError } from "@/Api/ApiClient";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { Button } from "@/Components/Ui/button";
import { Checkbox } from "@/Components/Ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/Components/Ui/dialog";
import { Label } from "@/Components/Ui/label";
import { Separator } from "@/Components/Ui/separator";

interface ClusttaPermissionsDialogProps {
    readonly target: ModeratedUserDto;
    readonly canEdit: boolean;
}

interface DraftState {
    enabled: boolean;
    allDepartments: boolean;
    departments: DepartmentSlug[];
    browseDepartment: boolean;
    softLockExempt: boolean;
    capabilities: ClusttaCapabilitiesDto;
}

const capabilityLabels: readonly { readonly key: keyof ClusttaCapabilitiesDto; readonly label: string; readonly detail: string }[] = [
    { key: "canDownload", label: "Download & pull", detail: "Pull chunks and open assigned/visible scenes" },
    { key: "canUpload", label: "Upload checkpoints", detail: "Push new .blend revisions and mark WIP / WFA" },
    { key: "canCreateAssets", label: "Create assets & folders", detail: "Add new props, shots, and subfolders" },
    { key: "canManageDependencies", label: "Manage linked dependencies", detail: "Attach rigs and environment sets to shots" },
    { key: "canSetReviewStatus", label: "Review status & assign", detail: "Set Done / Retake status and reassign tasks" },
    { key: "canManageTags", label: "Manage tags", detail: "Add or remove checkpoint tags (e.g. approved)" },
    { key: "canDelete", label: "Delete assets & checkpoints", detail: "Destructive deletes (disabled for contributors by default)" }
];

function stateFromEffective(eff: ClusttaEffectivePermissionsDto): DraftState {
    return {
        enabled: eff.enabled,
        allDepartments: eff.allDepartments,
        departments: [...eff.departments],
        browseDepartment: eff.browseDepartment,
        softLockExempt: eff.softLockExempt,
        capabilities: { ...eff.capabilities }
    };
}

function sameDepartments(left: readonly DepartmentSlug[], right: readonly DepartmentSlug[]): boolean {
    if (left.length !== right.length) {
        return false;
    }
    const rightSet = new Set(right);
    return left.every((item) => rightSet.has(item));
}

function buildOverridePayload(draft: DraftState, defaults: ClusttaEffectivePermissionsDto): ClusttaPermissionOverrideDto | null {
    const capDiff: Partial<Record<keyof ClusttaCapabilitiesDto, boolean>> = {};
    let hasCapOverride = false;
    for (const item of capabilityLabels) {
        if (draft.capabilities[item.key] !== defaults.capabilities[item.key]) {
            capDiff[item.key] = draft.capabilities[item.key];
            hasCapOverride = true;
        }
    }

    const allDeptDiff = draft.allDepartments !== defaults.allDepartments ? draft.allDepartments : null;
    const deptDiff = draft.allDepartments || sameDepartments(draft.departments, defaults.departments) ? null : [...draft.departments];
    const browseDiff = draft.browseDepartment !== defaults.browseDepartment ? draft.browseDepartment : null;
    const softLockDiff = draft.softLockExempt !== defaults.softLockExempt ? draft.softLockExempt : null;

    if (
        draft.enabled === defaults.enabled &&
        allDeptDiff === null &&
        deptDiff === null &&
        browseDiff === null &&
        softLockDiff === null &&
        !hasCapOverride
    ) {
        return null;
    }

    return {
        enabled: draft.enabled,
        allDepartments: allDeptDiff,
        departments: deptDiff,
        browseDepartment: browseDiff,
        softLockExempt: softLockDiff,
        capabilities: hasCapOverride ? capDiff : null
    };
}

export function ClusttaPermissionsDialog({ target, canEdit }: ClusttaPermissionsDialogProps): ReactNode {
    const idPrefix = useId();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState<DraftState | null>(null);

    const view = useQuery({
        queryKey: queryKeys.clusttaPermissions(target.id),
        queryFn: () => platformApi.getClusttaPermissions(target.id),
        enabled: open
    });

    useEffect(() => {
        if (view.data !== undefined) {
            setDraft(stateFromEffective(view.data.effective));
        }
    }, [view.data]);

    const save = useMutation({
        mutationFn: async () => {
            if (view.data === undefined || draft === null) {
                return view.data;
            }
            const overridePayload = buildOverridePayload(draft, view.data.defaults);
            if (overridePayload === null) {
                return platformApi.resetClusttaPermissions(target.id);
            }
            return platformApi.updateClusttaPermissions(target.id, overridePayload);
        },
        onSuccess: (updated) => {
            if (updated !== undefined) {
                queryClient.setQueryData(queryKeys.clusttaPermissions(target.id), updated);
            }
            toast.success(`Saved Clustta permissions for @${target.username}.`);
            setOpen(false);
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });

    const reset = useMutation({
        mutationFn: () => platformApi.resetClusttaPermissions(target.id),
        onSuccess: (updated) => {
            queryClient.setQueryData(queryKeys.clusttaPermissions(target.id), updated);
            setDraft(stateFromEffective(updated.effective));
            toast.success(`Reset @${target.username} to role defaults.`);
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });

    const defaults = view.data?.defaults;
    const hasCustomOverrides =
        view.data !== undefined && view.data.overrides !== null && draft !== null && defaults !== undefined
            ? buildOverridePayload(draft, defaults) !== null
            : view.data?.overrides !== null;
    const controlsDisabled = !canEdit || save.isPending || reset.isPending || target.isBlacklisted;

    const toggleDepartment = (slug: DepartmentSlug, checked: boolean): void => {
        setDraft((current) => {
            if (current === null) {
                return null;
            }
            const next = new Set(current.departments);
            if (checked) {
                next.add(slug);
            } else {
                next.delete(slug);
            }
            return { ...current, departments: [...next] };
        });
    };

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                <Button type="button" size="xs" variant="outline">
                    Clustta perms
                </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>Clustta permissions - @{target.username}</DialogTitle>
                    <DialogDescription>
                        Control department visibility and file actions synced to Clustta Studio. Custom settings override role defaults.
                    </DialogDescription>
                </DialogHeader>

                {view.isPending || draft === null || defaults === undefined ? (
                    <div className="py-6 text-center text-sm text-muted-foreground">Loading permissions...</div>
                ) : view.isError ? (
                    <div className="text-sm text-destructive">{describeError(view.error)}</div>
                ) : (
                    <div className="space-y-5">
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs">
                            <span className="text-muted-foreground">
                                Status:{" "}
                                <span className="font-medium text-foreground">
                                    {target.isBlacklisted
                                        ? "Revoked (account blacklisted)"
                                        : hasCustomOverrides
                                          ? "Custom account overrides"
                                          : "Inheriting role defaults"}
                                </span>
                            </span>
                            {canEdit && view.data.overrides !== null && (
                                <Button type="button" size="xs" variant="ghost" disabled={controlsDisabled} onClick={() => reset.mutate()}>
                                    Reset to role defaults
                                </Button>
                            )}
                        </div>

                        <div className="space-y-3">
                            <div className="flex items-start gap-2.5">
                                <Checkbox
                                    id={`${idPrefix}-enabled`}
                                    checked={draft.enabled}
                                    disabled={controlsDisabled}
                                    onCheckedChange={(checked) =>
                                        setDraft((cur) => (cur === null ? null : { ...cur, enabled: checked === true }))
                                    }
                                />
                                <div className="space-y-0.5 leading-tight">
                                    <Label htmlFor={`${idPrefix}-enabled`}>Allow Clustta access</Label>
                                    <p className="text-muted-foreground text-xs">
                                        {draft.enabled !== defaults.enabled ? "(Overridden) " : "(Default) "}
                                        Enables desktop sync and Connect Key login.
                                    </p>
                                </div>
                            </div>
                        </div>

                        <Separator />

                        <div className="space-y-3">
                            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Department scope</p>

                            <div className="flex items-start gap-2.5">
                                <Checkbox
                                    id={`${idPrefix}-all-depts`}
                                    checked={draft.allDepartments}
                                    disabled={controlsDisabled}
                                    onCheckedChange={(checked) =>
                                        setDraft((cur) => (cur === null ? null : { ...cur, allDepartments: checked === true }))
                                    }
                                />
                                <div className="space-y-0.5 leading-tight">
                                    <Label htmlFor={`${idPrefix}-all-depts`}>All 5 departments</Label>
                                    <p className="text-muted-foreground text-xs">
                                        {draft.allDepartments !== defaults.allDepartments ? "(Overridden) " : ""}
                                        Directors and admins see Pre-Production, Assets, Animation, Lighting/VFX, and Post-Production.
                                    </p>
                                </div>
                            </div>

                            {!draft.allDepartments && (
                                <div className="grid grid-cols-1 gap-2 rounded-md border p-3 sm:grid-cols-2">
                                    {departmentDefinitions.map((dept) => {
                                        const checked = draft.departments.includes(dept.slug);
                                        return (
                                            <div key={dept.slug} className="flex items-center gap-2">
                                                <Checkbox
                                                    id={`${idPrefix}-dept-${dept.slug}`}
                                                    checked={checked}
                                                    disabled={controlsDisabled}
                                                    onCheckedChange={(state) => toggleDepartment(dept.slug, state === true)}
                                                />
                                                <Label htmlFor={`${idPrefix}-dept-${dept.slug}`} className="text-sm font-normal">
                                                    {dept.name}
                                                </Label>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}

                            <div className="flex items-start gap-2.5">
                                <Checkbox
                                    id={`${idPrefix}-browse`}
                                    checked={draft.browseDepartment}
                                    disabled={controlsDisabled}
                                    onCheckedChange={(checked) =>
                                        setDraft((cur) => (cur === null ? null : { ...cur, browseDepartment: checked === true }))
                                    }
                                />
                                <div className="space-y-0.5 leading-tight">
                                    <Label htmlFor={`${idPrefix}-browse`}>Browse whole department</Label>
                                    <p className="text-muted-foreground text-xs">
                                        {draft.browseDepartment !== defaults.browseDepartment ? "(Overridden) " : ""}
                                        Off: sees only claimed shots, linked assets, and Common/. On: sees all shots in allowed departments.
                                    </p>
                                </div>
                            </div>

                            <div className="flex items-start gap-2.5">
                                <Checkbox
                                    id={`${idPrefix}-softlock`}
                                    checked={draft.softLockExempt}
                                    disabled={controlsDisabled}
                                    onCheckedChange={(checked) =>
                                        setDraft((cur) => (cur === null ? null : { ...cur, softLockExempt: checked === true }))
                                    }
                                />
                                <div className="space-y-0.5 leading-tight">
                                    <Label htmlFor={`${idPrefix}-softlock`}>Soft-lock exempt</Label>
                                    <p className="text-muted-foreground text-xs">
                                        {draft.softLockExempt !== defaults.softLockExempt ? "(Overridden) " : ""}
                                        Allow modifying shots claimed by another user.
                                    </p>
                                </div>
                            </div>
                        </div>

                        <Separator />

                        <div className="space-y-3">
                            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">File & studio actions</p>
                            <div className="space-y-2.5">
                                {capabilityLabels.map((item) => {
                                    const val = draft.capabilities[item.key];
                                    const isOverridden = val !== defaults.capabilities[item.key];
                                    return (
                                        <div key={item.key} className="flex items-start gap-2.5">
                                            <Checkbox
                                                id={`${idPrefix}-cap-${item.key}`}
                                                checked={val}
                                                disabled={controlsDisabled}
                                                onCheckedChange={(checked) =>
                                                    setDraft((cur) =>
                                                        cur === null
                                                            ? null
                                                            : {
                                                                  ...cur,
                                                                  capabilities: { ...cur.capabilities, [item.key]: checked === true }
                                                              }
                                                    )
                                                }
                                            />
                                            <div className="space-y-0.5 leading-tight">
                                                <Label htmlFor={`${idPrefix}-cap-${item.key}`}>
                                                    {item.label}
                                                    {isOverridden && (
                                                        <span className="ml-1.5 text-[11px] font-normal text-primary">(overridden)</span>
                                                    )}
                                                </Label>
                                                <p className="text-muted-foreground text-xs">{item.detail}</p>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                )}

                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={save.isPending}>
                        {canEdit ? "Cancel" : "Close"}
                    </Button>
                    {canEdit && (
                        <Button type="button" disabled={controlsDisabled || draft === null} onClick={() => save.mutate()}>
                            {save.isPending ? "Saving..." : "Save permissions"}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
