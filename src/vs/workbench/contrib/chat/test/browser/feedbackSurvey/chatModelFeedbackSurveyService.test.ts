/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService, TelemetryLevel } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IAssignmentFilter, IWorkbenchAssignmentService } from '../../../../../services/assignment/common/assignmentService.js';
import { ChatModelFeedbackSurveyService, ChatModelFeedbackSurveyStatus } from '../../../browser/feedbackSurvey/chatModelFeedbackSurveyService.js';
import { IChatSessionsService } from '../../../common/chatSessionsService.js';
import { IChatService } from '../../../common/chatService/chatService.js';
import { CHAT_MODEL_FEEDBACK_SURVEY_CONFIG_VERSION } from '../../../common/feedbackSurvey/chatModelFeedbackSurveyConfig.js';
import { IChatModelFeedbackSurveyTelemetryEvent } from '../../../common/feedbackSurvey/chatModelFeedbackSurveyTelemetry.js';
import { ILanguageModelChatMetadata, ILanguageModelsService } from '../../../common/languageModels.js';
import { IChatResponseViewModel } from '../../../common/model/chatViewModel.js';

suite('ChatModelFeedbackSurveyService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const steps = [
		{ kind: 'choice', id: 'routing', title: 'Right model?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] },
		{ kind: 'text', id: 'comments', title: 'Anything else?', maxLength: 200 },
	];

	/** Probabilities use their boundaries so no random source needs stubbing. */
	function makePayload(prompt: object = {}, match: object = { selectedModels: ['auto'] }): string {
		return JSON.stringify({
			version: CHAT_MODEL_FEEDBACK_SURVEY_CONFIG_VERSION,
			id: 'auto-routing',
			match,
			prompt,
			steps,
		});
	}

	/** Manual-only: the control is available but the survey never surfaces on its own. */
	const payload = makePayload();

	/** A treatment that resolves but yields no config, as a malformed or retired one would. */
	const UNUSABLE_PAYLOAD = '{}';

	const defaultSession = URI.parse('vscode-chat-editor://session-1');

	/** The fields that identify the model and session, which are the ones that can carry something private. */
	function pickDimensions({ modelId, resolvedModelId, modeId, harness, sessionType }: Partial<IChatModelFeedbackSurveyTelemetryEvent>) {
		return { modelId, resolvedModelId, modeId, harness, sessionType };
	}

	/** Responses default to being the newest row, which is the only one that offers a survey. */
	function createResponse(requestId: string, options?: { modelId?: string; resolvedModel?: string; sessionResource?: URI; isComplete?: boolean; isLast?: boolean }): IChatResponseViewModel {
		return {
			requestId,
			sessionResource: options?.sessionResource ?? defaultSession,
			isComplete: options?.isComplete ?? true,
			isLast: options?.isLast ?? true,
			isCanceled: false,
			errorDetails: undefined,
			result: options?.resolvedModel ? { metadata: { resolvedModel: options.resolvedModel } } : undefined,
			model: { request: { modelId: options?.modelId ?? 'copilot/auto', modeInfo: { telemetryModeId: 'agent' } } },
		} as unknown as IChatResponseViewModel;
	}

	async function createService(options: {
		treatment?: string;
		feedbackEnabled?: boolean;
		onDidRefetchAssignments?: Event<void>;
		getTreatment?: () => string | undefined;
		models?: Readonly<Record<string, Pick<ILanguageModelChatMetadata, 'id' | 'vendor' | 'modelGroup'>>>;
	} = {}) {
		const events: IChatModelFeedbackSurveyTelemetryEvent[] = [];
		const publicEvents: { readonly eventName: string; readonly data: Partial<IChatModelFeedbackSurveyTelemetryEvent> }[] = [];
		const instantiationService = disposables.add(new TestInstantiationService());

		const configurationService = new TestConfigurationService();
		configurationService.setUserConfiguration('telemetry', { feedback: { enabled: options.feedbackEnabled ?? true } });

		instantiationService.stub(IWorkbenchAssignmentService, {
			_serviceBrand: undefined,
			onDidRefetchAssignments: options.onDidRefetchAssignments ?? Event.None,
			getCurrentExperiments: async () => [],
			getTreatmentWithAssignment: async () => ({ value: undefined, hasAssignment: Promise.resolve(false) }),
			addTelemetryAssignmentFilter(_filter: IAssignmentFilter): void { },
			getTreatment: async <T extends string | number | boolean>() => (options.getTreatment
				? options.getTreatment()
				: options.treatment ?? payload) as T | undefined,
		} satisfies IWorkbenchAssignmentService);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
		instantiationService.stub(ITelemetryService, {
			telemetryLevel: TelemetryLevel.USAGE,
			publicLog2: (eventName: string, data: Partial<IChatModelFeedbackSurveyTelemetryEvent>) => { publicEvents.push({ eventName, data }); },
		} as unknown as ITelemetryService);
		instantiationService.stub(ICommandService, {
			executeCommand: async (_id: string, event: IChatModelFeedbackSurveyTelemetryEvent) => { events.push(event); },
		} as unknown as ICommandService);
		instantiationService.stub(ILanguageModelsService, {
			lookupLanguageModel: (id: string) => options.models?.[id],
			getVendors: () => [{ vendor: 'copilot', isDefault: true }],
		} as unknown as ILanguageModelsService);
		instantiationService.stub(IChatSessionsService, { getChatSessionContribution: () => undefined } as unknown as IChatSessionsService);
		const disposeSession = disposables.add(new Emitter<{ readonly sessionResources: readonly URI[]; readonly reason: 'cleared' | 'disposed' }>());
		instantiationService.stub(IChatService, { onDidDisposeSession: disposeSession.event } as unknown as IChatService);
		instantiationService.stub(ILogService, new NullLogService());

		const service = disposables.add(instantiationService.createInstance(ChatModelFeedbackSurveyService));
		await new Promise(resolve => setTimeout(resolve, 0)); // let the treatment resolve
		return { service, events, publicEvents, disposeSession, configurationService };
	}

	test('offers a matching response one stable survey and reports it as shown once', async () => {
		const { service, events } = await createService();
		const response = createResponse('req-1');

		const first = service.getSurvey(response);
		const second = service.getSurvey(response);

		assert.deepStrictEqual({
			offered: !!first,
			status: first?.status,
			stableInstance: first?.instanceId === second?.instanceId,
			reportedKinds: events.map(e => e.kind),
		}, {
			offered: true,
			status: ChatModelFeedbackSurveyStatus.Collapsed,
			stableInstance: true,
			reportedKinds: ['shown'],
		});
	});

	test('withholds the survey when the response does not qualify', async () => {
		const { service } = await createService();

		assert.deepStrictEqual({
			wrongModel: service.getSurvey(createResponse('req-1', { modelId: 'copilot/gpt-5.2' })),
			stillStreaming: service.getSurvey(createResponse('req-2', { isComplete: false })),
		}, {
			wrongModel: undefined,
			stillStreaming: undefined,
		});
	});

	test('reports each step as it is answered so an abandoned survey still yields data', async () => {
		const { service, events } = await createService();
		const response = createResponse('req-1');
		service.getSurvey(response);

		service.toggle(response);
		service.updateDraft(response, new Map([['routing', 'yes']]), 1);
		service.updateDraft(response, new Map([['routing', 'yes'], ['comments', 'some thoughts']]), 1);
		service.dismiss(response);

		assert.deepStrictEqual(events.map(e => ({ kind: e.kind, stepId: e.stepId, answerId: e.answerId, comment: e.comment })), [
			{ kind: 'shown', stepId: undefined, answerId: undefined, comment: undefined },
			{ kind: 'opened', stepId: undefined, answerId: undefined, comment: undefined },
			{ kind: 'step', stepId: 'routing', answerId: 'yes', comment: undefined },
			{ kind: 'step', stepId: 'comments', answerId: undefined, comment: 'some thoughts' },
			{ kind: 'dismissed', stepId: undefined, answerId: undefined, comment: undefined },
		]);
	});

	test('mirrors the multiple choice funnel to VS Code telemetry without free text', async () => {
		const { service, publicEvents } = await createService({ models: { 'copilot/auto': { id: 'auto', vendor: 'copilot' } } });
		const response = createResponse('req-1', { resolvedModel: 'gpt-5.2' });
		service.getSurvey(response);

		service.toggle(response);
		service.updateDraft(response, new Map([['routing', 'yes']]), 1);
		service.submit(response, new Map([['routing', 'yes'], ['comments', 'some thoughts']]));

		assert.deepStrictEqual({
			names: [...new Set(publicEvents.map(e => e.eventName))],
			// The comment step is free text, so it only reaches restricted telemetry.
			events: publicEvents.map(({ data }) => ({ kind: data.kind, stepId: data.stepId, answerId: data.answerId })),
			leakedComment: publicEvents.some(({ data }) => data.comment !== undefined),
			dimensions: pickDimensions(publicEvents[0].data),
		}, {
			names: ['chatModelFeedbackSurvey'],
			events: [
				{ kind: 'shown', stepId: undefined, answerId: undefined },
				{ kind: 'opened', stepId: undefined, answerId: undefined },
				{ kind: 'step', stepId: 'routing', answerId: 'yes' },
				{ kind: 'submitted', stepId: undefined, answerId: undefined },
			],
			leakedComment: false,
			dimensions: { modelId: 'auto', resolvedModelId: 'gpt-5.2', modeId: 'agent', harness: undefined, sessionType: 'local' },
		});
	});

	test('keeps models the user brought out of VS Code telemetry', async () => {
		const { service, events, publicEvents } = await createService({
			treatment: makePayload({}, { selectedModels: ['private-deployment'] }),
			models: { 'ollama/private-deployment': { id: 'private-deployment', vendor: 'ollama' } },
		});
		const response = createResponse('req-1', { modelId: 'ollama/private-deployment', resolvedModel: 'private-resolved' });

		service.getSurvey(response);

		assert.deepStrictEqual({
			offered: events.length,
			dimensions: pickDimensions(publicEvents[0].data),
			leakedIdentifier: JSON.stringify(publicEvents).includes('private'),
		}, {
			offered: 1,
			dimensions: { modelId: 'unknown', resolvedModelId: undefined, modeId: 'agent', harness: undefined, sessionType: 'local' },
			leakedIdentifier: false,
		});
	});

	test('keeps the connection authority of a remote Agent Host out of VS Code telemetry', async () => {
		const { service, events, publicEvents } = await createService({
			models: {
				'remote-host.example-copilotcli/auto': { id: 'auto', vendor: 'remote-host.example-copilotcli', modelGroup: { id: 'copilotcli' } },
			},
		});
		const sessionResource = URI.from({ scheme: 'remote-host.example-copilotcli', path: '/session-1' });
		const response = createResponse('req-1', { modelId: 'remote-host.example-copilotcli/auto', sessionResource });

		service.getSurvey(response);

		assert.deepStrictEqual({
			public: pickDimensions(publicEvents[0].data),
			leakedAuthority: JSON.stringify(publicEvents).includes('host.example'),
			// Restricted telemetry is unchanged.
			restrictedSessionType: events[0].sessionType,
		}, {
			public: { modelId: 'auto', resolvedModelId: undefined, modeId: 'agent', harness: 'copilotcli', sessionType: 'remote-agent-host' },
			leakedAuthority: false,
			restrictedSessionType: 'remote-host.example-copilotcli',
		});
	});

	test('ignores answers that are not configured options', async () => {
		const { service, events } = await createService();
		const response = createResponse('req-1');
		service.getSurvey(response);
		service.toggle(response);

		service.updateDraft(response, new Map([['routing', 'injected-value']]), 1);

		assert.deepStrictEqual(events.map(e => e.kind), ['shown', 'opened']);
	});

	test('acknowledges an answered response instead of re-asking, without removing the control', async () => {
		const { service, events } = await createService();
		const response = createResponse('req-1');
		service.getSurvey(response);
		service.toggle(response);
		service.submit(response, new Map([['comments', 'done']]));

		const afterSubmit = service.getSurvey(response);
		service.dismiss(response);      // close the acknowledgement
		service.toggle(response);         // and reopen it

		assert.deepStrictEqual({
			stillAvailable: !!afterSubmit,
			isSubmitted: afterSubmit?.isSubmitted,
			reopened: service.getSurvey(response)?.isSubmitted,
			// Reopening an answered survey must not inflate the funnel.
			opens: events.filter(e => e.kind === 'opened').length,
			submissions: events.filter(e => e.kind === 'submitted').length,
			dismissals: events.filter(e => e.kind === 'dismissed').length,
		}, {
			stillAvailable: true,
			isSubmitted: true,
			reopened: true,
			opens: 1,
			submissions: 1,
			dismissals: 0,
		});
	});

	test('offers the survey only on the newest response', async () => {
		const { service } = await createService();

		const older = createResponse('req-1', { isLast: false });
		const newest = createResponse('req-2');

		assert.deepStrictEqual({
			older: service.getSurvey(older),
			newest: !!service.getSurvey(newest),
		}, {
			older: undefined,
			newest: true,
		});
	});

	test('drops the control from a response once a newer one arrives', async () => {
		const { service } = await createService();
		const response = createResponse('req-1');
		service.getSurvey(response);

		const superseded = createResponse('req-1', { isLast: false });

		assert.strictEqual(service.getSurvey(superseded), undefined);
	});

	test('keeps a part answered survey alive after it is superseded', async () => {
		const { service } = await createService();
		const response = createResponse('req-1');
		service.getSurvey(response);
		service.toggle(response);
		service.updateDraft(response, new Map([['routing', 'yes']]), 1);

		// The user is mid answer, so a newer response must not pull the form away.
		const superseded = createResponse('req-1', { isLast: false });

		assert.deepStrictEqual(service.getSurvey(superseded)?.status, ChatModelFeedbackSurveyStatus.Open);
	});

	test('opening a survey closes the one already showing', async () => {
		const { service, events } = await createService();
		const first = createResponse('req-1');
		service.getSurvey(first);
		service.toggle(first);

		const second = createResponse('req-2');
		service.getSurvey(second);
		service.toggle(second);

		assert.deepStrictEqual({
			// Closed by the second opening, then dropped because it is no longer the newest row.
			first: service.getSurvey(createResponse('req-1', { isLast: false })),
			second: service.getSurvey(second)?.status,
			// Being superseded is the UI moving on, so it is not reported as a dismissal.
			dismissals: events.filter(e => e.kind === 'dismissed').length,
		}, {
			first: undefined,
			second: ChatModelFeedbackSurveyStatus.Open,
			dismissals: 0,
		});
	});

	test('leaves other sessions alone when a new response supersedes one', async () => {
		const { service, events } = await createService();
		const otherSession = URI.parse('vscode-chat-editor://session-2');

		const other = createResponse('other-1', { sessionResource: otherSession });
		const otherInstance = service.getSurvey(other)?.instanceId;

		// A new response in the first session must not evict the second session's state.
		service.getSurvey(createResponse('req-1'));
		service.getSurvey(createResponse('req-2'));

		assert.deepStrictEqual({
			sameInstance: service.getSurvey(other)?.instanceId === otherInstance,
			shownForOther: events.filter(e => e.kind === 'shown' && e.requestId === 'other-1').length,
		}, {
			sameInstance: true,
			shownForOther: 1,
		});
	});

	test('does not let an automatic prompt displace a survey being answered', async () => {
		const { service } = await createService({ treatment: makePayload({ chance: { initial: 1 }, maxPerSession: 5, cooldownDays: 0 }) });

		const first = createResponse('req-1');
		service.getSurvey(first);
		service.updateDraft(first, new Map([['routing', 'yes']]), 1);

		// The next response would normally auto open, but the user is mid answer.
		const second = createResponse('req-2');

		assert.deepStrictEqual({
			first: service.getSurvey(createResponse('req-1', { isLast: false }))?.status,
			second: service.getSurvey(second)?.status,
		}, {
			first: ChatModelFeedbackSurveyStatus.Open,
			second: ChatModelFeedbackSurveyStatus.Collapsed,
		});
	});

	test('stops a stale response being prompted once a newer one arrives', async () => {
		const { service } = await createService({ treatment: makePayload({ chance: { initial: 0 }, triggers: { modelSwitchedAway: true } }) });
		const surveyed = createResponse('req-1');
		service.getSurvey(surveyed);

		// A newer response the survey does not match still supersedes the old one.
		service.getSurvey(createResponse('req-2', { modelId: 'copilot/gpt-5.2' }));
		service.notifyModelSwitchedAway(defaultSession, 'copilot/auto', 'copilot/gpt-5.2');

		assert.strictEqual(service.getSurvey(createResponse('req-1', { isLast: false })), undefined);
	});

	test('toggles the survey closed when the control is pressed again', async () => {
		const { service, events } = await createService();
		const response = createResponse('req-1');
		service.getSurvey(response);

		service.toggle(response);
		const opened = service.getSurvey(response)?.status;
		service.toggle(response);
		const closed = service.getSurvey(response)?.status;
		service.toggle(response);

		assert.deepStrictEqual({
			opened,
			closed,
			reopened: service.getSurvey(response)?.status,
			kinds: events.map(e => e.kind),
		}, {
			opened: ChatModelFeedbackSurveyStatus.Open,
			closed: ChatModelFeedbackSurveyStatus.Collapsed,
			reopened: ChatModelFeedbackSurveyStatus.Open,
			// Closing by the control is a dismissal, exactly as the X and Escape are.
			kinds: ['shown', 'opened', 'dismissed', 'opened'],
		});
	});

	test('toggling an acknowledgement closed does not report a second dismissal', async () => {
		const { service, events } = await createService();
		const response = createResponse('req-1');
		service.getSurvey(response);
		service.toggle(response);
		service.submit(response, new Map([['comments', 'done']]));

		service.toggle(response);   // hide the acknowledgement
		const hidden = service.getSurvey(response)?.status;
		service.toggle(response);   // and show it again

		assert.deepStrictEqual({
			hidden,
			shownAgain: service.getSurvey(response)?.isSubmitted,
			dismissals: events.filter(e => e.kind === 'dismissed').length,
			opens: events.filter(e => e.kind === 'opened').length,
		}, {
			hidden: ChatModelFeedbackSurveyStatus.Collapsed,
			shownAgain: true,
			dismissals: 0,
			opens: 1,
		});
	});

	test('stops offering a survey once feedback is switched off', async () => {
		const { service, configurationService } = await createService();
		const response = createResponse('req-1');
		const offered = !!service.getSurvey(response);

		configurationService.setUserConfiguration('telemetry', { feedback: { enabled: false } });

		assert.deepStrictEqual({ offered, afterDisabling: service.getSurvey(response) }, { offered: true, afterDisabling: undefined });
	});

	test('releases what it held for a session once that session goes away', async () => {
		const { service, disposeSession } = await createService();
		const response = createResponse('req-1');
		const first = service.getSurvey(response)?.instanceId;

		disposeSession.fire({ sessionResources: [defaultSession], reason: 'cleared' });

		// A fresh instance means the entry really was released rather than reused.
		assert.notStrictEqual(service.getSurvey(createResponse('req-1'))?.instanceId, first);
	});

	test('preserves the session prompt budget on model unload but resets it on deletion', async () => {
		const { service, events, disposeSession } = await createService({ treatment: makePayload({ chance: { initial: 1 }, maxPerSession: 1, cooldownDays: 0 }) });
		const firstResponse = createResponse('req-1');
		const first = service.getSurvey(firstResponse)?.status;
		service.dismiss(firstResponse);

		disposeSession.fire({ sessionResources: [defaultSession], reason: 'disposed' });
		const afterUnload = service.getSurvey(createResponse('req-2'))?.status;
		disposeSession.fire({ sessionResources: [defaultSession], reason: 'cleared' });
		const afterDeletion = service.getSurvey(createResponse('req-3'))?.status;

		assert.deepStrictEqual({
			statuses: [first, afterUnload, afterDeletion],
			triggers: events.filter(e => e.kind === 'opened').map(e => e.trigger),
		}, {
			statuses: [ChatModelFeedbackSurveyStatus.Open, ChatModelFeedbackSurveyStatus.Collapsed, ChatModelFeedbackSurveyStatus.Open],
			triggers: ['chance', 'chance'],
		});
	});

	test('releases in-progress response state on model unload so another session can prompt', async () => {
		const { service, disposeSession } = await createService({ treatment: makePayload({ chance: { initial: 1 }, cooldownDays: 0 }) });
		const firstResponse = createResponse('req-1');
		const first = service.getSurvey(firstResponse);
		service.updateDraft(firstResponse, new Map([['comments', 'Unfinished feedback']]), 1);

		disposeSession.fire({ sessionResources: [defaultSession], reason: 'disposed' });
		const otherResponse = createResponse('other-1', { sessionResource: URI.parse('vscode-chat-editor://session-2') });
		const other = service.getSurvey(otherResponse);
		const restored = service.getSurvey(createResponse('req-1'));

		assert.deepStrictEqual({
			firstStatus: first?.status,
			otherStatus: other?.status,
			freshInstance: restored?.instanceId !== first?.instanceId,
			commentDraft: restored?.commentDraft,
		}, {
			firstStatus: ChatModelFeedbackSurveyStatus.Open,
			otherStatus: ChatModelFeedbackSurveyStatus.Open,
			freshInstance: true,
			commentDraft: '',
		});
	});

	test('keeps the control on the newest response even after the prompt budget is spent', async () => {
		// Pacing governs unprompted surfacing only, so manual feedback is never rationed.
		const { service } = await createService({ treatment: makePayload({ chance: { initial: 1 }, maxPerSession: 1 }) });

		const first = service.getSurvey(createResponse('req-1'));
		const second = service.getSurvey(createResponse('req-2'));
		const third = service.getSurvey(createResponse('req-3'));

		assert.deepStrictEqual({
			available: [!!first, !!second, !!third],
			autoOpened: [first?.status, second?.status, third?.status],
		}, {
			available: [true, true, true],
			autoOpened: [
				ChatModelFeedbackSurveyStatus.Open, // the one automatic prompt this session allows
				ChatModelFeedbackSurveyStatus.Collapsed,
				ChatModelFeedbackSurveyStatus.Collapsed,
			],
		});
	});

	test('manual activation always opens, whatever the prompting rules say', async () => {
		// One automatic prompt per session and a year long cooldown, both of which the first
		// response consumes so the second is left with no automatic budget at all.
		const { service, events } = await createService({ treatment: makePayload({ chance: { initial: 1 }, maxPerSession: 1, cooldownDays: 365 }) });

		const prompted = createResponse('req-1');
		const autoStatus = service.getSurvey(prompted)?.status;

		const second = createResponse('req-2');
		const beforeManual = service.getSurvey(second)?.status;
		service.toggle(second);

		assert.deepStrictEqual({
			autoStatus,
			beforeManual,
			afterManual: service.getSurvey(second)?.status,
			triggers: events.filter(e => e.kind === 'opened').map(e => e.trigger),
		}, {
			autoStatus: ChatModelFeedbackSurveyStatus.Open,
			beforeManual: ChatModelFeedbackSurveyStatus.Collapsed,
			afterManual: ChatModelFeedbackSurveyStatus.Open,
			triggers: ['chance', 'manual'],
		});
	});

	test('ramps the odds with each response that passes without prompting', async () => {
		// An increment of 1 makes the ramp observable without stubbing random. The first response
		// has probability 0 and the second, after one miss, has probability 1.
		const { service } = await createService({ treatment: makePayload({ chance: { initial: 0, increment: 1 }, maxPerSession: 5, cooldownDays: 0 }) });

		assert.deepStrictEqual([
			service.getSurvey(createResponse('req-1'))?.status,
			service.getSurvey(createResponse('req-2'))?.status,
		], [
			ChatModelFeedbackSurveyStatus.Collapsed,
			ChatModelFeedbackSurveyStatus.Open,
		]);
	});

	test('prompts on switching away from the surveyed model, and only within the trigger rules', async () => {
		const enabled = await createService({ treatment: makePayload({ chance: { initial: 0 }, triggers: { modelSwitchedAway: true } }) });
		const disabled = await createService({ treatment: makePayload({ chance: { initial: 0 } }) });

		const enabledResponse = createResponse('req-1');
		enabled.service.getSurvey(enabledResponse);
		enabled.service.notifyModelSwitchedAway(defaultSession, 'copilot/auto', 'copilot/gpt-5.2');

		const disabledResponse = createResponse('req-1');
		disabled.service.getSurvey(disabledResponse);
		disabled.service.notifyModelSwitchedAway(defaultSession, 'copilot/auto', 'copilot/gpt-5.2');

		assert.deepStrictEqual({
			enabled: enabled.service.getSurvey(enabledResponse)?.status,
			enabledTrigger: enabled.events.filter(e => e.kind === 'opened').map(e => e.trigger),
			disabled: disabled.service.getSurvey(disabledResponse)?.status,
		}, {
			enabled: ChatModelFeedbackSurveyStatus.Open,
			enabledTrigger: ['modelSwitchedAway'],
			disabled: ChatModelFeedbackSurveyStatus.Collapsed,
		});
	});

	test('ignores model switches that are not away from the surveyed model', async () => {
		const { service } = await createService({ treatment: makePayload({ chance: { initial: 0 }, triggers: { modelSwitchedAway: true } }) });

		const unrelated = createResponse('req-1');
		service.getSurvey(unrelated);
		// A switch between two unsurveyed models says nothing about Auto, even though an Auto
		// response is still the most recent surveyed one here.
		service.notifyModelSwitchedAway(defaultSession, 'copilot/gpt-5.2', 'copilot/claude-sonnet-4.5');
		const afterUnrelated = service.getSurvey(unrelated)?.status;

		// Moving between two surveyed models is not abandoning the thing being surveyed.
		service.notifyModelSwitchedAway(defaultSession, 'copilot/auto', 'agent-host-copilotcli:auto');

		assert.deepStrictEqual({
			afterUnrelated,
			afterMatchedToMatched: service.getSurvey(unrelated)?.status,
		}, {
			afterUnrelated: ChatModelFeedbackSurveyStatus.Collapsed,
			afterMatchedToMatched: ChatModelFeedbackSurveyStatus.Collapsed,
		});
	});

	test('submits a survey with only a choice step, reporting the choice before completing', async () => {
		const choiceOnly = JSON.stringify({
			version: CHAT_MODEL_FEEDBACK_SURVEY_CONFIG_VERSION,
			id: 'choice-only',
			match: { selectedModels: ['auto'] },
			steps: [{ kind: 'choice', id: 'routing', title: 'Right model?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }],
		});
		const { service, events } = await createService({ treatment: choiceOnly });
		const response = createResponse('req-1');
		service.getSurvey(response);
		service.toggle(response);

		service.submit(response, new Map([['routing', 'yes']]));

		assert.deepStrictEqual({
			kinds: events.map(e => e.kind),
			// The survey is over, so it acknowledges rather than asking again.
			isSubmitted: service.getSurvey(response)?.isSubmitted,
		}, {
			kinds: ['shown', 'opened', 'step', 'submitted'],
			isSubmitted: true,
		});
	});

	test('keeps an open survey and its budget when the treatment stops resolving to a usable config', async () => {
		const refetch = new Emitter<void>();
		const treatments: (string | undefined)[] = [payload, UNUSABLE_PAYLOAD];
		const { service } = await createService({ onDidRefetchAssignments: refetch.event, getTreatment: () => treatments.shift() });
		const response = createResponse('req-1');
		service.getSurvey(response);
		service.toggle(response);

		refetch.fire();
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual(service.getSurvey(response)?.status, ChatModelFeedbackSurveyStatus.Open);
		refetch.dispose();
	});

	test('preserves an uncommitted comment draft across a widget recycle', async () => {
		const { service } = await createService();
		const response = createResponse('req-1');
		service.getSurvey(response);
		service.toggle(response);
		service.updateDraft(response, new Map([['routing', 'yes'], ['comments', 'half typed']]), 1);

		assert.deepStrictEqual({
			commentDraft: service.getSurvey(response)?.commentDraft,
			stepIndex: service.getSurvey(response)?.stepIndex,
		}, {
			commentDraft: 'half typed',
			stepIndex: 1,
		});
	});

	test('collects nothing without a usable experiment or with feedback disabled', async () => {
		const unconfigured = await createService({ treatment: UNUSABLE_PAYLOAD });
		const feedbackOff = await createService({ feedbackEnabled: false });

		assert.deepStrictEqual({
			unconfiguredSurvey: unconfigured.service.getSurvey(createResponse('req-1')),
			unconfiguredEvents: unconfigured.events,
			feedbackOffSurvey: feedbackOff.service.getSurvey(createResponse('req-1')),
			feedbackOffEvents: feedbackOff.events,
		}, {
			unconfiguredSurvey: undefined,
			unconfiguredEvents: [],
			feedbackOffSurvey: undefined,
			feedbackOffEvents: [],
		});
	});
});
