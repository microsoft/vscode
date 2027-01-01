/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { Event } from '../../../../base/common/event.js';
import { derived, IReader, observableFromEvent, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IChatSessionContext, IActiveChatSessionService } from '../common/activeChatSessionService.js';
import { getChatSessionType, isUntitledChatSession } from '../common/model/chatUri.js';
import { IAgentHostUntitledProvisionalSessionService } from './agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { IAgentHostCustomizationService } from './agentSessions/agentHost/agentHostCustomizationService.js';
import { isAgentHostSessionResource } from '../common/chatSessionsService.js';
import { IChatWidgetService } from './chat.js';

export class ActiveChatSessionService extends Disposable implements IActiveChatSessionService {
	declare readonly _serviceBrand: undefined;

	private readonly reboundSession = observableValue<{ readonly from: URI; readonly to: URI } | undefined>(this, undefined);
	private focusedProvisional: { readonly resource: URI; readonly backend: URI } | undefined;
	private readonly focusedSession;
	private readonly workspaceFolders;
	private readonly customizationsChanged;

	readonly activeContext = derived<IChatSessionContext | undefined>(this, reader => {
		this.focusedSession.read(reader);
		const widget = this.chatWidgetService.lastFocusedWidget;
		if (!widget) {
			return undefined;
		}
		const resource = widget.viewModel?.sessionResource;
		const pending = widget.input.pendingDelegationTarget;
		if (!resource || pending && pending !== getChatSessionType(resource)) {
			return { sessionResource: undefined, sessionType: pending, projectRoot: this.workspaceFolders.read(reader)[0]?.uri };
		}
		const rebound = this.reboundSession.read(reader);
		return this.getContext(rebound && isEqual(rebound.from, resource) ? rebound.to : resource, reader);
	});

	constructor(
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IAgentHostUntitledProvisionalSessionService provisionalSessionService: IAgentHostUntitledProvisionalSessionService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IAgentHostCustomizationService private readonly agentHostCustomizationService: IAgentHostCustomizationService,
	) {
		super();
		this.focusedSession = observableSignalFromEvent(this, Event.any(chatWidgetService.onDidChangeFocusedSession, chatWidgetService.onDidRemoveWidget));
		this.workspaceFolders = observableFromEvent(this, workspaceContextService.onDidChangeWorkspaceFolders, () => workspaceContextService.getWorkspace().folders);
		this.customizationsChanged = observableSignalFromEvent(this, agentHostCustomizationService.onDidChangeCustomizations);
		this._register(provisionalSessionService.onDidChange(resource => {
			const focused = chatWidgetService.lastFocusedWidget?.viewModel?.sessionResource;
			const backend = provisionalSessionService.get(resource);
			if (isEqual(focused, resource)) {
				this.focusedProvisional = backend ? { resource, backend } : undefined;
			} else if (focused && isUntitledChatSession(focused) && backend && this.focusedProvisional
				&& isEqual(focused, this.focusedProvisional.resource) && isEqual(backend, this.focusedProvisional.backend)) {
				this.reboundSession.set({ from: focused, to: resource }, undefined);
			}
		}));
	}

	getContext(resource: URI, reader?: IReader): IChatSessionContext {
		let projectRoot: URI | undefined;
		if (isAgentHostSessionResource(resource)) {
			this.customizationsChanged.read(reader);
			projectRoot = this.agentHostCustomizationService.getClientWorkingDirectoryUris(resource)[0];
		} else {
			projectRoot = this.workspaceFolders.read(reader)[0]?.uri;
		}
		return { sessionResource: resource, sessionType: getChatSessionType(resource), projectRoot };
	}
}

registerSingleton(IActiveChatSessionService, ActiveChatSessionService, InstantiationType.Delayed);
