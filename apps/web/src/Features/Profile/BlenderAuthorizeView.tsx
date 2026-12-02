"use client";

import { Role } from "@platform/contracts";
import { useMutation } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, Lock, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { describeError } from "@/Api/ApiClient";
import { platformApi, type AddonTokenResponseDto } from "@/Api/PlatformApi";
import { PageHeader } from "@/Components/Common/PageHeader";
import { LoadingRows } from "@/Components/Common/States";
import { Alert, AlertDescription, AlertTitle } from "@/Components/Ui/alert";
import { Button } from "@/Components/Ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/Components/Ui/card";
import { Input } from "@/Components/Ui/input";
import { loginHref, useSession } from "@/Hooks/UseSession";
import { hasAtLeast } from "@/Lib/Roles";

export function BlenderAuthorizeView(): ReactNode {
    const searchParams = useSearchParams();
    const { user, isLoading } = useSession();
    const portRaw = searchParams.get("port") ?? "";
    const state = searchParams.get("state") ?? "";
    const portNum = Number.parseInt(portRaw, 10);
    const validLoopback = /^\d+$/u.test(portRaw) && portNum >= 1024 && portNum <= 65535 && state.length > 0 && state.length <= 128;

    const [tokenResult, setTokenResult] = useState<AddonTokenResponseDto | null>(null);
    const [copied, setCopied] = useState(false);
    const triggeredKeyRef = useRef<string | null>(null);

    const authorize = useMutation({
        mutationFn: () => platformApi.issueAddonToken(),
        onSuccess: (data) => {
            setTokenResult(data);
            if (validLoopback) {
                const callbackUrl = `http://127.0.0.1:${portNum}/callback?token=${encodeURIComponent(data.token)}&state=${encodeURIComponent(state)}&username=${encodeURIComponent(data.username)}&role=${encodeURIComponent(data.role)}`;
                // direct top-level navigation avoids mixed-content fetch blocks on localhost callback
                window.location.assign(callbackUrl);
            }
        }
    });

    const authorizeMutate = authorize.mutate;
    const canAuthorize = user !== null && hasAtLeast(user, Role.Contributor) && validLoopback;

    useEffect(() => {
        if (!canAuthorize || user === null) {
            return;
        }
        const key = `${user.id}:${portNum}:${state}`;
        if (triggeredKeyRef.current === key) {
            return;
        }
        triggeredKeyRef.current = key;
        authorizeMutate();
    }, [canAuthorize, user, portNum, state, authorizeMutate]);

    if (isLoading) {
        return <LoadingRows rows={3} />;
    }

    if (user === null) {
        const returnTo = `/profile/blender-authorize${searchParams.size > 0 ? `?${searchParams.toString()}` : ""}`;
        return (
            <>
                <PageHeader title="Connect Blender add-on" />
                <div className="flex flex-col items-center gap-3 border border-dashed px-6 py-12 text-center text-sm">
                    <Lock className="text-muted-foreground size-5" />
                    <p>Sign in with Discord to authorize the Project Stairway Blender add-on.</p>
                    <Button asChild size="sm">
                        <a href={loginHref(returnTo)}>Sign in with Discord</a>
                    </Button>
                </div>
            </>
        );
    }

    if (!hasAtLeast(user, Role.Contributor)) {
        return (
            <>
                <PageHeader title="Connect Blender add-on" />
                <Alert variant="destructive">
                    <ShieldAlert />
                    <AlertTitle>Contributor access required</AlertTitle>
                    <AlertDescription>The Blender sync add-on is reserved for approved Contributors and staff.</AlertDescription>
                </Alert>
            </>
        );
    }

    if (!validLoopback) {
        return (
            <>
                <PageHeader title="Connect Blender add-on" />
                <Card>
                    <CardHeader>
                        <CardTitle className="text-base">Generate manual add-on token</CardTitle>
                        <CardDescription>
                            Open this page via the Sign in button inside Blender, or generate a token manually below.
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                        <Button size="sm" onClick={() => authorize.mutate()} disabled={authorize.isPending}>
                            {authorize.isPending ? "Generating..." : "Generate token"}
                        </Button>
                        {authorize.error !== null && <p className="text-destructive text-xs">{describeError(authorize.error)}</p>}
                        {tokenResult !== null && (
                            <div className="flex items-center gap-2">
                                <Input readOnly value={tokenResult.token} className="font-mono text-xs" />
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                        void navigator.clipboard.writeText(tokenResult.token);
                                        setCopied(true);
                                    }}
                                >
                                    {copied ? <Check /> : <Copy />}
                                </Button>
                            </div>
                        )}
                    </CardContent>
                </Card>
            </>
        );
    }

    const callbackUrl =
        tokenResult !== null
            ? `http://127.0.0.1:${portNum}/callback?token=${encodeURIComponent(tokenResult.token)}&state=${encodeURIComponent(state)}&username=${encodeURIComponent(tokenResult.username)}&role=${encodeURIComponent(tokenResult.role)}`
            : null;

    return (
        <>
            <PageHeader title="Connect Blender add-on" />
            <Card>
                <CardHeader>
                    <CardTitle className="text-base">
                        {tokenResult !== null ? "Handing off credentials to Blender..." : "Authorizing your Blender session..."}
                    </CardTitle>
                    <CardDescription>
                        Signed in as {user.username}. Keep Blender open while your token transfers locally to 127.0.0.1:{portNum}.
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                    {authorize.error !== null && (
                        <Alert variant="destructive">
                            <ShieldAlert />
                            <AlertTitle>Authorization failed</AlertTitle>
                            <AlertDescription className="mt-2 flex flex-col items-start gap-2 text-xs">
                                <span>{describeError(authorize.error)}</span>
                                <div className="flex gap-2">
                                    <Button size="sm" variant="outline" onClick={() => authorize.mutate()}>
                                        Retry
                                    </Button>
                                    <Button asChild size="sm" variant="outline">
                                        <Link href="/cla">Check agreement</Link>
                                    </Button>
                                </div>
                            </AlertDescription>
                        </Alert>
                    )}

                    {tokenResult !== null && callbackUrl !== null && (
                        <div className="space-y-3">
                            <p className="text-muted-foreground text-xs">
                                If Blender did not update automatically, click Send to Blender or paste this token manually in Add-on
                                Preferences.
                            </p>
                            <div className="flex flex-wrap gap-2">
                                <Button asChild size="sm">
                                    <a href={callbackUrl}>
                                        <ExternalLink />
                                        Send to Blender
                                    </a>
                                </Button>
                                <Button asChild size="sm" variant="outline">
                                    <Link href="/profile/files">Go to Workspace files</Link>
                                </Button>
                            </div>
                            <div className="flex items-center gap-2 pt-2">
                                <Input readOnly value={tokenResult.token} className="font-mono text-xs" />
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                        void navigator.clipboard.writeText(tokenResult.token);
                                        setCopied(true);
                                    }}
                                >
                                    {copied ? <Check /> : <Copy />}
                                </Button>
                            </div>
                        </div>
                    )}
                </CardContent>
            </Card>
        </>
    );
}
