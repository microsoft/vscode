/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { constObservable, derived, IObservable, observableValue } from '../../../../../../base/common/observable.js';
import { isWindows } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { INotificationHandle, INotificationService, Severity } from '../../../../../../platform/notification/common/notification.js';
import { IProgress, IProgressService, IProgressStep, ProgressLocation } from '../../../../../../platform/progress/common/progress.js';
import { IInputBox, IQuickInputHideEvent, IQuickInputService, QuickInputHideReason } from '../../../../../../platform/quickinput/common/quickInput.js';
import { IExtensionsWorkbenchService } from '../../../../extensions/common/extensions.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { AddPluginMarketplaceAction, InstallFromSourceAction, ManagePluginMarketplacesAction, ManagePluginsAction } from '../../../browser/actions/chatPluginActions.js';
import { AICustomizationManagementCommands, AICustomizationManagementSection } from '../../../common/aiCustomizationWorkspaceService.js';
import { ICustomizationHarnessOperations } from '../../../common/customizationHarness/customizationHarness.js';
import { ICustomizationInventory } from '../../../common/customizationHarness/customizationHarnessTypes.js';
import { ICustomizationMarketplace, ICustomizationMarketplaceOperations } from '../../../common/customizationHarness/customizationMarketplaceOperations.js';
import { CustomizationPluginInstallSource, ICustomizationPlugin, ICustomizationPluginOperations } from '../../../common/customizationHarness/customizationPluginOperations.js';
import { ICustomizationHarnessService, IHarnessDescriptor } from '../../../common/customizationHarnessService.js';

function toHarnessOperations(sessionResource: URI, groups: Partial<Pick<ICustomizationHarnessOperations, 'marketplaces' | 'plugins'>>): ICustomizationHarnessOperations {
	return { sessionResource, marketplaces: constObservable(undefined), plugins: constObservable(undefined), mcpServers: constObservable(undefined), catalog: constObservable(undefined), ...groups };
}

