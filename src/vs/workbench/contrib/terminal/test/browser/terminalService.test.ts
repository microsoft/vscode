/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, fail, rejects, strictEqual } from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestDialogService } from '../../../../../platform/dialogs/test/common/testDialogService.js';
import { TerminalLocation, TitleEventSource, type ICreateContributedTerminalProfileOptions, type IExtensionTerminalProfile, type IShellLaunchConfig, type ITerminalBackend, type ITerminalProfile, type TerminalIcon } from '../../../../../platform/terminal/common/terminal.js';
import { URI } from '../../../../../base/common/uri.js';
import { hasKey } from '../../../../../base/common/types.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ITerminalConfigurationService, ITerminalEditorService, ITerminalGroupService, ITerminalInstance, ITerminalInstanceService, ITerminalService, IQuickPickTerminalObject } from '../../browser/terminal.js';
import { TerminalService } from '../../browser/terminalService.js';
import { TerminalProfileQuickpick } from '../../browser/terminalProfileQuickpick.js';
import { ITerminalProfileService, TERMINAL_CONFIG_SECTION } from '../../common/terminal.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IRemoteAgentService } from '../../../../services/remote/common/remoteAgentService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ConfigurationTarget, type IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { AGENT_HOST_SCHEME, fromAgentHostUri, toAgentHostUri } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import sinon from 'sinon';

