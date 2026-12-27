import type {
    AddScreenplayCollaboratorDto,
    BeatColumnDto,
    CreateScreenplayDto,
    CreateScreenplayShelfDto,
    CreateScreenplayVersionDto,
    ScreenplayCollaboratorDto,
    ScreenplayDto,
    ScreenplayEventDto,
    ScreenplayShelfDto,
    ScreenplaySummaryDto,
    ScreenplayVersionDto,
    UpdateScreenplayDto
} from "@platform/contracts";

async function apiRequest<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const candidateUrls = [`/studio/script/api/scripts${endpoint}`, `/api/scripts${endpoint}`, `/api/v1/scripts${endpoint}`];

    let lastError: Error | null = null;
    for (const url of candidateUrls) {
        try {
            const res = await fetch(url, {
                ...options,
                credentials: "same-origin",
                headers: {
                    "Content-Type": "application/json",
                    Accept: "application/json",
                    ...(options.headers || {})
                }
            });

            if (res.status === 404 && url !== candidateUrls[candidateUrls.length - 1]) {
                continue;
            }

            if (!res.ok) {
                const errorData = await res.json().catch(() => ({}));
                throw new Error(errorData.detail || errorData.error || errorData.message || `Request failed with status ${res.status}`);
            }

            if (res.status === 204) {
                return null as T;
            }

            const payload = await res.json();
            return (payload && typeof payload === "object" && "data" in payload ? payload.data : payload) as T;
        } catch (err) {
            lastError = err instanceof Error ? err : new Error(String(err));
            if (url === candidateUrls[candidateUrls.length - 1]) {
                throw lastError;
            }
        }
    }

    throw lastError ?? new Error("Request failed.");
}

export function subscribeToScriptEvents(scriptId: string, onEvent: (event: ScreenplayEventDto) => void): () => void {
    if (typeof window === "undefined") {
        return () => {};
    }

    const candidateUrls = [
        `/studio/script/api/scripts/${encodeURIComponent(scriptId)}/events`,
        `/api/scripts/${encodeURIComponent(scriptId)}/events`,
        `/api/v1/scripts/${encodeURIComponent(scriptId)}/events`
    ];

    let source: EventSource | null = null;
    let urlIdx = 0;
    let isClosed = false;

    const connect = () => {
        if (isClosed || urlIdx >= candidateUrls.length) return;
        const targetUrl = candidateUrls[urlIdx];
        if (!targetUrl) return;

        try {
            source = new EventSource(targetUrl, { withCredentials: true });

            source.addEventListener("script.updated", (e: MessageEvent) => {
                try {
                    const parsed = JSON.parse(e.data);
                    if (parsed && typeof parsed === "object") {
                        onEvent(parsed as ScreenplayEventDto);
                    }
                } catch {}
            });

            source.addEventListener("script.version_created", (e: MessageEvent) => {
                try {
                    const parsed = JSON.parse(e.data);
                    if (parsed && typeof parsed === "object") {
                        onEvent(parsed as ScreenplayEventDto);
                    }
                } catch {}
            });

            source.onerror = () => {
                if (source?.readyState === EventSource.CLOSED && !isClosed) {
                    source.close();
                    // try fallback candidate url if initial route was 404
                    if (urlIdx < candidateUrls.length - 1) {
                        urlIdx++;
                        setTimeout(connect, 1000);
                    }
                }
            };
        } catch {
            if (urlIdx < candidateUrls.length - 1 && !isClosed) {
                urlIdx++;
                setTimeout(connect, 1000);
            }
        }
    };

    connect();

    return () => {
        isClosed = true;
        if (source) {
            source.close();
            source = null;
        }
    };
}

