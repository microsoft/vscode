/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdir, rm, writeFile } from 'fs/promises';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { join } from '../../../../base/common/path.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { readCopilotUserMessages } from '../../node/copilot/copilotUserMessages.js';

suite('Copilot user messages', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads root user messages and skips replies, subagents, injected and malformed lines', async () => {
		const path = join(process.cwd(), '.build', `copilot-user-messages-${generateUuid()}`);
		await mkdir(path, { recursive: true });
		try {
			const journal = join(path, 'events.jsonl');
			const envelope = { id: 'e', timestamp: '2026-12-10T00:00:00Z', parentId: null };
			await writeFile(journal, [
				{ ...envelope, type: 'user.message', data: { content: 'Fix the build<reminder>ignore</reminder>' } },
				{ ...envelope, type: 'assistant.message', data: { content: 'user.message mentioned', messageId: 'm' } },
				{ ...envelope, type: 'user.message', agentId: 'worker', data: { content: 'Subagent prompt' } },
				{ ...envelope, type: 'user.message', data: { content: 'Injected', source: 'system' } },
				{ ...envelope, type: 'user.message', data: { content: 'x'.repeat(2500) } },
			].map(event => JSON.stringify(event)).join('\n') + '\n{"type":"user.message",');
			assert.deepStrictEqual({
				messages: await readCopilotUserMessages(journal, CancellationToken.None),
				missing: await readCopilotUserMessages(join(path, 'missing.jsonl'), CancellationToken.None),
			}, { messages: ['Fix the build', 'x'.repeat(2000)], missing: [] });
		} finally {
			await rm(path, { recursive: true });
		}
	});
});
