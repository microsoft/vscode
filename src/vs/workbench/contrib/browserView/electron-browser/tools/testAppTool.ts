/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError } from '../../../../../base/common/async.js';
import type { CancellationToken } from '../../../../../base/common/cancellation.js';
import { supportedVideoFormats } from '../../../../../base/common/media.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { vArray, vObj, vOptionalProp, vString } from '../../../../../base/common/validation.js';
import { localize } from '../../../../../nls.js';
import { WorkPresentationLimits, type IWorkPresentationCheck } from '../../../../../platform/agentHost/common/workPresentation.js';
import { WorkPresentationSettingId } from '../../../../../platform/agentHost/common/workPresentationConfiguration.js';
import { BrowserChatToolReferenceName } from '../../../../../platform/browserView/common/browserChatToolReferenceNames.js';
import { getAgentBrowserViewCreationDefaults } from '../../../../../platform/browserView/common/browserView.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { createFileForMedia } from '../../../chat/browser/chatImageUtils.js';
import { ToolDataSource, ToolInvocationPresentation, type CountTokensCallback, type IPreparedToolInvocation, type IToolData, type IToolInvocation, type IToolInvocationPreparationContext, type IToolResult, type ToolProgress } from '../../../chat/common/tools/languageModelToolsService.js';
import { getSessionId, playwrightInvokeRaw, rewriteRemoteLocalhostUrl } from './browserToolHelpers.js';
import { OpenBrowserTool } from './openBrowserTool.js';

const testAppParameters = vObj({
	url: vString(),
	title: vString(),
	steps: vArray(vObj({
		title: vString(),
		actions: vOptionalProp(vArray(vObj({ selector: vString(), text: vOptionalProp(vString()), key: vOptionalProp(vString()) }))),
		selector: vString(),
		expected: vString(),
	})),
});

export const TestAppToolData: IToolData = {
	id: 'test_app',
	toolReferenceName: BrowserChatToolReferenceName.TestApp,
	displayName: localize('testAppTool.displayName', "Test App"),
	userDescription: localize('testAppTool.userDescription', "Test a web app and record it"),
	modelDescription: 'Test the web app at `url` in a page of 800 by 600 pixels that the user does not see, and show the user a recording with the results. Each step performs its `actions`, then checks that the element of its `selector` shows the text `expected`, or has it as its value. An action clicks its element, unless it has a `text` to enter, a `key` to press such as "Enter", or both. The recording shows what you enter, so never enter a real password. Every selector matches one element: a CSS selector, or a role with the full name, such as `role=button[name="Apply"]`. If an action is not possible, the user sees nothing and you get the error. Titles say in a few words what is tested. Follow the test-app skill.',
	source: ToolDataSource.Internal,
	when: ContextKeyExpr.and(IsSessionsWindowContext, ContextKeyExpr.equals(`config.${WorkPresentationSettingId}`, true)),
	inputSchema: testAppParameters.getJSONSchema(),
	// The network restrictions of a sandboxed chat come with its context.
	requiresChatContext: true,
};

/** Opens an app on the same terms as the tool that it extends, but tests and records it in a page that no editor shows and that closes at the end. */
export class TestAppTool extends OpenBrowserTool {
	override async prepareToolInvocation(context: IToolInvocationPreparationContext, token: CancellationToken): Promise<IPreparedToolInvocation> {
		const prepared = await super.prepareToolInvocation(context, token);
		return {
			confirmationMessages: prepared?.confirmationMessages,
			invocationMessage: localize('testApp.running', "Testing the app"),
			// The recording takes the place of the tool row.
			presentation: ToolInvocationPresentation.HiddenAfterComplete,
		};
	}

	override async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const { url, title, steps } = testAppParameters.validateOrThrow(invocation.parameters);
		const canvas = document.createElement('canvas');
		const { mimeType } = supportedVideoFormats.find(({ mimeType }) => MediaRecorder.isTypeSupported(mimeType))!;
		// With a complete picture each second, the player gets to any point at once.
		const options = { mimeType, videoKeyFrameIntervalDuration: 1000 };
		const recorder = new MediaRecorder(canvas.captureStream(), options);
		const recording = new Promise<ArrayBuffer>(resolve => recorder.ondataavailable = ({ data }) => resolve(data.arrayBuffer()));

		const sessionId = getSessionId(invocation);
		const network = this.browserViewService.resolveNetwork({ type: 'agent', sessionId });
		const input = await this.browserViewService.createBrowserView({
			...getAgentBrowserViewCreationDefaults(sessionId, sessionId, network),
			initialAudiences: [{ type: 'agent', sessionId }],
			sandboxNetworkRestrictions: invocation.context?.sandboxNetworkRestrictions,
		});
		const model = await input.resolve();
		// Small enough to read the text of the page in the chat.
		const viewport = { width: 800, height: 600 };

