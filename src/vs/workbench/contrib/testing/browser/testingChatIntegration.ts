/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { MarshalledId } from '../../../../base/common/marshallingIds.js';
import { basename } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { isObject } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { IRange, Range } from '../../../../editor/common/core/range.js';
import { Selection } from '../../../../editor/common/core/selection.js';
import { CodeAction, CodeActionContext, CodeActionList, CodeActionProvider } from '../../../../editor/common/languages.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { CodeActionKind } from '../../../../editor/contrib/codeAction/common/types.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IChatEntitlementService } from '../../../services/chat/common/chatEntitlementService.js';
import { IChatWidget, IChatWidgetService } from '../../chat/browser/chat.js';
import { ChatContextPick, IChatContextPicker, IChatContextPickerItem, IChatContextPickService } from '../../chat/browser/attachments/chatContextPickService.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { formatTestResultSnapshot, IChatRequestFileEntry, IChatRequestVariableEntry, ITestResultVariableEntry } from '../../chat/common/attachments/chatVariableEntries.js';
import { TestId } from '../common/testId.js';
import { extractTestFailureEntries, getOverallCoverageSummary } from '../common/testingChatAgentTool.js';
import { TestingContextKeys } from '../common/testingContextKeys.js';
import { isFailedState } from '../common/testingStates.js';
import { ITestResult } from '../common/testResult.js';
import { ITestResultService } from '../common/testResultService.js';
import { ITestItemContext, ITestMessageMenuArgs, TestMessageType, TestResultItem, TestResultState, testResultStateToContextValues } from '../common/testTypes.js';
import { TestItemTreeElement } from './explorerProjections/index.js';

export const ADD_TEST_RESULT_TO_CHAT_COMMAND_ID = 'workbench.testing.action.addTestResultToChat';
export const FIX_TEST_FAILURE_IN_CHAT_COMMAND_ID = 'workbench.testing.action.fixTestFailureInChat';

const MAX_RECENT_TEST_RUNS = 5;
const MAX_TEST_RESULT_RAW_OUTPUT_CHARS = 200_000;

export interface ITestChatCommandArg {
	readonly resultId?: string;
	readonly testExtId?: string;
	readonly uri?: URI;
	readonly line?: number;
}

interface IResolvedTestTarget {
	readonly result: ITestResult;
	readonly test?: TestResultItem;
}

function collectBoundedRawOutput(result: ITestResult): string | undefined {
	const chunks: string[] = [];
	let totalChars = 0;
	for (const task of result.tasks) {
		if (task.output.length === 0) {
			continue;
		}
		const text = task.output.getRange(0, task.output.length).toString().trim();
		if (!text) {
			continue;
		}
		chunks.push(text);
		totalChars += text.length;
		if (totalChars >= MAX_TEST_RESULT_RAW_OUTPUT_CHARS) {
			break;
		}
	}
	if (chunks.length === 0) {
		return undefined;
	}
	const combined = chunks.join('\n');
	return combined.length > MAX_TEST_RESULT_RAW_OUTPUT_CHARS
		? combined.slice(combined.length - MAX_TEST_RESULT_RAW_OUTPUT_CHARS)
		: combined;
}

function collectPerTestOutput(test: TestResultItem): string | undefined {
	const chunks: string[] = [];
	let totalChars = 0;
	for (const task of test.tasks) {
		for (const message of task.messages) {
			if (message.type !== TestMessageType.Output) {
				continue;
			}
			const text = message.message.trim();
			if (!text) {
				continue;
			}
			chunks.push(text);
			totalChars += text.length;
			if (totalChars >= MAX_TEST_RESULT_RAW_OUTPUT_CHARS) {
				break;
			}
		}
		if (totalChars >= MAX_TEST_RESULT_RAW_OUTPUT_CHARS) {
			break;
		}
	}
	if (chunks.length === 0) {
		return undefined;
	}
	const combined = chunks.join('\n');
	return combined.length > MAX_TEST_RESULT_RAW_OUTPUT_CHARS
		? combined.slice(combined.length - MAX_TEST_RESULT_RAW_OUTPUT_CHARS)
		: combined;
}

function collectCoverageSummary(result: ITestResult): string | undefined {
	const parts: string[] = [];
	for (const task of result.tasks) {
		const coverage = task.coverage.get();
		if (coverage) {
			parts.push(getOverallCoverageSummary(coverage).trim());
		}
	}
	return parts.length > 0 ? parts.join('\n') : undefined;
}

