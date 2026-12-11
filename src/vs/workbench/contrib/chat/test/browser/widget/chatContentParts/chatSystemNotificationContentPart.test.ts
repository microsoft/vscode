/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, addDisposableListener } from '../../../../../../../base/browser/dom.js';
import { IRenderedMarkdown, renderAsPlaintext, renderMarkdown } from '../../../../../../../base/browser/markdownRenderer.js';
import '../../../../../../../base/browser/ui/codicons/codiconStyles.js';
import { IDelayedHoverOptions, IHoverLifecycleOptions } from '../../../../../../../base/browser/ui/hover/hover.js';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { timeout } from '../../../../../../../base/common/async.js';
import { Event } from '../../../../../../../base/common/event.js';
import { appendEscapedMarkdownInlineCode, IMarkdownString, MarkdownString } from '../../../../../../../base/common/htmlContent.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { agentMergeEnabledNotice, defaultAgentMergeConfiguration } from '../../../../../../../platform/agentHost/common/agentMerge.js';
import { IClipboardService } from '../../../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../../platform/hover/test/browser/nullHoverService.js';
import { IMarkdownRenderer } from '../../../../../../../platform/markdown/browser/markdownRenderer.js';
import { IWorkbenchEnvironmentService } from '../../../../../../services/environment/common/environmentService.js';
import { getIconsStyleSheet } from '../../../../../../../platform/theme/browser/iconsStyleSheet.js';
import '../../../../../../browser/media/style.css';
import { workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { ChatCollapsibleContentPart } from '../../../../browser/widget/chatContentParts/chatCollapsibleContentPart.js';
import { ChatContentMarkdownRenderer } from '../../../../browser/widget/chatContentMarkdownRenderer.js';
import { ChatMarkdownAnchorService, IChatMarkdownAnchorService } from '../../../../browser/widget/chatContentParts/chatMarkdownAnchorService.js';
import { getChatModelRouterDecisionCardFindText } from '../../../../browser/widget/chatContentParts/chatModelRouterDecisionCard.js';
import { ChatSystemNotificationContentPart } from '../../../../browser/widget/chatContentParts/chatSystemNotificationContentPart.js';
import { findMatchRangesInDom } from '../../../../browser/widget/chatFind/chatFindWidget.js';
import { rawMarkdownToString } from '../../../../browser/agentSessions/agentHost/stateToProgressAdapter.js';
import { CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID, ChatConfiguration } from '../../../../common/constants.js';
import { ILanguageModelsService } from '../../../../common/languageModels.js';
import type { IChatModelRouterDecision, IChatModelRouterDecisionRequest, IChatSystemNotificationPart } from '../../../../common/chatService/chatService.js';
import '../../../../browser/widget/media/chat.css';

suite('ChatSystemNotificationContentPart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class TestHoverService extends mock<IHoverService>() {
		target: HTMLElement | undefined;
		content: IDelayedHoverOptions['content'] | undefined;

		override setupDelayedHover(
			target: HTMLElement,
			hoverOptions: (() => IDelayedHoverOptions) | IDelayedHoverOptions,
			_lifecycleOptions?: IHoverLifecycleOptions,
		): IDisposable {
			this.target = target;
			this.content = (typeof hoverOptions === 'function' ? hoverOptions() : hoverOptions).content;
			return Disposable.None;
		}
	}

	test('renders the subagent pill and opens the linked child', async () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IChatMarkdownAnchorService, disposables.add(new ChatMarkdownAnchorService()));
		instantiationService.stub(IHoverService, { ...NullHoverService });
		instantiationService.stub(IWorkbenchEnvironmentService, { isSessionsWindow: true });
		const calls: { command: string; args: unknown[] }[] = [];
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<R>(command: string, ...args: unknown[]): Promise<R | undefined> {
				calls.push({ command, args });
				return undefined;
			}
		}());
		instantiationService.stub(ILanguageModelsService, {
			lookupLanguageModel: () => undefined,
			getLanguageModelIds: () => [],
			onDidChangeLanguageModels: Event.None,
		});
		const renderer = instantiationService.createInstance(ChatContentMarkdownRenderer);
		const chatResource = 'ahp-chat:/22222222-2222-5222-8222-222222222222';
		const parentSessionResource = 'agent-host-copilotcli:/parent';
		const part = disposables.add(instantiationService.createInstance(ChatSystemNotificationContentPart, {
			kind: 'systemNotification',
			content: rawMarkdownToString(`[Review \\[x\\]](${chatResource}) completed\n\n- Unrelated list item`, 'remote-host'),
		}, renderer, { parentSessionResource }));
		const host = mainWindow.document.body.appendChild($('.interactive-session'));
		for (const [name, value] of [
			['--vscode-chat-font-size-body-s', '12px'],
			['--vscode-spacing-size40', '4px'],
			['--vscode-spacing-size60', '6px'],
			['--vscode-strokeThickness', '1px'],
		]) {
			host.style.setProperty(name, value);
		}
		const row = host.appendChild($('.interactive-item-container.interactive-request.system-initiated-request'));
		const value = row.appendChild($('.value'));
		value.appendChild(part.domNode);
		disposables.add(toDisposable(() => host.remove()));
		const pill = part.domNode.querySelector<HTMLElement>('.chat-subagent-pill-widget .chat-subagent-pill-content');
		assert.ok(pill);
		const actions = part.domNode.querySelector<HTMLElement>('.actions-container');
		const item = part.domNode.querySelector<HTMLElement>('.action-item');
		const markdownList = part.domNode.querySelector<HTMLElement>('.rendered-markdown > ul');
		assert.ok(actions && item && markdownList);
		assert.deepStrictEqual({
			title: pill.querySelector('.chat-subagent-pill-label')?.textContent,
			leftOffset: pill.getBoundingClientRect().left - part.domNode.getBoundingClientRect().left,
			toolbarPadding: mainWindow.getComputedStyle(actions).paddingInlineStart,
			itemMargin: mainWindow.getComputedStyle(item).margin,
			listPadding: mainWindow.getComputedStyle(markdownList).paddingInlineStart,
			compact: pill.getBoundingClientRect().height <= 20,
		}, {
			title: 'Review [x]',
			leftOffset: 0,
			toolbarPadding: '0px',
			itemMargin: '0px',
			listPadding: '24px',
			compact: true,
		});
		pill.dispatchEvent(new mainWindow.MouseEvent('click', { bubbles: true }));
		await timeout(0);
		assert.deepStrictEqual(calls, [{
			command: CHAT_OPEN_AGENT_HOST_CHAT_COMMAND_ID,
			args: [{ chatResource, parentSessionResource, title: 'Review [x]' }],
		}]);
	});

	test('renders persistent checked notification content', () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const renderer: IMarkdownRenderer = {
			render: (markdown: IMarkdownString): IRenderedMarkdown => {
				const element = mainWindow.document.createElement('div');
				element.textContent = renderAsPlaintext(markdown);
				return { element, dispose: () => { } };
			},
		};
		const part = disposables.add(instantiationService.createInstance(
			ChatSystemNotificationContentPart,
			{ kind: 'systemNotification', content: new MarkdownString('Background command completed') },
			renderer,
			undefined,
		));
		const inlineTimingPart = disposables.add(instantiationService.createInstance(
			ChatSystemNotificationContentPart,
			{ kind: 'systemNotification', content: new MarkdownString('Agent Merge started'), icon: Codicon.gitMerge, renderInlineTiming: true },
			renderer,
			undefined,
		));

		assert.deepStrictEqual({
			text: part.domNode.textContent,
			hasCheck: !!part.domNode.querySelector('.codicon-check-compact'),
			sameContent: part.hasSameContent({ kind: 'systemNotification', content: new MarkdownString('Background command completed') }),
			differentContent: part.hasSameContent({ kind: 'systemNotification', content: new MarkdownString('Different') }),
			inlineTiming: {
				isLayout: inlineTimingPart.domNode.classList.contains('chat-system-notification-layout'),
				hasMergeIcon: !!inlineTimingPart.domNode.querySelector('.codicon-git-merge'),
				hasTimingContainer: inlineTimingPart.inlineTimingContainer?.classList.contains('chat-system-notification-timing'),
				sameContent: inlineTimingPart.hasSameContent({ kind: 'systemNotification', content: new MarkdownString('Agent Merge started'), icon: Codicon.gitMerge, renderInlineTiming: true }),
				differentPresentation: inlineTimingPart.hasSameContent({ kind: 'systemNotification', content: new MarkdownString('Agent Merge started'), icon: Codicon.gitMerge }),
			},
		}, {
			text: 'Background command completed',
			hasCheck: true,
			sameContent: true,
			differentContent: false,
			inlineTiming: {
				isLayout: true,
				hasMergeIcon: true,
				hasTimingContainer: true,
				sameContent: true,
				differentPresentation: false,
			},
		});
	});

	test('renders a workflow introduction with a quiet title and always-visible explanation', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const renderer: IMarkdownRenderer = { render: markdown => renderMarkdown(markdown) };
		const notification = {
			kind: 'systemNotification', presentation: 'workflow',
			content: new MarkdownString('Selected Single workflow\n\nUsing Single: one solver will work on your request.\n\nMain pass'),
		} as const;
		const part = store.add(instantiationService.createInstance(ChatSystemNotificationContentPart, notification, renderer, undefined));
		assert.deepStrictEqual({
			title: part.domNode.querySelector('.chat-system-notification-workflow-title')?.textContent?.trim(),
			body: [...part.domNode.querySelectorAll('.chat-system-notification-workflow-body > p')].map(p => p.textContent),
			collapsed: part.domNode.classList.contains('collapsed'),
			buttons: part.domNode.querySelectorAll('button, .monaco-button').length,
			icons: part.domNode.querySelectorAll('.codicon').length,
			same: part.hasSameContent(notification),
			differentPresentation: part.hasSameContent({ ...notification, presentation: undefined }),
		}, {
			title: 'Selected Single workflow', body: ['Using Single: one solver will work on your request.', 'Main pass'],
			collapsed: false, buttons: 0, icons: 0, same: true, differentPresentation: false,
		});
	});

	test('draws a model router decision as one card: the model and why, each route\'s match, two folds and the actions', () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const calls: string[] = [];
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<R>(command: string, ...args: unknown[]): Promise<R | undefined> {
				calls.push(`${command} ${JSON.stringify(args)}`);
				return undefined;
			}
		}());
		const renderer: IMarkdownRenderer = { render: markdown => renderMarkdown(markdown) };
		const decision: IChatModelRouterDecision = {
			title: 'Switched to Haiku', effort: 'Medium', reason: new MarkdownString('It matches the **quick** route.'),
			routes: [{ route: 'quick', model: 'Haiku', percent: 90 }, { route: 'feature', model: 'Opus', percent: 0 }, { route: 'write', model: 'Sonnet', percent: 0 }],
			usedRoute: 'quick', previousRoute: 'feature', matchDecided: true,
			details: new MarkdownString('Decided by decider in 1s.'), detailsTitle: 'What the router was sent',
			primaryCommand: { id: 'tune', title: '$(sparkle) Tune with AI', tooltip: 'Tune with AI: start a chat', arguments: ['target'] },
			commands: [{ id: 'edit', title: '$(edit) Edit Manually', tooltip: 'Edit Manually: open it', arguments: ['target'] }],
		};
		const notification: IChatSystemNotificationPart = { kind: 'systemNotification', presentation: 'modelRouterDecision', alwaysVisible: true, content: new MarkdownString('Switched to Haiku'), modelRouterDecision: decision };
		const part = disposables.add(instantiationService.createInstance(ChatSystemNotificationContentPart, notification, renderer, { commandsEnabled: true }));
		// A restored response, which can come from an imported file, is drawn without a say on its commands.
		const restored = disposables.add(instantiationService.createInstance(ChatSystemNotificationContentPart, notification, renderer, undefined));
		const card = part.domNode;
		const text = (selector: string) => [...card.querySelectorAll(selector)].map(element => element.textContent);
		const rows = (list: Element) => [...list.querySelectorAll('[role="listitem"]')].map(row => [...row.children].map(cell => cell.classList.contains('chat-model-router-decision-card-route-track') ? (cell.firstElementChild as HTMLElement).style.width : cell.textContent).join(' | '));
		const lists = [...card.querySelectorAll('[role="list"]')];
		const folds = [...card.querySelectorAll<HTMLElement>('.chat-system-notification-disclosure')];
		const buttons = [...card.querySelectorAll<HTMLElement>('.chat-model-router-decision-card-footer .monaco-button')];
		const restoredButtons = [...restored.domNode.querySelectorAll<HTMLElement>('.chat-model-router-decision-card-footer .monaco-button')];
		const before = folds.map(fold => fold.classList.contains('collapsed'));
		folds[0].querySelector<HTMLElement>('.chat-system-notification-disclosure-header')!.click();
		buttons.forEach(button => button.click());
		const enabledCalls = [...calls];
		restoredButtons.forEach(button => button.click());
		// Find counts in what it indexes for the card what it then finds in the card: the heading, the reason
		// and the shown routes, and not what is folded, though the first fold is open, or the actions.
		const findText = getChatModelRouterDecisionCardFindText(decision, markdown => renderAsPlaintext(markdown, { omitMarkdownSyntax: true }));
		const found = (query: string) => `${query}: ${[...findText.matchAll(new RegExp(query, 'g'))].length} indexed, ${findMatchRangesInDom(card, new RegExp(query, 'g'), 100).length} in the card`;
		assert.deepStrictEqual({
			label: `${card.getAttribute('role')}: ${card.getAttribute('aria-label')}`,
			heading: text('.chat-model-router-decision-card-heading > *'),
			reason: text('.chat-model-router-decision-card-reason'),
			// The route that matched and the one the chat was on are shown; the rest are under the first fold.
			shown: lists.map(list => [list.getAttribute('aria-label'), ...rows(list)]),
			folds: folds.map(fold => fold.querySelector('.chat-system-notification-disclosure-header')?.textContent),
			before,
			after: folds.map(fold => fold.classList.contains('collapsed')),
			details: text('.chat-system-notification-disclosure-body > p'),
			prompt: text('.chat-model-router-decision-card-prompt'),
			// The action that uses AI leads; a button is named by its tooltip.
			buttons: buttons.map(button => `${button.textContent} / ${button.getAttribute('aria-label')} / ${button.classList.contains('secondary') ? 'secondary' : 'primary'}`),
			calls: enabledCalls,
			restoredButtons: restoredButtons.map(button => `${button.textContent} / ${button.getAttribute('aria-label')} / ${button.getAttribute('aria-disabled')}`),
			restoredCalls: calls.slice(enabledCalls.length),
			findText,
			found: ['Haiku', 'quick', 'e', 'Sonnet', 'Router', '\\bquick\\b'].map(found),
			keptVisible: part.keepVisible,
			same: part.hasSameContent(notification),
			otherDecision: part.hasSameContent({ ...notification, modelRouterDecision: { ...decision, usedRoute: 'feature' } }),
		}, {
			label: 'group: Routing decision: Switched to Haiku',
			heading: ['Switched to Haiku', 'Medium effort'],
			reason: ['It matches the quick route.'],
			shown: [
				['How well each route matched', 'quick | Haiku | 90% | 90% | Used', 'feature | Opus | 0% | 0% | Was here'],
				['1 other route didn\'t match', 'write | Sonnet | 0% | 0% | '],
			],
			folds: ['1 other route didn\'t match', 'What the router was sent'],
			before: [true, true],
			after: [false, true],
			details: ['Decided by decider in 1s.'],
			prompt: ['Not what you wanted?'],
			buttons: ['Tune with AI / Tune with AI: start a chat / primary', 'Edit Manually / Edit Manually: open it / secondary'],
			calls: ['tune ["target"]', 'edit ["target"]'],
			restoredButtons: ['Tune with AI / Button not available in restored chat / true', 'Edit Manually / Button not available in restored chat / true'],
			restoredCalls: [],
			findText: 'Switched to Haiku\nMedium effort\nIt matches the quick route.\nHow well each route matched\nquick\nHaiku\n90%\nUsed\nfeature\nOpus\n0%\nWas here',
			found: ['Haiku: 2 indexed, 2 in the card', 'quick: 2 indexed, 2 in the card', 'e: 15 indexed, 15 in the card', 'Sonnet: 0 indexed, 0 in the card', 'Router: 0 indexed, 0 in the card', '\\bquick\\b: 2 indexed, 2 in the card'],
			keptVisible: true,
			same: true,
			otherDecision: false,
		});
	});

	test('a model router decision that carried on has grey bars under a line that says why, and no actions without commands', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const renderer: IMarkdownRenderer = { render: markdown => renderMarkdown(markdown) };
		const part = store.add(instantiationService.createInstance(ChatSystemNotificationContentPart, {
			kind: 'systemNotification', presentation: 'modelRouterDecision', content: new MarkdownString('Stayed on Opus'),
			modelRouterDecision: { title: 'Stayed on Opus', reason: new MarkdownString('It continues the work.'), routes: [{ route: 'write', percent: 100 }, { route: 'bug-fix', percent: 0 }], usedRoute: 'bug-fix', matchDecided: false, commands: [] },
		}, renderer, undefined));
		assert.deepStrictEqual({
			heading: [...part.domNode.querySelectorAll('.chat-model-router-decision-card-heading > *')].map(element => element.textContent),
			label: part.domNode.querySelector('.chat-model-router-decision-card-label')?.textContent,
			unused: part.domNode.querySelector('[role="list"]')?.classList.contains('unused'),
			rows: part.domNode.querySelectorAll('[role="listitem"]').length,
			folds: part.domNode.querySelectorAll('.chat-system-notification-disclosure').length,
			footer: part.domNode.querySelectorAll('.chat-model-router-decision-card-footer').length,
		}, {
			heading: ['Stayed on Opus'],
			label: 'How well each route matched the message on its own. Not used, because the message continues earlier work.',
			unused: true, rows: 2, folds: 0, footer: 0,
		});
	});

	test('a model router decision shows the request to the decision model in its parts, with what the router\'s file says in it once', async () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const copied: string[] = [];
		instantiationService.stub(IClipboardService, new class extends mock<IClipboardService>() {
			override async writeText(text: string): Promise<void> { copied.push(text); }
		}());
		const renderer: IMarkdownRenderer = { render: markdown => renderMarkdown(markdown) };
		const request: IChatModelRouterDecisionRequest = {
			model: 'decider', durationMs: 785, answered: true, input: '{\n  "request": "rename this"\n}', inputKind: 'json',
			questions: [
				{ name: 'model', title: 'Which route the message fits', kind: 'choice', instructions: [{ kind: 'text', text: 'Pick a model.\n\nThe guidance:\n' }, { kind: 'guidance' }, { kind: 'text', text: '\n\nA follow-up.' }], options: [], routesAreOptions: true },
				{ name: 'effort', kind: 'score', instructions: [{ kind: 'text', text: 'How much effort?\n\n' }, { kind: 'routes' }, { kind: 'text', text: '\n\nThe guidance:\n' }, { kind: 'guidance' }], options: [{ value: 'Low', description: 'A lookup.' }] },
			],
			routes: [{ id: 'quick', description: 'Haiku. Use for: Lookups.' }, { id: 'feature', description: 'Opus. Use for: Building.' }],
			guidance: 'Prefer quick.\nUnless it is big.', routesText: 'Haiku: Lookups.\nOpus: Building.',
		};
		const part = disposables.add(instantiationService.createInstance(ChatSystemNotificationContentPart, {
			kind: 'systemNotification', presentation: 'modelRouterDecision', content: new MarkdownString('Sent to Haiku'),
			modelRouterDecision: { title: 'Sent to Haiku', reason: new MarkdownString('It matched.'), routes: [], usedRoute: 'quick', matchDecided: true, request, details: new MarkdownString('The same as text.'), detailsTitle: 'Request', commands: [] },
		}, renderer, undefined));
		mainWindow.document.body.appendChild(part.domNode);
		disposables.add(toDisposable(() => part.domNode.remove()));
		const view = part.domNode.querySelector<HTMLElement>('.chat-model-router-decision-request')!;
		const folds = [...view.querySelectorAll<HTMLElement>('.chat-system-notification-disclosure')];
		const header = (fold: HTMLElement) => fold.querySelector<HTMLElement>('.chat-system-notification-disclosure-header')!;
		const state = () => folds.map(fold => `${header(fold).textContent}${fold.classList.contains('collapsed') ? '' : ' (open)'}`);
		const before = state();
		part.domNode.querySelector<HTMLElement>('.chat-model-router-decision-card-body > .chat-system-notification-disclosure > .chat-system-notification-disclosure-header')!.click();
		// A question names what it has of the router's file, and that name opens it and takes the focus there.
		const links = [...folds[1].querySelectorAll<HTMLElement>('.chat-model-router-decision-request-link')];
		links[0].click();
		const focused = mainWindow.document.activeElement === header(folds[3]);
		view.querySelector<HTMLElement>('.chat-model-router-decision-request-meta .monaco-button')!.click();
		await timeout(0);
		assert.deepStrictEqual({
			// The request is under the card's last fold, in place of the same as text.
			cardFolds: [...part.domNode.querySelectorAll('.chat-model-router-decision-card-body > .chat-system-notification-disclosure > .chat-system-notification-disclosure-header')].map(element => element.textContent),
			meta: view.querySelector('.chat-model-router-decision-request-meta > span')?.textContent,
			before,
			input: view.querySelector('.chat-model-router-decision-request-input')?.textContent,
			questions: folds.slice(1, 3).map(fold => [...fold.querySelectorAll('.chat-model-router-decision-request-question > *')].map(element => element.classList.contains('chat-model-router-decision-request-instructions') ? [...element.children].map(line => [...line.children].map(piece => piece.classList.contains('monaco-button') ? `[${piece.textContent}]` : piece.textContent).join(' ')) : element.textContent)),
			labels: [...view.querySelectorAll(':scope > .chat-model-router-decision-request-label')].map(element => element.textContent),
			links: links.map(link => link.textContent),
			after: state(),
			focused,
			guidance: folds[3].querySelector('.chat-model-router-decision-request-text')?.textContent,
			routes: [...folds[4].querySelectorAll('[role="listitem"]')].map(row => [...row.children].map(cell => cell.textContent).join(' | ')),
			// The effort question has the routes in other words than the options, which are shown as they were sent.
			routesAsInstructions: folds[5].querySelector('.chat-model-router-decision-request-text')?.textContent,
			// The request is copied as it was sent: each question's instructions whole, and the routes as the options of the question that picks one.
			copied: copied.map(text => JSON.parse(text)),
		}, {
			cardFolds: ['Request to the decision model'],
			meta: 'decider · answered in 785ms',
			before: ['Inputwhat the model read (open)', 'Question 1 · modelWhich route the message fits', 'Question 2 · effort', 'Your guidancesent with questions 1, 2', 'Your routes2 routes, the options of question 1', 'Your routes, as instructionssent with question 2'],
			input: '{\n  "request": "rename this"\n}',
			questions: [
				['Instructions', ['Pick a model.', 'The guidance: [Your guidance]', 'A follow-up.'], 'Options', '[Your routes]each with its model and when to use it'.replace('[Your routes]', 'Your routes')],
				['Instructions', ['How much effort?', '[Your routes, as instructions]', 'The guidance: [Your guidance]'], 'Levels', 'LowA lookup.'],
			],
			labels: ['From your router'],
			links: ['Your guidance', 'Your routes'],
			after: ['Inputwhat the model read (open)', 'Question 1 · modelWhich route the message fits', 'Question 2 · effort', 'Your guidancesent with questions 1, 2 (open)', 'Your routes2 routes, the options of question 1', 'Your routes, as instructionssent with question 2'],
			focused: true,
			guidance: 'Prefer quick.\nUnless it is big.',
			routes: ['quick | Haiku. Use for: Lookups.', 'feature | Opus. Use for: Building.'],
			routesAsInstructions: 'Haiku: Lookups.\nOpus: Building.',
			copied: [{
				model: 'decider',
				context: { kind: 'json', value: { request: 'rename this' } },
				questions: [
					{ kind: 'choice', name: 'model', instructions: 'Pick a model.\n\nThe guidance:\nPrefer quick.\nUnless it is big.\n\nA follow-up.', options: [{ value: 'quick', description: 'Haiku. Use for: Lookups.' }, { value: 'feature', description: 'Opus. Use for: Building.' }] },
					{ kind: 'score', name: 'effort', instructions: 'How much effort?\n\nHaiku: Lookups.\nOpus: Building.\n\nThe guidance:\nPrefer quick.\nUnless it is big.', levels: [{ label: 'Low', description: 'A lookup.' }] },
				],
			}],
		});
	});

	test('older workflow records without an explanation still render their title', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const renderer: IMarkdownRenderer = { render: markdown => renderMarkdown(markdown) };
		const part = store.add(instantiationService.createInstance(ChatSystemNotificationContentPart, {
			kind: 'systemNotification', presentation: 'workflow', content: new MarkdownString('Selected Single workflow'),
		}, renderer, undefined));
		assert.deepStrictEqual({
			title: part.domNode.textContent?.trim(),
			body: part.domNode.querySelector('.chat-system-notification-workflow-body'),
		}, { title: 'Selected Single workflow', body: null });
	});

	test('renders background agent titles as code without exposing markdown delimiters', () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const renderer: IMarkdownRenderer = { render: markdown => renderMarkdown(markdown) };
		const names = ['Renderer reviewer', 'Review `permissions`', '[Renderer](command:unused)'];
		const rendered = names.map(name => {
			const content = new MarkdownString(`Background agent ${appendEscapedMarkdownInlineCode(name)} is complete`);
			const part = disposables.add(instantiationService.createInstance(ChatSystemNotificationContentPart, { kind: 'systemNotification', content }, renderer, undefined));
			return {
				titles: [...part.domNode.querySelectorAll('code')].map(code => code.textContent),
				text: part.domNode.textContent,
				plaintext: renderAsPlaintext(content),
				links: part.domNode.querySelectorAll('a').length,
			};
		});

		assert.deepStrictEqual(rendered, names.map(name => ({
			titles: [name],
			text: `Background agent ${name} is complete`,
			plaintext: `Background agent ${name} is complete`,
			links: 0,
		})));
	});

	test('renders collapsible notification details with accessible mouse and keyboard controls', () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const renderedValues: string[] = [];
		const renderer: IMarkdownRenderer = {
			render: (markdown: IMarkdownString): IRenderedMarkdown => {
				renderedValues.push(markdown.value);
				const element = mainWindow.document.createElement('div');
				element.textContent = renderAsPlaintext(markdown);
				return { element, dispose: () => { } };
			},
		};
		const notification = {
			kind: 'systemNotification' as const,
			content: new MarkdownString('Agent Merge is on for `feature`.\n\n- It will fix failing CI checks.\n- It will address review comments.'),
			icon: Codicon.gitMerge,
			collapsible: true,
		};
		const part = disposables.add(instantiationService.createInstance(
			ChatSystemNotificationContentPart,
			notification,
			renderer,
			undefined,
		));
		const header = part.domNode.querySelector<HTMLElement>('.chat-system-notification-disclosure-header')!;
		const details = part.domNode.querySelector<HTMLElement>('.chat-system-notification-disclosure-body')!;
		let toggleEventCount = 0;
		disposables.add(addDisposableListener(part.domNode, ChatCollapsibleContentPart.userToggleEvent, () => toggleEventCount++));

		assert.deepStrictEqual({
			renderedValues,
			collapsed: part.domNode.classList.contains('collapsed'),
			expanded: header.ariaExpanded,
			label: header.ariaLabel,
			tabIndex: header.tabIndex,
			role: header.getAttribute('role'),
			summary: part.domNode.querySelector('.chat-system-notification-disclosure-summary')?.textContent,
			details: details.textContent,
			iconsAreDecorative: [...part.domNode.querySelectorAll('.codicon')].every(icon => icon.getAttribute('aria-hidden') === 'true'),
			hasMergeIcon: !!part.domNode.querySelector('.codicon-git-merge'),
			hasChevron: !!part.domNode.querySelector('.chat-collapsible-hover-chevron'),
			toggleEventCount,
		}, {
			renderedValues: [
				'Agent Merge is on for `feature`.',
				'- It will fix failing CI checks.\n- It will address review comments.',
			],
			collapsed: true,
			expanded: 'false',
			label: 'Show details for Agent Merge is on for feature.',
			tabIndex: 0,
			role: 'button',
			summary: 'Agent Merge is on for feature.',
			details: 'It will fix failing CI checks.\n\nIt will address review comments.',
			iconsAreDecorative: true,
			hasMergeIcon: true,
			hasChevron: true,
			toggleEventCount: 0,
		});

		header.click();
		assert.deepStrictEqual({
			collapsed: part.domNode.classList.contains('collapsed'),
			expanded: header.ariaExpanded,
			label: header.ariaLabel,
			toggleEventCount,
		}, {
			collapsed: false,
			expanded: 'true',
			label: 'Hide details for Agent Merge is on for feature.',
			toggleEventCount: 1,
		});

		const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
		Object.defineProperty(enterEvent, 'keyCode', { get: () => 13 });
		header.dispatchEvent(enterEvent);
		assert.deepStrictEqual({
			collapsed: part.domNode.classList.contains('collapsed'),
			expanded: header.ariaExpanded,
			toggleEventCount,
		}, {
			collapsed: true,
			expanded: 'false',
			toggleEventCount: 2,
		});
	});

	for (const icon of [Codicon.gitPullRequest, Codicon.gitMerge, Codicon.check]) {
		test(`aligns the ${icon.id} notice icon with the first rendered line of a wrapped summary`, () => {
			const instantiationService = workbenchInstantiationService(undefined, store);
			const renderer: IMarkdownRenderer = { render: markdown => renderMarkdown(markdown) };
			const container = $('.interactive-item-container.show-checkmarks');
			container.style.setProperty('--vscode-codiconFontSize-compact', '12px');
			const iconStyles = $('style');
			iconStyles.textContent = store.add(getIconsStyleSheet(undefined)).getCSS().toString();
			container.appendChild(iconStyles);
			mainWindow.document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));
			const part = store.add(instantiationService.createInstance(
				ChatSystemNotificationContentPart,
				{
					kind: 'systemNotification', icon, collapsible: true, renderInlineTiming: true,
					content: new MarkdownString('Automatically Fix CI is enabled for this pull request and will repair failing checks.\n\n- The agent will fix failing checks and push the repair.'),
				},
				renderer,
				undefined,
			));
			container.appendChild(part.domNode);
			const header = part.domNode.querySelector<HTMLElement>('.chat-system-notification-disclosure-header')!;
			const summary = header.querySelector('.chat-system-notification-disclosure-summary > p')!;
			const leadingIcon = header.querySelector<HTMLElement>('.chat-system-notification-disclosure-icon')!;
			const chevron = header.querySelector<HTMLElement>('.chat-collapsible-hover-chevron')!;
			const range = mainWindow.document.createRange();
			range.selectNodeContents(summary);
			const states = [];
			for (const [fontSize, lineHeight] of [[13, 20], [18, 28]]) {
				container.style.setProperty('--vscode-chat-font-size-body-s', `${fontSize}px`);
				container.style.lineHeight = `${lineHeight}px`;
				for (const width of [900, 220]) {
					container.style.width = `${width}px`;
					for (const expanded of [false, true]) {
						if (header.ariaExpanded !== String(expanded)) {
							header.click();
						}
						const lines = [...range.getClientRects()];
						assert.ok(lines.length);
						const centeredOnFirstLine = (element: HTMLElement) => {
							const bounds = element.getBoundingClientRect();
							const center = bounds.top + bounds.height / 2;
							return bounds.height > 0 && center >= lines[0].top && center <= lines[0].bottom;
						};
						states.push({
							fontSize, width, expanded, wrapped: lines.length > 1,
							iconOnFirstLine: centeredOnFirstLine(leadingIcon),
							chevronOnFirstLine: centeredOnFirstLine(chevron),
						});
					}
				}
			}
			assert.deepStrictEqual(states, [13, 18].flatMap(fontSize =>
				[900, 220].flatMap(width => [false, true].map(expanded => ({
					fontSize, width, expanded, wrapped: width === 220,
					iconOnFirstLine: true, chevronOnFirstLine: true,
				}))),
			));
		});
	}

	test('keeps the disclosure icon and chevron compact under the workbench codicon size', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const renderer: IMarkdownRenderer = { render: markdown => renderMarkdown(markdown) };
		const container = $('.monaco-workbench');
		container.style.setProperty('--vscode-codiconFontSize-compact', '12px');
		mainWindow.document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		const part = store.add(instantiationService.createInstance(
			ChatSystemNotificationContentPart,
			{ kind: 'systemNotification', icon: Codicon.circleSlash, collapsible: true, content: new MarkdownString('Autopilot updated\n\n- Automatically Fix CI disabled') },
			renderer,
			undefined,
		));
		container.appendChild(part.domNode);
		const fontSize = (selector: string) => mainWindow.getComputedStyle(part.domNode.querySelector<HTMLElement>(selector)!).fontSize;

		assert.deepStrictEqual({
			icon: fontSize('.chat-system-notification-disclosure-icon'),
			chevron: fontSize('.chat-collapsible-hover-chevron'),
		}, { icon: '12px', chevron: '12px' });
	});

	test('uses the ordinary compact icon and avoids a disclosure without details', () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const renderer: IMarkdownRenderer = {
			render: (markdown: IMarkdownString): IRenderedMarkdown => {
				const element = mainWindow.document.createElement('div');
				element.textContent = renderAsPlaintext(markdown);
				return { element, dispose: () => { } };
			},
		};
		const withDetails = disposables.add(instantiationService.createInstance(
			ChatSystemNotificationContentPart,
			{ kind: 'systemNotification', content: new MarkdownString('Summary\n\n- Detail'), collapsible: true },
			renderer,
			undefined,
		));
		const withoutDetails = disposables.add(instantiationService.createInstance(
			ChatSystemNotificationContentPart,
			{ kind: 'systemNotification', content: new MarkdownString('Summary\n\n'), collapsible: true },
			renderer,
			undefined,
		));

		assert.deepStrictEqual({
			withDetailsHasCompactCheck: !!withDetails.domNode.querySelector('.chat-system-notification-disclosure-icon.codicon-check-compact'),
			withoutDetailsIsDisclosure: withoutDetails.domNode.classList.contains('chat-system-notification-disclosure'),
			withoutDetailsHasOrdinaryProgress: withoutDetails.domNode.classList.contains('progress-container'),
		}, {
			withDetailsHasCompactCheck: true,
			withoutDetailsIsDisclosure: false,
			withoutDetailsHasOrdinaryProgress: true,
		});
	});

	test('leads the model a notification names with the logo of its provider while model logos are shown', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		const showModelLogos = (value: boolean) => {
			configurationService.setUserConfiguration(ChatConfiguration.ModelLogos, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([ChatConfiguration.ModelLogos]),
				change: { keys: [ChatConfiguration.ModelLogos], overrides: [] },
				affectsConfiguration: key => key === ChatConfiguration.ModelLogos,
			} satisfies IConfigurationChangeEvent);
		};
		const renderer: IMarkdownRenderer = { render: markdown => renderMarkdown(markdown) };
		const notice = (model: { id: string; name: string }) => store.add(instantiationService.createInstance(ChatSystemNotificationContentPart, {
			kind: 'systemNotification',
			// Text from a host renders with non-breaking spaces.
			content: new MarkdownString().appendText(`Copilot Fusion routing failed; continuing with ${model.name}`),
			icon: Codicon.warning,
			collapsible: true,
			model,
		}, renderer, undefined));
		const parts = [notice({ id: 'claude-opus-5.5', name: 'Claude Opus 5.5' }), notice({ id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' })];
		const snapshot = () => parts.map(part => {
			const logo = part.domNode.querySelector('.chat-model-provider-logo');
			return { logo: logo?.className, leads: logo?.nextSibling?.textContent, hidden: logo?.getAttribute('aria-hidden') };
		});
		const off = snapshot();
		showModelLogos(true);
		const on = snapshot();
		showModelLogos(false);

		const none = { logo: undefined, leads: undefined, hidden: undefined };
		assert.deepStrictEqual({ off, on, offAgain: snapshot(), text: parts.map(part => part.domNode.textContent?.replace(/\u00a0/g, ' ')) }, {
			off: [none, none],
			on: [{ logo: 'chat-model-provider-logo codicon codicon-chat-model-provider-claude', leads: 'Claude\u00a0Opus\u00a05.5', hidden: 'true' }, none],
			offAgain: [none, none],
			text: ['Copilot Fusion routing failed; continuing with Claude Opus 5.5', 'Copilot Fusion routing failed; continuing with DeepSeek V4 Pro'],
		});
	});

	for (const [mergePullRequest, summary] of [
		['never', 'Agent Merge is enabled for feature. Monitoring only; automatic merge is off.'],
		['always', 'Agent Merge is enabled for feature. Automatic merge is on.'],
		['ifUnchanged', 'Agent Merge is enabled for feature. Automatic merge is on only while unchanged.'],
	] as const) {
		test(`keeps ${mergePullRequest} merge behavior visible and accessible while details are collapsed`, () => {
			const instantiationService = workbenchInstantiationService(undefined, store);
			const renderer: IMarkdownRenderer = { render: markdown => renderMarkdown(markdown) };
			const part = store.add(instantiationService.createInstance(ChatSystemNotificationContentPart, {
				kind: 'systemNotification',
				content: new MarkdownString(agentMergeEnabledNotice({ branchName: 'feature' }, { ...defaultAgentMergeConfiguration, mergePullRequest })),
				icon: Codicon.gitMerge,
				collapsible: true,
			}, renderer, undefined));
			const header = part.domNode.querySelector<HTMLElement>('.chat-system-notification-disclosure-header')!;

			assert.deepStrictEqual({
				collapsed: part.domNode.classList.contains('collapsed'),
				summary: part.domNode.querySelector('.chat-system-notification-disclosure-summary')?.textContent?.trim(),
				accessibleLabel: header.ariaLabel,
				expanded: header.ariaExpanded,
			}, {
				collapsed: true,
				summary,
				accessibleLabel: `Show details for ${summary}`,
				expanded: 'false',
			});
		});
	}

	test('renders a workspace transition as a named separator', () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const hoverService = new TestHoverService();
		instantiationService.stub(IHoverService, hoverService);
		const renderer: IMarkdownRenderer = {
			render: (markdown: IMarkdownString): IRenderedMarkdown => {
				const element = mainWindow.document.createElement('div');
				element.textContent = renderAsPlaintext(markdown);
				return { element, dispose: () => { } };
			},
		};
		const notification = {
			kind: 'systemNotification' as const,
			content: new MarkdownString('Now working in working'),
			icon: Codicon.worktreeCompact,
			presentation: 'workspaceTransition' as const,
			workspaceName: 'working',
			accessibilityLabel: 'Workspace changed. This session is now working in working using an isolated worktree.',
		};
		const part = disposables.add(instantiationService.createInstance(ChatSystemNotificationContentPart, notification, renderer, undefined));
		part.domNode.style.setProperty('--vscode-codiconFontSize-compact', '12px');
		mainWindow.document.body.appendChild(part.domNode);
		disposables.add({ dispose: () => part.domNode.remove() });
		const icon = part.domNode.querySelector<HTMLElement>('.chat-workspace-transition-icon');

		assert.deepStrictEqual({
			text: part.domNode.textContent,
			role: part.domNode.getAttribute('role'),
			orientation: part.domNode.getAttribute('aria-orientation'),
			label: part.domNode.getAttribute('aria-label'),
			lines: part.domNode.querySelectorAll('.chat-workspace-transition-line').length,
			icon: icon?.classList.contains('codicon-worktree-compact'),
			iconHidden: icon?.getAttribute('aria-hidden'),
			iconFontSize: icon && mainWindow.getComputedStyle(icon).fontSize,
			iconVerticalAlign: icon && mainWindow.getComputedStyle(icon).verticalAlign,
			labelParts: [...part.domNode.querySelector('.chat-workspace-transition-label')?.childNodes ?? []].map(node =>
				node.nodeType === Node.TEXT_NODE ? node.textContent : (node as HTMLElement).className
			),
			hoverTargetsLabel: hoverService.target === part.domNode.querySelector('.chat-workspace-transition-label'),
			hoverContent: hoverService.content,
			sameContent: part.hasSameContent(notification),
			differentPresentation: part.hasSameContent({ kind: 'systemNotification', content: notification.content, icon: notification.icon }),
		}, {
			text: 'Now working in working',
			role: 'separator',
			orientation: 'horizontal',
			label: 'Workspace changed. This session is now working in working using an isolated worktree.',
			lines: 2,
			icon: true,
			iconHidden: 'true',
			iconFontSize: '12px',
			iconVerticalAlign: 'text-bottom',
			labelParts: ['Now working in ', 'chat-workspace-transition-icon codicon codicon-worktree-compact', 'working'],
			hoverTargetsLabel: true,
			hoverContent: 'Now working in working',
			sameContent: true,
			differentPresentation: false,
		});
	});
});
