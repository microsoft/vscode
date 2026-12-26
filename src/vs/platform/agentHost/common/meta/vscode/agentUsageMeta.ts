/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Mutable } from '../../../../../base/common/types.js';
import { LOCAL_MODEL_META_KEY, localTurnExecutions, type ILocalTurnExecution } from '../../localModel.js';
import type { UsageInfo } from '../../state/protocol/common/state.js';
import type { IModelRoutedInfo, IAutoModeResolvedInfo, IContextAttributionData, IContextAttributionEntry, ITurnTokenTotal, SessionMeta } from '../../state/sessionState.js';

function isTokenCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export type AiCreditsStatus = 'complete' | 'partial' | 'unavailable';

export function isAiCreditsStatus(value: unknown): value is AiCreditsStatus {
	return value === 'complete' || value === 'partial' || value === 'unavailable';
}

/** Authoritative billing for one SDK-backed chat, independent of its active turn. */
export interface IAgentChatUsage {
	readonly totalNanoAiu: number;
	readonly aiCreditsStatus?: AiCreditsStatus;
}

const chatUsageMetaKey = 'vscode.chatUsage';

function isMetadataRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads only the exact addressed chat's billing from its owning session's metadata. */
export function readChatUsage(session: { readonly _meta?: SessionMeta } | undefined, chat: string): IAgentChatUsage | undefined {
	const entries = session?._meta?.[chatUsageMetaKey];
	const usage = isMetadataRecord(entries) ? entries[chat] : undefined;
	if (!isMetadataRecord(usage)) {
		return undefined;
	}
	if (typeof usage.totalNanoAiu !== 'number' || !Number.isFinite(usage.totalNanoAiu) || usage.totalNanoAiu < 0) {
		return undefined;
	}
	return {
		totalNanoAiu: usage.totalNanoAiu,
		...(isAiCreditsStatus(usage.aiCreditsStatus) ? { aiCreditsStatus: usage.aiCreditsStatus } : {}),
	};
}

/** Changes one chat's billing without replacing peer entries or unrelated session metadata. */
export function withChatUsage(session: { readonly _meta?: SessionMeta }, chat: string, usage: IAgentChatUsage | undefined): SessionMeta {
	const meta = { ...session._meta };
	const previous = meta[chatUsageMetaKey];
	const entries = { ...(isMetadataRecord(previous) ? previous : {}) };
	if (usage) {
		entries[chat] = usage;
	} else {
		delete entries[chat];
	}
	if (Object.keys(entries).length) {
		meta[chatUsageMetaKey] = entries;
	} else {
		delete meta[chatUsageMetaKey];
	}
	return meta;
}

const MAX_LOCAL_TURN_ID_LENGTH = 256;

function readLocalTurnId(value: unknown): string | undefined {
	return typeof value === 'string' && value.length > 0 && value.length <= MAX_LOCAL_TURN_ID_LENGTH ? value : undefined;
}

/** Reads `_meta['vscode.localModel']` from a turn's usage; `undefined` when absent or `execution` is unknown. */
export function readLocalModelTurnExecution(usage: UsageInfo | undefined): ILocalTurnExecution | undefined {
	const value = usage?._meta?.[LOCAL_MODEL_META_KEY];
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	const execution = localTurnExecutions.find(candidate => candidate === raw.execution);
	if (!execution) {
		return undefined;
	}
	const result: Mutable<ILocalTurnExecution> = { execution };
	const fallbackReason = readLocalTurnId(raw.fallbackReason);
	if (fallbackReason) { result.fallbackReason = fallbackReason; }
	const fallbackModel = readLocalTurnId(raw.fallbackModel);
	if (fallbackModel) { result.fallbackModel = fallbackModel; }
	const familyId = readLocalTurnId(raw.familyId);
	if (familyId) { result.familyId = familyId; }
	return result;
}

/** Builds the usage `_meta` entry that {@link readLocalModelTurnExecution} reads. */
export function createLocalModelTurnExecutionMeta(execution: ILocalTurnExecution): Record<string, unknown> {
	return {
		[LOCAL_MODEL_META_KEY]: {
			execution: execution.execution,
			...(execution.fallbackReason !== undefined ? { fallbackReason: execution.fallbackReason } : {}),
			...(execution.fallbackModel !== undefined ? { fallbackModel: execution.fallbackModel } : {}),
			...(execution.familyId !== undefined ? { familyId: execution.familyId } : {}),
		},
	};
}

