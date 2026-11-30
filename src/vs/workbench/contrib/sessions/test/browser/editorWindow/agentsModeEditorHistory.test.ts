/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../../base/common/event.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentsModeService, IAgentsModeWillChangeEvent } from '../../../../../services/agentsMode/common/agentsMode.js';
import { IHistoryService } from '../../../../../services/history/common/history.js';
import { AgentsModeEditorHistoryContribution } from '../../../browser/editorWindow/agentsModeEditorHistory.js';

suite('AgentsModeEditorHistoryContribution', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createContribution(isActive: boolean) {
		const willChange = disposables.add(new Emitter<IAgentsModeWillChangeEvent>());
		const didChange = disposables.add(new Emitter<boolean>());
		const calls: string[] = [];
		const agentsModeService = new class extends mock<IAgentsModeService>() {
			override readonly isActive = isActive;
			override readonly onWillChange = willChange.event;
			override readonly onDidChange = didChange.event;
		};
		const historyService = new class extends mock<IHistoryService>() {
			override saveRecentlyOpened(): void { calls.push('save'); }
			override restoreRecentlyOpened(): void { calls.push('restore'); }
		};
		disposables.add(new AgentsModeEditorHistoryContribution(agentsModeService, historyService));
		const record = (step: () => void) => { calls.splice(0); step(); return calls.splice(0); };
		return { willChange, didChange, calls, record };
	}

	test('restores a history still saved when the window starts outside Agents mode, before it listens, and leaves it saved when the window starts in the mode', () => {
		assert.deepStrictEqual({
			outsideMode: createContribution(false).calls,
			inMode: createContribution(true).calls,
		}, {
			outsideMode: ['restore'],
			inMode: [],
		});
	});

	test('saves the history when the window enters Agents mode and restores it when it leaves, however it switches, and leaves it alone when a switch fails', () => {
		const { willChange, didChange, record } = createContribution(false);
		assert.deepStrictEqual({
			enter: record(() => { willChange.fire({ active: true, resumed: false }); didChange.fire(true); }),
			leave: record(() => { willChange.fire({ active: false, resumed: false }); didChange.fire(false); }),
			// Entering fails after the window was about to enter: the history was not cleared, and the next entry keeps what it saved
			failedEntry: record(() => willChange.fire({ active: true, resumed: false })),
			enterAgain: record(() => { willChange.fire({ active: true, resumed: false }); didChange.fire(true); }),
			// Leaving fails before the window left: the history stays saved until it leaves, or starts outside the mode
			failedLeave: record(() => willChange.fire({ active: false, resumed: false })),
			leaveAgain: record(() => { willChange.fire({ active: false, resumed: false }); didChange.fire(false); }),
		}, {
			enter: ['save'],
			leave: ['restore'],
			failedEntry: ['save'],
			enterAgain: ['save'],
			failedLeave: [],
			leaveAgain: ['restore'],
		});
	});
});
