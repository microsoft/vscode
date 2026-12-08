/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IListAccessibilityProvider } from '../../../../../../../base/browser/ui/list/listWidget.js';
import { DeferredPromise, timeout } from '../../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { constObservable, IObservable, observableValue } from '../../../../../../../base/common/observable.js';
import Severity from '../../../../../../../base/common/severity.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../../../platform/actions/common/actions.js';
import { IActionViewItemFactory, IActionViewItemService } from '../../../../../../../platform/actions/browser/actionViewItemService.js';
import { toAction } from '../../../../../../../base/common/actions.js';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { ActionListItemKind, IActionListDelegate, IActionListItem, IActionListOptions } from '../../../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetService } from '../../../../../../../platform/actionWidget/browser/actionWidget.js';
import { AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID, AGENT_HOST_CREATE_BRANCH_CHANGESET_OPERATION_ID } from '../../../../../../../platform/agentHost/common/agentHostChangesetOperationService.js';
import { checkoutOperationDirtyWorkingTreeErrorData } from '../../../../../../../platform/agentHost/common/meta/agentCheckoutOperationMeta.js';
import { SessionConfigKey } from '../../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { JsonRpcErrorCodes, ProtocolError } from '../../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { ResolveSessionConfigResult, SessionConfigPropertySchema, SessionConfigValueItem } from '../../../../../../../platform/agentHost/common/state/protocol/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IProductService } from '../../../../../../../platform/product/common/productService.js';
import { IUriIdentityService } from '../../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { extUri, extUriIgnorePathCase } from '../../../../../../../base/common/resources.js';
import { SESSIONS_WORKSPACES_ENABLED_SETTING } from '../../../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { Context } from '../../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../../../platform/contextkey/common/contextkey.js';
import { IDialogService, type IPrompt, type IPromptResult } from '../../../../../../../platform/dialogs/common/dialogs.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../../platform/hover/test/browser/nullHoverService.js';
import { IKeybindingService } from '../../../../../../../platform/keybinding/common/keybinding.js';
import { MockKeybindingService } from '../../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ISessionInputPickerVisibility, SessionInputPickerVisibility } from '../../../../../../../workbench/contrib/sessions/common/sessionPickerVisibility.js';
import { INotificationService } from '../../../../../../../platform/notification/common/notification.js';
import { IInputBox, IInputOptions, IPickOptions, IQuickInputService, IQuickPickItem, QuickPickInput, QuickInputHideReason } from '../../../../../../../platform/quickinput/common/quickInput.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IStorageService } from '../../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IView } from '../../../../../../../workbench/common/views.js';
import { ChatContextKeys } from '../../../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IViewsService } from '../../../../../../../workbench/services/views/common/viewsService.js';
import { IWorkbenchLayoutService } from '../../../../../../../workbench/services/layout/browser/layoutService.js';
import { IAgentWorkbenchLayoutService } from '../../../../../../browser/workbench.js';
import { AgentWorkbenchLayout, ISessionsHostLayoutService } from '../../../../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { Menus } from '../../../../../../../workbench/contrib/sessions/browser/menus.js';
import { IAgentHostSessionsProvider, LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IsQuickChatSessionContext, SessionIdContext, SessionUsesExperimentalComposerLayoutContext } from '../../../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { DevContainerWorktreeEnabledSettingId } from '../../../../../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { devContainerSamples, devContainerSampleUri } from '../../../../../../../platform/agentHost/common/devContainerSamples.js';
import { ISessionChangesService } from '../../../../../../../workbench/contrib/sessionChanges/browser/sessionChangesService.js';
import { CHANGES_VIEW_ID } from '../../../../../../../workbench/contrib/sessions/common/changes.js';
import { ISessionsProvidersService } from '../../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsService } from '../../../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IChat, ISession, ISessionChangeset, ISessionChangesetOperationTarget, ISessionWorkspace, SessionChangesetOperationScope, SessionChangesetOperationStatus, SessionRepositoryKind, UNCOMMITTED_CHANGES_CHANGESET_ID } from '../../../../../../../workbench/services/sessions/common/session.js';
import { ISessionsProvider } from '../../../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { AgentHostSessionConfigPicker, MobileAgentHostSessionConfigPicker, AgentHostSessionConfigPickerContribution, PickerActionViewItem } from '../../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostSessionConfigPicker.js';
import { IConfigPickerItem } from '../../../../../../../workbench/contrib/sessions/browser/newSessionInputPresentation.js';
import { IChatViewFactory } from '../../../../../../../workbench/contrib/sessions/browser/chatViewFactory.js';
import { worktreeSuggestionInputPresentation } from '../../../../../../../workbench/contrib/sessions/browser/worktreeSuggestion/worktreeSuggestionInputPresentation.js';
import { getWindow } from '../../../../../../../base/browser/dom.js';
import { createStyleSheet } from '../../../../../../../base/browser/domStylesheets.js';
import { workbenchInstantiationService } from '../../../../../../../workbench/test/browser/workbenchTestServices.js';
import { ENVIRONMENT_PICKER_SETTING } from '../../../../../../../workbench/contrib/sessions/common/chatConstants.js';
import { IWorktreeSuggestionService } from '../../../../../../../workbench/contrib/sessions/browser/worktreeSuggestion/worktreeSuggestionService.js';
import { NullWorktreeSuggestionService, TestWorktreeSuggestionService } from '../../../../../../../workbench/contrib/sessions/test/browser/worktreeSuggestion/worktreeSuggestionTestUtils.js';
import { WorktreeSuggestionVariant } from '../../../../../../../workbench/contrib/sessions/common/worktreeSuggestion.js';
import '../../../../../../../workbench/contrib/sessions/browser/chat/media/chatWidget.css';
// The actions and menu items of the pickers, which the tests of their placement read, as the workbench registers them
import '../../../browser/agentHostSessionConfigPicker.contribution.js';
import { InSessionHostScopeContext, ISessionHost, ISessionHostService } from '../../../../../../../workbench/services/sessions/browser/sessionHost.js';
import { ITestSessionWithChat, testChatSourceOf, testGridPanes } from '../../../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { IChatSessionFileChange2 } from '../../../../../../../workbench/common/chatSessionFileChange.js';

const SESSION_ID = 'local-agent-host:s1';
const SESSION_RESOURCE = URI.parse('agent-session:/s1');

class TestQuickInputService extends mock<IQuickInputService>() {
	override createInputBox(): IInputBox {
		return new class extends mock<IInputBox>() {
			override readonly onDidHide = Event.None;
			override show(): void { }
			override dispose(): void { }
		}();
	}

	override async input(): Promise<string | undefined> { return undefined; }
}

function makeWorkspace(uncommittedChanges: number | undefined, branchName = 'main', upstreamBranchName?: string, root = URI.file('/repo'), defaultBranch?: { readonly name: string; readonly remoteName: string }): ISessionWorkspace {
	return {
		uri: root,
		label: 'repo',
		icon: Codicon.repo,
		folders: [{
			root,
			workingDirectory: root,
			name: 'repo',
			description: undefined,
			gitRepository: {
				uri: root,
				workTreeUri: undefined,
				branchName,
				baseBranchName: undefined,
				upstreamBranchName,
				defaultBranchName: defaultBranch?.name,
				defaultRemoteBranchName: defaultBranch?.remoteName,
				uncommittedChanges,
				gitHubInfo: constObservable(undefined),
			},
		}],
		requiresWorkspaceTrust: false,
		isVirtualWorkspace: false,
	};
}

/** A config exposing the two shared repo-config chips (isolation + branch). */
function makeRepoConfig(branchValue?: string, isolation: 'folder' | 'worktree' = 'worktree'): ResolveSessionConfigResult {
	return {
		schema: {
			type: 'object',
			properties: {
				[SessionConfigKey.Isolation]: {
					title: 'Isolation', description: '', type: 'string',
					enum: ['folder', 'worktree'], enumLabels: ['Folder', 'Worktree'],
					default: 'worktree',
				},
				[SessionConfigKey.Branch]: {
					title: 'Base Branch', description: '', type: 'string',
					enum: ['main', 'dev'],
				},
			},
		},
		values: { [SessionConfigKey.Isolation]: isolation, ...(branchValue ? { [SessionConfigKey.Branch]: branchValue } : {}) },
	} as ResolveSessionConfigResult;
}

/** A workspace whose folders are in the given Git repositories, or in no repository for `undefined`. */
/**
 * A workspace of one folder per entry, each in the Git repository at the given root, or in no repository for
 * `undefined`. Like the provider's, each folder's own repository is the folder itself, until the host reads it:
 * - `reported`: the host lists the repositories it found, by their roots;
 * - `gitStateOnly`: the host read each folder's Git state, but has not listed its repositories yet;
 * - `unread`: the host has not read the folders yet.
 */
function makeMultiFolderWorkspace(repositories: readonly (string | undefined)[], state: 'reported' | 'gitStateOnly' | 'unread' = 'reported'): ISessionWorkspace {
	const workspace = makeWorkspace(undefined);
	const folders = repositories.map((repository, index) => {
		const root = URI.file(`/folder${index}`);
		return {
			root,
			workingDirectory: root,
			name: `folder${index}`,
			description: undefined,
			gitRepository: repository === undefined ? undefined : { ...workspace.folders[0].gitRepository!, uri: root, isRepository: constObservable(state !== 'unread') },
		};
	});
	return {
		...workspace,
		folders,
		...(state === 'reported' ? {
			repositories: repositories.flatMap((repository, index) => repository === undefined ? [] : [{ root: URI.file(repository), folder: folders[index].root, kind: SessionRepositoryKind.Folder }]),
		} : {}),
	};
}

/** {@link makeRepoConfig} with the host's Worktree Folders property. */
function makeWorktreeFoldersConfig(isolation: 'folder' | 'worktree', worktreeFolders: 'primary' | 'all' = 'primary'): ResolveSessionConfigResult {
	const config = makeRepoConfig('main', isolation);
	return {
		schema: {
			...config.schema,
			properties: {
				...config.schema.properties,
				[SessionConfigKey.WorktreeFolders]: {
					title: 'Worktree Folders', type: 'string',
					enum: ['primary', 'all'], enumLabels: ['Main Folder', 'All Folders'],
					default: 'primary', sessionMutable: false,
				},
			},
		},
		values: { ...config.values, [SessionConfigKey.WorktreeFolders]: worktreeFolders },
	};
}

/** A config whose Branch property is resolved dynamically (no static `enum`), as the real branch picker is. */
function makeDynamicBranchConfig(branchValue: string, isolation: 'folder' | 'worktree' = 'worktree'): ResolveSessionConfigResult {
	return {
		schema: {
			type: 'object',
			properties: {
				[SessionConfigKey.Isolation]: {
					title: 'Isolation', description: '', type: 'string',
					enum: ['folder', 'worktree'], enumLabels: ['Folder', 'Worktree'],
					default: 'worktree',
				},
				[SessionConfigKey.Branch]: {
					title: 'Base Branch', description: '', type: 'string',
					enumDynamic: true,
				},
			},
		},
		values: { [SessionConfigKey.Isolation]: isolation, [SessionConfigKey.Branch]: branchValue },
	} as ResolveSessionConfigResult;
}

function makeNoGitConfig(): ResolveSessionConfigResult {
	return {
		schema: {
			type: 'object',
			properties: {
				[SessionConfigKey.Isolation]: {
					title: 'Isolation', description: '', type: 'string',
					enum: ['folder'], enumLabels: ['Folder'],
					default: 'folder', readOnly: true,
				},
			},
		},
		values: { [SessionConfigKey.Isolation]: 'folder' },
	} as ResolveSessionConfigResult;
}

/**
 * Fake provider whose `getSessionConfig` returns whatever config is set. The
 * provider (not the picker) owns the seeded schema, so a picker recreated by a
 * toolbar rebuild still reads the seeded chips from here.
 */
class FakeProvider implements Pick<IAgentHostSessionsProvider, 'id' | 'onDidChangeSessionConfig' | 'getSessions' | 'getSessionConfig' | 'getCreateSessionConfig' | 'isSessionConfigResolving' | 'setSessionConfigValue' | 'trackSessionConfigOperation' | 'getSessionConfigCompletions' | 'getBranchCreationSources' | 'isDevContainerEnabled'> {
	readonly id = LOCAL_AGENT_HOST_PROVIDER_ID;
	readonly environment = { id: 'local', label: 'This Computer' };
	readonly onDidChangeSessionConfig: Event<string>;
	sessions: ISession[] = [];
	config: ResolveSessionConfigResult = makeRepoConfig('main');
	readonly resolving = observableValue<boolean>('resolving', false);
	isNew = true;
	setSessionConfigValueCalls = 0;
	readonly setSessionConfigValueArguments: { sessionId: string; property: string; value: unknown }[] = [];
	devContainerEnabled = false;
	/** Completions returned by `getSessionConfigCompletions`, e.g. for the dynamic branch picker. */
	completions: readonly SessionConfigValueItem[] = [];
	branchCreationSources: readonly SessionConfigValueItem[] = [];
	readonly completionQueries: (string | undefined)[] = [];
	completionBarrier: DeferredPromise<void> | undefined;
	branchCreationSourcesBarrier: DeferredPromise<void> | undefined;
	/** Holds every `setSessionConfigValue` until it completes, as a config resolve does. */
	writeBarrier: DeferredPromise<void> | undefined;
	readonly trackedOperations: Promise<void>[] = [];

	constructor(
		private readonly _emitter: Emitter<string>,
		private readonly _onSetSessionConfigValue?: (value: unknown) => void,
	) {
		this.onDidChangeSessionConfig = _emitter.event;
	}

	getSessions(): ISession[] { return this.sessions; }
	getSessionConfig(): ResolveSessionConfigResult | undefined { return this.config; }
	getCreateSessionConfig(): Record<string, unknown> | undefined { return this.isNew ? {} : undefined; }
	isSessionConfigResolving() { return this.resolving; }
	async setSessionConfigValue(sessionId: string, _chat: URI, property: string, value: unknown): Promise<void> {
		this.setSessionConfigValueCalls++;
		this.setSessionConfigValueArguments.push({ sessionId, property, value });
		this._onSetSessionConfigValue?.(value);
		await this.writeBarrier?.p;
		this.config = {
			...this.config,
			values: { ...this.config.values, [property]: value },
		};
		this._emitter.fire(sessionId);
	}
	trackSessionConfigOperation(_sessionId: string, operation: Promise<void>): void {
		this.trackedOperations.push(operation);
	}
	async getSessionConfigCompletions(_sessionId: string, property: string, query?: string): Promise<readonly SessionConfigValueItem[]> {
		this.completionQueries.push(query);
		await this.completionBarrier?.p;
		return property === SessionConfigKey.Branch || !query
			? this.completions
			: this.completions.filter(item => item.value.toLowerCase().includes(query.toLowerCase()));
	}
	isDevContainerEnabled(): boolean { return this.devContainerEnabled; }
	async getBranchCreationSources(): Promise<readonly SessionConfigValueItem[]> {
		await this.branchCreationSourcesBarrier?.p;
		return this.branchCreationSources;
	}

	/** Swap the config + resolving flag and pulse, as the real provider does. */
	set(config: ResolveSessionConfigResult, resolving: boolean): void {
		this.config = config;
		this.resolving.set(resolving, undefined);
		this._emitter.fire(SESSION_ID);
	}

	fireSessionConfigChange(sessionId: string): void {
		this._emitter.fire(sessionId);
	}
}

class AlwaysRenderConfigPicker extends AgentHostSessionConfigPicker {
	protected override _shouldRenderProperty(_property: string, _schema: SessionConfigPropertySchema, _isNewSession: boolean): boolean {
		return true;
	}

	setSessionConfigValueForTest(provider: FakeProvider, property: string, value: unknown): Promise<void> {
		return this._setSessionConfigValue(provider as unknown as IAgentHostSessionsProvider, SESSION_ID, property, value);
	}

	renderTriggerForTest(trigger: HTMLElement, property: string, schema: SessionConfigPropertySchema, value: unknown, isReadOnly: boolean): void {
		this._renderTrigger(trigger, SESSION_ID, property, schema, value, isReadOnly);
	}

	getItemsForTest(provider: FakeProvider, property: string, schema: SessionConfigPropertySchema, query?: string, branchResultLimit?: number): Promise<readonly IConfigPickerItem[]> {
		return this._getItems(provider as unknown as IAgentHostSessionsProvider, SESSION_ID, property, schema, query, undefined, branchResultLimit);
	}
}

function isolationSlot(container: HTMLElement): HTMLElement | null {
	return container.querySelector<HTMLElement>('.sessions-chat-isolation-picker, .sessions-chat-isolation-checkbox');
}

function branchSlot(container: HTMLElement): HTMLElement | undefined {
	return Array.from(container.querySelectorAll<HTMLElement>('.sessions-chat-picker-slot'))
		.find(slot => !slot.classList.contains('sessions-chat-config-checkbox') && !slot.classList.contains('sessions-chat-isolation-picker'));
}

function branchLabel(container: HTMLElement): string | undefined {
	return branchSlot(container)?.querySelector<HTMLElement>('.sessions-chat-dropdown-label')?.textContent ?? undefined;
}

/** Branch picker rows, with labeled separators as `[label]` and plain separators as `|`. */
function branchRows(items: readonly IActionListItem<IConfigPickerItem>[]): string[] {
	return items.map(item => item.kind === ActionListItemKind.Separator ? (item.label ? `[${item.label}]` : '|') : item.label ?? '');
}

function branchState(container: HTMLElement): { icon: string | undefined; ariaLabel: string | null | undefined } {
	const trigger = branchSlot(container)?.querySelector<HTMLElement>('.action-label');
	const icon = trigger?.querySelector<HTMLElement>('.codicon');
	return {
		icon: Array.from(icon?.classList ?? []).find(name => name.startsWith('codicon-')),
		ariaLabel: trigger?.getAttribute('aria-label'),
	};
}

class TestAgentHostSessionConfigPicker extends AgentHostSessionConfigPicker {
	branchCreation: Promise<void> | undefined;

	protected override _createBranch(provider: IAgentHostSessionsProvider, sessionId: string, property: string, branches: readonly SessionConfigValueItem[], from = false): Promise<void> {
		return this.branchCreation = super._createBranch(provider, sessionId, property, branches, from);
	}
}

/** Captures the delegate passed to the last `IActionWidgetService.show` call, so tests can drive a selection. */
class CapturingActionWidgetHolder {
	delegate: IActionListDelegate<IConfigPickerItem> | undefined;
	picker: TestAgentHostSessionConfigPicker | undefined;
	items: readonly IActionListItem<IConfigPickerItem>[] = [];
	focusedItem: IActionListItem<IConfigPickerItem> | undefined;
	accessibilityProvider: Partial<IListAccessibilityProvider<IActionListItem<IConfigPickerItem>>> | undefined;
	listOptions: IActionListOptions | undefined;
	readonly events: string[] = [];
}

function getCreateBranchAction(item: IConfigPickerItem | undefined): 'current' | 'from' | undefined {
	if (item?.id === AGENT_HOST_CREATE_BRANCH_CHANGESET_OPERATION_ID) {
		return 'current';
	}
	if (item?.id === `${AGENT_HOST_CREATE_BRANCH_CHANGESET_OPERATION_ID}:from`) {
		return 'from';
	}
	return undefined;
}

async function selectCreateBranch(actionWidget: CapturingActionWidgetHolder, item: IConfigPickerItem): Promise<void> {
	assert.ok(item.run);
	assert.ok(actionWidget.picker);
	actionWidget.delegate!.onSelect(item);
	assert.ok(actionWidget.picker.branchCreation);
	await actionWidget.picker.branchCreation;
}

