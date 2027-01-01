/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import { Sequencer, timeout } from '../../../base/common/async.js';
import { IDisposable } from '../../../base/common/lifecycle.js';
import { connectionTokenQueryName } from '../../../base/common/network.js';
import { join } from '../../../base/common/path.js';
import { ILogService } from '../../log/common/log.js';
import {
	AGENT_HOST_ENDPOINT_REFRESH_INTERVAL_MS,
	AGENT_HOST_ENDPOINT_REGISTRY_SCHEMA_VERSION,
	AGENT_HOST_FOREIGN_ENTRY_EXPIRY_MS,
	AgentHostServerType,
	IAgentHostEndpointIdentity,
	IAgentHostEndpointMetadata,
	classifyAgentHostEndpointOrigin,
	dedupeAgentHostEndpointMetadata,
	getAgentHostEndpointIdentityHashInput,
	isSameAgentHostEndpointIdentity,
	isShareableAgentHostEndpoint,
	parseAgentHostEndpointMetadataEntry,
	parseAgentHostEndpointRegistry,
	selectAgentHostEndpoint,
} from '../common/agentHostEndpointRegistry.js';
import type { RemoteAgentHostLocationPreference } from '../common/remoteAgentHostLocationPreference.js';
import { PROTOCOL_VERSION } from '../common/state/protocol/version/registry.js';
import type { WebSocketProtocolServer } from './webSocketTransport.js';

const metadataDirectoryName = 'agent-host';
const endpointDirectoryName = 'local-endpoint';
const entriesDirectoryName = 'entries';
const legacyMetadataFileName = 'metadata.json';

interface IAgentHostEndpointPublication {
	readonly entry: IAgentHostEndpointMetadata;
	readonly mtimeMs: number;
}

/** The editor's own entry in the shared local agent host endpoint registry. */
export type ILocalAgentHostEndpointMetadata = IAgentHostEndpointMetadata & {
	readonly type: 'editor';
	readonly endpoint: { readonly type: 'socket'; readonly path: string };
};

export function createLocalAgentHostEndpointMetadata(userDataPath: string): ILocalAgentHostEndpointMetadata {
	const instanceId = randomBytes(16).toString('base64url');
	return {
		schemaVersion: AGENT_HOST_ENDPOINT_REGISTRY_SCHEMA_VERSION,
		type: 'editor',
		pid: process.pid,
		instanceId,
		endpoint: { type: 'socket', path: getEndpointPath(userDataPath, instanceId) },
		connectionToken: randomBytes(32).toString('base64url'),
		protocolVersion: PROTOCOL_VERSION,
	};
}

export async function prepareLocalAgentHostEndpointMetadataDirectory(userDataPath: string): Promise<void> {
	// Secure both the registry root and the entries directory beneath it.
	await prepareOwnerOnlyDirectory(getMetadataDirectory(userDataPath));
	await prepareOwnerOnlyDirectory(getEntriesDirectory(userDataPath));
}

export async function prepareOwnerOnlyDirectory(directory: string): Promise<void> {
	await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
	const stat = await fs.promises.lstat(directory);
	if (!stat.isDirectory() || stat.isSymbolicLink()) {
		throw new Error(`Owner-only path is not a directory: ${directory}`);
	}

	if (process.platform === 'win32') {
		await applyWindowsOwnerOnlyAcl(directory);
	} else {
		if (process.getuid && stat.uid !== process.getuid()) {
			throw new Error(`Directory is not owned by the current user: ${directory}`);
		}
		await fs.promises.chmod(directory, 0o700);
	}
}

export async function prepareLocalAgentHostEndpointSocketDirectory(userDataPath: string): Promise<void> {
	if (process.platform !== 'win32') {
		const directory = getSocketDirectory(userDataPath);
		await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
		const stat = await fs.promises.lstat(directory);
		if (!stat.isDirectory() || stat.isSymbolicLink()) {
			throw new Error(`Local agent host endpoint socket directory is not a directory: ${directory}`);
		}
		if (process.getuid && stat.uid !== process.getuid()) {
			throw new Error(`Local agent host endpoint socket directory is not owned by the current user: ${directory}`);
		}
		await fs.promises.chmod(directory, 0o700);
	}
}

