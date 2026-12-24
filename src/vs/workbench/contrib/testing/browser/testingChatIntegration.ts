/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { MarshalledId } from '../../../../base/common/marshallingIds.js';
import { basename } from '../../../../base/common/resources.js';
import { removeAnsiEscapeCodes } from '../../../../base/common/strings.js';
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
import { CLOUD_SANDBOX_TASK_SCHEME, isRemoteAgentHostSessionType } from '../../../../platform/agentHost/common/agentHostSessionType.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IChatEntitlementService } from '../../../services/chat/common/chatEntitlementService.js';
import { IChatWidget, IChatWidgetService } from '../../chat/browser/chat.js';
import { ChatContextPick, IChatContextPicker, IChatContextPickerItem, IChatContextPickService } from '../../chat/browser/attachments/chatContextPickService.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { formatTestResultSnapshot, IChatRequestFileEntry, IChatRequestVariableEntry, ITestResultVariableEntry } from '../../chat/common/attachments/chatVariableEntries.js';
import { getChatSessionType } from '../../chat/common/model/chatUri.js';
import { TestId } from '../common/testId.js';
import { extractTestFailureEntries, getOverallCoverageSummary } from '../common/testingChatAgentTool.js';
import { TestingContextKeys } from '../common/testingContextKeys.js';
import { isFailedState } from '../common/testingStates.js';
import { ITaskRawOutput, ITestResult } from '../common/testResult.js';
import { ITestResultService } from '../common/testResultService.js';
import { ITestItemContext, ITestMessageMenuArgs, TestMessageType, TestResultItem, TestResultState, testResultStateToContextValues } from '../common/testTypes.js';
import { TestItemTreeElement } from './explorerProjections/index.js';

export const ADD_TEST_RESULT_TO_CHAT_COMMAND_ID = 'workbench.testing.action.addTestResultToChat';
export const FIX_TEST_FAILURE_IN_CHAT_COMMAND_ID = 'workbench.testing.action.fixTestFailureInChat';

const MAX_RECENT_TEST_RUNS = 5;
const MAX_TEST_RESULT_RAW_OUTPUT_BYTES = 200_000;
const COPILOT_ENABLE_CODE_ACTIONS_SETTING = 'github.copilot.editor.enableCodeActions';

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

/**
 * Whether {@link widget} is eligible for local Editor-window test result attachments.
 * Excludes standalone remote agent host sessions and cloud sandbox sessions whose
 * filesystems are separate from the open workspace.
 */
export function isEligibleTestingChatWidget(widget: IChatWidget | undefined): widget is IChatWidget {
	if (!widget) {
		return false;
	}
	const sessionResource = widget.viewModel?.sessionResource;
	if (!sessionResource) {
		return true;
	}
	const sessionType = getChatSessionType(sessionResource);
	return !isRemoteAgentHostSessionType(sessionType) && sessionType !== CLOUD_SANDBOX_TASK_SCHEME;
}

function readRangeText(output: ITaskRawOutput, start: number, length: number, skipLeadingContinuation: boolean): string {
	if (length <= 0 || start >= output.length) {
		return '';
	}
	const clampedLength = Math.min(length, output.length - start);
	const slice = output.getRange(start, clampedLength);
	let skip = 0;
	if (skipLeadingContinuation) {
		while (skip < slice.byteLength && (slice.buffer[skip] & 0b1100_0000) === 0b1000_0000) {
			skip++;
		}
	}
	return removeAnsiEscapeCodes((skip > 0 ? slice.slice(skip) : slice).toString());
}

function collectBoundedRawOutput(result: ITestResult): string | undefined {
	const chunks: string[] = [];
	let remainingBytes = MAX_TEST_RESULT_RAW_OUTPUT_BYTES;
	for (let i = result.tasks.length - 1; i >= 0 && remainingBytes > 0; i--) {
		const taskOutput = result.tasks[i].output;
		if (taskOutput.length === 0) {
			continue;
		}
		const readBytes = Math.min(taskOutput.length, remainingBytes);
		const readStart = taskOutput.length - readBytes;
		const text = readRangeText(taskOutput, readStart, readBytes, readStart > 0).trim();
		if (text) {
			chunks.push(text);
		}
		remainingBytes -= readBytes;
	}
	if (chunks.length === 0) {
		return undefined;
	}
	chunks.reverse();
	return chunks.join('\n');
}

