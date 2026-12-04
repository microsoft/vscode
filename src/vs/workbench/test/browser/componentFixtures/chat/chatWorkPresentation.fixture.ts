/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { Event } from '../../../../../base/common/event.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { parseWorkPresentation, toWorkPresentationDecisionsMessage } from '../../../../../platform/agentHost/common/workPresentation.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IChatWidgetService } from '../../../../contrib/chat/browser/chat.js';
import { EditorPool } from '../../../../contrib/chat/browser/widget/chatContentParts/chatContentCodePools.js';
import { IChatContentPartRenderContext, InlineTextModelCollection } from '../../../../contrib/chat/browser/widget/chatContentParts/chatContentParts.js';
import { IChatOutputPartStateCache, IOutputPartState } from '../../../../contrib/chat/browser/widget/chatContentParts/chatOutputPartStateCache.js';
import { chatWorkPresentationRenderer } from '../../../../contrib/chat/browser/widget/chatContentParts/workPresentation/chatWorkPresentationPart.js';
import { IChatService } from '../../../../contrib/chat/common/chatService/chatService.js';
import { IChatModel, IChatRequestModel } from '../../../../contrib/chat/common/model/chatModel.js';
import { IChatResponseViewModel } from '../../../../contrib/chat/common/model/chatViewModel.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup } from '../fixtureUtils.js';

import '../../../../contrib/chat/browser/widget/media/chat.css';

const sessionResource = URI.parse('agent-host-copilotcli:/fixture-session');

const fix = JSON.stringify({
	kind: 'fix',
	title: 'Undo restores every cursor of a multi-cursor edit',
	problem: 'Undo after a multi-cursor edit left a single cursor at the end of the file.',
	solution: 'Undo now puts every cursor back where it was before the edit.',
	metrics: [{ label: 'Undo tests', before: '3 failing', after: 'All passing', tone: 'positive' }],
	openItems: [
		{ title: 'Also restore the selection direction?', options: [{ label: 'Restore', prompt: 'Restore the selection direction too.' }, { label: 'Leave', prompt: 'Leave the selection direction as it is.' }] },
		{ title: 'Add a setting to turn this off?', options: [{ label: 'Add Setting', prompt: 'Add a setting to turn this off.' }, { label: 'No Setting', prompt: 'Do not add a setting.' }] },
	],
	changes: ['Undo stops record every cursor', 'Redo reapplies them in order'],
	actions: [
		{ label: 'Create PR', prompt: 'Create a pull request.', primary: true },
		{ label: 'Create Draft PR', prompt: 'Create a draft pull request.' },
	],
});

const variants = JSON.stringify({
	kind: 'variants',
	title: 'Two toolbar designs',
	solution: 'Built both designs so you can compare them.',
	variants: [
		{ id: 'A', title: 'Inline', summary: 'The buttons sit next to the input.' },
		{ id: 'B', title: 'Floating', summary: 'The buttons float above the input and take less room.' },
	],
	actions: [{ label: 'Keep Both', prompt: 'Keep both designs behind a setting.' }],
});

/** Renders a presentation in a response, after which the user sent {@link next} as their next request, if any. */
function renderPresentation({ container, disposableStore, theme }: ComponentFixtureContext, source: string, next?: string): void {
	const requests = [upcastPartial<IChatRequestModel>({ id: 'presented', message: { text: 'Fix undo', parts: [] } })];
	if (next !== undefined) {
		requests.push(upcastPartial<IChatRequestModel>({ id: 'next', message: { text: next, parts: [] } }));
	}
	const states = new Map<string, IOutputPartState>();
	const instantiationService = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: reg => {
			reg.defineInstance(IChatService, new class extends mock<IChatService>() {
				override getSession() { return upcastPartial<IChatModel>({ getRequests: () => requests, onDidChange: Event.None }); }
			}());
			reg.defineInstance(IChatWidgetService, new class extends mock<IChatWidgetService>() {
				override getWidgetBySessionResource() { return undefined; }
			}());
			reg.defineInstance(IChatOutputPartStateCache, new class extends mock<IChatOutputPartStateCache>() {
				override get(key: string) { return states.get(key); }
				override set(key: string, state: IOutputPartState) { states.set(key, state); }
			}());
			reg.defineInstance(IContextMenuService, new class extends mock<IContextMenuService>() { }());
			reg.defineInstance(ILayoutService, new class extends mock<ILayoutService>() { }());
			reg.defineInstance(IFileService, new class extends mock<IFileService>() { }());
		},
	});

	const element = upcastPartial<IChatResponseViewModel>({ id: 'response', requestId: 'presented', sessionResource, setVote: () => { } });
	const context = upcastPartial<IChatContentPartRenderContext>({
		element,
		inlineTextModels: upcastPartial<InlineTextModelCollection>({}),
		currentWidth: observableValue('currentWidth', 560),
		onDidChangeVisibility: Event.None,
	});
	const part = disposableStore.add(chatWorkPresentationRenderer.createPart(
		instantiationService,
		{ codeBlockIndex: 0, element, text: source, languageId: 'vscode-presentation', chatSessionResource: sessionResource },
		context,
		upcastPartial<EditorPool>({}),
		() => { },
	));

	container.style.width = '560px';
	container.style.padding = '12px';
	container.style.backgroundColor = 'var(--vscode-editor-background)';
	container.classList.add('interactive-session');
	const markdown = dom.$('.rendered-markdown', undefined, dom.$('div', { 'data-code': '0' }, part.element));
	container.appendChild(dom.$('.interactive-item-container.interactive-response', undefined, dom.$('.value', undefined, markdown)));
}

const { presentation: fixPresentation } = parseWorkPresentation(fix);

export default defineThemedFixtureGroup({ path: 'chat/' }, {
	WorkPresentation: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderPresentation(context, fix),
	}),
	WorkPresentationDecisionsSent: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderPresentation(context, fix, toWorkPresentationDecisionsMessage(fixPresentation!, [0, undefined])),
	}),
	WorkPresentationActionChosen: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderPresentation(context, fix, 'Create a draft pull request.'),
	}),
	WorkPresentationVariantChosen: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderPresentation(context, variants, 'Go with variant A (Inline).'),
	}),
});