function getRunCountsSummary(result: ITestResult): { passedCount: number; failedCount: number; skippedCount: number; state: string } {
	const passedCount = result.counts[TestResultState.Passed];
	const failedCount = result.counts[TestResultState.Failed] + result.counts[TestResultState.Errored];
	const skippedCount = result.counts[TestResultState.Skipped];
	const state = failedCount > 0 && passedCount > 0
		? 'mixed'
		: failedCount > 0
			? 'failed'
			: passedCount > 0
				? 'passed'
				: 'unset';
	return { passedCount, failedCount, skippedCount, state };
}

function formatRunCountsDescription(passedCount: number, failedCount: number, skippedCount: number): string {
	const parts: string[] = [];
	if (failedCount > 0) {
		parts.push(localize('testing.chat.failedCount', "{0} failed", failedCount));
	}
	if (passedCount > 0) {
		parts.push(localize('testing.chat.passedCount', "{0} passed", passedCount));
	}
	if (skippedCount > 0) {
		parts.push(localize('testing.chat.skippedCount', "{0} skipped", skippedCount));
	}
	return parts.join(', ');
}

function getTestFailurePreview(test: TestResultItem): string | undefined {
	for (const task of test.tasks) {
		for (const message of task.messages) {
			if (message.type !== TestMessageType.Error) {
				continue;
			}
			const raw = message.expected !== undefined && message.actual !== undefined
				? localize('testing.chat.expectedActualPreview', "Expected {0}, got {1}", message.expected, message.actual)
				: (typeof message.message === 'string' ? message.message : message.message.value);
			const singleLine = raw.replace(/\s+/g, ' ').trim();
			if (singleLine) {
				return singleLine.length > 80 ? `${singleLine.slice(0, 79)}…` : singleLine;
			}
		}
	}
	return undefined;
}

function getFailedTestItemsInResult(result: ITestResult): TestResultItem[] {
	const failed: TestResultItem[] = [];
	for (const item of result.tests) {
		if (isFailedState(item.ownComputedState)) {
			failed.push(item);
		}
	}
	return failed;
}

function getRelevantFailedItemsForTarget(result: ITestResult, target: TestResultItem): TestResultItem[] {
	if (isFailedState(target.ownComputedState)) {
		return [target];
	}
	const descendants: TestResultItem[] = [];
	for (const item of result.tests) {
		if (isFailedState(item.ownComputedState) && TestId.isChild(target.item.extId, item.item.extId)) {
			descendants.push(item);
		}
	}
	return descendants.length > 0 ? descendants : [target];
}

function createTestLocationFileEntry(uri: URI, range: IRange | undefined): IChatRequestFileEntry {
	const fileName = basename(uri);
	const line = range?.startLineNumber;
	const name = line && line > 0 ? `${fileName}:${line}` : fileName;
	return {
		kind: 'file',
		id: `testing-location:${uri.toString()}${line && line > 0 ? `:${line}` : ''}`,
		name,
		fullName: uri.fsPath,
		value: range ? { uri, range } : uri,
	};
}

/**
 * Builds an {@link ITestResultVariableEntry} (plus an optional companion file location entry)
 * for a single test item or suite within a test result.
 */
