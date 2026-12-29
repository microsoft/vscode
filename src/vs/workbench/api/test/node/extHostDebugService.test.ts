/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as vscode from 'vscode';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { mock, upcastPartial } from '../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { ExtensionDescriptionRegistry } from '../../../services/extensions/common/extensionDescriptionRegistry.js';
import { IDebugSessionDto, MainThreadDebugServiceShape } from '../../common/extHost.protocol.js';
import { IExtHostCommands } from '../../common/extHostCommands.js';
import { ExtHostConfigProvider, IExtHostConfiguration } from '../../common/extHostConfiguration.js';
import { IExtHostEditorTabs } from '../../common/extHostEditorTabs.js';
import { IExtHostExtensionService } from '../../common/extHostExtensionService.js';
import { IExtHostTerminalService } from '../../common/extHostTerminalService.js';
import { IExtHostTerminalShellIntegration } from '../../common/extHostTerminalShellIntegration.js';
import { IExtHostTesting } from '../../common/extHostTesting.js';
import { IExtHostVariableResolverProvider } from '../../common/extHostVariableResolverService.js';
import { IExtHostWorkspace } from '../../common/extHostWorkspace.js';
import { ExtHostDebugService } from '../../node/extHostDebugService.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('ExtHostDebugService (node)', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class TestExtHostDebugService extends ExtHostDebugService {
		terminateListenerCount = 0;

		override get onDidTerminateDebugSession(): Event<vscode.DebugSession> {
			const event = super.onDidTerminateDebugSession;
			return (listener, thisArgs, disposables) => {
				const registration = event(listener, thisArgs, disposables);
				this.terminateListenerCount++;
				return toDisposable(() => {
					this.terminateListenerCount--;
					registration.dispose();
				});
			};
		}
	}

	function createService(processId: Promise<number | undefined>) {
		const createdTerminals: vscode.Terminal[] = [];
		const service = store.add(new TestExtHostDebugService(
			SingleProxyRPCProtocol(new class extends mock<MainThreadDebugServiceShape>() {
				override $registerDebugTypes(): void { }
				override $sessionCached(): void { }
			}),
			new class extends mock<IExtHostWorkspace>() { },
			upcastPartial<IExtHostExtensionService>({
				async getExtensionRegistry(): Promise<ExtensionDescriptionRegistry> {
					return new class extends mock<ExtensionDescriptionRegistry>() {
						override readonly onDidChange = Event.None;
						override getAllExtensionDescriptions() { return []; }
					};
				}
			}),
			upcastPartial<IExtHostConfiguration>({
				async getConfigProvider() {
					return upcastPartial<ExtHostConfigProvider>({ getConfiguration: () => upcastPartial<vscode.WorkspaceConfiguration>({ get: () => undefined }) });
				}
			}),
			upcastPartial<IExtHostTerminalService>({
				onDidCloseTerminal: Event.None,
				onDidWriteTerminalData: Event.None,
				getDefaultShell: () => 'bash',
				getDefaultShellArgs: () => [],
				createTerminalFromOptions: options => {
					const terminal = upcastPartial<vscode.Terminal>({
						name: options.name,
						processId,
						state: { isInteractedWith: false, shell: undefined },
						show() { },
						sendText() { },
					});
					createdTerminals.push(terminal);
					return terminal;
				}
			}),
			upcastPartial<IExtHostTerminalShellIntegration>({ onDidChangeTerminalShellIntegration: Event.None }),
			new class extends mock<IExtHostEditorTabs>() { },
			new class extends mock<IExtHostVariableResolverProvider>() { },
			new class extends mock<IExtHostCommands>() { },
			new class extends mock<IExtHostTesting>() { },
			new NullLogService(),
		));
		return { service, createdTerminals };
	}

	function createSession(id: string): IDebugSessionDto {
		return { id, type: 'test', name: id, folderUri: undefined, configuration: { type: 'test', request: 'launch', name: id }, parent: undefined };
	}

	const args: DebugProtocol.RunInTerminalRequestArguments = { kind: 'integrated', cwd: '/', args: ['echo'] };

	test('a session that ends while its terminal is created leaves no listener and its running terminal is not reused', () => runWithFakedTimers({}, async () => {
		const processId = new DeferredPromise<number | undefined>();
		const { service, createdTerminals } = createService(processId.p);

		const first = service.$runInTerminal(args, 'first');
		await service.$acceptDebugSessionTerminated(createSession('first'));
		// Without a process id, the terminal counts as running a program
		processId.complete(undefined);
		await first;
		const terminateListenerCount = service.terminateListenerCount;
		await service.$runInTerminal(args, 'second');
		await service.$acceptDebugSessionTerminated(createSession('second'));

		assert.deepStrictEqual({ terminateListenerCount, createdTerminals: createdTerminals.length }, { terminateListenerCount: 0, createdTerminals: 2 });
	}));

	test('the terminal of a session that ends later is reused', () => runWithFakedTimers({}, async () => {
		const { service, createdTerminals } = createService(Promise.resolve(undefined));

		await service.$runInTerminal(args, 'first');
		await service.$acceptDebugSessionTerminated(createSession('first'));
		const terminateListenerCount = service.terminateListenerCount;
		await service.$runInTerminal(args, 'second');
		await service.$acceptDebugSessionTerminated(createSession('second'));

		assert.deepStrictEqual({ terminateListenerCount, createdTerminals: createdTerminals.length }, { terminateListenerCount: 0, createdTerminals: 1 });
	}));
});
