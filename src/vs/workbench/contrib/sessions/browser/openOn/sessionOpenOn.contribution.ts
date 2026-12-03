/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createCommandUri, IMarkdownString, MarkdownString } from '../../../../../base/common/htmlContent.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { timeout } from '../../../../../base/common/async.js';
import { getErrorMessage } from '../../../../../base/common/errors.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { runOnChange } from '../../../../../base/common/observable.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService, LOCAL_AGENT_HOST_SCHEME_PREFIX } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { getAgentHostSessionResource } from '../../../../../platform/agentHost/common/agentHostSessionIdentity.js';
import { AgentHostOpenOnWebAndMobileSettingId, IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { CLOUD_SANDBOX_TASK_SCHEME, cloudSandboxTaskMobileUrl, cloudSandboxTaskResource, cloudSandboxTaskWebUrl, environmentSessionTaskWebUrl, getCloudSandboxTaskId, ICloudSandboxApiService } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { GitHubEnvironmentsAvailableContext, GitHubEnvironmentsEnabledSettingId, IMissionControlAvailabilityService, IMissionControlSharingService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { Action2, ISubmenuItem, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IsWebContext } from '../../../../../platform/contextkey/common/contextkeys.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { ActiveEditorContext, IsPhoneLayoutContext, RemoteNameContext, ResourceContextKey } from '../../../../common/contextkeys.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { isMarshalledAgentSessionContext } from '../../../chat/browser/agentSessions/agentSessionsModel.js';
import { ContinueOnPhoneDialog } from '../../../chat/browser/continueOnPhone/continueOnPhoneDialog.js';
import { ChatInputNotificationSeverity, IChatInputNotification, IChatInputNotificationService } from '../../../chat/browser/widget/input/chatInputNotificationService.js';
import { ChatEditorInput } from '../../../chat/browser/widgetHosts/editor/chatEditorInput.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import { getAgentsWebSessionLink } from '../../common/agentsWebLink.js';
import { SessionHasWebUrlContext, SessionIsCreatedContext, SessionItemIsMultiSelectionContext, SessionProviderIdContext } from '../../common/contextkeys.js';
import { SHARE_THIS_COMPUTER_COMMAND_ID } from '../../common/sessionCommands.js';
import { Menus, SessionHeaderMenus } from '../menus.js';
import { ISessionsService } from '../sessionsService.js';

export const OPEN_SESSION_ON_WEB_COMMAND_ID = 'sessions.openOnWeb';
export const OPEN_SESSION_ON_MOBILE_COMMAND_ID = 'sessions.openOnMobile';
const OPEN_ON_NOTIFICATION_ID = 'cloudSession.openOnWebAndMobile';

const OpenOnEnabledContext = ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.has(`config.${AgentHostOpenOnWebAndMobileSettingId}`));

/** Whether the sessions of this computer's agent host can be continued elsewhere, by sharing this computer as a GitHub environment. */
const LocalSessionsContext = ContextKeyExpr.and(
	IsWebContext.negate(),
	// A remote window's own agent host runs on the remote, not this computer.
	RemoteNameContext.isEqualTo(''),
	GitHubEnvironmentsAvailableContext,
	ContextKeyExpr.equals(`config.${GitHubEnvironmentsEnabledSettingId}`, true),
	ContextKeyExpr.equals(`config.${RemoteAgentHostsEnabledSettingId}`, true),
);
const LocalAgentHostSchemePattern = new RegExp(`^${LOCAL_AGENT_HOST_SCHEME_PREFIX}.`);

/** A session that can be continued on the web and in GitHub Mobile. */
export type IOpenOnTarget = {
	/** A cloud task. */
	readonly kind: 'cloud';
	/** The resource that identifies the session on every machine, such as `cloud-sandbox-task:/<taskId>`. */
	readonly sessionResource: URI;
	/** The session's GitHub task page, which GitHub Mobile opens in the app. */
	readonly webUrl: URI;
} | {
	/** A session of this computer's agent host, continued through this computer shared as a GitHub environment. */
	readonly kind: 'local';
	/** The session's resource, such as `agent-host-copilotcli:/<id>`. */
	readonly sessionResource: URI;
};

function fromCloudTask(resource: URI): IOpenOnTarget | undefined {
	const taskId = getCloudSandboxTaskId(resource);
	return taskId !== undefined ? { kind: 'cloud', sessionResource: cloudSandboxTaskResource(taskId), webUrl: cloudSandboxTaskWebUrl(taskId) } : undefined;
}

function fromLocalSession(resource: URI): IOpenOnTarget | undefined {
	return LocalAgentHostSchemePattern.test(resource.scheme) ? { kind: 'local', sessionResource: getAgentHostSessionResource(resource) } : undefined;
}

function fromResource(resource: URI): IOpenOnTarget | undefined {
	return fromCloudTask(resource) ?? fromLocalSession(resource);
}

function isSession(thing: unknown): thing is ISession {
	return typeof thing === 'object' && thing !== null && URI.isUri((thing as ISession).resource) && typeof (thing as ISession).sessionId === 'string';
}

/**
 * The session a Continue on action targets, from what its menu passes: the sessions of a sessions list row or a session
 * header, the item of the Agent Sessions list, the resource of a chat editor, or the resource a chat link names.
 */
export function resolveOpenOnTarget(arg: unknown): IOpenOnTarget | undefined {
	if (Array.isArray(arg)) {
		return arg.length === 1 ? resolveOpenOnTarget(arg[0]) : undefined;
	}
	if (isMarshalledAgentSessionContext(arg)) {
		return arg.sessions.length <= 1 ? fromResource(arg.session.resource) : undefined;
	}
	if (isSession(arg)) {
		const webUrl = arg.webUrl?.get();
		if (webUrl) {
			return { kind: 'cloud', sessionResource: arg.resource, webUrl };
		}
		return arg.providerId === LOCAL_AGENT_HOST_PROVIDER_ID ? fromLocalSession(arg.resource) : undefined;
	}
	if (URI.isUri(arg)) {
		return fromResource(arg);
	}
	if (typeof arg === 'string') {
		try {
			return fromResource(URI.parse(arg, true));
		} catch {
			return undefined;
		}
	}
	return undefined;
}

function resolveTarget(accessor: ServicesAccessor, arg: unknown): IOpenOnTarget | undefined {
	// A session header's toolbar passes its session; without one, the active pane's session is the target.
	return resolveOpenOnTarget(arg ?? accessor.get(ISessionsService).activePane.get()?.session.get());
}

/** How the sessions of this computer's agent host can be continued elsewhere. */
type LocalSessionsState = 'unavailable' | 'notShared' | 'shared';

function getLocalSessionsState(availabilityService: IMissionControlAvailabilityService, sharingService: IMissionControlSharingService, configurationService: IConfigurationService, workbenchEnvironmentService: IWorkbenchEnvironmentService): LocalSessionsState {
	// Matches LocalSessionsContext.
	if (isWeb || workbenchEnvironmentService.remoteAuthority || availabilityService.available.get() !== true
		|| configurationService.getValue<boolean>(GitHubEnvironmentsEnabledSettingId) !== true || configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId) !== true) {
		return 'unavailable';
	}
	return sharingService.state.get() === 'enabled' ? 'shared' : 'notShared';
}

