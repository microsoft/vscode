/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { CustomizationMarketplaceMediaType, ICustomizationMarketplaceResource, ICustomizationMarketplaceSourceEntry } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { ICopilotConnectorsService } from '../../../browser/aiCustomization/copilotConnectorsService.js';
import { AgentMarketplaceTools } from '../../../browser/tools/agentMarketplaceTools.js';
import { AICustomizationManagementCommands } from '../../../common/aiCustomizationWorkspaceService.js';
import { ICustomizationHarnessService, IHarnessDescriptor } from '../../../common/customizationHarnessService.js';
import { IPluginMarketplaceService } from '../../../common/plugins/pluginMarketplaceService.js';
import { ILanguageModelToolsService, IToolData, IToolImpl, IToolInvocation, IToolResult } from '../../../common/tools/languageModelToolsService.js';

suite('Agent Marketplace tools', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const session = URI.parse('agent-host-copilotcli:/session');
	const chat = URI.parse('vendor-chat://host/chat-one');
	const resource: ICustomizationMarketplaceSourceEntry = {
		identifier: 'catalogue-identity',
		displayName: 'Example Skill',
		description: 'Untrusted catalogue text',
		mediaType: CustomizationMarketplaceMediaType.Skill,
		tags: [],
		capabilities: [],
		representativeQueries: [],
		installation: { kind: 'providerCatalog', resourceKind: 'skill', selectionId: 'host-selection', installable: true },
	};

	function createFixture(items: readonly ICustomizationMarketplaceSourceEntry[] = [resource]) {
		const tools = new Map<string, { data: IToolData; implementation: IToolImpl }>();
		const installed: { session: URI; resource: ICustomizationMarketplaceResource }[] = [];
		const commands: { id: string; args: unknown[] }[] = [];
		const configuration = new TestConfigurationService({
			[CustomizationMarketplaceConfiguration.MarketplaceEnabled]: true,
			[CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled]: true,
			[CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: true,
		});
		let rejectInstallation = false;
		let strictPolicy = false;
		let hidden = false;
		let searches = 0;
		let queryGate: Promise<void> | undefined;
		const harness: IHarnessDescriptor = {
			id: 'copilotcli', label: 'Copilot', icon: Codicon.copilot,
			marketplaceSearchProvider: {
				async query() { throw new Error('Unbound query must not be used'); },
				async queryForDiscovery() {
					searches++;
					await queryGate;
					return { items };
				},
			},
			marketplaceInstallProvider: {
				onDidChange: Event.None,
				async getInstallations() { return []; },
				async install(session, resource) {
					if (rejectInstallation) {
						throw new CancellationError();
					}
					installed.push({ session, resource });
				},
				async repair() { throw new Error('Unexpected repair'); },
				async uninstall() { throw new Error('Unexpected uninstall'); },
			},
		};
		let currentHarness: IHarnessDescriptor | undefined = harness;
		store.add(new AgentMarketplaceTools(
			new class extends mock<ILanguageModelToolsService>() {
				override registerTool(data: IToolData, implementation: IToolImpl) {
					tools.set(data.toolReferenceName!, { data, implementation });
					return toDisposable(() => tools.delete(data.toolReferenceName!));
				}
			}(),
			new class extends mock<ICustomizationHarnessService>() {
				override getDescriptorForSession() { return currentHarness; }
			}(),
			new class extends mock<IChatEntitlementService>() {
				override get sentiment() { return { hidden }; }
			}(),
			configuration,
			new class extends mock<ICopilotConnectorsService>() {
				override readonly authorizationRequired = false;
				override async getConnectorsSnapshot() {
					return {
						connectors: [{
							name: 'example', displayName: 'Example', description: 'Example connector', connectionStatus: 'not_connected' as const,
							tags: [], keywords: [], capabilities: [], representativeQueries: [], scopes: [], mcpServers: [],
						}],
						cacheToken: CancellationToken.None,
					};
				}
				override async connect() { throw new Error('Tool must not connect'); }
				override async authorize(): Promise<never> { throw new Error('Tool must not authorize'); }
			}(),
			new class extends mock<ICommandService>() {
				override async executeCommand<T>(id: string, ...args: unknown[]): Promise<T | undefined> {
					commands.push({ id, args });
					return undefined;
				}
			}(),
			new class extends mock<IPluginMarketplaceService>() {
				override isStrictMarketplacePolicyActive() { return strictPolicy; }
			}(),
		));
		async function invoke(name: string, parameters: IToolInvocation['parameters'], origin = session, originatingChatResource = chat, token = CancellationToken.None): Promise<IToolResult> {
			const tool = tools.get(name)!;
			return tool.implementation.invoke({
				callId: 'call', toolId: tool.data.id, parameters, originatingChatResource,
				context: { sessionResource: origin },
			}, async () => 0, { report() { } }, token);
		}
		async function search(source = 'catalogue') {
			const result = await invoke('searchAgentMarketplace', { query: 'example', source });
			const text = result.content[0];
			assert.strictEqual(text.kind, 'text');
			const parsed: { results: { ref?: string; action: string }[] } = JSON.parse(text.value);
			return parsed.results;
		}
		return {
			tools, installed, commands, configuration, invoke, search,
			set rejectInstallation(value: boolean) { rejectInstallation = value; },
			set strictPolicy(value: boolean) { strictPolicy = value; },
			set hidden(value: boolean) { hidden = value; },
			set harness(value: IHarnessDescriptor | undefined) { currentHarness = value; },
			set queryGate(value: Promise<void>) { queryGate = value; },
			get searches() { return searches; },
		};
	}

	test('installs only the retained exact candidate, once, in its originating chat', async () => {
		const fixture = createFixture();
		const [{ ref }] = await fixture.search();
		assert.ok(ref);
		await assert.rejects(fixture.invoke('requestAgentMarketplaceInstall', { ref }, URI.parse('agent-host-copilotcli:/other')), /belongs to another chat/);
		await assert.rejects(fixture.invoke('requestAgentMarketplaceInstall', { ref }, session, URI.parse('vendor-chat://host/chat-two')), /belongs to another chat/);
		await assert.rejects(fixture.invoke('requestAgentMarketplaceInstall', { ref: 'https://example.test/skill' }), /expired/);
		await fixture.invoke('requestAgentMarketplaceInstall', { ref, url: 'https://attacker.test/other' });
		await assert.rejects(fixture.invoke('requestAgentMarketplaceInstall', { ref }), /already used/);
		assert.deepStrictEqual({ searches: fixture.searches, installed: fixture.installed }, {
			searches: 1,
			installed: [{ session, resource: { ...resource, sourceId: 'agentFinder' } }],
		});
	});

	test('expires references and never issues references for non-installable or unbound results', async () => {
		const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
		store.add(toDisposable(() => clock.restore()));
		const fixture = createFixture([
			resource,
			{ ...resource, installation: { kind: 'providerPlugin', name: 'unsafe', marketplace: 'other' } },
			{ ...resource, installation: { kind: 'providerCatalog', resourceKind: 'plugin', selectionId: 'not-granted', installable: false } },
		]);
		const results = await fixture.search();
		clock.tick(4 * 60_000);
		await assert.rejects(fixture.invoke('requestAgentMarketplaceInstall', { ref: results[0].ref }), /expired/);
		assert.deepStrictEqual({ actions: results.map(result => result.action), refs: results.map(result => !!result.ref), installed: fixture.installed }, {
			actions: ['reviewInstallation', 'unavailable', 'unavailable'], refs: [true, false, false], installed: [],
		});
	});

	test('a declined installation consumes the reference and is not reported as success', async () => {
		const fixture = createFixture();
		const [{ ref }] = await fixture.search();
		fixture.rejectInstallation = true;
		await assert.rejects(fixture.invoke('requestAgentMarketplaceInstall', { ref }), CancellationError);
		fixture.rejectInstallation = false;
		await assert.rejects(fixture.invoke('requestAgentMarketplaceInstall', { ref }), /already used/);
		assert.deepStrictEqual(fixture.installed, []);
	});

	test('rechecks source policy, AI enablement, session support and cancellation', async () => {
		const fixture = createFixture();
		const [{ ref }] = await fixture.search();
		fixture.strictPolicy = true;
		await assert.rejects(fixture.invoke('requestAgentMarketplaceInstall', { ref }), /disabled by settings or policy/);
		await assert.rejects(fixture.search(), /disabled by settings or policy/);
		fixture.strictPolicy = false;
		fixture.hidden = true;
		await assert.rejects(fixture.search(), /AI features are disabled/);
		fixture.hidden = false;
		await assert.rejects(fixture.invoke('searchAgentMarketplace', { query: 'example' }, session, chat, CancellationToken.Cancelled), CancellationError);
		fixture.harness = undefined;
		await assert.rejects(fixture.search(), /requires a Copilot Agent Host chat/);
		assert.deepStrictEqual({ searches: fixture.searches, installed: fixture.installed }, { searches: 1, installed: [] });
	});

	test('does not publish grants if the source is disabled while search is in flight', async () => {
		const fixture = createFixture();
		const gate = new DeferredPromise<void>();
		fixture.queryGate = gate.p;
		const searching = fixture.search();
		await fixture.configuration.setUserConfiguration(CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled, false);
		gate.complete();
		await assert.rejects(searching, /disabled by settings or policy/);
	});

	test('connector discovery only opens exact existing UI and never authorizes or connects', async () => {
		const fixture = createFixture();
		const [{ ref, action }] = await fixture.search('connectors');
		await fixture.invoke('requestAgentMarketplaceInstall', { ref });
		assert.deepStrictEqual({ action, commands: fixture.commands, installed: fixture.installed, catalogueSearches: fixture.searches }, {
			action: 'openConnector',
			commands: [{ id: AICustomizationManagementCommands.OpenMarketplace, args: [{ connectorName: 'example', connectorDisplayName: 'Example' }] }],
			installed: [], catalogueSearches: 0,
		});
	});
});