/**
 * Publishes (or refreshes) this host's own `entries/<sha256hex>.json` file by
 * atomically renaming a freshly written temp file into place. Throws on any
 * filesystem failure; callers must stay running but undiscoverable rather than
 * retrying non-atomically.
 */
export async function publishLocalAgentHostEndpointMetadata(userDataPath: string, metadata: IAgentHostEndpointMetadata, logService?: ILogService): Promise<void> {
	await prepareLocalAgentHostEndpointMetadataDirectory(userDataPath);
	const entriesDirectory = getEntriesDirectory(userDataPath);
	const entryPath = join(entriesDirectory, getAgentHostEndpointEntryFileName(metadata));
	// Record whose PID namespace `pid` belongs to so readers on other machines
	// sharing this registry (e.g. over NFS) do not mistake it for a dead process.
	const stamped: IAgentHostEndpointMetadata = {
		...metadata,
		machineNonce: metadata.machineNonce ?? await getLocalMachineNonce(),
	};
	await writeEntryFileAtomicAsync(entriesDirectory, entryPath, stamped, logService);
}

/**
 * Removes exactly `owner`'s own entry file. The path is derived from `owner`'s
 * identity, so this can never delete another writer's entry. Best-effort: the
 * shared entries directory is left in place to avoid racing concurrent
 * publishers, and failures are logged, never thrown.
 */
export function cleanupLocalAgentHostEndpointMetadataSync(userDataPath: string, owner: IAgentHostEndpointMetadata, logService?: ILogService): void {
	const entryPath = join(getEntriesDirectory(userDataPath), getAgentHostEndpointEntryFileName(owner));
	try {
		// eslint-disable-next-line local/code-no-sync-fs -- This cleanup runs from the process exit/disposal path; Node exit handlers cannot await I/O, so the registry entry must be removed before returning.
		fs.rmSync(entryPath, { force: true });
	} catch (error) {
		logService?.error(`[AgentHost] Failed to remove our local agent host endpoint entry ${entryPath}`, error);
	}
}

export function cleanupLocalAgentHostEndpointSocketSync(endpointPath: string): void {
	if (process.platform !== 'win32') {
		// eslint-disable-next-line local/code-no-sync-fs -- This cleanup runs from the process exit/disposal path; Node exit handlers cannot await I/O, so the socket file must be removed before returning.
		fs.rmSync(endpointPath, { force: true });
	}
}

/**
 * Reads and validates every live entry in the registry without taking a lock,
 * merging a read-only legacy `metadata.json` array left by older builds.
 * Confirmed-dead entries are pruned (and their own files best-effort removed);
 * entries published by another machine sharing the registry (see
 * {@link classifyAgentHostEndpointOrigin}) are skipped and left on disk until
 * they expire (see {@link AGENT_HOST_FOREIGN_ENTRY_EXPIRY_MS});
 * the rest are deduped by identity — a live entry file winning over a colliding
 * legacy entry — and returned newest-published first, then by server type and instance ID.
 */
export async function readLocalAgentHostEndpointRegistry(userDataPath: string, logService?: ILogService): Promise<IAgentHostEndpointMetadata[]> {
	const entryFiles = await readEntryFilesAsync(getEntriesDirectory(userDataPath), logService);
	const legacy = await readLegacyRegistryAsync(getLegacyMetadataPath(userDataPath), logService);
	const localMachineNonce = await getLocalMachineNonce();
	const now = Date.now();
	// `mtimeMs` is undefined for legacy entries, which never expire.
	const disposition = (entry: IAgentHostEndpointMetadata, mtimeMs: number | undefined): 'live' | 'dead' | 'foreign' | 'expired' => {
		if (classifyAgentHostEndpointOrigin(entry, localMachineNonce) === 'foreign') {
			// A modification time in the future counts as age zero.
			return mtimeMs !== undefined && now - mtimeMs >= AGENT_HOST_FOREIGN_ENTRY_EXPIRY_MS ? 'expired' : 'foreign';
		}
		return isPidAlive(entry.pid) ? 'live' : 'dead';
	};

	const live: IAgentHostEndpointMetadata[] = [];
	const publishTimes = new Map<IAgentHostEndpointMetadata, number>();
	// Legacy entries first so a live entry file wins the dedupe on collision.
	for (const { entry, mtimeMs } of legacy) {
		if (disposition(entry, undefined) === 'live') {
			live.push(entry);
			publishTimes.set(entry, mtimeMs);
		}
	}
	for (const { entry, path, mtimeMs } of entryFiles) {
		switch (disposition(entry, mtimeMs)) {
			case 'live':
				live.push(entry);
				publishTimes.set(entry, mtimeMs);
				break;
			case 'foreign':
				// Owned by another machine sharing this registry: leave the file.
				break;
			case 'dead':
				logService?.info(`[AgentHost] Pruning stale local endpoint registry entry: ${entry.type} PID ${entry.pid} (instance ${entry.instanceId}) is no longer running`);
				await fs.promises.rm(path, { force: true }).catch(() => { /* best effort */ });
				break;
			case 'expired':
				logService?.info(`[AgentHost] Pruning stale local endpoint registry entry: ${entry.type} PID ${entry.pid} (instance ${entry.instanceId}) of another machine was not refreshed for ${AGENT_HOST_FOREIGN_ENTRY_EXPIRY_MS / 3_600_000} hours`);
				await fs.promises.rm(path, { force: true }).catch(() => { /* best effort */ });
				break;
		}
	}

	return sortForDeterministicOrder(dedupeAgentHostEndpointMetadata(live), publishTimes);
}