export function createTestResultEntriesForItem(result: ITestResult, test: TestResultItem): IChatRequestVariableEntry[] {
	const failedItems = getRelevantFailedItemsForTarget(result, test);
	const failures = extractTestFailureEntries(failedItems);
	const firstLocation = failures.flatMap(f => f.messages).find(m => m.locationUri);
	const uri = firstLocation?.locationUri ?? test.item.uri;
	const testRange: IRange | undefined = firstLocation?.locationLine !== undefined
		? new Range(
			firstLocation.locationLine,
			firstLocation.locationColumn ?? 1,
			firstLocation.locationLine,
			firstLocation.locationColumn ?? 1,
		)
		: test.item.range
			? Range.lift(test.item.range)
			: undefined;

	const state = testResultStateToContextValues[test.computedState];
	const isFailed = isFailedState(test.computedState);
	const failedCount = failedItems.filter(i => isFailedState(i.ownComputedState)).length;
	const rawOutput = isFailed
		? (failures.some(f => f.messages.length > 0) ? undefined : collectBoundedRawOutput(result))
		: collectPerTestOutput(test);
	const displayName = isFailed
		? localize('testing.chat.failedTestChipLabel', "{0} ({1})", test.item.label, state)
		: test.item.label;

	const baseEntry = {
		resultId: result.id,
		testExtId: test.item.extId,
		testLabel: test.item.label,
		state,
		...(failedCount > 0 ? { failedCount } : {}),
		...(uri ? { uri } : {}),
		...(testRange ? { testRange } : {}),
		...(failures.length > 0 ? { failures } : {}),
		...(rawOutput ? { rawOutput } : {}),
	};

	const summary = formatTestResultSnapshot(baseEntry);
	const testEntry: ITestResultVariableEntry = {
		kind: 'testResult',
		id: `test-result:${result.id}:${test.item.extId}`,
		name: displayName,
		fullName: displayName,
		icon: isFailed ? Codicon.error : Codicon.beaker,
		...baseEntry,
		value: summary,
		modelDescription: summary,
	};

	const entries: IChatRequestVariableEntry[] = [testEntry];
	if (uri) {
		entries.push(createTestLocationFileEntry(uri, testRange));
	}
	return entries;
}

/**
 * Builds an {@link ITestResultVariableEntry} representing a whole test run (or all failing tests in that run).
 */
export function createTestResultEntryForRun(result: ITestResult, onlyFailed = false): ITestResultVariableEntry {
	const { passedCount, failedCount, skippedCount, state } = getRunCountsSummary(result);
	const failures = extractTestFailureEntries(result.tests);
	const coverageSummary = onlyFailed ? undefined : collectCoverageSummary(result);
	const rawOutput = failures.some(f => f.messages.length > 0) ? undefined : collectBoundedRawOutput(result);
	const countsDesc = formatRunCountsDescription(passedCount, failedCount, skippedCount);

	const testLabel = onlyFailed
		? (failedCount === 1
			? localize('testing.chat.oneFailingTest', "1 failing test")
			: localize('testing.chat.allFailingTests', "All {0} failing tests", failedCount))
		: (countsDesc ? `${result.name}: ${countsDesc}` : result.name);

	const baseEntry = {
		resultId: result.id,
		testLabel,
		state: onlyFailed ? 'failed' : state,
		...(onlyFailed ? {} : { passedCount }),
		...(failedCount > 0 ? { failedCount } : {}),
		...(!onlyFailed && skippedCount > 0 ? { skippedCount } : {}),
		...(failures.length > 0 ? { failures } : {}),
		...(coverageSummary ? { coverageSummary } : {}),
		...(rawOutput ? { rawOutput } : {}),
	};

	const summary = formatTestResultSnapshot(baseEntry);
	return {
		kind: 'testResult',
		id: onlyFailed ? `test-result:${result.id}:failures` : `test-result:${result.id}`,
		name: testLabel,
		fullName: testLabel,
		icon: failedCount > 0 ? Codicon.error : Codicon.beaker,
		...baseEntry,
		value: summary,
		modelDescription: summary,
	};
}

function isTestItemContext(value: unknown): value is ITestItemContext {
	return isObject(value) && (value as Partial<ITestItemContext>).$mid === MarshalledId.TestItemContext && Array.isArray((value as Partial<ITestItemContext>).tests);
}

function isTestMessageMenuArgs(value: unknown): value is ITestMessageMenuArgs {
	return isObject(value) && (value as Partial<ITestMessageMenuArgs>).$mid === MarshalledId.TestMessageMenuArgs && isObject((value as Partial<ITestMessageMenuArgs>).test);
}

/**
 * Resolves a test result (and optional specific test item) from command arguments across
 * Test Explorer, Test Results / Peek tree, Test Message peek, editor gutter, and Quick Fixes.
 */
