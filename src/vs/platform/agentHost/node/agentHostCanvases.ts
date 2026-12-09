/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getErrorMessage } from '../../../base/common/errors.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import { toAgentCanvasRegistry } from '../common/agent.js';
import { IAgentHostSessionStateStore } from '../common/agentHostSessionStateStore.js';
import { IAgentHostCredentialSource } from '../common/agentHostCredentials.js';
import { AgentHostCanvasesEnabledConfigKey, platformRootSchema } from '../common/agentHostSchema.js';
import { CanvasRegistryStatus } from '../common/state/protocol/channels-canvases/state.js';
import { AgentConfigurationService, IAgentConfigurationService } from './agentConfigurationService.js';
import { IAgentHostCanvasSources } from './agentHostCanvasSources.js';
import { createAgentChatContext } from './agentChatContext.js';
import { IAgentHostAuthenticationService } from './agentHostAuthenticationService.js';
import { IAgentHostProviderService } from './agentHostProviderService.js';
import { AgentHostStateManager, IAgentHostStateManager } from './agentHostStateManager.js';

export const IAgentHostCanvases = createDecorator<IAgentHostCanvases>('agentHostCanvases');

export interface IAgentHostCanvases {
	readonly _serviceBrand: undefined;
	observe(resource: URI): void;
	materialize(resource: string, credentials?: IAgentHostCredentialSource): Promise<void>;
}

/** Owns discovery demand independently of chat rendering and provider startup. */
export class AgentHostCanvases extends Disposable implements IAgentHostCanvases {
	declare readonly _serviceBrand: undefined;
	private readonly _materializations = new Map<string, { readonly activate: boolean; readonly promise: Promise<void> }>();

	constructor(
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IAgentHostProviderService private readonly _providers: IAgentHostProviderService,
		@IAgentHostCanvasSources private readonly _sources: IAgentHostCanvasSources,
		@IAgentHostAuthenticationService private readonly _authentication: IAgentHostAuthenticationService,
		@IAgentHostSessionStateStore private readonly _sessionStateStore: IAgentHostSessionStateStore,
		@IAgentConfigurationService private readonly _configuration: AgentConfigurationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(_stateManager.onDidUnregisterChat(({ chat }) => {
			for (const resource of this._materializations.keys()) {
				if (_stateManager.getCanvasCollection(resource)?.chat === chat || !_stateManager.getCanvasCollection(resource)) {
					this._materializations.delete(resource);
				}
			}
		}));
		this._register(_sources.onDidChangeCanvases(() => this._republishHostCanvases()));
	}

	observe(resource: URI): void {
		void this._refresh(resource.toString(), false);
	}

	materialize(resource: string, credentials?: IAgentHostCredentialSource): Promise<void> {
		return this._refresh(resource, true, credentials);
	}