suite('Workbench - TerminalService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let terminalService: TerminalService;
	let configurationService: TestConfigurationService;
	let dialogService: TestDialogService;
	let instantiationService: ReturnType<typeof workbenchInstantiationService>;

	setup(async () => {
		dialogService = new TestDialogService();
		configurationService = new TestConfigurationService({
			files: {},
			terminal: {
				integrated: {
					confirmOnKill: 'never',
					enablePersistentSessions: true
				}
			}
		});

		instantiationService = workbenchInstantiationService({
			configurationService: () => configurationService,
		}, store);
		instantiationService.stub(IDialogService, dialogService);
		instantiationService.stub(ITerminalInstanceService, 'getBackend', undefined);
		instantiationService.stub(ITerminalInstanceService, 'getRegisteredBackends', []);
		instantiationService.stub(IRemoteAgentService, 'getConnection', null);

		terminalService = store.add(instantiationService.createInstance(TerminalService));
		instantiationService.stub(ITerminalService, terminalService);
	});

	suite('background terminals', () => {
		test('should remove disposed hidden terminals and their listeners', async () => {
			const disposalEmitters = Array.from({ length: 3 }, () => store.add(new Emitter<ITerminalInstance>()));
			const instances = disposalEmitters.map((emitter, index) => ({
				instanceId: index + 1,
				onDisposed: emitter.event,
			} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance));
			let instanceIndex = 0;
			instantiationService.stub(ITerminalInstanceService, 'convertProfileToShellLaunchConfig', () => ({ hideFromUser: true }));
			instantiationService.stub(ITerminalInstanceService, 'createInstance', () => instances[instanceIndex++]);
			terminalService.registerProcessSupport(true);

			const backgroundedTerminalDisposables = Reflect.get(terminalService, '_backgroundedTerminalDisposables') as { size: number };
			for (let i = 0; i < instances.length; i++) {
				const instance = await terminalService.createTerminal({
					config: { hideFromUser: true },
					skipContributedProfileCheck: true,
				});

				strictEqual(terminalService.instances.includes(instance), true);
				strictEqual(backgroundedTerminalDisposables.size, 1);
				strictEqual(disposalEmitters[i].hasListeners(), true);

				disposalEmitters[i].fire(instance);

				strictEqual(terminalService.instances.includes(instance), false);
				strictEqual(backgroundedTerminalDisposables.size, 0);
				strictEqual(disposalEmitters[i].hasListeners(), false);
			}
		});
	});

	test('applies the default cwd only to visible local terminals', async () => {
		const home = URI.file('/home/user');
		terminalService.setPanelDefaultCwd(Promise.resolve(home));
		const resolveCwd = Reflect.get(terminalService, '_resolveCwd') as (shellLaunchConfig: IShellLaunchConfig, split: boolean, options: { location?: TerminalLocation; cwd?: URI } | undefined, useDefaultCwd: boolean) => Promise<void>;
		const panel = { location: TerminalLocation.Panel };
		const local: IShellLaunchConfig = {};
		const implicitPanel: IShellLaunchConfig = {};
		const editor: IShellLaunchConfig = {};
		const explicit: IShellLaunchConfig = {};
		const explicitCwd = URI.file('/explicit');
		const hidden: IShellLaunchConfig = { hideFromUser: true };
		const contributed: IShellLaunchConfig = {};
		const extension: IShellLaunchConfig = { extHostTerminalId: 'extension-terminal' };

		await resolveCwd.call(terminalService, local, false, panel, true);
		await resolveCwd.call(terminalService, implicitPanel, false, undefined, true);
		await resolveCwd.call(terminalService, editor, false, { location: TerminalLocation.Editor }, true);
		await resolveCwd.call(terminalService, explicit, false, { cwd: explicitCwd }, true);
		await resolveCwd.call(terminalService, hidden, false, panel, true);
		await resolveCwd.call(terminalService, contributed, false, panel, false);
		await resolveCwd.call(terminalService, extension, false, panel, true);

		deepStrictEqual({
			local: local.cwd,
			implicitPanel: implicitPanel.cwd,
			editor: editor.cwd,
			explicit: explicit.cwd,
			hidden: hidden.cwd,
			contributed: contributed.cwd,
			extension: extension.cwd,
		}, {
			local: home,
			implicitPanel: home,
			editor: undefined,
			explicit: explicitCwd,
			hidden: undefined,
			contributed: undefined,
			extension: undefined,
		});
	});

	test('does not apply the panel default cwd without local process support', async () => {
		terminalService.setPanelDefaultCwd(Promise.resolve(URI.file('/home/user')));
		(Reflect.get(terminalService, '_processSupportContextKey') as IContextKey<boolean>).set(false);
		const resolveCwd = Reflect.get(terminalService, '_resolveCwd') as (shellLaunchConfig: IShellLaunchConfig, split: boolean, options: { location: TerminalLocation }, useDefaultCwd: boolean) => Promise<void>;
		const local: IShellLaunchConfig = {};

		await resolveCwd.call(terminalService, local, false, { location: TerminalLocation.Panel }, true);

		strictEqual(local.cwd, undefined);
	});

	test('preserves the host URI when resolving a split terminal cwd for a contributed profile', async () => {
		await configurationService.setUserConfiguration(TERMINAL_CONFIG_SECTION, { splitCwd: 'inherited' });
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([`${TERMINAL_CONFIG_SECTION}.splitCwd`]),
			change: { keys: [`${TERMINAL_CONFIG_SECTION}.splitCwd`], overrides: [] },
			affectsConfiguration: () => true,
		});
		const parentCwd = URI.from({ scheme: 'vscode-agent-host', authority: 'environment', path: '/workspace' });
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: parentCwd };
			override async getSpeculativeCwd() { return '/workspace/src'; }
		}();
		const resolveCwd = Reflect.get(terminalService, '_resolveCwd') as (shellLaunchConfig: IShellLaunchConfig, split: boolean, options: { location: { parentTerminal: Promise<ITerminalInstance> } }, useDefaultCwd: boolean) => Promise<void>;
		const shellLaunchConfig: IShellLaunchConfig = {};

		await resolveCwd.call(terminalService, shellLaunchConfig, true, { location: { parentTerminal: Promise.resolve(parent) } }, false);

		if (!URI.isUri(shellLaunchConfig.cwd)) {
			fail('Expected an Agent Host URI for the split terminal cwd');
		}
		deepStrictEqual(fromAgentHostUri(shellLaunchConfig.cwd), URI.file('/workspace/src'));
		deepStrictEqual(shellLaunchConfig.cwd.authority, parentCwd.authority);
	});

	test('preserves the parent host when a split terminal command supplies a cwd', async () => {
		const parentCwd = URI.from({ scheme: 'vscode-agent-host', authority: 'environment', path: '/workspace' });
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: parentCwd };
		}();
		const resolveCwd = Reflect.get(terminalService, '_resolveCwd') as (shellLaunchConfig: IShellLaunchConfig, split: boolean, options: { location: { parentTerminal: Promise<ITerminalInstance> }; cwd: string }, useDefaultCwd: boolean) => Promise<void>;
		const shellLaunchConfig: IShellLaunchConfig = {};

		await resolveCwd.call(terminalService, shellLaunchConfig, true, { location: { parentTerminal: Promise.resolve(parent) }, cwd: '/workspace/src' }, false);

		if (!URI.isUri(shellLaunchConfig.cwd)) {
			fail('Expected an Agent Host URI for the split terminal cwd');
		}
		deepStrictEqual(fromAgentHostUri(shellLaunchConfig.cwd), URI.file('/workspace/src'));
		deepStrictEqual(shellLaunchConfig.cwd.authority, parentCwd.authority);
	});

	test('preserves backslashes in a POSIX split cwd on an Agent Host URI', async () => {
		const parentCwd = URI.from({ scheme: 'vscode-agent-host', authority: 'environment', path: '/workspace' });
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: parentCwd };
		}();
		const resolveCwd = Reflect.get(terminalService, '_resolveCwd') as (shellLaunchConfig: IShellLaunchConfig, split: boolean, options: { location: { parentTerminal: Promise<ITerminalInstance> }; cwd: string }, useDefaultCwd: boolean) => Promise<void>;
		const shellLaunchConfig: IShellLaunchConfig = {};

		await resolveCwd.call(terminalService, shellLaunchConfig, true, { location: { parentTerminal: Promise.resolve(parent) }, cwd: '/workspace/file\\name' }, false);

		if (!URI.isUri(shellLaunchConfig.cwd)) {
			fail('Expected an Agent Host URI for the split terminal cwd');
		}
		deepStrictEqual(fromAgentHostUri(shellLaunchConfig.cwd), URI.from({ scheme: 'file', path: '/workspace/file\\name' }));
	});

	test('normalizes Windows split cwd paths for a host URI', async () => {
		const parentCwd = URI.from({ scheme: 'vscode-agent-host', authority: 'environment', path: '/C:/Users/me/repo' });
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: parentCwd };
		}();
		const resolveCwd = Reflect.get(terminalService, '_resolveCwd') as (shellLaunchConfig: IShellLaunchConfig, split: boolean, options: { location: { parentTerminal: Promise<ITerminalInstance> }; cwd: string }, useDefaultCwd: boolean) => Promise<void>;
		const shellLaunchConfig: IShellLaunchConfig = {};

		await resolveCwd.call(terminalService, shellLaunchConfig, true, { location: { parentTerminal: Promise.resolve(parent) }, cwd: 'C:\\Users\\me\\repo\\src' }, false);

		if (!URI.isUri(shellLaunchConfig.cwd)) {
			fail('Expected an Agent Host URI for the split terminal cwd');
		}
		deepStrictEqual(fromAgentHostUri(shellLaunchConfig.cwd), URI.file('/C:/Users/me/repo/src'));
		deepStrictEqual(shellLaunchConfig.cwd.authority, parentCwd.authority);
	});

	test('preserves UNC split paths for local and Agent Host terminals on every client platform', async () => {
		const uncPath = '\\\\server\\share\\repo';
		const resolveCwd = Reflect.get(terminalService, '_resolveCwd') as (shellLaunchConfig: IShellLaunchConfig, split: boolean, options: { location: { parentTerminal: Promise<ITerminalInstance> }; cwd: string }, useDefaultCwd: boolean) => Promise<void>;
		const localParent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: URI.file('C:\\work') };
		}();
		const hostParent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: URI.from({ scheme: 'vscode-agent-host', authority: 'environment', path: '/C:/work' }) };
		}();
		const localConfig: IShellLaunchConfig = {};
		const hostConfig: IShellLaunchConfig = {};

		await resolveCwd.call(terminalService, localConfig, true, { location: { parentTerminal: Promise.resolve(localParent) }, cwd: uncPath }, false);
		await resolveCwd.call(terminalService, hostConfig, true, { location: { parentTerminal: Promise.resolve(hostParent) }, cwd: uncPath }, false);

		const expectedUncUri = URI.from({ scheme: 'file', authority: 'server', path: '/share/repo' });
		deepStrictEqual(localConfig.cwd, expectedUncUri);
		if (!URI.isUri(hostConfig.cwd)) {
			fail('Expected an Agent Host URI for the split terminal cwd');
		}
		deepStrictEqual(fromAgentHostUri(hostConfig.cwd), expectedUncUri);
		deepStrictEqual(hostConfig.cwd.authority, 'environment');
	});

	test('preserves the UNC server when splitting a remote terminal', async () => {
		const parentCwd = URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+devbox', path: '/C:/work' });
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: parentCwd };
		}();
		const resolveCwd = Reflect.get(terminalService, '_resolveCwd') as (shellLaunchConfig: IShellLaunchConfig, split: boolean, options: { location: { parentTerminal: Promise<ITerminalInstance> }; cwd: string }, useDefaultCwd: boolean) => Promise<void>;
		const shellLaunchConfig: IShellLaunchConfig = {};

		await resolveCwd.call(terminalService, shellLaunchConfig, true, { location: { parentTerminal: Promise.resolve(parent) }, cwd: '\\\\server\\share\\repo' }, false);

		deepStrictEqual(shellLaunchConfig.cwd, parentCwd.with({ path: '//server/share/repo' }));
	});

	test('clears stale UNC metadata when an Agent Host split cwd moves to a drive path', async () => {
		const parentCwd = toAgentHostUri(URI.from({ scheme: 'file', authority: 'server', path: '/share/repo' }), 'environment');
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: parentCwd };
		}();
		const resolveCwd = Reflect.get(terminalService, '_resolveCwd') as (shellLaunchConfig: IShellLaunchConfig, split: boolean, options: { location: { parentTerminal: Promise<ITerminalInstance> }; cwd: string }, useDefaultCwd: boolean) => Promise<void>;
		const shellLaunchConfig: IShellLaunchConfig = {};

		await resolveCwd.call(terminalService, shellLaunchConfig, true, { location: { parentTerminal: Promise.resolve(parent) }, cwd: 'C:\\Users\\me' }, false);

		if (!URI.isUri(shellLaunchConfig.cwd)) {
			fail('Expected an Agent Host URI for the split terminal cwd');
		}
		deepStrictEqual(fromAgentHostUri(shellLaunchConfig.cwd), URI.from({ scheme: 'file', path: '/C:/Users/me' }));
	});

	test('clears stale UNC authority when a local split cwd moves to a drive path', async () => {
		const parentCwd = URI.from({ scheme: 'file', authority: 'server', path: '/share/repo' });
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: parentCwd };
		}();
		const resolveCwd = Reflect.get(terminalService, '_resolveCwd') as (shellLaunchConfig: IShellLaunchConfig, split: boolean, options: { location: { parentTerminal: Promise<ITerminalInstance> }; cwd: string }, useDefaultCwd: boolean) => Promise<void>;
		const shellLaunchConfig: IShellLaunchConfig = {};

		await resolveCwd.call(terminalService, shellLaunchConfig, true, { location: { parentTerminal: Promise.resolve(parent) }, cwd: 'C:\\Users\\me' }, false);

		deepStrictEqual(shellLaunchConfig.cwd, URI.from({ scheme: 'file', path: '/C:/Users/me' }));
	});

	test('preserves UNC metadata when an Agent Host split cwd is empty', async () => {
		await configurationService.setUserConfiguration(TERMINAL_CONFIG_SECTION, { splitCwd: 'inherited' });
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([`${TERMINAL_CONFIG_SECTION}.splitCwd`]),
			change: { keys: [`${TERMINAL_CONFIG_SECTION}.splitCwd`], overrides: [] },
			affectsConfiguration: () => true,
		});
		const parentCwd = toAgentHostUri(URI.from({ scheme: 'file', authority: 'server', path: '/share/repo' }), 'environment');
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: parentCwd };
			override async getSpeculativeCwd() { return ''; }
		}();
		const resolveCwd = Reflect.get(terminalService, '_resolveCwd') as (shellLaunchConfig: IShellLaunchConfig, split: boolean, options: { location: { parentTerminal: Promise<ITerminalInstance> } }, useDefaultCwd: boolean) => Promise<void>;
		const shellLaunchConfig: IShellLaunchConfig = {};

		await resolveCwd.call(terminalService, shellLaunchConfig, true, { location: { parentTerminal: Promise.resolve(parent) } }, false);

		deepStrictEqual(shellLaunchConfig.cwd, parentCwd);
	});

	test('selects the host profile for new and split terminals in a mixed workspace', async () => {
		await configurationService.setUserConfiguration(TERMINAL_CONFIG_SECTION, { splitCwd: 'inherited' });
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([`${TERMINAL_CONFIG_SECTION}.splitCwd`]),
			change: { keys: [`${TERMINAL_CONFIG_SECTION}.splitCwd`], overrides: [] },
			affectsConfiguration: () => true,
		});
		const zsh: ITerminalProfile = { profileName: 'zsh', path: '/bin/zsh', isDefault: true, isAutoDetected: false };
		const environment: IExtensionTerminalProfile = { extensionIdentifier: 'agent-host', id: 'environment', title: 'GitHub Environment', icon: 'remote' };
		const hostCwd = URI.from({ scheme: 'vscode-agent-host', authority: 'environment', path: '/workspace' });
		const opened: string[] = [];
		const profileCwds: Array<string | URI | undefined> = [];
		const requestedCwds: (URI | undefined)[] = [];
		const terminalInstances: ITerminalInstance[] = [];
		const terminalGroupService = Reflect.get(terminalService, '_terminalGroupService') as ITerminalGroupService;
		Object.assign(terminalGroupService, { instances: terminalInstances, setActiveInstanceByIndex: () => { } });
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfile', () => zsh);
		instantiationService.stub(ITerminalInstanceService, 'convertProfileToShellLaunchConfig', (profile: ITerminalProfile) => ({ executable: profile.path }));
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfileOverride', async (cwd: URI | undefined) => {
			requestedCwds.push(cwd);
			return cwd?.scheme === 'vscode-agent-host' ? environment : undefined;
		});
		instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async (shellLaunchConfig: IShellLaunchConfig, includeGlobalOverride?: boolean) => includeGlobalOverride === false || hasKey(shellLaunchConfig, { executable: true }) ? undefined : environment);
		instantiationService.stub(ITerminalProfileService, 'getContributedProfileProvider', (extensionIdentifier: string, id: string) => ({
			createContributedTerminalProfile: async (options: ICreateContributedTerminalProfileOptions) => {
				opened.push(`${extensionIdentifier}/${id}`);
				profileCwds.push(options.cwd);
				const instance = new class extends mock<ITerminalInstance>() {
					override readonly instanceId = terminalInstances.length + 1;
					override readonly onIconChanged = Event.None;
					override async focusWhenReady() { }
				}();
				terminalInstances.push(instance);
				return instance.instanceId;
			}
		}));
		instantiationService.stub(ITerminalGroupService, 'createGroup', (shellLaunchConfig: IShellLaunchConfig) => {
			opened.push(`local ${shellLaunchConfig.executable}`);
			return { terminalInstances: [{} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance], instances: [] };
		});
		instantiationService.stub(ITerminalGroupService, 'getGroupForInstance', () => ({
			split: (shellLaunchConfig: IShellLaunchConfig) => {
				opened.push(`local split ${shellLaunchConfig.executable}`);
				return {} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance;
			}
		}));

		await terminalService.createTerminal({ cwd: hostCwd });

		const parent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: hostCwd };
			override async getSpeculativeCwd() { return '/workspace/src'; }
		}();
		await terminalService.createTerminal({ location: { parentTerminal: Promise.resolve(parent) } });

		deepStrictEqual(opened, ['agent-host/environment', 'agent-host/environment']);
		deepStrictEqual(requestedCwds, [hostCwd, toAgentHostUri(URI.file('/workspace/src'), hostCwd.authority)]);
		deepStrictEqual(profileCwds, [hostCwd, toAgentHostUri(URI.file('/workspace/src'), hostCwd.authority)]);
	});

	test('selects the profile for a split from the folder chosen by workspaceRoot', async () => {
		await configurationService.setUserConfiguration(TERMINAL_CONFIG_SECTION, { splitCwd: 'workspaceRoot' });
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([`${TERMINAL_CONFIG_SECTION}.splitCwd`]),
			change: { keys: [`${TERMINAL_CONFIG_SECTION}.splitCwd`], overrides: [] },
			affectsConfiguration: () => true,
		});
		strictEqual(instantiationService.get(ITerminalConfigurationService).config.splitCwd, 'workspaceRoot');
		const zsh: ITerminalProfile = { profileName: 'zsh', path: '/bin/zsh', isDefault: true, isAutoDetected: false };
		const environment: IExtensionTerminalProfile = { extensionIdentifier: 'agent-host', id: 'environment', title: 'GitHub Environment', icon: 'remote' };
		const hostCwd = URI.from({ scheme: 'vscode-agent-host', authority: 'environment', path: '/workspace' });
		const folders = testWorkspace(URI.file('/Users/me/local'), hostCwd);
		const requestedCwds: (URI | undefined)[] = [];
		const splitCwds: (string | URI | undefined)[] = [];
		const workspaceContextService = Reflect.get(terminalService, '_workspaceContextService') as IWorkspaceContextService;
		workspaceContextService.getWorkspace = () => folders;
		strictEqual(workspaceContextService.getWorkspace(), folders);
		const terminalConfigurationService = Reflect.get(terminalService, '_terminalConfigurationService') as ITerminalConfigurationService;
		strictEqual(terminalConfigurationService.config.splitCwd, 'workspaceRoot');
		let splitPickerCalls = 0;
		Reflect.set(terminalService, '_commandService', new class extends mock<ICommandService>() {
			override async executeCommand<R>(_commandId: string, ..._args: unknown[]): Promise<R | undefined> {
				splitPickerCalls++;
				return folders.folders[0] as R;
			}
		}());
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfile', () => zsh);
		instantiationService.stub(ITerminalInstanceService, 'convertProfileToShellLaunchConfig', (profile: ITerminalProfile) => ({ executable: profile.path }));
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfileOverride', async (cwd: URI | undefined) => {
			requestedCwds.push(cwd);
			strictEqual(cwd, folders.folders[0].uri);
			return cwd?.scheme === 'vscode-agent-host' ? environment : undefined;
		});
		instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async (shellLaunchConfig: IShellLaunchConfig, includeGlobalOverride?: boolean) => includeGlobalOverride === false || hasKey(shellLaunchConfig, { executable: true }) ? undefined : environment);
		instantiationService.stub(ITerminalProfileService, 'getContributedProfileProvider', () => ({
			createContributedTerminalProfile: async () => { fail('The local folder should not use the Agent Host profile'); },
		}));
		terminalService.registerProcessSupport(true);
		const terminalGroupService = Reflect.get(terminalService, '_terminalGroupService') as ITerminalGroupService;
		Object.assign(terminalGroupService, {
			getGroupForInstance: () => ({
				split: (shellLaunchConfig: IShellLaunchConfig) => {
					splitCwds.push(shellLaunchConfig.cwd);
					return new class extends mock<ITerminalInstance>() { }();
				},
			}),
		});
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: hostCwd };
		}();

		await terminalService.createTerminal({ location: { parentTerminal: Promise.resolve(parent) } });

		deepStrictEqual({ requestedCwds, splitCwds, splitPickerCalls }, {
			requestedCwds: [folders.folders[0].uri],
			splitCwds: [folders.folders[0].uri],
			splitPickerCalls: 1,
		});
	});

	test('keeps the parent cwd when the workspace-root picker is dismissed by a programmatic split', async () => {
		await configurationService.setUserConfiguration(TERMINAL_CONFIG_SECTION, { splitCwd: 'workspaceRoot' });
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([`${TERMINAL_CONFIG_SECTION}.splitCwd`]),
			change: { keys: [`${TERMINAL_CONFIG_SECTION}.splitCwd`], overrides: [] },
			affectsConfiguration: () => true,
		});
		const folders = testWorkspace(URI.file('/workspace/a'), URI.file('/workspace/b'));
		const workspaceContextService = Reflect.get(terminalService, '_workspaceContextService') as IWorkspaceContextService;
		workspaceContextService.getWorkspace = () => folders;
		Reflect.set(terminalService, '_commandService', new class extends mock<ICommandService>() {
			override async executeCommand<R>(_commandId: string, ..._args: unknown[]): Promise<R | undefined> {
				return undefined;
			}
		}());
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: folders.folders[0].uri };
		}();
		const resolveSplitCwd = Reflect.get(terminalService, '_resolveSplitCwd') as (options: { location: { parentTerminal: Promise<ITerminalInstance> } }) => Promise<{ parent: ITerminalInstance; cwd: string | URI | undefined }>;

		const split = await resolveSplitCwd.call(terminalService, { location: { parentTerminal: Promise.resolve(parent) } });
		deepStrictEqual(split, { parent, cwd: folders.folders[0].uri });
	});

	test('preserves an Agent Host URI string as a URI when splitting', () => {
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'environment', path: '/workspace' }) };
		}();
		const cwd = URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'environment', path: '/workspace/subfolder' }).toString();
		const preserveSplitCwd = Reflect.get(terminalService, '_preserveSplitCwd') as (parent: ITerminalInstance, cwd: string) => string | URI | undefined;

		deepStrictEqual(preserveSplitCwd.call(terminalService, parent, cwd), URI.parse(cwd));
	});

	test('opens the default profile override even when a local default profile is configured', async () => {
		const zsh: ITerminalProfile = { profileName: 'zsh', path: '/bin/zsh', isDefault: true, isAutoDetected: false };
		const environment: IExtensionTerminalProfile = { extensionIdentifier: 'agent-host', id: 'environment', title: 'GitHub Environment', icon: 'remote' };
		const opened: string[] = [];
		const terminalInstances: ITerminalInstance[] = [];
		const terminalGroupService = Reflect.get(terminalService, '_terminalGroupService') as ITerminalGroupService;
		Object.assign(terminalGroupService, { instances: terminalInstances, setActiveInstanceByIndex: () => { } });
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfile', () => zsh);
		instantiationService.stub(ITerminalInstanceService, 'convertProfileToShellLaunchConfig', (profile: ITerminalProfile) => ({ executable: profile.path }));
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfileOverride', async () => environment);
		instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async (shellLaunchConfig: IShellLaunchConfig, includeGlobalOverride?: boolean) => includeGlobalOverride === false || hasKey(shellLaunchConfig, { executable: true }) ? undefined : environment);
		instantiationService.stub(ITerminalProfileService, 'getContributedProfileProvider', (extensionIdentifier: string, id: string) => ({
			createContributedTerminalProfile: async () => {
				opened.push(`${extensionIdentifier}/${id}`);
				const instance = new class extends mock<ITerminalInstance>() {
					override readonly instanceId = terminalInstances.length + 1;
					override readonly onIconChanged = Event.None;
					override async focusWhenReady() { }
				}();
				terminalInstances.push(instance);
				return instance.instanceId;
			}
		}));
		instantiationService.stub(ITerminalGroupService, 'createGroup', (shellLaunchConfig: IShellLaunchConfig) => {
			opened.push(`local ${shellLaunchConfig.executable}`);
			return { terminalInstances: [{} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance] };
		});

		await terminalService.createTerminal({ location: TerminalLocation.Panel });

		deepStrictEqual(opened, ['agent-host/environment']);
	});

	test('keeps local terminals local when a global default profile override is active', async () => {
		const zsh: ITerminalProfile = { profileName: 'zsh', path: '/bin/zsh', isDefault: true, isAutoDetected: false };
		const environment: IExtensionTerminalProfile = { extensionIdentifier: 'agent-host', id: 'environment', title: 'GitHub Environment', icon: 'remote' };
		const opened: string[] = [];
		const overrideFlags: (boolean | undefined)[] = [];
		const contributedOverrideFlags: (boolean | undefined)[] = [];
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfile', () => zsh);
		instantiationService.stub(ITerminalInstanceService, 'convertProfileToShellLaunchConfig', (profile: ITerminalProfile) => ({ executable: profile.path }));
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfileOverride', async (_cwd: URI | undefined, includeGlobalOverride?: boolean) => {
			overrideFlags.push(includeGlobalOverride);
			return includeGlobalOverride === false ? undefined : environment;
		});
		instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async (shellLaunchConfig: IShellLaunchConfig, includeGlobalOverride?: boolean) => {
			contributedOverrideFlags.push(includeGlobalOverride);
			return includeGlobalOverride === false || hasKey(shellLaunchConfig, { executable: true }) ? undefined : environment;
		});
		instantiationService.stub(ITerminalGroupService, 'createGroup', (shellLaunchConfig: IShellLaunchConfig) => {
			opened.push(`local ${shellLaunchConfig.executable}`);
			return { terminalInstances: [{} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance], instances: [] };
		});
		instantiationService.stub(ITerminalGroupService, 'getGroupForInstance', () => ({
			split: (shellLaunchConfig: IShellLaunchConfig) => {
				opened.push(`local split ${shellLaunchConfig.executable}`);
				return {} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance;
			}
		}));
		terminalService.registerProcessSupport(true);

		await terminalService.createTerminal({ cwd: URI.file('/Users/me/repo') });
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: '/Users/me/repo', executable: '/bin/zsh' };
			override async getSpeculativeCwd() { return '/Users/me/repo/src'; }
		}();
		await terminalService.createTerminal({ location: { parentTerminal: Promise.resolve(parent) } });
		await terminalService.createTerminal({ config: { cwd: '/Users/me/repo', args: ['--local'] } });

		deepStrictEqual({ opened, overrideFlags, contributedOverrideFlags }, {
			opened: ['local /bin/zsh', 'local split /bin/zsh', 'local undefined'],
			overrideFlags: [false, false],
			contributedOverrideFlags: [false, false, false],
		});
	});

	test('does not fall back to a local profile for an implicit Agent Host cwd', async () => {
		const cwd = URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'environment', path: '/workspace' });
		instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async () => undefined);
		instantiationService.stub(ITerminalInstanceService, 'convertProfileToShellLaunchConfig', (profile: ITerminalProfile | IShellLaunchConfig) => hasKey(profile, { executable: true }) ? { cwd, executable: '/bin/zsh' } : { cwd });
		const instance = new class extends mock<ITerminalInstance>() {
			override readonly instanceId = 1;
		}();
		let openedLocalTerminal = false;
		instantiationService.stub(ITerminalGroupService, 'createGroup', () => {
			openedLocalTerminal = true;
			return { terminalInstances: [instance], instances: [] };
		});
		terminalService.registerProcessSupport(true);

		await rejects(
			terminalService.createTerminal({ config: { cwd } }),
			/The Agent Host for the selected folder is not available\./,
		);
		await terminalService.createTerminal({ config: { cwd, executable: '/bin/zsh' } });
		strictEqual(openedLocalTerminal, true);
	});

	test('does not label a remote pty with a file cwd as a local terminal', () => {
		const shellLaunchConfig: IShellLaunchConfig = { cwd: URI.file('/workspace'), isRemotePty: true };
		const evaluateLocalCwd = Reflect.get(terminalService, '_evaluateLocalCwd') as (config: IShellLaunchConfig) => void;

		evaluateLocalCwd.call(terminalService, shellLaunchConfig);

		deepStrictEqual({ initialText: shellLaunchConfig.initialText, type: shellLaunchConfig.type }, {
			initialText: undefined,
			type: undefined,
		});
	});

	test('does not reapply a global profile override for a local terminal without a local default profile', async () => {
		const environment: IExtensionTerminalProfile = { extensionIdentifier: 'agent-host', id: 'environment', title: 'GitHub Environment', icon: 'remote' };
		let createdContributedProfile = false;
		let localConfig: IShellLaunchConfig | undefined;
		const instance = new class extends mock<ITerminalInstance>() {
			override readonly instanceId = 1;
		}();
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfile', () => undefined);
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfileOverride', async (_cwd: URI | undefined, includeGlobalOverride?: boolean) => includeGlobalOverride === false ? undefined : environment);
		instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async (_shellLaunchConfig: IShellLaunchConfig, includeGlobalOverride?: boolean) => includeGlobalOverride === false ? undefined : environment);
		instantiationService.stub(ITerminalInstanceService, 'convertProfileToShellLaunchConfig', () => ({}));
		instantiationService.stub(ITerminalGroupService, 'createGroup', (shellLaunchConfig: IShellLaunchConfig) => {
			localConfig = shellLaunchConfig;
			return { terminalInstances: [instance], instances: [] };
		});
		const createProfileStub = sinon.stub(terminalService, 'createContributedTerminalProfile').callsFake(async () => {
			createdContributedProfile = true;
			return { instance, failed: false };
		});
		terminalService.registerProcessSupport(true);

		try {
			await terminalService.createTerminal({ cwd: URI.file('/Users/me/repo') });
		} finally {
			createProfileStub.restore();
		}

		deepStrictEqual({ createdContributedProfile, executable: localConfig?.executable }, { createdContributedProfile: false, executable: undefined });
	});

	test('honors an explicit cwd when creating a split terminal', async () => {
		const zsh: ITerminalProfile = { profileName: 'zsh', path: '/bin/zsh', isDefault: true, isAutoDetected: false };
		const requestedCwd = URI.file('/Users/me/selected');
		const splitCwds: (string | URI | undefined)[] = [];
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly shellLaunchConfig = { cwd: '/Users/me/repo' };
		}();
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfile', () => zsh);
		instantiationService.stub(ITerminalInstanceService, 'convertProfileToShellLaunchConfig', (profile: ITerminalProfile) => ({ executable: profile.path }));
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfileOverride', async () => undefined);
		instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async () => undefined);
		terminalService.registerProcessSupport(true);
		instantiationService.stub(ITerminalGroupService, 'getGroupForInstance', () => ({
			split: (shellLaunchConfig: IShellLaunchConfig) => {
				splitCwds.push(shellLaunchConfig.cwd);
				return {} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance;
			}
		}));

		await terminalService.createTerminal({ location: { parentTerminal: Promise.resolve(parent) }, cwd: requestedCwd });

		deepStrictEqual(splitCwds, [requestedCwd]);
	});

	test('does not use a local default profile for an unavailable Agent Host cwd', async () => {
		const zsh: ITerminalProfile = { profileName: 'zsh', path: '/bin/zsh', isDefault: true, isAutoDetected: false };
		const cwd = URI.from({ scheme: 'vscode-agent-host', authority: 'environment', path: '/workspace' });
		let openedLocalTerminal = false;
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfile', () => zsh);
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfileOverride', async () => undefined);
		instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async () => undefined);
		instantiationService.stub(ITerminalInstanceService, 'convertProfileToShellLaunchConfig', () => ({ executable: zsh.path }));
		instantiationService.stub(ITerminalGroupService, 'createGroup', () => {
			openedLocalTerminal = true;
			return { terminalInstances: [{} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance], instances: [] };
		});
		terminalService.registerProcessSupport(true);

		await rejects(terminalService.createTerminal({ cwd }), error => error instanceof Error && error.message === 'The Agent Host for the selected folder is not available.');

		strictEqual(openedLocalTerminal, false);
	});

	test('does not return an existing terminal when an extension profile has not created its terminal yet', async () => {
		const environment: IExtensionTerminalProfile = { extensionIdentifier: 'agent-host', id: 'environment', title: 'GitHub Environment', icon: 'remote' };
		let existingTerminalFocused = false;
		let activeInstanceChanged = false;
		let errorNotifications = 0;
		const existing = new class extends mock<ITerminalInstance>() {
			override readonly instanceId = 1;
			override readonly onIconChanged = Event.None;
			override async focusWhenReady() { existingTerminalFocused = true; }
		}();
		const terminalGroupService = Reflect.get(terminalService, '_terminalGroupService') as ITerminalGroupService;
		Object.assign(terminalGroupService, {
			instances: [existing],
			activeInstance: existing,
			setActiveInstanceByIndex: () => { activeInstanceChanged = true; },
		});
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfileOverride', async () => environment);
		instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async () => environment);
		instantiationService.stub(ITerminalProfileService, 'getContributedProfileProvider', () => ({
			createContributedTerminalProfile: async () => { },
		}));
		const notificationService = Reflect.get(terminalService, '_notificationService') as INotificationService;
		notificationService.error = () => errorNotifications++;

		await rejects(terminalService.createTerminal(), error => error instanceof CancellationError);

		deepStrictEqual({ existingTerminalFocused, activeInstanceChanged, errorNotifications }, { existingTerminalFocused: false, activeInstanceChanged: false, errorNotifications: 1 });
	});

	test('uses the configured editor location for a contributed terminal without an explicit location', async () => {
		await configurationService.setUserConfiguration(TERMINAL_CONFIG_SECTION, { defaultLocation: 'editor' });
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([`${TERMINAL_CONFIG_SECTION}.defaultLocation`]),
			change: { keys: [`${TERMINAL_CONFIG_SECTION}.defaultLocation`], overrides: [] },
			affectsConfiguration: () => true,
		});
		strictEqual(instantiationService.get(ITerminalConfigurationService).defaultLocation, TerminalLocation.Editor);
		const environment: IExtensionTerminalProfile = { extensionIdentifier: 'agent-host', id: 'environment', title: 'GitHub Environment', icon: 'remote' };
		const terminalEditorService = Reflect.get(terminalService, '_terminalEditorService') as ITerminalEditorService;
		const instances: ITerminalInstance[] = [];
		Object.assign(terminalEditorService, { instances });
		let createdInstanceFocused = false;
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfileOverride', async () => environment);
		instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async () => environment);
		instantiationService.stub(ITerminalProfileService, 'getContributedProfileProvider', () => ({
			createContributedTerminalProfile: async (options: ICreateContributedTerminalProfileOptions) => {
				strictEqual(options.location, TerminalLocation.Editor);
				instances.push(new class extends mock<ITerminalInstance>() {
					override readonly instanceId = 4;
					override readonly target = TerminalLocation.Editor;
					override readonly onIconChanged = Event.None;
					override async focusWhenReady() { createdInstanceFocused = true; }
				}());
				return instances[0].instanceId;
			}
		}));

		const instance = await terminalService.createTerminal();

		strictEqual(instance, instances[0]);
		strictEqual(createdInstanceFocused, true);
	});

	test('returns the contributed split inserted after its parent, not the later terminal', async () => {
		const environment: IExtensionTerminalProfile = { extensionIdentifier: 'agent-host', id: 'environment', title: 'GitHub Environment', icon: 'remote' };
		let splitFocused = false;
		let laterTerminalFocused = false;
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly instanceId = 1;
			override readonly target = TerminalLocation.Panel;
			override readonly shellLaunchConfig = { cwd: URI.file('/workspace') };
			override readonly onIconChanged = Event.None;
			override async getSpeculativeCwd() { return '/workspace'; }
		}();
		const split = new class extends mock<ITerminalInstance>() {
			override readonly instanceId = 3;
			override readonly target = TerminalLocation.Panel;
			override readonly onIconChanged = Event.None;
			override async focusWhenReady() { splitFocused = true; }
		}();
		const laterTerminal = new class extends mock<ITerminalInstance>() {
			override readonly instanceId = 2;
			override readonly target = TerminalLocation.Panel;
			override readonly onIconChanged = Event.None;
			override async focusWhenReady() { laterTerminalFocused = true; }
		}();
		const instances: ITerminalInstance[] = [parent];
		const terminalGroupService = Reflect.get(terminalService, '_terminalGroupService') as ITerminalGroupService;
		let activeInstance: ITerminalInstance | undefined;
		let parentTerminalId: number | undefined;
		Object.assign(terminalGroupService, {
			instances,
			setActiveInstance: (instance: ITerminalInstance) => { activeInstance = instance; },
		});
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfileOverride', async () => environment);
		instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async () => environment);
		instantiationService.stub(ITerminalProfileService, 'getContributedProfileProvider', () => ({
			createContributedTerminalProfile: async (options: ICreateContributedTerminalProfileOptions) => {
				parentTerminalId = options.location && typeof options.location === 'object' && hasKey(options.location, { parentTerminal: true })
					? options.location.parentTerminal
					: undefined;
				instances.push(laterTerminal, split);
				return split.instanceId;
			}
		}));

		const instance = await terminalService.createTerminal({ location: { parentTerminal: Promise.resolve(parent) } });

		strictEqual(instance, split);
		strictEqual(activeInstance, split);
		strictEqual(parentTerminalId, parent.instanceId);
		deepStrictEqual({ splitFocused, laterTerminalFocused }, { splitFocused: true, laterTerminalFocused: false });
	});

	test('preserves the parent of an editor split with an explicit contributed profile', async () => {
		const profile: IExtensionTerminalProfile = { extensionIdentifier: 'agent-host', id: 'environment', title: 'Environment', icon: 'remote' };
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly instanceId = 1;
			override readonly target = TerminalLocation.Editor;
			override readonly shellLaunchConfig = { cwd: URI.file('/workspace') };
			override readonly onIconChanged = Event.None;
			override async getSpeculativeCwd() { return '/workspace'; }
		}();
		const split = new class extends mock<ITerminalInstance>() {
			override readonly instanceId = 2;
			override readonly target = TerminalLocation.Editor;
			override readonly onIconChanged = Event.None;
		}();
		let receivedOptions: ICreateContributedTerminalProfileOptions | undefined;
		const createProfileStub = sinon.stub(terminalService, 'createContributedTerminalProfile').callsFake(async (_extensionIdentifier, _id, options) => {
			receivedOptions = options;
			return { instance: split, failed: false };
		});

		try {
			await terminalService.createTerminal({ location: { parentTerminal: Promise.resolve(parent) }, config: profile });
		} finally {
			createProfileStub.restore();
		}

		deepStrictEqual(receivedOptions?.location, { parentTerminal: parent.instanceId });
	});

	test('forwards the cwd and active parent to a contributed profile selected in the quick pick', async () => {
		const parent = new class extends mock<ITerminalInstance>() {
			override readonly instanceId = 1;
			override readonly target = TerminalLocation.Panel;
			override readonly onIconChanged = Event.None;
		}();
		const cwd = URI.file('/environment/workspace');
		const quickPickResult: IQuickPickTerminalObject = {
			config: { extensionIdentifier: 'agent-host', id: 'environment', title: 'Environment', options: { icon: 'remote' } },
			keyMods: { ctrlCmd: false, alt: true, shift: false },
		};
		let receivedOptions: ICreateContributedTerminalProfileOptions | undefined;
		const hostStub = sinon.stub(terminalService, 'getDefaultInstanceHost').returns(upcastPartial<ReturnType<TerminalService['getDefaultInstanceHost']>>({ activeInstance: parent }));
		const quickPickStub = sinon.stub(TerminalProfileQuickpick.prototype, 'showAndGetResult').resolves(quickPickResult);
		const createProfileStub = sinon.stub(terminalService, 'createContributedTerminalProfile').callsFake(async (_extensionIdentifier, _id, options) => {
			receivedOptions = options;
			return { failed: true };
		});

		try {
			await terminalService.showProfileQuickPick('createInstance', cwd);
		} finally {
			hostStub.restore();
			quickPickStub.restore();
			createProfileStub.restore();
		}

		deepStrictEqual(receivedOptions, {
			icon: 'remote',
			color: undefined,
			location: { parentTerminal: parent.instanceId },
			cwd,
			titleTemplate: undefined,
		});
	});

	test('propagates contributed profile cancellation without notifying an error', async () => {
		const environment: IExtensionTerminalProfile = { extensionIdentifier: 'agent-host', id: 'environment', title: 'GitHub Environment', icon: 'remote' };
		let errorNotifications = 0;
		const notificationService = Reflect.get(terminalService, '_notificationService') as INotificationService;
		notificationService.error = () => errorNotifications++;
		instantiationService.stub(ITerminalProfileService, 'getDefaultProfileOverride', async () => environment);
		instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async () => environment);
		instantiationService.stub(ITerminalProfileService, 'getContributedProfileProvider', () => ({
			createContributedTerminalProfile: async () => { throw new CancellationError(); },
		}));

		await rejects(terminalService.createTerminal(), error => error instanceof CancellationError);

		strictEqual(errorNotifications, 0);
	});

	suite('safeDisposeTerminal', () => {
		let onExitEmitter: Emitter<number | undefined>;

		setup(() => {
			onExitEmitter = store.add(new Emitter<number | undefined>());
		});

		test('should not show prompt when confirmOnKill is never', async () => {
			await setConfirmOnKill(configurationService, 'never');
			await terminalService.safeDisposeTerminal({
				target: TerminalLocation.Editor,
				hasChildProcesses: true,
				onExit: onExitEmitter.event,
				dispose: () => onExitEmitter.fire(undefined)
			} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance);
			await terminalService.safeDisposeTerminal({
				target: TerminalLocation.Panel,
				hasChildProcesses: true,
				onExit: onExitEmitter.event,
				dispose: () => onExitEmitter.fire(undefined)
			} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance);
		});
		test('should not show prompt when any terminal editor is closed (handled by editor itself)', async () => {
			await setConfirmOnKill(configurationService, 'editor');
			terminalService.safeDisposeTerminal({
				target: TerminalLocation.Editor,
				hasChildProcesses: true,
				onExit: onExitEmitter.event,
				dispose: () => onExitEmitter.fire(undefined)
			} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance);
			await setConfirmOnKill(configurationService, 'always');
			terminalService.safeDisposeTerminal({
				target: TerminalLocation.Editor,
				hasChildProcesses: true,
				onExit: onExitEmitter.event,
				dispose: () => onExitEmitter.fire(undefined)
			} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance);
		});
		test('should not show prompt when confirmOnKill is editor and panel terminal is closed', async () => {
			await setConfirmOnKill(configurationService, 'editor');
			terminalService.safeDisposeTerminal({
				target: TerminalLocation.Panel,
				hasChildProcesses: true,
				onExit: onExitEmitter.event,
				dispose: () => onExitEmitter.fire(undefined)
			} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance);
		});
		test('should show prompt when confirmOnKill is panel and panel terminal is closed', async () => {
			await setConfirmOnKill(configurationService, 'panel');
			// No child process cases
			dialogService.setConfirmResult({ confirmed: false });
			terminalService.safeDisposeTerminal({
				target: TerminalLocation.Panel,
				hasChildProcesses: false,
				onExit: onExitEmitter.event,
				dispose: () => onExitEmitter.fire(undefined)
			} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance);
			dialogService.setConfirmResult({ confirmed: true });
			terminalService.safeDisposeTerminal({
				target: TerminalLocation.Panel,
				hasChildProcesses: false,
				onExit: onExitEmitter.event,
				dispose: () => onExitEmitter.fire(undefined)
			} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance);
			// Child process cases
			dialogService.setConfirmResult({ confirmed: false });
			await terminalService.safeDisposeTerminal({
				target: TerminalLocation.Panel,
				hasChildProcesses: true,
				dispose: () => fail()
			} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance);
			dialogService.setConfirmResult({ confirmed: true });
			terminalService.safeDisposeTerminal({
				target: TerminalLocation.Panel,
				hasChildProcesses: true,
				onExit: onExitEmitter.event,
				dispose: () => onExitEmitter.fire(undefined)
			} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance);
		});
		test('should show prompt when confirmOnKill is always and panel terminal is closed', async () => {
			await setConfirmOnKill(configurationService, 'always');
			// No child process cases
			dialogService.setConfirmResult({ confirmed: false });
			terminalService.safeDisposeTerminal({
				target: TerminalLocation.Panel,
				hasChildProcesses: false,
				onExit: onExitEmitter.event,
				dispose: () => onExitEmitter.fire(undefined)
			} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance);
			dialogService.setConfirmResult({ confirmed: true });
			terminalService.safeDisposeTerminal({
				target: TerminalLocation.Panel,
				hasChildProcesses: false,
				onExit: onExitEmitter.event,
				dispose: () => onExitEmitter.fire(undefined)
			} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance);
			// Child process cases
			dialogService.setConfirmResult({ confirmed: false });
			await terminalService.safeDisposeTerminal({
				target: TerminalLocation.Panel,
				hasChildProcesses: true,
				dispose: () => fail()
			} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance);
			dialogService.setConfirmResult({ confirmed: true });
			terminalService.safeDisposeTerminal({
				target: TerminalLocation.Panel,
				hasChildProcesses: true,
				onExit: onExitEmitter.event,
				dispose: () => onExitEmitter.fire(undefined)
			} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance);
		});
	});

	suite('persistent title and icon updates', () => {
		let backend: TestPersistentTerminalBackend;

		setup(() => {
			backend = new TestPersistentTerminalBackend();
			(terminalService as unknown as { _primaryBackend: Partial<ITerminalBackend> })._primaryBackend = backend;
		});

		test('should not update pty host metadata for custom pty terminals', () => runWithFakedTimers({}, async () => {
			const instance = createTerminalInstance({ customPtyImplementation: true });

			updateTitle(terminalService, instance);
			updateIcon(terminalService, instance, false);
			await timeout(500);

			strictEqual(backend.titleUpdateCount, 0);
			strictEqual(backend.iconUpdateCount, 0);
		}));

		test('should update pty host metadata for regular pty terminals', () => runWithFakedTimers({}, async () => {
			const instance = createTerminalInstance();

			updateTitle(terminalService, instance);
			updateIcon(terminalService, instance, true);
			await timeout(500);

			strictEqual(backend.titleUpdateCount, 1);
			strictEqual(backend.iconUpdateCount, 1);
			strictEqual(backend.lastTitle, 'terminal title');
			strictEqual(backend.lastIconUserInitiated, true);
		}));

		test('should update pty host icon metadata for every terminal in the debounce window', () => runWithFakedTimers({}, async () => {
			const first = createTerminalInstance({ persistentProcessId: 13, icon: { id: 'book' }, color: 'ansiBlue' });
			const second = createTerminalInstance({ persistentProcessId: 14, icon: { id: 'terminal' }, color: 'ansiRed' });

			updateIcon(terminalService, first, true);
			updateIcon(terminalService, second, false);
			updateIcon(terminalService, first, false);
			await timeout(500);

			deepStrictEqual(backend.iconUpdates, [
				{ id: 13, userInitiated: true, icon: { id: 'book' }, color: 'ansiBlue' },
				{ id: 14, userInitiated: false, icon: { id: 'terminal' }, color: 'ansiRed' },
			]);
		}));
	});
});

