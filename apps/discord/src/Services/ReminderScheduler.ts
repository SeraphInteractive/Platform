import type { Client } from "discord.js";
import type { Logger } from "pino";
import { Accent, card } from "../Discord/Ui.js";
import type { ReminderStore } from "../State/ReminderStore.js";

export class ReminderScheduler {
    private timer: ReturnType<typeof setTimeout> | null = null;
    private running = false;

    public constructor(
        private readonly client: Client,
        private readonly store: ReminderStore,
        private readonly logger: Logger
    ) {}

    public start(): void {
        this.running = true;
        this.schedule();
    }

    public stop(): void {
        this.running = false;
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
    }

    public reschedule(): void {
        if (this.running) {
            this.schedule();
        }
    }

    private schedule(): void {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }

        const next = this.store.nextFireAt();
        if (next === null) {
            return;
        }

        const rawDelay = next.getTime() - Date.now();
        // cap at 32-bit signed integer limit (24.8 days) so node does not overflow to 1ms busy loop
        const maxTimeoutMs = 2_147_483_647;
        const delay = Math.min(Math.max(rawDelay, 1_000), maxTimeoutMs);
        this.timer = setTimeout(() => {
            void this.fire();
        }, delay);
    }

    private async fire(): Promise<void> {
        this.timer = null;
        const fired = this.store.drain();

        for (const reminder of fired) {
            try {
                const user = await this.client.users.fetch(reminder.userId);
                await user.send(card(Accent.Cyan, ["## Reminder", reminder.message]));
            } catch (error: unknown) {
                this.logger.warn({ err: error, userId: reminder.userId, reminderId: reminder.id }, "failed to DM reminder");
            }
        }

        if (this.running) {
            this.schedule();
        }
    }
}
