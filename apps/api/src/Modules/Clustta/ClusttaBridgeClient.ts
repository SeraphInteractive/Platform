import { ApplicationError, ErrorCode, ServiceUnavailableError } from "../../Common/Errors/ApplicationError.js";
import type { ClusttaConfiguration } from "../../Configuration/ApplicationConfiguration.js";
import type { BridgeRoleCapabilities } from "./ClusttaPolicy.js";

export interface ClusttaSyncUserPayload {
    readonly user_id: string;
    readonly username: string;
    readonly first_name: string;
    readonly last_name: string;
    readonly email: string;
    readonly active: boolean;
    readonly is_deleted: boolean;
    readonly studio_role: "admin" | "artist";
    readonly project_name: string;
    readonly all_departments: boolean;
    readonly departments: readonly string[];
    readonly browse_department: boolean;
    readonly soft_lock_exempt: boolean;
    readonly role_capabilities: BridgeRoleCapabilities;
}

export interface ClusttaConnectKeyResult {
    readonly user_id: string;
    readonly username: string;
    readonly email?: string;
    readonly connect_key: string;
    readonly expires_at: number;
    readonly studio_url: string;
}

export interface ClusttaSyncShotPayload {
    readonly shot_id: string;
    readonly shot_code: string;
    readonly scene_number: number;
    readonly shot_type: string;
    readonly department_slug: string;
    readonly description: string;
    readonly assignee_id: string;
    readonly assigner_id: string;
    readonly status_name: string;
}

export interface ClusttaCheckpointResult {
    readonly checkpoint_id: string;
    readonly asset_id: string;
    readonly xxhash_checksum: string;
    readonly file_size: number;
    readonly comment: string;
    readonly author_id: string;
    readonly created_at: string;
}

export interface ClusttaBridge {
    isEnabled(): boolean;
    readonly projectName: string;
    readonly publicUrl: string | undefined;
    syncUser(payload: ClusttaSyncUserPayload): Promise<void>;
    createConnectKey(userId: string): Promise<ClusttaConnectKeyResult>;
    bootstrapProject(adminUserId?: string): Promise<void>;
    syncShot(payload: ClusttaSyncShotPayload): Promise<void>;
    getLatestShotCheckpoint(shotId: string): Promise<ClusttaCheckpointResult | null>;
    sendShotQa(shotId: string, action: "approve" | "retake", checkpointId?: string | null): Promise<void>;
}

export class HttpClusttaBridgeClient implements ClusttaBridge {
    public readonly projectName: string;
    public readonly publicUrl: string | undefined;
    private readonly baseUrl: string | undefined;
    private readonly bridgeSecret: string | undefined;

    public constructor(configuration: ClusttaConfiguration) {
        this.baseUrl = configuration.studioUrl?.replace(/\/+$/u, "");
        this.publicUrl = configuration.publicUrl?.replace(/\/+$/u, "") ?? this.baseUrl;
        this.bridgeSecret = configuration.bridgeSecret;
        this.projectName = configuration.projectName;
    }

    public isEnabled(): boolean {
        return this.baseUrl !== undefined && this.bridgeSecret !== undefined;
    }

    public async syncUser(payload: ClusttaSyncUserPayload): Promise<void> {
        await this.requestJson("POST", "/bridge/users/sync", payload);
    }

    public async createConnectKey(userId: string): Promise<ClusttaConnectKeyResult> {
        return this.requestJson<ClusttaConnectKeyResult>("POST", `/bridge/users/${encodeURIComponent(userId)}/connect-key`);
    }

    public async bootstrapProject(adminUserId?: string): Promise<void> {
        await this.requestJson("POST", `/bridge/projects/${encodeURIComponent(this.projectName)}/bootstrap`, {
            ...(adminUserId !== undefined ? { admin_user_id: adminUserId } : {})
        });
    }

    public async syncShot(payload: ClusttaSyncShotPayload): Promise<void> {
        await this.requestJson("POST", `/bridge/projects/${encodeURIComponent(this.projectName)}/shots/sync`, payload);
    }

    public async getLatestShotCheckpoint(shotId: string): Promise<ClusttaCheckpointResult | null> {
        const res = await this.rawRequest(
            "GET",
            `/bridge/projects/${encodeURIComponent(this.projectName)}/shots/${encodeURIComponent(shotId)}/latest-checkpoint`
        );
        if (res.status === 404) {
            return null;
        }
        if (!res.ok) {
            const text = await res.text().catch(() => "");
            throw new ServiceUnavailableError(`Clustta studio checkpoint check failed (${res.status}): ${text.slice(0, 200)}`);
        }
        return (await res.json()) as ClusttaCheckpointResult;
    }

    public async sendShotQa(shotId: string, action: "approve" | "retake", checkpointId?: string | null): Promise<void> {
        await this.requestJson("POST", `/bridge/projects/${encodeURIComponent(this.projectName)}/shots/${encodeURIComponent(shotId)}/qa`, {
            action,
            checkpoint_id: checkpointId ?? ""
        });
    }

    private async rawRequest(method: string, path: string, body?: unknown): Promise<Response> {
        if (this.baseUrl === undefined || this.bridgeSecret === undefined) {
            throw new ServiceUnavailableError("Clustta studio integration is not configured.");
        }
        try {
            return await fetch(`${this.baseUrl}${path}`, {
                method,
                headers: {
                    "X-Stairway-Bridge-Secret": this.bridgeSecret,
                    ...(body !== undefined ? { "Content-Type": "application/json" } : {})
                },
                ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
                signal: AbortSignal.timeout(10_000)
            });
        } catch (error: unknown) {
            if (error instanceof ApplicationError) {
                throw error;
            }
            const detail = error instanceof Error ? error.message : "network error";
            throw new ServiceUnavailableError(`Could not reach Clustta studio server: ${detail}`);
        }
    }

    private async requestJson<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
        const res = await this.rawRequest(method, path, body);
        if (!res.ok) {
            const text = await res.text().catch(() => "");
            throw new ApplicationError(
                res.status >= 500 ? 503 : 502,
                ErrorCode.ServiceUnavailable,
                `Clustta bridge error (${res.status}): ${text.slice(0, 200)}`
            );
        }
        return (await res.json()) as T;
    }
}