async function setConfirmOnKill(configurationService: TestConfigurationService, value: 'never' | 'always' | 'panel' | 'editor') {
	await configurationService.setUserConfiguration(TERMINAL_CONFIG_SECTION, { confirmOnKill: value });
	configurationService.onDidChangeConfigurationEmitter.fire({
		affectsConfiguration: () => true,
		affectedKeys: ['terminal.integrated.confirmOnKill']
	} as unknown as IConfigurationChangeEvent);
}

class TestPersistentTerminalBackend implements Partial<ITerminalBackend> {
	titleUpdateCount = 0;
	iconUpdateCount = 0;
	lastTitle: string | undefined;
	lastIconUserInitiated: boolean | undefined;
	iconUpdates: { id: number; userInitiated: boolean; icon: TerminalIcon; color?: string }[] = [];

	async updateTitle(_id: number, title: string, _titleSource: TitleEventSource): Promise<void> {
		this.titleUpdateCount++;
		this.lastTitle = title;
	}

	async updateIcon(id: number, userInitiated: boolean, icon: TerminalIcon, color?: string): Promise<void> {
		this.iconUpdateCount++;
		this.lastIconUserInitiated = userInitiated;
		this.iconUpdates.push({ id, userInitiated, icon, color });
	}
}

function createTerminalInstance(options?: { customPtyImplementation?: boolean; persistentProcessId?: number; icon?: TerminalIcon; color?: string }): ITerminalInstance {
	return {
		persistentProcessId: options?.persistentProcessId ?? 13,
		title: 'terminal title',
		titleSource: TitleEventSource.Process,
		staticTitle: undefined,
		icon: options?.icon ?? { id: 'remote' },
		color: options?.color,
		isDisposed: false,
		shellLaunchConfig: options?.customPtyImplementation
			? { customPtyImplementation: () => { throw new Error('should not be called'); } }
			: {},
	} satisfies Partial<ITerminalInstance> as unknown as ITerminalInstance;
}

function updateTitle(terminalService: TerminalService, instance: ITerminalInstance): void {
	const fn = Reflect.get(terminalService, '_updateTitle') as (instance: ITerminalInstance) => void;
	fn.call(terminalService, instance);
}

function updateIcon(terminalService: TerminalService, instance: ITerminalInstance, userInitiated: boolean): void {
	const fn = Reflect.get(terminalService, '_updateIcon') as (instance: ITerminalInstance, userInitiated: boolean) => void;
	fn.call(terminalService, instance, userInitiated);
}
