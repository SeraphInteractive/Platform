import type { CaptchaVerifier } from "../../src/Infrastructure/Captcha/CaptchaVerifier.js";
import type { EmailMessage, EmailSender } from "../../src/Infrastructure/Email/EmailSender.js";
import type { MailDomainChecker } from "../../src/Infrastructure/Email/MailDomainChecker.js";
import type { NotificationInput } from "../../src/Infrastructure/Notifications/Notification.js";
import { StreamNotifier } from "../../src/Infrastructure/Notifications/NotificationLog.js";
import { DiscordOAuthError, type DiscordOAuthClient, type DiscordProfile } from "../../src/Infrastructure/Discord/DiscordOAuthClient.js";
import { PresenceStatus, type PresenceProvider } from "../../src/Infrastructure/Discord/PresenceProvider.js";
import {
    StorageBucket,
    type MultipartUploadSession,
    type ObjectStorage,
    type PresignedUpload,
    type StoredObjectMetadata
} from "../../src/Infrastructure/Storage/ObjectStorage.js";

export class FakeDiscordOAuthClient implements DiscordOAuthClient {
    private readonly profiles = new Map<string, DiscordProfile>();

    public register(code: string, profile: DiscordProfile): void {
        this.profiles.set(code, profile);
    }

    public buildAuthorizeUrl(state: string): string {
        return `https://discord.com/oauth2/authorize?state=${encodeURIComponent(state)}`;
    }

    public exchangeCode(code: string): Promise<string> {
        if (!this.profiles.has(code)) {
            return Promise.reject(new DiscordOAuthError("invalid code", 400));
        }
        return Promise.resolve(`access-${code}`);
    }

    public fetchProfile(accessToken: string): Promise<DiscordProfile> {
        const profile = this.profiles.get(accessToken.replace(/^access-/u, ""));
        return profile === undefined ? Promise.reject(new DiscordOAuthError("invalid token", 401)) : Promise.resolve(profile);
    }
}

export class FakePresenceProvider implements PresenceProvider {
    public getPresence(discordIds: readonly string[]): Promise<Record<string, PresenceStatus>> {
        return Promise.resolve(Object.fromEntries(discordIds.map((id) => [id, PresenceStatus.Online])));
    }
}

export class FakeObjectStorage implements ObjectStorage {
    private readonly objects = new Map<string, StoredObjectMetadata>();
    private readonly buffers = new Map<string, Buffer>();

    public isEnabled(): boolean {
        return true;
    }

    public createUpload(bucket: StorageBucket, key: string, contentType: string, sizeBytes: number): Promise<PresignedUpload> {
        return Promise.resolve({
            method: "PUT",
            url: `https://storage.test/${bucket}/${key}?signature=fake`,
            headers: { "Content-Type": contentType, "Content-Length": String(sizeBytes) },
            key,
            expiresAt: new Date(Date.now() + 900_000)
        });
    }

