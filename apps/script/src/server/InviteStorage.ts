import "server-only";

export interface StudioInvite {
    id: string;
    targetId: string;
    discordId: string;
    username: string;
    avatarUrl?: string | null;
    invitedBy: string;
    invitedAt: string;
    role: "editor" | "viewer";
    status: "pending" | "accepted";
    acceptedAt?: string | null;
    scriptId?: string | null;
    scriptTitle?: string | null;
}

export class InviteStorageError extends Error {
    public constructor(
        message: string,
        public readonly status: number
    ) {
        super(message);
        this.name = "InviteStorageError";
    }
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function isUuid(value: string | null | undefined): value is string {
    return typeof value === "string" && uuidPattern.test(value);
}

function serviceEndpoint(path: string): { url: string; token: string } {
    const baseUrl = process.env.API_INTERNAL_URL;
    const token = process.env.SERVICE_TOKEN;
    if (!baseUrl || !token) {
        throw new InviteStorageError("Invite storage requires API_INTERNAL_URL and SERVICE_TOKEN.", 503);
    }
    return { url: `${baseUrl.replace(/\/$/u, "")}/api/v1${path}`, token };
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T | null> {
    const { url, token } = serviceEndpoint(path);
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
    }
    const response = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store"
    });
    if (response.status === 404) {
        return null;
    }
    if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new InviteStorageError(
            `Invite storage request ${method} ${path} failed with ${response.status}: ${detail.slice(0, 300)}`,
            response.status
        );
    }
    const payload = (await response.json()) as { data: T };
    return payload.data;
}

function normalizeInvite(invite: StudioInvite): StudioInvite {
    return { ...invite, status: invite.status === "accepted" ? "accepted" : "pending" };
}

function matchesUser(invite: StudioInvite, userId?: string | null, discordId?: string | null): boolean {
    return Boolean(
        (userId && (invite.targetId === userId || invite.id === userId)) ||
        (discordId && (invite.discordId === discordId || invite.targetId === discordId))
    );
}

function appliesToScript(invite: StudioInvite, scriptId?: string | null): boolean {
    return !scriptId || !invite.scriptId || invite.scriptId === scriptId;
}

export async function getInvites(scriptId?: string | null): Promise<StudioInvite[]> {
    const invites = (await request<StudioInvite[]>("GET", "/studio-invites")) ?? [];
    return invites.map(normalizeInvite).filter((invite) => appliesToScript(invite, scriptId));
}

export async function getInvitesForUser(userId?: string | null, discordId?: string | null): Promise<StudioInvite[]> {
    if (!userId && !discordId) {
        return [];
    }
    const query = new URLSearchParams();
    if (userId) {
        query.set("userId", userId);
    }
    if (discordId) {
        query.set("discordId", discordId);
    }
    const invites = (await request<StudioInvite[]>("GET", `/studio-invites/for-user?${query.toString()}`)) ?? [];
    return invites.map(normalizeInvite).filter((invite) => matchesUser(invite, userId, discordId));
}

export async function saveInvite(invite: StudioInvite): Promise<StudioInvite> {
    const saved = await request<StudioInvite>("PUT", `/studio-invites/${encodeURIComponent(invite.id)}`, {
        targetId: invite.targetId,
        discordId: invite.discordId,
        username: invite.username,
        avatarUrl: invite.avatarUrl ?? null,
        invitedBy: invite.invitedBy,
        invitedAt: invite.invitedAt,
        role: invite.role,
        status: invite.status,
        acceptedAt: invite.acceptedAt ?? null,
        scriptId: invite.scriptId ?? null,
        scriptTitle: invite.scriptTitle ?? null
    });
    if (saved === null) {
        throw new InviteStorageError("The screenplay for this invite no longer exists.", 404);
    }
    return normalizeInvite(saved);
}

export async function acceptInvite(inviteId: string, userId?: string | null, discordId?: string | null): Promise<StudioInvite | null> {
    const accepted = await request<StudioInvite>("POST", `/studio-invites/${encodeURIComponent(inviteId)}/accept`, {
        userId: userId || null,
        discordId: discordId || null
    });
    return accepted === null ? null : normalizeInvite(accepted);
}

export interface InviteRecipient {
    readonly userId?: string | null;
    readonly discordId?: string | null;
}

