/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Lists the phantom dependencies of the pnpm workspace members: packages that a
// member uses without declaring, which npm's hoisting used to provide. Run it after
// a clean `pnpm install` (see "Phantom dependencies" in SKILL.md); leftover npm
// folders in node_modules hide what it looks for.
//
// It reports two kinds:
//   import  a bare import in the member's sources that no node_modules folder above
//           the importing file provides (esbuild/webpack: "Could not resolve",
//           Node: "Cannot find module")
//   types   an entry of a tsconfig's `types` list that the tsconfig's typeRoots (or,
//           without typeRoots, any node_modules/@types above it) don't provide
//           (TypeScript: TS2688 "Cannot find type definition file")
//
// It does not find a package that resolves but has no type definitions (TS7016,
// as `minimatch` without `@types/minimatch` in 1.149); only `pnpm run gulp core-ci`
// does. Some hits are false positives: an ambient `declare module` in a .d.ts, a
// package name inside a string, or an import only used as a type. Check that the
// member's own build passes before declaring anything.
//
// Usage: node .claude/skills/merge-upstream-vscode/scripts/find-phantom-deps.ts [repo-root]

import fs from 'fs';
import path from 'path';
import { builtinModules, createRequire } from 'module';
import type * as typescript from 'typescript';

const root = path.resolve(process.argv[2] ?? '.');
// Loaded from the repository, so the script runs from any directory.
const ts: typeof typescript = createRequire(path.join(root, 'package.json'))('typescript');
const builtins = new Set(builtinModules.flatMap(m => [m, `node:${m}`]));
const notPackages = new Set(['vscode', 'positron', 'electron']);
const skipDirs = new Set(['node_modules', 'out', 'dist', '.vscode-test', 'python_files', 'pythonFiles', 'resources']);
const sourceDirs = ['src', 'client', 'server', 'scripts'];
const testFile = /(^|\/)(test|tests|__tests__|e2e|testing)\/|\.(test|spec|vitest|unit\.test)\./;
const importPattern = /^\s*(?:import|export)\s+(?!type\b)[^'"\n;]*?\bfrom\s+['"]([^'"./][^'"]*)['"]|^\s*import\s+['"]([^'"./][^'"]*)['"]|\brequire\(\s*['"]([^'"./][^'"]*)['"]\s*\)|\bimport\(\s*['"]([^'"./][^'"]*)['"]\s*\)/gm;

/** The workspace members, from the `packages` list of pnpm-workspace.yaml. */
function workspaceMembers(): string[] {
	const yaml = fs.readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8');
	const block = yaml.split(/^packages:\s*$/m)[1]?.split(/^\S/m)[0] ?? '';
	return [...block.matchAll(/^\s*-\s+['"]?([^'"\s#]+)/gm)].map(m => m[1]).filter(m => !m.includes('*') && fs.existsSync(path.join(root, m, 'package.json')));
}

/** Whether `name` is in a node_modules folder of `fromDir` or one of its ancestors, as Node looks it up. */
function resolvesFrom(fromDir: string, name: string): boolean {
	for (let dir = fromDir; ; dir = path.dirname(dir)) {
		if (fs.existsSync(path.join(dir, 'node_modules', name))) {
			return true;
		}
		if (path.dirname(dir) === dir) {
			return false;
		}
	}
}

/** Every file under `dir`, skipping build output, dependencies and hidden folders. */
function* walk(dir: string): Generator<string> {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const entryPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (!skipDirs.has(entry.name) && !entry.name.startsWith('.')) {
				yield* walk(entryPath);
			}
		} else {
			yield entryPath;
		}
	}
}

const members = workspaceMembers();
const findings = new Map<string, string[]>();
const report = (member: string, kind: 'import' | 'types', name: string, file: string): void => {
	const key = `${member}\t${kind}\t${name}`;
	findings.set(key, [...(findings.get(key) ?? []), path.relative(path.join(root, member), file)]);
};
const seen = new Set<string>();

for (const member of members) {
	const memberDir = path.join(root, member);
	for (const sub of sourceDirs) {
		const dir = path.join(memberDir, sub);
		if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
			continue;
		}
		for (const file of walk(dir)) {
			if (seen.has(file) || !/\.(m?tsx?|[mc]?js)$/.test(file) || file.endsWith('.d.ts')) {
				continue;
			}
			seen.add(file);
			for (const match of fs.readFileSync(file, 'utf8').matchAll(importPattern)) {
				const specifier = match[1] ?? match[2] ?? match[3] ?? match[4];
				const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];
				if (builtins.has(name) || builtins.has(specifier) || notPackages.has(name) || !/^@?[a-z0-9][\w.-]*(\/[\w.-]+)?$/i.test(name)) {
					continue;
				}
				if (!resolvesFrom(path.dirname(file), name)) {
					report(member, 'import', name, file);
				}
			}
		}
	}
	for (const file of walk(memberDir)) {
		if (!/(^|\/)tsconfig[^/]*\.json$/.test(file) || seen.has(file)) {
			continue;
		}
		seen.add(file);
		const { config, error } = ts.readConfigFile(file, ts.sys.readFile);
		const types = config?.compilerOptions?.types;
		if (error || !Array.isArray(types)) {
			continue;
		}
		const dir = path.dirname(file);
		const typeRoots: string[] | undefined = config.compilerOptions.typeRoots?.map((typeRoot: string) => path.resolve(dir, typeRoot));
		for (const type of types as string[]) {
			const found = typeRoots
				? typeRoots.some(typeRoot => fs.existsSync(path.join(typeRoot, type)))
				: resolvesFrom(dir, `@types/${type}`) || resolvesFrom(dir, path.join(type, 'package.json'));
			if (!found) {
				report(member, 'types', type, file);
			}
		}
	}
}

if (findings.size === 0) {
	console.log('No phantom dependencies found.');
}
for (const [key, files] of findings) {
	const sourceFiles = files.filter(file => !testFile.test(file));
	console.log(`${key}\t${sourceFiles.length ? 'source' : 'tests only'}\t${sourceFiles[0] ?? files[0]}${files.length > 1 ? ` (+${files.length - 1})` : ''}`);
}
