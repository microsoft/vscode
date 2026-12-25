/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { getErrorCode } from '../../../../base/common/errors.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import type { IAgentModelInfo, IAgentTurnModelResolution } from '../../common/agent.js';
import { ContextSizeConfigKey, createContextSizeConfigSchemaPropertyFromLimits } from '../../common/agentModelConfiguration.js';
import { readAgentSystemNotificationMeta } from '../../common/meta/agentSystemNotificationMeta.js';
import { toToolCallMeta } from '../../common/meta/agentToolCallMeta.js';
import { withAgentModelFusionMeta } from '../../common/meta/agentModelMeta.js';
import { ModelRouterDiagnosticSeverity, parseModelRouter } from '../../common/modelRouter.js';
import type { IModelRouterSituation } from '../../common/modelRouterSituation.js';
import { ReasoningEffortConfigKey } from '../../common/reasoningEffort.js';
import { MessageKind, ResponsePartKind, ToolCallConfirmationReason, ToolCallStatus, TurnState, type IModelRoutedInfo, type ResponsePart, type Turn } from '../../common/state/sessionState.js';
import { applyPersistedTurnUsage } from '../../node/chatContributions/persistedTurnUsage/persistedTurnUsageContribution.js';
import { CopilotModelRouter, decideModelRouterSwitch, ModelRouterPickerError, ModelRouterPickerFailure, type IModelRouterPick, type IModelRouterPickCall, type IModelRouterPicker, type IModelRouterPickRequest } from '../../node/copilot/copilotModelRouter.js';
import type { IModelRouterFile } from '../../common/modelRouterFiles.js';
import { modelRouterFileModelId } from '../../node/copilot/copilotModelRouterCatalog.js';

function model(id: string, efforts?: string[]): IAgentModelInfo {
	return {
		provider: 'copilotcli', id, name: id.toUpperCase(), supportsVision: true,
		...(efforts ? { configSchema: { type: 'object', properties: { [ReasoningEffortConfigKey]: { type: 'string', title: 'Effort', enum: efforts } } } } : {}),
	};
}

const models = [model('haiku', ['low', 'medium', 'high']), model('opus', ['low', 'medium', 'high'])];

function routerFile(extra = ''): IModelRouterFile {
	const content = `version: 1\ndescription: Test.\n${extra}routes:\n  - model: haiku\n    when: Small edits.\n  - model: opus\n    when: Planning.\n`;
	const result = parseModelRouter(content, 'daily.model-router.yaml');
	return { uri: URI.file('/home/.agents/model-routers/daily.model-router.yaml'), scope: 'user', name: 'daily', router: result.router, diagnostics: result.diagnostics };
}

function routedTurn(routed: IModelRoutedInfo, inputTokens = 1000): Turn {
	return {
		id: `t-${Math.random()}`,
		message: { text: 'earlier', origin: { kind: MessageKind.User }, model: { id: 'model-router:daily' } },
		responseParts: [],
		usage: { inputTokens, outputTokens: 10, _meta: { modelRouted: routed } },
		state: TurnState.Complete,
	} as Turn;
}

class FakePicker implements IModelRouterPicker {
	readonly requests: IModelRouterPickRequest[] = [];
	constructor(private readonly _pick: IModelRouterPick) { }
	async pick(request: IModelRouterPickRequest): Promise<IModelRouterPick> {
		this.requests.push(request);
		return this._pick;
	}
}

