"use client";

import { dataEnvelope } from "@platform/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { useState, type ReactNode } from "react";
import { z } from "zod";
import { ApiError, request } from "@/Api/ApiClient";
import { PageHeader } from "@/Components/Common/PageHeader";
import { ActionError, EmptyState, ErrorState, LoadingRows, SignInPrompt } from "@/Components/Common/States";
import { Badge } from "@/Components/Ui/badge";
import { Button } from "@/Components/Ui/button";
import { useSession } from "@/Hooks/UseSession";

const consentSchema = dataEnvelope(
    z.object({
        id: z.string(),
        client: z.object({ clientId: z.string(), name: z.string(), isSandbox: z.boolean() }),
        redirectHost: z.string(),
        scopes: z.array(z.object({ scope: z.string(), description: z.string() })),
        expiresAt: z.string()
    })
);

const decisionSchema = dataEnvelope(z.object({ redirectUrl: z.string() }));

type Decision = "approve" | "deny";

function requestPath(requestId: string): string {
    return `/oauth/authorize/requests/${encodeURIComponent(requestId)}`;
}

/** The API hands back the registered redirect URI; still refuse anything that is not a web URL before navigating. */
function navigateTo(target: string): boolean {
    try {
        const url = new URL(target);
        if (url.protocol !== "https:" && url.protocol !== "http:") {
            return false;
        }
        window.location.assign(url.toString());
        return true;
    } catch {
        return false;
    }
}

export function ConsentView({ requestId }: { readonly requestId: string }): ReactNode {
    const { user, isLoading } = useSession();
    const [finished, setFinished] = useState<"redirecting" | "unusable-redirect" | null>(null);
    const details = useQuery({
        queryKey: ["oauth-consent", requestId],
        queryFn: () => request(requestPath(requestId), consentSchema),
        enabled: user !== null,
        retry: false,
        staleTime: Infinity
    });
    const decide = useMutation({
        mutationFn: (decision: Decision) => request(requestPath(requestId), decisionSchema, { method: "POST", body: { decision } }),
        onSuccess: (result) => {
            setFinished(navigateTo(result.data.redirectUrl) ? "redirecting" : "unusable-redirect");
        }
    });

    if (isLoading) {
        return <LoadingRows rows={3} />;
    }
    if (user === null) {
        return <SignInPrompt message="Sign in to review this authorization request." />;
    }
    if (details.isPending) {
        return <LoadingRows rows={3} />;
    }
    if (details.isError) {
        if (details.error instanceof ApiError && (details.error.status === 404 || details.error.status === 403)) {
            return (
                <EmptyState title="This request is no longer available">
                    {details.error.status === 403
                        ? details.error.message
                        : "It may have expired or already been answered. Start again from the application."}
                </EmptyState>
            );
        }
        return <ErrorState error={details.error} />;
    }

    const consent = details.data.data;
    if (finished === "unusable-redirect") {
        return (
            <EmptyState title="Your answer was saved, but we could not return you">
                The application sent an unusable return address. Go back to the application and try again, or tell its developer.
            </EmptyState>
        );
    }
    if (finished === "redirecting") {
        return <EmptyState title="Returning you to the application…">You can close this tab if nothing happens.</EmptyState>;
    }
    return (
        <div className="max-w-lg">
            <PageHeader
                title={`Authorize ${consent.client.name}`}
                description={
                    <>
                        This application wants to access Project Stairway as <strong>{user.username}</strong>. You will return to{" "}
                        <span className="font-mono">{consent.redirectHost}</span>.
                    </>
                }
                actions={consent.client.isSandbox ? <Badge variant="outline">Sandbox</Badge> : undefined}
            />
            <ul className="bg-card divide-y rounded-md border">
                {consent.scopes.map((entry) => (
                    <li key={entry.scope} className="flex items-start gap-3 px-3 py-2.5 text-sm">
                        <ShieldCheck className="text-muted-foreground mt-0.5 size-4 shrink-0" />
                        <div className="min-w-0">
                            <p>{entry.description}</p>
                            <p className="text-muted-foreground font-mono text-xs">{entry.scope}</p>
                        </div>
                    </li>
                ))}
            </ul>
            <p className="text-muted-foreground mt-3 text-xs">
                It never sees your email or Discord identifiers. Only approve applications you trust; you can revoke access at any time.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
                <Button
                    disabled={decide.isPending}
                    onClick={() => {
                        decide.mutate("approve");
                    }}
                >
                    {decide.isPending ? "Working…" : "Approve"}
                </Button>
                <Button
                    variant="outline"
                    disabled={decide.isPending}
                    onClick={() => {
                        decide.mutate("deny");
                    }}
                >
                    Deny
                </Button>
            </div>
            <ActionError error={decide.error} className="mt-3" />
        </div>
    );
}