let cachedLocalMachineNonce: Promise<string | undefined> | undefined;

/**
 * An opaque value that is the same for every process whose PIDs this process
 * can check, or `undefined` where none is available. Only Linux provides one
 * today: the boot id, joined with the PID namespace so containers on one host
 * differ. Matches the Rust CLI's `local_machine_nonce`, which reads the same
 * files and joins them the same way; callers must only compare it for equality.
 */
function getLocalMachineNonce(): Promise<string | undefined> {
	return cachedLocalMachineNonce ??= process.platform === 'linux' ? readLinuxMachineNonce() : Promise.resolve(undefined);
}

async function readLinuxMachineNonce(): Promise<string | undefined> {
	const bootId = (await fs.promises.readFile('/proc/sys/kernel/random/boot_id', 'utf8').catch(() => '')).trim();
	if (!bootId) {
		return undefined;
	}
	// e.g. `pid:[4026531836]`. The init namespace has the same inode on every
	// machine, so it only distinguishes processes together with the boot id.
	const pidNamespace = await fs.promises.readlink('/proc/self/ns/pid').catch(() => undefined);
	return pidNamespace ? `${bootId}:${pidNamespace}` : bootId;
}

/** Keeps our registry entry's lease alive; see {@link startLocalAgentHostEndpointRefresh}. */
export interface ILocalAgentHostEndpointRefresh extends IDisposable {
	/** Re-publishes the entry now, unless disposed. */
	refresh(): Promise<void>;
}

/**
 * Re-publishes `metadata` every {@link AGENT_HOST_ENDPOINT_REFRESH_INTERVAL_MS}
 * until disposed, so readers on other machines do not expire it. Dispose it
 * before removing the entry: a refresh still in flight then removes the entry
 * again once it lands, so it is never left behind.
 */
export function startLocalAgentHostEndpointRefresh(userDataPath: string, metadata: IAgentHostEndpointMetadata, logService?: ILogService, publish = () => publishLocalAgentHostEndpointMetadata(userDataPath, metadata, logService)): ILocalAgentHostEndpointRefresh {
	let disposed = false;
	const refresh = async () => {
		if (disposed) {
			return;
		}
		try {
			await publish();
		} catch (error) {
			logService?.warn(`[AgentHost] Failed to refresh our local agent host endpoint entry: ${error}`);
		}
		if (disposed) {
			cleanupLocalAgentHostEndpointMetadataSync(userDataPath, metadata, logService);
		}
	};
	const timer = setInterval(refresh, AGENT_HOST_ENDPOINT_REFRESH_INTERVAL_MS);
	// Must not keep the process alive; the cast avoids the DOM/Node timer typing collision.
	(timer as unknown as { unref?(): void }).unref?.();
	return {
		refresh,
		dispose: () => {
			disposed = true;
			clearInterval(timer);
		},
	};
}

/** Returns a live endpoint using the same location preference as remote clients. */
export async function readLocalAgentHostEndpoint(userDataPath: string, quality: string | undefined, preference?: RemoteAgentHostLocationPreference, logService?: ILogService): Promise<IAgentHostEndpointMetadata | undefined> {
	const entries = await readLocalAgentHostEndpointRegistry(userDataPath, logService);
	return selectAgentHostEndpoint(entries, quality, preference);
}

