/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ModelInfo, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { CCAModel } from '@vscode/copilot-api';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { IObservable, observableValue } from '../../../../base/common/observable.js';
import { ILogService } from '../../../log/common/log.js';
import { IProductService } from '../../../product/common/productService.js';
import { AgentProvider, CLAUDE_AGENT_PROVIDER_ID, IAgentModelInfo } from '../../common/agent.js';
import { createClaudeThinkingLevelSchema, isClaudeEffortLevel } from '../../common/claudeModelConfig.js';
import { createPricingMetaFromBilling, normalizeCAPIBilling } from '../../common/meta/agentModelMeta.js';
import type { ModelSelection, PolicyState, ProtectedResourceMetadata } from '../../common/state/protocol/state.js';
import { AHP_AUTH_REQUIRED, ProtocolError } from '../../common/state/sessionProtocol.js';
import { IAgentHostGitHubEndpointService } from '../agentHostGitHubEndpointService.js';
import { ICopilotApiService } from '../shared/copilotApiService.js';
import { IClaudeAgentSdkService } from './claudeAgentSdkService.js';
import { tryParseClaudeModelId } from './claudeModelId.js';
import { mergeClaudeModelCatalogs, resolveClaudeSessionTransport, SDK_DEFAULT_MODEL_VALUE } from './claudeModelSelection.js';
import { IClaudeProxyService, type ClaudeTransport, type IClaudeProxyHandle } from './claudeProxyService.js';
import { buildModelEnumerationOptions } from './claudeSdkOptions.js';
import { isClaudeAccountSetUp, resolveClaudeTransportMode } from './claudeTransportMode.js';

interface IClaudeCopilotConnection {
	readonly token: string;
	readonly handle: IClaudeProxyHandle;
}

/** Owns Claude's credential operations, proxy lease and combined model catalog for one agent. */
export class ClaudeConnection extends Disposable {
	private readonly _authentication = this._register(new MutableDisposable<DisposableStore>());
	private _copilot: IClaudeCopilotConnection | undefined;
	private _nativeAccountSetUp = false;
	private _modelRefreshInFlight: Promise<void> | undefined;

	private readonly _models = observableValue<readonly IAgentModelInfo[]>(this, []);
	readonly models: IObservable<readonly IAgentModelInfo[]> = this._models;

	private readonly _onDidRefreshModels = this._register(new Emitter<void>());
	/** The current refresh settled, after publishing any new catalog. */
	readonly onDidRefreshModels = this._onDidRefreshModels.event;

	constructor(
		@ILogService private readonly _logService: ILogService,
		@ICopilotApiService private readonly _copilotApiService: ICopilotApiService,
		@IClaudeProxyService private readonly _proxyService: IClaudeProxyService,
		@IClaudeAgentSdkService private readonly _sdkService: IClaudeAgentSdkService,
		@IAgentHostGitHubEndpointService private readonly _gitHubEndpointService: IAgentHostGitHubEndpointService,
		@IProductService private readonly _productService: IProductService,
	) {
		super();
		this._register(this._gitHubEndpointService.onDidChange(() => this._signOut()));
		// Native models need to be discoverable without a GitHub sign-in.
		queueMicrotask(() => { void this.reloadModels(); });
	}

	getProtectedResources(): ProtectedResourceMetadata[] {
		// Optional still lets the host forward a token without gating signed-out windows.
		return [
			{ ...this._gitHubEndpointService.getCopilotResource(), required: false },
			this._gitHubEndpointService.getRepoResource(),
		];
	}

	/** Selects the transport for a new launch or an explicit switch, not an ordinary rebuild. */
	resolveTransport(model?: ModelSelection): ClaudeTransport {
		const handle = this._copilot?.handle;
		const mode = resolveClaudeSessionTransport({
			model,
			defaultMode: resolveClaudeTransportMode({ hasGitHubToken: !!handle, hasExistingSetup: this._nativeAccountSetUp }),
		});
		if (mode !== 'proxy') {
			return { kind: 'native' };
		}
		if (!handle) {
			throw new ProtocolError(AHP_AUTH_REQUIRED, 'Authentication is required to use Claude', this.getProtectedResources());
		}
		return { kind: 'proxy', handle };
	}

