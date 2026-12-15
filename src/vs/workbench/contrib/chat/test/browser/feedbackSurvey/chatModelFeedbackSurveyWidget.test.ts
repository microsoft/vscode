/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICodeEditorService } from '../../../../../../editor/browser/services/codeEditorService.js';
import { EditorOption } from '../../../../../../editor/common/config/editorOptions.js';
import { IUserInteractionService, MockUserInteractionService } from '../../../../../../platform/userInteraction/browser/userInteractionService.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { ChatModelFeedbackSurveyWidget } from '../../../browser/feedbackSurvey/chatModelFeedbackSurveyWidget.js';
import { ChatModelFeedbackSurveyStatus, IChatModelFeedbackSurveyChangeEvent, IChatModelFeedbackSurveyService, IChatModelFeedbackSurveyState } from '../../../browser/feedbackSurvey/chatModelFeedbackSurveyService.js';
import { ChatModelFeedbackSurveyStepKind, IChatModelFeedbackSurveyConfig } from '../../../common/feedbackSurvey/chatModelFeedbackSurveyConfig.js';
import { IChatResponseViewModel } from '../../../common/model/chatViewModel.js';

suite('ChatModelFeedbackSurveyWidget', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const config = {
		version: 1,
		id: 'auto-routing',
		match: { selectedModels: ['auto'], resolvedModels: [], modes: [], harnesses: [], sessionTypes: [] },
		prompt: { cooldownDays: 0, maxPerSession: 1, chance: { initial: 0, increment: 0, max: 1 }, triggers: { modelSwitchedAway: { enabled: false, bypassCooldown: false } } },
		steps: [{
			kind: ChatModelFeedbackSurveyStepKind.Choice,
			id: 'routing',
			title: 'Right model?',
			options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }],
		}, {
			kind: ChatModelFeedbackSurveyStepKind.Text,
			id: 'comment',
			title: 'Tell us more',
			placeholder: 'Optional',
			maxLength: 500,
		}],
	} as IChatModelFeedbackSurveyConfig;

	const response = {
		requestId: 'req-1',
		sessionResource: URI.parse('vscode-chat-editor://session-1'),
		isLast: true,
	} as IChatResponseViewModel;

	interface ISurveyHarness {
		readonly container: HTMLElement;
		readonly calls: string[];
		readonly focusRestores: number;
		readonly state: { current: IChatModelFeedbackSurveyState };
		getTextPlaceholder(): string | undefined;
		setTextAnswer(value: string): void;
		isTextAnswerFocused(): boolean;
		rerender(): void;
	}

	function createWidget(options?: {
		openTrigger?: 'manual' | 'chance';
		state?: Partial<IChatModelFeedbackSurveyState>;
		onGetSurvey?: () => void;
		onDidChangeSurveyState?: Event<IChatModelFeedbackSurveyChangeEvent>;
	}): ISurveyHarness {
		const calls: string[] = [];
		const counts = { focusRestores: 0 };
		const changeEmitter = store.add(new Emitter<IChatModelFeedbackSurveyChangeEvent>());
		const state = {
			current: {
				config,
				instanceId: 'instance-1',
				status: ChatModelFeedbackSurveyStatus.Open,
				stepIndex: 0,
				answers: new Map<string, string>(),
				commentDraft: '',
				isSubmitted: false,
				openTrigger: options?.openTrigger ?? 'manual',
				...options?.state,
			} satisfies IChatModelFeedbackSurveyState,
		};
		const format = (answers: ReadonlyMap<string, string>) => JSON.stringify([...answers]);

		const surveyService: IChatModelFeedbackSurveyService = {
			_serviceBrand: undefined,
			onDidChangeSurveyState: options?.onDidChangeSurveyState ?? changeEmitter.event,
			onDidChangeConfiguration: Event.None,
			getSurvey: () => {
				options?.onGetSurvey?.();
				return state.current;
			},
			toggle: () => { },
			notifyModelSwitchedAway: () => { },
			updateDraft: (_response, answers, stepIndex) => { calls.push(`draft ${format(answers)} @${stepIndex}`); },
			submit: (_response, answers) => {
				calls.push(`submit ${format(answers)}`);
				state.current = { ...state.current, isSubmitted: true };
				changeEmitter.fire({ sessionResource: response.sessionResource, requestId: response.requestId });
			},
			dismiss: () => { calls.push('dismiss'); },
		};

		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService());
		instantiationService.stub(IChatModelFeedbackSurveyService, surveyService);
		const codeEditorService = instantiationService.get(ICodeEditorService);

		const container = dom.$('.chat-feedback-survey-widget');
		mainWindow.document.body.appendChild(container);
		store.add({ dispose: () => container.remove() });
		const getTextEditor = () => codeEditorService.listCodeEditors()
			.find(editor => {
				const node = editor.getDomNode();
				return !!node && container.contains(node);
			});

		const widget = store.add(instantiationService.createInstance(ChatModelFeedbackSurveyWidget, container, () => { counts.focusRestores++; }));
		widget.render(response);
		return {
			container,
			calls,
			state,
			get focusRestores() { return counts.focusRestores; },
			getTextPlaceholder: () => getTextEditor()?.getOption(EditorOption.placeholder),
			setTextAnswer: value => {
				const editor = getTextEditor();
				assert.ok(editor);
				editor.setValue(value);
			},
			isTextAnswerFocused: () => {
				const editor = getTextEditor();
				const activeElement = mainWindow.document.activeElement;
				return !!editor?.getDomNode()?.contains(activeElement);
			},
			rerender: () => widget.render(response),
		};
	}

	function snapshot(container: HTMLElement) {
		return {
			carousels: container.querySelectorAll('.chat-question-carousel-container').length,
			title: container.querySelector('.chat-question-title')?.textContent ?? undefined,
			options: [...container.querySelectorAll('.chat-question-list-label')].map(item => item.textContent),
			footerButton: container.querySelector('.chat-question-footer-right .chat-question-submit-button')?.textContent ?? undefined,
		};
	}

	function click(container: HTMLElement, selector: string): void {
		const element = container.querySelector<HTMLElement>(selector);
		assert.ok(element, `missing ${selector}`);
		element.click();
	}

	test('renders the survey as a question carousel with its own footer', () => {
		const { container } = createWidget();

		assert.deepStrictEqual({
			...snapshot(container),
			localSurveyParts: container.querySelectorAll('[class*="chat-feedback-survey-"]').length,
			freeformInputs: container.querySelectorAll('.chat-question-freeform').length,
		}, {
			carousels: 1,
			title: 'Right model?',
			options: ['Yes', 'No'],
			footerButton: 'Next',
			localSurveyParts: 0,
			freeformInputs: 0,
		});
	});

	test('reports a chosen option and moves to the next step', () => {
		const harness = createWidget();

		click(harness.container, '.chat-question-list-item');

		assert.deepStrictEqual({
			lastCall: harness.calls.at(-1),
			textPlaceholder: harness.getTextPlaceholder(),
			...snapshot(harness.container),
		}, {
			lastCall: 'draft [["routing","yes"]] @1',
			textPlaceholder: 'Optional',
			carousels: 1,
			title: 'Tell us more',
			options: [],
			footerButton: 'Submit',
		});
	});

	test('submits when the survey ends with a choice step', () => {
		const harness = createWidget({ state: { config: { ...config, steps: config.steps.slice(0, 1) } } });

		click(harness.container, '.chat-question-list-item');

		assert.deepStrictEqual({
			lastCall: harness.calls.at(-1),
			acknowledgement: harness.container.textContent,
		}, {
			lastCall: 'submit [["routing","yes"]]',
			acknowledgement: 'Thanks, your feedback has been recorded.',
		});
	});

	test('keeps keyboard focus on the next answer when an automatically opened survey advances', () => {
		const activeElement = mainWindow.document.activeElement;
		const harness = createWidget({ openTrigger: 'chance' });
		const preservedInitialFocus = mainWindow.document.activeElement === activeElement;
		const list = harness.container.querySelector<HTMLElement>('.chat-question-list')!;
		list.focus();
		for (const [key, keyCode] of [['ArrowDown', 40], ['Enter', 13]] as const) {
			const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
			Object.defineProperty(event, 'keyCode', { get: () => keyCode });
			list.dispatchEvent(event);
		}

		assert.deepStrictEqual({
			preservedInitialFocus,
			nextAnswerFocused: harness.isTextAnswerFocused(),
		}, {
			preservedInitialFocus: true,
			nextAnswerFocused: true,
		});
	});

	test('blocks submission when the comment exceeds its configured length', () => {
		const harness = createWidget({ state: { stepIndex: 1 } });

		harness.setTextAnswer('x'.repeat(501));

		assert.deepStrictEqual({
			validation: harness.container.querySelector('.chat-question-validation-message')?.textContent,
			submitted: harness.calls.some(call => call.startsWith('submit ')),
		}, {
			validation: 'Maximum length is 500',
			submitted: false,
		});
	});

	test('submits the answers and keeps the acknowledgement across rerenders', () => {
		const harness = createWidget({ state: { stepIndex: 1, answers: new Map([['routing', 'no']]) } });

		click(harness.container, '.chat-question-submit-button');
		const afterSubmit = harness.container.textContent;
		harness.rerender();

		assert.deepStrictEqual({
			lastCall: harness.calls.at(-1),
			afterSubmit,
			afterRerender: harness.container.textContent,
		}, {
			lastCall: 'submit [["routing","no"],["comment",""]]',
			afterSubmit: 'Thanks, your feedback has been recorded.',
			afterRerender: 'Thanks, your feedback has been recorded.',
		});
	});

	test('shows the acknowledgement when a submitted survey renders again', () => {
		const harness = createWidget({ state: { isSubmitted: true, answers: new Map([['routing', 'yes']]) } });
		const textOnly = createWidget({ state: { isSubmitted: true, config: { ...config, steps: config.steps.slice(1) } } });

		click(harness.container, '.chat-question-close');

		assert.deepStrictEqual({ text: harness.container.textContent, calls: harness.calls, textOnly: textOnly.container.textContent }, {
			text: 'Thanks, your feedback has been recorded.',
			calls: ['dismiss'],
			// Submitted with an empty comment, so there is no stored answer to summarize.
			textOnly: 'Thanks, your feedback has been recorded.',
		});
	});

	test('restores a draft on the step it was left at', () => {
		const { container } = createWidget({ state: { stepIndex: 1, answers: new Map([['routing', 'no']]), commentDraft: 'half typed' } });

		assert.deepStrictEqual(snapshot(container), {
			carousels: 1,
			title: 'Tell us more',
			options: [],
			footerButton: 'Submit',
		});
	});

	test('closing dismisses the survey', () => {
		const harness = createWidget();

		click(harness.container, '.chat-question-close');

		assert.deepStrictEqual(harness.calls.at(-1), 'dismiss');
	});

	test('Escape dismisses the survey', () => {
		const harness = createWidget();
		const option = harness.container.querySelector<HTMLElement>('.chat-question-list-item')!;
		const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
		Object.defineProperty(event, 'keyCode', { get: () => 27 });

		option.dispatchEvent(event);

		assert.deepStrictEqual(harness.calls.at(-1), 'dismiss');
	});

	test('keeps list navigation keys from reaching the chat list', () => {
		const { container } = createWidget();
		const option = container.querySelector<HTMLElement>('.chat-question-list-item')!;

		let reachedAncestor = false;
		store.add(dom.addDisposableListener(container.parentElement!, dom.EventType.KEY_DOWN, () => { reachedAncestor = true; }));
		const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
		Object.defineProperty(event, 'keyCode', { get: () => 40 });
		option.dispatchEvent(event);

		assert.strictEqual(reachedAncestor, false);
	});

	test('hands focus back when the panel closes', () => {
		const harness = createWidget();

		harness.state.current = { ...harness.state.current, status: ChatModelFeedbackSurveyStatus.Collapsed };
		harness.rerender();

		assert.deepStrictEqual({
			focusRestores: harness.focusRestores,
			carousels: snapshot(harness.container).carousels,
		}, {
			focusRestores: 1,
			carousels: 0,
		});
	});

	test('renders one carousel when the survey opens itself while the row is rendering', () => {
		// Reading the survey can open it, which reports a change back while render is running.
		const changeEmitter = store.add(new Emitter<IChatModelFeedbackSurveyChangeEvent>());
		let fired = false;
		const harness = createWidget({
			openTrigger: 'chance',
			onDidChangeSurveyState: changeEmitter.event,
			onGetSurvey: () => {
				if (!fired) {
					fired = true;
					changeEmitter.fire({ sessionResource: response.sessionResource, requestId: response.requestId });
				}
			},
		});

		assert.strictEqual(snapshot(harness.container).carousels, 1);
	});
});
