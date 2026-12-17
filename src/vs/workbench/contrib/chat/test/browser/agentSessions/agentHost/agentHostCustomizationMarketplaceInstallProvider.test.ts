/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { mock } from '../../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../../base/test/common/virtualScheduling/index.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { AuthenticateParams, IAgentCustomizationInstallation, IAgentCustomizationInstallationAnswers, IAgentCustomizationInstallationApplyRequest, IAgentCustomizationInstallationConfigurationRequest, IAgentCustomizationMarketplaceSearchRequest, IAgentPluginInstallation, IAgentPluginInstallRequest } from '../../../../../../../platform/agentHost/common/agent.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService } from '../../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IAgentHostService, type IAgentConnection } from '../../../../../../../platform/agentHost/common/agentService.js';
import { createAgentHostResourceUriMapper } from '../../../../../../../platform/agentHost/common/agentHostUri.js';
import { AhpErrorCodes, ProtocolError } from '../../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { CustomizationMarketplaceRecoveryGroup } from '../../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { CustomizationMarketplaceSources } from '../../../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { IDefaultAccountService } from '../../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IConfirmation, IDialogService } from '../../../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../../platform/log/common/log.js';
import { IMcpGalleryManifest, IMcpGalleryManifestService } from '../../../../../../../platform/mcp/common/mcpGalleryManifest.js';
import { IGalleryMcpServer, IMcpGalleryService, McpGalleryResolveStatus } from '../../../../../../../platform/mcp/common/mcpManagement.js';
import { type IMcpServerConfiguration, McpServerType } from '../../../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { ITelemetryService } from '../../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../../platform/telemetry/common/telemetryUtils.js';
import { AuthenticationSession, IAuthenticationService } from '../../../../../../services/authentication/common/authentication.js';
import { CHAT_SETUP_ACTION_ID } from '../../../../browser/actions/chatActions.js';
import { AgentHostCustomizationMarketplaceInstallProvider, type IAgentHostCustomizationMarketplaceTarget } from '../../../../browser/agentSessions/agentHost/agentHostCustomizationMarketplaceInstallProvider.js';
import { IAgentHostCustomizationService } from '../../../../browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { ICustomizationInstallationConfigurationService } from '../../../../browser/agentSessions/agentHost/customizationInstallationConfigurationService.js';
import { IRemoteAgentHostConnectionCustomizationService } from '../../../../browser/remoteAgentHost/remoteAgentHostConnectionCustomization.js';
import { getCopilotCliPluginSourceId } from '../../../../common/plugins/copilotCliPluginInstallation.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../../../../platform/workspace/common/workspaceTrust.js';

interface ITestProviderOptions {
	readonly target?: IAgentHostCustomizationMarketplaceTarget;
	/** Answers a configuration request the way the Customizations editor's install form would. */
	readonly configure?: ICustomizationInstallationConfigurationService['collect'];
	readonly trusted?: boolean;
	readonly requestTrust?: () => Promise<boolean | undefined>;
	/** Answers MCP registry lookups; by default the registry cannot be reached. */
	readonly resolveRegistryServers?: IMcpGalleryService['resolveMcpServersFromGallery'];
	/** Fires when the MCP registry is replaced by another. */
	readonly onDidChangeRegistry?: Event<IMcpGalleryManifest | null>;
	/** Creates the sign-in for credentials a host refused; by default the provider cannot sign in. */
	readonly instantiationService?: IInstantiationService;
}

/** Creates a provider with optional configuration and workspace trust fakes. */
function createTestProvider(
	providerId: string,
	resolveAuthentication: () => Promise<boolean>,
	agentHostService: IAgentHostService,
	connections: IAgentHostConnectionsService,
	customizations: IAgentHostCustomizationService,
	dialogs: IDialogService,
	logService: ILogService,
	options: ITestProviderOptions = {},
): AgentHostCustomizationMarketplaceInstallProvider {
	return new AgentHostCustomizationMarketplaceInstallProvider(
		providerId,
		resolveAuthentication,
		options.target,
		agentHostService,
		connections,
		customizations,
		dialogs,
		logService,
		new class extends mock<ICustomizationInstallationConfigurationService>() {
			override async collect(request: IAgentCustomizationInstallationConfigurationRequest, token: CancellationToken) { return options.configure?.(request, token); }
		}(),
		new class extends mock<IWorkspaceTrustManagementService>() {
			override isWorkspaceTrusted() { return options.trusted ?? true; }
		}(),
		new class extends mock<IWorkspaceTrustRequestService>() {
			override async requestWorkspaceTrust() { return options.requestTrust ? options.requestTrust() : true; }
		}(),
		new class extends mock<IMcpGalleryService>() {
			override async resolveMcpServersFromGallery(infos: { name: string; id?: string }[]) { return options.resolveRegistryServers?.(infos) ?? new Map(); }
		}(),
		new class extends mock<IMcpGalleryManifestService>() {
			override readonly onDidChangeMcpGalleryManifest = options.onDidChangeRegistry ?? Event.None;
		}(),
		options.instantiationService ?? new class extends mock<IInstantiationService>() { }(),
	);
}

/** Wraps a review in the owned shape the host returns. */
function ownedReview<T>(review: T) {
	return { kind: 'review' as const, review, hostGeneration: 'generation', ownershipToken: 'token' };
}

