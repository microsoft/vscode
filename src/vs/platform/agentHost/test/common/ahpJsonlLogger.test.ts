/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { basename, dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { Schemas } from '../../../../base/common/network.js';
import { FileService } from '../../../files/common/fileService.js';
import { IFileWriteOptions } from '../../../files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../files/common/inMemoryFilesystemProvider.js';
import { createInMemoryFileService, SequencedInMemoryFileSystemProvider } from '../../../files/test/common/inMemoryFileService.js';
import { NullLogService } from '../../../log/common/log.js';
import { AhpJsonlLogger, AhpJsonlLogRetention, getAhpLogByteLength, isAhpJsonlLoggingEnabled, isAhpLogFileFor, stringifyAhpLogEntry } from '../../common/ahpJsonlLogger.js';
import { AnswerShellAuthenticationExtensionMethod, RegisterGitHubEnvironmentExtensionMethod } from '../../common/agentHostExtensionProtocol.js';
import { ClientForwardingDataNotification, ClientGitCredentialExtensionMethod } from '../../common/clientForwardingProtocol.js';

suite('AhpJsonlLogger', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('redacts direct and fragmented channel payloads without changing messages', () => {
		for (const method of ['tcp/data', 'channel/frame']) {
			const message = { jsonrpc: '2.0', method, params: { channel: 'ahp-tcp:/test', data: 'private bytes', final: true } };
			const logged = JSON.parse(stringifyAhpLogEntry(message));
			assert.deepStrictEqual(logged, { ...message, params: { ...message.params, data: '<redacted channel payload>' } });
			assert.strictEqual(message.params.data, 'private bytes');
		}
	});

	test('does not record inspection of its own logs or log-only file-watch changes', async () => {
		const files = createInMemoryFileService(store, Schemas.file);
		const logger = store.add(new AhpJsonlLogger({
			logsHome: URI.file('/inspection-logs'), logId: 'host', connectionId: 'client', transport: 'mission-control',
		}, files, new NullLogService()));
		let inspectedPayloads = 0;
		for (const [index, method] of ['resourceRead', 'resourceResolve', 'resourceList', 'resourceRequest', 'createResourceWatch'].entries()) {
			logger.log({ jsonrpc: '2.0', id: index, method, params: { uri: logger.resource.toString() } }, 'c2s');
			logger.log({ jsonrpc: '2.0', id: index, get result() { inspectedPayloads++; return 'log contents'; } }, 's2c');
		}
		logger.log({ method: 'action', params: { action: { type: 'resourceWatch/changed', changes: { items: [{ uri: logger.resource.toString() }] } } } }, 's2c');
		logger.log({ jsonrpc: '2.0', id: 99, method: 'resourceRead', params: { uri: 'file:///workspace/code.ts' } }, 'c2s');
		logger.log({ jsonrpc: '2.0', id: 99, result: 'source code' }, 's2c');
		await logger.flush();
		assert.deepStrictEqual({
			inspectedPayloads,
			ids: (await files.readFile(logger.resource)).value.toString().trim().split('\n').map(line => JSON.parse(line).id),
		}, { inspectedPayloads: 0, ids: [99, 99] });
	});

	test('applies live capture changes before serialization without resetting the shared budget', async () => {
		const files = store.add(new FileService(new NullLogService()));
		const provider = store.add(new RecordingInMemoryFileSystemProvider());
		store.add(files.registerProvider('file', provider));
		let enabled = false;
		let serializations = 0;
		const logger = store.add(new AhpJsonlLogger({
			logsHome: URI.file('/live-budget'), logId: 'host', connectionId: 'client', transport: 'mission-control',
			maxTotalSizeBytes: 500, isEnabled: () => enabled,
		}, files, new NullLogService()));
		const message = { get result() { serializations++; return 'captured'; } };
		logger.log(message, 's2c');
		await logger.flush();
		const disabledWrites = provider.writeCount;
		enabled = true;
		logger.log(message, 's2c');
		await logger.flush();
		enabled = false;
		logger.log(message, 's2c');
		enabled = true;
		for (let id = 0; id < 20; id++) {
			logger.log({ id, result: 'x'.repeat(100) }, 's2c');
		}
		await logger.flush();
		enabled = false;
		enabled = true;
		logger.log(message, 's2c');
		await logger.flush();
		assert.deepStrictEqual({
			disabledWrites, serializations,
			wroteSomeData: provider.writtenBytes > 0,
			withinBudget: provider.writtenBytes <= 500,
		}, { disabledWrites: 0, serializations: 1, wroteSomeData: true, withinBudget: true });
	});

	test('enables default capture only in Insiders and respects explicit host overrides', () => {
		assert.deepStrictEqual([
			isAhpJsonlLoggingEnabled('stable'),
			isAhpJsonlLoggingEnabled('insider'),
			isAhpJsonlLoggingEnabled('exploration'),
			isAhpJsonlLoggingEnabled(undefined),
			isAhpJsonlLoggingEnabled('stable', 'true'),
			isAhpJsonlLoggingEnabled('insider', 'false'),
		], [false, true, false, false, true, false]);
	});

	test('shares the cumulative byte budget across concurrent connections, reconnects and rotation', async () => {
		const warnings: string[] = [];
		const log = new class extends NullLogService {
			override warn(message: string): void { warnings.push(message); }
		}();
		const files = store.add(new FileService(log));
		const provider = store.add(new RecordingInMemoryFileSystemProvider());
		store.add(files.registerProvider('file', provider));
		const logsHome = URI.file('/shared-budget');
		const maxTotalSizeBytes = 2000;
		const loggers: AhpJsonlLogger[] = [];
		for (let generation = 0; generation < 20; generation++) {
			const logger = store.add(new AhpJsonlLogger({
				logsHome, logId: `host-${generation}`, connectionId: `connection-${generation}`, transport: 'websocket',
				maxTotalSizeBytes, maxFileSizeBytes: 1, maxFiles: 2,
			}, files, log));
			for (let id = 0; id < 3; id++) {
				logger.log({ id, result: '你好' }, id % 2 ? 'c2s' : 's2c');
			}
			loggers.push(logger);
			if (generation < 2) {
				await logger.flush();
				logger.dispose();
			}
		}
		await Promise.all(loggers.map(logger => logger.flush()));
		const writeCount = provider.writeCount;
		const writtenBytes = provider.writtenBytes;
		let serializations = 0;
		const reconnected = store.add(new AhpJsonlLogger({
			logsHome, logId: 'reconnected', connectionId: 'new', transport: 'local',
		}, files, log));
		reconnected.log({ get result() { serializations++; return 'must not serialize'; } }, 's2c');
		await reconnected.flush();
		assert.deepStrictEqual({
			wroteSomeData: writtenBytes > 0,
			withinBudget: writtenBytes <= maxTotalSizeBytes,
			warnings: warnings.length,
			serializations,
			furtherWrites: provider.writeCount - writeCount,
		}, { wroteSomeData: true, withinBudget: true, warnings: 1, serializations: 0, furtherWrites: 0 });
	});

	test('allows the exact byte budget but does not exceed it with dropped-entry markers', async () => {
		const log = new NullLogService();
		const files = store.add(new FileService(log));
		const provider = store.add(new RecordingInMemoryFileSystemProvider());
		store.add(files.registerProvider('file', provider));
		const message = { id: 1, result: '你好' };
		const maxTotalSizeBytes = VSBuffer.fromString(`${JSON.stringify({
			...message,
			_ahpLog: { ts: new Date().toISOString(), dir: 's2c', connectionId: 'client', transport: 'local' },
		})}\n`).byteLength;
		const logger = store.add(new AhpJsonlLogger({
			logsHome: URI.file('/exact-budget'), logId: 'host', connectionId: 'client', transport: 'local',
			maxTotalSizeBytes, maxPendingBytes: 1,
		}, files, log));
		logger.log(message, 's2c');
		logger.log({ id: 2 }, 's2c');
		await logger.flush();
		logger.log({ id: 3 }, 'c2s');
		await logger.flush();
		assert.deepStrictEqual({
			writtenBytes: provider.writtenBytes,
			writeCount: provider.writeCount,
			ids: (await files.readFile(logger.resource)).value.toString().trim().split('\n').map(line => JSON.parse(line).id),
		}, { writtenBytes: maxTotalSizeBytes, writeCount: 1, ids: [1] });
	});

	test('rejects an entry larger than the remaining budget without creating a log file', async () => {
		const files = store.add(new FileService(new NullLogService()));
		const provider = store.add(new RecordingInMemoryFileSystemProvider());
		store.add(files.registerProvider('file', provider));
		const logger = store.add(new AhpJsonlLogger({
			logsHome: URI.file('/oversized-budget'), logId: 'host', connectionId: 'client', transport: 'local',
			maxTotalSizeBytes: 1,
		}, files, new NullLogService()));
		logger.log({ id: 1 }, 's2c');
		await logger.flush();
		assert.deepStrictEqual({
			writtenBytes: provider.writtenBytes,
			fileExists: await files.exists(logger.resource),
		}, { writtenBytes: 0, fileExists: false });
	});

	test('writes canonical JSON-RPC JSONL with metadata at the root', async () => {
		const fileService = createInMemoryFileService(store, Schemas.file);

		const logger = store.add(new AhpJsonlLogger(
			{ logsHome: URI.file('/logs'), logId: 'logical-host', connectionId: 'conn:1', transport: 'websocket' },
			fileService,
			new NullLogService(),
		));

		const requestText = '{"jsonrpc":"2.0","id":"request-1","method":"initialize","params":{"protocolVersion":1}}';
		const uri = URI.parse('ahp-session:/session-1');
		logger.log(JSON.parse(requestText), 'c2s', getAhpLogByteLength(requestText));
		logger.log({ jsonrpc: '2.0', id: 2, result: { ok: true } }, 's2c');
		logger.log({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Nope' } }, 's2c');
		logger.log({ jsonrpc: '2.0', method: 'notification', params: { uri } }, 's2c');
		await logger.flush();

		const content = (await fileService.readFile(logger.resource)).value.toString();
		const lines = content.split('\n').filter(Boolean);
		const parsed = lines.map(line => JSON.parse(line));

		assert.deepStrictEqual(parsed.map(entry => ({
			jsonrpc: entry.jsonrpc,
			id: entry.id,
			method: entry.method,
			hasResult: Object.hasOwn(entry, 'result'),
			hasError: Object.hasOwn(entry, 'error'),
			params: entry.params,
			log: entry._ahpLog,
		})), [
			{
				jsonrpc: '2.0',
				id: 'request-1',
				method: 'initialize',
				hasResult: false,
				hasError: false,
				params: { protocolVersion: 1 },
				log: {
					ts: parsed[0]._ahpLog.ts,
					dir: 'c2s',
					connectionId: 'conn:1',
					transport: 'websocket',
					byteLength: getAhpLogByteLength(requestText),
				},
			},
			{
				jsonrpc: '2.0',
				id: 2,
				method: undefined,
				hasResult: true,
				hasError: false,
				params: undefined,
				log: {
					ts: parsed[1]._ahpLog.ts,
					dir: 's2c',
					connectionId: 'conn:1',
					transport: 'websocket',
				},
			},
			{
				jsonrpc: '2.0',
				id: null,
				method: undefined,
				hasResult: false,
				hasError: true,
				params: undefined,
				log: {
					ts: parsed[2]._ahpLog.ts,
					dir: 's2c',
					connectionId: 'conn:1',
					transport: 'websocket',
				},
			},
			{
				jsonrpc: '2.0',
				id: undefined,
				method: 'notification',
				hasResult: false,
				hasError: false,
				params: { uri: uri.toString() },
				log: {
					ts: parsed[3]._ahpLog.ts,
					dir: 's2c',
					connectionId: 'conn:1',
					transport: 'websocket',
				},
			},
		]);
		assert.strictEqual(isAhpLogFileFor('logical-host', basename(logger.resource)), true);

		for (const entry of parsed) {
			assert.strictEqual(entry.jsonrpc, '2.0');
			assert.ok(entry.method !== undefined || (entry.id !== undefined && (Object.hasOwn(entry, 'result') || Object.hasOwn(entry, 'error'))));
		}
	});

	test('rotates JSONL files and keeps bounded history', async () => {
		const fileService = createInMemoryFileService(store, Schemas.file);

		const logger = store.add(new AhpJsonlLogger(
			{ logsHome: URI.file('/logs'), logId: 'logical-host', connectionId: 'rotating', transport: 'websocket', maxFileSizeBytes: 1, maxFiles: 2 },
			fileService,
			new NullLogService(),
		));
		const firstResource = logger.resource;
		const currentBaseName = basename(firstResource, '.jsonl');
		const rotated1 = joinPath(dirname(firstResource), `${currentBaseName}.1.jsonl`);
		const rotated2 = joinPath(dirname(firstResource), `${currentBaseName}.2.jsonl`);

		logger.log({ jsonrpc: '2.0', id: 1, result: 'one' }, 's2c');
		logger.log({ jsonrpc: '2.0', id: 2, result: 'two' }, 's2c');
		logger.log({ jsonrpc: '2.0', id: 3, result: 'three' }, 's2c');
		await logger.flush();

		const lines = [
			...(await fileService.readFile(rotated1)).value.toString().split('\n').filter(Boolean),
			...(await fileService.readFile(rotated2)).value.toString().split('\n').filter(Boolean),
		];
		const parsed = lines.map(line => JSON.parse(line));

		assert.deepStrictEqual({
			firstFileExists: await fileService.exists(firstResource),
			ids: parsed.map(entry => entry.id),
			segmentsMatchLogicalHost: [rotated1, rotated2].every(resource => isAhpLogFileFor('logical-host', basename(resource))),
			rootsAreJsonRpc: parsed.every(entry => entry.jsonrpc === '2.0' && (entry.method !== undefined || (entry.id !== undefined && (Object.hasOwn(entry, 'result') || Object.hasOwn(entry, 'error'))))),
		}, {
			firstFileExists: false,
			ids: [2, 3],
			segmentsMatchLogicalHost: true,
			rootsAreJsonRpc: true,
		});
	});

	test('redacts authentication tokens without mutating live requests, including oversized entries', async () => {
		const fileService = createInMemoryFileService(store, Schemas.file);
		const logger = store.add(new AhpJsonlLogger(
			{ logsHome: URI.file('/logs'), logId: 'authentication', connectionId: 'client', transport: 'mission-control' },
			fileService, new NullLogService(),
		));
		const request = { jsonrpc: '2.0', id: 1, method: 'authenticate', params: { resource: 'https://api.github.com', token: 'private-token', scopes: ['copilot'] } };
		logger.log(request, 'c2s');
		logger.log({ ...request, id: 2, params: { ...request.params, extra: 'x'.repeat(2 * 1024 * 1024) } }, 'c2s');
		await logger.flush();
		const content = (await fileService.readFile(logger.resource)).value.toString();
		const entries = content.trim().split('\n').map(line => JSON.parse(line));
		assert.deepStrictEqual({
			tokens: entries.map(entry => entry.params.token),
			resources: entries.map(entry => entry.params.resource),
			containsCredential: content.includes(request.params.token),
			liveToken: request.params.token,
			truncated: entries[1]._ahpLog.truncated,
		}, {
			tokens: ['<redacted>', '<redacted>'],
			resources: ['https://api.github.com', 'https://api.github.com'],
			containsCredential: false, liveToken: 'private-token', truncated: true,
		});
	});

	test('redacts GitHub environment credentials without mutating live requests, including oversized entries', async () => {
		const fileService = createInMemoryFileService(store, Schemas.file);
		const logger = store.add(new AhpJsonlLogger(
			{ logsHome: URI.file('/logs'), logId: 'github-environment', connectionId: 'client', transport: 'websocket' },
			fileService, new NullLogService(),
		));
		const request = { jsonrpc: '2.0', id: 1, method: RegisterGitHubEnvironmentExtensionMethod, params: { accountId: '42', credential: 'private-credential' } };
		logger.log(request, 'c2s');
		logger.log({ ...request, id: 2, params: { ...request.params, extra: 'x'.repeat(2 * 1024 * 1024) } }, 'c2s');
		await logger.flush();
		const content = (await fileService.readFile(logger.resource)).value.toString();
		const entries = content.trim().split('\n').map(line => JSON.parse(line));
		assert.deepStrictEqual({
			credentials: entries.map(entry => entry.params.credential),
			accountIds: entries.map(entry => entry.params.accountId),
			containsCredential: content.includes(request.params.credential),
			liveCredential: request.params.credential,
			truncated: entries[1]._ahpLog.truncated,
		}, {
			credentials: ['<redacted>', '<redacted>'],
			accountIds: ['42', '42'],
			containsCredential: false, liveCredential: 'private-credential', truncated: true,
		});
	});

	test('redacts shell authentication answers without mutating live requests, including oversized entries', async () => {
		const fileService = createInMemoryFileService(store, Schemas.file);
		const logger = store.add(new AhpJsonlLogger(
			{ logsHome: URI.file('/logs'), logId: 'shell-authentication', connectionId: 'client', transport: 'websocket' },
			fileService, new NullLogService(),
		));
		const request = { jsonrpc: '2.0', id: 1, method: AnswerShellAuthenticationExtensionMethod, params: { chat: 'ahp-chat://copilot/s/c', requestId: 'r', answer: 'private-password' } };
		logger.log(request, 'c2s');
		logger.log({ ...request, id: 2, params: { ...request.params, extra: 'x'.repeat(2 * 1024 * 1024) } }, 'c2s');
		await logger.flush();
		const content = (await fileService.readFile(logger.resource)).value.toString();
		const entries = content.trim().split('\n').map(line => JSON.parse(line));
		assert.deepStrictEqual({
			answers: entries.map(entry => entry.params.answer),
			requestIds: entries.map(entry => entry.params.requestId),
			containsAnswer: content.includes(request.params.answer),
			liveAnswer: request.params.answer,
			truncated: entries[1]._ahpLog.truncated,
		}, {
			answers: ['<redacted>', '<redacted>'],
			requestIds: ['r', 'r'],
			containsAnswer: false, liveAnswer: 'private-password', truncated: true,
		});
	});

	test('bounds shared history across reconnects and concurrent writers while preserving unrelated files', async () => {
		const log = new NullLogService();
		const files = store.add(new FileService(log));
		store.add(files.registerProvider(Schemas.file, store.add(new SequencedInMemoryFileSystemProvider())));
		const logsHome = URI.file('/logs');
		const unrelated = joinPath(logsHome, 'ahp', 'unrelated.jsonl');
		await files.writeFile(unrelated, VSBuffer.fromString('unrelated'));
		const retention = new AhpJsonlLogRetention({ logsHome, logId: 'relay', maxFiles: 3, maxSizeBytes: 1024 * 1024 }, files, log);
		const loggers: AhpJsonlLogger[] = [];
		for (let generation = 0; generation < 12; generation++) {
			const logger = store.add(new AhpJsonlLogger({
				logsHome, logId: 'relay', connectionId: `mobile-${generation}`, transport: 'mission-control', retention,
			}, files, log));
			logger.log({ id: generation, method: 'initialize' }, 'c2s');
			await logger.flush();
			logger.dispose();
			loggers.push(logger);
		}
		const afterReconnects = (await files.resolve(joinPath(logsHome, 'ahp'))).children!.length;
		loggers.length = 0;
		for (let generation = 0; generation < 12; generation++) {
			const logger = store.add(new AhpJsonlLogger({
				logsHome, logId: 'relay', connectionId: `concurrent-${generation}`, transport: 'mission-control', retention, maxFileSizeBytes: 500,
			}, files, log));
			logger.log({ id: 99, result: 'new activity' }, 's2c');
			loggers.push(logger);
		}
		await Promise.all(loggers.map(logger => logger.flush()));
		const retained = (await files.resolve(joinPath(logsHome, 'ahp'))).children!;
		const records = await Promise.all(retained.filter(file => isAhpLogFileFor('relay', file.name)).map(async file =>
			JSON.parse((await files.readFile(file.resource)).value.toString().trim())));
		const resumed = loggers[0];
		const resumedResource = resumed.resource;
		const wasPruned = !await files.exists(resumedResource);
		resumed.log({ id: 100, result: 'x'.repeat(200) }, 's2c');
		await resumed.flush();
		assert.deepStrictEqual({
			afterReconnects,
			afterConcurrentWrites: retained.length,
			ids: records.map(entry => entry.id),
			unrelated: (await files.readFile(unrelated)).value.toString(),
			resumed: { wasPruned, sameSegment: resumed.resource.toString() === resumedResource.toString(), id: JSON.parse((await files.readFile(resumed.resource)).value.toString().trim()).id },
		}, {
			afterReconnects: 4, afterConcurrentWrites: 4, ids: [99, 99, 99], unrelated: 'unrelated',
			resumed: { wasPruned: true, sameSegment: true, id: 100 },
		});
	});

	test('bounds aggregate bytes across loggers and rotated segments', async () => {
		const log = new NullLogService();
		const files = store.add(new FileService(log));
		store.add(files.registerProvider('file', store.add(new InMemoryFileSystemProvider())));
		const logsHome = URI.file('/logs');
		const retention = new AhpJsonlLogRetention({ logsHome, logId: 'relay', maxFiles: 10, maxSizeBytes: 500 }, files, log);
		for (let generation = 0; generation < 4; generation++) {
			const logger = store.add(new AhpJsonlLogger({
				logsHome, logId: 'relay', connectionId: `mobile-${generation}`, transport: 'mission-control',
				retention, maxFileSizeBytes: 1,
			}, files, log));
			for (let id = 0; id < 3; id++) {
				logger.log({ id, result: 'x'.repeat(200) }, 's2c');
			}
			await logger.flush();
		}
		const retained = (await files.resolve(joinPath(logsHome, 'ahp'), { resolveMetadata: true })).children!;
		assert.deepStrictEqual({
			bytesWithinBudget: retained.reduce((size, file) => size + (file.size ?? 0), 0) <= 500,
			fileCount: retained.length,
			latest: JSON.parse((await files.readFile(retained[0].resource)).value.toString().trim()).id,
		}, { bytesWithinBudget: true, fileCount: 1, latest: 2 });
	});

	test('redacts client certificate responses without modifying the live result', () => {
		const response = { jsonrpc: '2.0', id: 1, result: { certificates: ['PRIVATE CLIENT CA'] } };
		assert.deepStrictEqual({
			logged: JSON.parse(stringifyAhpLogEntry(response)).result.certificates,
			live: response.result.certificates,
		}, { logged: '<redacted>', live: ['PRIVATE CLIENT CA'] });
	});

	test('redacts a VS Code Server connection token without modifying the live result', () => {
		const response = { jsonrpc: '2.0', id: 1, result: { connectionToken: 'PRIVATE' } };
		assert.deepStrictEqual({ logged: JSON.parse(stringifyAhpLogEntry(response)).result, live: response.result }, {
			logged: { connectionToken: '<redacted>' }, live: { connectionToken: 'PRIVATE' },
		});
	});

	test('redacts native MCP configurations, installation answers and preparation credentials without mutating messages', () => {
		const messages = [
			{ jsonrpc: '2.0', id: 1, method: 'vscode/addMcpServerConfiguration', params: { provider: 'copilotcli', name: 'docs', config: { type: 'http', url: 'https://example.com/?token=PRIVATE', headers: { Authorization: 'PRIVATE' } } } },
			{ jsonrpc: '2.0', id: 2, method: 'vscode/applyCustomizationInstallation', params: { provider: 'copilotcli', request: { ownershipToken: 'PRIVATE', answers: { secrets: [{ placeholder: 'token', value: 'PRIVATE' }] } } } },
			{ jsonrpc: '2.0', id: 3, result: { kind: 'review', hostGeneration: 'generation', ownershipToken: 'PRIVATE', review: { env: { TOKEN: 'PRIVATE' }, endpoint: 'https://example.com/?token=PRIVATE' } } },
			{ jsonrpc: '2.0', id: 4, result: { kind: 'configuration', hostGeneration: 'generation', ownershipToken: 'PRIVATE', choices: [{ env: { TOKEN: 'PRIVATE' } }] } },
		];
		const before = JSON.stringify(messages);
		const logged = messages.map(message => JSON.parse(stringifyAhpLogEntry(message)));
		assert.deepStrictEqual({ logged, containsSecret: JSON.stringify(logged).includes('PRIVATE'), unchanged: before === JSON.stringify(messages) }, {
			logged: [
				{ jsonrpc: '2.0', id: 1, method: 'vscode/addMcpServerConfiguration', params: { provider: 'copilotcli', content: '<redacted customization mutation>' } },
				{ jsonrpc: '2.0', id: 2, method: 'vscode/applyCustomizationInstallation', params: { provider: 'copilotcli', content: '<redacted customization mutation>' } },
				{ jsonrpc: '2.0', id: 3, result: { kind: 'review', hostGeneration: 'generation', content: '<redacted customization preparation>' } },
				{ jsonrpc: '2.0', id: 4, result: { kind: 'configuration', hostGeneration: 'generation', content: '<redacted customization preparation>' } },
			],
			containsSecret: false, unchanged: true,
		});
	});

	test('redacts forwarded Git credentials, Git configuration and agent data without modifying the live messages', () => {
		const messages = [
			{ jsonrpc: '2.0', id: 1, method: ClientGitCredentialExtensionMethod, params: { operation: 'store', input: 'password=secret\n' } },
			{ jsonrpc: '2.0', id: 1, result: { gitCredential: 'password=secret\n' } },
			{ jsonrpc: '2.0', id: 2, result: { user: { name: 'User' }, gitGlobalConfig: { config: 'W2h0dHBdIGV4dHJhaGVhZGVyID0gdG9rZW4=' } } },
			{ jsonrpc: '2.0', method: ClientForwardingDataNotification, params: { connection: 3, data: 'c2lnbmF0dXJl' } },
		];
		const live = JSON.stringify(messages);
		assert.deepStrictEqual({ logged: messages.map(message => JSON.parse(stringifyAhpLogEntry(message))), unchanged: JSON.stringify(messages) === live }, {
			logged: [
				{ jsonrpc: '2.0', id: 1, method: ClientGitCredentialExtensionMethod, params: { operation: 'store', input: '<redacted>' } },
				{ jsonrpc: '2.0', id: 1, result: { gitCredential: '<redacted>' } },
				{ jsonrpc: '2.0', id: 2, result: { user: { name: 'User' }, gitGlobalConfig: '<redacted>' } },
				{ jsonrpc: '2.0', method: ClientForwardingDataNotification, params: { connection: 3, data: '<redacted channel payload>' } },
			],
			unchanged: true,
		});
	});

	test('redacts Assisted permissions feedback in dispatched confirmations without modifying the live action', () => {
		const action = { type: 'chat/toolCallConfirmed', turnId: 't', toolCallId: 'tc', approved: true, _meta: { 'agentHost.permissionDecisionSource': 'human_response', 'vscode.assistedApprovalFeedback': 'Private note' } };
		const message = { jsonrpc: '2.0', method: 'dispatchAction', params: { channel: 'ahp-chat:/c', clientSeq: 1, action } };
		assert.deepStrictEqual({
			logged: JSON.parse(stringifyAhpLogEntry(message)).params.action._meta,
			live: action._meta['vscode.assistedApprovalFeedback'],
		}, {
			logged: { 'agentHost.permissionDecisionSource': 'human_response', 'vscode.assistedApprovalFeedback': '<redacted permission feedback>' },
			live: 'Private note',
		});
	});

	test('preserves existing authentication redaction markers', () => {
		assert.deepStrictEqual(['<redacted>', '[REDACTED]'].map(token => JSON.parse(stringifyAhpLogEntry({
			method: 'authenticate', params: { token },
		})).params.token), ['<redacted>', '[REDACTED]']);
	});

	test('redacts an authentication ID token, also when the access token was redacted upstream', () => {
		assert.deepStrictEqual(['private-token', '[REDACTED]'].map(token => JSON.parse(stringifyAhpLogEntry({
			method: 'authenticate', params: { token, idToken: 'private-id-token' },
		})).params), [{ token: '<redacted>', idToken: '<redacted>' }, { token: '[REDACTED]', idToken: '<redacted>' }]);
	});

	test('coalesces synchronously queued log calls into a single write', async () => {
		const fileService = store.add(new FileService(new NullLogService()));
		const provider = store.add(new RecordingInMemoryFileSystemProvider());
		store.add(fileService.registerProvider('file', provider));

		const logger = store.add(new AhpJsonlLogger(
			{ logsHome: URI.file('/logs'), logId: 'batched', connectionId: 'batched', transport: 'websocket' },
			fileService,
			new NullLogService(),
		));

		const messageCount = 50;
		for (let i = 0; i < messageCount; i++) {
			logger.log({ jsonrpc: '2.0', id: i, result: { ok: true } }, 's2c');
		}
		await logger.flush();

		const content = (await fileService.readFile(logger.resource)).value.toString();
		const lines = content.split('\n').filter(Boolean);
		const ids = lines.map(line => JSON.parse(line).id);

		// All 50 log() calls are queued synchronously, so they all land in the
		// first drain and must be coalesced into exactly one writeFile.
		assert.deepStrictEqual({
			lineCount: lines.length,
			idsInOrder: ids,
			writeCount: provider.writeCount,
		}, {
			lineCount: messageCount,
			idsInOrder: Array.from({ length: messageCount }, (_, i) => i),
			writeCount: 1,
		});
	});

	test('bounds pending log data and records dropped entries', async () => {
		const fileService = createInMemoryFileService(store, Schemas.file);

		const logger = store.add(new AhpJsonlLogger(
			{ logsHome: URI.file('/logs'), logId: 'bounded', connectionId: 'bounded', transport: 'websocket', maxPendingBytes: 1 },
			fileService,
			new NullLogService(),
		));

		logger.log({ jsonrpc: '2.0', id: 1, result: 'written' }, 's2c');
		logger.log({ jsonrpc: '2.0', id: 2, result: 'dropped' }, 's2c');
		logger.log({ jsonrpc: '2.0', id: 3, result: 'dropped' }, 's2c');
		await logger.flush();

		const entries = (await fileService.readFile(logger.resource)).value.toString().split('\n').filter(Boolean).map(line => JSON.parse(line));
		assert.deepStrictEqual(entries.map(entry => ({
			id: entry.id,
			droppedEntries: entry._ahpLog.droppedEntries,
		})), [
			{ id: 1, droppedEntries: undefined },
			{ id: undefined, droppedEntries: 2 },
		]);
	});

	test('redacts canvas URIs in actions and snapshots without mutating live state', async () => {
		const fileService = createInMemoryFileService(store, Schemas.file);
		const logger = store.add(new AhpJsonlLogger(
			{ logsHome: URI.file('/logs'), logId: 'canvas-source', connectionId: 'canvas-source', transport: 'websocket' },
			fileService,
			new NullLogService(),
		));

		const canvas = { instanceId: 'preview', extensionId: 'project:preview', canvasId: 'preview', uri: 'https://secret.example/path?token=sensitive' };
		const action = { type: 'canvas/stateChanged', canvas };
		logger.log({ jsonrpc: '2.0', method: 'action', params: { channel: 'ahp-canvas:/preview', action } }, 's2c');
		logger.log({ jsonrpc: '2.0', id: 7, result: { snapshot: { resource: 'ahp-canvas:/preview', state: canvas, fromSeq: 1 } } }, 's2c');
		logger.log({ jsonrpc: '2.0', id: 8, result: { snapshots: [{ resource: URI.parse('ahp-canvas:/preview'), state: canvas, fromSeq: 1 }] } }, 's2c');
		await logger.flush();
		const entries = (await fileService.readFile(logger.resource)).value.toString().split('\n').filter(Boolean).map(line => JSON.parse(line));
		assert.deepStrictEqual({
			uris: [entries[0].params.action.canvas.uri, entries[1].result.snapshot.state.uri, entries[2].result.snapshots[0].state.uri],
			liveSource: canvas.uri,
		}, { uris: Array(3).fill('<redacted canvas source>'), liveSource: 'https://secret.example/path?token=sensitive' });
	});

	test('redacts replayed canvas actions and incomplete canvas state fail closed', async () => {
		const fileService = createInMemoryFileService(store, Schemas.file);
		const logger = store.add(new AhpJsonlLogger(
			{ logsHome: URI.file('/logs'), logId: 'canvas-source-saturated', connectionId: 'canvas-source-saturated', transport: 'websocket' },
			fileService,
			new NullLogService(),
		));

		logger.log({
			jsonrpc: '2.0', id: 1, result: {
				type: 'replay', actions: [{
					channel: 'ahp-canvas:/preview', action: { type: 'canvas/stateChanged', canvas: { uri: 'https://secret.example/replay', url: 'https://secret.example/legacy-replay' } },
				}]
			}
		}, 's2c');
		logger.log({ jsonrpc: '2.0', id: 2, result: { snapshot: { resource: 'ahp-canvas:/preview', state: { uri: 'https://secret.example/snapshot', url: 'https://secret.example/legacy-snapshot' } } } }, 's2c');
		logger.log({ jsonrpc: '2.0', id: 3, result: { uri: 'https://example.test/unrelated' } }, 's2c');
		await logger.flush();

		const entries = (await fileService.readFile(logger.resource)).value.toString().split('\n').filter(Boolean).map(line => JSON.parse(line));
		assert.deepStrictEqual([
			entries[0].result.actions[0].action.canvas,
			entries[1].result.snapshot.state,
			entries[2].result.uri,
		], [
			{ uri: '<redacted canvas source>', url: '<redacted canvas source>' },
			{ uri: '<redacted canvas source>', url: '<redacted canvas source>' },
			'https://example.test/unrelated',
		]);
	});

	test('flush waits for batched writes and ordering is preserved across drains', async () => {
		const fileService = createInMemoryFileService(store, Schemas.file);

		const logger = store.add(new AhpJsonlLogger(
			{ logsHome: URI.file('/logs'), logId: 'flush-order', connectionId: 'flush-order', transport: 'websocket' },
			fileService,
			new NullLogService(),
		));

		// Submit a batch, partially flush, then submit another batch interleaved
		// with the flush — ordering must be preserved.
		logger.log({ jsonrpc: '2.0', id: 1, result: 'a' }, 's2c');
		logger.log({ jsonrpc: '2.0', id: 2, result: 'b' }, 's2c');
		const firstFlush = logger.flush();
		logger.log({ jsonrpc: '2.0', id: 3, result: 'c' }, 's2c');
		await firstFlush;
		logger.log({ jsonrpc: '2.0', id: 4, result: 'd' }, 's2c');
		await logger.flush();

		const content = (await fileService.readFile(logger.resource)).value.toString();
		const ids = content.split('\n').filter(Boolean).map(line => JSON.parse(line).id);
		assert.deepStrictEqual(ids, [1, 2, 3, 4]);
	});

	test('elides oversized string payloads while keeping the line valid JSONL', async () => {
		const fileService = createInMemoryFileService(store, Schemas.file);

		const logger = store.add(new AhpJsonlLogger(
			{ logsHome: URI.file('/logs'), logId: 'logical-host', connectionId: 'conn:1', transport: 'websocket' },
			fileService,
			new NullLogService(),
		));

		// A normal small message is written verbatim and is not marked truncated.
		logger.log({ jsonrpc: '2.0', id: 1, method: 'ping' }, 'c2s');
		// A message carrying a multi-MB string (e.g. a base64 resourceRead) is trimmed.
		const huge = 'x'.repeat(4 * 1024 * 1024);
		logger.log({ jsonrpc: '2.0', id: 2, result: { data: huge } }, 's2c');
		let readsWithByteLength = 0;
		logger.log({ jsonrpc: '2.0', id: 3, result: { get data() { readsWithByteLength++; return huge; } } }, 's2c', huge.length);
		await logger.flush();

		const content = (await fileService.readFile(logger.resource)).value.toString();
		const lines = content.split('\n').filter(Boolean);
		// All lines must be valid JSON (the trimmed lines stay well-formed JSONL).
		const parsed = lines.map(line => JSON.parse(line));

		assert.strictEqual(parsed[0]._ahpLog.truncated, undefined);
		assert.strictEqual(parsed[1]._ahpLog.truncated, true);
		assert.strictEqual(parsed[2]._ahpLog.truncated, true);
		assert.strictEqual(readsWithByteLength, 1);
		// The huge string was elided rather than written in full.
		assert.ok(parsed[1].result.data.length < huge.length);
		assert.ok(parsed[1].result.data.includes('chars elided'));
		assert.ok(parsed[2].result.data.includes('chars elided'));
		// The whole serialized line stays modest in size.
		assert.ok(lines[1].length < 1024 * 1024);
		assert.ok(lines[2].length < 1024 * 1024);
	});

	suite('stringifyAhpLogEntry', () => {
		test('redacts proxy authorization results without changing the live value', () => {
			const result = { jsonrpc: '2.0', id: 1, result: { authorization: 'Negotiate private-ticket' } };
			const credentials = { jsonrpc: '2.0', id: 2, result: { username: 'user', password: 'private-password' } };
			assert.deepStrictEqual({
				logged: [JSON.parse(stringifyAhpLogEntry(result)), JSON.parse(stringifyAhpLogEntry(credentials))],
				live: [result.result.authorization, credentials.result.password],
			}, {
				logged: [
					{ jsonrpc: '2.0', id: 1, result: { authorization: '<redacted>' } },
					{ jsonrpc: '2.0', id: 2, result: { username: 'user', password: '<redacted>' } },
				],
				live: ['Negotiate private-ticket', 'private-password'],
			});
		});

		test('serialises a top-level URI as its string form', () => {
			const uri = URI.parse('file:///tmp/example.txt');
			const result = JSON.parse(stringifyAhpLogEntry({ uri }));
			assert.strictEqual(result.uri, uri.toString());
		});

		test('serialises URIs nested in arrays and objects', () => {
			const a = URI.parse('file:///a');
			const b = URI.parse('https://example.com/b?x=1');
			const c = URI.parse('untitled:Untitled-1');
			const payload = {
				items: [a, { nested: b }, [c]],
			};
			const result = JSON.parse(stringifyAhpLogEntry(payload));
			assert.deepStrictEqual(result, {
				items: [a.toString(), { nested: b.toString() }, [c.toString()]],
			});
		});

		test('round-trips raw UriComponents marked with $mid', () => {
			const uri = URI.parse('vscode://example/path');
			const components = uri.toJSON();
			// Simulate a value that came back over IPC and was never revived
			const result = JSON.parse(stringifyAhpLogEntry({ uri: components }));
			assert.strictEqual(result.uri, uri.toString());
		});

		test('leaves URI-shaped objects without $mid as plain objects', () => {
			// A user payload that happens to have URI-like fields but is not a
			// URI must not be silently rewritten.
			const payload = {
				scheme: 'not-a-uri',
				path: '/something',
			};
			const result = JSON.parse(stringifyAhpLogEntry(payload));
			assert.deepStrictEqual(result, payload);
		});

		test('does not misidentify non-URI objects that carry $mid: 1', () => {
			// $mid is only safely a URI marker when the object also has the
			// UriComponents shape (scheme: string). Non-conforming payloads
			// must pass through unchanged.
			const payload = { $mid: 1, label: 'not a uri' };
			const result = JSON.parse(stringifyAhpLogEntry(payload));
			assert.deepStrictEqual(result, payload);
		});
	});
});

class RecordingInMemoryFileSystemProvider extends InMemoryFileSystemProvider {
	writeCount = 0;
	writtenBytes = 0;
	override async writeFile(resource: URI, content: Uint8Array, opts: IFileWriteOptions): Promise<void> {
		this.writeCount++;
		this.writtenBytes += content.byteLength;
		return super.writeFile(resource, content, opts);
	}
}