const automationOnlyHostExitTimeoutMs = 5000;
const automationOnlyHostExitPollMs = 50;
const automationOnlyHostYieldRequestTimeoutMs = 5000;
/** Path of the request that asks an automation-only host to hand its scheduled work to a new host. */
const automationOnlyHostYieldPath = '/yield';

/**
 * Like {@link readLocalAgentHostEndpoint}, for a VS Code server about to share
 * or start an agent host. Hosts that stay alive only for scheduled Automations
 * (other than `ownConnectionToken`'s) are not shared: another live host is
 * preferred, and only without one are they asked to yield, so the caller
 * starts a fresh host that takes over their persisted schedules. A host that
 * declines, because it is no longer automation-only, is shared as usual.
 */
export async function readLocalAgentHostEndpointReplacingAutomationOnlyHosts(userDataPath: string, quality: string | undefined, ownConnectionToken: string, preference?: RemoteAgentHostLocationPreference, logService?: ILogService): Promise<IAgentHostEndpointMetadata | undefined> {
	const entries = await readLocalAgentHostEndpointRegistry(userDataPath, logService);
	const replaceable = entries.filter(entry => entry.automationOnly && entry.connectionToken !== ownConnectionToken && isShareableAgentHostEndpoint(entry, quality));
	const preferred = selectAgentHostEndpoint(entries.filter(entry => !replaceable.includes(entry)), quality, preference);
	if (preferred) {
		return preferred;
	}
	const yielded = await Promise.all(replaceable.map(entry => {
		logService?.info(`[AgentHost] Asking agent host PID ${entry.pid} (instance ${entry.instanceId}) that stays alive only for scheduled Automations to yield`);
		return requestAgentHostYield(entry, logService);
	}));
	const declined = selectAgentHostEndpoint(replaceable.filter((_, index) => !yielded[index]), quality, preference);
	if (declined) {
		return declined;
	}
	for (const entry of replaceable) {
		const deadline = Date.now() + automationOnlyHostExitTimeoutMs;
		while (isPidAlive(entry.pid) && Date.now() < deadline) {
			await timeout(automationOnlyHostExitPollMs);
		}
		if (isPidAlive(entry.pid)) {
			logService?.warn(`[AgentHost] Agent host PID ${entry.pid} is still running after it agreed to yield`);
		}
	}
	return undefined;
}

/** Resolves `true` only when the host at `entry` agreed to yield and shut down. */
async function requestAgentHostYield(entry: IAgentHostEndpointMetadata, logService?: ILogService): Promise<boolean> {
	const http = await import('http');
	return new Promise<boolean>(resolve => {
		const target = entry.endpoint.type === 'tcp' ? { host: entry.endpoint.host, port: entry.endpoint.port } : { socketPath: entry.endpoint.path };
		const request = http.request({
			...target,
			method: 'POST',
			path: `${automationOnlyHostYieldPath}?${connectionTokenQueryName}=${encodeURIComponent(entry.connectionToken)}`,
			timeout: automationOnlyHostYieldRequestTimeoutMs,
		}, response => {
			response.resume();
			if (response.statusCode !== 200) {
				logService?.info(`[AgentHost] Agent host PID ${entry.pid} declined to yield (HTTP ${response.statusCode})`);
			}
			resolve(response.statusCode === 200);
		});
		request.on('timeout', () => request.destroy(new Error('Request timed out')));
		request.on('error', error => {
			logService?.warn(`[AgentHost] Failed to ask agent host PID ${entry.pid} to yield`, error);
			resolve(false);
		});
		request.end();
	});
}

/**
 * Answers `POST /yield` on a host's protocol server: 409 unless the host is
 * marked as staying alive only for scheduled Automations and `canYield`
 * holds; otherwise 200, and `onYield` runs once the response is sent.
 */
export function registerAgentHostYieldRoute(server: Pick<WebSocketProtocolServer, 'setRequestHandler'>, marker: Pick<AgentHostAutomationOnlyRegistryMarker, 'yield'>, canYield: () => boolean, onYield: () => void): IDisposable {
	return server.setRequestHandler((request, response) => {
		if (request.method !== 'POST' || new URL(request.url ?? '', 'http://localhost').pathname !== automationOnlyHostYieldPath) {
			return false;
		}
		void marker.yield(canYield).then(yielded => {
			if (yielded) {
				response.writeHead(200).end(onYield);
			} else {
				response.writeHead(409).end();
			}
		});
		return true;
	});
}

