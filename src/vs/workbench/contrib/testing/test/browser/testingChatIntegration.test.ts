/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { MarshalledId } from '../../../../../base/common/marshallingIds.js';
import { hasKey } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IChatWidget, IChatWidgetService } from '../../../chat/browser/chat.js';
import { formatTestResultSnapshot, IChatRequestVariableEntry, isTestResultVariableEntry, MAX_INLINE_TEST_RESULT_OUTPUT_CHARS } from '../../../chat/common/attachments/chatVariableEntries.js';
import {
	ADD_TEST_RESULT_TO_CHAT_COMMAND_ID,
	createTestResultEntriesForItem,
	createTestResultEntryForRun,
	FIX_TEST_FAILURE_IN_CHAT_COMMAND_ID,
	resolveTestTargetFromArgs,
	TestingContextPick,
} from '../../browser/testingChatIntegration.js';
import { TestId } from '../../common/testId.js';
import { ITestResult, LiveTestResult } from '../../common/testResult.js';
import { ITestResultService } from '../../common/testResultService.js';
import { InternalTestItem, ITestErrorMessage, ITestItem, ITestItemContext, ITestMessage, ITestMessageMenuArgs, TestMessageType, TestResultState, TestRunProfileBitset } from '../../common/testTypes.js';

suite('Workbench - Testing Chat Integration', () => {
	const ds = ensureNoDisposablesAreLeakedInTestSuite();
	let runCounter = 0;

	function createLiveResult(name = 'Test Run'): LiveTestResult {
		const result = ds.add(new LiveTestResult(
			`run-${++runCounter}`,
			false,
			{ group: TestRunProfileBitset.Run, targets: [{ profileId: 0, controllerId: 'ctrl', testIds: ['ctrl'] }] },
			runCounter,
			NullTelemetryService,
		));
		result.addTask({ id: 'task-1', ctrlId: 'ctrl', name, running: false });
		return result;
	}

	function createErrorMessage(partial: Partial<ITestErrorMessage> & { message: string }): ITestErrorMessage {
		return {
			type: TestMessageType.Error,
			expected: undefined,
			actual: undefined,
			contextValue: undefined,
			location: undefined,
			stackTrace: undefined,
			...partial,
		};
	}

	function addTestToResult(
		result: LiveTestResult,
		extId: string,
		label: string,
		state: TestResultState,
		uri: URI,
		message?: ITestMessage,
	) {
		const range = new Range(10, 1, 15, 1);
		const idParts = [...TestId.fromString(extId).idsFromRoot()];
		const chain: ITestItem[] = idParts.map((part, idx) => {
			const isLeaf = idx === idParts.length - 1;
			return {
				extId: part.toString(),
				label: isLeaf ? label : (part.localId || 'Root'),
				uri: isLeaf ? uri : undefined,
				range: isLeaf ? range : null,
				busy: false,
				description: null,
				error: null,
				sortText: null,
				tags: [],
			};
		});
		result.addTestChainToRun('ctrl', chain);
		result.updateState(extId, 'task-1', state);
		if (message) {
			result.appendMessage(extId, 'task-1', message);
		}
		return result.getStateById(extId)!;
	}

	function createResultService(results: readonly ITestResult[]): ITestResultService {
		return new class extends mock<ITestResultService>() {
			override readonly results = results;
			override getResult(id: string) {
				return results.find(r => r.id === id);
			}
			override getStateById(extId: string) {
				for (const r of results) {
					const found = r.getStateById(extId);
					if (found) {
						return [r, found] as [ITestResult, typeof found];
					}
				}
				return undefined;
			}
		};
	}

	test('formats structured failure snapshot with expected/actual, stack frames, fallback output, and bounds', () => {
		const fileUri = URI.file('/workspace/auth.test.ts');
		const result = createLiveResult('Unit Tests');
		const failed = addTestToResult(
			result,
			new TestId(['ctrl', 'suite', 'validateUsername']).toString(),
			'validateUsername',
			TestResultState.Failed,
			fileUri,
			createErrorMessage({
				message: 'Expected true to equal false',
				expected: 'true',
				actual: 'false',
				location: { uri: fileUri, range: new Range(12, 5, 12, 20) },
				stackTrace: [{ label: 'validateUsername', uri: fileUri, position: new Position(12, 5) }],
			}),
		);
		result.markComplete();

		const entries = createTestResultEntriesForItem(result, failed);
		const testEntry = entries.find(isTestResultVariableEntry);
		assert.ok(testEntry);

		const largeOutput = 'a'.repeat(MAX_INLINE_TEST_RESULT_OUTPUT_CHARS + 500);
		const boundedSnapshot = formatTestResultSnapshot({
			resultId: result.id,
			testLabel: 'Bounded Run',
			rawOutput: largeOutput,
		});

		assert.deepStrictEqual({
			entryKinds: entries.map(e => e.kind),
			hasExpected: testEntry.value.includes('<expectedOutput>\ntrue\n</expectedOutput>'),
			hasActual: testEntry.value.includes('<actualOutput>\nfalse\n</actualOutput>'),
			hasStackFrame: testEntry.value.includes('line="12" col="5"'),
			hasLocation: testEntry.value.includes('<location path='),
			boundedOutputTrimmed: boundedSnapshot.length < largeOutput.length && boundedSnapshot.includes('<output>'),
		}, {
			entryKinds: ['testResult', 'file'],
			hasExpected: true,
			hasActual: true,
			hasStackFrame: true,
			hasLocation: true,
			boundedOutputTrimmed: true,
		});
	});

	test('falls back to task output when failed test has no error messages', () => {
		const result = createLiveResult('Output Run');
		const fileUri = URI.file('/workspace/smoke.test.ts');
		addTestToResult(
			result,
			new TestId(['ctrl', 'smoke']).toString(),
			'smoke',
			TestResultState.Failed,
			fileUri,
		);
		result.appendOutput(VSBuffer.fromString('AssertionError: process crashed'), 'task-1');
		result.markComplete();

		const entry = createTestResultEntryForRun(result, true);
		assert.strictEqual(entry.value.includes('AssertionError: process crashed'), true);
	});

	test('TestingContextPick enables when results exist and lists failing tests and runs', async () => {
		const emptyPick = new TestingContextPick(createResultService([]));
		assert.strictEqual(emptyPick.isEnabled(), false);

		const result = createLiveResult('CI Run');
		const fileUri = URI.file('/workspace/math.test.ts');
		addTestToResult(result, new TestId(['ctrl', 'adds']).toString(), 'adds', TestResultState.Passed, fileUri);
		addTestToResult(result, new TestId(['ctrl', 'subtracts']).toString(), 'subtracts', TestResultState.Failed, fileUri, createErrorMessage({
			message: 'Expected 1 to be 2',
		}));
		addTestToResult(result, new TestId(['ctrl', 'divides']).toString(), 'divides', TestResultState.Failed, fileUri, createErrorMessage({
			message: 'Division by zero',
		}));
		result.markComplete();

		const pick = new TestingContextPick(createResultService([result]));
		assert.strictEqual(pick.isEnabled(), true);

		const picker = pick.asPicker(upcastPartial<IChatWidget>({}));
		assert.ok(picker.picks instanceof Promise);
		const items = await picker.picks;

		assert.deepStrictEqual(
			items.map(i => hasKey(i, { type: true }) && i.type === 'separator' ? `--- ${i.label}` : i.label),
			[
				'--- Failing Tests (Latest Run)',
				'All 2 failing tests',
				'subtracts',
				'divides',
				'--- Test Runs',
				result.name,
			],
		);
	});

	test('addTestResultToChat attaches context without sending and fixTestFailureInChat submits prompt', async () => {
		const result = createLiveResult('Run');
		const fileUri = URI.file('/workspace/login.test.ts');
		const extId = new TestId(['ctrl', 'login']).toString();
		addTestToResult(result, extId, 'login', TestResultState.Failed, fileUri, createErrorMessage({
			message: 'Invalid token',
		}));
		result.markComplete();

		const attached: IChatRequestVariableEntry[][] = [];
		const submitted: string[] = [];
		let focusCount = 0;

		const widget = upcastPartial<IChatWidget>({
			attachmentModel: upcastPartial<IChatWidget['attachmentModel']>({
				addContext: (...entries: IChatRequestVariableEntry[]) => {
					attached.push(entries);
				},
			}),
			focusInput: () => {
				focusCount++;
			},
			acceptInput: async (query?: string) => {
				if (query) {
					submitted.push(query);
				}
				return undefined;
			},
		});

		const instantiationService = ds.add(new TestInstantiationService());
		instantiationService.stub(ITestResultService, createResultService([result]));
		instantiationService.stub(IChatWidgetService, new class extends mock<IChatWidgetService>() {
			override async revealWidget() {
				return widget;
			}
		});

		const addCmd = CommandsRegistry.getCommand(ADD_TEST_RESULT_TO_CHAT_COMMAND_ID);
		const fixCmd = CommandsRegistry.getCommand(FIX_TEST_FAILURE_IN_CHAT_COMMAND_ID);
		assert.ok(addCmd && fixCmd);

		await instantiationService.invokeFunction(addCmd.handler, { resultId: result.id, testExtId: extId });
		await instantiationService.invokeFunction(fixCmd.handler, { resultId: result.id, testExtId: extId });

		assert.deepStrictEqual({
			attachedCounts: attached.map(batch => batch.map(e => e.kind)),
			focusCount,
			submittedCount: submitted.length,
			promptMentionsTest: submitted[0]?.includes('failing test'),
			promptMentionsRunTests: submitted[0]?.includes('runTests'),
		}, {
			attachedCounts: [['testResult', 'file'], ['testResult', 'file']],
			focusCount: 1,
			submittedCount: 1,
			promptMentionsTest: true,
			promptMentionsRunTests: true,
		});
	});

	test('resolveTestTargetFromArgs handles resultId, ITestItemContext, and ITestMessageMenuArgs', () => {
		const result = createLiveResult('Run');
		const fileUri = URI.file('/workspace/parse.test.ts');
		const extId = new TestId(['ctrl', 'parse']).toString();
		const testItem = addTestToResult(result, extId, 'parse', TestResultState.Failed, fileUri, createErrorMessage({
			message: 'Syntax error',
		}));
		result.markComplete();
		const service = createResultService([result]);

		const itemContext: ITestItemContext = {
			$mid: MarshalledId.TestItemContext,
			tests: [InternalTestItem.serialize(testItem)],
		};
		const messageArgs: ITestMessageMenuArgs = {
			$mid: MarshalledId.TestMessageMenuArgs,
			test: InternalTestItem.serialize(testItem),
			message: ITestMessage.serialize(testItem.tasks[0].messages[0]),
		};

		assert.deepStrictEqual({
			byResultId: resolveTestTargetFromArgs(service, [result.id])?.test?.item.extId,
			byItemContext: resolveTestTargetFromArgs(service, [itemContext, { resultId: result.id }])?.test?.item.extId,
			byMessageArgs: resolveTestTargetFromArgs(service, [messageArgs])?.test?.item.extId,
			unknownTestExtId: resolveTestTargetFromArgs(service, [{ testExtId: 'ctrl\0unrun' }]),
			unknownResultId: resolveTestTargetFromArgs(service, ['missing-run']),
			legacyLocalIdWithUri: resolveTestTargetFromArgs(service, [{ testExtId: 'parse', uri: fileUri, line: 10 }])?.test?.item.extId,
		}, {
			byResultId: undefined,
			byItemContext: extId,
			byMessageArgs: extId,
			unknownTestExtId: undefined,
			unknownResultId: undefined,
			legacyLocalIdWithUri: extId,
		});
	});

	test('does not attach whole-run raw output for a passing test item', () => {
		const result = createLiveResult('Run');
		const fileUri = URI.file('/workspace/pass.test.ts');
		const passed = addTestToResult(result, new TestId(['ctrl', 'passing']).toString(), 'passing', TestResultState.Passed, fileUri);
		result.appendOutput(VSBuffer.fromString('unrelated whole-run task output'), 'task-1');
		result.markComplete();

		const entries = createTestResultEntriesForItem(result, passed);
		const testEntry = entries.find(isTestResultVariableEntry);
		assert.ok(testEntry);
		assert.strictEqual(testEntry.rawOutput, undefined);
		assert.strictEqual(testEntry.value.includes('unrelated whole-run task output'), false);
	});

	test('registers fix action in inline group and avoids TestMessageContent floating menu', () => {
		const inlineGroups = [MenuId.TestItem, MenuId.TestPeekElement, MenuId.TestMessageContext].map(menuId =>
			MenuRegistry.getMenuItems(menuId)
				.filter(isIMenuItem)
				.find(item => item.command.id === FIX_TEST_FAILURE_IN_CHAT_COMMAND_ID)?.group
		);
		const floatingAddAction = MenuRegistry.getMenuItems(MenuId.TestMessageContent)
			.filter(isIMenuItem)
			.find(item => item.command.id === ADD_TEST_RESULT_TO_CHAT_COMMAND_ID);

		assert.deepStrictEqual({ inlineGroups, floatingAddAction }, {
			inlineGroups: ['inline', 'inline', 'inline'],
			floatingAddAction: undefined,
		});
	});
});
