/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { timeout } from '../../../../../../base/common/async.js';
import type { IHoverWidget } from '../../../../../../base/browser/ui/hover/hover.js';
import type { IHoverDelegateTarget } from '../../../../../../base/browser/ui/hover/hoverDelegate.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAction } from '../../../../../../base/common/actions.js';
import { IFolderLocation } from '../../../../../../platform/workspace/common/folderLocations.js';
import { URI } from '../../../../../../base/common/uri.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { HoverService } from '../../../../../../platform/hover/browser/hoverService.js';
import { ILayoutService } from '../../../../../../platform/layout/browser/layoutService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../../platform/workspace/common/workspace.js';
import { IMenuService } from '../../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IEditorGroupsService } from '../../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IChatWidgetService } from '../../../browser/chat.js';
import { AgentSessionStatus, IAgentSession } from '../../../browser/agentSessions/agentSessionsModel.js';
import { IAgentSessionsService } from '../../../browser/agentSessions/agentSessionsService.js';
import { IAgentTitleBarStatusService } from '../../../browser/agentSessions/experiments/agentTitleBarStatusService.js';
import { AgentTitleBarStatusWidget } from '../../../browser/agentSessions/experiments/agentTitleBarStatusWidget.js';
import { WindowTitle } from '../../../../../browser/parts/titlebar/windowTitle.js';
import { ISessionWorkspaceTitle } from '../../../../../services/sessions/browser/sessionWorkspaceTitle.js';
import { ChatConfiguration } from '../../../common/constants.js';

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

	function renderWidget(location: { current: IFolderLocation | undefined }, store: DisposableStore, mode: { sessionWorkspaceTitle: ISessionWorkspaceTitle | undefined; badgeSessions?: readonly IAgentSession[]; hoverService?: IHoverService } = { sessionWorkspaceTitle: undefined }) {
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
		instantiationService.stub(IHoverService, mode.hoverService ?? inert<IHoverService>());
		instantiationService.stub(ICommandService, inert<ICommandService>());
		instantiationService.stub(IKeybindingService, inert<IKeybindingService>());
		instantiationService.stub(IAgentSessionsService, inert<IAgentSessionsService>({ model: inert({ sessions: mode.badgeSessions ?? [] }) }));
		instantiationService.stub(IWorkspaceContextService, inert<IWorkspaceContextService>({ getWorkbenchState: () => mode.badgeSessions ? WorkbenchState.FOLDER : WorkbenchState.EMPTY }));
		instantiationService.stub(IEditorGroupsService, inert<IEditorGroupsService>({ partOptions: { showTabs: 'multiple' } }));
		instantiationService.stub(IEditorService, inert<IEditorService>());
		instantiationService.stub(IMenuService, inert<IMenuService>({ createMenu: () => inert({ getActions: () => [] }) }));
		instantiationService.stub(IContextKeyService, inert<IContextKeyService>());
		instantiationService.stub(IStorageService, inert<IStorageService>({ onDidChangeValue: () => Event.None, get: () => undefined, getBoolean: () => false, getNumber: () => 0 }));
		instantiationService.stub(IConfigurationService, inert<IConfigurationService>({ getValue: (key: string) => key === 'workbench.hover.delay' ? 0 : mode.badgeSessions && key === ChatConfiguration.AgentStatusEnabled ? 'badge' : undefined }));
		instantiationService.stub(IChatEntitlementService, inert<IChatEntitlementService>());
		instantiationService.stub(IChatWidgetService, inert<IChatWidgetService>());
		instantiationService.stub(ITelemetryService, inert<ITelemetryService>());
		if (mode.badgeSessions) {
			instantiationService.stub(IContextMenuService, inert<IContextMenuService>());
			instantiationService.stub(IAccessibilityService, new TestAccessibilityService());
			instantiationService.stub(INotificationService, inert<INotificationService>());
			instantiationService.stub(IThemeService, new TestThemeService());
		}

		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add({ dispose: () => container.remove() });
		const widget = store.add(instantiationService.invokeFunction(accessor => accessor.get(IInstantiationService)).createInstance(AgentTitleBarStatusWidget, { id: 'test' } as IAction, windowTitle, undefined));
		widget.render(container);
		return { container, widget };
	}

	test('session counts show their hovers on keyboard focus, anchored to the badge, until blurred', async () => {
		const shown: { target: HTMLElement; content: unknown; showPointer: boolean | undefined }[] = [];
		let visible = 0;
		const hoverInstantiationService = disposables.add(new TestInstantiationService());
		hoverInstantiationService.stub(IConfigurationService, inert<IConfigurationService>({ getValue: () => 0 }));
		hoverInstantiationService.stub(IContextMenuService, inert<IContextMenuService>());
		hoverInstantiationService.stub(IKeybindingService, inert<IKeybindingService>());
		hoverInstantiationService.stub(ILayoutService, inert<ILayoutService>());
		hoverInstantiationService.stub(IAccessibilityService, new TestAccessibilityService());
		const hoverService = disposables.add(hoverInstantiationService.createInstance(HoverService));
		hoverService.showInstantHover = options => {
			shown.push({ target: (options.target as IHoverDelegateTarget).targetElements[0], content: options.content, showPointer: options.appearance?.showPointer });
			visible++;
			let isDisposed = false;
			return {
				get isDisposed() { return isDisposed; },
				dispose: () => {
					isDisposed = true;
					visible--;
					(options.target as IHoverDelegateTarget).dispose();
				},
			} as IHoverWidget;
		};
		const badgeSessions = [AgentSessionStatus.InProgress, AgentSessionStatus.NeedsInput].map(status => inert<IAgentSession>({
			resource: URI.parse(`test:/${status}`), status, isArchived: () => false, isRead: () => false,
		}));
		const { container } = renderWidget({ current: undefined }, disposables.add(new DisposableStore()), {
			sessionWorkspaceTitle: undefined,
			badgeSessions,
			hoverService,
		});

		const badges = [...container.querySelectorAll<HTMLElement>('.agent-status-badge-section[role="button"]')];
		assert.strictEqual(badges.length, 3);
		badges[badges.length - 1].focus(); // keyboard focus moves between controls, so later focus events have a related target
		for (const badge of badges) {
			badge.focus();
			await timeout(10);
		}
		const visibleWhileFocused = visible;
		badges[badges.length - 1].blur();

		assert.deepStrictEqual({
			shown: shown.slice(-3).map(({ target, content, showPointer }) => ({ badge: badges.indexOf(target), hasContent: !!content, showPointer })),
			visibleWhileFocused,
			visibleAfterBlur: visible,
		}, {
			shown: [0, 1, 2].map(badge => ({ badge, hasContent: true, showPointer: true })),
			visibleWhileFocused: 1,
			visibleAfterBlur: 0,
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