/**
 * Advertises in a host's own registry entry whether scheduled Automations are
 * the only reason it stays alive. The marker is only set while no other live
 * host shares the registry, and that is checked again before every set.
 */
export class AgentHostAutomationOnlyRegistryMarker implements IDisposable {
	private readonly _sequencer = new Sequencer();
	private _marked = false;
	private _yielded = false;
	private _disposed = false;

	constructor(
		private readonly _userDataPath: string,
		private readonly _entry: IAgentHostEndpointMetadata,
		private readonly _logService: ILogService,
	) { }

	/** Refreshes the lease without racing changes to the automation-only marker. */
	refresh(): Promise<void> {
		return this._sequencer.queue(async () => {
			if (this._disposed || this._yielded) {
				return;
			}
			await publishLocalAgentHostEndpointMetadata(this._userDataPath, this._marked ? { ...this._entry, automationOnly: true } : this._entry, this._logService);
		});
	}

	/** Resolves with whether the published entry carries the marker. */
	set(automationOnly: boolean): Promise<boolean> {
		return this._sequencer.queue(async () => {
			if (this._disposed || this._yielded) {
				return false;
			}
			try {
				const mark = automationOnly && await this._isOnlyLiveHost();
				if (this._disposed || this._yielded) {
					return false;
				}
				if (mark !== this._marked) {
					await publishLocalAgentHostEndpointMetadata(this._userDataPath, mark ? { ...this._entry, automationOnly: true } : this._entry, this._logService);
					this._marked = mark;
					this._logService.info(`[AgentHost] ${mark ? 'Advertised' : 'Cleared'} that this agent host stays alive only for scheduled Automations`);
				}
			} catch (error) {
				this._logService.error('[AgentHost] Failed to update the automation-only marker of our local agent host endpoint entry', error);
			}
			return this._marked;
		});
	}

	/**
	 * Agrees to hand scheduled work to another host when this host is marked
	 * and `canYield` holds, and stops publishing from then on. Asking again
	 * after agreeing still resolves `true`, so no one shares a host on its way out.
	 */
	yield(canYield: () => boolean): Promise<boolean> {
		return this._sequencer.queue(async () => {
			if (!this._yielded && !this._disposed && this._marked && canYield()) {
				this._yielded = true;
				this._logService.info('[AgentHost] Yielding scheduled Automations to another agent host');
			}
			return this._yielded;
		});
	}

	private async _isOnlyLiveHost(): Promise<boolean> {
		const entries = await readLocalAgentHostEndpointRegistry(this._userDataPath, this._logService);
		return entries.every(entry => isSameAgentHostEndpointIdentity(entry, this._entry));
	}

	/** Stops publishing, so a late request cannot recreate an entry that shutdown removed. */
	dispose(): void {
		this._disposed = true;
	}
}

/**
 * Applies a parent server's automation-only request to the host's registry
 * marker once its endpoint is published. Resolves `false` when the host has no
 * published endpoint (for example under the CLI, which publishes its own).
 */
export async function setAgentHostAutomationOnly(marker: Promise<Pick<AgentHostAutomationOnlyRegistryMarker, 'set'> | undefined>, automationOnly: boolean): Promise<boolean> {
	let resolved: Pick<AgentHostAutomationOnlyRegistryMarker, 'set'> | undefined;
	try {
		resolved = await marker;
	} catch {
		return false;
	}
	return resolved ? resolved.set(automationOnly) : false;
}

/**
 * Returns `true` if a process with the given PID exists. Uses signal 0
 * which never delivers a signal but performs the existence/permission
 * check. EPERM means the process exists but we cannot signal it (still
 * counts as alive).
 */
export function isPidAlive(pid: number): boolean {
	if (!Number.isSafeInteger(pid) || pid <= 0) {
		return false;
	}
	try {
		process.kill(pid, 0);
		return true;
	} catch (err: unknown) {
		const code = (err as NodeJS.ErrnoException | undefined)?.code;
		// EPERM: process exists but we lack permission to signal it (still alive).
		// ESRCH: no such process.
		// On Windows, `process.kill` with signal 0 throws ESRCH for missing PIDs.
		return code === 'EPERM';
	}
}