suite('InstallFromSourceAction', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** Plugin operations that list `plugins`, recording the sources they install. */
	class TestPluginOperations extends mock<ICustomizationPluginOperations>() {
		readonly installs: CustomizationPluginInstallSource[] = [];
		override readonly plugins = observableValue<ICustomizationInventory<ICustomizationPlugin>>('plugins', { resolved: true, items: [] });

		constructor(private readonly installPlugin: (source: CustomizationPluginInstallSource) => Promise<string | undefined> = async () => undefined, private readonly validate?: (source: string) => string | undefined) {
			super();
		}
		override async install(source: CustomizationPluginInstallSource) {
			this.installs.push(source);
			return this.installPlugin(source);
		}
		override validateSource(source: string) {
			return this.validate?.(source);
		}
	}

	function createInstalledPlugin(id: string, contentUri: URI): ICustomizationPlugin {
		return { id, label: id, scope: 'user', contentUri, enablement: { effective: true, global: true }, removable: true };
	}

	function createFixture(operations: TestPluginOperations | undefined, options: { skipReveal?: boolean; revealError?: Error } = {}) {
		const instantiationService = workbenchInstantiationService({}, store);
		const acceptEmitter = store.add(new Emitter<void>());
		const hideEmitter = store.add(new Emitter<IQuickInputHideEvent>());
		const showEmitter = store.add(new Emitter<void>());
		const inputBox = new class extends mock<IInputBox>() {
			override value = '';
			override title: string | undefined;
			override validationMessage: string | undefined;
			override busy = false;
			override enabled = true;
			override severity = Severity.Ignore;
			override readonly onDidAccept = acceptEmitter.event;
			override readonly onDidHide = hideEmitter.event;
			override readonly onDidChangeValue = Event.None;
			override readonly onDidTriggerButton = Event.None;
			override show() { showEmitter.fire(); }
			override hide() { hideEmitter.fire({ reason: QuickInputHideReason.Other }); }
			override dispose() { }
		}();
		const session = URI.parse('agent-host-copilotcli:/session');
		const activeSessionResource = observableValue('activeSession', session);
		const harnesses = new Map<string, { readonly descriptor: IHarnessDescriptor; readonly plugins: TestPluginOperations | undefined }>([
			[session.scheme, { descriptor: { id: 'test', label: 'Test', icon: { id: 'vm' } }, plugins: operations }],
		]);
		const notifications: Parameters<INotificationService['error']>[0][] = [];
		const progress: { options: Parameters<IProgressService['withProgress']>[0]; active: boolean }[] = [];
		const commands: { id: string; args: unknown[] }[] = [];
		let inputs = 0;
		instantiationService.stub(IProgressService, new class extends mock<IProgressService>() {
			override async withProgress<R>(options: Parameters<IProgressService['withProgress']>[0], task: (progress: IProgress<IProgressStep>) => Promise<R>): Promise<R> {
				const entry = { options, active: true };
				progress.push(entry);
				try {
					return await task({ report() { } });
				} finally {
					entry.active = false;
				}
			}
		}());
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<T>(id: string, ...args: unknown[]): Promise<T | undefined> {
				commands.push({ id, args });
				if (options.revealError) {
					throw options.revealError;
				}
				return undefined;
			}
		}());
		instantiationService.stub(IQuickInputService, new class extends mock<IQuickInputService>() {
			override createInputBox() {
				inputs++;
				return inputBox;
			}
		}());
		instantiationService.stub(ICustomizationHarnessService, new class extends mock<ICustomizationHarnessService>() {
			override readonly activeSessionResource = activeSessionResource;
			override readonly activeOperations = derived(reader => {
				const sessionResource = activeSessionResource.read(reader);
				const harness = harnesses.get(sessionResource.scheme);
				return harness && toHarnessOperations(sessionResource, { plugins: constObservable(harness.plugins) });
			});
			override getDescriptorForSession(sessionResource: URI) {
				return harnesses.get(sessionResource.scheme)?.descriptor;
			}
		}());
		instantiationService.stub(INotificationService, new class extends mock<INotificationService>() {
			override error(error: Parameters<INotificationService['error']>[0]): void {
				notifications.push(error);
			}
		}());
		const result = instantiationService.invokeFunction(accessor => new InstallFromSourceAction().run(accessor, { skipReveal: options.skipReveal ?? true }));
		return { inputBox, acceptEmitter, showEmitter, result, notifications, progress, commands, session, activeSessionResource, harnesses, inputs: () => inputs };
	}

	test('shows progress throughout an installation before revealing the plugin the harness lists for the returned ID', async () => {
		const installation = new DeferredPromise<string | undefined>();
		const operations = new TestPluginOperations(() => installation.p);
		const fixture = createFixture(operations, { skipReveal: false });
		fixture.inputBox.value = 'owner/repo';
		fixture.acceptEmitter.fire();

		const during = { progress: fixture.progress.map(entry => ({ ...entry })), commands: [...fixture.commands] };

		const contentUri = URI.file('/plugins/example');
		operations.plugins.set({ resolved: true, items: [createInstalledPlugin('plugin-id', contentUri)] }, undefined);
		await installation.complete('plugin-id');
		assert.deepStrictEqual({ during, installed: await fixture.result, active: fixture.progress.map(entry => entry.active), commands: fixture.commands, installs: operations.installs }, {
			during: {
				progress: [{
					options: { location: ProgressLocation.Notification, title: 'Installing plugin from source...', cancellable: false },
					active: true,
				}],
				commands: [],
			},
			installed: true,
			active: [false],
			commands: [{
				id: AICustomizationManagementCommands.OpenEditor,
				args: [{ section: AICustomizationManagementSection.Plugins, sessionResource: fixture.session, revealUri: contentUri }],
			}],
			installs: [{ kind: 'source', source: 'owner/repo' }],
		});
	});

	test('waits for the harness to list the installed plugin and reveals it in the installing session', async () => {
		const contentUri = URI.file('/plugins/example');
		const operations = new TestPluginOperations(async () => 'plugin-id');
		const fixture = createFixture(operations, { skipReveal: false });
		fixture.inputBox.value = 'owner/repo';
		fixture.acceptEmitter.fire();
		fixture.activeSessionResource.set(URI.parse('other:/session'), undefined);
		await timeout(0);
		const beforeListed = [...fixture.commands];
		operations.plugins.set({ resolved: true, items: [createInstalledPlugin('plugin-id', contentUri)] }, undefined);

		assert.deepStrictEqual({ beforeListed, installed: await fixture.result, commands: fixture.commands }, {
			beforeListed: [],
			installed: true,
			commands: [{
				id: AICustomizationManagementCommands.OpenEditor,
				args: [{ section: AICustomizationManagementSection.Plugins, sessionResource: fixture.session, revealUri: contentUri }],
			}],
		});
	});

	test('opens the Plugins section without revealing a plugin when the harness doesn\'t report the installed plugin\'s ID', async () => {
		const fixture = createFixture(new TestPluginOperations(), { skipReveal: false });
		fixture.inputBox.value = 'owner/repo';
		fixture.acceptEmitter.fire();

		assert.deepStrictEqual({ installed: await fixture.result, commands: fixture.commands }, {
			installed: true,
			commands: [{
				id: AICustomizationManagementCommands.OpenEditor,
				args: [{ section: AICustomizationManagementSection.Plugins, sessionResource: fixture.session, revealUri: undefined }],
			}],
		});
	});

	test('does not navigate when skipReveal is true', async () => {
		const fixture = createFixture(new TestPluginOperations(async () => 'plugin-id'), { skipReveal: true });
		fixture.inputBox.value = 'owner/repo';
		fixture.acceptEmitter.fire();

		assert.deepStrictEqual({ installed: await fixture.result, commands: fixture.commands }, { installed: true, commands: [] });
	});

	test('reports reveal errors without reopening the input or failing a successful installation', async () => {
		const revealError = new Error('Cannot open Chat Customizations');
		const fixture = createFixture(new TestPluginOperations(), { skipReveal: false, revealError });
		store.add(fixture.showEmitter.event(() => assert.fail('A navigation error must not restart installation')));
		fixture.inputBox.value = 'owner/repo';
		fixture.acceptEmitter.fire();

		assert.deepStrictEqual({ installed: await fixture.result, notifications: fixture.notifications }, { installed: true, notifications: [revealError] });
	});

	test('closes installation progress on failure and allows retrying', async () => {
		const installation = new DeferredPromise<string | undefined>();
		let attempts = 0;
		const fixture = createFixture(new TestPluginOperations(async () => {
			if (++attempts === 1) {
				await installation.p;
			}
			return undefined;
		}));
		const shown = Event.toPromise(fixture.showEmitter.event);
		fixture.inputBox.value = 'owner/repo';
		fixture.acceptEmitter.fire();
		await installation.error(new Error('Cannot install plugin'));
		await shown;
		const failureState = {
			active: fixture.progress.map(entry => entry.active),
			notifications: [...fixture.notifications],
			enabled: fixture.inputBox.enabled,
			busy: fixture.inputBox.busy,
		};
		fixture.acceptEmitter.fire();

		assert.deepStrictEqual({ failureState, installed: await fixture.result, attempts, active: fixture.progress.map(entry => entry.active) }, {
			failureState: {
				active: [false],
				notifications: ['Failed to install plugin: Cannot install plugin'],
				enabled: true,
				busy: false,
			},
			installed: true,
			attempts: 2,
			active: [false, false],
		});
	});

	test('installs through the harness of the session selected at submission and updates the title when the session changes', async () => {
		const original = new TestPluginOperations();
		const fixture = createFixture(original);
		const initialTitle = fixture.inputBox.title;
		const other = new TestPluginOperations();
		fixture.harnesses.set('other', { descriptor: { id: 'other', label: 'Other', icon: { id: 'vm' } }, plugins: other });
		fixture.activeSessionResource.set(URI.parse('other:/session'), undefined);
		fixture.inputBox.value = ' owner/repo ';
		fixture.acceptEmitter.fire();

		assert.deepStrictEqual({
			installed: await fixture.result,
			initialTitle,
			title: fixture.inputBox.title,
			installs: [original.installs, other.installs],
		}, {
			installed: true,
			initialTitle: 'Install Plugin from Source (Test)',
			title: 'Install Plugin from Source (Other)',
			installs: [[], [{ kind: 'source', source: 'owner/repo' }]],
		});
	});

	test('validates the source inline when the harness validates sources', async () => {
		const validations: string[] = [];
		const operations = new TestPluginOperations(undefined, source => {
			validations.push(source);
			return source === 'invalid' ? 'Enter a valid plugin source.' : undefined;
		});
		const fixture = createFixture(operations);
		fixture.inputBox.value = 'invalid';
		fixture.acceptEmitter.fire();
		const message = fixture.inputBox.validationMessage;
		fixture.inputBox.value = 'owner/repo';
		fixture.acceptEmitter.fire();

		assert.deepStrictEqual({ message, installed: await fixture.result, validations, installs: operations.installs }, {
			message: 'Enter a valid plugin source.',
			installed: true,
			validations: ['invalid', 'owner/repo'],
			installs: [{ kind: 'source', source: 'owner/repo' }],
		});
	});

	test('keeps a declined installation silent', async () => {
		const fixture = createFixture(new TestPluginOperations(async () => { throw new CancellationError(); }));
		const shown = Event.toPromise(fixture.showEmitter.event);
		fixture.inputBox.value = 'owner/repo';
		fixture.acceptEmitter.fire();
		await shown;
		const state = {
			validationMessage: fixture.inputBox.validationMessage,
			notifications: fixture.notifications,
			busy: fixture.inputBox.busy,
			enabled: fixture.inputBox.enabled,
		};
		fixture.inputBox.hide();

		assert.deepStrictEqual({ ...state, installed: await fixture.result }, {
			validationMessage: undefined,
			notifications: [],
			busy: false,
			enabled: true,
			installed: false,
		});
	});

	test('shows the harness\'s installation errors as notifications', async () => {
		const fixture = createFixture(new TestPluginOperations(async () => { throw new Error('The plugin is invalid'); }));
		const shown = Event.toPromise(fixture.showEmitter.event);
		fixture.inputBox.value = 'owner/repo';
		fixture.acceptEmitter.fire();
		await shown;
		const state = {
			validationMessage: fixture.inputBox.validationMessage,
			notifications: fixture.notifications,
			busy: fixture.inputBox.busy,
			enabled: fixture.inputBox.enabled,
		};
		fixture.inputBox.hide();

		assert.deepStrictEqual({ ...state, installed: await fixture.result }, {
			validationMessage: undefined,
			notifications: ['Failed to install plugin: The plugin is invalid'],
			busy: false,
			enabled: true,
			installed: false,
		});
	});

	test('explains that plugins can\'t be installed when the session\'s harness has no plugin operations', async () => {
		const fixture = createFixture(undefined);

		assert.deepStrictEqual({ installed: await fixture.result, notifications: fixture.notifications, inputs: fixture.inputs() }, {
			installed: false,
			notifications: ['Plugins can\'t be installed in this session.'],
			inputs: 0,
		});
	});
});