function setupServices(
	store: Pick<ReturnType<typeof ensureNoDisposablesAreLeakedInTestSuite>, 'add'>,
	options?: {
		createBranchSupported?: boolean;
		createBranchConfirmation?: string;
		checkoutDialogChoice?: 'Stash & Checkout' | 'Commit & Checkout';
		checkoutDialogShown?: DeferredPromise<void>;
		checkoutDialogRelease?: DeferredPromise<void>;
		worktreeSuggestions?: boolean;
	},
	onCheckout?: (_meta?: Record<string, unknown>) => Promise<void>,
) {
	const emitter = store.add(new Emitter<string>());
	const branchSelectionEvents: string[] = [];
	const provider = new FakeProvider(emitter, value => branchSelectionEvents.push(`set:${String(value)}`));
	const actionWidget = new CapturingActionWidgetHolder();
	const notificationErrors: string[] = [];

	const instantiationService = store.add(new TestInstantiationService());
	const inputPresentation = options?.worktreeSuggestions === false ? undefined : worktreeSuggestionInputPresentation;
	instantiationService.stub(IChatViewFactory, new class extends mock<IChatViewFactory>() {
		override readonly newSessionInput = inputPresentation;
	}());
	instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
		override async input() { return undefined; }
	}());
	instantiationService.stub(INotificationService, new class extends mock<INotificationService>() {
		override error(error: string | Error): void {
			notificationErrors.push(String(error));
		}
	}());
	instantiationService.stub(IActionWidgetService, {
		isVisible: false,
		hide: () => actionWidget.events.push('hide'),
		show: (_user, _supportsPreview, items: readonly IActionListItem<IConfigPickerItem>[], delegate: IActionListDelegate<IConfigPickerItem>, _anchor, _container, _actionBarActions, accessibilityProvider: Partial<IListAccessibilityProvider<IActionListItem<IConfigPickerItem>>> | undefined, listOptions: IActionListOptions | undefined) => {
			actionWidget.items = items;
			actionWidget.focusedItem = undefined;
			actionWidget.delegate = delegate;
			actionWidget.accessibilityProvider = accessibilityProvider;
			actionWidget.listOptions = listOptions;
		},
		focusItemById: (id: string) => {
			actionWidget.focusedItem = actionWidget.items.find(item => item.item?.id === id);
		},
		updateItems: <T,>(items: readonly IActionListItem<T>[]) => {
			actionWidget.items = items as readonly IActionListItem<unknown>[] as readonly IActionListItem<IConfigPickerItem>[];
			actionWidget.events.push('updateItems');
		},
	} as Partial<IActionWidgetService> as IActionWidgetService);
	instantiationService.stub(IHoverService, NullHoverService);
	instantiationService.stub(ISessionHostService, upcastPartial<ISessionHostService>({ hosts: constObservable<readonly ISessionHost[]>([]) }));
	instantiationService.stub(IKeybindingService, new MockKeybindingService());
	instantiationService.stub(ISessionInputPickerVisibility, store.add(new SessionInputPickerVisibility()));
	instantiationService.stub(ITelemetryService, NullTelemetryService);
	if (inputPresentation) {
		instantiationService.stub(IWorktreeSuggestionService, new NullWorktreeSuggestionService());
	}
	const configurationService = new TestConfigurationService({
		[DevContainerWorktreeEnabledSettingId]: false,
	});
	store.add(configurationService.onDidChangeConfigurationEmitter);
	instantiationService.stub(IConfigurationService, configurationService);
	instantiationService.stub(IProductService, upcastPartial<IProductService>({ quality: 'insider' }));
	instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri }));
	const checkoutDialogs: { message: string; buttons: readonly string[]; cancelButton: boolean; alignment: string | undefined }[] = [];
	instantiationService.stub(IDialogService, {
		prompt: async <T,>(prompt: IPrompt<T>): Promise<IPromptResult<T>> => {
			checkoutDialogs.push({
				message: prompt.message,
				buttons: prompt.buttons?.map(button => button.label) ?? [],
				cancelButton: prompt.cancelButton === true,
				alignment: typeof prompt.custom === 'object' ? prompt.custom.alignment : undefined,
			});
			options?.checkoutDialogShown?.complete();
			await options?.checkoutDialogRelease?.p;
			const button = prompt.buttons?.find(button => button.label === options?.checkoutDialogChoice);
			return { result: button ? await button.run({ checkboxChecked: undefined }) : undefined };
		},
	} as Partial<IDialogService> as IDialogService);
	instantiationService.stub(IStorageService, new (class extends mock<IStorageService>() { })());
	instantiationService.stub(IContextKeyService, new (class extends mock<IContextKeyService>() {
		override readonly onDidChangeContext = Event.None;
	})());
	const agentLayoutService = new (class extends mock<IAgentWorkbenchLayoutService>() {
		// Desktop drafts use the isolation dropdown rather than the phone repository sheet.
		override readonly mainContainer = document.createElement('div');
		override readonly agentWorkbenchLayout = AgentWorkbenchLayout.Desktop;
		override revealEditorPartExplicitly(): void {
			actionWidget.events.push('revealEditorPartExplicitly');
		}
		override suppressEditorPartAutoVisibility() {
			actionWidget.events.push('suppressEditorPartAutoVisibility');
			return { dispose: () => actionWidget.events.push('releaseEditorPartAutoVisibility') };
		}
	})();
	instantiationService.stub(IAgentWorkbenchLayoutService, agentLayoutService);
	instantiationService.stub(ISessionsHostLayoutService, agentLayoutService);
	instantiationService.stub(ISessionChangesService, new (class extends mock<ISessionChangesService>() {
		override async openChangesEditor(sessionResource: URI): Promise<undefined> {
			actionWidget.events.push(`openChangesEditor:${sessionResource.toString()}`);
			return undefined;
		}
	})());
	instantiationService.stub(IViewsService, new (class extends mock<IViewsService>() {
		override async openView<T extends IView>(id: string, focus?: boolean): Promise<T | null> {
			actionWidget.events.push(`openView:${id}:${focus}`);
			return null;
		}
	})());
	instantiationService.set(ISessionsProvidersService, new (class extends mock<ISessionsProvidersService>() {
		override readonly onDidChangeProviders = Event.None;
		override getProviders(): ISessionsProvider[] { return [provider as unknown as ISessionsProvider]; }
		override getProvider<T extends ISessionsProvider>(id: string): T | undefined {
			return id === provider.id ? provider as unknown as T : undefined;
		}
	})());

	const workspaceObs = observableValue<ISessionWorkspace | undefined>('workspace', makeWorkspace(undefined));
	const workspace: IObservable<ISessionWorkspace | undefined> = workspaceObs;
	const checkoutInvocations: { operationId: string; _meta: Record<string, unknown> | undefined }[] = [];
	const uncommittedChangeset = new class extends mock<ISessionChangeset>() {
		override readonly id = UNCOMMITTED_CHANGES_CHANGESET_ID;
		override readonly operations = observableValue('checkoutOperations', [
			AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID,
			...(options?.createBranchSupported ? [AGENT_HOST_CREATE_BRANCH_CHANGESET_OPERATION_ID] : []),
		].map(id => ({
			id,
			label: 'Checkout',
			scopes: [SessionChangesetOperationScope.Changeset],
			status: SessionChangesetOperationStatus.Idle,
			...(id === AGENT_HOST_CREATE_BRANCH_CHANGESET_OPERATION_ID && options?.createBranchConfirmation ? { confirmation: options.createBranchConfirmation } : {}),
		})));
		override async invokeOperation(operationId: string, _target?: ISessionChangesetOperationTarget, _meta?: Record<string, unknown>): Promise<void> {
			checkoutInvocations.push({ operationId, _meta });
			branchSelectionEvents.push('checkout');
			await onCheckout?.(_meta);
		}
	}();
	const changesetsObs = observableValue<readonly ISessionChangeset[] | undefined>('changesets', [uncommittedChangeset]);
	const activeChat = new class extends mock<IChat>() {
		override readonly resource = SESSION_RESOURCE;
		override readonly workspace = workspace;
		override readonly changesets = changesetsObs;
	}();
	const activeSession = new class extends mock<ITestSessionWithChat>() {
		override readonly providerId = LOCAL_AGENT_HOST_PROVIDER_ID;
		override readonly sessionId = SESSION_ID;
		override readonly resource = SESSION_RESOURCE;
		override readonly workspace = workspace;
		override readonly activeChat = constObservable(activeChat);
	}();
	provider.sessions = [activeSession];
	const sessionObs = observableValue<ITestSessionWithChat | undefined>('activeSession', activeSession);
	return { instantiationService, inputPresentation, provider, activeSession, sessionObs, workspaceObs, changesetsObs, uncommittedChangeset, actionWidget, checkoutInvocations, branchSelectionEvents, checkoutDialogs, configurationService, notificationErrors };
}

/** Create and render a fresh picker instance, as the toolbar does on a rebuild. */
function renderPicker(store: Pick<ReturnType<typeof ensureNoDisposablesAreLeakedInTestSuite>, 'add'>, services: ReturnType<typeof setupServices>) {
	const picker = store.add(services.instantiationService.createInstance(TestAgentHostSessionConfigPicker, testChatSourceOf(services.sessionObs), {
		isolationPresentation: services.inputPresentation?.createIsolationPicker?.(services.sessionObs, services.instantiationService),
	}));
	services.actionWidget.picker = picker;
	const container = document.createElement('div');
	picker.render(container);
	return { picker, container };
}

/** Renders a picker attached to the document, so its controls are laid out. */
function renderAttachedPicker(store: Pick<ReturnType<typeof ensureNoDisposablesAreLeakedInTestSuite>, 'add'>, services: ReturnType<typeof setupServices>) {
	const picker = store.add(services.instantiationService.createInstance(TestAgentHostSessionConfigPicker, testChatSourceOf(services.sessionObs), {
		isolationPresentation: services.inputPresentation?.createIsolationPicker?.(services.sessionObs, services.instantiationService),
	}));
	services.actionWidget.picker = picker;
	const container = mainWindow.document.body.appendChild(document.createElement('div'));
	store.add(toDisposable(() => container.remove()));
	picker.render(container);
	return { picker, container };
}

function otherActiveSession(activeSession: ITestSessionWithChat): ITestSessionWithChat {
	return new class extends mock<ITestSessionWithChat>() {
		override readonly providerId = activeSession.providerId;
		override readonly sessionId = 'local-agent-host:other';
		override readonly workspace = constObservable(makeWorkspace(undefined));
		override readonly activeChat = activeSession.activeChat;
	}();
}