	private _refresh(resource: string, activate: boolean, credentials?: IAgentHostCredentialSource): Promise<void> {
		const collection = this._stateManager.getCanvasCollection(resource);
		const existing = this._materializations.get(resource);
		if (existing) {
			return activate && (!existing.activate || collection?.state.registry.status === CanvasRegistryStatus.Error)
				? existing.promise.then(() => this._refresh(resource, true, credentials))
				: existing.promise;
		}
		if (!collection || this._store.isDisposed
			|| this._configuration.getRootValue(platformRootSchema, AgentHostCanvasesEnabledConfigKey) !== true
			|| collection.state.registry.status === CanvasRegistryStatus.Ready
			|| collection.state.registry.status === CanvasRegistryStatus.Loading
			|| (!activate && collection.state.registry.status === CanvasRegistryStatus.Error)) {
			return Promise.resolve();
		}
		const session = this._stateManager.getChatOwner(collection.chat);
		const provider = session ? this._providers.getProviderForChat(session, collection.chat) : undefined;
		// A provider that implements canvases natively reports its own registry; the host's sources serve every chat, so
		// a chat whose provider has none is served by them alone.
		const native = provider?.getDescriptor().capabilities?.canvases ? provider : undefined;
		if (!session || !provider || (!native && !this._sources.hasSources.get())) {
			return Promise.resolve();
		}
		const chat = URI.parse(collection.chat);
		const sessionUri = URI.parse(session);
		const context = createAgentChatContext(this._stateManager, this._authentication, sessionUri, chat,
			this._stateManager.resolveChatStorageResource(session, collection.chat), this._sessionStateStore.peek(sessionUri));
		const current = () => !this._store.isDisposed && this._stateManager.getCanvasCollection(resource) === collection
			&& this._configuration.getRootValue(platformRootSchema, AgentHostCanvasesEnabledConfigKey) === true;
		if (activate) {
			this._stateManager.setCanvasRegistry(collection.chat, { status: CanvasRegistryStatus.Loading });
		}
		const registryAtStart = this._stateManager.getProviderCanvasRegistry(collection.chat);
		const canPublish = () => current() && this._stateManager.getProviderCanvasRegistry(collection.chat) === registryAtStart;
		const operation = (async () => {
			try {
				if (this._sources.hasSources.get()) {
					await this._publishHostExtensions(collection.chat, sessionUri, chat);
				}
				if (!native) {
					if (canPublish()) {
						this._stateManager.setCanvasRegistry(collection.chat, { status: CanvasRegistryStatus.Ready, extensions: [] });
					}
				} else if (activate && provider.materializeSessionCanvases) {
					await provider.materializeSessionCanvases(sessionUri, chat, { ...context, ...(credentials ? { credentials } : {}) });
				} else {
					if (activate && !provider.listSessionCanvases) {
						throw new Error('Canvas inventory is unavailable for this provider.');
					}
					const canvases = await provider.listSessionCanvases?.(sessionUri, chat, context);
					if (canvases !== undefined && canPublish()) {
						this._stateManager.setCanvasRegistry(collection.chat, { status: CanvasRegistryStatus.Ready, ...toAgentCanvasRegistry(canvases) });
					}
				}
			} catch (error) {
				if (canPublish()) {
					this._stateManager.setCanvasRegistry(collection.chat, {
						status: CanvasRegistryStatus.Error,
						error: { errorType: 'canvasRegistryFailed', message: getErrorMessage(error) },
					});
					this._logService.error('[AgentHostCanvases] Canvas discovery failed', error);
				}
			}
		})();
		const refresh = operation.finally(() => {
			if (this._materializations.get(resource)?.promise === refresh) {
				this._materializations.delete(resource);
			}
		});
		this._materializations.set(resource, { activate, promise: refresh });
		return refresh;
	}

	/** Declares the canvases of the host's sources for a chat. A source's failure never fails the chat's registry. */
	private async _publishHostExtensions(chat: string, session: URI, chatUri: URI): Promise<void> {
		const canvases = await this._sources.listCanvases({ session, chat: chatUri });
		if (this._store.isDisposed) {
			return;
		}
		this._stateManager.setHostCanvasExtensions(chat, toAgentCanvasRegistry(canvases).extensions);
	}

	/** Brings the registries that already exist up to date with the host's sources. */
	private _republishHostCanvases(): void {
		if (this._store.isDisposed) {
			return;
		}
		const enabled = this._configuration.getRootValue(platformRootSchema, AgentHostCanvasesEnabledConfigKey) === true;
		if (enabled && this._sources.hasSources.get()) {
			// Chats subscribed before the first source registered have no collection yet, and providers without canvases of their own never allocate one.
			for (const chat of this._stateManager.getLiveChats()) {
				const session = this._stateManager.getChatOwner(chat);
				if (session && this._providers.getProviderForChat(session, chat)) {
					this._stateManager.ensureCanvasCollection(chat);
				}
			}
		}
		for (const chat of this._stateManager.getChatsWithCanvasCollection()) {
			const session = this._stateManager.getChatOwner(chat);
			if (session && this._stateManager.getProviderCanvasRegistry(chat) !== undefined) {
				if (!enabled) {
					// Canvases were turned off: registries that already exist stop advertising the host's extensions.
					this._stateManager.setHostCanvasExtensions(chat, []);
					continue;
				}
				void this._publishHostExtensions(chat, URI.parse(session), URI.parse(chat)).catch(error => this._logService.error('[AgentHostCanvases] Updating host canvases failed', error));
			}
		}
	}
}
