/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { hasKey } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { logSettingExperimentTrigger } from '../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService, TelemetryLevel, telemetryLevelEnabled } from '../../../../../platform/telemetry/common/telemetry.js';
import { IChatWidgetService } from '../chat.js';
import type { ChatInputPart } from '../widget/input/chatInputPart.js';
import { IChatQuestion, IChatQuestionAnswerValue, IChatQuestionCarousel, IChatSingleSelectAnswer } from '../../common/chatService/chatService.js';
import { ChatConfiguration, CopilotHarnessIntroductionMode, HarnessSwitchFeedbackSurveyFrequency } from '../../common/constants.js';

const FEEDBACK_ENABLED_CONFIG = 'telemetry.feedback.enabled';
const SURVEY_ID = 'copilot-local-switch-v1';
const PROMPTED_STORAGE_KEY = `chat.harnessSwitchFeedbackSurvey.${SURVEY_ID}.prompted`;
const LAST_PROMPTED_STORAGE_KEY = `chat.harnessSwitchFeedbackSurvey.${SURVEY_ID}.lastPrompted`;
const WEEK = 7 * 24 * 60 * 60 * 1000;
const STEP_COUNT = 1;

const REASON_IDS = new Set([
	'preferLocal',
	'missingFeature',
	'performance',
	'reliability',
	'other',
]);

export interface IChatHarnessSwitchFeedbackSurveyContext {
	readonly mode: CopilotHarnessIntroductionMode;
	readonly surface: 'sidebar' | 'editor';
	readonly chatSessionId: string | undefined;
	readonly sessionType: string | undefined;
	readonly harness: string | undefined;
}

interface IChatHarnessSwitchFeedbackSurveyState {
	readonly instanceId: string;
	readonly input: ChatInputPart;
	readonly carouselKey: string;
	readonly dimensions: IChatHarnessSwitchFeedbackSurveyContext;
	draftAnswers?: ReadonlyMap<string, IChatQuestionAnswerValue>;
	submitted: boolean;
	reportedReason?: string;
}

type ChatHarnessSwitchFeedbackSurveyEvent = IChatHarnessSwitchFeedbackSurveyContext & {
	kind: 'shown' | 'step' | 'submitted' | 'dismissed';
	surveyId: string;
	surveyInstanceId: string;
	stepCount: number;
	stepId: 'reason' | undefined;
	stepIndex: number | undefined;
	answerId: string | undefined;
	fromHarness: 'copilot';
	toHarness: 'local';
};

type ChatHarnessSwitchFeedbackSurveyClassification = {
	kind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the survey was shown, answered, submitted, or dismissed.' };
	surveyId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The fixed identifier of the harness switch survey.' };
	surveyInstanceId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'A random identifier linking events for one survey instance.' };
	stepCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The number of questions in the survey.' };
	stepId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The fixed identifier of the answered question.' };
	stepIndex: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The zero-based index of the answered question.' };
	answerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The selected predefined reason identifier. Never contains free text.' };
	mode: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The effective Copilot harness introduction experiment mode.' };
	fromHarness: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The harness selected before the switch.' };
	toHarness: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The harness selected after the switch.' };
	surface: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the harness picker was in the sidebar or editor.' };
	chatSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The random identifier of the chat session represented by the picker, when available.' };
	sessionType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The telemetry-safe chat session type represented by the picker, when available.' };
	harness: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The underlying Agent Host harness represented by the picker, when applicable.' };
	owner: 'justschen';
	comment: 'Tracks the Copilot-to-Local exit survey lifecycle and predefined switch reasons.';
};

export const IChatHarnessSwitchFeedbackSurveyService = createDecorator<IChatHarnessSwitchFeedbackSurveyService>('chatHarnessSwitchFeedbackSurveyService');

export interface IChatHarnessSwitchFeedbackSurveyService {
	readonly _serviceBrand: undefined;

	/** Fires when the survey starts or stops asking its question in an input. */
	readonly onDidChange: Event<void>;

	/**
	 * Offers the survey to the input that initiated a Copilot-to-Local switch, as often as
	 * {@link ChatConfiguration.HarnessSwitchFeedbackSurveyFrequency} allows.
	 */
	prompt(inputUri: URI, context: IChatHarnessSwitchFeedbackSurveyContext): void;

	/** Whether the input asks the question of the survey, which ends once it is answered or dismissed. */
	isAsking(inputUri: URI): boolean;
}

export class ChatHarnessSwitchFeedbackSurveyService extends Disposable implements IChatHarnessSwitchFeedbackSurveyService {

	declare readonly _serviceBrand: undefined;

