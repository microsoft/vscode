/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IContextKey, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { IChatQuestion, IChatQuestionAnswers, IChatQuestionAnswerValue, IChatSingleSelectAnswer } from '../../common/chatService/chatService.js';
import { ChatModelFeedbackSurveyStepKind } from '../../common/feedbackSurvey/chatModelFeedbackSurveyConfig.js';
import { ChatQuestionCarouselData } from '../../common/model/chatProgressTypes/chatQuestionCarouselData.js';
import { IChatResponseViewModel } from '../../common/model/chatViewModel.js';
import { ChatQuestionCarouselPart } from '../widget/chatContentParts/chatQuestionCarouselPart.js';
import { ChatModelFeedbackSurveyStatus, IChatModelFeedbackSurveyService, IChatModelFeedbackSurveyState } from './chatModelFeedbackSurveyService.js';
import './media/chatModelFeedbackSurvey.css';

/** Keys the chat list acts on, which the survey has to claim while it is focused. */
const KEYS_HANDLED_BY_LIST = new Set<KeyCode>([
	KeyCode.UpArrow,
	KeyCode.DownArrow,
	KeyCode.LeftArrow,
	KeyCode.RightArrow,
	KeyCode.PageUp,
	KeyCode.PageDown,
	KeyCode.Enter,
	KeyCode.Space,
	KeyCode.Escape,
	KeyCode.Home,
	KeyCode.End,
]);

/**
 * The inline survey shown beneath a chat response footer.
 *
 * The survey is a question carousel, the same control the ask questions tool uses, so it shares
 * its options, step navigation, Submit button and acknowledgement. This widget only maps the
 * survey config to questions and the carousel's answers back to the survey service. All durable
 * state lives in that service, since chat rows are virtualized and recycle this widget.
 */
export class ChatModelFeedbackSurveyWidget extends Disposable {

	private readonly carousel = this._register(new MutableDisposable<ChatQuestionCarouselPart>());
	/** Identifies the survey the current carousel shows, so it is kept while that survey stays open. */
	private carouselKey: string | undefined;
	private response: IChatResponseViewModel | undefined;
	private readonly hasSurveyContextKey: IContextKey<boolean>;
	private readonly surveyOpenContextKey: IContextKey<boolean>;
	private isPanelOpen = false;
	/** Guards against `render` being re-entered when reading state changes that state. */
	private isRendering = false;

	constructor(
		private readonly container: HTMLElement,
		/** Returns focus to whatever opened the survey once its controls are torn down. */
		private readonly restoreFocus: () => void,
		@IChatModelFeedbackSurveyService private readonly surveyService: IChatModelFeedbackSurveyService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();

		this.hasSurveyContextKey = ChatContextKeys.responseHasFeedbackSurvey.bindTo(contextKeyService);
		this.surveyOpenContextKey = ChatContextKeys.responseFeedbackSurveyOpen.bindTo(contextKeyService);

		this._register(this.surveyService.onDidChangeSurveyState(e => {
			if (this.response && e.requestId === this.response.requestId && e.sessionResource.toString() === this.response.sessionResource.toString()) {
				this.render(this.response);
			}
		}));

		this._register(this.surveyService.onDidChangeConfiguration(() => this.render(this.response)));

		// Claimed on the way back up, after the carousel has had its turn, so the chat list does
		// not also move its selection.
		this._register(dom.addDisposableListener(this.container, dom.EventType.KEY_DOWN, e => {
			const event = new StandardKeyboardEvent(e);
			if (KEYS_HANDLED_BY_LIST.has(event.keyCode) && !dom.isEditableElement(e.target as HTMLElement)) {
				event.stopPropagation();
			}
		}));
	}

	/** Renders the survey for `response`, or clears the panel when there is nothing to show. */
	render(response: IChatResponseViewModel | undefined): void {
		// Reading the survey can open it, which reports a state change back to this widget. The
		// call already in flight reads the latest state, so a nested render would only duplicate
		// what it is about to draw.
		if (this.isRendering) {
			return;
		}

		this.isRendering = true;
		try {
			this.doRender(response);
		} finally {
			this.isRendering = false;
		}
	}

