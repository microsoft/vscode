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
import { IToolInvocation, IToolResultTextPart } from '../../../../chat/common/tools/languageModelToolsService.js';
import { ITaskRunOptions, ITaskService, Task } from '../../../../tasks/common/taskService.js';
import { CustomTask, ICommandConfiguration, TaskRunSource } from '../../../../tasks/common/tasks.js';
import { ITerminalService } from '../../../../terminal/browser/terminal.js';
import { RunTaskTool, RunTaskToolData } from '../../browser/tools/task/runTaskTool.js';

suite('RunTaskTool', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const folder = URI.file('/workspace');
	const sessionResource = URI.parse('vscode-chat-session://test');
	const parameters = { id: 'shell: build', workspaceFolder: folder.fsPath };
	const progress = { report: () => { } };

	function createTool(tasksService: ITaskService, tasksConfig: object = { tasks: [{ label: 'build', type: 'shell' }] }): RunTaskTool {
		return new RunTaskTool(
			tasksService,
			NullTelemetryService,
			upcastPartial<ITerminalService>({ instances: [] }),
			new TestConfigurationService({ tasks: tasksConfig }),
			new (mock<IInstantiationService>())(),
		);
	}

	function invocation(context: IToolInvocation['context']): IToolInvocation {
		return { callId: 'call', toolId: RunTaskToolData.id, parameters, originatingChatResource: sessionResource, context };
	}

	test('requires chat context and runs a configured task when context is provided', () => runWithFakedTimers({}, async () => {
		const task = upcastPartial<Task>({ _label: 'build', configurationProperties: {}, getWorkspaceFolder: () => undefined });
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

	test('only runs a task with pickString inputs when each has a valid option', () => runWithFakedTimers({}, async () => {
		const createTask = (label: string, arg: string, dependsOn?: string) => upcastPartial<CustomTask>({
			_label: label,
			command: upcastPartial<ICommandConfiguration>({ name: 'echo', args: [arg] }),
			configurationProperties: { dependsOn: dependsOn ? [{ uri: folder, task: dependsOn }] : undefined },
			getKey: () => label,
			getWorkspaceFolder: () => undefined
		});
		// The tasks depend on each other to cover dependency cycles
		const tasks = [createTask('build', '${input:message}', 'prepare'), createTask('prepare', '--env=${input:environment}', 'build')];
		const environment = { id: 'environment', type: 'pickString', description: 'Where to deploy', options: ['staging', { label: 'Production', value: 'prod' }], default: 'prod' };
		const runs: [string, string][][] = [];
		let activeTasks: Task[] = [];
		const tool = createTool(upcastPartial<ITaskService>({
			getWorkspaceTasks: async () => new Map([[folder.toString(), { workspaceFolder: testWorkspace(folder).folders[0], set: { tasks }, configurations: undefined, hasErrors: false }]]),
			getActiveTasks: async () => activeTasks,
			getBusyTasks: async () => tasks,
			getTask: async (_folder, label) => tasks.find(task => task._label === label),
			run: async (_task, options?: ITaskRunOptions) => {
				runs.push([...options?.inputValues ?? []]);
				return undefined;
			},
			getTerminalsForTasks: () => [],
		}), {
			tasks: [{ label: 'build', type: 'shell' }, { label: 'prepare', type: 'shell', hide: true }],
			inputs: [
				{ ...environment, options: ['overridden'] },
				environment,
				{ ...environment, id: 'unused' },
				{ id: 'message', type: 'promptString', description: 'Message' }
			]
		});

		const results = [];
		for (const { inputs, active, activeOnInvoke } of [
			{ inputs: undefined, active: [] },
			{ inputs: { environment: 'Production' }, active: [] },
			{ inputs: { environment: 'prod' }, active: [] },
			{ inputs: undefined, active: [tasks[1]] },
			// The dependency starts or stops after the confirmation was prepared
			{ inputs: undefined, active: [], activeOnInvoke: [tasks[1]] },
			{ inputs: { environment: 'prod' }, active: [tasks[1]], activeOnInvoke: [] }
		]) {
			activeTasks = active;
			const parametersWithInputs = { ...parameters, inputs };
			const prepared = await tool.prepareToolInvocation({ toolCallId: 'call', parameters: parametersWithInputs, chatSessionResource: sessionResource }, CancellationToken.None);
			activeTasks = activeOnInvoke ?? active;
			const result = await tool.invoke({ ...invocation({ sessionResource }), parameters: parametersWithInputs }, async () => 0, progress, CancellationToken.None);
			results.push({
				confirmation: prepared?.confirmationMessages?.message,
				returnsInputs: (result.content[0] as IToolResultTextPart).value.includes(JSON.stringify([environment])),
				runs: runs.splice(0)
			});
		}

		assert.deepStrictEqual(results, [
			{ confirmation: undefined, returnsInputs: true, runs: [] },
			{ confirmation: undefined, returnsInputs: true, runs: [] },
			{ confirmation: 'Allow to run the task `build` with `environment: prod`?', returnsInputs: false, runs: [[['environment', 'prod']]] },
			{ confirmation: undefined, returnsInputs: false, runs: [[]] },
			{ confirmation: undefined, returnsInputs: false, runs: [] },
			{ confirmation: undefined, returnsInputs: false, runs: [] },
		]);
	}));
});
