/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { renderAsPlaintext, renderMarkdown } from '../../../../../../base/browser/markdownRenderer.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IAgentNetworkFilterService, AgentNetworkFilterService } from '../../../../../../platform/networkFilter/common/networkFilterService.js';
import { AgentNetworkDomainSettingId } from '../../../../../../platform/networkFilter/common/settings.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { renderChatMessageAsPlaintext } from '../../../../chat/browser/accessibility/chatResponseAccessibleView.js';
import { IBrowserViewWorkbenchService } from '../../../common/browserView.js';
import { BrowserEditorInput } from '../../../common/browserEditorInput.js';
import { errorResult, formatBrowserConfirmationUrl, getBrowserPagesContext, formatBrowserEditorList, invokeFunctionResultToToolResult } from '../../../electron-browser/tools/browserToolHelpers.js';
import { NavigateBrowserTool } from '../../../electron-browser/tools/navigateBrowserTool.js';
import { OpenBrowserTool } from '../../../electron-browser/tools/openBrowserTool.js';

suite('Browser tool confirmation links', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const [Tool, suffix] of [[OpenBrowserTool, '。代理将能够读取其内容。'], [NavigateBrowserTool, '，并允许代理访问其内容。']] as const) {
		test(`${Tool.name} keeps adjacent translated text outside the URL`, async () => {
			const services = store.add(new TestInstantiationService());
			services.stub(IAgentNetworkFilterService, { isUriAllowed: () => true });
			services.stub(IBrowserViewWorkbenchService, { getKnownBrowserViews: () => new Map(), resolveNetwork: () => undefined });
			const tool = services.createInstance(Tool);
			for (const url of ['https://example.com/', 'http://example.com/a(b)?q=one&next=](two)!', 'https://example.com/?q=\\*#\\!', 'https://example.com/$(zap)']) {
				const prepared = await tool.prepareToolInvocation({
					parameters: { pageId: 'page', type: 'url', url }, toolCallId: 'test', chatSessionResource: undefined,
				}, CancellationToken.None);
				const message = prepared?.confirmationMessages?.message;
				assert.ok(message);
				// Simulate a translation with no space after the URL placeholder.
				const localized = (typeof message === 'string' ? message : message.value).replace(/ (?:in the integrated browser|and allow the agent).*/, suffix);
				const markdown = typeof message === 'string' ? new MarkdownString().appendText(localized) : { ...message, value: localized };
				const element = store.add(renderMarkdown(markdown)).element;
				assert.deepStrictEqual(Array.from(element.querySelectorAll('a'), a => [a.textContent, a.dataset.href, a.nextSibling?.textContent]), [[url, url, suffix]]);
				const expected = element.textContent?.trim();
				assert.deepStrictEqual([renderAsPlaintext(markdown), renderChatMessageAsPlaintext(markdown)], [expected, expected]);
			}
		});
	}

	test('does not turn non-web URLs into links', () => {
		const url = new URL('file:///tmp/[example](https://example.com)');
		const markdown = new MarkdownString(formatBrowserConfirmationUrl(url));
		const element = store.add(renderMarkdown(markdown)).element;
		assert.deepStrictEqual([element.textContent?.trim(), element.querySelector('a'), renderAsPlaintext(markdown), renderChatMessageAsPlaintext(markdown)], [url.href, null, url.href, url.href]);
	});
});

suite('browserToolHelpers - failure reporting', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a failed invocation reports the failure and names it in the completed state', () => {
		const result = invokeFunctionResultToToolResult({ error: 'No browser page found', summary: 'Screenshot failed' });

		assert.strictEqual(result.toolResultError, 'No browser page found');
		assert.ok(result.toolResultMessage, 'a failed call must not reuse the present-tense invocation message');
	});

	test('an empty error message still reports a failure', () => {
		// `throw ''` and `new Error()` both produce one, and a falsy check would
		// report the call as successful.
		const result = invokeFunctionResultToToolResult({ error: '', summary: 'Screenshot failed' });

		assert.ok(result.toolResultError, 'an empty error message is still a failure');
		assert.ok(result.toolResultMessage);
	});

	test('a successful invocation reports neither', () => {
		const result = invokeFunctionResultToToolResult({ result: 'ok', summary: 'Captured screenshot' });

		assert.strictEqual(result.toolResultError, undefined);
		assert.strictEqual(result.toolResultMessage, undefined);
	});

	test('errorResult reports the failure and names it', () => {
		const result = errorResult('No page ID provided.');

		assert.strictEqual(result.toolResultError, 'No page ID provided.');
		assert.ok(result.toolResultMessage);
	});

	test('errorResult with an empty message still reports a failure', () => {
		// `throw ''` and `new Error()` both reach here as an empty string.
		const result = errorResult('');

		assert.ok(result.toolResultError, 'an empty error message is still a failure');
		assert.ok(result.content.some(part => part.kind === 'text' && part.value), 'the model needs a non-empty reason');
	});

	test('browser context explains active network filtering', () => {
		const editorService = upcastPartial<IEditorService>({
			activeEditor: undefined,
			visibleEditors: [],
		});
		const browserViewService = upcastPartial<IBrowserViewWorkbenchService>({
			getContextualBrowserViews: () => new Map(),
		});

		const enabled = getBrowserPagesContext(editorService, browserViewService, upcastPartial<IAgentNetworkFilterService>({
			isEnabled: () => true,
		}));
		const disabled = getBrowserPagesContext(editorService, browserViewService, upcastPartial<IAgentNetworkFilterService>({
			isEnabled: () => false,
		}));

		assert.deepStrictEqual({
			enabled,
			disabled,
		}, {
			enabled: 'No browser pages are currently shared with you.\n\nNetwork domain policy is active. Blocked requests may fail with `net::ERR_BLOCKED_BY_CLIENT`.',
			disabled: undefined,
		});
	});
});

suite('BrowserToolHelpers', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('masks reported parser-differential authorities blocked by network policy', () => {
		const configService = new TestConfigurationService();
		configService.setUserConfiguration(AgentNetworkDomainSettingId.NetworkFilter, true);
		configService.setUserConfiguration(AgentNetworkDomainSettingId.AllowedNetworkDomains, []);
		configService.setUserConfiguration(AgentNetworkDomainSettingId.DeniedNetworkDomains, []);
		const networkFilterService = disposables.add(new AgentNetworkFilterService(configService));
		const urls = [
			'http://a@b@127.0.0.1:3000/private',
			'http://a%40b@127.0.0.1:3000/private',
			'http://[::1]:3000/private',
			'http://[::ffff:127.0.0.1]:3000/private',
			'https://evil.com%2fx/',
			'https://evil.com%5c/',
		];
		const editors = urls.map((url, index) => upcastPartial<BrowserEditorInput>({
			id: `page-${index}`,
			title: 'Private page',
			url,
		}));
		const editorService = upcastPartial<IEditorService>({
			activeEditor: undefined,
			visibleEditors: [],
		});

		assert.strictEqual(
			formatBrowserEditorList(editorService, editors, { agentNetworkFilterService: networkFilterService }),
			urls.map((_, index) => `- [page-${index}] Blocked by network domain policy (not visible)`).join('\n')
		);
	});
});
