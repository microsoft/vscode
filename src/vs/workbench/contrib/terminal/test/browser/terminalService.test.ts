/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, fail, rejects, strictEqual } from 'assert';
import sinon from 'sinon';
import { timeout } from '../../../../../base/common/async.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AGENT_HOST_SCHEME, toAgentHostUri } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestDialogService } from '../../../../../platform/dialogs/test/common/testDialogService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TerminalLocation, TitleEventSource, type ICreateContributedTerminalProfileOptions, type IExtensionTerminalProfile, type IShellLaunchConfig, type ITerminalBackend, type ITerminalProfile, type TerminalIcon } from '../../../../../platform/terminal/common/terminal.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { ITerminalEditorService, ITerminalGroupService, ITerminalInstance, ITerminalInstanceService, ITerminalService } from '../../browser/terminal.js';
import { TerminalInstanceService } from '../../browser/terminalInstanceService.js';
import { TerminalProfileQuickpick } from '../../browser/terminalProfileQuickpick.js';
import { TerminalService } from '../../browser/terminalService.js';
import { ITerminalProfileService, TERMINAL_CONFIG_SECTION } from '../../common/terminal.js';
import { IRemoteAgentService } from '../../../../services/remote/common/remoteAgentService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ConfigurationTarget, type IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKey } from '../../../../../platform/contextkey/common/contextkey.js';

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
		instantiationService.stub(ICommandService, { executeCommand: async () => undefined });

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

	suite('contributed profiles', () => {
		const profile: IExtensionTerminalProfile = { extensionIdentifier: 'agent-host', id: 'environment', title: 'Environment', icon: 'remote' };
		const hostCwd = URI.from({ scheme: AGENT_HOST_SCHEME, authority: profile.id, path: '/workspace' });
		const localCwd = URI.file('/Users/me/repo');
		const zsh: ITerminalProfile = { profileName: 'zsh', path: '/bin/zsh', isDefault: true };
		const unc = URI.from({ scheme: Schemas.file, authority: 'server', path: '/share/repo' });
		const drive = URI.file('/C:/Users/me');
		const onHost = (cwd: URI) => toAgentHostUri(cwd, hostCwd.authority);
		let focused: number[];

		function terminal(instanceId: number, cwd?: string | URI, target = TerminalLocation.Panel): ITerminalInstance {
			return upcastPartial<ITerminalInstance>({
				instanceId, target, shellLaunchConfig: { cwd }, onIconChanged: Event.None,
				getSpeculativeCwd: async () => '/workspace/src',
				focusWhenReady: async () => { focused.push(instanceId); },
			});
		}

		function split(parent: ITerminalInstance, cwd?: string | URI) {
			return { location: { parentTerminal: Promise.resolve(parent) }, cwd };
		}

		async function configure(settings: { splitCwd?: string; defaultLocation?: string }) {
			const keys = Object.keys(settings).map(key => `${TERMINAL_CONFIG_SECTION}.${key}`);
			await configurationService.setUserConfiguration(TERMINAL_CONFIG_SECTION, settings);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER, affectedKeys: new Set(keys),
				change: { keys, overrides: [] }, affectsConfiguration: () => true,
			});
		}

		function fixture() {
			focused = [];
			const panel: ITerminalInstance[] = [];
			const editors: ITerminalInstance[] = [];
			const launches: IShellLaunchConfig[] = [];
			const active = sinon.spy();
			const errors = sinon.spy();
			const provide = sinon.stub<[ICreateContributedTerminalProfileOptions], Promise<number | void>>().callsFake(async options => {
				const instance = terminal(panel.length + editors.length + 1, options.cwd, options.location === TerminalLocation.Editor ? TerminalLocation.Editor : TerminalLocation.Panel);
				(instance.target === TerminalLocation.Editor ? editors : panel).push(instance);
				return instance.instanceId;
			});
			const launch = (config: IShellLaunchConfig) => {
				launches.push(config);
				return upcastPartial<ITerminalInstance>({ shellLaunchConfig: config });
			};
			terminalService.registerProcessSupport(true);
			Object.assign(instantiationService.get(ITerminalGroupService), {
				instances: panel, setActiveInstance: active,
				createGroup: (config: IShellLaunchConfig) => ({ terminalInstances: [launch(config)] }),
				getGroupForInstance: () => ({ split: launch }),
			});
			Object.assign(instantiationService.get(ITerminalEditorService), { instances: editors });
			instantiationService.stub(INotificationService, 'error', errors);
			instantiationService.stub(ITerminalInstanceService, 'convertProfileToShellLaunchConfig', TerminalInstanceService.prototype.convertProfileToShellLaunchConfig);
			instantiationService.stub(ITerminalProfileService, 'getDefaultProfile', () => zsh);
			instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async (config: IShellLaunchConfig, global: boolean) =>
				global || (URI.isUri(config.cwd) && config.cwd.scheme === AGENT_HOST_SCHEME) ? profile : undefined);
			instantiationService.stub(ITerminalProfileService, 'getContributedProfileProvider', (extension: string, id: string) =>
				extension === profile.extensionIdentifier && id === profile.id ? { createContributedTerminalProfile: provide } : undefined);
			return { panel, editors, provide, launches, active, errors };
		}

		teardown(() => sinon.restore());

		for (const [name, parent, cwd, expected] of [
			['host path', hostCwd, '/workspace/src', onHost(URI.file('/workspace/src'))],
			['host URI string', hostCwd, hostCwd.toString(), hostCwd],
			['POSIX backslash', hostCwd, '/workspace/file\\name', onHost(URI.from({ scheme: Schemas.file, path: '/workspace/file\\name' }))],
			['Windows path', onHost(drive), 'C:\\Users\\me\\repo\\src', onHost(URI.file('/C:/Users/me/repo/src'))],
			['local UNC', drive, '\\\\server\\share\\repo', unc],
			['host UNC', onHost(drive), '\\\\server\\share\\repo', onHost(unc)],
			['remote UNC', drive.with({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+devbox' }), '\\\\server\\share\\repo', URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+devbox', path: '//server/share/repo' })],
			['host UNC to drive', onHost(unc), 'C:\\Users\\me', onHost(drive)],
			['local UNC to drive', unc, 'C:\\Users\\me', drive],
		] as const) {
			test(`resolves split cwd: ${name}`, async () => {
				fixture();
				const instance = await terminalService.createTerminal(split(terminal(99, parent), cwd));
				const actual = instance.shellLaunchConfig.cwd;
				strictEqual(URI.isUri(actual) && actual.toString(), expected.toString());
			});
		}

		test('keeps UNC metadata when the inherited cwd is empty', async () => {
			fixture();
			await configure({ splitCwd: 'inherited' });
			const parent = terminal(99, onHost(unc));
			parent.getSpeculativeCwd = async () => '';
			const instance = await terminalService.createTerminal(split(parent));
			deepStrictEqual(instance.shellLaunchConfig.cwd, parent.shellLaunchConfig.cwd);
		});

		test('routes new and inherited split terminals by their folder in a mixed workspace', async () => {
			const { provide } = fixture();
			await configure({ splitCwd: 'inherited' });
			const parent = await terminalService.createTerminal({ cwd: hostCwd });
			await terminalService.createTerminal(split(parent));
			await terminalService.createTerminal({ config: { args: ['--login'] }, cwd: hostCwd });
			deepStrictEqual(provide.args.map(([options]) => options.cwd), [hostCwd, onHost(URI.file('/workspace/src')), hostCwd]);
		});

		for (const dismissed of [false, true]) {
			test(`uses the ${dismissed ? 'parent when dismissed' : 'selected local folder'} for a workspace-root split`, async () => {
				const { launches, provide } = fixture();
				await configure({ splitCwd: 'workspaceRoot' });
				const workspace = testWorkspace(localCwd, hostCwd);
				instantiationService.stub(IWorkspaceContextService, 'getWorkspace', () => workspace);
				const picker = instantiationService.stub(ICommandService, 'executeCommand', async () => dismissed ? undefined : workspace.folders[0]);
				const instance = await terminalService.createTerminal(split(terminal(99, hostCwd)));
				deepStrictEqual({
					cwd: instance.shellLaunchConfig.cwd, picks: picker.callCount,
					local: launches.length, contributed: provide.callCount,
				}, { cwd: dismissed ? hostCwd : localCwd, picks: 1, local: dismissed ? 0 : 1, contributed: dismissed ? 1 : 0 });
			});
		}

		test('uses the global override even with a configured local default', async () => {
			const { panel } = fixture();
			strictEqual(await terminalService.createTerminal({ location: TerminalLocation.Panel }), panel[0]);
		});

		test('local folders, local splits and explicit configs stay local despite a global override', async () => {
			const { launches } = fixture();
			await configure({ splitCwd: 'inherited' });
			await terminalService.createTerminal({ cwd: localCwd });
			await terminalService.createTerminal(split(terminal(99, localCwd.path)));
			await terminalService.createTerminal({ config: { cwd: localCwd.path, args: ['--local'] } });
			deepStrictEqual(launches.map(c => [c.executable, c.cwd]), [
				[zsh.path, localCwd], [zsh.path, '/workspace/src'], [undefined, localCwd.path],
			]);
		});

		test('local folders stay local even without a configured local default', async () => {
			const { launches } = fixture();
			instantiationService.stub(ITerminalProfileService, 'getDefaultProfile', () => undefined);
			await terminalService.createTerminal({ cwd: localCwd });
			deepStrictEqual(launches, [{ cwd: localCwd }]);
		});

		test('honors an explicit cwd when splitting', async () => {
			const { launches } = fixture();
			await terminalService.createTerminal(split(terminal(99, '/other'), localCwd));
			deepStrictEqual(launches.map(c => c.cwd), [localCwd]);
		});

		test('does not label a remote pty with a file cwd as local in a remote window', async () => {
			const { launches } = fixture();
			instantiationService.stub(IRemoteAgentService, 'getConnection', {});
			await terminalService.createTerminal({ config: { cwd: localCwd, isRemotePty: true } });
			deepStrictEqual(launches, [{ cwd: localCwd, isRemotePty: true }]);
		});

		test('does not open a local shell for an unavailable Agent Host folder with or without profile checks', async () => {
			const { launches } = fixture();
			instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async () => undefined);
			await rejects(terminalService.createTerminal({ cwd: hostCwd }), /Agent Host/);
			await rejects(terminalService.createTerminal({ cwd: hostCwd, skipContributedProfileCheck: true }), /Agent Host/);
			deepStrictEqual(launches, []);
		});

		test('rejects an implicit launch config on an unavailable host but preserves explicit executables', async () => {
			const { launches } = fixture();
			instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async () => undefined);
			await rejects(terminalService.createTerminal({ config: { cwd: hostCwd } }), /Agent Host/);
			await terminalService.createTerminal({ config: { cwd: hostCwd, executable: zsh.path } });
			deepStrictEqual(launches, [{ cwd: hostCwd, executable: zsh.path }]);
		});

		test('never focuses or returns an existing terminal when a provider creates none', async () => {
			const { panel, provide, active, errors, launches } = fixture();
			const existing = terminal(1);
			panel.push(existing);
			provide.resolves(undefined);
			await rejects(terminalService.createTerminal(), CancellationError);
			deepStrictEqual({ active: active.called, errors: errors.callCount, launches }, { active: false, errors: 1, launches: [] });
			deepStrictEqual(focused, []);
		});

		test('provider cancellation propagates without showing an error or opening a fallback', async () => {
			const { provide, errors, launches } = fixture();
			provide.rejects(new CancellationError());
			await rejects(terminalService.createTerminal(), CancellationError);
			deepStrictEqual({ errors: errors.callCount, launches }, { errors: 0, launches: [] });
		});

		test('tries the next fallback only when no process support or default profile exists', async () => {
			const { provide, panel, errors } = fixture();
			(Reflect.get(terminalService, '_processSupportContextKey') as IContextKey<boolean>).set(false);
			instantiationService.stub(ITerminalProfileService, 'getContributedDefaultProfile', async () => undefined);
			instantiationService.stub(ITerminalProfileService, 'getDefaultProfile', () => undefined);
			Object.assign(instantiationService.get(ITerminalProfileService), { contributedProfiles: [{ ...profile, id: 'unavailable' }, profile] });
			const instance = await terminalService.createTerminal();
			strictEqual(instance, panel[0]);
			deepStrictEqual([provide.callCount, errors.callCount], [1, 1]);
		});

		test('respects the configured editor location without an explicit location', async () => {
			const { provide, editors } = fixture();
			await configure({ defaultLocation: 'editor' });
			const instance = await terminalService.createTerminal();
			strictEqual(instance, editors[0]);
			strictEqual(provide.firstCall.args[0].location, TerminalLocation.Editor);
			deepStrictEqual(focused, [instance.instanceId]);
		});

		test('returns and focuses the contributed split, not a later terminal', async () => {
			const { panel, provide, active } = fixture();
			const parent = terminal(1, hostCwd);
			const later = terminal(2);
			const created = terminal(3);
			panel.push(parent);
			provide.callsFake(async () => {
				panel.push(created, later);
				return created.instanceId;
			});
			strictEqual(await terminalService.createTerminal(split(parent)), created);
			deepStrictEqual(provide.firstCall.args[0].location, { parentTerminal: parent.instanceId });
			strictEqual(active.firstCall.args[0], created);
			deepStrictEqual(focused, [created.instanceId]);
		});

		test('preserves the requested parent of an explicit editor split', async () => {
			const { provide } = fixture();
			const parent = terminal(99, localCwd, TerminalLocation.Editor);
			await terminalService.createTerminal({ ...split(parent), config: profile });
			deepStrictEqual(provide.firstCall.args[0].location, { parentTerminal: parent.instanceId });
		});

		test('forwards the cwd and active parent from the profile quick pick', async () => {
			const { provide } = fixture();
			const parent = terminal(99);
			Object.assign(instantiationService.get(ITerminalGroupService), { activeInstance: parent });
			sinon.stub(TerminalProfileQuickpick.prototype, 'showAndGetResult').resolves({
				config: { extensionIdentifier: profile.extensionIdentifier, id: profile.id, title: profile.title, options: { icon: 'remote' } },
				keyMods: { ctrlCmd: false, alt: true, shift: false },
			});
			await terminalService.showProfileQuickPick('createInstance', localCwd);
			deepStrictEqual(provide.firstCall.args[0], {
				icon: 'remote', color: undefined, location: { parentTerminal: parent.instanceId }, cwd: localCwd, titleTemplate: undefined,
			});
		});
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