/**
 * The GitHub environment of this computer, after asking to share it as one if it isn't yet, or `undefined` if it isn't
 * shared. `justShared` tells whether its sessions may not have reached GitHub yet.
 */
async function getSharedEnvironment(accessor: ServicesAccessor): Promise<{ readonly environmentId: string; readonly justShared: boolean } | undefined> {
	const agentHostService = accessor.get(IAgentHostService);
	const sharingService = accessor.get(IMissionControlSharingService);
	const commandService = accessor.get(ICommandService);
	const justShared = sharingService.state.get() !== 'enabled';
	if (justShared && !await commandService.executeCommand<boolean>(SHARE_THIS_COMPUTER_COMMAND_ID)) {
		return undefined;
	}
	// The agent host knows its current registration, also right after sharing, when inventories may still name a previous one.
	for (let attempt = 0; attempt < 20 && sharingService.state.get() === 'enabled'; attempt++) {
		const environmentId = await agentHostService.getMissionControlEnvironmentId?.();
		if (environmentId) {
			return { environmentId, justShared };
		}
		await timeout(500);
	}
	return undefined;
}

// The sessions list disables single-session actions for a multi-selection; its key is set only for its rows.
const singleSessionPrecondition = SessionItemIsMultiSelectionContext.negate();

registerAction2(class OpenSessionOnWebAction extends Action2 {
	constructor() {
		super({
			id: OPEN_SESSION_ON_WEB_COMMAND_ID,
			title: localize2('openSessionOnWeb', "Web"),
			precondition: singleSessionPrecondition,
			menu: {
				id: Menus.SessionOpenOn,
				group: 'navigation',
				order: 1,
				// The web app already shows the session.
				when: IsWebContext.negate(),
			},
		});
	}

	override async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
		const target = resolveTarget(accessor, arg);
		if (!target) {
			return;
		}
		const openerService = accessor.get(IOpenerService);
		const quality = accessor.get(IProductService).quality;
		if (target.kind === 'cloud') {
			await openerService.open(getAgentsWebSessionLink(target.sessionResource, quality), { openExternal: true });
			return;
		}
		const environment = await getSharedEnvironment(accessor);
		if (environment) {
			await openerService.open(getAgentsWebSessionLink(target.sessionResource, quality, environment.environmentId), { openExternal: true });
		}
	}
});

