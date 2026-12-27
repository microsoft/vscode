/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { assert, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as vscode from 'vscode';
import { type IDebugLogEntry, NullChatDebugFileLoggerService } from '../../../../platform/chat/common/chatDebugFileLoggerService';
import { ConfigKey } from '../../../../platform/configuration/common/configurationService';
import { DefaultsOnlyConfigurationService } from '../../../../platform/configuration/common/defaultsOnlyConfigurationService';
import { InMemoryConfigurationService } from '../../../../platform/configuration/test/common/inMemoryConfigurationService';
import { NullExperimentationService } from '../../../../platform/telemetry/common/nullExperimentationService';
import { NullTelemetryService } from '../../../../platform/telemetry/common/nullTelemetryService';
import { TestLogService } from '../../../../platform/testing/common/testLogService';
import { CancellationToken } from '../../../../util/vs/base/common/cancellation';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { OTelChatDebugLogProviderContribution } from '../otelChatDebugLogProvider';

vi.mock('vscode', async importOriginal => ({
	...await importOriginal<typeof import('vscode')>(),
	chat: { registerChatDebugLogProvider: vi.fn(() => ({ dispose() { } })) },
	ChatDebugUserMessageEvent: class {
		constructor(public message: string, public created: Date) { }
	},
	ChatDebugAgentResponseEvent: class {
		constructor(public message: string, public created: Date) { }
	},
	ChatDebugMessageSection: class {
		constructor(public name: string, public content: string) { }
	},
}));

describe('OTelChatDebugLogProvider', () => {
	it('preserves full user and agent message details across export and import', async () => {
		const store = new DisposableStore();
		onTestFinished(() => store.dispose());
		const defaults = store.add(new DefaultsOnlyConfigurationService());
		const config = store.add(new InMemoryConfigurationService(defaults));
		await config.setConfig(ConfigKey.Advanced.ChatDebugFileLogging, true);

		const content = 'Repeat this: \u96a3\u5140\u{26221}';
		const text = 'x'.repeat(200) + 'QaV9S\uff38\u03b2\u011b\ue21e\u{2b138}';
		const response = JSON.stringify([{ role: 'assistant', parts: [{ type: 'text', content: text }] }]);
		const fileLogger = new class extends NullChatDebugFileLoggerService {
			override async readEntries(): Promise<IDebugLogEntry[]> {
				const base = { sid: 'session', dur: 0, status: 'ok' } as const;
				return [
					{ ...base, ts: 1, type: 'user_message', name: 'user_message', spanId: 'user', attrs: { content } },
					{ ...base, ts: 2, type: 'agent_response', name: 'agent_response', spanId: 'agent', attrs: { response, reasoning: 'Thinking' } },
					{ ...base, ts: 3, type: 'agent_response', name: 'agent_response', spanId: 'final', attrs: { response: 'Done.' } },
				];
			}
		}();
		const telemetry = store.add(new NullTelemetryService());
		store.add(new OTelChatDebugLogProviderContribution(fileLogger, new TestLogService(), config, new NullExperimentationService(), telemetry));
		const [provider] = vi.mocked(vscode.chat.registerChatDebugLogProvider).mock.calls[0];
		const token = CancellationToken.None;
		const session = vscode.Uri.parse(`vscode-chat-session://local/${Buffer.from('session').toString('base64url')}`);
		const data = await provider.provideChatDebugLogExport?.(session, { coreEvents: [] }, token);
		assert(data);
		expect(new TextDecoder().decode(data)).toContain('QaV9S');

		const imported = await provider.resolveChatDebugLogImport?.(data, token);
		assert(imported);
		const events = await provider.provideChatDebugLog(imported.uri, { report() { } }, token);
		assert(events);
		const details = await Promise.all(events.map(event => provider.resolveChatDebugLogEvent?.(event.id!, token)));
		expect(details).toMatchObject([
			{ id: 'user', sections: [{ name: 'User Request', content }] },
			{ id: 'agent', sections: [{ name: 'Response', content: response }, { name: 'Reasoning', content: 'Thinking' }] },
			{ id: 'final', sections: [{ name: 'Response', content: 'Done.' }] },
		]);
	});
});
