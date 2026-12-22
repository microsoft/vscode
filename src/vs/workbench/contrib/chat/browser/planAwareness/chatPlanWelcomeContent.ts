/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { language } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { isCopilotAgentHostSessionType } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import { COPILOT_VENDOR_ID } from '../../common/languageModels.js';
import { getPlanListParts, getPlanModelFact, IPlanFact, IPlanFactChoices, IPlanSummary, isPickableCopilotModel } from '../../common/planAwareness/chatPlanAwareness.js';
import { IChatWidget } from '../chat.js';

let welcomeCount = 0;

export function createPlanWelcome(container: HTMLElement) {
	const titleId = `chat-plan-welcome-title-${++welcomeCount}`;
	const element = dom.append(container, dom.$('.chat-plan-welcome', { role: 'region', 'aria-labelledby': titleId }));
	dom.append(element, dom.$('.chat-plan-welcome-icon', { 'aria-hidden': 'true' })).classList.add(...ThemeIcon.asClassNameArray(Codicon.copilot));
	const title = dom.append(element, dom.$('.chat-plan-welcome-title', { id: titleId }));
	return { element, title };
}

/** A longer display name does not fit a fact, so the login stands for the organization instead. */
const MAX_ORGANIZATION_NAME_LENGTH = 40;

export function getPlanOrganizationName(org: { readonly name?: string | null; readonly login: string }): string {
	const name = org.name?.trim();
	return name && name.length <= MAX_ORGANIZATION_NAME_LENGTH ? name : org.login;
}

export function appendPlanFactRow(list: HTMLElement): HTMLElement {
	const item = dom.append(list, dom.$('li'));
	dom.append(dom.append(item, dom.$('span.chat-plan-welcome-check', { 'aria-hidden': 'true' })), dom.$('span')).classList.add(...ThemeIcon.asClassNameArray(Codicon.check));
	return dom.append(item, dom.$('span'));
}

export function appendPlanFact(list: HTMLElement, fact: IPlanFact, store: DisposableStore, onSelect: (name: string) => void) {
	const container = appendPlanFactRow(list);
	const before = dom.append(container, document.createTextNode(fact.before));
	const emphasis = dom.append(container, dom.$('strong'));
	const buttons = fact.choices ? appendPlanChoices(emphasis, fact.choices, store, onSelect) : [];
	const after = dom.append(container, document.createTextNode(fact.after));
	return { before, emphasis, after, buttons };
}

function appendPlanChoices(container: HTMLElement, choices: IPlanFactChoices, store: DisposableStore, onSelect: (name: string) => void): HTMLElement[] {
	const buttons: HTMLElement[] = [];
	// Keep Chat's Edit Request keybinding from consuming Enter before the native button activates.
	store.add(dom.addDisposableListener(container, dom.EventType.KEY_DOWN, event => {
		if (dom.isHTMLButtonElement(event.target) && new StandardKeyboardEvent(event).equals(KeyCode.Enter)) {
			event.stopPropagation();
		}
	}));
	for (const part of getPlanListParts(choices.names, language, choices.listType)) {
		if (!part.isItem) {
			dom.append(container, document.createTextNode(part.value));
			continue;
		}
		const name = part.value;
		const button = dom.append(container, dom.$('button.chat-plan-welcome-choice', {
			type: 'button',
			'aria-label': choices.kind === 'model'
				? localize('planAwareness.welcome.model', "Use {0}", name)
				: localize('planAwareness.welcome.harness', "Use the {0} harness", name),
		}, name));
		store.add(dom.addDisposableListener(button, dom.EventType.CLICK, () => onSelect(name)));
		buttons.push(button);
	}
	return buttons;
}

function getChatModels(widget: IChatWidget) {
	return widget.input.availableLanguageModels.filter(({ metadata }) => {
		const copilotHost = metadata.vendor === metadata.targetChatSessionType && isCopilotAgentHostSessionType(metadata.vendor);
		return isPickableCopilotModel(metadata, copilotHost ? undefined : COPILOT_VENDOR_ID);
	});
}

export function getChatPlanModelFact(widget: IChatWidget, plan: IPlanSummary): IPlanFact | undefined {
	const available = getChatModels(widget);
	const models = plan.models.filter((_, index) => available.some(model => model.metadata.id === plan.modelIds[index]));
	return models.length ? getPlanModelFact({ ...plan, models, hasMoreModels: available.length > models.length }, language) : undefined;
}

/** Recheck the session's selectable models because the picker may have changed since rendering. */
export function usePlanModel(widget: IChatWidget, plan: IPlanSummary, name: string): void {
	const control = widget.input.getModelPickerControl();
	if (!control) {
		widget.input.openModelPicker();
		return;
	}
	const id = plan.modelIds[plan.models.indexOf(name)];
	const model = id ? getChatModels(widget).find(model => model.metadata.id === id) : undefined;
	if (model) {
		control.select(model.identifier);
	}
	control.open({ initialFocusItemId: model?.identifier });
}
