/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isObject } from '../../../../../base/common/types.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { LevelUpOpenSource } from '../../common/levelUp/levelUpEntryPoints.js';
import { ILevelUpAction, ILevelUpTopic } from '../../common/levelUp/levelUpTopics.js';

/** How a topic was reached. */
export const enum LevelUpTopicNavigation {
	/** Shown when the editor opened or was restored. */
	Open = 'open',
	/** Selected in the list of topics. */
	List = 'list',
	Previous = 'previous',
	Next = 'next',
}

export const enum LevelUpActionKind {
	Button = 'button',
	Link = 'link',
}

/** A change of an animation's playback, which the webview of the animation reports. */
export const enum LevelUpAnimationAction {
	Play = 'play',
	Pause = 'pause',
	Restart = 'restart',
	/** The animation played to its end. */
	Finish = 'finish',
}

export const enum LevelUpAnimationInput {
	/** The playback button. */
	Button = 'button',
	/** A click on the animation itself. */
	Illustration = 'illustration',
	/** No input, as when the animation finishes. */
	None = 'none',
}

/** The message that the webview of an animation posts when its playback changes. */
export interface ILevelUpAnimationMessage {
	readonly type: 'levelUpAnimation';
	readonly action: LevelUpAnimationAction;
	readonly input: LevelUpAnimationInput;
}

const OPEN_SOURCES: ReadonlySet<string> = new Set<LevelUpOpenSource>([LevelUpOpenSource.Walkthrough, LevelUpOpenSource.StatusDashboard, LevelUpOpenSource.CopilotWalkthrough, LevelUpOpenSource.Other]);
const ANIMATION_ACTIONS: ReadonlySet<string> = new Set<LevelUpAnimationAction>([LevelUpAnimationAction.Play, LevelUpAnimationAction.Pause, LevelUpAnimationAction.Restart, LevelUpAnimationAction.Finish]);
const ANIMATION_INPUTS: ReadonlySet<string> = new Set<LevelUpAnimationInput>([LevelUpAnimationInput.Button, LevelUpAnimationInput.Illustration, LevelUpAnimationInput.None]);

/** The source of the argument of the command that opens Level Up. Any caller can pass anything, so only known sources are kept. */
export function getLevelUpOpenSource(options: unknown): LevelUpOpenSource {
	const source = isObject(options) ? (options as { readonly source?: unknown }).source : undefined;
	return typeof source === 'string' && OPEN_SOURCES.has(source) ? source as LevelUpOpenSource : LevelUpOpenSource.Other;
}

/** Reads a message from the webview of an animation, which only ever contains known values. */
export function parseLevelUpAnimationMessage(message: unknown): ILevelUpAnimationMessage | undefined {
	if (!isObject(message)) {
		return undefined;
	}
	const { type, action, input } = message as { readonly type?: unknown; readonly action?: unknown; readonly input?: unknown };
	if (type !== 'levelUpAnimation' || typeof action !== 'string' || !ANIMATION_ACTIONS.has(action) || typeof input !== 'string' || !ANIMATION_INPUTS.has(input)) {
		return undefined;
	}
	return { type: 'levelUpAnimation', action: action as LevelUpAnimationAction, input: input as LevelUpAnimationInput };
}

type LevelUpOpenedEvent = {
	source: string;
};

type LevelUpOpenedClassification = {
	owner: 'benibenj';
	comment: 'Tracks how users open Level Up with Copilot, a guide to techniques for working with agents.';
	source: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Where Level Up was opened from: walkthrough (the Welcome page or Open Walkthrough), statusDashboard, copilotWalkthrough (a request to open the Copilot walkthrough, such as Chat: Open Walkthrough or the link in the help of chat) or other (a caller that does not say, such as a keybinding).' };
};

export function logLevelUpOpened(telemetryService: ITelemetryService, source: LevelUpOpenSource): void {
	telemetryService.publicLog2<LevelUpOpenedEvent, LevelUpOpenedClassification>('levelUpOpened', { source });
}

type LevelUpTopicViewedEvent = {
	topicId: string;
	level: string;
	navigation: string;
};

type LevelUpTopicViewedClassification = {
	owner: 'benibenj';
	comment: 'Tracks which topics of Level Up with Copilot users look at, and how they get to them.';
	topicId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The code-defined ID of the topic, such as checkpoints or connectors.' };
	level: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The level of the topic: beginner, intermediate or advanced.' };
	navigation: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'How the topic was reached: open (shown when the editor opened or was restored), list (selected in the list of topics), previous or next (the buttons at the end of a topic).' };
};

export function logLevelUpTopicViewed(telemetryService: ITelemetryService, topic: ILevelUpTopic, navigation: LevelUpTopicNavigation): void {
	telemetryService.publicLog2<LevelUpTopicViewedEvent, LevelUpTopicViewedClassification>('levelUpTopicViewed', { topicId: topic.id, level: topic.level, navigation });
}

type LevelUpActionRunEvent = {
	topicId: string;
	actionId: string;
	kind: string;
	isPrimary: boolean;
	connector?: string;
	suggestedForWorkspace?: boolean;
};

type LevelUpActionRunClassification = {
	owner: 'benibenj';
	comment: 'Tracks which buttons and links of Level Up with Copilot users select, to see which techniques they try.';
	topicId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The code-defined ID of the topic of the button or link.' };
	actionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The code-defined ID of the button or link, such as createInstructions or connect.' };
	kind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether it is a button or a link.' };
	isPrimary: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether it is the primary button of the topic.' };
	connector?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'For a button that connects a connector, the catalog name of that connector, which is one of a fixed list in the code, such as githubcopilotslackmcp.' };
	suggestedForWorkspace?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'For a button that connects a connector, whether it was suggested because the workspace uses the service. Which file or package showed that is not sent.' };
};

export function logLevelUpActionRun(telemetryService: ITelemetryService, topic: ILevelUpTopic, action: ILevelUpAction, kind: LevelUpActionKind, isPrimary: boolean): void {
	telemetryService.publicLog2<LevelUpActionRunEvent, LevelUpActionRunClassification>('levelUpActionRun', {
		topicId: topic.id,
		actionId: action.id,
		kind,
		isPrimary,
		...(action.connector ? { connector: action.connector, suggestedForWorkspace: !!action.suggestedForWorkspace } : {}),
	});
}

type LevelUpAnimationEvent = {
	topicId: string;
	action: string;
	input: string;
};

type LevelUpAnimationClassification = {
	owner: 'benibenj';
	comment: 'Tracks whether users watch the animations of Level Up with Copilot to the end, and how they control them.';
	topicId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The code-defined ID of the topic of the animation.' };
	action: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'What happened: play, pause or restart, or finish when the animation played to its end.' };
	input: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'What the user selected: button (the playback button) or illustration (the animation itself), or none when the animation finished.' };
};

export function logLevelUpAnimation(telemetryService: ITelemetryService, topic: ILevelUpTopic, message: ILevelUpAnimationMessage): void {
	telemetryService.publicLog2<LevelUpAnimationEvent, LevelUpAnimationClassification>('levelUpAnimation', { topicId: topic.id, action: message.action, input: message.input });
}
