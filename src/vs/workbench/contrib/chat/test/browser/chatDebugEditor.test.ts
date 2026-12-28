/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IChatWidgetService } from '../../browser/chat.js';
import { ChatDebugEditor } from '../../browser/chatDebug/chatDebugEditor.js';
import { IChatDebugService } from '../../common/chatDebugService.js';
import { IChatService } from '../../common/chatService/chatService.js';
import { IChatChangeEvent, IChatModel } from '../../common/model/chatModel.js';

suite('ChatDebugEditor', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('stops listening to a chat model when its session is disposed', () => {
		const onDidCreateModel = store.add(new Emitter<IChatModel>());
		const onDidDisposeSession = store.add(new Emitter<{ readonly sessionResources: readonly URI[]; readonly reason: 'cleared' | 'disposed' }>());
		const view = {
			onNavigate: Event.None,
			onNavigateToSession: Event.None,
			show: () => { },
			hide: () => { },
			render: () => { },
			dispose: () => { },
		};
		const editor = store.add(new ChatDebugEditor(
			upcastPartial<IEditorGroup>({}),
			NullTelemetryService,
			new TestThemeService(),
			store.add(new TestStorageService()),
			upcastPartial<IInstantiationService>({ createInstance: () => view }),
			upcastPartial<IChatDebugService>({ onDidAddEvent: Event.None, activeSessionResource: undefined }),
			upcastPartial<IAgentHostConnectionsService>({}),
			upcastPartial<IChatWidgetService>({ onDidChangeFocusedSession: Event.None }),
			upcastPartial<IChatService>({ onDidCreateModel: onDidCreateModel.event, onDidDisposeSession: onDidDisposeSession.event }),
			store.add(new MockContextKeyService()),
			new TestConfigurationService(),
			upcastPartial<IPreferencesService>({}),
		));
		editor.create(mainWindow.document.createElement('div'));

		const createModel = (name: string) => {
			const onDidChange = store.add(new Emitter<IChatChangeEvent>());
			const sessionResource = URI.from({ scheme: 'test', path: `/${name}` });
			onDidCreateModel.fire(upcastPartial<IChatModel>({ sessionResource, onDidChange: onDidChange.event }));
			return { sessionResource, onDidChange };
		};
		const first = createModel('first');
		const second = createModel('second');
		const listeners = () => [first.onDidChange.hasListeners(), second.onDidChange.hasListeners()];

		const created = listeners();
		// The history entry can be removed while the session is still open
		onDidDisposeSession.fire({ sessionResources: [first.sessionResource], reason: 'cleared' });
		const cleared = listeners();
		onDidDisposeSession.fire({ sessionResources: [first.sessionResource], reason: 'disposed' });

		assert.deepStrictEqual({ created, cleared, disposed: listeners() }, {
			created: [true, true],
			cleared: [true, true],
			disposed: [false, true],
		});
	});
});
