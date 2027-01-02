/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFile, spawn, spawnSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import { promisify } from 'util';
import { dirname, join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { AGENT_HOST_FOREIGN_ENTRY_EXPIRY_MS, IAgentHostEndpointIdentity, IAgentHostEndpointMetadata, getAgentHostEndpointIdentityHashInput } from '../../common/agentHostEndpointRegistry.js';
import { AgentHostAutomationOnlyRegistryMarker, ILocalAgentHostEndpointMetadata, cleanupLocalAgentHostEndpointMetadataSync, createLocalAgentHostEndpointMetadata, isPidAlive, prepareLocalAgentHostEndpointMetadataDirectory, prepareLocalAgentHostEndpointSocketDirectory, publishLocalAgentHostEndpointMetadata, readLocalAgentHostEndpointRegistry, readLocalAgentHostEndpoint, readLocalAgentHostEndpointReplacingAutomationOnlyHosts, registerAgentHostYieldRoute, setAgentHostAutomationOnly, startLocalAgentHostEndpointRefresh } from '../../node/localAgentHostMetadata.js';
import { WebSocketProtocolServer } from '../../node/webSocketTransport.js';
import { NullLogService } from '../../../log/common/log.js';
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

	if (process.platform === 'win32') {
		test('publishes metadata without spawning child processes', async () => {
			await promisify(execFile)(process.execPath, [
				'--permission-audit', '--allow-addons', '--input-type=module', '--eval', `
					import assert from 'assert';
					import { execFileSync } from 'child_process';
					import { subscribe } from 'diagnostics_channel';
					import { createLocalAgentHostEndpointMetadata, publishLocalAgentHostEndpointMetadata } from ${JSON.stringify(new URL('../../node/localAgentHostMetadata.js', import.meta.url).href)};

					const children = [];
					subscribe('node:permission-model:child', ({ resource }) => children.push(resource));
					execFileSync(process.execPath, ['--version'], { windowsHide: true });
					assert.deepStrictEqual(children.splice(0), [process.execPath]);

					const userDataPath = process.argv[1];
					await publishLocalAgentHostEndpointMetadata(userDataPath, createLocalAgentHostEndpointMetadata(userDataPath));
					assert.deepStrictEqual(children, []);
				`, userDataPath,
			], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true });

			assert.strictEqual((await readEntryFileNames()).length, 1);
		});
	} else {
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

	test('advertises the automation-only marker only while the host is alone in the registry', async () => {
		const own = makeEntry({ type: 'standalone', pid: process.pid, instanceId: 'own' }, 'own-token');
		const other = makeEntry({ type: 'standalone', pid: process.pid, instanceId: 'other' }, 'other-token');
		await publishLocalAgentHostEndpointMetadata(userDataPath, own);
		const marker = new AgentHostAutomationOnlyRegistryMarker(userDataPath, own, new NullLogService());
		const ownMarker = async () => (await readLocalAgentHostEndpointRegistry(userDataPath)).find(entry => entry.instanceId === own.instanceId)?.automationOnly;
		const steps: { marked: boolean; published: true | undefined }[] = [];
		const record = async (marked: boolean) => { steps.push({ marked, published: await ownMarker() }); };

		await record(await marker.set(true));
		await record(await marker.set(false));
		await publishLocalAgentHostEndpointMetadata(userDataPath, other);
		await record(await marker.set(true));
		cleanupLocalAgentHostEndpointMetadataSync(userDataPath, other);
		await record(await marker.set(true));

		assert.deepStrictEqual(steps, [
			{ marked: true, published: true },
			{ marked: false, published: undefined },
			{ marked: false, published: undefined },
			{ marked: true, published: true },
		]);
	});

	test('refresh preserves concurrent automation-only changes and stops after yielding', async () => {
		const own = makeEntry({ type: 'standalone', pid: process.pid, instanceId: 'own' }, 'own-token');
		await publishLocalAgentHostEndpointMetadata(userDataPath, own);
		const marker = new AgentHostAutomationOnlyRegistryMarker(userDataPath, own, new NullLogService());
		const refresh = startLocalAgentHostEndpointRefresh(userDataPath, own, undefined, () => marker.refresh());
		const published = async () => (await readLocalAgentHostEndpointRegistry(userDataPath)).find(entry => entry.instanceId === own.instanceId)?.automationOnly;

		try {
			await Promise.all([marker.set(true), refresh.refresh()]);
			assert.strictEqual(await published(), true);
			await Promise.all([refresh.refresh(), marker.set(false)]);
			assert.strictEqual(await published(), undefined);
			await marker.set(true);
			assert.strictEqual(await marker.yield(() => true), true);
			cleanupLocalAgentHostEndpointMetadataSync(userDataPath, own);
			await refresh.refresh();
			assert.strictEqual(await published(), undefined);
			assert.strictEqual(fs.existsSync(join(entriesDirectory, entryFileName(own))), false);
		} finally {
			marker.dispose();
			refresh.dispose();
			cleanupLocalAgentHostEndpointMetadataSync(userDataPath, own);
		}
	});

	test('applies automation-only requests only through a live published marker', async () => {
		const own = makeEntry({ type: 'standalone', pid: process.pid, instanceId: 'own' }, 'own-token');
		await publishLocalAgentHostEndpointMetadata(userDataPath, own);
		const marker = new AgentHostAutomationOnlyRegistryMarker(userDataPath, own, new NullLogService());
		const published = async () => (await readLocalAgentHostEndpointRegistry(userDataPath)).map(entry => entry.automationOnly);

		const withoutEndpoint = await setAgentHostAutomationOnly(Promise.resolve(undefined), true);
		const failedStart = await setAgentHostAutomationOnly(Promise.reject(new Error('listen failed')), true);
		const forwarded = await setAgentHostAutomationOnly(Promise.resolve(marker), true);
		const forwardedEntries = await published();
		marker.dispose();
		cleanupLocalAgentHostEndpointMetadataSync(userDataPath, own);
		const afterShutdown = await setAgentHostAutomationOnly(Promise.resolve(marker), false);

		assert.deepStrictEqual({ withoutEndpoint, failedStart, forwarded, forwardedEntries, afterShutdown, afterShutdownEntries: await published() }, {
			withoutEndpoint: false,
			failedStart: false,
			forwarded: true,
			forwardedEntries: [true],
			afterShutdown: false,
			// A late request must not recreate the entry that shutdown removed.
			afterShutdownEntries: [],
		});
	});

	async function startAutomationOnlyHost(canYield: () => boolean): Promise<{ readonly entry: IAgentHostEndpointMetadata; readonly yields: number[]; readonly exited: Promise<void>; readonly alive: () => boolean; readonly dispose: () => void }> {
		const child = spawn(process.execPath, ['-e', 'setInterval(() => { }, 1000)'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' });
		const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
		const server = await WebSocketProtocolServer.create({ port: 0, connectionTokenValidate: token => token === 'other-server-token' }, new NullLogService());
		await server.whenListening;
		const entry = { ...makeEntry({ type: 'standalone', pid: child.pid!, instanceId: 'automation-only' }, 'other-server-token'), endpoint: { type: 'tcp' as const, host: '127.0.0.1', port: server.boundPort! } };
		await publishLocalAgentHostEndpointMetadata(userDataPath, entry);
		const marker = new AgentHostAutomationOnlyRegistryMarker(userDataPath, entry, new NullLogService());
		await marker.set(true);
		const yields: number[] = [];
		const route = registerAgentHostYieldRoute(server, marker, canYield, () => {
			yields.push(child.pid!);
			child.kill();
		});
		return {
			entry: { ...entry, automationOnly: true },
			yields,
			exited,
			alive: () => isPidAlive(child.pid!),
			dispose: () => {
				route.dispose();
				marker.dispose();
				server.dispose();
				child.kill();
			},
		};
	}

	test('asks an automation-only host of another server to yield when no other host can be shared', async () => {
		const host = await startAutomationOnlyHost(() => true);
		try {
			const selected = await readLocalAgentHostEndpointReplacingAutomationOnlyHosts(userDataPath, undefined, 'own-token');
			await host.exited;

			assert.deepStrictEqual({ selected: selected?.instanceId, yields: host.yields.length, alive: host.alive() }, { selected: undefined, yields: 1, alive: false });
		} finally {
			host.dispose();
		}
	});

	test('shares an automation-only host that declines to yield', async () => {
		// A client connected after the registry was read, so the host is no longer only kept alive for Automations.
		const host = await startAutomationOnlyHost(() => false);
		try {
			const selected = await readLocalAgentHostEndpointReplacingAutomationOnlyHosts(userDataPath, undefined, 'own-token');

			assert.deepStrictEqual({ selected: selected?.instanceId, yields: host.yields.length, alive: host.alive() }, { selected: host.entry.instanceId, yields: 0, alive: true });
		} finally {
			host.dispose();
		}
	});

	test('a host that already agreed to yield keeps agreeing and stops publishing its marker', async () => {
		const own = makeEntry({ type: 'standalone', pid: process.pid, instanceId: 'own' }, 'own-token');
		await publishLocalAgentHostEndpointMetadata(userDataPath, own);
		const marker = new AgentHostAutomationOnlyRegistryMarker(userDataPath, own, new NullLogService());
		const unmarked = await marker.yield(() => true);
		await marker.set(true);
		const first = await marker.yield(() => true);
		const again = await marker.yield(() => false);
		const setAfterYield = await marker.set(false);

		assert.deepStrictEqual({ unmarked, first, again, setAfterYield, published: (await readLocalAgentHostEndpointRegistry(userDataPath)).map(entry => entry.automationOnly) }, {
			unmarked: false,
			first: true,
			again: true,
			setAfterYield: false,
			// A host on its way out stays marked, so no one shares it.
			published: [true],
		});
	});

	test('shares another live host instead of asking an automation-only host to yield', async () => {
		const child = spawn(process.execPath, ['-e', 'setInterval(() => { }, 1000)'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' });
		try {
			const automationOnly = { ...makeEntry({ type: 'standalone', pid: child.pid!, instanceId: 'automation-only' }, 'other-server-token'), automationOnly: true as const };
			const shared = makeEntry({ type: 'standalone', pid: process.pid, instanceId: 'shared' }, 'shared-token');
			await publishLocalAgentHostEndpointMetadata(userDataPath, shared);
			await fs.promises.utimes(join(entriesDirectory, entryFileName(shared)), 1000, 1000);
			await publishLocalAgentHostEndpointMetadata(userDataPath, automationOnly);

			const selected = await readLocalAgentHostEndpointReplacingAutomationOnlyHosts(userDataPath, undefined, 'own-token');

			assert.deepStrictEqual({ selected: selected?.instanceId, automationOnlyAlive: isPidAlive(child.pid!) }, { selected: shared.instanceId, automationOnlyAlive: true });
		} finally {
			child.kill();
		}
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
