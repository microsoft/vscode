/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { SessionEvent } from '@microsoft/copilot-sdk';
import { createReadStream } from 'fs';
import { createInterface } from 'readline';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { isSyntheticUserMessage } from './copilotFusionEventIdentity.js';
import { stripPromptScaffolding } from './mapSessionEvents.js';

const maxUserMessageLength = 2000;

/**
 * Streams a Copilot `events.jsonl` journal and returns the text of the user's own root-level messages, oldest first,
 * without starting the SDK. Subagent and runtime-injected messages are skipped, as in restored history. A missing file
 * yields no messages; reading stops when `token` is cancelled.
 */
export async function readCopilotUserMessages(path: string, token: CancellationToken): Promise<string[]> {
	const stream = createReadStream(path, { encoding: 'utf8' });
	const lines = createInterface({ input: stream, crlfDelay: Infinity });
	const messages: string[] = [];
	try {
		for await (const line of lines) {
			if (token.isCancellationRequested) {
				break;
			}
			if (!line.includes('"user.message"')) {
				continue;
			}
			let event: SessionEvent;
			try {
				event = JSON.parse(line);
			} catch {
				continue;
			}
			if (event?.type === 'user.message' && !event.agentId && typeof event.data?.content === 'string' && !isSyntheticUserMessage(event)) {
				const text = stripPromptScaffolding(event.data.content);
				if (text) {
					messages.push(text.slice(0, maxUserMessageLength));
				}
			}
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
			throw error;
		}
	} finally {
		lines.close();
		stream.destroy();
	}
	return messages;
}