	async authenticate(resource: string, token: string): Promise<boolean> {
		if (resource === this._gitHubEndpointService.getRepoResource().resource) {
			return true;
		}
		if (resource !== this._gitHubEndpointService.getCopilotResource().resource) {
			return false;
		}
		if (this._store.isDisposed) {
			return true;
		}
		if (!token) {
			this._signOut();
			return true;
		}

		this._authentication.clear();
		if (this._copilot?.token === token) {
			this._logService.info('[Claude] Auth token unchanged');
			return true;
		}
		const operation = new DisposableStore();
		this._authentication.value = operation;
		const lifetime = cancelOnDispose(operation);

		let handle: IClaudeProxyHandle;
		try {
			handle = await this._proxyService.start(token);
		} catch (error) {
			if (lifetime.isCancellationRequested) {
				this._logService.debug('[Claude] Superseded Copilot proxy startup failed', error);
				return true;
			}
			this._authentication.clear();
			// A failed replacement must not leave the old account available.
			this._replaceCopilot(undefined);
			this._logService.warn('[Claude] Copilot proxy start failed; Copilot-routed models unavailable until the next sign-in', error);
			void this.reloadModels();
			return true;
		}
		if (lifetime.isCancellationRequested) {
			handle.dispose();
			return true;
		}
		this._authentication.clear();
		// Acquire before releasing so the loopback endpoint survives rotation.
		this._replaceCopilot({ token, handle });
		this._logService.info('[Claude] Auth token updated');
		void this.reloadModels();
		return true;
	}

	/** Coalesces polls that have no new inputs to apply. */
	refreshModels(): Promise<void> {
		return this._modelRefreshInFlight ?? this.reloadModels();
	}

	/** Starts a fresh enumeration after a credential or SDK setup change. */
	reloadModels(): Promise<void> {
		if (this._store.isDisposed) {
			return Promise.resolve();
		}
		const refresh = this._refreshModels(this._copilot).finally(() => {
			if (this._modelRefreshInFlight === refresh) {
				this._modelRefreshInFlight = undefined;
			}
		});
		this._modelRefreshInFlight = refresh;
		return refresh;
	}

	private _signOut(): void {
		this._authentication.clear();
		if (!this._copilot) {
			this._logService.info('[Claude] Auth token unchanged');
			return;
		}
		this._replaceCopilot(undefined);
		void this.reloadModels();
		this._logService.info('[Claude] Auth token cleared');
	}

	private _replaceCopilot(connection: IClaudeCopilotConnection | undefined): void {
		const previous = this._copilot;
		this._copilot = connection;
		if (previous) {
			previous.handle.dispose();
			// First sign-in leaves the usable native catalog visible during enumeration.
			this._models.set([], undefined);
		}
	}

	private async _refreshModels(copilot: IClaudeCopilotConnection | undefined): Promise<void> {
		const canAttemptNative = await this._sdkService.canLoadWithoutDownload();
		if (this._store.isDisposed) {
			return;
		}
		const isCurrent = this._copilot === copilot;
		if (!canAttemptNative && isCurrent) {
			this._nativeAccountSetUp = false;
		}
		// SDK setup awaits this refresh's native probe, even if Copilot credentials changed.
		const [proxyOutcome, nativeOutcome] = await Promise.allSettled([
			isCurrent && copilot ? this._fetchProxyModels(copilot.token) : Promise.resolve<readonly IAgentModelInfo[]>([]),
			canAttemptNative ? this._fetchNativeModels(copilot) : Promise.resolve<readonly IAgentModelInfo[]>([]),
		]);
		if (this._store.isDisposed || this._copilot !== copilot) {
			return;
		}
		const attempted = Number(!!copilot) + Number(canAttemptNative);
		const failed = Number(proxyOutcome.status === 'rejected') + Number(nativeOutcome.status === 'rejected');
		if (attempted > 0 && failed === attempted) {
			this._logService.error('[Claude] All attempted model sources failed (merged refresh); keeping last known-good catalog');
		} else {
			const settledCatalog = (outcome: PromiseSettledResult<readonly IAgentModelInfo[]>, label: string): readonly IAgentModelInfo[] => {
				if (outcome.status === 'fulfilled') {
					return outcome.value;
				}
				this._logService.error(outcome.reason, `[Claude] Failed to fetch ${label} models (merged refresh); keeping the other provider`);
				return [];
			};
			const merged = mergeClaudeModelCatalogs(settledCatalog(proxyOutcome, 'proxy'), settledCatalog(nativeOutcome, 'native'));
			this._logService.info(`[Claude] Models refreshed (merged). Count: ${merged.length}, ${merged.map(m => m.name).join(', ')}`);
			this._models.set(merged, undefined);
		}
		// Setup readiness must not get ahead of the catalog.
		this._onDidRefreshModels.fire();
	}

