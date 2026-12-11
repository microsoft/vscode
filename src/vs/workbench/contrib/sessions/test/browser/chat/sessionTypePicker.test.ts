/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../../base/browser/dom.js';
import { Action } from '../../../../../../base/common/actions.js';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, constObservable, ISettableObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { IActionListDelegate, IActionListItem, ActionListItemKind } from '../../../../../../platform/actionWidget/browser/actionList.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IStorageService, StorageScope } from '../../../../../../platform/storage/common/storage.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { MockKeybindingService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IChatSessionsService, ResolvedChatSessionsExtensionPoint, SessionType } from '../../../../chat/common/chatSessionsService.js';
import { ILanguageModelsService } from '../../../../chat/common/languageModels.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { ISessionsProvidersService } from '../../../browser/sessionsProvidersService.js';
import { IProviderSessionType, ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { GITHUB_REMOTE_FILE_SCHEME, SessionTypeAuthRequirement, IChat, ISession, ISessionWorkspace, SessionStatus } from '../../../../../services/sessions/common/session.js';
import { ISessionsProvider } from '../../../common/sessionsProvider.js';
import { IPickedSessionType, IPreferredSessionType, ISessionTypePickerOptions, SessionTypePicker } from '../../../browser/chat/sessionTypePicker.js';
import '../../../browser/chat/media/chatWidget.css';
import '../../../browser/chat/media/defaultNewSessionPresentation.css';

// ---- Mocks ------------------------------------------------------------------

class MockSessionsManagementService extends Disposable {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeSessionTypes = this._register(new Emitter<void>());
	readonly onDidChangeSessionTypes: Event<void> = this._onDidChangeSessionTypes.event;

	private _types: IProviderSessionType[] = [];
	private _quickChatTypes: IProviderSessionType[] = [];
	private readonly _typesByFolder = new Map<string, IProviderSessionType[]>();

	setSessionTypes(types: IProviderSessionType[]): void {
		this._types = types;
		this._onDidChangeSessionTypes.fire();
	}

	setSessionTypesForFolder(folderUri: URI, types: IProviderSessionType[]): void {
		this._typesByFolder.set(folderUri.toString(), types);
		this._onDidChangeSessionTypes.fire();
	}

	setQuickChatSessionTypes(types: IProviderSessionType[]): void {
		this._quickChatTypes = types;
		this._onDidChangeSessionTypes.fire();
	}

	getSessionTypesForFolder(folderUri: URI): IProviderSessionType[] {
		return this._typesByFolder.get(folderUri.toString()) ?? this._types;
	}

	getAllProviderSessionTypes(): IProviderSessionType[] {
		return this._types;
	}

	getQuickChatSessionTypes(): IProviderSessionType[] {
		return this._quickChatTypes;
	}
}

function createFakeQuickChatSession(providerId: string, sessionTypeId: string): ISession {
	return {
		providerId,
		sessionType: sessionTypeId,
		status: constObservable(SessionStatus.Untitled),
		workspace: constObservable(undefined),
		isQuickChat: constObservable(true),
	} as unknown as ISession;
}

function sessionType(providerId: string, id: string, label: string, chatSessionType?: string, canInitializeWithoutGitHub?: boolean): IProviderSessionType {
	return {
		providerId,
		sessionType: {
			id,
			label,
			icon: Codicon.terminal,
			chatSessionType,
			authRequirement: SessionTypeAuthRequirement.GitHub,
			initializationOnSelection: canInitializeWithoutGitHub === undefined ? undefined : { canInitializeWithoutGitHub },
		},
	};
}

function createFakeSession(providerId: string, sessionTypeId: string, folderUri: URI, status = SessionStatus.Untitled): ISession {
	const workspace: ISessionWorkspace = {
		uri: folderUri,
		label: folderUri.path,
		icon: Codicon.folder,
		folders: [{
			root: folderUri,
			workingDirectory: folderUri,
			name: folderUri.path,
			description: undefined,
			gitRepository: { uri: folderUri, workTreeUri: undefined, baseBranchName: undefined, gitHubInfo: constObservable(undefined) },
		}],
		requiresWorkspaceTrust: false,
		isVirtualWorkspace: false,
	};
	return {
		providerId,
		sessionType: sessionTypeId,
		status: constObservable(status),
		workspace: constObservable(workspace),
	} as unknown as ISession;
}

/** Exposes the protected user-pick handler so tests can drive the real write path. */
class TestSessionTypePicker extends SessionTypePicker {
	pick(p: IPickedSessionType): void {
		this._handleSelectedSessionType(p);
	}

	async prepareAndPick(p: IPickedSessionType): Promise<void> {
		await this._selectSessionType(p);
	}

	get offeredSessionTypeIds(): readonly string[] {
		return this._folderSessionTypes.map(type => type.sessionType.id);
	}
}

interface ITestPickerServices {
	readonly telemetryService?: ITelemetryService;
	readonly chatSessionsService?: IChatSessionsService;
	readonly chatEntitlementService?: IChatEntitlementService;
	readonly providers?: readonly ISessionsProvider[];
}

function createPicker(
	disposables: DisposableStore,
	session: ISettableObservable<ISession | undefined>,
	managementService: MockSessionsManagementService,
	storage: IStorageService,
	options?: ISessionTypePickerOptions,
	actionWidgetService: Partial<IActionWidgetService> = { isVisible: false, hide: () => { }, show: () => { } },
	localProviderIds: readonly string[] = [],
	services: ITestPickerServices = {},
): TestSessionTypePicker {
	const instantiationService = disposables.add(new TestInstantiationService());
	instantiationService.stub(IActionWidgetService, actionWidgetService);
	instantiationService.stub(ISessionsManagementService, managementService);
	instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
		override getProvider<T extends ISessionsProvider>(providerId: string): T | undefined {
			return (services.providers?.find(provider => provider.id === providerId) ?? (localProviderIds.includes(providerId)
				? { id: providerId, label: providerId, supportsLocalWorkspaces: true }
				: undefined)) as T | undefined;
		}
	}());
	instantiationService.stub(IStorageService, storage);
	instantiationService.stub(ITelemetryService, services.telemetryService ?? NullTelemetryService);
	instantiationService.stub(IChatSessionsService, services.chatSessionsService ?? {
		supportsAutoModelForSessionType: () => false,
		requiresCustomModelsForSessionType: () => false,
		getChatSessionContribution: () => undefined,
	});
	instantiationService.stub(IChatEntitlementService, services.chatEntitlementService ?? { entitlement: ChatEntitlement.Pro });
	instantiationService.stub(ILanguageModelsService, {
		getLanguageModelIds: () => [],
		lookupLanguageModel: () => undefined,
	});
	instantiationService.stub(IConfigurationService, new TestConfigurationService());
	instantiationService.stub(IKeybindingService, new MockKeybindingService());
	return disposables.add(instantiationService.createInstance(TestSessionTypePicker, session, options));
}

// ---- Tests ------------------------------------------------------------------

