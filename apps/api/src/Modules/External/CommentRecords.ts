import type { Transaction } from "../../Infrastructure/Database/Database.js";
import { taskComments, type TaskCommentRecord } from "../../Infrastructure/Database/Schema.js";
import type { ExternalPrincipal } from "./ExternalTypes.js";

export interface OnBehalfOfInput {
    readonly externalId: string;
    readonly displayName: string;
}

export function authorColumnsOf(
    principal: ExternalPrincipal,
    onBehalfOf: OnBehalfOfInput | undefined | null
): {
    authorUserId: string | null;
    authorClientId: string;
    authorName: string;
    onBehalfOfExternalId: string | null;
    onBehalfOfName: string | null;
} {
    return {
        authorUserId: principal.user?.id ?? null,
        authorClientId: principal.client.id,
        authorName: (principal.user?.discordUsername ?? principal.client.name).slice(0, 80),
        onBehalfOfExternalId: onBehalfOf?.externalId ?? null,
        onBehalfOfName: onBehalfOf?.displayName ?? null
    };
}

export async function insertComment(
    transaction: Transaction,
    principal: ExternalPrincipal,
    shotId: string,
    body: string,
    onBehalfOf: OnBehalfOfInput | undefined
): Promise<TaskCommentRecord> {
    const [comment] = await transaction
        .insert(taskComments)
        .values({ shotId, body, source: "external", ...authorColumnsOf(principal, onBehalfOf) })
        .returning();
    if (comment === undefined) {
        throw new Error("Comment insert returned no row.");
    }
    return comment;
}