/**
 * Well-known keys that may appear on {@link UsageInfo._meta}.
 * Clients MAY read these to provide enhanced UI (e.g. credit cost display).
 */
export interface UsageInfoMeta {
	/** Model multiplier reported by the backend, not measured AI credits. */
	cost?: number;
	/** The concrete model selected by Copilot Auto and the routing explanation. */
	autoModeResolved?: IAutoModeResolvedInfo;
	/** The model a host-side router picked for this turn. */
	modelRouted?: IModelRoutedInfo;
	/**
	 * The model router this turn asked for, when the router made no pick and the chat kept its
	 * model. A restored turn's own selection is the model it ran on, so this is what still says
	 * the user had not picked that model by hand.
	 */
	modelRouterUnrouted?: string;
	/** Copilot-specific usage breakdown, including nano-AIU totals. */
	copilotUsage?: {
		/** This turn's nano-AIU cost. */
		totalNanoAiu?: number;
		/**
		 * The whole session's accumulated nano-AIU cost, as reported by the
		 * backend rather than summed from the turns. Clients SHOULD prefer this
		 * over adding up per-turn totals: it is authoritative, and it also
		 * covers work billed outside any turn (e.g. an out-of-turn compaction).
		 */
		sessionTotalNanoAiu?: number;
		/** Completeness of the authoritative session total, independent of its numeric value. */
		sessionAiCreditsStatus?: AiCreditsStatus;
		[key: string]: unknown;
	};
	/**
	 * Per-category account quota snapshots from the model-call usage event. Keyed by quota type:
	 * `premium_models` (or `premium_interactions` on older backends), `chat`, `session`, `weekly`.
	 */
	quotaSnapshots?: {
		[quotaType: string]: {
			readonly isUnlimitedEntitlement?: boolean;
			readonly entitlementRequests?: number;
			readonly usedRequests?: number;
			readonly remainingPercentage?: number;
			readonly overage?: number;
			readonly overageAllowedWithExhaustedQuota?: boolean;
			/** ISO 8601 date when the quota resets, if applicable. */
			readonly resetDate?: string;
			/** Whether this snapshot is billed against an AI-credits allocation. */
			readonly tokenBasedBilling?: boolean;
			/** Additional-usage budget cap in AI credits, when the backend reports one. */
			readonly overageEntitlement?: number;
		} | undefined;
	};
	/**
	 * Per-source context-window attribution breakdown reported by the SDK's
	 * `session.rpc.metadata.getContextAttribution()`. Populated asynchronously
	 * after each usage event and piped to the context-usage widget as
	 * `promptTokenDetails`.
	 */
	contextAttribution?: IContextAttributionData;
	/**
	 * Token totals accumulated across every model call in the turn,
	 * including calls made by subagents and the summarization call a compaction
	 * performs. A row without a model is usage whose model was not reported.
	 * Unlike {@link UsageInfo.inputTokens}, which describes only the
	 * most recent model call, these are whole-turn sums, so clients can report
	 * what a completed turn consumed in aggregate.
	 */
	turnTokenTotals?: readonly ITurnTokenTotal[];
	/** Per-model token totals for this turn only, excluding descendant sub-agents (sum a tree without double-counting). */
	directTurnTokenTotals?: readonly ITurnTokenTotal[];
	/** Copilot usage for this turn only. The root's {@link copilotUsage} stays inclusive of descendants. */
	directCopilotUsage?: {
		readonly totalNanoAiu?: number;
	};
	[key: string]: unknown;
}


type AccountQuotaSnapshot = NonNullable<NonNullable<UsageInfoMeta['quotaSnapshots']>[string]>;