export async function removeInvite(idOrTargetId: string, scriptId?: string | null, recipient?: InviteRecipient): Promise<boolean> {
    if (scriptId && !isUuid(scriptId)) {
        return false;
    }
    const recipientPayload =
        recipient === undefined
            ? undefined
            : {
                  userId: recipient.userId || null,
                  discordId: recipient.discordId || null
              };
    if (recipientPayload !== undefined && recipientPayload.userId === null && recipientPayload.discordId === null) {
        return false;
    }
    const result = await request<{ removed: boolean }>("DELETE", "/studio-invites", {
        target: idOrTargetId,
        scriptId: scriptId || null,
        ...(recipientPayload === undefined ? {} : { recipient: recipientPayload })
    });
    return result?.removed ?? false;
}

export function pendingInvitesIn(
    invites: readonly StudioInvite[],
    userId?: string | null,
    discordId?: string | null,
    scriptId?: string | null
): StudioInvite[] {
    if (!userId && !discordId) {
        return [];
    }
    return invites.filter(
        (invite) => invite.status === "pending" && matchesUser(invite, userId, discordId) && appliesToScript(invite, scriptId)
    );
}

export function acceptedInvitesIn(invites: readonly StudioInvite[], userId?: string | null, discordId?: string | null): StudioInvite[] {
    if (!userId && !discordId) {
        return [];
    }
    return invites.filter((invite) => invite.status === "accepted" && matchesUser(invite, userId, discordId));
}

export function isUserInvitedIn(
    invites: readonly StudioInvite[],
    userId?: string | null,
    discordId?: string | null,
    scriptId?: string | null,
    onlyAccepted = true
): boolean {
    if (!userId && !discordId) {
        return false;
    }
    return invites.some(
        (invite) =>
            (!onlyAccepted || invite.status === "accepted") && matchesUser(invite, userId, discordId) && appliesToScript(invite, scriptId)
    );
}

export function invitedScriptIdsIn(
    invites: readonly StudioInvite[],
    userId?: string | null,
    discordId?: string | null,
    onlyAccepted = true
): string[] {
    if (!userId && !discordId) {
        return [];
    }
    const scriptIds = new Set<string>();
    for (const invite of invites) {
        if ((!onlyAccepted || invite.status === "accepted") && matchesUser(invite, userId, discordId)) {
            scriptIds.add(invite.scriptId || "*");
        }
    }
    return Array.from(scriptIds);
}

export function inviteRoleIn(
    invites: readonly StudioInvite[],
    userId?: string | null,
    discordId?: string | null,
    scriptId?: string | null
): "editor" | "viewer" | null {
    if (!userId && !discordId) {
        return null;
    }
    const invite = invites.find(
        (item) => item.status === "accepted" && matchesUser(item, userId, discordId) && appliesToScript(item, scriptId)
    );
    return invite?.role ?? null;
}

export async function getPendingInvitesForUser(
    userId?: string | null,
    discordId?: string | null,
    scriptId?: string | null
): Promise<StudioInvite[]> {
    return pendingInvitesIn(await getInvitesForUser(userId, discordId), userId, discordId, scriptId);
}

export async function isUserInvited(
    userId?: string | null,
    discordId?: string | null,
    scriptId?: string | null,
    onlyAccepted = true
): Promise<boolean> {
    return isUserInvitedIn(await getInvitesForUser(userId, discordId), userId, discordId, scriptId, onlyAccepted);
}

export async function getUserInvitedScriptIds(userId?: string | null, discordId?: string | null, onlyAccepted = true): Promise<string[]> {
    return invitedScriptIdsIn(await getInvitesForUser(userId, discordId), userId, discordId, onlyAccepted);
}

export async function getUserInviteRole(
    userId?: string | null,
    discordId?: string | null,
    scriptId?: string | null
): Promise<"editor" | "viewer" | null> {
    return inviteRoleIn(await getInvitesForUser(userId, discordId), userId, discordId, scriptId);
}

export async function getAcceptedInvitesForUser(userId?: string | null, discordId?: string | null): Promise<StudioInvite[]> {
    return acceptedInvitesIn(await getInvitesForUser(userId, discordId), userId, discordId);
}
