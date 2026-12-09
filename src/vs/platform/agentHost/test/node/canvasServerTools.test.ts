/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { CanvasServerToolName } from '../../common/serverToolNames.js';
import { buildDefaultChatUri, SessionStatus } from '../../common/state/sessionState.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { AgentServerToolHost } from '../../node/shared/agentServerToolHost.js';
import { createCanvasServerToolGroup, type ICanvasServerToolAccessor } from '../../node/shared/canvasServerTools.js';
import { getServerToolDisplay } from '../../node/shared/serverToolGroups.js';

suite('Canvas Server Tools', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createHarness(accessor?: Partial<ICanvasServerToolAccessor>, provider = 'claude') {
		const sessionUri = `${provider}:/canvases`;
		const stateManager = store.add(new AgentHostStateManager(new NullLogService()));
		stateManager.createSession({
			resource: sessionUri,
			provider,
			title: 'Canvases',
			status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(),
			modifiedAt: new Date(0).toISOString(),
			defaultChat: buildDefaultChatUri(sessionUri),
		});
		const opened: string[] = [];
		const invoked: string[] = [];
		const host = new AgentServerToolHost(stateManager, [createCanvasServerToolGroup({
			isEnabled: () => true,
			providesNativeCanvasTools: session => session.startsWith('copilotcli:'),
			listCanvases: async () => [{ canvasId: 'preview', extensionId: 'host:packages:pkg', extensionSource: 'unknown', displayName: 'Preview', description: 'A preview', actionCount: 2 }],
			listActions: async () => [{ name: 'set_title', description: 'Sets the title.', inputSchema: { type: 'object', properties: { title: { type: 'string' } } } }],
			getOpenCanvases: () => [{ extensionId: 'host:packages:pkg', canvasId: 'preview', instanceId: 'instance-1' }],
			openCanvas: async (_session, _chat, extensionId, canvasId, input) => { opened.push(`${extensionId}/${canvasId}${input ? JSON.stringify(input) : ''}`); return { instanceId: 'instance-1' }; },
			invokeAction: async (session, instanceId, action, input) => { invoked.push(`${session}/${instanceId}/${action}${input ? JSON.stringify(input) : ''}`); return { text: 'done', isError: false }; },
			...accessor,
		})]);
		return { sessionUri, host, opened, invoked, chat: buildDefaultChatUri(sessionUri) };
	}

	test('are offered to a session whose provider has no canvas tools of its own, and not to one that has them', () => {
		const names = (harness: ReturnType<typeof createHarness>) => harness.host.getDefinitionsForSession(harness.sessionUri).map(definition => definition.name);
		assert.deepStrictEqual({ claude: names(createHarness()), copilot: names(createHarness(undefined, 'copilotcli')), disabled: names(createHarness({ isEnabled: () => false })), withoutHost: createCanvasServerToolGroup().isEnabled(CanvasServerToolName.OpenCanvas) }, {
			claude: [CanvasServerToolName.ListCanvasCapabilities, CanvasServerToolName.OpenCanvas, CanvasServerToolName.InvokeCanvasAction],
			copilot: [],
			disabled: [],
			withoutHost: false,
		});
	});

	test('list what can be opened with its actions and what is open, and open by the listed ids', async () => {
		const { host, chat, opened } = createHarness();
		const listed = JSON.parse(await host.executeTool(chat, CanvasServerToolName.ListCanvasCapabilities, {}));
		const result = await host.executeTool(chat, CanvasServerToolName.OpenCanvas, { extensionId: 'host:packages:pkg', canvasId: 'preview', input: { path: 'a.json' } });
		assert.deepStrictEqual({ listed, result, opened }, {
			listed: {
				canvases: [{
					extensionId: 'host:packages:pkg', canvasId: 'preview', name: 'Preview', description: 'A preview',
					actions: [{ name: 'set_title', description: 'Sets the title.', inputSchema: { type: 'object', properties: { title: { type: 'string' } } } }],
				}],
				open: [{ extensionId: 'host:packages:pkg', canvasId: 'preview', instanceId: 'instance-1' }],
			},
			result: 'Opened canvas "preview" from "host:packages:pkg". Its instanceId is "instance-1". The user now sees it beside the chat. Use `invoke_canvas_action` with this instanceId to read or change it.',
			opened: ['host:packages:pkg/preview{"path":"a.json"}'],
		});
	});

	test('a canvas whose actions cannot be listed is still listed, with the reason', async () => {
		const { host, chat } = createHarness({ listActions: async () => { throw new Error('The server exited.'); } });
		const listed = JSON.parse(await host.executeTool(chat, CanvasServerToolName.ListCanvasCapabilities, {}));
		assert.deepStrictEqual(listed.canvases, [{
			extensionId: 'host:packages:pkg', canvasId: 'preview', name: 'Preview', description: 'A preview',
			actionsError: 'The actions of this canvas could not be listed: The server exited.',
		}]);
	});

	test('invoke an action in the calling session and return its text, or fail with its message', async () => {
		const { host, chat, sessionUri, invoked } = createHarness();
		const text = await host.executeTool(chat, CanvasServerToolName.InvokeCanvasAction, { instanceId: 'instance-1', action: 'set_title', input: { title: 'Hi' } });
		const failing = createHarness({ invokeAction: async () => ({ text: 'No such slide.', isError: true }) });
		const failure = await Promise.resolve(failing.host.executeTool(failing.chat, CanvasServerToolName.InvokeCanvasAction, { instanceId: 'instance-1', action: 'show_slide' })).then(() => undefined, (error: Error) => error.message);
		const invalid = await Promise.resolve(host.executeTool(chat, CanvasServerToolName.InvokeCanvasAction, { instanceId: 'instance-1', action: 'x', input: [] })).then(() => undefined, (error: Error) => error.message);
		assert.deepStrictEqual({ text, failure, invalid, invoked }, {
			text: 'done',
			failure: 'No such slide.',
			invalid: '`input` must be an object.',
			invoked: [`${sessionUri}/instance-1/set_title{"title":"Hi"}`],
		});
	});

	test('reject a call without ids and report a canvas that cannot open', async () => {
		const { host, chat } = createHarness({ openCanvas: async () => { throw new Error('Canvas could not be opened: startFailed.'); } });
		const failure = (args: unknown) => Promise.resolve(host.executeTool(chat, CanvasServerToolName.OpenCanvas, args)).then(() => undefined, (error: Error) => error.message);
		assert.deepStrictEqual({ missing: await failure({ canvasId: 'preview' }), failed: await failure({ extensionId: 'host:packages:pkg', canvasId: 'preview' }) }, {
			missing: '`extensionId` is required and must be a non-empty string.',
			failed: 'Canvas could not be opened: startFailed.',
		});
	});

	test('resolve to dedicated display strings without a host', () => {
		const display = (toolName: string, args: unknown) => getServerToolDisplay(toolName, args);
		assert.deepStrictEqual({
			list: display(CanvasServerToolName.ListCanvasCapabilities, undefined)?.pastTenseMessage,
			open: display(`mcp__host__${CanvasServerToolName.OpenCanvas}`, { canvasId: 'preview' }),
			invoke: display(CanvasServerToolName.InvokeCanvasAction, { action: 'set_deck' })?.invocationMessage,
		}, {
			list: 'Listed canvas capabilities',
			open: { displayName: 'Open Canvas', invocationMessage: 'Open canvas "preview"', pastTenseMessage: 'Opened canvas "preview"' },
			invoke: 'Invoke canvas action "set_deck"',
		});
	});
});