suite('AgentHostCustomizationMarketplaceInstallProvider', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('installs raw plugin sources through management using the owning backend session and chat', async () => {
		const frontendSession = URI.parse('agent-host-copilotcli:/frontend');
		const backendSession = URI.parse('vendor-session://host/opaque-session');
		const backendChat = URI.parse('vendor-chat://host/opaque-chat');
		const calls: { provider: string; request: IAgentPluginInstallRequest; session: URI | undefined; chat: URI | undefined }[] = [];
		let connectionAuthority = AMBIENT_AGENT_HOST_AUTHORITY;
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async installPlugin(provider: string, request: IAgentPluginInstallRequest, session?: URI, chat?: URI) {
					if (request.source === 'invalid') {
						throw new Error('SDK rejected source');
					}
					calls.push({ provider, request, session, chat });
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority, backendSession };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
				override getBackendChatResource() { return backendChat; }
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));
		let changes = 0;
		store.add(provider.onDidChange(() => changes++));
		const sources = ['owner/repo', 'https://github.com/owner/repo.git', '/plugins/example', '~/plugins/example', 'file:///plugins/example', 'plugin@marketplace'];
		for (const source of sources) {
			await provider.installFromSource(frontendSession, source);
		}
		await assert.rejects(provider.installFromSource(frontendSession, 'invalid'), /SDK rejected source/);
		connectionAuthority = 'remote';
		await assert.rejects(provider.installFromSource(frontendSession, 'owner/repo'), /selected local Agent Host session is unavailable/);

		assert.deepStrictEqual({ calls, changes }, {
			calls: sources.map(source => ({
				provider: 'copilotcli', request: { source }, session: backendSession, chat: backendChat,
			})),
			changes: sources.length,
		});
	});

	test('session-free marketplace additions notify source consumers without resolving a session or chat', async () => {
		const calls: unknown[] = [];
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async addPluginMarketplace(provider: string, session: URI | undefined, source: string, chat?: URI) {
					calls.push([provider, session, source, chat]);
					if (source === 'invalid') {
						throw new Error('SDK rejected source');
					}
					return { name: 'catalog', source, isDefault: false, managed: false, available: true };
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() { }(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));
		const changes: string[] = [];
		store.add(provider.onDidChangeMarketplaces(() => changes.push('marketplaces')));
		store.add(provider.onDidChange(() => changes.push('customizations')));

		await provider.add(undefined, 'owner/repo#feature/beta');
		await assert.rejects(provider.add(undefined, 'invalid'), /SDK rejected source/);
		assert.deepStrictEqual({ calls, changes }, {
			calls: [
				['copilotcli', undefined, 'owner/repo#feature/beta', undefined],
				['copilotcli', undefined, 'invalid', undefined],
			],
			changes: ['marketplaces', 'customizations'],
		});
	});

	for (const remote of [false, true]) {
		test(`offers to sign in again for the credentials a ${remote ? 'remote' : 'local'} host refused a marketplace for, then adds it again`, async () => {
			// A conforming host names its own resource; nothing here is specific to GitHub.
			const resource = { resource: 'https://api.example.test', authorization_servers: ['https://auth.example.test'], scopes_supported: ['read'] };
			const refusal = 'Not authorized for single sign-on.';
			const address = 'remote.example.test:8081';
			let sessionToken = 'old-token';
			let hostToken = sessionToken;
			const forwarded: string[] = [];
			const adds: string[] = [];
			const host = new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async authenticate(params: AuthenticateParams) {
					forwarded.push(params.token);
					hostToken = params.token;
					return { authenticated: true };
				}
				override async addPluginMarketplace(_provider: string, _session: URI | undefined, source: string) {
					adds.push(`${source}:${hostToken}`);
					if (source === 'no/resources') {
						throw new ProtocolError(AhpErrorCodes.AuthRequired, 'No usable resource.', { resources: [{ scopes_supported: ['read'] }] });
					}
					if (hostToken !== 'new-token') {
						throw new ProtocolError(AhpErrorCodes.AuthRequired, refusal, { resources: [resource] });
					}
					return { name: 'catalog', source, isDefault: false, managed: false, available: true };
				}
			}();
			const confirmations: IConfirmation[] = [];
			const answers = [false, true, true];
			// Closing the product sign-in reports no result; completing it replaces the account's session.
			const signIns = [undefined, { success: true, dialogSkipped: false }];
			const prompts: string[] = [];
			const customizationLookups: string[] = [];
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
				override async executeCommand<R>(commandId: string): Promise<R | undefined> {
					prompts.push(commandId);
					const result = signIns.shift();
					if (result) {
						sessionToken = 'new-token';
					}
					return result as R | undefined;
				}
			}());
			instantiationService.stub(IAuthenticationService, new class extends mock<IAuthenticationService>() {
				override async getOrActivateProviderIdForServer() { return 'provider-1'; }
				override async getSessions(): Promise<readonly AuthenticationSession[]> {
					return [{ id: 'session', scopes: ['read'], accessToken: sessionToken, account: { id: 'account', label: 'Account' } }];
				}
			}());
			instantiationService.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
				override readonly currentDefaultAccount = null;
			}());
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(ITelemetryService, NullTelemetryService);
			instantiationService.stub(IConfigurationService, new TestConfigurationService());
			instantiationService.stub(IRemoteAgentHostConnectionCustomizationService, new class extends mock<IRemoteAgentHostConnectionCustomizationService>() {
				override get(address: string) {
					customizationLookups.push(address);
					return undefined;
				}
			}());
			const provider = store.add(createTestProvider(
				'copilotcli',
				async () => true,
				remote ? new class extends mock<IAgentHostService>() { }() : host,
				new class extends mock<IAgentHostConnectionsService>() { }(),
				new class extends mock<IAgentHostCustomizationService>() {
					override readonly onDidChangeCustomizations = Event.None;
				}(),
				new class extends mock<IDialogService>() {
					override async confirm(confirmation: IConfirmation) {
						confirmations.push(confirmation);
						return { confirmed: answers.shift() === true };
					}
				}(),
				new NullLogService(),
				{ instantiationService, ...(remote ? { target: { connection: host, address, connectionAuthority: 'remote', onDidChange: Event.None } } : {}) },
			));
			let changes = 0;
			store.add(provider.onDidChangeMarketplaces(() => changes++));

			const outcomes: string[] = [];
			// A refusal that names nothing to sign in to, a declined offer, a closed sign-in, then a completed sign-in.
			for (const source of ['no/resources', 'owner/repo', 'owner/repo', 'owner/repo']) {
				outcomes.push(await provider.add(undefined, source).then(marketplace => marketplace.name, error => error.message));
			}

			assert.deepStrictEqual({ outcomes, offers: confirmations.map(confirmation => confirmation.detail), prompts, forwarded, adds, customizationLookups, changes }, {
				outcomes: ['No usable resource.', refusal, refusal, 'catalog'],
				offers: [refusal, refusal, refusal],
				prompts: [CHAT_SETUP_ACTION_ID, CHAT_SETUP_ACTION_ID],
				forwarded: ['new-token'],
				adds: ['no/resources:old-token', 'owner/repo:old-token', 'owner/repo:old-token', 'owner/repo:old-token', 'owner/repo:new-token'],
				customizationLookups: remote ? [address, address] : [],
				changes: 1,
			});
		});
	}

	test('routes saved feeds through the owning session and preserves SDK identities and authentication recovery', async () => {
		const requests: { session: string; request: IAgentCustomizationMarketplaceSearchRequest }[] = [];
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async searchCustomizationMarketplace(_provider: string, session: URI, request: IAgentCustomizationMarketplaceSearchRequest) {
					requests.push({ session: session.toString(), request });
					if (request.feedId === 'feed_auth') {
						return { kind: 'unavailable' as const, reason: 'authentication' as const };
					}
					return {
						kind: 'page' as const,
						items: [{
							selectionId: 'selection', identifier: 'feed-resource', kind: 'plugin' as const, displayName: 'Canvas Plugin',
							installable: true, iconUrl: 'https://raw.githubusercontent.com/example/icons/main/canvas.png',
							categories: ['build'], compatibilityTags: ['canvas', 'canvas-only'], installCount: 42,
						}],
					};
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: URI.parse('vendor-session://host/opaque-session') };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));
		const session = URI.parse('agent-host-copilotcli:/frontend');
		await assert.rejects(provider.getFeed(session, 'feed_auth', CancellationToken.None), /Sign in to Copilot/);
		const page = await provider.getFeed(session, 'feed_editorial', CancellationToken.None);
		const item = page.items[0];
		assert.deepStrictEqual({
			requests,
			item: { identifier: item.identifier, tags: item.tags, compatibilityTags: item.compatibilityTags, installCount: item.installCount, icon: URI.isUri(item.icon) ? item.icon.toString() : undefined, installation: item.installation },
			recovery: provider.getRecoveryAction()?.kind,
		}, {
			requests: ['feed_auth', 'feed_editorial'].map(feedId => ({
				session: 'vendor-session://host/opaque-session',
				request: { query: '', mediaType: undefined, limit: 30, cursor: undefined, feedId },
			})),
			item: {
				identifier: 'feed-resource', tags: ['build'], compatibilityTags: ['canvas', 'canvas-only'], installCount: 42, icon: 'https://raw.githubusercontent.com/example/icons/main/canvas.png',
				installation: { kind: 'providerCatalog', resourceKind: 'plugin', selectionId: 'selection', itemUrl: undefined, installable: true },
			},
			recovery: 'signIn',
		});
	});

	test('routes marketplace management and batches runtime customization changes', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const calls: { readonly operation: string; readonly args: readonly unknown[] }[] = [];
		const customizationChanges = store.add(new Emitter<void>());
		const frontendSession = URI.parse('agent-host-copilotcli:/frontend-session');
		const backendSession = URI.parse('agent-host-copilotcli:/backend-session');
		const backendChat = URI.parse('vendor-chat://opaque-host/peer-chat');
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async addMcpServerConfiguration(provider: string, name: string, config: IMcpServerConfiguration) {
					calls.push({ operation: 'addMcp', args: [provider, name, config] });
				}
				override async listPluginMarketplaces(provider: string, session: URI, chat?: URI) {
					calls.push({ operation: 'list', args: [provider, session.toString(), chat?.toString()] });
					return [{
						name: 'marketplace',
						source: 'GitHub: owner/repository',
						isDefault: false,
						managed: false,
						available: true,
					}];
				}
				override async addPluginMarketplace(provider: string, session: URI, source: string, chat?: URI) {
					calls.push({ operation: 'add', args: [provider, session.toString(), source, chat?.toString()] });
					return {
						name: 'marketplace',
						source,
						isDefault: false,
						managed: false,
						available: true,
					};
				}
				override async browsePluginMarketplace(provider: string, session: URI, name: string, chat?: URI) {
					calls.push({ operation: 'browse', args: [provider, session.toString(), name, chat?.toString()] });
					return [
						{ name: 'plugin', description: 'Plugin description' },
						{ name: 'plugin-next', description: 'Next plugin' },
					];
				}
				override async removePluginMarketplace(provider: string, session: URI, name: string, force?: boolean, chat?: URI) {
					calls.push({ operation: 'remove', args: [provider, session.toString(), name, force, chat?.toString()] });
					return { removed: force === true, dependentPlugins: force ? undefined : ['plugin'] };
				}
				override async refreshPluginMarketplaces(provider: string, session: URI, name?: string, chat?: URI) {
					calls.push({ operation: 'refresh', args: [provider, session.toString(), name, chat?.toString()] });
					return [{ name: name ?? 'marketplace', success: true }];
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = customizationChanges.event;
				override getBackendChatResource() { return backendChat; }
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));
		let changeCount = 0;
		let marketplaceChangeCount = 0;
		store.add(provider.onDidChange(() => changeCount++));
		store.add(provider.onDidChangeMarketplaces(() => marketplaceChangeCount++));

		const listed = await provider.list(frontendSession);
		const added = await provider.add(frontendSession, 'owner/repository');
		const page = await provider.queryMarketplace(frontendSession, listed[0], { pageSize: 1 }, CancellationToken.None);
		const nextPage = await provider.queryMarketplace(frontendSession, listed[0], { pageSize: 1, cursor: page.nextCursor }, CancellationToken.None);
		const refused = await provider.remove(frontendSession, 'marketplace');
		const removed = await provider.remove(frontendSession, 'marketplace', true);
		const refreshed = await provider.refresh(frontendSession, 'marketplace');
		await provider.addGlobal('demo', { type: McpServerType.REMOTE, url: 'https://example.com/mcp' });
		for (let i = 0; i < 28; i++) {
			customizationChanges.fire();
			await timeout(35);
		}
		const changeCountDuringBurst = changeCount;
		await timeout(100);

		assert.deepStrictEqual({
			listed,
			added,
			page,
			nextPage,
			refused,
			removed,
			refreshed,
			changeCountDuringBurst,
			changeCount,
			marketplaceChangeCount,
			calls,
		}, {
			listed: [{
				name: 'marketplace',
				source: 'GitHub: owner/repository',
				isDefault: false,
				managed: false,
				available: true,
			}],
			added: {
				name: 'marketplace',
				source: 'owner/repository',
				isDefault: false,
				managed: false,
				available: true,
			},
			page: {
				items: [{
					identifier: '["GitHub: owner/repository","marketplace","plugin"]',
					displayName: 'plugin',
					description: 'Plugin description',
					mediaType: 'application/vnd.github.copilot-plugin',
					tags: [],
					capabilities: [],
					representativeQueries: [],
					installation: {
						kind: 'providerPlugin',
						name: 'plugin',
						marketplace: 'marketplace',
						marketplaceSource: 'GitHub: owner/repository',
						providerManaged: true,
					},
				}],
				total: 2,
				nextCursor: '1',
			},
			nextPage: {
				items: [{
					identifier: '["GitHub: owner/repository","marketplace","plugin-next"]',
					displayName: 'plugin-next',
					description: 'Next plugin',
					mediaType: 'application/vnd.github.copilot-plugin',
					tags: [],
					capabilities: [],
					representativeQueries: [],
					installation: {
						kind: 'providerPlugin',
						name: 'plugin-next',
						marketplace: 'marketplace',
						marketplaceSource: 'GitHub: owner/repository',
						providerManaged: true,
					},
				}],
				total: 2,
				nextCursor: undefined,
			},
			refused: { removed: false, dependentPlugins: ['plugin'] },
			removed: { removed: true, dependentPlugins: undefined },
			refreshed: [{ name: 'marketplace', success: true }],
			changeCountDuringBurst: 3,
			changeCount: 4,
			marketplaceChangeCount: 3,
			calls: [
				{ operation: 'list', args: ['copilotcli', backendSession.toString(), backendChat.toString()] },
				{ operation: 'add', args: ['copilotcli', backendSession.toString(), 'owner/repository', backendChat.toString()] },
				{ operation: 'browse', args: ['copilotcli', backendSession.toString(), 'marketplace', backendChat.toString()] },
				{ operation: 'browse', args: ['copilotcli', backendSession.toString(), 'marketplace', backendChat.toString()] },
				{ operation: 'remove', args: ['copilotcli', backendSession.toString(), 'marketplace', undefined, backendChat.toString()] },
				{ operation: 'remove', args: ['copilotcli', backendSession.toString(), 'marketplace', true, backendChat.toString()] },
				{ operation: 'refresh', args: ['copilotcli', backendSession.toString(), 'marketplace', backendChat.toString()] },
				{ operation: 'addMcp', args: ['copilotcli', 'demo', { type: McpServerType.REMOTE, url: 'https://example.com/mcp' }] },
			],
		});
	}));

	test('routes plugin update checks, updates and marketplace auto-update through the Agent Host provider', async () => {
		const calls: unknown[] = [];
		const backendSession = URI.parse('agent-host-copilotcli:/backend-session');
		const backendChat = URI.parse('vendor-chat://opaque-host/peer-chat');
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async refreshPluginMarketplaces(provider: string, session: URI, name?: string, chat?: URI) {
					calls.push(['refresh', provider, session.toString(), name, chat?.toString()]);
					return name ? [{ name, success: false, error: 'Marketplace offline' }] : [];
				}
				override async checkPluginUpdates(provider: string, session: URI, chat?: URI) {
					calls.push(['check', provider, session.toString(), chat?.toString()]);
					return [{ name: 'plugin', marketplace: 'marketplace', updateAvailable: true, installedVersion: '1.0.0', latestVersion: '2.0.0' }];
				}
				override async updatePlugins(provider: string, plugins?: readonly string[], session?: URI, chat?: URI) {
					calls.push(['update', provider, plugins, session?.toString(), chat?.toString()]);
					return [{ name: 'plugin', marketplace: 'marketplace', success: true, previousVersion: '1.0.0', newVersion: '2.0.0' }];
				}
				override async setPluginMarketplaceAutoUpdate(provider: string, name: string, enabled: boolean) {
					calls.push(['autoUpdate', provider, name, enabled]);
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
				override getBackendChatResource() { return backendChat; }
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));
		const changes: string[] = [];
		store.add(provider.onDidChangeUpdates(() => changes.push('updates')));
		store.add(provider.onDidChangeMarketplaces(() => changes.push('marketplaces')));
		const frontendSession = URI.parse('agent-host-copilotcli:/frontend-session');

		const checks = await provider.refreshAndCheckForUpdates(frontendSession);
		const scopedChecks = await provider.refreshAndCheckForUpdates(frontendSession, 'marketplace');
		const results = await provider.update(['plugin@marketplace'], frontendSession);
		await provider.update();
		await provider.setAutoUpdate('marketplace', true);

		assert.deepStrictEqual({ checks, scopedChecks, results, calls, notified: [changes.includes('updates'), changes.includes('marketplaces')] }, {
			checks: [{ name: 'plugin', marketplace: 'marketplace', updateAvailable: true, installedVersion: '1.0.0', latestVersion: '2.0.0' }],
			scopedChecks: [{ name: 'plugin', marketplace: 'marketplace', updateAvailable: false, installedVersion: '1.0.0', latestVersion: '2.0.0', error: 'Marketplace offline' }],
			results: [{ name: 'plugin', marketplace: 'marketplace', success: true, previousVersion: '1.0.0', newVersion: '2.0.0' }],
			calls: [
				['refresh', 'copilotcli', backendSession.toString(), undefined, backendChat.toString()],
				['check', 'copilotcli', backendSession.toString(), backendChat.toString()],
				['refresh', 'copilotcli', backendSession.toString(), 'marketplace', backendChat.toString()],
				['check', 'copilotcli', backendSession.toString(), backendChat.toString()],
				['update', 'copilotcli', ['plugin@marketplace'], backendSession.toString(), backendChat.toString()],
				['update', 'copilotcli', undefined, undefined, undefined],
				['autoUpdate', 'copilotcli', 'marketplace', true],
			],
			notified: [true, true],
		});
	});

	test('uses the host-advertised backend session for SDK inventory', async () => {
		const frontendSession = URI.parse('agent-host-copilotcli:/frontend-session');
		const backendSession = URI.parse('vendor-session://opaque-host/backend-session?version=2');
		const calls: { provider: string; session: string }[] = [];
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async listCustomizationInstallations(provider: string, session: URI) {
					calls.push({ provider, session: session.toString() });
					return [{
						installationId: 'figma-installation',
						kind: 'mcp' as const,
						mediaType: 'application/mcp-server+json',
						catalogue: {
							resourceId: 'urn:air:api.mcp.github.com:com.figma.mcp:mcp',
							displayName: 'Figma MCP Server',
							description: 'Use Figma design context.',
							source: 'agentfinder.github.com',
						},
						serverName: 'com.figma.mcp/mcp',
						state: 'installed' as const,
					}];
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity(session: URI) {
					assert.strictEqual(session, frontendSession);
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
				override getMcpServers() {
					return [];
				}
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));

		const installations = await provider.getInstallations(frontendSession, CancellationToken.None);

		assert.deepStrictEqual({ calls, installations }, {
			calls: [{ provider: 'copilotcli', session: backendSession.toString() }],
			installations: [{
				installationId: 'figma-installation',
				resource: {
					sourceId: CustomizationMarketplaceSources.AgentFinderPublicFeed.id,
					identifier: 'urn:air:api.mcp.github.com:com.figma.mcp:mcp',
					displayName: 'Figma MCP Server',
					description: 'Use Figma design context.',
					mediaType: 'application/mcp-server+json',
					tags: [],
					capabilities: [],
					representativeQueries: [],
					version: undefined,
					externalUrl: undefined,
					url: undefined,
					publisher: undefined,
					publisherUrl: undefined,
					icon: URI.parse('https://avatars.githubusercontent.com/u/5155369?v=4'),
				},
				state: {
					kind: 'installed',
					target: { kind: 'mcp', id: undefined, name: 'com.figma.mcp/mcp' },
				},
			}],
		});
	});

	test('matches marketplace plugin separators consistently', async () => {
		const frontendSession = URI.parse('agent-host-copilotcli:/frontend-session');
		const backendSession = URI.parse('agent-host-copilotcli:/backend-session');
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async browsePluginMarketplace() {
					return [
						{ name: 'handy-commands', description: 'Useful commands' },
						{ name: 'other-plugin', description: 'Something else' },
					];
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));
		const marketplace = {
			name: 'marketplace',
			source: 'GitHub: owner/repository',
			isDefault: false,
			managed: false,
			available: true,
		};
		const queries = ['handy-commands', 'handy commands', 'handy_commands', 'handy.commands', 'handy/commands'];
		const results = await Promise.all(queries.map(async query => {
			const page = await provider.queryMarketplace(frontendSession, marketplace, { query }, CancellationToken.None);
			return page.items.map(item => item.displayName);
		}));

		assert.deepStrictEqual(results, queries.map(() => ['handy-commands']));
	});

	test('reports what the organization\'s managed settings say about marketplace plugins, and ignores assignments it does not know', async () => {
		const backendSession = URI.parse('agent-host-copilotcli:/backend-session');
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async browsePluginMarketplace() {
					return [
						{ name: 'plain' },
						{ name: 'recommended', assignment: { state: 'defaultEnabled', reason: 'Used by the team' } },
						{ name: 'required', managedDesiredEnabled: true },
						{ name: 'blocked', managedDesiredEnabled: false },
						{ name: 'future', assignment: { state: 'futureState' } },
					];
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));
		const marketplace = { name: 'marketplace', source: 'GitHub: owner/repository', isDefault: false, managed: false, available: true };

		const page = await provider.queryMarketplace(URI.parse('agent-host-copilotcli:/frontend-session'), marketplace, {}, CancellationToken.None);

		assert.deepStrictEqual(page.items.map(({ displayName, recommendation, organizationRequiredEnabled }) => ({ displayName, recommendation, organizationRequiredEnabled })), [
			{ displayName: 'plain', recommendation: undefined, organizationRequiredEnabled: undefined },
			{ displayName: 'recommended', recommendation: { source: 'organization', reason: 'Used by the team' }, organizationRequiredEnabled: undefined },
			{ displayName: 'required', recommendation: undefined, organizationRequiredEnabled: true },
			{ displayName: 'blocked', recommendation: undefined, organizationRequiredEnabled: false },
			{ displayName: 'future', recommendation: undefined, organizationRequiredEnabled: undefined },
		]);
	});

	test('projects SDK catalog searches and featured plugin browse results', async () => {
		const frontendSession = URI.parse('agent-host-copilotcli:/frontend-session');
		const backendSession = URI.parse('ahp-session:/backend-session');
		const calls: { readonly provider: string; readonly session: string; readonly query: string }[] = [];
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async searchCustomizationMarketplace(provider: string, session: URI, request: { readonly query: string }) {
					calls.push({ provider, session: session.toString(), query: request.query });
					return {
						kind: 'page' as const,
						items: request.query ? [
							{
								selectionId: 'selection',
								kind: 'skill' as const,
								identifier: 'https://example.test/demo-skill',
								displayName: 'Demo Skill',
								description: 'Demo',
								publisher: 'octo-org',
								installable: true,
							},
							{
								selectionId: 'playwright',
								kind: 'mcp' as const,
								displayName: 'Playwright',
								description: 'Browser automation',
								itemUrl: 'https://api.mcp.github.com/oss/v0.1/servers/microsoft%2Fplaywright-mcp/versions/latest',
								connectorIds: ['githubcopilotplaywright'],
								installable: true,
							},
						] : [{
							selectionId: 'featured-plugin:awesome-copilot:azure',
							kind: 'plugin' as const,
							displayName: 'Azure',
							description: 'Azure tools',
							publisher: 'microsoft',
							pluginName: 'azure',
							marketplace: 'awesome-copilot',
							marketplaceSource: 'GitHub: github/awesome-copilot',
							installable: true,
						}],
						nextCursor: request.query ? 'next' : undefined,
					};
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));

		const page = await provider.query(frontendSession, { query: 'demo', pageSize: 12 }, CancellationToken.None);
		const browse = await provider.query(frontendSession, {}, CancellationToken.None);

		assert.deepStrictEqual({
			calls,
			browse,
			page: page && {
				...page,
				items: page.items.map(item => ({
					...item,
					publisherUrl: item.publisherUrl?.toString(),
					icon: URI.isUri(item.icon) ? item.icon.toString(true) : item.icon,
				})),
			},
		}, {
			calls: [
				{ provider: 'copilotcli', session: backendSession.toString(), query: 'demo' },
				{ provider: 'copilotcli', session: backendSession.toString(), query: '' },
			],
			browse: {
				items: [{
					identifier: '["GitHub: github/awesome-copilot","awesome-copilot","azure"]',
					displayName: 'Azure',
					description: 'Azure tools',
					mediaType: 'application/vnd.github.copilot-plugin',
					tags: [],
					capabilities: [],
					representativeQueries: [],
					connectorIds: undefined,
					version: undefined,
					repository: undefined,
					publisher: 'microsoft',
					publisherUrl: URI.parse('https://github.com/microsoft'),
					icon: URI.parse('https://github.com/microsoft.png'),
					installation: { kind: 'providerPlugin', name: 'azure', marketplace: 'awesome-copilot', marketplaceSource: 'GitHub: github/awesome-copilot' },
				}],
				nextCursor: undefined,
			},
			page: {
				items: [{
					identifier: 'https://example.test/demo-skill',
					displayName: 'Demo Skill',
					description: 'Demo',
					mediaType: 'application/ai-skill',
					tags: [],
					capabilities: [],
					representativeQueries: [],
					connectorIds: undefined,
					version: undefined,
					repository: undefined,
					publisher: 'octo-org',
					publisherUrl: 'https://github.com/octo-org',
					icon: 'https://github.com/octo-org.png',
					installation: { kind: 'providerCatalog', resourceKind: 'skill', selectionId: 'selection', itemUrl: undefined, installable: true },
				}, {
					identifier: 'https://api.mcp.github.com/oss/v0.1/servers/microsoft%2Fplaywright-mcp/versions/latest',
					displayName: 'Playwright',
					description: 'Browser automation',
					mediaType: 'application/mcp-server+json',
					tags: [],
					capabilities: [],
					representativeQueries: [],
					connectorIds: ['githubcopilotplaywright'],
					version: undefined,
					repository: undefined,
					publisher: undefined,
					publisherUrl: undefined,
					icon: 'https://avatars.githubusercontent.com/u/6154722?v=4',
					installation: {
						kind: 'providerCatalog',
						resourceKind: 'mcp',
						selectionId: 'playwright',
						itemUrl: 'https://api.mcp.github.com/oss/v0.1/servers/microsoft%2Fplaywright-mcp/versions/latest',
						installable: true,
					},
				}],
				nextCursor: 'next',
			},
		});
	});

	test('offers explicit sign-in before retrying SDK catalog search', async () => {
		let authenticationRequests = 0;
		let searchRequests = 0;
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => {
				authenticationRequests++;
				return true;
			},
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async searchCustomizationMarketplace() {
					searchRequests++;
					return searchRequests === 1
						? { kind: 'unavailable' as const, reason: 'authentication' as const }
						: {
							kind: 'page' as const,
							items: [{
								selectionId: 'figma',
								kind: 'mcp' as const,
								displayName: 'Figma MCP Server',
								installable: true,
							}],
						};
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return {
						connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY,
						backendSession: URI.parse('ahp-session:/backend-session'),
					};
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));

		await assert.rejects(
			provider.query(URI.parse('agent-host-copilotcli:/frontend-session'), { query: 'figma' }, CancellationToken.None),
			/Sign in to Copilot/,
		);
		const recovery = provider.getRecoveryAction();
		const beforeSignIn = { authenticationRequests, searchRequests, recovery: recovery && { label: recovery.label, kind: recovery.kind, groupId: recovery.groupId } };
		await recovery?.run(CancellationToken.None);
		const page = await provider.query(URI.parse('agent-host-copilotcli:/frontend-session'), { query: 'figma' }, CancellationToken.None);

		assert.deepStrictEqual({
			beforeSignIn,
			authenticationRequests,
			searchRequests,
			items: page?.items.map(item => item.displayName),
		}, {
			beforeSignIn: {
				authenticationRequests: 0,
				searchRequests: 1,
				recovery: { label: 'Sign In', kind: 'signIn', groupId: CustomizationMarketplaceRecoveryGroup.GitHubDefaultAccount },
			},
			authenticationRequests: 1,
			searchRequests: 2,
			items: ['Figma MCP Server'],
		});
	});

	test('surfaces an unavailable SDK catalog as a source error', async () => {
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => { throw new Error('Unexpected authentication'); },
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async searchCustomizationMarketplace() {
					return { kind: 'unavailable' as const, reason: 'unsupported' as const };
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return {
						connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY,
						backendSession: URI.parse('ahp-session:/backend-session'),
					};
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));

		await assert.rejects(
			provider.query(URI.parse('agent-host-copilotcli:/frontend-session'), { query: 'figma' }, CancellationToken.None),
			/does not support GitHub Feed search/,
		);
	});

	test('installs the retained SDK catalog selection without searching again', async () => {
		const session = URI.parse('agent-host-copilotcli:/frontend-session');
		const requests: unknown[] = [];
		const applied: string[] = [];
		let authenticationRequests = 0;
		let installed = false;
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => {
				authenticationRequests++;
				return true;
			},
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async listCustomizationInstallations(): Promise<readonly IAgentCustomizationInstallation[]> {
					return installed ? [{
						installationId: 'installation',
						kind: 'skill',
						mediaType: 'application/ai-skill',
						catalogue: {
							resourceId: 'urn:air:github.test:skill:demo',
							displayName: 'Demo Skill',
							publisher: 'octo-org',
							source: 'agentfinder.github.com',
						},
						name: 'demo',
						state: 'installed',
					}] : [];
				}
				override async prepareCustomizationInstallation(_provider: string, _session: URI, request: unknown) {
					requests.push(request);
					return ownedReview({
						operationId: 'operation',
						action: 'install' as const,
						kind: 'skill' as const,
						displayName: 'Demo Skill',
						source: 'owner/repo@revision/skills/demo',
						target: 'skills/demo',
						fileCount: 1,
						totalBytes: 10,
					});
				}
				override async applyCustomizationInstallation(_provider: string, { operationId }: { readonly operationId: string }) {
					applied.push(operationId);
					installed = true;
					return { kind: 'receipt' as const, installationId: 'installation' };
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: URI.parse('ahp-session:/backend-session') };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			new class extends mock<IDialogService>() {
				override async confirm() { return { confirmed: true }; }
			}(),
			new NullLogService(),
		));

		const resource = {
			sourceId: 'agentFinder',
			identifier: 'selection',
			displayName: 'Demo Skill',
			description: 'Demo',
			mediaType: 'application/ai-skill',
			tags: [],
			capabilities: [],
			representativeQueries: [],
			installation: { kind: 'providerCatalog', resourceKind: 'skill', selectionId: 'selection' },
		} as const;
		await provider.getInstallations(session, CancellationToken.None);
		await provider.install(session, resource, CancellationToken.None);
		const inventory = await provider.getInstallations(session, CancellationToken.None);

		assert.deepStrictEqual({
			authenticationRequests,
			requests,
			applied,
			inventory: inventory.map(item => ({
				installationId: item.installationId,
				identifier: item.resource.identifier,
				installation: item.resource.installation,
			})),
		}, {
			authenticationRequests: 1,
			requests: [{
				mediaType: 'application/ai-skill',
				identifier: 'selection',
				displayName: 'Demo Skill',
				description: 'Demo',
				version: undefined,
				itemUrl: undefined,
				selectionId: 'selection',
				installation: { kind: 'skill' },
			}],
			applied: ['operation'],
			inventory: [{
				installationId: 'installation',
				identifier: 'selection',
				installation: { kind: 'providerCatalog', resourceKind: 'skill', selectionId: 'selection' },
			}],
		});
	});

	test('routes a retained catalog plugin through verified SDK review and apply', async () => {
		const session = URI.parse('agent-host-copilotcli:/frontend-session');
		const requests: unknown[] = [];
		const applied: string[] = [];
		const confirmations: { message: string; detail?: string; primaryButton?: string }[] = [];
		const activations: boolean[] = [];
		const directSourceId = '5d5cce3c6590ade92bceb09d245a45035e2141d4c2e0882eac887c596b35fb5f';
		const pluginUri = URI.file('/plugins/demo');
		let plugins: readonly IAgentPluginInstallation[] = [];
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async prepareCustomizationInstallation(_provider: string, _session: URI, request: unknown) {
					requests.push(request);
					return ownedReview({
						operationId: 'plugin-operation',
						action: 'install' as const,
						kind: 'plugin' as const,
						displayName: 'Demo Plugin',
						description: 'A demo plugin',
						version: '1.2.3',
						source: 'github/demo-plugin@0123456789abcdef',
						target: '~/.copilot/installed-plugins/_direct/github--demo-plugin',
						fileCount: 2,
						totalBytes: 256,
						installsDisabled: true,
						mcpServerCount: 1,
					});
				}
				override async applyCustomizationInstallation(_provider: string, { operationId }: { readonly operationId: string }) {
					applied.push(operationId);
					plugins = [{ name: 'demo-plugin', marketplace: '', directSourceId, resource: pluginUri }];
					return {
						kind: 'plugin' as const,
						name: 'demo-plugin',
						repository: 'github/demo-plugin',
						ref: '0123456789abcdef',
						path: 'plugins/demo',
					};
				}
				override async listPluginInstallations() { return plugins; }
				override async setPluginEnabled(_provider: string, _plugin: string, enabled: boolean | null) {
					assert.strictEqual(_plugin, directSourceId);
					activations.push(enabled === true);
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: URI.parse('ahp-session:/backend-session') };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			new class extends mock<IDialogService>() {
				override async confirm(confirmation: Parameters<IDialogService['confirm']>[0]) {
					confirmations.push({ message: confirmation.message, detail: typeof confirmation.detail === 'string' ? confirmation.detail : confirmation.detail?.value, primaryButton: confirmation.primaryButton });
					return { confirmed: true };
				}
			}(),
			new NullLogService(),
		));

		const resource = {
			sourceId: 'agentFinder',
			identifier: 'demo-plugin',
			displayName: 'Demo Plugin',
			description: 'A demo plugin',
			version: '1.2.3',
			mediaType: 'application/vnd.github.copilot-plugin',
			tags: [],
			capabilities: [],
			representativeQueries: [],
			installation: { kind: 'providerCatalog', resourceKind: 'plugin', selectionId: 'plugin-selection', catalogIdentity: 'github/demo-plugin' },
		} as const;
		await provider.getInstallations(session, CancellationToken.None);
		await provider.install(session, resource, CancellationToken.None);
		plugins = [{
			name: 'unrelated-plugin',
			marketplace: '',
			directSourceId: 'unrelated-plugin-source',
			verifiedSource: { repository: 'github/unrelated-plugin', revision: 'fedcba9876543210' },
		}, {
			name: 'demo-plugin',
			marketplace: '',
			directSourceId,
			resource: pluginUri,
			verifiedSource: { repository: 'github/demo-plugin', revision: '0123456789abcdef' },
		}];
		const uniquePlugins = plugins;
		plugins = [...plugins, { ...plugins[1], directSourceId: 'different-root-source' }];
		const ambiguousInventory = await provider.getInstallations(session, CancellationToken.None);
		assert.deepStrictEqual(ambiguousInventory.map(item => item.resource.identifier), ['unrelated-plugin-source', 'demo-plugin', 'different-root-source']);
		plugins = uniquePlugins;
		const inventory = await provider.getInstallations(session, CancellationToken.None);

		assert.deepStrictEqual({
			requests,
			applied,
			activations,
			confirmations,
			inventory: inventory.map(item => ({
				installationId: item.installationId,
				identifier: item.resource.identifier,
				installation: item.resource.installation,
				target: item.state.target,
			})),
		}, {
			requests: [{
				mediaType: 'application/vnd.github.copilot-plugin',
				identifier: 'demo-plugin',
				displayName: 'Demo Plugin',
				description: 'A demo plugin',
				version: '1.2.3',
				itemUrl: undefined,
				selectionId: 'plugin-selection',
				catalogIdentity: 'github/demo-plugin',
				installation: { kind: 'plugin' },
			}],
			applied: ['plugin-operation'],
			activations: [true],
			confirmations: [{
				message: 'Install and enable \'Demo Plugin\'?',
				primaryButton: 'Install and Enable',
				detail: 'Plugins can supply agents, skills, hooks, and MCP servers. Only install resources from sources you trust.\n\nSource: github/demo-plugin@0123456789abcdef\nDestination: ~/.copilot/installed-plugins/_direct/github--demo-plugin\nFiles: 2\nSize: 256 bytes\n\nThe plugin will be enabled for your profile after installation, and running chats will reload its contributions.\nDeclared MCP servers: 1',
			}],
			inventory: [{
				installationId: '["plugin","direct","unrelated-plugin-source"]',
				identifier: 'unrelated-plugin-source',
				installation: undefined,
				target: { kind: 'plugin', name: 'unrelated-plugin' },
			}, {
				installationId: JSON.stringify(['plugin', 'direct', directSourceId]),
				identifier: 'demo-plugin',
				installation: { kind: 'providerCatalog', resourceKind: 'plugin', selectionId: 'plugin-selection', catalogIdentity: 'github/demo-plugin' },
				target: { kind: 'plugin', name: 'demo-plugin', uri: pluginUri },
			}],
		});
	});

	for (const scenario of ['enabled', 'cancelled', 'cancelled during apply', 'install refused', 'enable refused', 'managed', 'ambiguous', 'missing inventory'] as const) {
		test(`catalog activation: ${scenario}`, async () => {
			const cancellation = store.add(new CancellationTokenSource());
			const calls: string[] = [];
			const directSourceId = await getCopilotCliPluginSourceId({ kind: 'github', repository: 'owner/repo', sha: 'revision', path: 'plugins/canvas' });
			const provider = store.add(createTestProvider(
				'copilotcli', async () => true,
				new class extends mock<IAgentHostService>() {
					override readonly onAgentHostStart = Event.None;
					override readonly onAgentHostExit = Event.None;
					override async prepareCustomizationInstallation() {
						return ownedReview({
							operationId: 'operation', action: 'install' as const, kind: 'plugin' as const, displayName: 'canvas',
							source: 'owner/repo@revision', target: 'target', fileCount: 1, totalBytes: 1, installsDisabled: true, mcpServerCount: 0,
						});
					}
					override async applyCustomizationInstallation() {
						calls.push('install');
						if (scenario === 'install refused') {
							throw new Error('install refused');
						}
						if (scenario === 'cancelled during apply') {
							cancellation.cancel();
						}
						return { kind: 'plugin' as const, name: 'canvas', repository: 'owner/repo', ref: 'revision', path: 'plugins/canvas' };
					}
					override async listPluginInstallations() {
						const installation = { name: 'canvas', marketplace: '', directSourceId };
						return scenario === 'missing inventory' ? [] : scenario === 'ambiguous' ? [installation, installation] : [installation];
					}
					override async setPluginEnabled(_provider: string, id: string, enabled: boolean | null, scope: string) {
						assert.deepStrictEqual({ id, enabled, scope }, { id: directSourceId, enabled: true, scope: 'global' });
						calls.push('enable:true');
						if (scenario === 'enable refused' || scenario === 'managed') {
							throw new Error('Runtime policy refused');
						}
					}
				}(),
				new class extends mock<IAgentHostConnectionsService>() {
					override resolveSessionResourceIdentity() { return undefined; }
				}(),
				new class extends mock<IAgentHostCustomizationService>() {
					override readonly onDidChangeCustomizations = Event.None;
				}(),
				new class extends mock<IDialogService>() {
					override async confirm() { return { confirmed: scenario !== 'cancelled' }; }
				}(),
				new NullLogService(),
			));
			let changes = 0;
			store.add(provider.onDidChange(() => changes++));
			const install = provider.install(URI.parse('ahp-session:/test'), {
				sourceId: 'agentFinder', identifier: 'canvas', displayName: 'canvas', description: '',
				mediaType: 'application/vnd.github.copilot-plugin', tags: [], capabilities: [], representativeQueries: [],
				installation: { kind: 'providerCatalog', resourceKind: 'plugin', selectionId: 'selection' },
			}, cancellation.token);
			const succeeds = scenario === 'enabled';
			if (succeeds) {
				await install;
			} else {
				await assert.rejects(install, scenario.startsWith('cancelled') ? /Canceled/ : scenario === 'install refused' ? /install refused/ : /was installed, but activation failed/);
			}
			const applied = scenario !== 'cancelled' && scenario !== 'install refused';
			assert.deepStrictEqual({
				calls,
				changes,
			}, {
				calls: scenario === 'cancelled' ? [] : succeeds || scenario === 'enable refused' || scenario === 'managed' ? ['install', 'enable:true'] : ['install'],
				changes: applied ? 1 : scenario === 'install refused' ? 1 : 0,
			});
		});
	}

	test('routes MCP Gallery installation through the Agent Host SDK card flow', async () => {
		const session = URI.parse('agent-host-copilotcli:/frontend-session');
		const calls: string[] = [];
		const requests: unknown[] = [];
		const reviewed: IAgentCustomizationInstallationConfigurationRequest[] = [];
		const applied: unknown[] = [];
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => {
				calls.push('authenticate');
				return true;
			},
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async prepareCustomizationInstallation(_provider: string, _session: URI, request: unknown) {
					calls.push('prepare');
					requests.push(request);
					return ownedReview({
						operationId: 'operation',
						action: 'install' as const,
						kind: 'mcp' as const,
						displayName: 'Demo MCP',
						serverName: 'owner/demo',
						target: 'owner/demo',
						command: 'uvx',
						args: ['markitdown-mcp', '--label', 'safe --allow-write'],
						env: { MODE: 'stdio' },
						configurationFields: [],
					});
				}
				override async applyCustomizationInstallation(_provider: string, request: unknown) {
					calls.push('apply');
					applied.push(request);
					return { kind: 'receipt' as const, installationId: 'installation' };
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: URI.parse('ahp-session:/backend-session') };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			// No dialog: the installation is reviewed in the install form.
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
			{
				configure: async request => {
					calls.push('review');
					reviewed.push(request);
					return { choiceId: request.choices[0].choiceId, inputs: [], secrets: [] };
				},
			},
		));

		await provider.install(session, {
			sourceId: 'mcpGallery',
			identifier: 'default:io.example/demo',
			displayName: 'Demo MCP',
			description: 'Demo',
			mediaType: 'application/mcp-server+json',
			tags: [],
			capabilities: [],
			representativeQueries: [],
			version: '1.0.0',
			installation: {
				kind: 'mcpGallery',
				name: 'io.example/demo',
				registry: 'default',
				registryUrl: 'https://api.mcp.github.com',
				cardUrl: 'https://api.mcp.github.com/v0.1/servers/io.example%2Fdemo/versions/latest',
			},
		}, CancellationToken.None);

		assert.deepStrictEqual({ calls, requests, reviewed: reviewed.map(request => ({ ...request, choices: request.choices.map(({ command, env, values, secrets }) => ({ command, env, values, secrets })) })), applied }, {
			calls: ['authenticate', 'prepare', 'review', 'apply'],
			reviewed: [{
				kind: 'configuration', operationId: 'operation', hostGeneration: 'generation', ownershipToken: 'token',
				displayName: 'Demo MCP', serverName: 'owner/demo', target: 'owner/demo',
				// An argument with a space is quoted, so it cannot be read as two.
				choices: [{ command: 'uvx markitdown-mcp --label "safe --allow-write"', env: { MODE: 'stdio' }, values: [], secrets: [] }],
			}],
			// A review is applied without answers.
			applied: [{ hostGeneration: 'generation', ownershipToken: 'token', operationId: 'operation' }],
			requests: [{
				mediaType: 'application/mcp-server+json',
				identifier: 'default:io.example/demo',
				displayName: 'Demo MCP',
				description: 'Demo',
				version: '1.0.0',
				itemUrl: 'https://api.mcp.github.com/v0.1/servers/io.example%2Fdemo/versions/latest',
				installation: {
					kind: 'mcp',
					source: {
						kind: 'url',
						mediaType: 'application/mcp-server+json',
						url: 'https://api.mcp.github.com/v0.1/servers/io.example%2Fdemo/versions/latest',
					},
				},
			}],
		});
	});

	test('uses the durable MCP server identity when a receipt has no catalogue metadata', async () => {
		const session = URI.parse('agent-host-copilotcli:/frontend-session');
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async listCustomizationInstallations(): Promise<readonly IAgentCustomizationInstallation[]> {
					return [{
						installationId: 'installation',
						kind: 'mcp',
						mediaType: 'application/mcp-server+json',
						serverName: 'io.example/demo',
						state: 'installed',
					}];
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: URI.parse('ahp-session:/backend-session') };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
				override getMcpServers() { return []; }
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));

		const installations = await provider.getInstallations(session, CancellationToken.None);

		assert.deepStrictEqual(installations.map(installation => ({
			identifier: installation.resource.identifier,
			displayName: installation.resource.displayName,
			target: installation.state.target,
		})), [{
			identifier: 'io.example/demo',
			displayName: 'io.example/demo',
			target: { kind: 'mcp', id: undefined, name: 'io.example/demo' },
		}]);
	});

	test('names configured MCP servers after their MCP registry entries and marks those without a catalog entry', async () => {
		const session = URI.parse('agent-host-copilotcli:/frontend-session');
		const configured = (serverName: string): IAgentCustomizationInstallation => ({ installationId: `mcp-config:${serverName}`, kind: 'mcp', mediaType: 'application/mcp-server+json', serverName, state: 'installed' });
		const lookups: string[][] = [];
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async listCustomizationInstallations(): Promise<readonly IAgentCustomizationInstallation[]> {
					return [
						configured('io.example/demo'),
						configured('io.example/unlisted'),
						configured('io.example/unreachable'),
						// Not shaped like a registry server name, so never sent to the registry.
						configured('my-server'),
						{ ...configured('io.example/receipt'), catalogue: { displayName: 'Receipt MCP', source: 'agentfinder.github.com' } },
					];
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: URI.parse('ahp-session:/backend-session') };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
				override getMcpServers() { return []; }
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
			{
				resolveRegistryServers: async infos => {
					lookups.push(infos.map(info => info.name));
					return new Map([
						['io.example/demo', { status: McpGalleryResolveStatus.Found, server: new class extends mock<IGalleryMcpServer>() { override readonly displayName = 'Demo MCP'; }() }],
						['io.example/unlisted', { status: McpGalleryResolveStatus.NotFound }],
						['io.example/unreachable', { status: McpGalleryResolveStatus.Failed }],
					]);
				},
			},
		));
		const installations = () => provider.getInstallations(session, CancellationToken.None);
		const names = async () => (await installations()).map(installation => installation.resource.displayName);

		const named = Event.toPromise(provider.onDidChange);
		const beforeLookup = await names();
		await named;

		assert.deepStrictEqual({ beforeLookup, afterLookup: await names(), lookups, uncatalogued: (await installations()).map(installation => installation.uncatalogued === true) }, {
			beforeLookup: ['io.example/demo', 'io.example/unlisted', 'io.example/unreachable', 'my-server', 'Receipt MCP'],
			afterLookup: ['Demo MCP', 'io.example/unlisted', 'io.example/unreachable', 'my-server', 'Receipt MCP'],
			lookups: [['io.example/demo', 'io.example/unlisted', 'io.example/unreachable']],
			// A registry display name does not make a hand-configured server a catalog installation.
			uncatalogued: [true, true, true, true, false],
		});
	});

	test('looks MCP server names up again when the MCP registry changes and ignores answers from the previous one', async () => {
		const session = URI.parse('agent-host-copilotcli:/frontend-session');
		const registryChanged = store.add(new Emitter<IMcpGalleryManifest | null>());
		const lookups: DeferredPromise<string>[] = [];
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async listCustomizationInstallations(): Promise<readonly IAgentCustomizationInstallation[]> {
					return [{ installationId: 'mcp-config:io.example/demo', kind: 'mcp', mediaType: 'application/mcp-server+json', serverName: 'io.example/demo', state: 'installed' }];
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: URI.parse('ahp-session:/backend-session') };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
				override getMcpServers() { return []; }
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
			{
				onDidChangeRegistry: registryChanged.event,
				resolveRegistryServers: async () => {
					const lookup = new DeferredPromise<string>();
					lookups.push(lookup);
					const displayName = await lookup.p;
					return new Map([['io.example/demo', { status: McpGalleryResolveStatus.Found, server: new class extends mock<IGalleryMcpServer>() { override readonly displayName = displayName; }() }]]);
				},
			},
		));
		const names = async () => (await provider.getInstallations(session, CancellationToken.None)).map(installation => installation.resource.displayName);
		let refreshes = 0;
		store.add(provider.onDidChange(() => refreshes++));

		// The first lookup is still unanswered when the registry is replaced.
		await names();
		registryChanged.fire(null);
		const afterChange = await names();
		await lookups[0].complete('Previous Registry MCP');
		await timeout(0);
		const afterPreviousAnswer = await names();
		const named = Event.toPromise(provider.onDidChange);
		await lookups[1].complete('Demo MCP');
		await named;

		assert.deepStrictEqual({ afterChange, afterPreviousAnswer, afterCurrentAnswer: await names(), lookups: lookups.length, refreshes }, {
			afterChange: ['io.example/demo'],
			afterPreviousAnswer: ['io.example/demo'],
			afterCurrentAnswer: ['Demo MCP'],
			lookups: 2,
			// Once for the new registry and once for its answer.
			refreshes: 2,
		});
	});

	test('installs a featured SDK marketplace plugin without local marketplace identity', async () => {
		const session = URI.parse('agent-host-copilotcli:/frontend-session');
		const calls: unknown[] = [];
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async installPlugin(provider: string, request: { readonly source: string }, session?: URI, chat?: URI): Promise<void> {
					calls.push({ provider, request, session: session?.toString(), chat: chat?.toString() });
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: session };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
				override getBackendChatResource() { return session; }
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));
		const resource = {
			sourceId: 'agentFinder',
			identifier: '["GitHub: github/awesome-copilot","awesome-copilot","azure"]',
			displayName: 'Azure',
			description: 'Azure tools',
			mediaType: 'application/vnd.github.copilot-plugin',
			tags: [],
			capabilities: [],
			representativeQueries: [],
			installation: { kind: 'providerPlugin' as const, name: 'azure', marketplace: 'awesome-copilot', marketplaceSource: 'GitHub: github/awesome-copilot' },
		};

		assert.strictEqual(provider.getInstallUnavailableMessage(resource), undefined);
		await provider.install(session, resource, CancellationToken.None);

		assert.deepStrictEqual(calls, [{
			provider: 'copilotcli',
			request: { source: 'azure@awesome-copilot' },
			session: session.toString(),
			chat: session.toString(),
		}]);
	});

	test('completes plugin mutations through SDK records without waiting for client discovery', async () => {
		let plugins: readonly IAgentPluginInstallation[] = [];
		const calls: unknown[] = [];
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async installPlugin(): Promise<void> {
					plugins = [{ name: 'azure', marketplace: 'awesome-copilot' }];
				}
				override async listPluginInstallations() { return plugins; }
				override async uninstallPlugin(provider: string, request: IAgentPluginInstallation, session?: URI, chat?: URI): Promise<void> {
					calls.push({ provider, request, session, chat });
					plugins = [];
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity(session: URI) {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: session };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));
		const resource = {
			sourceId: 'agentFinder',
			identifier: '["GitHub: github/awesome-copilot","awesome-copilot","azure"]',
			displayName: 'Azure',
			description: 'Azure tools',
			mediaType: 'application/vnd.github.copilot-plugin',
			tags: [],
			capabilities: [],
			representativeQueries: [],
			installation: { kind: 'providerPlugin' as const, name: 'azure', marketplace: 'awesome-copilot', marketplaceSource: 'GitHub: github/awesome-copilot' },
		};
		const session = URI.parse('agent-host-copilotcli:/frontend-session');
		await provider.install(session, resource, CancellationToken.None);
		const installations = await provider.getInstallations(session, CancellationToken.None);
		await provider.uninstall(session, installations[0], CancellationToken.None);
		assert.deepStrictEqual({ calls, remaining: await provider.getInstallations(session, CancellationToken.None) }, {
			calls: [{ provider: 'copilotcli', request: { name: 'azure', marketplace: 'awesome-copilot', directSourceId: undefined }, session, chat: undefined }],
			remaining: [],
		});
	});

	test('preserves SDK plugin inventory when session-bound receipt inventory is unavailable', async () => {
		const session = URI.parse('agent-host-copilotcli:/frontend-session');
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async listCustomizationInstallations(): Promise<readonly IAgentCustomizationInstallation[]> { throw new Error('Policy session unavailable'); }
				override async listPluginInstallations() { return [{ name: 'spark', marketplace: 'copilot-plugins' }]; }
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: URI.parse('ahp-session:/backend-session') };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));

		const installations = await provider.getInstallations(session, CancellationToken.None);

		assert.deepStrictEqual(installations.map(installation => ({
			installationId: installation.installationId,
			installation: installation.resource.installation,
			state: installation.state.kind,
		})), [{
			installationId: '["plugin","copilot-plugins","spark"]',
			installation: { kind: 'configuredPlugin', name: 'spark', marketplace: 'copilot-plugins' },
			state: 'installed',
		}]);
	});

	test('uses SDK direct-source IDs for same-name uninstall and refreshes through the selected backend', async () => {
		const frontend = URI.parse('agent-host-copilotcli:/frontend');
		const backend = URI.parse('vendor-session://host/opaque');
		const chat = URI.parse('vendor-chat://host/opaque-peer');
		const first = { name: 'same-name', marketplace: '', directSourceId: 'first-source' };
		const second = { name: 'same-name', marketplace: '', directSourceId: 'second-source' };
		let plugins: readonly IAgentPluginInstallation[] = [first, second];
		let failInventory = false;
		const calls: unknown[] = [];
		let changes = 0;
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async listPluginInstallations(provider: string, session?: URI, operationChat?: URI) {
					calls.push(['list', provider, session, operationChat]);
					if (failInventory) {
						throw new Error('SDK inventory unavailable');
					}
					return plugins;
				}
				override async uninstallPlugin(provider: string, request: IAgentPluginInstallation, session?: URI, operationChat?: URI) {
					calls.push(['uninstall', provider, request, session, operationChat]);
					plugins = [first];
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: backend };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
				override getBackendChatResource() { return chat; }
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));
		store.add(provider.onDidChange(() => changes++));
		const installations = await provider.getInstallations(frontend, CancellationToken.None);
		const renamedSecond = { ...second, name: 'resolved-manifest-name' };
		plugins = [first, renamedSecond];
		await provider.uninstall(frontend, installations[1], CancellationToken.None);
		const remaining = await provider.getInstallations(frontend, CancellationToken.None);
		assert.deepStrictEqual({ calls, changes, identities: installations.map(item => item.installationId), remaining: remaining.map(item => item.resource.identifier) }, {
			calls: [
				['list', 'copilotcli', backend, chat],
				['list', 'copilotcli', backend, chat],
				['uninstall', 'copilotcli', renamedSecond, backend, chat],
				['list', 'copilotcli', backend, chat],
			],
			changes: 1,
			identities: ['["plugin","direct","first-source"]', '["plugin","direct","second-source"]'],
			remaining: ['first-source'],
		});

		await assert.rejects(provider.uninstall(frontend, installations[1], CancellationToken.None), /installation identity is unavailable/);
		for (const invalidInventory of [
			[{ name: 'same-name', marketplace: '' }],
			[{ name: 'same-name', marketplace: '', directSourceId: '' }],
			[first, first],
			[{ name: 'same-name', marketplace: 'duplicate' }, { name: 'same-name', marketplace: 'duplicate' }],
			[
				{ name: 'same-name', marketplace: '', verifiedSource: { repository: 'owner/first', revision: 'abc' } },
				{ name: 'same-name', marketplace: '', verifiedSource: { repository: 'owner/second', revision: 'def' } },
			],
		]) {
			plugins = invalidInventory;
			const invalidInstallations = await provider.getInstallations(frontend, CancellationToken.None);
			assert.ok(invalidInstallations[0].state.kind === 'installed' && invalidInstallations[0].state.uninstallUnavailableMessage);
			await assert.rejects(provider.uninstall(frontend, invalidInstallations[0], CancellationToken.None), /unique plugin installation identity/);
		}
		assert.strictEqual(calls.filter(call => Array.isArray(call) && call[0] === 'uninstall').length, 1);
		failInventory = true;
		await assert.rejects(provider.getInstallations(frontend, CancellationToken.None), /SDK inventory unavailable/);
		await assert.rejects(provider.uninstall(frontend, installations[0], CancellationToken.None), /SDK inventory unavailable/);
	});

	test('records plugin installations from the host inventory, also after a restart, without inventing installations', async () => {
		const session = URI.parse('agent-host-copilotcli:/frontend');
		const direct = { name: 'token-pacman', marketplace: '', directSourceId: 'direct-source', version: '1.0.0', resource: URI.file('/plugins/_direct/cache-id') };
		const marketplace = { name: 'token-pacman', marketplace: 'awesome-copilot', version: '1.0.0' };
		let inventory: readonly IAgentPluginInstallation[] = [direct, marketplace];
		const hostService = new class extends mock<IAgentHostService>() {
			override readonly onAgentHostStart = Event.None;
			override readonly onAgentHostExit = Event.None;
			override async listPluginInstallations() { return inventory; }
		}();
		const createProvider = () => store.add(createTestProvider(
			'copilotcli', async () => true, hostService,
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() { return undefined; }
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));
		const provider = createProvider();
		const installations = await provider.getInstallations(session, CancellationToken.None);
		provider.dispose();
		const restartedProvider = createProvider();
		const restarted = await restartedProvider.getInstallations(session, CancellationToken.None);
		inventory = [];
		const removed = await restartedProvider.getInstallations(session, CancellationToken.None);

		assert.deepStrictEqual({
			direct: { name: installations[0].resource.displayName, version: installations[0].resource.version, installation: installations[0].resource.installation, target: installations[0].state.target },
			marketplace: { installation: installations[1].resource.installation, target: installations[1].state.target },
			restarted,
			removed,
		}, {
			direct: { name: 'token-pacman', version: '1.0.0', installation: undefined, target: { kind: 'plugin', name: 'token-pacman', uri: direct.resource } },
			marketplace: { installation: { kind: 'configuredPlugin', name: 'token-pacman', marketplace: 'awesome-copilot' }, target: { kind: 'plugin', name: 'token-pacman' } },
			restarted: installations,
			removed: [],
		});
	});

	test('accepts only valid HTTPS SDK plugin icons without credentials', async () => {
		const iconUrls = [
			'https://raw.githubusercontent.com/owner/repo/main/icon.png',
			'http://example.test/icon.png',
			'file:///tmp/icon.png',
			'command:example',
			'data:image/png;base64,AAAA',
			'not a URL',
			'https://',
			'https://user:password@example.test/icon.png',
			'',
			undefined,
		];
		const warnings: string[] = [];
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async listPluginInstallations() {
					return iconUrls.map((iconUrl, index) => ({ name: `plugin-${index}`, marketplace: 'marketplace', iconUrl }));
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() { return undefined; }
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			new class extends mock<IDialogService>() { }(),
			new class extends NullLogService {
				override warn(message: string) { warnings.push(message); }
			}(),
		));
		const inventory = await provider.getInstallations(URI.parse('vendor-session:/opaque'), CancellationToken.None);
		assert.deepStrictEqual({
			icons: inventory.map(item => URI.isUri(item.resource.icon) ? item.resource.icon.toString() : undefined),
			warnings,
		}, {
			icons: [iconUrls[0], ...Array(9).fill(undefined)],
			warnings: Array(8).fill('[AgentHostCustomizationMarketplace] Ignoring an invalid SDK plugin icon URL'),
		});
	});

	test('does not read local SDK inventory for a remote host session', async () => {
		let localReads = 0;
		const provider = store.add(createTestProvider(
			'copilotcli',
			async () => true,
			new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async listPluginInstallations() {
					localReads++;
					return [{ name: 'local-only', marketplace: 'marketplace' }];
				}
			}(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: 'remote-host', backendSession: URI.parse('vendor-session://remote/opaque') };
				}
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
			}(),
			new class extends mock<IDialogService>() { }(),
			new NullLogService(),
		));
		await assert.rejects(provider.getInstallations(URI.parse('vendor-session://remote/frontend'), CancellationToken.None), /selected local Agent Host session is unavailable/);
		assert.strictEqual(localReads, 0);
	});

	test('remote catalog install activates through the harness without local discovery or enablement', async () => {
		const frontend = URI.parse('remote-host-copilotcli:/frontend');
		const backend = URI.parse('other-agent://host/opaque-session');
		const chat = URI.parse('other-chat://host/opaque-chat');
		const directSourceId = await getCopilotCliPluginSourceId({ kind: 'github', repository: 'owner/repo', sha: 'revision', path: 'plugins/demo' });
		const calls: unknown[] = [];
		const connection = new class extends mock<IAgentHostService>() {
			override async searchCustomizationMarketplace(provider: string, session: URI) {
				calls.push(['search', provider, session]);
				return { kind: 'page' as const, items: [{ selectionId: 'selection', kind: 'plugin' as const, displayName: 'Demo', installable: true }] };
			}
			override async prepareCustomizationInstallation(provider: string, session: URI) {
				calls.push(['prepare', provider, session]);
				return ownedReview({ operationId: 'operation', action: 'install' as const, kind: 'plugin' as const, displayName: 'Demo', source: 'owner/repo', target: '/plugins', fileCount: 1, totalBytes: 10, installsDisabled: true, mcpServerCount: 0 });
			}
			override async applyCustomizationInstallation(provider: string, request: IAgentCustomizationInstallationApplyRequest) {
				calls.push(['apply', provider, request]);
				return { kind: 'plugin' as const, name: 'demo', repository: 'owner/repo', ref: 'revision', path: 'plugins/demo' };
			}
			override async listPluginInstallations(provider: string, session?: URI, operationChat?: URI) {
				calls.push(['inventory', provider, session, operationChat]);
				return [{ name: 'demo', marketplace: '', directSourceId }];
			}
			override async setPluginEnabled(provider: string, id: string, enabled: boolean | null, scope: string, session?: URI, operationChat?: URI) {
				calls.push(['enable', provider, id, enabled, scope, session, operationChat]);
			}
			override async addMcpServerConfiguration(provider: string, name: string, config: IMcpServerConfiguration) {
				calls.push(['mcp', provider, name, config]);
			}
		}();
		const provider = store.add(createTestProvider(
			'copilotcli', async () => true,
			new class extends mock<IAgentHostService>() { }(),
			new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResourceIdentity() { return { connectionAuthority: 'remote-host', backendSession: backend }; }
			}(),
			new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = Event.None;
				override getBackendChatResource() { return chat; }
			}(),
			new class extends mock<IDialogService>() {
				override async confirm() { return { confirmed: true }; }
			}(),
			new NullLogService(),
			{ target: { connection, address: 'remote-host', connectionAuthority: 'remote-host', onDidChange: Event.None } },
		));
		const page = await provider.getFeed(frontend, 'feed', CancellationToken.None);
		await provider.install(frontend, { ...page.items[0], sourceId: 'catalog' }, CancellationToken.None);
		const config = { type: McpServerType.REMOTE, url: 'https://example.com/mcp' } as const;
		await provider.addGlobal('docs', config);
		assert.deepStrictEqual(calls, [
			['search', 'copilotcli', backend], ['prepare', 'copilotcli', backend],
			['apply', 'copilotcli', { hostGeneration: 'generation', ownershipToken: 'token', operationId: 'operation' }],
			['inventory', 'copilotcli', backend, chat], ['enable', 'copilotcli', directSourceId, true, 'global', backend, chat],
			['mcp', 'copilotcli', 'docs', config],
		]);
	});

	test('isolates native plugin operations, inventories and opaque scopes by the selected remote connection', async () => {
		const backend = URI.parse('other-agent://tenant/opaque-session');
		const chat = URI.parse('other-chat://tenant/opaque-chat');
		const calls: unknown[][] = [];
		const targets: unknown[] = [];
		for (const authority of ['host-a', 'host-b']) {
			const frontend = URI.parse(`remote-${authority}-copilotcli:/frontend`);
			const mapper = createAgentHostResourceUriMapper(authority);
			const content = mapper.fromAgentHost(URI.file('/plugins/shared'));
			const marketplace = { name: 'catalog', source: 'owner/repo', isDefault: false, managed: false, available: true, autoUpdate: true };
			const hostChanges = store.add(new Emitter<void>());
			const connection = new class extends mock<IAgentConnection>() {
				override installPlugin = async (provider: string, request: IAgentPluginInstallRequest, session?: URI, operationChat?: URI) => {
					calls.push([authority, 'install', provider, request, session, operationChat]);
					if (request.source === 'reject') {
						throw new Error('Remote runtime rejected installation');
					}
				};
				override async listPluginInstallations(provider: string, session?: URI, operationChat?: URI) {
					calls.push([authority, 'inventory', provider, session, operationChat]);
					return [{ name: 'shared', marketplace: 'catalog', resource: content }];
				}
				override uninstallPlugin = async (provider: string, request: IAgentPluginInstallation, session?: URI, operationChat?: URI) => {
					calls.push([authority, 'uninstall', provider, request, session, operationChat]);
				};
				override listPluginMarketplaces = async (provider: string, session?: URI, operationChat?: URI) => {
					calls.push([authority, 'list', provider, session, operationChat]);
					return [marketplace];
				};
				override addPluginMarketplace = async (provider: string, session: URI | undefined, source: string, operationChat?: URI) => {
					calls.push([authority, 'add', provider, session, source, operationChat]);
					return marketplace;
				};
				override browsePluginMarketplace = async (provider: string, session: URI | undefined, name: string, operationChat?: URI) => {
					calls.push([authority, 'browse', provider, session, name, operationChat]);
					return [{ name: 'shared' }];
				};
				override removePluginMarketplace = async (provider: string, session: URI, name: string, force?: boolean, operationChat?: URI) => {
					calls.push([authority, 'remove', provider, session, name, force, operationChat]);
					return { removed: true };
				};
				override refreshPluginMarketplaces = async (provider: string, session: URI, name?: string, operationChat?: URI) => {
					calls.push([authority, 'refresh', provider, session, name, operationChat]);
					return [{ name: 'catalog', success: true }];
				};
			}();
			const provider = store.add(createTestProvider(
				'copilotcli', async () => { throw new Error('Local authentication must not run'); },
				new class extends mock<IAgentHostService>() { }(),
				new class extends mock<IAgentHostConnectionsService>() {
					override resolveSessionResourceIdentity(resource: URI) {
						return resource.scheme === 'unknown' ? undefined : {
							connectionAuthority: resource.scheme === frontend.scheme ? authority : 'another-host', backendSession: backend,
						};
					}
				}(),
				new class extends mock<IAgentHostCustomizationService>() {
					override readonly onDidChangeCustomizations = Event.None;
					override getBackendChatResource() { return chat; }
				}(),
				new class extends mock<IDialogService>() { }(),
				new NullLogService(),
				{ target: { connection, address: authority, connectionAuthority: authority, onDidChange: hostChanges.event } },
			));
			let marketplaceChanges = 0;
			store.add(provider.onDidChangeMarketplaces(() => marketplaceChanges++));
			await provider.installFromSource(frontend, 'owner/repo');
			const marketplaces = await provider.list(frontend);
			assert.strictEqual(marketplaces[0].autoUpdate, undefined);
			await provider.add(undefined, 'owner/repo');
			const page = await provider.queryMarketplace(frontend, marketplaces[0], {}, CancellationToken.None);
			const resource = { ...page.items[0], sourceId: 'native-marketplace' };
			await provider.install(frontend, resource, CancellationToken.None);
			const inventory = await provider.getInstallations(frontend, CancellationToken.None);
			targets.push(inventory[0].state.target);
			await provider.uninstall(frontend, inventory[0], CancellationToken.None);
			await provider.refresh(frontend, 'catalog');
			await provider.remove(frontend, 'catalog', true);
			await assert.rejects(provider.installFromSource(frontend, 'reject'), /Remote runtime rejected/);
			await assert.rejects(provider.installFromSource(URI.parse('unknown:/session'), 'owner/repo'), /remote Agent Host session is unavailable/);
			await assert.rejects(provider.list(URI.parse('foreign:/session')), /belongs to another connection/);
			const unsupported = { ...resource, installation: { kind: 'mcpGallery' as const, name: 'unsupported', registry: 'default' as const, registryUrl: 'https://example.com', cardUrl: 'https://example.com/server' } };
			await assert.rejects(provider.install(frontend, unsupported, CancellationToken.None), /does not support installing this customization/);
			let changes = 0;
			store.add(provider.onDidChange(() => changes++));
			const marketplaceChangesBeforeRootChange = marketplaceChanges;
			hostChanges.fire();
			assert.deepStrictEqual({ changes, marketplaceChangesBeforeRootChange, marketplaceChanges }, {
				changes: 1, marketplaceChangesBeforeRootChange: 3, marketplaceChanges: 3,
			});
		}
		assert.deepStrictEqual({ calls, targets }, {
			calls: ['host-a', 'host-b'].flatMap(authority => [
				[authority, 'install', 'copilotcli', { source: 'owner/repo' }, backend, chat],
				[authority, 'list', 'copilotcli', backend, chat],
				[authority, 'add', 'copilotcli', undefined, 'owner/repo', undefined],
				[authority, 'browse', 'copilotcli', backend, 'catalog', chat],
				[authority, 'install', 'copilotcli', { source: 'shared@catalog' }, backend, chat],
				[authority, 'inventory', 'copilotcli', backend, chat],
				[authority, 'inventory', 'copilotcli', backend, chat],
				[authority, 'uninstall', 'copilotcli', { name: 'shared', marketplace: 'catalog', directSourceId: undefined }, backend, chat],
				[authority, 'refresh', 'copilotcli', backend, 'catalog', chat],
				[authority, 'remove', 'copilotcli', backend, 'catalog', true, chat],
				[authority, 'install', 'copilotcli', { source: 'reject' }, backend, chat],
			]),
			targets: ['host-a', 'host-b'].map(authority => ({
				kind: 'plugin', name: 'shared', uri: createAgentHostResourceUriMapper(authority).fromAgentHost(URI.file('/plugins/shared')),
			})),
		});
	});

	suite('configured MCP installation', () => {
		const sentinels = { region: 'SENTINEL-REGION-a1', tenant: 'SENTINEL-TENANT-b2', secret: 'SENTINEL-SECRET-c3' };
		const backendSession = URI.parse('copilotcli:/backend-session');
		const configuration: IAgentCustomizationInstallationConfigurationRequest = {
			kind: 'configuration', operationId: 'preparation', hostGeneration: 'generation', ownershipToken: 'token', displayName: 'Configured MCP', serverName: 'owner/configured',
			target: 'owner/configured', recommendedChoiceId: 'remote:1',
			choices: [
				{ choiceId: 'remote:0', transport: 'sse', endpointSummary: 'https://example.test/sse', configurationFields: ['url'], values: [], secrets: [] },
				{
					choiceId: 'remote:1', transport: 'streamable-http', endpointSummary: 'https://example.test/eu/mcp', configurationFields: ['headers', 'url'],
					values: [
						{ key: 'X-Region', category: 'header', valueType: 'enum', required: true, isRepeated: false, enumValues: ['eu', sentinels.region] },
						{ key: 'TENANT', category: 'url-variable', valueType: 'string', required: false, isRepeated: false, defaultValue: 'common' },
						{ key: 'LIMIT', category: 'url-variable', valueType: 'number', required: false, isRepeated: false, defaultValue: '10' },
					],
					secrets: [{ key: 'API_KEY', placeholder: '${secret:a}', title: 'API key' }],
				},
			],
		};
		const resource = {
			sourceId: 'agentFinder', identifier: 'selection', displayName: 'Configured MCP', description: '', mediaType: 'application/mcp-server+json',
			tags: [], capabilities: [], representativeQueries: [],
			installation: { kind: 'providerCatalog', resourceKind: 'mcp', selectionId: 'selection' },
		} as const;

		const answers: IAgentCustomizationInstallationAnswers = {
			choiceId: 'remote:1',
			inputs: [{ key: 'X-Region', category: 'header', value: sentinels.region }, { key: 'TENANT', category: 'url-variable', value: sentinels.tenant }],
			secrets: [{ placeholder: '${secret:a}', value: sentinels.secret }],
		};

		function createFlow(options: { readonly trusted?: boolean; readonly grantTrust?: boolean; readonly answers?: IAgentCustomizationInstallationAnswers } = {}) {
			const calls: unknown[] = [];
			const host = new class extends mock<IAgentHostService>() {
				override readonly onAgentHostStart = Event.None;
				override readonly onAgentHostExit = Event.None;
				override async prepareCustomizationInstallation(_provider: string, session: URI) {
					calls.push(['prepare', session.toString()]);
					return configuration;
				}
				override async applyCustomizationInstallation(_provider: string, request: IAgentCustomizationInstallationApplyRequest) {
					calls.push(['apply', request]);
					return { kind: 'receipt' as const, installationId: 'installation' };
				}
			}();
			const provider = store.add(createTestProvider(
				'copilotcli', async () => true,
				host,
				new class extends mock<IAgentHostConnectionsService>() {
					override resolveSessionResourceIdentity() { return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession }; }
				}(),
				new class extends mock<IAgentHostCustomizationService>() {
					override readonly onDidChangeCustomizations = Event.None;
				}(),
				new class extends mock<IDialogService>() {
					override readonly confirm: IDialogService['confirm'] = async () => {
						calls.push('confirm');
						return { confirmed: true };
					};
				}(),
				new NullLogService(),
				{
					trusted: options.trusted,
					requestTrust: async () => { calls.push('requestTrust'); return options.grantTrust; },
					configure: async request => {
						calls.push(['configure', request === configuration]);
						return options.answers;
					},
				},
			));
			return { provider, calls };
		}

		test('installs once with the answers of the configuration form, without a separate confirmation', async () => {
			const { provider, calls } = createFlow({ answers });
			await provider.install(URI.parse('agent-host-copilotcli:/frontend'), resource, CancellationToken.None);
			assert.deepStrictEqual(calls, [
				['prepare', backendSession.toString()],
				['configure', true],
				['apply', { hostGeneration: 'generation', ownershipToken: 'token', operationId: 'preparation', answers }],
			]);
		});

		test('declining workspace trust stops before any connection call', async () => {
			const { provider, calls } = createFlow({ trusted: false, grantTrust: false, answers });
			await assert.rejects(provider.install(URI.parse('agent-host-copilotcli:/frontend'), resource, CancellationToken.None), /Canceled/);
			assert.deepStrictEqual(calls, ['requestTrust']);
		});

		test('sends nothing when the configuration form is cancelled', async () => {
			const { provider, calls } = createFlow();
			await assert.rejects(provider.install(URI.parse('agent-host-copilotcli:/frontend'), resource, CancellationToken.None), /Canceled/);
			assert.deepStrictEqual(calls, [['prepare', backendSession.toString()], ['configure', true]]);
		});
	});
});
