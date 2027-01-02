/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IPlaywrightService } from '../../../../../../platform/browserView/common/playwrightService.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { AgentNetworkFilterService } from '../../../../../../platform/networkFilter/common/networkFilterService.js';
import { AgentNetworkDomainSettingId } from '../../../../../../platform/networkFilter/common/settings.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IRemoteExplorerService } from '../../../../../services/remote/common/remoteExplorerService.js';
import { IChatService } from '../../../../chat/common/chatService/chatService.js';
import { IChatModel, IChatRequestModel } from '../../../../chat/common/model/chatModel.js';
import { BrowserViewSharingState, IBrowserViewModel, IBrowserViewWorkbenchCreateOptions, IBrowserViewWorkbenchService } from '../../../common/browserView.js';
import { OpenBrowserTool } from '../../../electron-browser/tools/openBrowserTool.js';
import { BrowserEditorInput } from '../../../common/browserEditorInput.js';
import { BrowserViewStorageScope, IBrowserViewEditorOpenOptions, IBrowserViewNetwork } from '../../../../../../platform/browserView/common/browserView.js';
import { IToolInvocation, IToolResult, ToolProgress } from '../../../../chat/common/tools/languageModelToolsService.js';
import { URI } from '../../../../../../base/common/uri.js';
import { Tunnel, TunnelModel } from '../../../../../services/remote/common/tunnelModel.js';

function createRemoteExplorerService(localUri: string): IRemoteExplorerService {
	return upcastPartial<IRemoteExplorerService>({
		tunnelModel: upcastPartial<TunnelModel>({
			forwarded: new Map([
				['localhost:3000', upcastPartial<Tunnel>({ localUri: URI.parse(localUri) })],
			]),
			detected: new Map(),
		}),
	});
}
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';

