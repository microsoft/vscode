/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IPlaywrightService } from '../../../../../../platform/browserView/common/playwrightService.js';
import { IAgentNetworkFilterService } from '../../../../../../platform/networkFilter/common/networkFilterService.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { IChatContextService } from '../../../../chat/browser/contextContrib/chatContextService.js';
import { IChatService } from '../../../../chat/common/chatService/chatService.js';
import { ILanguageModelToolsConfirmationService } from '../../../../chat/common/tools/languageModelToolsConfirmationService.js';
import { ILanguageModelToolsService, IToolImpl, IToolInvocation, ToolSet } from '../../../../chat/common/tools/languageModelToolsService.js';
import { IBrowserViewWorkbenchService } from '../../../common/browserView.js';
import { BrowserChatAgentToolsContribution } from '../../../electron-browser/tools/browserTools.contribution.js';
import { OpenBrowserToolData } from '../../../electron-browser/tools/openBrowserTool.js';

suite('BrowserChatAgentToolsContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('releases a subagent\'s Playwright session and network hold with its parent chat', async () => {
		const disposables = store.add(new DisposableStore());
		const onDidDisposeSession = disposables.add(new Emitter<{ readonly sessionResources: readonly URI[]; readonly reason: 'cleared' | 'disposed' }>());
		const tools = new Map<string, IToolImpl>();
		const disposedSessions: string[] = [];
		const releasedNetworks: string[] = [];
		const network = { authority: 'remote' };
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(ILanguageModelToolsService, upcastPartial<ILanguageModelToolsService>({
			createToolSet: () => Object.assign(upcastPartial<ToolSet>({ addTool: () => Disposable.None }), { dispose: () => { } }),
			registerTool: (data, impl) => {
				tools.set(data.id, impl);
				return Disposable.None;
			},
		}));
		instantiationService.stub(IChatContextService, upcastPartial<IChatContextService>({ updateWorkspaceContextItems: () => { } }));
		instantiationService.stub(IChatService, upcastPartial<IChatService>({ onDidDisposeSession: onDidDisposeSession.event }));
		instantiationService.stub(IAgentNetworkFilterService, upcastPartial<IAgentNetworkFilterService>({ isEnabled: () => false, onDidChange: Event.None }));
		instantiationService.stub(ILanguageModelToolsConfirmationService, upcastPartial<ILanguageModelToolsConfirmationService>({ registerConfirmationContribution: () => Disposable.None }));
		instantiationService.stub(IPlaywrightService, upcastPartial<IPlaywrightService>({
			setSessionNetwork: async () => { },
			disposeSession: async sessionId => { disposedSessions.push(sessionId); },
		}));
		instantiationService.stub(IBrowserViewWorkbenchService, upcastPartial<IBrowserViewWorkbenchService>({
			isSharingAvailable: true,
			onDidChangeSharingAvailable: Event.None,
			onDidChangeBrowserViews: Event.None,
			getContextualBrowserViews: () => new Map(),
			resolveNetwork: () => network,
			getNetworkStatus: () => ({ label: 'remote', connected: true, proxySupported: true }),
			acquireNetwork: async () => ({ object: network, dispose: () => releasedNetworks.push(network.authority) }),
		}));
		disposables.add(instantiationService.createInstance(BrowserChatAgentToolsContribution));

		const parentChat = URI.parse('agent-host-copilot:/session');
		const subagentChat = parentChat.with({ fragment: 'subagent/task' });
		// The tool fails without a browser; only the session it ran under matters here.
		await tools.get(OpenBrowserToolData.id)!.invoke(upcastPartial<IToolInvocation>({
			originatingChatResource: subagentChat,
			parameters: {},
		}), async () => 0, { report: () => { } }, CancellationToken.None).catch(() => { });
		onDidDisposeSession.fire({ sessionResources: [parentChat], reason: 'disposed' });

		assert.deepStrictEqual({ disposedSessions, releasedNetworks }, {
			disposedSessions: [parentChat.toString(), subagentChat.toString()],
			releasedNetworks: ['remote'],
		});
	});
});