function collectPerTestOutput(result: ITestResult, test: TestResultItem): string | undefined {
	const chunks: string[] = [];
	let remainingBytes = MAX_TEST_RESULT_RAW_OUTPUT_BYTES;
	for (let taskIndex = test.tasks.length - 1; taskIndex >= 0 && remainingBytes > 0; taskIndex--) {
		const messages = test.tasks[taskIndex].messages;
		const taskOutput = result.tasks[taskIndex]?.output;
		for (let msgIndex = messages.length - 1; msgIndex >= 0 && remainingBytes > 0; msgIndex--) {
			const message = messages[msgIndex];
			if (message.type !== TestMessageType.Output) {
				continue;
			}
			if (taskOutput && message.length > 0 && message.offset >= 0 && message.offset + message.length <= taskOutput.length) {
				const readBytes = Math.min(message.length, remainingBytes);
				const readStart = message.offset + message.length - readBytes;
				const text = readRangeText(taskOutput, readStart, readBytes, readStart > message.offset).trim();
				if (text) {
					chunks.push(text);
				}
				remainingBytes -= readBytes;
			} else {
				const preview = message.message.trim();
				if (preview) {
					const slice = preview.length > remainingBytes ? preview.slice(preview.length - remainingBytes) : preview;
					chunks.push(slice);
					remainingBytes -= slice.length;
				}
			}
		}
	}
	if (chunks.length === 0) {
		return undefined;
	}
	chunks.reverse();
	return chunks.join('\n');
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
		: collectPerTestOutput(result, test);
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

interface IExplicitTestReference {
	readonly testExtId: string;
	readonly uri?: URI;
	readonly line?: number;
}

function resolveSingleTestReference(
	testResultService: ITestResultService,
	explicitResultId: string | undefined,
	ref: IExplicitTestReference,
): IResolvedTestTarget | undefined {
	if (explicitResultId) {
		const result = testResultService.getResult(explicitResultId);
		if (!result) {
			return undefined;
		}
		const test = result.getStateById(ref.testExtId);
		return test ? { result, test } : undefined;
	}

	const state = testResultService.getStateById(ref.testExtId);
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
			if (TestId.split(test.item.extId).at(-1) !== ref.testExtId) {
				continue;
			}
			const uriMatches = !ref.uri || (test.item.uri?.toString() === ref.uri.toString());
			const lineMatches = ref.line === undefined || test.item.range?.startLineNumber === ref.line;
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

/**
 * Resolves all test targets (preserving multi-selection from Test Explorer) from command arguments
 * across Test Explorer, Test Results / Peek tree, Test Message peek, editor gutter, and Quick Fixes.
 */
export function resolveTestTargetsFromArgs(testResultService: ITestResultService, args: readonly unknown[]): IResolvedTestTarget[] {
	let explicitResultId: string | undefined;
	const explicitTests: IExplicitTestReference[] = [];
	const seenTestIds = new Set<string>();
	const addTestRef = (ref: IExplicitTestReference) => {
		if (!seenTestIds.has(ref.testExtId)) {
			seenTestIds.add(ref.testExtId);
			explicitTests.push(ref);
		}
	};

	for (const arg of args) {
		if (typeof arg === 'string') {
			explicitResultId ??= arg;
		} else if (arg instanceof TestItemTreeElement) {
			addTestRef({ testExtId: arg.test.item.extId });
		} else if (isTestMessageMenuArgs(arg)) {
			addTestRef({ testExtId: arg.test.item.extId });
		} else if (isTestItemContext(arg)) {
			const leaf = arg.tests.at(-1);
			if (leaf?.item?.extId) {
				addTestRef({ testExtId: leaf.item.extId });
			}
		} else if (isObject(arg)) {
			const record = arg as Record<string, unknown>;
			if (typeof record.resultId === 'string') {
				explicitResultId ??= record.resultId;
			}
			if (typeof record.testExtId === 'string') {
				addTestRef({
					testExtId: record.testExtId,
					...(URI.isUri(record.uri) ? { uri: record.uri } : {}),
					...(typeof record.line === 'number' ? { line: record.line } : {}),
				});
			}
		}
	}

	if (explicitTests.length > 0) {
		const resolved: IResolvedTestTarget[] = [];
		for (const ref of explicitTests) {
			const target = resolveSingleTestReference(testResultService, explicitResultId, ref);
			if (target) {
				resolved.push(target);
			}
		}
		return resolved;
	}

	if (explicitResultId) {
		const result = testResultService.getResult(explicitResultId);
		return result ? [{ result }] : [];
	}

	const latest = testResultService.results.find(r => r.tasks.length > 0);
	return latest ? [{ result: latest }] : [];
}

/**
 * Resolves a single test result target from command arguments.
 */
export function resolveTestTargetFromArgs(testResultService: ITestResultService, args: readonly unknown[]): IResolvedTestTarget | undefined {
	return resolveTestTargetsFromArgs(testResultService, args)[0];
}

export class TestingContextPick implements IChatContextPickerItem {
	readonly type = 'pickerPick';
	readonly label = localize('chatContext.testResults', "Test Results...");
	readonly icon = Codicon.beaker;
	readonly ordinal = -190;

	constructor(
		@ITestResultService private readonly _testResultService: ITestResultService,
	) { }

	isEnabled(widget: IChatWidget): boolean {
		return isEligibleTestingChatWidget(widget) && this._testResultService.results.some(r => r.tasks.length > 0);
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

export class TestFailureCodeActionProvider implements CodeActionProvider {
	readonly providedCodeActionKinds = [CodeActionKind.QuickFix.value];

	constructor(
		@ITestResultService private readonly _testResultService: ITestResultService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IChatEntitlementService private readonly _chatEntitlementService: IChatEntitlementService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
	) { }

	provideCodeActions(model: ITextModel, range: Range | Selection, _context: CodeActionContext, _token: CancellationToken): CodeActionList | undefined {
		if (
			this._chatEntitlementService.sentiment.hidden
			|| !ChatContextKeys.enabled.evaluate(this._contextKeyService.getContext(null))
			|| this._configurationService.getValue<boolean>(COPILOT_ENABLE_CODE_ACTIONS_SETTING) === false
		) {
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

function buildEntriesForTargets(targets: readonly IResolvedTestTarget[], onlyFailedRuns: boolean): IChatRequestVariableEntry[] {
	const seenIds = new Set<string>();
	const entries: IChatRequestVariableEntry[] = [];
	for (const target of targets) {
		const targetEntries = target.test
			? createTestResultEntriesForItem(target.result, target.test)
			: [createTestResultEntryForRun(target.result, onlyFailedRuns)];
		for (const entry of targetEntries) {
			if (!seenIds.has(entry.id)) {
				seenIds.add(entry.id);
				entries.push(entry);
			}
		}
	}
	return entries;
}

async function revealEligibleTestingChatWidget(accessor: ServicesAccessor): Promise<IChatWidget | undefined> {
	const chatWidgetService = accessor.get(IChatWidgetService);
	const notificationService = accessor.get(INotificationService);
	const widget = await chatWidgetService.revealWidget();
	if (!widget) {
		return undefined;
	}
	if (!isEligibleTestingChatWidget(widget)) {
		notificationService.info(localize(
			'testing.chat.ineligibleSession',
			"Test results can only be attached to local chat sessions. Switch to a local session and try again."
		));
		return undefined;
	}
	return widget;
}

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
		const testResultService = accessor.get(ITestResultService);
		const targets = resolveTestTargetsFromArgs(testResultService, args);
		if (targets.length === 0) {
			return;
		}
		const widget = await revealEligibleTestingChatWidget(accessor);
		if (!widget) {
			return;
		}
		widget.attachmentModel.addContext(...buildEntriesForTargets(targets, false));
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
		const testResultService = accessor.get(ITestResultService);
		const targets = resolveTestTargetsFromArgs(testResultService, args);
		if (targets.length === 0) {
			return;
		}
		const widget = await revealEligibleTestingChatWidget(accessor);
		if (!widget) {
			return;
		}
		widget.attachmentModel.addContext(...buildEntriesForTargets(targets, true));
		await widget.acceptInput(targets.length > 1
			? localize(
				'testing.chat.fixFailuresPrompt',
				"Investigate these failing tests, determine whether the root cause is an implementation bug, test setup issue, or incorrect expectation, fix them, and re-run the tests to verify. Try the runTests tool first instead of running a shell command."
			)
			: localize(
				'testing.chat.fixFailurePrompt',
				"Investigate this failing test, determine whether the root cause is an implementation bug, test setup issue, or incorrect expectation, fix it, and re-run the test to verify. Try the runTests tool first instead of running a shell command."
			));
	}
});
