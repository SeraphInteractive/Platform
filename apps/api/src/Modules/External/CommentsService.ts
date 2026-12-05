import { and, eq, sql, type SQL } from "drizzle-orm";
import { NotFoundError } from "../../Common/Errors/ApplicationError.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import { taskComments, type ShotRecord, type TaskCommentRecord, type TaskPreviewRecord } from "../../Infrastructure/Database/Schema.js";
import { insertComment, type OnBehalfOfInput } from "./CommentRecords.js";
import type { CursorCodec } from "./Cursor.js";
import { pageOf, type Paged } from "./ExternalHttp.js";
import type { CommentView, ExternalPresenter } from "./ExternalPresenter.js";
import type { ExternalPrincipal } from "./ExternalTypes.js";
import type { TasksService } from "./TasksService.js";
import type { UploadsService } from "./UploadsService.js";
import type { WebhooksService } from "./WebhooksService.js";

export interface CommentListQuery {
    readonly limit: number;
    readonly cursor?: string | undefined;
    readonly createdSince?: Date | undefined;
}

export interface CreateCommentInput {
    readonly body: string;
    readonly attachmentUploadIds?: readonly string[] | undefined;
    readonly onBehalfOf?: OnBehalfOfInput | undefined;
}

export class CommentsService {
    public constructor(
        private readonly database: Database,
        private readonly presenter: ExternalPresenter,
        private readonly tasks: TasksService,
        private readonly uploads: UploadsService,
        private readonly cursors: CursorCodec,
        private readonly webhooks: WebhooksService
    ) {}

    public async list(principal: ExternalPrincipal, reference: string, query: CommentListQuery): Promise<Paged<CommentView>> {
        const shot = await this.tasks.requireShot(principal, reference);
        const bind = `comments|${principal.principalKey}|${shot.id}|${query.createdSince?.toISOString() ?? ""}`;
        const after = query.cursor === undefined ? null : this.cursors.decode<[string, string]>(query.cursor, bind);
        const keyText = sql<string>`to_char(${taskComments.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
        const conditions: (SQL | undefined)[] = [
            eq(taskComments.shotId, shot.id),
            query.createdSince === undefined
                ? undefined
                : sql`${taskComments.createdAt} >= ${query.createdSince.toISOString()}::timestamptz`,
            after === null
                ? undefined
                : sql`(${taskComments.createdAt}, ${taskComments.id}) > (${after[0]}::timestamptz, ${after[1]}::uuid)`
        ];
        const rows = await this.database
            .select({ row: taskComments, at: keyText })
            .from(taskComments)
            .where(and(...conditions))
            .orderBy(taskComments.createdAt, taskComments.id)
            .limit(query.limit + 1);
        const views = await this.presenter.comments(rows.map((entry) => entry.row));
        const atById = new Map(rows.map((entry) => [entry.row.id, entry.at]));
        return pageOf(views, query.limit, (view) => this.cursors.encode([atById.get(view.id) ?? view.createdAt, view.id], bind));
    }

    public async get(principal: ExternalPrincipal, reference: string, commentId: string): Promise<CommentView> {
        const shot = await this.tasks.requireShot(principal, reference);
        const [row] = await this.database
            .select()
            .from(taskComments)
            .where(and(eq(taskComments.id, commentId), eq(taskComments.shotId, shot.id)))
            .limit(1);
        const [view] = row === undefined ? [] : await this.presenter.comments([row]);
        if (view === undefined) {
            throw new NotFoundError("Comment");
        }
        return view;
    }

    public async create(
        principal: ExternalPrincipal,
        reference: string,
        input: CreateCommentInput
    ): Promise<{ view: CommentView; shot: ShotRecord }> {
        const shot = await this.tasks.requireShot(principal, reference);
        const prepared = await this.uploads.prepareAttachments(principal, shot, input.attachmentUploadIds ?? []);
        let created: { comment: TaskCommentRecord; previews: TaskPreviewRecord[] };
        try {
            created = await this.database.transaction(async (transaction) => {
                const comment = await insertComment(transaction, principal, shot.id, input.body, input.onBehalfOf);
                const previews = await this.uploads.commitAttachments(transaction, principal, shot, prepared, comment, input.onBehalfOf);
                return { comment, previews };
            });
        } catch (error: unknown) {
            await this.uploads.rollbackAttachments(prepared);
            throw error;
        }
        const [view] = await this.presenter.comments([created.comment]);
        if (view === undefined) {
            throw new NotFoundError("Comment");
        }
        const task = await this.presenter.summary(shot.id);
        await this.webhooks
            .emit("comment.created", shot, {
                task,
                comment: {
                    id: view.id,
                    body: view.body,
                    author: view.author,
                    attachmentCount: view.attachments.length,
                    createdAt: view.createdAt
                }
            })
            .catch(() => undefined);
        for (const preview of created.previews) {
            await this.uploads.announce(shot, preview, created.comment);
        }
        return { view, shot };
    }
}