	private doRender(response: IChatResponseViewModel | undefined): void {
		this.response = response;

		const state = response && this.surveyService.getSurvey(response);
		this.hasSurveyContextKey.set(!!state);

		const isOpen = !!state && state.status === ChatModelFeedbackSurveyStatus.Open;
		const wasOpen = this.isPanelOpen;
		this.isPanelOpen = isOpen;
		this.surveyOpenContextKey.set(isOpen);
		this.container.classList.toggle('hidden', !isOpen);
		if (!response || !state || !isOpen) {
			this.clearCarousel();
			// The focused control has just been removed, so hand focus back to the control that
			// opened the survey rather than letting it fall to the document body.
			if (wasOpen) {
				this.restoreFocus();
			}
			return;
		}

		// The carousel moves between steps and into its acknowledgement on its own. Rebuilding it
		// for the state changes it caused would take focus away from the user.
		const key = `${response.sessionResource.toString()}\u0000${response.requestId}\u0000${state.instanceId}`;
		if (this.carousel.value && this.carouselKey === key) {
			return;
		}

		this.clearCarousel();
		this.carouselKey = key;
		const part = this.carousel.value = this.createCarousel(response, state);
		this.container.appendChild(part.domNode);
		// A submitted survey the user reopened only acknowledges, and has no answer to focus.
		if (state.isSubmitted && state.openTrigger === 'manual') {
			part.focus();
		}
	}

	private createCarousel(response: IChatResponseViewModel, state: IChatModelFeedbackSurveyState): ChatQuestionCarouselPart {
		const questions = state.config.steps.map((step): IChatQuestion => step.kind === ChatModelFeedbackSurveyStepKind.Choice
			? {
				id: step.id,
				type: 'singleSelect',
				title: step.title,
				options: step.options.map(option => ({ id: option.id, label: option.label, value: option.id })),
				required: true,
				allowFreeformInput: false,
			}
			: {
				id: step.id,
				type: 'text',
				title: step.title,
				validation: { maxLength: step.maxLength },
			});

		const answers: IChatQuestionAnswers = {};
		for (const step of state.config.steps) {
			// A submitted empty comment is still an answer, so a text-only survey keeps its acknowledgement.
			const answer = step.kind === ChatModelFeedbackSurveyStepKind.Choice ? state.answers.get(step.id) : state.commentDraft || (state.isSubmitted ? '' : undefined);
			if (answer !== undefined) {
				answers[step.id] = step.kind === ChatModelFeedbackSurveyStepKind.Choice ? { selectedValue: answer } : answer;
			}
		}

		const data = new ChatQuestionCarouselData(questions, true, `chat.modelFeedbackSurvey.${state.instanceId}`, state.isSubmitted ? answers : undefined, state.isSubmitted);
		if (!state.isSubmitted) {
			data.draftAnswers = answers;
			data.draftCurrentIndex = state.stepIndex;
		}

		return this.instantiationService.createInstance(ChatQuestionCarouselPart, data, undefined, {
			// A survey the user asked for takes focus, one that appeared on its own does not.
			shouldAutoFocus: state.openTrigger === 'manual',
			shouldAutoSelectFirstOption: false,
			dismissLabel: localize('chat.feedbackSurvey.dismiss', "Dismiss Survey"),
			submissionAcknowledgement: {
				message: localize('chat.feedbackSurvey.acknowledgement', "Thanks, your feedback has been recorded."),
				dismissLabel: localize('chat.feedbackSurvey.dismissAcknowledgement', "Dismiss Feedback Acknowledgement"),
				onDidDismiss: () => this.surveyService.dismiss(response),
			},
			onDidChangeDraft: (draft, currentIndex) => this.surveyService.updateDraft(response, toSurveyAnswers(draft), currentIndex),
			onSubmit: submitted => {
				if (submitted) {
					this.surveyService.submit(response, toSurveyAnswers(submitted));
				} else {
					this.surveyService.dismiss(response);
				}
			},
		});
	}

	private clearCarousel(): void {
		this.carouselKey = undefined;
		this.carousel.clear();
		dom.clearNode(this.container);
	}
}

/**
 * The survey records one string per step: the chosen option id, or the free text. It only asks
 * single-select and text questions, so every non-text answer is a single selection.
 */
function toSurveyAnswers(answers: ReadonlyMap<string, IChatQuestionAnswerValue>): Map<string, string> {
	const result = new Map<string, string>();
	for (const [id, answer] of answers) {
		const value = typeof answer === 'string' ? answer : (answer as IChatSingleSelectAnswer).selectedValue;
		if (value !== undefined) {
			result.set(id, value);
		}
	}
	return result;
}