registerAction2(class OpenSessionOnMobileAction extends Action2 {
	constructor() {
		super({
			id: OPEN_SESSION_ON_MOBILE_COMMAND_ID,
			title: localize2('openSessionOnMobile', "Mobile"),
			precondition: singleSessionPrecondition,
			menu: {
				id: Menus.SessionOpenOn,
				group: 'navigation',
				order: 2,
				// A phone continues the session where it is.
				when: IsPhoneLayoutContext.negate(),
			},
		});
	}

	override async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
		const target = resolveTarget(accessor, arg);
		if (!target) {
			return;
		}
		const instantiationService = accessor.get(IInstantiationService);
		let webUrl: URI | undefined;
		if (target.kind === 'cloud') {
			webUrl = target.webUrl;
		} else {
			const connectionsService = accessor.get(IAgentHostConnectionsService);
			const apiService = accessor.get(ICloudSandboxApiService);
			const notificationService = accessor.get(INotificationService);
			const identity = connectionsService.resolveSessionResourceIdentity(target.sessionResource);
			const environment = identity?.connectionAuthority === AMBIENT_AGENT_HOST_AUTHORITY ? await getSharedEnvironment(accessor) : undefined;
			if (!identity || !environment) {
				return;
			}
			try {
				// A session reaches GitHub shortly after this computer is shared.
				for (let attempt = environment.justShared ? 5 : 1; attempt > 0 && !webUrl; attempt--) {
					const task = await apiService.findEnvironmentSessionTask(environment.environmentId, identity.backendSession.toString(), CancellationToken.None);
					if (task) {
						webUrl = environmentSessionTaskWebUrl(task);
					} else if (attempt > 1) {
						await timeout(2000);
					}
				}
			} catch (error) {
				notificationService.error(localize('openSessionOnMobile.failed', "Couldn't prepare the session for GitHub Mobile: {0}", getErrorMessage(error)));
				return;
			}
			if (!webUrl) {
				notificationService.info(localize('openSessionOnMobile.notOnGitHub', "This session isn't on GitHub yet. Try again after its next message."));
				return;
			}
		}
		const dialog = instantiationService.createInstance(ContinueOnPhoneDialog, { url: cloudSandboxTaskMobileUrl(webUrl) });
		try {
			await dialog.show();
		} finally {
			dialog.dispose();
		}
	}
});

