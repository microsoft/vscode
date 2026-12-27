/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, type IObservable } from '../../../../../../base/common/observable.js';
import { localize } from '../../../../../../nls.js';
import type { ErrorInfo } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { ChatInputNotificationSeverity, IChatInputNotificationService } from '../../widget/input/chatInputNotificationService.js';

/**
 * Shows, in the chat input of an agent's sessions, why the agent host couldn't
 * load the agent's models, while the host reports a catalog error with a
 * message (see `readAgentModelCatalogError`).
 */
export class AgentHostModelCatalogErrorNotification extends Disposable {

	private static _instanceCount = 0;

	/** Not derived from the session type: the id is sent with notification telemetry, and remote session types contain the host's address. */
	private readonly _id = `agentHost.modelCatalogError.${++AgentHostModelCatalogErrorNotification._instanceCount}`;
	private _shownMessage: string | undefined;

	constructor(
		private readonly _sessionType: string,
		catalogError: IObservable<ErrorInfo | undefined>,
		@IChatInputNotificationService private readonly _chatInputNotificationService: IChatInputNotificationService,
	) {
		super();
		this._register(autorun(reader => this._update(catalogError.read(reader))));
		this._register(toDisposable(() => this._update(undefined)));
	}

	private _update(error: ErrorInfo | undefined): void {
		// Setting an unchanged notification again would bring back a dismissed one.
		if (error?.message === this._shownMessage) {
			return;
		}
		this._shownMessage = error?.message;
		if (!error) {
			this._chatInputNotificationService.deleteNotification(this._id);
			return;
		}
		this._chatInputNotificationService.setNotification({
			id: this._id,
			severity: ChatInputNotificationSeverity.Error,
			message: localize('agentHost.modelCatalogError.message', "Models couldn't be loaded"),
			// The host writes the message, so it is shown as plain text.
			description: error.message,
			actions: [],
			dismissible: true,
			autoDismissOnMessage: false,
			sessionTypes: [this._sessionType],
		});
	}
}
