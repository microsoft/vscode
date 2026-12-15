/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import { dirname, join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { AGENT_HOST_FOREIGN_ENTRY_EXPIRY_MS, IAgentHostEndpointIdentity, IAgentHostEndpointMetadata, getAgentHostEndpointIdentityHashInput } from '../../common/agentHostEndpointRegistry.js';
import { ILocalAgentHostEndpointMetadata, cleanupLocalAgentHostEndpointMetadataSync, createLocalAgentHostEndpointMetadata, isPidAlive, prepareLocalAgentHostEndpointMetadataDirectory, prepareLocalAgentHostEndpointSocketDirectory, publishLocalAgentHostEndpointMetadata, readLocalAgentHostEndpointRegistry, readLocalAgentHostEndpoint, startLocalAgentHostEndpointRefresh } from '../../node/localAgentHostMetadata.js';
import { PROTOCOL_VERSION } from '../../common/state/protocol/version/registry.js';

suite('Local Agent Host Endpoint Metadata', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let userDataPath: string;
	let endpointDirectory: string;
	let entriesDirectory: string;
	let legacyMetadataPath: string;

	setup(async () => {
		userDataPath = await fs.promises.mkdtemp(join(os.tmpdir(), 'local-agent-host-metadata-test-'));
		endpointDirectory = join(userDataPath, 'agent-host', 'local-endpoint');
		entriesDirectory = join(endpointDirectory, 'entries');
		legacyMetadataPath = join(endpointDirectory, 'metadata.json');
		await prepareLocalAgentHostEndpointMetadataDirectory(userDataPath);
		await prepareLocalAgentHostEndpointSocketDirectory(userDataPath);
	});

	teardown(async () => {
		await fs.promises.rm(userDataPath, { recursive: true, force: true });
	});

	function entryFileName(identity: IAgentHostEndpointIdentity): string {
		return `${createHash('sha256').update(getAgentHostEndpointIdentityHashInput(identity), 'utf8').digest('hex')}.json`;
	}

	function makeEntry(identity: IAgentHostEndpointIdentity, connectionToken: string): IAgentHostEndpointMetadata {
		return {
			schemaVersion: 2,
			type: identity.type,
			pid: identity.pid,
			instanceId: identity.instanceId,
			protocolVersion: 'test-protocol',
			connectionToken,
			endpoint: { type: 'tcp', host: '127.0.0.1', port: 5123 },
		};
	}

	function identity(metadata: IAgentHostEndpointMetadata): IAgentHostEndpointIdentity {
		return { type: metadata.type, pid: metadata.pid, instanceId: metadata.instanceId };
	}

	async function readEntryFileNames(): Promise<string[]> {
		return (await fs.promises.readdir(entriesDirectory)).sort();
	}

	test('creates scoped endpoint metadata', () => {
		const metadata = createLocalAgentHostEndpointMetadata(userDataPath);
		const other = createLocalAgentHostEndpointMetadata(join(userDataPath, 'other'));

		assert.deepStrictEqual({
			type: metadata.type,
			schemaVersion: metadata.schemaVersion,
			pid: metadata.pid,
			protocolVersion: metadata.protocolVersion,
			tokenLength: metadata.connectionToken.length,
			isScoped: metadata.endpoint.path !== other.endpoint.path,
		}, {
			type: 'editor',
			schemaVersion: 2,
			pid: process.pid,
			protocolVersion: metadata.protocolVersion,
			tokenLength: 43,
			isScoped: true,
		});
	});

	test('advertises the built-in protocol version', () => {
		assert.strictEqual(createLocalAgentHostEndpointMetadata(userDataPath).protocolVersion, PROTOCOL_VERSION);
	});

	if (process.platform !== 'win32') {
		test('uses a bounded path under the system temporary directory', () => {
			const deeplyNested = join(userDataPath, ...Array.from({ length: 40 }, (_, index) => `deep-${index}`));
			const metadata = createLocalAgentHostEndpointMetadata(deeplyNested);

			assert.deepStrictEqual({
				isUnderTemp: dirname(dirname(metadata.endpoint.path)) === os.tmpdir(),
				isShort: Buffer.byteLength(metadata.endpoint.path) < 104,
			}, {
				isUnderTemp: true,
				isShort: true,
			});
		});

		test('writes owner-only socket directory permissions', async () => {
			const metadata = createLocalAgentHostEndpointMetadata(userDataPath);
			assert.strictEqual((await fs.promises.stat(dirname(metadata.endpoint.path))).mode & 0o777, 0o700);
		});
	}

	test('derives the entry file name from the (type, pid, instanceId) identity hash', async () => {
		const metadata = createLocalAgentHostEndpointMetadata(userDataPath);
		await publishLocalAgentHostEndpointMetadata(userDataPath, metadata);

		// The machine nonce is stamped at publish time; it is covered by the shared-registry suite.
		const content = JSON.parse(await fs.promises.readFile(join(entriesDirectory, entryFileName(identity(metadata))), 'utf8'));
		delete content.machineNonce;
		assert.deepStrictEqual({
			files: await readEntryFileNames(),
			content,
		}, {
			files: [entryFileName(identity(metadata))],
			content: metadata,
		});
	});

	test('preserves distinct writers and removes only the exact owner', async () => {
		const first = createLocalAgentHostEndpointMetadata(userDataPath);
		const second = createLocalAgentHostEndpointMetadata(userDataPath);

		await publishLocalAgentHostEndpointMetadata(userDataPath, first);
		await publishLocalAgentHostEndpointMetadata(userDataPath, second);
		const filesWithBoth = await readEntryFileNames();

		cleanupLocalAgentHostEndpointMetadataSync(userDataPath, first);
		const filesAfterFirstRemoved = await readEntryFileNames();
		cleanupLocalAgentHostEndpointMetadataSync(userDataPath, second);

		assert.deepStrictEqual({
			filesWithBoth,
			filesAfterFirstRemoved,
			filesAfterBothRemoved: await readEntryFileNames(),
			// The shared entries directory is left in place to avoid racing a concurrent publisher.
			entriesDirectoryRetained: fs.existsSync(entriesDirectory),
		}, {
			filesWithBoth: [entryFileName(identity(first)), entryFileName(identity(second))].sort(),
			filesAfterFirstRemoved: [entryFileName(identity(second))],
			filesAfterBothRemoved: [],
			entriesDirectoryRetained: true,
		});
	});

	test('discovers compatible standalone hosts in deterministic order when publication times tie and removes only their own entries', async () => {
		const editor = createLocalAgentHostEndpointMetadata(userDataPath);
		const stable = { ...makeEntry({ type: 'standalone', pid: process.pid, instanceId: 'a' }, 'stable-token'), quality: 'stable' };
		const first = { ...makeEntry({ type: 'standalone', pid: process.pid, instanceId: 'b' }, 'first-token'), quality: 'insider' };
		const second = { ...makeEntry({ type: 'standalone', pid: process.pid, instanceId: 'c' }, 'second-token'), quality: 'insider' };
		await Promise.all([second, editor, stable, first].map(entry => publishLocalAgentHostEndpointMetadata(userDataPath, entry)));
		await Promise.all([second, editor, stable, first].map(entry => fs.promises.utimes(join(entriesDirectory, entryFileName(entry)), 1000, 1000)));

		const preferredEditor = await readLocalAgentHostEndpoint(userDataPath, 'insider', 'editor');
		const selected = await readLocalAgentHostEndpoint(userDataPath, 'insider');
		cleanupLocalAgentHostEndpointMetadataSync(userDataPath, first);
		const replacement = await readLocalAgentHostEndpoint(userDataPath, 'insider');
		cleanupLocalAgentHostEndpointMetadataSync(userDataPath, second);
		const unavailable = await readLocalAgentHostEndpoint(userDataPath, 'insider');

		assert.deepStrictEqual({
			preferredEditor: preferredEditor?.instanceId,
			selected: selected?.instanceId,
			replacement: replacement?.instanceId,
			unavailable,
			remaining: (await readLocalAgentHostEndpointRegistry(userDataPath)).map(entry => entry.instanceId),
		}, {
			preferredEditor: editor.instanceId,
			selected: first.instanceId,
			replacement: second.instanceId,
			unavailable: undefined,
			remaining: [stable.instanceId, editor.instanceId],
		});
	});

	test('orders entries by newest publication time, including legacy metadata', async () => {
		const older = makeEntry({ type: 'standalone', pid: process.pid, instanceId: 'a' }, 'older-token');
		const newer = makeEntry({ type: 'editor', pid: process.pid, instanceId: 'z' }, 'newer-token');
		const legacy = makeEntry({ type: 'standalone', pid: process.pid, instanceId: 'legacy' }, 'legacy-token');
		await Promise.all([older, newer].map(entry => publishLocalAgentHostEndpointMetadata(userDataPath, entry)));
		await fs.promises.writeFile(legacyMetadataPath, JSON.stringify([legacy]), 'utf8');
		await fs.promises.utimes(join(entriesDirectory, entryFileName(older)), 1000, 1000);
		await fs.promises.utimes(legacyMetadataPath, 2000, 2000);
		await fs.promises.utimes(join(entriesDirectory, entryFileName(newer)), 3000, 3000);

		assert.deepStrictEqual((await readLocalAgentHostEndpointRegistry(userDataPath)).map(entry => entry.instanceId), ['z', 'legacy', 'a']);
	});

	test('concurrent writers preserve every entry (no lost updates, no lock)', async () => {
		const writers = Array.from({ length: 5 }, () => createLocalAgentHostEndpointMetadata(userDataPath));

		await Promise.all(writers.map(metadata => publishLocalAgentHostEndpointMetadata(userDataPath, metadata)));

		const registry = await readLocalAgentHostEndpointRegistry(userDataPath);
		assert.deepStrictEqual({
			registered: new Set(registry.map(entry => entry.instanceId)),
			files: (await readEntryFileNames()).length,
		}, {
			registered: new Set(writers.map(writer => writer.instanceId)),
			files: 5,
		});
	});

	test('never creates a .lock artifact', async () => {
		const metadata = createLocalAgentHostEndpointMetadata(userDataPath);
		await publishLocalAgentHostEndpointMetadata(userDataPath, metadata);

		const endpointEntries = await fs.promises.readdir(endpointDirectory);
		assert.deepStrictEqual(endpointEntries.filter(name => name.endsWith('.lock')), []);
	});

	test('ignores malformed, unsupported, temp, and non-entry files without hiding valid entries', async () => {
		const live = createLocalAgentHostEndpointMetadata(userDataPath);
		await publishLocalAgentHostEndpointMetadata(userDataPath, live);

		await fs.promises.writeFile(join(entriesDirectory, 'malformed.json'), '{ this is not json', 'utf8');
		await fs.promises.writeFile(join(entriesDirectory, 'unsupported.json'), JSON.stringify({ ...makeEntry({ type: 'standalone', pid: process.pid, instanceId: 'future' }, 'x'), schemaVersion: 999 }), 'utf8');
		await fs.promises.writeFile(join(entriesDirectory, 'staging.tmp'), 'partial write', 'utf8');
		await fs.promises.writeFile(join(entriesDirectory, 'notes.txt'), 'unrelated', 'utf8');

		const registry = await readLocalAgentHostEndpointRegistry(userDataPath);
		assert.deepStrictEqual(registry.map(entry => entry.instanceId), [live.instanceId]);
	});

	test('ignores entry files whose name does not match their identity hash', async () => {
		const live = createLocalAgentHostEndpointMetadata(userDataPath);
		await publishLocalAgentHostEndpointMetadata(userDataPath, live);

		const impostor = JSON.stringify(makeEntry(identity(live), 'impostor-token'));
		const otherIdentity: IAgentHostEndpointIdentity = { type: 'standalone', pid: process.pid, instanceId: 'other' };
		const upperIdentity: IAgentHostEndpointIdentity = { type: 'standalone', pid: process.pid, instanceId: 'upper' };
		const upperName = entryFileName(upperIdentity).replace(/\.json$/, '').toUpperCase() + '.json';
		const misnamed = ['wrong.json', entryFileName(otherIdentity), upperName];
		for (const name of misnamed) {
			await fs.promises.writeFile(join(entriesDirectory, name), impostor, 'utf8');
		}

		const registry = await readLocalAgentHostEndpointRegistry(userDataPath);
		assert.deepStrictEqual({
			registry: registry.map(entry => ({ instanceId: entry.instanceId, connectionToken: entry.connectionToken })),
			misnamedRetained: misnamed.every(name => fs.existsSync(join(entriesDirectory, name))),
		}, {
			registry: [{ instanceId: live.instanceId, connectionToken: live.connectionToken }],
			misnamedRetained: true,
		});
	});

	test('filters and best-effort removes an entry whose PID is dead', async () => {
		const deadPid = spawnSync(process.execPath, ['-e', '0'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).pid!;
		const deadIdentity: IAgentHostEndpointIdentity = { type: 'standalone', pid: deadPid, instanceId: 'dead-instance' };
		const deadEntry = makeEntry(deadIdentity, 'dead-token');
		await fs.promises.writeFile(join(entriesDirectory, entryFileName(deadIdentity)), JSON.stringify(deadEntry), 'utf8');

		const live = createLocalAgentHostEndpointMetadata(userDataPath);
		await publishLocalAgentHostEndpointMetadata(userDataPath, live);

		const registry = await readLocalAgentHostEndpointRegistry(userDataPath);
		assert.deepStrictEqual({
			registered: registry.map(entry => entry.instanceId),
			deadFileRemoved: !fs.existsSync(join(entriesDirectory, entryFileName(deadIdentity))),
		}, {
			registered: [live.instanceId],
			deadFileRemoved: true,
		});
	});

	suite('shared registry across machines', function () {
		// A machine nonce exists only on Linux; elsewhere the legacy PID rule applies.
		const linuxOnly = process.platform === 'linux' ? test : test.skip;

		linuxOnly('keeps a refreshed entry of another machine, and deletes an expired one', async () => {
			const writeForeign = async (instanceId: string, ageMs: number) => {
				const foreignIdentity: IAgentHostEndpointIdentity = { type: 'standalone', pid: process.pid, instanceId };
				const foreignPath = join(entriesDirectory, entryFileName(foreignIdentity));
				await fs.promises.writeFile(foreignPath, JSON.stringify({ ...makeEntry(foreignIdentity, 'foreign-token'), machineNonce: 'another-machine-nonce' }), 'utf8');
				const modified = new Date(Date.now() - ageMs);
				await fs.promises.utimes(foreignPath, modified, modified);
				return foreignPath;
			};
			const fresh = await writeForeign('fresh', AGENT_HOST_FOREIGN_ENTRY_EXPIRY_MS - 60_000);
			const expired = await writeForeign('expired', AGENT_HOST_FOREIGN_ENTRY_EXPIRY_MS + 60_000);

			assert.deepStrictEqual({
				registry: await readLocalAgentHostEndpointRegistry(userDataPath),
				freshKept: fs.existsSync(fresh),
				expiredKept: fs.existsSync(expired),
			}, { registry: [], freshKept: true, expiredKept: false });
		});

		linuxOnly('publishes the machine nonce of this machine', async () => {
			const bootId = (await fs.promises.readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
			const pidNamespace = await fs.promises.readlink('/proc/self/ns/pid');
			const metadata = createLocalAgentHostEndpointMetadata(userDataPath);
			await publishLocalAgentHostEndpointMetadata(userDataPath, metadata);

			const written = JSON.parse(await fs.promises.readFile(join(entriesDirectory, entryFileName(metadata)), 'utf8'));
			// The same format as the Rust CLI's `machine_nonce_from_parts`.
			assert.strictEqual(written.machineNonce, `${bootId}:${pidNamespace}`);
			assert.deepStrictEqual((await readLocalAgentHostEndpointRegistry(userDataPath)).map(entry => entry.instanceId), [metadata.instanceId]);
		});
	});

	test('refresh re-publishes our entry, and never after disposal', async () => {
		const metadata = createLocalAgentHostEndpointMetadata(userDataPath);
		const entryPath = join(entriesDirectory, entryFileName(metadata));
		const refresh = startLocalAgentHostEndpointRefresh(userDataPath, metadata);

		await refresh.refresh();
		const recreated = fs.existsSync(entryPath);
		// Shutdown while a refresh is in flight: the entry must not be left behind.
		const inFlight = refresh.refresh();
		refresh.dispose();
		cleanupLocalAgentHostEndpointMetadataSync(userDataPath, metadata);
		await inFlight;
		const removedAfterInFlight = !fs.existsSync(entryPath);
		await refresh.refresh();

		assert.deepStrictEqual(
			{ recreated, removedAfterInFlight, removedAfterLaterRefresh: !fs.existsSync(entryPath) },
			{ recreated: true, removedAfterInFlight: true, removedAfterLaterRefresh: true },
		);
	});

	suite('isPidAlive', () => {
		test('returns true for the current process', () => {
			assert.strictEqual(isPidAlive(process.pid), true);
		});

		test('returns false for invalid PIDs', () => {
			assert.strictEqual(isPidAlive(0), false);
			assert.strictEqual(isPidAlive(-1), false);
			assert.strictEqual(isPidAlive(Number.NaN), false);
		});

		test('returns false for a clearly nonexistent PID', () => {
			// 2^31 - 1 is a valid signed 32-bit int but vanishingly unlikely
			// to be a live PID on any real machine.
			assert.strictEqual(isPidAlive(2147483646), false);
		});
	});

	test('merges legacy metadata.json read-only and prefers the new entry on identity collision', async () => {
		const sharedIdentity: IAgentHostEndpointIdentity = { type: 'editor', pid: process.pid, instanceId: 'shared-instance' };
		const legacyOnly = makeEntry({ type: 'standalone', pid: process.pid, instanceId: 'legacy-only' }, 'legacy-only-token');
		const legacyPayload = [makeEntry(sharedIdentity, 'legacy-token'), legacyOnly];
		await fs.promises.writeFile(legacyMetadataPath, JSON.stringify(legacyPayload), 'utf8');

		const winningEntry: ILocalAgentHostEndpointMetadata = {
			schemaVersion: 2,
			type: 'editor',
			pid: sharedIdentity.pid,
			instanceId: sharedIdentity.instanceId,
			protocolVersion: 'test-protocol',
			connectionToken: 'new-token',
			endpoint: { type: 'socket', path: join(userDataPath, 'ignored.sock') },
		};
		await publishLocalAgentHostEndpointMetadata(userDataPath, winningEntry);
		await fs.promises.utimes(join(entriesDirectory, entryFileName(winningEntry)), 1000, 1000);
		await fs.promises.utimes(legacyMetadataPath, 2000, 2000);

		const registry = await readLocalAgentHostEndpointRegistry(userDataPath);
		assert.deepStrictEqual({
			registry: registry.map(entry => ({ type: entry.type, instanceId: entry.instanceId, connectionToken: entry.connectionToken })),
			legacyUntouched: JSON.parse(await fs.promises.readFile(legacyMetadataPath, 'utf8')),
		}, {
			registry: [
				{ type: 'standalone', instanceId: 'legacy-only', connectionToken: 'legacy-only-token' },
				{ type: 'editor', instanceId: 'shared-instance', connectionToken: 'new-token' },
			],
			legacyUntouched: legacyPayload,
		});
	});

	if (process.platform !== 'win32') {
		test('writes owner-only metadata and entry permissions', async () => {
			const metadata = createLocalAgentHostEndpointMetadata(userDataPath);
			await publishLocalAgentHostEndpointMetadata(userDataPath, metadata);

			assert.deepStrictEqual({
				metadataDirectory: (await fs.promises.stat(endpointDirectory)).mode & 0o777,
				entriesDirectory: (await fs.promises.stat(entriesDirectory)).mode & 0o777,
				entryFile: (await fs.promises.stat(join(entriesDirectory, entryFileName(identity(metadata))))).mode & 0o777,
			}, {
				metadataDirectory: 0o700,
				entriesDirectory: 0o700,
				entryFile: 0o600,
			});
		});
	}
});
