/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IAgentHostConnectionsService, IAgentHostSessionResolution } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { getSessionCheckoutBranchProperty } from '../../../../../../platform/agentHost/common/sessionConfigProperties.js';
import type { ResolveSessionConfigResult, SessionConfigSchema } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';
import type { SessionState } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { StateComponents } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { type IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { isUntitledChatSession } from '../../../common/model/chatUri.js';
import type { IChatWidget } from '../../chat.js';
import { AgentHostChatInputPicker } from './agentHostChatInputPicker.js';
import { IAgentHostSessionWorkingDirectoryResolver } from './agentHostSessionWorkingDirectoryResolver.js';
import { IAgentHostNewSessionFolderService } from './agentHostNewSessionFolderService.js';
import { IAgentHostUntitledProvisionalSessionService } from './agentHostUntitledProvisionalSessionService.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { getLocalAgentHostSessionProvider, resolveAgentHostChatSession, toAgentHostBackendSessionUri } from './agentHostSessionUri.js';
import { AgentHostInitialSessionConfig, retrySessionConfigSubscriptionOnCreation } from './agentHostSessionConfigSubscription.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { affectsAgentHostProviderPreference, IAgentHostService, isLocalAgentHostProviderDisabledByPolicy } from '../../../../../../platform/agentHost/common/agentService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { getAgentHostProviderPermissionDefaultSettingId } from '../../../common/agentHostConfigPolicy.js';

/** Mounts the checkout branch picker only while the host offers it. */
export class AgentHostCheckoutBranchPicker extends Disposable {

	private _container: HTMLElement | undefined;

	private readonly _chip = this._register(new MutableDisposable<DisposableStore>());
	private readonly _draftListeners = this._register(new DisposableStore());
	private _slot: HTMLElement | undefined;

	/** Subscription to the active session, replaced when its resource or owning connection changes. */
	private readonly _subRef = this._register(new MutableDisposable<IDisposable & IAgentHostSessionResolution & {
		readonly sub: IAgentSubscription<SessionState>;
		readonly sessionResource: URI;
	}>());

	private _initialResolved: { readonly sessionResource: URI; readonly result: ResolveSessionConfigResult } | undefined;
	private readonly _initialConfig: AgentHostInitialSessionConfig;

	constructor(
		private readonly _widget: IChatWidget,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
		@IAgentHostUntitledProvisionalSessionService private readonly _provisional: IAgentHostUntitledProvisionalSessionService,
		@IAgentHostSessionWorkingDirectoryResolver private readonly _workingDirectoryResolver: IAgentHostSessionWorkingDirectoryResolver,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IAgentHostNewSessionFolderService private readonly _newSessionFolderService: IAgentHostNewSessionFolderService,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostService agentHostService: IAgentHostService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IWorkspaceTrustManagementService workspaceTrustManagementService: IWorkspaceTrustManagementService,
	) {
		super();
		this._initialConfig = this._register(new AgentHostInitialSessionConfig(error => this._logService.warn('[AgentHostCheckoutBranchPicker] Failed to resolve initial session configuration', error), workspaceTrustManagementService));
		this._register(this._initialConfig.onDidInvalidate(() => this._invalidateInitialResolve()));
		this._register(this._widget.onDidChangeViewModel(() => this._reattach()));
		this._register(this._configurationService.onDidChangeConfiguration(event => {
			if (affectsAgentHostProviderPreference(event, true)) {
				this._reattach();
			}
			const sessionResource = this._widget.viewModel?.sessionResource;
			const permissionDefault = sessionResource && getAgentHostProviderPermissionDefaultSettingId(getLocalAgentHostSessionProvider(sessionResource));
			if (sessionResource && permissionDefault && event.affectsConfiguration(permissionDefault) && !this._provisional.get(sessionResource)) {
				this._invalidateInitialResolve();
			}
		}));
		this._register(agentHostService.onAgentHostExit(() => {
			this._initialResolved = undefined;
			this._cancelInitialResolve();
		}));
		this._register(agentHostService.onAgentHostStart(() => {
			const sessionResource = this._widget.viewModel?.sessionResource;
			if (sessionResource && isUntitledChatSession(sessionResource) && getLocalAgentHostSessionProvider(sessionResource)) {
				const resolution = resolveAgentHostChatSession(sessionResource, this._provisional.get(sessionResource), this._connectionsService);
				if (resolution && this._initialConfig.isPending(sessionResource, resolution)) {
					return;
				}
				this._initialResolved = undefined;
				this._cancelInitialResolve();
				this._reattach();
			}
		}));
		this._register(this._connectionsService.onDidChangeSessionResolution(() => {
			const sessionResource = this._widget.viewModel?.sessionResource;
			const resolution = sessionResource ? resolveAgentHostChatSession(sessionResource, this._provisional.get(sessionResource), this._connectionsService) : undefined;
			if (sessionResource && resolution && this._initialConfig.isCurrent(sessionResource, resolution)) {
				return;
			}
			this._initialResolved = undefined;
			this._cancelInitialResolve();
			this._reattach();
		}));
		this._register(this._provisional.onDidChange((sessionResource: URI) => {
			const current = this._widget.viewModel?.sessionResource;
			if (current && current.toString() === sessionResource.toString()) {
				this._reattach();
			}
		}));
		this._reattach();
	}

	render(container: HTMLElement): void {
		this._container = container;
		this._sync();
	}

	getCompactableElements(): readonly HTMLElement[] {
		return this._slot?.classList.contains('agent-host-chat-input-picker-has-icon') ? [this._slot] : [];
	}

	private _reattach(): void {
		this._draftListeners.clear();
		const sessionResource = this._widget.viewModel?.sessionResource;
		const localProvider = sessionResource ? getLocalAgentHostSessionProvider(sessionResource) : undefined;
		const provisionalBackend = sessionResource ? this._provisional.get(sessionResource) : undefined;
		const resolution = sessionResource ? resolveAgentHostChatSession(sessionResource, provisionalBackend, this._connectionsService) : undefined;

		if (!sessionResource || !resolution || (localProvider && isLocalAgentHostProviderDisabledByPolicy(localProvider, this._configurationService))) {
			this._subRef.clear();
			this._initialResolved = undefined;
			this._cancelInitialResolve();
			this._sync();
			return;
		}

		const localBackend = toAgentHostBackendSessionUri(sessionResource, this._connectionsService);
		if (localBackend && localProvider && isUntitledChatSession(sessionResource) && !provisionalBackend) {
			this._subRef.clear();
			this._draftListeners.add(this._newSessionFolderService.onDidChangeFolder(resource => {
				if (isEqual(resource, sessionResource)) {
					this._invalidateInitialResolve();
				}
			}));
			this._draftListeners.add(this._workspaceContextService.onDidChangeWorkspaceFolders(() => this._invalidateInitialResolve()));
			const prepared = this._provisional.getResolvedConfig(sessionResource) ?? this._provisional.getPreparedSessionConfig(sessionResource);
			if (prepared) {
				this._initialResolved = { sessionResource, result: prepared };
			} else {
				void this._refreshInitialResolved(sessionResource, localProvider, resolution);
				if (this._initialResolved?.result !== this._initialConfig.value) {
					this._initialResolved = undefined;
				}
			}
			this._sync();
			return;
		}

		if (!localProvider || !isUntitledChatSession(sessionResource) || !isEqual(this._initialResolved?.sessionResource, sessionResource) || resolution.connection !== this._connectionsService.ambientConnection) {
			this._initialResolved = undefined;
		}
		if (localProvider && isUntitledChatSession(sessionResource) && resolution.connection === this._connectionsService.ambientConnection) {
			const prepared = this._provisional.getPreparedSessionConfig(sessionResource);
			if (prepared) {
				this._initialResolved = { sessionResource, result: prepared };
			}
		}
		this._cancelInitialResolve();
		const current = this._subRef.value;
		if (current && !(current.sub.value instanceof Error) && isEqual(current.sessionResource, sessionResource) && current.connection === resolution.connection && isEqual(current.backendSession, resolution.backendSession)) {
			this._sync();
			return;
		}
		const ref = resolution.connection.getSubscription(StateComponents.Session, resolution.backendSession, 'AgentHostCheckoutBranchPicker');
		const sub = ref.object;
		const listener = Event.any(sub.onDidChange, sub.onDidError ?? Event.None)(() => this._sync());
		const creationListener = retrySessionConfigSubscriptionOnCreation(resolution.connection, resolution.backendSession, sub, () => this._reattach());
		this._subRef.value = {
			...resolution,
			sub,
			sessionResource,
			dispose: () => { creationListener.dispose(); listener.dispose(); ref.dispose(); },
		};
		this._sync();
	}

	private _invalidateInitialResolve(): void {
		const sessionResource = this._widget.viewModel?.sessionResource;
		if (sessionResource && isUntitledChatSession(sessionResource) && getLocalAgentHostSessionProvider(sessionResource)) {
			this._initialResolved = undefined;
			this._cancelInitialResolve();
			this._reattach();
		}
	}

	private _cancelInitialResolve(): void {
		this._initialConfig.clear();
	}

	private async _refreshInitialResolved(sessionResource: URI, provider: string, resolution: IAgentHostSessionResolution): Promise<void> {
		const result = await this._initialConfig.resolve(sessionResource, provider, resolution, this._readWorkingDirectory(), this._provisional.getInitialSessionConfig(provider));
		if (result && result === this._initialConfig.value && isEqual(this._widget.viewModel?.sessionResource, sessionResource) && this._initialConfig.isCurrent(sessionResource, resolution)) {
			this._initialResolved = { sessionResource, result };
			this._sync();
		}
	}

	private _readWorkingDirectory(): URI | undefined {
		const state = this._subRef.value?.sub.value;
		if (state && !(state instanceof Error)) {
			const cwd = state.workingDirectories?.[0];
			return typeof cwd === 'string' ? URI.parse(cwd) : cwd;
		}
		const sessionResource = this._widget.viewModel?.sessionResource;
		return (sessionResource && this._newSessionFolderService.getFolder(sessionResource))
			?? (sessionResource && this._workingDirectoryResolver.resolve(sessionResource))
			?? this._newSessionFolderService.getDefaultFolder()
			?? this._workspaceContextService.getWorkspace().folders[0]?.uri;
	}

	private _readSchema(): SessionConfigSchema | undefined {
		const sessionResource = this._widget.viewModel?.sessionResource;
		if (this._subRef.value && this._subRef.value.sub.value !== undefined) {
			const state = this._subRef.value.sub.value;
			if (!state || state instanceof Error || !state.config) {
				return undefined;
			}
			const overlay = sessionResource ? this._provisional.getResolvedConfig(sessionResource) : undefined;
			return overlay?.schema ?? state.config.schema;
		}
		if (this._initialResolved && sessionResource && this._initialResolved.sessionResource.toString() === sessionResource.toString()) {
			return this._initialResolved.result.schema;
		}
		return undefined;
	}

	private _sync(): void {
		if (!this._container) {
			return;
		}
		const sessionResource = this._widget.viewModel?.sessionResource;
		const isStartedSession = !!sessionResource && !(isUntitledChatSession(sessionResource) && toAgentHostBackendSessionUri(sessionResource, this._connectionsService));
		const schema = this._readSchema();
		const checkout = schema && getSessionCheckoutBranchProperty(schema);
		if (!checkout || (isStartedSession && checkout.schema.sessionMutable !== true)) {
			this._chip.clear();
			return;
		}
		if (this._chip.value) {
			return;
		}
		const store = new DisposableStore();
		this._chip.value = store;
		const chip = store.add(this._instantiationService.createInstance(AgentHostChatInputPicker, this._widget, checkout.key));
		const slot = this._slot = dom.append(this._container, dom.$('.agent-host-generic-chip-slot.chat-input-picker-item'));
		store.add({ dispose: () => { slot.remove(); this._slot = undefined; } });
		chip.render(slot);
	}
}
