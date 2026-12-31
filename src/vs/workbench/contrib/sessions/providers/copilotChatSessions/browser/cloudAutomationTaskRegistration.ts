/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, observableFromEvent, observableFromPromise } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { observableConfigValue } from '../../../../../../platform/observable/common/platformObservableUtils.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { logSettingExperimentTrigger } from '../../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IExtensionService } from '../../../../../services/extensions/common/extensions.js';
import { IChatSessionsService, SessionType } from '../../../../chat/common/chatSessionsService.js';
import { CHAT_CLOUD_AUTOMATIONS_CORE_HISTORY_SETTING } from '../../../../chat/common/automations/automationsEnabled.js';
import { ChatAgentLocation, ChatModeKind } from '../../../../chat/common/constants.js';
import { IChatAgentService } from '../../../../chat/common/participants/chatAgents.js';
import { CloudAutomationStore } from './cloudAutomationStore.js';
import { CloudAutomationTaskConversations, cloudAutomationTaskId } from './cloudAutomationTaskConversations.js';
import { ICloudAutomationTaskAccess } from './githubCloudAutomationStore.js';

/** Keeps the legacy type under a single owner; History can instead open a run under a private core type. */
export class CloudAutomationTaskRegistration extends Disposable {
	private readonly controllers = new Map<string, CloudAutomationTaskConversations>();
	private enableHistoryController?: () => void;
	private readonly extensionOwnsCloud: IObservable<boolean>;
	private readonly cloudEnabled: IObservable<boolean>;
	private readonly extensionsReady: Promise<boolean>;

	constructor(
		private readonly automations: CloudAutomationStore,
		@IExtensionService extensions: IExtensionService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IChatSessionsService private readonly sessions: IChatSessionsService,
		@IChatAgentService private readonly agents: IChatAgentService,
		@ILogService private readonly log: ILogService,
		@IProductService private readonly product: IProductService,
		@ITelemetryService private readonly telemetry: ITelemetryService,
	) {
		super();
		const type = SessionType.CopilotCloud;
		this.extensionsReady = extensions.whenInstalledExtensionsRegistered();
		const ready = observableFromPromise(this.extensionsReady);
		this.extensionOwnsCloud = observableFromEvent(this, extensions.onDidChangeExtensions, () => extensions.extensions.some(extension =>
			extension.contributes?.chatSessions?.some(entry => entry.type === type || entry.alternativeIds?.includes(type))));
		this.cloudEnabled = observableConfigValue('github.copilot.chat.cloudAgent.enabled', true, configuration);
		const access = derived(this, reader => ready.read(reader).value && this.cloudEnabled.read(reader)
			? automations.taskAccess.read(reader) : undefined);
		this._register(autorun(reader => {
			const current = access.read(reader);
			if (!current || this.extensionOwnsCloud.read(reader)) {
				return;
			}
			this.register(type, current, reader.store);
		}));
		this._register(autorun(reader => {
			const current = access.read(reader);
			if (!current || this.product.quality !== 'insider') {
				return;
			}
			const store = reader.store;
			this.enableHistoryController = () => this.register(SessionType.CloudAutomationRun, current, store);
			reader.store.add(toDisposable(() => this.enableHistoryController = undefined));
		}));
	}

	private register(type: string, access: ICloudAutomationTaskAccess, store: DisposableStore): void {
		const { sessions, agents } = this;
		if (this.controllers.has(type) || sessions.getChatSessionContribution(type) || agents.getAgent(type, true)) {
			return;
		}
		const controller = store.add(new CloudAutomationTaskConversations(access, this.log, this.telemetry));
		this.controllers.set(type, controller);
		store.add(toDisposable(() => this.controllers.delete(type)));
		const name = type === SessionType.CopilotCloud ? 'cloud' : SessionType.CloudAutomationRun;
		const displayName = localize('cloudAutomationTask.agent', "Cloud");
		const description = localize('cloudAutomationTask.description', "Continue an existing GitHub cloud automation run.");
		store.add(sessions.registerChatSessionContribution({
			type, name, displayName, description, hideFromSessionTypePicker: true, canDelegate: false, supportsDelegation: false, requiresCopilotSignIn: true,
		}));
		store.add(sessions.registerChatSessionContentProvider(type, controller));
		store.add(sessions.registerChatSessionItemController(type, controller));
		store.add(agents.registerDynamicAgent({
			id: type, name, fullName: displayName, description, extensionId: new ExtensionIdentifier('vscode.cloud-automations'),
			extensionDisplayName: displayName, extensionVersion: undefined, extensionPublisherId: 'vscode', isCore: true,
			locations: [ChatAgentLocation.Chat], modes: [ChatModeKind.Agent], metadata: { themeIcon: Codicon.cloud }, slashCommands: [], disambiguation: [],
		}, {
			invoke: async (request, progress, history, token) => {
				if (request.sessionResource.scheme !== type || this.controllers.get(type) !== controller || !controller.hasOpened(request.sessionResource)) {
					throw new Error(localize('cloudAutomationTask.existingOnly', "Open an existing cloud automation run to reply."));
				}
				const session = await sessions.getOrCreateChatSession(request.sessionResource, token);
				if (this.controllers.get(type) !== controller || !session.requestHandler) {
					throw new Error(localize('cloudAutomationTask.unavailable', "The automation run is no longer available."));
				}
				await session.requestHandler(request, progress, history, token);
				return {};
			},
		}));
	}

	async resourceForHistory(resource: URI, hasLiveExtensionChat: boolean): Promise<URI> {
		await this.extensionsReady;
		if (!this.cloudEnabled.get()) {
			throw new Error(localize('cloudAutomationTask.disabled', "The Cloud agent is disabled."));
		}
		const id = cloudAutomationTaskId(resource);
		if (!id || resource.scheme !== SessionType.CopilotCloud || !this.enableHistoryController || !this.extensionOwnsCloud.get() || !this.automations.taskAccess.get()?.isKnownRun(id) || hasLiveExtensionChat) {
			return resource;
		}
		logSettingExperimentTrigger(this.telemetry, CHAT_CLOUD_AUTOMATIONS_CORE_HISTORY_SETTING);
		const core = resource.with({ scheme: SessionType.CloudAutomationRun });
		if (this.controllers.get(core.scheme)?.hasOpened(core)) {
			return core;
		}
		if (this.configuration.getValue<boolean>(CHAT_CLOUD_AUTOMATIONS_CORE_HISTORY_SETTING) !== true) {
			return resource;
		}
		this.enableHistoryController();
		return core;
	}

	/** Undefined delegates to the extension; false never falls back to activation or to creating a chat. */
	async resolve(resource: URI): Promise<boolean | undefined> {
		await this.extensionsReady;
		if (!this.cloudEnabled.get()) {
			return false;
		}
		if (resource.scheme === SessionType.CloudAutomationRun) {
			if (!this.controllers.has(resource.scheme) && this.configuration.getValue<boolean>(CHAT_CLOUD_AUTOMATIONS_CORE_HISTORY_SETTING)) {
				this.enableHistoryController?.();
			}
		} else if (this.extensionOwnsCloud.get()) {
			return undefined;
		}
		return !!await this.controllers.get(resource.scheme)?.resolveChatSessionItem(resource, CancellationToken.None);
	}
}