suite('CopilotModelRouter', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const engine = new CopilotModelRouter(new NullLogService());
	const resolve = (options: { file?: IModelRouterFile; picker?: IModelRouterPicker; previousTurns?: Turn[]; text?: string; modelId?: string; models?: readonly IAgentModelInfo[] }) => engine.resolve({
		chat: 'chat-1', modelId: options.modelId ?? 'model-router:daily', file: options.file, text: options.text ?? 'plan the migration', models: options.models ?? models, previousTurns: options.previousTurns ?? [], picker: options.picker,
	});

	test('keeps the chat\'s model when the router is missing or invalid', async () => {
		const invalid: IModelRouterFile = { ...routerFile(), router: undefined, diagnostics: [{ severity: ModelRouterDiagnosticSeverity.Error, message: 'Add `version: 1`.' }] };
		assert.deepStrictEqual([await resolve({}), await resolve({ file: invalid })], [
			{ selection: undefined, notices: ['The model router daily was not found, so this chat kept its current model.'] },
			{ selection: undefined, notices: ['The model router daily has a problem, so this chat kept its current model: Add `version: 1`.'] },
		]);
	});

	test('without a decision model, a first turn uses the fallback route, which is the first unless the router names another, and says why', async () => {
		const result = await resolve({ file: routerFile() });
		const unsure = new FakePicker({ model: 'haiku', confidence: 0.3, probabilities: { haiku: 0.3, opus: 0.3 } });
		const named = routerFile('fallback: opus\n');
		assert.deepStrictEqual({ result, named: await resolve({ file: named }), unsure: (await resolve({ file: named, picker: unsure })).routed }, {
			result: {
				selection: { id: 'haiku' },
				routed: { router: 'daily', chosenModel: 'haiku', defaulted: true, firstTurnOnly: true },
				notices: ['The model router daily used HAIKU, its fallback, because routing was unavailable.'],
			},
			named: {
				selection: { id: 'opus' },
				routed: { router: 'daily', chosenModel: 'opus', defaulted: true, firstTurnOnly: true },
				notices: ['The model router daily used OPUS, its fallback, because routing was unavailable.'],
			},
			// A pick the router is not sure of goes to the fallback too.
			unsure: { router: 'daily', chosenModel: 'opus', defaulted: true, firstTurnOnly: true },
		});
	});

	test('a router that falls back to Copilot Fusion sends it what no route clearly covers, at the level it names, and keeps a chat on it', async () => {
		const fusion: IAgentModelInfo = { ...model('auto'), name: 'Copilot Fusion', configSchema: { type: 'object', properties: { tier: { type: 'string', title: 'Effort', enum: ['balance', 'hydrafusion'] } } }, _meta: withAgentModelFusionMeta(undefined) };
		const file = routerFile('fallback: copilot-fusion\n');
		const picker = new FakePicker({ model: 'copilot-fusion', confidence: 0.8, probabilities: { 'copilot-fusion': 0.8, haiku: 0.1, opus: 0.1 } });
		const all = [...models, fusion];
		const unrouted = await resolve({ file, models: all });
		// A level the account does not have is left to the runtime.
		const levels = [(await resolve({ file: routerFile('fallback: copilot-fusion-high\n'), models: all })).selection, (await resolve({ file: routerFile('fallback: copilot-fusion-max\n'), models: all })).selection];
		const picked = await resolve({ file, models: all, picker });
		const followUp = await resolve({ file, models: all, picker, previousTurns: [routedTurn(picked.routed!)] });
		assert.deepStrictEqual({ unrouted, levels, picked, offered: picker.requests[0].candidates.map(candidate => `${candidate.id}: ${candidate.when}`), followUp: followUp.routed, asked: picker.requests.length }, {
			unrouted: {
				selection: { id: 'auto', config: { tier: 'balance' } },
				routed: { router: 'daily', chosenModel: 'auto', routeName: 'copilot-fusion', defaulted: true, firstTurnOnly: true },
				notices: ['The model router daily used Copilot Fusion, its fallback, because routing was unavailable.'],
			},
			levels: [{ id: 'auto', config: { tier: 'hydrafusion' } }, { id: 'auto' }],
			// Its `when` is not the user's, so the pick has no preference of theirs to show.
			picked: { selection: { id: 'auto', config: { tier: 'balance' } }, routed: { router: 'daily', chosenModel: 'auto', routeName: 'copilot-fusion', firstTurnOnly: true }, notices: [] },
			offered: ['haiku: Small edits.', 'opus: Planning.', 'copilot-fusion: Requests that none of the other routes clearly covers.'],
			followUp: { router: 'daily', chosenModel: 'auto', routeName: 'copilot-fusion', kept: true, firstTurnOnly: true },
			asked: 1,
		});
	});

	test('a confident pick chooses its route and effort', async () => {
		const picker = new FakePicker({ model: 'opus', confidence: 0.9, probabilities: { opus: 0.9, haiku: 0.1 }, effortScore: 2 });
		const result = await resolve({ file: routerFile(), picker });
		assert.deepStrictEqual({ result, askEffort: picker.requests[0].askEffort, candidates: picker.requests[0].candidates.map(c => c.when) }, {
			result: { selection: { id: 'opus', config: { [ReasoningEffortConfigKey]: 'high' } }, routed: { router: 'daily', chosenModel: 'opus', preference: 'Planning.', effort: 'high', firstTurnOnly: true }, notices: [] },
			askEffort: true,
			candidates: ['Small edits.', 'Planning.'],
		});
	});

	test('a follow-up stays on its model without a decision model, or when switching is first-turn, the default', async () => {
		const previousTurns = [routedTurn({ router: 'daily', chosenModel: 'opus' })];
		const picker = new FakePicker({ model: 'haiku', confidence: 0.9, probabilities: { haiku: 0.9, opus: 0.1 } });
		const results = [
			await resolve({ file: routerFile('switching: auto\n'), previousTurns }),
			await resolve({ file: routerFile(), previousTurns, picker }),
		];
		// Only a router that routes the first turn alone marks its picks, so the chat shows no routing line for the turns after it.
		assert.deepStrictEqual(results.map(r => [r.selection?.id, r.routed?.kept, r.routed?.firstTurnOnly]), [['opus', true, undefined], ['opus', true, true]]);
		assert.strictEqual(picker.requests.length, 0);
	});

	test('with switching auto, a follow-up with new work moves to the route it fits, sending recent turns with their routes', async () => {
		const previousTurns = [routedTurn({ router: 'daily', chosenModel: 'opus' })];
		const picker = new FakePicker({ model: 'haiku', confidence: 0.9, probabilities: { haiku: 0.9, opus: 0.1 } });
		const result = await resolve({ file: routerFile('switching: auto\n'), previousTurns, picker, text: 'rename this variable' });
		assert.deepStrictEqual({ selection: result.selection?.id, switchedFrom: result.routed?.switchedFrom, recent: picker.requests[0].followUp?.recentTurns }, {
			selection: 'haiku', switchedFrom: 'opus', recent: [{ prompt: 'earlier', response: '', route: 'opus' }],
		});
	});

	test('a follow-up tells the decision how many tools the last turn ran, and not the rows the host added to it', async () => {
		const toolCall = (toolCallId: string, success: boolean, _meta?: Record<string, unknown>): ResponsePart => ({
			kind: ResponsePartKind.ToolCall,
			toolCall: { status: ToolCallStatus.Completed, toolCallId, toolName: 'tool', displayName: 'Tool', invocationMessage: 'Running', confirmed: ToolCallConfirmationReason.NotNeeded, success, pastTenseMessage: 'Ran', ...(_meta ? { _meta } : {}) },
		});
		const lastTurn: Turn = {
			...routedTurn({ router: 'daily', chosenModel: 'opus' }),
			responseParts: [toolCall('decision', false, toToolCallMeta({ toolKind: 'modelRouterDecision' })), toolCall('read', true), toolCall('edit', false)],
		};
		const picker = new FakePicker({ model: 'opus', confidence: 0.9, probabilities: { opus: 0.9, haiku: 0.1 } });
		await resolve({ file: routerFile('switching: auto\n'), previousTurns: [lastTurn], picker, text: 'try that again' });
		const followUp = picker.requests[0].followUp;
		assert.deepStrictEqual({ toolCalls: followUp?.lastTurnToolCalls, failed: followUp?.lastTurnFailedToolCalls }, { toolCalls: 2, failed: 1 });
	});

	test('shows an asked decision as a chat: what was sent, each route\'s score, and what the router did with it', async () => {
		const call: IModelRouterPickCall = {
			decisionModel: 'decider', durationMs: 1200, text: 'rename this variable', input: '{\n  "request": "rename ```this``` variable"\n}', inputKind: 'json',
			routes: [{ id: 'opus', description: 'Opus. Use for: Planning.' }, { id: 'haiku', description: 'Haiku. Use for: Small edits.' }],
			questions: [
				{ name: 'model', kind: 'choice', instructions: [{ kind: 'text', text: 'Pick a model.\n\nThe guidance:\n' }, { kind: 'guidance' }], options: [], routesAreOptions: true },
				{ name: 'carriesOn', kind: 'choice', instructions: [{ kind: 'text', text: 'Which turn?' }], options: [{ value: 'opus', description: 'Carries on with opus.' }, { value: 'other', description: 'New work.' }] },
				{ name: 'effort', kind: 'score', instructions: [{ kind: 'text', text: 'How much effort?\n\n' }, { kind: 'routes' }, { kind: 'text', text: '\n\nThe guidance:\n' }, { kind: 'guidance' }], options: [{ value: 'Low', description: 'A lookup.' }] },
			],
			guidance: 'Prefer *opus* | always.', routesText: 'Opus: Planning.\nHaiku: Small edits.',
		};
		const picker = new FakePicker({ model: 'haiku', confidence: 0.55, probabilities: { haiku: 0.55, opus: 0.45 }, effortScore: 1.2, carriesOn: { route: 'opus', probability: 0.8 }, call });
		const stayed = await resolve({ file: routerFile('switching: auto\n'), previousTurns: [routedTurn({ router: 'daily', chosenModel: 'opus', effort: 'high' })], picker, text: 'rename this variable' });
		const failed = await resolve({ file: routerFile(), picker: { pick: async () => { throw new ModelRouterPickerError(ModelRouterPickerFailure.Unavailable, 'timeout', call); } } });
		const shown = (resolution: IAgentTurnModelResolution) => resolution.decisions?.map(decision => ({
			label: decision.label, outcome: decision.outcome, failed: decision.failed, message: decision.turn.message.text,
			reply: decision.turn.responseParts.map(part => part.kind === ResponsePartKind.Markdown ? part.content : part.kind === ResponsePartKind.SystemNotification && typeof part.content !== 'string' ? part.content.markdown : ''),
		}));
		const marker = stayed.decisions?.[0].turn.responseParts.at(-1);
		assert.deepStrictEqual({
			stayed: shown(stayed), failed: shown(failed)?.map(decision => ({ ...decision, reply: decision.reply.at(0) })),
			// The same request in its parts, for a client that draws it: a client reads back what the host wrote.
			request: marker?.kind === ResponsePartKind.SystemNotification ? readAgentSystemNotificationMeta(marker).modelRouterDecision?.card?.request : undefined,
		}, {
			stayed: [{
				label: 'daily', outcome: 'Stayed on opus', failed: undefined, message: 'rename this variable',
				reply: [
					'**Stayed on OPUS** · Medium effort\n\nThis message continues the **opus** work, so the chat stayed on that route. On its own it fits **haiku** best, but a message that continues earlier work doesn\'t move.',
					// How well the routes matched did not decide, so every route is under a fold of its own.
					[
						'How well each route matched the message on its own, which was not used',
						[
							'| Route | Model | Match |  |',
							'| --- | --- | --- | --- |',
							'| haiku | HAIKU | `██████░░░░`\u00a055% |  |',
							'| **opus** | OPUS | `█████░░░░░`\u00a045% | Used |',
						].join('\n'),
					].join('\n\n'),
					// The request as text: what the model read, each question, and what the router's file says in them once.
					[
						'Request to the decision model',
						'Asked decider, which answered in 1.2s.',
						'**Input**',
						'````json\n{\n  "request": "rename ```this``` variable"\n}\n````',
						'**Question 1: model. Which route the message fits**',
						'Pick a model.',
						'The guidance:',
						'(Your guidance, below.)',
						'Options: your routes, below.',
						'**Question 2: carriesOn. Which earlier turn the message carries on with**',
						'Which turn?',
						'- **opus**: Carries on with opus.\n- **other**: New work.',
						'**Question 3: effort. How much effort the work needs**',
						'How much effort?',
						'(Your routes as instructions, below.)',
						'The guidance:',
						'(Your guidance, below.)',
						'- **Low**: A lookup.',
						'**Your guidance**',
						'Prefer \\*opus\\* &#124; always.',
						'**Your routes (2)**',
						'- **opus**: Opus. Use for: Planning.\n- **haiku**: Haiku. Use for: Small edits.',
						// The instructions say the routes in other words than the options do.
						'**Your routes, as instructions**',
						'- Opus: Planning.\n- Haiku: Small edits.',
					].join('\n\n'),
				],
			}],
			request: {
				model: 'decider', durationMs: 1200, answered: true, input: '{\n  "request": "rename ```this``` variable"\n}', inputKind: 'json',
				questions: [
					{ name: 'model', title: 'Which route the message fits', kind: 'choice', instructions: [{ kind: 'text', text: 'Pick a model.\n\nThe guidance:\n' }, { kind: 'guidance' }], options: [], routesAreOptions: true },
					{ name: 'carriesOn', title: 'Which earlier turn the message carries on with', kind: 'choice', instructions: [{ kind: 'text', text: 'Which turn?' }], options: [{ value: 'opus', description: 'Carries on with opus.' }, { value: 'other', description: 'New work.' }] },
					{ name: 'effort', title: 'How much effort the work needs', kind: 'score', instructions: [{ kind: 'text', text: 'How much effort?\n\n' }, { kind: 'routes' }, { kind: 'text', text: '\n\nThe guidance:\n' }, { kind: 'guidance' }], options: [{ value: 'Low', description: 'A lookup.' }] },
				],
				routes: [{ id: 'opus', description: 'Opus. Use for: Planning.' }, { id: 'haiku', description: 'Haiku. Use for: Small edits.' }],
				guidance: 'Prefer *opus* | always.', routesText: 'Opus: Planning.\nHaiku: Small edits.',
			},
			failed: [{ label: 'daily', outcome: 'Used haiku, the fallback route', failed: true, message: 'rename this variable', reply: '**Sent to HAIKU, your fallback route**\n\nThe router got no answer from decider after 1.2s, so it used your fallback route, **haiku**.' }],
		});
	});

	test('a decision leads with the model, quotes the start of the route\'s wording, and folds away the routes that did not match', async () => {
		const call: IModelRouterPickCall = { decisionModel: 'decider', durationMs: 1, text: 'fix the crash', input: 'fix the crash', inputKind: 'text', routes: [], questions: [] };
		const long = 'Something is broken and needs investigating or fixing, such as a reported issue, a crash, a failing test or failing checks on a pull request.';
		const content = `version: 1\ndescription: Test.\nswitching: auto\nroutes:\n  - name: feature\n    model: opus\n    effort: high\n    when: Building.\n  - name: bug-fix\n    model: opus\n    when: '${long} Examples: "why is this test failing?"'\n  - name: quick\n    model: haiku\n    when: Lookups.\n  - name: write\n    model: haiku\n    when: Prose.\n`;
		const file: IModelRouterFile = { ...routerFile(), router: parseModelRouter(content, 'daily.model-router.yaml').router };
		const picker = new FakePicker({ model: 'bug-fix', confidence: 0.97, probabilities: { 'bug-fix': 0.97, quick: 0.03, feature: 0.004, write: 0 }, call });
		const answer = async (previousTurns: Turn[], asked: IModelRouterPicker = picker) => {
			const { decisions } = await engine.resolve({ chat: 'chat-1', modelId: 'model-router:daily', file, text: 'fix the crash', models, previousTurns, picker: asked });
			// The decision itself is the last part, which a client's buttons go by.
			return (decisions?.[0].turn.responseParts.slice(0, -1) ?? []).flatMap(part => part.kind === ResponsePartKind.Markdown ? part.content.split('\n') : part.kind === ResponsePartKind.SystemNotification && typeof part.content !== 'string' ? ['(folded)', ...part.content.markdown.split('\n')] : []);
		};
		const onFeature = [routedTurn({ router: 'daily', chosenModel: 'opus', routeName: 'feature' })];
		const marker = async (previousTurns: Turn[], asked: IModelRouterPicker) => {
			const { decisions } = await engine.resolve({ chat: 'chat-1', modelId: 'model-router:daily', file, text: 'fix the crash', models, previousTurns, picker: asked });
			const part = decisions?.[0].turn.responseParts.at(-1);
			return part?.kind === ResponsePartKind.SystemNotification ? readAgentSystemNotificationMeta(part).modelRouterDecision : undefined;
		};
		// The card without the request, which the test above reads.
		const cardOf = async (previousTurns: Turn[], asked: IModelRouterPicker) => {
			const { request: _request, ...card } = (await marker(previousTurns, asked))?.card ?? {};
			return card;
		};
		// An earlier turn's work the decision is not sure of is not a continuation, and the chat moves.
		const unsure = new FakePicker({ model: 'bug-fix', confidence: 0.97, probabilities: { 'bug-fix': 0.97 }, carriesOn: { route: 'feature', probability: 0.4 }, call });
		// A chat stays on a named route by its name, and the route can by now run on another model.
		const continues = new FakePicker({ model: 'bug-fix', confidence: 0.97, probabilities: { 'bug-fix': 0.97 }, carriesOn: { route: 'bug-fix', probability: 0.9 }, call });
		assert.deepStrictEqual({
			first: await answer([]),
			moved: (await answer([routedTurn({ router: 'daily', chosenModel: 'opus', routeName: 'feature' })])).slice(0, 1),
			stayed: (await answer([routedTurn({ router: 'daily', chosenModel: 'opus', routeName: 'bug-fix' })], continues)).slice(0, 1),
			stayedOnAnotherModel: (await answer([routedTurn({ router: 'daily', chosenModel: 'haiku', routeName: 'bug-fix' })], continues)).slice(0, 1),
			// A message that came close to carrying on with earlier work says so, as the chat moved all the same.
			unsure: (await answer(onFeature, unsure)).slice(0, 3),
			// How well the routes matched on their own, which a client's request to tune the router says.
			matches: (await marker([], picker))?.matches,
			// The decision as a client draws it itself: what the text says, with every route's match as a number.
			card: await cardOf(onFeature, picker),
			cardNotDecided: await cardOf([routedTurn({ router: 'daily', chosenModel: 'opus', routeName: 'bug-fix', effort: 'high' })], continues),
		}, {
			first: [
				'**Sent to OPUS**',
				'',
				'Your message matched the **bug-fix** route: "Something is broken and needs investigating or fixing, such as a reported issue, a crash, a failing test or failing…"',
				'',
				'How well each route matched:',
				'',
				'| Route | Model | Match |  |',
				'| --- | --- | --- | --- |',
				'| **bug-fix** | OPUS | `██████████`\u00a097% | Used |',
				'| quick | HAIKU | `░░░░░░░░░░`\u00a03% |  |',
				'(folded)',
				'2 other routes didn\'t match',
				'',
				'| Route | Model | Match |  |',
				'| --- | --- | --- | --- |',
				'| feature | OPUS | `░░░░░░░░░░`\u00a00% |  |',
				'| write | HAIKU | `░░░░░░░░░░`\u00a00% |  |',
			],
			moved: ['**Moved to the bug-fix route, still on OPUS**'],
			stayed: ['**Stayed on OPUS**'],
			stayedOnAnotherModel: ['**Stayed on the bug-fix route, now on OPUS**'],
			unsure: [
				'**Moved to the bug-fix route, still on OPUS**',
				'',
				'This message starts new work, and it matches the **bug-fix** route: "Something is broken and needs investigating or fixing, such as a reported issue, a crash, a failing test or failing…" It may continue the **feature** work, but the router was not sure enough of that (40%) to go by it.',
			],
			matches: [{ route: 'bug-fix', percent: 97 }, { route: 'quick', percent: 3 }],
			card: {
				title: 'Moved to the bug-fix route, still on OPUS',
				reason: 'This message starts new work, and it matches the **bug-fix** route: "Something is broken and needs investigating or fixing, such as a reported issue, a crash, a failing test or failing…"',
				routes: [{ route: 'bug-fix', model: 'OPUS', percent: 97 }, { route: 'quick', model: 'HAIKU', percent: 3 }, { route: 'feature', model: 'OPUS', percent: 0 }, { route: 'write', model: 'HAIKU', percent: 0 }],
				matchDecided: true,
				previousRoute: 'feature',
			},
			cardNotDecided: {
				title: 'Stayed on OPUS',
				effort: 'high',
				reason: 'This message continues the **bug-fix** work, so the chat stayed on that route.',
				routes: [{ route: 'bug-fix', model: 'OPUS', percent: 97 }],
				matchDecided: false,
			},
		});
	});

	test('a decision is marked with what the router did and why, for each way a turn is routed', async () => {
		const call: IModelRouterPickCall = { decisionModel: 'decider', durationMs: 1, text: 'hi', input: 'hi', inputKind: 'text', routes: [], questions: [] };
		const noAnswer: IModelRouterPicker = { pick: async () => { throw new ModelRouterPickerError(ModelRouterPickerFailure.Unavailable, 'timeout', call); } };
		const scores = (haiku: number, opus: number, more?: Partial<IModelRouterPick>) => new FakePicker({ model: haiku > opus ? 'haiku' : 'opus', confidence: Math.max(haiku, opus), probabilities: { haiku, opus }, call, ...more });
		const file = routerFile('switching: auto\n');
		const onOpus = [routedTurn({ router: 'daily', chosenModel: 'opus' })];
		const marked = async (picker: IModelRouterPicker, previousTurns?: Turn[]) => {
			const { decisions } = await resolve({ file, picker, previousTurns });
			const marker = decisions?.[0].turn.responseParts.map(part => part.kind === ResponsePartKind.SystemNotification ? readAgentSystemNotificationMeta(part).modelRouterDecision : undefined).find(found => found);
			const reply = decisions?.[0].turn.responseParts[0];
			return `${marker?.router} ${marker?.route}: ${marker?.action}, ${marker?.reason}. ${reply?.kind === ResponsePartKind.Markdown ? reply.content.split('\n')[2] : ''}`;
		};
		assert.deepStrictEqual([
			await marked(scores(0.1, 0.9)),
			await marked(scores(0.3, 0.2)),
			await marked(scores(0.5, 0.5, { model: '' })),
			await marked(noAnswer),
			await marked(scores(0.9, 0.1, { carriesOn: { route: 'opus', probability: 0.9 } }), onOpus),
			await marked(scores(0.1, 0.9, { carriesOn: { route: 'haiku', probability: 0.9 } }), onOpus),
			await marked(scores(0.9, 0.1), onOpus),
			await marked(scores(0.1, 0.9), onOpus),
			await marked(scores(0.5, 0.5, { model: '' }), onOpus),
			await marked(scores(0.3, 0.2), onOpus),
			await marked(scores(0.28, 0.3), onOpus),
			await marked(scores(0.1, 0.1, { model: 'sonnet', confidence: 0.8, probabilities: { sonnet: 0.8, haiku: 0.1, opus: 0.1 } }), onOpus),
			await marked(noAnswer, onOpus),
		], [
			'model-router:daily opus: picked, freshPick. Your message matched the **opus** route: "Planning."',
			'model-router:daily haiku: usedFirst, noClearFit. No route clearly matched this message, so the router used your fallback route, **haiku**.',
			'model-router:daily haiku: usedFirst, noRouteWon. No single route stood out for this message, so the router used your fallback route, **haiku**.',
			'model-router:daily haiku: usedFirst, noAnswer. The router got no answer from decider after 1ms, so it used your fallback route, **haiku**.',
			'model-router:daily opus: stayed, carriedOn. This message continues the **opus** work, so the chat stayed on that route. On its own it fits **haiku** best, but a message that continues earlier work doesn\'t move.',
			'model-router:daily haiku: moved, wentBack. This message continues earlier **haiku** work, so the chat went back to it.',
			'model-router:daily haiku: moved, newWork. This message starts new work, and it matches the **haiku** route: "Small edits."',
			'model-router:daily opus: stayed, sameRouteWon. This message starts new work, and it matches the route the chat is already on, **opus**.',
			'model-router:daily opus: stayed, noRouteWon. No single route stood out for this message, so the chat stayed on **opus**.',
			'model-router:daily opus: stayed, noClearFit. No route clearly matched this message, so the chat stayed on **opus**. **haiku** came closest.',
			'model-router:daily opus: stayed, noClearFit. No route clearly matched this message, so the chat stayed on **opus**.',
			'model-router:daily opus: stayed, routeUnavailable. The route this message matched can\'t be used, so the chat stayed on **opus**.',
			'model-router:daily opus: stayed, noAnswer. The router got no answer from decider after 1ms, so the chat stayed on **opus**.',
		]);
	});

	test('the switch policy keeps a chat on the route of the turn its message carries on with, and moves it for new work', () => {
		const pick: IModelRouterPick = { model: 'haiku', confidence: 0.9, probabilities: { haiku: 0.9, opus: 0.1 } };
		const carriesOn = (route: string | undefined, probability: number): IModelRouterPick => ({ ...pick, carriesOn: { route, probability } });
		assert.deepStrictEqual([
			decideModelRouterSwitch({ currentModel: 'opus', pick: carriesOn('opus', 0.5) }),
			decideModelRouterSwitch({ currentModel: 'opus', pick: carriesOn('sonnet', 0.5) }),
			decideModelRouterSwitch({ currentModel: 'opus', pick: carriesOn('opus', 0.49) }),
			decideModelRouterSwitch({ currentModel: 'opus', pick: carriesOn(undefined, 0.9) }),
			decideModelRouterSwitch({ currentModel: 'opus', pick }),
			decideModelRouterSwitch({ currentModel: 'haiku', pick }),
			decideModelRouterSwitch({ currentModel: 'opus', pick: { ...pick, probabilities: { haiku: 0.39, opus: 0.1 } } }),
		], ['carriesOn', 'returns', 'switch', 'switch', 'switch', 'samePick', 'lowScore']);
	});

	test('a chat on a low-cost model moves up for a message that carries on with its work and clearly fits a route on a costlier model', async () => {
		const call: IModelRouterPickCall = { decisionModel: 'decider', durationMs: 1, text: 'hi', input: 'hi', inputKind: 'text', routes: [], questions: [] };
		const priced = (haiku: string | undefined, opus: string | undefined) => [{ ...model('haiku'), ...(haiku ? { _meta: { priceCategory: haiku } } : {}) }, { ...model('opus'), ...(opus ? { _meta: { priceCategory: opus } } : {}) }];
		const route = async (available: readonly IAgentModelInfo[], fit: number, current = 'haiku', conversationTokens?: number) => {
			const other = current === 'haiku' ? 'opus' : 'haiku';
			const picker = new FakePicker({ model: other, confidence: fit, probabilities: { [other]: fit, [current]: 1 - fit }, carriesOn: { route: current, probability: 0.9 }, call });
			const resolution = await resolve({ file: routerFile('switching: auto\neffort: off\n'), models: available, previousTurns: [routedTurn({ router: 'daily', chosenModel: current }, conversationTokens)], picker, text: 'this needs a deeper look and a fix' });
			const reply = resolution.decisions?.[0].turn.responseParts[0];
			const marker = resolution.decisions?.[0].turn.responseParts.at(-1);
			// Whether the routes' scores decided the turn, which a client's card says.
			const decided = marker?.kind === ResponsePartKind.SystemNotification ? readAgentSystemNotificationMeta(marker).modelRouterDecision?.card?.matchDecided : undefined;
			return { selection: resolution.selection?.id, kept: resolution.routed?.kept, decided, why: reply?.kind === ResponsePartKind.Markdown ? reply.content.split('\n')[2] : undefined };
		};
		const [lowHaiku, highOpus] = priced('low', 'high');
		const stays = 'This message continues the **haiku** work, so the chat stayed on that route. On its own it fits **opus** best, but a message that continues earlier work doesn\'t move.';
		assert.deepStrictEqual({
			clearFit: await route(priced('low', 'high'), 0.8),
			weakerFit: await route(priced('low', 'high'), 0.79),
			// Only a low-cost model is one a chat has outgrown, and only a costlier model is a move up.
			fromMediumCost: await route(priced('medium', 'high'), 0.9),
			toSameCost: await route(priced('low', 'low'), 0.9),
			down: await route(priced('low', 'high'), 0.9, 'opus'),
			// A host that reports no price category moves nothing.
			costNotKnown: await route(priced(undefined, undefined), 0.9),
			targetCostNotKnown: await route(priced('low', undefined), 0.9),
			// The chat stays for its length, and it is the costlier model that it is too long for.
			tooLong: await route([lowHaiku, { ...highOpus, maxPromptTokens: 100_000 }], 0.9, 'haiku', 150_000),
		}, {
			clearFit: { selection: 'opus', kept: undefined, decided: true, why: 'This message continues the **haiku** work, but it clearly matches the **opus** route, which runs on a costlier model, so the chat moved up to it.' },
			weakerFit: { selection: 'haiku', kept: true, decided: false, why: stays },
			fromMediumCost: { selection: 'haiku', kept: true, decided: false, why: stays },
			toSameCost: { selection: 'haiku', kept: true, decided: false, why: stays },
			down: { selection: 'opus', kept: true, decided: false, why: 'This message continues the **opus** work, so the chat stayed on that route. On its own it fits **haiku** best, but a message that continues earlier work doesn\'t move.' },
			costNotKnown: { selection: 'haiku', kept: true, decided: false, why: stays },
			targetCostNotKnown: { selection: 'haiku', kept: true, decided: false, why: stays },
			tooLong: { selection: 'haiku', kept: true, decided: true, why: 'This message fits the **opus** route, but this chat is too long for OPUS, so it stayed on **haiku** rather than compact the conversation.' },
		});
	});

	test('a chat that left its work for a question on the side goes back to that work\'s route', async () => {
		// The message reads as quick work on its own, but it carries on with the turn that ran on opus.
		const picker = new FakePicker({ model: 'haiku', confidence: 0.9, probabilities: { haiku: 0.9, opus: 0.1 }, carriesOn: { route: 'opus', probability: 0.9 } });
		const previousTurns = [routedTurn({ router: 'daily', chosenModel: 'opus' }), routedTurn({ router: 'daily', chosenModel: 'haiku', switchedFrom: 'opus' })];
		const resolution = await resolve({ file: routerFile('switching: auto\n'), previousTurns, picker, text: 'add a fourth bullet to that plan' });
		assert.deepStrictEqual({ selection: resolution.selection?.id, switchedFrom: resolution.routed?.switchedFrom, routes: picker.requests[0].followUp?.recentTurns.map(turn => turn.route) }, {
			selection: 'opus', switchedFrom: 'haiku', routes: ['opus', 'haiku'],
		});
	});

	test('a chat that moved on its last turn moves again when its message clearly fits another route', async () => {
		const picker = new FakePicker({ model: 'haiku', confidence: 0.9, probabilities: { haiku: 0.9, opus: 0.1 } });
		const resolution = await resolve({ file: routerFile('switching: auto\n'), previousTurns: [routedTurn({ router: 'daily', chosenModel: 'opus', switchedFrom: 'haiku' })], picker, text: 'rename this variable' });
		assert.deepStrictEqual({ selection: resolution.selection?.id, switchedFrom: resolution.routed?.switchedFrom }, { selection: 'haiku', switchedFrom: 'opus' });
	});

	test('a follow-up moves to a model only on a context window its conversation fits, and otherwise stays', async () => {
		const call: IModelRouterPickCall = { decisionModel: 'decider', durationMs: 1, text: 'hi', input: 'hi', inputKind: 'text', routes: [], questions: [] };
		const picker = new FakePicker({ model: 'haiku', confidence: 0.9, probabilities: { haiku: 0.9, opus: 0.1 }, call });
		const tiered: IAgentModelInfo = { ...model('haiku'), configSchema: { type: 'object', properties: { [ContextSizeConfigKey]: createContextSizeConfigSchemaPropertyFromLimits(100_000, 936_000)! } } };
		const untiered: IAgentModelInfo = { ...model('haiku'), maxPromptTokens: 100_000 };
		// A message that carries on with earlier work on another route goes back to it by the same rule.
		const goesBack = new FakePicker({ model: 'opus', confidence: 0.9, probabilities: { opus: 0.9, haiku: 0.1 }, carriesOn: { route: 'haiku', probability: 0.9 }, call });
		const route = async (haiku: IAgentModelInfo, conversationTokens: number, asked: IModelRouterPicker = picker) => {
			const resolution = await resolve({ file: routerFile('switching: auto\neffort: off\n'), models: [haiku, model('opus')], previousTurns: [routedTurn({ router: 'daily', chosenModel: 'opus' }, conversationTokens)], picker: asked, text: 'rename this variable' });
			const reply = resolution.decisions?.[0].turn.responseParts[0];
			const marker = resolution.decisions?.[0].turn.responseParts.at(-1);
			// Whether the routes' scores decided the turn, which a client's card says.
			const decided = marker?.kind === ResponsePartKind.SystemNotification ? readAgentSystemNotificationMeta(marker).modelRouterDecision?.card?.matchDecided : undefined;
			return { selection: resolution.selection, kept: resolution.routed?.kept, decided, why: reply?.kind === ResponsePartKind.Markdown ? reply.content.split('\n')[2] : undefined };
		};
		assert.deepStrictEqual([
			await route(tiered, 50_000),
			await route(tiered, 150_000),
			await route(untiered, 150_000),
			await route(untiered, 150_000, goesBack),
		], [
			{ selection: { id: 'haiku' }, kept: undefined, decided: true, why: 'This message starts new work, and it matches the **haiku** route: "Small edits."' },
			{ selection: { id: 'haiku', config: { [ContextSizeConfigKey]: 936_000 } }, kept: undefined, decided: true, why: 'This message starts new work, and it matches the **haiku** route: "Small edits."' },
			{ selection: { id: 'opus' }, kept: true, decided: true, why: 'This message fits the **haiku** route, but this chat is too long for HAIKU, so it stayed on **opus** rather than compact the conversation.' },
			// The earlier work named the route to go back to, not the routes' scores, which say opus.
			{ selection: { id: 'opus' }, kept: true, decided: false, why: 'This message continues the **haiku** work, but this chat is too long for HAIKU, so it stayed on **opus** rather than compact the conversation.' },
		]);
	});

	test('a follow-up moves between routes on one model however long the chat is, as that moves no conversation', async () => {
		const content = 'version: 1\ndescription: Test.\neffort: off\nswitching: auto\nroutes:\n  - name: feature\n    model: opus\n    when: Building.\n  - name: bug-fix\n    model: opus\n    when: Fixing.\n';
		const file: IModelRouterFile = { ...routerFile(), router: parseModelRouter(content, 'daily.model-router.yaml').router };
		const picker = new FakePicker({ model: 'bug-fix', confidence: 0.9, probabilities: { 'bug-fix': 0.9, feature: 0.1 } });
		const moved = await engine.resolve({ chat: 'chat-1', modelId: 'model-router:daily', file, text: 'fix the crash', models: [{ ...model('opus'), maxPromptTokens: 100_000 }, model('haiku')], previousTurns: [routedTurn({ router: 'daily', chosenModel: 'opus', routeName: 'feature' }, 150_000)], picker });
		assert.deepStrictEqual(moved.routed, { router: 'daily', chosenModel: 'opus', routeName: 'bug-fix', switchedFrom: 'opus', preference: 'Fixing.' });
	});

	test('switching to this router, from another router or a hand-picked model, routes afresh', async () => {
		const picker = new FakePicker({ model: 'opus', confidence: 0.9, probabilities: { opus: 0.9, haiku: 0.1 } });
		const handPicked = { ...routedTurn({ router: 'x', chosenModel: 'x' }), usage: { inputTokens: 10, outputTokens: 1 }, message: { text: 'earlier', origin: { kind: MessageKind.User }, model: { id: 'haiku' } } } as Turn;
		const fromOtherRouter = await resolve({ file: routerFile(), picker, previousTurns: [routedTurn({ router: 'other', chosenModel: 'haiku' })] });
		const fromHandPicked = await resolve({ file: routerFile(), picker, previousTurns: [handPicked] });
		assert.deepStrictEqual({
			selections: [fromOtherRouter.selection?.id, fromHandPicked.selection?.id],
			switchedFrom: [fromOtherRouter.routed?.switchedFrom, fromHandPicked.routed?.switchedFrom],
			followUps: picker.requests.map(r => !!r.followUp),
		}, { selections: ['opus', 'opus'], switchedFrom: ['haiku', 'haiku'], followUps: [false, false] });
	});

	test('a router a client registered is not the router in the host\'s folders that has its name', async () => {
		const picker = new FakePicker({ model: 'opus', confidence: 0.9, probabilities: { opus: 0.9, haiku: 0.1 } });
		const registered: IModelRouterFile = { ...routerFile('switching: first-turn\n'), uri: undefined, scope: 'client', modelSourceId: 'routers/daily' };
		const modelId = modelRouterFileModelId(registered);
		const key = modelId.slice('model-router:'.length);
		// The chat's last turn was routed by the host's own `daily`, so this router routes afresh. Its own pick it keeps.
		const afterHostRouter = await resolve({ file: registered, modelId, picker, previousTurns: [routedTurn({ router: 'daily', chosenModel: 'haiku' })] });
		const afterOwnPick = await resolve({ file: registered, modelId, picker, previousTurns: [routedTurn({ router: key, chosenModel: 'haiku' })] });
		assert.deepStrictEqual({
			keyIsNoName: key !== 'daily' && !/^[a-z0-9-]+$/.test(key),
			selections: [afterHostRouter.selection?.id, afterOwnPick.selection?.id],
			recordedAs: [afterHostRouter.routed?.router === key, afterHostRouter.routed?.routerLabel],
			picks: picker.requests.length,
		}, { keyIsNoName: true, selections: ['opus', 'haiku'], recordedAs: [true, 'daily'], picks: 1 });
	});

	test('a router with none of its models on the host keeps the chat\'s model, and fails the turn when a client registered it', async () => {
		const registered: IModelRouterFile = { ...routerFile(), uri: undefined, scope: 'client', modelSourceId: 'routers/daily' };
		const hostRouter = await resolve({ file: routerFile(), models: [] });
		const registeredRouter = await resolve({ file: registered, modelId: modelRouterFileModelId(registered), models: [] }).then(() => 'routed', (error: Error) => getErrorCode(error));
		assert.deepStrictEqual({ hostRouter, registeredRouter }, {
			hostRouter: { selection: undefined, notices: ['None of the models in the model router daily are available, so this chat kept its current model.'] },
			registeredRouter: 'modelSourceUnavailable',
		});
	});

	test('a pick stays its router\'s only while no other router was selected after it', async () => {
		const picker = new FakePicker({ model: 'opus', confidence: 0.9, probabilities: { opus: 0.9, haiku: 0.1 } });
		const unrouted = (router: string) => ({ ...routedTurn({ router, chosenModel: 'x' }), usage: undefined, message: { text: 'earlier', origin: { kind: MessageKind.User }, model: { id: `model-router:${router}` } } } as Turn);
		const file = routerFile('switching: first-turn\n');
		const afterOtherFailed = await resolve({ file, picker, previousTurns: [routedTurn({ router: 'daily', chosenModel: 'haiku' }), unrouted('other')] });
		const repairedAfterOtherPicked = await resolve({ file, picker, previousTurns: [routedTurn({ router: 'other', chosenModel: 'haiku' }), unrouted('daily')] });
		const afterOwnFailed = await resolve({ file, picker, previousTurns: [routedTurn({ router: 'daily', chosenModel: 'haiku' }), unrouted('daily')] });
		assert.deepStrictEqual({
			selections: [afterOtherFailed.selection?.id, repairedAfterOtherPicked.selection?.id, afterOwnFailed.selection?.id],
			picks: picker.requests.length,
		}, { selections: ['opus', 'opus', 'haiku'], picks: 2 });
	});

	test('applies a route\'s context size, keeps a long window once the chat has one, and names the router by its display name', async () => {
		const contextSize = createContextSizeConfigSchemaPropertyFromLimits(200_000, 1_000_000)!;
		const withWindows = models.map((candidate): IAgentModelInfo => ({ ...candidate, configSchema: { type: 'object', properties: { ...candidate.configSchema?.properties, [ContextSizeConfigKey]: contextSize } } }));
		const content = 'version: 1\ndisplay-name: Daily Driver\ndescription: Test.\neffort: off\nroutes:\n  - model: haiku\n    when: Small edits.\n    context-size: default\n  - model: opus\n    when: Planning.\n    context-size: long\n';
		const file: IModelRouterFile = { ...routerFile(), router: parseModelRouter(content, 'daily.model-router.yaml').router };
		const route = (previousTurns: Turn[], picker?: IModelRouterPicker) => engine.resolve({ chat: 'chat-1', modelId: 'model-router:daily', file, text: 'plan the migration', models: withWindows, previousTurns, picker });
		const picked = await route([], new FakePicker({ model: 'opus', confidence: 0.9, probabilities: { opus: 0.9, haiku: 0.1 } }));
		const unavailable = await route([]);
		const kept = await route([routedTurn({ router: 'daily', chosenModel: 'haiku', contextSize: 'long', longContext: true })]);
		// The long window is the chat's, so it holds across another router's pick, a turn on a model with one size, and until the user picks a model by hand.
		// It also holds when no route asked for it and the earlier model ran on its larger window by default.
		const handPicked = { ...routedTurn({ router: 'x', chosenModel: 'x' }), usage: { inputTokens: 10, outputTokens: 1 }, message: { text: 'earlier', origin: { kind: MessageKind.User }, model: { id: 'haiku' } } } as Turn;
		const stickyLong = await Promise.all([
			route([routedTurn({ router: 'other', chosenModel: 'haiku', contextSize: 'long', longContext: true })]),
			route([routedTurn({ router: 'daily', chosenModel: 'opus', contextSize: 'long', longContext: true }), routedTurn({ router: 'daily', chosenModel: 'haiku' })]),
			route([routedTurn({ router: 'other', chosenModel: 'opus', longContext: true })]),
			route([routedTurn({ router: 'daily', chosenModel: 'haiku', contextSize: 'long', longContext: true }), handPicked]),
		]);
		assert.deepStrictEqual(stickyLong.map(result => result.selection), [
			{ id: 'haiku', config: { [ContextSizeConfigKey]: 1_000_000 } },
			{ id: 'haiku', config: { [ContextSizeConfigKey]: 1_000_000 } },
			{ id: 'haiku', config: { [ContextSizeConfigKey]: 1_000_000 } },
			{ id: 'haiku', config: { [ContextSizeConfigKey]: 200_000 } },
		]);
		// A model that defaults to its larger window is on a long window without the router sending a size.
		const longByDefault = withWindows.map((candidate): IAgentModelInfo => ({ ...candidate, configSchema: { type: 'object', properties: { ...candidate.configSchema?.properties, [ContextSizeConfigKey]: createContextSizeConfigSchemaPropertyFromLimits(200_000, 1_000_000, 1_000_000)! } } }));
		const implicit = (previousTurns: Turn[]) => engine.resolve({ chat: 'chat-1', modelId: 'model-router:daily', file: routerFile('effort: off\n'), text: 'plan the migration', models: longByDefault, previousTurns, picker: undefined });
		const implicitLong = [await implicit([]), await implicit([routedTurn({ router: 'daily', chosenModel: 'haiku', longContext: true })])];
		assert.deepStrictEqual(implicitLong.map(result => [result.selection, result.routed?.longContext, result.routed?.contextSize]), [
			[{ id: 'haiku' }, true, undefined],
			[{ id: 'haiku' }, true, undefined],
		]);
		assert.deepStrictEqual({ picked, unavailable: { selection: unavailable.selection, notices: unavailable.notices }, kept: { selection: kept.selection, contextSize: kept.routed?.contextSize, contextTokens: kept.routed?.contextTokens } }, {
			picked: {
				selection: { id: 'opus', config: { [ContextSizeConfigKey]: 1_000_000 } },
				routed: { router: 'daily', routerLabel: 'Daily Driver', chosenModel: 'opus', preference: 'Planning.', contextSize: 'long', contextTokens: 1_000_000, longContext: true, firstTurnOnly: true },
				notices: [],
			},
			unavailable: { selection: { id: 'haiku', config: { [ContextSizeConfigKey]: 200_000 } }, notices: ['The model router Daily Driver used HAIKU, its fallback, because routing was unavailable.'] },
			kept: { selection: { id: 'haiku', config: { [ContextSizeConfigKey]: 1_000_000 } }, contextSize: 'long', contextTokens: 1_000_000 },
		});
	});

	test('a turn the router could not route does not end the chat\'s long window after a restart', async () => {
		const contextSize = createContextSizeConfigSchemaPropertyFromLimits(200_000, 1_000_000)!;
		const withWindows = models.map((candidate): IAgentModelInfo => ({ ...candidate, configSchema: { type: 'object', properties: { ...candidate.configSchema?.properties, [ContextSizeConfigKey]: contextSize } } }));
		const content = 'version: 1\ndescription: Test.\neffort: off\nroutes:\n  - model: haiku\n    when: Small edits.\n    context-size: default\n  - model: opus\n    when: Planning.\n    context-size: long\n';
		const file: IModelRouterFile = { ...routerFile(), router: parseModelRouter(content, 'daily.model-router.yaml').router };
		const route = (previousTurns: readonly Turn[]) => engine.resolve({ chat: 'chat-1', modelId: 'model-router:daily', file, text: 'plan the migration', models: withWindows, previousTurns, picker: undefined });
		const long = routedTurn({ router: 'daily', chosenModel: 'haiku', contextSize: 'long', longContext: true });
		// A turn sent while the router file was invalid, as the provider restores it after a host
		// restart: its selection is the model it ran on, and it has no usage until the saved one is applied.
		const restored: Turn = { id: 'unrouted', message: { text: 'earlier', origin: { kind: MessageKind.User }, model: { id: 'haiku' } }, responseParts: [], usage: undefined, state: TurnState.Complete };
		const saved = (usage: object) => new Map([[restored.id, JSON.stringify(usage)]]);
		const unrouted = await route(applyPersistedTurnUsage([long, restored], saved({ inputTokens: 10, outputTokens: 1, _meta: { modelRouterUnrouted: 'daily' } })));
		const handPicked = await route(applyPersistedTurnUsage([long, restored], saved({ inputTokens: 10, outputTokens: 1 })));
		assert.deepStrictEqual({
			unrouted: { selection: unrouted.selection, kept: unrouted.routed?.kept },
			handPicked: { selection: handPicked.selection, kept: handPicked.routed?.kept },
		}, {
			// The router's own pick still stands, on the window the chat already has.
			unrouted: { selection: { id: 'haiku', config: { [ContextSizeConfigKey]: 1_000_000 } }, kept: true },
			// A model the user picked by hand is theirs, window included.
			handPicked: { selection: { id: 'haiku', config: { [ContextSizeConfigKey]: 200_000 } }, kept: undefined },
		});
	});

	test('tells the decision about the turn and about each model, when there is something to tell', async () => {
		const priced = models.map((candidate, index): IAgentModelInfo => ({ ...candidate, _meta: { priceCategory: index === 0 ? 'low' : 'high' } }));
		const picker = new FakePicker({ model: 'opus', confidence: 0.9, probabilities: { opus: 0.9, haiku: 0.1 } });
		const route = (available: readonly IAgentModelInfo[], situation?: IModelRouterSituation, file = routerFile()) => engine.resolve({ chat: 'chat-1', modelId: 'model-router:daily', file, text: 'fix this', models: available, previousTurns: [], picker, situation });
		await route(priced, { attachments: [{ kind: 'image', count: 1 }], mode: 'plan' });
		await route(models, {});
		// Autopilot says nothing about the work, so only a router that names it is told.
		await route(models, { mode: 'autopilot', workspace: 'shop' });
		await route(models, { mode: 'autopilot', workspace: 'shop' }, routerFile('guidance: Use opus for anything sent in Autopilot mode.\n'));
		assert.deepStrictEqual(picker.requests.map(request => ({ situation: request.situation, facts: request.candidates.map(candidate => candidate.facts) })), [
			{ situation: ['Attached: 1 image', 'Plan mode: the agent plans first and carries the plan out when the user is ready'], facts: ['low cost', 'high cost'] },
			{ situation: undefined, facts: [undefined, undefined] },
			{ situation: ['Workspace: shop'], facts: [undefined, undefined] },
			{ situation: ['Autopilot mode: the agent works on its own until the task is done', 'Workspace: shop'], facts: [undefined, undefined] },
		]);
	});

	test('routes a message that is only an attachment or a "continue" with one, and not one with nothing in it', async () => {
		const picker = new FakePicker({ model: 'opus', confidence: 0.9, probabilities: { opus: 0.9, haiku: 0.1 } });
		const route = (previousTurns: Turn[], situation: IModelRouterSituation, text = ' ') => engine.resolve({ chat: 'chat-1', modelId: 'model-router:daily', file: routerFile('switching: auto\n'), text, models, previousTurns, picker, situation });
		const image: IModelRouterSituation = { attachments: [{ kind: 'image', count: 1 }] };
		const onHaiku = () => [routedTurn({ router: 'daily', chosenModel: 'haiku' })];
		const first = await route([], image);
		const followUp = await route(onHaiku(), image);
		const continueWithImage = await route(onHaiku(), image, 'continue');
		const nothing = await route([], { mode: 'plan' });
		const nothingLater = await route(onHaiku(), {});
		const continueAlone = await route(onHaiku(), { mode: 'plan' }, 'continue');
		assert.deepStrictEqual({
			asked: picker.requests.length,
			first: first.routed?.chosenModel,
			followUp: followUp.routed?.chosenModel,
			continueWithImage: continueWithImage.routed?.chosenModel,
			nothing: nothing.routed,
			nothingLater: nothingLater.routed?.kept,
			continueAlone: continueAlone.routed?.kept,
		}, {
			asked: 3,
			first: 'opus',
			followUp: 'opus',
			continueWithImage: 'opus',
			nothing: { router: 'daily', chosenModel: 'haiku', defaulted: true },
			nothingLater: true,
			continueAlone: true,
		});
	});

	test('keeps the model without asking for a follow-up that only tells the agent to carry on', async () => {
		const picker = new FakePicker({ model: 'opus', confidence: 0.9, probabilities: { opus: 0.9, haiku: 0.1 } });
		const asks = async (text: string) => {
			const before = picker.requests.length;
			await engine.resolve({ chat: 'chat-1', modelId: 'model-router:daily', file: routerFile('switching: auto\n'), text, models, previousTurns: [routedTurn({ router: 'daily', chosenModel: 'haiku' })], picker });
			return picker.requests.length > before;
		};
		const messages = ['ok', 'Try now.', 'try again', 'confirm', 'keep going', 'ok, keep going', 'cool do it', 'yes please', 'OK try again please!', 'try now with the new token', 'confirm the fix works', 'ok so what is next?', 'please'];
		const asked: string[] = [];
		for (const message of messages) {
			if (await asks(message)) {
				asked.push(message);
			}
		}
		assert.deepStrictEqual(asked, ['try now with the new token', 'confirm the fix works', 'ok so what is next?', 'please']);
	});

	test('picks a named route by name, even when two run on the same model, and keeps it for the chat', async () => {
		const content = 'version: 1\ndescription: Test.\neffort: off\nroutes:\n  - name: feature\n    model: opus\n    when: Building.\n  - name: bug-fix\n    model: opus\n    when: Fixing.\n';
		const file: IModelRouterFile = { ...routerFile(), router: parseModelRouter(content, 'daily.model-router.yaml').router };
		const picker = new FakePicker({ model: 'bug-fix', confidence: 0.9, probabilities: { 'bug-fix': 0.9, feature: 0.1 } });
		const route = (previousTurns: Turn[]) => engine.resolve({ chat: 'chat-1', modelId: 'model-router:daily', file, text: 'fix the crash', models, previousTurns, picker });
		const picked = await route([]);
		const kept = await route([routedTurn({ router: 'daily', chosenModel: 'opus', routeName: 'bug-fix' })]);
		// A chat routed while named routes were written as playbooks saved the name as `playbook`.
		const keptFromPlaybook = await route([routedTurn({ router: 'daily', chosenModel: 'opus', playbook: 'bug-fix' } as IModelRoutedInfo)]);
		assert.deepStrictEqual({ candidates: picker.requests[0].candidates.map(candidate => candidate.id), picked: picked.routed, kept: kept.routed, keptFromPlaybook: keptFromPlaybook.routed, picks: picker.requests.length }, {
			candidates: ['feature', 'bug-fix'],
			picked: { router: 'daily', chosenModel: 'opus', routeName: 'bug-fix', preference: 'Fixing.', firstTurnOnly: true },
			kept: { router: 'daily', chosenModel: 'opus', routeName: 'bug-fix', kept: true, firstTurnOnly: true },
			keptFromPlaybook: { router: 'daily', chosenModel: 'opus', routeName: 'bug-fix', kept: true, firstTurnOnly: true },
			picks: 1,
		});
	});

	test('with switching auto, a chat moves between named routes that run on the same model', async () => {
		const content = 'version: 1\ndescription: Test.\neffort: off\nswitching: auto\nroutes:\n  - name: feature\n    model: opus\n    when: Building.\n  - name: bug-fix\n    model: opus\n    when: Fixing.\n';
		const file: IModelRouterFile = { ...routerFile(), router: parseModelRouter(content, 'daily.model-router.yaml').router };
		const picker = new FakePicker({ model: 'bug-fix', confidence: 0.9, probabilities: { 'bug-fix': 0.9, feature: 0.1 } });
		const moved = await engine.resolve({ chat: 'chat-1', modelId: 'model-router:daily', file, text: 'fix the crash', models, previousTurns: [routedTurn({ router: 'daily', chosenModel: 'opus', routeName: 'feature' })], picker });
		assert.deepStrictEqual({ routed: moved.routed, notices: moved.notices }, {
			routed: { router: 'daily', chosenModel: 'opus', routeName: 'bug-fix', switchedFrom: 'opus', preference: 'Fixing.' },
			// The routing itself says the chat moved, so there is no notice to repeat it.
			notices: [],
		});
	});

	test('a chat on a route that names a family stays on it when a newer model of the family ships', async () => {
		const next = async (routes: readonly string[], previous: IModelRoutedInfo) => {
			const content = `version: 1\ndescription: Test.\neffort: off\nroutes:\n${routes.map(route => `  - model: ${route}\n    when: Work.\n`).join('')}`;
			const file: IModelRouterFile = { ...routerFile(), router: parseModelRouter(content, 'daily.model-router.yaml').router };
			return (await engine.resolve({ chat: 'chat-1', modelId: 'model-router:daily', file, text: 'continue', models: [model('claude-opus-5.5'), model('claude-haiku-4.5'), model('claude-haiku-5.5')], previousTurns: [routedTurn(previous)], picker: undefined })).routed;
		};
		// The chat started on the `haiku` route when `claude-haiku-4.5` was the newest Haiku.
		const onFamilyRoute: IModelRoutedInfo = { router: 'daily', chosenModel: 'claude-haiku-4.5', routeReference: 'haiku' };
		assert.deepStrictEqual({
			onFamilyRoute: await next(['opus', 'haiku', 'claude-haiku-4.5'], onFamilyRoute),
			// A chat on the route that names that version stays on it.
			onExactRoute: await next(['opus', 'haiku', 'claude-haiku-4.5'], { router: 'daily', chosenModel: 'claude-haiku-4.5' }),
			// The newer model is already an earlier route's, so `haiku` is no route of its own and the chat is on that one.
			onMergedRoute: await next(['opus', 'claude-haiku-5.5', 'haiku'], onFamilyRoute),
		}, {
			onFamilyRoute: { router: 'daily', chosenModel: 'claude-haiku-5.5', routeReference: 'haiku', kept: true, firstTurnOnly: true },
			onExactRoute: { router: 'daily', chosenModel: 'claude-haiku-4.5', kept: true, firstTurnOnly: true },
			onMergedRoute: { router: 'daily', chosenModel: 'claude-haiku-5.5', kept: true, firstTurnOnly: true },
		});
	});

	test('a kept named route whose model has changed keeps an effort that model has', async () => {
		const content = 'version: 1\ndescription: Test.\nroutes:\n  - name: feature\n    model: [big, haiku]\n    when: Building.\n    guidance: Plan first.\n';
		const file: IModelRouterFile = { ...routerFile(), router: parseModelRouter(content, 'daily.model-router.yaml').router };
		// The chat's first turn ran on `big` at an effort only that model has.
		const previousTurns = [routedTurn({ router: 'daily', chosenModel: 'big', routeName: 'feature', effort: 'xhigh' })];
		const selectionWith = async (available: IAgentModelInfo[]) => (await engine.resolve({ chat: 'chat-1', modelId: 'model-router:daily', file, text: 'go on', models: available, previousTurns, picker: undefined })).selection;
		assert.deepStrictEqual({
			sameModel: await selectionWith([model('big', ['low', 'high', 'xhigh']), ...models]),
			otherModel: await selectionWith(models),
			modelWithoutEfforts: await selectionWith([model('haiku')]),
		}, {
			sameModel: { id: 'big', config: { [ReasoningEffortConfigKey]: 'xhigh' } },
			otherModel: { id: 'haiku', config: { [ReasoningEffortConfigKey]: 'high' } },
			modelWithoutEfforts: { id: 'haiku' },
		});
	});
});
