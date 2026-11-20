/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';

/**
 * Prototype only: sample run results for the Automations modal, keyed by automation name.
 * The Agent Host does not report run outcomes or artifacts yet; this lets a demo show the
 * planned "Nothing to do" and "Needs attention" outcomes and results next to real runs.
 */
export const AUTOMATIONS_MODAL_SAMPLE_RESULTS_SETTING = 'chat.automations.sampleResults';

export type AutomationSampleOutcome = 'nothingToDo' | 'needsAttention';

export interface IAutomationSampleLink {
	readonly title: string;
	readonly url: URI;
}

export interface IAutomationSampleResult {
	/** Shown instead of the latest run's own state once that run has finished. */
	readonly outcome?: AutomationSampleOutcome;
	/** One line about what the latest run did. */
	readonly summary?: string;
	readonly pullRequest?: IAutomationSampleLink;
	readonly preview?: IAutomationSampleLink;
	readonly media?: { readonly title: string; readonly resource: URI };
	readonly files?: { readonly count: number; readonly additions: number; readonly deletions: number };
}

function text(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function link(value: unknown): IAutomationSampleLink | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const { title, url } = value as { title?: unknown; url?: unknown };
	const parsedTitle = text(title);
	const parsedUrl = text(url);
	if (!parsedTitle || !parsedUrl) {
		return undefined;
	}
	try {
		return { title: parsedTitle, url: URI.parse(parsedUrl, true) };
	} catch {
		return undefined;
	}
}

function count(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
}

function parse(value: unknown): IAutomationSampleResult | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	const outcome = raw.outcome === 'nothingToDo' || raw.outcome === 'needsAttention' ? raw.outcome : undefined;
	const media = raw.media && typeof raw.media === 'object' ? raw.media as { title?: unknown; path?: unknown } : undefined;
	const mediaTitle = text(media?.title);
	const mediaPath = text(media?.path);
	const files = raw.files && typeof raw.files === 'object' ? raw.files as { count?: unknown; additions?: unknown; deletions?: unknown } : undefined;
	const fileCount = count(files?.count);
	const result: IAutomationSampleResult = {
		...(outcome ? { outcome } : {}),
		...(text(raw.summary) ? { summary: text(raw.summary) } : {}),
		...(link(raw.pullRequest) ? { pullRequest: link(raw.pullRequest) } : {}),
		...(link(raw.preview) ? { preview: link(raw.preview) } : {}),
		...(mediaTitle && mediaPath ? { media: { title: mediaTitle, resource: URI.file(mediaPath) } } : {}),
		...(fileCount ? { files: { count: fileCount, additions: count(files?.additions) ?? 0, deletions: count(files?.deletions) ?? 0 } } : {}),
	};
	return Object.keys(result).length ? result : undefined;
}

/** The sample results to show, keyed by lowercase automation name. Empty unless the prototype setting is set. */
export function readAutomationSampleResults(configurationService: IConfigurationService): ReadonlyMap<string, IAutomationSampleResult> {
	const value = configurationService.getValue<unknown>(AUTOMATIONS_MODAL_SAMPLE_RESULTS_SETTING);
	const results = new Map<string, IAutomationSampleResult>();
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return results;
	}
	for (const [name, raw] of Object.entries(value)) {
		const result = parse(raw);
		if (result && name.trim()) {
			results.set(name.trim().toLocaleLowerCase(), result);
		}
	}
	return results;
}