suite('OpenBrowserTool', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('blocks reported parser-differential authorities before opening a browser page', async () => {
		const configService = new TestConfigurationService();
		configService.setUserConfiguration(AgentNetworkDomainSettingId.NetworkFilter, true);
		configService.setUserConfiguration(AgentNetworkDomainSettingId.AllowedNetworkDomains, []);
		configService.setUserConfiguration(AgentNetworkDomainSettingId.DeniedNetworkDomains, []);
		const networkFilterService = disposables.add(new AgentNetworkFilterService(configService));
		const tool = new OpenBrowserTool(
			upcastPartial<IPlaywrightService>({}),
			upcastPartial<IEditorService>({}),
			upcastPartial<IBrowserViewWorkbenchService>({}),
			upcastPartial<IRemoteExplorerService>({}),
			networkFilterService,
			upcastPartial<IChatService>({}),
			configService,
			upcastPartial<ILogService>({}),
			upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: false }),
			upcastPartial<IFileService>({}),
		);

		const urls = [
			'http://a@b@127.0.0.1:3000/private',
			'http://a%40b@127.0.0.1:3000/private',
			'http://[::1]:3000/private',
			'http://[::ffff:127.0.0.1]:3000/private',
			'https://[2001:db8::1]/private',
			'https://evil.com%2fx/',
			'https://evil.com%5c/',
		];
		const blocked = await Promise.all(urls.map(async url => {
			try {
				await tool.prepareToolInvocation({
					parameters: { url },
					toolCallId: 'test-tool-call',
					chatSessionResource: undefined,
				}, CancellationToken.None);
				return false;
			} catch {
				return true;
			}
		}));

		assert.deepStrictEqual(blocked, urls.map(() => true));
	});

	test('creates agent-owned pages through the workbench before summarizing', async () => {
		let createOptions: IBrowserViewWorkbenchCreateOptions | undefined;
		let editorOpenOptions: IBrowserViewEditorOpenOptions | undefined;
		let summaryArguments: readonly [string, string, string, number] | undefined;
		const input = upcastPartial<BrowserEditorInput>({ id: 'page-id' });
		const tool = new OpenBrowserTool(
			upcastPartial<IPlaywrightService>({
				waitForPageAndGetSummary: async (...args) => {
					summaryArguments = args;
					return 'Page summary';
				}
			}),
			upcastPartial<IEditorService>({}),
			upcastPartial<IBrowserViewWorkbenchService>({
				resolveNetwork: () => ({ authority: 'remote' }),
				getNetworkStatus: () => ({ label: 'remote', connected: true, proxySupported: true }),
				createBrowserView: async (options, openOptions) => {
					createOptions = options;
					editorOpenOptions = openOptions;
					return input;
				}
			}),
			upcastPartial<IRemoteExplorerService>({}),
			upcastPartial<AgentNetworkFilterService>({
				isUriAllowed: () => true,
			}),
			upcastPartial<IChatService>({}),
			new TestConfigurationService(),
			upcastPartial<ILogService>({}),
			upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true }),
			upcastPartial<IFileService>({}),
		);

		await tool.invoke(
			upcastPartial<IToolInvocation>({
				parameters: { url: 'https://example.com', forceNew: true },
				context: { sessionResource: URI.parse('chat:session') }
			}),
			async () => 0,
			upcastPartial<ToolProgress>({ report: () => { } }),
			CancellationToken.None
		);

		const expected = {
			createOptions: {
				owner: { type: 'agent' as const, sessionId: 'chat:session' },
				initialAudiences: [{ type: 'agent' as const }],
				session: {
					scope: BrowserViewStorageScope.Agent,
					affinity: 'chat:session',
					network: { authority: 'remote' }
				},
				initialUrl: 'https://example.com',
				openSource: 'cdpCreated'
			},
			editorOpenOptions: { preserveFocus: true },
			summaryArguments: ['chat:session', 'page-id', 'https://example.com', 5000]
		};
		const rendered = { createOptions, editorOpenOptions, summaryArguments };

		// A headless agent-host call has no rendering context, only its originating chat.
		await tool.invoke(
			upcastPartial<IToolInvocation>({
				parameters: { url: 'https://example.com', forceNew: true },
				context: undefined,
				originatingChatResource: URI.parse('chat:session'),
			}),
			async () => 0,
			upcastPartial<ToolProgress>({ report: () => { } }),
			CancellationToken.None
		);
		assert.deepStrictEqual({ rendered, headless: { createOptions, editorOpenOptions, summaryArguments } }, { rendered: expected, headless: expected });

		const restrictions = { sandboxEnabled: true, allowNetwork: true, allowedDomains: ['example.com'], deniedDomains: [] };
		await tool.invoke(
			upcastPartial<IToolInvocation>({
				parameters: { url: 'https://example.com', forceNew: false },
				context: { sessionResource: URI.parse('chat:session'), sandboxNetworkRestrictions: restrictions }
			}),
			async () => 0,
			upcastPartial<ToolProgress>({ report: () => { } }),
			CancellationToken.None
		);
		assert.deepStrictEqual({ createOptions, editorOpenOptions, summaryArguments }, {
			...expected,
			createOptions: {
				...expected.createOptions,
				initialAudiences: [{ type: 'agent', sessionId: 'chat:session' }],
				sandboxNetworkRestrictions: restrictions,
			},
		});
	});

	test('owns a page by its originating chat rather than the chat rendering the call', async () => {
		const subagent = URI.parse('agent-host-copilot:/session-1#subagent/task');
		let createOptions: IBrowserViewWorkbenchCreateOptions | undefined;
		let summarySessionId: string | undefined;
		const tool = new OpenBrowserTool(
			upcastPartial<IPlaywrightService>({
				waitForPageAndGetSummary: async sessionId => {
					summarySessionId = sessionId;
					return 'Page summary';
				}
			}),
			upcastPartial<IEditorService>({}),
			upcastPartial<IBrowserViewWorkbenchService>({
				resolveNetwork: () => undefined,
				createBrowserView: async options => {
					createOptions = options;
					return upcastPartial<BrowserEditorInput>({ id: 'page-id' });
				}
			}),
			upcastPartial<IRemoteExplorerService>({}),
			upcastPartial<AgentNetworkFilterService>({ isUriAllowed: () => true }),
			upcastPartial<IChatService>({}),
			new TestConfigurationService(),
			upcastPartial<ILogService>({}),
			upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true }),
			upcastPartial<IFileService>({}),
		);

		await tool.invoke(
			upcastPartial<IToolInvocation>({
				parameters: { url: 'https://example.com', forceNew: true },
				context: { sessionResource: URI.parse('agent-host-copilot:/session-1') },
				originatingChatResource: subagent,
			}),
			async () => 0,
			upcastPartial<ToolProgress>({ report: () => { } }),
			CancellationToken.None
		);

		assert.deepStrictEqual({ owner: createOptions?.owner, summarySessionId }, {
			owner: { type: 'agent', sessionId: subagent.toString() },
			summarySessionId: subagent.toString(),
		});
	});

	test('blocks an external forwarded destination before opening a browser page', async () => {
		const configService = new TestConfigurationService();
		configService.setUserConfiguration(AgentNetworkDomainSettingId.NetworkFilter, true);
		configService.setUserConfiguration(AgentNetworkDomainSettingId.AllowedNetworkDomains, ['localhost']);
		const networkFilterService = disposables.add(new AgentNetworkFilterService(configService));
		let createCount = 0;
		const browserViewService = upcastPartial<IBrowserViewWorkbenchService>({
			resolveNetwork: () => undefined,
			createBrowserView: async () => {
				createCount++;
				return upcastPartial<BrowserEditorInput>({ id: 'page-id' });
			},
		});
		const tool = new OpenBrowserTool(
			upcastPartial<IPlaywrightService>({
				waitForPageAndGetSummary: async () => 'Page summary',
			}),
			upcastPartial<IEditorService>({}),
			browserViewService,
			createRemoteExplorerService('https://blocked-tunnel.example'),
			networkFilterService,
			upcastPartial<IChatService>({}),
			configService,
			upcastPartial<ILogService>({}),
			upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true }),
			upcastPartial<IFileService>({}),
		);
		const parameters = { url: 'http://localhost:3000/private', forceNew: true };

		await tool.prepareToolInvocation({
			parameters,
			toolCallId: 'test-tool-call',
			chatSessionResource: undefined,
		}, CancellationToken.None);
		const result = await tool.invoke(
			upcastPartial<IToolInvocation>({
				parameters,
				context: { sessionResource: URI.parse('chat:session') },
			}),
			async () => 0,
			upcastPartial<ToolProgress>({ report: () => { } }),
			CancellationToken.None,
		);

		assert.deepStrictEqual({
			createCount,
			error: result.toolResultError,
		}, {
			createCount: 0,
			error: networkFilterService.formatError(URI.parse('https://blocked-tunnel.example/private')),
		});
	});

	test('blocks local address aliases and reserved localhost subdomains before creating or reading browser pages', async () => {
		const configService = new TestConfigurationService();
		configService.setUserConfiguration(AgentNetworkDomainSettingId.NetworkFilter, true);
		configService.setUserConfiguration(AgentNetworkDomainSettingId.AllowedNetworkDomains, []);
		configService.setUserConfiguration(AgentNetworkDomainSettingId.DeniedNetworkDomains, ['localhost', '127.0.0.1']);
		const networkFilterService = disposables.add(new AgentNetworkFilterService(configService));
		const openedUrls: (string | undefined)[] = [];
		const summarizedUrls: string[] = [];
		const tool = new OpenBrowserTool(
			upcastPartial<IPlaywrightService>({
				waitForPageAndGetSummary: async (_sessionId, _pageId, url) => {
					summarizedUrls.push(url);
					return 'Allowed page';
				},
			}),
			upcastPartial<IEditorService>({}),
			upcastPartial<IBrowserViewWorkbenchService>({
				resolveNetwork: () => undefined,
				createBrowserView: async options => {
					openedUrls.push(options.initialUrl);
					return upcastPartial<BrowserEditorInput>({ id: 'page-id' });
				},
			}),
			upcastPartial<IRemoteExplorerService>({
				tunnelModel: upcastPartial<TunnelModel>({
					forwarded: new Map(),
					detected: new Map(),
				}),
			}),
			networkFilterService,
			upcastPartial<IChatService>({}),
			configService,
			upcastPartial<ILogService>({}),
			upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true }),
			upcastPartial<IFileService>({}),
		);
		const blockedUrls = [
			'http://localhost:3000/',
			'http://0:3000/',
			'http://127.0.0.2:3000/',
			'http://127.1.2.3:3000/',
			'http://[::1]:3000/',
			'http://[::ffff:127.0.0.1]:3000/',
			'http://[::]:3000/',
			'http://attacker.localhost:3000/',
			'http://a.b.localhost:3000/',
			'http://127.0.0.1.localhost:3000/',
			'http://localhost.localhost:3000/',
			'http://EVIL.LOCALHOST:3000/',
			'http://evil.LOCALHOST.:3000/',
		];
		const allowedUrl = 'https://example.com/';
		const errors: IToolResult['toolResultError'][] = [];
		for (const url of [...blockedUrls, allowedUrl]) {
			const result = await tool.invoke(
				upcastPartial<IToolInvocation>({
					parameters: { url, forceNew: true },
					context: { sessionResource: URI.parse('agent-host-copilotcli:/test') },
				}),
				async () => 0,
				upcastPartial<ToolProgress>({ report: () => { } }),
				CancellationToken.None,
			);
			errors.push(result.toolResultError);
		}

		assert.deepStrictEqual({ errors, openedUrls, summarizedUrls }, {
			errors: [...blockedUrls.map(url => networkFilterService.formatError(URI.parse(url))), undefined],
			openedUrls: [allowedUrl],
			summarizedUrls: [allowedUrl],
		});
	});

	test('waits for the Playwright page after sharing an existing tab', async () => {
		let summaryArguments: readonly [string, string, string, number] | undefined;
		const sharedModel = upcastPartial<IBrowserViewModel>({ id: 'shared-id', url: 'http://localhost:3000/' });
		const editor = upcastPartial<BrowserEditorInput>({
			resolve: async () => upcastPartial<IBrowserViewModel>({ sharingState: BrowserViewSharingState.Available, setSharedWithAgent: async () => sharedModel }),
		});
		const tool = new OpenBrowserTool(
			upcastPartial<IPlaywrightService>({
				waitForPageAndGetSummary: async (...args) => {
					summaryArguments = args;
					return 'Page summary';
				}
			}),
			upcastPartial<IEditorService>({}),
			upcastPartial<IBrowserViewWorkbenchService>({}),
			upcastPartial<IRemoteExplorerService>({}),
			upcastPartial<AgentNetworkFilterService>({}),
			upcastPartial<IChatService>({}),
			new TestConfigurationService(),
			upcastPartial<ILogService>({}),
			upcastPartial<IWorkbenchEnvironmentService>({}),
			upcastPartial<IFileService>({}),
		);

		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers
		await tool['_shareExistingPage']('session-id', editor);

		assert.deepStrictEqual(summaryArguments, ['session-id', 'shared-id', 'http://localhost:3000/', 5000]);
	});

	test('reuses only existing pages on the network a new page would use', async () => {
		// The lookup only considers real browser editors, whose identity and state are getters.
		const page = (id: string, network: IBrowserViewNetwork | undefined): BrowserEditorInput => Object.create(BrowserEditorInput.prototype, {
			id: { value: id },
			url: { value: 'http://localhost:3000/' },
			title: { value: id },
			model: { value: upcastPartial<IBrowserViewModel>({ network, sharingState: BrowserViewSharingState.Shared }) },
		});
		const pages = [page('local-page', undefined), page('remote-page', { authority: 'remote' })];
		const reused: Record<string, string[]> = {};
		// A host that cannot proxy browsers puts new pages on the local network.
		for (const proxySupported of [true, false]) {
			const tool = new OpenBrowserTool(
				upcastPartial<IPlaywrightService>({}),
				upcastPartial<IEditorService>({ activeEditor: undefined, visibleEditors: [] }),
				upcastPartial<IBrowserViewWorkbenchService>({
					resolveNetwork: () => ({ authority: 'remote' }),
					getNetworkStatus: () => ({ label: 'remote', connected: true, proxySupported }),
					getContextualBrowserViews: () => new Map(pages.map(p => [p.id, p])),
				}),
				upcastPartial<IRemoteExplorerService>({}),
				upcastPartial<AgentNetworkFilterService>({ isUriAllowed: () => true }),
				upcastPartial<IChatService>({}),
				new TestConfigurationService(),
				upcastPartial<ILogService>({}),
				upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true }),
				upcastPartial<IFileService>({}),
			);

			const result = await tool.invoke(
				upcastPartial<IToolInvocation>({
					parameters: { url: 'http://localhost:3000/' },
					context: { sessionResource: URI.parse('chat:session') },
				}),
				async () => 0,
				upcastPartial<ToolProgress>({ report: () => { } }),
				CancellationToken.None,
			);

			const text = result.content.map(part => part.kind === 'text' ? part.value : '').join('');
			reused[proxySupported ? 'supported' : 'unsupported'] = [...pages.map(p => p.id).filter(id => text.includes(`[${id}]`)), ...text.includes('user\'s local network') ? ['local network notice'] : []];
		}

		// Reused local pages tell the model that `localhost` is the user's machine.
		assert.deepStrictEqual(reused, { supported: ['remote-page'], unsupported: ['local-page', 'local network notice'] });
	});

	test('does not prompt to share an existing page for a subagent invocation', async () => {
		const model = upcastPartial<IBrowserViewModel>({ sharingState: BrowserViewSharingState.Available, isDirectlyShareable: true });
		const page: BrowserEditorInput = Object.create(BrowserEditorInput.prototype, {
			id: { value: 'unshared-page' },
			url: { value: 'https://example.com/' },
			title: { value: 'unshared-page' },
			model: { value: model },
			resolve: { value: async () => model },
		});
		const sessionResource = URI.parse('chat:session');
		const request = upcastPartial<IChatRequestModel>({ id: 'request' });
		const result: { appended: number; created: number } = { appended: 0, created: 0 };
		const tool = new OpenBrowserTool(
			upcastPartial<IPlaywrightService>({ waitForPageAndGetSummary: async () => 'Page summary' }),
			upcastPartial<IEditorService>({}),
			upcastPartial<IBrowserViewWorkbenchService>({
				resolveNetwork: () => undefined,
				getNetworkStatus: () => ({ label: 'local', connected: true, proxySupported: true }),
				getContextualBrowserViews: () => new Map([[page.id, page]]),
				createBrowserView: async () => {
					result.created++;
					return upcastPartial<BrowserEditorInput>({ id: 'new-page' });
				},
			}),
			upcastPartial<IRemoteExplorerService>({}),
			upcastPartial<AgentNetworkFilterService>({ isUriAllowed: () => true }),
			upcastPartial<IChatService>({
				getSession: () => upcastPartial<IChatModel>({ getRequests: () => [request] }),
				appendProgress: () => { result.appended++; },
			}),
			new TestConfigurationService(),
			upcastPartial<ILogService>({}),
			upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true }),
			upcastPartial<IFileService>({}),
		);

		await tool.invoke(
			upcastPartial<IToolInvocation>({
				parameters: { url: 'https://example.com/' },
				context: { sessionResource },
				chatRequestId: 'request',
				subAgentInvocationId: 'subagent-call',
			}),
			async () => 0,
			upcastPartial<ToolProgress>({ report: () => { } }),
			CancellationToken.None,
		);

		assert.deepStrictEqual(result, { appended: 0, created: 1 });
	});

	test('rechecks policy before existing-page discovery', async () => {
		let allowed = true;
		let discoveryCount = 0;
		const networkFilterService = upcastPartial<AgentNetworkFilterService>({
			isUriAllowed: () => allowed,
			formatError: uri => `Blocked ${uri.authority}`,
		});
		const browserViewService = upcastPartial<IBrowserViewWorkbenchService>({
			resolveNetwork: () => ({ authority: 'remote' }),
			getNetworkStatus: () => ({ label: 'remote', connected: true, proxySupported: true }),
			getContextualBrowserViews: () => {
				discoveryCount++;
				return new Map();
			},
		});
		const tool = new OpenBrowserTool(
			upcastPartial<IPlaywrightService>({}),
			upcastPartial<IEditorService>({}),
			browserViewService,
			upcastPartial<IRemoteExplorerService>({}),
			networkFilterService,
			upcastPartial<IChatService>({}),
			new TestConfigurationService(),
			upcastPartial<ILogService>({}),
			upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true }),
			upcastPartial<IFileService>({}),
		);
		const parameters = { url: 'https://example.com/private' };

		await tool.prepareToolInvocation({
			parameters,
			toolCallId: 'test-tool-call',
			chatSessionResource: undefined,
		}, CancellationToken.None);
		allowed = false;
		const result = await tool.invoke(
			upcastPartial<IToolInvocation>({ parameters }),
			async () => 0,
			upcastPartial<ToolProgress>({ report: () => { } }),
			CancellationToken.None,
		);

		assert.deepStrictEqual({
			discoveryCount,
			error: result.toolResultError,
		}, {
			discoveryCount: 0,
			error: 'Blocked example.com',
		});
	});
});
