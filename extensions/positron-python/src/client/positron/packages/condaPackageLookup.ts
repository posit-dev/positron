/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Exact-name existence checks for conda packages, answered by anaconda.org.
 *
 * Do not use `conda search` for this. Every `conda search`, exact or not, loads
 * the full index of each channel: more than 2 GB of memory and up to 24 seconds
 * for conda-forge. The missing-packages check runs as the user types, so each
 * lookup must be cheap.
 */

/**
 * How long an answer from anaconda.org stays fresh. Channels change slowly, and
 * a user almost never waits for a newly published package within a session.
 */
export const CONDA_LOOKUP_TTL_MS = 60 * 60 * 1000;

/**
 * Bounds a request on a network that silently drops traffic to anaconda.org.
 * Slow answers for large packages take about 5 seconds.
 */
const REQUEST_TIMEOUT_MS = 10_000;

/** The `repo.anaconda.com/pkgs/<name>` channels that anaconda.org also lists as owners. */
const DEFAULT_CHANNEL_OWNERS: readonly string[] = ['main', 'r', 'msys2'];

/** The configured conda channels, in terms of what anaconda.org can answer. */
export interface CondaChannels {
    /** anaconda.org owners of the public channels, unique and in channel order. */
    owners: string[];
    /** Platforms that conda installs from here, such as `osx-arm64` and `noarch`. */
    subdirs: string[];
    /** Whether some channel (private, mirrored, local) cannot be checked. */
    hasUnsupported: boolean;
}

/**
 * Maps the channel URLs that `conda info --json` reports (one per platform) to
 * anaconda.org owners. URLs that carry credentials are never used.
 *
 * A private channel that conda reads through `anaconda login` has no token in
 * its URL, so it looks public here and its packages are reported as missing.
 */
export function parseCondaChannels(urls: readonly string[]): CondaChannels {
    const owners = new Set<string>();
    const subdirs = new Set<string>();
    let hasUnsupported = false;
    for (const url of urls) {
        const channel = parseChannelUrl(url);
        if (channel) {
            owners.add(channel.owner);
            subdirs.add(channel.subdir);
        } else {
            hasUnsupported = true;
        }
    }
    return { owners: [...owners], subdirs: [...subdirs], hasUnsupported };
}

function parseChannelUrl(channelUrl: string): { owner: string; subdir: string } | undefined {
    let url: URL;
    try {
        url = new URL(channelUrl);
    } catch {
        return undefined;
    }
    if (url.protocol !== 'https:' || url.username || url.password) {
        return undefined;
    }
    const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
    // Only `/<owner>/<subdir>`. A longer path is a token (`/t/<token>/...`) or a
    // label (`/<owner>/label/<label>/...`), which the lookup cannot check.
    if (url.host === 'conda.anaconda.org' && segments.length === 2) {
        return { owner: segments[0], subdir: segments[1] };
    }
    if (
        url.host === 'repo.anaconda.com' &&
        segments.length === 3 &&
        segments[0] === 'pkgs' &&
        DEFAULT_CHANNEL_OWNERS.includes(segments[1])
    ) {
        return { owner: segments[1], subdir: segments[2] };
    }
    return undefined;
}

/** Cached answers, keyed by owner, name and platforms. Failed requests are not answers. */
const existsCache = new Map<string, { exists: boolean; checkedAt: number }>();

/** Requests in flight under the same key, shared so repeated checks do not pile up. */
const inFlight = new Map<string, Promise<boolean>>();

/** Clears the module-level caches, which unit tests share across cases. */
export function resetCondaLookupCacheForTests(): void {
    existsCache.clear();
    inFlight.clear();
}

/**
 * Whether one of the channels has a package with this exact name that conda can
 * install on the configured platforms.
 *
 * Throws when the answer is unknown: a request failed, or a channel cannot be
 * checked. Callers must be able to tell "missing" from "unknown".
 *
 * Takes no cancellation token, because concurrent callers share requests.
 */
export async function condaPackageExists(name: string, channels: CondaChannels): Promise<boolean> {
    // Conda package names are always lowercase.
    const packageName = name.toLowerCase();
    let failure: unknown;
    for (const owner of channels.owners) {
        try {
            if (await existsInChannel(owner, packageName, channels.subdirs)) {
                return true;
            }
        } catch (e) {
            // A later channel can still have the package.
            failure = e;
        }
    }
    if (failure) {
        throw failure;
    }
    if (channels.hasUnsupported || channels.owners.length === 0) {
        throw new Error(`Could not look up '${packageName}': some conda channels cannot be checked.`);
    }
    return false;
}

async function existsInChannel(owner: string, packageName: string, subdirs: readonly string[]): Promise<boolean> {
    const key = [owner, packageName, ...subdirs].join('/');
    const cached = existsCache.get(key);
    if (cached && Date.now() - cached.checkedAt < CONDA_LOOKUP_TTL_MS) {
        return cached.exists;
    }
    let request = inFlight.get(key);
    if (!request) {
        request = requestExists(owner, packageName, subdirs).finally(() => inFlight.delete(key));
        inFlight.set(key, request);
    }
    const exists = await request;
    existsCache.set(key, { exists, checkedAt: Date.now() });
    return exists;
}

/** A package file, as anaconda.org lists it. */
interface CondaFile {
    attrs?: { subdir?: string };
    labels?: string[];
}

/**
 * Whether conda can install this file. A channel serves only the files with the
 * `main` label, and leaves out those that are also marked as `broken`.
 */
function isInstallable(file: CondaFile, subdirs: readonly string[]): boolean {
    const subdir = file.attrs?.subdir;
    const labels = file.labels ?? [];
    return subdir !== undefined && subdirs.includes(subdir) && labels.includes('main') && !labels.includes('broken');
}

async function requestExists(owner: string, packageName: string, subdirs: readonly string[]): Promise<boolean> {
    const path = `${encodeURIComponent(owner)}/${encodeURIComponent(packageName)}`;

    // The latest release answers almost every lookup, and it is small and fast.
    const release = await getJson<{ distributions?: CondaFile[] }>(`release/${path}/latest`);
    if (!release) {
        return false;
    }
    if (!Array.isArray(release.distributions)) {
        throw new Error(`Unexpected response from anaconda.org for '${packageName}'.`);
    }
    if (release.distributions.some((file) => isInstallable(file, subdirs))) {
        return true;
    }

    // An older release can still be installable. The package details cover all
    // releases, but are slow and large (up to 0.5 MB compressed).
    const details = await getJson<{ files?: CondaFile[] }>(`package/${path}`);
    if (!details) {
        return false;
    }
    if (!Array.isArray(details.files)) {
        throw new Error(`Unexpected response from anaconda.org for '${packageName}'.`);
    }
    return details.files.some((file) => isInstallable(file, subdirs));
}

/** Gets JSON from the anaconda.org API. Returns undefined for a 404, and throws for any other failure. */
async function getJson<T>(path: string): Promise<T | undefined> {
    const response = await fetch(`https://api.anaconda.org/${path}`, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 404) {
        return undefined;
    }
    if (!response.ok) {
        throw new Error(`Could not look up '${path}' on anaconda.org (HTTP ${response.status}).`);
    }
    return (await response.json()) as T;
}