const continueOnTitle = localize2('continueOn', "Continue on");
const LocalSessionItemContext = ContextKeyExpr.and(SessionProviderIdContext.isEqualTo(LOCAL_AGENT_HOST_PROVIDER_ID), LocalSessionsContext);
MenuRegistry.appendMenuItems([
	{
		id: Menus.SessionItemContextMenu,
		item: { submenu: Menus.SessionOpenOn, title: continueOnTitle, group: 'navigation', order: 2, when: ContextKeyExpr.and(OpenOnEnabledContext, ContextKeyExpr.or(SessionHasWebUrlContext, LocalSessionItemContext)) },
	},
	...SessionHeaderMenus.map((id): { id: MenuId; item: ISubmenuItem } => ({
		id,
		// Next to Open in Window.
		item: { submenu: Menus.SessionOpenOn, title: continueOnTitle, group: 'secondary/4_pin', order: 15, when: ContextKeyExpr.and(OpenOnEnabledContext, ContextKeyExpr.or(SessionHasWebUrlContext, LocalSessionItemContext), SessionIsCreatedContext) },
	})),
	{
		id: MenuId.AgentSessionsContext,
		// Like Rename, hidden for a multi-selection of the Agent Sessions list.
		item: {
			submenu: Menus.SessionOpenOn, title: continueOnTitle, group: 'navigation', order: 4, when: ContextKeyExpr.and(OpenOnEnabledContext, ChatContextKeys.hasMultipleAgentSessionsSelected.negate(), ContextKeyExpr.or(
				ChatContextKeys.agentSessionType.isEqualTo(CLOUD_SANDBOX_TASK_SCHEME),
				ContextKeyExpr.and(ContextKeyExpr.regex(ChatContextKeys.agentSessionType.key, LocalAgentHostSchemePattern), LocalSessionsContext),
			))
		},
	},
	{
		id: MenuId.EditorTitle,
		item: {
			submenu: Menus.SessionOpenOn, title: continueOnTitle, group: '3_open', order: 5, when: ContextKeyExpr.and(OpenOnEnabledContext, ActiveEditorContext.isEqualTo(ChatEditorInput.EditorID), ContextKeyExpr.or(
				ResourceContextKey.Scheme.isEqualTo(CLOUD_SANDBOX_TASK_SCHEME),
				ContextKeyExpr.and(ContextKeyExpr.regex(ResourceContextKey.Scheme.key, LocalAgentHostSchemePattern), LocalSessionsContext),
			))
		},
	},
]);

export interface IOpenOnNotificationOptions {
	/** Whether Continue on is enabled. */
	readonly isEnabled: () => boolean;
	/** How the sessions of this computer's agent host can be continued elsewhere. */
	readonly localSessions: () => LocalSessionsState;
	/** Whether to offer the web, which a web page already is. */
	readonly offerWeb?: boolean;
}

/**
 * The line in the transcript of a cloud session or a session of this computer, under its first request, with links that
 * continue the session on the web and in GitHub Mobile. Before them, it offers to share this computer if it has to be.
 */
export function createOpenOnNotification({ isEnabled, localSessions, offerWeb = !isWeb }: IOpenOnNotificationOptions): IChatInputNotification {
	return {
		id: OPEN_ON_NOTIFICATION_ID,
		placement: 'transcript',
		telemetryId: OPEN_ON_NOTIFICATION_ID,
		severity: ChatInputNotificationSeverity.Info,
		plain: true,
		message: offerWeb
			? localize('openOnNotification.webAndMobile', "Also available on web and mobile.")
			: localize('openOnNotification.mobile', "Also available on mobile."),
		description: undefined,
		actions: [],
		when: context => {
			const target = context.sessionResource && fromResource(context.sessionResource);
			return isEnabled() && !!target && (target.kind === 'cloud' || localSessions() !== 'unavailable');
		},
		resolveBody: context => {
			const target = fromResource(context.sessionResource!)!;
			return target.kind === 'local' && localSessions() === 'notShared'
				? { description: getShareDescription(target.sessionResource), actions: [] }
				: { description: getOpenOnDescription(target.sessionResource, offerWeb), actions: [] };
		},
		dismissible: false,
		autoDismissOnMessage: false,
	};
}

