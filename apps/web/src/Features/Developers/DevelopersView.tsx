"use client";

import { dataEnvelope, Role } from "@platform/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Plus, RotateCw, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { describeError, request, requestNoContent } from "@/Api/ApiClient";
import { PageHeader } from "@/Components/Common/PageHeader";
import { EmptyState, ErrorState, LoadingRows, SignInPrompt } from "@/Components/Common/States";
import { Badge } from "@/Components/Ui/badge";
import { Button } from "@/Components/Ui/button";
import { Checkbox } from "@/Components/Ui/checkbox";
import { Input } from "@/Components/Ui/input";
import { useSession } from "@/Hooks/UseSession";
import { hasAtLeast } from "@/Lib/Roles";

const capabilitiesSchema = dataEnvelope(
    z.object({
        mode: z.enum(["admin", "developer"]),
        scopes: z.array(z.string()),
        apiKeyScopes: z.array(z.string()),
        grants: z.array(z.string()),
        clientQuota: z.number().nullable(),
        keyQuota: z.number().nullable(),
        maximumKeyLifetimeDays: z.number()
    })
);

const clientSchema = z.object({
    id: z.string(),
    clientId: z.string(),
    name: z.string(),
    kind: z.enum(["confidential", "public"]),
    redirectUris: z.array(z.string()),
    allowedScopes: z.array(z.string()),
    allowedGrants: z.array(z.string()),
    isSandbox: z.boolean(),
    hasSecret: z.boolean(),
    revokedAt: z.string().nullable()
});

const keySchema = z.object({
    id: z.string(),
    prefix: z.string(),
    label: z.string(),
    scopes: z.array(z.string()),
    expiresAt: z.string(),
    lastUsedAt: z.string().nullable(),
    revokedAt: z.string().nullable()
});

const clientsSchema = dataEnvelope(z.array(clientSchema));
const clientEnvelopeSchema = dataEnvelope(clientSchema);
const createdClientSchema = dataEnvelope(z.object({ client: clientSchema, clientSecret: z.string().nullable() }));
const keysSchema = dataEnvelope(z.array(keySchema));
const createdKeySchema = dataEnvelope(z.object({ key: keySchema, apiKey: z.string() }));
const rotatedKeySchema = dataEnvelope(z.object({ key: keySchema, apiKey: z.string() }));

type Capabilities = z.infer<typeof capabilitiesSchema>["data"];
type Client = z.infer<typeof clientSchema>;

const clientsKey = ["integration-clients"] as const;
const grantLabels: Readonly<Record<string, string>> = { refresh_token: "Issue refresh tokens" };
const scopeLabels: Readonly<Record<string, string>> = { offline_access: "Allow offline access" };

function toggle(list: readonly string[], value: string, on: boolean): string[] {
    return on ? [...list.filter((item) => item !== value), value] : list.filter((item) => item !== value);
}

function parseRedirectUris(raw: string): string[] {
    return raw
        .split(/\s+/u)
        .map((item) => item.trim())
        .filter((item) => item !== "");
}

function syncGrantSelection(
    grant: string,
    checked: boolean,
    grants: readonly string[],
    scopes: readonly string[]
): { grants: string[]; scopes: string[] } {
    let nextGrants = toggle(grants, grant, checked);
    let nextScopes = [...scopes];
    if (grant === "refresh_token" && checked) {
        nextGrants = toggle(nextGrants, "authorization_code", true);
        nextScopes = toggle(nextScopes, "offline_access", true);
    } else if ((grant === "refresh_token" || grant === "authorization_code") && !checked) {
        if (grant === "authorization_code") {
            nextGrants = toggle(nextGrants, "refresh_token", false);
        }
        nextScopes = toggle(nextScopes, "offline_access", false);
    }
    return { grants: nextGrants, scopes: nextScopes };
}

function syncScopeSelection(
    scope: string,
    checked: boolean,
    grants: readonly string[],
    scopes: readonly string[]
): { grants: string[]; scopes: string[] } {
    const nextScopes = toggle(scopes, scope, checked);
    let nextGrants = [...grants];
    if (scope === "offline_access" && checked) {
        nextGrants = toggle(toggle(nextGrants, "authorization_code", true), "refresh_token", true);
    } else if (scope === "offline_access" && !checked) {
        nextGrants = toggle(nextGrants, "refresh_token", false);
    }
    return { grants: nextGrants, scopes: nextScopes };
}