function readAccountQuotaSnapshot(value: unknown): AccountQuotaSnapshot | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	const snapshot: Mutable<AccountQuotaSnapshot> = {};
	if (typeof raw.isUnlimitedEntitlement === 'boolean') { snapshot.isUnlimitedEntitlement = raw.isUnlimitedEntitlement; }
	if (typeof raw.entitlementRequests === 'number') { snapshot.entitlementRequests = raw.entitlementRequests; }
	if (typeof raw.usedRequests === 'number') { snapshot.usedRequests = raw.usedRequests; }
	if (typeof raw.remainingPercentage === 'number') { snapshot.remainingPercentage = raw.remainingPercentage; }
	if (typeof raw.overage === 'number') { snapshot.overage = raw.overage; }
	if (typeof raw.overageAllowedWithExhaustedQuota === 'boolean') { snapshot.overageAllowedWithExhaustedQuota = raw.overageAllowedWithExhaustedQuota; }
	if (typeof raw.resetDate === 'string') { snapshot.resetDate = raw.resetDate; }
	if (typeof raw.tokenBasedBilling === 'boolean') { snapshot.tokenBasedBilling = raw.tokenBasedBilling; }
	if (typeof raw.overageEntitlement === 'number') { snapshot.overageEntitlement = raw.overageEntitlement; }
	return snapshot;
}


/**
 * Reads the well-known {@link UsageInfoMeta} keys from a usage report's open
 * `_meta` bag, ignoring unrelated provider-specific keys and validating each
 * field's type. Always read {@link UsageInfo._meta} through this helper rather
 * than casting the bag to {@link UsageInfoMeta}, so a malformed or partial bag
 * degrades to absent fields instead of producing values of the wrong runtime
 * type. Returns an empty object when the bag is absent.
 */
export function readUsageInfoMeta(usage: UsageInfo | undefined): UsageInfoMeta {
	const meta = usage?._meta;
	if (!meta) {
		return {};
	}
	const result: Mutable<UsageInfoMeta> = {};
	if (typeof meta.cost === 'number') { result.cost = meta.cost; }
	const autoModeResolved = readAutoModeResolvedInfo(meta.autoModeResolved);
	if (autoModeResolved) { result.autoModeResolved = autoModeResolved; }
	const modelRouted = readModelRoutedInfo(meta.modelRouted);
	if (modelRouted) { result.modelRouted = modelRouted; }
	if (typeof meta.modelRouterUnrouted === 'string' && meta.modelRouterUnrouted) { result.modelRouterUnrouted = meta.modelRouterUnrouted; }
	const copilotUsage = meta.copilotUsage;
	if (copilotUsage && typeof copilotUsage === 'object' && !Array.isArray(copilotUsage)) {
		const rawUsage = copilotUsage as Record<string, unknown>;
		const usage: Mutable<NonNullable<UsageInfoMeta['copilotUsage']>> = {};
		if (typeof rawUsage.totalNanoAiu === 'number') { usage.totalNanoAiu = rawUsage.totalNanoAiu; }
		if (typeof rawUsage.sessionTotalNanoAiu === 'number') { usage.sessionTotalNanoAiu = rawUsage.sessionTotalNanoAiu; }
		if (isAiCreditsStatus(rawUsage.sessionAiCreditsStatus)) { usage.sessionAiCreditsStatus = rawUsage.sessionAiCreditsStatus; }
		result.copilotUsage = usage;
	}
	const quotaSnapshots = meta.quotaSnapshots;
	if (quotaSnapshots && typeof quotaSnapshots === 'object' && !Array.isArray(quotaSnapshots)) {
		const snapshots: Mutable<NonNullable<UsageInfoMeta['quotaSnapshots']>> = {};
		for (const [quotaType, value] of Object.entries(quotaSnapshots as Record<string, unknown>)) {
			snapshots[quotaType] = readAccountQuotaSnapshot(value);
		}
		result.quotaSnapshots = snapshots;
	}
	const contextAttribution = readContextAttribution(meta.contextAttribution);
	if (contextAttribution) {
		result.contextAttribution = contextAttribution;
	}
	const turnTokenTotals = readTurnTokenTotals(meta.turnTokenTotals);
	if (turnTokenTotals) {
		result.turnTokenTotals = turnTokenTotals;
	}
	const directTurnTokenTotals = readTurnTokenTotals(meta.directTurnTokenTotals);
	if (directTurnTokenTotals) {
		result.directTurnTokenTotals = directTurnTokenTotals;
	}
	const directCopilotUsage = meta.directCopilotUsage;
	if (directCopilotUsage && typeof directCopilotUsage === 'object' && !Array.isArray(directCopilotUsage)) {
		const totalNanoAiu = (directCopilotUsage as Record<string, unknown>).totalNanoAiu;
		if (typeof totalNanoAiu === 'number') {
			result.directCopilotUsage = { totalNanoAiu };
		}
	}
	return result;
}


