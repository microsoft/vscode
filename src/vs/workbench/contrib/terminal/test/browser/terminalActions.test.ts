/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual } from 'assert';
import sinon from 'sinon';
import { $ } from '../../../../../base/browser/dom.js';
import { StandardMouseEvent } from '../../../../../base/browser/mouseEvent.js';
import { MenuContentAction } from '../../../../../base/browser/ui/menu/menu.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Action, IAction, Separator } from '../../../../../base/common/actions.js';
import { timeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { ICommandService, CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { TerminalLocation, TerminalIcon } from '../../../../../platform/terminal/common/terminal.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { IConfigurationResolverService } from '../../../../services/configurationResolver/common/configurationResolver.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { ITerminalServicesCollection, WorkspaceFolderCwdPair, createNewTerminal, shrinkWorkspaceFolderCwdPairs, getTerminalAppearanceOptions, ITerminalAppearanceCustomization, registerTerminalAppearanceActions, TerminalAppearanceCustomization, TerminalAppearanceMenuModality } from '../../browser/terminalActions.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService, NullTelemetryServiceShape } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { AppearanceCustomization, mixedAppearanceValue } from '../../../../browser/appearanceCustomization/appearanceCustomization.js';
import { AppearanceCustomizationSettings } from '../../../../browser/appearanceCustomization/appearanceCustomizationModel.js';
import { getEditorTabContextMenuAdapter } from '../../../../browser/parts/editor/editorTabContextMenu.js';
import { ITerminalConfigurationService, ITerminalEditingService, ITerminalEditorService, ITerminalGroupService, ITerminalInstance, ITerminalInstanceService, ITerminalService } from '../../browser/terminal.js';
import { InstanceContext, withTerminalAppearanceActions } from '../../browser/terminalContextMenu.js';
import { TerminalEditorInput } from '../../browser/terminalEditorInput.js';
import { ITerminalProfileResolverService, ITerminalProfileService, TerminalCommandId } from '../../common/terminal.js';

function makeFakeFolder(name: string, uri: URI): IWorkspaceFolder {
	return {
		name,
		uri,
		index: 0,
		toResource: () => uri,
	};
}

function makePair(folder: IWorkspaceFolder, cwd?: URI | IWorkspaceFolder, isAbsolute?: boolean): WorkspaceFolderCwdPair {
	return {
		folder,
		cwd: !cwd ? folder.uri : (cwd instanceof URI ? cwd : cwd.uri),
		isAbsolute: !!isAbsolute,
		isOverridden: !!cwd && cwd.toString() !== folder.uri.toString(),
	};
}

suite('terminalActions', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	suite('appearance customization', () => {
		teardown(() => sinon.restore());

		function createTerminal(icon: TerminalIcon | undefined, color?: string, instanceId = 1): ITerminalInstance {
			return new class extends mock<ITerminalInstance>() {
				override readonly instanceId = instanceId;
				override readonly title = 'Build';
				override icon = icon;
				override color = color;
				override resource = URI.from({ scheme: 'vscode-terminal', path: '/test/1' });
				override async rename(name: string) { this.name = name; }
				override async changeIcon(value: TerminalIcon | null) { this.icon = value ?? undefined; return value; }
				override async changeColor(value: string | undefined) { this.color = value; return value; }
				name = 'Build';
			};
		}

		function options(instances: ITerminalInstance[]) {
			return getTerminalAppearanceOptions(instances, $('div'), 'terminal', 'command', error => { throw error; }, () => { });
		}

		test('the appearance items replace the Change Color... and Change Icon... items in place', () => {
			const item = (id: string) => store.add(new Action(id));
			const [color, icon, appearance] = [item('color'), item('icon'), item('appearance')];
			const ids = (actions: readonly IAction[]) => actions.map(action => action instanceof Separator ? '---' : action.id);
			deepStrictEqual({
				tab: ids(withTerminalAppearanceActions([item(TerminalCommandId.ChangeColorActiveTab), item(TerminalCommandId.ChangeIconActiveTab), item(TerminalCommandId.RenameActiveTab)], [color, icon])),
				editor: ids(withTerminalAppearanceActions([item('contributed'), new Separator(), item(TerminalCommandId.ChangeColor), item(TerminalCommandId.ChangeIcon), item(TerminalCommandId.Rename), item(TerminalCommandId.MoveToTerminalPanel)], [color, icon])),
				separated: ids(withTerminalAppearanceActions([item(TerminalCommandId.ChangeColorActiveTab), item(TerminalCommandId.ChangeIconActiveTab), new Separator(), item(TerminalCommandId.Kill)], [color, icon])),
				combinedTab: ids(withTerminalAppearanceActions([item(TerminalCommandId.ChangeColorActiveTab), item(TerminalCommandId.ChangeIconActiveTab), item(TerminalCommandId.RenameActiveTab)], [appearance])),
				combinedEditor: ids(withTerminalAppearanceActions([item('contributed'), new Separator(), item(TerminalCommandId.ChangeColor), item(TerminalCommandId.ChangeIcon), item(TerminalCommandId.Rename)], [appearance])),
			}, {
				tab: ['color', 'icon', TerminalCommandId.RenameActiveTab],
				editor: ['contributed', '---', 'color', 'icon', TerminalCommandId.Rename, TerminalCommandId.MoveToTerminalPanel],
				separated: ['color', 'icon', '---', TerminalCommandId.Kill],
				combinedTab: ['appearance', TerminalCommandId.RenameActiveTab],
				combinedEditor: ['contributed', '---', 'appearance', TerminalCommandId.Rename],
			});
		});

		test('an editor tab context menu shows the rows for its clicked terminal and keeps the commands without one', () => {
			const instantiationService = store.add(new TestInstantiationService());
			const calls: string[] = [];
			const customization: { enabled: boolean; createMenuActions: ITerminalAppearanceCustomization['createMenuActions'] } = {
				enabled: true,
				createMenuActions: (instances, focusTarget, entryPoint, anchor) => {
					calls.push(`${instances.map(instance => instance.instanceId).join()} ${entryPoint} ${focusTarget.className} ${JSON.stringify(anchor)}`);
					return [store.add(new Action('color')), store.add(new Action('icon'))].map(action => {
						const dispose = action.dispose.bind(action);
						return Object.assign(action, { dispose: () => { calls.push(`dispose ${action.id}`); dispose(); } }) as unknown as MenuContentAction;
					});
				}
			};
			instantiationService.stub(ITerminalAppearanceCustomization, customization);
			store.add(registerTerminalAppearanceActions());
			const adapter = instantiationService.createInstance(getEditorTabContextMenuAdapter(TerminalEditorInput.ID)!);
			const editorFor = (instance: ITerminalInstance | undefined) => Object.defineProperty(Object.create(TerminalEditorInput.prototype), 'terminalInstance', { value: instance }) as TerminalEditorInput;
			const actions = [store.add(new Action('contributed')), new Separator(), store.add(new Action(TerminalCommandId.ChangeColor)), store.add(new Action(TerminalCommandId.ChangeIcon)), store.add(new Action(TerminalCommandId.Rename))];
			const ids = (adapted: { actions: readonly IAction[] } | undefined) => adapted?.actions.map(action => action instanceof Separator ? '---' : action.id);
			// The clicked tab is not the active editor; its terminal is the target
			const pointer = adapter.adapt({ editor: editorFor(createTerminal(Codicon.tools, undefined, 2)), actions, tab: $('div.tab'), anchor: $('div.anchor'), fromKeyboard: false });
			const pointerIds = ids(pointer);
			pointer?.dispose();
			const keyboard = adapter.adapt({ editor: editorFor(createTerminal(Codicon.tools, undefined, 3)), actions, tab: $('div.tab'), anchor: new StandardMouseEvent(mainWindow, new MouseEvent('contextmenu', { clientX: 10, clientY: 20 })), fromKeyboard: true });
			keyboard?.dispose();
			const withoutInstance = adapter.adapt({ editor: editorFor(undefined), actions, tab: $('div.tab'), anchor: $('div.anchor'), fromKeyboard: false });
			customization.enabled = false;
			const withoutAppearanceItems = adapter.adapt({ editor: editorFor(createTerminal(Codicon.tools, undefined, 4)), actions, tab: $('div.tab'), anchor: $('div.anchor'), fromKeyboard: false });
			deepStrictEqual({ pointerIds, calls, withoutInstance, withoutAppearanceItems }, {
				pointerIds: ['contributed', '---', 'color', 'icon', TerminalCommandId.Rename],
				calls: ['2 pointerContext tab undefined', 'dispose color', 'dispose icon', '3 keyboardContext tab {"x":10,"y":20}', 'dispose color', 'dispose icon'],
				withoutInstance: undefined,
				withoutAppearanceItems: undefined,
			});
		});

		test('aliases open the requested row for the clicked or selected terminals', async () => {
			const instantiationService = store.add(new TestInstantiationService());
			const active = createTerminal(Codicon.terminal);
			const clicked = createTerminal(Codicon.tools, undefined, 2);
			const calls: { instances: readonly ITerminalInstance[]; control?: string }[] = [];
			instantiationService.stub(ITerminalService, {
				activeInstance: active,
				getInstanceFromResource: () => clicked,
				getInstanceFromId: id => id === 1 ? active : clicked,
			});
			instantiationService.stub(ITerminalConfigurationService, {});
			instantiationService.stub(ITerminalGroupService, {});
			instantiationService.stub(ITerminalInstanceService, {});
			instantiationService.stub(ITerminalEditorService, {});
			instantiationService.stub(ITerminalEditingService, {});
			instantiationService.stub(ITerminalProfileService, {});
			instantiationService.stub(ITerminalProfileResolverService, {});
			instantiationService.stub(ITerminalAppearanceCustomization, {
				enabled: true,
				show: (instances, control) => { calls.push({ instances, control }); }
			});
			store.add(registerTerminalAppearanceActions());
			// An inactive editor tab passes its resource; the clicked terminal is the target, not the active one
			for (const id of [TerminalCommandId.ChangeIcon, TerminalCommandId.ChangeColor]) {
				await instantiationService.invokeFunction(CommandsRegistry.getCommand(id)!.handler, clicked.resource);
			}
			const context = [new InstanceContext(active), new InstanceContext(clicked)];
			for (const id of [TerminalCommandId.ChangeIconActiveTab, TerminalCommandId.ChangeColorActiveTab]) {
				await instantiationService.invokeFunction(CommandsRegistry.getCommand(id)!.handler, context[0], context);
			}
			deepStrictEqual(calls, [
				{ instances: [clicked], control: 'icon' }, { instances: [clicked], control: 'color' },
				{ instances: [active, clicked], control: 'icon' }, { instances: [active, clicked], control: 'color' },
			]);
		});

		test('without the appearance items, the commands open the Change Icon... and Change Color... quick picks', async () => {
			const instantiationService = store.add(new TestInstantiationService());
			const calls: string[] = [];
			const record = (instance: ITerminalInstance) => Object.assign(instance, {
				changeIcon: async () => { calls.push(`${instance.instanceId} icon`); return undefined; },
				changeColor: async () => { calls.push(`${instance.instanceId} color`); return undefined; },
			});
			const active = record(createTerminal(Codicon.terminal));
			const clicked = record(createTerminal(Codicon.tools, undefined, 2));
			instantiationService.stub(ITerminalService, {
				activeInstance: active,
				getInstanceFromResource: resource => resource ? clicked : undefined,
			});
			instantiationService.stub(ITerminalConfigurationService, {});
			// The inline tab's menu acts on the active terminal
			instantiationService.stub(ITerminalGroupService, { lastAccessedMenu: 'inline-tab' });
			instantiationService.stub(ITerminalInstanceService, {});
			instantiationService.stub(ITerminalEditorService, {});
			instantiationService.stub(ITerminalEditingService, {});
			instantiationService.stub(ITerminalProfileService, {});
			instantiationService.stub(ITerminalProfileResolverService, {});
			instantiationService.stub(ITerminalAppearanceCustomization, {
				enabled: false,
				show: () => { calls.push('appearance'); }
			});
			store.add(registerTerminalAppearanceActions());
			for (const id of [TerminalCommandId.ChangeIcon, TerminalCommandId.ChangeColor]) {
				await instantiationService.invokeFunction(CommandsRegistry.getCommand(id)!.handler, clicked.resource);
			}
			for (const id of [TerminalCommandId.ChangeIconActiveTab, TerminalCommandId.ChangeColorActiveTab]) {
				await instantiationService.invokeFunction(CommandsRegistry.getCommand(id)!.handler);
			}
			deepStrictEqual(calls, ['2 icon', '2 color', '1 icon', '1 color']);
		});

		test('multi-selection exposes mixed values and no name field', () => {
			const result = options([createTerminal(Codicon.tools, 'terminal.ansiRed'), createTerminal(Codicon.debug, 'terminal.ansiBrightBlue')]);
			deepStrictEqual({
				name: result.name,
				appearance: result.appearance,
				count: result.targetCount,
				capabilities: result.capabilities,
			}, {
				name: undefined,
				appearance: { icon: mixedAppearanceValue, color: mixedAppearanceValue },
				count: 2,
				capabilities: { name: false, customColor: false, emoji: false },
			});
		});

		test('offers the shared bright presets and names the normal ANSI colors', () => {
			const result = options([createTerminal(Codicon.tools)]);
			deepStrictEqual({
				palette: result.palette.map(color => `${color.id} ${color.label}`),
				otherColors: result.otherColors?.map(color => `${color.id} ${color.label}`),
			}, {
				palette: [
					'terminal.ansiBrightRed Red', 'terminal.ansiBrightYellow Yellow', 'terminal.ansiBrightGreen Green', 'terminal.ansiBrightCyan Cyan',
					'terminal.ansiBrightBlue Blue', 'terminal.ansiBrightMagenta Magenta', 'terminal.ansiBrightBlack Gray', 'terminal.ansiBrightWhite White',
				],
				otherColors: [
					'terminal.ansiBlack Black', 'terminal.ansiRed Dark Red', 'terminal.ansiGreen Dark Green', 'terminal.ansiYellow Dark Yellow',
					'terminal.ansiBlue Dark Blue', 'terminal.ansiMagenta Dark Magenta', 'terminal.ansiCyan Dark Cyan', 'terminal.ansiWhite Light Gray',
				],
			});
		});

		test('a color edit preserves distinct icons across the selection', async () => {
			const profileIcon = URI.file('/profile.svg');
			const terminals = [createTerminal(Codicon.tools), createTerminal(profileIcon)];
			const result = options(terminals);
			result.apply({ color: 'terminal.ansiBrightYellow' });
			await timeout(0);
			deepStrictEqual(terminals.map(terminal => ({ icon: terminal.icon, color: terminal.color })), [
				{ icon: Codicon.tools, color: 'terminal.ansiBrightYellow' },
				{ icon: profileIcon, color: 'terminal.ansiBrightYellow' },
			]);
		});

		test('resetting one property keeps the other and the name for every selected terminal', async () => {
			const profileIcon = URI.file('/profile.svg');
			const terminals = [createTerminal(Codicon.tools, 'terminal.ansiRed'), createTerminal(profileIcon, 'terminal.ansiBlue')];
			const result = options(terminals);
			const state = () => terminals.map(terminal => ({ icon: terminal.icon, color: terminal.color, title: terminal.title }));
			result.resetProperty('color');
			await timeout(0);
			const afterColorReset = state();
			result.apply({ icon: 'terminal-bash', color: 'terminal.ansiGreen' });
			await timeout(0);
			result.resetProperty('icon');
			await timeout(0);
			deepStrictEqual({ afterColorReset, afterIconReset: state() }, {
				afterColorReset: [
					{ icon: Codicon.tools, color: undefined, title: 'Build' },
					{ icon: profileIcon, color: undefined, title: 'Build' },
				],
				afterIconReset: [
					{ icon: undefined, color: 'terminal.ansiGreen', title: 'Build' },
					{ icon: undefined, color: 'terminal.ansiGreen', title: 'Build' },
				],
			});
		});
		test('equal URI icons are not mixed', () => {
			const uri = URI.file('/profile.svg');
			deepStrictEqual(options([createTerminal(uri), createTerminal(URI.file('/profile.svg'))]).appearance.icon, uri.toString());
		});

		test('editor menu activation preserves keyboard and pointer telemetry while commands stay commands', () => {
			const instantiationService = store.add(new TestInstantiationService());
			const shown = store.add(new Emitter<void>());
			const hidden = store.add(new Emitter<void>());
			const events: { name: string | undefined; data: object | undefined }[] = [];
			const configurationService = new TestConfigurationService({ [AppearanceCustomizationSettings.ENABLED]: true });
			instantiationService.stub(IConfigurationService, configurationService);
			instantiationService.stub(INotificationService, {});
			instantiationService.stub(IContextMenuService, { onDidShowContextMenu: shown.event, onDidHideContextMenu: hidden.event });
			instantiationService.stub(ITelemetryService, new class extends NullTelemetryServiceShape {
				override publicLog2(name?: string, data?: object): void { events.push({ name, data }); }
			});
			store.add(instantiationService.createInstance(TerminalAppearanceMenuModality));
			sinon.stub(AppearanceCustomization.prototype, 'show').callsFake(options => {
				options.onClose({
					hadChanges: false, changedParts: [], iconKind: 'default', colorKind: 'default', durationMs: 100,
					interactionCount: 2, pointerInteractionCount: 0, keyboardInteractionCount: 0, usedIconFilter: false, usedCustomColor: false, layout: 'combined',
				});
				return store.add(toDisposable(() => { }));
			});
			const customization = store.add(instantiationService.createInstance(TerminalAppearanceCustomization));
			const terminal = new class extends mock<ITerminalInstance>() {
				override readonly target = TerminalLocation.Editor;
				override readonly domElement = $('div');
				override readonly resource = URI.from({ scheme: Schemas.vscodeTerminal, path: '/test/1' });
				override readonly title = 'Build';
				override readonly icon = Codicon.terminal;
			};
			for (const pointer of [false, true]) {
				shown.fire();
				mainWindow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
				if (pointer) {
					mainWindow.dispatchEvent(new PointerEvent('pointerdown'));
				}
				hidden.fire();
				customization.show([terminal], undefined, true);
			}
			mainWindow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
			customization.show([terminal], undefined, true);
			shown.fire();
			mainWindow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
			customization.show([terminal]);
			hidden.fire();
			// Without the setting, menus are not observed
			configurationService.setUserConfiguration(AppearanceCustomizationSettings.ENABLED, false);
			shown.fire();
			mainWindow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
			hidden.fire();
			customization.show([terminal], undefined, true);
			deepStrictEqual(events, ['keyboardContext', 'pointerContext', 'pointerContext', 'command', 'pointerContext'].map(entryPoint => ({
				name: 'appearanceCustomizationDismissed',
				data: { surface: 'terminalEditor', entryPoint, layout: 'combined', durationMs: 100, hadChanges: false },
			})));
		});

		test('commands return focus to where they were invoked while menus return it to the terminal tab', () => {
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(IConfigurationService, new TestConfigurationService({ [AppearanceCustomizationSettings.ENABLED]: true }));
			instantiationService.stub(INotificationService, {});
			instantiationService.stub(ITelemetryService, NullTelemetryService);
			const focusTargets: string[] = [];
			sinon.stub(AppearanceCustomization.prototype, 'show').callsFake(options => {
				focusTargets.push(options.focusTarget?.className ?? 'none');
				return store.add(toDisposable(() => { }));
			});
			const container = mainWindow.document.body.appendChild($('div'));
			store.add(toDisposable(() => container.remove()));
			container.appendChild($('.tab', { 'data-resource-name': '1' }, $('.terminal-tab')));
			const input = container.appendChild($<HTMLInputElement>('input.terminal-input'));
			const customization = store.add(instantiationService.createInstance(TerminalAppearanceCustomization));
			const terminal = new class extends mock<ITerminalInstance>() {
				override readonly target = TerminalLocation.Editor;
				override readonly domElement = $('div');
				override readonly resource = URI.from({ scheme: Schemas.vscodeTerminal, path: '/test/1' });
				override readonly title = 'Build';
				override readonly icon = Codicon.terminal;
			};
			input.focus();
			customization.show([terminal]);
			customization.show([terminal], undefined, true);
			input.blur();
			customization.show([terminal]);
			deepStrictEqual(focusTargets, ['terminal-input', 'tab', 'tab']);
		});

		test('context menu rows report only menus in which the rows were used', () => {
			const instantiationService = store.add(new TestInstantiationService());
			const events: { name: string | undefined; data: object | undefined }[] = [];
			instantiationService.stub(IConfigurationService, new TestConfigurationService());
			instantiationService.stub(INotificationService, {});
			instantiationService.stub(ITelemetryService, new class extends NullTelemetryServiceShape {
				override publicLog2(name?: string, data?: object): void { events.push({ name, data }); }
			});
			const summary = { hadChanges: false, changedParts: [], iconKind: 'default', colorKind: 'default', durationMs: 100, interactionCount: 1, pointerInteractionCount: 0, keyboardInteractionCount: 0, usedIconFilter: false, usedCustomColor: false, layout: 'combined' } as const;
			const closes = [summary, { ...summary, interactionCount: 2, pointerInteractionCount: 1 }];
			sinon.stub(AppearanceCustomization.prototype, 'createMenuActions').callsFake(getOptions => {
				getOptions().onClose(closes.shift()!);
				return [];
			});
			const customization = store.add(instantiationService.createInstance(TerminalAppearanceCustomization));
			const terminal = createTerminal(Codicon.terminal);
			(terminal as { target?: TerminalLocation }).target = TerminalLocation.Panel;
			customization.createMenuActions([terminal], $('div'), 'pointerContext');
			customization.createMenuActions([terminal], $('div'), 'keyboardContext');
			deepStrictEqual(events, [{
				name: 'appearanceCustomizationDismissed',
				data: { surface: 'terminalPanel', entryPoint: 'keyboardContext', layout: 'combined', durationMs: 100, hadChanges: false },
			}]);
		});
	});

	const root: URI = URI.file('/some-root');
	const a = makeFakeFolder('a', URI.joinPath(root, 'a'));
	const b = makeFakeFolder('b', URI.joinPath(root, 'b'));
	const c = makeFakeFolder('c', URI.joinPath(root, 'c'));
	const d = makeFakeFolder('d', URI.joinPath(root, 'd'));

	suite('shrinkWorkspaceFolderCwdPairs', () => {
		test('should return empty when given array is empty', () => {
			deepStrictEqual(shrinkWorkspaceFolderCwdPairs([]), []);
		});

		test('should return the only single pair when given argument is a single element array', () => {
			const pairs = [makePair(a)];
			deepStrictEqual(shrinkWorkspaceFolderCwdPairs(pairs), pairs);
		});

		test('should return all pairs when no repeated cwds', () => {
			const pairs = [makePair(a), makePair(b), makePair(c)];
			deepStrictEqual(shrinkWorkspaceFolderCwdPairs(pairs), pairs);
		});

		suite('should select the pair that has the same URI when repeated cwds exist', () => {
			test('all repeated', () => {
				const pairA = makePair(a);
				const pairB = makePair(b, a); // CWD points to A
				const pairC = makePair(c, a); // CWD points to A
				deepStrictEqual(shrinkWorkspaceFolderCwdPairs([pairA, pairB, pairC]), [pairA]);
			});

			test('two repeated + one different', () => {
				const pairA = makePair(a);
				const pairB = makePair(b, a); // CWD points to A
				const pairC = makePair(c);
				deepStrictEqual(shrinkWorkspaceFolderCwdPairs([pairA, pairB, pairC]), [pairA, pairC]);
			});

			test('two repeated + two repeated', () => {
				const pairA = makePair(a);
				const pairB = makePair(b, a); // CWD points to A
				const pairC = makePair(c);
				const pairD = makePair(d, c);
				deepStrictEqual(shrinkWorkspaceFolderCwdPairs([pairA, pairB, pairC, pairD]), [pairA, pairC]);
			});

			test('two repeated + two repeated (reverse order)', () => {
				const pairB = makePair(b, a); // CWD points to A
				const pairA = makePair(a);
				const pairD = makePair(d, c);
				const pairC = makePair(c);
				deepStrictEqual(shrinkWorkspaceFolderCwdPairs([pairA, pairB, pairC, pairD]), [pairA, pairC]);
			});
		});
	});

	suite('createNewTerminal', () => {
		test('should not fail with expired ServicesAccessor in multi-folder workspaces', async () => {
			let pickCalled = false;
			const createdOptions: unknown[] = [];

			const services = new ServiceCollection();
			const instantiationService = new InstantiationService(services, true);
			services.set(IInstantiationService, instantiationService);
			services.set(IWorkspaceContextService, {
				getWorkspace: () => ({ folders: [a, b] }),
			} as unknown as IWorkspaceContextService);
			services.set(ICommandService, {} as ICommandService);
			services.set(IEditorGroupsService, {} as IEditorGroupsService);
			services.set(IConfigurationService, new TestConfigurationService());
			services.set(IConfigurationResolverService, {} as IConfigurationResolverService);
			services.set(ILabelService, {
				getUriLabel: (uri: URI) => uri.fsPath,
			} as unknown as ILabelService);
			services.set(IModelService, {} as IModelService);
			services.set(ILanguageService, {} as ILanguageService);
			services.set(IQuickInputService, {
				pick: async (picks: Array<{ pair: WorkspaceFolderCwdPair }>) => {
					pickCalled = true;
					return picks[1];
				},
			} as unknown as IQuickInputService);

			const terminalServices = {
				service: {
					isProcessSupportRegistered: true,
					resolveLocation: async () => TerminalLocation.Panel,
					getPanelDefaultCwd: () => undefined,
					createTerminal: async (opts: unknown) => {
						createdOptions.push(opts);
						return { focus: async () => { } };
					},
					setActiveInstance: () => { },
					focusInstance: () => { },
				},
				configService: {
					defaultLocation: TerminalLocation.Panel,
				},
				groupService: {
					showPanel: async () => { },
				},
			} as unknown as ITerminalServicesCollection;

			await instantiationService.invokeFunction(accessor => createNewTerminal(terminalServices, accessor));

			deepStrictEqual(pickCalled, true);
			deepStrictEqual(createdOptions, [{ cwd: b.uri }]);
		});
	});
});