function getMetadataDirectory(userDataPath: string): string {
	return join(userDataPath, metadataDirectoryName, endpointDirectoryName);
}

function getEntriesDirectory(userDataPath: string): string {
	return join(getMetadataDirectory(userDataPath), entriesDirectoryName);
}

function getLegacyMetadataPath(userDataPath: string): string {
	return join(getMetadataDirectory(userDataPath), legacyMetadataFileName);
}

/**
 * The canonical `<sha256hex>.json` file name for `identity`, hashed over the
 * cross-language encoding from {@link getAgentHostEndpointIdentityHashInput} so
 * the editor and Rust CLI agree and the raw `instanceId` stays out of the path.
 */
function getAgentHostEndpointEntryFileName(identity: IAgentHostEndpointIdentity): string {
	const hash = createHash('sha256').update(getAgentHostEndpointIdentityHashInput(identity), 'utf8').digest('hex');
	return `${hash}.json`;
}

function getSocketDirectory(userDataPath: string): string {
	const owner = process.getuid?.().toString() ?? '';
	const hash = createHash('sha256').update(`${owner}:${userDataPath}`).digest('hex').slice(0, 12);
	return join(os.tmpdir(), `vscode-ah-${hash}`);
}

function getEndpointPath(userDataPath: string, instanceId: string): string {
	if (process.platform === 'win32') {
		const userDataHash = createHash('sha256').update(userDataPath).digest('hex');
		return `\\\\.\\pipe\\vscode-agent-host-${userDataHash}-${instanceId}`;
	}
	return join(getSocketDirectory(userDataPath), `${instanceId}.sock`);
}

async function readEntryFilesAsync(entriesDirectory: string, logService?: ILogService): Promise<(IAgentHostEndpointPublication & { readonly path: string })[]> {
	let names: string[];
	try {
		names = await fs.promises.readdir(entriesDirectory);
	} catch (error) {
		if (isNotFound(error)) {
			return [];
		}
		throw error;
	}

	const results: (IAgentHostEndpointPublication & { readonly path: string })[] = [];
	for (const name of names) {
		// Ignore temp staging files and other non-entry files quietly.
		if (!name.endsWith('.json')) {
			continue;
		}
		const path = join(entriesDirectory, name);
		const publication = await readEntryFileAsync(path, logService);
		if (!publication) {
			continue;
		}
		// A valid entry must live under its own canonical identity file name;
		// otherwise a misnamed copy could shadow or delete the real entry.
		if (name !== getAgentHostEndpointEntryFileName(publication.entry)) {
			logService?.warn(`[AgentHost] Ignoring local agent host endpoint entry ${path} whose file name does not match its identity`);
			continue;
		}
		results.push({ ...publication, path });
	}
	return results;
}

async function readEntryFileAsync(path: string, logService?: ILogService): Promise<IAgentHostEndpointPublication | undefined> {
	let raw: string;
	let mtimeMs: number;
	try {
		const stat = await fs.promises.lstat(path);
		if (!stat.isFile() || stat.isSymbolicLink()) {
			return undefined;
		}
		raw = await fs.promises.readFile(path, 'utf8');
		mtimeMs = stat.mtimeMs;
	} catch (error) {
		if (isNotFound(error)) {
			return undefined;
		}
		throw error;
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		if (error instanceof SyntaxError) {
			logService?.warn(`[AgentHost] Ignoring malformed local agent host endpoint entry ${path}`);
			return undefined;
		}
		throw error;
	}

	const entry = parseAgentHostEndpointMetadataEntry(parsed);
	if (!entry) {
		logService?.warn(`[AgentHost] Ignoring invalid or unsupported local agent host endpoint entry ${path}`);
		return undefined;
	}
	return { entry, mtimeMs };
}

async function readLegacyRegistryAsync(metadataPath: string, logService?: ILogService): Promise<IAgentHostEndpointPublication[]> {
	let raw: string;
	let mtimeMs: number;
	try {
		const stat = await fs.promises.lstat(metadataPath);
		if (!stat.isFile() || stat.isSymbolicLink()) {
			return [];
		}
		raw = await fs.promises.readFile(metadataPath, 'utf8');
		mtimeMs = stat.mtimeMs;
	} catch (error) {
		if (isNotFound(error)) {
			return [];
		}
		throw error;
	}

	try {
		return parseAgentHostEndpointRegistry(JSON.parse(raw)).map(entry => ({ entry, mtimeMs }));
	} catch (error) {
		if (error instanceof SyntaxError) {
			logService?.warn(`[AgentHost] Ignoring malformed legacy local agent host endpoint registry ${metadataPath}`);
			return [];
		}
		throw error;
	}
}

