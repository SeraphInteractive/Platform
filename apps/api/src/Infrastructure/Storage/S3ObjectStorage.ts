import { createHash } from "node:crypto";
import {
    AbortMultipartUploadCommand,
    CompleteMultipartUploadCommand,
    CopyObjectCommand,
    CreateMultipartUploadCommand,
    DeleteObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    NotFound,
    PutObjectCommand,
    S3Client,
    S3ServiceException,
    UploadPartCommand
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { StorageConfiguration } from "../../Configuration/ApplicationConfiguration.js";
import { ServiceUnavailableError } from "../../Common/Errors/ApplicationError.js";
import {
    StorageBucket,
    type CompletedMultipartPart,
    type MultipartUploadPartUrl,
    type MultipartUploadSession,
    type ObjectStorage,
    type PresignedUpload,
    type StoredObjectMetadata
} from "./ObjectStorage.js";

// reduce presigned upload ttl to 2 minutes to limit interception/replay window
const uploadUrlTtlSeconds = 120;
const downloadUrlTtlSeconds = 60 * 60;

export class S3ObjectStorage implements ObjectStorage {
    private readonly client: S3Client | null;
    private readonly buckets: ReadonlyMap<StorageBucket, string>;

    public constructor(private readonly configuration: StorageConfiguration) {
        const buckets = new Map<StorageBucket, string>();
        if (configuration.deliverablesBucket !== undefined) {
            buckets.set(StorageBucket.Deliverables, configuration.deliverablesBucket);
        }
        if (configuration.mediaBucket !== undefined && configuration.mediaPublicUrl !== undefined) {
            buckets.set(StorageBucket.Media, configuration.mediaBucket);
        }
        this.buckets = buckets;
        this.client =
            configuration.accessKeyId !== undefined && configuration.secretAccessKey !== undefined && buckets.size > 0
                ? new S3Client({
                      region: configuration.region,
                      endpoint: configuration.endpoint,
                      forcePathStyle: configuration.endpoint !== undefined,
                      credentials: { accessKeyId: configuration.accessKeyId, secretAccessKey: configuration.secretAccessKey }
                  })
                : null;
    }

    public isEnabled(bucket: StorageBucket): boolean {
        return this.client !== null && this.buckets.has(bucket);
    }

    public async createUpload(bucket: StorageBucket, key: string, contentType: string, sizeBytes: number): Promise<PresignedUpload> {
        const { client, name } = this.resolve(bucket);
        const command = new PutObjectCommand({ Bucket: name, Key: key, ContentType: contentType, ContentLength: sizeBytes });
        const url = await getSignedUrl(client, command, {
            expiresIn: uploadUrlTtlSeconds,
            signableHeaders: new Set(["content-type", "content-length"])
        });
        return {
            method: "PUT",
            url,
            headers: { "Content-Type": contentType, "Content-Length": String(sizeBytes) },
            key,
            expiresAt: new Date(Date.now() + uploadUrlTtlSeconds * 1000)
        };
    }

    public async getMetadata(bucket: StorageBucket, key: string): Promise<StoredObjectMetadata | null> {
        const { client, name } = this.resolve(bucket);
        try {
            const result = await client.send(new HeadObjectCommand({ Bucket: name, Key: key }));
            return { sizeBytes: result.ContentLength ?? 0, contentType: result.ContentType };
        } catch (error: unknown) {
            if (error instanceof NotFound || (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404)) {
                return null;
            }
            throw error;
        }
    }

    public async verifyObjectSha256(
        bucket: StorageBucket,
        key: string,
        expectedSha256: string,
        expectedSizeBytes: number
    ): Promise<boolean> {
        const { client, name } = this.resolve(bucket);
        try {
            const result = await client.send(new GetObjectCommand({ Bucket: name, Key: key }));
            if (result.Body === undefined) {
                return false;
            }
            const hasher = createHash("sha256");
            let totalBytes = 0;
            for await (const chunk of result.Body as AsyncIterable<Uint8Array>) {
                totalBytes += chunk.byteLength;
                if (totalBytes > expectedSizeBytes) {
                    return false;
                }
                hasher.update(chunk);
            }
            return totalBytes === expectedSizeBytes && hasher.digest("hex") === expectedSha256;
        } catch (error: unknown) {
            if (error instanceof NotFound || (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404)) {
                return false;
            }
            throw error;
        }
    }

    public async getObject(bucket: StorageBucket, key: string, maxBytes?: number): Promise<Buffer | null> {
        const { client, name } = this.resolve(bucket);
        try {
            const result = await client.send(
                new GetObjectCommand({
                    Bucket: name,
                    Key: key,
                    Range: maxBytes !== undefined && maxBytes > 0 ? `bytes=0-${maxBytes - 1}` : undefined
                })
            );
            if (result.Body === undefined) {
                return null;
            }
            const byteArray = await result.Body.transformToByteArray();
            return Buffer.from(byteArray);
        } catch (error: unknown) {
            if (error instanceof NotFound || (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404)) {
                return null;
            }
            throw error;
        }
    }

    public async putObject(bucket: StorageBucket, key: string, data: Buffer, contentType: string): Promise<void> {
        const { client, name } = this.resolve(bucket);
        await client.send(
            new PutObjectCommand({
                Bucket: name,
                Key: key,
                Body: data,
                ContentType: contentType,
                ContentLength: data.byteLength
            })
        );
    }

    public async createDownloadUrl(bucket: StorageBucket, key: string, downloadFilename?: string): Promise<string> {
        const { client, name } = this.resolve(bucket);
        const rawName = downloadFilename ?? key.slice(key.lastIndexOf("/") + 1);
        const safeName = rawName.replace(/[^A-Za-z0-9._-]/gu, "_") || "download.bin";
        const command = new GetObjectCommand({
            Bucket: name,
            Key: key,
            ResponseContentDisposition: `attachment; filename="${safeName}"`
        });
        return getSignedUrl(client, command, { expiresIn: downloadUrlTtlSeconds });
    }

    public async createMultipartUpload(
        bucket: StorageBucket,
        key: string,
        contentType: string,
        totalSizeBytes: number,
        partSizeBytes: number
    ): Promise<MultipartUploadSession> {
        const { client, name } = this.resolve(bucket);
        const created = await client.send(
            new CreateMultipartUploadCommand({
                Bucket: name,
                Key: key,
                ContentType: contentType
            })
        );
        if (!created.UploadId) {
            throw new ServiceUnavailableError("Storage did not return a multipart upload ID.");
        }
        const totalParts = Math.max(1, Math.ceil(totalSizeBytes / partSizeBytes));
        const multipartUrlTtlSeconds = 30 * 60;
        const parts: MultipartUploadPartUrl[] = [];
        for (let index = 0; index < totalParts; index += 1) {
            const partNumber = index + 1;
            const remaining = totalSizeBytes - index * partSizeBytes;
            const sizeBytes = Math.min(partSizeBytes, remaining);
            const url = await getSignedUrl(
                client,
                new UploadPartCommand({
                    Bucket: name,
                    Key: key,
                    UploadId: created.UploadId,
                    PartNumber: partNumber,
                    ContentLength: sizeBytes
                }),
                { expiresIn: multipartUrlTtlSeconds, signableHeaders: new Set(["content-length"]) }
            );
            parts.push({ partNumber, url, sizeBytes });
        }
        return {
            uploadId: created.UploadId,
            key,
            expiresAt: new Date(Date.now() + multipartUrlTtlSeconds * 1000),
            parts
        };
    }

    public async completeMultipartUpload(
        bucket: StorageBucket,
        key: string,
        uploadId: string,
        parts: readonly CompletedMultipartPart[]
    ): Promise<void> {
        const { client, name } = this.resolve(bucket);
        await client.send(
            new CompleteMultipartUploadCommand({
                Bucket: name,
                Key: key,
                UploadId: uploadId,
                MultipartUpload: {
                    Parts: [...parts]
                        .sort((a, b) => a.partNumber - b.partNumber)
                        .map((part) => ({ PartNumber: part.partNumber, ETag: part.eTag }))
                }
            })
        );
    }

    public async abortMultipartUpload(bucket: StorageBucket, key: string, uploadId: string): Promise<void> {
        if (!this.isEnabled(bucket)) {
            return;
        }
        const { client, name } = this.resolve(bucket);
        await client.send(
            new AbortMultipartUploadCommand({
                Bucket: name,
                Key: key,
                UploadId: uploadId
            })
        );
    }

    public getPublicUrl(bucket: StorageBucket, key: string): string | null {
        if (bucket !== StorageBucket.Media || this.configuration.mediaPublicUrl === undefined) {
            return null;
        }
        const base = this.configuration.mediaPublicUrl.replace(/\/+$/u, "");
        return `${base}/${key.split("/").map(encodeURIComponent).join("/")}`;
    }

    public async moveObject(bucket: StorageBucket, sourceKey: string, destinationKey: string): Promise<void> {
        if (!this.isEnabled(bucket)) {
            return;
        }
        const { client, name } = this.resolve(bucket);
        // url-encode copy source key to prevent s3 rejecting spaces or nested paths
        const copySource = `${name}/${sourceKey.split("/").map(encodeURIComponent).join("/")}`;
        await client.send(
            new CopyObjectCommand({
                Bucket: name,
                Key: destinationKey,
                CopySource: copySource
            })
        );
        await client.send(new DeleteObjectCommand({ Bucket: name, Key: sourceKey }));
    }

    public async deleteObject(bucket: StorageBucket, key: string): Promise<void> {
        if (!this.isEnabled(bucket)) {
            return;
        }
        const { client, name } = this.resolve(bucket);
        try {
            await client.send(new DeleteObjectCommand({ Bucket: name, Key: key }));
        } catch (error: unknown) {
            if (error instanceof NotFound || (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404)) {
                return;
            }
            throw error;
        }
    }

    private resolve(bucket: StorageBucket): { client: S3Client; name: string } {
        const name = this.buckets.get(bucket);
        if (this.client === null || name === undefined) {
            throw new ServiceUnavailableError("File storage is not configured on this server.");
        }
        return { client: this.client, name };
    }
}
