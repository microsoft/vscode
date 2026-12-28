/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IChatWindowService } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import './chatWindowActions.js';
import './chatWindowDragOut.js';
import './openChatInWindow.js';
import { registerSessionChatViewEditor } from '../../../../workbench/contrib/sessions/browser/chatEditor/chatEditor.js';
import { SessionsChatWindowProvider } from './sessionsChatWindowProvider.js';

// The chat of a session shows as an editor: in the chat part of a chat window, and moved into the main window's editors
registerSessionChatViewEditor();

/** Provides the chat windows of the Agents window: what they show of a session, their chrome and their look. */
export class SessionsChatWindowProviderContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsChatWindowProvider';

	constructor(
		@IChatWindowService chatWindowService: IChatWindowService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		const provider = this._register(instantiationService.createInstance(SessionsChatWindowProvider));
		this._register(chatWindowService.registerProvider(provider));
	}
}

registerWorkbenchContribution2(SessionsChatWindowProviderContribution.ID, SessionsChatWindowProviderContribution, WorkbenchPhase.BlockRestore);
