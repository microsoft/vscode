/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap, DisposableStore, toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { readSessionPolicyHelperDiagnosticsRevision, sanitizePolicyHelperDiagnostics, toSafeHttpsUrl, type IPolicyHelperDiagnostic } from '../../../../../../platform/agentHost/common/meta/agentPolicyHelperDiagnosticsMeta.js';
import { readSessionPolicyHelperFailure, type ISessionPolicyHelperFailure } from '../../../../../../platform/agentHost/common/meta/agentPolicyHelperFailureMeta.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { type IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { type SessionState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { PolicyHelperNoticeEnabledSettingId } from '../../copilotPolicyHelperConfiguration.js';
import { ChatInputNotificationActionKind, ChatInputNotificationSeverity, IChatInputNotificationService, type IChatInputNotificationAction } from '../../widget/input/chatInputNotificationService.js';

/** How many helper links a diagnostics notice offers as buttons. */
const MAX_DIAGNOSTIC_ACTIONS = 3;

interface ISessionDiagnostics {
	/** Marker revision whose diagnostics are shown or being fetched. */
	revision: string | undefined;
	diagnostics: readonly IPolicyHelperDiagnostic[];
}

/**
 * Shows the Policy Helper failure that the agent host projects into a session's
 * metadata: a warning when the session continues without the helper's settings,
 * an error when customization is locked. Also shows the helper's diagnostics,
 * which the host keeps off protocol state: session metadata only carries a
 * text-free revision marker, and this class fetches the text over the local
 * management channel when the marker changes.
 */
export class AgentHostPolicyHelperNotification extends Disposable {
	private readonly _trackedSessions = this._register(new DisposableMap<string>());
	private readonly _failures = new ResourceMap<ISessionPolicyHelperFailure>();
	private readonly _diagnostics = new ResourceMap<ISessionDiagnostics>();