suite('SessionTypePicker', () => {

	const disposables = new DisposableStore();

	const folder = URI.file('/project');

	let management: MockSessionsManagementService;
	let storage: TestStorageService;
	let session: ISettableObservable<ISession | undefined>;

	setup(() => {
		management = disposables.add(new MockSessionsManagementService());
		storage = disposables.add(new TestStorageService());
		session = observableValue<ISession | undefined>('session', undefined);
	});

	teardown(() => {
		disposables.clear();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	test('scopes preferred and stored harnesses to the selected environment', () => {
		management.setSessionTypes([sessionType('local', 'cli', 'Copilot'), sessionType('cloud', 'cloud-agent', 'Cloud')]);
		storage.store('sessions.userSelectedSessionType', JSON.stringify({ providerId: 'local', sessionTypeId: 'cli' }), 0, 0);
		const picker = createPicker(disposables, session, management, storage, { allowedProviders: constObservable(['cloud']) });
		picker.setFolderSource(constObservable(folder));
		assert.deepStrictEqual({
			offered: picker.offeredSessionTypeIds,
			stored: picker.getUserPickedSessionType(),
			preferred: picker.getPreferredSessionType(folder),
		}, { offered: ['cloud-agent'], stored: undefined, preferred: { providerId: 'cloud', sessionTypeId: 'cloud-agent' } });
	});

	for (const id of ['copilot-cloud-agent', 'copilot-cloud-sandbox']) {
		test(`presents ${id} as Copilot without changing routing identity`, () => {
			management.setSessionTypes([sessionType('cloud', id, 'Cloud')]);
			const picker = createPicker(disposables, session, management, storage, {
				presentation: constObservable({ label: 'Copilot', icon: Codicon.copilot }),
				allowedProviders: constObservable(['cloud']),
			});
			picker.setFolderSource(constObservable(folder));
			const container = document.createElement('div');
			picker.render(container);
			assert.deepStrictEqual({
				label: container.querySelector('.sessions-chat-dropdown-label')?.textContent,
				icon: !!container.querySelector('.codicon-copilot'),
				pick: picker.selectedPick,
			}, { label: 'Copilot', icon: true, pick: { providerId: 'cloud', sessionTypeId: id } });
		});
	}

	test('does not report the id or label of a configured ACP agent when it is picked', () => {
		const events: Record<string, unknown>[] = [];
		const telemetryService = upcastPartial<ITelemetryService>({ publicLog2: (name: string, data?: unknown) => { events.push({ eventName: name, ...data as object }); } });
		management.setSessionTypes([sessionType('local', 'agent-host-acp-CANARY', 'CANARY agent'), sessionType('local', 'agent-host-claude', 'Claude')]);
		const picker = createPicker(disposables, session, management, storage, undefined, undefined, ['local'], { telemetryService });
		picker.setFolderSource(constObservable(folder));
		picker.pick({ providerId: 'local', sessionTypeId: 'agent-host-acp-CANARY' });
		picker.pick({ providerId: 'local', sessionTypeId: 'agent-host-claude' });
		const picked = events.filter(event => event.eventName === 'newChatPickerClosed');
		assert.deepStrictEqual({
			count: picked.length,
			acpIds: [picked[0].optionIdAfter, picked[0].optionLabelAfter],
			acpIsRedacted: JSON.stringify(picked[0]).includes('CANARY'),
			afterAcpIds: [picked[1].optionIdBefore, picked[1].optionIdAfter],
		}, { count: 2, acpIds: [undefined, undefined], acpIsRedacted: false, afterAcpIds: [undefined, undefined] });
	});

	test('filters Automation targets to available hosts without affecting ordinary session choices', () => {
		management.setSessionTypes([
			sessionType('non-ahp', 'extension-session', 'Extension'),
			sessionType('local', 'copilot', 'Copilot'),
			sessionType('remote', 'claude', 'Claude'),
		]);
		const allowedProviders = observableValue<readonly string[]>('availableHosts', ['local']);
		const picker = createPicker(disposables, session, management, storage, { allowedProviders, persistSelection: false });
		picker.setFolderSource(constObservable(folder));
		const offered = [picker.offeredSessionTypeIds];
		allowedProviders.set(['remote'], undefined);
		offered.push(picker.offeredSessionTypeIds);
		allowedProviders.set([], undefined);
		offered.push(picker.offeredSessionTypeIds);
		const ordinary = createPicker(disposables, session, management, storage);
		ordinary.setFolderSource(constObservable(folder));
		assert.deepStrictEqual({ offered, ordinary: ordinary.offeredSessionTypeIds }, {
			offered: [['copilot'], ['claude'], []],
			ordinary: ['extension-session', 'copilot', 'claude'],
		});
	});

	for (const quickChat of [false, true]) {
		for (const initialSelection of [false, true]) {
			test(`retains an unavailable Automation host for ${quickChat ? 'quick chat' : 'workspace'} ${initialSelection ? 'initial' : 'explicit'} selections`, () => {
				const types = [
					sessionType('local', 'copilotcli', 'Copilot'),
					sessionType('remote', 'copilotcli', 'Copilot'),
				];
				management.setSessionTypes(types);
				management.setQuickChatSessionTypes(types);
				const allowedProviders = observableValue<readonly string[]>('availableHosts', ['local', 'remote']);
				const remote = { providerId: 'remote', sessionTypeId: 'copilotcli' };
				const local = { providerId: 'local', sessionTypeId: 'copilotcli' };
				const picker = createPicker(disposables, session, management, storage, {
					allowedProviders, persistSelection: false, preserveUnavailableSelection: true,
				});
				picker.setQuickChatSource(constObservable(quickChat));
				picker.setFolderSource(constObservable(folder), {
					initialPick: initialSelection ? remote : undefined,
					preserveUnavailableInitialPick: true,
				});
				if (!initialSelection) {
					picker.pick(remote);
				}
				const changes: (IPreferredSessionType | undefined)[] = [];
				disposables.add(picker.onDidChangeSelectedPick(pick => changes.push(pick)));
				allowedProviders.set(['local'], undefined);
				const unavailable = { pick: picker.selectedPick, modelTarget: picker.modelTargetChatSessionType.get() };
				allowedProviders.set(['local', 'remote'], undefined);
				const recovered = { pick: picker.selectedPick, modelTarget: picker.modelTargetChatSessionType.get() };
				allowedProviders.set(['local'], undefined);
				picker.pick(local);
				allowedProviders.set(['local', 'remote'], undefined);
				assert.deepStrictEqual({ unavailable, recovered, selectedReplacement: picker.selectedPick, changes }, {
					unavailable: { pick: remote, modelTarget: undefined },
					recovered: { pick: remote, modelTarget: 'copilotcli' },
					selectedReplacement: local,
					changes: [local],
				});
			});
		}
	}

	for (const quickChat of [false, true]) {
		test(`desktop popup keeps the provider filter for ${quickChat ? 'quick-chat' : 'workspace'} targets and rejects stale choices`, async () => {
			const types = [
				sessionType('non-ahp', 'extension-session', 'Extension'),
				sessionType('local', 'copilot', 'Copilot'),
				sessionType('remote', 'claude', 'Claude'),
			];
			management.setSessionTypes(types);
			management.setQuickChatSessionTypes(types);
			const allowedProviders = observableValue<readonly string[]>('availableHosts', ['local', 'remote']);
			let labels: readonly (string | undefined)[] = [];
			let selectRemote: (() => void) | undefined;
			const actionWidget = new class extends mock<IActionWidgetService>() {
				override readonly isVisible = false;
				override hide(): void { }
				override show<T>(_user: string, _supportsPreview: boolean, items: readonly IActionListItem<T>[], delegate: IActionListDelegate<T>): void {
					labels = items.map(item => item.label);
					const remote = items.find(item => item.label === 'Claude')?.item;
					if (remote !== undefined) {
						selectRemote = () => delegate.onSelect(remote);
					}
				}
			}();
			const picker = createPicker(disposables, session, management, storage, { allowedProviders, persistSelection: false }, actionWidget);
			picker.setQuickChatSource(constObservable(quickChat));
			picker.setFolderSource(constObservable(folder));
			picker.render(document.createElement('div'));
			const selections: (IPickedSessionType | undefined)[] = [];
			disposables.add(picker.onDidSelectSessionType(pick => selections.push(pick)));
			picker.showPicker();
			assert.ok(selectRemote);
			allowedProviders.set(['local'], undefined);
			selectRemote();
			await Promise.resolve();
			assert.deepStrictEqual({ labels, selections, selected: picker.selectedPick }, {
				labels: ['Copilot', 'Claude'], selections: [], selected: { providerId: 'local', sessionTypeId: 'copilot' },
			});
		});
	}

	test('rechecks allowed providers after asynchronous selection preparation', async () => {
		management.setSessionTypes([
			sessionType('local', 'copilot', 'Copilot'),
			sessionType('remote', 'claude', 'Claude'),
		]);
		const allowedProviders = observableValue<readonly string[]>('availableHosts', ['local', 'remote']);
		const preparation = new DeferredPromise<boolean>();
		const picker = createPicker(disposables, session, management, storage, {
			allowedProviders, prepareSessionTypeSelection: () => preparation.p,
		});
		picker.setFolderSource(constObservable(folder));
		const selection = picker.prepareAndPick({ providerId: 'remote', sessionTypeId: 'claude' });
		allowedProviders.set(['local'], undefined);
		await preparation.complete(true);
		await selection;
		assert.deepStrictEqual(picker.selectedPick, { providerId: 'local', sessionTypeId: 'copilot' });
	});

	test('reports harness visibility only after rendering an interactive picker and resets on disposal', () => {
		const types = [
			sessionType('copilot', 'copilot-cli', 'Copilot'),
			sessionType('claude', 'claude', 'Claude'),
		];
		management.setSessionTypes(types);
		session.set(createFakeSession('copilot', 'copilot-cli', folder), undefined);
		const picker = createPicker(disposables, session, management, storage);
		const visibility = [picker.isVisible.get()];
		picker.render(document.createElement('div'));
		visibility.push(picker.isVisible.get());
		management.setSessionTypes([types[0]]);
		visibility.push(picker.isVisible.get());
		management.setSessionTypes(types);
		visibility.push(picker.isVisible.get());
		picker.dispose();
		visibility.push(picker.isVisible.get());

		assert.deepStrictEqual(visibility, [false, true, false, true, false]);
	});

	test('mouse and keyboard activation expose popup state and restore focus when closed', () => {
		management.setSessionTypes([
			sessionType('copilot', 'copilot-cli', 'Copilot'),
			sessionType('claude', 'claude', 'Claude'),
		]);
		let onHide: (() => void) | undefined;
		const actionWidget = new class extends mock<IActionWidgetService>() {
			override readonly isVisible = false;
			override show<T>(_user: string, _supportsPreview: boolean, _items: readonly IActionListItem<T>[], delegate: IActionListDelegate<T>): void {
				onHide = () => delegate.onHide();
			}
		}();
		const picker = createPicker(disposables, session, management, storage, undefined, actionWidget);
		picker.setFolderSource(constObservable(folder));
		const container = document.createElement('div');
		document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));
		picker.render(container);
		const trigger = container.querySelector<HTMLElement>('.action-label')!;
		const states: { expanded: string | null; focused: boolean }[] = [];
		for (const key of [undefined, 'Enter', ' ', 'ArrowDown']) {
			if (key) {
				trigger.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
			} else {
				trigger.click();
			}
			states.push({ expanded: trigger.getAttribute('aria-expanded'), focused: document.activeElement === trigger });
			assert.ok(onHide);
			onHide();
			states.push({ expanded: trigger.getAttribute('aria-expanded'), focused: document.activeElement === trigger });
			trigger.blur();
		}
		assert.deepStrictEqual({ popup: trigger.getAttribute('aria-haspopup'), states }, {
			popup: 'listbox',
			states: Array.from({ length: 4 }, () => [
				{ expanded: 'true', focused: false },
				{ expanded: 'false', focused: true },
			]).flat(),
		});
	});

	test('exposes the selected session type without a workspace', () => {
		const copilot = sessionType('cloud', 'copilot', 'Copilot');
		const claude = sessionType('remote', 'claude', 'Claude');
		management.setSessionTypes([copilot, claude]);
		const picker = createPicker(disposables, observableValue<ISession | undefined>('session', undefined), management, storage);
		picker.setSessionWorkspaceFolderSource(constObservable(undefined));
		picker.pick({ providerId: 'remote', sessionTypeId: 'claude' });

		assert.deepStrictEqual(picker.selectedSessionType, claude);
	});

	for (const hostClass of ['new-chat-session-options', 'new-chat-bottom-container', 'new-session-quick-chat-header']) {
		test(`an environment without harnesses hides the whole picker in ${hostClass} and restores its label when types arrive`, () => {
			const copilot = sessionType('local', 'copilot-cli', 'Copilot');
			management.setSessionTypes([copilot]);
			const allowedProviders = observableValue<readonly string[]>('allowedProviders', ['local']);
			const picker = createPicker(disposables, session, management, storage, { allowedProviders });
			picker.setFolderSource(constObservable(folder));
			const container = dom.append(document.body, dom.$('.monaco-workbench.agent-sessions-workbench'));
			disposables.add(toDisposable(() => container.remove()));
			const widget = dom.append(container, dom.$('.new-chat-widget-container.revealed'));
			const content = dom.append(widget, dom.$('.experimental-new-session-composer'));
			const host = dom.append(content, dom.$(`.${hostClass}`));
			picker.render(host, { className: 'sessions-chat-session-type-picker sessions-workspace-category-picker-slot' });
			const trigger = host.querySelector<HTMLElement>('.action-label')!;
			const slot = host.querySelector<HTMLElement>('.sessions-chat-picker-slot')!;
			const readState = () => ({
				slotVisible: slot.checkVisibility(),
				triggerVisible: trigger.checkVisibility(),
				label: trigger.querySelector('.sessions-chat-dropdown-label')?.textContent ?? null,
				interactive: picker.isVisible.get(),
			});

			const states = [readState()];
			allowedProviders.set(['remote'], undefined);
			states.push(readState());
			management.setSessionTypes([
				copilot,
				sessionType('remote', 'claude', 'Claude'),
				sessionType('remote', 'codex', 'Codex'),
			]);
			states.push(readState());
			allowedProviders.set(['local'], undefined);
			states.push(readState());

			assert.deepStrictEqual(states, [
				{ slotVisible: true, triggerVisible: true, label: 'Copilot', interactive: false },
				{ slotVisible: false, triggerVisible: false, label: null, interactive: false },
				{ slotVisible: true, triggerVisible: true, label: 'Claude', interactive: true },
				{ slotVisible: true, triggerVisible: true, label: 'Copilot', interactive: false },
			]);
		});
	}

	test('a single harness retains disabled styling through toolbar nesting in every theme', () => {
		const copilot = sessionType('copilot', 'copilot-cli', 'Copilot');
		management.setSessionTypes([copilot]);
		const picker = createPicker(disposables, session, management, storage);
		picker.setFolderSource(constObservable(folder));
		const container = dom.append(document.body, dom.$('.monaco-workbench.agent-sessions-workbench'));
		disposables.add(toDisposable(() => container.remove()));
		const widget = dom.append(container, dom.$('.new-chat-widget-container'));
		const row = dom.append(widget, dom.$('.new-chat-session-options'));
		picker.render(row, { className: 'sessions-chat-session-type-picker sessions-workspace-category-picker-slot' });
		const trigger = row.querySelector<HTMLElement>('.action-label')!;
		const slot = row.querySelector<HTMLElement>('.sessions-chat-picker-slot')!;
		const readState = () => {
			const style = dom.getWindow(trigger).getComputedStyle(trigger);
			return {
				slotDisabled: slot.classList.contains('disabled'),
				actionDisabled: trigger.classList.contains('disabled'),
				ariaDisabled: trigger.getAttribute('aria-disabled'),
				opacity: style.opacity,
				cursor: style.cursor,
				pointerEvents: style.pointerEvents,
			};
		};
		const disabled = ['vs', 'vs-dark', 'hc-black', 'hc-light'].map(theme => {
			container.classList.add(theme);
			const state = readState();
			container.classList.remove(theme);
			return state;
		});
		management.setSessionTypes([copilot, sessionType('claude', 'claude', 'Claude')]);
		assert.deepStrictEqual({ disabled, enabled: readState() }, {
			disabled: Array(4).fill({
				slotDisabled: true, actionDisabled: true, ariaDisabled: 'true',
				opacity: '0.5', cursor: 'default', pointerEvents: 'none',
			}),
			enabled: {
				slotDisabled: false, actionDisabled: false, ariaDisabled: 'false',
				opacity: '1', cursor: 'pointer', pointerEvents: 'auto',
			},
		});
	});

	test('a creation destination keeps Copilot fixed without overwriting a saved Cloud preference', () => {
		const cloud = sessionType('cloud', 'cloud-agent', 'Cloud');
		const sandbox = sessionType('creation', 'sandbox-agent', 'Copilot');
		management.setSessionTypes([sandbox, cloud]);
		session.set(createFakeSession('cloud', cloud.sessionType.id, folder), undefined);
		const providerId = observableValue<string | undefined>('creationProvider', undefined);
		const picker = createPicker(disposables, session, management, storage, { providerId }, undefined, [], {
			providers: [upcastPartial<ISessionsProvider>({
				id: 'creation',
				sessionTypes: [sandbox.sessionType],
				getSessionTypes: () => [sandbox.sessionType],
			})],
		});
		picker.pick({ providerId: 'cloud', sessionTypeId: cloud.sessionType.id });
		session.set(undefined, undefined);
		providerId.set('creation', undefined);
		const container = document.createElement('div');
		picker.render(container);
		const trigger = container.querySelector<HTMLElement>('.action-label');
		const scoped = {
			offered: picker.offeredSessionTypeIds,
			selected: picker.selectedPick,
			preferred: picker.getPreferredSessionType(folder),
			storedForCreation: picker.getUserPickedSessionType(),
			label: trigger?.getAttribute('aria-label'),
			disabled: trigger?.getAttribute('aria-disabled'),
			tabIndex: trigger?.tabIndex,
		};
		providerId.set(undefined, undefined);

		assert.deepStrictEqual({
			scoped,
			storedAfterLeaving: picker.getUserPickedSessionType(),
		}, {
			scoped: {
				offered: [sandbox.sessionType.id],
				selected: { providerId: 'creation', sessionTypeId: sandbox.sessionType.id },
				preferred: { providerId: 'creation', sessionTypeId: sandbox.sessionType.id },
				storedForCreation: undefined,
				label: 'Session Type, Copilot',
				disabled: 'true',
				tabIndex: -1,
			},
			storedAfterLeaving: { providerId: 'cloud', sessionTypeId: cloud.sessionType.id },
		});
	});

	test('a creation destination respects changes to the allowed providers', () => {
		const sandbox = sessionType('creation', 'sandbox-agent', 'Copilot');
		management.setSessionTypes([sandbox]);
		const allowedProviders = observableValue<readonly string[]>('allowedProviders', ['creation']);
		const picker = createPicker(disposables, session, management, storage, {
			providerId: constObservable('creation'),
			allowedProviders,
		}, undefined, [], {
			providers: [upcastPartial<ISessionsProvider>({
				id: 'creation',
				sessionTypes: [sandbox.sessionType],
				getSessionTypes: () => [sandbox.sessionType],
			})],
		});
		const offered = [picker.offeredSessionTypeIds];

		allowedProviders.set([], undefined);
		offered.push(picker.offeredSessionTypeIds);
		allowedProviders.set(['creation'], undefined);
		offered.push(picker.offeredSessionTypeIds);

		assert.deepStrictEqual(offered, [[sandbox.sessionType.id], [], [sandbox.sessionType.id]]);
	});

	test('uses provider initialization metadata before models are discovered', () => {
		const chatSessionsService = new class extends mock<IChatSessionsService>() {
			override getChatSessionContribution(type: string): ResolvedChatSessionsExtensionPoint | undefined {
				return type === SessionType.AgentHostCodex
					? { type, name: type, displayName: 'Codex', description: '', icon: Codicon.openai }
					: undefined;
			}
			override requiresCopilotSignInForSessionType(): boolean { return false; }
			override supportsAutoModelForSessionType(): boolean { return false; }
			override requiresCustomModelsForSessionType(): boolean { return true; }
		}();
		const isCodexDisabled = (entitlement: ChatEntitlement, canInitializeWithoutGitHub: boolean): boolean | undefined => {
			management.setSessionTypesForFolder(folder, [
				sessionType('local', 'local', 'Local'),
				sessionType('agent-host', 'codex', 'Codex', SessionType.AgentHostCodex, canInitializeWithoutGitHub),
			]);
			session.set(createFakeSession('local', 'local', folder), undefined);
			let codexDisabled: boolean | undefined;
			const actionWidgetService = new class extends mock<IActionWidgetService>() {
				override show<T>(_user: string, _supportsPreview: boolean, items: readonly IActionListItem<T>[]): void {
					const codex = items.find(item => item.label === 'Codex');
					assert.ok(codex);
					codexDisabled = codex.disabled;
				}
			}();
			const chatEntitlementService = new class extends mock<IChatEntitlementService>() {
				override readonly entitlement = entitlement;
				override readonly anonymous = false;
				override readonly clientByokEnabled = false;
			}();
			const picker = createPicker(disposables, session, management, storage, undefined, actionWidgetService, [], {
				chatSessionsService,
				chatEntitlementService,
			});
			picker.render(document.createElement('div'));
			picker.showPicker();
			return codexDisabled;
		};

		assert.deepStrictEqual({
			copilotFree: isCodexDisabled(ChatEntitlement.Free, false),
			providerAuthenticated: isCodexDisabled(ChatEntitlement.Unknown, true),
			signedOut: isCodexDisabled(ChatEntitlement.Unknown, false),
			unresolved: isCodexDisabled(ChatEntitlement.Unresolved, false),
		}, {
			copilotFree: false,
			providerAuthenticated: false,
			signedOut: false,
			unresolved: false,
		});
	});

	suite('peer-chat mode', () => {
		const copilot = sessionType('agent-host', 'copilotcli', 'Copilot');
		const claude = sessionType('agent-host', 'claude', 'Claude', SessionType.AgentHostClaude);
		const harnessTypes = new Map([['copilot', copilot.sessionType], ['claude', claude.sessionType]]);
		const provider = upcastPartial<ISessionsProvider>({ id: 'agent-host', label: 'Agent Host', sessionTypes: [copilot.sessionType, claude.sessionType], getHarnessSessionType: harness => harnessTypes.get(harness) });

		function peerSession(harnesses: readonly string[] | undefined): ISession {
			return {
				providerId: 'agent-host',
				sessionType: 'copilotcli',
				harness: 'copilot',
				status: constObservable(SessionStatus.Completed),
				workspace: constObservable(undefined),
				capabilities: constObservable({ supportsMultipleChats: true, ...(harnesses ? { supportsChatHarnesses: harnesses } : {}) }),
			} as unknown as ISession;
		}

		function createPeerPicker(chat: ISettableObservable<IChat | undefined>, selected: string[], actionWidgetService?: Partial<IActionWidgetService>, services: ITestPickerServices = {}) {
			return createPicker(disposables, session, management, storage, {
				peerChat: { chat, selectHarness: async harness => { selected.push(harness); } },
			}, actionWidgetService, [], { providers: [provider], ...services });
		}

		test('offers the session\'s chat harnesses, shows the chat\'s, and hands a pick to the composer without persisting it', () => {
			management.setSessionTypesForFolder(folder, [sessionType('other', 'cloud', 'Cloud')]);
			const draft = observableValue<IChat | undefined>('draft', { harness: 'claude' } as IChat);
			const selected: string[] = [];
			session.set(peerSession(['copilot', 'claude']), undefined);
			const picker = createPeerPicker(draft, selected);
			const container = document.createElement('div');
			picker.render(container);
			const offered = { types: picker.offeredSessionTypeIds, pick: picker.selectedPick, modelTarget: picker.modelTargetChatSessionType.get(), visible: picker.isVisible.get() };

			picker.pick({ providerId: 'agent-host', sessionTypeId: 'copilotcli' });
			const stored = storage.get('sessions.userSelectedSessionType', StorageScope.PROFILE);
			draft.set({} as IChat, undefined);
			const afterSwitch = picker.selectedPick;
			draft.set(undefined, undefined);
			const sent = { visible: picker.isVisible.get(), hidden: container.querySelector('.action-label')?.classList.contains('hidden') };

			assert.deepStrictEqual({ offered, selected, stored, afterSwitch, sent }, {
				offered: { types: ['copilotcli', 'claude'], pick: { providerId: 'agent-host', sessionTypeId: 'claude' }, modelTarget: SessionType.AgentHostClaude, visible: true },
				selected: ['copilot'],
				stored: undefined,
				afterSwitch: { providerId: 'agent-host', sessionTypeId: 'copilotcli' },
				sent: { visible: false, hidden: true },
			});
		});

		test('names itself the harness picker for a new chat, while the new-session view keeps its labels', () => {
			const labels = (peer: boolean) => {
				let widgetLabel: string | undefined;
				const actionWidgetService = new class extends mock<IActionWidgetService>() {
					override readonly isVisible = false;
					override show<T>(_user: string, _supportsPreview: boolean, _items: readonly IActionListItem<T>[], _delegate: IActionListDelegate<T>, _anchor: unknown, _container: unknown, _buttons: unknown, accessibilityProvider?: { getWidgetAriaLabel(): string }): void {
						widgetLabel = accessibilityProvider?.getWidgetAriaLabel();
					}
				}();
				let picker: TestSessionTypePicker;
				if (peer) {
					session.set(peerSession(['copilot', 'claude']), undefined);
					picker = createPeerPicker(observableValue<IChat | undefined>('draft', { harness: 'claude' } as IChat), [], actionWidgetService);
				} else {
					management.setSessionTypesForFolder(folder, [copilot, claude]);
					const newSession = observableValue<ISession | undefined>('newSession', createFakeSession('agent-host', 'claude', folder));
					picker = createPicker(disposables, newSession, management, storage, undefined, actionWidgetService);
				}
				const container = document.createElement('div');
				picker.render(container);
				picker.showPicker();
				return { trigger: container.querySelector('.action-label')?.getAttribute('aria-label'), widget: widgetLabel };
			};
			assert.deepStrictEqual({ peer: labels(true), newSession: labels(false) }, {
				peer: { trigger: 'Pick Harness for New Chat, Claude', widget: 'Harness for New Chat' },
				newSession: { trigger: 'Pick Session Type, Claude', widget: 'Session Type' },
			});
		});

		test('stays hidden while the session offers no choice of harness', () => {
			const draft = observableValue<IChat | undefined>('draft', {} as IChat);
			const visible = (harnesses: readonly string[] | undefined) => {
				session.set(peerSession(harnesses), undefined);
				const picker = createPeerPicker(draft, []);
				picker.render(document.createElement('div'));
				return picker.isVisible.get();
			};
			assert.deepStrictEqual([visible(undefined), visible(['copilot']), visible(['copilot', 'claude'])], [false, false, true]);
		});

		test('hides the whole peer-chat picker when harness selection does not apply and restores it when choices return', () => {
			management.setSessionTypesForFolder(folder, [copilot, claude]);
			const draft = observableValue<IChat | undefined>('draft', {} as IChat);
			const picker = createPeerPicker(draft, []);
			const container = dom.append(document.body, dom.$('.monaco-workbench.agent-sessions-workbench'));
			disposables.add(toDisposable(() => container.remove()));
			const widget = dom.append(container, dom.$('.new-chat-widget-container'));
			const row = dom.append(widget, dom.$('.new-chat-session-options'));
			picker.render(row, { className: 'sessions-chat-session-type-picker' });
			const slot = row.querySelector<HTMLElement>('.sessions-chat-picker-slot')!;
			const trigger = slot.querySelector<HTMLElement>('.action-label')!;
			const readState = () => ({
				slotVisible: slot.checkVisibility(),
				triggerVisible: trigger.checkVisibility(),
				interactive: picker.isVisible.get(),
				label: trigger.querySelector('.sessions-chat-dropdown-label')?.textContent ?? null,
			});
			const states = [];
			for (const harnesses of [undefined, ['copilot'], ['copilot', 'claude'], ['copilot'], ['copilot', 'claude']]) {
				session.set({
					...peerSession(harnesses),
					workspace: createFakeSession('agent-host', 'copilotcli', folder).workspace,
				}, undefined);
				states.push(readState());
			}
			draft.set(undefined, undefined);
			states.push(readState());
			draft.set({ harness: 'claude' } as IChat, undefined);
			states.push(readState());
			assert.deepStrictEqual(states, [
				{ slotVisible: false, triggerVisible: false, interactive: false, label: null },
				{ slotVisible: false, triggerVisible: false, interactive: false, label: null },
				{ slotVisible: true, triggerVisible: true, interactive: true, label: 'Copilot' },
				{ slotVisible: false, triggerVisible: false, interactive: false, label: null },
				{ slotVisible: true, triggerVisible: true, interactive: true, label: 'Copilot' },
				{ slotVisible: false, triggerVisible: false, interactive: false, label: null },
				{ slotVisible: true, triggerVisible: true, interactive: true, label: 'Claude' },
			]);
		});

		test('describes a harness that is not available', () => {
			const chatSessionsService = new class extends mock<IChatSessionsService>() {
				override getChatSessionContribution(type: string): ResolvedChatSessionsExtensionPoint | undefined {
					return { type, name: type, displayName: type, description: '', icon: Codicon.copilot };
				}
				override requiresCopilotSignInForSessionType(): boolean { return false; }
				override supportsAutoModelForSessionType(): boolean { return false; }
				override requiresCustomModelsForSessionType(): boolean { return true; }
			}();
			let items: readonly IActionListItem<unknown>[] = [];
			const actionWidgetService = new class extends mock<IActionWidgetService>() {
				override show<T>(_user: string, _supportsPreview: boolean, shown: readonly IActionListItem<T>[]): void {
					items = shown;
				}
			}();
			session.set(peerSession(['copilot', 'claude']), undefined);
			// Signed out without models: a harness that cannot set itself up is not available.
			const chatEntitlementService = new class extends mock<IChatEntitlementService>() {
				override readonly entitlement = ChatEntitlement.Unknown;
				override readonly anonymous = false;
				override readonly clientByokEnabled = false;
			}();
			const picker = createPeerPicker(observableValue<IChat | undefined>('draft', {} as IChat), [], actionWidgetService, { chatSessionsService, chatEntitlementService });
			picker.render(document.createElement('div'));
			picker.showPicker();
			const claudeItem = items.find(item => item.label === 'Claude');

			assert.deepStrictEqual({ disabled: claudeItem?.disabled, hasDescription: !!claudeItem?.description }, { disabled: true, hasDescription: true });
		});
	});

	test('preferred session type is the first one and follows session-type changes', () => {
		management.setSessionTypes([
			sessionType('local-1', 'local', 'Local'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
		]);
		const picker = createPicker(disposables, session, management, storage);

		assert.deepStrictEqual(picker.getPreferredSessionType(folder), { providerId: 'local-1', sessionTypeId: 'local' });

		// A late-registering provider prepends a new type → preferred follows it.
		management.setSessionTypes([
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
			sessionType('local-1', 'local', 'Local'),
		]);

		assert.deepStrictEqual(picker.getPreferredSessionType(folder), { providerId: 'copilot', sessionTypeId: 'copilot-cli' });
	});

	test('user picked session type is persisted and survives reload', () => {
		management.setSessionTypes([
			sessionType('local-1', 'local', 'Local'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
		]);
		const picker = createPicker(disposables, session, management, storage);

		// No explicit pick yet.
		assert.strictEqual(picker.getUserPickedSessionType(), undefined);

		picker.pick({ providerId: 'copilot', sessionTypeId: 'copilot-cli' });
		assert.deepStrictEqual(picker.getUserPickedSessionType(), { providerId: 'copilot', sessionTypeId: 'copilot-cli' });

		// Simulate a reload: a fresh picker reading the same storage restores the pick.
		const reloaded = createPicker(disposables, observableValue<ISession | undefined>('session2', undefined), management, storage);
		assert.deepStrictEqual(reloaded.getUserPickedSessionType(), { providerId: 'copilot', sessionTypeId: 'copilot-cli' });
		assert.deepStrictEqual(reloaded.selectedPick, { providerId: 'copilot', sessionTypeId: 'copilot-cli' } as IPreferredSessionType);
	});

	test('observing an active session does not overwrite the user pick', () => {
		management.setSessionTypes([
			sessionType('local-1', 'local', 'Local'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
		]);
		const picker = createPicker(disposables, session, management, storage);

		picker.pick({ providerId: 'copilot', sessionTypeId: 'copilot-cli' });

		// An active session of a different type becomes current.
		session.set(createFakeSession('local-1', 'local', folder), undefined);

		// The in-memory display reflects the active session, but the stored
		// user pick is untouched (only an explicit pick changes it).
		assert.deepStrictEqual(picker.selectedPick, { providerId: 'local-1', sessionTypeId: 'local' });
		assert.deepStrictEqual(picker.getUserPickedSessionType(), { providerId: 'copilot', sessionTypeId: 'copilot-cli' });
	});

	test('a draft never displays a harness the picker no longer offers', () => {
		// The extension-host Copilot CLI stops being advertised, leaving only the
		// agent host's entry, which shares the 'copilotcli' session type id.
		management.setSessionTypes([sessionType('local-agent-host', 'copilotcli', 'Copilot')]);
		const picker = createPicker(disposables, session, management, storage);

		// A draft left over from before the harness was hidden.
		session.set(createFakeSession('copilot', 'copilotcli', folder), undefined);

		assert.deepStrictEqual(picker.selectedPick, { providerId: 'local-agent-host', sessionTypeId: 'copilotcli' });
	});

	test('a committed session keeps displaying the harness it runs on', () => {
		management.setSessionTypes([sessionType('local-agent-host', 'copilotcli', 'Copilot')]);
		const picker = createPicker(disposables, session, management, storage);

		// An already-created extension-host session reports the truth about
		// itself, even though its harness is no longer offered for new sessions.
		session.set(createFakeSession('copilot', 'copilotcli', folder, SessionStatus.Completed), undefined);

		assert.deepStrictEqual(picker.selectedPick, { providerId: 'copilot', sessionTypeId: 'copilotcli' });
	});

	test('retains a committed backend label and model target without offering it for new sessions', () => {
		const cloud = sessionType('cloud', 'cloud', 'Cloud');
		const backend = sessionType('agenthost-environment', 'copilot', 'GitHub Copilot', 'remote-environment-copilot');
		management.setQuickChatSessionTypes([cloud]);
		const picker = createPicker(disposables, session, management, storage, undefined, undefined, [], {
			providers: [upcastPartial<ISessionsProvider>({
				id: backend.providerId, sessionTypes: [backend.sessionType],
			})],
		});
		session.set(upcastPartial<ISession>({
			providerId: backend.providerId,
			sessionType: backend.sessionType.id,
			status: constObservable(SessionStatus.Completed),
			isQuickChat: constObservable(true),
		}), undefined);
		const container = document.createElement('div');
		picker.render(container);
		assert.deepStrictEqual({
			offered: picker.offeredSessionTypeIds,
			selected: picker.selectedPick,
			modelTarget: picker.modelTargetChatSessionType.get(),
			label: container.querySelector('.sessions-chat-dropdown-label')?.textContent,
		}, {
			offered: ['cloud'],
			selected: { providerId: backend.providerId, sessionTypeId: backend.sessionType.id },
			modelTarget: 'remote-environment-copilot',
			label: 'GitHub Copilot',
		});
	});

	test('a stored pick for a hidden harness does not survive into an offering picker', () => {
		management.setSessionTypes([
			sessionType('local-agent-host', 'copilotcli', 'Copilot'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
		]);
		const picker = createPicker(disposables, session, management, storage);
		picker.pick({ providerId: 'copilot', sessionTypeId: 'copilot-cli' });

		// The extension-host entry disappears; a fresh picker must not restore it
		// as the selection just because storage still names it.
		management.setSessionTypes([sessionType('local-agent-host', 'copilotcli', 'Copilot')]);
		const reloaded = createPicker(disposables, observableValue<ISession | undefined>('session2', undefined), management, storage);
		reloaded.setFolderSource(observableValue<URI | undefined>('folder', folder));

		assert.deepStrictEqual({
			stored: reloaded.getUserPickedSessionType(),
			selected: reloaded.selectedPick,
		}, {
			stored: { providerId: 'copilot', sessionTypeId: 'copilot-cli' },
			selected: { providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
		});
	});

	test('disables the trigger when the selected workspace has only one session type', () => {
		management.setSessionTypes([
			sessionType('copilot', 'cloud', 'Cloud'),
		]);
		const picker = createPicker(disposables, session, management, storage);
		session.set(createFakeSession('copilot', 'cloud', folder), undefined);
		const container = document.createElement('div');
		picker.render(container);
		const trigger = container.querySelector<HTMLElement>('.action-label');
		const singleType = {
			hidden: trigger?.classList.contains('hidden'),
			disabled: trigger?.getAttribute('aria-disabled'),
			tabIndex: trigger?.tabIndex,
			label: trigger?.getAttribute('aria-label'),
		};

		management.setSessionTypes([
			sessionType('copilot', 'cloud', 'Cloud'),
			sessionType('local-agent-host', 'local', 'Local'),
		]);

		assert.deepStrictEqual({
			singleType,
			petPlatforms: picker.getChatPetPlatformElements().map(element => element.getAttribute('aria-label')),
			multipleTypes: {
				hidden: trigger?.classList.contains('hidden'),
				disabled: trigger?.getAttribute('aria-disabled'),
				tabIndex: trigger?.tabIndex,
				label: trigger?.getAttribute('aria-label'),
			},
		}, {
			singleType: {
				hidden: false,
				disabled: 'true',
				tabIndex: -1,
				label: 'Session Type, Cloud',
			},
			petPlatforms: ['Pick Session Type, Cloud'],
			multipleTypes: {
				hidden: false,
				disabled: 'false',
				tabIndex: 0,
				label: 'Pick Session Type, Cloud',
			},
		});
	});

	test('shows an additional workflow action without changing the selected session type', () => {
		management.setSessionTypes([sessionType('copilot', 'cloud', 'Copilot')]);
		let shownItems: readonly IActionListItem<unknown>[] = [];
		let selectAdditionalAction: (() => void) | undefined;
		const actionWidgetService = new class extends mock<IActionWidgetService>() {
			override isVisible = false;
			override hide(): void { }
			override show<T>(_user: string, _supportsPreview: boolean, items: readonly IActionListItem<T>[], delegate: IActionListDelegate<T>): void {
				shownItems = items;
				const actionItem = items.find(item => item.item && (item.item as { kind?: string }).kind === 'additionalAction');
				selectAdditionalAction = actionItem?.item ? () => void delegate.onSelect(actionItem.item!) : undefined;
			}
		};
		let runCount = 0;
		const infoAction = disposables.add(new Action('test.info', 'Info'));
		const picker = createPicker(disposables, session, management, storage, {
			additionalAction: {
				id: 'test.runMultiple',
				label: 'Run and Compare Agents...',
				description: 'Run isolated attempts, then compare them.',
				icon: Codicon.diffMultiple,
				infoAction,
				isVisible: () => true,
				run: () => runCount++,
			},
		}, actionWidgetService);
		session.set(createFakeSession('copilot', 'cloud', folder), undefined);
		const container = document.createElement('div');
		picker.render(container);
		const trigger = container.querySelector<HTMLElement>('.action-label');

		picker.showPicker();
		selectAdditionalAction?.();

		assert.deepStrictEqual({
			triggerDisabled: trigger?.getAttribute('aria-disabled'),
			items: shownItems.map(item => ({
				kind: item.kind,
				label: item.label,
				icon: item.group?.icon?.id,
				toolbarActions: item.toolbarActions?.map(action => action.id),
			})),
			runCount,
			selected: picker.selectedPick,
			stored: picker.getUserPickedSessionType(),
		}, {
			triggerDisabled: 'false',
			items: [
				{ kind: ActionListItemKind.Action, label: 'Copilot', icon: 'terminal', toolbarActions: undefined },
				{ kind: ActionListItemKind.Separator, label: '', icon: undefined, toolbarActions: undefined },
				{ kind: ActionListItemKind.Action, label: 'Run and Compare Agents...', icon: 'diff-multiple', toolbarActions: ['test.info'] },
			],
			runCount: 1,
			selected: { providerId: 'copilot', sessionTypeId: 'cloud' },
			stored: undefined,
		});
	});

	test('re-selecting the default (first) session type clears the stored pick', () => {
		management.setSessionTypes([
			sessionType('local-1', 'local', 'Local'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
		]);
		const picker = createPicker(disposables, session, management, storage);

		// The picker reflects the active session's folder types (the picker is
		// always shown with an in-flight draft session in the composer).
		session.set(createFakeSession('local-1', 'local', folder), undefined);

		// Pick a non-default type → stored.
		picker.pick({ providerId: 'copilot', sessionTypeId: 'copilot-cli' });
		assert.deepStrictEqual(picker.getUserPickedSessionType(), { providerId: 'copilot', sessionTypeId: 'copilot-cli' });

		// Switch back to the default (first) type → stored pick is cleared.
		picker.pick({ providerId: 'local-1', sessionTypeId: 'local' });
		assert.strictEqual(picker.getUserPickedSessionType(), undefined);
	});

	test('explicit pick is persisted even when the visible pick is unchanged', () => {
		management.setSessionTypes([
			sessionType('local-1', 'local', 'Local'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
		]);
		const picker = createPicker(disposables, session, management, storage);

		// An active session of a non-default type is current, so the visible
		// pick reflects it even though nothing has been stored yet.
		session.set(createFakeSession('copilot', 'copilot-cli', folder), undefined);
		assert.deepStrictEqual(picker.selectedPick, { providerId: 'copilot', sessionTypeId: 'copilot-cli' });
		assert.strictEqual(picker.getUserPickedSessionType(), undefined);

		// Explicitly picking that same (already-visible) non-default type still
		// persists the preference.
		picker.pick({ providerId: 'copilot', sessionTypeId: 'copilot-cli' });
		assert.deepStrictEqual(picker.getUserPickedSessionType(), { providerId: 'copilot', sessionTypeId: 'copilot-cli' });

		// Explicitly picking the (already-visible) default type clears it again.
		session.set(createFakeSession('local-1', 'local', folder), undefined);
		picker.pick({ providerId: 'local-1', sessionTypeId: 'local' });
		assert.strictEqual(picker.getUserPickedSessionType(), undefined);
	});

	test('persistSelection false never mutates the shared New Session preference', () => {
		management.setSessionTypes([
			sessionType('local-1', 'local', 'Local'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
			sessionType('anthropic', 'claude', 'Claude'),
		]);

		// The New Session composer stored an explicit, non-default preference.
		const shared = createPicker(disposables, session, management, storage);
		shared.pick({ providerId: 'copilot', sessionTypeId: 'copilot-cli' });
		assert.deepStrictEqual(shared.getUserPickedSessionType(), { providerId: 'copilot', sessionTypeId: 'copilot-cli' });

		// The automations dialog picker still reads that stored preference to seed
		// a sensible default, but must never write or clear it.
		const scopedSession = observableValue<ISession | undefined>('scoped', undefined);
		const scoped = createPicker(disposables, scopedSession, management, storage, { persistSelection: false });
		assert.deepStrictEqual(scoped.getUserPickedSessionType(), { providerId: 'copilot', sessionTypeId: 'copilot-cli' });
		// Give the scoped picker a folder so 'local' is its default type.
		scopedSession.set(createFakeSession('local-1', 'local', folder), undefined);

		// A different non-default pick would normally be written — it must not be.
		scoped.pick({ providerId: 'anthropic', sessionTypeId: 'claude' });
		assert.deepStrictEqual(shared.getUserPickedSessionType(), { providerId: 'copilot', sessionTypeId: 'copilot-cli' });

		// Picking the default type would normally clear the stored pick — it must not.
		scoped.pick({ providerId: 'local-1', sessionTypeId: 'local' });
		assert.deepStrictEqual(shared.getUserPickedSessionType(), { providerId: 'copilot', sessionTypeId: 'copilot-cli' });
	});

	test('onDidChangeSelectedPick fires when session types are advertised after the picker is created', () => {
		// No types advertised yet (e.g. the agent host has not connected).
		management.setSessionTypes([]);
		const picker = createPicker(disposables, session, management, storage);
		const folderObs = observableValue<URI | undefined>('folder', folder);
		picker.setFolderSource(folderObs);
		assert.strictEqual(picker.selectedPick, undefined);

		const fired: (IPreferredSessionType | undefined)[] = [];
		disposables.add(picker.onDidChangeSelectedPick(pick => fired.push(pick)));

		// A provider advertises its types late; the displayed default shifts on its
		// own (no explicit user pick), and consumers that cache the pick are notified.
		management.setSessionTypes([
			sessionType('local-1', 'local', 'Local'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
		]);

		assert.deepStrictEqual(picker.selectedPick, { providerId: 'local-1', sessionTypeId: 'local' });
		assert.deepStrictEqual(fired, [{ providerId: 'local-1', sessionTypeId: 'local' }]);
	});

	test('exposes the selected concrete model target reactively', () => {
		management.setSessionTypes([
			sessionType('local-1', 'local', 'Local'),
			sessionType('agent-host', 'copilotcli', 'Copilot CLI', 'agent-host-copilotcli'),
		]);
		const picker = createPicker(disposables, session, management, storage);
		const targets: (string | undefined)[] = [];
		disposables.add(autorun(reader => targets.push(picker.modelTargetChatSessionType.read(reader))));

		picker.setFolderSource(observableValue<URI | undefined>('folder', folder));
		picker.pick({ providerId: 'agent-host', sessionTypeId: 'copilotcli' });

		assert.deepStrictEqual(targets, [undefined, 'local', 'agent-host-copilotcli']);
	});

	test('a quick chat sources its types from the quick-chat list, not the folder list', () => {
		// Folder list is empty (workspace-less); quick-chat list drives defaults.
		management.setSessionTypes([]);
		management.setQuickChatSessionTypes([
			sessionType('local-1', 'local', 'Local'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
		]);
		const picker = createPicker(disposables, session, management, storage);

		session.set(createFakeQuickChatSession('local-1', 'local'), undefined);

		// Picking the first quick-chat type is "the default" → stored pick cleared.
		// (Were the picker still folder-sourced, the empty folder list would make
		// nothing the default and this would persist instead.)
		picker.pick({ providerId: 'local-1', sessionTypeId: 'local' });
		assert.strictEqual(picker.getUserPickedSessionType(), undefined);

		// Picking a non-first quick-chat type is stored.
		picker.pick({ providerId: 'copilot', sessionTypeId: 'copilot-cli' });
		assert.deepStrictEqual(picker.getUserPickedSessionType(), { providerId: 'copilot', sessionTypeId: 'copilot-cli' });
	});

	test('offers Cloud alongside local quick-chat harnesses and updates when it is withdrawn', () => {
		const localTypes = [
			sessionType('agent-host', 'copilotcli', 'Copilot'),
			sessionType('agent-host', 'claude', 'Claude'),
			sessionType('agent-host', 'codex', 'Codex'),
		];
		management.setQuickChatSessionTypes([...localTypes, sessionType('default-copilot', 'copilot-cloud-agent', 'Cloud')]);
		const picker = createPicker(disposables, session, management, storage);
		session.set(createFakeQuickChatSession('agent-host', 'copilotcli'), undefined);
		const offered = picker.offeredSessionTypeIds;

		picker.pick({ providerId: 'default-copilot', sessionTypeId: 'copilot-cloud-agent' });
		const chosen = picker.selectedPick;
		management.setQuickChatSessionTypes(localTypes);

		assert.deepStrictEqual({ offered, chosen, remaining: picker.offeredSessionTypeIds, fallback: picker.selectedPick }, {
			offered: ['copilotcli', 'claude', 'codex', 'copilot-cloud-agent'],
			chosen: { providerId: 'default-copilot', sessionTypeId: 'copilot-cloud-agent' },
			remaining: ['copilotcli', 'claude', 'codex'],
			fallback: { providerId: 'agent-host', sessionTypeId: 'copilotcli' },
		});
	});

	test('folder-driven quick-chat mode preserves an unavailable saved target through late discovery', () => {
		const saved = { providerId: 'agent-host', sessionTypeId: 'copilotcli' };
		management.setQuickChatSessionTypes([
			sessionType('fallback', 'fallback', 'Fallback'),
		]);
		const picker = createPicker(disposables, session, management, storage, { persistSelection: false });
		picker.setFolderSource(observableValue<URI | undefined>('folder', undefined), {
			initialPick: saved,
			preserveUnavailableInitialPick: true,
		});
		picker.setQuickChatSource(observableValue('quickChat', true));

		const beforeDiscovery = picker.selectedPick;
		management.setQuickChatSessionTypes([
			sessionType('fallback', 'fallback', 'Fallback'),
			sessionType('agent-host', 'copilotcli', 'Copilot CLI'),
		]);

		assert.deepStrictEqual({
			beforeDiscovery,
			afterDiscovery: picker.selectedPick,
		}, {
			beforeDiscovery: saved,
			afterDiscovery: saved,
		});
	});

	test('folder-driven quick-chat mode keeps an available non-default initial pick', () => {
		const proposed = { providerId: 'agent-host', sessionTypeId: 'copilotcli' };
		management.setQuickChatSessionTypes([
			sessionType('fallback', 'fallback', 'Fallback'),
			sessionType('agent-host', 'copilotcli', 'Copilot CLI'),
		]);
		const picker = createPicker(disposables, session, management, storage, { persistSelection: false });

		picker.setQuickChatSource(observableValue('quickChat', true));
		picker.setFolderSource(observableValue<URI | undefined>('folder', undefined), {
			initialPick: proposed,
		});

		assert.deepStrictEqual(picker.selectedPick, proposed);
	});

	test('quick-chat mode concretizes a provider-less legacy workspace pick', () => {
		const type = sessionType('agent-host', 'copilotcli', 'Copilot CLI');
		management.setSessionTypesForFolder(folder, [type]);
		management.setQuickChatSessionTypes([type]);
		const picker = createPicker(disposables, session, management, storage, { persistSelection: false });
		picker.setFolderSource(observableValue<URI | undefined>('folder', folder), {
			initialPick: { sessionTypeId: 'copilotcli' },
			preserveUnavailableInitialPick: true,
		});
		const quickChat = observableValue('quickChat', false);
		picker.setQuickChatSource(quickChat);
		const workspacePick = picker.selectedPick;

		quickChat.set(true, undefined);

		assert.deepStrictEqual({
			workspacePick,
			quickChatPick: picker.selectedPick,
		}, {
			workspacePick: { sessionTypeId: 'copilotcli' },
			quickChatPick: { providerId: 'agent-host', sessionTypeId: 'copilotcli' },
		});
	});

	test('folder-driven mode ignores the active session and defaults to the folder preferred type', () => {
		const folderA = URI.file('/a');
		management.setSessionTypesForFolder(folderA, [
			sessionType('local-1', 'local', 'Local'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
		]);
		const picker = createPicker(disposables, session, management, storage);

		// An active session of a specific type is present...
		session.set(createFakeSession('copilot', 'copilot-cli', folderA), undefined);

		// ...but switching to folder-driven mode makes the folder authoritative,
		// so the display defaults to the folder's preferred (first) type.
		picker.setFolderSource(observableValue<URI | undefined>('folder', folderA));

		assert.deepStrictEqual(picker.selectedPick, { providerId: 'local-1', sessionTypeId: 'local' });
	});

	test('offers and preserves harness choices before selecting and after clearing a workspace', () => {
		const copilot = sessionType('local', 'copilot', 'Copilot');
		const claude = sessionType('local', 'claude', 'Claude');
		const remote = sessionType('remote', 'remote', 'Remote');
		management.setSessionTypes([copilot, claude, remote]);
		management.setSessionTypesForFolder(folder, [copilot, claude]);
		const selectedWorkspace = observableValue<URI | undefined>('selectedWorkspace', undefined);
		const picker = createPicker(disposables, session, management, storage);
		picker.setSessionWorkspaceFolderSource(selectedWorkspace);
		const container = document.createElement('div');
		picker.render(container);
		const snapshot = () => ({
			offered: picker.offeredSessionTypeIds,
			label: container.querySelector('.sessions-chat-dropdown-label')?.textContent,
			hidden: container.querySelector('.action-label')?.classList.contains('hidden'),
			pick: picker.selectedPick,
		});
		const beforeSelection = snapshot();
		picker.pick({ providerId: 'local', sessionTypeId: 'claude' });
		const chosenWithoutWorkspace = snapshot();
		selectedWorkspace.set(folder, undefined);
		session.set(createFakeSession('local', 'claude', folder), undefined);
		const withWorkspace = snapshot();
		selectedWorkspace.set(undefined, undefined);
		session.set(undefined, undefined);
		const afterClearing = snapshot();
		assert.deepStrictEqual({ beforeSelection, chosenWithoutWorkspace, withWorkspace, afterClearing }, {
			beforeSelection: { offered: ['copilot', 'claude', 'remote'], label: 'Copilot', hidden: false, pick: { providerId: 'local', sessionTypeId: 'copilot' } },
			chosenWithoutWorkspace: { offered: ['copilot', 'claude', 'remote'], label: 'Claude', hidden: false, pick: { providerId: 'local', sessionTypeId: 'claude' } },
			withWorkspace: { offered: ['copilot', 'claude'], label: 'Claude', hidden: false, pick: { providerId: 'local', sessionTypeId: 'claude' } },
			afterClearing: { offered: ['copilot', 'claude', 'remote'], label: 'Claude', hidden: false, pick: { providerId: 'local', sessionTypeId: 'claude' } },
		});
	});

	test('filters and refreshes harnesses offered before choosing a workspace', () => {
		management.setSessionTypes([
			sessionType('local', 'copilot', 'Copilot'),
			sessionType('remote', 'claude', 'Claude'),
		]);
		const allowedProviders = observableValue<readonly string[]>('availableHosts', ['local']);
		const picker = createPicker(disposables, session, management, storage, { allowedProviders });
		picker.setSessionWorkspaceFolderSource(constObservable(undefined));
		const offered = [picker.offeredSessionTypeIds];
		allowedProviders.set(['remote'], undefined);
		offered.push(picker.offeredSessionTypeIds);
		management.setSessionTypes([sessionType('remote', 'codex', 'Codex')]);
		offered.push(picker.offeredSessionTypeIds);
		assert.deepStrictEqual(offered, [['copilot'], ['claude'], ['codex']]);
	});

	test('session-driven mode uses the selected workspace for availability while displaying the draft type', () => {
		const localFolder = URI.file('/local/project');
		const cloudFolder = URI.parse('github-remote-file://github/owner/project/HEAD');
		management.setSessionTypesForFolder(localFolder, [
			sessionType('copilot', 'copilot-cli', 'Copilot'),
			sessionType('copilot', 'cloud', 'Cloud'),
		]);
		management.setSessionTypesForFolder(cloudFolder, [
			sessionType('copilot', 'cloud', 'Cloud'),
		]);
		const picker = createPicker(disposables, session, management, storage);
		picker.setSessionWorkspaceFolderSource(observableValue<URI | undefined>('selectedWorkspace', localFolder));

		session.set(createFakeSession('copilot', 'cloud', cloudFolder), undefined);

		assert.deepStrictEqual({
			selectedPick: picker.selectedPick,
			offeredSessionTypeIds: picker.offeredSessionTypeIds,
		}, {
			selectedPick: { providerId: 'copilot', sessionTypeId: 'cloud' },
			offeredSessionTypeIds: ['copilot-cli', 'cloud'],
		});
	});

	test('folder-driven mode seeds the provided initial pick', () => {
		const folderA = URI.file('/a');
		management.setSessionTypesForFolder(folderA, [
			sessionType('local-1', 'local', 'Local'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
		]);
		const picker = createPicker(disposables, session, management, storage);

		picker.setFolderSource(observableValue<URI | undefined>('folder', folderA), {
			initialPick: { providerId: 'copilot', sessionTypeId: 'copilot-cli' },
		});

		assert.deepStrictEqual(picker.selectedPick, { providerId: 'copilot', sessionTypeId: 'copilot-cli' });
	});

	test('folder-driven mode preserves an unavailable initial pick until its provider appears', () => {
		const folderA = URI.file('/a');
		management.setSessionTypesForFolder(folderA, [
			sessionType('local-1', 'local', 'Local'),
		]);
		const picker = createPicker(disposables, session, management, storage);

		picker.setFolderSource(observableValue<URI | undefined>('folder', folderA), {
			initialPick: { providerId: 'copilot', sessionTypeId: 'copilot-cli' },
			preserveUnavailableInitialPick: true,
		});
		assert.deepStrictEqual(picker.selectedPick, { providerId: 'copilot', sessionTypeId: 'copilot-cli' });

		management.setSessionTypesForFolder(folderA, [
			sessionType('local-1', 'local', 'Local'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
		]);

		assert.deepStrictEqual(picker.selectedPick, { providerId: 'copilot', sessionTypeId: 'copilot-cli' });
	});

	test('folder-driven mode can replace a pending pick when only one alternative is available', () => {
		const folderA = URI.file('/a');
		management.setSessionTypesForFolder(folderA, [
			sessionType('local-1', 'local', 'Local'),
		]);
		let pickerShown = false;
		const picker = createPicker(disposables, session, management, storage, undefined, {
			isVisible: false,
			hide: () => { },
			show: () => { pickerShown = true; },
		});
		picker.setFolderSource(observableValue<URI | undefined>('folder', folderA), {
			initialPick: { providerId: 'copilot', sessionTypeId: 'copilot-cli' },
			preserveUnavailableInitialPick: true,
		});
		picker.render(document.createElement('div'));

		picker.showPicker();

		assert.strictEqual(pickerShown, true);
	});

	test('folder-driven mode re-defaults when a folder change no longer serves the pick', () => {
		const folderA = URI.file('/a');
		const folderB = URI.file('/b');
		management.setSessionTypesForFolder(folderA, [
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
			sessionType('local-1', 'local', 'Local'),
		]);
		management.setSessionTypesForFolder(folderB, [
			sessionType('local-1', 'local', 'Local'),
		]);
		const picker = createPicker(disposables, session, management, storage);
		const folderObs = observableValue<URI | undefined>('folder', folderA);
		picker.setFolderSource(folderObs, { initialPick: { providerId: 'copilot', sessionTypeId: 'copilot-cli' } });

		// Folder B does not serve copilot-cli, so the pick re-defaults to B's preferred type.
		folderObs.set(folderB, undefined);

		assert.deepStrictEqual(picker.selectedPick, { providerId: 'local-1', sessionTypeId: 'local' });
	});

	test('folder-driven mode falls back to the stored user pick when served by the folder', () => {
		const folderA = URI.file('/a');
		management.setSessionTypesForFolder(folderA, [
			sessionType('local-1', 'local', 'Local'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
		]);

		// Store a non-default user preference.
		const seeding = createPicker(disposables, session, management, storage);
		seeding.pick({ providerId: 'copilot', sessionTypeId: 'copilot-cli' });

		// A fresh folder-driven picker with no initial pick restores that stored preference.
		const picker = createPicker(disposables, observableValue<ISession | undefined>('session2', undefined), management, storage);
		picker.setFolderSource(observableValue<URI | undefined>('folder', folderA));

		assert.deepStrictEqual(picker.selectedPick, { providerId: 'copilot', sessionTypeId: 'copilot-cli' });
	});

	test('folder-driven mode persists an explicit pick, clears on default, and fires the change event', () => {
		const folderA = URI.file('/a');
		management.setSessionTypesForFolder(folderA, [
			sessionType('local-1', 'local', 'Local'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
		]);
		const picker = createPicker(disposables, session, management, storage);
		picker.setFolderSource(observableValue<URI | undefined>('folder', folderA));

		const fired: (IPickedSessionType | undefined)[] = [];
		disposables.add(picker.onDidSelectSessionType(e => fired.push(e)));

		// A non-default type is stored; the folder's default (first) type clears it.
		picker.pick({ providerId: 'copilot', sessionTypeId: 'copilot-cli' });
		picker.pick({ providerId: 'local-1', sessionTypeId: 'local' });

		assert.deepStrictEqual({
			stored: picker.getUserPickedSessionType(),
			selected: picker.selectedPick,
			fired,
		}, {
			stored: undefined,
			selected: { providerId: 'local-1', sessionTypeId: 'local' },
			fired: [
				{ providerId: 'copilot', sessionTypeId: 'copilot-cli' },
				{ providerId: 'local-1', sessionTypeId: 'local' },
			],
		});
	});

	test('folder-driven mode has no selection until the folder resolves types', () => {
		const folderA = URI.file('/a');
		management.setSessionTypesForFolder(folderA, [
			sessionType('local-1', 'local', 'Local'),
		]);
		const picker = createPicker(disposables, session, management, storage);
		const folderObs = observableValue<URI | undefined>('folder', undefined);
		picker.setFolderSource(folderObs);

		// No folder -> no types -> no selection; selecting a folder resolves the default.
		const before = picker.selectedPick;
		folderObs.set(folderA, undefined);
		const after = picker.selectedPick;

		assert.deepStrictEqual({ before, after }, {
			before: undefined,
			after: { providerId: 'local-1', sessionTypeId: 'local' },
		});
	});

	test('folder-driven mode prefers the stored pick over the folder default when the initial pick is unavailable', () => {
		const folderA = URI.file('/a');
		management.setSessionTypesForFolder(folderA, [
			sessionType('local-1', 'local', 'Local'),
			sessionType('copilot', 'copilot-cli', 'Copilot CLI'),
		]);

		// Store copilot-cli (a non-default, folder-served preference).
		const seeding = createPicker(disposables, session, management, storage);
		seeding.pick({ providerId: 'copilot', sessionTypeId: 'copilot-cli' });

		// The initial pick is a type the folder does not serve, so it is dropped in
		// favor of the stored pick rather than the folder's preferred (first) type.
		const picker = createPicker(disposables, observableValue<ISession | undefined>('session2', undefined), management, storage);
		picker.setFolderSource(observableValue<URI | undefined>('folder', folderA), {
			initialPick: { providerId: 'local-agent-host', sessionTypeId: 'claude' },
		});

		assert.deepStrictEqual(picker.selectedPick, { providerId: 'copilot', sessionTypeId: 'copilot-cli' });
	});

	test('offers local harnesses for a selected cloud repository', () => {
		const repository = URI.from({ scheme: GITHUB_REMOTE_FILE_SCHEME, authority: 'github', path: '/microsoft/vscode/HEAD' });
		management.setSessionTypes([
			sessionType('cloud', 'cloud', 'Cloud'),
			sessionType('local', 'local', 'Local'),
			sessionType('remote', 'remote', 'Remote'),
		]);
		management.setSessionTypesForFolder(repository, [
			sessionType('cloud', 'cloud', 'Cloud'),
		]);
		const picker = createPicker(disposables, session, management, storage, undefined, undefined, ['local']);

		picker.setSessionWorkspaceFolderSource(observableValue<URI | undefined>('folder', repository));

		assert.deepStrictEqual(picker.offeredSessionTypeIds, ['cloud', 'local']);
	});

	test('prepares a session type before changing the selection', async () => {
		const prepared: IPickedSessionType[] = [];
		let allowSelection = false;
		const picker = createPicker(disposables, session, management, storage, {
			prepareSessionTypeSelection: async pick => {
				prepared.push(pick);
				return allowSelection;
			},
		});
		const fired: IPickedSessionType[] = [];
		disposables.add(picker.onDidSelectSessionType(pick => {
			if (pick) {
				fired.push(pick);
			}
		}));
		const pick = { providerId: 'local', sessionTypeId: 'local' };

		await picker.prepareAndPick(pick);
		allowSelection = true;
		await picker.prepareAndPick(pick);

		assert.deepStrictEqual({
			prepared,
			fired,
			selected: picker.selectedPick,
		}, {
			prepared: [pick, pick],
			fired: [pick],
			selected: pick,
		});
	});

	test('preserves the user selection when preparation recomputes the same pick', async () => {
		const folder = URI.file('/local');
		const cloudSession = createFakeSession('cloud', 'cloud', URI.parse('github-remote-file://github/microsoft/vscode/HEAD'));
		session.set(cloudSession, undefined);
		management.setSessionTypes([
			sessionType('cloud', 'cloud', 'Cloud'),
			sessionType('local', 'local', 'Local'),
		]);
		const picker = createPicker(disposables, session, management, storage, {
			prepareSessionTypeSelection: async () => {
				management.setSessionTypesForFolder(folder, [
					sessionType('local', 'local', 'Local'),
				]);
				return true;
			},
		});
		const fired: IPickedSessionType[] = [];
		disposables.add(picker.onDidSelectSessionType(pick => {
			if (pick) {
				fired.push(pick);
			}
		}));
		const pick = { providerId: 'local', sessionTypeId: 'local' };

		await picker.prepareAndPick(pick);
		management.setSessionTypes([
			sessionType('cloud', 'cloud', 'Cloud'),
			sessionType('local', 'local', 'Local'),
		]);

		assert.deepStrictEqual({ fired, selected: picker.selectedPick }, { fired: [pick], selected: pick });
	});
});
