/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { ArtifactAutomationOption, ArtifactRun, isArtifactOptionEnabled, isArtifactRunSettled } from '../../../artifactIntegrations/common/artifactIntegration.js';
import type { ArtifactIntegrationState, ArtifactIntegrationStore, ArtifactStoredBinding } from '../../../artifactIntegrations/common/artifactIntegrationStore.js';
import { ILogService } from '../../../log/common/log.js';
import { gitHubPullRequestArtifactIntegrationId, gitHubPullRequestArtifactOptions } from '../../common/githubPullRequestArtifact.js';
import type { IAgentHostArtifactAutomationChangedReport, IAgentHostArtifactRunSettledReport } from '../agentHostTelemetryReporter.js';

/** Action IDs of the built-in GitHub pull request integration, which are reported as they are. */
const gitHubPullRequestActionIds: ReadonlySet<string> = new Set(['addressReviews', 'fixCI', 'resolveConflicts', 'markReady', 'merge', 'enqueue']);
const gitHubPullRequestOptionIds: ReadonlySet<string> = new Set(gitHubPullRequestArtifactOptions.map(option => option.id));

export interface IArtifactIntegrationTelemetryReporter {
	artifactRunSettled(report: IAgentHostArtifactRunSettledReport): void;
	artifactAutomationChanged(report: IAgentHostArtifactAutomationChangedReport): void;
}

/**
 * Reports, from the host's artifact integration ledger, every run that finishes and every change of an Autopilot rule.
 * Each run is reported once, when it first finishes: reconciling an interrupted run can reopen it, and runs that had
 * finished before this process loaded the ledger are not reported again. Only the built-in GitHub pull request
 * integration's IDs are reported; other integrations, which can be defined by extensions, report `other`.
 */
export class ArtifactIntegrationTelemetry extends Disposable {
	constructor(
		ledger: Pick<ArtifactIntegrationStore, 'state' | 'initialize'>,
		reporter: IArtifactIntegrationTelemetryReporter,
		getProvider: (session: string) => string | undefined,
		logService: ILogService,
	) {
		super();
		ledger.initialize().then(() => {
			if (this._store.isDisposed) {
				return;
			}
			let previous: ArtifactIntegrationState | undefined;
			const reportedRuns = new Set(ledger.state.get().runs.filter(isArtifactRunSettled).map(run => run.id));
			this._register(autorun(reader => {
				const state = ledger.state.read(reader);
				if (previous) {
					reportChanges(previous, state, reportedRuns, reporter, getProvider);
				}
				previous = state;
			}));
		}, error => logService.warn('[ArtifactIntegrations] Artifact integration telemetry is unavailable because the ledger could not be loaded', error));
	}
}

function reportChanges(previous: ArtifactIntegrationState, state: ArtifactIntegrationState, reportedRuns: Set<string>, reporter: IArtifactIntegrationTelemetryReporter, getProvider: (session: string) => string | undefined): void {
	const previousBindings = new Map(previous.bindings.map(binding => [binding.id, binding]));
	for (const binding of state.bindings) {
		const before = previousBindings.get(binding.id);
		for (const option of binding.options) {
			const oldValue = before ? valueOf(before, option) : option.defaultValue;
			const newValue = valueOf(binding, option);
			if (oldValue === newValue) {
				continue;
			}
			const enabled = isArtifactOptionEnabled(option, newValue);
			reporter.artifactAutomationChanged({
				provider: getProvider(binding.session),
				session: binding.session,
				integration: integrationName(binding.integrationId),
				option: optionName(binding.integrationId, option.id),
				value: typeof newValue === 'boolean' ? (newValue ? 'on' : 'off') : modeName(binding.integrationId, option, newValue),
				enabled,
				cause: changeCause(before, binding, option.id, enabled),
			});
		}
	}

	const sessions = new Map(state.bindings.map(binding => [binding.id, binding.session]));
	const runIds = new Set<string>();
	for (const run of state.runs) {
		runIds.add(run.id);
		if (!isArtifactRunSettled(run) || reportedRuns.has(run.id)) {
			continue;
		}
		reportedRuns.add(run.id);
		const session = sessions.get(run.bindingId);
		if (session) {
			reporter.artifactRunSettled(toRunReport(run, session, getProvider(session)));
		}
	}
	// A run pruned from the ledger never returns.
	for (const id of reportedRuns) {
		if (!runIds.has(id)) {
			reportedRuns.delete(id);
		}
	}
}

function toRunReport(run: ArtifactRun, session: string, provider: string | undefined): IAgentHostArtifactRunSettledReport {
	return {
		provider,
		session,
		integration: integrationName(run.integrationId),
		action: run.integrationId === gitHubPullRequestArtifactIntegrationId && gitHubPullRequestActionIds.has(run.actionId) ? run.actionId : 'other',
		option: run.optionId === undefined ? 'none' : optionName(run.integrationId, run.optionId),
		source: run.source,
		requestedBy: run.source === 'manual' ? run.requestedBy?.kind ?? 'user' : 'none',
		outcome: run.state as IAgentHostArtifactRunSettledReport['outcome'],
		dispatched: run.dispatched,
		indeterminate: run.indeterminate === true,
		isRetry: run.retryOf !== undefined,
		durationMs: Math.max(0, run.updatedAt - run.createdAt),
	};
}

function valueOf(binding: ArtifactStoredBinding, option: ArtifactAutomationOption): boolean | string {
	return binding.configuration.values[option.id] ?? option.defaultValue;
}

function changeCause(before: ArtifactStoredBinding | undefined, binding: ArtifactStoredBinding, optionId: string, enabled: boolean): IAgentHostArtifactAutomationChangedReport['cause'] {
	const configuration = binding.configuration;
	if (enabled) {
		return configuration.grants?.[optionId]?.kind ?? 'unknown';
	}
	const disablement = configuration.disablements[optionId];
	if (disablement && !before?.configuration.disablements[optionId]) {
		return disablement.attempts > 0 ? 'attemptLimit' : 'integration';
	}
	return configuration.disabledBy?.[optionId]?.kind ?? 'unknown';
}

function integrationName(integrationId: string): string {
	return integrationId === gitHubPullRequestArtifactIntegrationId ? integrationId : 'other';
}

function optionName(integrationId: string, optionId: string): string {
	return integrationId === gitHubPullRequestArtifactIntegrationId && gitHubPullRequestOptionIds.has(optionId) ? optionId : 'other';
}

function modeName(integrationId: string, option: ArtifactAutomationOption, value: string): string {
	return integrationId === gitHubPullRequestArtifactIntegrationId && gitHubPullRequestOptionIds.has(option.id) && option.kind === 'enum' && option.choices.some(choice => choice.value === value) ? value : 'other';
}
