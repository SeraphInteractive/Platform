"use client";

import { Role } from "@platform/contracts";
import { useMutation } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, Lock, ShieldAlert } from "lucide-react";
import Link from "next/link";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { describeError } from "@/Api/ApiClient";
import { platformApi, type AddonTokenResponseDto } from "@/Api/PlatformApi";
import { LoadingRows } from "@/Components/Common/States";
import { Alert, AlertDescription, AlertTitle } from "@/Components/Ui/alert";
import { Button } from "@/Components/Ui/button";
import { Input } from "@/Components/Ui/input";
import { loginHref, useSession } from "@/Hooks/UseSession";
import { hasAtLeast } from "@/Lib/Roles";

export function BlenderAuthorizeView(): ReactNode {
    const searchParams = useSearchParams();
    const { user, isLoading } = useSession();
    const portRaw = searchParams.get("port") ?? "";
    const state = searchParams.get("state") ?? "";
    const codeChallenge = searchParams.get("code_challenge") ?? "";
    const portNum = Number.parseInt(portRaw, 10);
    const validLoopback =
        /^\d+$/u.test(portRaw) &&
        portNum >= 1024 &&
        portNum <= 65535 &&
        /^[A-Za-z0-9_-]{1,128}$/u.test(state) &&
        /^[A-Za-z0-9_-]{43}$/u.test(codeChallenge);

    const [tokenResult, setTokenResult] = useState<AddonTokenResponseDto | null>(null);
    const [codeReady, setCodeReady] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const triggeredKeyRef = useRef<string | null>(null);
    const submittedCodeRef = useRef<string | null>(null);
    const formRef = useRef<HTMLFormElement | null>(null);

    const authorizeCode = useMutation({
        mutationFn: (challenge: string) => platformApi.issueAddonCode(challenge),
        onSuccess: (data) => {
            setCodeReady(data.code);
        }
    });

    const authorizeToken = useMutation({
        mutationFn: () => platformApi.issueAddonToken(),
        onSuccess: (data) => {
            setTokenResult(data);
        }
    });

    const authorizeMutate = authorizeCode.mutate;
    const canAuthorize = user !== null && hasAtLeast(user, Role.Contributor) && validLoopback;

    useEffect(() => {
        if (!canAuthorize || user === null) {
            return;
        }
        const key = `${user.id}:${portNum}:${state}:${codeChallenge}`;
        if (triggeredKeyRef.current === key) {
            return;
        }
        triggeredKeyRef.current = key;
        authorizeMutate(codeChallenge);
    }, [canAuthorize, user, portNum, state, codeChallenge, authorizeMutate]);

    useEffect(() => {
        if (codeReady === null || !validLoopback || submittedCodeRef.current === codeReady) {
            return;
        }
        submittedCodeRef.current = codeReady;
        // auto-post keeps one-time auth code out of browser url history
        formRef.current?.submit();
    }, [codeReady, validLoopback]);

    if (isLoading) {
        return <LoadingRows rows={3} />;
    }

    if (user === null) {
        const returnTo = `/profile/blender-authorize${searchParams.size > 0 ? `?${searchParams.toString()}` : ""}`;
        return (
            <div className="flex min-h-[60vh] flex-col items-center justify-center space-y-4 text-center">
                <Lock className="text-muted-foreground size-5" />
                <div className="space-y-1">
                    <h1 className="text-lg font-semibold">Connect Blender</h1>
                    <p className="text-muted-foreground text-sm">Sign in with Discord to link the Project Stairway add-on.</p>
                </div>
                <Button asChild size="sm">
                    <a href={loginHref(returnTo)}>Sign in with Discord</a>
                </Button>
            </div>
        );
    }

    if (!hasAtLeast(user, Role.Contributor)) {
        return (
            <div className="mx-auto max-w-md py-16">
                <Alert variant="destructive">
                    <ShieldAlert />
                    <AlertTitle>Contributor access required</AlertTitle>
                    <AlertDescription>The Blender sync add-on is reserved for approved Contributors and staff.</AlertDescription>
                </Alert>
            </div>
        );
    }

    if (!validLoopback) {
        return (
            <div className="flex min-h-[60vh] flex-col items-center justify-center space-y-4 text-center">
                <Image
                    src="/branding/sithd.png"
                    alt="Steve sitting"
                    width={160}
                    height={160}
                    unoptimized
                    className="size-40 object-contain"
                />
                <div className="space-y-1">
                    <h1 className="text-lg font-semibold">Connect Blender</h1>
                    <p className="text-muted-foreground text-sm">Signed in as @{user.username}</p>
                </div>
                <Button size="sm" variant="outline" onClick={() => authorizeToken.mutate()} disabled={authorizeToken.isPending}>
                    {authorizeToken.isPending ? "Generating..." : "Generate manual key"}
                </Button>
                {authorizeToken.error !== null && <p className="text-destructive text-xs">{describeError(authorizeToken.error)}</p>}
                {tokenResult !== null && (
                    <div className="flex w-full max-w-sm items-center gap-2 pt-1">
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
            </div>
        );
    }

    const callbackAction = `http://127.0.0.1:${portNum}/callback`;

    return (
        <div className="flex min-h-[60vh] flex-col items-center justify-center space-y-4 text-center">
            <Image src="/branding/sithd.png" alt="Steve sitting" width={160} height={160} unoptimized className="size-40 object-contain" />
            <div className="space-y-1">
                <h1 className="text-lg font-semibold">{codeReady !== null ? "Connected to Blender" : "Connecting to Blender..."}</h1>
                <p className="text-muted-foreground text-sm">Signed in as @{user.username}</p>
            </div>

            {authorizeCode.error !== null && (
                <Alert variant="destructive" className="max-w-md text-left">
                    <ShieldAlert />
                    <AlertTitle>Authorization failed</AlertTitle>
                    <AlertDescription className="mt-2 flex flex-col items-start gap-2 text-xs">
                        <span>{describeError(authorizeCode.error)}</span>
                        <div className="flex gap-2">
                            <Button size="sm" variant="outline" onClick={() => authorizeCode.mutate(codeChallenge)}>
                                Retry
                            </Button>
                            <Button asChild size="sm" variant="outline">
                                <Link href="/cla">Check agreement</Link>
                            </Button>
                        </div>
                    </AlertDescription>
                </Alert>
            )}

            {codeReady !== null && (
                <div className="flex flex-col items-center gap-2">
                    <form ref={formRef} method="POST" action={callbackAction} className="flex flex-wrap justify-center gap-2">
                        <input type="hidden" name="code" value={codeReady} />
                        <input type="hidden" name="state" value={state} />
                        <Button type="submit" size="sm">
                            <ExternalLink />
                            Open Blender
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => authorizeToken.mutate()}
                            disabled={authorizeToken.isPending}
                        >
                            {authorizeToken.isPending ? "Generating..." : "Manual key"}
                        </Button>
                    </form>
                    {tokenResult !== null && (
                        <div className="flex w-full max-w-sm items-center gap-2 pt-2">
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
                </div>
            )}
        </div>
    );
}
