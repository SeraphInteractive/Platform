"use client";

import { departmentDefinitions, roleLabel } from "@platform/contracts";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, Download, ExternalLink, FolderTree, ShieldAlert } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { PageHeader } from "@/Components/Common/PageHeader";
import { openDiscordInvite, useSiteConfig } from "@/Components/SiteConfig";
import { Badge } from "@/Components/Ui/badge";
import { Button } from "@/Components/Ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/Components/Ui/card";
import { loginHref, useSession } from "@/Hooks/UseSession";
import { ClusttaConnectDialog } from "./ClusttaConnectDialog";

const releasesUrl = "https://github.com/SeraphInteractive/clustta-client/releases";
const deptNameBySlug = new Map<string, string>(departmentDefinitions.map((dept) => [dept.slug, dept.name]));

export function ClusttaSetupView(): ReactNode {
    const { user } = useSession();
    const { discordInviteUrl } = useSiteConfig();

    const permissions = useQuery({
        queryKey: queryKeys.myClusttaPermissions,
        queryFn: () => platformApi.myClusttaPermissions(),
        enabled: user !== null
    });

    const isEligible = permissions.data?.effective.enabled === true;

    return (
        <div className="space-y-6">
            <PageHeader
                title="Clustta 3D Setup"
                eyebrow="Grab-box pipeline"
                description="How to get Contributor access and sync Blender scenes through Project Stairway's custom Clustta build."
                actions={
                    <Button asChild variant="outline" size="sm">
                        <Link href="/grabbox">
                            <ArrowLeft className="mr-1.5 size-3.5" />
                            Back to Grab-box
                        </Link>
                    </Button>
                }
            />

            <Card className="border-amber-500/30 bg-amber-500/5">
                <CardHeader className="pb-3">
                    <div className="flex items-start gap-3">
                        <ShieldAlert className="mt-0.5 size-5 shrink-0 text-amber-500" />
                        <div className="space-y-1">
                            <CardTitle className="text-base">Portfolio Approval Required to Contribute</CardTitle>
                            <CardDescription className="text-foreground/80">
                                To contribute 3D assets or animation and access Stairway&apos;s Clustta server, you must first submit your
                                portfolio in Discord and get approved for the Contributor role.
                            </CardDescription>
                        </div>
                    </div>
                </CardHeader>
                <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-0">
                    <div className="text-xs text-muted-foreground">
                        {user === null ? (
                            "Sign in with Discord to check whether your account already has Clustta studio access."
                        ) : permissions.isPending ? (
                            "Checking your Clustta access..."
                        ) : isEligible ? (
                            <span className="inline-flex items-center gap-1.5 font-medium text-emerald-500">
                                <CheckCircle2 className="size-3.5" />
                                Ready ({roleLabel(user.role)}
                                {permissions.data?.effective.departments.length
                                    ? ` - ${permissions.data.effective.departments.map((d) => deptNameBySlug.get(d) ?? d).join(", ")}`
                                    : ""}
                                )
                            </span>
                        ) : (
                            `Current standing: ${roleLabel(user.role)}. Submit a portfolio in Discord for Contributor review to unlock access.`
                        )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        {user === null && (
                            <Button asChild size="sm" variant="outline">
                                <a href={loginHref("/grabbox/clustta")}>Sign in with Discord</a>
                            </Button>
                        )}
                        {discordInviteUrl !== null && (
                            <Button type="button" size="sm" variant="secondary" onClick={() => openDiscordInvite(discordInviteUrl)}>
                                Open Discord
                                <ExternalLink className="ml-1.5 size-3.5" />
                            </Button>
                        )}
                    </div>
                </CardContent>
            </Card>

            <div className="grid gap-4 md:grid-cols-2">
                <Card>
                    <CardHeader className="pb-2">
                        <div className="flex items-center justify-between gap-2">
                            <CardTitle className="text-sm font-semibold">1. Get Contributor Approval</CardTitle>
                            <Badge variant="outline">Discord</Badge>
                        </div>
                    </CardHeader>
                    <CardContent className="space-y-2 text-sm text-muted-foreground">
                        <p>
                            Join Project Stairway on Discord and post your portfolio in the application channel. Supervisors review
                            submissions and assign the Contributor role along with your department specialty.
                        </p>
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader className="pb-2">
                        <div className="flex items-center justify-between gap-2">
                            <CardTitle className="text-sm font-semibold">2. Install Stairway Clustta Desktop</CardTitle>
                            <Badge variant="outline">Windows / macOS / Linux</Badge>
                        </div>
                    </CardHeader>
                    <CardContent className="space-y-3 text-sm text-muted-foreground">
                        <p>
                            Download the custom Project Stairway build of Clustta (forked from Eaxum&apos;s Clustta). Future app updates are
                            delivered right inside the client.
                        </p>
                        <Button asChild size="sm" variant="outline">
                            <a href={releasesUrl} target="_blank" rel="noreferrer">
                                <Download className="mr-1.5 size-3.5" />
                                Download Clustta Build
                            </a>
                        </Button>
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader className="pb-2">
                        <div className="flex items-center justify-between gap-2">
                            <CardTitle className="text-sm font-semibold">3. Connect with Discord</CardTitle>
                            <Badge variant="outline">One click</Badge>
                        </div>
                    </CardHeader>
                    <CardContent className="space-y-3 text-sm text-muted-foreground">
                        <p>
                            Launch Clustta and click <strong className="text-foreground">Connect with Discord</strong>. Your browser opens
                            to confirm your role, signs you straight into <strong className="text-foreground">Project Stairway</strong>, and
                            syncs your department workspace.
                        </p>
                        {isEligible && (
                            <div className="pt-1">
                                <ClusttaConnectDialog label="Manual key (fallback)" size="xs" variant="ghost" />
                            </div>
                        )}
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader className="pb-2">
                        <div className="flex items-center justify-between gap-2">
                            <CardTitle className="text-sm font-semibold">4. Blender Relative Paths &amp; Claim Loop</CardTitle>
                            <FolderTree className="size-4 text-muted-foreground" />
                        </div>
                    </CardHeader>
                    <CardContent className="space-y-2 text-sm text-muted-foreground">
                        <p>
                            Enable the Clustta Blender add-on and link character rigs/sets from <code className="text-xs">Assets/</code>{" "}
                            with Relative Paths (keep Clustta&apos;s Ignore List active for <code className="text-xs">.blend1</code>,{" "}
                            <code className="text-xs">.blend2</code>, and <code className="text-xs">quit.blend</code>).
                        </p>
                        <p>
                            Claim shots here on Grab-box, save checkpoints inside Clustta, and upload only a short review preview video when
                            submitting on web.
                        </p>
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}