/**
 * Reads whole-turn per-model token totals, dropping rows that are not fully
 * formed. Returns `undefined` when no usable row survives, so callers can treat
 * "absent" and "present but meaningless" identically.
 */
function readTurnTokenTotals(value: unknown): readonly ITurnTokenTotal[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	const totals: ITurnTokenTotal[] = [];
	for (const item of value) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) {
			continue;
		}
		const raw = item as Record<string, unknown>;
		if ((raw.model !== undefined && (typeof raw.model !== 'string' || !raw.model))
			|| !isTokenCount(raw.inputTokens)
			|| !isTokenCount(raw.cachedTokens)
			|| !isTokenCount(raw.outputTokens)
		) {
			continue;
		}
		totals.push({
			...(typeof raw.model === 'string' ? { model: raw.model } : {}),
			inputTokens: raw.inputTokens,
			cachedTokens: raw.cachedTokens,
			outputTokens: raw.outputTokens,
		});
	}
	return totals.length > 0 ? totals : undefined;
}


function readModelRoutedInfo(value: unknown): IModelRoutedInfo | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Partial<Record<keyof IModelRoutedInfo | 'playbook', unknown>>;
	if (typeof raw.router !== 'string' || typeof raw.chosenModel !== 'string') {
		return undefined;
	}
	// A chat routed while named routes were written as playbooks saved the name as `playbook`.
	const routeName = typeof raw.routeName === 'string' ? raw.routeName : raw.playbook;
	return {
		router: raw.router,
		chosenModel: raw.chosenModel,
		...(typeof raw.routerLabel === 'string' ? { routerLabel: raw.routerLabel } : {}),
		...(typeof routeName === 'string' ? { routeName } : {}),
		...(typeof raw.routeReference === 'string' ? { routeReference: raw.routeReference } : {}),
		...(typeof raw.preference === 'string' ? { preference: raw.preference } : {}),
		...(typeof raw.effort === 'string' ? { effort: raw.effort } : {}),
		...(raw.contextSize === 'default' || raw.contextSize === 'long' ? { contextSize: raw.contextSize } : {}),
		...(typeof raw.contextTokens === 'number' && raw.contextTokens > 0 ? { contextTokens: raw.contextTokens } : {}),
		...(raw.longContext === true ? { longContext: true } : {}),
		...(typeof raw.switchedFrom === 'string' ? { switchedFrom: raw.switchedFrom } : {}),
		...(raw.defaulted === true ? { defaulted: true } : {}),
		...(raw.kept === true ? { kept: true } : {}),
		...(raw.firstTurnOnly === true ? { firstTurnOnly: true } : {}),
	};
}

function readAutoModeResolvedInfo(value: unknown): IAutoModeResolvedInfo | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	if (typeof raw.chosenModel !== 'string') {
		return undefined;
	}
	const result: Mutable<IAutoModeResolvedInfo> = { chosenModel: raw.chosenModel };
	const reasoningBucket = raw.reasoningBucket;
	if (reasoningBucket === 'low' || reasoningBucket === 'medium' || reasoningBucket === 'high') {
		result.reasoningBucket = reasoningBucket;
	}
	const categoryScores = raw.categoryScores;
	if (categoryScores && typeof categoryScores === 'object' && !Array.isArray(categoryScores)) {
		const scores: Record<string, number> = {};
		for (const [category, score] of Object.entries(categoryScores as Record<string, unknown>)) {
			if (typeof score === 'number') {
				scores[category] = score;
			}
		}
		result.categoryScores = scores;
	}
	if (typeof raw.predictedLabel === 'string') { result.predictedLabel = raw.predictedLabel; }
	if (typeof raw.confidence === 'number') { result.confidence = raw.confidence; }
	if (Array.isArray(raw.candidateModels) && raw.candidateModels.every(candidate => typeof candidate === 'string')) {
		result.candidateModels = raw.candidateModels;
	}
	if (typeof raw.selectionReason === 'string' && raw.selectionReason.trim()) {
		result.selectionReason = raw.selectionReason;
	}
	return result;
}