export function resolveTestTargetFromArgs(testResultService: ITestResultService, args: readonly unknown[]): IResolvedTestTarget | undefined {
	let explicitResultId: string | undefined;
	let explicitTestExtId: string | undefined;
	let explicitUri: URI | undefined;
	let explicitLine: number | undefined;

	for (const arg of args) {
		if (typeof arg === 'string') {
			explicitResultId ??= arg;
		} else if (arg instanceof TestItemTreeElement) {
			explicitTestExtId ??= arg.test.item.extId;
		} else if (isTestMessageMenuArgs(arg)) {
			explicitTestExtId ??= arg.test.item.extId;
		} else if (isTestItemContext(arg)) {
			const leaf = arg.tests.at(-1);
			if (leaf?.item?.extId) {
				explicitTestExtId ??= leaf.item.extId;
			}
		} else if (isObject(arg)) {
			const record = arg as Record<string, unknown>;
			if (typeof record.resultId === 'string') {
				explicitResultId ??= record.resultId;
			}
			if (typeof record.testExtId === 'string') {
				explicitTestExtId ??= record.testExtId;
			}
			if (URI.isUri(record.uri)) {
				explicitUri ??= record.uri;
			}
			if (typeof record.line === 'number') {
				explicitLine ??= record.line;
			}
		}
	}

	if (explicitResultId) {
		const result = testResultService.getResult(explicitResultId);
		if (!result) {
			return undefined;
		}
		if (explicitTestExtId) {
			const test = result.getStateById(explicitTestExtId);
			return test ? { result, test } : undefined;
		}
		return { result };
	}

	if (explicitTestExtId) {
		const state = testResultService.getStateById(explicitTestExtId);
		if (state) {
			return { result: state[0], test: state[1] };
		}
		// Legacy extension-API callers pass local TestItem.id rather than full extId;
		// only match failed items and disambiguate with URI/line when provided.
		let fallbackMatch: IResolvedTestTarget | undefined;
		for (const result of testResultService.results) {
			for (const test of result.tests) {
				if (!isFailedState(test.ownComputedState)) {
					continue;
				}
				if (TestId.split(test.item.extId).at(-1) !== explicitTestExtId) {
					continue;
				}
				const uriMatches = !explicitUri || (test.item.uri?.toString() === explicitUri.toString());
				const lineMatches = explicitLine === undefined || test.item.range?.startLineNumber === explicitLine;
				if (uriMatches && lineMatches) {
					return { result, test };
				}
				if (uriMatches && !fallbackMatch) {
					fallbackMatch = { result, test };
				}
			}
		}
		return fallbackMatch;
	}

	const latest = testResultService.results.find(r => r.tasks.length > 0);
	return latest ? { result: latest } : undefined;
}

export class TestingContextPick implements IChatContextPickerItem {
	readonly type = 'pickerPick';
	readonly label = localize('chatContext.testResults', "Test Results...");
	readonly icon = Codicon.beaker;
	readonly ordinal = -190;

	constructor(
		@ITestResultService private readonly _testResultService: ITestResultService,
	) { }

	isEnabled(): boolean {
		return this._testResultService.results.some(r => r.tasks.length > 0);
	}

	asPicker(_widget: IChatWidget): IChatContextPicker {
		return {
			placeholder: localize('selectTestResultData', "Select test results or failures to attach"),
			picks: Promise.resolve(this._buildPicks()),
		};
	}

	private _buildPicks(): ChatContextPick[] {
		const picks: ChatContextPick[] = [];
		const resultsWithTasks = this._testResultService.results.filter(r => r.tasks.length > 0);
		if (resultsWithTasks.length === 0) {
			return picks;
		}

		const latest = resultsWithTasks[0];
		const failedItems = getFailedTestItemsInResult(latest);
		if (failedItems.length > 0) {
			picks.push({ type: 'separator', label: localize('testing.chat.failingTestsLatestRun', "Failing Tests (Latest Run)") });
			if (failedItems.length > 1) {
				picks.push({
					label: localize('testing.chat.allNFailingTests', "All {0} failing tests", failedItems.length),
					description: latest.name,
					iconClass: ThemeIcon.asClassName(Codicon.error),
					asAttachment: (): IChatRequestVariableEntry => createTestResultEntryForRun(latest, true),
				});
			}
			for (const item of failedItems) {
				const [, ...testPath] = TestId.split(item.item.extId);
				testPath.pop();
				const preview = getTestFailurePreview(item);
				const suitePath = testPath.join(' > ');
				const description = suitePath && preview ? `${suitePath} — ${preview}` : (preview || suitePath || undefined);
				picks.push({
					label: item.item.label,
					description,
					iconClass: ThemeIcon.asClassName(Codicon.error),
					asAttachment: (): IChatRequestVariableEntry[] => createTestResultEntriesForItem(latest, item),
				});
			}
		}

		picks.push({ type: 'separator', label: localize('testing.chat.testRuns', "Test Runs") });
		for (const result of resultsWithTasks.slice(0, MAX_RECENT_TEST_RUNS)) {
			const { passedCount, failedCount, skippedCount } = getRunCountsSummary(result);
			const countsDesc = formatRunCountsDescription(passedCount, failedCount, skippedCount);
			const hasCoverage = result.tasks.some(t => !!t.coverage.get());
			const description = hasCoverage && countsDesc
				? localize('testing.chat.runWithCoverage', "{0} (with coverage)", countsDesc)
				: countsDesc || undefined;
			picks.push({
				label: result.name,
				description,
				iconClass: ThemeIcon.asClassName(failedCount > 0 ? Codicon.error : Codicon.beaker),
				asAttachment: (): IChatRequestVariableEntry => createTestResultEntryForRun(result, false),
			});
		}

		return picks;
	}
}

