import { ReviewDecision, TaskStatus } from "../../Domain/Enums.js";
import { NotificationType, type NotificationInput, type Notifier } from "../../Infrastructure/Notifications/Notification.js";

export interface ShotChangeEvent {
    readonly type: "task.status_changed" | "task.updated";
    readonly taskId: string;
    readonly from: string | null;
    readonly to: string | null;
}

export type ShotChangeHandler = (event: ShotChangeEvent) => Promise<void>;

function statusChange(taskId: string, from: string, to: string): ShotChangeEvent {
    return { type: "task.status_changed", taskId, from, to };
}

export function shotChangeOf(notification: NotificationInput): ShotChangeEvent | null {
    switch (notification.type) {
        case NotificationType.ShotClaimed:
            return statusChange(notification.shot.id, "available", "claimed");
        case NotificationType.ShotReleased:
        case NotificationType.ShotExpired:
            return statusChange(notification.shot.id, "claimed", "available");
        case NotificationType.SubmissionCreated:
            return statusChange(notification.shot.id, "claimed", "submitted");
        case NotificationType.SubmissionReviewed:
            return statusChange(
                notification.shot.id,
                TaskStatus.Submitted,
                notification.decision === ReviewDecision.Approved ? TaskStatus.Approved : TaskStatus.Retake
            );
        case NotificationType.ShotUpdated:
            return { type: "task.updated", taskId: notification.shot.id, from: null, to: null };
        default:
            return null;
    }
}

/**
 * Forwards every notification to the real notifier and mirrors shot lifecycle events to the external webhook outbox,
 * so web, Discord and API driven changes all reach subscribers through one path.
 */
export class ExternalEventTap implements Notifier {
    private handler: ShotChangeHandler | null = null;
    private readonly pending = new Set<Promise<void>>();

    public constructor(private readonly inner: Notifier) {}

    public bind(handler: ShotChangeHandler): void {
        this.handler = handler;
    }

    public notify(notification: NotificationInput): void {
        this.inner.notify(notification);
        const handler = this.handler;
        const event = shotChangeOf(notification);
        if (handler === null || event === null) {
            return;
        }
        const task: Promise<void> = handler(event)
            .catch(() => undefined)
            .finally(() => {
                this.pending.delete(task);
            });
        this.pending.add(task);
    }

    /** Resolves once every event captured so far is in the outbox. */
    public async settle(): Promise<void> {
        while (this.pending.size > 0) {
            await Promise.allSettled([...this.pending]);
        }
    }
}
