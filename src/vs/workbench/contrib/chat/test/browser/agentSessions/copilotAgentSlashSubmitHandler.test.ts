/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { CopilotAgentSlashSubmitHandler } from '../../../browser/agentSessions/agentHost/copilotAgentSlashSubmitHandler.js';
import { IChatWidget, IChatWidgetService } from '../../../browser/chat.js';
import { ChatSubmitRequestHandlerService, ChatSubmitRequestOutcome } from '../../../browser/chatSubmitRequestHandlerService.js';
import { ChatInputPart } from '../../../browser/widget/input/chatInputPart.js';
import { SessionType } from '../../../common/chatSessionsService.js';

suite('CopilotAgentSlashSubmitHandler', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('opens the picker for a bare /agent of a Copilot Agent Host chat and sends /agent <name> to the host', async () => {
		const resource = URI.from({ scheme: SessionType.AgentHostCopilot, path: '/untitled-draft' });
		let pickers = 0;
		const widget = upcastPartial<IChatWidget>({ input: upcastPartial<ChatInputPart>({ openModePicker: () => { pickers++; } }) });
		const handlers = new ChatSubmitRequestHandlerService();
		disposables.add(new CopilotAgentSlashSubmitHandler(
			handlers,
			upcastPartial<IChatWidgetService>({ getWidgetBySessionResource: () => widget }),
			upcastPartial<IChatEntitlementService>({ sentiment: {} }),
			new TestConfigurationService(),
			new TestNotificationService(),
		));

		const bare = await handlers.tryHandle({ sessionResource: resource, input: '/agent' });
		const named = await handlers.tryHandle({ sessionResource: resource, input: '/agent Code Reviewer' });
		const legacy = await handlers.tryHandle({ sessionResource: resource.with({ scheme: SessionType.CopilotCLI }), input: '/agent' });
		// The picker opens after the widget has cleared the command.
		const pickersBeforeClear = pickers;
		await timeout(0);
		assert.deepStrictEqual({ bare: bare.outcome, named: named.outcome, legacy: legacy.outcome, pickersBeforeClear, pickers }, {
			bare: ChatSubmitRequestOutcome.Handled,
			named: ChatSubmitRequestOutcome.Continue,
			legacy: ChatSubmitRequestOutcome.Continue,
			pickersBeforeClear: 0,
			pickers: 1,
		});
	});
});
