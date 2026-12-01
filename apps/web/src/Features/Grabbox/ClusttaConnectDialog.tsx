"use client";

import { departmentDefinitions } from "@platform/contracts";
import { useMutation } from "@tanstack/react-query";
import { Check, Copy, RefreshCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { describeError } from "@/Api/ApiClient";
import { platformApi } from "@/Api/PlatformApi";
import { Button } from "@/Components/Ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/Components/Ui/dialog";
import { Label } from "@/Components/Ui/label";
import { Separator } from "@/Components/Ui/separator";

interface ClusttaConnectDialogProps {
    readonly label?: string;
    readonly size?: "default" | "sm" | "xs";
    readonly variant?: "default" | "outline" | "ghost" | "secondary";
}

function CopyField({ label, value, mono = false }: { readonly label: string; readonly value: string; readonly mono?: boolean }): ReactNode {
    const [copied, setCopied] = useState(false);

    const copy = async (): Promise<void> => {
        try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
        } catch {
            toast.error("Copy failed. Select the text manually.");
        }
    };

    return (
        <div className="space-y-1">
            <Label className="text-muted-foreground text-xs">{label}</Label>
            <div className="flex items-center gap-2">
                <input
                    readOnly
                    value={value}
                    onFocus={(event) => event.currentTarget.select()}
                    className={`bg-muted/50 border-input h-9 flex-1 rounded-md border px-2.5 text-sm ${mono ? "font-mono text-xs" : ""}`}
                />
                <Button type="button" size="sm" variant="outline" onClick={() => void copy()} aria-label={`Copy ${label}`}>
                    {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                </Button>
            </div>
        </div>
    );
}

const deptNameBySlug = new Map<string, string>(departmentDefinitions.map((dept) => [dept.slug, dept.name]));

export function ClusttaConnectDialog({
    label = "Connect Clustta",
    size = "sm",
    variant = "outline"
}: ClusttaConnectDialogProps): ReactNode {
    const [open, setOpen] = useState(false);

    const connect = useMutation({
        mutationFn: () => platformApi.issueClusttaConnectKey(),
        onError: (error) => {
            toast.error(describeError(error));
        }
    });

    const onOpenChange = (next: boolean): void => {
        setOpen(next);
        if (next) {
            connect.mutate();
        }
    };

    const data = connect.data;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogTrigger asChild>
                <Button type="button" size={size} variant={variant}>
                    {label}
                </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>Connect Clustta Desktop</DialogTitle>
                    <DialogDescription>
                        Generate a single-use 5-minute key to sign into Clustta with your department access and synced scene dependencies.
                    </DialogDescription>
                </DialogHeader>

                {connect.isPending ? (
                    <div className="py-6 text-center text-sm text-muted-foreground">Generating single-use connect key...</div>
                ) : connect.isError ? (
                    <div className="space-y-3 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
                        <p className="text-destructive">{describeError(connect.error)}</p>
                        <Button type="button" size="sm" variant="outline" onClick={() => connect.mutate()}>
                            <RefreshCw className="mr-1.5 size-3.5" />
                            Retry
                        </Button>
                    </div>
                ) : data !== undefined ? (
                    <div className="space-y-4">
                        <CopyField label="Studio URL" value={data.studioUrl} />
                        <CopyField label="Clustta Login ID" value={data.email} />
                        <CopyField label="Single-use Connect Key (expires in 5 min)" value={data.connectKey} mono />

                        <Separator />

                        <div className="space-y-2 text-xs text-muted-foreground">
                            <p className="font-medium text-foreground">Your current Clustta access ({data.projectName})</p>
                            <ul className="space-y-1">
                                <li>
                                    Departments:{" "}
                                    <span className="text-foreground">
                                        {data.effective.allDepartments
                                            ? "All 5 departments"
                                            : data.effective.departments.length > 0
                                              ? data.effective.departments.map((slug) => deptNameBySlug.get(slug) ?? slug).join(", ")
                                              : "Assigned shots and Common only"}
                                    </span>
                                </li>
                                <li>
                                    Scene scope:{" "}
                                    <span className="text-foreground">
                                        {data.effective.browseDepartment
                                            ? "Full department browser + dependencies"
                                            : "Your claimed shots + linked dependencies + Common"}
                                    </span>
                                </li>
                                <li>
                                    Actions:{" "}
                                    <span className="text-foreground">
                                        {[
                                            data.effective.capabilities.canDownload ? "Download" : null,
                                            data.effective.capabilities.canUpload ? "Upload checkpoints" : null,
                                            data.effective.capabilities.canCreateAssets ? "Create assets" : null,
                                            data.effective.capabilities.canDelete ? "Delete" : "No delete"
                                        ]
                                            .filter((v): v is string => v !== null)
                                            .join(" · ")}
                                    </span>
                                </li>
                            </ul>
                        </div>

                        <div className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground space-y-1">
                            <p className="font-medium text-foreground">Quick setup</p>
                            <p>1. Open Clustta Desktop and choose Studio Login.</p>
                            <p>
                                2. Paste Studio URL, Clustta Login ID, and the Connect Key above as password (or use Discord SSO in the
                                Stairway build).
                            </p>
                            <p>3. Use Relative Paths in Blender; temporary backups (.blend1, quit.blend) are ignored automatically.</p>
                        </div>
                    </div>
                ) : null}

                <DialogFooter>
                    <Button type="button" size="sm" variant="outline" disabled={connect.isPending} onClick={() => connect.mutate()}>
                        <RefreshCw className="mr-1.5 size-3.5" />
                        New key
                    </Button>
                    <Button type="button" size="sm" onClick={() => setOpen(false)}>
                        Close
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
