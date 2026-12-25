/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { testWorkspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';
import { IToolInvocation } from '../../../../chat/common/tools/languageModelToolsService.js';
import { ITaskService, Task } from '../../../../tasks/common/taskService.js';
import { TaskRunSource } from '../../../../tasks/common/tasks.js';
import { ITerminalService } from '../../../../terminal/browser/terminal.js';
import { RunTaskTool, RunTaskToolData } from '../../browser/tools/task/runTaskTool.js';

suite('RunTaskTool', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const folder = URI.file('/workspace');
	const sessionResource = URI.parse('vscode-chat-session://test');
	const parameters = { id: 'shell: build', workspaceFolder: folder.fsPath };
	const progress = { report: () => { } };

	function createTool(tasksService: ITaskService): RunTaskTool {
		return new RunTaskTool(
			tasksService,
			NullTelemetryService,
			upcastPartial<ITerminalService>({ instances: [] }),
			new TestConfigurationService({ tasks: { tasks: [{ label: 'build', type: 'shell' }] } }),
			new (mock<IInstantiationService>())(),
		);
	}

	function invocation(context: IToolInvocation['context']): IToolInvocation {
		return { callId: 'call', toolId: RunTaskToolData.id, parameters, originatingChatResource: sessionResource, context };
	}

	test('requires chat context and runs a configured task when context is provided', () => runWithFakedTimers({}, async () => {
		const task = upcastPartial<Task>({ _label: 'build', configurationProperties: {} });
		const workspaceFolder = testWorkspace(folder).folders[0];
		const runs: { task: Task | undefined; source: TaskRunSource | undefined }[] = [];
		const tool = createTool(upcastPartial<ITaskService>({
			getWorkspaceTasks: async () => new Map([[folder.toString(), { workspaceFolder, set: { tasks: [task] }, configurations: undefined, hasErrors: false }]]),
			getActiveTasks: async () => [],
			getBusyTasks: async () => [],
			run: async (task, _options, source) => {
				runs.push({ task, source });
				return undefined;
			},
			getTerminalsForTasks: () => [],
		}));

		const prepared = await tool.prepareToolInvocation({ toolCallId: 'call', parameters, chatSessionResource: sessionResource }, CancellationToken.None);
		const result = await tool.invoke(invocation({ sessionResource }), async () => 0, progress, CancellationToken.None);

		assert.deepStrictEqual({
			requiresChatContext: RunTaskToolData.requiresChatContext,
			requestedApproval: !!prepared?.confirmationMessages?.title,
			runs,
			error: result.toolResultError,
		}, {
			requiresChatContext: true,
			requestedApproval: true,
			runs: [{ task, source: TaskRunSource.ChatAgent }],
			error: undefined,
		});
	}));

	test('fails without a live invocation context even when its origin is known', async () => {
		const tool = createTool(new (mock<ITaskService>())());
		const result = await tool.invoke(invocation(undefined), async () => 0, progress, CancellationToken.None);

		assert.strictEqual(result.toolResultError, 'This task tool requires a live chat request.');
	});
});