	private state: IChatHarnessSwitchFeedbackSurveyState | undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IStorageService private readonly storageService: IStorageService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
	) {
		super();
		this._register(this.chatWidgetService.onDidRemoveWidget(widget => {
			if (this.state?.input === widget.inputPart || this.state?.input === widget.input) {
				this.state = undefined;
				this._onDidChange.fire();
			}
		}));
	}

	isAsking(inputUri: URI): boolean {
		return this.isAskingAnywhere() && isEqual(this.state?.input.inputUri, inputUri);
	}

	/** Whether an input of the window still asks the question. Only one does at a time. */
	private isAskingAnywhere(): boolean {
		return !!this.state && !this.state.submitted;
	}

	prompt(inputUri: URI, context: IChatHarnessSwitchFeedbackSurveyContext): void {
		if (!this.configurationService.getValue<boolean>(ChatConfiguration.HarnessSwitchFeedbackSurveyEnabled) || !this.isFeedbackUiEnabled()) {
			return;
		}

		const widget = this.chatWidgetService.getWidgetByInputUri(inputUri);
		if (!widget || this.isAskingAnywhere() || !this.isDue()) {
			return;
		}
		// An answered survey leaves its acknowledgement until the user closes it. The next question takes its place.
		const answered = this.state;
		this.state = undefined;
		answered?.input.clearQuestionCarousel(undefined, answered.carouselKey);

		const instanceId = generateUuid();
		const carouselKey = `chat.harnessSwitchFeedbackSurvey.${instanceId}`;
		const state: IChatHarnessSwitchFeedbackSurveyState = {
			instanceId,
			input: widget.input,
			carouselKey,
			dimensions: context,
			submitted: false,
		};
		const carousel: IChatQuestionCarousel = {
			kind: 'questionCarousel',
			resolveId: carouselKey,
			allowSkip: true,
			questions: this.getQuestions(),
		};
		this.state = state;

		const part = widget.input.renderQuestionCarousel(carousel, undefined, {
			shouldAutoFocus: true,
			shouldAutoSelectFirstOption: false,
			dismissLabel: localize('chat.harnessSwitchFeedbackSurvey.dismiss', "Dismiss Survey"),
			submissionAcknowledgement: {
				message: localize('chat.harnessSwitchFeedbackSurvey.acknowledgement', "Thanks, your feedback has been recorded."),
				description: new MarkdownString(localize('chat.harnessSwitchFeedbackSurvey.feedbackLink', "Have specific feedback? [Share it on GitHub]({0}).", 'https://github.com/microsoft/vscode/issues')),
				dismissLabel: localize('chat.harnessSwitchFeedbackSurvey.dismissAcknowledgement', "Dismiss Feedback Acknowledgement"),
				onDidDismiss: () => this.dismissAcknowledgement(instanceId),
			},
			onDidDismiss: answers => state.draftAnswers = new Map(answers),
			onSubmit: answers => {
				if (answers) {
					this.submit(instanceId, answers);
				} else {
					this.dismiss(instanceId);
				}
			},
		});
		// An input that shows no questions did not ask.
		if (!part) {
			this.state = undefined;
			return;
		}
		// The input removes the survey with its other questions when it shows another chat, without an answer or a dismissal.
		part.addDisposable(toDisposable(() => this.remove(instanceId)));

		this.storageService.store(PROMPTED_STORAGE_KEY, true, StorageScope.APPLICATION, StorageTarget.USER);
		this.storageService.store(LAST_PROMPTED_STORAGE_KEY, Date.now(), StorageScope.APPLICATION, StorageTarget.USER);
		this.report(state, 'shown');
		this._onDidChange.fire();
	}

	/** Whether the survey may be shown: always to users who have not seen it, then as often as the frequency setting allows. */
	private isDue(): boolean {
		if (!this.storageService.getBoolean(PROMPTED_STORAGE_KEY, StorageScope.APPLICATION, false)) {
			return true;
		}

		logSettingExperimentTrigger(this.telemetryService, ChatConfiguration.HarnessSwitchFeedbackSurveyFrequency);
		switch (this.configurationService.getValue<HarnessSwitchFeedbackSurveyFrequency>(ChatConfiguration.HarnessSwitchFeedbackSurveyFrequency)) {
			case HarnessSwitchFeedbackSurveyFrequency.Always:
				return true;
			case HarnessSwitchFeedbackSurveyFrequency.Weekly:
				return Date.now() - this.storageService.getNumber(LAST_PROMPTED_STORAGE_KEY, StorageScope.APPLICATION, 0) >= WEEK;
			default:
				return false;
		}
	}

	private getQuestions(): IChatQuestion[] {
		return [{
			id: 'reason',
			type: 'singleSelect',
			title: localize('chat.harnessSwitchFeedbackSurvey.reason', "Why did you switch harnesses?"),
			options: [
				{ id: 'preferLocal', label: localize('chat.harnessSwitchFeedbackSurvey.reason.preferLocal', "I prefer the Local experience"), value: 'preferLocal' },
				{ id: 'missingFeature', label: localize('chat.harnessSwitchFeedbackSurvey.reason.missingFeature', "A feature I need was unavailable"), value: 'missingFeature' },
				{ id: 'performance', label: localize('chat.harnessSwitchFeedbackSurvey.reason.performance', "Copilot was too slow"), value: 'performance' },
				{ id: 'reliability', label: localize('chat.harnessSwitchFeedbackSurvey.reason.reliability', "Copilot did not work as expected"), value: 'reliability' },
				{ id: 'other', label: localize('chat.harnessSwitchFeedbackSurvey.reason.other', "Something else"), value: 'other' },
			],
			allowFreeformInput: false,
			required: true,
		}];
	}

	private submit(instanceId: string, answers: ReadonlyMap<string, IChatQuestionAnswerValue>): void {
		const state = this.getState(instanceId);
		if (!state || state.submitted) {
			return;
		}

		this.reportAnswers(state, answers);
		this.report(state, 'submitted');
		state.submitted = true;
		this._onDidChange.fire();
	}

	private dismiss(instanceId: string): void {
		const state = this.getState(instanceId);
		if (!state || state.submitted) {
			return;
		}

		if (state.draftAnswers) {
			this.reportAnswers(state, state.draftAnswers);
		}
		this.report(state, 'dismissed');
		this.finish(state);
	}

	/** The survey left its input without the user closing it, so nobody answers it anymore. */
	private remove(instanceId: string): void {
		if (this.getState(instanceId)) {
			this.state = undefined;
			this._onDidChange.fire();
		}
	}

	private dismissAcknowledgement(instanceId: string): void {
		const state = this.getState(instanceId);
		if (state?.submitted) {
			this.finish(state);
		}
	}

	private reportAnswers(state: IChatHarnessSwitchFeedbackSurveyState, answers: ReadonlyMap<string, IChatQuestionAnswerValue>): void {
		const reason = answers.get('reason');
		const reasonAnswer = typeof reason === 'object' && reason !== null && hasKey(reason, { selectedValue: true }) ? reason as IChatSingleSelectAnswer : undefined;
		const answerId = reasonAnswer?.selectedValue;
		if (answerId && REASON_IDS.has(answerId) && answerId !== state.reportedReason) {
			state.reportedReason = answerId;
			this.report(state, 'step', { stepId: 'reason', stepIndex: 0, answerId });
		}
	}

	private finish(state: IChatHarnessSwitchFeedbackSurveyState): void {
		this.state = undefined;
		this._onDidChange.fire();
		queueMicrotask(() => {
			state.input.clearQuestionCarousel(undefined, state.carouselKey);
			state.input.focus();
		});
	}

	private getState(instanceId: string): IChatHarnessSwitchFeedbackSurveyState | undefined {
		return this.state?.instanceId === instanceId ? this.state : undefined;
	}

	private isFeedbackUiEnabled(): boolean {
		return this.configurationService.getValue<boolean>(FEEDBACK_ENABLED_CONFIG) !== false
			&& telemetryLevelEnabled(this.telemetryService, TelemetryLevel.USAGE);
	}

	private report(
		state: IChatHarnessSwitchFeedbackSurveyState,
		kind: ChatHarnessSwitchFeedbackSurveyEvent['kind'],
		details: Partial<Pick<ChatHarnessSwitchFeedbackSurveyEvent, 'stepId' | 'stepIndex' | 'answerId'>> = {},
	): void {
		if (!this.isFeedbackUiEnabled()) {
			return;
		}

		this.telemetryService.publicLog2<ChatHarnessSwitchFeedbackSurveyEvent, ChatHarnessSwitchFeedbackSurveyClassification>('chatHarnessSwitchFeedbackSurvey', {
			kind,
			surveyId: SURVEY_ID,
			surveyInstanceId: state.instanceId,
			stepCount: STEP_COUNT,
			stepId: details.stepId,
			stepIndex: details.stepIndex,
			answerId: details.answerId,
			mode: state.dimensions.mode,
			surface: state.dimensions.surface,
			chatSessionId: state.dimensions.chatSessionId,
			sessionType: state.dimensions.sessionType,
			harness: state.dimensions.harness,
			fromHarness: 'copilot',
			toHarness: 'local',
		});
	}
}
