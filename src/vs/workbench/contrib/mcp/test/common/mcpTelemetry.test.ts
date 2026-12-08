/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { IChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileOperationError, FileOperationResult } from '../../../../../platform/files/common/files.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { McpGalleryServerUrlError, UnsupportedMcpGalleryPackageError } from '../../../../../platform/mcp/common/mcpGalleryService.js';
import { IAllowedMcpServersService, IInstallableMcpServer, IMcpManagementService } from '../../../../../platform/mcp/common/mcpManagement.js';
import { McpManagementChannel, McpManagementChannelClient } from '../../../../../platform/mcp/common/mcpManagementIpc.js';
import { McpServerType } from '../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { getMcpServerInstallErrorCategory, hashMcpTelemetryValue, McpServerInstallErrorCategory } from '../../common/mcpTelemetry.js';

function simulateIpcError(error: unknown): Error {
	const err = error as Error;
	const reconstructed = new Error(err.message);
	reconstructed.name = err.name;
	reconstructed.stack = err.stack;
	return reconstructed;
}

suite('Workbench - MCP - Telemetry', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('hashMcpTelemetryValue hashes with SHA-256 and returns redacted on digest failure', async () => {
		assert.deepStrictEqual(
			{
				hashed: await hashMcpTelemetryValue('acme-internal-server'),
				failed: await hashMcpTelemetryValue('acme-internal-server', async () => { throw new Error('Digest unavailable'); }),
			},
			{
				hashed: 'sha256:de2c52762c5b1af153f5b314fde05f3bc8e48f54f52b54f656d02529c33a5625',
				failed: 'redacted',
			},
		);
	});

	test('getMcpServerInstallErrorCategory maps known errors and falls back to unknown without leaking messages', () => {
		const cases: ReadonlyArray<readonly [string, unknown, McpServerInstallErrorCategory]> = [
			['cancellation', new CancellationError(), 'canceled'],
			['ipc cancellation', simulateIpcError(new CancellationError()), 'canceled'],
			['file permission denied', new FileOperationError('EPERM /Users/alice/mcp.json', FileOperationResult.FILE_PERMISSION_DENIED), 'filePermissionDenied'],
			['file read-only', new FileOperationError('EROFS /Users/alice/mcp.json', FileOperationResult.FILE_WRITE_LOCKED), 'fileReadOnly'],
			['file modified since', new FileOperationError('modified', FileOperationResult.FILE_MODIFIED_SINCE), 'fileModifiedSince'],
			['file not found', new FileOperationError('missing', FileOperationResult.FILE_NOT_FOUND), 'fileNotFound'],
			['other file error', new FileOperationError('other', FileOperationResult.FILE_OTHER_ERROR), 'fileSystemError'],
			['gallery server url error', new McpGalleryServerUrlError(), 'galleryServerUrlError'],
			['ipc gallery server url error', simulateIpcError(new McpGalleryServerUrlError()), 'galleryServerUrlError'],
			['unsupported gallery package', new UnsupportedMcpGalleryPackageError(undefined), 'unsupportedGalleryPackage'],
			['ipc unsupported gallery package', simulateIpcError(new UnsupportedMcpGalleryPackageError(undefined)), 'unsupportedGalleryPackage'],
			['type error', new TypeError('Cannot create property \'type\' on string \'${input:SECRET_TOKEN}\''), 'typeError'],
			['ipc type error', simulateIpcError(new TypeError('Cannot create property \'type\' on string \'secret\'')), 'typeError'],
			['parse error', new Error('Failed to parse scanned MCP servers: [0, 1] Invalid symbol'), 'parseError'],
			['no server package', new Error('No server package found'), 'noServerPackage'],
			['not supported', new Error('Not supported'), 'notSupported'],
			['invalid location', new Error('Invalid MCP server location for contoso-private'), 'invalidLocation'],
			['install failed', new Error('Failed to install MCP server: contoso-private'), 'installFailed'],
			['unsupported registry', new Error('Unsupported MCP server package registry type: custom'), 'unsupportedPackageRegistry'],
			['no fs provider', new Error('ENOPRO: No file system provider found'), 'noFileSystemProvider'],
			['unrecognized error with PII', new Error('Failed for C:\\Users\\alice\\contoso-secret-server'), 'unknown'],
			['non-Error string with PII', 'EACCES: C:\\Users\\alice\\contoso-secret-server', 'unknown'],
			['non-Error object', { message: 'contoso-secret' }, 'unknown'],
		];

		assert.deepStrictEqual(
			cases.map(([label, error]) => [label, getMcpServerInstallErrorCategory(error)]),
			cases.map(([label, , expected]) => [label, expected]),
		);
	});

	test('McpManagementChannelClient preserves FileOperationError across IPC for telemetry categorization', async () => {
		const thrown = new FileOperationError('Unable to write file /Users/alice/mcp.json', FileOperationResult.FILE_PERMISSION_DENIED);
		const managementService = {
			onInstallMcpServer: Event.None,
			onDidInstallMcpServers: Event.None,
			onUninstallMcpServer: Event.None,
			onDidUninstallMcpServer: Event.None,
			onDidUpdateMcpServers: Event.None,
			install: async () => { throw thrown; },
		} as unknown as IMcpManagementService;

		const serverChannel = new McpManagementChannel(managementService, () => null);
		const ipcChannel: IChannel = {
			call: async (command, arg) => {
				try {
					return await serverChannel.call('', command, arg);
				} catch (error) {
					throw simulateIpcError(error);
				}
			},
			listen: () => Event.None,
		};
		const allowedService = {
			_serviceBrand: undefined,
			onDidChangeAllowedMcpServers: Event.None,
			isAllowed: () => true,
		} as unknown as IAllowedMcpServersService;
		const client = store.add(new McpManagementChannelClient(ipcChannel, allowedService, new NullLogService()));
		const server: IInstallableMcpServer = {
			name: 'acme-private',
			config: { type: McpServerType.LOCAL, command: 'node' },
		};

		let caught: unknown;
		try {
			await client.install(server);
		} catch (error) {
			caught = error;
		}

		assert.deepStrictEqual({
			isFileOperationError: caught instanceof FileOperationError,
			category: getMcpServerInstallErrorCategory(caught),
			message: caught instanceof Error ? caught.message : undefined,
		}, {
			isFileOperationError: true,
			category: 'filePermissionDenied',
			message: thrown.message,
		});
	});
});
