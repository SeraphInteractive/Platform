"use client";

import { departmentDefinitions, roleLabel } from "@platform/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, KeyRound, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { describeError } from "@/Api/ApiClient";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { PageHeader } from "@/Components/Common/PageHeader";
import { openDiscordInvite, useSiteConfig } from "@/Components/SiteConfig";
import { Avatar, AvatarFallback, AvatarImage } from "@/Components/Ui/avatar";
import { Badge } from "@/Components/Ui/badge";
import { Button } from "@/Components/Ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/Components/Ui/card";
import { loginHref, useSession } from "@/Hooks/UseSession";
import { specialtyLabel } from "@/Lib/Format";

const pendingSsoStorageKey = "stairway.clustta.sso";
const deptNameBySlug = new Map<string, string>(departmentDefinitions.map((dept) => [dept.slug, dept.name]));

interface LoopbackRequest {
    readonly port: number;
    readonly state: string;
}

function parseLoopbackRequest(rawPort: string | null, rawState: string | null): LoopbackRequest | null {
    if (rawPort === null || rawState === null) {
        return null;
    }
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        return null;
    }
    const state = rawState.trim();
    if (!/^[a-zA-Z0-9_-]{8,128}$/u.test(state)) {
        return null;
    }
    return { port, state };
}

export function ClusttaAuthorizeView(): ReactNode {
    const searchParams = useSearchParams();
    const { user, isLoading: sessionLoading } = useSession();
    const { discordInviteUrl } = useSiteConfig();
    const [loopback, setLoopback] = useState<LoopbackRequest | null>(null);
    const [handedOff, setHandedOff] = useState(false);

    useEffect(() => {
        const fromQuery = parseLoopbackRequest(searchParams.get("port"), searchParams.get("state"));
        if (fromQuery !== null) {
            sessionStorage.setItem(pendingSsoStorageKey, JSON.stringify(fromQuery));
            setLoopback(fromQuery);
            return;
        }
        try {
            const saved = sessionStorage.getItem(pendingSsoStorageKey);
            if (saved !== null) {
                const parsed = JSON.parse(saved) as { port?: unknown; state?: unknown };
                const savedPort = typeof parsed.port === "number" || typeof parsed.port === "string" ? String(parsed.port) : null;
                const savedState = typeof parsed.state === "string" ? parsed.state : null;
                const restored = parseLoopbackRequest(savedPort, savedState);
                if (restored !== null) {
                    setLoopback(restored);
                }
            }
        } catch {
            // ignore corrupted storage entry and show invalid prompt
        }
    }, [searchParams]);

    const permissions = useQuery({
        queryKey: queryKeys.myClusttaPermissions,
        queryFn: () => platformApi.myClusttaPermissions(),
        enabled: user !== null && loopback !== null
    });

    const authorize = useMutation({
        mutationFn: () => platformApi.issueClusttaConnectKey(true),
        onSuccess: (data) => {
            if (loopback === null) {
                return;
            }
            sessionStorage.removeItem(pendingSsoStorageKey);
            const callbackUrl = new URL(`http://127.0.0.1:${loopback.port}/sso/callback`);
            callbackUrl.searchParams.set("connect_key", data.connectKey);
            callbackUrl.searchParams.set("username", data.username);
            callbackUrl.searchParams.set("email", data.email);
            callbackUrl.searchParams.set("studio_url", data.studioUrl);
            callbackUrl.searchParams.set("project_name", data.projectName);
            callbackUrl.searchParams.set("stairway_url", window.location.origin);
            callbackUrl.searchParams.set("state", loopback.state);
            if (data.stairwayToken !== undefined) {
                callbackUrl.searchParams.set("stairway_token", data.stairwayToken);
            }
            setHandedOff(true);
            window.location.assign(callbackUrl.toString());
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });

    const effectivePermissions = user?.isBlacklisted === true ? null : (permissions.data?.effective ?? null);
    const isEligible = effectivePermissions?.enabled === true;

    return (
        <div className="mx-auto max-w-xl space-y-6 py-4">
            <PageHeader
                title="Connect Clustta Desktop"
                eyebrow="Project Stairway"
                description="Sign into Project Stairway's Clustta server using your Discord account."
            />

            {loopback === null ? (
                <Card>
                    <CardHeader>
                        <CardTitle className="text-base">Desktop Sign-In Request Missing</CardTitle>
                        <CardDescription>
                            Launch this page by clicking <strong className="text-foreground">Connect with Discord</strong> inside the
                            Clustta Desktop app.
                        </CardDescription>
                    </CardHeader>
                    <CardFooter className="gap-2">
                        <Button asChild variant="outline" size="sm">
                            <Link href="/grabbox/clustta">Open Clustta Setup Guide</Link>
                        </Button>
                    </CardFooter>
                </Card>
            ) : handedOff ? (
                <Card>
                    <CardHeader>
                        <CardTitle className="flex items-center gap-2 text-base">
                            <CheckCircle2 className="size-4 text-emerald-500" />
                            Connected to Clustta Desktop
                        </CardTitle>
                        <CardDescription>
                            Your authorization was sent back to the desktop app on localhost:{loopback.port}. You can close this tab if it
                            did not switch back automatically.
                        </CardDescription>
                    </CardHeader>
                </Card>
            ) : sessionLoading ? (
                <Card>
                    <CardContent className="py-8 text-center text-sm text-muted-foreground">Checking Discord session...</CardContent>
                </Card>
            ) : user === null ? (
                <Card>
                    <CardHeader>
                        <CardTitle className="text-base">Sign in with Discord</CardTitle>
                        <CardDescription>Authenticate with your Project Stairway Discord account to link Clustta Desktop.</CardDescription>
                    </CardHeader>
                    <CardFooter className="gap-2">
                        <Button asChild size="sm">
                            <a href={loginHref("/clustta/authorize")}>Continue with Discord</a>
                        </Button>
                        <Button asChild variant="ghost" size="sm">
                            <Link href="/grabbox/clustta">Setup guide</Link>
                        </Button>
                    </CardFooter>
                </Card>
            ) : permissions.isPending ? (
                <Card>
                    <CardContent className="py-8 text-center text-sm text-muted-foreground">Loading your studio permissions...</CardContent>
                </Card>
            ) : !isEligible || effectivePermissions === null ? (
                <Card className="border-amber-500/30 bg-amber-500/5">
                    <CardHeader>
                        <CardTitle className="flex items-center gap-2 text-base">
                            <ShieldAlert className="size-4 text-amber-500" />
                            Contributor Role Required
                        </CardTitle>
                        <CardDescription className="text-foreground/80">
                            Signed in as <strong className="text-foreground">@{user.username}</strong> ({roleLabel(user.role)}). To
                            contribute 3D work and connect to Stairway&apos;s Clustta server, submit your portfolio in Discord and get
                            approved for the Contributor role.
                        </CardDescription>
                    </CardHeader>
                    <CardFooter className="flex-wrap gap-2">
                        <Button asChild size="sm" variant="outline">
                            <Link href="/grabbox/clustta">Read Setup Guide</Link>
                        </Button>
                        {discordInviteUrl !== null && (
                            <Button type="button" size="sm" variant="secondary" onClick={() => openDiscordInvite(discordInviteUrl)}>
                                Open Discord
                                <ExternalLink className="ml-1.5 size-3.5" />
                            </Button>
                        )}
                    </CardFooter>
                </Card>
            ) : (
                <Card>
                    <CardHeader className="space-y-3">
                        <div className="flex items-center gap-3">
                            <Avatar className="size-10">
                                {user.avatarUrl !== null && <AvatarImage src={user.avatarUrl} alt={user.username} />}
                                <AvatarFallback>{user.username.slice(0, 2).toUpperCase()}</AvatarFallback>
                            </Avatar>
                            <div className="min-w-0">
                                <CardTitle className="truncate text-base">@{user.username}</CardTitle>
                                <CardDescription className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                    <Badge variant="secondary">{roleLabel(user.role)}</Badge>
                                    {user.specialties.map((spec) => (
                                        <Badge key={spec} variant="outline">
                                            {specialtyLabel(spec)}
                                        </Badge>
                                    ))}
                                </CardDescription>
                            </div>
                        </div>
                    </CardHeader>
                    <CardContent className="space-y-2 text-sm text-muted-foreground">
                        <div className="rounded-md border bg-muted/30 p-3 space-y-1">
                            <p className="font-medium text-foreground text-xs uppercase tracking-wide">Access scope</p>
                            <p>
                                Studio role:{" "}
                                <strong className="text-foreground">
                                    {effectivePermissions.studioRole === "admin" ? "Studio Admin" : "Artist"}
                                </strong>
                            </p>
                            <p>
                                Departments:{" "}
                                <strong className="text-foreground">
                                    {effectivePermissions.allDepartments
                                        ? "All departments"
                                        : effectivePermissions.departments.length > 0
                                          ? effectivePermissions.departments.map((d) => deptNameBySlug.get(d) ?? d).join(", ")
                                          : "Assigned shots only"}
                                </strong>
                            </p>
                        </div>
                    </CardContent>
                    <CardFooter className="justify-between gap-2">
                        <Button asChild variant="ghost" size="sm">
                            <a href={loginHref("/clustta/authorize")}>Switch account</a>
                        </Button>
                        <Button type="button" size="sm" disabled={authorize.isPending} onClick={() => authorize.mutate()}>
                            <KeyRound className="mr-1.5 size-3.5" />
                            {authorize.isPending ? "Authorizing..." : "Authorize Clustta Desktop"}
                        </Button>
                    </CardFooter>
                </Card>
            )}
        </div>
    );
}
