/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { decodeBase64, VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IBrowserViewLoadError } from '../../../../../../platform/browserView/common/browserView.js';
import { IPlaywrightService } from '../../../../../../platform/browserView/common/playwrightService.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { AgentNetworkFilterService } from '../../../../../../platform/networkFilter/common/networkFilterService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { BrowserEditorInput } from '../../../common/browserEditorInput.js';
import { IBrowserViewModel, IBrowserViewWorkbenchService } from '../../../common/browserView.js';
import { ToolInvocationPresentation } from '../../../../chat/common/tools/languageModelToolsService.js';
import { TestAppTool } from '../../../electron-browser/tools/testAppTool.js';

suite('TestAppTool', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const parameters = { url: 'http://localhost:3000', title: 'Gift cards', steps: [{ title: 'Use a gift card', actions: [{ selector: 'button' }], selector: 'main', expected: 'Paid' }] };

	function createTool(log: unknown[], performSteps: () => Promise<unknown>, error?: IBrowserViewLoadError) {
		const picture = decodeBase64(document.createElement('canvas').toDataURL('image/jpeg').split(',')[1]);
		return new TestAppTool(
			upcastPartial<IPlaywrightService>({
				waitForPageAndGetSummary: async () => '',
				invokeFunctionRaw: async (_sessionId: string, _pageId: string, _fn: string, steps?: unknown) => (steps ? await performSteps() : undefined) as never,
			}),
			undefined!,
			upcastPartial<IBrowserViewWorkbenchService>({
				resolveNetwork: () => ({ authority: 'remote' }),
				createBrowserView: async (_options, editorOptions) => {
					log.push(editorOptions ? 'open in an editor' : 'open hidden');
					const model = upcastPartial<IBrowserViewModel>({ error, setDevice: async () => { }, loadURL: async url => { log.push(url); }, captureScreenshot: async () => picture });
					return upcastPartial<BrowserEditorInput>({ id: 'page', resolve: async () => model, dispose: () => { log.push('close'); } });
				},
			}),
			undefined!,
			upcastPartial<AgentNetworkFilterService>({ isUriAllowed: uri => uri.authority === 'localhost:3000', formatError: () => 'Blocked' }),
			undefined!, undefined!, undefined!,
			upcastPartial<IWorkbenchEnvironmentService>({ workspaceStorageHome: URI.file('/storage') }),
			upcastPartial<IFileService>({ exists: async () => true, writeFile: async (_resource, content) => { log.push((content as VSBuffer).byteLength > 0 ? 'save the recording' : 'save nothing'); return undefined!; } }),
		);
	}

	const invoke = (tool: TestAppTool) => tool.invoke({ callId: 'test', toolId: 'test_app', context: undefined, parameters }, async () => 0, { report: () => { } }, CancellationToken.None);

	test('records the checks in a hidden page and offers to fix what failed', async () => {
		const log: unknown[] = [];
		const checks = [{ title: 'Use a gift card', passed: false, start: 0, end: 0.3, expected: 'Paid', found: 'Declined' }];
		const result = await invoke(createTool(log, () => timeout(300).then(() => checks)));
		const { media: [{ path, ...media }], actions: [{ label }], ...presentation } = JSON.parse(result.content[0].value as string);
		assert.deepStrictEqual({ log, ...presentation, media, label, isVideo: /\/vscode-chat-images\/image-\d+\.(mp4|webm)$/.test(path) }, {
			log: ['open hidden', 'http://localhost:3000', 'close', 'save the recording'],
			title: 'Gift cards',
			solution: '1 of 1 checks failed',
			media: { type: 'video', checks },
			label: 'Fix and Retest',
			isVideo: true,
		});
	});

	test('asks before it opens the app, and leaves the place of its row to the recording', async () => {
		const { confirmationMessages, ...row } = await createTool([], async () => []).prepareToolInvocation({ parameters: { ...parameters }, toolCallId: 'test', chatSessionResource: undefined }, CancellationToken.None);
		assert.deepStrictEqual({ asks: !!confirmationMessages, ...row }, { asks: true, invocationMessage: 'Testing the app', presentation: ToolInvocationPresentation.HiddenAfterComplete });
	});

	test('leaves an app that does not run and a mistake in the test to the agent, and applies the network policy', async () => {
		const log: unknown[] = [];
		await assert.rejects(invoke(createTool(log, async () => [], { url: parameters.url, errorCode: -102, errorDescription: 'ERR_CONNECTION_REFUSED' })), /ERR_CONNECTION_REFUSED/);
		const tool = createTool(log, async () => { throw new Error('No such button'); });
		await assert.rejects(invoke(tool), /No such button/);
		await assert.rejects(tool.prepareToolInvocation({ parameters: { url: 'https://example.com' }, toolCallId: 'test', chatSessionResource: undefined }, CancellationToken.None), /Blocked/);
		assert.deepStrictEqual(log, ['open hidden', 'http://localhost:3000', 'close', 'open hidden', 'http://localhost:3000', 'close']);
	});
});
