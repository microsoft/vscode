/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { autorun, constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { isIMenuItem, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';
import { CustomizationMarketplaceMediaType, ICustomizationMarketplaceResource } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { PluginFormat } from '../../../../../../platform/agentPlugins/common/pluginParsers.js';
import { AGENT_BUILTIN_CUSTOMIZATION_SCHEME } from '../../../../../../platform/agentHost/common/agentHostCustomizationUri.js';
import { toAgentHostUri } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { IMcpServerConfiguration, McpServerType } from '../../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { AICustomizationManagementActionsContribution, AICustomizationManagementEditorInputSerializer } from '../../../browser/aiCustomization/aiCustomizationManagement.contribution.js';
import { ICopilotConnectorsService } from '../../../browser/aiCustomization/copilotConnectorsService.js';
import {
	AI_CUSTOMIZATION_ITEM_PLUGIN_REQUIRED_KEY,
	AI_CUSTOMIZATION_ITEM_PLUGIN_URI_KEY,
	AI_CUSTOMIZATION_ITEM_STORAGE_KEY,
	AICustomizationManagementItemMenuId,
	AICustomizationManagementSyntheticItemMenuId,
	DELETE_AI_CUSTOMIZATION_ID,
	getAICustomizationManagementItemMenuId,
} from '../../../browser/aiCustomization/aiCustomizationManagement.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { aiCustomizationManagementSectionRegistry } from '../../../browser/aiCustomization/aiCustomizationManagementSectionRegistry.js';
import { AICustomizationManagementCommands, AICustomizationManagementSection, AICustomizationSources, IAICustomizationWorkspaceService } from '../../../common/aiCustomizationWorkspaceService.js';
import { createCustomizationMarketplaceInstallationSnapshot, CustomizationMarketplaceInstallState, ICustomizationMarketplaceInstallService, RecordedCustomizationMarketplaceInstallState } from '../../../common/customizationMarketplaceInstallService.js';
import { PromptsType } from '../../../common/promptSyntax/promptTypes.js';
import { IPromptsService, PromptsStorage } from '../../../common/promptSyntax/service/promptsService.js';
import { IAgentPlugin, IAgentPluginMcpServerDefinition, IAgentPluginService } from '../../../common/plugins/agentPluginService.js';
import { IConfirmation, IConfirmationResult, IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IChatWidget, IChatWidgetService } from '../../../browser/chat.js';
import { CustomizationHarnessServiceBase, ICustomizationHarnessService } from '../../../common/customizationHarnessService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { AICustomizationManagementEditorInput } from '../../../browser/aiCustomization/aiCustomizationManagementEditorInput.js';
import { AICustomizationWorkspaceService } from '../../../browser/aiCustomization/aiCustomizationWorkspaceService.js';
import { IAgentHostCustomizationService } from '../../../browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { resolveWorkspaceTargetDirectory } from '../../../browser/aiCustomization/customizationCreatorService.js';
import { LocalChatSessionUri } from '../../../common/model/chatUri.js';
import { IWorkbenchLayoutService } from '../../../../../services/layout/browser/layoutService.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { IWorkbenchExtensionManagementService } from '../../../../../services/extensionManagement/common/extensionManagement.js';
import { IChatSessionContext, IActiveChatSessionService } from '../../../common/activeChatSessionService.js';
import { MockPromptsService } from '../../common/promptSyntax/service/mockPromptsService.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchLocalMcpServer, LocalMcpServerScope } from '../../../../../services/mcp/common/mcpWorkbenchManagementService.js';
import { IMcpWorkbenchService, IWorkbenchMcpServer, McpServerInstallState } from '../../../../mcp/common/mcpTypes.js';

suite('AI customization management contribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const fileActionIds = new Set([
		'aiCustomizationManagement.openFile',
		'aiCustomizationManagement.runPrompt',
		'aiCustomizationManagement.copyPath',
		'aiCustomizationManagement.delete',
		'aiCustomizationManagement.installChatCustomizationExtension',
	]);

	function setupConnectorUpgrade(options: {
		readonly includeServer?: boolean;
		readonly marketplaceOwned?: boolean;
		readonly required?: boolean;
		readonly additionalMcpPlugin?: boolean;
		readonly changeDuringInstall?: boolean;
		readonly requireDuringInstall?: boolean;
		readonly unrequireDuringInstall?: boolean;
		readonly failInstall?: boolean;
		readonly confirmed?: boolean;
		readonly marketplaceOwnedServer?: boolean;
	} = {}) {
		const operations: string[] = [];
		const confirmations: IConfirmation[] = [];
		const warnings: string[] = [];
		const errors: string[] = [];
		const definitions = observableValue<readonly IAgentPluginMcpServerDefinition[]>('pluginDefinitions', options.additionalMcpPlugin
			? [new class extends mock<IAgentPluginMcpServerDefinition>() { override readonly name = 'slack'; }()]
			: []);
		const policy = observableValue<boolean | undefined>('pluginPolicy', options.required ? true : undefined);
		const plugin = new class extends mock<IAgentPlugin>() {
			override readonly uri = URI.file('/plugins/slack');
			override readonly label = options.additionalMcpPlugin ? 'Team Tools' : 'Slack';
			override readonly format = PluginFormat.Copilot;
			override readonly policyEnablement = policy;
			override readonly hooks = constObservable([]);
			override readonly commands = constObservable([]);
			override readonly skills = constObservable([]);
			override readonly agents = constObservable([]);
			override readonly instructions = constObservable([]);
			override readonly mcpServerDefinitions = definitions;
			override readonly automations = constObservable([]);
			override async remove(): Promise<boolean> {
				operations.push('remove plugin');
				return true;
			}
		}();
		const server = new class extends mock<IWorkbenchMcpServer>() {
			override readonly id = 'slack';
			override readonly name = 'slack';
			override readonly installState = McpServerInstallState.Installed;
			override readonly local = new class extends mock<IWorkbenchLocalMcpServer>() {
				override readonly id = 'slack';
				override readonly name = 'slack';
				override readonly scope = LocalMcpServerScope.User;
				override readonly mcpResource = URI.file('/user/mcp.json');
				override readonly config: IMcpServerConfiguration = { type: McpServerType.LOCAL, command: 'slack' };
			}();
		}();
		const pluginResource: ICustomizationMarketplaceResource = {
			sourceId: 'test',
			identifier: 'slack-plugin',
			displayName: 'Slack',
			description: '',
			mediaType: CustomizationMarketplaceMediaType.CopilotPlugin,
			tags: [],
			capabilities: [],
			representativeQueries: [],
		};
		const serverResource: ICustomizationMarketplaceResource = { ...pluginResource, identifier: 'slack-mcp', mediaType: CustomizationMarketplaceMediaType.McpServer };
		let installed = false;
		const instantiationService = workbenchInstantiationService({}, store);
		instantiationService.stub(IWorkbenchExtensionManagementService, upcastPartial<IWorkbenchExtensionManagementService>({
			onProfileAwareDidInstallExtensions: Event.None,
			onProfileAwareDidUninstallExtension: Event.None,
			onDidChangeProfile: Event.None,
			getInstalled: async () => [],
		}));
		instantiationService.stub(IChatEntitlementService, upcastPartial<IChatEntitlementService>({
			sentiment: upcastPartial<IChatEntitlementService['sentiment']>({ hidden: false }),
		}));
		instantiationService.stub(IAgentPluginService, new class extends mock<IAgentPluginService>() {
			override readonly plugins = constObservable([plugin]);
		}());
		instantiationService.stub(IMcpWorkbenchService, new class extends mock<IMcpWorkbenchService>() {
			override readonly whenInitialLocalMcpServersLoaded = Promise.resolve();
			override readonly local = options.includeServer ? [server] : [];
			override async uninstall(): Promise<void> { operations.push('remove MCP'); }
		}());
		instantiationService.stub(ICopilotConnectorsService, new class extends mock<ICopilotConnectorsService>() {
			override async getConnectors() {
				return [{
					name: 'slack', displayName: 'Slack', description: '', tags: [], keywords: [], capabilities: [],
					representativeQueries: [], connectionStatus: 'not_connected' as const, scopes: [], mcpServers: [],
				}];
			}
		}());
		instantiationService.stub(ICustomizationMarketplaceInstallService, new class extends mock<ICustomizationMarketplaceInstallService>() {
			override readonly installations = constObservable(createCustomizationMarketplaceInstallationSnapshot([
				...(options.marketplaceOwned ? [{
					resource: pluginResource,
					state: { kind: 'installed' as const, target: { kind: 'plugin' as const, uri: plugin.uri } },
				}] : []),
				...(options.marketplaceOwnedServer ? [{
					resource: serverResource,
					state: { kind: 'installed' as const, target: { kind: 'mcp' as const, id: 'slack' } },
				}] : []),
			]));
			override getInstallState(): CustomizationMarketplaceInstallState {
				return installed ? { kind: 'installed', target: { kind: 'copilotConnector', name: 'slack' } } : { kind: 'available' };
			}
			override async install(): Promise<void> {
				operations.push('connect');
				if (options.failInstall) {
					throw new Error('connection failed');
				}
				if (options.changeDuringInstall) {
					definitions.set([new class extends mock<IAgentPluginMcpServerDefinition>() { override readonly name = 'slack'; }()], undefined);
				}
				if (options.requireDuringInstall) {
					policy.set(true, undefined);
				}
				if (options.unrequireDuringInstall) {
					policy.set(undefined, undefined);
				}
				installed = true;
			}
			override async uninstall(resource: ICustomizationMarketplaceResource): Promise<void> {
				operations.push(resource === serverResource ? 'remove marketplace MCP' : 'remove marketplace plugin');
			}
		}());
		instantiationService.stub(IDialogService, new class extends mock<IDialogService>() {
			override async confirm(confirmation: IConfirmation): Promise<IConfirmationResult> {
				confirmations.push(confirmation);
				return { confirmed: options.confirmed ?? true };
			}
			override async error(message: string): Promise<void> { errors.push(message); }
		}());
		instantiationService.stub(INotificationService, upcastPartial<INotificationService>({
			warn: message => warnings.push(String(message)),
		}));
		const contribution = store.add(instantiationService.createInstance(AICustomizationManagementActionsContribution));
		return {
			operations, confirmations, warnings, errors,
			dispose: () => contribution.dispose(),
			run: () => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(AICustomizationManagementCommands.UpgradeToConnector)!.handler(accessor, {
				connectorId: 'slack',
				connectorDisplayName: 'Slack',
				mcpServerNames: ['slack'],
			})),
		};
	}

	test('connects before removing a matching plugin through its marketplace owner and a standalone MCP server', async () => {
		const fixture = setupConnectorUpgrade({ includeServer: true, marketplaceOwned: true });
		await fixture.run();

		assert.deepStrictEqual({
			operations: fixture.operations,
			detail: fixture.confirmations[0].detail,
			warnings: fixture.warnings,
			errors: fixture.errors,
		}, {
			operations: ['connect', 'remove MCP', 'remove marketplace plugin'],
			detail: 'The connector provides managed authentication across surfaces. VS Code will connect it first, then remove 1 matching MCP configuration(s).\n\nVS Code will then uninstall these plugins, including all their components: Slack.',
			warnings: [],
			errors: [],
		});
	});

	test('removes a catalog-installed MCP server through its marketplace installation', async () => {
		const fixture = setupConnectorUpgrade({ includeServer: true, marketplaceOwned: true, marketplaceOwnedServer: true });
		await fixture.run();
		assert.deepStrictEqual(fixture.operations, ['connect', 'remove marketplace MCP', 'remove marketplace plugin']);
	});

	test('preserves the plugin when connector installation fails or is cancelled', async () => {
		for (const options of [{ failInstall: true }, { confirmed: false }]) {
			const fixture = setupConnectorUpgrade(options);
			await fixture.run();
			assert.deepStrictEqual(fixture.operations, options.failInstall ? ['connect'] : []);
			assert.strictEqual(fixture.errors.length, options.failInstall ? 1 : 0);
			fixture.dispose();
		}
	});

	test('preserves a plugin changed or newly required while connecting', async () => {
		for (const options of [{ changeDuringInstall: true }, { requireDuringInstall: true }, { required: true, unrequireDuringInstall: true }]) {
			const fixture = setupConnectorUpgrade(options);
			await fixture.run();
			assert.deepStrictEqual({ operations: fixture.operations, warnings: fixture.warnings.length }, { operations: ['connect'], warnings: 1 });
			fixture.dispose();
		}
	});

	test('explains that a policy-required plugin remains installed', async () => {
		const fixture = setupConnectorUpgrade({ required: true });
		await fixture.run();

		assert.deepStrictEqual({
			detail: fixture.confirmations[0].detail,
			operations: fixture.operations,
			warnings: fixture.warnings.length,
		}, {
			detail: 'The connector provides managed authentication across surfaces. VS Code will connect it first.\n\nYour organization requires these plugins, so VS Code will keep them installed: Slack.',
			operations: ['connect'],
			warnings: 1,
		});
	});

	test('keeps an unrelated plugin that only contains a matching MCP server', async () => {
		const fixture = setupConnectorUpgrade({ additionalMcpPlugin: true });
		await fixture.run();

		assert.deepStrictEqual({
			detail: fixture.confirmations[0].detail,
			operations: fixture.operations,
			warnings: fixture.warnings.length,
		}, {
			detail: 'The connector provides managed authentication across surfaces. VS Code will connect it first.\n\nVS Code will keep these plugins installed because they may include other components or cannot be uninstalled automatically: Team Tools.',
			operations: ['connect'],
			warnings: 1,
		});
	});

	test('Marketplace is not registered as a separate management section', () => {
		assert.strictEqual(aiCustomizationManagementSectionRegistry.getDefault(AICustomizationManagementSection.Marketplace), undefined);
	});

	test('the dialog owns its explicit session binding and releases it on close', () => {
		const first = URI.parse('copilot:/first');
		const second = URI.parse('claude:/second');
		const context = observableValue<IChatSessionContext>(store, { sessionResource: first });
		const harness = store.add(new CustomizationHarnessServiceBase([], 'local', new MockPromptsService(), context));
		const workspaceTargets: (URI | undefined)[] = [];
		const workspace = upcastPartial<IAICustomizationWorkspaceService>({ setActiveSessionResource: resource => workspaceTargets.push(resource) });
		const input = store.add(new AICustomizationManagementEditorInput());
		input.bindSession(first, harness, workspace);
		context.set({ sessionResource: second }, undefined);
		const pinned = harness.activeSessionResource.get();
		input.bindSession(second, harness, workspace);
		const retargeted = harness.activeSessionResource.get();
		context.set({ sessionResource: first }, undefined);
		input.dispose();
		assert.deepStrictEqual({ pinned, retargeted, released: harness.activeSessionResource.get(), workspaceTargets }, {
			pinned: first, retargeted: second, released: first,
			workspaceTargets: [first, undefined, second, undefined],
		});
	});

	test('phone entry points reject before constructing a desktop customization editor', async () => {
		const instantiationService = workbenchInstantiationService({}, store);
		const container = mainWindow.document.createElement('div');
		container.classList.add('phone-layout');
		instantiationService.stub(IWorkbenchLayoutService, upcastPartial<IWorkbenchLayoutService>({ mainContainer: container }));
		instantiationService.stub(IWorkbenchExtensionManagementService, upcastPartial<IWorkbenchExtensionManagementService>({
			onProfileAwareDidInstallExtensions: Event.None,
			onProfileAwareDidUninstallExtension: Event.None,
			onDidChangeProfile: Event.None,
			getInstalled: async () => [],
		}));
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({ lastFocusedWidget: undefined }));
		instantiationService.stub(ICustomizationHarnessService, upcastPartial<ICustomizationHarnessService>({
			getActiveDescriptor: () => ({ id: 'vscode', label: 'VS Code', icon: Codicon.copilot }),
		}));
		instantiationService.stub(IAICustomizationWorkspaceService, upcastPartial<IAICustomizationWorkspaceService>({
			activeProjectLabel: constObservable(undefined),
		}));
		let opened = 0;
		instantiationService.stub(IEditorService, upcastPartial<IEditorService>({
			openEditor: async input => {
				if (input instanceof AICustomizationManagementEditorInput) {
					store.add(input);
				}
				opened++;
				return undefined;
			},
		}));
		store.add(instantiationService.createInstance(AICustomizationManagementActionsContribution));
		for (const id of [
			AICustomizationManagementCommands.OpenEditor,
			AICustomizationManagementCommands.OpenMarketplace,
			AICustomizationManagementCommands.ShowPlugin,
			AICustomizationManagementCommands.GenerateDebugReport,
		]) {
			await assert.rejects(
				async () => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(id)!.handler(accessor)),
				/not available in the phone layout/,
				id,
			);
		}
		assert.strictEqual(opened, 0);
	});

	test('Open Customizations rejects an unavailable target before changing the harness or opening the editor', async () => {
		const instantiationService = workbenchInstantiationService({}, store);
		const rejectedTargets: (URI | undefined)[] = [];
		const effects: string[] = [];
		const stale = URI.parse('vscode-chat-session://local/stale');
		const activeContext = observableValue<IChatSessionContext | undefined>(store, { sessionResource: undefined, labels: { environment: 'Remote Host' } });
		instantiationService.stub(IActiveChatSessionService, { activeContext });
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
			lastFocusedWidget: upcastPartial<IChatWidget>({
				input: upcastPartial<IChatWidget['input']>({}),
				viewModel: upcastPartial<NonNullable<IChatWidget['viewModel']>>({ sessionResource: stale }),
			}),
		}));
		instantiationService.stub(ICustomizationHarnessService, {
			bindSession: () => { effects.push('harness'); return toDisposable(() => { }); },
		});
		instantiationService.stub(IEditorService, { openEditor: async () => { effects.push('editor'); return undefined; } });
		instantiationService.stub(IAICustomizationWorkspaceService, {
			ensureCustomizationTarget: resource => {
				rejectedTargets.push(resource);
				return false;
			},
		});
		const command = CommandsRegistry.getCommand(AICustomizationManagementCommands.OpenEditor)!;
		const explicit = URI.parse('remote-host-copilotcli:/stale');
		for (const target of [undefined, { sessionResource: explicit }]) {
			await instantiationService.invokeFunction(accessor => command.handler(accessor, target));
		}
		const draft = URI.parse('remote-host-copilotcli:/draft');
		activeContext.set({ sessionResource: draft }, undefined);
		await instantiationService.invokeFunction(accessor => command.handler(accessor));
		assert.deepStrictEqual({ effects, rejectedTargets }, { effects: [], rejectedTargets: [undefined, explicit, draft] });
	});

	test('restoring customizations skips the unsupported phone presentation but retains desktop restoration', () => {
		const instantiationService = workbenchInstantiationService({}, store);
		const container = mainWindow.document.createElement('div');
		instantiationService.stub(IWorkbenchLayoutService, upcastPartial<IWorkbenchLayoutService>({ mainContainer: container }));
		const serializer = instantiationService.createInstance(AICustomizationManagementEditorInputSerializer);
		container.classList.add('phone-layout');
		const phone = serializer.deserialize(instantiationService);
		if (phone) {
			store.add(phone);
		}
		container.classList.remove('phone-layout');
		const desktop = serializer.deserialize(instantiationService);
		if (desktop) {
			store.add(desktop);
		}
		assert.deepStrictEqual({ phone: !!phone, desktop: desktop instanceof AICustomizationManagementEditorInput }, { phone: false, desktop: true });
	});

	test('an explicit sessionResource uses its workspace in a different project or an empty editor window', async () => {
		const resource = URI.parse('agent-host-copilot:/selected-session');
		const harnessTargets: URI[] = [];
		const opened: { description: string | undefined; project: string | undefined; root: string | undefined; creationDirectory: string | undefined }[] = [];
		const instantiationService = workbenchInstantiationService({}, store);
		const activeChatSessionService = upcastPartial<IActiveChatSessionService>({ activeContext: constObservable(undefined) });
		instantiationService.stub(IActiveChatSessionService, activeChatSessionService);
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
			lastFocusedWidget: upcastPartial<IChatWidget>({
				input: upcastPartial<IChatWidget['input']>({ pendingDelegationTarget: 'agent-host-claude' }),
				viewModel: upcastPartial<NonNullable<IChatWidget['viewModel']>>({ sessionResource: URI.parse('local:/focused-session') }),
			}),
		}));
		instantiationService.stub(ICustomizationHarnessService, new class extends mock<ICustomizationHarnessService>() {
			override bindSession(target: URI) { harnessTargets.push(target); return toDisposable(() => { }); }
			override getActiveDescriptor() { return { id: 'agent-host-copilot', label: 'Copilot', icon: Codicon.copilot }; }
		}());
		const command = CommandsRegistry.getCommand(AICustomizationManagementCommands.OpenEditor)!;
		for (const windowRoots of [[URI.file('/window-project')], []]) {
			const workspaceService = new AICustomizationWorkspaceService(
				upcastPartial<IWorkspaceContextService>({
					onDidChangeWorkspaceFolders: Event.None,
					getWorkspace: () => testWorkspace(...windowRoots),
				}),
				upcastPartial<ICommandService>({}),
				upcastPartial<IPromptsService>({}),
				upcastPartial<IAgentHostCustomizationService>({
					onDidChangeCustomizations: Event.None,
					getClientWorkingDirectoryUris: target => target.toString() === resource.toString() ? [URI.file('/target-project')] : [],
				}),
				activeChatSessionService,
			);
			instantiationService.stub(IAICustomizationWorkspaceService, workspaceService);
			instantiationService.stub(IEditorService, upcastPartial<IEditorService>({
				openEditor: async input => {
					assert.ok(input instanceof AICustomizationManagementEditorInput);
					store.add(input);
					opened.push({
						description: input.getDescription(),
						project: workspaceService.activeProjectLabel.get(),
						root: workspaceService.getActiveProjectRoot()?.path,
						creationDirectory: resolveWorkspaceTargetDirectory(workspaceService, PromptsType.skill)?.path,
					});
					return undefined;
				},
			}));
			await instantiationService.invokeFunction(accessor => command.handler(accessor, { sessionResource: resource }));
		}
		assert.deepStrictEqual({ harnessTargets, opened }, {
			harnessTargets: [resource, resource],
			opened: Array(2).fill({
				description: '(Copilot · target-project)',
				project: 'target-project',
				root: '/target-project',
				creationDirectory: '/target-project/.agents/skills',
			}),
		});
	});

	test('session workspace hydration updates the target and clearing it restores the window workspace', () => {
		const changed = store.add(new Emitter<void>());
		const resource = URI.parse('remote-devbox-copilot:/selected-session');
		const targetRoot = URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+devbox', path: '/target-project' });
		let roots: readonly URI[] = [];
		const service = new AICustomizationWorkspaceService(
			upcastPartial<IWorkspaceContextService>({
				onDidChangeWorkspaceFolders: Event.None,
				getWorkspace: () => testWorkspace(URI.file('/window-project')),
			}),
			upcastPartial<ICommandService>({}),
			upcastPartial<IPromptsService>({}),
			upcastPartial<IAgentHostCustomizationService>({
				onDidChangeCustomizations: changed.event,
				getClientWorkingDirectoryUris: () => roots,
			}),
			upcastPartial<IActiveChatSessionService>({ activeContext: constObservable(undefined) }),
		);
		const observed: { root: string | undefined; label: string | undefined }[] = [];
		store.add(autorun(reader => {
			observed.push({ root: service.activeProjectRoot.read(reader)?.toString(), label: service.activeProjectLabel.read(reader) });
		}));
		service.setActiveSessionResource(resource);
		roots = [targetRoot];
		changed.fire();
		service.setActiveSessionResource(undefined);
		service.setActiveSessionResource(LocalChatSessionUri.forSession('local'));
		assert.deepStrictEqual(observed, [
			{ root: URI.file('/window-project').toString(), label: 'window-project' },
			{ root: undefined, label: undefined },
			{ root: targetRoot.toString(), label: 'target-project' },
			{ root: URI.file('/window-project').toString(), label: 'window-project' },
		]);
	});

	test('routes deletion of a recorded skill through marketplace uninstall', async () => {
		const uri = URI.file('/workspace/.github/skills/review/SKILL.md');
		const resource: ICustomizationMarketplaceResource = {
			sourceId: 'testSource',
			identifier: 'review',
			displayName: 'Review',
			description: 'Review changes',
			mediaType: CustomizationMarketplaceMediaType.Skill,
			tags: [],
			capabilities: [],
			representativeQueries: [],
		};
		const uninstallCalls: ICustomizationMarketplaceResource[] = [];
		const state: RecordedCustomizationMarketplaceInstallState = { kind: 'installed', target: { kind: 'skill', uri } };
		const installService = new class extends mock<ICustomizationMarketplaceInstallService>() {
			override readonly onDidChange = Event.None;
			override readonly installations = constObservable(createCustomizationMarketplaceInstallationSnapshot([{ resource, state }]));
			override async uninstall(candidate: ICustomizationMarketplaceResource): Promise<void> { uninstallCalls.push(candidate); }
		}();
		const instantiationService = workbenchInstantiationService({}, store);
		instantiationService.stub(ICustomizationMarketplaceInstallService, installService);
		const command = CommandsRegistry.getCommand(DELETE_AI_CUSTOMIZATION_ID);
		assert.ok(command);

		await instantiationService.invokeFunction(accessor => command.handler(accessor, {
			uri,
			name: 'Review',
			promptType: PromptsType.skill,
			storage: PromptsStorage.local,
		}));

		assert.deepStrictEqual(uninstallCalls, [resource]);
	});

	test('keeps Uninstall Plugin visible but disabled for items of a plugin the organization requires', async () => {
		const pluginUri = URI.file('/plugins/handy-commands');
		const removals: string[] = [];
		const plugin = new class extends mock<IAgentPlugin>() {
			override readonly uri = pluginUri;
			override readonly label = 'handy-commands';
			override readonly policyEnablement = constObservable<boolean | undefined>(true);
			override async remove(): Promise<boolean> {
				removals.push(this.label);
				return true;
			}
		}();
		const dialogs: string[] = [];
		const instantiationService = workbenchInstantiationService({}, store);
		instantiationService.stub(IAgentPluginService, new class extends mock<IAgentPluginService>() {
			override readonly plugins = constObservable([plugin]);
		}());
		instantiationService.stub(IDialogService, new class extends mock<IDialogService>() {
			override async info(message: string): Promise<void> { dialogs.push(message); }
			override async confirm(): Promise<IConfirmationResult> {
				dialogs.push('confirm');
				return { confirmed: true };
			}
		}());
		const context = { uri: URI.joinPath(pluginUri, 'commands', 'fix-issue.md'), name: 'fix-issue', promptType: PromptsType.prompt, storage: AICustomizationSources.plugin };
		for (const id of [DELETE_AI_CUSTOMIZATION_ID, 'aiCustomizationManagement.uninstallPlugin']) {
			await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(id)!.handler(accessor, context));
		}
		const menuItems = (required: boolean) => {
			const values: Record<string, string | boolean> = {
				[AI_CUSTOMIZATION_ITEM_STORAGE_KEY]: AICustomizationSources.plugin,
				[AI_CUSTOMIZATION_ITEM_PLUGIN_URI_KEY]: pluginUri.toString(),
				[AI_CUSTOMIZATION_ITEM_PLUGIN_REQUIRED_KEY]: required,
			};
			const itemContext = { getValue: <T>(key: string) => values[key] as T };
			return MenuRegistry.getMenuItems(AICustomizationManagementItemMenuId)
				.filter(isIMenuItem)
				.filter(item => item.command.id === 'aiCustomizationManagement.uninstallPlugin' && item.when?.evaluate(itemContext))
				.map(item => ({ group: item.group, enabled: item.command.precondition?.evaluate(itemContext) ?? true, tooltip: item.command.tooltip }));
		};

		assert.deepStrictEqual({ dialogs, removals, unmanaged: menuItems(false), required: menuItems(true) }, {
			dialogs: ['This plugin is managed by your organization.', 'This plugin is managed by your organization.'],
			removals: [],
			unmanaged: [
				{ group: 'inline', enabled: true, tooltip: undefined },
				{ group: '4_modify', enabled: true, tooltip: undefined },
			],
			required: [
				{ group: 'inline', enabled: false, tooltip: 'This plugin is managed by your organization.' },
				{ group: '4_modify', enabled: false, tooltip: undefined },
			],
		});
	});

	test('isolates synthetic items from extension-contributed item actions', () => {
		const disposables = store.add(new DisposableStore());
		disposables.add(MenuRegistry.appendMenuItem(AICustomizationManagementItemMenuId, {
			command: {
				id: 'test.extensionContributedAction',
				title: 'Extension Action',
			},
		}));

		const syntheticUri = toAgentHostUri(
			URI.from({ scheme: AGENT_BUILTIN_CUSTOMIZATION_SCHEME, path: '/skill/code-review' }),
			'remote'
		);
		const selectedMenuId = getAICustomizationManagementItemMenuId(syntheticUri);
		const syntheticActionIds = MenuRegistry.getMenuItems(selectedMenuId)
			.filter(isIMenuItem)
			.map(item => item.command.id);
		const regularActionIds = MenuRegistry.getMenuItems(AICustomizationManagementItemMenuId)
			.filter(isIMenuItem)
			.map(item => item.command.id);

		assert.deepStrictEqual({
			usesSyntheticMenu: selectedMenuId === AICustomizationManagementSyntheticItemMenuId,
			syntheticFileActions: syntheticActionIds.filter(id => fileActionIds.has(id)),
			syntheticExtensionActions: syntheticActionIds.filter(id => id === 'test.extensionContributedAction'),
			regularHasFileActions: [...fileActionIds].every(id => regularActionIds.includes(id)),
			readableUsesExtensibleMenu: getAICustomizationManagementItemMenuId(URI.file('/workspace/SKILL.md')) === AICustomizationManagementItemMenuId,
		}, {
			usesSyntheticMenu: true,
			syntheticFileActions: [],
			syntheticExtensionActions: [],
			regularHasFileActions: true,
			readableUsesExtensibleMenu: true,
		});
	});
});