suite('ManagePluginsAction', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('opens the Plugins page of Chat Customizations', async () => {
		const calls: unknown[][] = [];
		const instantiationService = workbenchInstantiationService({}, store);
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<T>(id: string, ...args: unknown[]): Promise<T | undefined> {
				calls.push([id, ...args]);
				return undefined;
			}
		});
		instantiationService.stub(IExtensionsWorkbenchService, new class extends mock<IExtensionsWorkbenchService>() {
			override openSearch(searchValue: string): Promise<void> {
				calls.push(['extensions.openSearch', searchValue]);
				return Promise.resolve();
			}
		});

		await instantiationService.invokeFunction(accessor => new ManagePluginsAction().run(accessor));

		assert.deepStrictEqual(calls, [[AICustomizationManagementCommands.OpenEditor, AICustomizationManagementSection.Plugins]]);
	});
});

suite('ManagePluginMarketplacesAction', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const session = URI.parse('local:/session');

	class TestQuickInputService extends mock<IQuickInputService>() {
		readonly inputBoxSnapshots: { title: string | undefined; placeholder: string | undefined; prompt: string | undefined }[] = [];
		readonly inputValidationSnapshots: { phase: 'change' | 'accept'; value: string; message: string | undefined; severity: Severity }[] = [];
		inputValue: string | undefined;
		readonly inputChangeValues: string[] = [];
		inputValueChangeBeforeAccept = true;
		hideAfterAccept = false;
		manualInput = false;
		readonly acceptEmitter = store.add(new Emitter<void>());
		readonly changeEmitter = store.add(new Emitter<string>());
		readonly hideEmitter = store.add(new Emitter<IQuickInputHideEvent>());
		readonly showEmitter = store.add(new Emitter<void>());
		readonly validationEmitter = store.add(new Emitter<void>());
		readonly inputBox = this.createTestInputBox();

		private createTestInputBox() {
			const quickInputService = this;
			return new class extends mock<IInputBox>() {
				override value = '';
				override severity = Severity.Ignore;
				override busy = false;
				override enabled = true;
				visible = false;
				disposed = false;
				private message: string | undefined;
				override get validationMessage() { return this.message; }
				override set validationMessage(value: string | undefined) {
					this.message = value;
					if (value) {
						quickInputService.validationEmitter.fire();
					}
				}
				override readonly onDidAccept = quickInputService.acceptEmitter.event;
				override readonly onDidChangeValue = quickInputService.changeEmitter.event;
				override readonly onDidHide = quickInputService.hideEmitter.event;
				override show() {
					this.visible = true;
					quickInputService.showEmitter.fire();
				}
				override hide() {
					this.visible = false;
					quickInputService.hideEmitter.fire({ reason: QuickInputHideReason.Other });
				}
				override dispose() { this.disposed = true; }
			}();
		}

		override createInputBox(): IInputBox {
			if (this.manualInput) {
				return this.inputBox;
			}
			const disposables = new DisposableStore();
			const acceptEmitter = disposables.add(new Emitter<void>());
			const changeValueEmitter = disposables.add(new Emitter<string>());
			const hideEmitter = disposables.add(new Emitter<IQuickInputHideEvent>());
			const service = this;
			return new class extends mock<IInputBox>() {
				override title: string | undefined;
				override placeholder: string | undefined;
				override prompt: string | undefined;
				override value = '';
				override busy = false;
				override enabled = true;
				override validationMessage: string | undefined;
				override severity = Severity.Ignore;
				override readonly onDidAccept = acceptEmitter.event;
				override readonly onDidChangeValue = changeValueEmitter.event;
				override readonly onDidHide = hideEmitter.event;

				override show(): void {
					service.inputBoxSnapshots.push({
						title: this.title,
						placeholder: this.placeholder,
						prompt: this.prompt,
					});
					for (const value of service.inputChangeValues.splice(0)) {
						this.value = value;
						changeValueEmitter.fire(this.value);
						service.inputValidationSnapshots.push({
							phase: 'change',
							value: this.value,
							message: this.validationMessage,
							severity: this.severity,
						});
					}
					if (service.inputValue !== undefined) {
						this.value = service.inputValue;
						if (service.inputValueChangeBeforeAccept) {
							changeValueEmitter.fire(this.value);
						}
						acceptEmitter.fire();
						service.inputValidationSnapshots.push({
							phase: 'accept',
							value: this.value,
							message: this.validationMessage,
							severity: this.severity,
						});
						if (service.hideAfterAccept) {
							this.hide();
						}
					} else {
						this.hide();
					}
				}

				override hide(): void {
					hideEmitter.fire({ reason: QuickInputHideReason.Other });
				}

				override dispose(): void {
					disposables.dispose();
				}
			}();
		}
	}

	/** Marketplace operations that list `marketplaces` and add marketplaces with `add`. */
	class TestMarketplaceOperations extends mock<ICustomizationMarketplaceOperations>() {
		readonly adds: string[] = [];
		override readonly marketplaces = observableValue<ICustomizationInventory<ICustomizationMarketplace>>('marketplaces', { resolved: true, items: [] });

		constructor(sources: readonly string[] = [], private readonly addMarketplace: (source: string) => Promise<void> = async () => { }) {
			super();
			this.marketplaces.set({ resolved: true, items: sources.map(source => ({ id: source, label: source, source, isDefault: false, managed: false, available: true })) }, undefined);
		}
		override async add(source: string) {
			this.adds.push(source);
			await this.addMarketplace(source);
			return { id: source, label: source, source, isDefault: false, managed: false, available: true };
		}
	}

	function createFixture(operations: TestMarketplaceOperations | undefined, marketplaces: IObservable<ICustomizationMarketplaceOperations | undefined> = constObservable(operations)) {
		const instantiationService = workbenchInstantiationService({}, store);
		const quickInputService = new TestQuickInputService();
		const notifications: [Severity, string][] = [];
		const commands: { id: string; args: unknown[] }[] = [];
		instantiationService.stub(IQuickInputService, quickInputService);
		instantiationService.stub(ICustomizationHarnessService, new class extends mock<ICustomizationHarnessService>() {
			override readonly activeSessionResource = constObservable(session);
			override readonly activeOperations = constObservable(toHarnessOperations(session, { marketplaces }));
		}());
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<T>(commandId: string, ...args: unknown[]): Promise<T | undefined> {
				commands.push({ id: commandId, args });
				return undefined;
			}
		}());
		instantiationService.stub(INotificationService, new class extends mock<INotificationService>() {
			override info(message: string): INotificationHandle {
				notifications.push([Severity.Info, message]);
				return new class extends mock<INotificationHandle>() { };
			}
			override error(message: string): INotificationHandle {
				notifications.push([Severity.Error, message]);
				return new class extends mock<INotificationHandle>() { };
			}
		}());
		return { instantiationService, quickInputService, notifications, commands };
	}

	test('opens the Plugins marketplace subpage without a quick pick, also when the session\'s agent has no marketplaces', async () => {
		const fixture = createFixture(undefined);
		await fixture.instantiationService.invokeFunction(accessor => new ManagePluginMarketplacesAction().run(accessor));
		assert.deepStrictEqual({ commands: fixture.commands, inputs: fixture.quickInputService.inputBoxSnapshots }, {
			commands: [{
				id: AICustomizationManagementCommands.OpenEditor,
				args: [{ section: AICustomizationManagementSection.Plugins, sessionResource: session, showPluginMarketplaces: true }],
			}],
			inputs: [],
		});
	});

	test('adds a marketplace through the session\'s harness and then opens marketplace management', async () => {
		const operations = new TestMarketplaceOperations();
		const fixture = createFixture(operations);
		fixture.quickInputService.inputValue = 'https://example.com/team/plugins.git#stable';
		await fixture.instantiationService.invokeFunction(accessor => new AddPluginMarketplaceAction().run(accessor));

		assert.deepStrictEqual({
			title: fixture.quickInputService.inputBoxSnapshots[0]?.title,
			adds: operations.adds,
			commands: fixture.commands,
		}, {
			title: 'Add Plugin Marketplace',
			adds: ['https://example.com/team/plugins.git#stable'],
			commands: [{ id: ManagePluginMarketplacesAction.ID, args: [] }],
		});
	});

	test('explains that the session\'s agent has no marketplaces without asking for one', async () => {
		const fixture = createFixture(undefined);
		await fixture.instantiationService.invokeFunction(accessor => new AddPluginMarketplaceAction().run(accessor));

		assert.deepStrictEqual({
			notifications: fixture.notifications,
			inputs: fixture.quickInputService.inputBoxSnapshots,
			commands: fixture.commands,
		}, {
			notifications: [[Severity.Info, 'Plugin marketplaces aren\'t available for this session\'s agent.']],
			inputs: [],
			commands: [],
		});
	});

	test('issue #347836: passes the path of a local marketplace to the harness as a file URI', async () => {
		const operations = new TestMarketplaceOperations();
		const fixture = createFixture(operations);
		const folder = URI.file(isWindows ? 'C:\\work\\my-marketplace' : '/work/my-marketplace');
		fixture.quickInputService.inputValue = ` ${folder.fsPath} `;

		await fixture.instantiationService.invokeFunction(accessor => new AddPluginMarketplaceAction().run(accessor));

		assert.deepStrictEqual(operations.adds, [folder.toString()]);
	});

	test('issue #347836: reports the path of a configured local marketplace as already configured', async () => {
		const folder = URI.file(isWindows ? 'C:\\work\\my-marketplace' : '/work/my-marketplace');
		const operations = new TestMarketplaceOperations([folder.toString()]);
		const fixture = createFixture(operations);
		fixture.quickInputService.inputChangeValues.push(folder.fsPath);
		fixture.quickInputService.inputValue = 'github/awesome-copilot#marketplace';

		await fixture.instantiationService.invokeFunction(accessor => new AddPluginMarketplaceAction().run(accessor));

		assert.deepStrictEqual({
			firstValidation: fixture.quickInputService.inputValidationSnapshots[0],
			adds: operations.adds,
		}, {
			firstValidation: { phase: 'change', value: folder.fsPath, message: 'This marketplace is already configured.', severity: Severity.Error },
			adds: ['github/awesome-copilot#marketplace'],
		});
	});

	test('styles validation errors, including marketplaces the harness already lists once it has listed them, and clears the styling for valid input', async () => {
		const operations = new TestMarketplaceOperations();
		operations.marketplaces.set({ resolved: false, items: [] }, undefined);
		const fixture = createFixture(operations);
		fixture.quickInputService.inputChangeValues.push('invalid', 'microsoft/vscode-marketplace');
		fixture.quickInputService.inputValue = 'github/awesome-copilot#marketplace';
		fixture.quickInputService.inputValueChangeBeforeAccept = false;
		fixture.quickInputService.hideAfterAccept = true;

		const result = fixture.instantiationService.invokeFunction(accessor => new AddPluginMarketplaceAction().run(accessor));
		await Promise.resolve();
		const inputsBeforeListed = fixture.quickInputService.inputBoxSnapshots.length;
		operations.marketplaces.set({ resolved: true, items: [{ id: 'awesome-copilot', label: 'awesome-copilot', source: 'github/awesome-copilot#marketplace', isDefault: true, managed: false, available: true }] }, undefined);
		await result;

		assert.deepStrictEqual({
			inputsBeforeListed,
			validation: fixture.quickInputService.inputValidationSnapshots,
			adds: operations.adds,
		}, {
			inputsBeforeListed: 0,
			validation: [{
				phase: 'change',
				value: 'invalid',
				message: 'Enter a valid GitHub repository, Git repository URL, or local repository URI.',
				severity: Severity.Error,
			}, {
				phase: 'change',
				value: 'microsoft/vscode-marketplace',
				message: undefined,
				severity: Severity.Ignore,
			}, {
				phase: 'accept',
				value: 'github/awesome-copilot#marketplace',
				message: 'This marketplace is already configured.',
				severity: Severity.Error,
			}],
			adds: [],
		});
	});

	test('gives up without asking for a marketplace when the session\'s harness changes before it has listed its marketplaces', async () => {
		const operations = new TestMarketplaceOperations();
		operations.marketplaces.set({ resolved: false, items: [] }, undefined);
		const marketplaces = observableValue<ICustomizationMarketplaceOperations | undefined>('marketplaces', operations);
		const fixture = createFixture(operations, marketplaces);

		const result = fixture.instantiationService.invokeFunction(accessor => new AddPluginMarketplaceAction().run(accessor));
		await Promise.resolve();
		// Another session's harness has no marketplaces, and the released operations never list theirs.
		marketplaces.set(undefined, undefined);
		await result;

		assert.deepStrictEqual({ inputs: fixture.quickInputService.inputBoxSnapshots, adds: operations.adds, commands: fixture.commands }, { inputs: [], adds: [], commands: [] });
	});

	test('cancelling the input does not add a marketplace or open management', async () => {
		const operations = new TestMarketplaceOperations();
		const fixture = createFixture(operations);
		const shown = Event.toPromise(fixture.quickInputService.showEmitter.event);
		fixture.quickInputService.manualInput = true;
		const result = fixture.instantiationService.invokeFunction(accessor => new AddPluginMarketplaceAction().run(accessor));
		await shown;
		fixture.quickInputService.inputBox.hide();
		await result;
		assert.deepStrictEqual({ adds: operations.adds, commands: fixture.commands }, { adds: [], commands: [] });
	});

	test('keeps the input busy and shows errors inline for correction and retry', async () => {
		const pending = new DeferredPromise<void>();
		let attempts = 0;
		const operations = new TestMarketplaceOperations([], async () => {
			if (++attempts === 1) {
				await pending.p;
				throw new Error('Repository not found');
			}
		});
		const fixture = createFixture(operations);
		const quickInput = fixture.quickInputService;
		quickInput.manualInput = true;
		const shown = Event.toPromise(quickInput.showEmitter.event);
		const result = fixture.instantiationService.invokeFunction(accessor => new AddPluginMarketplaceAction().run(accessor));
		await shown;

		quickInput.inputBox.value = 'owner/missing';
		quickInput.acceptEmitter.fire();
		quickInput.acceptEmitter.fire();
		const busyState = {
			visible: quickInput.inputBox.visible,
			busy: quickInput.inputBox.busy,
			enabled: quickInput.inputBox.enabled,
			adds: operations.adds.length,
		};
		const failed = Event.toPromise(quickInput.validationEmitter.event);
		await pending.complete();
		await failed;
		const errorState = {
			visible: quickInput.inputBox.visible,
			busy: quickInput.inputBox.busy,
			enabled: quickInput.inputBox.enabled,
			value: quickInput.inputBox.value,
			message: quickInput.inputBox.validationMessage,
			severity: quickInput.inputBox.severity,
		};
		quickInput.inputBox.value = 'owner/corrected';
		quickInput.changeEmitter.fire(quickInput.inputBox.value);
		const clearedMessage = quickInput.inputBox.validationMessage;
		const clearedSeverity = quickInput.inputBox.severity;
		quickInput.acceptEmitter.fire();
		await result;

		assert.deepStrictEqual({
			busyState, errorState, clearedMessage, clearedSeverity,
			adds: operations.adds,
			disposed: quickInput.inputBox.disposed,
			visible: quickInput.inputBox.visible,
			notifications: fixture.notifications,
		}, {
			busyState: { visible: true, busy: true, enabled: false, adds: 1 },
			errorState: {
				visible: true, busy: false, enabled: true, value: 'owner/missing',
				message: 'Failed to add marketplace: Repository not found',
				severity: Severity.Error,
			},
			clearedMessage: undefined,
			clearedSeverity: Severity.Ignore,
			adds: ['owner/missing', 'owner/corrected'],
			disposed: true,
			visible: false,
			notifications: [],
		});
	});

	for (const fails of [false, true]) {
		test(`dismisses the input during an add without reopening it after ${fails ? 'failure' : 'success'}`, async () => {
			const pending = new DeferredPromise<void>();
			const finished = new DeferredPromise<void>();
			const operations = new TestMarketplaceOperations([], async () => {
				try {
					await pending.p;
					if (fails) {
						throw new Error('Repository not found');
					}
				} finally {
					await finished.complete();
				}
			});
			const fixture = createFixture(operations);
			const quickInput = fixture.quickInputService;
			quickInput.manualInput = true;
			const shown = Event.toPromise(quickInput.showEmitter.event);
			const result = fixture.instantiationService.invokeFunction(accessor => new AddPluginMarketplaceAction().run(accessor));
			await shown;
			quickInput.inputBox.value = 'owner/marketplace';
			quickInput.acceptEmitter.fire();
			quickInput.inputBox.hide();
			await result;
			await pending.complete();
			await finished.p;

			assert.deepStrictEqual({
				disposed: quickInput.inputBox.disposed,
				visible: quickInput.inputBox.visible,
				message: quickInput.inputBox.validationMessage,
			}, { disposed: true, visible: false, message: undefined });
		});
	}
});
