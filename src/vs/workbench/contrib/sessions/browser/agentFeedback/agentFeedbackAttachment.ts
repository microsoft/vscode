/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap } from '../../../../../base/common/lifecycle.js';
import { autorun, IReader } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { IAgentFeedbackService } from '../agentFeedback.js';
import { AgentFeedbackState } from '../agentFeedbackModel.js';
import { ATTACHMENT_ID_PREFIX, createAgentFeedbackVariableEntry } from '../agentFeedbackAttachmentEntry.js';
import { IChatWidgetService } from '../../../chat/browser/chat.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { isAgentHostProviderId } from '../../common/agentHostSessionsProvider.js';

import { isFeedbackOnDeletedFile } from './agentFeedbackEditorUtils.js';

/**
 * Keeps the "N feedback items" attachment in the chat input in sync with the
 * AgentFeedbackService. One attachment per session resource, updated reactively.
 * Clears feedback after the chat prompt is sent.
 */
export class AgentFeedbackAttachmentContribution extends Disposable {

	static readonly ID = 'workbench.contrib.agentFeedbackAttachment';

	private readonly _attachmentObservers = this._store.add(new DisposableMap<string>());

	/** Track onDidAcceptInput subscriptions per widget session */
	private readonly _widgetListeners = this._store.add(new DisposableMap<string>());

	constructor(
		@IAgentFeedbackService private readonly _agentFeedbackService: IAgentFeedbackService,
		@IChatWidgetService private readonly _chatWidgetService: IChatWidgetService,
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
	) {
		super();

		this._store.add(this._agentFeedbackService.onDidChangeFeedback(e => {
			if (this._isAgentHostSession(e.sessionResource)) {
				return;
			}
			const key = e.sessionResource.toString();
			this._attachmentObservers.deleteAndDispose(key);
			if (!e.feedbackItems.some(item => item.state === AgentFeedbackState.Accepted)) {
				this._updateAttachment(e.sessionResource);
				this._widgetListeners.deleteAndDispose(key);
				return;
			}
			this._attachmentObservers.set(key, autorun(reader => {
				this._updateAttachment(e.sessionResource, reader);
				this._ensureAcceptListener(e.sessionResource);
			}));
		}));
	}

	private _isAgentHostSession(sessionResource: URI): boolean {
		const session = this._sessionsManagementService.getSession(sessionResource);
		return session ? isAgentHostProviderId(session.providerId) : false;
	}

	private _getAttachableFeedback(sessionResource: URI, reader?: IReader) {
		const changes = this._agentFeedbackService.getChatChanges(sessionResource, reader);
		return this._agentFeedbackService.getFeedback(sessionResource).filter(item =>
			item.state === AgentFeedbackState.Accepted && !isFeedbackOnDeletedFile(item.resourceUri, changes));
	}

	private _updateAttachment(sessionResource: URI, reader?: IReader): void {
		const feedbackItems = this._getAttachableFeedback(sessionResource, reader);
		const widget = this._chatWidgetService.getWidgetBySessionResource(sessionResource);
		if (!widget) {
			return;
		}

		const attachmentId = ATTACHMENT_ID_PREFIX + sessionResource.toString();

		if (feedbackItems.length === 0) {
			widget.attachmentModel.delete(attachmentId);
			return;
		}

		const entry = createAgentFeedbackVariableEntry(sessionResource, feedbackItems);

		// Upsert
		widget.attachmentModel.delete(attachmentId);
		widget.attachmentModel.addContext(entry);
	}

	/**
	 * Ensure we listen for the chat widget's submit event so we can clear feedback after send.
	 */
	private _ensureAcceptListener(sessionResource: URI): void {
		const key = sessionResource.toString();
		if (this._widgetListeners.has(key)) {
			return;
		}

		const widget = this._chatWidgetService.getWidgetBySessionResource(sessionResource);
		if (!widget) {
			return;
		}

		this._widgetListeners.set(key, widget.onDidSubmitAgent(() => {
			const feedbackIds = this._getAttachableFeedback(sessionResource).map(item => item.id);
			this._widgetListeners.deleteAndDispose(key);
			if (feedbackIds.length) {
				this._agentFeedbackService.markFeedbackSubmitted(sessionResource, feedbackIds);
			}
		}));
	}
}
