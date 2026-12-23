/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { Action2, MenuId, MenuItemAction, MenuRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { ContextKeyExpr, ContextKeyExpression, IContextKey, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { AICustomizationManagementEditor } from '../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationManagementEditor.js';
import { AICustomizationManagementEditorInput } from '../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationManagementEditorInput.js';
import { assertAICustomizationManagementSupported } from '../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationManagement.js';
import { IWorkbenchLayoutService } from '../../../../workbench/services/layout/browser/layoutService.js';
import { IsPhoneLayoutContext, SessionIdContext } from '../../../../workbench/contrib/sessions/common/contextkeys.js';
import { isCopilotCliSessionType } from '../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostToolSetEnablementService.js';
import { IActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { autorun } from '../../../../base/common/observable.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { AICustomizationManagementSection, IAICustomizationWorkspaceService } from '../../../../workbench/contrib/chat/common/aiCustomizationWorkspaceService.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ICustomizationHarnessService } from '../../../../workbench/contrib/chat/common/customizationHarnessService.js';
import { ISession } from '../../../../workbench/services/sessions/common/session.js';
import { IActiveChatSessionService } from '../../../../workbench/contrib/chat/common/activeChatSessionService.js';
import { SessionType } from '../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { AICustomizationMcpServerCountService, IAICustomizationMcpServerCountService } from '../../../../workbench/contrib/sessions/browser/customizationMcpServerCount.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IOpenAICustomizationsCommandOptions, OPEN_AI_CUSTOMIZATIONS_COMMAND_ID } from '../../../../workbench/contrib/sessions/browser/customizationsConstants.js';
import { ICustomizationItemConfig, CUSTOMIZATION_ITEMS } from '../../../../workbench/contrib/sessions/browser/customizationItems.js';
import { ChatAgentLocation } from '../../../../workbench/contrib/chat/common/constants.js';
import { ChatCustomizationsInChatInputContext } from '../../../../workbench/contrib/chat/common/customizationsLocation.js';
import { ChatCustomizationsActionViewItem, ChatCustomizationsHover } from '../../../../workbench/contrib/chat/browser/aiCustomization/chatCustomizationsHover.js';
import { observeVisibleSectionsBadge } from '../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationSectionBadges.js';
import { ICustomizationMigrationService } from '../../../../workbench/contrib/chat/common/promptSyntax/service/customizationMigrationService.js';
import { getIgnoredCustomizationMigrationGroups } from '../../../../workbench/contrib/chat/browser/aiCustomization/customizationMigrationIgnoredGroups.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { getChatSessionType } from '../../../../workbench/contrib/chat/common/model/chatUri.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { CustomizationsPanelAvailableContext, OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID } from '../../customizationsPanel/common/customizationsPanelConstants.js';

/**
 * Per-section context key indicating whether the active harness exposes
 * the section. Driven by `IHarnessDescriptor.hiddenSections` and consumed
 * by the precondition of each customization command.
 */
function customizationSectionVisibleKey(section: string): string {
	return `sessionsCustomizationSectionVisible.${section}`;
}

/**
 * Offers a customization item, and its command, if any, where AI features are
 * enabled and the active harness exposes the item's section.
 */
function customizationItemWhen(config: ICustomizationItemConfig, section: string): ContextKeyExpression | undefined {
	const sectionVisibleWhen = ContextKeyExpr.has(customizationSectionVisibleKey(section));
	return ContextKeyExpr.and(ChatContextKeys.enabled, IsPhoneLayoutContext.negate(), sectionVisibleWhen, config.when);
}

const CUSTOMIZATION_TARGET_AVAILABLE = ContextKeyExpr.has(SessionIdContext.key);
const CUSTOMIZATION_TARGET_REQUIRED = localize('customizationsTargetRequired', "Choose a workspace or a chat before managing customizations.");

async function openCustomizationOverviewPage(editorService: IEditorService, harnessService: ICustomizationHarnessService, activeChatSessionService: IActiveChatSessionService, workspaceService: IAICustomizationWorkspaceService, options?: IOpenAICustomizationsCommandOptions, targetResource?: URI): Promise<void> {
	const resource = targetResource ?? activeChatSessionService.activeContext.get()?.sessionResource;
	if (workspaceService.ensureCustomizationTarget?.(resource) === false) {
		return;
	}
	const input = AICustomizationManagementEditorInput.getOrCreate();
	input.bindSession(resource ?? harnessService.activeSessionResource.get(), harnessService, workspaceService);
	const targetLabels = workspaceService.activeTargetLabels?.get();
	input.setTargetLabels(
		targetLabels?.harness ?? harnessService.getActiveDescriptor().label,
		targetLabels?.workspace ?? workspaceService.activeProjectLabel.get(),
		targetLabels?.environment,
	);
	const pane = await editorService.openEditor(input, { pinned: true });
	if (pane instanceof AICustomizationManagementEditor) {
		if (options?.migration) {
			await pane.startCustomizationMigration();
		} else {
			pane.showWelcomePage();
		}
	}
}

async function openCustomizationSectionPage(editorService: IEditorService, harnessService: ICustomizationHarnessService, activeChatSessionService: IActiveChatSessionService, workspaceService: IAICustomizationWorkspaceService, section: typeof AICustomizationManagementSection[keyof typeof AICustomizationManagementSection]): Promise<void> {
	const resource = activeChatSessionService.activeContext.get()?.sessionResource;
	if (workspaceService.ensureCustomizationTarget?.(resource) === false) {
		return;
	}
	const input = AICustomizationManagementEditorInput.getOrCreate();
	input.bindSession(resource ?? harnessService.activeSessionResource.get(), harnessService, workspaceService);
	const targetLabels = workspaceService.activeTargetLabels?.get();
	input.setTargetLabels(
		targetLabels?.harness ?? harnessService.getActiveDescriptor().label,
		targetLabels?.workspace ?? workspaceService.activeProjectLabel.get(),
		targetLabels?.environment,
	);
	const pane = await editorService.openEditor(input, { pinned: true });
	if (pane instanceof AICustomizationManagementEditor) {
		pane.selectSectionById(section);
	}
}

class SessionsCustomizationsActionViewItemFactory {
	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) { }

	create(action: MenuItemAction, options: IActionViewItemOptions): ChatCustomizationsActionViewItem {
		return this.instantiationService.createInstance(
			ChatCustomizationsActionViewItem, action, { ...options, disabledReason: CUSTOMIZATION_TARGET_REQUIRED },
			this.instantiationService.createInstance(ChatCustomizationsHover),
			'chatInput', undefined, this.instantiationService.invokeFunction(observeVisibleSectionsBadge),
		);
	}
}

