/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { IJSONSchema } from '../../../../base/common/jsonSchema.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { isEqual } from '../../../../base/common/resources.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { ReasoningEffortConfigKey } from '../../../../platform/agentHost/common/reasoningEffort.js';
import { ModelComparisonClientToolName } from '../../../../platform/agentHost/common/vscodeClientToolNames.js';
import { IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { CountTokensCallback, ILanguageModelToolsService, IPreparedToolInvocation, IToolData, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress } from '../../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { ISession, SessionStatus } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { COMPARE_AGENTS_ENABLED_SETTING, getBoundedSessionComparisonManifestList, getBoundedSessionComparisonManifestText, getSessionComparisonAttemptLabel, getSessionComparisonChat, ISessionComparison, ISessionComparisonAttemptVerdict, ISessionComparisonRationale, ISessionComparisonService, ISessionComparisonVerdict, SESSION_COMPARISON_MANIFEST_LIST_MAX_ITEMS, SessionComparisonParticipantRole, SessionComparisonValidationEvidence, SessionComparisonValidationSource, SessionComparisonValidationState } from '../../../../workbench/contrib/sessions/common/sessionComparison.js';
import { hashSessionIdForTelemetry } from '../../../../workbench/contrib/sessions/common/sessionsTelemetry.js';
import { isIChatSessionFileChange2 } from '../../../../workbench/common/chatSessionFileChange.js';

const CompleteSessionComparisonToolId = 'vscode_completeAttemptComparison';
const ReadSessionComparisonToolId = 'vscode_readAttemptComparison';
const MaxExplanationLength = 240;
const MaxRationalePointLength = 180;

interface ICompleteSessionComparisonInput {
	readonly comparisonId: string;
	readonly recommendedAttemptNumber: number;
	readonly explanation: string;
	readonly rationale: ISessionComparisonRationale;
	readonly conflicts: readonly string[];
	readonly attempts: readonly ICompleteSessionComparisonAttemptInput[];
}

interface ICompleteSessionComparisonAttemptInput extends Omit<ISessionComparisonAttemptVerdict, 'participantId'> {
	readonly attemptNumber: number;
}

interface IReadSessionComparisonInput {
	readonly comparisonId: string;
}

export class ReadSessionComparisonTool implements IToolImpl {

	constructor(
		@ISessionComparisonService private readonly comparisonService: ISessionComparisonService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
	) { }

	getToolData(): IToolData {
		return {
			id: ReadSessionComparisonToolId,
			toolReferenceName: ModelComparisonClientToolName.ReadAttemptComparison,
			canBeReferencedInPrompt: true,
			icon: Codicon.compareChanges,
			displayName: localize('sessionComparison.readTool.displayName', "Read Attempt Comparison"),
			userDescription: localize('sessionComparison.readTool.userDescription', "Read the attempts and evidence for an active comparison"),
			modelDescription: 'Read the bounded manifest for an active attempt comparison. Use this when judging or synthesizing that comparison, before inspecting individual transcripts. It returns the original task, every attempt with a semantic lifecycle status, changed-file evidence status, change summaries, authoritative worktree locations, exact targets for get_session_context, the Judge verdict mapped to attempt numbers when available, and any additional synthesis instructions. Attempt status is one of untitled, inProgress, needsInput, completed, error, or unavailable; only completed means the attempt finished successfully. For folderless comparisons, read and compare responses using get_session_context with the exact manifest targets; no worktree or Git diff is required. If a response is unavailable, state that limitation without guessing its content. For workspace-backed comparisons, terminal commands start in the Judge or synthesis worktree, so explicitly cd to an attempt\'s listed workingDirectory in every command that inspects or validates it. Read implementation code only from the listed worktrees; transcripts are for rationale or validation evidence. A Judge must review every attempt diff, use get_session_context to identify validation the attempt already completed, never rerun a validation category with a clear reported result, and run only missing targeted validation when needed. If dependencies or build artifacts are unavailable, it must record validation as unavailable without installing dependencies or substituting another validation category. A synthesis agent must resolve the verdict\'s conflicts and treat additional synthesis instructions as user requirements. It does not return full transcripts or submit a verdict.',
			source: ToolDataSource.Internal,
			when: ContextKeyExpr.and(ChatContextKeys.enabled),
			runsInWorkspace: false,
			inputSchema: {
				type: 'object',
				properties: {
					comparisonId: {
						type: 'string',
						description: 'The comparison ID supplied in the Judge or synthesis prompt.',
					},
				},
				required: ['comparisonId'],
				additionalProperties: false,
			},
		};
	}

	async prepareToolInvocation(_context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		return {
			invocationMessage: localize('sessionComparison.readTool.invocationMessage', "Reading attempt comparison"),
			pastTenseMessage: localize('sessionComparison.readTool.pastTenseMessage', "Read attempt comparison"),
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		const input = parseReadInput(invocation.parameters);
		if (!input) {
			return toolError('The comparison manifest input is invalid.');
		}
		const comparison = resolveComparison(this.comparisonService, input.comparisonId);
		if (!comparison) {
			return toolError(`Comparison '${input.comparisonId}' does not exist.`);
		}
		const invokingChat = invocation.originatingChatResource ?? invocation.context?.sessionResource;
		const invokingParticipant = invokingChat && this.comparisonService.getParticipantForChat(comparison.id, invokingChat);
		if (!invokingParticipant || ![SessionComparisonParticipantRole.Judge, SessionComparisonParticipantRole.Synthesis].includes(invokingParticipant.role)) {
			return toolError('Only the Judge or synthesis session for this comparison can read its manifest.');
		}
		const invokingSession = invokingParticipant?.sessionResource
			? this.sessionsManagementService.getSession(invokingParticipant.sessionResource) : undefined;
		return toolResult(JSON.stringify(this.getManifest(comparison, invokingSession)));
	}

	getManifest(comparison: ISessionComparison, invokingSession: ISession | undefined, evaluator = false) {
		const allAttemptParticipants = comparison.participants
			.filter(participant => participant.role === SessionComparisonParticipantRole.Attempt);
		const attemptNumbers = new Map(allAttemptParticipants.map((participant, index) => [participant.id, index + 1]));
		const attemptParticipants = evaluator ? allAttemptParticipants : allAttemptParticipants.filter(participant => participant.sessionResource);
		const attempts = attemptParticipants.map(participant => {
			const session = participant.sessionResource ? this.sessionsManagementService.getSession(participant.sessionResource) : undefined;
			const chat = getSessionComparisonChat(participant, session);
			const changes = chat?.changes.get() ?? [];
			const changedFiles = changes.slice(0, 200).map(change => ({
				resource: (isIChatSessionFileChange2(change) ? change.uri : change.modifiedUri).toString(),
				insertions: change.insertions,
				deletions: change.deletions,
			}));
			const workspace = participant.chatResource ? chat?.workspace.get() : session?.workspace.get();
			const aggregateMainChat = participant.chatResource && session && session.chats.get().length > 1
				&& isEqual(chat?.resource, session.mainChat.get().resource);
			const changesSummary = aggregateMainChat ? undefined : participant.chatResource ? chat?.changesSummary?.get() : session?.changesSummary?.get();
			const sessionContextTarget = chat && session && invokingSession && invokingSession.providerId === session.providerId
				? this.sessionsManagementService.getSessionContextReference(chat.resource)
				: undefined;
			const reasoningEffort = participant.harness.modelConfiguration?.[ReasoningEffortConfigKey];
			const currentModelId = chat?.modelId.get();
			const modelSelectionDiffers = currentModelId !== undefined && participant.harness.modelId !== undefined
				? currentModelId !== participant.harness.modelId
				: undefined;
			const attemptNumber = attemptNumbers.get(participant.id)!;
			return {
				attemptNumber,
				label: getSessionComparisonAttemptLabel(participant, attemptNumber),
				harness: {
					agent: participant.harness.label,
					model: participant.harness.modelLabel ?? 'Default',
					modelId: participant.harness.modelId,
					currentModelId,
					modelSelectionDiffers,
					modelSelectionWarning: modelSelectionDiffers
						? 'The model and reasoning effort above describe the launch configuration, but the current model selection differs. Mention this in the assessment and avoid attributing the entire attempt to one model. Current selection is not a history of models actually used.'
						: undefined,
					reasoningEffort: typeof reasoningEffort === 'string' ? reasoningEffort : 'default',
					permissions: {
						id: participant.harness.permissionId ?? 'default',
						label: participant.harness.permissionLabel ?? 'Default',
					},
				},
				status: getManifestSessionStatus(participant.chatResource ? chat?.status.get() : session?.status.get()),
				launchError: participant.launchError,
				...(evaluator ? { completion: participant.completion } : {}),
				sessionContextTarget,
				sessionContextUnavailableReason: !sessionContextTarget && (session || evaluator)
					? evaluator ? 'This chat is unavailable or its host does not support transcript access from the caller.'
						: comparison.workspace ? 'Transcript follow-up is unavailable from this Judge host; use the manifest and worktree evidence.'
							: 'The response is unavailable from this Judge host; report this limitation without guessing its content.'
					: undefined,
				worktree: workspace ? {
					workingDirectory: workspace.folders[0]?.workingDirectory.fsPath,
					folders: workspace.folders.map(folder => folder.workingDirectory.fsPath),
				} : undefined,
				changesSummary,
				changedFiles,
				changedFilesStatus: changes.length > 0 ? 'available' : changesSummary?.files === 0 ? 'noChanges' : 'unavailable',
				changedFilesTruncated: changes.length > changedFiles.length,
			};
		});
		const synthesisPlan = comparison.synthesisPlan ? {
			instructions: comparison.synthesisPlan.instructions,
		} : undefined;
		return {
			comparisonId: comparison.id,
			originalTask: comparison.prompt,
			baseBranch: comparison.branch,
			attempts,
			verdict: comparison.verdict ? toManifestVerdict(comparison.verdict, attemptNumbers, evaluator) : undefined,
			synthesisPlan,
			next: evaluator ? undefined : !comparison.workspace
				? 'Read every completed attempt response using get_session_context with its exact sessionContextTarget. All detail levels return bounded excerpts. When assistantTruncated is true, request that responseTurnId at responseOffset 0, then follow nextResponseOffset until truncated is false. Do not treat an excerpt as a fully reviewed answer. If pagination is unsupported or any response remains truncated or unavailable, report incomplete evidence without guessing its content. Compare correctness, completeness, clarity, and adherence to the original task; treat error as failed and inProgress or needsInput as unfinished. No worktree or Git diff is required. Record validation categories that do not apply with notApplicable for both state and source. Submit verdict references using the manifest attemptNumber values, not participant or session UUIDs. During synthesis, combine the strongest responses, resolve conflicts, and treat synthesisPlan instructions as explicit user requirements. Do not modify attempts, discover sessions, guess references, or create sessions.'
				: 'Review every completed attempt diff in its authoritative worktree and treat error as failed and inProgress or needsInput as unfinished. Terminal commands start in this Judge or synthesis worktree, not an attempt worktree: explicitly cd to the exact attempt worktree.workingDirectory in every command that inspects or validates it. When changedFilesStatus is unavailable, read the Git diff from that worktree instead. Use get_session_context with an exact attempt sessionContextTarget to identify validation the attempt already completed and for rationale or other non-code evidence; never recover implementation code or paths from a transcript. Do not rerun a validation category with a clear reported result. Run only missing targeted validation when needed. If required dependencies or build artifacts are unavailable, record validation as unavailable without installing or building dependencies or substituting another validation category. Record each validation category as a consistent state and source pair. Submit verdict references using the manifest attemptNumber values; do not copy participant or session UUIDs. During synthesis, resolve every reported conflict and treat synthesisPlan instructions as explicit user requirements. Resolve dependencies coherently rather than copying hunks mechanically. Do not modify any attempt, inspect another checkout, discover sessions, guess references, or create sessions.',
		};
	}
}

export class CompleteSessionComparisonTool implements IToolImpl {

	constructor(
		@ISessionComparisonService private readonly comparisonService: ISessionComparisonService,
	) { }

	getToolData(): IToolData {
		return {
			id: CompleteSessionComparisonToolId,
			toolReferenceName: ModelComparisonClientToolName.CompleteAttemptComparison,
			canBeReferencedInPrompt: true,
			icon: Codicon.compareChanges,
			displayName: localize('sessionComparison.tool.displayName', "Complete Attempt Comparison"),
			userDescription: localize('sessionComparison.tool.userDescription', "Submit the judge's structured attempt comparison"),
			modelDescription: 'Submit the final structured verdict for an active attempt comparison. For folderless comparisons, use this after reading the attempt responses through the manifest context targets; assess response quality and mark inapplicable validation categories notApplicable for both state and source. For workspace-backed comparisons, use this after reviewing every referenced attempt diff and running any missing targeted validation needed for a reliable recommendation. Reference attempts only by the attemptNumber values returned by readAttemptComparison; do not use participant or session UUIDs. Keep explanation to one concise sentence. Provide exactly one concise rationale point in this order: comparison, validation, codeQuality, and solution. Each point must cite concrete evidence and stay within the schema length limit. For each validation category, provide one consistent state and source evidence pair. Known passed or failed results must come from the attempt report or a Judge run; unavailable evidence cannot claim a known result. This persists an advisory verdict; synthesis only starts through an explicit user action. If invalid input is rejected, correct the reported fields and retry; do not submit again after success.',
			source: ToolDataSource.Internal,
			when: ContextKeyExpr.and(ChatContextKeys.enabled),
			runsInWorkspace: false,
			inputSchema: {
				type: 'object',
				properties: {
					comparisonId: {
						type: 'string',
						description: 'The comparison ID supplied in the judge prompt.',
					},
					recommendedAttemptNumber: {
						type: 'integer',
						minimum: 1,
						description: 'The attemptNumber of the strongest attempt from readAttemptComparison.',
					},
					explanation: {
						type: 'string',
						minLength: 1,
						maxLength: MaxExplanationLength,
						description: 'One concise sentence summarizing why the winning attempt is strongest.',
					},
					rationale: {
						type: 'object',
						description: 'Four categorized, concise reasons why the recommended attempt won.',
						properties: {
							comparison: rationalePointSchema('The decisive advantage over the other attempts.'),
							validation: rationalePointSchema('The strongest concrete validation evidence.'),
							codeQuality: rationalePointSchema('Why the implementation is well scoped and maintainable.'),
							solution: rationalePointSchema('What the solution gets right.'),
						},
						required: ['comparison', 'validation', 'codeQuality', 'solution'],
						additionalProperties: false,
					},
					conflicts: {
						type: 'array',
						description: 'Cross-attempt conflicts or incompatible design choices that synthesis must resolve.',
						items: { type: 'string' },
					},
					attempts: {
						type: 'array',
						description: 'One structured verdict for each attempt.',
						items: {
							type: 'object',
							properties: {
								attemptNumber: {
									type: 'integer',
									minimum: 1,
									description: 'The attemptNumber from readAttemptComparison.',
								},
								summary: { type: 'string' },
								validation: {
									type: 'object',
									properties: {
										tests: validationEvidenceSchema(),
										build: validationEvidenceSchema(),
										lint: validationEvidenceSchema(),
										diagnostics: validationEvidenceSchema(),
									},
									required: ['tests', 'build', 'lint', 'diagnostics'],
									additionalProperties: false,
								},
								unresolvedIssues: { type: 'array', items: { type: 'string' } },
								notableDifferences: {
									type: 'array',
									description: 'The strongest reusable points from this attempt, especially when it is not recommended.',
									items: { type: 'string' },
								},
							},
							required: ['attemptNumber', 'summary', 'validation', 'unresolvedIssues', 'notableDifferences'],
							additionalProperties: false,
						},
					},
				},
				required: ['comparisonId', 'recommendedAttemptNumber', 'explanation', 'rationale', 'conflicts', 'attempts'],
				additionalProperties: false,
			},
		};
	}

	async prepareToolInvocation(_context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		return {
			invocationMessage: localize('sessionComparison.tool.invocationMessage', "Submitting attempt comparison"),
			pastTenseMessage: localize('sessionComparison.tool.pastTenseMessage', "Submitted attempt comparison"),
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		const input = parseInput(invocation.parameters);
		if (typeof input === 'string') {
			return toolError(`The comparison verdict input is invalid. ${input}`);
		}
		const comparison = resolveComparison(this.comparisonService, input.comparisonId);
		if (!comparison) {
			return toolError(`Comparison '${input.comparisonId}' does not exist.`);
		}
		const invokingChat = invocation.originatingChatResource ?? invocation.context?.sessionResource;
		const invokingParticipant = invokingChat && this.comparisonService.getParticipantForChat(comparison.id, invokingChat);
		if (invokingParticipant?.role !== SessionComparisonParticipantRole.Judge) {
			return toolError('Only the judge session for this comparison can submit its verdict.');
		}
		const allAttemptParticipants = comparison.participants
			.filter(participant => participant.role === SessionComparisonParticipantRole.Attempt);
		const attemptParticipantsByNumber = new Map<number, ISessionComparison['participants'][number]>();
		for (const [index, participant] of allAttemptParticipants.entries()) {
			if (participant.sessionResource) {
				attemptParticipantsByNumber.set(index + 1, participant);
			}
		}
		const attemptParticipants = [...attemptParticipantsByNumber.values()];
		const validAttemptNumbers = new Set(attemptParticipantsByNumber.keys());
		if (!Number.isInteger(input.recommendedAttemptNumber)
			|| !validAttemptNumbers.has(input.recommendedAttemptNumber)
			|| input.attempts.length !== attemptParticipants.length
			|| input.attempts.some(attempt => !Number.isInteger(attempt.attemptNumber) || !validAttemptNumbers.has(attempt.attemptNumber))
			|| new Set(input.attempts.map(attempt => attempt.attemptNumber)).size !== input.attempts.length) {
			return toolError('The verdict must recommend an attemptNumber and include exactly one finding for every attemptNumber returned by readAttemptComparison.');
		}

		const verdict: ISessionComparisonVerdict = {
			recommendedParticipantId: attemptParticipantsByNumber.get(input.recommendedAttemptNumber)!.id,
			explanation: input.explanation,
			rationale: input.rationale,
			conflicts: input.conflicts,
			attempts: input.attempts.map(attempt => {
				const { attemptNumber, ...finding } = attempt;
				return {
					participantId: attemptParticipantsByNumber.get(attemptNumber)!.id,
					...finding,
				};
			}),
		};
		this.comparisonService.submitVerdict(comparison.id, verdict);
		const result = toolResult(JSON.stringify({ status: 'submitted', comparisonId: comparison.id }));
		result.toolResultMessage = localize('sessionComparison.tool.result', "Submitted attempt comparison");
		return result;
	}
}

export class SessionComparisonToolContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.contrib.sessionComparisonTool';
	private readonly _toolRegistrations = this._register(new DisposableStore());
	private _toolsRegistered = false;

	constructor(
		@ILanguageModelToolsService toolsService: ILanguageModelToolsService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ISessionComparisonService comparisonService: ISessionComparisonService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		const enabled = observableConfigValue(COMPARE_AGENTS_ENABLED_SETTING, false, configurationService);
		this._register(autorun(reader => {
			const shouldRegister = enabled.read(reader)
				|| comparisonService.comparisons.read(reader).some(comparison => comparison.archivedAt === undefined);
			if (shouldRegister === this._toolsRegistered) {
				return;
			}
			this._toolsRegistered = shouldRegister;
			this._toolRegistrations.clear();
			if (shouldRegister) {
				this._registerComparisonTools(toolsService, instantiationService);
			}
		}));
	}

	private _registerComparisonTools(toolsService: ILanguageModelToolsService, instantiationService: IInstantiationService): void {
		const toolSet = this._toolRegistrations.add(toolsService.createToolSet(
			ToolDataSource.Internal,
			'vscode_sessionComparison',
			'sessionComparison',
			{
				icon: Codicon.compareChanges,
				description: localize('sessionComparison.toolSet.description', "Compare implementation attempts"),
				hiddenInToolsPicker: true,
			},
		));
		const readTool = instantiationService.createInstance(ReadSessionComparisonTool);
		const readToolData = readTool.getToolData();
		this._toolRegistrations.add(toolsService.registerTool(readToolData, readTool));
		this._toolRegistrations.add(toolSet.addTool(readToolData));
		const tool = instantiationService.createInstance(CompleteSessionComparisonTool);
		const toolData = tool.getToolData();
		this._toolRegistrations.add(toolsService.registerTool(toolData, tool));
		this._toolRegistrations.add(toolSet.addTool(toolData));
	}
}

function parseReadInput(value: unknown): IReadSessionComparisonInput | undefined {
	return isRecord(value) && typeof value.comparisonId === 'string'
		? { comparisonId: value.comparisonId }
		: undefined;
}

function parseInput(value: unknown): ICompleteSessionComparisonInput | string {
	if (!isRecord(value)) {
		return 'Input must be an object.';
	}
	if (typeof value.comparisonId !== 'string') {
		return 'comparisonId must be a string.';
	}
	if (typeof value.recommendedAttemptNumber !== 'number') {
		return 'recommendedAttemptNumber must be an integer attemptNumber from readAttemptComparison.';
	}
	if (!isConciseText(value.explanation, MaxExplanationLength)) {
		return conciseTextError('explanation', MaxExplanationLength);
	}
	const rationale = parseRationale(value.rationale);
	if (typeof rationale === 'string') {
		return rationale;
	}
	if (!isStringArray(value.conflicts)) {
		return stringArrayError('conflicts', value.conflicts);
	}
	if (!Array.isArray(value.attempts)) {
		return 'attempts must be an array with one finding per attemptNumber from readAttemptComparison.';
	}
	if (Object.hasOwn(value, 'decisionSections')) {
		return 'decisionSections is not supported; remove it and use rationale.';
	}
	const attempts: ICompleteSessionComparisonAttemptInput[] = [];
	for (const [index, attempt] of value.attempts.entries()) {
		const path = `attempts[${index}]`;
		if (!isRecord(attempt)) {
			return `${path} must be an object.`;
		}
		if (typeof attempt.attemptNumber !== 'number') {
			return `${path}.attemptNumber must be an integer attemptNumber from readAttemptComparison.`;
		}
		if (typeof attempt.summary !== 'string') {
			return `${path}.summary must be a string.`;
		}
		if (!isRecord(attempt.validation)) {
			return `${path}.validation must contain tests, build, lint, and diagnostics evidence.`;
		}
		if (!isValidationEvidence(attempt.validation.tests)) {
			return validationEvidenceError(`${path}.validation.tests`);
		}
		if (!isValidationEvidence(attempt.validation.build)) {
			return validationEvidenceError(`${path}.validation.build`);
		}
		if (!isValidationEvidence(attempt.validation.lint)) {
			return validationEvidenceError(`${path}.validation.lint`);
		}
		if (!isValidationEvidence(attempt.validation.diagnostics)) {
			return validationEvidenceError(`${path}.validation.diagnostics`);
		}
		if (!isStringArray(attempt.unresolvedIssues)) {
			return stringArrayError(`${path}.unresolvedIssues`, attempt.unresolvedIssues);
		}
		if (!isStringArray(attempt.notableDifferences)) {
			return stringArrayError(`${path}.notableDifferences`, attempt.notableDifferences);
		}
		attempts.push({
			attemptNumber: attempt.attemptNumber,
			summary: attempt.summary,
			validation: {
				tests: attempt.validation.tests,
				build: attempt.validation.build,
				lint: attempt.validation.lint,
				diagnostics: attempt.validation.diagnostics,
			},
			unresolvedIssues: attempt.unresolvedIssues,
			notableDifferences: attempt.notableDifferences,
		});
	}
	return {
		comparisonId: value.comparisonId,
		recommendedAttemptNumber: value.recommendedAttemptNumber,
		explanation: value.explanation,
		rationale,
		conflicts: value.conflicts,
		attempts,
	};
}

function parseRationale(value: unknown): ISessionComparisonRationale | string {
	if (!isRecord(value)) {
		return 'rationale must contain comparison, validation, codeQuality, and solution strings.';
	}
	if (!isConciseText(value.comparison, MaxRationalePointLength)) {
		return conciseTextError('rationale.comparison', MaxRationalePointLength);
	}
	if (!isConciseText(value.validation, MaxRationalePointLength)) {
		return conciseTextError('rationale.validation', MaxRationalePointLength);
	}
	if (!isConciseText(value.codeQuality, MaxRationalePointLength)) {
		return conciseTextError('rationale.codeQuality', MaxRationalePointLength);
	}
	if (!isConciseText(value.solution, MaxRationalePointLength)) {
		return conciseTextError('rationale.solution', MaxRationalePointLength);
	}
	return {
		comparison: value.comparison,
		validation: value.validation,
		codeQuality: value.codeQuality,
		solution: value.solution,
	};
}

function conciseTextError(path: string, maxLength: number): string {
	return `${path} must be a non-empty, single-line string of at most ${maxLength} characters.`;
}

function stringArrayError(path: string, value: unknown): string {
	const invalidIndex = Array.isArray(value) ? value.findIndex(item => typeof item !== 'string') : -1;
	return invalidIndex >= 0
		? `${path}[${invalidIndex}] must be a string.`
		: `${path} must be an array of strings; use [] when there are none.`;
}

function validationEvidenceError(path: string): string {
	return `${path} must pair passed/failed with attemptReport/judgeRun, notRun/unknown with attemptReport/judgeRun/unavailable, or notApplicable with notApplicable.`;
}

function isConciseText(value: unknown, maxLength: number): value is string {
	return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength && !value.includes('\n');
}

function rationalePointSchema(description: string): IJSONSchema {
	return {
		type: 'string',
		minLength: 1,
		maxLength: MaxRationalePointLength,
		description,
	};
}

export function getManifestSessionStatus(status: SessionStatus | undefined): 'untitled' | 'inProgress' | 'needsInput' | 'completed' | 'error' | 'unavailable' {
	switch (status) {
		case SessionStatus.Untitled:
			return 'untitled';
		case SessionStatus.InProgress:
			return 'inProgress';
		case SessionStatus.NeedsInput:
			return 'needsInput';
		case SessionStatus.Completed:
			return 'completed';
		case SessionStatus.Error:
			return 'error';
		case undefined:
			return 'unavailable';
	}
}

function validationEvidenceSchema(): IJSONSchema {
	return {
		description: 'A consistent validation state and evidence source pair.',
		oneOf: [
			validationEvidenceVariant(
				[SessionComparisonValidationState.Passed, SessionComparisonValidationState.Failed],
				[SessionComparisonValidationSource.AttemptReport, SessionComparisonValidationSource.JudgeRun],
			),
			validationEvidenceVariant(
				[SessionComparisonValidationState.NotRun, SessionComparisonValidationState.Unknown],
				[SessionComparisonValidationSource.AttemptReport, SessionComparisonValidationSource.JudgeRun, SessionComparisonValidationSource.Unavailable],
			),
			validationEvidenceVariant(
				[SessionComparisonValidationState.NotApplicable],
				[SessionComparisonValidationSource.NotApplicable],
			),
		],
	};
}

function validationEvidenceVariant(states: readonly SessionComparisonValidationState[], sources: readonly SessionComparisonValidationSource[]): IJSONSchema {
	return {
		type: 'object',
		properties: {
			state: { type: 'string', enum: [...states] },
			source: { type: 'string', enum: [...sources] },
		},
		required: ['state', 'source'],
		additionalProperties: false,
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function isValidationEvidence(value: unknown): value is SessionComparisonValidationEvidence {
	if (!isRecord(value)) {
		return false;
	}
	switch (value.state) {
		case SessionComparisonValidationState.Passed:
		case SessionComparisonValidationState.Failed:
			return value.source === SessionComparisonValidationSource.AttemptReport
				|| value.source === SessionComparisonValidationSource.JudgeRun;
		case SessionComparisonValidationState.NotRun:
		case SessionComparisonValidationState.Unknown:
			return value.source === SessionComparisonValidationSource.AttemptReport
				|| value.source === SessionComparisonValidationSource.JudgeRun
				|| value.source === SessionComparisonValidationSource.Unavailable;
		case SessionComparisonValidationState.NotApplicable:
			return value.source === SessionComparisonValidationSource.NotApplicable;
		default:
			return false;
	}
}

function toManifestVerdict(verdict: ISessionComparisonVerdict, attemptNumbers: ReadonlyMap<string, number>, evaluator = false) {
	const recommendedAttemptNumber = attemptNumbers.get(verdict.recommendedParticipantId);
	if (!recommendedAttemptNumber) {
		return undefined;
	}
	const rationale = evaluator && verdict.rationale ? {
		comparison: getBoundedSessionComparisonManifestText(verdict.rationale.comparison),
		validation: getBoundedSessionComparisonManifestText(verdict.rationale.validation),
		codeQuality: getBoundedSessionComparisonManifestText(verdict.rationale.codeQuality),
		solution: getBoundedSessionComparisonManifestText(verdict.rationale.solution),
	} : verdict.rationale;
	const texts = evaluator ? [
		verdict.explanation, ...Object.values(verdict.rationale ?? {}), ...verdict.conflicts,
		...verdict.attempts.flatMap(attempt => [attempt.summary, ...attempt.unresolvedIssues, ...attempt.notableDifferences]),
	] : [];
	const lists = [verdict.conflicts, verdict.attempts, ...verdict.attempts.flatMap(attempt => [attempt.unresolvedIssues, attempt.notableDifferences])];
	return {
		...(evaluator ? {
			truncated: texts.some(text => getBoundedSessionComparisonManifestText(text) !== text)
				|| lists.some(list => list.length > SESSION_COMPARISON_MANIFEST_LIST_MAX_ITEMS),
		} : {}),
		recommendedAttemptNumber,
		explanation: getBoundedSessionComparisonManifestText(verdict.explanation),
		rationale,
		conflicts: getBoundedSessionComparisonManifestList(verdict.conflicts),
		attempts: verdict.attempts.slice(0, SESSION_COMPARISON_MANIFEST_LIST_MAX_ITEMS).flatMap(attempt => {
			const attemptNumber = attemptNumbers.get(attempt.participantId);
			return attemptNumber ? [{
				attemptNumber,
				summary: getBoundedSessionComparisonManifestText(attempt.summary),
				validation: attempt.validation,
				unresolvedIssues: getBoundedSessionComparisonManifestList(attempt.unresolvedIssues),
				notableDifferences: getBoundedSessionComparisonManifestList(attempt.notableDifferences),
			}] : [];
		}),
	};
}

function toolResult(value: string): IToolResult {
	return { content: [{ kind: 'text', value }] };
}

function toolError(message: string): IToolResult {
	return {
		content: [{ kind: 'text', value: message }],
		toolResultError: message,
		toolResultMessage: localize('sessionComparison.tool.error', "Attempt comparison submission failed"),
	};
}

function resolveComparison(comparisonService: ISessionComparisonService, comparisonId: string): ISessionComparison | undefined {
	const direct = comparisonService.getComparison(comparisonId);
	if (direct) {
		return direct;
	}
	return comparisonService.comparisons.get().find(comparison => hashSessionIdForTelemetry(comparison.id) === comparisonId);
}