/** Atomically writes `metadata` to `entryPath` via a mode-`0600` temp file. */
async function writeEntryFileAtomicAsync(entriesDirectory: string, entryPath: string, metadata: IAgentHostEndpointMetadata, logService?: ILogService): Promise<void> {
	const temporaryPath = join(entriesDirectory, `${randomBytes(16).toString('hex')}.tmp`);
	const handle = await fs.promises.open(temporaryPath, 'wx', 0o600);
	try {
		await handle.writeFile(JSON.stringify(metadata), 'utf8');
		await handle.sync();
	} finally {
		await handle.close();
	}
	try {
		await renameReplacingAsync(temporaryPath, entryPath, logService);
	} finally {
		await fs.promises.rm(temporaryPath, { force: true }).catch(() => { /* best effort */ });
	}
}

/** Renames `from` onto `to`, retrying once past a transient Windows lock on our own file. */
async function renameReplacingAsync(from: string, to: string, logService?: ILogService): Promise<void> {
	try {
		await fs.promises.rename(from, to);
	} catch (error) {
		if (process.platform === 'win32' && isWindowsRenameContention(error)) {
			logService?.info(`[AgentHost] Replacing our own local agent host endpoint entry ${to} after a rename contention`);
			await fs.promises.rm(to, { force: true });
			await fs.promises.rename(from, to);
			return;
		}
		throw error;
	}
}

/** Newest-published first, then standalone before editor and `instanceId`, matching the Rust reader. */
function sortForDeterministicOrder(entries: IAgentHostEndpointMetadata[], publishTimes: ReadonlyMap<IAgentHostEndpointMetadata, number>): IAgentHostEndpointMetadata[] {
	return entries.sort((a, b) => {
		const timeDelta = (publishTimes.get(b) ?? 0) - (publishTimes.get(a) ?? 0);
		if (timeDelta !== 0) {
			return timeDelta;
		}
		const rankDelta = serverTypeSortRank(a.type) - serverTypeSortRank(b.type);
		if (rankDelta !== 0) {
			return rankDelta;
		}
		return a.instanceId < b.instanceId ? -1 : a.instanceId > b.instanceId ? 1 : 0;
	});
}

function serverTypeSortRank(type: AgentHostServerType): number {
	return type === 'standalone' ? 0 : 1;
}

function isNotFound(error: unknown): boolean {
	return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

function isWindowsRenameContention(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException | undefined)?.code;
	return code === 'EPERM' || code === 'EACCES' || code === 'EEXIST';
}

async function applyWindowsOwnerOnlyAcl(path: string): Promise<void> {
	const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
	if (!systemRoot) {
		throw new Error('Unable to resolve the Windows system directory for local agent host metadata.');
	}
	const systemDirectory = join(systemRoot, 'System32');
	const sid = await getCurrentWindowsUserSid(systemDirectory);
	const icacls = join(systemDirectory, 'icacls.exe');
	await runWindowsCommand(icacls, [path, '/reset']);
	await runWindowsCommand(icacls, [
		path,
		'/inheritance:r',
		'/grant:r',
		`*${sid}:(OI)(CI)F`,
		'*S-1-5-18:(OI)(CI)F',
		'*S-1-5-32-544:(OI)(CI)F',
	]);
}

let currentUserSid: Promise<string> | undefined;

function getCurrentWindowsUserSid(systemDirectory: string): Promise<string> {
	return currentUserSid ??= (async () => {
		const whoAmI = await runWindowsCommand(join(systemDirectory, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh']);
		const sid = whoAmI.match(/S-\d+(?:-\d+)+/)?.[0];
		if (!sid) {
			throw new Error('Unable to determine the current Windows user SID for local agent host metadata.');
		}
		return sid;
	})().catch(error => {
		currentUserSid = undefined;
		throw error;
	});
}

function runWindowsCommand(command: string, args: readonly string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(command, [...args], { encoding: 'utf8', windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(String(stdout)));
	});
}