suite('Agent Host Session Config Picker', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('places both branch creation commands after a separator below available and filtered branches', async () => {
		const services = setupServices(store, { createBranchSupported: true });
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		services.provider.completions = ['main', 'feature/existing'].map(value => ({ value, label: value }));
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const rows = (items: readonly IActionListItem<IConfigPickerItem>[]) => items.map(item =>
			item.kind === ActionListItemKind.Separator ? 'separator' : getCreateBranchAction(item.item) ?? item.item?.value);
		const initial = rows(services.actionWidget.items);
		const filtered = rows(await services.actionWidget.delegate!.onFilter!('feature', CancellationToken.None));
		const empty = rows(await services.actionWidget.delegate!.onFilter!('no-matching-branch', CancellationToken.None));
		assert.deepStrictEqual({ initial, filtered, empty }, {
			initial: ['main', 'separator', 'feature/existing', 'separator', 'current', 'from'],
			filtered: ['feature/existing', 'separator', 'current', 'from'],
			empty: ['current', 'from'],
		});
	});

	for (const isolation of ['folder', undefined] as const) {
		test(`creates and selects a branch only after Git succeeds with ${isolation ?? 'default folder'} isolation`, async () => {
			const created = new DeferredPromise<void>();
			const services = setupServices(store, { createBranchSupported: true }, () => created.p);
			services.provider.config = makeDynamicBranchConfig('main', isolation);
			if (isolation === undefined) {
				services.provider.config = { ...services.provider.config, values: { branch: 'main' } };
				services.provider.config.schema.properties.isolation.default = 'folder';
			}
			services.provider.completions = [{ value: 'main', label: 'main' }];
			services.instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
				override async input() { return 'feature/new'; }
			}());
			const { container } = renderPicker(store, services);
			branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			const creation = selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item))!.item!);
			await timeout(0);
			const callsBeforeCreation = services.provider.setSessionConfigValueCalls;
			const trackedOperations = services.provider.trackedOperations.length;
			created.complete();
			await creation;
			assert.deepStrictEqual({
				callsBeforeCreation,
				trackedOperations,
				completionQueries: services.provider.completionQueries,
				invocations: services.checkoutInvocations,
				selection: services.provider.config.values.branch,
				label: branchLabel(container),
			}, {
				callsBeforeCreation: 0,
				trackedOperations: 1,
				completionQueries: [undefined],
				invocations: [{
					operationId: AGENT_HOST_CREATE_BRANCH_CHANGESET_OPERATION_ID,
					_meta: { 'vscode.createBranch': { branchName: 'feature/new', startPoint: 'HEAD' } },
				}],
				selection: 'feature/new',
				label: 'feature/new',
			});
		});
	}

	test('does not offer branch creation when the provider isolation is unknown', async () => {
		const services = setupServices(store, { createBranchSupported: true });
		const config = makeDynamicBranchConfig('main', 'folder');
		services.provider.config = { ...config, values: { ...config.values, [SessionConfigKey.Isolation]: 'unknown' } };
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		assert.strictEqual(services.actionWidget.items.some(item => getCreateBranchAction(item.item)), false);
	});

	for (const headLabel of ['HEAD (main, abc1234)', 'HEAD (Detached at abc1234)']) {
		test(`identifies the current commit in the branch naming prompt: ${headLabel}`, async () => {
			const services = setupServices(store, { createBranchSupported: true });
			services.provider.config = makeDynamicBranchConfig('main', 'folder');
			services.provider.branchCreationSources = [{ value: 'HEAD', label: headLabel, description: 'Author, abc1234, commit subject' }];
			let prompt: string | undefined;
			services.instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
				override async input(options?: IInputOptions) { prompt = options?.prompt; return undefined; }
			}());
			const { container } = renderPicker(store, services);
			branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			await selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item) === 'current')!.item!);
			assert.strictEqual(prompt, `Enter a name for the new branch, starting from '${headLabel}'.`);
		});
	}

	for (const selectedRef of ['refs/remotes/origin/main', 'refs/tags/v1']) {
		test(`groups rich branch sources and creates from the exact selected ref: ${selectedRef}`, async () => {
			const services = setupServices(store, { createBranchSupported: true });
			services.provider.config = makeDynamicBranchConfig('main', 'folder');
			const description = 'Author, abc1234, commit subject';
			services.provider.branchCreationSources = [
				{ value: 'HEAD', label: 'HEAD (main, abc1234)', description },
				{ value: 'refs/heads/main', label: 'main', description },
				{ value: 'refs/remotes/origin/main', label: 'origin/main', description },
				{ value: 'refs/tags/v1', label: 'v1', description },
			];
			let rows: { label: string | undefined; detail?: string; iconClass?: string }[] = [];
			let matchOnDetail: boolean | undefined;
			services.instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
				override pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options: IPickOptions<T> & { canPickMany: true }): Promise<T[] | undefined>;
				override pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options?: Omit<IPickOptions<T>, 'canPickMany'>): Promise<T | undefined>;
				override async pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options?: IPickOptions<T>): Promise<T | T[] | undefined> {
					const items = await picks;
					rows = items.map(item => item.type === 'separator' ? { label: item.label } : { label: item.label, detail: item.detail, iconClass: item.iconClass });
					matchOnDetail = options?.matchOnDetail;
					const source = items.find((item): item is T => item.type !== 'separator' && item.label === (selectedRef.startsWith('refs/tags/') ? 'v1' : 'origin/main'));
					return source && options?.canPickMany ? [source] : source;
				}
				override async input() { return 'feature/new'; }
			}());
			const { container } = renderPicker(store, services);
			branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			await selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item) === 'from')!.item!);
			assert.deepStrictEqual({ rows, matchOnDetail, invocations: services.checkoutInvocations }, {
				rows: [
					{ label: 'HEAD (main, abc1234)', detail: description, iconClass: 'codicon codicon-git-branch' },
					{ label: 'Branches' },
					{ label: 'main', detail: description, iconClass: 'codicon codicon-git-branch' },
					{ label: 'Remote Branches' },
					{ label: 'origin/main', detail: description, iconClass: 'codicon codicon-cloud' },
					{ label: 'Tags' },
					{ label: 'v1', detail: description, iconClass: 'codicon codicon-tag' },
				],
				matchOnDetail: true,
				invocations: [{
					operationId: AGENT_HOST_CREATE_BRANCH_CHANGESET_OPERATION_ID,
					_meta: { 'vscode.createBranch': { branchName: 'feature/new', startPoint: selectedRef } },
				}],
			});
		});
	}

	for (const host of ['rich', 'older'] as const) {
		test(`lists the default branch first when creating a branch from ${host} host sources`, async () => {
			const services = setupServices(store, { createBranchSupported: true });
			services.provider.config = makeDynamicBranchConfig('feature', 'folder');
			services.workspaceObs.set(makeWorkspace(undefined, 'feature', 'origin/feature', undefined, { name: 'main', remoteName: 'origin/main' }), undefined);
			if (host === 'rich') {
				services.provider.branchCreationSources = [
					{ value: 'HEAD', label: 'HEAD (feature, abc1234)' },
					{ value: 'refs/heads/feature', label: 'feature' },
					{ value: 'refs/heads/main', label: 'main' },
					{ value: 'refs/remotes/origin/feature', label: 'origin/feature' },
					{ value: 'refs/remotes/origin/main', label: 'origin/main' },
					{ value: 'refs/tags/v1', label: 'v1' },
				];
			} else {
				services.provider.branchCreationSources = ['feature', 'main', 'refs/tags/v1'].map(value => ({ value, label: value }));
				services.provider.completions = ['feature', 'main', 'refs/tags/v1'].map(value => ({ value, label: value }));
			}
			let rows: (string | undefined)[] = [];
			services.instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
				override pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options: IPickOptions<T> & { canPickMany: true }): Promise<T[] | undefined>;
				override pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options?: Omit<IPickOptions<T>, 'canPickMany'>): Promise<T | undefined>;
				override async pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[]): Promise<T | T[] | undefined> {
					const items = await picks;
					rows = items.map(item => item.type === 'separator' ? `--- ${item.label}` : item.label);
					return host === 'older' ? items.find((item): item is T => item.type !== 'separator' && item.label === 'refs/tags/v1') : undefined;
				}
				override async input() { return 'feature/new'; }
			}());
			const { container } = renderPicker(store, services);
			branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			await selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item) === 'from')!.item!);
			assert.deepStrictEqual({
				rows,
				operationMeta: services.checkoutInvocations[0]?._meta,
			}, {
				rows: host === 'rich'
					? ['--- Default Branch', 'origin/main', 'main', '--- Current Branch', 'HEAD (feature, abc1234)', '--- Branches', 'feature', '--- Remote Branches', 'origin/feature', '--- Tags', 'v1']
					: ['--- Default Branch', 'main', '--- Current Branch', 'HEAD (Commit Details Unavailable)', '--- Branches', 'feature', 'refs/tags/v1'],
				operationMeta: host === 'older' ? { 'vscode.createBranch': { branchName: 'feature/new', startPoint: 'refs/heads/refs/tags/v1' } } : undefined,
			});
		});
	}

	test('renders branch source names and commit details separately from their icons in Quick Pick', async () => {
		const services = setupServices(store, { createBranchSupported: true });
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		const detail = 'Author, abc1234, commit subject';
		services.provider.branchCreationSources = [
			{ value: 'HEAD', label: 'HEAD (main, abc1234)', description: detail },
			{ value: 'refs/heads/main', label: 'main', description: detail },
			{ value: 'refs/remotes/origin/main', label: 'origin/main', description: detail },
			{ value: 'refs/tags/v1', label: 'v1', description: detail },
		];
		const quickInputServices = workbenchInstantiationService(undefined, store);
		const quickInput = quickInputServices.get(IQuickInputService);
		services.instantiationService.stub(IQuickInputService, quickInput);
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const creation = selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item) === 'from')!.item!);
		try {
			await timeout(0);
			const rows = Array.from(mainWindow.document.querySelectorAll<HTMLElement>('.quick-input-list .monaco-list-row[data-index]'));
			assert.deepStrictEqual(rows.filter(row => row.querySelector('.label-name')).map(row => {
				const name = row.querySelector<HTMLElement>('.label-name')!;
				return {
					name: name.textContent,
					detail: row.querySelector('.quick-input-list-label-meta .label-name')?.textContent,
					icon: row.querySelector('.quick-input-list-icon')?.className,
					labelIsIcon: name.closest('.monaco-icon-label')?.classList.contains('codicon'),
					nameHasWidth: name.getBoundingClientRect().width > 0,
				};
			}), [
				{ name: 'HEAD (main, abc1234)', detail, icon: 'quick-input-list-icon codicon codicon-git-branch', labelIsIcon: false, nameHasWidth: true },
				{ name: 'main', detail, icon: 'quick-input-list-icon codicon codicon-git-branch', labelIsIcon: false, nameHasWidth: true },
				{ name: 'origin/main', detail, icon: 'quick-input-list-icon codicon codicon-cloud', labelIsIcon: false, nameHasWidth: true },
				{ name: 'v1', detail, icon: 'quick-input-list-icon codicon codicon-tag', labelIsIcon: false, nameHasWidth: true },
			]);
		} finally {
			await quickInput.cancel();
			await creation;
		}
	});

	for (const command of ['current', 'from'] as const) {
		test(`preserves text entered while ${command} branch details are loading`, async () => {
			const services = setupServices(store, { createBranchSupported: true });
			services.provider.config = makeDynamicBranchConfig('main', 'folder');
			services.provider.completions = ['main', 'dev'].map(value => ({ value, label: value }));
			const quickInput = workbenchInstantiationService(undefined, store).get(IQuickInputService);
			services.instantiationService.stub(IQuickInputService, quickInput);
			const { container } = renderAttachedPicker(store, services);
			branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			const barrier = services.provider.branchCreationSourcesBarrier = new DeferredPromise<void>();
			const creation = selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item) === command)!.item!);
			try {
				const input = mainWindow.document.querySelector<HTMLInputElement>('.quick-input-widget input.input')!;
				const value = command === 'current' ? 'feature/new' : 'dev';
				input.value = value;
				input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
				await barrier.complete();
				await timeout(0);
				assert.deepStrictEqual({
					value: mainWindow.document.querySelector<HTMLInputElement>('.quick-input-widget input.input')?.value,
					type: quickInput.currentQuickInput?.type,
					busy: quickInput.currentQuickInput?.busy,
				}, { value, type: command === 'current' ? 'inputBox' : 'quickPick', busy: false });
			} finally {
				await barrier.complete();
				await quickInput.cancel();
				await creation;
			}
		});

		for (const outcome of ['success', 'failure'] as const) {
			test(`cancels ${command} branch loading without reopening input after a late ${outcome}`, async () => {
				const services = setupServices(store, { createBranchSupported: true });
				services.provider.config = makeDynamicBranchConfig('main', 'folder');
				const quickInput = workbenchInstantiationService(undefined, store).get(IQuickInputService);
				services.instantiationService.stub(IQuickInputService, quickInput);
				const { container } = renderAttachedPicker(store, services);
				branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
				await timeout(0);
				const barrier = services.provider.branchCreationSourcesBarrier = new DeferredPromise<void>();
				const creation = selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item) === command)!.item!);
				try {
					await timeout(0);
					const loading = quickInput.currentQuickInput;
					assert.deepStrictEqual({
						type: loading?.type,
						busy: loading?.busy,
						visible: !!mainWindow.document.querySelector('.quick-input-widget:not([style*="display: none"])'),
					}, { type: 'inputBox', busy: true, visible: true });
					await quickInput.cancel(QuickInputHideReason.Gesture);
					await creation;
					if (outcome === 'failure') {
						await barrier.error(new Error('Reference query failed'));
					} else {
						await barrier.complete();
					}
					await timeout(0);
					assert.deepStrictEqual({
						input: quickInput.currentQuickInput,
						operations: services.checkoutInvocations,
						errors: services.notificationErrors,
					}, { input: undefined, operations: [], errors: [] });
				} finally {
					await barrier.complete();
					await quickInput.cancel();
					await creation;
				}
			});
		}
	}

	test('preserves outside-click focus when the branch source picker is dismissed', async () => {
		const services = setupServices(store, { createBranchSupported: true });
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		const quickInput = workbenchInstantiationService(undefined, store).get(IQuickInputService);
		services.instantiationService.stub(IQuickInputService, quickInput);
		const { container } = renderAttachedPicker(store, services);
		const destination = container.appendChild(document.createElement('button'));
		branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const creation = selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item) === 'from')!.item!);
		try {
			await timeout(0);
			destination.focus();
			await quickInput.cancel(QuickInputHideReason.Blur);
			await creation;
			assert.deepStrictEqual({
				preservedFocus: mainWindow.document.activeElement === destination,
				operations: services.checkoutInvocations,
			}, { preservedFocus: true, operations: [] });
		} finally {
			await quickInput.cancel();
			await creation;
		}
	});

	test('surfaces a branch loading failure and closes its loading input', async () => {
		const services = setupServices(store, { createBranchSupported: true });
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		const quickInput = workbenchInstantiationService(undefined, store).get(IQuickInputService);
		services.instantiationService.stub(IQuickInputService, quickInput);
		const { container } = renderAttachedPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const barrier = services.provider.branchCreationSourcesBarrier = new DeferredPromise<void>();
		const creation = selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item) === 'current')!.item!);
		await barrier.error(new Error('Reference query failed'));
		await creation;
		assert.deepStrictEqual({
			input: quickInput.currentQuickInput,
			operations: services.checkoutInvocations,
			errors: services.notificationErrors,
		}, { input: undefined, operations: [], errors: ['Error: Reference query failed'] });
	});

	test('does not steal focus after branch creation finishes', async () => {
		const destination = document.body.appendChild(document.createElement('button'));
		store.add(toDisposable(() => destination.remove()));
		const services = setupServices(store, { createBranchSupported: true }, async () => destination.focus());
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		services.instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
			override async input() { return 'feature/new'; }
		}());
		const { container } = renderAttachedPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		await selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item) === 'current')!.item!);
		assert.deepStrictEqual({
			preservedFocus: mainWindow.document.activeElement === destination,
			selectedBranch: services.provider.config.values[SessionConfigKey.Branch],
		}, { preservedFocus: true, selectedBranch: 'feature/new' });
	});

	for (const property of [SessionConfigKey.Branch, SessionConfigKey.Isolation]) {
		test(`places phone creation actions below branches and restores the initiating ${property} chip after a refresh`, async () => {
			const services = setupServices(store, { createBranchSupported: true });
			services.provider.config = makeDynamicBranchConfig('main', 'folder');
			services.provider.completions = ['main', 'dev'].map(value => ({ value, label: value }));
			const quickInput = workbenchInstantiationService(undefined, store).get(IQuickInputService);
			services.instantiationService.stub(IQuickInputService, quickInput);
			// A background Electron test window does not dispatch native focus events.
			store.add(quickInput.onShow(() => {
				const previous = mainWindow.document.activeElement;
				mainWindow.document.querySelector('.quick-input-widget input')?.dispatchEvent(new mainWindow.FocusEvent('focus', { relatedTarget: previous }));
			}));
			const mainContainer = services.instantiationService.get(IAgentWorkbenchLayoutService).mainContainer;
			mainContainer.classList.add('phone-layout');
			document.body.appendChild(mainContainer);
			store.add(toDisposable(() => mainContainer.remove()));
			const factories = new Map<string, IActionViewItemFactory>();
			services.instantiationService.stub(IActionViewItemService, new class extends mock<IActionViewItemService>() {
				override readonly onDidChange = Event.None;
				override register(menu: MenuId, commandId: string | MenuId, factory: IActionViewItemFactory) {
					if (menu === Menus.NewSessionRepositoryConfig) {
						factories.set(String(commandId), factory);
					}
					return toDisposable(() => factories.delete(String(commandId)));
				}
			}());
			services.instantiationService.stub(IWorkbenchLayoutService, new class extends mock<IWorkbenchLayoutService>() {
				override readonly mainContainer = mainContainer;
			}());
			services.instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
				readonly gridShown = constObservable([services.activeSession]);
				override readonly slotPanes = testGridPanes(this.gridShown);
			}());
			services.instantiationService.stub(ISessionHost, upcastPartial<ISessionHost>(testChatSourceOf(services.sessionObs)));
			store.add(services.instantiationService.createInstance(AgentHostSessionConfigPickerContribution));
			const commandId = `sessions.agentHost.sessionConfigPicker.${encodeURIComponent(property)}`;
			const action = toAction({ id: commandId, label: property, run: () => { } });
			const item = store.add(factories.get(commandId)!(action, {}, services.instantiationService, mainWindow.vscodeWindowId)!);
			const container = mainContainer.appendChild(document.createElement('div'));
			item.render(container);
			const trigger = container.querySelector<HTMLElement>('a.action-label')!;
			trigger.click();
			try {
				await timeout(0);
				const results = mainContainer.querySelector<HTMLElement>('.mobile-picker-sheet-search-results')!;
				const labels = () => Array.from(results.querySelectorAll('.mobile-picker-sheet-label'), label => label.textContent);
				assert.deepStrictEqual(labels(), ['main', 'dev', 'Create New Branch...', 'Create New Branch From...']);
				const search = mainContainer.querySelector<HTMLInputElement>('.mobile-picker-sheet-search-input')!;
				search.value = 'dev';
				search.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
				await timeout(200);
				assert.deepStrictEqual(labels(), ['dev', 'Create New Branch...', 'Create New Branch From...']);
				const create = Array.from(results.querySelectorAll<HTMLButtonElement>('button')).find(row => row.querySelector('.mobile-picker-sheet-label')?.textContent === 'Create New Branch...')!;
				create.click();
				await timeout(200);
				services.provider.set(makeDynamicBranchConfig('main', 'folder'), false);
				await quickInput.cancel(QuickInputHideReason.Gesture);
				await timeout(0);
				assert.deepStrictEqual({
					returnedFocus: mainWindow.document.activeElement === container.querySelector('a.action-label'),
					replacedTrigger: !trigger.isConnected,
					operations: services.checkoutInvocations,
					errors: services.notificationErrors,
				}, { returnedFocus: true, replacedTrigger: true, operations: [], errors: [] });
			} finally {
				mainContainer.querySelector<HTMLElement>('.mobile-picker-sheet-backdrop')?.click();
				await timeout(200);
				await quickInput.cancel();
			}
		});
	}

	for (const outcome of ['created', 'sourceCancel', 'nameCancel', 'sessionChanged'] as const) {
		test(`creating a branch from another branch handles ${outcome}`, async () => {
			const services = setupServices(store, { createBranchSupported: true });
			services.provider.config = makeDynamicBranchConfig('main', 'folder');
			services.provider.completions = ['main', 'dev'].map(value => ({ value, label: value }));
			const steps: string[] = [];
			let sourceLabels: (string | undefined)[] = [];
			let prompt: string | undefined;
			services.instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
				override pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options: IPickOptions<T> & { canPickMany: true }): Promise<T[] | undefined>;
				override pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options?: Omit<IPickOptions<T>, 'canPickMany'>): Promise<T | undefined>;
				override async pick<T extends IQuickPickItem>(picks: Promise<QuickPickInput<T>[]> | QuickPickInput<T>[], options?: IPickOptions<T>): Promise<T | T[] | undefined> {
					steps.push('source');
					const items = await picks;
					sourceLabels = items.map(item => item.label);
					if (outcome === 'sessionChanged') {
						services.sessionObs.set(otherActiveSession(services.activeSession), undefined);
					}
					const source = items.find((item): item is T => item.type !== 'separator' && item.label === 'dev');
					return outcome === 'sourceCancel' || !source ? undefined : options?.canPickMany ? [source] : source;
				}
				override async input(options?: IInputOptions) {
					steps.push('name');
					prompt = options?.prompt;
					return outcome === 'nameCancel' ? undefined : 'feature/new';
				}
			}());
			const { container } = renderPicker(store, services);
			branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			await selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item) === 'from')!.item!);
			const nameShown = outcome === 'created' || outcome === 'nameCancel';
			assert.deepStrictEqual({
				steps,
				sourceLabels,
				prompt,
				invocations: services.checkoutInvocations,
				writes: services.provider.setSessionConfigValueArguments,
			}, {
				steps: nameShown ? ['source', 'name'] : ['source'],
				sourceLabels: ['HEAD (Commit Details Unavailable)', 'Branches', 'main', 'dev'],
				prompt: nameShown ? 'Enter a name for the new branch, starting from \'dev\'.' : undefined,
				invocations: outcome === 'created' ? [{
					operationId: AGENT_HOST_CREATE_BRANCH_CHANGESET_OPERATION_ID,
					_meta: { 'vscode.createBranch': { branchName: 'feature/new', startPoint: 'refs/heads/dev' } },
				}] : [],
				writes: outcome === 'created' ? [{ sessionId: SESSION_ID, property: 'branch', value: 'feature/new' }] : [],
			});
		});
	}

	for (const isolation of ['worktree', undefined] as const) {
		test(`does not offer branch creation with ${isolation ?? 'default worktree'} isolation`, async () => {
			const services = setupServices(store, { createBranchSupported: true });
			services.provider.config = makeDynamicBranchConfig('main');
			if (isolation === undefined) {
				services.provider.config = { ...services.provider.config, values: { branch: 'main' } };
			}
			services.provider.completions = [{ value: 'main', label: 'main' }];
			const { container } = renderPicker(store, services);
			branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			const filtered = await services.actionWidget.delegate!.onFilter!('main', CancellationToken.None);
			assert.deepStrictEqual({
				initial: services.actionWidget.items.some(item => getCreateBranchAction(item.item)),
				filtered: filtered.some(item => getCreateBranchAction(item.item)),
			}, { initial: false, filtered: false });
		});
	}

	test('does not create a branch from a stale action after selecting worktree isolation', async () => {
		const services = setupServices(store, { createBranchSupported: true });
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		let inputShown = false;
		services.instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
			override async input() { inputShown = true; return 'feature/new'; }
		}());
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const action = services.actionWidget.items.find(item => getCreateBranchAction(item.item))!.item!;
		services.provider.config = makeDynamicBranchConfig('main', 'worktree');
		await selectCreateBranch(services.actionWidget, action);
		assert.deepStrictEqual({ inputShown, invocations: services.checkoutInvocations }, { inputShown: false, invocations: [] });
	});

	for (const change of ['session', 'resolving'] as const) {
		test(`does not open branch creation when ${change} changes after the picker opens`, async () => {
			const services = setupServices(store, { createBranchSupported: true });
			services.provider.config = makeDynamicBranchConfig('main', 'folder');
			let inputShown = false;
			services.instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
				override createInputBox(): IInputBox {
					inputShown = true;
					return super.createInputBox();
				}
			}());
			const { container } = renderPicker(store, services);
			branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			const action = services.actionWidget.items.find(item => getCreateBranchAction(item.item) === 'current')!.item!;
			if (change === 'session') {
				services.sessionObs.set(otherActiveSession(services.activeSession), undefined);
			} else {
				services.provider.resolving.set(true, undefined);
			}
			await selectCreateBranch(services.actionWidget, action);
			assert.deepStrictEqual({ inputShown, invocations: services.checkoutInvocations }, { inputShown: false, invocations: [] });
		});
	}

	test('validates new branch names and ref conflicts in the standard quick input', async () => {
		const services = setupServices(store, { createBranchSupported: true });
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		services.provider.completions = ['main', 'feature/existing'].map(value => ({ value, label: value }));
		let inputOptions: IInputOptions | undefined;
		services.instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
			override async input(options?: IInputOptions) { inputOptions = options; return undefined; }
		}());
		const { container } = renderPicker(store, services);
		const trigger = branchSlot(container)!.querySelector<HTMLElement>('.action-label')!;
		trigger.click();
		await timeout(0);
		await selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item))!.item!);
		// Matches `git check-ref-format --branch`, except where the picker is deliberately stricter.
		const nameCases: [name: string, accepted: boolean][] = [
			['feature/new', true], ['fix-123', true], ['release/1.2', true], ['a.b', true], ['a@b', true], ['@b', true],
			['a-', true], ['a{b}', true], ['a]b', true], ['user/a-b_c', true], ['caf\u00e9', true],
			['', false], ['HEAD', false], ['-option', false], ['a b', false], ['a\tb', false], ['a..b', false], ['a@{b', false],
			['.hidden', false], ['a/.hidden', false], ['a.lock', false], ['a.lock/b', false], ['a//b', false], ['a/', false],
			['/a', false], ['a.', false], ['a\\b', false], ['a~b', false], ['a^b', false], ['a:b', false], ['a?b', false],
			['a*b', false], ['a[b', false], ['a\u0001b', false], ['a\u007fb', false],
			// Stricter than Git: `@` means HEAD, and a non-breaking space looks like a space.
			['@', false], ['a\u00a0b', false],
			// Conflicts with the existing `main` and `feature/existing` branches.
			['main', false], ['feature', false], ['feature/existing/child', false],
		];
		assert.deepStrictEqual({
			anchor: inputOptions?.anchor,
			names: await Promise.all(nameCases.map(async ([name]) => [name, !await inputOptions?.validateInput?.(name)])),
			invocations: services.checkoutInvocations,
		}, {
			anchor: undefined,
			names: nameCases,
			invocations: [],
		});
	});

	test('warns about case-only branch matches but allows attempting creation', async () => {
		const services = setupServices(store, { createBranchSupported: true });
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		services.provider.completions = ['main', 'Feature/Existing'].map(value => ({ value, label: value }));
		let inputOptions: IInputOptions | undefined;
		services.instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
			override async input(options?: IInputOptions) {
				inputOptions = options;
				return 'feature/existing';
			}
		}());
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		await selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item))!.item!);
		const warning = {
			content: 'Branch \'Feature/Existing\' already exists with different casing. This can cause problems on case-insensitive but case-preserving file systems. Press Enter to attempt creation anyway.',
			severity: Severity.Warning,
		};
		assert.deepStrictEqual({
			lowerCase: await inputOptions?.validateInput?.('feature/existing'),
			upperCase: await inputOptions?.validateInput?.('FEATURE/EXISTING'),
			exact: await inputOptions?.validateInput?.('Feature/Existing'),
			distinct: await inputOptions?.validateInput?.('feature/new'),
			invocations: services.checkoutInvocations,
			selection: services.provider.config.values.branch,
		}, {
			lowerCase: warning,
			upperCase: warning,
			exact: 'A branch named \'Feature/Existing\' already exists or conflicts with an existing branch.',
			distinct: undefined,
			invocations: [{
				operationId: AGENT_HOST_CREATE_BRANCH_CHANGESET_OPERATION_ID,
				_meta: { 'vscode.createBranch': { branchName: 'feature/existing', startPoint: 'HEAD' } },
			}],
			selection: 'feature/existing',
		});
	});

	for (const outcome of ['cancel', 'failure', 'sessionChanged'] as const) {
		test(`does not select a new branch after ${outcome}`, async () => {
			const services = setupServices(store, { createBranchSupported: true }, async () => { throw new Error('Git failed'); });
			services.provider.config = makeDynamicBranchConfig('main', 'folder');
			services.instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
				override async input() {
					if (outcome === 'sessionChanged') {
						services.sessionObs.set(otherActiveSession(services.activeSession), undefined);
					}
					return outcome === 'cancel' ? undefined : 'feature/new';
				}
			}());
			const { container } = renderPicker(store, services);
			branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			await selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item))!.item!);
			assert.deepStrictEqual({
				selection: services.provider.config.values.branch,
				writes: services.provider.setSessionConfigValueCalls,
				invocations: services.checkoutInvocations.length,
				errors: services.notificationErrors,
			}, {
				selection: 'main',
				writes: 0,
				invocations: outcome === 'failure' ? 1 : 0,
				errors: outcome === 'failure' ? ['Error: Git failed'] : [],
			});
		});
	}

	test('does not offer branch creation on hosts that do not advertise it', async () => {
		const services = setupServices(store);
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		assert.strictEqual(services.actionWidget.items.some(item => getCreateBranchAction(item.item)), false);
	});

	test('does not offer branch creation when success cannot be observed after confirmation', async () => {
		const services = setupServices(store, { createBranchSupported: true, createBranchConfirmation: 'Create this branch?' });
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		assert.strictEqual(services.actionWidget.items.some(item => getCreateBranchAction(item.item)), false);
	});

	test('does not offer branch creation for a fixed branch enum', async () => {
		const services = setupServices(store, { createBranchSupported: true });
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		assert.strictEqual(services.actionWidget.items.some(item => getCreateBranchAction(item.item)), false);
	});

	test('does not write the created branch into a different repository', async () => {
		const created = new DeferredPromise<void>();
		const services = setupServices(store, { createBranchSupported: true }, () => created.p);
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		services.instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
			override async input() { return 'feature/new'; }
		}());
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const creation = selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item))!.item!);
		await timeout(0);
		services.workspaceObs.set(makeWorkspace(undefined, 'main', undefined, URI.file('/other')), undefined);
		created.complete();
		await creation;
		assert.deepStrictEqual({
			invocations: services.checkoutInvocations.length,
			writes: services.provider.setSessionConfigValueCalls,
			selection: services.provider.config.values.branch,
		}, { invocations: 1, writes: 0, selection: 'main' });
	});

	test('selects the created branch in its captured draft after another session becomes active', async () => {
		const created = new DeferredPromise<void>();
		const services = setupServices(store, { createBranchSupported: true }, () => created.p);
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		services.instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
			override async input() { return 'feature/new'; }
		}());
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const creation = selectCreateBranch(services.actionWidget, services.actionWidget.items.find(item => getCreateBranchAction(item.item))!.item!);
		await timeout(0);
		services.sessionObs.set(otherActiveSession(services.activeSession), undefined);
		created.complete();
		await creation;
		assert.deepStrictEqual({
			invocations: services.checkoutInvocations.length,
			writes: services.provider.setSessionConfigValueArguments,
			selection: services.provider.config.values.branch,
		}, {
			invocations: 1,
			writes: [{ sessionId: SESSION_ID, property: 'branch', value: 'feature/new' }],
			selection: 'feature/new',
		});
	});

	test('Copilot repository controls preserve target, baseBranch and new branch keys', async () => {
		const services = setupServices(store);
		services.provider.completions = [{ value: 'main', label: 'main' }, { value: 'dev', label: 'dev' }];
		services.provider.config = {
			schema: {
				type: 'object', properties: {
					target: { type: 'string', title: 'Target', enum: ['workspace', 'worktree'], enumLabels: ['Workspace', 'Worktree'], default: 'workspace', sessionMutable: false },
					baseBranch: { type: 'string', title: 'Base branch', enum: [], enumDynamic: true, sessionMutable: false },
					branch: { type: 'string', title: 'New branch', sessionMutable: false },
					approvalMode: { type: 'string', title: 'Approvals', enum: ['manual', 'assisted', 'allow-all'], sessionMutable: true },
					effectiveApprovalMode: { type: 'string', title: 'Effective approvals', enum: ['manual', 'assisted', 'allow-all', 'unknown'], readOnly: true },
				}
			},
			values: { target: 'worktree', baseBranch: 'main', approvalMode: 'assisted', effectiveApprovalMode: 'manual' },
		};
		services.instantiationService.stub(IQuickInputService, new class extends TestQuickInputService {
			override async input() { return 'new-session-branch'; }
		}());
		const { container } = renderPicker(store, services);
		const properties = Array.from(container.querySelectorAll<HTMLElement>('[data-session-config-property]')).map(element => element.dataset.sessionConfigProperty);
		const target = container.querySelector<HTMLElement>('[data-session-config-property="target"] .action-label')!;
		target.click();
		await timeout(0);
		const targetItems = services.actionWidget.items.map(item => ({ value: item.item?.value, icon: item.group?.icon?.id }));
		await services.actionWidget.delegate!.onSelect(services.actionWidget.items.find(item => item.item?.value === 'workspace')!.item!);
		await timeout(0);
		const targetIcon = container.querySelector('[data-session-config-property="target"] .codicon')?.className;
		container.querySelector<HTMLElement>('[data-session-config-property="baseBranch"] .action-label')!.click();
		await timeout(0);
		await services.actionWidget.delegate!.onSelect(services.actionWidget.items.find(item => item.item?.value === 'main')!.item!);
		await timeout(0);
		container.querySelector<HTMLElement>('[data-session-config-property="branch"] .action-label')!.click();
		await timeout(0);
		assert.deepStrictEqual({ properties, targetItems, targetIcon, writes: services.provider.setSessionConfigValueArguments, checkouts: services.checkoutInvocations }, {
			properties: ['target', 'baseBranch', 'branch'],
			targetItems: [
				{ value: 'workspace', icon: Codicon.gitBranchCheckout.id },
				{ value: 'worktree', icon: Codicon.worktree.id },
			],
			targetIcon: 'codicon codicon-git-branch-checkout',
			writes: [
				{ sessionId: SESSION_ID, property: 'target', value: 'workspace' },
				{ sessionId: SESSION_ID, property: 'baseBranch', value: 'main' },
				{ sessionId: SESSION_ID, property: 'branch', value: 'new-session-branch' },
			],
			checkouts: [],
		});
	});

	test('isolation selection works without a suggestion service or presentation', async () => {
		const services = setupServices(store, { worktreeSuggestions: false });
		services.provider.config = makeRepoConfig('main', 'folder');
		const { container } = renderPicker(store, services);
		container.querySelector<HTMLElement>('.sessions-chat-isolation-picker .action-label')!.click();
		await timeout(0);
		const choices = services.actionWidget.items.map(row => ({ value: row.item?.value, badge: row.item?.badge }));
		await services.actionWidget.delegate!.onSelect(services.actionWidget.items.find(row => row.item?.value === 'worktree')!.item!);
		await timeout(0);
		assert.deepStrictEqual({
			choices,
			count: container.querySelector('.sessions-chat-uncommitted-count'),
			writes: services.provider.setSessionConfigValueArguments,
		}, {
			choices: [{ value: 'folder', badge: undefined }, { value: 'worktree', badge: undefined }],
			count: null,
			writes: [{ sessionId: SESSION_ID, property: SessionConfigKey.Isolation, value: 'worktree' }],
		});
	});

	test('malformed VS approval schema uses generic UI rather than a second Copilot control', () => {
		const services = setupServices(store);
		services.provider.config = {
			schema: {
				type: 'object', properties: {
					autoApprove: { type: 'string', title: 'Custom approvals', enum: ['custom'] },
					approvalMode: { type: 'string', title: 'Copilot approvals', enum: ['manual', 'assisted', 'allow-all'], sessionMutable: true },
				}
			},
			values: { autoApprove: 'custom', approvalMode: 'allow-all' },
		};
		const { container } = renderPicker(store, services);
		assert.deepStrictEqual(Array.from(container.querySelectorAll<HTMLElement>('[data-session-config-property]')).map(element => element.dataset.sessionConfigProperty), ['autoApprove']);
	});

	for (const isNew of [true, false]) {
		test(`hides CLI bootstrap controls without changing ${isNew ? 'draft' : 'running'} session configuration`, () => {
			const services = setupServices(store);
			services.provider.isNew = isNew;
			services.provider.config = {
				schema: {
					type: 'object', properties: {
						remoteSession: { type: 'string', title: 'Remote session', enum: ['off', 'export', 'on'], sessionMutable: false },
						enableManagedSettings: { type: 'boolean', title: 'Enable managed settings', sessionMutable: false },
						enableSessionStore: { type: 'boolean', title: 'Enable session store', sessionMutable: false },
						imageGeneration: { type: 'boolean', title: 'Image generation', default: false, sessionMutable: false },
						allowTranscriptRecovery: { type: 'boolean', title: 'Allow transcript recovery', default: true, sessionMutable: false },
						customToggle: { type: 'boolean', title: 'Custom toggle', sessionMutable: true },
					}
				},
				values: { remoteSession: 'on', enableManagedSettings: true, enableSessionStore: false, imageGeneration: false, allowTranscriptRecovery: true, customToggle: true },
			};
			const originalConfig = structuredClone(services.provider.config);
			const { container } = renderPicker(store, services);

			assert.deepStrictEqual({
				properties: Array.from(container.querySelectorAll<HTMLElement>('[data-session-config-property]')).map(element => element.dataset.sessionConfigProperty),
				config: services.provider.config,
				writes: services.provider.setSessionConfigValueArguments,
			}, {
				properties: ['customToggle'],
				config: originalConfig,
				writes: [],
			});
		});

		test(`hides the input request timeout picker without changing ${isNew ? 'draft' : 'running'} session configuration`, () => {
			const services = setupServices(store);
			services.provider.isNew = isNew;
			services.provider.config = {
				schema: {
					type: 'object', properties: {
						inputRequestTimeout: { type: 'string', title: 'Question timeout', enum: ['5m', '4h', 'none'], default: '5m', sessionMutable: true },
						customChoice: { type: 'string', title: 'Custom choice', enum: ['first', 'second'], sessionMutable: true },
					}
				},
				values: { inputRequestTimeout: '4h', customChoice: 'first' },
			};
			const originalConfig = structuredClone(services.provider.config);
			const { container } = renderPicker(store, services);

			assert.deepStrictEqual({
				properties: Array.from(container.querySelectorAll<HTMLElement>('[data-session-config-property]')).map(element => element.dataset.sessionConfigProperty),
				config: services.provider.config,
				writes: services.provider.setSessionConfigValueArguments,
			}, {
				properties: ['customChoice'],
				config: originalConfig,
				writes: [],
			});
		});
	}

	for (const workspaces of [false, true]) {
		test(`never renders the host's worktree folders choice as a picker of its own (workspaces ${workspaces ? 'on' : 'off'})`, async () => {
			const services = setupServices(store);
			await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, workspaces);
			services.provider.isNew = true;
			services.provider.config = {
				schema: {
					type: 'object', properties: {
						[SessionConfigKey.Isolation]: { type: 'string', title: 'Isolation', enum: ['folder', 'worktree'], default: 'worktree', sessionMutable: false },
						[SessionConfigKey.Branch]: { type: 'string', title: 'Branch', enum: ['main'], default: 'main', sessionMutable: false },
						[SessionConfigKey.WorktreeFolders]: { type: 'string', title: 'Worktree Folders', enum: ['primary', 'all'], enumLabels: ['Main Folder', 'All Folders'], default: 'primary', sessionMutable: false },
					}
				},
				values: { [SessionConfigKey.Isolation]: 'folder', [SessionConfigKey.Branch]: 'main', [SessionConfigKey.WorktreeFolders]: 'primary' },
			};
			const { container } = renderPicker(store, services);

			assert.deepStrictEqual({
				properties: Array.from(container.querySelectorAll<HTMLElement>('[data-session-config-property]')).map(element => element.dataset.sessionConfigProperty),
				mainFolderShown: container.textContent?.includes('Main Folder'),
			}, {
				properties: [SessionConfigKey.Isolation, SessionConfigKey.Branch],
				mainFolderShown: false,
			});
		});
	}

	test('isolation dropdown preserves worktree and branch configuration values', async () => {
		const services = setupServices(store);
		const { container } = renderPicker(store, services);
		const snapshots = [];
		const triggerIcons = [];
		for (const value of ['folder', 'worktree']) {
			isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await new Promise(resolve => setTimeout(resolve));
			snapshots.push(services.actionWidget.items.map(item => ({
				label: item.label,
				value: item.item?.value,
				checked: item.item?.checked,
				detail: item.detail,
				icon: item.group?.icon?.id,
			})));
			await services.actionWidget.delegate!.onSelect(services.actionWidget.items.find(item => item.item?.value === value)!.item!);
			await new Promise(resolve => setTimeout(resolve));
			triggerIcons.push(isolationSlot(container)?.querySelector('.codicon')?.className);
		}
		assert.deepStrictEqual({
			snapshots,
			triggerIcons,
			selections: services.provider.setSessionConfigValueArguments,
			finalLabel: isolationSlot(container)?.textContent,
			checkbox: container.querySelector('.monaco-checkbox'),
		}, {
			snapshots: [true, false].map(worktreeSelected => [
				{ label: 'Branch', value: 'folder', checked: !worktreeSelected, detail: 'Works in the repository already on this computer', icon: Codicon.gitBranchCheckout.id },
				{ label: 'New Worktree', value: 'worktree', checked: worktreeSelected, detail: 'Creates a separate copy for this session', icon: Codicon.worktree.id },
			]),
			triggerIcons: ['codicon codicon-git-branch-checkout', 'codicon codicon-worktree'],
			selections: ['folder', 'worktree'].map(value => ({ sessionId: SESSION_ID, property: SessionConfigKey.Isolation, value })),
			finalLabel: 'New Worktree',
			checkbox: null,
		});
	});

	test('offers New Worktree for All Folders for a new session with several Git repositories and sets the isolation of every folder', async () => {
		const services = setupServices(store);
		await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		services.workspaceObs.set(makeMultiFolderWorkspace(['/repo', '/other', undefined]), undefined);
		services.provider.config = makeWorktreeFoldersConfig('folder');
		const { container } = renderPicker(store, services);
		const properties = Array.from(container.querySelectorAll<HTMLElement>('[data-session-config-property]')).map(element => element.dataset.sessionConfigProperty);
		const steps = [];
		for (const value of ['worktree:allFolders', 'worktree', 'worktree:allFolders', 'folder']) {
			isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			const items = services.actionWidget.items.map(item => ({ value: item.item?.value, checked: item.item?.checked }));
			services.provider.setSessionConfigValueArguments.length = 0;
			await services.actionWidget.delegate!.onSelect(services.actionWidget.items.find(item => item.item?.value === value)!.item!);
			await timeout(0);
			steps.push({
				items,
				writes: services.provider.setSessionConfigValueArguments.map(({ property, value }) => `${property}=${value}`),
				label: isolationSlot(container)?.textContent,
				icon: isolationSlot(container)?.querySelector('.codicon')?.className,
			});
		}
		const items = (checked: string) => ['folder', 'worktree', 'worktree:allFolders'].map(value => ({ value, checked: value === checked }));
		assert.deepStrictEqual({ properties, steps }, {
			properties: [SessionConfigKey.Isolation, SessionConfigKey.Branch],
			steps: [
				{ items: items('folder'), writes: ['isolation=worktree', 'worktreeFolders=all'], label: 'New Worktree for All Folders', icon: 'codicon codicon-worktree' },
				{ items: items('worktree:allFolders'), writes: ['worktreeFolders=primary'], label: 'New Worktree', icon: 'codicon codicon-worktree' },
				{ items: items('worktree'), writes: ['worktreeFolders=all'], label: 'New Worktree for All Folders', icon: 'codicon codicon-worktree' },
				{ items: items('worktree:allFolders'), writes: ['isolation=folder', 'worktreeFolders=primary'], label: 'Branch', icon: 'codicon codicon-git-branch-checkout' },
			],
		});
	});

	test('offers New Worktree for All Folders only with workspaces and several Git repositories', async () => {
		const offers = [];
		for (const { workspacesEnabled, repositories } of [
			{ workspacesEnabled: true, repositories: ['/repo', '/other'] },
			{ workspacesEnabled: false, repositories: ['/repo', '/other'] },
			{ workspacesEnabled: true, repositories: ['/repo', '/repo'] },
			{ workspacesEnabled: true, repositories: ['/repo', undefined] },
			// A draft of one folder, whose host offers the choice as it does not know the draft's folders
			{ workspacesEnabled: true, repositories: ['/repo'] },
		]) {
			const services = setupServices(store);
			await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, workspacesEnabled);
			services.workspaceObs.set(makeMultiFolderWorkspace(repositories), undefined);
			services.provider.config = makeWorktreeFoldersConfig('worktree');
			const { container } = renderPicker(store, services);
			isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			offers.push({
				values: services.actionWidget.items.map(item => item.item?.value),
				descriptions: services.actionWidget.items.map(item => item.item?.description),
				label: isolationSlot(container)?.textContent,
			});
		}
		const notOffered = { values: ['folder', 'worktree'], descriptions: ['Works in the repository already on this computer', 'Creates a separate copy for this session'], label: 'New Worktree' };
		assert.deepStrictEqual(offers, [
			{
				values: ['folder', 'worktree', 'worktree:allFolders'],
				descriptions: ['Works in the existing folders', 'Creates a separate copy of repo; uses the other folders as they are', 'Creates a separate copy of each Git folder for this session'],
				label: 'New Worktree',
			},
			notOffered,
			notOffered,
			notOffered,
			notOffered,
		]);
	});

	test('names the default folder\'s repository in the base branch chip of a session of several Git repositories', async () => {
		const services = setupServices(store);
		const hovers = new Map<HTMLElement, unknown>();
		services.instantiationService.stub(IHoverService, {
			...NullHoverService,
			setupManagedHover: (delegate, target, content, options) => {
				hovers.set(target, content);
				return NullHoverService.setupManagedHover(delegate, target, content, options);
			},
		});
		await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		const config = makeWorktreeFoldersConfig('worktree');
		services.provider.config = { ...config, schema: { ...config.schema, properties: { ...config.schema.properties, [SessionConfigKey.Branch]: { ...config.schema.properties[SessionConfigKey.Branch], description: 'The branch to start from' } } } };
		const { container } = renderPicker(store, services);
		const chips = [];
		for (const workspace of [
			makeMultiFolderWorkspace(['/repo', '/other']),
			// Set as Default makes the other repository's folder the first
			makeMultiFolderWorkspace(['/other', '/repo']),
			makeWorkspace(undefined),
		]) {
			services.workspaceObs.set(workspace, undefined);
			const trigger = branchSlot(container)!.querySelector<HTMLElement>('.action-label')!;
			const hover = hovers.get(trigger);
			isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			chips.push({
				label: branchLabel(container),
				ariaLabel: trigger.getAttribute('aria-label'),
				hover: typeof hover === 'function' ? hover() : hover,
				worktreeDescription: services.actionWidget.items.find(item => item.item?.value === 'worktree')?.item?.description,
			});
		}
		assert.deepStrictEqual(chips, [
			{ label: 'repo: main', ariaLabel: 'Base Branch (repo): main', hover: 'The branch to start from (repo)', worktreeDescription: 'Creates a separate copy of repo; uses the other folders as they are' },
			{ label: 'other: main', ariaLabel: 'Base Branch (other): main', hover: 'The branch to start from (other)', worktreeDescription: 'Creates a separate copy of other; uses the other folders as they are' },
			{ label: 'main', ariaLabel: 'Base Branch: main', hover: 'The branch to start from', worktreeDescription: 'Creates a separate copy for this session' },
		]);
	});

	test('offers New Worktree for All Folders as folders are added and the host finds their repositories', async () => {
		const services = setupServices(store);
		await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		services.workspaceObs.set(makeMultiFolderWorkspace(['/repo']), undefined);
		services.provider.config = makeWorktreeFoldersConfig('worktree');
		const { container } = renderPicker(store, services);
		const labels = [isolationSlot(container)?.textContent];
		const offered: boolean[] = [];
		for (const workspace of [
			// A second folder the host has not looked into yet
			makeMultiFolderWorkspace(['/repo', '/other'], 'unread'),
			// A subfolder of the first's repository whose Git state the host read before finding the repositories
			makeMultiFolderWorkspace(['/repo', '/repo'], 'gitStateOnly'),
			// The second folder is a subfolder of the first's repository
			makeMultiFolderWorkspace(['/repo', '/repo']),
			// Two repositories, each a folder's own
			makeMultiFolderWorkspace(['/repo', '/other']),
		]) {
			services.workspaceObs.set(workspace, undefined);
			labels.push(isolationSlot(container)?.textContent);
			isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			offered.push(services.actionWidget.items.some(item => item.item?.value === 'worktree:allFolders'));
		}
		assert.deepStrictEqual({ labels, offered, writes: services.provider.setSessionConfigValueArguments }, {
			labels: ['New Worktree', 'New Worktree', 'New Worktree', 'New Worktree', 'New Worktree'],
			offered: [false, false, false, true],
			writes: [],
		});
	});

	test('keeps showing New Worktree for All Folders as the session\'s choice once its folders no longer offer it', async () => {
		const services = setupServices(store);
		await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		services.workspaceObs.set(makeMultiFolderWorkspace(['/repo', '/other']), undefined);
		services.provider.config = makeWorktreeFoldersConfig('worktree', 'all');
		const { container } = renderPicker(store, services);
		const properties = () => Array.from(container.querySelectorAll<HTMLElement>('[data-session-config-property]')).map(element => element.dataset.sessionConfigProperty);
		const state = async () => {
			isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			const item = services.actionWidget.items.find(item => item.item?.value === 'worktree:allFolders');
			return { label: isolationSlot(container)?.textContent, properties: properties(), item: item && { checked: item.item?.checked, disabled: !!item.disabled, focusable: !!item.focusableWhenDisabled, detail: item.detail } };
		};
		const offered = await state();
		// The second repository is removed from the session
		services.workspaceObs.set(makeMultiFolderWorkspace(['/repo']), undefined);
		const kept = await state();
		assert.deepStrictEqual({ offered, kept, writes: services.provider.setSessionConfigValueArguments }, {
			offered: { label: 'New Worktree for All Folders', properties: [SessionConfigKey.Isolation, SessionConfigKey.Branch], item: { checked: true, disabled: false, focusable: false, detail: 'Creates a separate copy of each Git folder for this session' } },
			kept: { label: 'New Worktree for All Folders', properties: [SessionConfigKey.Isolation, SessionConfigKey.Branch], item: { checked: true, disabled: true, focusable: true, detail: 'Saved choice; not available here' } },
			writes: [],
		});
	});

	test('offers New Worktree for All Folders in the phone repository sheet', async () => {
		const services = setupServices(store);
		await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		services.workspaceObs.set(makeMultiFolderWorkspace(['/repo', '/other']), undefined);
		services.provider.config = makeWorktreeFoldersConfig('folder');
		const mainContainer = services.instantiationService.get(IWorkbenchLayoutService).mainContainer;
		mainContainer.classList.add('phone-layout');
		mainWindow.document.body.appendChild(mainContainer);
		store.add(toDisposable(() => mainContainer.remove()));
		const picker = store.add(services.instantiationService.createInstance(MobileAgentHostSessionConfigPicker, testChatSourceOf(services.sessionObs), { property: SessionConfigKey.Isolation }));
		const container = document.createElement('div');
		picker.render(container);
		// A confirmed sheet stays in the DOM while it animates closed, so read the latest one.
		const rows = () => Array.from(Array.from(mainContainer.querySelectorAll<HTMLElement>('.mobile-picker-sheet')).at(-1)?.querySelectorAll<HTMLElement>('.mobile-picker-sheet-item') ?? []);
		const labels = () => rows().map(row => `${row.querySelector('.mobile-picker-sheet-label')?.textContent}${row.classList.contains('checked') ? ' (checked)' : ''}`);
		container.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const offered = labels();
		const descriptions = rows().slice(0, 3).map(row => row.querySelector('.mobile-picker-sheet-description')?.textContent);
		const wrapped = rows().map(row => !!row.querySelector('.mobile-picker-sheet-description.wraps'));
		rows().find(row => row.textContent?.includes('New Worktree for All Folders'))!.click();
		await Promise.all(services.provider.trackedOperations);
		await timeout(0);
		container.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const selected = labels();
		Array.from(mainContainer.querySelectorAll<HTMLButtonElement>('.mobile-picker-sheet-done')).at(-1)?.click();
		assert.deepStrictEqual({
			offered,
			descriptions,
			wrapped,
			writes: services.provider.setSessionConfigValueArguments.map(({ property, value }) => `${property}=${value}`),
			selected,
			label: container.textContent,
		}, {
			offered: ['Folder (checked)', 'Worktree', 'New Worktree for All Folders', 'main (checked)', 'dev'],
			descriptions: ['Works in the existing folders', 'Creates a separate copy of repo; uses the other folders as they are', 'Creates a separate copy of each Git folder for this session'],
			// Only the isolation rows wrap their descriptions; the branch rows keep theirs on one line
			wrapped: [true, true, true, false, false],
			writes: ['isolation=worktree', 'worktreeFolders=all'],
			selected: ['Folder', 'Worktree', 'New Worktree for All Folders (checked)', 'main (checked)', 'dev'],
			label: 'New Worktree for All Folders',
		});
	});

	test('does not write New Worktree for All Folders once the isolation no longer offers it', async () => {
		const services = setupServices(store);
		await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		services.workspaceObs.set(makeMultiFolderWorkspace(['/repo', '/other']), undefined);
		services.provider.config = makeWorktreeFoldersConfig('folder');
		const { container } = renderPicker(store, services);
		isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const item = services.actionWidget.items.find(item => item.item?.value === 'worktree:allFolders')!.item!;
		const config = makeWorktreeFoldersConfig('folder');
		services.provider.config = {
			...config,
			schema: { ...config.schema, properties: { ...config.schema.properties, [SessionConfigKey.Isolation]: { title: 'Isolation', type: 'string', enum: ['folder', 'worktree', 'sandbox'] } } },
		};
		await services.actionWidget.delegate!.onSelect(item);
		await timeout(0);
		assert.deepStrictEqual({ writes: services.provider.setSessionConfigValueArguments, errors: services.notificationErrors }, { writes: [], errors: [] });
	});

	test('does not write New Worktree for All Folders from the phone sheet once the isolation no longer offers it', async () => {
		const services = setupServices(store);
		await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		services.workspaceObs.set(makeMultiFolderWorkspace(['/repo', '/other']), undefined);
		services.provider.config = makeWorktreeFoldersConfig('folder');
		const mainContainer = services.instantiationService.get(IWorkbenchLayoutService).mainContainer;
		mainContainer.classList.add('phone-layout');
		mainWindow.document.body.appendChild(mainContainer);
		store.add(toDisposable(() => mainContainer.remove()));
		const picker = store.add(services.instantiationService.createInstance(MobileAgentHostSessionConfigPicker, testChatSourceOf(services.sessionObs), { property: SessionConfigKey.Isolation }));
		const container = document.createElement('div');
		picker.render(container);
		container.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const config = makeWorktreeFoldersConfig('folder');
		services.provider.config = {
			...config,
			schema: { ...config.schema, properties: { ...config.schema.properties, [SessionConfigKey.Isolation]: { title: 'Isolation', type: 'string', enum: ['folder', 'worktree', 'sandbox'] } } },
		};
		const row = Array.from(mainContainer.querySelectorAll<HTMLElement>('.mobile-picker-sheet-item')).find(row => row.textContent?.includes('New Worktree for All Folders'))!;
		row.click();
		await timeout(0);
		const checked = row.classList.contains('checked');
		mainContainer.querySelector<HTMLButtonElement>('.mobile-picker-sheet-done')?.click();
		assert.deepStrictEqual({ writes: services.provider.setSessionConfigValueArguments, errors: services.notificationErrors, checked }, { writes: [], errors: [], checked: false });
	});

	test('does not select New Worktree for All Folders once Dev Container execution is on', async () => {
		const services = setupServices(store);
		await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		services.workspaceObs.set(makeMultiFolderWorkspace(['/repo', '/other']), undefined);
		services.provider.config = makeWorktreeFoldersConfig('folder');
		const { container } = renderPicker(store, services);
		isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const item = services.actionWidget.items.find(item => item.item?.value === 'worktree:allFolders')!.item!;
		services.provider.devContainerEnabled = true;
		await services.actionWidget.delegate!.onSelect(item);
		await timeout(0);
		assert.deepStrictEqual(services.provider.setSessionConfigValueArguments, []);
	});

	test('disables both worktree choices but not Folder in the phone repository sheet with Dev Container execution', async () => {
		const services = setupServices(store);
		await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		services.workspaceObs.set(makeMultiFolderWorkspace(['/repo', '/other']), undefined);
		services.provider.config = makeWorktreeFoldersConfig('folder');
		services.provider.devContainerEnabled = true;
		const mainContainer = services.instantiationService.get(IWorkbenchLayoutService).mainContainer;
		mainContainer.classList.add('phone-layout');
		mainWindow.document.body.appendChild(mainContainer);
		store.add(toDisposable(() => mainContainer.remove()));
		const picker = store.add(services.instantiationService.createInstance(MobileAgentHostSessionConfigPicker, testChatSourceOf(services.sessionObs), { property: SessionConfigKey.Isolation }));
		const container = document.createElement('div');
		picker.render(container);
		container.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const isolationRows = Array.from(mainContainer.querySelectorAll<HTMLElement>('.mobile-picker-sheet-item')).slice(0, 3)
			.map(row => ({ label: row.querySelector('.mobile-picker-sheet-label')?.textContent, description: row.querySelector('.mobile-picker-sheet-description')?.textContent, disabled: row.getAttribute('aria-disabled') === 'true' }));
		mainContainer.querySelector<HTMLButtonElement>('.mobile-picker-sheet-done')?.click();
		assert.deepStrictEqual(isolationRows, [
			{ label: 'Folder', description: 'Works in the existing folders', disabled: false },
			{ label: 'Worktree', description: 'New Worktree cannot be combined with Dev Container execution.', disabled: true },
			{ label: 'New Worktree for All Folders', description: 'New Worktree cannot be combined with Dev Container execution.', disabled: true },
		]);
	});

	test('disables both worktree choices with the reason but not Branch in the isolation picker with Dev Container execution', async () => {
		const services = setupServices(store);
		await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		services.workspaceObs.set(makeMultiFolderWorkspace(['/repo', '/other']), undefined);
		services.provider.config = makeWorktreeFoldersConfig('folder');
		services.provider.devContainerEnabled = true;
		const { container } = renderPicker(store, services);
		isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		assert.deepStrictEqual(services.actionWidget.items.map(item => ({ value: item.item?.value, description: item.item?.description, disabled: !!item.disabled })), [
			{ value: 'folder', description: 'Works in the existing folders', disabled: false },
			{ value: 'worktree', description: 'New Worktree cannot be combined with Dev Container execution.', disabled: true },
			{ value: 'worktree:allFolders', description: 'New Worktree cannot be combined with Dev Container execution.', disabled: true },
		]);
	});

	test('completes New Worktree for All Folders for its draft when another session shows while the isolation resolves', async () => {
		const services = setupServices(store);
		await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
		services.workspaceObs.set(makeMultiFolderWorkspace(['/repo', '/other']), undefined);
		services.provider.config = makeWorktreeFoldersConfig('folder');
		const { container } = renderPicker(store, services);
		isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		services.provider.writeBarrier = new DeferredPromise<void>();
		await services.actionWidget.delegate!.onSelect(services.actionWidget.items.find(item => item.item?.value === 'worktree:allFolders')!.item!);
		services.sessionObs.set(otherActiveSession(services.activeSession), undefined);
		services.provider.writeBarrier.complete();
		await Promise.all(services.provider.trackedOperations);
		assert.deepStrictEqual({
			tracked: services.provider.trackedOperations.length,
			writes: services.provider.setSessionConfigValueArguments,
		}, {
			tracked: 1,
			writes: [
				{ sessionId: SESSION_ID, property: SessionConfigKey.Isolation, value: 'worktree' },
				{ sessionId: SESSION_ID, property: SessionConfigKey.WorktreeFolders, value: 'all' },
			],
		});
	});

	test('never shows a Worktree Folders picker, whether or not the isolation choice offers worktrees for all folders', async () => {
		const shown = [];
		for (const { isolation, repositories } of [
			{ isolation: { enum: ['folder', 'worktree', 'sandbox'] }, repositories: ['/repo', '/other'] },
			{ isolation: { enum: ['folder', 'worktree'], enumDynamic: true }, repositories: ['/repo', '/other'] },
			{ isolation: { enum: ['folder', 'worktree'], readOnly: true }, repositories: ['/repo', '/other'] },
			{ isolation: { enum: ['folder', 'worktree'] }, repositories: ['/repo'] },
			{ isolation: { enum: ['folder', 'worktree'] }, repositories: ['/repo', '/other'] },
		]) {
			const services = setupServices(store);
			await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
			services.workspaceObs.set(makeMultiFolderWorkspace(repositories), undefined);
			const config = makeWorktreeFoldersConfig('folder');
			services.provider.config = {
				...config,
				schema: { ...config.schema, properties: { ...config.schema.properties, [SessionConfigKey.Isolation]: { title: 'Isolation', type: 'string', ...isolation } } },
			};
			const { container } = renderPicker(store, services);
			shown.push(Array.from(container.querySelectorAll<HTMLElement>('[data-session-config-property]')).some(element => element.dataset.sessionConfigProperty === SessionConfigKey.WorktreeFolders));
		}
		assert.deepStrictEqual(shown, [false, false, false, false, false]);
	});

	test('counts a repository once across case variants of its path on a case-insensitive platform', async () => {
		const offers = [];
		for (const repositories of [['/C:/Repo', '/c:/repo'], ['//Server/Share/repo', '//server/share/REPO'], ['/C:/Repo', '/C:/Other']]) {
			const services = setupServices(store);
			services.instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri: extUriIgnorePathCase }));
			await services.configurationService.setUserConfiguration(SESSIONS_WORKSPACES_ENABLED_SETTING, true);
			services.workspaceObs.set(makeMultiFolderWorkspace(repositories), undefined);
			services.provider.config = makeWorktreeFoldersConfig('worktree');
			const { container } = renderPicker(store, services);
			isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			offers.push(services.actionWidget.items.some(item => item.item?.value === 'worktree:allFolders'));
		}
		assert.deepStrictEqual(offers, [false, false, true]);
	});

	for (const enumDynamic of [false, true]) {
		test(`isolation dropdown preserves provider-defined ${enumDynamic ? 'dynamic' : 'static'} options`, async () => {
			const services = setupServices(store);
			services.provider.completions = [
				{ value: 'folder', label: 'Folder' },
				{ value: 'worktree', label: 'Worktree' },
				{ value: 'sandbox', label: 'Sandbox' },
			];
			services.provider.config = {
				schema: {
					type: 'object',
					properties: {
						[SessionConfigKey.Isolation]: {
							type: 'string', title: 'Isolation', enumDynamic,
							enum: enumDynamic ? ['folder', 'worktree'] : ['folder', 'worktree', 'sandbox'],
							enumLabels: enumDynamic ? ['Folder', 'Worktree'] : ['Folder', 'Worktree', 'Sandbox'],
						},
					},
				},
				values: { [SessionConfigKey.Isolation]: 'folder' },
			};
			const { container } = renderPicker(store, services);
			isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			const items = services.actionWidget.items.map(item => ({ value: item.item?.value, label: item.label }));
			await services.actionWidget.delegate!.onSelect(services.actionWidget.items.find(item => item.item?.value === 'sandbox')!.item!);
			await timeout(0);
			assert.deepStrictEqual({
				items,
				selections: services.provider.setSessionConfigValueArguments,
				label: isolationSlot(container)?.textContent,
			}, {
				items: services.provider.completions,
				selections: [{ sessionId: SESSION_ID, property: SessionConfigKey.Isolation, value: 'sandbox' }],
				label: 'Sandbox',
			});
		});
	}

	test('marks the non-interactive toolbar host for focus-outline suppression', () => {
		const services = setupServices(store);
		const { container } = renderPicker(store, services);

		assert.strictEqual(container.classList.contains('sessions-chat-agent-host-config-host'), true);
	});

	test('renders one repository control per toolbar action view item', () => {
		const services = setupServices(store);
		const isolationPicker = store.add(services.instantiationService.createInstance(AgentHostSessionConfigPicker, testChatSourceOf(services.sessionObs), { property: SessionConfigKey.Isolation }));
		const branchPicker = store.add(services.instantiationService.createInstance(AgentHostSessionConfigPicker, testChatSourceOf(services.sessionObs), { property: SessionConfigKey.Branch }));
		const isolationContainer = document.createElement('div');
		const branchContainer = document.createElement('div');
		isolationPicker.render(isolationContainer);
		branchPicker.render(branchContainer);
		isolationPicker.setFocusable(true);
		branchPicker.setFocusable(false);

		assert.deepStrictEqual({
			isolation: {
				controls: isolationContainer.querySelectorAll('.sessions-chat-picker-slot').length,
				hasIsolation: !!isolationSlot(isolationContainer),
				hasBranch: !!branchSlot(isolationContainer),
				tabIndex: isolationContainer.querySelector<HTMLElement>('[tabindex]')?.tabIndex,
			},
			branch: {
				controls: branchContainer.querySelectorAll('.sessions-chat-picker-slot').length,
				hasIsolation: !!isolationSlot(branchContainer),
				hasBranch: !!branchSlot(branchContainer),
				tabIndex: branchContainer.querySelector<HTMLElement>('[tabindex]')?.tabIndex,
			},
		}, {
			isolation: { controls: 1, hasIsolation: true, hasBranch: false, tabIndex: 0 },
			branch: { controls: 1, hasIsolation: false, hasBranch: true, tabIndex: -1 },
		});
	});

	test('contributes worktree before branch in the new session composer layout', async () => {
		const services = setupServices(store);
		services.instantiationService.stub(IActionViewItemService, new class extends mock<IActionViewItemService>() {
			override readonly onDidChange = Event.None;
			override register() { return toDisposable(() => { }); }
		}());
		services.instantiationService.stub(IWorkbenchLayoutService, new class extends mock<IWorkbenchLayoutService>() {
			override readonly mainContainer = document.createElement('div');
		}());
		services.instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly gridShown = constObservable([services.activeSession]);
			override readonly slotPanes = testGridPanes(this.gridShown);
		}());
		store.add(services.instantiationService.createInstance(AgentHostSessionConfigPickerContribution));

		const entries = MenuRegistry.getMenuItems(Menus.NewSessionRepositoryConfig)
			.filter(isIMenuItem)
			.filter(item => item.command.id.startsWith('sessions.agentHost.sessionConfigPicker.'))
			.map(item => typeof item.command.title === 'string' ? item.command.title : item.command.title.value);

		assert.deepStrictEqual(entries, ['Isolation', 'Base Branch']);

		await services.configurationService.setUserConfiguration(ENVIRONMENT_PICKER_SETTING, true);
		services.configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
			affectsConfiguration: () => true,
		}));
		const localEntries = MenuRegistry.getMenuItems(Menus.NewSessionRepositoryConfig)
			.filter(isIMenuItem)
			.filter(item => item.command.id.startsWith('sessions.agentHost.sessionConfigPicker.'))
			.map(item => typeof item.command.title === 'string' ? item.command.title : item.command.title.value);
		assert.deepStrictEqual(localEntries, entries);
	});

	test('offers a quick chat of a new session the host options that need no workspace', () => {
		const services = setupServices(store);
		const repository = makeRepoConfig('main');
		services.provider.config = {
			...repository,
			schema: { ...repository.schema, properties: { ...repository.schema.properties, runner: { title: 'Runner', description: '', type: 'string', enum: ['*', 'm1'], enumLabels: ['Any runner', 'm1'] } } },
		};
		services.instantiationService.stub(IActionViewItemService, new class extends mock<IActionViewItemService>() {
			override readonly onDidChange = Event.None;
			override register() { return toDisposable(() => { }); }
		}());
		services.instantiationService.stub(IWorkbenchLayoutService, new class extends mock<IWorkbenchLayoutService>() {
			override readonly mainContainer = document.createElement('div');
		}());
		services.instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly gridShown = constObservable([services.activeSession]);
			override readonly slotPanes = testGridPanes(this.gridShown);
		}());
		store.add(services.instantiationService.createInstance(AgentHostSessionConfigPickerContribution));

		const context = new Context(1, null);
		context.setValue(ChatContextKeys.enabled.key, true);
		context.setValue(SessionIdContext.key, SESSION_ID);
		const shown = (quickChat: boolean) => {
			context.setValue(IsQuickChatSessionContext.key, quickChat);
			return MenuRegistry.getMenuItems(Menus.NewSessionRepositoryConfig)
				.filter(isIMenuItem)
				.filter(item => item.command.id.startsWith('sessions.agentHost.sessionConfigPicker.') && (item.when?.evaluate(context) ?? true))
				.map(item => typeof item.command.title === 'string' ? item.command.title : item.command.title.value);
		};

		assert.deepStrictEqual({ workspace: shown(false), quickChat: shown(true) }, { workspace: ['Isolation', 'Base Branch', 'Runner'], quickChat: ['Runner'] });
	});

	test('repository pickers keep their menu action so the composer can identify them', async () => {
		const services = setupServices(store);
		const providers = new Map<string, IActionViewItemFactory>();
		services.instantiationService.stub(IActionViewItemService, new class extends mock<IActionViewItemService>() {
			override readonly onDidChange = Event.None;
			override register(menu: MenuId, commandId: string | MenuId, provider: IActionViewItemFactory) {
				if (menu !== Menus.NewSessionRepositoryConfig) {
					return toDisposable(() => { });
				}
				providers.set(String(commandId), provider);
				return toDisposable(() => providers.delete(String(commandId)));
			}
		}());
		services.instantiationService.stub(IWorkbenchLayoutService, new class extends mock<IWorkbenchLayoutService>() {
			override readonly mainContainer = document.createElement('div');
		}());
		services.instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly gridShown = constObservable([services.activeSession]);
			override readonly slotPanes = testGridPanes(this.gridShown);
		}());
		services.instantiationService.stub(ISessionHost, upcastPartial<ISessionHost>(testChatSourceOf(constObservable(services.activeSession))));
		store.add(services.instantiationService.createInstance(AgentHostSessionConfigPickerContribution));

		const actionIds = Array.from(providers, ([commandId, provider]) => {
			const action = toAction({ id: commandId, label: commandId, run: () => { } });
			const item = provider(action, {}, services.instantiationService, mainWindow.vscodeWindowId);
			if (item) {
				store.add(item);
			}
			return item?.action.id === commandId;
		});

		assert.deepStrictEqual({ count: actionIds.length > 0, allKeepAction: actionIds.every(Boolean) }, { count: true, allKeepAction: true });
	});

	test('refreshes repository menu items only for configuration changes of visible sessions', () => {
		const services = setupServices(store);
		services.instantiationService.stub(IActionViewItemService, new class extends mock<IActionViewItemService>() {
			override readonly onDidChange = Event.None;
			override register() { return toDisposable(() => { }); }
		}());
		services.instantiationService.stub(IWorkbenchLayoutService, new class extends mock<IWorkbenchLayoutService>() {
			override readonly mainContainer = document.createElement('div');
		}());
		services.instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly gridShown = constObservable([services.activeSession]);
			override readonly slotPanes = testGridPanes(this.gridShown);
		}());
		store.add(services.instantiationService.createInstance(AgentHostSessionConfigPickerContribution));
		const repositoryItems = () => MenuRegistry.getMenuItems(Menus.NewSessionRepositoryConfig)
			.filter(isIMenuItem)
			.filter(item => item.command.id.startsWith('sessions.agentHost.sessionConfigPicker.'));
		const initial = repositoryItems();

		services.provider.fireSessionConfigChange('local-agent-host:other');
		const afterOtherSession = repositoryItems();
		services.provider.fireSessionConfigChange(SESSION_ID);
		const afterVisibleSession = repositoryItems();

		assert.deepStrictEqual({
			hasItems: initial.length > 0,
			keptForOtherSession: afterOtherSession.length === initial.length && afterOtherSession.every((item, index) => item === initial[index]),
			refreshedForVisibleSession: afterVisibleSession.every(item => !initial.includes(item)),
		}, { hasItems: true, keptForOtherSession: true, refreshedForVisibleSession: true });
	});

	test('restores pointer and keyboard focus without leaving pointer focus visible', async () => {
		const services = setupServices(store);
		const { container } = renderPicker(store, services);
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		const trigger = branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!;
		let focusCalls = 0;
		trigger.focus = () => focusCalls++;

		trigger.click();
		await new Promise(resolve => setTimeout(resolve));
		services.actionWidget.delegate!.onHide();
		const pointerFocusCalls = focusCalls;

		trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		await new Promise(resolve => setTimeout(resolve));
		services.actionWidget.delegate!.onHide();

		assert.deepStrictEqual({
			pointerFocusCalls,
			keyboardFocusCalls: focusCalls,
		}, {
			pointerFocusCalls: 1,
			keyboardFocusCalls: 2,
		});
	});

	test('keeps the repository action bar active only while the branch picker is open', async () => {
		const services = setupServices(store);
		services.provider.config = makeRepoConfig('main');
		services.provider.config.schema.properties.other = {
			title: 'Other', description: '', type: 'string',
			enum: ['one', 'two'],
		};
		services.provider.config.values.other = 'one';
		const { container } = renderPicker(store, services);
		const repositoryConfigContainer = document.createElement('div');
		repositoryConfigContainer.classList.add('new-chat-repo-config-container');
		repositoryConfigContainer.appendChild(container);
		const trigger = branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!;
		const otherTrigger = Array.from(container.querySelectorAll<HTMLElement>('.sessions-chat-picker-slot'))
			.at(-1)!
			.querySelector<HTMLElement>('a.action-label')!;

		const beforeOpen = {
			expanded: trigger.getAttribute('aria-expanded'),
			repositoryPickerOpen: repositoryConfigContainer.getAttribute('data-picker-open'),
		};
		otherTrigger.click();
		await new Promise(resolve => setTimeout(resolve));
		const otherPickerOpen = {
			expanded: otherTrigger.getAttribute('aria-expanded'),
			repositoryPickerOpen: repositoryConfigContainer.getAttribute('data-picker-open'),
		};
		services.actionWidget.delegate!.onHide();
		trigger.click();
		await new Promise(resolve => setTimeout(resolve));
		const whileOpen = {
			expanded: trigger.getAttribute('aria-expanded'),
			repositoryPickerOpen: repositoryConfigContainer.getAttribute('data-picker-open'),
		};
		services.actionWidget.delegate!.onHide();
		const afterClose = {
			expanded: trigger.getAttribute('aria-expanded'),
			repositoryPickerOpen: repositoryConfigContainer.getAttribute('data-picker-open'),
		};

		assert.deepStrictEqual({ beforeOpen, otherPickerOpen, whileOpen, afterClose }, {
			beforeOpen: { expanded: 'false', repositoryPickerOpen: null },
			otherPickerOpen: { expanded: 'true', repositoryPickerOpen: null },
			whileOpen: { expanded: 'true', repositoryPickerOpen: 'true' },
			afterClose: { expanded: 'false', repositoryPickerOpen: null },
		});
	});

	test('places mode immediately before approvals in new and running session toolbars', () => {
		const summarize = (menu: MenuId, ids: readonly string[]) => MenuRegistry.getMenuItems(menu)
			.filter(isIMenuItem)
			.filter(item => ids.includes(item.command.id))
			.map(item => ({ id: item.command.id, order: item.order }))
			.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

		const newSessionIds = [
			'sessions.agentHost.newSessionModePicker',
			'sessions.agentHost.newSessionApprovePicker',
			'sessions.agentHost.newSessionPermissionModePicker',
		];
		const runningSessionIds = [
			'sessions.agentHost.runningSessionModePicker',
			'sessions.agentHost.runningSessionConfigPicker',
			'sessions.agentHost.runningSessionPermissionModePicker',
		];

		assert.deepStrictEqual({
			newSessionPrimary: summarize(Menus.NewSessionChatInputToolbar, newSessionIds),
			newSessionSecondary: summarize(Menus.NewSessionControl, newSessionIds),
			runningSessionPrimary: summarize(MenuId.ChatInput, runningSessionIds),
			runningSessionSecondary: summarize(MenuId.ChatInputSecondary, runningSessionIds),
		}, {
			newSessionPrimary: [],
			newSessionSecondary: [
				{ id: 'sessions.agentHost.newSessionModePicker', order: 0 },
				{ id: 'sessions.agentHost.newSessionApprovePicker', order: 1 },
				{ id: 'sessions.agentHost.newSessionPermissionModePicker', order: 2 },
			],
			runningSessionPrimary: [
				{ id: 'sessions.agentHost.runningSessionModePicker', order: 0.1 },
				{ id: 'sessions.agentHost.runningSessionConfigPicker', order: 0.2 },
				{ id: 'sessions.agentHost.runningSessionPermissionModePicker', order: 0.3 },
			],
			runningSessionSecondary: [
				{ id: 'sessions.agentHost.runningSessionModePicker', order: 9 },
				{ id: 'sessions.agentHost.runningSessionConfigPicker', order: 10 },
				{ id: 'sessions.agentHost.runningSessionPermissionModePicker', order: 11 },
			],
		});
	});

	test('places running session controls from the scoped composer layout, and none with AI features disabled', () => {
		const runningSessionIds = [
			'sessions.agentHost.runningSessionModePicker',
			'sessions.agentHost.runningSessionConfigPicker',
			'sessions.agentHost.runningSessionPermissionModePicker',
			'sessions.agentHost.runningSessionCodexApprovalsPicker',
		];
		const context = new Context(1, null);
		context.setValue(ChatContextKeys.enabled.key, true);
		context.setValue(ChatContextKeys.chatIsAgentHostSession.key, true);
		// The chat input of a session host's scope.
		context.setValue(InSessionHostScopeContext.key, true);
		const visible = (menu: MenuId) => MenuRegistry.getMenuItems(menu)
			.filter(isIMenuItem)
			.filter(item => runningSessionIds.includes(item.command.id))
			.filter(item => item.when?.evaluate(context) ?? true)
			.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
			.map(item => item.command.id);

		const legacy = {
			primary: visible(MenuId.ChatInput),
			secondary: visible(MenuId.ChatInputSecondary),
		};
		context.setValue(SessionUsesExperimentalComposerLayoutContext.key, true);
		const experimental = {
			primary: visible(MenuId.ChatInput),
			secondary: visible(MenuId.ChatInputSecondary),
		};
		context.setValue(ChatContextKeys.enabled.key, false);
		const aiDisabledExperimental = [...visible(MenuId.ChatInput), ...visible(MenuId.ChatInputSecondary)];
		context.setValue(SessionUsesExperimentalComposerLayoutContext.key, false);
		const aiDisabled = { experimental: aiDisabledExperimental, legacy: [...visible(MenuId.ChatInput), ...visible(MenuId.ChatInputSecondary)] };

		assert.deepStrictEqual({ legacy, experimental, aiDisabled }, {
			legacy: { primary: [], secondary: runningSessionIds },
			experimental: { primary: runningSessionIds, secondary: [] },
			aiDisabled: { experimental: [], legacy: [] },
		});
	});

	test('picker action view items expose responsive compact state', () => {
		let pickerAnchor: HTMLElement | undefined;
		const item = store.add(new PickerActionViewItem({
			render: container => {
				const trigger = document.createElement('a');
				trigger.classList.add('action-label');
				trigger.tabIndex = 0;
				container.appendChild(trigger);
				return trigger;
			},
			showPicker: anchor => {
				pickerAnchor = anchor;
				return true;
			},
			dispose: () => { },
		}));
		const container = document.createElement('div');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		const overflowAnchor = document.createElement('button');
		item.render(container);
		item.setFocusable(true);
		item.focus();
		const expanded = {
			compact: item.isCompact(),
			className: container.classList.contains('compact-picker'),
		};

		item.setCompact(true);
		item.setFocusable(true);
		item.focus();
		item.show(overflowAnchor);
		const compact = {
			compact: item.isCompact(),
			className: container.classList.contains('compact-picker'),
			usesOverflowAnchor: pickerAnchor === overflowAnchor,
			wrapperTabIndex: container.tabIndex,
			tabbableDescendants: container.querySelectorAll('[tabindex="0"]').length,
			triggerFocused: item.isFocused(),
		};

		assert.deepStrictEqual({ expanded, compact }, {
			expanded: { compact: false, className: false },
			compact: {
				compact: true,
				className: true,
				usesOverflowAnchor: true,
				wrapperTabIndex: -1,
				tabbableDescendants: 1,
				triggerFocused: true,
			},
		});
	});

	test('picker action view items delegate focus to nested controls', () => {
		let pickerContainer: HTMLElement | undefined;
		const item = store.add(new PickerActionViewItem({
			render: container => {
				pickerContainer = document.createElement('div');
				container.appendChild(pickerContainer);
			},
			dispose: () => { },
		}));
		const container = document.createElement('div');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		item.render(container);

		item.setFocusable(true);
		const focusTarget = document.createElement('button');
		focusTarget.tabIndex = 0;
		pickerContainer?.appendChild(focusTarget);
		item.focus();
		const focused = {
			wrapperTabIndex: container.tabIndex,
			focusedInnerControl: document.activeElement === focusTarget,
			itemFocused: item.isFocused(),
		};
		item.blur();

		assert.deepStrictEqual({ focused, focusedAfterBlur: document.activeElement === focusTarget }, {
			focused: {
				wrapperTabIndex: -1,
				focusedInnerControl: true,
				itemFocused: true,
			},
			focusedAfterBlur: false,
		});
	});

	test('repository picker action view items use the toolbar roving tab stop', () => {
		const createItem = () => {
			const item = store.add(new PickerActionViewItem({
				render: container => {
					const trigger = document.createElement('button');
					trigger.tabIndex = 0;
					container.appendChild(trigger);
					return trigger;
				},
				dispose: () => { },
			}, undefined, true));
			const container = document.createElement('div');
			document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));
			item.render(container);
			return { item, trigger: container.querySelector<HTMLElement>('button')! };
		};
		const first = createItem();
		const second = createItem();

		first.item.setFocusable(true);
		second.item.setFocusable(false);
		const initialTabIndexes = [first.trigger.tabIndex, second.trigger.tabIndex];
		first.item.blur();
		second.item.focus();

		assert.deepStrictEqual({
			initialTabIndexes,
			focusedTabIndexes: [first.trigger.tabIndex, second.trigger.tabIndex],
			secondFocused: document.activeElement === second.trigger,
		}, {
			initialTabIndexes: [0, -1],
			focusedTabIndexes: [-1, 0],
			secondFocused: true,
		});
	});

	test('generic auto-approve chips retain their contextual accessible name', () => {
		const services = setupServices(store);
		const picker = store.add(services.instantiationService.createInstance(AlwaysRenderConfigPicker, testChatSourceOf(services.sessionObs), undefined));
		const trigger = document.createElement('span');
		picker.renderTriggerForTest(trigger, SessionConfigKey.AutoApprove, {
			title: 'Approval Mode',
			type: 'string',
			enum: ['assisted'],
			enumLabels: ['Assisted'],
			readOnly: true,
		}, 'assisted', true);

		assert.deepStrictEqual({
			ariaLabel: trigger.getAttribute('aria-label'),
			warning: trigger.classList.contains('warning'),
		}, {
			ariaLabel: 'Approval Mode: Assisted, Read-Only',
			warning: true,
		});
	});

	test('generic approval choices announce their badges without losing accessible descriptions', async () => {
		const services = setupServices(store);
		services.provider.config = {
			schema: {
				type: 'object',
				properties: {
					autoApprove: {
						title: 'Approvals',
						type: 'string',
						enum: ['default', 'assisted', 'custom'],
						enumLabels: ['Manual permissions', 'Assisted permissions', 'Custom permissions'],
					},
				},
			},
			values: { autoApprove: 'default' },
		};
		const picker = store.add(services.instantiationService.createInstance(AlwaysRenderConfigPicker, testChatSourceOf(services.sessionObs), { property: SessionConfigKey.AutoApprove }));
		const container = document.createElement('div');
		picker.render(container);
		container.querySelector<HTMLElement>('.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));

		const getAriaLabel = services.actionWidget.accessibilityProvider?.getAriaLabel;
		assert.ok(getAriaLabel);
		const assisted = services.actionWidget.items.find(item => item.item?.value === 'assisted');
		assert.ok(assisted);
		assert.deepStrictEqual({
			choices: services.actionWidget.items.map(item => ({ label: getAriaLabel(item), badge: item.badge })),
			withDescription: getAriaLabel({ ...assisted, ariaDescription: 'Evaluates risk before running tools' }),
			descriptionOnly: getAriaLabel({ ...assisted, badge: undefined, ariaDescription: 'Evaluates risk before running tools' }),
		}, {
			choices: [
				{ label: 'Manual permissions', badge: undefined },
				{ label: 'Assisted permissions, Recommended', badge: 'Recommended' },
				{ label: 'Custom permissions', badge: undefined },
			],
			withDescription: 'Assisted permissions, Recommended, Evaluates risk before running tools',
			descriptionOnly: 'Assisted permissions, Evaluates risk before running tools',
		});
	});

	test('branch chip tracks host-reported uncommitted changes', () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('main');
		services.workspaceObs.set(makeWorkspace(3), undefined);
		const { container } = renderPicker(store, services);

		const initiallyDirty = branchState(container);
		services.workspaceObs.set(makeWorkspace(0), undefined);
		const clean = branchState(container);
		services.workspaceObs.set(makeWorkspace(2), undefined);
		const dirtyAfterUpdate = branchState(container);
		services.workspaceObs.set(makeWorkspace(2, 'dev'), undefined);
		const differentBranch = branchState(container);

		assert.deepStrictEqual({ initiallyDirty, clean, dirtyAfterUpdate, differentBranch }, {
			initiallyDirty: {
				icon: 'codicon-git-branch-changes',
				ariaLabel: 'Base Branch: main, Uncommitted Files',
			},
			clean: {
				icon: 'codicon-git-branch',
				ariaLabel: 'Base Branch: main',
			},
			dirtyAfterUpdate: {
				icon: 'codicon-git-branch-changes',
				ariaLabel: 'Base Branch: main, Uncommitted Files',
			},
			differentBranch: {
				icon: 'codicon-git-branch',
				ariaLabel: 'Base Branch: main',
			},
		});
	});

	test('uncommitted files count shows the number after Branch, and its picker lists a few files below the options with a row that counts the rest', async () => {
		const services = setupServices(store);
		const changes: IChatSessionFileChange2[] = ['src/app.ts', 'README.md', 'src/todo.ts', 'src/store.ts', 'src/view.ts']
			.map(path => ({ uri: URI.file(`/repo/${path}`), modifiedUri: URI.file(`/repo/${path}`), insertions: 4, deletions: 1 }));
		const suggestions = new TestWorktreeSuggestionService(WorktreeSuggestionVariant.UncommittedFilesCount, changes, changes.length);
		services.instantiationService.stub(IWorktreeSuggestionService, suggestions);
		services.provider.config = makeRepoConfig('main', 'folder');
		services.workspaceObs.set(makeWorkspace(changes.length), undefined);
		const { container } = renderAttachedPicker(store, services);
		const trigger = isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!;

		const shown = {
			label: trigger.textContent,
			count: trigger.querySelector('.sessions-chat-uncommitted-count.visible')?.textContent ?? null,
			ariaLabel: trigger.getAttribute('aria-label'),
		};
		trigger.click();
		await timeout(0);
		const opened = {
			rows: services.actionWidget.items.map(item => item.kind === ActionListItemKind.Separator
				? (item.label ? `[${item.label}]` : '|')
				: [item.label, item.badge, item.detail].filter(Boolean).join(' · ')),
			header: services.actionWidget.listOptions?.headerText,
			className: services.actionWidget.listOptions?.className,
		};
		const ariaLabel = services.actionWidget.accessibilityProvider!.getAriaLabel!(services.actionWidget.items.find(item => item.label === 'app.ts')!);
		for (const label of ['2 more', 'New Worktree']) {
			await services.actionWidget.delegate!.onSelect(services.actionWidget.items.find(item => item.label === label)!.item!);
		}
		await timeout(0);

		assert.deepStrictEqual({ shown, opened, ariaLabel, calls: suggestions.calls, selections: services.provider.setSessionConfigValueArguments }, {
			shown: { label: 'Branch5', count: '5', ariaLabel: 'Isolation: Branch. main has 5 uncommitted files. On Branch, the agent works alongside them.' },
			opened: {
				rows: [
					'Branch · Works alongside your 5 uncommitted files',
					'New Worktree · Recommended · Creates a separate copy for this session',
					'[5 Modified Files]',
					'app.ts',
					'README.md',
					'todo.ts',
					'2 more',
				],
				header: undefined,
				className: 'sessions-chat-isolation-listed-changes',
			},
			ariaLabel: 'app.ts, 5 Modified Files',
			calls: [
				'shown:uncommittedFilesCount',
				'opened:uncommittedFilesCount',
				'reviewChanges:uncommittedFilesCount',
				'accepted:uncommittedFilesCount',
			],
			selections: [{ sessionId: SESSION_ID, property: SessionConfigKey.Isolation, value: 'worktree' }],
		});
	});

	test('inline hint opens the isolation picker with New Worktree recommended and focused, without a header, until the user keeps Branch or closes the hint', async () => {
		const services = setupServices(store);
		const suggestions = new TestWorktreeSuggestionService(WorktreeSuggestionVariant.InlineHint);
		services.instantiationService.stub(IWorktreeSuggestionService, suggestions);
		services.provider.config = makeRepoConfig('main', 'folder');
		services.workspaceObs.set(makeWorkspace(3), undefined);
		const { container } = renderAttachedPicker(store, services);
		const trigger = isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!;
		const chip = { label: trigger.textContent, ariaLabel: trigger.getAttribute('aria-label') };

		services.instantiationService.get(ISessionInputPickerVisibility).focusPicker('worktree', { focusValue: 'worktree' });
		await timeout(0);
		const opened = {
			rows: services.actionWidget.items.map(item => [item.label, item.badge, item.detail].filter(Boolean).join(' · ')),
			focused: services.actionWidget.focusedItem?.item?.value,
			header: services.actionWidget.listOptions?.headerText,
		};
		await services.actionWidget.delegate!.onSelect(services.actionWidget.items.find(item => item.item?.value === 'folder')!.item!);
		trigger.click();
		await timeout(0);
		const afterKeepingBranch = services.actionWidget.items.map(item => [item.label, item.badge, item.detail].filter(Boolean).join(' · '));

		// A hint closed for good no longer recommends New Worktree either, in any session.
		const closed = new TestWorktreeSuggestionService(WorktreeSuggestionVariant.InlineHint);
		closed.closeHint();
		services.instantiationService.stub(IWorktreeSuggestionService, closed);
		const { container: closedContainer } = renderAttachedPicker(store, services);
		isolationSlot(closedContainer)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const afterClosingHint = services.actionWidget.items.map(item => [item.label, item.badge].filter(Boolean).join(' · '));

		assert.deepStrictEqual({ chip, opened, afterKeepingBranch, afterClosingHint, calls: suggestions.calls }, {
			chip: { label: 'Branch', ariaLabel: 'Isolation: Branch' },
			opened: {
				rows: ['Branch · Works alongside your 3 uncommitted files', 'New Worktree · Recommended · Creates a separate copy for this session'],
				focused: 'worktree',
				header: undefined,
			},
			afterKeepingBranch: ['Branch · Works in the repository already on this computer', 'New Worktree · Creates a separate copy for this session'],
			afterClosingHint: ['Branch', 'New Worktree'],
			calls: ['declined:inlineHint'],
		});
	});

	test('isolation picker recommends New Worktree with a secondary badge once the user has started a session in a new worktree', async () => {
		const services = setupServices(store);
		const suggestions = new TestWorktreeSuggestionService(WorktreeSuggestionVariant.InlineHint);
		services.instantiationService.stub(IWorktreeSuggestionService, suggestions);
		services.provider.config = makeRepoConfig('main', 'folder');
		services.workspaceObs.set(makeWorkspace(3), undefined);
		const { container } = renderAttachedPicker(store, services);
		const trigger = isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!;
		const recommendation = async () => {
			trigger.click();
			await timeout(0);
			const worktree = services.actionWidget.items.find(item => item.item?.value === 'worktree');
			return { badge: worktree?.badge, className: worktree?.className };
		};

		const firstTime = await recommendation();
		suggestions.worktreeSessionCreated.set(true, undefined);
		const afterWorktreeSession = await recommendation();

		assert.deepStrictEqual({ firstTime, afterWorktreeSession }, {
			firstTime: { badge: 'Recommended', className: undefined },
			afterWorktreeSession: { badge: 'Recommended', className: 'sessions-chat-config-secondary-badge' },
		});
	});

	test('uncommitted files count lists the files once they load while its picker is open, until it closes', async () => {
		const services = setupServices(store);
		const suggestions = new TestWorktreeSuggestionService(WorktreeSuggestionVariant.UncommittedFilesCount, undefined, 2);
		services.instantiationService.stub(IWorktreeSuggestionService, suggestions);
		services.provider.config = makeRepoConfig('main', 'folder');
		services.workspaceObs.set(makeWorkspace(2), undefined);
		const { container } = renderAttachedPicker(store, services);
		const change = (path: string): IChatSessionFileChange2 => ({ uri: URI.file(`/repo/${path}`), modifiedUri: URI.file(`/repo/${path}`), insertions: 1, deletions: 0 });
		const rows = () => services.actionWidget.items.map(item => item.kind === ActionListItemKind.Separator ? `[${item.label}]` : item.label);

		isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);
		const whileLoading = rows();
		suggestions.setChanges([change('src/app.ts'), change('README.md')]);
		const loaded = rows();
		services.actionWidget.delegate!.onHide!();
		suggestions.setChanges([change('src/app.ts')]);

		assert.deepStrictEqual({ whileLoading, loaded, afterClosing: rows(), updates: services.actionWidget.events.filter(event => event === 'updateItems').length }, {
			whileLoading: ['Branch', 'New Worktree'],
			loaded: ['Branch', 'New Worktree', '[2 Modified Files]', 'app.ts', 'README.md'],
			afterClosing: ['Branch', 'New Worktree', '[2 Modified Files]', 'app.ts', 'README.md'],
			updates: 1,
		});
	});

	test('uncommitted files count counts as shown only while the count shows, or once its picker lists the files', async () => {
		const services = setupServices(store);
		const suggestions = new TestWorktreeSuggestionService(WorktreeSuggestionVariant.Off, []);
		services.instantiationService.stub(IWorktreeSuggestionService, suggestions);
		services.provider.config = makeRepoConfig('main', 'folder');
		services.workspaceObs.set(makeWorkspace(3), undefined);
		// An icon-only chip leaves the count out.
		const styles = store.add(new DisposableStore());
		createStyleSheet(undefined, style => style.textContent = '.sessions-chat-uncommitted-count { display: none !important; }', styles);
		const { container } = renderAttachedPicker(store, services);

		suggestions.variant.set(WorktreeSuggestionVariant.UncommittedFilesCount, undefined);
		const whileHidden = [...suggestions.calls];
		isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await timeout(0);

		assert.deepStrictEqual({ whileHidden, afterOpening: suggestions.calls }, {
			whileHidden: [],
			afterOpening: ['shown:uncommittedFilesCount', 'opened:uncommittedFilesCount'],
		});
	});

	test('expanded branch picker marks only the checked-out branch as having uncommitted files', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('main');
		services.provider.completions = [
			{ value: 'dev', label: 'dev' },
			{ value: 'main', label: 'main' },
		];
		services.workspaceObs.set(makeWorkspace(2, 'dev'), undefined);
		const { container } = renderPicker(store, services);

		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!
			.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		await new Promise(resolve => setTimeout(resolve));

		const plural = services.actionWidget.items.map(item => ({
			kind: item.kind,
			label: item.label,
			icon: item.group?.icon?.id,
			checked: item.item?.checked,
			detail: item.detail,
			ariaDescription: item.ariaDescription,
			toolbarActions: item.toolbarActions?.map(action => ({ id: action.id, label: action.label })),
		}));

		services.workspaceObs.set(makeWorkspace(1, 'dev'), undefined);
		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!
			.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		await new Promise(resolve => setTimeout(resolve));
		const singularItem = services.actionWidget.items.find(item => item.label === 'dev');
		const singular = {
			detail: singularItem?.detail,
			ariaDescription: singularItem?.ariaDescription,
		};

		services.workspaceObs.set(makeWorkspace(0, 'dev'), undefined);
		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!
			.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		await new Promise(resolve => setTimeout(resolve));
		const cleanToolbarActions = services.actionWidget.items
			.find(item => item.label === 'dev')?.toolbarActions?.map(action => ({ id: action.id, label: action.label }));

		services.provider.completions = [{ value: 'main', label: 'main' }];
		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!
			.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		await new Promise(resolve => setTimeout(resolve));
		const singleResultKinds = services.actionWidget.items.map(item => item.kind);

		assert.deepStrictEqual({ plural, singular, cleanToolbarActions, singleResultKinds }, {
			plural: [
				{
					kind: ActionListItemKind.Action,
					label: 'dev',
					icon: Codicon.gitBranchChanges.id,
					checked: undefined,
					detail: '2 uncommitted files',
					ariaDescription: '2 uncommitted files',
					toolbarActions: [{
						id: 'sessions.agentHost.showBranchChanges',
						label: 'Show Changes',
					}],
				},
				{
					kind: ActionListItemKind.Separator,
					label: 'Branches',
					icon: undefined,
					checked: undefined,
					detail: undefined,
					ariaDescription: undefined,
					toolbarActions: undefined,
				},
				{
					kind: ActionListItemKind.Action,
					label: 'main',
					icon: Codicon.gitBranch.id,
					checked: undefined,
					detail: undefined,
					ariaDescription: undefined,
					toolbarActions: undefined,
				},
			],
			singular: {
				detail: '1 uncommitted file',
				ariaDescription: '1 uncommitted file',
			},
			cleanToolbarActions: [{
				id: 'sessions.agentHost.showBranchChanges',
				label: 'Show Changes',
			}],
			singleResultKinds: [ActionListItemKind.Action],
		});
	});

	test('worktree branch picker groups the tracked upstream with the current branch and selects it', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('feature', 'worktree');
		services.provider.completions = [
			{ value: 'dev', label: 'dev' },
			{ value: 'feature', label: 'feature' },
			{ value: 'main', label: 'main' },
		];
		services.workspaceObs.set(makeWorkspace(undefined, 'feature', 'origin/feature'), undefined);
		const { container } = renderPicker(store, services);

		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));
		const items = services.actionWidget.items.map(item => ({
			kind: item.kind,
			label: item.label,
			value: item.item?.value,
			checked: item.item?.checked,
			icon: item.group?.icon?.id,
			accessibleChecked: services.actionWidget.accessibilityProvider?.isChecked?.(item),
		}));
		services.actionWidget.delegate?.onSelect({ value: 'origin/feature', label: 'origin/feature' });
		await new Promise(resolve => setTimeout(resolve));

		assert.deepStrictEqual({
			items,
			focusedBranch: services.actionWidget.focusedItem?.item?.value,
			configUpdates: services.provider.setSessionConfigValueArguments,
			checkoutInvocations: services.checkoutInvocations,
		}, {
			items: [
				{ kind: ActionListItemKind.Action, label: 'origin/feature', value: 'origin/feature', checked: undefined, icon: Codicon.gitBranch.id, accessibleChecked: undefined },
				{ kind: ActionListItemKind.Action, label: 'feature', value: 'feature', checked: undefined, icon: Codicon.gitBranch.id, accessibleChecked: undefined },
				{ kind: ActionListItemKind.Separator, label: 'Branches', value: undefined, checked: undefined, icon: undefined, accessibleChecked: undefined },
				{ kind: ActionListItemKind.Action, label: 'dev', value: 'dev', checked: undefined, icon: Codicon.gitBranch.id, accessibleChecked: undefined },
				{ kind: ActionListItemKind.Action, label: 'main', value: 'main', checked: undefined, icon: Codicon.gitBranch.id, accessibleChecked: undefined },
			],
			focusedBranch: 'feature',
			configUpdates: [{ sessionId: SESSION_ID, property: SessionConfigKey.Branch, value: 'origin/feature' }],
			checkoutInvocations: [],
		});
	});

	test('groups the current branch with its upstream in worktree mode', async () => {
		const cases = [
			{ isolation: 'folder', selected: 'feature', upstream: 'origin/feature', branches: ['dev', 'feature'], expected: ['feature', '[Branches]', 'dev'] },
			{ isolation: 'worktree', selected: 'feature', upstream: undefined, branches: ['dev', 'feature'], expected: ['feature', '[Branches]', 'dev'] },
			{ isolation: 'worktree', selected: 'main', upstream: 'origin/feature', branches: ['dev', 'feature', 'main'], expected: ['origin/feature', 'feature', '[Branches]', 'dev', 'main'] },
			{ isolation: 'worktree', selected: 'feature', upstream: 'origin/feature', branches: ['dev', 'origin/feature', 'feature'], expected: ['origin/feature', 'feature', '[Branches]', 'dev'] },
			{ isolation: 'worktree', selected: 'origin/feature', upstream: 'origin/feature', branches: ['dev', 'feature'], expected: ['origin/feature', 'feature', '[Branches]', 'dev'] },
			{ isolation: 'worktree', selected: 'origin/feature', upstream: 'origin/feature', branches: ['dev', 'origin/feature', 'feature'], expected: ['origin/feature', 'feature', '[Branches]', 'dev'] },
			{ isolation: 'worktree', selected: 'feature', upstream: 'upstream/feature', branches: ['dev', 'feature'], expected: ['upstream/feature', 'feature', '[Branches]', 'dev'] },
		] as const;
		const results: string[][] = [];
		for (const scenario of cases) {
			const services = setupServices(store);
			services.provider.config = makeDynamicBranchConfig(scenario.selected, scenario.isolation);
			services.provider.completions = scenario.branches.map(value => ({ value, label: value }));
			services.workspaceObs.set(makeWorkspace(undefined, 'feature', scenario.upstream), undefined);
			const { container } = renderPicker(store, services);
			branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
			await new Promise(resolve => setTimeout(resolve));
			results.push(branchRows(services.actionWidget.items));
		}

		assert.deepStrictEqual(results, cases.map(scenario => scenario.expected));
	});

	test('focuses the upstream without checking it when selected', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('origin/main', 'worktree');
		services.provider.completions = [
			{ value: 'dev', label: 'dev' },
			{ value: 'main', label: 'main' },
		];
		services.workspaceObs.set(makeWorkspace(undefined, 'main', 'origin/main'), undefined);
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));

		assert.deepStrictEqual({
			label: branchLabel(container),
			focusedBranch: services.actionWidget.focusedItem?.item?.value,
			items: services.actionWidget.items.map(item => ({
				kind: item.kind,
				value: item.item?.value,
				checked: item.item?.checked,
				icon: item.group?.icon?.id,
				accessibleChecked: services.actionWidget.accessibilityProvider?.isChecked?.(item),
			})),
		}, {
			label: 'origin/main',
			focusedBranch: 'origin/main',
			items: [
				{ kind: ActionListItemKind.Action, value: 'origin/main', checked: undefined, icon: Codicon.gitBranch.id, accessibleChecked: undefined },
				{ kind: ActionListItemKind.Action, value: 'main', checked: undefined, icon: Codicon.gitBranch.id, accessibleChecked: undefined },
				{ kind: ActionListItemKind.Separator, value: undefined, checked: undefined, icon: undefined, accessibleChecked: undefined },
				{ kind: ActionListItemKind.Action, value: 'dev', checked: undefined, icon: Codicon.gitBranch.id, accessibleChecked: undefined },
			],
		});
	});

	test('filters the tracked upstream and stops offering it when New Worktree is unchecked', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('feature', 'worktree');
		services.provider.completions = [
			{ value: 'feature', label: 'feature' },
			{ value: 'development', label: 'development' },
		];
		services.workspaceObs.set(makeWorkspace(undefined, 'feature', 'origin/feature'), undefined);
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));
		const filter = async (query: string) => branchRows(await services.actionWidget.delegate!.onFilter!(query, CancellationToken.None));

		const upstream = await filter('origin/feature');
		const matching = await filter('feature');
		const other = await filter('develop');
		services.provider.set(makeDynamicBranchConfig('origin/feature', 'worktree'), false);
		const selectedUpstream = await filter('origin/feature');
		const selectedMatching = await filter('feature');
		services.provider.set(makeDynamicBranchConfig('feature', 'folder'), false);
		const unchecked = await filter('origin/feature');

		assert.deepStrictEqual({ upstream, matching, other, selectedUpstream, selectedMatching, unchecked }, {
			upstream: ['origin/feature'],
			matching: ['origin/feature', 'feature'],
			other: ['development'],
			selectedUpstream: ['origin/feature'],
			selectedMatching: ['origin/feature', 'feature'],
			unchecked: [],
		});
	});

	test('groups the current branch, then the default branch, before the other branches in worktree and folder mode', async () => {
		const defaultBranch = { name: 'main', remoteName: 'origin/main' };
		const cases = [
			{ isolation: 'worktree', selected: 'origin/main', branch: 'feature', upstream: 'origin/feature', branches: ['feature', 'main', 'dev'], expected: ['origin/feature', 'feature', '[Default Branch]', 'origin/main', 'main', '[Branches]', 'dev'], focused: 'origin/main' },
			{ isolation: 'worktree', selected: 'origin/feature', branch: 'feature', upstream: 'origin/feature', branches: ['feature', 'main', 'dev'], expected: ['origin/feature', 'feature', '[Default Branch]', 'origin/main', 'main', '[Branches]', 'dev'], focused: 'origin/feature' },
			{ isolation: 'worktree', selected: 'feature', branch: 'feature', upstream: 'origin/feature', branches: ['feature', 'main', 'dev'], expected: ['origin/feature', 'feature', '[Default Branch]', 'origin/main', 'main', '[Branches]', 'dev'], focused: 'feature' },
			{ isolation: 'worktree', selected: 'dev', branch: 'feature', upstream: 'origin/feature', branches: ['feature', 'main', 'dev', 'release'], expected: ['origin/feature', 'feature', '[Default Branch]', 'origin/main', 'main', '[Branches]', 'dev', 'release'], focused: 'dev' },
			{ isolation: 'worktree', selected: 'origin/main', branch: 'feature', upstream: undefined, branches: ['feature', 'main', 'dev'], expected: ['feature', '[Default Branch]', 'origin/main', 'main', '[Branches]', 'dev'], focused: 'origin/main' },
			{ isolation: 'worktree', selected: 'origin/main', branch: 'feature', upstream: 'origin/main', branches: ['feature', 'main', 'dev'], expected: ['feature', '[Default Branch]', 'origin/main', 'main', '[Branches]', 'dev'], focused: 'origin/main' },
			{ isolation: 'worktree', selected: 'origin/main', branch: 'feature', upstream: 'origin/feature', branches: ['feature', 'dev'], expected: ['origin/feature', 'feature', '[Default Branch]', 'origin/main', '[Branches]', 'dev'], focused: 'origin/main' },
			{ isolation: 'worktree', selected: 'origin/main', branch: 'main', upstream: 'origin/main', branches: ['main', 'dev'], expected: ['origin/main', 'main', '[Branches]', 'dev'], focused: 'origin/main' },
			{ isolation: 'worktree', selected: 'origin/main', branch: 'main', upstream: 'upstream/main', branches: ['main', 'dev'], expected: ['origin/main', 'main', '[Branches]', 'dev'], focused: 'origin/main' },
			{ isolation: 'folder', selected: 'feature', branch: 'feature', upstream: 'origin/feature', branches: ['feature', 'main', 'dev'], expected: ['feature', '[Default Branch]', 'main', '[Branches]', 'dev'], focused: 'feature' },
			// The Git state still reports `main` right after the picker checked out `feature`.
			{ isolation: 'folder', selected: 'feature', branch: 'main', upstream: 'origin/main', branches: ['main', 'feature', 'dev'], expected: ['feature', '[Default Branch]', 'main', '[Branches]', 'dev'], focused: 'feature' },
			{ isolation: 'folder', selected: 'main', branch: 'main', upstream: 'origin/main', branches: ['feature', 'main', 'dev'], expected: ['main', '[Branches]', 'feature', 'dev'], focused: 'main' },
			{ isolation: 'folder', selected: 'feature', branch: 'feature', upstream: 'origin/feature', branches: ['feature', 'dev'], expected: ['feature', '[Branches]', 'dev'], focused: 'feature' },
		] as const;
		const results: { items: string[]; focused: string | undefined }[] = [];
		for (const scenario of cases) {
			const services = setupServices(store);
			services.provider.config = makeDynamicBranchConfig(scenario.selected, scenario.isolation);
			services.provider.completions = scenario.branches.map(value => ({ value, label: value }));
			services.workspaceObs.set(makeWorkspace(undefined, scenario.branch, scenario.upstream, undefined, defaultBranch), undefined);
			const { container } = renderPicker(store, services);
			branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
			await new Promise(resolve => setTimeout(resolve));
			results.push({
				items: branchRows(services.actionWidget.items),
				focused: services.actionWidget.focusedItem?.item?.value,
			});
		}

		assert.deepStrictEqual(results, cases.map(scenario => ({ items: scenario.expected, focused: scenario.focused })));
	});

	test('keeps the selected worktree branch visible before default-branch metadata arrives', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('origin/main', 'worktree');
		services.provider.completions = ['feature', 'main', 'dev'].map(value => ({ value, label: value }));
		services.workspaceObs.set(makeWorkspace(undefined, 'feature', 'origin/feature'), undefined);
		const { container } = renderPicker(store, services);

		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));

		assert.deepStrictEqual({
			items: branchRows(services.actionWidget.items),
			focused: services.actionWidget.focusedItem?.item?.value,
		}, {
			items: ['origin/feature', 'feature', '[Branches]', 'origin/main', 'main', 'dev'],
			focused: 'origin/main',
		});
	});

	test('filters the default remote branch and stops offering it when New Worktree is unchecked', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('origin/main', 'worktree');
		services.provider.completions = ['feature', 'main', 'dev'].map(value => ({ value, label: value }));
		services.workspaceObs.set(makeWorkspace(undefined, 'feature', 'origin/feature', undefined, { name: 'main', remoteName: 'origin/main' }), undefined);
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));
		const filter = async (query: string) => branchRows(await services.actionWidget.delegate!.onFilter!(query, CancellationToken.None));

		const defaultBranch = await filter('main');
		const remotes = await filter('origin');
		const other = await filter('dev');
		services.provider.set(makeDynamicBranchConfig('feature', 'folder'), false);
		const unchecked = await filter('main');

		assert.deepStrictEqual({ defaultBranch, remotes, other, unchecked }, {
			defaultBranch: ['origin/main', 'main'],
			remotes: ['origin/feature', '[Default Branch]', 'origin/main'],
			other: ['dev'],
			unchecked: ['main'],
		});
	});

	test('announces the group name with each branch under a labeled separator', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('origin/main', 'worktree');
		services.provider.completions = ['feature', 'main', 'dev'].map(value => ({ value, label: value }));
		services.workspaceObs.set(makeWorkspace(2, 'feature', 'origin/feature', undefined, { name: 'main', remoteName: 'origin/main' }), undefined);
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));
		const getAriaLabel = services.actionWidget.accessibilityProvider?.getAriaLabel;
		assert.ok(getAriaLabel);
		const ariaLabels = (items: readonly IActionListItem<IConfigPickerItem>[]) => items.filter(item => item.kind === ActionListItemKind.Action).map(item => getAriaLabel(item));
		const worktree = ariaLabels(services.actionWidget.items);
		services.provider.set(makeDynamicBranchConfig('feature', 'folder'), false);
		const folder = ariaLabels(await services.actionWidget.delegate!.onFilter!('', CancellationToken.None));

		assert.deepStrictEqual({ worktree, folder }, {
			worktree: [
				'origin/feature, Current Branch',
				'feature, Current Branch, 2 uncommitted files',
				'origin/main, Default Branch',
				'main, Default Branch',
				'dev, Branches',
			],
			folder: [
				'feature, Current Branch, 2 uncommitted files',
				'main, Default Branch',
				'dev, Branches',
			],
		});
	});

	test('shows the branch search box in worktree and folder mode for more than ten branches', async () => {
		const results: { isolation: string; branchCount: number; showFilter: boolean | undefined }[] = [];
		for (const branchCount of [10, 11]) {
			for (const isolation of ['worktree', 'folder'] as const) {
				const services = setupServices(store);
				services.provider.config = makeDynamicBranchConfig('feature', isolation);
				services.provider.completions = ['feature', 'main', ...Array.from({ length: branchCount - 2 }, (_, index) => `branch-${index}`)].map(value => ({ value, label: value }));
				services.workspaceObs.set(makeWorkspace(undefined, 'feature', 'origin/feature', undefined, { name: 'main', remoteName: 'origin/main' }), undefined);
				const { container } = renderPicker(store, services);
				branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
				await new Promise(resolve => setTimeout(resolve));
				results.push({ isolation, branchCount, showFilter: services.actionWidget.listOptions?.showFilter });
			}
		}

		assert.deepStrictEqual(results, [
			{ isolation: 'worktree', branchCount: 10, showFilter: undefined },
			{ isolation: 'folder', branchCount: 10, showFilter: undefined },
			{ isolation: 'worktree', branchCount: 11, showFilter: true },
			{ isolation: 'folder', branchCount: 11, showFilter: true },
		]);
	});

	test('keeps the default remote branch out of the branch source shared with the mobile sheet', async () => {
		const services = setupServices(store);
		const picker = store.add(services.instantiationService.createInstance(AlwaysRenderConfigPicker, testChatSourceOf(services.sessionObs), undefined));
		services.provider.config = makeDynamicBranchConfig('feature', 'worktree');
		services.provider.completions = ['feature', 'main', 'dev'].map(value => ({ value, label: value }));
		services.workspaceObs.set(makeWorkspace(undefined, 'feature', 'origin/feature', undefined, { name: 'main', remoteName: 'origin/main' }), undefined);
		const schema = services.provider.config.schema.properties[SessionConfigKey.Branch]!;

		const all = (await picker.getItemsForTest(services.provider, SessionConfigKey.Branch, schema)).map(item => item.value);
		const filtered = (await picker.getItemsForTest(services.provider, SessionConfigKey.Branch, schema, 'origin')).map(item => item.value);

		assert.deepStrictEqual({ all, filtered }, {
			all: ['feature', 'main', 'dev'],
			filtered: [],
		});
	});

	test('caps only the mobile branch source', async () => {
		const services = setupServices(store);
		const picker = store.add(services.instantiationService.createInstance(AlwaysRenderConfigPicker, testChatSourceOf(services.sessionObs), undefined));
		services.provider.config = makeDynamicBranchConfig('main');
		services.provider.completions = ['main', ...Array.from({ length: 35 }, (_, index) => `feature/${index}`)].map(value => ({ value, label: value }));
		const schema = services.provider.config.schema.properties[SessionConfigKey.Branch]!;

		const desktop = await picker.getItemsForTest(services.provider, SessionConfigKey.Branch, schema);
		const mobile = await picker.getItemsForTest(services.provider, SessionConfigKey.Branch, schema, undefined, 25);
		const filteredMobile = await picker.getItemsForTest(services.provider, SessionConfigKey.Branch, schema, 'feature/', 25);

		assert.deepStrictEqual({
			desktopCount: desktop.length,
			mobileCount: mobile.length,
			filteredMobileCount: filteredMobile.length,
		}, {
			desktopCount: 36,
			mobileCount: 25,
			filteredMobileCount: 25,
		});
	});

	test('folder sessions populate the branch picker and invoke Checkout when a branch is selected', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		services.provider.completions = [
			{ value: 'main', label: 'main' },
			{ value: 'dev', label: 'dev' },
		];
		const { container } = renderPicker(store, services);

		const trigger = branchSlot(container)!.querySelector<HTMLElement>('a.action-label');
		trigger?.click();
		await new Promise(resolve => setTimeout(resolve));
		services.actionWidget.delegate?.onSelect({ value: 'dev', label: 'dev' });
		await new Promise(resolve => setTimeout(resolve));

		assert.deepStrictEqual({
			hasInteractiveTrigger: !!trigger,
			ariaReadOnly: trigger?.getAttribute('aria-readonly'),
			items: services.actionWidget.items.filter(item => item.kind === ActionListItemKind.Action).map(item => item.label),
			setConfigArguments: services.provider.setSessionConfigValueArguments,
			checkoutInvocations: services.checkoutInvocations,
			branchSelectionEvents: services.branchSelectionEvents,
		}, {
			hasInteractiveTrigger: true,
			ariaReadOnly: null,
			items: ['main', 'dev'],
			setConfigArguments: [{ sessionId: SESSION_ID, property: SessionConfigKey.Branch, value: 'dev' }],
			checkoutInvocations: [{
				operationId: AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID,
				_meta: { treeish: 'dev' },
			}],
			branchSelectionEvents: ['checkout', 'set:dev'],
		});
	});

	test('new-session branch picker filters the full list locally without refetching on search', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('main');
		services.provider.completions = ['main', ...Array.from({ length: 35 }, (_, index) => `feature/${index}`)].map(value => ({ value, label: value }));
		const { container } = renderPicker(store, services);

		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));
		const initial = services.actionWidget.items.filter(item => item.kind === ActionListItemKind.Action).map(item => item.label);
		const filtered = await services.actionWidget.delegate?.onFilter?.('FEATURE/34', CancellationToken.None);
		const queriesAfterFilter = [...services.provider.completionQueries];
		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));

		assert.deepStrictEqual({
			initialCount: initial.length,
			first: initial[0],
			last: initial.at(-1),
			filtered: filtered?.filter(item => item.kind === ActionListItemKind.Action).map(item => item.label),
			queriesAfterFilter,
			completionQueries: services.provider.completionQueries,
		}, {
			initialCount: 36,
			first: 'main',
			last: 'feature/34',
			filtered: ['feature/34'],
			queriesAfterFilter: [undefined],
			completionQueries: [undefined, undefined],
		});
	});

	test('branch picker lists every host completion and every filter match', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('main');
		services.provider.completions = ['main', ...Array.from({ length: 35 }, (_, index) => `feature/${index}`)]
			.map(value => ({ value, label: value }));
		const { container } = renderPicker(store, services);

		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));
		const initial = services.actionWidget.items.filter(item => item.kind === ActionListItemKind.Action).map(item => item.label);
		const filtered = await services.actionWidget.delegate?.onFilter?.('FEATURE/', CancellationToken.None);

		assert.deepStrictEqual({
			count: initial.length,
			filteredCount: filtered?.filter(item => item.kind === ActionListItemKind.Action).length,
			completionQueries: services.provider.completionQueries,
		}, {
			count: 36,
			filteredCount: 35,
			completionQueries: [undefined],
		});
	});

	test('branch picker caps visible rows while other config pickers do not', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('main');
		services.provider.completions = Array.from({ length: 25 }, (_, index) => ({ value: `branch-${index}`, label: `branch-${index}` }));
		const { container } = renderPicker(store, services);

		const maxVisibleItems: Record<string, number | undefined> = {};
		for (const [name, slot] of [['branch', branchSlot(container)], ['isolation', isolationSlot(container)]] as const) {
			slot!.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			maxVisibleItems[name] = services.actionWidget.listOptions?.maxVisibleItems;
		}

		assert.deepStrictEqual(maxVisibleItems, { branch: 10, isolation: undefined });
	});

	test('static branch picker does not request dynamic completions', async () => {
		const services = setupServices(store);
		services.provider.config = makeRepoConfig('main');
		const { container } = renderPicker(store, services);

		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));

		assert.deepStrictEqual({
			items: services.actionWidget.items.filter(item => item.kind === ActionListItemKind.Action).map(item => item.label),
			completionQueries: services.provider.completionQueries,
		}, {
			items: ['main', 'dev'],
			completionQueries: [],
		});
	});

	test('branch picker opens immediately while pending completions load', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('main');
		services.provider.completions = [{ value: 'main', label: 'main' }];
		const barrier = services.provider.completionBarrier = new DeferredPromise<void>();
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));
		const openedWhileLoading = !!services.actionWidget.delegate;
		const itemsWhileLoading = branchRows(services.actionWidget.items);
		barrier.complete();
		await new Promise(resolve => setTimeout(resolve));

		assert.deepStrictEqual({
			openedWhileLoading,
			itemsWhileLoading,
			items: branchRows(services.actionWidget.items),
			completionQueries: services.provider.completionQueries,
			updates: services.actionWidget.events.filter(event => event === 'updateItems').length,
		}, {
			openedWhileLoading: true,
			itemsWhileLoading: ['Loading branches...'],
			items: ['main'],
			completionQueries: [undefined],
			updates: 1,
		});
	});

	test('new-session searches use only the loaded list even when no branch matches', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('main');
		services.provider.completions = Array.from({ length: 25 }, (_, index) => ({ value: `branch-${index}`, label: `branch-${index}` }));
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));
		const filtered = await services.actionWidget.delegate?.onFilter?.('branch-29', CancellationToken.None);

		assert.deepStrictEqual({
			filtered: filtered?.filter(item => item.kind === ActionListItemKind.Action).map(item => item.label),
			completionQueries: services.provider.completionQueries,
		}, {
			filtered: [],
			completionQueries: [undefined],
		});
	});

	test('an in-flight branch picker cannot open for a superseded workspace', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('main');
		services.provider.completions = [{ value: 'main', label: 'main' }];
		const barrier = services.provider.completionBarrier = new DeferredPromise<void>();
		const { container } = renderPicker(store, services);

		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		services.sessionObs.set(otherActiveSession(services.activeSession), undefined);
		barrier.complete();
		await new Promise(resolve => setTimeout(resolve));

		assert.deepStrictEqual({
			completionQueries: services.provider.completionQueries,
			opened: !!services.actionWidget.delegate,
			updates: services.actionWidget.events.filter(event => event === 'updateItems').length,
		}, {
			completionQueries: [undefined],
			opened: false,
			updates: 0,
		});
	});

	test('switching workspaces closes an already open branch picker', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('main');
		services.provider.completions = [{ value: 'main', label: 'main' }];
		const { container } = renderPicker(store, services);
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));
		const oldDelegate = services.actionWidget.delegate;
		const listFocus = document.createElement('input');
		document.body.appendChild(listFocus);
		store.add(toDisposable(() => listFocus.remove()));
		listFocus.focus();

		services.sessionObs.set(otherActiveSession(services.activeSession), undefined);
		const replacementTrigger = branchSlot(container)?.querySelector<HTMLElement>('.action-label');
		const focusRestored = document.activeElement === replacementTrigger;
		oldDelegate?.onSelect({ value: 'main', label: 'main' });

		assert.deepStrictEqual({
			events: services.actionWidget.events,
			updates: services.provider.setSessionConfigValueArguments,
			focusRestored,
		}, {
			events: ['hide', 'hide'],
			updates: [],
			focusRestored: true,
		});
	});

	test('folder branch picker keeps its appearance but blocks interaction until Checkout capability hydrates', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		const operations = services.uncommittedChangeset.operations.get();
		services.uncommittedChangeset.operations.set([], undefined);
		services.changesetsObs.set(undefined, undefined);
		const { container } = renderPicker(store, services);

		const snapshot = () => {
			const slot = branchSlot(container);
			const trigger = slot?.querySelector<HTMLElement>('.action-label');
			trigger?.click();
			trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
			return {
				tagName: trigger?.tagName,
				ariaReadOnly: trigger?.getAttribute('aria-readonly'),
				ariaDisabled: trigger?.getAttribute('aria-disabled'),
				dimmed: slot?.classList.contains('disabled'),
			};
		};
		const beforeChangesets = snapshot();
		services.changesetsObs.set([], undefined);
		const beforeCapability = snapshot();
		services.changesetsObs.set([services.uncommittedChangeset], undefined);
		const beforeOperations = snapshot();
		await new Promise(resolve => setTimeout(resolve));
		const openedWhilePending = !!services.actionWidget.delegate;
		const queriesWhilePending = [...services.provider.completionQueries];

		services.uncommittedChangeset.operations.set(operations, undefined);
		const after = branchSlot(container)?.querySelector<HTMLElement>('.action-label');
		after?.click();
		await new Promise(resolve => setTimeout(resolve));

		assert.deepStrictEqual({
			pending: [beforeChangesets, beforeCapability, beforeOperations],
			openedWhilePending,
			queriesWhilePending,
			after: {
				tagName: after?.tagName,
				role: after?.getAttribute('role'),
				ariaDisabled: after?.getAttribute('aria-disabled'),
				opened: !!services.actionWidget.delegate,
			},
		}, {
			pending: Array.from({ length: 3 }, () => ({
				tagName: 'A',
				ariaReadOnly: null,
				ariaDisabled: 'true',
				dimmed: false,
			})),
			openedWhilePending: false,
			queriesWhilePending: [],
			after: {
				tagName: 'A',
				role: 'button',
				ariaDisabled: null,
				opened: true,
			},
		});
	});

	test('schema-read-only folder branch remains read-only before Checkout capability hydrates', () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		services.provider.config.schema.properties[SessionConfigKey.Branch].readOnly = true;
		services.changesetsObs.set(undefined, undefined);
		const { container } = renderPicker(store, services);
		const trigger = branchSlot(container)?.querySelector<HTMLElement>('.action-label');

		assert.deepStrictEqual({
			tagName: trigger?.tagName,
			ariaReadOnly: trigger?.getAttribute('aria-readonly'),
			dimmed: branchSlot(container)?.classList.contains('disabled'),
		}, {
			tagName: 'SPAN',
			ariaReadOnly: 'true',
			dimmed: true,
		});
	});

	test('failed folder branch checkout keeps the previous configuration value', async () => {
		const services = setupServices(store, {}, async () => {
			throw new Error('Checkout failed');
		});
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		services.provider.completions = [
			{ value: 'main', label: 'main' },
			{ value: 'featureA', label: 'featureA' },
		];
		const { container } = renderPicker(store, services);

		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));
		services.actionWidget.delegate?.onSelect({ value: 'featureA', label: 'featureA' });
		await new Promise(resolve => setTimeout(resolve));

		assert.deepStrictEqual({
			branch: services.provider.config.values[SessionConfigKey.Branch],
			configUpdates: services.provider.setSessionConfigValueArguments,
			checkoutInvocations: services.checkoutInvocations,
			branchSelectionEvents: services.branchSelectionEvents,
			errors: services.notificationErrors,
		}, {
			branch: 'main',
			configUpdates: [],
			checkoutInvocations: [{
				operationId: AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID,
				_meta: { treeish: 'featureA' },
			}],
			branchSelectionEvents: ['checkout'],
			errors: ['Error: Checkout failed'],
		});
	});

	test('dirty folder branch checkout offers stash, commit, and cancel actions', async () => {
		const outcomes: {
			choice: 'Stash' | 'Commit' | 'Cancel';
			branch: unknown;
			checkoutInvocations: readonly { operationId: string; _meta: Record<string, unknown> | undefined }[];
			dialogs: readonly { message: string; buttons: readonly string[]; cancelButton: boolean; alignment: string | undefined }[];
		}[] = [];

		for (const choice of ['Stash & Checkout', 'Commit & Checkout', undefined] as const) {
			const services = setupServices(store, { checkoutDialogChoice: choice }, async meta => {
				if (!meta?.preCheckoutAction) {
					throw new ProtocolError(
						JsonRpcErrorCodes.InvalidParams,
						'Dirty working tree',
						checkoutOperationDirtyWorkingTreeErrorData(),
					);
				}
			});
			services.provider.config = makeDynamicBranchConfig('main', 'folder');
			const picker = store.add(services.instantiationService.createInstance(AlwaysRenderConfigPicker, testChatSourceOf(services.sessionObs), undefined));

			await picker.setSessionConfigValueForTest(services.provider, SessionConfigKey.Branch, 'dev');
			outcomes.push({
				choice: choice?.startsWith('Stash') ? 'Stash' : choice?.startsWith('Commit') ? 'Commit' : 'Cancel',
				branch: services.provider.config.values[SessionConfigKey.Branch],
				checkoutInvocations: services.checkoutInvocations,
				dialogs: services.checkoutDialogs,
			});
		}

		const dialog = {
			message: 'Your local changes would be overwritten when checking out \'dev\'.',
			buttons: ['Stash & Checkout', 'Commit & Checkout'],
			cancelButton: true,
			alignment: undefined,
		};
		assert.deepStrictEqual(outcomes, [
			{
				choice: 'Stash',
				branch: 'dev',
				checkoutInvocations: [
					{ operationId: AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID, _meta: { treeish: 'dev' } },
					{ operationId: AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID, _meta: { treeish: 'dev', preCheckoutAction: 'stash' } },
				],
				dialogs: [dialog],
			},
			{
				choice: 'Commit',
				branch: 'dev',
				checkoutInvocations: [
					{ operationId: AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID, _meta: { treeish: 'dev' } },
					{ operationId: AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID, _meta: { treeish: 'dev', preCheckoutAction: 'commit' } },
				],
				dialogs: [dialog],
			},
			{
				choice: 'Cancel',
				branch: 'main',
				checkoutInvocations: [
					{ operationId: AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID, _meta: { treeish: 'dev' } },
				],
				dialogs: [dialog],
			},
		]);
	});

	test('keeps the confirmed branch label while the dirty checkout dialog is open', async () => {
		const checkoutDialogShown = new DeferredPromise<void>();
		const checkoutDialogRelease = new DeferredPromise<void>();
		const services = setupServices(store, {
			checkoutDialogChoice: 'Commit & Checkout',
			checkoutDialogShown,
			checkoutDialogRelease,
		}, async meta => {
			if (!meta?.preCheckoutAction) {
				throw new ProtocolError(
					JsonRpcErrorCodes.InvalidParams,
					'Dirty working tree',
					checkoutOperationDirtyWorkingTreeErrorData(),
				);
			}
		});
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		const picker = store.add(services.instantiationService.createInstance(AlwaysRenderConfigPicker, testChatSourceOf(services.sessionObs), undefined));
		const container = document.createElement('div');
		picker.render(container);

		const checkout = picker.setSessionConfigValueForTest(services.provider, SessionConfigKey.Branch, 'dev');
		await checkoutDialogShown.p;
		const whilePrompting = {
			label: branchLabel(container),
			branch: services.provider.config.values[SessionConfigKey.Branch],
			configUpdates: [...services.provider.setSessionConfigValueArguments],
		};

		checkoutDialogRelease.complete();
		await checkout;

		assert.deepStrictEqual({
			whilePrompting,
			afterCheckout: {
				label: branchLabel(container),
				branch: services.provider.config.values[SessionConfigKey.Branch],
				configUpdates: services.provider.setSessionConfigValueArguments,
			},
		}, {
			whilePrompting: {
				label: 'main',
				branch: 'main',
				configUpdates: [],
			},
			afterCheckout: {
				label: 'dev',
				branch: 'dev',
				configUpdates: [{ sessionId: SESSION_ID, property: SessionConfigKey.Branch, value: 'dev' }],
			},
		});
	});

	test('serializes repeated folder branch checkouts with their selected treeish', async () => {
		const firstCheckoutStarted = new DeferredPromise<void>();
		const releaseFirstCheckout = new DeferredPromise<void>();
		const secondCheckoutStarted = new DeferredPromise<void>();
		let checkoutCount = 0;
		const services = setupServices(store, {}, async () => {
			checkoutCount++;
			if (checkoutCount === 1) {
				firstCheckoutStarted.complete();
				await releaseFirstCheckout.p;
			} else {
				secondCheckoutStarted.complete();
			}
		});
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		services.provider.completions = [
			{ value: 'main', label: 'main' },
			{ value: 'featureA', label: 'featureA' },
		];
		const { container } = renderPicker(store, services);
		const trigger = branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!;
		trigger.click();
		await new Promise(resolve => setTimeout(resolve));

		services.actionWidget.delegate?.onSelect({ value: 'featureA', label: 'featureA' });
		await firstCheckoutStarted.p;
		services.actionWidget.delegate?.onSelect({ value: 'main', label: 'main' });
		await new Promise(resolve => setTimeout(resolve));
		assert.deepStrictEqual({
			label: branchLabel(container),
			branch: services.provider.config.values[SessionConfigKey.Branch],
			configUpdates: services.provider.setSessionConfigValueArguments,
			checkoutInvocations: services.checkoutInvocations,
		}, {
			label: 'main',
			branch: 'main',
			configUpdates: [],
			checkoutInvocations: [{
				operationId: AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID,
				_meta: { treeish: 'featureA' },
			}],
		});

		releaseFirstCheckout.complete();
		await secondCheckoutStarted.p;
		await new Promise(resolve => setTimeout(resolve));

		assert.deepStrictEqual({
			configUpdates: services.provider.setSessionConfigValueArguments,
			checkoutInvocations: services.checkoutInvocations,
		}, {
			configUpdates: [
				{ sessionId: SESSION_ID, property: SessionConfigKey.Branch, value: 'featureA' },
				{ sessionId: SESSION_ID, property: SessionConfigKey.Branch, value: 'main' },
			],
			checkoutInvocations: [{
				operationId: AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID,
				_meta: { treeish: 'featureA' },
			}, {
				operationId: AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID,
				_meta: { treeish: 'main' },
			}],
		});
		assert.deepStrictEqual(services.branchSelectionEvents, ['checkout', 'set:featureA', 'checkout', 'set:main']);
	});

	test('serializes interleaved branch and isolation selections before deciding checkout', async () => {
		const services = setupServices(store);
		services.provider.config = makeDynamicBranchConfig('main', 'worktree');
		const branchPicker = store.add(services.instantiationService.createInstance(AlwaysRenderConfigPicker, testChatSourceOf(services.sessionObs), { property: SessionConfigKey.Branch }));
		const isolationPicker = store.add(services.instantiationService.createInstance(AlwaysRenderConfigPicker, testChatSourceOf(services.sessionObs), { property: SessionConfigKey.Isolation }));

		await Promise.all([
			branchPicker.setSessionConfigValueForTest(services.provider, SessionConfigKey.Branch, 'featureA'),
			isolationPicker.setSessionConfigValueForTest(services.provider, SessionConfigKey.Isolation, 'folder'),
			branchPicker.setSessionConfigValueForTest(services.provider, SessionConfigKey.Branch, 'featureB'),
		]);

		assert.deepStrictEqual({
			values: services.provider.config.values,
			configUpdates: services.provider.setSessionConfigValueArguments,
			checkoutInvocations: services.checkoutInvocations,
		}, {
			values: {
				[SessionConfigKey.Isolation]: 'folder',
				[SessionConfigKey.Branch]: 'featureB',
			},
			configUpdates: [
				{ sessionId: SESSION_ID, property: SessionConfigKey.Branch, value: 'featureA' },
				{ sessionId: SESSION_ID, property: SessionConfigKey.Isolation, value: 'folder' },
				{ sessionId: SESSION_ID, property: SessionConfigKey.Branch, value: 'featureB' },
			],
			checkoutInvocations: [{
				operationId: AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID,
				_meta: { treeish: 'featureB' },
			}],
		});
	});

	test('keeps the last checked-out branch while queued checkouts fail', async () => {
		const firstCheckoutStarted = new DeferredPromise<void>();
		const releaseFirstCheckout = new DeferredPromise<void>();
		const secondCheckoutStarted = new DeferredPromise<void>();
		let checkoutCount = 0;
		const services = setupServices(store, {}, async () => {
			checkoutCount++;
			if (checkoutCount === 1) {
				firstCheckoutStarted.complete();
				await releaseFirstCheckout.p;
				throw new Error('First Checkout failed');
			}
			secondCheckoutStarted.complete();
			throw new Error('Second Checkout failed');
		});
		services.provider.config = makeDynamicBranchConfig('main', 'folder');
		services.provider.completions = [
			{ value: 'main', label: 'main' },
			{ value: 'featureA', label: 'featureA' },
			{ value: 'featureB', label: 'featureB' },
		];
		const { container } = renderPicker(store, services);
		branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));

		services.actionWidget.delegate?.onSelect({ value: 'featureA', label: 'featureA' });
		await firstCheckoutStarted.p;
		services.actionWidget.delegate?.onSelect({ value: 'featureB', label: 'featureB' });
		await new Promise(resolve => setTimeout(resolve));
		assert.strictEqual(branchLabel(container), 'main');

		releaseFirstCheckout.complete();
		await secondCheckoutStarted.p;
		await new Promise(resolve => setTimeout(resolve));

		assert.deepStrictEqual({
			branch: services.provider.config.values[SessionConfigKey.Branch],
			configUpdates: services.provider.setSessionConfigValueArguments,
			branchSelectionEvents: services.branchSelectionEvents,
		}, {
			branch: 'main',
			configUpdates: [],
			branchSelectionEvents: ['checkout', 'checkout'],
		});
	});

	for (const uncommittedChanges of [undefined, 0, 1, 2]) {
		test(`current branch action selects the Changes tab before focusing the Changes view with ${uncommittedChanges} uncommitted files`, async () => {
			const services = setupServices(store);
			services.provider.config = makeDynamicBranchConfig('main');
			services.provider.completions = [
				{ value: 'main', label: 'main' },
				{ value: 'dev', label: 'dev' },
			];
			services.workspaceObs.set(makeWorkspace(uncommittedChanges, 'dev'), undefined);
			const { container } = renderPicker(store, services);

			branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
			await new Promise(resolve => setTimeout(resolve));
			const action = services.actionWidget.items.find(item => item.label === 'dev')?.toolbarActions?.[0];
			await action?.run();

			assert.deepStrictEqual(services.actionWidget.events, [
				'hide',
				...((uncommittedChanges ?? 0) > 0 ? ['revealEditorPartExplicitly'] : []),
				'suppressEditorPartAutoVisibility',
				`openChangesEditor:${SESSION_RESOURCE.toString()}`,
				'releaseEditorPartAutoVisibility',
				`openView:${CHANGES_VIEW_ID}:true`,
			]);
		});
	}

	for (const [initialChanges, currentChanges] of [[0, 1], [1, 0]]) {
		test(`current branch action uses the latest uncommitted count after changing from ${initialChanges} to ${currentChanges}`, async () => {
			const services = setupServices(store);
			services.provider.config = makeDynamicBranchConfig('main');
			services.provider.completions = [{ value: 'main', label: 'main' }];
			services.workspaceObs.set(makeWorkspace(initialChanges), undefined);
			const { container } = renderPicker(store, services);

			branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!.click();
			await new Promise(resolve => setTimeout(resolve));
			const action = services.actionWidget.items.find(item => item.label === 'main')?.toolbarActions?.[0];
			services.workspaceObs.set(makeWorkspace(currentChanges), undefined);
			await action?.run();

			assert.deepStrictEqual(services.actionWidget.events, [
				'hide',
				...(currentChanges > 0 ? ['revealEditorPartExplicitly'] : []),
				'suppressEditorPartAutoVisibility',
				`openChangesEditor:${SESSION_RESOURCE.toString()}`,
				'releaseEditorPartAutoVisibility',
				`openView:${CHANGES_VIEW_ID}:true`,
			]);
		});
	}

	test('a picker recreated on a session switch still renders the provider-seeded chips (disabled) while resolving', () => {
		const services = setupServices(store);
		const { provider } = services;

		// Draft resolved → chips present and enabled.
		provider.set(makeRepoConfig('main'), false);
		const first = renderPicker(store, services);
		assert.ok(isolationSlot(first.container), 'isolation picker renders for a resolved schema');
		assert.ok(branchSlot(first.container), 'branch chip renders for a resolved schema');
		assert.strictEqual(isolationSlot(first.container)!.classList.contains('disabled'), false);

		// A session-type switch disposes the toolbar's picker; the provider seeds the
		// new (still-resolving) draft's config with the cached chips.
		first.picker.dispose();
		provider.set(makeRepoConfig(), true);

		// The freshly created picker still shows the chips (disabled) — the cache
		// lives on the provider, not the disposed picker instance.
		const second = renderPicker(store, services);
		assert.ok(isolationSlot(second.container), 'isolation visible on a freshly created picker');
		assert.ok(branchSlot(second.container), 'branch visible on a freshly created picker');
		assert.strictEqual(isolationSlot(second.container)!.classList.contains('resolving'), true, 'isolation blocks interaction without dimming while resolving');
		assert.strictEqual(isolationSlot(second.container)!.classList.contains('disabled'), false, 'isolation keeps its normal presentation while resolving');
		assert.strictEqual(branchSlot(second.container)!.classList.contains('resolving'), true, 'branch blocks interaction without dimming while resolving');
		assert.strictEqual(branchSlot(second.container)!.classList.contains('disabled'), false, 'branch keeps its normal presentation while resolving');
		assert.strictEqual(isolationSlot(second.container)!.querySelector('.action-label')?.getAttribute('aria-disabled'), 'true');
		assert.strictEqual(branchSlot(second.container)!.querySelector('a.action-label')?.getAttribute('aria-disabled'), 'true');

		// Resolve lands → chips re-enable and reflect the resolved value.
		provider.set(makeRepoConfig('dev'), false);
		assert.strictEqual(isolationSlot(second.container)!.classList.contains('resolving'), false, 'isolation re-enables after resolve');
		assert.strictEqual(branchSlot(second.container)!.classList.contains('resolving'), false, 'branch re-enables after resolve');
		assert.strictEqual(branchLabel(second.container), 'dev', 'branch label reflects the resolved value');
	});

	test('keeps its chips when another session\'s configuration changes', () => {
		const services = setupServices(store);
		const { container } = renderPicker(store, services);
		const trigger = branchSlot(container)!.querySelector('.action-label');
		services.provider.config = makeRepoConfig('dev');

		services.provider.fireSessionConfigChange('local-agent-host:other');
		const afterOtherSession = { label: branchLabel(container), sameTrigger: branchSlot(container)!.querySelector('.action-label') === trigger };
		services.provider.fireSessionConfigChange(SESSION_ID);

		assert.deepStrictEqual({ afterOtherSession, afterOwnSession: branchLabel(container) }, {
			afterOtherSession: { label: 'main', sameTrigger: true },
			afterOwnSession: 'dev',
		});
	});

	test('does not render a Dev Container checkbox and disables New Worktree while Dev Container is selected', async () => {
		const services = setupServices(store);
		services.provider.config = makeRepoConfig('main', 'folder');
		services.provider.devContainerEnabled = true;
		const { container } = renderPicker(store, services);
		const worktree = isolationSlot(container)!;
		worktree.querySelector<HTMLElement>('.action-label')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		await new Promise(resolve => setTimeout(resolve));
		const worktreeItem = services.actionWidget.items.find(item => item.item?.value === 'worktree')!;
		await services.actionWidget.delegate?.onSelect(worktreeItem.item!);

		assert.deepStrictEqual({
			devContainerCheckbox: container.querySelector('.sessions-chat-dev-container-checkbox'),
			worktreeDisabled: worktreeItem.disabled,
			reason: worktreeItem.detail,
			ariaLabel: services.actionWidget.accessibilityProvider?.getAriaLabel?.(worktreeItem),
			branchEnabled: !services.actionWidget.items.find(item => item.item?.value === 'folder')?.disabled,
			setSessionConfigValueCalls: services.provider.setSessionConfigValueCalls,
		}, {
			devContainerCheckbox: null,
			worktreeDisabled: true,
			reason: 'New Worktree cannot be combined with Dev Container execution.',
			ariaLabel: 'New Worktree, New Worktree cannot be combined with Dev Container execution.',
			branchEnabled: true,
			setSessionConfigValueCalls: 0,
		});
	});

	test('disables New Worktree for samples without changing the host schema even when container worktrees are enabled', async () => {
		const services = setupServices(store);
		await services.configurationService.setUserConfiguration(DevContainerWorktreeEnabledSettingId, true);
		services.provider.config = makeRepoConfig('main', 'folder');
		services.provider.devContainerEnabled = true;
		services.workspaceObs.set(makeWorkspace(undefined, 'main', undefined, devContainerSampleUri(devContainerSamples[0])), undefined);
		const { container } = renderPicker(store, services);
		isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!.click();
		await new Promise(resolve => setTimeout(resolve));
		const worktreeItem = services.actionWidget.items.find(item => item.item?.value === 'worktree')!;
		await services.actionWidget.delegate?.onSelect(worktreeItem.item!);

		assert.deepStrictEqual({
			schemaReadOnly: services.provider.config.schema.properties[SessionConfigKey.Isolation].readOnly,
			worktreeDisabled: worktreeItem.disabled,
			folderEnabled: !services.actionWidget.items.find(item => item.item?.value === 'folder')?.disabled,
			setSessionConfigValueCalls: services.provider.setSessionConfigValueCalls,
		}, {
			schemaReadOnly: undefined,
			worktreeDisabled: true,
			folderEnabled: true,
			setSessionConfigValueCalls: 0,
		});
	});

	test('keeps isolation picker focus and blocks changes while config resolves', () => {
		const services = setupServices(store);
		const { provider } = services;
		provider.set(makeRepoConfig('main'), false);
		const { container } = renderPicker(store, services);
		document.body.appendChild(container);
		store.add({ dispose: () => container.remove() });

		const checkbox = isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!;
		checkbox.focus();
		provider.set(makeRepoConfig('main', 'folder'), true);
		const resolvingCheckbox = isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!;
		const resolvingActionLabel = isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!;
		resolvingActionLabel.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		const resolvingState = {
			focused: document.activeElement === resolvingCheckbox,
			label: resolvingCheckbox.textContent,
			disabled: resolvingCheckbox.getAttribute('aria-disabled'),
			disabledPalette: resolvingCheckbox.classList.contains('disabled'),
			resolving: isolationSlot(container)!.classList.contains('resolving'),
			dimmed: isolationSlot(container)!.classList.contains('disabled'),
			pointerEvents: getWindow(container).getComputedStyle(resolvingActionLabel).pointerEvents,
			setSessionConfigValueCalls: provider.setSessionConfigValueCalls,
		};

		provider.set(makeRepoConfig('main', 'folder'), false);
		const resolvedCheckbox = isolationSlot(container)!.querySelector<HTMLElement>('.action-label')!;
		assert.deepStrictEqual({
			resolving: resolvingState,
			resolved: {
				focused: document.activeElement === resolvedCheckbox,
				label: resolvedCheckbox.textContent,
				disabled: resolvedCheckbox.getAttribute('aria-disabled'),
				resolving: isolationSlot(container)!.classList.contains('resolving'),
				count: container.querySelectorAll('.sessions-chat-isolation-picker').length,
			},
		}, {
			resolving: {
				focused: true,
				label: 'Branch',
				disabled: 'true',
				disabledPalette: false,
				resolving: true,
				dimmed: false,
				pointerEvents: 'none',
				setSessionConfigValueCalls: 0,
			},
			resolved: {
				focused: true,
				label: 'Branch',
				disabled: null,
				resolving: false,
				count: 1,
			},
		});
	});

	test('branch picker keeps the display label for a dynamic (enumDynamic) selection, not just the persisted value', async () => {
		const services = setupServices(store);
		const { provider, actionWidget } = services;

		provider.config = makeDynamicBranchConfig('main');
		const { picker, container } = renderPicker(store, services);

		// Only `value` gets persisted server-side for enumDynamic properties, so the
		// display label for a freshly selected branch must come from the picker's
		// own cache of the last-fetched completions, not from the schema (there is
		// no static `enum`/`enumLabels` for a dynamic property) or the raw value.
		provider.completions = [{ value: 'feature/x', label: 'Feature X' }];

		const trigger = branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!;
		trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		await new Promise(resolve => setTimeout(resolve));

		assert.ok(actionWidget.delegate, 'opening the picker fetches completions and shows the action widget');
		actionWidget.delegate!.onSelect({ value: 'feature/x', label: 'Feature X' });
		await new Promise(resolve => setTimeout(resolve));

		// Simulate the provider persisting the new value and notifying listeners,
		// as the real provider does once `setSessionConfigValue` resolves.
		provider.set(makeDynamicBranchConfig('feature/x'), false);

		assert.strictEqual(branchLabel(container), 'Feature X', 'branch label uses the cached completion label, not the raw value');
		picker.dispose();
	});

	test('evicts dynamic-value label cache entries once the picker moves to a different session', async () => {
		const services = setupServices(store);
		const { provider, actionWidget, sessionObs } = services;

		// The new-session composer's `_session` observable tracks the globally
		// active session, so the *same* picker instance can be shown a sequence of
		// different draft sessions over its lifetime (see `NewChatWidget._session`).
		// Simulate that here by mutating `sessionObs` in place instead of disposing.
		provider.config = makeDynamicBranchConfig('main');
		const { picker, container } = renderPicker(store, services);

		provider.completions = [{ value: 'feature/x', label: 'Feature X' }];
		const trigger = branchSlot(container)!.querySelector<HTMLElement>('a.action-label')!;
		trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		await new Promise(resolve => setTimeout(resolve));
		actionWidget.delegate!.onSelect({ value: 'feature/x', label: 'Feature X' });
		await new Promise(resolve => setTimeout(resolve));
		provider.set(makeDynamicBranchConfig('feature/x'), false);

		const cache = (picker as unknown as { _dynamicValueLabels: Map<string, Map<string, string>> })._dynamicValueLabels;
		assert.ok(Array.from(cache.keys()).some(key => key.startsWith(`${SESSION_ID}\0`)), 'cache holds an entry for the first session');

		// Move the picker to a different session, as would happen when the
		// composer's active session changes without the picker being recreated.
		const OTHER_SESSION_ID = 'local-agent-host:s2';
		provider.config = makeDynamicBranchConfig('main');
		sessionObs.set({
			providerId: LOCAL_AGENT_HOST_PROVIDER_ID,
			sessionId: OTHER_SESSION_ID,
			workspace: constObservable(makeWorkspace(undefined)),
			activeChat: constObservable(new class extends mock<IChat>() {
				override readonly changesets = constObservable([]);
			}),
		} as unknown as ITestSessionWithChat, undefined);

		assert.strictEqual(Array.from(cache.keys()).some(key => key.startsWith(`${SESSION_ID}\0`)), false, 'stale entries for the previous session are evicted');
		picker.dispose();
	});

	test('does not render configuration controls when the workspace has no Git repository', () => {
		const services = setupServices(store);
		services.provider.config = makeNoGitConfig();
		const picker = store.add(services.instantiationService.createInstance(AlwaysRenderConfigPicker, testChatSourceOf(services.sessionObs), undefined));
		const container = document.createElement('div');
		picker.render(container);

		assert.strictEqual(container.querySelector('.sessions-chat-picker-slot'), null);
	});

	test('leaves sandbox enablement to the permission picker', () => {
		const services = setupServices(store);
		services.provider.config = {
			schema: {
				type: 'object',
				properties: {
					[SessionConfigKey.SandboxEnabled]: {
						title: 'Sandbox', type: 'string', enum: ['default', 'on', 'off'], sessionMutable: true,
					},
				},
			},
			values: { [SessionConfigKey.SandboxEnabled]: 'off' },
		};
		const picker = store.add(services.instantiationService.createInstance(AlwaysRenderConfigPicker, testChatSourceOf(services.sessionObs), undefined));
		const container = document.createElement('div');
		picker.render(container);

		assert.deepStrictEqual(
			Array.from(container.querySelectorAll('.sessions-chat-dropdown-label'), label => label.textContent),
			[],
		);
	});
});