    public store(bucket: StorageBucket, key: string, sizeBytes: number, contentType: string, data?: Buffer): void {
        this.objects.set(`${bucket}:${key}`, { sizeBytes, contentType });
        if (data !== undefined) {
            this.buffers.set(`${bucket}:${key}`, data);
        } else {
            let defaultBuf: Buffer;
            if (contentType === "image/png") {
                defaultBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
            } else if (contentType === "image/jpeg") {
                defaultBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]);
            } else if (contentType === "video/webm") {
                defaultBuf = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x00]);
            } else if (key.endsWith(".blend")) {
                defaultBuf = Buffer.from("BLENDER_v300_dummy_test_project");
            } else {
                defaultBuf = Buffer.from("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00");
            }
            this.buffers.set(`${bucket}:${key}`, defaultBuf);
        }
    }

    public getMetadata(bucket: StorageBucket, key: string): Promise<StoredObjectMetadata | null> {
        return Promise.resolve(this.objects.get(`${bucket}:${key}`) ?? null);
    }

    public getObject(bucket: StorageBucket, key: string, maxBytes?: number): Promise<Buffer | null> {
        const buf = this.buffers.get(`${bucket}:${key}`);
        if (buf === undefined) {
            return Promise.resolve(null);
        }
        return Promise.resolve(maxBytes !== undefined && maxBytes > 0 ? buf.subarray(0, maxBytes) : buf);
    }

    public putObject(bucket: StorageBucket, key: string, data: Buffer, contentType: string): Promise<void> {
        this.store(bucket, key, data.byteLength, contentType, data);
        return Promise.resolve();
    }

    public createDownloadUrl(bucket: StorageBucket, key: string, downloadFilename?: string): Promise<string> {
        const suffix = downloadFilename ? `&filename=${encodeURIComponent(downloadFilename)}` : "";
        return Promise.resolve(`https://storage.test/${bucket}/${key}?download=1${suffix}`);
    }

    public createMultipartUpload(
        bucket: StorageBucket,
        key: string,
        _contentType: string,
        totalSizeBytes: number,
        partSizeBytes: number
    ): Promise<MultipartUploadSession> {
        const count = Math.max(1, Math.ceil(totalSizeBytes / partSizeBytes));
        const parts = Array.from({ length: count }, (_, idx) => ({
            partNumber: idx + 1,
            url: `https://storage.test/${bucket}/${key}?partNumber=${idx + 1}&uploadId=mp-1`,
            sizeBytes: Math.min(partSizeBytes, totalSizeBytes - idx * partSizeBytes)
        }));
        return Promise.resolve({
            uploadId: "mp-1",
            key,
            expiresAt: new Date(Date.now() + 1_800_000),
            parts
        });
    }

    public completeMultipartUpload(bucket: StorageBucket, key: string): Promise<void> {
        if (!this.objects.has(`${bucket}:${key}`)) {
            this.store(bucket, key, 1024, "application/octet-stream");
        }
        return Promise.resolve();
    }

    public abortMultipartUpload(): Promise<void> {
        return Promise.resolve();
    }

    public getPublicUrl(bucket: StorageBucket, key: string): string | null {
        return `https://media.test/${bucket}/${key}`;
    }

    public deleteObject(bucket: StorageBucket, key: string): Promise<void> {
        this.objects.delete(`${bucket}:${key}`);
        this.buffers.delete(`${bucket}:${key}`);
        return Promise.resolve();
    }

    public moveObject(bucket: StorageBucket, sourceKey: string, destinationKey: string): Promise<void> {
        const meta = this.objects.get(`${bucket}:${sourceKey}`);
        if (meta !== undefined) {
            this.objects.delete(`${bucket}:${sourceKey}`);
            this.objects.set(`${bucket}:${destinationKey}`, meta);
        }
        const buf = this.buffers.get(`${bucket}:${sourceKey}`);
        if (buf !== undefined) {
            this.buffers.delete(`${bucket}:${sourceKey}`);
            this.buffers.set(`${bucket}:${destinationKey}`, buf);
        }
        return Promise.resolve();
    }

    public getStorageUsage(): Promise<{ usedBytes: number; availableBytes: number | null }> {
        let total = 0;
        for (const meta of this.objects.values()) {
            total += meta.sizeBytes;
        }
        return Promise.resolve({ usedBytes: total, availableBytes: 1024 * 1024 * 1024 });
    }

    public getVaultFolderUrl(bucket: StorageBucket, folderPath: string): string | null {
        if (bucket !== StorageBucket.Deliverables) {
            return null;
        }
        const clean = folderPath.replace(/^\/+/u, "").replace(/\/+$/u, "");
        const encoded = clean
            .split("/")
            .map((seg) => encodeURIComponent(seg))
            .join("/");
        return `https://vault.test/apps/files/folders?dir=/${encoded}`;
    }
}

export class RecordingNotifier extends StreamNotifier {
    public readonly notifications: NotificationInput[] = [];

    public override notify(notification: NotificationInput): void {
        this.notifications.push(notification);
        super.notify(notification);
    }
}

export const passingCaptchaToken = "captcha-pass";

export class FakeCaptchaVerifier implements CaptchaVerifier {
    public verify(token: string): Promise<boolean> {
        return Promise.resolve(token === passingCaptchaToken);
    }
}

export class FakeMailDomainChecker implements MailDomainChecker {
    public acceptsMail(domain: string): Promise<boolean> {
        return Promise.resolve(!domain.endsWith(".invalid"));
    }
}

export class RecordingEmailSender implements EmailSender {
    public readonly messages: EmailMessage[] = [];

    public isEnabled(): boolean {
        return true;
    }

    public send(message: EmailMessage): Promise<void> {
        this.messages.push(message);
        return Promise.resolve();
    }

    public lastCode(): string | null {
        return /\d{6}/u.exec(this.messages.at(-1)?.text ?? "")?.[0] ?? null;
    }
}