function SecretNotice({
    label,
    value,
    onDismiss
}: {
    readonly label: string;
    readonly value: string;
    readonly onDismiss: () => void;
}): ReactNode {
    return (
        <div className="bg-card mb-4 rounded-md border p-3 text-sm">
            <p className="font-medium">{label}</p>
            <p className="text-muted-foreground text-xs">Copy it now. It is shown once and cannot be recovered.</p>
            <code className="bg-muted mt-2 block rounded p-2 text-xs break-all">{value}</code>
            <div className="mt-2 flex gap-2">
                <Button
                    size="sm"
                    onClick={() => {
                        navigator.clipboard.writeText(value).then(
                            () => toast.success("Copied"),
                            () => toast.error("Could not copy")
                        );
                    }}
                >
                    Copy
                </Button>
                <Button size="sm" variant="outline" onClick={onDismiss}>
                    I have saved it
                </Button>
            </div>
        </div>
    );
}

function ClientForm({
    capabilities,
    client,
    onDone,
    onCancel
}: {
    readonly capabilities: Capabilities;
    readonly client?: Client;
    readonly onDone: (secret: string | null) => void;
    readonly onCancel: () => void;
}): ReactNode {
    const queryClient = useQueryClient();
    const editing = client !== undefined;
    const [name, setName] = useState(client?.name ?? "");
    const [kind, setKind] = useState<"confidential" | "public">(client?.kind ?? "confidential");
    const [redirects, setRedirects] = useState(client?.redirectUris.join("\n") ?? "");
    const [scopes, setScopes] = useState<string[]>(
        client?.allowedScopes ?? capabilities.scopes.filter((scope) => scope !== "offline_access")
    );
    const [grants, setGrants] = useState<string[]>(client?.allowedGrants ?? capabilities.grants);
    const supportsOffline = capabilities.scopes.includes("offline_access") && capabilities.grants.includes("refresh_token");
    const offlineEnabled = scopes.includes("offline_access") && grants.includes("refresh_token");

    const save = useMutation({
        mutationFn: async (): Promise<string | null> => {
            const payload = {
                name,
                redirectUris: parseRedirectUris(redirects),
                allowedScopes: scopes,
                allowedGrants: kind === "public" ? grants.filter((grant) => grant !== "client_credentials") : grants
            };
            if (editing) {
                await request(`/integrations/clients/${encodeURIComponent(client.id)}`, clientEnvelopeSchema, {
                    method: "PATCH",
                    body: payload
                });
                return null;
            }
            const created = await request("/integrations/clients", createdClientSchema, {
                method: "POST",
                body: { ...payload, kind, isSandbox: capabilities.mode === "developer" }
            });
            return created.data.clientSecret;
        },
        onSuccess: async (clientSecret) => {
            await queryClient.invalidateQueries({ queryKey: clientsKey });
            onDone(clientSecret);
        },
        onError: (error) => {
            toast.error(describeError(error));
        }
    });

    return (
        <form
            className={editing ? "mt-3 space-y-3 border-t pt-3" : "bg-card mb-4 space-y-3 rounded-md border p-3"}
            onSubmit={(event) => {
                event.preventDefault();
                save.mutate();
            }}
        >
            <Input
                placeholder="Client name"
                value={name}
                maxLength={120}
                required
                onChange={(event) => {
                    setName(event.target.value);
                }}
            />
            {editing ? null : (
                <fieldset>
                    <legend className="mb-1 text-xs font-medium">Client type</legend>
                    <div className="flex flex-wrap gap-4 text-sm">
                        <label className="flex items-center gap-1.5">
                            <input
                                type="radio"
                                name="client-kind"
                                checked={kind === "confidential"}
                                onChange={() => {
                                    setKind("confidential");
                                }}
                            />
                            Confidential (client secret or signed assertion)
                        </label>
                        <label className="flex items-center gap-1.5">
                            <input
                                type="radio"
                                name="client-kind"
                                checked={kind === "public"}
                                onChange={() => {
                                    setKind("public");
                                    setGrants(grants.filter((grant) => grant !== "client_credentials"));
                                }}
                            />
                            Public (no secret, PKCE only, authorization code)
                        </label>
                    </div>
                </fieldset>
            )}
            <textarea
                className="border-input bg-background w-full rounded-md border p-2 font-mono text-xs"
                rows={3}
                placeholder={"Redirect URIs, one per line (https or http://127.0.0.1:port)"}
                value={redirects}
                onChange={(event) => {
                    setRedirects(event.target.value);
                }}
            />
            {supportsOffline ? (
                <label className="bg-muted/40 flex items-center gap-2 rounded border px-2.5 py-2 text-xs">
                    <Checkbox
                        checked={offlineEnabled}
                        onCheckedChange={(checked) => {
                            const next = syncScopeSelection("offline_access", checked === true, grants, scopes);
                            setGrants(next.grants);
                            setScopes(next.scopes);
                        }}
                    />
                    <span>
                        <strong>Allow offline access</strong> (issue refresh tokens so users do not need to reauthenticate every 10 minutes)
                    </span>
                </label>
            ) : null}
            <fieldset>
                <legend className="mb-1 text-xs font-medium">Grants</legend>
                <div className="flex flex-wrap gap-3 text-sm">
                    {capabilities.grants
                        .filter((grant) => kind !== "public" || grant !== "client_credentials")
                        .map((grant) => (
                            <label key={grant} className="flex items-center gap-1.5">
                                <Checkbox
                                    checked={grants.includes(grant)}
                                    onCheckedChange={(checked) => {
                                        const next = syncGrantSelection(grant, checked === true, grants, scopes);
                                        setGrants(next.grants);
                                        setScopes(next.scopes);
                                    }}
                                />
                                <span className="font-mono text-xs">{grant}</span>
                                {grantLabels[grant] === undefined ? null : (
                                    <span className="text-muted-foreground text-xs">({grantLabels[grant]})</span>
                                )}
                            </label>
                        ))}
                </div>
            </fieldset>
            <fieldset>
                <legend className="mb-1 text-xs font-medium">Scopes</legend>
                <div className="flex flex-wrap gap-3 text-sm">
                    {capabilities.scopes.map((scope) => (
                        <label key={scope} className="flex items-center gap-1.5">
                            <Checkbox
                                checked={scopes.includes(scope)}
                                onCheckedChange={(checked) => {
                                    const next = syncScopeSelection(scope, checked === true, grants, scopes);
                                    setGrants(next.grants);
                                    setScopes(next.scopes);
                                }}
                            />
                            <span className="font-mono text-xs">{scope}</span>
                            {scopeLabels[scope] === undefined ? null : (
                                <span className="text-muted-foreground text-xs">({scopeLabels[scope]})</span>
                            )}
                        </label>
                    ))}
                </div>
            </fieldset>
            <div className="flex gap-2">
                <Button type="submit" disabled={save.isPending || name.trim() === "" || scopes.length === 0 || grants.length === 0}>
                    {save.isPending ? (editing ? "Saving…" : "Creating…") : editing ? "Save changes" : "Create client"}
                </Button>
                <Button type="button" variant="outline" onClick={onCancel}>
                    Cancel
                </Button>
            </div>
        </form>
    );
}

