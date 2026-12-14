/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationError } from '../../../../../base/common/errors.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { cloudSandboxAddress } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IMissionControlEnvironmentService, IMissionControlHost } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IFileDialogService, IOpenDialogOptions } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { IOpenWindowOptions, isFolderToOpen, IWindowOpenable } from '../../../../../platform/window/common/window.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { ConnectMissionControlEnvironmentCommand } from '../../browser/remoteAgentHost/missionControlEnvironmentActions.js';
import { ConnectGitHubEnvironmentWorkspaceCommand } from '../../electron-browser/gitHubEnvironmentActions.js';

suite('Connect to GitHub Environment action', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function fixture(options: { picked?: string; defaultDirectory?: string; dialog?: () => Promise<URI[] | undefined> }) {
		const instantiation = store.add(new TestInstantiationService());
		const calls = { dialogs: [] as { title?: string; defaultUri?: string; availableFileSystems?: readonly string[]; canSelectFolders?: boolean }[], windows: [] as { folders: string[]; options: IOpenWindowOptions | undefined }[], errors: [] as string[] };
		instantiation.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<R>(id: string): Promise<R | undefined> {
				assert.strictEqual(id, ConnectMissionControlEnvironmentCommand);
				return options.picked as R | undefined;
			}
		}());
		instantiation.stub(IMissionControlEnvironmentService, new class extends mock<IMissionControlEnvironmentService>() {
			override readonly hosts = observableValue<readonly IMissionControlHost[]>('hosts', [{ id: 'devbox', name: 'Host devbox', displayName: 'Harbor environment', status: 'online', kind: 'user-local' }]);
		}());
		instantiation.stub(IRemoteAgentHostService, new class extends mock<IRemoteAgentHostService>() {
			override readonly connections: IRemoteAgentHostConnectionInfo[] = [{ address: cloudSandboxAddress('devbox'), name: 'Harbor environment', status: RemoteAgentHostConnectionStatus.connected, defaultDirectory: options.defaultDirectory }];
		}());
		instantiation.stub(IFileDialogService, new class extends mock<IFileDialogService>() {
			override async showOpenDialog(dialog: IOpenDialogOptions) {
				calls.dialogs.push({ title: dialog.title, defaultUri: dialog.defaultUri?.toString(), availableFileSystems: dialog.availableFileSystems, canSelectFolders: dialog.canSelectFolders });
				return options.dialog?.();
			}
		}());
		instantiation.stub(IHostService, new class extends mock<IHostService>() {
			override async openWindow(toOpen?: IWindowOpenable[] | object, options?: IOpenWindowOptions) {
				calls.windows.push({ folders: Array.isArray(toOpen) ? toOpen.map(openable => isFolderToOpen(openable) ? openable.folderUri.toString() : '') : [], options });
			}
		}());
		instantiation.stub(INotificationService, new class extends TestNotificationService {
			override error(message: Parameters<TestNotificationService['error']>[0]) {
				calls.errors.push(String(message));
				return super.error(message);
			}
		}());
		const run = () => instantiation.invokeFunction(accessor => CommandsRegistry.getCommand(ConnectGitHubEnvironmentWorkspaceCommand)!.handler(accessor));
		return { calls, run };
	}

	test('opens the folder picked on the connected environment in a window without a remote', async () => {
		const folder = URI.parse('vscode-agent-host://cloudsandbox__devbox/c%3A/Users/me/repo?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0');
		const { calls, run } = fixture({ picked: 'devbox', defaultDirectory: '/c:/Users/me', dialog: async () => [folder] });
		await run();
		assert.deepStrictEqual(calls, {
			dialogs: [{ title: 'Select Folder on Harbor environment', defaultUri: 'vscode-agent-host://cloudsandbox__devbox/c%3A/Users/me?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0', availableFileSystems: ['vscode-agent-host'], canSelectFolders: true }],
			// A remote window would otherwise open the folder in a window on its own remote.
			windows: [{ folders: [folder.toString()], options: { remoteAuthority: null } }],
			errors: [],
		});
	});

	test('does nothing more when no environment is picked or the folder picker is cancelled', async () => {
		const notPicked = fixture({});
		await notPicked.run();
		const cancelled = fixture({ picked: 'devbox', dialog: async () => undefined });
		await cancelled.run();
		const failed = fixture({ picked: 'devbox', dialog: async () => { throw new CancellationError(); } });
		await failed.run();
		assert.deepStrictEqual([notPicked.calls, cancelled.calls.windows, cancelled.calls.dialogs.map(dialog => dialog.defaultUri), failed.calls.errors], [
			{ dialogs: [], windows: [], errors: [] },
			[],
			['vscode-agent-host://cloudsandbox__devbox/?_ah%3DeyJzY2hlbWUiOiJmaWxlIn0'],
			[],
		]);
	});

	test('reports a failure to browse the environment', async () => {
		const { calls, run } = fixture({ picked: 'devbox', dialog: async () => { throw new Error('Connection closed'); } });
		await run();
		assert.deepStrictEqual({ windows: calls.windows, errors: calls.errors }, { windows: [], errors: ['Failed to browse folders on \'Harbor environment\': Connection closed'] });
	});
});
