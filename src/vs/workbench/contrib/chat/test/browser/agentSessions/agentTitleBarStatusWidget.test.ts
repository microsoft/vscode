/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { getDefaultHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore, IDisposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAction } from '../../../../../../base/common/actions.js';
import { IFolderLocation } from '../../../../../../platform/workspace/common/folderLocations.js';
import { URI } from '../../../../../../base/common/uri.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { getSingletonServiceDescriptors } from '../../../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IActionViewItemService } from '../../../../../../platform/actions/browser/actionViewItemService.js';
import { IMenuService, MenuId, SubmenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IEditorGroupsService } from '../../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IChatWidgetService } from '../../../browser/chat.js';
import { IAgentSessionsService } from '../../../browser/agentSessions/agentSessionsService.js';
import { IAgentTitleBarStatusService } from '../../../browser/agentSessions/experiments/agentTitleBarStatusService.js';
import { AgentTitleBarStatusRendering, AgentTitleBarStatusWidget } from '../../../browser/agentSessions/experiments/agentTitleBarStatusWidget.js';
import { CommandCenterControl } from '../../../../../browser/parts/titlebar/commandCenterControl.js';
import { WindowTitle } from '../../../../../browser/parts/titlebar/windowTitle.js';
import { ITitleService } from '../../../../../services/title/browser/titleService.js';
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

	function createWidgetServices(location: { current: IFolderLocation | undefined }, store: DisposableStore, mode: { sessionWorkspaceTitle: ISessionWorkspaceTitle | undefined } = { sessionWorkspaceTitle: undefined }) {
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
		instantiationService.stub(IAgentSessionsService, inert<IAgentSessionsService>({ model: inert({ sessions: [] }) }));
		instantiationService.stub(IWorkspaceContextService, inert<IWorkspaceContextService>());
		instantiationService.stub(IEditorGroupsService, inert<IEditorGroupsService>({ partOptions: { showTabs: 'multiple' } }));
		instantiationService.stub(IEditorService, inert<IEditorService>());
		instantiationService.stub(IMenuService, inert<IMenuService>({ createMenu: () => inert({ getActions: () => [] }) }));
		instantiationService.stub(IContextKeyService, inert<IContextKeyService>());
		instantiationService.stub(IStorageService, inert<IStorageService>({ onDidChangeValue: () => Event.None, get: () => undefined, getBoolean: () => false, getNumber: () => 0 }));
		instantiationService.stub(IConfigurationService, inert<IConfigurationService>({ getValue: () => undefined }));
		instantiationService.stub(IChatEntitlementService, inert<IChatEntitlementService>());
		instantiationService.stub(IChatWidgetService, inert<IChatWidgetService>());
		instantiationService.stub(ITelemetryService, inert<ITelemetryService>());
		return { instantiationService, windowTitle };
	}

	function renderWidget(location: { current: IFolderLocation | undefined }, store: DisposableStore, mode?: { sessionWorkspaceTitle: ISessionWorkspaceTitle | undefined }) {
		const { instantiationService, windowTitle } = createWidgetServices(location, store, mode);
		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add({ dispose: () => container.remove() });
		const widget = store.add(instantiationService.invokeFunction(accessor => accessor.get(IInstantiationService)).createInstance(AgentTitleBarStatusWidget, { id: 'test' } as IAction, windowTitle, undefined));
		widget.render(container);
		return { container, widget };
	}

	test('registering after the Command Center renders replaces the fallback without a menu change', () => {
		const store = disposables.add(new DisposableStore());
		const { instantiationService, windowTitle } = createWidgetServices({ current: undefined }, store);
		const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IActionViewItemService)?.[1];
		assert.ok(descriptor);
		const viewItems = store.add(instantiationService.createInstance<IActionViewItemService & IDisposable>(descriptor));
		instantiationService.stub(IActionViewItemService, viewItems);
		instantiationService.stub(ITitleService, inert<ITitleService>({ windowTitle }));
		instantiationService.stub(IContextMenuService, inert<IContextMenuService>());
		instantiationService.stub(IThemeService, inert<IThemeService>());
		instantiationService.stub(IQuickInputService, inert<IQuickInputService>({ alignment: constObservable('top') }));
		const submenu = new SubmenuItemAction({ submenu: MenuId.AgentsTitleBarControlMenu, title: 'Agents' }, undefined, []);
		instantiationService.stub(IMenuService, inert<IMenuService>({
			createMenu: (id: MenuId) => inert({ getActions: () => id === MenuId.CommandCenter ? [['', [submenu]]] : [] })
		}));
		const control = store.add(instantiationService.createInstance(CommandCenterControl, windowTitle, getDefaultHoverDelegate('mouse')));
		const fallback = !!control.element.querySelector('.menu-entry');
		store.add(instantiationService.createInstance(AgentTitleBarStatusRendering));
		assert.deepStrictEqual({
			fallback,
			widgets: control.element.querySelectorAll('.agent-status-container').length,
			name: control.element.querySelector('.agent-status-input-area')?.getAttribute('aria-label')
		}, { fallback: true, widgets: 1, name: 'Open Quick Access' });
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
