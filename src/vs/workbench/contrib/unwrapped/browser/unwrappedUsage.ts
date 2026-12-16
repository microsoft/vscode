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
import { IUnwrappedUsage, IUnwrappedUsageSample, parseUnwrappedUsage, recordUnwrappedUsage } from '../common/unwrapped.js';
import { affectsUnwrappedEnabled, isUnwrappedEnabled } from '../common/unwrappedConfiguration.js';

const sampleIntervalMs = 60_000;

export function unwrappedUsageStorageKey(year: number): string {
	return `unwrapped.usage.${year}`;
}

export function readUnwrappedUsage(storageService: IStorageService, year: number): IUnwrappedUsage | undefined {
	return parseUnwrappedUsage(storageService.get(unwrappedUsageStorageKey(year), StorageScope.APPLICATION)
		?? storageService.get(`wrapped.usage.${year}`, StorageScope.APPLICATION));
}

/**
 * Records which language and extensions are in use, because VS Code keeps no history of them.
 * Counts stay in application storage on this device.
 */
export class UnwrappedUsageTracker extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.unwrappedUsageTracker';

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
			if (!isUnwrappedEnabled(configurationService)) {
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
			if (affectsUnwrappedEnabled(event)) {
				updateTracking();
			}
		}));
		updateTracking();
	}

	private record(minutes: number): void {
		const now = Date.now();
		const year = new Date(now).getFullYear();
		const usage = readUnwrappedUsage(this.storageService, year);
		this.storageService.store(unwrappedUsageStorageKey(year), JSON.stringify(recordUnwrappedUsage(usage, now, this.sample(minutes))), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	private sample(minutes: number): IUnwrappedUsageSample {
		return sampleUnwrappedUsage(minutes, this.editorService, this.languageService, this.extensionService);
	}
}

/** What is in use right now: the focused editor's language, and the extensions that have activated. */
export function sampleUnwrappedUsage(minutes: number, editorService: IEditorService, languageService: ILanguageService, extensionService: IExtensionService): IUnwrappedUsageSample {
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