class TestFailureCodeActionProvider implements CodeActionProvider {
	readonly providedCodeActionKinds = [CodeActionKind.QuickFix.value];

	constructor(
		@ITestResultService private readonly _testResultService: ITestResultService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IChatEntitlementService private readonly _chatEntitlementService: IChatEntitlementService,
	) { }

	provideCodeActions(model: ITextModel, range: Range | Selection, _context: CodeActionContext, _token: CancellationToken): CodeActionList | undefined {
		if (this._chatEntitlementService.sentiment.hidden || !ChatContextKeys.enabled.evaluate(this._contextKeyService.getContext(null))) {
			return undefined;
		}

		const position = range.getStartPosition();
		const seenTests = new Set<string>();
		const documentTests: { readonly result: ITestResult; readonly test: TestResultItem }[] = [];
		let matched: { readonly result: ITestResult; readonly test: TestResultItem } | undefined;

		for (const result of this._testResultService.results) {
			if (result.tasks.length === 0) {
				continue;
			}
			for (const test of result.tests) {
				if (seenTests.has(test.item.extId)) {
					continue;
				}
				seenTests.add(test.item.extId);

				if (!test.retired && isFailedState(test.ownComputedState)) {
					for (const task of test.tasks) {
						for (const message of task.messages) {
							if (message.type === TestMessageType.Error && message.location && this._uriIdentityService.extUri.isEqual(message.location.uri, model.uri)) {
								if (Range.containsPosition(message.location.range, position) || message.location.range.startLineNumber === position.lineNumber) {
									matched = { result, test };
									break;
								}
							}
						}
						if (matched) {
							break;
						}
					}
					if (matched) {
						break;
					}
				}

				if (test.item.uri && test.item.range && this._uriIdentityService.extUri.isEqual(test.item.uri, model.uri)) {
					documentTests.push({ result, test });
				}
			}
			if (matched) {
				break;
			}
		}

		if (!matched && documentTests.length > 0) {
			// Some frameworks only report the test declaration line rather than the full body.
			// Match the last test starting at or above the cursor so a subsequent passing test
			// stops an earlier failure from applying below it.
			documentTests.sort((a, b) => a.test.item.range!.startLineNumber - b.test.item.range!.startLineNumber);
			let candidate: { readonly result: ITestResult; readonly test: TestResultItem } | undefined;
			for (const entry of documentTests) {
				if (entry.test.item.range!.startLineNumber <= position.lineNumber) {
					candidate = entry;
				} else {
					break;
				}
			}
			if (candidate && !candidate.test.retired && isFailedState(candidate.test.ownComputedState)) {
				matched = candidate;
			}
		}

		if (!matched) {
			return undefined;
		}

		const title = localize('testing.chat.fixTestFailureQuickFix', "Fix Test Failure");
		const action: CodeAction = {
			title,
			kind: CodeActionKind.QuickFix.value,
			isAI: true,
			command: {
				id: FIX_TEST_FAILURE_IN_CHAT_COMMAND_ID,
				title,
				arguments: [{
					resultId: matched.result.id,
					testExtId: matched.test.item.extId,
				} satisfies ITestChatCommandArg],
			},
		};

		return {
			actions: [action],
			dispose: () => { },
		};
	}
}

export class TestingChatContextContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.testing.chatContextContribution';

	constructor(
		@IChatContextPickService contextPickService: IChatContextPickService,
		@ILanguageFeaturesService languageFeaturesService: ILanguageFeaturesService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(contextPickService.registerChatContextItem(instantiationService.createInstance(TestingContextPick)));
		this._register(languageFeaturesService.codeActionProvider.register('*', instantiationService.createInstance(TestFailureCodeActionProvider)));
	}
}

