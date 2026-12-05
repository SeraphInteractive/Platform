import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { ErrorCode, UnprocessableError } from "../../Common/Errors/ApplicationError.js";

const blocked = new BlockList();
for (const [address, prefix] of [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4]
] as const) {
    blocked.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
    ["::", 128],
    ["::1", 128],
    ["2002::", 16],
    ["64:ff9b::", 96],
    ["100::", 64],
    ["2001:db8::", 32],
    ["fc00::", 7],
    ["fe80::", 10],
    ["ff00::", 8]
] as const) {
    blocked.addSubnet(address, prefix, "ipv6");
}

/** True for loopback, private, link-local, multicast, documentation and otherwise non-public addresses. */
export function isBlockedAddress(address: string): boolean {
    const family = isIP(address);
    if (family === 0) {
        return true;
    }
    if (family === 6) {
        const mapped = /^::ffff:(?:(\d{1,3}(?:\.\d{1,3}){3})|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/iu.exec(address);
        if (mapped !== null) {
            const embedded =
                mapped[1] ??
                [Number.parseInt(mapped[2] ?? "0", 16), Number.parseInt(mapped[3] ?? "0", 16)]
                    .flatMap((group) => [group >> 8, group & 0xff])
                    .join(".");
            return isBlockedAddress(embedded);
        }
    }
    return blocked.check(address, family === 6 ? "ipv6" : "ipv4");
}

export type HostResolver = (hostname: string) => Promise<readonly string[]>;

export const systemResolver: HostResolver = async (hostname) => {
    const addresses = await dnsLookup(hostname, { all: true });
    return addresses.map((entry) => entry.address);
};

const blockedSuffixes = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa", ".lan", ".intranet"];

function reject(message: string): never {
    throw new UnprocessableError(message, ErrorCode.ValidationFailed, [{ path: "body.url", message }]);
}

/**
 * Validates a webhook target: https only, no credentials, no internal names, and every resolved address must be public.
 * Delivery re-resolves and pins the address again, so a later DNS change cannot reach internal hosts either.
 */
export async function assertSafeWebhookUrl(raw: string, resolve: HostResolver): Promise<URL> {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return reject("The webhook URL is not a valid URL.");
    }
    if (url.protocol !== "https:") {
        reject("Webhook URLs must use https.");
    }
    if (url.username !== "" || url.password !== "") {
        reject("Webhook URLs must not contain credentials.");
    }
    if (url.port !== "" && Number(url.port) !== 443 && Number(url.port) < 1024) {
        reject("Webhook URLs may only use port 443 or a port of 1024 and above.");
    }
    const host = url.hostname
        .replace(/^\[|\]$/gu, "")
        .replace(/\.$/u, "")
        .toLowerCase();
    if (host.length === 0) {
        reject("The webhook URL has no host.");
    }
    if (isIP(host) !== 0) {
        if (isBlockedAddress(host)) {
            reject("Webhook URLs must not point at private, loopback or link-local addresses.");
        }
        return url;
    }
    if (host === "localhost" || !host.includes(".") || blockedSuffixes.some((suffix) => host.endsWith(suffix))) {
        reject("Webhook URLs must use a public host name.");
    }
    let addresses: readonly string[];
    try {
        addresses = await resolve(host);
    } catch {
        return reject("The webhook host could not be resolved.");
    }
    if (addresses.length === 0 || addresses.some((address) => isBlockedAddress(address))) {
        reject("Webhook URLs must not resolve to private, loopback or link-local addresses.");
    }
    return url;
}
