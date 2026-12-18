/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IAgentWorkbenchLayoutService } from '../../../../browser/workbench.js';
import { LayoutEdgeTabsService } from '../../../../browser/layoutEdgeTabsService.js';
import { AgentWorkbenchLayout } from '../../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { SESSIONS_LAYOUT_SCOPE_SETTING, ChatLayoutPresentation } from '../../../../common/chatLayout.js';
import { SessionsLayoutContribution, SessionsSidePaneLayoutContribution } from '../../browser/sessions.layout.contribution.js';
import { LayoutEdgeTabsWebviewPointerContribution } from '../../browser/layoutEdgeTabsWebviewPointer.js';
import { ConfigurationMigration, Extensions as WorkbenchConfigurationExtensions, IConfigurationMigrationRegistry } from '../../../../../workbench/common/configuration.js';
import { webviewMouseActivityEvent } from '../../../../../workbench/contrib/webview/common/webview.js';
import { LEGACY_SESSION_TOOLBAR_SETTING, SESSION_ACTIVITY_BAR_SETTING, SESSIONS_FLOATING_DETAILS_SETTING, SESSIONS_DETAILS_POSITION_SETTING, SESSIONS_LAYOUT_EDGE_TABS_SETTING, SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';

// Capture registration before configuration tests reset the shared registry.
const registeredProperties = { ...Registry.as<IConfigurationRegistry>(Extensions.Configuration).getConfigurationProperties() };

suite('Sessions chat layout configuration', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	test('registers a chat-default experimental window enum with descriptions', () => {
		const property = registeredProperties[SESSIONS_LAYOUT_SCOPE_SETTING];
		assert.deepStrictEqual({ key: SESSIONS_LAYOUT_SCOPE_SETTING, type: property.type, default: property.default, scope: property.scope, tags: property.tags, experiment: property.experiment, enum: property.enum, descriptions: property.enumDescriptions?.length }, {
			key: 'sessions.experimental.layoutScope', type: 'string', default: 'chat', scope: ConfigurationScope.WINDOW, tags: ['experimental', 'onExP'], experiment: { mode: 'startup' }, enum: ['session-shared', 'chat-shared', 'chat'], descriptions: 3,
		});
	});

	test('does not register the unreleased former settings', () => {
		assert.deepStrictEqual(['sessions.experimental.chatSpecificLayout', 'sessions.layout.mode', 'sessions.experimental.sidePanePosition'].map(key => registeredProperties[key]), [undefined, undefined, undefined]);
	});

	test('registers opt-in window-scoped side-pane layout settings', () => {
		assert.deepStrictEqual([SESSIONS_DETAILS_POSITION_SETTING, SESSIONS_FLOATING_DETAILS_SETTING, SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING].map(key => {
			const property = registeredProperties[key];
			return { type: property.type, default: property.default, scope: property.scope, tags: property.tags };
		}), [
			{ type: 'string', default: 'right', scope: ConfigurationScope.WINDOW, tags: ['experimental'] },
			{ type: 'boolean', default: false, scope: ConfigurationScope.WINDOW, tags: ['experimental'] },
			{ type: 'string', default: 'never', scope: ConfigurationScope.WINDOW, tags: ['experimental'] },
		]);
	});

	test('migrates the earlier boolean of hiding the Sessions list when the side panel opens to its modes', async () => {
		const migration = Registry.as<IConfigurationMigrationRegistry & { readonly migrations: readonly ConfigurationMigration[] }>(WorkbenchConfigurationExtensions.ConfigurationMigration).migrations
			.find(migration => migration.key === SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING);
		const migrate = async (value: unknown) => await migration?.migrateFn(value, () => undefined);

		assert.deepStrictEqual({
			modes: registeredProperties[SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING].enum,
			descriptions: registeredProperties[SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING].enumDescriptions?.length,
			true: await migrate(true),
			false: await migrate(false),
			adaptive: await migrate('adaptive'),
		}, {
			modes: ['never', 'adaptive', 'always'],
			descriptions: 3,
			true: [[SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING, { value: 'always' }]],
			false: [[SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING, { value: 'never' }]],
			adaptive: [],
		});
	});

	test('applies side-pane settings at startup and on change only to the desktop workbench', async () => {
		const configuration = new TestConfigurationService();
		store.add(configuration.onDidChangeConfigurationEmitter);
		const calls: (string | boolean)[] = [];
		const layout = upcastPartial<IAgentWorkbenchLayoutService>({
			agentWorkbenchLayout: AgentWorkbenchLayout.Desktop,
			setDetailsPosition: position => calls.push(position),
			setAuxiliaryBarFloating: floating => calls.push(floating),
			setAutoHideSessionsList: mode => calls.push(`autoHide:${mode}`),
		});
		const contribution = store.add(new SessionsSidePaneLayoutContribution(configuration, layout));
		await configuration.setUserConfiguration(SESSIONS_DETAILS_POSITION_SETTING, 'left');
		configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: () => true }));
		await configuration.setUserConfiguration(SESSIONS_DETAILS_POSITION_SETTING, 'bottom');
		await configuration.setUserConfiguration(SESSIONS_FLOATING_DETAILS_SETTING, true);
		await configuration.setUserConfiguration(SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING, 'adaptive');
		configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: () => true }));
		// A boolean of the earlier setting that is not migrated yet.
		await configuration.setUserConfiguration(SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING, true);
		configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: () => true }));
		contribution.dispose();
		configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: () => true }));
		store.add(new SessionsSidePaneLayoutContribution(configuration, upcastPartial<IAgentWorkbenchLayoutService>({
			...layout, agentWorkbenchLayout: AgentWorkbenchLayout.Mobile,
		})));
		assert.deepStrictEqual(calls, ['right', false, 'autoHide:never', 'left', false, 'autoHide:never', 'bottom', true, 'autoHide:adaptive', 'bottom', true, 'autoHide:always']);
	});

	test('forwards the pointer that webviews report to the layout edge tabs only while they are enabled, on the desktop', async () => {
		const configuration = new TestConfigurationService();
		store.add(configuration.onDidChangeConfigurationEmitter);
		const layoutEdgeTabsService = store.add(new LayoutEdgeTabsService());
		const forwarded: string[] = [];
		store.add(layoutEdgeTabsService.onDidMovePointerOverEmbeddedContent(({ screenX, pressed }) => forwarded.push(`${screenX}${pressed ? ' pressed' : ''}`)));
		const reportFromAWebview = (screenX: number, buttons?: number) => mainWindow.dispatchEvent(new mainWindow.CustomEvent(webviewMouseActivityEvent, { detail: { screenX, screenY: 0, buttons } }));
		const setEnabled = async (enabled: boolean) => {
			await configuration.setUserConfiguration(SESSIONS_LAYOUT_EDGE_TABS_SETTING, enabled);
			configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === SESSIONS_LAYOUT_EDGE_TABS_SETTING }));
		};
		for (const agentWorkbenchLayout of [AgentWorkbenchLayout.Desktop, AgentWorkbenchLayout.Mobile]) {
			store.add(new LayoutEdgeTabsWebviewPointerContribution(layoutEdgeTabsService, upcastPartial<IAgentWorkbenchLayoutService>({ agentWorkbenchLayout }), configuration));
		}

		reportFromAWebview(1);
		await setEnabled(true);
		reportFromAWebview(2);
		// Such as while selecting text in the webview.
		reportFromAWebview(3, 1);
		await setEnabled(false);
		reportFromAWebview(4);

		assert.deepStrictEqual(forwarded, ['2', '3 pressed']);
	});

	test('registers left, right, top, and bottom positions within the editor side panel', () => {
		assert.deepStrictEqual({
			options: registeredProperties[SESSIONS_DETAILS_POSITION_SETTING].enum,
			descriptions: registeredProperties[SESSIONS_DETAILS_POSITION_SETTING].enumDescriptions?.length,
		}, { options: ['right', 'left', 'top', 'bottom'], descriptions: 4 });
	});

	test('does not register a separate PR activity action opt-in setting', () => {
		assert.strictEqual(registeredProperties['sessions.sessionActivityBar.showGitHubActions'], undefined);
	});

	test('migrates the Session Toolbar setting to the Session Activity Bar setting unless that is already set', async () => {
		const migration = Registry.as<IConfigurationMigrationRegistry & { readonly migrations: readonly ConfigurationMigration[] }>(WorkbenchConfigurationExtensions.ConfigurationMigration).migrations
			.find(migration => migration.key === LEGACY_SESSION_TOOLBAR_SETTING);

		assert.deepStrictEqual({
			registered: registeredProperties[LEGACY_SESSION_TOOLBAR_SETTING],
			unset: await migration?.migrateFn(false, () => undefined),
			alreadySet: await migration?.migrateFn(false, () => true),
		}, {
			registered: undefined,
			unset: [[LEGACY_SESSION_TOOLBAR_SETTING, { value: undefined }], [SESSION_ACTIVITY_BAR_SETTING, { value: false }]],
			alreadySet: [[LEGACY_SESSION_TOOLBAR_SETTING, { value: undefined }]],
		});
	});

	test('keeps effective presentation unchanged until reload without listening for configuration changes', async () => {
		const configuration = new TestConfigurationService();
		store.add(configuration.onDidChangeConfigurationEmitter);
		const presentation = store.add(new ChatLayoutPresentation(configuration, true, constObservable(false)));
		const instantiation = store.add(new TestInstantiationService());
		sinon.stub(instantiation, 'createInstance').returns(store.add(new DisposableStore()));
		const configurationListener = sinon.spy(configuration, 'onDidChangeConfiguration');
		store.add(new SessionsLayoutContribution(instantiation, upcastPartial<IAgentWorkbenchLayoutService>({
			agentWorkbenchLayout: AgentWorkbenchLayout.Desktop, chatLayoutPresentation: presentation,
		})));
		const change = upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: key => key === SESSIONS_LAYOUT_SCOPE_SETTING });
		await configuration.setUserConfiguration(SESSIONS_LAYOUT_SCOPE_SETTING, 'chat');
		configuration.onDidChangeConfigurationEmitter.fire(change);
		const activeAfterEnable = presentation.state.get().active;
		const reloadedPresentation = store.add(new ChatLayoutPresentation(configuration, true, constObservable(false)));
		await configuration.setUserConfiguration(SESSIONS_LAYOUT_SCOPE_SETTING, 'session-shared');
		configuration.onDidChangeConfigurationEmitter.fire(change);
		assert.deepStrictEqual({
			configurationListeners: configurationListener.callCount,
			activeAfterEnable,
			activeAfterRevert: presentation.state.get().active,
			activeAfterReload: reloadedPresentation.state.get().active,
		}, {
			configurationListeners: 0,
			activeAfterEnable: false,
			activeAfterRevert: false,
			activeAfterReload: true,
		});
	});
});