const isFailedTestResultExpr = ContextKeyExpr.or(
	TestingContextKeys.testResultState.isEqualTo('failed'),
	TestingContextKeys.testResultState.isEqualTo('errored'),
);

const isAttachablePeekItemExpr = ContextKeyExpr.or(
	TestingContextKeys.peekItemType.isEqualTo('test'),
	TestingContextKeys.peekItemType.isEqualTo('task'),
	TestingContextKeys.peekItemType.isEqualTo('result'),
);

registerAction2(class AddTestResultToChatAction extends Action2 {
	constructor() {
		super({
			id: ADD_TEST_RESULT_TO_CHAT_COMMAND_ID,
			title: localize2('testing.addToChat', "Add to Chat"),
			f1: false,
			menu: [
				{
					id: MenuId.TestItem,
					group: 'z_commands',
					order: 110,
					when: ContextKeyExpr.and(
						ChatContextKeys.enabled,
						TestingContextKeys.testResultState,
						TestingContextKeys.testResultState.notEqualsTo('unset'),
					),
				},
				{
					id: MenuId.TestPeekElement,
					group: 'z_commands',
					order: 110,
					when: ContextKeyExpr.and(ChatContextKeys.enabled, isAttachablePeekItemExpr),
				},
				{
					id: MenuId.TestMessageContext,
					group: 'z_commands',
					order: 110,
					when: ChatContextKeys.enabled,
				},
				{
					id: MenuId.TestItemGutter,
					group: 'z_commands',
					order: 110,
					when: ContextKeyExpr.and(ChatContextKeys.enabled, TestingContextKeys.hasAnyResults),
				},
			],
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const chatWidgetService = accessor.get(IChatWidgetService);
		const testResultService = accessor.get(ITestResultService);
		const target = resolveTestTargetFromArgs(testResultService, args);
		if (!target) {
			return;
		}
		const widget = await chatWidgetService.revealWidget();
		if (!widget) {
			return;
		}
		const entries = target.test
			? createTestResultEntriesForItem(target.result, target.test)
			: [createTestResultEntryForRun(target.result, false)];
		widget.attachmentModel.addContext(...entries);
		widget.focusInput();
	}
});

registerAction2(class FixTestFailureInChatAction extends Action2 {
	constructor() {
		super({
			id: FIX_TEST_FAILURE_IN_CHAT_COMMAND_ID,
			title: localize2('testing.fixTestFailureWithAgent', "Fix Test Failure"),
			icon: Codicon.sparkle,
			f1: false,
			menu: [
				{
					id: MenuId.TestItem,
					group: 'inline',
					order: 2,
					when: ContextKeyExpr.and(
						ChatContextKeys.enabled,
						isFailedTestResultExpr,
						TestingContextKeys.testResultOutdated.negate(),
					),
				},
				{
					id: MenuId.TestPeekElement,
					group: 'inline',
					order: 2,
					when: ContextKeyExpr.and(
						ChatContextKeys.enabled,
						isFailedTestResultExpr,
						TestingContextKeys.testResultOutdated.negate(),
					),
				},
				{
					id: MenuId.TestMessageContext,
					group: 'inline',
					order: 1,
					when: ContextKeyExpr.and(
						ChatContextKeys.enabled,
						isFailedTestResultExpr,
						TestingContextKeys.testResultOutdated.negate(),
					),
				},
			],
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const chatWidgetService = accessor.get(IChatWidgetService);
		const testResultService = accessor.get(ITestResultService);
		const target = resolveTestTargetFromArgs(testResultService, args);
		if (!target) {
			return;
		}
		const widget = await chatWidgetService.revealWidget();
		if (!widget) {
			return;
		}
		const entries = target.test
			? createTestResultEntriesForItem(target.result, target.test)
			: [createTestResultEntryForRun(target.result, true)];
		widget.attachmentModel.addContext(...entries);
		await widget.acceptInput(localize(
			'testing.chat.fixFailurePrompt',
			"Investigate this failing test, determine whether the root cause is an implementation bug, test setup issue, or incorrect expectation, fix it, and re-run the test to verify. Try the runTests tool first instead of running a shell command."
		));
	}
});