function KeysPanel({
    clientId,
    capabilities,
    onSecret
}: {
    readonly clientId: string;
    readonly capabilities: Capabilities;
    readonly onSecret: (label: string, value: string) => void;
}): ReactNode {
    const queryClient = useQueryClient();
    const path = `/integrations/clients/${encodeURIComponent(clientId)}/keys`;
    const queryKey = ["integration-keys", clientId] as const;
    const keys = useQuery({ queryKey, queryFn: () => request(path, keysSchema) });
    const [label, setLabel] = useState("");
    const refresh = (): Promise<void> => queryClient.invalidateQueries({ queryKey });
    const fail = (error: unknown): void => {
        toast.error(describeError(error));
    };
    const create = useMutation({
        mutationFn: () => request(path, createdKeySchema, { method: "POST", body: { label, scopes: capabilities.apiKeyScopes } }),
        onSuccess: async (result) => {
            setLabel("");
            onSecret("New API key", result.data.apiKey);
            await refresh();
        },
        onError: fail
    });
    const rotate = useMutation({
        mutationFn: (keyId: string) =>
            request(`${path}/${encodeURIComponent(keyId)}/rotate`, rotatedKeySchema, { method: "POST", body: {} }),
        onSuccess: async (result) => {
            onSecret("Replacement API key", result.data.apiKey);
            await refresh();
        },
        onError: fail
    });
    const revoke = useMutation({
        mutationFn: (keyId: string) => requestNoContent(`${path}/${encodeURIComponent(keyId)}/revoke`, { method: "POST", body: {} }),
        onSuccess: refresh,
        onError: fail
    });

    return (
        <div className="mt-3 border-t pt-3">
            <p className="mb-2 flex items-center gap-1.5 text-xs font-medium">
                <KeyRound className="size-3.5" /> API keys
            </p>
            {keys.isPending ? <LoadingRows rows={1} /> : null}
            {keys.isError ? <ErrorState error={keys.error} /> : null}
            <ul className="space-y-1.5">
                {keys.data?.data.map((key) => (
                    <li key={key.id} className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono">{key.prefix}…</span>
                        <span>{key.label}</span>
                        <span className="text-muted-foreground">expires {new Date(key.expiresAt).toLocaleDateString()}</span>
                        {key.revokedAt === null ? null : <Badge variant="outline">Revoked</Badge>}
                        {key.revokedAt === null ? (
                            <span className="ml-auto flex gap-1">
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={rotate.isPending}
                                    onClick={() => {
                                        rotate.mutate(key.id);
                                    }}
                                >
                                    <RotateCw className="size-3.5" /> Rotate
                                </Button>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={revoke.isPending}
                                    onClick={() => {
                                        revoke.mutate(key.id);
                                    }}
                                >
                                    <Trash2 className="size-3.5" /> Revoke
                                </Button>
                            </span>
                        ) : null}
                    </li>
                ))}
            </ul>
            <form
                className="mt-2 flex gap-2"
                onSubmit={(event) => {
                    event.preventDefault();
                    create.mutate();
                }}
            >
                <Input
                    placeholder="Key label"
                    value={label}
                    maxLength={80}
                    onChange={(event) => {
                        setLabel(event.target.value);
                    }}
                />
                <Button type="submit" size="sm" disabled={create.isPending || label.trim() === ""}>
                    <Plus className="size-3.5" /> New key
                </Button>
            </form>
        </div>
    );
}