	/** Enumerates without a turn; supported model IDs alone are not evidence of a native account. */
	private async _fetchNativeModels(copilot: IClaudeCopilotConnection | undefined): Promise<readonly IAgentModelInfo[]> {
		const neverYieldingPrompt: AsyncIterable<SDKUserMessage> = {
			[Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<SDKUserMessage>>(() => { /* never resolves */ }) }),
		};
		const options = buildModelEnumerationOptions();
		const query = await this._sdkService.query({ prompt: neverYieldingPrompt, options });
		try {
			const [account, models] = await Promise.all([query.accountInfo(), query.supportedModels()]);
			const isSetUp = isClaudeAccountSetUp(account);
			if (!this._store.isDisposed && this._copilot === copilot) {
				this._nativeAccountSetUp = isSetUp;
			}
			this._logService.info(`[Claude] Native account check: setUp=${isSetUp}, provider=${account.apiProvider ?? 'none'}, tokenSource=${account.tokenSource ?? 'absent'}, apiKeySource=${account.apiKeySource ?? 'absent'}`);
			return isSetUp
				? models.filter(m => m.value !== SDK_DEFAULT_MODEL_VALUE).map(m => fromSdkModelInfo(m, CLAUDE_AGENT_PROVIDER_ID))
				: [];
		} finally {
			query.close();
			options.abortController?.abort();
		}
	}

	/** Keeps only eligible Claude models and places the CAPI chat default first. */
	private async _fetchProxyModels(token: string): Promise<readonly IAgentModelInfo[]> {
		const userAgent = `vscode_claude_code/${this._productService.version}`;
		const all = await this._copilotApiService.models(token, { headers: { 'User-Agent': userAgent }, suppressIntegrationId: true });
		return all
			.filter(isClaudeModel)
			.sort((a, b) => Number(b.is_chat_default) - Number(a.is_chat_default))
			.map(toAgentModelInfo);
	}

	override dispose(): void {
		if (this._store.isDisposed) {
			return;
		}
		super.dispose();
		if (this._copilot) {
			this._replaceCopilot(undefined);
		} else {
			this._models.set([], undefined);
		}
	}
}

function isClaudeModel(model: CCAModel): boolean {
	return model.vendor === 'Anthropic'
		&& !!model.supported_endpoints?.includes('/v1/messages')
		&& !!model.model_picker_enabled
		&& !!model.capabilities?.supports?.tool_calls
		&& tryParseClaudeModelId(model.id) !== undefined;
}

/** Extends the public CAPI type with the reasoning options that `/models` already provides. */
interface IClaudeModelSupports {
	readonly reasoning_effort?: readonly string[];
}

function toAgentModelInfo(model: CCAModel): IAgentModelInfo {
	const supports = model.capabilities?.supports;
	const supportedEfforts = ((supports as IClaudeModelSupports | undefined)?.reasoning_effort ?? []).filter(isClaudeEffortLevel);
	const configSchema = createClaudeThinkingLevelSchema(supportedEfforts);
	const policyState = model.policy?.state as PolicyState | undefined;
	const billing = normalizeCAPIBilling(model.billing);
	const priceCategory = typeof model.model_picker_price_category === 'string' ? model.model_picker_price_category : undefined;
	return {
		provider: CLAUDE_AGENT_PROVIDER_ID,
		id: model.id,
		name: model.name,
		maxContextWindow: model.capabilities?.limits?.max_context_window_tokens,
		maxOutputTokens: model.capabilities?.limits?.max_output_tokens,
		maxPromptTokens: model.capabilities?.limits?.max_prompt_tokens,
		supportsVision: !!supports?.vision,
		...(configSchema ? { configSchema } : {}),
		...(policyState ? { policyState } : {}),
		_meta: createPricingMetaFromBilling(billing, priceCategory),
	};
}

/** Projects a native SDK model without proxy-only policy and billing metadata. */
export function fromSdkModelInfo(model: ModelInfo, provider: AgentProvider): IAgentModelInfo {
	const supportedEfforts = (model.supportedEffortLevels ?? []).filter(isClaudeEffortLevel);
	const configSchema = createClaudeThinkingLevelSchema(supportedEfforts);
	return {
		provider,
		id: model.value,
		name: model.displayName,
		supportsVision: false,
		...(configSchema ? { configSchema } : {}),
	};
}