// --- Register actions and view items --- //

export class CustomizationsToolbarContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsCustomizationsToolbar';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@ICustomizationHarnessService harnessService: ICustomizationHarnessService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();

		const openCustomizations = 'sessions.openCustomizationsAtLocation';
		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: openCustomizations,
					title: localize('customizationsEntryPoint', "Customizations"),
					precondition: ContextKeyExpr.and(ChatContextKeys.enabled, IsPhoneLayoutContext.negate(), CUSTOMIZATION_TARGET_AVAILABLE),
				});
			}
			async run(accessor: ServicesAccessor, context?: unknown): Promise<void> {
				const layoutService = accessor.get(IWorkbenchLayoutService);
				assertAICustomizationManagementSupported(layoutService);
				const activeChatSessionService = accessor.get(IActiveChatSessionService);
				const editorService = accessor.get(IEditorService);
				const harnessService = accessor.get(ICustomizationHarnessService);
				const workspaceService = accessor.get(IAICustomizationWorkspaceService);
				const hover = accessor.get(IInstantiationService).createInstance(ChatCustomizationsHover);
				const explicitResource = hover.getExplicitSessionResource(context);
				if (workspaceService.ensureCustomizationTarget?.(explicitResource) === false) {
					return;
				}
				const resource = explicitResource ?? activeChatSessionService.activeContext.get()?.sessionResource;
				if (!resource) {
					throw new Error(CUSTOMIZATION_TARGET_REQUIRED);
				}
				const ignored = getIgnoredCustomizationMigrationGroups(accessor.get(IStorageService), getChatSessionType(resource), activeChatSessionService.getContext(resource)?.projectRoot);
				const hint = await accessor.get(ICustomizationMigrationService).computeMigrationHint(resource, CancellationToken.None, ignored);
				assertAICustomizationManagementSupported(layoutService);
				await openCustomizationOverviewPage(editorService, harnessService, activeChatSessionService, workspaceService, { migration: !!hint }, resource);
			}
		}));
		const chatInputWhen = ContextKeyExpr.and(ChatContextKeys.location.isEqualTo(ChatAgentLocation.Chat), ChatContextKeys.inQuickChat.negate(), ChatContextKeys.currentlyEditing.negate());
		this._register(MenuRegistry.appendMenuItem(MenuId.ChatExecute, {
			command: {
				id: openCustomizations,
				title: localize('customizationsEntryPoint', "Customizations"),
				icon: Codicon.extensions,
				precondition: CUSTOMIZATION_TARGET_AVAILABLE,
			},
			group: 'navigation',
			order: -12,
			// Where the Customizations panel can open, the chat input button opens it instead (registered below).
			when: ContextKeyExpr.and(ChatContextKeys.enabled, IsPhoneLayoutContext.negate(), ChatCustomizationsInChatInputContext, chatInputWhen, CustomizationsPanelAvailableContext.negate()),
		}));
		this._register(actionViewItemService.register(MenuId.ChatExecute, openCustomizations, (action, options, scopedInstantiationService) => action instanceof MenuItemAction
			? scopedInstantiationService.createInstance(SessionsCustomizationsActionViewItemFactory).create(action, options)
			: undefined, undefined));
		this._register(MenuRegistry.appendMenuItem(MenuId.ChatExecute, {
			command: {
				id: OPEN_CUSTOMIZATIONS_PANEL_COMMAND_ID,
				title: localize('mcpServersPanelEntryPoint', "MCP Servers"),
				icon: Codicon.tools,
			},
			group: 'navigation',
			order: -12,
			when: ContextKeyExpr.and(ChatContextKeys.enabled, ChatCustomizationsInChatInputContext, chatInputWhen, CustomizationsPanelAvailableContext),
		}));

		// Per-section visibility context keys, kept in sync with the active
		// harness's `hiddenSections`. Each customization command is gated on
		// its key so that harnesses (e.g. Claude, AHP) which don't support a
		// customization type don't offer it.
		const visibilityKeys = new Map<string, IContextKey<boolean>>();
		for (const config of CUSTOMIZATION_ITEMS) {
			if (!config.section) {
				continue;
			}
			const key = new RawContextKey<boolean>(customizationSectionVisibleKey(config.section), true).bindTo(contextKeyService);
			visibilityKeys.set(config.section, key);
		}
		this._register(autorun(reader => {
			const activeHarness = harnessService.activeHarness.read(reader);
			harnessService.availableHarnesses.read(reader);
			const descriptor = harnessService.getActiveDescriptor();
			const hidden = new Set(descriptor.hiddenSections ?? []);
			for (const config of CUSTOMIZATION_ITEMS) {
				if (!config.section) {
					continue;
				}
				const supported = config.section === AICustomizationManagementSection.HarnessSettings
					? activeHarness === SessionType.AgentHostCodex
					: config.section === AICustomizationManagementSection.Canvases
						? isCopilotCliSessionType(activeHarness)
						: true;
				visibilityKeys.get(config.section)!.set(!hidden.has(config.section) && supported);
			}
		}));

		// Command enablement context keys, kept in sync with where the item is offered.
		for (const config of CUSTOMIZATION_ITEMS) {
			const enablementContextKey = config.command?.enablementContextKey;
			if (!config.section || !enablementContextKey) {
				continue;
			}
			const when = ContextKeyExpr.and(customizationItemWhen(config, config.section), CUSTOMIZATION_TARGET_AVAILABLE);
			const whenKeys = new Set(when?.keys());
			const enabled = new RawContextKey<boolean>(enablementContextKey, false).bindTo(contextKeyService);
			const update = () => enabled.set(!when || contextKeyService.contextMatchesRules(when));
			update();
			this._register(contextKeyService.onDidChangeContext(e => {
				if (e.affectsSome(whenKeys)) {
					update();
				}
			}));
		}

		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({
					id: OPEN_AI_CUSTOMIZATIONS_COMMAND_ID,
					title: localize('overview', "Overview"),
					precondition: ContextKeyExpr.and(ChatContextKeys.enabled, IsPhoneLayoutContext.negate(), CUSTOMIZATION_TARGET_AVAILABLE),
				});
			}
			async run(accessor: ServicesAccessor, options?: IOpenAICustomizationsCommandOptions): Promise<void> {
				assertAICustomizationManagementSupported(accessor.get(IWorkbenchLayoutService));
				await openCustomizationOverviewPage(
					accessor.get(IEditorService),
					accessor.get(ICustomizationHarnessService),
					accessor.get(IActiveChatSessionService),
					accessor.get(IAICustomizationWorkspaceService),
					options,
				);
			}
		}));

		for (const config of CUSTOMIZATION_ITEMS) {
			if (!config.section) {
				continue;
			}
			const section = config.section;
			const combinedWhen = customizationItemWhen(config, section);

			this._register(registerAction2(class extends Action2 {
				constructor() {
					super(config.command ? {
						id: config.id,
						title: config.command.title,
						category: config.command.category,
						f1: true,
						// Its keybinding is registered on load, below.
						precondition: ContextKeyExpr.and(combinedWhen, CUSTOMIZATION_TARGET_AVAILABLE),
					} : {
						id: config.id,
						title: config.label,
						precondition: ContextKeyExpr.and(combinedWhen, CUSTOMIZATION_TARGET_AVAILABLE),
					});
				}
				async run(accessor: ServicesAccessor): Promise<void> {
					assertAICustomizationManagementSupported(accessor.get(IWorkbenchLayoutService));
					const editorService = accessor.get(IEditorService);
					const harnessService = accessor.get(ICustomizationHarnessService);
					await openCustomizationSectionPage(editorService, harnessService, accessor.get(IActiveChatSessionService), accessor.get(IAICustomizationWorkspaceService), section);
				}
			}));
		}
	}
}