function ClientsPanel({ capabilities, canManage }: { readonly capabilities: Capabilities; readonly canManage: boolean }): ReactNode {
    const queryClient = useQueryClient();
    const [secret, setSecret] = useState<{ label: string; value: string } | null>(null);
    const [creating, setCreating] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const clients = useQuery({ queryKey: clientsKey, queryFn: () => request("/integrations/clients", clientsSchema) });
    const revoke = useMutation({
        mutationFn: (id: string) =>
            requestNoContent(`/integrations/clients/${encodeURIComponent(id)}/revoke`, { method: "POST", body: {} }),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: clientsKey }),
        onError: (error) => {
            toast.error(describeError(error));
        }
    });
    const dismiss = useMutation({
        mutationFn: (id: string) =>
            requestNoContent(`/integrations/clients/${encodeURIComponent(id)}/dismiss`, { method: "POST", body: {} }),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: clientsKey }),
        onError: (error) => {
            toast.error(describeError(error));
        }
    });

    return (
        <>
            <PageHeader
                title="Developers"
                description={
                    capabilities.mode === "developer"
                        ? "Sandbox clients and API keys for testing your integration against the development API."
                        : "Integration clients and API keys for the external API."
                }
                actions={
                    <Button
                        onClick={() => {
                            setCreating(!creating);
                        }}
                    >
                        <Plus className="size-4" /> New client
                    </Button>
                }
            />
            {secret === null ? null : (
                <SecretNotice
                    label={secret.label}
                    value={secret.value}
                    onDismiss={() => {
                        setSecret(null);
                    }}
                />
            )}
            {creating ? (
                <ClientForm
                    capabilities={capabilities}
                    onDone={(clientSecret) => {
                        setCreating(false);
                        if (clientSecret !== null) {
                            setSecret({ label: "Client secret", value: clientSecret });
                        }
                    }}
                    onCancel={() => {
                        setCreating(false);
                    }}
                />
            ) : null}
            {clients.isPending ? <LoadingRows rows={3} /> : null}
            {clients.isError ? <ErrorState error={clients.error} /> : null}
            {clients.data?.data.length === 0 ? (
                <EmptyState title="No clients yet">Create a client to start using OIDC or API keys.</EmptyState>
            ) : null}
            <div className="space-y-3">
                {clients.data?.data.map((client) => (
                    <section key={client.id} className="bg-card rounded-md border p-3">
                        <div className="flex flex-wrap items-center gap-2">
                            <h2 className="text-sm font-semibold">{client.name}</h2>
                            {client.isSandbox ? <Badge variant="outline">Sandbox</Badge> : null}
                            {client.revokedAt === null ? null : <Badge variant="outline">Revoked</Badge>}
                            {canManage && client.revokedAt === null ? (
                                <span className="ml-auto flex gap-2">
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => {
                                            setEditingId(editingId === client.id ? null : client.id);
                                        }}
                                    >
                                        {editingId === client.id ? "Close" : "Edit"}
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={revoke.isPending}
                                        onClick={() => {
                                            revoke.mutate(client.id);
                                        }}
                                    >
                                        Revoke client
                                    </Button>
                                </span>
                            ) : canManage ? (
                                <Button
                                    className="ml-auto"
                                    size="sm"
                                    variant="outline"
                                    disabled={dismiss.isPending}
                                    onClick={() => {
                                        dismiss.mutate(client.id);
                                    }}
                                >
                                    Dismiss
                                </Button>
                            ) : null}
                        </div>
                        <p className="text-muted-foreground mt-1 font-mono text-xs">client_id: {client.clientId}</p>
                        <p className="text-muted-foreground text-xs">Type: {client.kind}</p>
                        <p className="text-muted-foreground mt-1 text-xs">Scopes: {client.allowedScopes.join(", ") || "none"}</p>
                        <p className="text-muted-foreground text-xs">Grants: {client.allowedGrants.join(", ")}</p>
                        {client.redirectUris.length > 0 ? (
                            <p className="text-muted-foreground text-xs break-all">Redirects: {client.redirectUris.join(", ")}</p>
                        ) : null}
                        {canManage && editingId === client.id && client.revokedAt === null ? (
                            <ClientForm
                                capabilities={capabilities}
                                client={client}
                                onDone={() => {
                                    setEditingId(null);
                                }}
                                onCancel={() => {
                                    setEditingId(null);
                                }}
                            />
                        ) : null}
                        {client.revokedAt === null ? (
                            <KeysPanel
                                clientId={client.id}
                                capabilities={capabilities}
                                onSecret={(label, value) => {
                                    setSecret({ label, value });
                                }}
                            />
                        ) : null}
                    </section>
                ))}
            </div>
        </>
    );
}

export function DevelopersView(): ReactNode {
    const { user, isLoading } = useSession();
    const allowed = user !== null && (user.role === Role.ExternalDeveloper || hasAtLeast(user, Role.Admin));
    const capabilities = useQuery({
        queryKey: ["integration-capabilities"],
        queryFn: () => request("/integrations/capabilities", capabilitiesSchema),
        enabled: allowed
    });

    if (isLoading) {
        return <LoadingRows rows={3} />;
    }
    if (user === null) {
        return <SignInPrompt message="Sign in to manage integrations." />;
    }
    if (!allowed) {
        return <EmptyState title="Not available">This area is for External Developers and administrators.</EmptyState>;
    }
    if (capabilities.isPending) {
        return <LoadingRows rows={3} />;
    }
    if (capabilities.isError) {
        return <ErrorState error={capabilities.error} />;
    }
    return <ClientsPanel capabilities={capabilities.data.data} canManage={allowed} />;
}
