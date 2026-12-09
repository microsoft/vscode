/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IntervalTimer } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { PLAINTEXT_LANGUAGE_ID } from '../../../../editor/common/languages/modesRegistry.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IWrappedUsageSample, parseWrappedUsage, recordWrappedUsage } from '../common/wrapped.js';
import { isWrappedEnabled, wrappedEnabledSetting } from '../common/wrappedConfiguration.js';

const sampleIntervalMs = 60_000;

export function wrappedUsageStorageKey(year: number): string {
	return `wrapped.usage.${year}`;
}

/**
 * Records which language and extensions are in use, because VS Code keeps no history of them.
 * Counts stay in application storage on this device.
 */
export class WrappedUsageTracker extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.wrappedUsageTracker';

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@IEditorService private readonly editorService: IEditorService,
		@ILanguageService private readonly languageService: ILanguageService,
		@IExtensionService private readonly extensionService: IExtensionService,
		@IHostService private readonly hostService: IHostService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		const timer = this._register(new IntervalTimer());
		const updateTracking = () => {
			if (!isWrappedEnabled(configurationService)) {
				timer.cancel();
				return;
			}
			this.record(0);
			timer.cancelAndSet(() => {
				if (this.hostService.hasFocus) {
					this.record(sampleIntervalMs / 60_000);
				}
			}, sampleIntervalMs);
		};
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(wrappedEnabledSetting)) {
				updateTracking();
			}
		}));
		updateTracking();
	}

	private record(minutes: number): void {
		const now = Date.now();
		const key = wrappedUsageStorageKey(new Date(now).getFullYear());
		const usage = parseWrappedUsage(this.storageService.get(key, StorageScope.APPLICATION));
		this.storageService.store(key, JSON.stringify(recordWrappedUsage(usage, now, this.sample(minutes))), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	private sample(minutes: number): IWrappedUsageSample {
		return sampleWrappedUsage(minutes, this.editorService, this.languageService, this.extensionService);
	}
}

/** What is in use right now: the focused editor's language, and the extensions that have activated. */
export function sampleWrappedUsage(minutes: number, editorService: IEditorService, languageService: ILanguageService, extensionService: IExtensionService): IWrappedUsageSample {
	const languageId = editorService.activeTextEditorLanguageId;
	const languageName = languageId && languageId !== PLAINTEXT_LANGUAGE_ID ? languageService.getLanguageName(languageId) : undefined;
	const status = extensionService.getExtensionsStatus();
	const extensions = extensionService.extensions
		.filter(extension => status[extension.identifier.value]?.activationTimes)
		.map(extension => ({ id: extension.identifier.value.toLowerCase(), name: extension.displayName || extension.name, builtin: extension.isBuiltin }));
	return {
		minutes,
		language: languageId && languageName ? { id: languageId, name: languageName } : undefined,
		extensions,
	};
}
