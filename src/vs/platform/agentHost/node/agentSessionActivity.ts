/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAgentHostProviderSessionActivity } from '../common/agentService.js';
import { IRegisteredSession } from './agentSessionRegistry.js';

const DAY = 24 * 60 * 60 * 1000;

/**
 * Counts recent sessions per provider. A session counts as external while it
 * is not adopted, or when it was registered because discovery found it in the
 * provider's own history.
 */
export function summarizeAgentSessionActivity(sessions: readonly Pick<IRegisteredSession, 'provider' | 'startTime' | 'modifiedTime' | 'external' | 'source'>[], now: number): IAgentHostProviderSessionActivity[] {
	const byProvider = new Map<string, { created7d: number; active1d: number; active7d: number; external7d: number }>();
	for (const session of sessions) {
		const created7d = now - session.startTime <= 7 * DAY;
		const active1d = now - session.modifiedTime <= DAY;
		const active7d = now - session.modifiedTime <= 7 * DAY;
		if (!created7d && !active7d) {
			continue;
		}
		const counts = byProvider.get(session.provider) ?? { created7d: 0, active1d: 0, active7d: 0, external7d: 0 };
		counts.created7d += created7d ? 1 : 0;
		counts.active1d += active1d ? 1 : 0;
		counts.active7d += active7d ? 1 : 0;
		counts.external7d += active7d && (session.external || session.source === 'discovery') ? 1 : 0;
		byProvider.set(session.provider, counts);
	}
	return [...byProvider].map(([provider, counts]) => ({ provider, ...counts }));
}
