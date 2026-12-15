/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { escapeIcons } from '../../../../../../base/common/iconLabels.js';
import { Disposable, DisposableStore, toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../nls.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { readSessionPolicyHelperRevision, sanitizePolicyHelperState, toSafeHttpsUrl, type IPolicyHelperDiagnostic, type IPolicyHelperState } from '../../../../../../platform/agentHost/common/meta/agentPolicyHelperMeta.js';
import { type IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { type SessionState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { logUnconfiguredSettingExperimentTrigger } from '../../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { PolicyHelperNoticeEnabledSettingId } from '../../copilotPolicyHelperConfiguration.js';
import { ChatInputNotificationActionKind, ChatInputNotificationSeverity, IChatInputNotificationService, type IChatInputNotificationAction } from '../../widget/input/chatInputNotificationService.js';

/** How many helper links a Policy Helper notice offers as buttons. */
const MAX_POLICY_HELPER_HELP_LINKS = 3;
/** Upper bound on rendered multi-diagnostic description text (in Unicode code points). */
const MAX_DESCRIPTION_LENGTH = 1500;

interface ITrackedSession {
	readonly sessionResource: URI;
	readonly backendSession: URI;
	readonly store: DisposableStore;
	provider: string | undefined;
	revision: string | undefined;
	fetchGeneration: number;
	fetchingRevision: string | undefined;
	fetchedRevision: string | undefined;
	state: IPolicyHelperState;
	renderedRevision: string | undefined;
	isRechecking: boolean;
	recheckGeneration: number;
}

/**
 * Shows Policy Helper failures and diagnostics for local Copilot sessions above
 * the chat input. The agent host keeps helper text and URLs off AHP session
 * metadata: `_meta` carries only an opaque revision marker, and this class
 * fetches the sanitized failure and diagnostics over the local management
 * channel when the feature flag is enabled and the marker changes.
 */
export class AgentHostPolicyHelperNotification extends Disposable {
	private readonly _trackers = new Map<string, ITrackedSession[]>();
	private readonly _recheckCommandId = `_chat.agentHost.recheckPolicyHelper.${generateUuid()}`;

	constructor(
		@IChatInputNotificationService private readonly _notificationService: IChatInputNotificationService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
	) {
		super();

		this._register(CommandsRegistry.registerCommand(this._recheckCommandId, (_accessor, sessionResource: unknown) => {
			if (URI.isUri(sessionResource)) {
				return this._recheckSession(sessionResource);
			}
			return undefined;
		}));

		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(PolicyHelperNoticeEnabledSettingId)) {
				this._handleEnabledChanged();
			}
		}));
	}

	override dispose(): void {
		const trackers = [...this._trackers.values()].flat();
		this._trackers.clear();
		for (const tracker of trackers) {
			tracker.fetchGeneration++;
			tracker.recheckGeneration++;
			tracker.isRechecking = false;
			tracker.fetchingRevision = undefined;
			this._notificationService.deleteNotification(this._notificationId(tracker.sessionResource));
			tracker.store.dispose();
		}
		super.dispose();
	}

	/**
	 * @param sessionResource The chat session resource that shows the notice.
	 * @param backendSession The agent host session URI used to fetch Policy Helper state.
	 */
	trackSession(sessionResource: URI, backendSession: URI, subscription: IAgentSubscription<SessionState>): IDisposable {
		const sessionKey = sessionResource.toString();
		const store = new DisposableStore();
		const tracker: ITrackedSession = {
			sessionResource,
			backendSession,
			store,
			provider: undefined,
			revision: undefined,
			fetchGeneration: 0,
			fetchingRevision: undefined,
			fetchedRevision: undefined,
			state: { diagnostics: [], canRecheck: false },
			renderedRevision: undefined,
			isRechecking: false,
			recheckGeneration: 0,
		};

		let list = this._trackers.get(sessionKey);
		if (!list) {
			list = [];
			this._trackers.set(sessionKey, list);
		}
		list.push(tracker);

		const applySessionState = (state: SessionState | Error | undefined) => {
			const sessionState = state && !(state instanceof Error) ? state : undefined;
			const revision = sessionState ? readSessionPolicyHelperRevision(sessionState) : undefined;
			tracker.provider = sessionState?.provider;
			if (revision === tracker.revision) {
				// Retry if an earlier IPC fetch for this revision failed and left it uncached.
				if (revision && tracker.fetchedRevision !== revision && this._isActiveTracker(sessionKey, tracker)) {
					this._syncTracker(tracker);
				}
				return;
			}
			tracker.fetchGeneration++;
			tracker.recheckGeneration++;
			tracker.isRechecking = false;
			tracker.revision = revision;
			tracker.fetchingRevision = undefined;
			tracker.fetchedRevision = undefined;
			tracker.state = { diagnostics: [], canRecheck: false };
			if (revision) {
				logUnconfiguredSettingExperimentTrigger(this._telemetryService, this._configurationService, PolicyHelperNoticeEnabledSettingId);
			}
			if (this._isActiveTracker(sessionKey, tracker)) {
				this._syncTracker(tracker);
			}
		};

		store.add(subscription.onDidChange(applySessionState));
		if (subscription.onDidError) {
			store.add(subscription.onDidError(error => applySessionState(error)));
		}
		applySessionState(subscription.value);
		if (tracker.revision === undefined && this._isActiveTracker(sessionKey, tracker)) {
			this._syncTracker(tracker);
		}
		store.add(toDisposable(() => {
			tracker.fetchGeneration++;
			tracker.recheckGeneration++;
			tracker.isRechecking = false;
			tracker.fetchingRevision = undefined;
			const current = this._trackers.get(sessionKey);
			if (!current) {
				return;
			}
			const index = current.indexOf(tracker);
			if (index === -1) {
				return;
			}
			const wasActive = index === current.length - 1;
			current.splice(index, 1);
			if (current.length === 0) {
				this._trackers.delete(sessionKey);
				this._notificationService.deleteNotification(this._notificationId(sessionResource));
			} else if (wasActive) {
				const remaining = current[current.length - 1];
				remaining.renderedRevision = undefined;
				this._syncTracker(remaining);
			}
		}));
		return store;
	}

	private _isEnabled(): boolean {
		return this._configurationService.getValue<boolean>(PolicyHelperNoticeEnabledSettingId) !== false;
	}

	private _isActiveTracker(sessionKey: string, tracker: ITrackedSession): boolean {
		const list = this._trackers.get(sessionKey);
		return !!list && list[list.length - 1] === tracker;
	}

	private _handleEnabledChanged(): void {
		const enabled = this._isEnabled();
		for (const trackers of this._trackers.values()) {
			if (!enabled) {
				for (const tracker of trackers) {
					tracker.fetchGeneration++;
					tracker.recheckGeneration++;
					tracker.isRechecking = false;
					tracker.fetchingRevision = undefined;
					tracker.fetchedRevision = undefined;
					tracker.state = { diagnostics: [], canRecheck: false };
					tracker.renderedRevision = undefined;
				}
				const active = trackers[trackers.length - 1];
				if (active) {
					this._notificationService.deleteNotification(this._notificationId(active.sessionResource));
				}
			} else {
				const active = trackers[trackers.length - 1];
				if (active) {
					this._syncTracker(active);
				}
			}
		}
	}

	private _syncTracker(tracker: ITrackedSession): void {
		const id = this._notificationId(tracker.sessionResource);
		if (!this._isEnabled() || !tracker.revision || !tracker.provider) {
			tracker.renderedRevision = undefined;
			this._notificationService.deleteNotification(id);
			return;
		}
		if (tracker.fetchedRevision === tracker.revision) {
			this._renderNotification(tracker);
			return;
		}
		if (tracker.fetchingRevision === tracker.revision) {
			return;
		}
		tracker.renderedRevision = undefined;
		this._notificationService.deleteNotification(id);
		void this._fetchState(tracker, tracker.provider, tracker.revision);
	}

	private async _fetchState(tracker: ITrackedSession, provider: string, revision: string): Promise<void> {
		const generation = ++tracker.fetchGeneration;
		tracker.fetchingRevision = revision;
		let result: unknown;
		let succeeded = false;
		try {
			result = await this._agentHostService.getPolicyHelperState?.(provider, tracker.backendSession);
			succeeded = true;
		} catch {
			result = undefined;
		}
		if (tracker.store.isDisposed || tracker.fetchGeneration !== generation || tracker.revision !== revision || !this._isEnabled()) {
			return;
		}
		tracker.fetchingRevision = undefined;
		if (!succeeded) {
			if (this._isActiveTracker(tracker.sessionResource.toString(), tracker)) {
				tracker.renderedRevision = undefined;
				this._notificationService.deleteNotification(this._notificationId(tracker.sessionResource));
			}
			return;
		}
		tracker.fetchedRevision = revision;
		tracker.state = sanitizePolicyHelperState(result);
		if (this._isActiveTracker(tracker.sessionResource.toString(), tracker)) {
			this._renderNotification(tracker);
		}
	}

	private async _recheckSession(sessionResource: URI): Promise<void> {
		const sessionKey = sessionResource.toString();
		const list = this._trackers.get(sessionKey);
		const tracker = list?.[list.length - 1];
		if (!tracker || !this._isEnabled() || !tracker.provider || !tracker.revision || tracker.fetchedRevision !== tracker.revision || !tracker.state.canRecheck || tracker.isRechecking) {
			return;
		}
		if (!this._agentHostService.recheckPolicyHelper) {
			return;
		}

		const provider = tracker.provider;
		const revision = tracker.revision;
		const generation = ++tracker.recheckGeneration;
		tracker.isRechecking = true;
		this._renderNotification(tracker, true);

		try {
			await this._agentHostService.recheckPolicyHelper(provider, tracker.backendSession);
		} catch {
			// Keep the active notice intact and re-enable Recheck below.
		}

		if (tracker.store.isDisposed || tracker.recheckGeneration !== generation || tracker.revision !== revision || !this._isEnabled()) {
			return;
		}
		tracker.isRechecking = false;
		if (this._isActiveTracker(sessionKey, tracker) && tracker.fetchedRevision === revision) {
			this._renderNotification(tracker, true);
		}
	}

	private _renderNotification(tracker: ITrackedSession, inPlace = false): void {
		const id = this._notificationId(tracker.sessionResource);
		const { failure, diagnostics, canRecheck } = tracker.state;
		if ((!failure && diagnostics.length === 0) || !this._isEnabled()) {
			tracker.renderedRevision = undefined;
			this._notificationService.deleteNotification(id);
			return;
		}
		if (!inPlace && tracker.renderedRevision === tracker.fetchedRevision) {
			return;
		}
		tracker.renderedRevision = tracker.fetchedRevision;

		const recheck = canRecheck && this._agentHostService.recheckPolicyHelper
			? { commandId: this._recheckCommandId, sessionResource: tracker.sessionResource, disabled: tracker.isRechecking }
			: undefined;
		const actions = buildPolicyHelperActions(failure?.helpUrl, diagnostics, recheck);
		const setOptions = inPlace ? { inPlace: true } : undefined;

		if (failure) {
			const isWarning = failure.level === 'warning';
			const baseDescription = isWarning
				? localize('policyHelperFailure.warningDescription', "Managed policy could not be refreshed. Continuing with the current setup.")
				: localize('policyHelperFailure.errorDescription', "Customization is locked until managed policy can be confirmed.");
			const description = diagnostics.length > 0
				? truncateText(`${baseDescription} \u00b7 ${formatDiagnosticsSummary(diagnostics)}`, MAX_DESCRIPTION_LENGTH)
				: baseDescription;
			this._notificationService.setNotification({
				id,
				telemetryId: 'copilot.policyHelperFailure',
				severity: isWarning ? ChatInputNotificationSeverity.Warning : ChatInputNotificationSeverity.Error,
				message: isWarning
					? localize('policyHelperFailure.warning', "Warning")
					: localize('policyHelperFailure.error', "Managed policy could not be determined"),
				description,
				actions,
				dismissible: false,
				autoDismissOnMessage: false,
				sessionResources: [tracker.sessionResource],
			}, setOptions);
			return;
		}

		// Helper text is plain text: pass strings so nothing is rendered as Markdown.
		const singleDiagnostic = diagnostics.length === 1 ? diagnostics[0] : undefined;
		this._notificationService.setNotification({
			id,
			telemetryId: 'copilot.policyHelperDiagnostics',
			severity: diagnostics.some(entry => entry.severity === 'warning') ? ChatInputNotificationSeverity.Warning : ChatInputNotificationSeverity.Info,
			message: singleDiagnostic ? singleDiagnostic.message : localize('policyHelperDiagnostics.count', "Managed policy reported {0} messages", diagnostics.length),
			description: singleDiagnostic
				? (singleDiagnostic.remediation ? truncateText(singleDiagnostic.remediation, MAX_DESCRIPTION_LENGTH) : undefined)
				: truncateText(formatDiagnosticsSummary(diagnostics), MAX_DESCRIPTION_LENGTH),
			actions,
			dismissible: true,
			autoDismissOnMessage: false,
			sessionResources: [tracker.sessionResource],
		}, setOptions);
	}

	private _notificationId(sessionResource: URI): string {
		return `copilot.policyHelper.${sessionResource.toString()}`;
	}
}

