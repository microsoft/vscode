/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { WorkPresentationServerToolName } from '../../common/serverToolNames.js';
import { buildDefaultChatUri, SessionStatus } from '../../common/state/sessionState.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { AgentServerToolHost } from '../../node/shared/agentServerToolHost.js';
import { getServerToolDisplay } from '../../node/shared/serverToolGroups.js';
import { createWorkPresentationServerToolGroup, PRESENTED_WORK_RESULT } from '../../node/shared/workPresentationServerTools.js';

suite('Work Presentation Server Tools', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createHarness(enabled: boolean, existingFiles: readonly string[] = []) {
		const sessionUri = 'copilot:/presentation';
		const stateManager = store.add(new AgentHostStateManager(new NullLogService()));
		stateManager.createSession({
			resource: sessionUri,
			provider: 'copilot',
			title: 'Presentation',
			status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(),
			modifiedAt: new Date(0).toISOString(),
			defaultChat: buildDefaultChatUri(sessionUri),
		});
		const existing = new Set(existingFiles.map(path => URI.file(path).toString()));
		const host = new AgentServerToolHost(stateManager, [createWorkPresentationServerToolGroup({
			isEnabled: () => enabled,
			exists: async resource => existing.has(resource.toString()),
		})]);
		return {
			offered: () => host.getDefinitionsForSession(sessionUri).map(definition => definition.name),
			execute: async (args: unknown) => host.executeTool(buildDefaultChatUri(sessionUri), WorkPresentationServerToolName.PresentWork, args),
		};
	}

	const fix = {
		kind: 'fix',
		title: 'Tab titles no longer flicker',
		solution: 'Render titles only when they change.',
		media: [
			{ type: 'video', role: 'before', path: '/work/before.mp4' },
			{ type: 'video', role: 'after', path: '/work/after.mp4' },
		],
		actions: [{ label: 'Create PR', prompt: 'Create a pull request.', primary: true }],
	};

	test('is offered only while the setting is on', async () => {
		assert.deepStrictEqual({ enabled: createHarness(true).offered(), disabled: createHarness(false).offered() }, { enabled: [WorkPresentationServerToolName.PresentWork], disabled: [] });
		await assert.rejects(() => createHarness(false, ['/work/before.mp4', '/work/after.mp4']).execute(fix), /is disabled/);
	});

	test('presents valid work whose media exist', async () => {
		assert.strictEqual(await createHarness(true, ['/work/before.mp4', '/work/after.mp4']).execute(fix), PRESENTED_WORK_RESULT);
	});

	test('rejects invalid input and names missing media so the agent can fix them', async () => {
		const harness = createHarness(true, ['/work/before.mp4']);
		await assert.rejects(() => harness.execute(fix), /these media files do not exist: \/work\/after\.mp4\./);
		await assert.rejects(() => harness.execute({ title: 'No solution' }), /Invalid present_work input: "solution" is required\./);
		await assert.rejects(() => harness.execute({ ...fix, media: [{ type: 'video', path: '/work/before.mp4', checks: [{ title: 'Made up', passed: true, start: 0, end: 1, expected: 'Paid', found: 'Paid' }] }] }), /only an app test reports checks/);
		await assert.rejects(() => harness.execute({ ...fix, media: [{ type: 'image', path: 'vscode-remote://ssh-remote+box/work/a.png' }] }), /media paths must be absolute local paths or file URIs: vscode-remote:\/\/ssh-remote\+box\/work\/a\.png\./);
		await assert.rejects(() => harness.execute({ ...fix, media: [{ type: 'image', path: '/work/before.bmp' }] }), /these media files have an unsupported format: \/work\/before\.bmp\./);
	});

	test('displays the title, also under a transport prefix', () => {
		assert.deepStrictEqual(getServerToolDisplay(`mcp__vscode__${WorkPresentationServerToolName.PresentWork}`, { title: 'Faster chat list' }), {
			displayName: 'Present Work',
			invocationMessage: 'Presenting work: Faster chat list',
			pastTenseMessage: 'Presented work: Faster chat list',
		});
	});
});
