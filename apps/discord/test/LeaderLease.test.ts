import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadBotConfiguration } from "../src/Configuration/BotConfiguration.js";
import { LeaderLease, leaseHolderFrom, type LeaseClient } from "../src/Services/LeaderLease.js";

class FakeLeaseClient implements LeaseClient {
    public holder: string | null = null;
    public failing = false;
    public releases = 0;

    public acquireLease(_name: string, holder: string): Promise<boolean> {
        if (this.failing) {
            return Promise.reject(new Error("unreachable"));
        }
        if (this.holder !== null && this.holder !== holder) {
            return Promise.resolve(false);
        }
        this.holder = holder;
        return Promise.resolve(true);
    }

    public releaseLease(_name: string, holder: string): Promise<void> {
        if (this.holder === holder) {
            this.holder = null;
        }
        this.releases++;
        return Promise.resolve();
    }
}

describe("LeaderLease", () => {
    const logger = pino({ level: "silent" });
    let client: FakeLeaseClient;

    beforeEach(() => {
        vi.useFakeTimers();
        client = new FakeLeaseClient();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("acquires leadership immediately when the lease is free", async () => {
        const lease = new LeaderLease(client, { name: "discord-bot", holder: "pod-a", ttlSeconds: 15 }, logger, vi.fn());
        await lease.acquire();
        expect(lease.isLeader).toBe(true);
        expect(client.holder).toBe("pod-a");
        await lease.release();
        expect(client.holder).toBeNull();
    });

    it("stands by until the current leader releases", async () => {
        client.holder = "pod-a";
        const lease = new LeaderLease(client, { name: "discord-bot", holder: "pod-b", ttlSeconds: 15, retryMs: 1_000 }, logger, vi.fn());
        const acquired = lease.acquire();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(lease.isLeader).toBe(false);
        client.holder = null;
        await vi.advanceTimersByTimeAsync(1_000);
        await acquired;
        expect(lease.isLeader).toBe(true);
        expect(client.holder).toBe("pod-b");
        await lease.release();
    });

    it("gives up leadership as soon as another instance holds the lease", async () => {
        const onLost = vi.fn();
        const lease = new LeaderLease(client, { name: "discord-bot", holder: "pod-a", ttlSeconds: 15 }, logger, onLost);
        await lease.acquire();
        client.holder = "pod-b";
        await vi.advanceTimersByTimeAsync(5_000);
        expect(onLost).toHaveBeenCalledOnce();
        expect(lease.isLeader).toBe(false);
    });

    it("tolerates renewal failures shorter than the lease and exits once it expires", async () => {
        const onLost = vi.fn();
        const lease = new LeaderLease(client, { name: "discord-bot", holder: "pod-a", ttlSeconds: 15 }, logger, onLost);
        await lease.acquire();
        client.failing = true;
        await vi.advanceTimersByTimeAsync(10_000);
        expect(onLost).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(onLost).toHaveBeenCalledOnce();
    });

    it("does not release a lease it never held", async () => {
        const lease = new LeaderLease(client, { name: "discord-bot", holder: "pod-a", ttlSeconds: 15 }, logger, vi.fn());
        await lease.release();
        expect(client.releases).toBe(0);
    });

    it("derives a unique, valid holder from the pod name", () => {
        const first = leaseHolderFrom("platform-discord-7d9f8 b");
        const second = leaseHolderFrom("platform-discord-7d9f8 b");
        expect(first).toMatch(/^platform-discord-7d9f8-b-[0-9a-f]{8}$/u);
        expect(first).not.toBe(second);
        expect(leaseHolderFrom(undefined)).toMatch(/^[A-Za-z0-9._-]{1,128}$/u);
    });

    it("reads the lease duration from the environment", () => {
        const base = {
            DISCORD_BOT_TOKEN: "x".repeat(60),
            DISCORD_CLIENT_ID: "100000000000000000",
            DISCORD_GUILD_ID: "100000000000000001",
            API_BASE_URL: "http://api:3333/api/v1",
            SERVICE_TOKEN: "s".repeat(40),
            WEB_APP_URL: "https://app.example.test"
        };
        expect(loadBotConfiguration(base).leaderLeaseSeconds).toBe(15);
        expect(loadBotConfiguration({ ...base, DISCORD_LEADER_LEASE_SECONDS: "30" }).leaderLeaseSeconds).toBe(30);
        expect(() => loadBotConfiguration({ ...base, DISCORD_LEADER_LEASE_SECONDS: "2" })).toThrow(/DISCORD_LEADER_LEASE_SECONDS/u);
    });
});