	constructor(
		@IChatInputNotificationService private readonly _notificationService: IChatInputNotificationService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
	) {
		super();

		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(PolicyHelperNoticeEnabledSettingId)) {
				for (const sessionResource of this._failures.keys()) {
					this._updateNotification(sessionResource);
				}
				for (const sessionResource of this._diagnostics.keys()) {
					this._updateDiagnosticsNotification(sessionResource);
				}
			}
		}));
	}

	/**
	 * @param sessionResource The chat session resource that shows the notices.
	 * @param backendSession The agent host session URI used to fetch diagnostics.
	 */
	trackSession(sessionResource: URI, backendSession: URI, subscription: IAgentSubscription<SessionState>): IDisposable {
		const key = sessionResource.toString();
		const store = new DisposableStore();
		this._trackedSessions.set(key, store);
		const diagnostics: ISessionDiagnostics = { revision: undefined, diagnostics: [] };
		this._diagnostics.set(sessionResource, diagnostics);
		const update = (state: SessionState | Error | undefined) => {
			const sessionState = state && !(state instanceof Error) ? state : undefined;
			const failure = sessionState ? readSessionPolicyHelperFailure(sessionState) : undefined;
			if (failure) {
				this._failures.set(sessionResource, failure);
			} else {
				this._failures.delete(sessionResource);
			}
			this._updateNotification(sessionResource);

			const revision = sessionState ? readSessionPolicyHelperDiagnosticsRevision(sessionState) : undefined;
			if (revision === diagnostics.revision) {
				return;
			}
			diagnostics.revision = revision;
			diagnostics.diagnostics = [];
			this._updateDiagnosticsNotification(sessionResource);
			if (revision && sessionState) {
				this._fetchDiagnostics(sessionResource, backendSession, sessionState.provider, revision, diagnostics, store);
			}
		};
		store.add(subscription.onDidChange(update));
		update(subscription.value);
		store.add(toDisposable(() => {
			this._failures.delete(sessionResource);
			if (this._diagnostics.get(sessionResource) === diagnostics) {
				this._diagnostics.delete(sessionResource);
			}
			this._notificationService.deleteNotification(this._notificationId(sessionResource));
			this._notificationService.deleteNotification(this._diagnosticsNotificationId(sessionResource));
		}));
		return toDisposable(() => this._trackedSessions.deleteAndDispose(key));
	}

	private async _fetchDiagnostics(sessionResource: URI, backendSession: URI, provider: string, revision: string, diagnostics: ISessionDiagnostics, store: DisposableStore): Promise<void> {
		let result: unknown;
		try {
			result = await this._agentHostService.getPolicyHelperDiagnostics?.(provider, backendSession);
		} catch {
			result = undefined;
		}
		if (store.isDisposed || diagnostics.revision !== revision) {
			return;
		}
		diagnostics.diagnostics = sanitizePolicyHelperDiagnostics(result);
		this._updateDiagnosticsNotification(sessionResource);
	}

	private _updateNotification(sessionResource: URI): void {
		const failure = this._failures.get(sessionResource);
		if (!failure || !this._configurationService.getValue<boolean>(PolicyHelperNoticeEnabledSettingId)) {
			this._notificationService.deleteNotification(this._notificationId(sessionResource));
			return;
		}

		const isWarning = failure.level === 'warning';
		const actions: IChatInputNotificationAction[] = failure.helpUrl ? [{
			kind: ChatInputNotificationActionKind.Command,
			label: localize('policyHelperFailure.learnMore', "Learn More"),
			commandId: 'vscode.open',
			commandArgs: [URI.parse(failure.helpUrl)],
		}] : [];
		this._notificationService.setNotification({
			id: this._notificationId(sessionResource),
			telemetryId: 'copilot.policyHelperFailure',
			severity: isWarning ? ChatInputNotificationSeverity.Warning : ChatInputNotificationSeverity.Error,
			message: isWarning
				? localize('policyHelperFailure.warning', "Warning")
				: localize('policyHelperFailure.error', "Managed policy could not be determined"),
			description: isWarning
				? localize('policyHelperFailure.warningDescription', "Managed policy could not be refreshed. Continuing with the current setup.")
				: localize('policyHelperFailure.errorDescription', "Customization is locked until the policy helper succeeds."),
			actions,
			dismissible: false,
			autoDismissOnMessage: false,
			sessionResources: [sessionResource],
		});
	}

	private _notificationId(sessionResource: URI): string {
		return `copilot.policyHelperFailure.${sessionResource.toString()}`;
	}

	private _updateDiagnosticsNotification(sessionResource: URI): void {
		const entries = this._diagnostics.get(sessionResource)?.diagnostics ?? [];
		if (!entries.length || !this._configurationService.getValue<boolean>(PolicyHelperNoticeEnabledSettingId)) {
			this._notificationService.deleteNotification(this._diagnosticsNotificationId(sessionResource));
			return;
		}

		const actions: IChatInputNotificationAction[] = [];
		const seenUrls = new Set<string>();
		for (const entry of entries) {
			const url = toSafeHttpsUrl(entry.helpLink?.url);
			if (!url || seenUrls.has(url)) {
				continue;
			}
			seenUrls.add(url);
			actions.push({
				kind: ChatInputNotificationActionKind.Command,
				label: entry.helpLink?.label ?? localize('policyHelperDiagnostics.learnMore', "Learn More"),
				commandId: 'vscode.open',
				commandArgs: [URI.parse(url)],
			});
			if (actions.length === MAX_DIAGNOSTIC_ACTIONS) {
				break;
			}
		}

		// Helper text is plain text: pass strings so nothing is rendered as Markdown.
		const single = entries.length === 1 ? entries[0] : undefined;
		this._notificationService.setNotification({
			id: this._diagnosticsNotificationId(sessionResource),
			telemetryId: 'copilot.policyHelperDiagnostics',
			severity: entries.some(entry => entry.severity === 'warning') ? ChatInputNotificationSeverity.Warning : ChatInputNotificationSeverity.Info,
			message: single ? single.message : localize('policyHelperDiagnostics.count', "Managed policy reported {0} messages", entries.length),
			description: single
				? single.remediation
				: entries.map(entry => entry.remediation ? `${entry.message} ${entry.remediation}` : entry.message).join('\n'),
			actions,
			dismissible: false,
			autoDismissOnMessage: false,
			sessionResources: [sessionResource],
		});
	}

	private _diagnosticsNotificationId(sessionResource: URI): string {
		return `copilot.policyHelperDiagnostics.${sessionResource.toString()}`;
	}
}
