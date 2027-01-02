/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAction } from '../../../../../../base/common/actions.js';
import { IFolderLocation } from '../../../../../../platform/workspace/common/folderLocations.js';
import { URI } from '../../../../../../base/common/uri.js';
import { extUriBiasedIgnorePathCase } from '../../../../../../base/common/resources.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { getWorktreeFilterKey } from '../../../common/sessionWorktreeFolders.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IMenuService } from '../../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { AgentSessionsFilterService, IAgentSessionsFilterService } from '../../../browser/agentSessions/agentSessionsFilterService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IEditorGroupsService } from '../../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IChatWidgetService } from '../../../browser/chat.js';
import { IAgentSessionsService } from '../../../browser/agentSessions/agentSessionsService.js';
import { AgentSessionStatus, IAgentSession } from '../../../browser/agentSessions/agentSessionsModel.js';
import { IAgentTitleBarStatusService } from '../../../browser/agentSessions/experiments/agentTitleBarStatusService.js';
import { AgentTitleBarStatusWidget } from '../../../browser/agentSessions/experiments/agentTitleBarStatusWidget.js';
import { WindowTitle } from '../../../../../browser/parts/titlebar/windowTitle.js';
import { ISessionWorkspaceTitle } from '../../../../../services/sessions/browser/sessionWorkspaceTitle.js';

