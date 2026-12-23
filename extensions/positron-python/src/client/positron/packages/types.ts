/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as positron from 'positron';
import * as vscode from 'vscode';

/**
 * Interface for emitting messages to the Positron console
 */
export interface MessageEmitter {
    fire(message: positron.LanguageRuntimeMessage): void;
}

/**
 * Interface for a session that supports RPC method calls.
 */
export interface PackageSession {
    /** Session metadata containing the session ID */
    metadata: { sessionId: string };
    /** Call an RPC method on the session */
    callMethod(method: string, ...args: unknown[]): Thenable<unknown>;
    /**
     * Positron's bundled ipykernel paths on the kernel's import path, or
     * undefined when the session does not use the bundle. Read on every access:
     * the session replaces the bundle when the kernel starts.
     */
    readonly bundledIpykernelPaths?: readonly string[];
}

/**
 * Interface for package managers.
 *
 * Provides package management functionality for Python sessions.
 */
export interface IPackageManager {
    /**
     * Get list of installed packages.
     * @param token Optional cancellation token
     * @returns Array of installed packages
     */
    getPackages(token?: vscode.CancellationToken): Promise<positron.LanguageRuntimePackage[]>;

    /**
     * Install one or more packages.
     * @param packages Array of package install requests with name and optional version
     * @param token Optional cancellation token
     */
    installPackages(packages: positron.PackageSpec[], token?: vscode.CancellationToken): Promise<void>;

    /**
     * Uninstall one or more packages.
     * @param packages Array of package names to uninstall
     * @param token Optional cancellation token
     */
    uninstallPackages(packages: string[], token?: vscode.CancellationToken): Promise<void>;

    /**
     * Update specific packages to latest versions.
     * @param packages Array of package install requests with name and optional version
     * @param token Optional cancellation token
     */
    updatePackages(packages: positron.PackageSpec[], token?: vscode.CancellationToken): Promise<void>;

    /**
     * Update all installed packages to their latest versions.
     * @param token Optional cancellation token
     */
    updateAllPackages(token?: vscode.CancellationToken): Promise<void>;

    /**
     * Search for packages matching a query.
     * @param query Search query string
     * @param token Optional cancellation token
     * @returns Array of matching packages
     */
    searchPackages(query: string, token?: vscode.CancellationToken): Promise<positron.LanguageRuntimePackage[]>;

    /**
     * Search for available versions of a specific package.
     * @param name Package name
     * @param token Optional cancellation token
     * @returns Array of version strings
     */
    searchPackageVersions(name: string, token?: vscode.CancellationToken): Promise<string[]>;

    /**
     * Resolve a candidate name to an installable distribution by exact
     * (normalized) match, without a fuzzy search. The missing-packages check
     * calls this as the user types, so implementations must be cheap. Throws
     * when the lookup fails, so callers can tell "absent" from "unknown".
     * @param name Candidate distribution name
     * @param token Optional cancellation token
     * @returns The name to install, or undefined when the repository has no
     *   such project
     */
    resolvePackageName(name: string, token?: vscode.CancellationToken): Promise<string | undefined>;

    /**
     * Import names whose package has a different name in this manager's
     * repository than on PyPI. An entry replaces every other candidate name for
     * that import, including the import name itself.
     */
    readonly importAliases?: Readonly<Record<string, string>>;

    /**
     * Fetch additional metadata for packages from external sources (e.g., P3M).
     * This is called separately from getPackages() to allow the UI to display
     * the basic package list quickly while metadata loads in the background.
     * @param packageNames Array of package names to fetch metadata for
     * @param token Optional cancellation token
     * @returns Map of package name (lowercase) to partial package metadata
     */
    getPackageMetadata?(
        packageNames: string[],
        token?: vscode.CancellationToken,
    ): Promise<Map<string, Partial<positron.LanguageRuntimePackage>>>;

    /**
     * The package index this environment installs from, when it resolves to one
     * Positron can ask about security advisories. Undefined when only the
     * default (pypi.org) applies.
     * @param token Optional cancellation token
     */
    packageRepositoryUrl?(token?: vscode.CancellationToken): Promise<string | undefined>;

    /**
     * Fetch detailed metadata for a single package (title, author, dependency
     * count, source repository), called when the package detail editor opens.
     * @param name Package name
     * @param token Optional cancellation token
     */
    getPackageDetail?(
        name: string,
        token?: vscode.CancellationToken,
    ): Promise<Partial<positron.LanguageRuntimePackage> | undefined>;
}
