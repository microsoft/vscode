/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationError } from '../../../../../base/common/errors.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AGENT_HOST_SCHEME, toAgentHostUri } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { cloudSandboxAddress } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IMissionControlEnvironmentService, IMissionControlHost } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IFileDialogService, IOpenDialogOptions } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenEmptyWindowOptions, IOpenWindowOptions, IWindowOpenable } from '../../../../../platform/window/common/window.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { ConnectMissionControlEnvironmentCommand } from '../../browser/remoteAgentHost/missionControlEnvironmentActions.js';
import { ConnectGitHubEnvironmentWorkspaceCommand } from '../../electron-browser/gitHubEnvironmentActions.js';

suite('Connect to GitHub Environment action', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const onHost = (path: string) => toAgentHostUri(URI.file(path), 'cloudsandbox__devbox');

	async function run(options: { picked?: string; defaultDirectory?: string; dialog?: () => Promise<URI[] | undefined> }) {
		const instantiation = store.add(new TestInstantiationService());
		const dialogs: IOpenDialogOptions[] = [];
		const windows: { toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[]; options?: IOpenWindowOptions }[] = [];
		const errors: string[] = [];
		instantiation.stub(ICommandService, {
			async executeCommand<R>(id: string) {
				assert.strictEqual(id, ConnectMissionControlEnvironmentCommand);
				return options.picked as R | undefined;
			},
		});
		instantiation.stub(IMissionControlEnvironmentService, {
			hosts: constObservable<readonly IMissionControlHost[]>([{ id: 'devbox', name: 'Host devbox', displayName: 'Harbor environment', status: 'online', kind: 'user-local' }]),
		});
		instantiation.stub(IRemoteAgentHostService, {
			connections: [{ address: cloudSandboxAddress('devbox'), name: 'Host devbox', status: RemoteAgentHostConnectionStatus.connected, defaultDirectory: options.defaultDirectory }],
		});
		instantiation.stub(IFileDialogService, {
			async showOpenDialog(dialog) {
				dialogs.push(dialog);
				return options.dialog?.();
			},
		});
		instantiation.stub(IHostService, {
			async openWindow(toOpen?: IOpenEmptyWindowOptions | IWindowOpenable[], options?: IOpenWindowOptions) { windows.push({ toOpen, options }); },
		});
		instantiation.stub(INotificationService, { error: message => errors.push(String(message)) });
		await instantiation.invokeFunction(accessor => CommandsRegistry.getCommand(ConnectGitHubEnvironmentWorkspaceCommand)!.handler(accessor));
		return { dialogs, windows, errors };
	}

	test('opens the folder picked on the connected environment in a window without a remote', async () => {
		const folder = onHost('/c:/Users/me/repo');
		const calls = await run({ picked: 'devbox', defaultDirectory: '/c:/Users/me', dialog: async () => [folder] });
		assert.deepStrictEqual(calls, {
			dialogs: [{ title: 'Select Folder on Harbor environment', defaultUri: onHost('/c:/Users/me'), availableFileSystems: [AGENT_HOST_SCHEME], canSelectFolders: true, canSelectFiles: false, canSelectMany: false }],
			windows: [{ toOpen: [{ folderUri: folder }], options: { remoteAuthority: null } }],
			errors: [],
		});
	});

	test('does nothing more when no environment is picked or the folder picker is cancelled', async () => {
		const cancelled = await run({ picked: 'devbox' });
		const failed = await run({ picked: 'devbox', dialog: async () => { throw new CancellationError(); } });
		assert.deepStrictEqual([await run({}), cancelled.dialogs[0].defaultUri, cancelled.windows, failed.windows, failed.errors],
			[{ dialogs: [], windows: [], errors: [] }, onHost('/'), [], [], []]);
	});

	test('reports a failure to browse the environment', async () => {
		const { windows, errors } = await run({ picked: 'devbox', dialog: async () => { throw new Error('Connection closed'); } });
		assert.deepStrictEqual({ windows, errors }, { windows: [], errors: ['Failed to browse folders on \'Harbor environment\': Connection closed'] });
	});
});