suite('AgentTitleBarStatusWidget', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** A service whose events never fire and whose methods do nothing, for the parts the widget does not use here. */
	function inert<T extends object>(overrides: Partial<Record<keyof T, unknown>> = {}): T {
		return new Proxy(overrides, {
			get: (target, key) => {
				if (Object.prototype.hasOwnProperty.call(target, key)) {
					return (target as Record<PropertyKey, unknown>)[key];
				}
				if (typeof key === 'string' && key.startsWith('onDid')) {
					return Event.None;
				}
				return () => undefined;
			}
		}) as T;
	}

	function renderWidget(location: { current: IFolderLocation | undefined }, store: DisposableStore, mode: { sessionWorkspaceTitle: ISessionWorkspaceTitle | undefined } = { sessionWorkspaceTitle: undefined }, options: { filterService?: IAgentSessionsFilterService; sessions?: IAgentSession[]; onDidChangeSessions?: Event<void> } = {}) {
		const instantiationService = store.add(new TestInstantiationService());
		const windowTitle = inert<WindowTitle>({
			workspaceName: 'repo-tasks',
			getCommandCenterLabel: () => 'repo-tasks',
			get folderLocationInfo() { return location.current; },
			get sessionWorkspaceTitle() { return mode.sessionWorkspaceTitle; },
			getTitleDecorations: () => ({ prefix: undefined, suffix: undefined }),
			isCustomTitleFormat: () => false,
			onDidChange: new Emitter<void>().event
		});

		instantiationService.stub(IAgentTitleBarStatusService, inert<IAgentTitleBarStatusService>({ mode: 'default', sessionInfo: undefined }));
		instantiationService.stub(IHoverService, inert<IHoverService>());
		instantiationService.stub(ICommandService, inert<ICommandService>());
		instantiationService.stub(IKeybindingService, inert<IKeybindingService>());
		instantiationService.stub(IAgentSessionsService, inert<IAgentSessionsService>({ model: inert({ sessions: options.sessions ?? [], onDidChangeSessions: options.onDidChangeSessions ?? Event.None }) }));
		instantiationService.stub(IWorkspaceContextService, inert<IWorkspaceContextService>());
		instantiationService.stub(IEditorGroupsService, inert<IEditorGroupsService>({ partOptions: { showTabs: 'multiple' } }));
		instantiationService.stub(IEditorService, inert<IEditorService>());
		instantiationService.stub(IMenuService, inert<IMenuService>({ createMenu: () => inert({ getActions: () => [] }) }));
		instantiationService.stub(IContextKeyService, inert<IContextKeyService>());
		const filterService = options.filterService ?? store.add(new AgentSessionsFilterService(store.add(new InMemoryStorageService())));
		instantiationService.stub(IAgentSessionsFilterService, filterService);
		instantiationService.stub(IUriIdentityService, { extUri: extUriBiasedIgnorePathCase });
		instantiationService.stub(IConfigurationService, inert<IConfigurationService>({ getValue: () => undefined }));
		instantiationService.stub(IChatEntitlementService, inert<IChatEntitlementService>());
		instantiationService.stub(IChatWidgetService, inert<IChatWidgetService>());
		instantiationService.stub(ITelemetryService, inert<ITelemetryService>());

		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add({ dispose: () => container.remove() });
		const widget = store.add(instantiationService.invokeFunction(accessor => accessor.get(IInstantiationService)).createInstance(AgentTitleBarStatusWidget, { id: 'test' } as IAction, windowTitle, undefined));
		widget.render(container);
		return { container, widget };
	}

	test('badge clicks and automatic clearing affect only their own window', () => {
		const store = disposables.add(new DisposableStore());
		const storage = store.add(new InMemoryStorageService());
		const firstFilter = store.add(new AgentSessionsFilterService(storage));
		const secondFilter = store.add(new AgentSessionsFilterService(storage));
		const firstSessionsChanged = store.add(new Emitter<void>());
		const runningSession = inert<IAgentSession>({
			providerType: 'test',
			status: AgentSessionStatus.InProgress,
			isArchived: () => false,
			isRead: () => false,
		});
		const firstSessions = [runningSession];
		const first = renderWidget({ current: undefined }, store, undefined, { filterService: firstFilter, sessions: firstSessions, onDidChangeSessions: firstSessionsChanged.event });
		const second = renderWidget({ current: undefined }, store, undefined, { filterService: secondFilter, sessions: [runningSession] });

		first.container.querySelector<HTMLElement>('.agent-status-badge-section.unread')!.click();
		const unread = [firstFilter.badgeFilter, secondFilter.badgeFilter];
		second.container.querySelector<HTMLElement>('.agent-status-badge-section.active')!.click();
		const both = [firstFilter.badgeFilter, secondFilter.badgeFilter];
		firstSessions.length = 0;
		firstSessionsChanged.fire();

		assert.deepStrictEqual({ unread, both, cleared: [firstFilter.badgeFilter, secondFilter.badgeFilter] }, {
			unread: ['unread', undefined],
			both: ['unread', 'inProgress'],
			cleared: [undefined, 'inProgress'],
		});
	});

	test('a badge clears when its selected worktree has no matching sessions', () => {
		const store = disposables.add(new DisposableStore());
		const filter = store.add(new AgentSessionsFilterService(store.add(new InMemoryStorageService())));
		const sessionsChanged = store.add(new Emitter<void>());
		const firstWorktree = getWorktreeFilterKey(URI.file('/work/repo.worktrees/first'), extUriBiasedIgnorePathCase);
		filter.updateExcludes({ worktree: firstWorktree });

		let firstIsRead = false;
		let firstIsArchived = false;
		const first = inert<IAgentSession>({
			providerType: 'test',
			status: AgentSessionStatus.Completed,
			isArchived: () => firstIsArchived,
			isRead: () => firstIsRead,
			metadata: { worktreePath: '/work/repo.worktrees/first', repositoryPath: '/work/repo' },
		});
		const second = inert<IAgentSession>({
			providerType: 'test',
			status: AgentSessionStatus.Completed,
			isArchived: () => false,
			isRead: () => false,
			metadata: { worktreePath: '/work/repo.worktrees/second', repositoryPath: '/work/repo' },
		});
		const { container } = renderWidget({ current: undefined }, store, undefined, { filterService: filter, sessions: [first, second], onDidChangeSessions: sessionsChanged.event });
		const unreadBadge = () => container.querySelector<HTMLElement>('.agent-status-badge-section.unread');

		const initialCount = unreadBadge()?.textContent;
		unreadBadge()!.click();
		const selectedBadge = filter.badgeFilter;

		firstIsRead = true;
		sessionsChanged.fire();
		const cleared = { badge: filter.badgeFilter, unreadBadge: unreadBadge()?.textContent, worktree: filter.getExcludes().worktree };

		// Once the selected worktree is no longer offered, both the view and badge use all worktrees.
		firstIsArchived = true;
		sessionsChanged.fire();

		assert.deepStrictEqual({ initialCount, selectedBadge, cleared, fallbackCount: unreadBadge()?.textContent }, {
			initialCount: '1',
			selectedBadge: 'unread',
			cleared: { badge: undefined, unreadBadge: undefined, worktree: firstWorktree },
			fallbackCount: '1',
		});
	});

	test('the focusable button keeps its Quick Access name and adds the folder location while switched', () => {
		const location = { current: undefined as IFolderLocation | undefined };
		const { container, widget } = renderWidget(location, disposables.add(new DisposableStore()));
		const name = () => container.querySelector('.agent-status-input-area')?.getAttribute('aria-label');

		const atPrimary = name();
		location.current = { uri: URI.file('/wt-1'), label: 'wt-1', description: 'feature-x', icon: Codicon.folder };
		(widget as unknown as { _lastRenderState: undefined; _render(): void })._lastRenderState = undefined;
		(widget as unknown as { _render(): void })._render();
		const atAlternate = name();
		location.current = undefined;
		(widget as unknown as { _lastRenderState: undefined })._lastRenderState = undefined;
		(widget as unknown as { _render(): void })._render();

		assert.deepStrictEqual({ atPrimary, atAlternate, afterReturn: name() }, {
			atPrimary: 'Open Quick Access',
			atAlternate: 'Open Quick Access, repo-tasks, Folder Location, wt-1',
			afterReturn: 'Open Quick Access'
		});
	});

	test('a location that changes only its label is shown and named with the new label', () => {
		const location = { current: { uri: URI.file('/wt-1'), label: 'wt-1', description: 'feature-x', icon: Codicon.folder } as IFolderLocation | undefined };
		const { container, widget } = renderWidget(location, disposables.add(new DisposableStore()));
		const state = () => ({
			label: container.querySelector('.folder-location-label')?.textContent,
			name: container.querySelector('.agent-status-input-area')?.getAttribute('aria-label'),
		});

		const before = state();
		location.current = { ...location.current!, label: 'wt-renamed' };
		(widget as unknown as { _render(): void })._render();

		assert.deepStrictEqual([before, state()], [
			{ label: 'wt-1', name: 'Open Quick Access, repo-tasks, Folder Location, wt-1' },
			{ label: 'wt-renamed', name: 'Open Quick Access, repo-tasks, Folder Location, wt-renamed' },
		]);
	});

	test('in an empty window in Agents mode, the label shows the session workspace title and the button is named with it', () => {
		const mode: { sessionWorkspaceTitle: ISessionWorkspaceTitle | undefined } = { sessionWorkspaceTitle: undefined };
		const { container, widget } = renderWidget({ current: undefined }, disposables.add(new DisposableStore()), mode);
		const state = () => ({
			name: container.querySelector('.agent-status-input-area')?.getAttribute('aria-label'),
			label: container.querySelector('.agent-status-label')?.textContent,
			branch: !!container.querySelector('.agent-status-label .agent-sessions-titlebar-branch-icon'),
		});

		const outside = state();
		mode.sessionWorkspaceTitle = { label: 'agent-host-protocol', icon: Codicon.repo, branch: 'agents/isolate-the-workspace' };
		(widget as unknown as { _render(): void })._render();
		const inside = state();
		mode.sessionWorkspaceTitle = undefined;
		(widget as unknown as { _render(): void })._render();

		assert.deepStrictEqual({ outside, inside, left: state() }, {
			outside: { name: 'Open Quick Access', label: 'repo-tasks', branch: false },
			inside: { name: 'Open Quick Access, agent-host-protocol, branch agents/isolate-the-workspace', label: 'agent-host-protocol·agents/isolate-the-workspace', branch: true },
			left: { name: 'Open Quick Access', label: 'repo-tasks', branch: false },
		});
	});
});
