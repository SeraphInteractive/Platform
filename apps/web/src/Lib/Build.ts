// Build information. next.config.ts inlines these values at build time.

export const repositoryUrl = "https://github.com/SeraphInteractive/Platform";
export const securityPolicyUrl = `${repositoryUrl}/security/policy`;

export type ReleaseChannel = "production" | "canary" | "development";

const channelLabels: Record<ReleaseChannel, string> = {
    production: "Production",
    canary: "Canary",
    development: "Development"
};

export interface BuildInfo {
    version: string | null;
    versionUrl: string;
    commit: string | null;
    shortCommit: string | null;
    commitUrl: string | null;
    channel: ReleaseChannel;
    channelLabel: string;
}

function readChannel(value: string | undefined): ReleaseChannel {
    return value === "production" || value === "canary" ? value : "development";
}

export function buildInfo(): BuildInfo {
    // Each process.env.NAME must be written in full for Next.js to replace it.
    const version = process.env.NEXT_PUBLIC_APP_VERSION || null;
    const commit = process.env.NEXT_PUBLIC_APP_COMMIT || null;
    const channel = readChannel(process.env.NEXT_PUBLIC_APP_CHANNEL);
    return {
        version,
        versionUrl: version === null ? `${repositoryUrl}/releases` : `${repositoryUrl}/releases/tag/v${version}`,
        commit,
        shortCommit: commit === null ? null : commit.slice(0, 7),
        commitUrl: commit === null ? null : `${repositoryUrl}/commit/${commit}`,
        channel,
        channelLabel: channelLabels[channel]
    };
}
