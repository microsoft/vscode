/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { parse } from '../../../../../base/common/marshalling.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { LogLevel, NullLogService } from '../../../../../platform/log/common/log.js';
import { pathsToEditors } from '../../../../common/editor.js';
import { BrowserWorkbenchEnvironmentService } from '../../browser/environmentService.js';
import { TestFileService, TestProductService } from '../../../../test/common/workbenchTestServices.js';

suite('BrowserWorkbenchEnvironmentService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('gets enabled extension proposed API from workbench options', () => {
		const empty = new BrowserWorkbenchEnvironmentService('', URI.file('logs'), { enabledExtensionProposedApi: [] }, TestProductService);
		const populated = new BrowserWorkbenchEnvironmentService('', URI.file('logs'), { enabledExtensionProposedApi: ['publisher.extension'] }, TestProductService);

		assert.deepStrictEqual({
			empty: empty.extensionEnabledProposedApi,
			populated: populated.extensionEnabledProposedApi
		}, {
			empty: [],
			populated: ['publisher.extension']
		});
	});

	test('does not open a remote file from a URL payload while preserving local files', async () => {
		const payload: [string, string][] = parse(new URLSearchParams('?payload=%5B%5B%22openFile%22%2C%20%22http%3A//127.0.0.1%3A8888%2Fsample.txt%22%5D%5D').get('payload')!);
		const filesToOpen = (payload: [string, string][]) => new BrowserWorkbenchEnvironmentService('', URI.file('/logs'), {
			workspaceProvider: {
				workspace: undefined,
				trusted: true,
				payload,
				open: async () => true
			}
		}, { ...TestProductService, commit: 'built' }).filesToOpenOrCreate;
		const fileService = disposables.add(new class extends TestFileService {
			readonly statCalls: URI[] = [];

			override hasProvider(_resource: URI): boolean { return true; }

			override stat(resource: URI) {
				this.statCalls.push(resource);
				return super.stat(resource);
			}
		}());
		const logService = disposables.add(new NullLogService());
		const remoteFile = filesToOpen(payload);
		const localFile = filesToOpen([['openFile', 'file:///workspace/notes.txt']]);

		await pathsToEditors(remoteFile, fileService, logService);
		await pathsToEditors(localFile, fileService, logService);

		assert.deepStrictEqual({
			parsedPayload: payload,
			remoteFile,
			localFile,
			statCalls: fileService.statCalls
		}, {
			parsedPayload: [['openFile', 'http://127.0.0.1:8888/sample.txt']],
			remoteFile: undefined,
			localFile: [{ fileUri: URI.parse('file:///workspace/notes.txt') }],
			statCalls: [URI.parse('file:///workspace/notes.txt')]
		});
	});

	test('ignores HTTPS and mixed-case HTTP openFile URL payloads', () => {
		const urls = ['https://127.0.0.1:8888/sample.txt', 'HTTP://127.0.0.1:8888/sample.txt'];
		const filesToOpen = urls.map(url => new BrowserWorkbenchEnvironmentService('', URI.file('/logs'), {
			workspaceProvider: {
				workspace: undefined,
				trusted: true,
				payload: [['openFile', url]],
				open: async () => true
			}
		}, { ...TestProductService, commit: 'built' }).filesToOpenOrCreate);

		assert.deepStrictEqual(filesToOpen, [undefined, undefined]);
	});

	const privilegedPayload: [string, string][] = [
		['extensionDevelopmentPath', 'file:///extension'],
		['extensionDevelopmentKind', 'workspace'],
		['extensionTestsPath', 'file:///extension/test.js'],
		['debugRenderer', 'true'],
		['debugId', 'debug-id'],
		['inspect-brk-extensions', '1234'],
		['extensionEnvironment', JSON.stringify({ NODE_OPTIONS: '--import=data:text/javascript,' })],
		['enableProposedApi', '']
	];

	test('ignores extension host options from payload in production', () => {
		const environmentService = new BrowserWorkbenchEnvironmentService('', URI.file('/logs'), {
			developmentOptions: { logLevel: LogLevel.Info },
			workspaceProvider: {
				workspace: undefined,
				trusted: true,
				payload: privilegedPayload,
				open: async () => true
			}
		}, { ...TestProductService, commit: 'built' });

		assert.deepStrictEqual({
			debugExtensionHost: environmentService.debugExtensionHost,
			debugRenderer: environmentService.debugRenderer,
			isExtensionDevelopment: environmentService.isExtensionDevelopment,
			extensionDevelopmentLocationURI: environmentService.extensionDevelopmentLocationURI,
			extensionDevelopmentLocationKind: environmentService.extensionDevelopmentLocationKind,
			extensionTestsLocationURI: environmentService.extensionTestsLocationURI,
			extensionEnabledProposedApi: environmentService.extensionEnabledProposedApi
		}, {
			debugExtensionHost: { port: null, break: false },
			debugRenderer: false,
			isExtensionDevelopment: false,
			extensionDevelopmentLocationURI: undefined,
			extensionDevelopmentLocationKind: undefined,
			extensionTestsLocationURI: undefined,
			extensionEnabledProposedApi: undefined
		});
	});

	test('accepts extension host options from payload in development', () => {
		const environmentService = new BrowserWorkbenchEnvironmentService('', URI.file('/logs'), {
			workspaceProvider: {
				workspace: undefined,
				trusted: true,
				payload: privilegedPayload,
				open: async () => true
			}
		}, TestProductService);

		assert.deepStrictEqual({
			debugExtensionHost: environmentService.debugExtensionHost,
			debugRenderer: environmentService.debugRenderer,
			isExtensionDevelopment: environmentService.isExtensionDevelopment,
			extensionDevelopmentLocationURI: environmentService.extensionDevelopmentLocationURI,
			extensionDevelopmentLocationKind: environmentService.extensionDevelopmentLocationKind,
			extensionTestsLocationURI: environmentService.extensionTestsLocationURI,
			extensionEnabledProposedApi: environmentService.extensionEnabledProposedApi
		}, {
			debugExtensionHost: {
				port: 1234,
				break: true,
				debugId: 'debug-id',
				env: { NODE_OPTIONS: '--import=data:text/javascript,' }
			},
			debugRenderer: true,
			isExtensionDevelopment: true,
			extensionDevelopmentLocationURI: [URI.parse('file:///extension')],
			extensionDevelopmentLocationKind: ['workspace'],
			extensionTestsLocationURI: URI.parse('file:///extension/test.js'),
			extensionEnabledProposedApi: []
		});
	});

	test('accepts extension host options from payload in production smoke tests', () => {
		const environmentService = new BrowserWorkbenchEnvironmentService('', URI.file('/logs'), {
			developmentOptions: { enableSmokeTestDriver: true, logLevel: LogLevel.Info },
			workspaceProvider: {
				workspace: undefined,
				trusted: true,
				payload: privilegedPayload,
				open: async () => true
			}
		}, { ...TestProductService, commit: 'built' });

		assert.deepStrictEqual({
			debugExtensionHost: environmentService.debugExtensionHost,
			debugRenderer: environmentService.debugRenderer,
			isExtensionDevelopment: environmentService.isExtensionDevelopment,
			extensionDevelopmentLocationURI: environmentService.extensionDevelopmentLocationURI,
			extensionDevelopmentLocationKind: environmentService.extensionDevelopmentLocationKind,
			extensionTestsLocationURI: environmentService.extensionTestsLocationURI,
			extensionEnabledProposedApi: environmentService.extensionEnabledProposedApi
		}, {
			debugExtensionHost: {
				port: 1234,
				break: true,
				debugId: 'debug-id',
				env: { NODE_OPTIONS: '--import=data:text/javascript,' }
			},
			debugRenderer: true,
			isExtensionDevelopment: true,
			extensionDevelopmentLocationURI: [URI.parse('file:///extension')],
			extensionDevelopmentLocationKind: ['workspace'],
			extensionTestsLocationURI: URI.parse('file:///extension/test.js'),
			extensionEnabledProposedApi: []
		});
	});
});