interface IHelpLinkCandidate {
	readonly url: string;
	readonly baseLabel: string;
	readonly ariaBaseLabel: string;
}

interface IRecheckActionOptions {
	readonly commandId: string;
	readonly sessionResource: URI;
	readonly disabled: boolean;
}

function buildPolicyHelperActions(failureHelpUrl: string | undefined, diagnostics: readonly IPolicyHelperDiagnostic[], recheck?: IRecheckActionOptions): IChatInputNotificationAction[] {
	const defaultLabel = localize('policyHelper.learnMore', "Learn More");
	const candidates: IHelpLinkCandidate[] = [];
	const seenUrls = new Set<string>();

	const addCandidate = (rawUrl: string | undefined, rawLabel: string | undefined) => {
		if (candidates.length >= MAX_POLICY_HELPER_HELP_LINKS) {
			return;
		}
		const url = toSafeHttpsUrl(rawUrl);
		if (!url || seenUrls.has(url)) {
			return;
		}
		seenUrls.add(url);
		candidates.push({
			url,
			// Notification buttons enable icon syntax; escape helper text so `$(...)` stays literal.
			baseLabel: rawLabel ? escapeIcons(rawLabel) : defaultLabel,
			ariaBaseLabel: rawLabel || defaultLabel,
		});
	};

	addCandidate(failureHelpUrl, undefined);
	for (const entry of diagnostics) {
		addCandidate(entry.helpLink?.url, entry.helpLink?.label);
	}

	const baseLabelCounts = new Map<string, number>();
	for (const candidate of candidates) {
		baseLabelCounts.set(candidate.baseLabel, (baseLabelCounts.get(candidate.baseLabel) ?? 0) + 1);
	}

	const withDisambiguator = (label: string, suffix: string | number) =>
		localize({ key: 'policyHelper.learnMoreDisambiguated', comment: ['{0} is the link label and {1} is a hostname or 1-based number used to disambiguate duplicate link labels.'] }, "{0} ({1})", label, suffix);

	const labelsWithHost = candidates.map(candidate => {
		if ((baseLabelCounts.get(candidate.baseLabel) ?? 0) <= 1) {
			return { label: candidate.baseLabel, ariaLabel: candidate.ariaBaseLabel };
		}
		const host = new URL(candidate.url).hostname;
		return {
			label: withDisambiguator(candidate.baseLabel, host),
			ariaLabel: withDisambiguator(candidate.ariaBaseLabel, host),
		};
	});

	const finalLabelCounts = new Map<string, number>();
	for (const entry of labelsWithHost) {
		finalLabelCounts.set(entry.label, (finalLabelCounts.get(entry.label) ?? 0) + 1);
	}

	const labelIndices = new Map<string, number>();
	const useSecondaryLinkStyle = !!recheck || candidates.length > 1;
	const actions: IChatInputNotificationAction[] = candidates.map((candidate, index) => {
		const entry = labelsWithHost[index];
		let label = entry.label;
		let ariaLabel = entry.ariaLabel;
		if ((finalLabelCounts.get(entry.label) ?? 0) > 1) {
			const nextIndex = (labelIndices.get(entry.label) ?? 0) + 1;
			labelIndices.set(entry.label, nextIndex);
			label = withDisambiguator(entry.label, nextIndex);
			ariaLabel = withDisambiguator(entry.ariaLabel, nextIndex);
		}
		return {
			kind: ChatInputNotificationActionKind.Command,
			label,
			...(ariaLabel !== label ? { ariaLabel } : {}),
			tooltip: candidate.url,
			keepOpen: true,
			...(useSecondaryLinkStyle ? { primary: false, outlined: true } : {}),
			commandId: 'vscode.open',
			commandArgs: [candidate.url],
		};
	});

	if (recheck) {
		actions.push({
			kind: ChatInputNotificationActionKind.Command,
			label: localize('policyHelper.recheck', "Recheck Policy"),
			primary: true,
			keepOpen: true,
			disabled: recheck.disabled,
			commandId: recheck.commandId,
			commandArgs: [recheck.sessionResource],
			telemetryActionId: 'copilot.policyHelper.recheck',
		});
	}

	return actions;
}

function formatDiagnosticsSummary(diagnostics: readonly IPolicyHelperDiagnostic[]): string {
	return diagnostics.map(entry => entry.remediation ? `${entry.message} ${entry.remediation}` : entry.message).join(' \u00b7 ');
}

function truncateText(text: string, maxLength: number): string {
	const codePoints = Array.from(text);
	return codePoints.length > maxLength ? `${codePoints.slice(0, maxLength - 1).join('')}\u2026` : text;
}