function getOpenOnDescription(sessionResource: URI, offerWeb: boolean): IMarkdownString {
	const mobile = createCommandUri(OPEN_SESSION_ON_MOBILE_COMMAND_ID, sessionResource.toString()).toString();
	const value = offerWeb
		? localize({ key: 'openOnNotification.webAndMobileLinks', comment: ['{Locked="]({0})"}', '{Locked="]({1})"}'] }, "Also available on [web]({0}) and [mobile]({1}).", createCommandUri(OPEN_SESSION_ON_WEB_COMMAND_ID, sessionResource.toString()).toString(), mobile)
		: localize({ key: 'openOnNotification.mobileLink', comment: ['{Locked="]({0})"}'] }, "Also available on [mobile]({0}).", mobile);
	return new MarkdownString(value, { isTrusted: { enabledCommands: [OPEN_SESSION_ON_WEB_COMMAND_ID, OPEN_SESSION_ON_MOBILE_COMMAND_ID] } });
}

function getShareDescription(sessionResource: URI): IMarkdownString {
	const value = localize({ key: 'openOnNotification.shareLinks', comment: ['{Locked="]({0})"}', '{Locked="]({1})"}', '{Locked="]({2})"}'] },
		"[Share this computer]({0}) to also continue on [web]({1}) and [mobile]({2}).",
		createCommandUri(SHARE_THIS_COMPUTER_COMMAND_ID).toString(),
		createCommandUri(OPEN_SESSION_ON_WEB_COMMAND_ID, sessionResource.toString()).toString(),
		createCommandUri(OPEN_SESSION_ON_MOBILE_COMMAND_ID, sessionResource.toString()).toString());
	return new MarkdownString(value, { isTrusted: { enabledCommands: [SHARE_THIS_COMPUTER_COMMAND_ID, OPEN_SESSION_ON_WEB_COMMAND_ID, OPEN_SESSION_ON_MOBILE_COMMAND_ID] } });
}

class OpenOnNotificationContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.openOnNotification';

	constructor(
		@IChatInputNotificationService notificationService: IChatInputNotificationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IMissionControlAvailabilityService availabilityService: IMissionControlAvailabilityService,
		@IMissionControlSharingService sharingService: IMissionControlSharingService,
		@IWorkbenchEnvironmentService workbenchEnvironmentService: IWorkbenchEnvironmentService,
	) {
		super();
		notificationService.setNotification(createOpenOnNotification({
			isEnabled: () => configurationService.getValue<boolean>(AgentHostOpenOnWebAndMobileSettingId) === true,
			localSessions: () => getLocalSessionsState(availabilityService, sharingService, configurationService, workbenchEnvironmentService),
		}));
		this._register(toDisposable(() => notificationService.deleteNotification(OPEN_ON_NOTIFICATION_ID)));
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AgentHostOpenOnWebAndMobileSettingId) || e.affectsConfiguration(GitHubEnvironmentsEnabledSettingId) || e.affectsConfiguration(RemoteAgentHostsEnabledSettingId)) {
				notificationService.refresh();
			}
		}));
		// Only this computer's agent host can be shared, from a desktop window that isn't connected to a remote.
		if (!isWeb && !workbenchEnvironmentService.remoteAuthority) {
			this._register(runOnChange(sharingService.state, () => notificationService.refresh()));
			this._register(runOnChange(availabilityService.available, () => notificationService.refresh()));
		}
	}
}

registerWorkbenchContribution2(OpenOnNotificationContribution.ID, OpenOnNotificationContribution, WorkbenchPhase.AfterRestored);