registerSingleton(IAICustomizationMcpServerCountService, AICustomizationMcpServerCountService, InstantiationType.Delayed);

// Registered on load rather than with the toolbar's commands: the keybinding service
// does not pick up keybindings registered after it first resolves keybindings.
for (const config of CUSTOMIZATION_ITEMS) {
	if (config.section && config.command?.keybinding) {
		const enablementContextKey = config.command.enablementContextKey;
		KeybindingsRegistry.registerKeybindingRule({
			id: config.id,
			primary: config.command.keybinding,
			weight: KeybindingWeight.WorkbenchContrib,
			// Where the item is offered, like the command's precondition.
			when: enablementContextKey ? ContextKeyExpr.has(enablementContextKey) : ContextKeyExpr.and(customizationItemWhen(config, config.section), CUSTOMIZATION_TARGET_AVAILABLE),
		});
	}
}

registerWorkbenchContribution2(CustomizationsToolbarContribution.ID, CustomizationsToolbarContribution, WorkbenchPhase.AfterRestored);

/**
 * Returns the harness id that matches a given session, or `undefined` if no
 * harness is registered for it.
 *
 * The session's `resource.scheme` is the per-host harness id (e.g. local AHP
 * uses `agent-host-${provider}` and remote AHP uses `remote-${authority}-${provider}`),
 * while {@link ISession.sessionType} is the agent provider name shared across
 * hosts (e.g. `copilotcli`). Lookup therefore prefers the resource scheme so
 * that an AHP remote session selects its remote harness rather than the local
 * harness with the same `sessionType`. The `sessionType` is kept as a fallback
 * for harnesses whose id matches it directly.
 */
export function findHarnessIdForSession(session: ISession | undefined, harnessService: ICustomizationHarnessService): string | undefined {
	if (!session) {
		return undefined;
	}
	const schemeId = session.resource.scheme;
	if (harnessService.findHarnessById(schemeId)) {
		return schemeId;
	}
	if (harnessService.findHarnessById(session.sessionType)) {
		return session.sessionType;
	}
	return undefined;
}
