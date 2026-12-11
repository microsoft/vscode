/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdir, readdir, readFile, stat, writeFile } from 'fs/promises';
import { dirname, join } from '../../../../base/common/path.js';

const MAX_CONTROL_FILES = 50;
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_NAMESPACES = 32;
const MAX_FILES_PER_NAMESPACE = 200;
const SENSITIVE_KEY = /token|secret|bearer|nonce|password|credential/i;

/**
 * Resolves the runtime's `COPILOT_CACHE_HOME`, where tgrep keeps its indexes and coordinator state. Mirrors the
 * runtime's defaults: `~/Library/Caches/copilot` on macOS, `%LOCALAPPDATA%\copilot` on Windows and
 * `$XDG_CACHE_HOME/copilot` or `~/.cache/copilot` elsewhere.
 */
export function resolveCopilotCacheHome(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform, homeDirectory: string): string {
	if (env.COPILOT_CACHE_HOME) {
		return env.COPILOT_CACHE_HOME;
	}
	if (platform === 'darwin') {
		return join(homeDirectory, 'Library', 'Caches', 'copilot');
	}
	if (platform === 'win32') {
		return join(env.LOCALAPPDATA ?? join(homeDirectory, 'AppData', 'Local'), 'copilot');
	}
	return join(env.XDG_CACHE_HOME || join(homeDirectory, '.cache'), 'copilot');
}

/**
 * Writes a bounded snapshot of indexed-search (tgrep) state into `<outputDirectory>/tgrep` for a debug-log export:
 * the runtime's coordinator and control journals with token-like values redacted, and the top-level files of each
 * managed index namespace with their sizes. Index contents are never copied or walked.
 *
 * Returns whether anything was written.
 */
export async function collectIndexedSearchDiagnostics(cacheHome: string, outputDirectory: string): Promise<boolean> {
	const target = join(outputDirectory, 'tgrep');
	const runtimeRoot = join(cacheHome, 'tgrep-runtime-v2');
	const jsonFiles = [
		'coordinator.json',
		...(await listFiles(join(runtimeRoot, 'control')))
			.filter(name => name.endsWith('.json'))
			.sort()
			.slice(0, MAX_CONTROL_FILES)
			.map(name => join('control', name)),
	];
	let wrote = false;
	for (const relativePath of jsonFiles) {
		const content = await readRedactedJson(join(runtimeRoot, relativePath));
		if (content !== undefined) {
			const destination = join(target, 'runtime', relativePath);
			await mkdir(dirname(destination), { recursive: true });
			await writeFile(destination, content);
			wrote = true;
		}
	}

	const managedRoot = join(cacheHome, 'tgrep-shared', 'tgrep-managed-v2');
	const namespaces: { name: string; topLevelBytes: number; files: { name: string; bytes: number }[] }[] = [];
	for (const name of (await listDirectories(managedRoot)).sort().slice(0, MAX_NAMESPACES)) {
		const files: { name: string; bytes: number }[] = [];
		for (const file of (await listFiles(join(managedRoot, name))).sort().slice(0, MAX_FILES_PER_NAMESPACE)) {
			const size = await stat(join(managedRoot, name, file)).then(s => s.size, () => undefined);
			if (size !== undefined) {
				files.push({ name: file, bytes: size });
			}
		}
		namespaces.push({ name, topLevelBytes: files.reduce((sum, file) => sum + file.bytes, 0), files });
	}
	if (namespaces.length > 0) {
		await mkdir(target, { recursive: true });
		await writeFile(join(target, 'namespaces.json'), JSON.stringify({ cacheHome, namespaces }, undefined, '\t'));
		wrote = true;
	}
	return wrote;
}

async function listFiles(directory: string): Promise<string[]> {
	const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
	return entries.filter(entry => entry.isFile()).map(entry => entry.name);
}

async function listDirectories(directory: string): Promise<string[]> {
	const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
	return entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
}

async function readRedactedJson(path: string): Promise<string | undefined> {
	const size = await stat(path).then(s => s.size, () => undefined);
	if (size === undefined || size > MAX_JSON_BYTES) {
		return undefined;
	}
	try {
		return JSON.stringify(redact(JSON.parse(await readFile(path, 'utf8'))), undefined, '\t');
	} catch {
		return undefined;
	}
}

function redact(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(redact);
	}
	if (value && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, SENSITIVE_KEY.test(key) && typeof entry === 'string' ? '<redacted>' : redact(entry)]));
	}
	return value;
}