export const ScriptApiClient = {
    async listScripts(): Promise<ScreenplaySummaryDto[]> {
        return apiRequest<ScreenplaySummaryDto[]>("");
    },

    async getScript(id: string): Promise<ScreenplayDto> {
        return apiRequest<ScreenplayDto>(`/${id}`);
    },

    async createScript(input: CreateScreenplayDto): Promise<ScreenplayDto> {
        return apiRequest<ScreenplayDto>("", {
            method: "POST",
            body: JSON.stringify(input)
        });
    },

    async updateScript(id: string, input: UpdateScreenplayDto): Promise<ScreenplayDto> {
        return apiRequest<ScreenplayDto>(`/${id}`, {
            method: "PATCH",
            body: JSON.stringify(input)
        });
    },

    async deleteScript(id: string): Promise<void> {
        await apiRequest<void>(`/${id}`, {
            method: "DELETE"
        });
    },

    async duplicateScript(id: string): Promise<ScreenplayDto> {
        return apiRequest<ScreenplayDto>(`/${id}/duplicate`, {
            method: "POST"
        });
    },

    async listVersions(scriptId: string): Promise<ScreenplayVersionDto[]> {
        return apiRequest<ScreenplayVersionDto[]>(`/${scriptId}/versions`);
    },

    async createVersion(scriptId: string, input: CreateScreenplayVersionDto): Promise<ScreenplayVersionDto> {
        return apiRequest<ScreenplayVersionDto>(`/${scriptId}/versions`, {
            method: "POST",
            body: JSON.stringify(input)
        });
    },

    async restoreVersion(scriptId: string, versionId: string): Promise<ScreenplayDto> {
        return apiRequest<ScreenplayDto>(`/${scriptId}/versions/${versionId}/restore`, {
            method: "POST"
        });
    },

    async listShelves(): Promise<ScreenplayShelfDto[]> {
        return apiRequest<ScreenplayShelfDto[]>("/shelves");
    },

    async createShelf(input: CreateScreenplayShelfDto): Promise<ScreenplayShelfDto> {
        return apiRequest<ScreenplayShelfDto>("/shelves", {
            method: "POST",
            body: JSON.stringify(input)
        });
    },

    async deleteShelf(id: string): Promise<void> {
        await apiRequest<void>(`/shelves/${id}`, {
            method: "DELETE"
        });
    },

    async addCollaborator(scriptId: string, input: AddScreenplayCollaboratorDto): Promise<ScreenplayCollaboratorDto> {
        return apiRequest<ScreenplayCollaboratorDto>(`/${scriptId}/collaborators`, {
            method: "POST",
            body: JSON.stringify(input)
        });
    },

    async removeCollaborator(scriptId: string, userId: string): Promise<void> {
        await apiRequest<void>(`/${scriptId}/collaborators/${userId}`, {
            method: "DELETE"
        });
    }
};

export const SCRIPT_SYNC_TIMESTAMP_EVENT = "stairway:script-remote-timestamp";

interface BeatBoardSyncEntry {
    timer: ReturnType<typeof setTimeout> | null;
    latestColumns: BeatColumnDto[];
    hasPending: boolean;
    inFlight: boolean;
    lastMutatedAt: number;
}

const beatBoardSyncMap = new Map<string, BeatBoardSyncEntry>();
const BEAT_BOARD_SYNC_DEBOUNCE_MS = 500;
const BEAT_BOARD_BUSY_GRACE_MS = 2500;

export function isBeatBoardBusy(scriptId: string | undefined, graceMs = BEAT_BOARD_BUSY_GRACE_MS): boolean {
    if (!scriptId) return false;
    const entry = beatBoardSyncMap.get(scriptId);
    if (!entry) return false;
    return entry.hasPending || entry.inFlight || Date.now() - entry.lastMutatedAt < graceMs;
}

export async function flushBeatBoardSync(scriptId: string | undefined): Promise<void> {
    if (!scriptId) return;
    const entry = beatBoardSyncMap.get(scriptId);
    if (!entry) return;

    if (entry.timer !== null) {
        clearTimeout(entry.timer);
        entry.timer = null;
    }

    if (!entry.hasPending || entry.inFlight) return;

    entry.inFlight = true;
    try {
        for (let attempts = 0; attempts < 5; attempts++) {
            if (!entry.hasPending || entry.timer !== null) break;
            const snapshot = entry.latestColumns;
            entry.hasPending = false;
            const saved = await ScriptApiClient.updateScript(scriptId, { beatBoard: snapshot });
            if (typeof window !== "undefined" && saved?.updatedAt) {
                window.dispatchEvent(
                    new CustomEvent(SCRIPT_SYNC_TIMESTAMP_EVENT, {
                        detail: { scriptId, updatedAt: saved.updatedAt }
                    })
                );
            }
            if (!entry.hasPending) break;
        }
    } catch {
        // retain local storage copy when offline or rate limited
    } finally {
        entry.inFlight = false;
    }
}

export function scheduleBeatBoardSync(scriptId: string | undefined, columns: BeatColumnDto[]): void {
    if (!scriptId) return;
    let entry = beatBoardSyncMap.get(scriptId);
    if (!entry) {
        entry = {
            timer: null,
            latestColumns: columns,
            hasPending: true,
            inFlight: false,
            lastMutatedAt: Date.now()
        };
        beatBoardSyncMap.set(scriptId, entry);
    } else {
        entry.latestColumns = columns;
        entry.hasPending = true;
        entry.lastMutatedAt = Date.now();
    }

    if (entry.timer !== null) {
        clearTimeout(entry.timer);
    }
    entry.timer = setTimeout(() => {
        if (entry) entry.timer = null;
        void flushBeatBoardSync(scriptId);
    }, BEAT_BOARD_SYNC_DEBOUNCE_MS);
}

export function resetBeatBoardSyncState(): void {
    for (const entry of beatBoardSyncMap.values()) {
        if (entry.timer !== null) {
            clearTimeout(entry.timer);
        }
    }
    beatBoardSyncMap.clear();
}