/**
 * Reduces a provider's Auto routing decision to the fields clients read, before
 * it is written to {@link UsageInfoMeta.autoModeResolved}. The decision rides on
 * every usage report of its turn, so routing diagnostics that only telemetry
 * needs (available models, latencies, fallback details, ...) are dropped.
 */
export function compactAutoModeResolved(value: IAutoModeResolvedInfo): IAutoModeResolvedInfo {
	return readAutoModeResolvedInfo(value) ?? { chosenModel: value.chosenModel };
}


function readContextAttribution(value: unknown): IContextAttributionData | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	if (typeof raw.totalTokens !== 'number' || !Array.isArray(raw.entries)) {
		return undefined;
	}
	const entries: IContextAttributionEntry[] = [];
	for (const item of raw.entries) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) {
			continue;
		}
		const entry = item as Record<string, unknown>;
		if (typeof entry.kind !== 'string' || typeof entry.id !== 'string'
			|| typeof entry.label !== 'string' || typeof entry.tokens !== 'number') {
			continue;
		}
		entries.push({
			kind: entry.kind,
			id: entry.id,
			label: entry.label,
			tokens: entry.tokens,
			parentId: typeof entry.parentId === 'string' ? entry.parentId : undefined,
			attributes: entry.attributes && typeof entry.attributes === 'object' && !Array.isArray(entry.attributes)
				? filterStringAttributes(entry.attributes as Record<string, unknown>)
				: undefined,
		});
	}
	const compactionsRaw = raw.compactions;
	const compactions = compactionsRaw && typeof compactionsRaw === 'object' && !Array.isArray(compactionsRaw)
		&& typeof (compactionsRaw as Record<string, unknown>).count === 'number'
		? { count: (compactionsRaw as Record<string, unknown>).count as number }
		: { count: 0 };
	return { totalTokens: raw.totalTokens as number, entries, compactions };
}


/**
 * Reduces a provider's context-window attribution to the rows clients render,
 * before it is written to {@link UsageInfoMeta.contextAttribution}.
 *
 * Each usage report replaces the turn's whole usage, so the provider's
 * per-source breakdown (one entry per tool definition, tool, skill, MCP
 * server, ...) would otherwise be resent with every report, kept on every
 * completed turn, and persisted with it. Clients show `system` entries that
 * parent no other entry individually and sum every other entry per `kind`, so
 * this keeps the former and collapses the latter into one entry per kind,
 * dropping fields no client reads. The result remains valid attribution that
 * renders identically.
 */
export function compactContextAttribution(value: unknown): IContextAttributionData | undefined {
	const attribution = readContextAttribution(value);
	if (!attribution) {
		return undefined;
	}
	const parentIds = new Set<string>();
	for (const entry of attribution.entries) {
		if (entry.parentId) {
			parentIds.add(entry.parentId);
		}
	}
	const entries: IContextAttributionEntry[] = [];
	const kindTokens = new Map<string, number>();
	for (const entry of attribution.entries) {
		if (entry.kind !== 'system') {
			kindTokens.set(entry.kind, (kindTokens.get(entry.kind) ?? 0) + entry.tokens);
		} else if (!parentIds.has(entry.id)) {
			entries.push({ kind: entry.kind, id: entry.id, label: entry.label, tokens: entry.tokens });
		}
	}
	for (const [kind, tokens] of kindTokens) {
		entries.push({ kind, id: kind, label: kind, tokens });
	}
	return { totalTokens: attribution.totalTokens, entries, compactions: attribution.compactions };
}


function filterStringAttributes(raw: Record<string, unknown>): Record<string, string | undefined> {
	const result: Record<string, string | undefined> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value === 'string' || value === undefined) {
			result[key] = value;
		}
	}
	return result;
}