		/** Shows the page on the canvas, again and again until the recording stops. */
		const showPage = (): Promise<unknown> => model.captureScreenshot({ pageRect: { x: 0, y: 0, ...viewport } })
			.then(({ buffer }) => createImageBitmap(new Blob([buffer as Uint8Array<ArrayBuffer>])))
			.then(picture => canvas.getContext('bitmaprenderer')!.transferFromImageBitmap(picture))
			// A page that navigates has no picture. The recording keeps the last one.
			.catch(() => undefined)
			.then(() => recorder.state === 'recording' ? showPage() : undefined);

		let checks: IWorkPresentationCheck[];
		try {
			await model.setDevice(viewport);
			// Nothing loads before the app, as an empty page that nobody sees can take half a minute.
			void model.loadURL(rewriteRemoteLocalhostUrl(url, this.remoteExplorerService, !!network).url).catch(() => undefined);
			await raceCancellationError(this.playwrightService.waitForPageAndGetSummary(sessionId, input.id, url, 30_000), token);
			await raceCancellationError(playwrightInvokeRaw(this.playwrightService, sessionId, input.id, async page => {
				await page.screencast.showActions({ duration: 1000, position: 'bottom' });
				// The recording starts with the app, not with an empty page.
				await page.waitForTimeout(1000);
				page.setDefaultTimeout(5000);
			}), token);
			if (model.error) {
				throw new Error(model.error.errorDescription);
			}
			recorder.start();
			void showPage();
			// Throws when an action is not possible, as the agent then has to correct the test.
			checks = await raceCancellationError(playwrightInvokeRaw(this.playwrightService, sessionId, input.id, async (page, steps, notShown) => {
				const startedAt = Date.now();
				const checks: IWorkPresentationCheck[] = [];
				for (const { title, actions = [], selector, expected } of steps) {
					for (const { selector, text, key } of actions) {
						const target = page.locator(selector);
						await (text !== undefined ? target.fill(text) : key ? undefined : target.click());
						await (key ? target.press(key) : undefined);
					}
					const element = page.locator(selector);
					// Only what the user can see counts, so nothing that is transparent, and no password.
					const read = (node: HTMLElement) => !node.checkVisibility({ checkOpacity: true }) ? undefined
						: node.matches('select') ? (node as HTMLSelectElement).selectedOptions[0]?.label
							: node.matches('textarea, input:not([type=password], [type=checkbox], [type=radio])') ? (node as HTMLInputElement).value : node.innerText ?? node.textContent;
					const plain = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
					let found: string | undefined;
					let passed = false;
					// The text can change, move or go away at any time.
					for (const end = Date.now() + 5000; !passed && Date.now() < end;) {
						await element.scrollIntoViewIfNeeded({ timeout: 500 }).catch(() => undefined);
						found = await element.isVisible() ? await element.evaluate(read, undefined, { timeout: 500 }).catch(() => undefined) ?? found : found;
						passed = found !== undefined && (plain(expected) ? plain(found).includes(plain(expected)) : !plain(found));
					}
					const box = await element.boundingBox({ timeout: 500 }).catch(() => undefined);
					const place = box ? `left: ${box.x}px; top: ${box.y}px; width: ${box.width}px; height: ${box.height}px` : 'inset: 8px';
					await page.screencast.showOverlay(`<div style="position: absolute; ${place}; outline: 3px solid ${passed ? 'green' : 'red'}; outline-offset: 4px; border-radius: 2px"></div>`, { duration: 1500 });
					checks.push({ title, passed, start: checks.at(-1)?.end ?? 0, end: (Date.now() - startedAt) / 1000, expected, found: found?.slice(0, 200) ?? notShown });
				}
				return checks;
			}, steps, localize('testApp.notShown', "Not on the page")), token);
		} finally {
			recorder.stop();
			input.dispose(true);
		}

		const folder = joinPath(this.environmentService.workspaceStorageHome, 'vscode-chat-images');
		const file = await createFileForMedia(this.fileService, folder, new Uint8Array(await recording), mimeType.split(';')[0]);
		const failed = checks.filter(check => !check.passed).length;
		const presentation = {
			title: title.slice(0, WorkPresentationLimits.title),
			solution: failed || !checks.length ? localize('testApp.failed', "{0} of {1} checks failed", failed, checks.length) : localize('testApp.passed', "All checks passed"),
			media: [{ type: 'video', path: file!.toString(), checks }],
			actions: failed ? [{ label: localize('testApp.fix', "Fix and Retest"), prompt: localize('testApp.fixPrompt', "Fix the failed checks of \"{0}\", then test the app again.", title) }] : [],
		};
		return { content: [{ kind: 'text', value: JSON.stringify(presentation) }], toolResultMessage: localize('testApp.past', "Tested {0}", title) };
	}
}
