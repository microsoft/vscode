/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, IntervalTimer, raceTimeout } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, IObservable, ISettableObservable, observableFromEvent, observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService, TELEMETRY_OLD_SETTING_ID, TELEMETRY_SETTING_ID, TelemetryLevel } from '../../../../platform/telemetry/common/telemetry.js';
import { IChatEntitlementService } from '../../../services/chat/common/chatEntitlementService.js';
import { ILifecycleService, LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import { IAiEditTelemetryService } from '../../editTelemetry/browser/telemetry/aiEditTelemetry/aiEditTelemetryService.js';
import { IAiToolSnapshotCollector, IAiToolUsageObservations, IAiToolUsageProfile, IAiToolUsageService } from '../common/aiToolUsage.js';
import { AiToolUsageTelemetryClassification, AiToolUsageTelemetryEvent, classifyAiToolUsage, toAiToolUsageTelemetryEvent, toCopilotPlan } from '../common/aiToolUsageClassifier.js';
import { AiToolUsagePeriod } from '../common/aiToolUsagePeriod.js';
import { ExtensionCollector, ScmCollector, WorkspaceConfigCollector } from './aiToolUsageCollectors.js';
import { DiffViewObserver, ExternalChangeObserver, TerminalAgentObserver } from './aiToolUsageObservers.js';

const PROFILE_STORAGE_KEY = 'aiToolUsage.profile';

const STARTUP_SNAPSHOT_DELAY = 2 * 60 * 1000;
const FIRST_REPORT_CHECK_DELAY = 5 * 60 * 1000;
const REPORT_CHECK_INTERVAL = 60 * 60 * 1000;
const COLLECTOR_TIMEOUT = 30 * 1000;

export const AI_TOOL_USAGE_TELEMETRY_EVENT = 'aiToolUsage.profile';

export class AiToolUsageService extends Disposable implements IAiToolUsageService {

	declare readonly _serviceBrand: undefined;

	private readonly _profile: ISettableObservable<IAiToolUsageProfile | undefined>;
	readonly profile: IObservable<IAiToolUsageProfile | undefined>;

	private readonly _period: AiToolUsagePeriod;
	private readonly _collectors = new Set<IAiToolSnapshotCollector>();
	private _isReporting = false;

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IStorageService private readonly _storageService: IStorageService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IChatEntitlementService private readonly _chatEntitlementService: IChatEntitlementService,
		@IAiEditTelemetryService aiEditTelemetryService: IAiEditTelemetryService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@ILogService private readonly _logService: ILogService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();

		this._profile = observableValue<IAiToolUsageProfile | undefined>(this, this._readStoredProfile());
		this.profile = this._profile;

		this._period = this._register(instantiationService.createInstance(AiToolUsagePeriod, () => Date.now()));
		this._collectors.add(instantiationService.createInstance(WorkspaceConfigCollector));
		this._collectors.add(instantiationService.createInstance(ScmCollector));
		this._collectors.add(instantiationService.createInstance(ExtensionCollector));

		const onDidChangeTelemetryLevel = Event.filter(configurationService.onDidChangeConfiguration, e => e.affectsConfiguration(TELEMETRY_SETTING_ID) || e.affectsConfiguration(TELEMETRY_OLD_SETTING_ID));
		const isUsageTelemetryOn = observableFromEvent(this, onDidChangeTelemetryLevel, () => this._isUsageTelemetryOn());
		this._register(autorun(reader => {
			const recording = isUsageTelemetryOn.read(reader);
			this._period.setRecording(recording).catch(error => this._logService.error('[AiToolUsage] Updating whether to record failed', error));
		}));

		this._register(aiEditTelemetryService.onDidReportDocumentAuthorship(authorship => this._period.addAuthoredCharacters(authorship)));
		// Edit tracking reports the authorship of open documents while this event fires, so merge after every listener ran.
		this._register(lifecycleService.onWillShutdown(e => e.join(Promise.resolve().then(() => this._period.flush()), { id: 'join.aiToolUsage', label: localize('join.aiToolUsage', "Saving AI tool usage") })));

		void lifecycleService.when(LifecyclePhase.Eventually).then(() => {
			if (this._store.isDisposed) {
				return;
			}
			const terminal = this._register(instantiationService.createInstance(TerminalAgentObserver, this._period));
			this._register(instantiationService.createInstance(ExternalChangeObserver, this._period, terminal));
			this._register(instantiationService.createInstance(DiffViewObserver, this._period));

			this._register(disposableTimeout(() => {
				// Snapshots are only kept while recording, so do not run the collectors' git commands for nothing.
				if (this._isUsageTelemetryOn()) {
					void this._collectSnapshot(CancellationToken.None);
				}
			}, STARTUP_SNAPSHOT_DELAY));
			this._register(disposableTimeout(() => void this._reportIfDue(), FIRST_REPORT_CHECK_DELAY));
			this._register(new IntervalTimer()).cancelAndSet(() => void this._reportIfDue(), REPORT_CHECK_INTERVAL);
		});
	}

	registerSnapshotCollector(collector: IAiToolSnapshotCollector): IDisposable {
		this._collectors.add(collector);
		return toDisposable(() => this._collectors.delete(collector));
	}

	async computeProfile(token: CancellationToken): Promise<IAiToolUsageProfile> {
		await this._collectSnapshot(token);
		return this._setProfile(await this._period.read());
	}

	private _setProfile(observations: IAiToolUsageObservations): IAiToolUsageProfile {
		const profile = classifyAiToolUsage(observations, toCopilotPlan(this._chatEntitlementService.entitlement));
		this._profile.set(profile, undefined);
		this._storageService.store(PROFILE_STORAGE_KEY, JSON.stringify(profile), StorageScope.APPLICATION, StorageTarget.MACHINE);
		return profile;
	}

	private async _collectSnapshot(token: CancellationToken): Promise<void> {
		// Without knowing when usage telemetry was turned on, look back no further than now.
		const since = await this._period.readReportableSince().catch(() => Date.now());
		await Promise.all([...this._collectors].map(async collector => {
			try {
				const snapshot = await raceTimeout(collector.collect({ since }, token), COLLECTOR_TIMEOUT);
				if (snapshot) {
					this._period.addSnapshot(snapshot);
				}
			} catch (error) {
				this._logService.trace('[AiToolUsage] Collecting a snapshot failed', error);
			}
		}));
	}

	private async _reportIfDue(): Promise<void> {
		if (this._isReporting || !this._isUsageTelemetryOn()) {
			return;
		}
		this._isReporting = true;
		try {
			if (!await this._period.isReportDue()) {
				return;
			}
			await this._collectSnapshot(CancellationToken.None);
			// Only the window that ends the period reports it.
			const observations = await this._period.takeDueReport();
			if (!observations || this._store.isDisposed) {
				return;
			}
			const profile = this._setProfile(observations);
			this._telemetryService.publicLog2<AiToolUsageTelemetryEvent, AiToolUsageTelemetryClassification>(AI_TOOL_USAGE_TELEMETRY_EVENT, toAiToolUsageTelemetryEvent(profile));
			this._logService.trace(`[AiToolUsage] Reported a profile covering ${profile.periodHours} hours`);
		} catch (error) {
			this._logService.error('[AiToolUsage] Reporting the AI tool usage profile failed', error);
		} finally {
			this._isReporting = false;
		}
	}

	private _isUsageTelemetryOn(): boolean {
		return this._telemetryService.telemetryLevel >= TelemetryLevel.USAGE;
	}

	private _readStoredProfile(): IAiToolUsageProfile | undefined {
		const raw = this._storageService.get(PROFILE_STORAGE_KEY, StorageScope.APPLICATION);
		if (!raw) {
			return undefined;
		}
		try {
			return JSON.parse(raw) as IAiToolUsageProfile;
		} catch {
			return undefined;
		}
	}
}
