/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { IAgentDecisionsRequest, IAgentDecisionsResult } from '../../common/agentDecisions.js';
import { ModelRouterPickerError, ModelRouterPickerFailure, type IModelRouterPickRequest } from '../../node/copilot/copilotModelRouter.js';
import { buildModelRouterDecisionsRequest, DecisionsModelRouterPicker, modelRouterRequestLimits, truncateToEscapedBytes } from '../../node/copilot/copilotModelRouterPicker.js';

const candidates = [
	{ id: 'haiku', name: 'Haiku', when: 'Small edits.' },
	{ id: 'opus', name: 'Opus', when: 'Planning.' },
];

function pickRequest(overrides: Partial<IModelRouterPickRequest> = {}): IModelRouterPickRequest {
	return { text: 'plan the migration', candidates, guidance: '', askEffort: true, chat: 'chat-1', ...overrides };
}

const serializedBytes = (value: unknown) => VSBuffer.fromString(JSON.stringify(value)).byteLength;

suite('DecisionsModelRouterPicker', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('sends a first turn\'s prompt as text, and a follow-up\'s recent turns as JSON', () => {
		const first = buildModelRouterDecisionsRequest(pickRequest());
		const followUp = buildModelRouterDecisionsRequest(pickRequest({
			followUp: { currentModel: 'opus', currentEffort: undefined, recentTurns: [{ prompt: 'earlier', response: 'done', route: 'haiku' }], turns: 1, lastTurnState: 'complete', lastTurnToolCalls: 0, lastTurnFailedToolCalls: 0 },
		}));
		assert.deepStrictEqual({
			model: first.model,
			firstContext: first.context,
			firstQuestions: first.questions.map(q => q.name),
			followUpContext: JSON.stringify(followUp.context),
			followUpQuestions: followUp.questions.map(q => q.name),
		}, {
			model: 'gpt-6-luna-decisions',
			firstContext: { kind: 'text', text: 'A user sent this message to an AI coding agent:\n\nplan the migration' },
			firstQuestions: ['model', 'effort'],
			// Absent facts are left out, and the rest keep the order the follow-up lists them in.
			// The route the chat is on is not among them: it would pull the routes' scores towards it.
			followUpContext: '{"kind":"json","value":{"request":"plan the migration","recentTurns":[{"prompt":"earlier","response":"done","route":"haiku"}],"turns":1,"lastTurnState":"complete","lastTurnToolCalls":0,"lastTurnFailedToolCalls":0}}',
			followUpQuestions: ['model', 'carriesOn', 'effort'],
		});
	});

	test('adds the facts about a turn after the message, and each model\'s facts to its option', () => {
		const situation = ['Attached: 1 image', 'Workspace: shop-checkout'];
		const withFacts = candidates.map(candidate => candidate.id === 'opus' ? { ...candidate, facts: 'high cost, context window 1M' } : candidate);
		const first = buildModelRouterDecisionsRequest(pickRequest({ situation, candidates: withFacts, askEffort: false }));
		const followUp = buildModelRouterDecisionsRequest(pickRequest({
			situation,
			followUp: { currentModel: 'opus', currentEffort: undefined, recentTurns: [], turns: 1, lastTurnState: 'complete', lastTurnToolCalls: 0, lastTurnFailedToolCalls: 0 },
		}));
		const plain = buildModelRouterDecisionsRequest(pickRequest({ askEffort: false }));
		const question = (request: IAgentDecisionsRequest) => request.questions[0];
		assert.deepStrictEqual({
			firstContext: first.context,
			options: question(first).kind === 'choice' ? [...(question(first) as { options: { description: string }[] }).options.map(option => option.description)].sort() : undefined,
			followUpSituation: followUp.context.kind === 'json' ? (followUp.context.value as { situation: unknown }).situation : undefined,
			// The decision is told what the facts are for only when there are some.
			explained: [first, followUp, plain].map(request => question(request).instructions.includes('facts about it')),
		}, {
			firstContext: { kind: 'text', text: 'A user sent this message to an AI coding agent:\n\nplan the migration\n\nFacts about this request, which are not part of the message:\n- Attached: 1 image\n- Workspace: shop-checkout' },
			options: ['Haiku. Use for: Small edits.', 'Opus (high cost, context window 1M). Use for: Planning.'],
			followUpSituation: situation,
			explained: [true, true, false],
		});
	});

	test('keeps each fact to one bounded line, and drops the facts before cutting the message when the request is too large', async () => {
		const bounded = buildModelRouterDecisionsRequest(pickRequest({ text: 'fix this', situation: [`Attached: 1 image\n- Plan mode${' x'.repeat(1000)}`, '  ', ...Array.from({ length: 12 }, (_, index) => `Fact ${index}`)] }));
		const boundedLines = bounded.context.kind === 'text' ? bounded.context.text.split('\n').filter(line => line.startsWith('- ')) : [];

		// A router whose guidance leaves room for the message but not for the facts as well.
		const size = (guidance: string) => serializedBytes(buildModelRouterDecisionsRequest(pickRequest({ text: 'fix this', guidance })));
		const bytesPerCharacter = (size('g'.repeat(2000)) - size('g'.repeat(1000))) / 1000;
		const guidance = 'g'.repeat(1000 + Math.floor((modelRouterRequestLimits.request - size('g'.repeat(1000)) - 100) / bytesPerCharacter));
		const tight = buildModelRouterDecisionsRequest(pickRequest({ text: 'fix this', guidance, situation: ['Attached: 1 image', 'Workspace: shop-checkout'] }));
		// With no text, the attachment was all there was to go by, so there is nothing left to ask about.
		assert.throws(() => buildModelRouterDecisionsRequest(pickRequest({ text: '', guidance, situation: ['Attached: 1 image', 'Workspace: shop-checkout'] })), ModelRouterPickerError);
		assert.throws(() => buildModelRouterDecisionsRequest(pickRequest({ text: ' ' })), ModelRouterPickerError);
		// A pick says which facts the decision was told, for the log.
		const toldWith = async (request: IModelRouterPickRequest) => (await new DecisionsModelRouterPicker(async () => ({ model: 'gpt-6-luna-decisions', answers: [] })).pick(request)).facts;

		assert.deepStrictEqual({
			boundedLines: boundedLines.map(line => line.length <= modelRouterRequestLimits.situationLine + 2 ? line.slice(0, 40) : 'too long'),
			tightContext: tight.context,
			tightExplained: tight.questions.map(question => question.instructions.includes('facts about it')),
			tightFits: serializedBytes(tight) <= modelRouterRequestLimits.request,
			told: await toldWith(pickRequest({ text: 'fix this', situation: ['Attached: 1 image', '  ', `Workspace:${' x'.repeat(1000)}`] })),
			tightTold: await toldWith(pickRequest({ text: 'fix this', guidance, situation: ['Attached: 1 image', 'Workspace: shop-checkout'] })),
		}, {
			boundedLines: ['- Attached: 1 image - Plan mode x x x x ', ...Array.from({ length: 7 }, (_, index) => `- Fact ${index}`)],
			tightContext: { kind: 'text', text: 'A user sent this message to an AI coding agent:\n\nfix this' },
			tightExplained: [false, false],
			tightFits: true,
			told: ['Attached: 1 image', `Workspace:${' x'.repeat(1000)}`.slice(0, modelRouterRequestLimits.situationLine)],
			tightTold: undefined,
		});
	});

	test('caps the prompt and recent turns in bytes after JSON escaping', () => {
		// Each control character is one byte as text and six once escaped.
		const control = '\u0001'.repeat(64 * 1024);
		const built = buildModelRouterDecisionsRequest(pickRequest({
			text: control,
			followUp: { currentModel: 'opus', currentEffort: undefined, recentTurns: Array.from({ length: 4 }, () => ({ prompt: control, response: `"\\${control}` })), turns: 4, lastTurnState: 'complete', lastTurnToolCalls: 0, lastTurnFailedToolCalls: 0 },
		}));
		const value = built.context.kind === 'json' ? built.context.value as { request: string; recentTurns: { prompt: string; response: string }[] } : undefined;
		assert.ok(value);
		assert.ok(serializedBytes(value.request) - 2 <= modelRouterRequestLimits.prompt);
		assert.ok(value.recentTurns.every(turn => serializedBytes(turn.prompt) - 2 + serializedBytes(turn.response) - 2 <= modelRouterRequestLimits.recentTurn));
		assert.ok(serializedBytes(built) <= modelRouterRequestLimits.request);
		assert.ok(serializedBytes(buildModelRouterDecisionsRequest(pickRequest({ text: control }))) <= modelRouterRequestLimits.request, 'a first turn is capped too');
		assert.strictEqual(truncateToEscapedBytes('ab\uD83D\uDE00', 4), 'ab', 'never splits a surrogate pair');
	});

	test('tells a follow-up\'s questions how to read it: new work is routed as a first message is, and effort goes by the work the earlier turns carry over', () => {
		const notes = (request: IAgentDecisionsRequest) => request.questions.map(q => [q.name, q.instructions.includes('This is a follow-up'), q.instructions.includes('first message of a new chat')]);
		const first = buildModelRouterDecisionsRequest(pickRequest({ text: 'fix it' }));
		const followUp = buildModelRouterDecisionsRequest(pickRequest({
			text: 'fix it',
			followUp: { currentModel: 'opus', currentEffort: undefined, recentTurns: [{ prompt: 'why does this crash?', response: 'It unwraps an empty line.' }], turns: 1, lastTurnState: 'complete', lastTurnToolCalls: 3, lastTurnFailedToolCalls: 0 },
		}));
		assert.deepStrictEqual([notes(first), notes(followUp)], [
			[['model', false, false], ['effort', false, false]],
			[['model', true, true], ['carriesOn', true, false], ['effort', true, false]],
		]);
	});

	test('asks which earlier turn a follow-up carries on with, and offers new work under a value no route has', async () => {
		const followUp = { currentModel: 'opus', currentEffort: undefined, recentTurns: [{ prompt: 'earlier', response: 'done', route: 'haiku' }, { prompt: 'later', response: 'done' }], turns: 2, lastTurnState: 'complete', lastTurnToolCalls: 0, lastTurnFailedToolCalls: 0 };
		const options = (request: IAgentDecisionsRequest) => request.questions.flatMap(question => question.name === 'carriesOn' && question.kind === 'choice' ? question.options.map(option => option.value) : []);
		const answered = (value: string, tied = false): IAgentDecisionsResult => ({
			model: 'gpt-6-luna-decisions',
			answers: [
				{ kind: 'choice', name: 'model', value: 'opus', tied: false, confidence: 0.8, probabilities: [{ value: 'opus', probability: 0.8 }, { value: 'haiku', probability: 0.2 }] },
				{ kind: 'choice', name: 'carriesOn', value, tied, confidence: 0.4, probabilities: [{ value, probability: 0.7 }] },
			],
		});
		const carriesOn = async (value: string, tied?: boolean) => (await new DecisionsModelRouterPicker(async () => answered(value, tied)).pick(pickRequest({ followUp, askEffort: false }))).carriesOn;
		assert.deepStrictEqual({
			// The routes of the earlier turns and the one the chat is on, each once.
			options: options(buildModelRouterDecisionsRequest(pickRequest({ followUp }))),
			whenARouteHasThatName: options(buildModelRouterDecisionsRequest(pickRequest({ followUp, candidates: [...candidates, { id: 'new-work', name: 'New', when: 'New things.' }] }))),
			earlierTurn: await carriesOn('haiku'),
			newWork: await carriesOn('new-work'),
			tie: await carriesOn('haiku', true),
		}, {
			options: ['haiku', 'opus', 'new-work'],
			whenARouteHasThatName: ['haiku', 'opus', 'new-work_'],
			earlierTurn: { route: 'haiku', probability: 0.7 },
			newWork: { route: undefined, probability: 0.7 },
			tie: undefined,
		});
	});

	test('maps answers to a pick, and a tie to no pick', async () => {
		// The routes as the effort question's instructions have them.
		const routesText = 'Haiku: Small edits.\nOpus: Planning.';
		const answers = (tied: boolean): IAgentDecisionsResult => ({
			model: 'gpt-6-luna-decisions',
			answers: [
				{ kind: 'choice', name: 'model', value: 'opus', tied, confidence: 0.8, probabilities: [{ value: 'opus', probability: 0.8 }, { value: 'haiku', probability: 0.2 }] },
				{ kind: 'score', name: 'effort', score: 2.1, level: 'High', confidence: 0.7 },
			],
		});
		let asked: IAgentDecisionsRequest | undefined;
		const { call, ...clear } = await new DecisionsModelRouterPicker(async request => { asked = request; return answers(false); }).pick(pickRequest());
		const tie = await new DecisionsModelRouterPicker(async () => answers(true)).pick(pickRequest());
		// The call is what was sent and who answered; its duration is not compared.
		assert.deepStrictEqual([clear, { model: tie.model, confidence: tie.confidence }, call && { ...call, durationMs: 0 }], [
			{ model: 'opus', confidence: 0.8, probabilities: { opus: 0.8, haiku: 0.2 }, effortScore: 2.1 },
			{ model: undefined, confidence: 0 },
			{
				decisionModel: 'gpt-6-luna-decisions', durationMs: 0, text: 'plan the migration',
				input: asked?.context.kind === 'text' ? asked.context.text : undefined, inputKind: 'text',
				routes: asked?.questions.flatMap(question => question.kind === 'choice' ? question.options.map(option => ({ id: option.value, description: option.description })) : []),
				// The question that picks a route offers the routes, and a score's levels are its options. The
				// instructions are in pieces, with the routes as that where the effort question ends with them.
				questions: asked?.questions.map(question => question.kind === 'choice'
					? { name: question.name, kind: question.kind, instructions: [{ kind: 'text', text: question.instructions }], options: [], routesAreOptions: true }
					: { name: question.name, kind: question.kind, instructions: [{ kind: 'text', text: question.instructions.slice(0, -routesText.length) }, { kind: 'routes' }], options: question.kind === 'score' ? question.levels.map(level => ({ value: level.label, description: level.description })) : [] }),
				// What the instructions have of the router's file, word for word. This router has no guidance.
				routesText,
			},
		]);
	});

	test('says where the guidance and the routes are in the instructions, and not where their words are', async () => {
		// Guidance as short as a word of the instructions is in them once, where it was put.
		let asked: IAgentDecisionsRequest | undefined;
		const { call } = await new DecisionsModelRouterPicker(async request => { asked = request; return { model: 'decider', answers: [{ kind: 'choice', name: 'model', value: 'opus', tied: false, confidence: 1, probabilities: [{ value: 'opus', probability: 1 }] }] }; }).pick(pickRequest({ guidance: 'the' }));
		const whole = (pieces: readonly { kind: string; text?: string }[]) => pieces.map(piece => piece.kind === 'text' ? piece.text : piece.kind === 'guidance' ? call?.guidance : call?.routesText).join('');
		assert.deepStrictEqual({
			pieces: call?.questions.map(question => question.instructions.map(piece => piece.kind)),
			// The pieces put together are the instructions that were sent.
			whole: call?.questions.map(question => whole(question.instructions)),
		}, {
			pieces: [['text', 'text', 'guidance'], ['text', 'routes', 'text', 'guidance']],
			whole: asked?.questions.map(question => question.instructions),
		});
	});

	test('reports an account that can\'t use the decision model separately from an outage', async () => {
		const failWith = (kind: string) => new DecisionsModelRouterPicker((_: IAgentDecisionsRequest) => Promise.reject(Object.assign(new Error(kind), { data: { kind } }))).pick(pickRequest()).catch(error => (error as ModelRouterPickerError).failure);
		assert.deepStrictEqual(await Promise.all([failWith('notEnabled'), failWith('timeout')]), [ModelRouterPickerFailure.NoDecisionModel, ModelRouterPickerFailure.Unavailable]);
	});

	test('asks the configured decision model, and the default one when none or a blank one is configured', async () => {
		const askedWith = async (model: string | undefined) => {
			let asked: string | undefined;
			await new DecisionsModelRouterPicker(async request => {
				asked = request.model;
				return { model: request.model ?? '', answers: [] };
			}, model).pick(pickRequest());
			return asked;
		};
		assert.deepStrictEqual(await Promise.all([askedWith('microsoft-decision-1-1'), askedWith(undefined), askedWith('  ')]), ['microsoft-decision-1-1', 'gpt-6-luna-decisions', 'gpt-6-luna-decisions']);
	});
});
