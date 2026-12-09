/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import * as dom from '../../../../../base/browser/dom.js';
import { HoverStyle } from '../../../../../base/browser/ui/hover/hover.js';
import { Radio } from '../../../../../base/browser/ui/radio/radio.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextMenuService } from '../../../../../platform/contextview/browser/contextMenuService.js';
import { ContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../platform/hover/test/browser/nullHoverService.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationHandle, INotificationService, IPromptChoice, Severity } from '../../../../../platform/notification/common/notification.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { CreatePullRequestPreferences, ICreatePullRequestPreferences } from '../../../sessions/common/createPullRequestPreferences.js';
import { ISessionPullRequestAgentMergeOptions, ISessionPullRequestChatOptions, ISessionPullRequestCreation, ISessionPullRequestDetails, ISessionPullRequestOptions, SessionPullRequestSignInRequiredError } from '../../../sessions/common/pullRequestCreation.js';
import { CreatePullRequestContextView, CreatePullRequestFormOpeners, ICreatePullRequestFormSnapshot } from '../../browser/createPullRequestContextView.js';
import { CreatePullRequestWidget, ICreatePullRequestWidgetOptions } from '../../browser/createPullRequestWidget.js';
import { SessionsChangesAccessibilityHelp } from '../../browser/sessionsChangesAccessibilityHelp.js';

suite('CreatePullRequestWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	const agentMergeOptions: ISessionPullRequestAgentMergeOptions = {
		addressReviews: false,
		fixCI: true,
		resolveConflicts: false,
		mergePullRequest: 'ifUnchanged',
	};
	const details: ISessionPullRequestDetails = {
		title: 'Improve keyboard navigation',
		description: 'Preserve focus when switching between sessions.',
		branchName: 'fix/keyboard-navigation',
		baseBranchName: 'main',
		repository: 'microsoft/vscode',
		autoMergeAllowed: true,
		mergeMethods: ['SQUASH', 'MERGE', 'REBASE'],
		agentMergeAvailable: true,
		agentMergeOptions,
	};

	function createWidget(creation?: Partial<ISessionPullRequestCreation>, onCancel = () => { }, options: Partial<ICreatePullRequestWidgetOptions> = {}) {
		const submissions: ISessionPullRequestOptions[] = [];
		const hovers: Parameters<IHoverService['setupDelayedHover']>[] = [];
		const { contextMenuService, storage, logService } = createContextView();
		const preferences = new CreatePullRequestPreferences(storage, logService);
		if (options.preferences) {
			preferences.update(options.preferences);
		}
		let created = 0;
		const widget = store.add(new CreatePullRequestWidget({
			creation: {
				operationId: 'create-pr',
				prepareChatRequest: async query => ({ query }),
				prepare: async () => details,
				create: async options => { submissions.push(options); },
				...creation,
			},
			onCancel,
			onCreated: () => created++,
			onDetachedError: error => { throw error; },
			preferences: preferences.read(),
			onDidChangePreferences: change => preferences.update(change),
			...options,
		}, {
			...NullHoverService,
			setupDelayedHover: (...args) => {
				hovers.push(args);
				return toDisposable(() => hovers.splice(hovers.indexOf(args), 1));
			},
		}, contextMenuService));
		dom.append(document.body, widget.domNode);
		store.add(toDisposable(() => widget.domNode.remove()));
		widget.layout();
		return { widget, submissions, hovers, preferences, created: () => created };
	}

	function element<T extends HTMLElement>(widget: CreatePullRequestWidget, selector: string): T {
		const result = widget.domNode.querySelector<T>(selector);
		assert.ok(result, `Expected ${selector}`);
		return result;
	}

	function input(widget: CreatePullRequestWidget, selector: 'input' | 'textarea', value: string): void {
		const field = element<HTMLInputElement>(widget, selector);
		field.value = value;
		field.dispatchEvent(new Event('input', { bubbles: true }));
	}

	function select(widget: CreatePullRequestWidget, text: string): void {
		const option = [...widget.domNode.querySelectorAll<HTMLElement>('[role="radio"]')].find(node => node.textContent === text);
		assert.ok(option, `Expected option ${text}`);
		option.click();
	}

	function submit(widget: CreatePullRequestWidget): void {
		element(widget, '.create-pr-buttons > .monaco-button:last-child').click();
	}

	function loadingState(widget: CreatePullRequestWidget) {
		return {
			spinners: [...widget.domNode.querySelectorAll<HTMLElement>('.create-pr-field-label > .codicon')].map(spinner => ({
				hidden: spinner.hidden,
				decorative: spinner.getAttribute('aria-hidden'),
			})),
			busy: [...widget.domNode.querySelectorAll('input, textarea')].map(input => input.getAttribute('aria-busy')),
			statusHidden: element(widget, '.create-pr-generation').hidden,
			status: element(widget, '[role="status"]').textContent,
		};
	}

	function createContextView(storage = store.add(new InMemoryStorageService())) {
		const host = dom.append(document.body, dom.$('div'));
		store.add(toDisposable(() => host.remove()));
		const anchor = dom.append(host, dom.$('button', undefined, 'Create PR'));
		const onDidLayoutContainer = store.add(new Emitter<{ container: HTMLElement; dimension: dom.Dimension }>());
		const layout = new class extends mock<ILayoutService>() {
			override readonly mainContainer = host;
			override readonly activeContainer = host;
			override readonly onDidLayoutContainer = onDidLayoutContainer.event;
			override getContainer(): HTMLElement { return host; }
		}();
		const contextService = store.add(new ContextViewService(layout));
		const contextKeys = store.add(new ContextKeyService(new TestConfigurationService()));
		const errors: (string | Error)[] = [];
		const prompts: { message: string; choices: IPromptChoice[] }[] = [];
		const notificationService = new class extends mock<INotificationService>() {
			override error(error: string | Error): void { errors.push(error); }
			override prompt(_severity: Severity, message: string, choices: IPromptChoice[]): INotificationHandle {
				prompts.push({ message, choices });
				return new class extends mock<INotificationHandle>() { }();
			}
		}();
		const contextMenuService = store.add(new ContextMenuService(
			NullTelemetryService, notificationService, contextService, new MockKeybindingService(),
			new class extends mock<IMenuService>() { }(), contextKeys,
		));
		const logService = store.add(new NullLogService());
		const contextView = store.add(new CreatePullRequestContextView(contextService, contextKeys, notificationService,
			layout, NullHoverService, contextMenuService, storage, logService));
		return { host, anchor, contextService, contextMenuService, contextView, errors, prompts, storage, logService, relayout: () => onDidLayoutContainer.fire({ container: host, dimension: dom.getClientArea(host) }) };
	}

	function openActionMenu(widget: CreatePullRequestWidget): void {
		const dropdown = element(widget, '.monaco-dropdown-button');
		dropdown.focus();
		dropdown.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, bubbles: true }));
	}

	for (const primaryAction of ['create', 'sendToChat'] as const) {
		test(`${primaryAction} forwards prepared identity without persisting it`, async () => {
			const context = { workingDirectory: 'file:///repo', repository: details.repository, branchName: details.branchName, baseBranchName: details.baseBranchName };
			const sent: ISessionPullRequestChatOptions[] = [];
			const { widget, submissions, preferences } = createWidget({ prepare: async () => ({ ...details, context }) }, undefined, {
				preferences: { primaryAction },
				sendToChat: async options => { sent.push(options); },
			});
			await widget.ready;
			element(widget, '.create-pr-submit').click();
			await timeout(0);
			assert.deepStrictEqual({
				created: submissions.map(options => options.expectedContext),
				sent: sent.map(options => options.expectedContext),
				storedContext: Object.hasOwn(preferences.read(), 'expectedContext') || Object.hasOwn(preferences.read(), 'context'),
			}, { created: primaryAction === 'create' ? [context] : [], sent: primaryAction === 'sendToChat' ? [context] : [], storedContext: false });
		});
	}

	test('prepares and creates for the chat the form was opened from', async () => {
		const chat = URI.parse('agent-session:/session#peer');
		const chats: { operation: string; chat: string | undefined }[] = [];
		const { widget } = createWidget({
			prepare: async (_token, requestedChat) => { chats.push({ operation: 'prepare', chat: requestedChat?.toString() }); return details; },
			create: async (_options, requestedChat) => { chats.push({ operation: 'create', chat: requestedChat?.toString() }); },
		}, undefined, { chat });
		await widget.ready;
		submit(widget);
		await timeout(0);
		assert.deepStrictEqual(chats, [
			{ operation: 'prepare', chat: chat.toString() },
			{ operation: 'create', chat: chat.toString() },
		]);
	});

	function chooseMenuAction(label: string): void {
		const actions = [...document.querySelectorAll<HTMLElement>('.monaco-menu .action-label')];
		const index = actions.findIndex(node => node.textContent === label);
		assert.ok(index >= 0, `Expected menu action ${label}`);
		actions[0].dispatchEvent(new KeyboardEvent('keydown', { keyCode: 36, bubbles: true }));
		for (let i = 0; i < index; i++) {
			dom.getActiveElement()!.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 40, bubbles: true }));
		}
		const action = dom.getActiveElement()!;
		action.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, bubbles: true }));
		action.dispatchEvent(new KeyboardEvent('keyup', { keyCode: 13, bubbles: true }));
	}

	test('the dropdown sends options without title or description to chat without creating a PR or unlocking achievements', async () => {
		const sent: ISessionPullRequestChatOptions[] = [];
		let completed = 0;
		const { widget, submissions, preferences, created } = createWidget(undefined, undefined, {
			sendToChat: async options => { sent.push(options); },
			onDidSendToChat: () => completed++,
		});
		await widget.ready;
		input(widget, 'input', 'Send this title');
		input(widget, 'textarea', 'Send this description');
		select(widget, 'Agent Merge');
		select(widget, 'When Ready');
		openActionMenu(widget);
		chooseMenuAction('Send Create PR Message');
		await timeout(0);
		assert.deepStrictEqual({
			sent, submissions, completed, created: created(),
			label: element(widget, '.create-pr-submit').textContent,
			primaryAction: preferences.read().primaryAction,
		}, {
			sent: [{
				draft: false, agentMerge: true,
				agentMergeOptions: { ...agentMergeOptions, mergePullRequest: 'always' }
			}],
			submissions: [], completed: 1, created: 0,
			label: 'Send Create PR Message', primaryAction: 'sendToChat',
		});
	});

	test('the remembered chat action runs on keyboard submission and direct creation can become primary again', async () => {
		let sent = 0;
		const { widget, submissions, preferences } = createWidget(undefined, undefined, {
			preferences: { primaryAction: 'sendToChat' },
			sendToChat: async () => { sent++; },
		});
		await widget.ready;
		const initialLabel = element(widget, '.create-pr-submit').textContent;
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, ctrlKey: !isMacintosh, metaKey: isMacintosh, bubbles: true }));
		await timeout(0);
		openActionMenu(widget);
		chooseMenuAction('Create PR');
		await timeout(0);
		assert.deepStrictEqual({
			initialLabel, sent, submissions: submissions.length,
			label: element(widget, '.create-pr-submit').textContent,
			primaryAction: preferences.read().primaryAction,
		}, {
			initialLabel: 'Send Create PR Message', sent: 1, submissions: 1,
			label: 'Create PR', primaryAction: 'create',
		});
	});

	test('Tab reaches both split-button actions and Escape dismisses the menu without cancelling the form', async () => {
		let cancelled = 0;
		const { widget } = createWidget(undefined, () => cancelled++, { sendToChat: async () => { } });
		await widget.ready;
		const primary = element(widget, '.create-pr-submit');
		const dropdown = element(widget, '.monaco-dropdown-button');
		primary.focus();
		primary.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 9, bubbles: true }));
		const tabReachedDropdown = dom.getActiveElement() === dropdown;
		openActionMenu(widget);
		const expanded = dropdown.getAttribute('aria-expanded');
		dom.getActiveElement()?.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }));
		await timeout(0);
		const focusRestored = dom.getActiveElement() === dropdown;
		const collapsed = dropdown.getAttribute('aria-expanded');
		dropdown.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 9, bubbles: true }));
		assert.deepStrictEqual({
			tabReachedDropdown, expanded, collapsed, focusRestored, cancelled,
			wrapped: dom.getActiveElement() === element(widget, 'input'),
		}, { tabReachedDropdown: true, expanded: 'true', collapsed: 'false', focusRestored: true, cancelled: 0, wrapped: true });
	});

	test('chat submission prevents duplicate sends and restores input focus on failure', async () => {
		const completion = new DeferredPromise<void>();
		let sent = 0;
		const { widget, created } = createWidget(undefined, undefined, {
			preferences: { primaryAction: 'sendToChat' },
			sendToChat: async () => { sent++; await completion.p; },
		});
		await widget.ready;
		const title = element<HTMLInputElement>(widget, 'input');
		title.focus();
		title.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, ctrlKey: !isMacintosh, metaKey: isMacintosh, bubbles: true }));
		element(widget, '.create-pr-submit').click();
		const disabled = element(widget, '.monaco-dropdown-button').getAttribute('aria-disabled');
		await completion.error(new Error('Session is busy'));
		await timeout(0);
		assert.deepStrictEqual({
			sent, disabled, created: created(), focused: dom.getActiveElement() === title,
			error: element(widget, '[role="alert"]').textContent, label: element(widget, '.create-pr-submit').textContent,
		}, {
			sent: 1, disabled: 'true', created: 0, focused: true,
			error: 'Could not send the create pull request message: Session is busy', label: 'Send Create PR Message',
		});
	});

	test('opening and cancelling uses session defaults without saving preferences or changing the session', async () => {
		const { widget, preferences, submissions } = createWidget();
		await widget.ready;
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }));
		assert.deepStrictEqual({ preferences: preferences.read(), submissions, options: details.agentMergeOptions }, {
			preferences: {}, submissions: [], options: agentMergeOptions,
		});
	});

	test('choosing Agent Merge remembers the displayed defaults even when cancelled', async () => {
		const { widget, preferences, submissions } = createWidget();
		await widget.ready;
		select(widget, 'Agent Merge');
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }));
		assert.deepStrictEqual({ preferences: preferences.read(), submissions }, {
			preferences: { mergeMode: 'agent', agentMergeOptions }, submissions: [],
		});
	});

	test('editing preferences is remembered on cancel without remembering PR content', async () => {
		const { host, anchor, contextView, storage } = createContextView();
		const creation: ISessionPullRequestCreation = { operationId: 'create-pr', prepare: async () => details, prepareChatRequest: async query => ({ query }), create: async () => assert.fail('Must not create') };
		contextView.show(anchor, creation);
		await timeout(0);
		const title = host.querySelector<HTMLInputElement>('input')!;
		title.value = 'Do not remember me';
		title.dispatchEvent(new Event('input', { bubbles: true }));
		const selectOption = (label: string) => [...host.querySelectorAll<HTMLElement>('[role="radio"]')].find(node => node.textContent === label)!.click();
		selectOption('Auto-Merge');
		selectOption('Rebase');
		selectOption('Agent Merge');
		selectOption('When Ready');
		host.querySelector<HTMLElement>('[role="checkbox"][aria-label="Address Reviews"]')!.click();
		host.querySelector<HTMLElement>('.create-pr-draft [role="checkbox"]')!.click();
		contextView.close();
		const recreated = createContextView(storage);
		recreated.contextView.show(recreated.anchor, {
			...creation, prepare: async () => ({
				...details, title: 'A different session', repository: 'another/repository', branchName: 'another-branch',
			})
		});
		await timeout(0);
		assert.deepStrictEqual({
			preferences: new CreatePullRequestPreferences(storage, store.add(new NullLogService())).read(),
			title: recreated.host.querySelector<HTMLInputElement>('input')!.value,
			repository: recreated.host.querySelector('.create-pr-repository')!.textContent,
			draft: recreated.host.querySelector('.create-pr-draft [role="checkbox"]')!.getAttribute('aria-checked'),
			mode: recreated.host.querySelector('[role="radio"][aria-label="Agent Merge"]')!.getAttribute('aria-checked'),
			policy: recreated.host.querySelector('.create-pr-agent-merge [role="radio"][aria-checked="true"]')!.textContent,
		}, {
			preferences: {
				draft: true, mergeMode: 'agent', mergeMethod: 'REBASE',
				agentMergeOptions: { ...agentMergeOptions, addressReviews: true, mergePullRequest: 'always' }
			},
			title: 'A different session', repository: 'another/repository', draft: 'true', mode: 'true', policy: 'When Ready',
		});
	});

	test('remembered Agent Merge options take precedence over session defaults and survive loading', async () => {
		const generation = new DeferredPromise<ISessionPullRequestDetails>();
		const remembered: ICreatePullRequestPreferences = {
			draft: true, mergeMode: 'agent', primaryAction: 'sendToChat',
			agentMergeOptions: { addressReviews: true, fixCI: false, resolveConflicts: true, mergePullRequest: 'always' },
		};
		const { widget, preferences } = createWidget({ prepare: () => generation.p }, undefined, { preferences: remembered, sendToChat: async () => { } });
		const loadingPreferences = preferences.read();
		const beforeGeneration = {
			state: agentMergeState(widget),
			mode: element(widget, '[role="radio"][aria-label="Agent Merge"]').getAttribute('aria-checked'),
			canSend: element(widget, '.create-pr-submit').getAttribute('aria-disabled'),
		};
		await generation.complete(details);
		await widget.ready;
		assert.deepStrictEqual({
			loadingPreferences, preferences: preferences.read(), state: agentMergeState(widget),
			interactiveWhileLoading: beforeGeneration.state.hidden === false && beforeGeneration.state.actions.every(action => action.disabled === 'false'),
			rememberedWhileLoading: beforeGeneration.state.policy === 'When Ready' && beforeGeneration.mode === 'true',
			canSendWhileLoading: beforeGeneration.canSend,
			draft: element(widget, '.create-pr-draft [role="checkbox"]').getAttribute('aria-checked'),
			label: element(widget, '.create-pr-submit').textContent,
		}, {
			loadingPreferences: remembered, preferences: remembered, draft: 'true', label: 'Send Create PR Message',
			interactiveWhileLoading: true, rememberedWhileLoading: true, canSendWhileLoading: 'false',
			state: {
				hidden: false, actions: [
					{ label: 'Address Reviews', checked: 'true', disabled: 'false' },
					{ label: 'Fix CI Failures', checked: 'false', disabled: 'false' },
					{ label: 'Resolve Conflicts and Behind Branches', checked: 'true', disabled: 'false' },
				], policy: 'When Ready'
			},
		});
	});

	test('remembered merge options are editable during first generation and edits survive completion', async () => {
		const generation = new DeferredPromise<ISessionPullRequestDetails>();
		const { widget, preferences } = createWidget({ prepare: () => generation.p }, undefined, {
			preferences: { mergeMode: 'auto', mergeMethod: 'REBASE', agentMergeOptions },
		});
		const before = {
			mode: element(widget, '[role="radio"][aria-label="Auto-Merge"]').getAttribute('aria-checked'),
			method: element(widget, '[role="radiogroup"][aria-label="Merge method"] [aria-checked="true"]').textContent,
			canCreate: element(widget, '.create-pr-submit').getAttribute('aria-disabled'),
		};
		select(widget, 'Merge Commit');
		select(widget, 'Agent Merge');
		element(widget, '[role="checkbox"][aria-label="Address Reviews"]').click();
		select(widget, 'When Ready');
		element(widget, '[role="radio"][aria-label="Agent Merge"]').focus();
		await generation.complete(details);
		await widget.ready;
		assert.deepStrictEqual({
			before,
			preferences: preferences.read(),
			state: agentMergeState(widget),
			focusRetained: dom.getActiveElement() === element(widget, '[role="radio"][aria-label="Agent Merge"]'),
			canCreate: element(widget, '.create-pr-submit').getAttribute('aria-disabled'),
		}, {
			before: { mode: 'true', method: 'Rebase', canCreate: 'true' },
			preferences: { mergeMode: 'agent', mergeMethod: 'MERGE', agentMergeOptions: { ...agentMergeOptions, addressReviews: true, mergePullRequest: 'always' } },
			state: {
				hidden: false, actions: [
					{ label: 'Address Reviews', checked: 'true', disabled: 'false' },
					{ label: 'Fix CI Failures', checked: 'true', disabled: 'false' },
					{ label: 'Resolve Conflicts and Behind Branches', checked: 'false', disabled: 'false' },
				], policy: 'When Ready',
			},
			focusRetained: true, canCreate: 'false',
		});
	});

	test('the dropdown can send an agentic request before title and description generation finishes', async () => {
		const generation = new DeferredPromise<ISessionPullRequestDetails>();
		const sent: ISessionPullRequestChatOptions[] = [];
		const { widget, submissions } = createWidget({ prepare: () => generation.p }, undefined, {
			preferences: { mergeMode: 'agent', agentMergeOptions },
			sendToChat: async options => { sent.push(options); },
		});
		input(widget, 'input', 'Do not send this title');
		input(widget, 'textarea', 'Do not send this description');
		element(widget, '.create-pr-submit').click();
		const primaryDisabled = element(widget, '.create-pr-submit').getAttribute('aria-disabled');
		const dropdownEnabled = element(widget, '.monaco-dropdown-button').getAttribute('aria-disabled');
		openActionMenu(widget);
		const menu = [...document.querySelectorAll<HTMLElement>('.monaco-menu .action-label')].map(action => ({
			label: action.textContent, disabled: action.closest('.action-item')!.classList.contains('disabled'),
		}));
		chooseMenuAction('Send Create PR Message');
		await timeout(0);
		const sentBeforeGeneration = sent.length;
		await generation.complete(details);
		await widget.ready;
		assert.deepStrictEqual({ primaryDisabled, dropdownEnabled, menu, sentBeforeGeneration, sent, submissions }, {
			primaryDisabled: 'true', dropdownEnabled: 'false',
			menu: [{ label: 'Create PR', disabled: true }, { label: 'Send Create PR Message', disabled: false }],
			sentBeforeGeneration: 1, sent: [{ draft: false, agentMerge: true, agentMergeOptions }], submissions: [],
		});
	});

	test('remembered agentic primary action works without text and prevents duplicate sends while loading', async () => {
		const generation = new DeferredPromise<ISessionPullRequestDetails>();
		const completion = new DeferredPromise<void>();
		const sent: ISessionPullRequestChatOptions[] = [];
		const { widget, submissions, preferences } = createWidget({ prepare: () => generation.p }, undefined, {
			preferences: { draft: true, primaryAction: 'sendToChat' },
			sendToChat: async options => { sent.push(options); await completion.p; },
		});
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, ctrlKey: !isMacintosh, metaKey: isMacintosh, bubbles: true }));
		element(widget, '.create-pr-submit').click();
		const dropdownDisabled = element(widget, '.monaco-dropdown-button').getAttribute('aria-disabled');
		await completion.complete();
		await timeout(0);
		await generation.complete(details);
		await widget.ready;
		assert.deepStrictEqual({ sent, submissions, dropdownDisabled, agentMergePreferences: preferences.read().agentMergeOptions }, {
			sent: [{ draft: true, agentMerge: false }], submissions: [], dropdownDisabled: 'true', agentMergePreferences: undefined,
		});
	});

	for (const restriction of ['auto-merge', 'merge-method', 'agent', 'agent-options', 'chat'] as const) {
		test(`a ${restriction} capability restriction never overwrites remembered preferences`, async () => {
			const remembered: ICreatePullRequestPreferences = {
				draft: false, mergeMode: restriction.startsWith('agent') ? 'agent' : 'auto',
				mergeMethod: 'REBASE', primaryAction: 'sendToChat', agentMergeOptions,
			};
			const restrictedDetails: ISessionPullRequestDetails = {
				...details,
				...(restriction === 'auto-merge' ? { autoMergeAllowed: false } : {}),
				...(restriction === 'merge-method' ? { mergeMethods: ['MERGE'] } as const : {}),
				...(restriction === 'agent' ? { agentMergeAvailable: false } : {}),
				...(restriction === 'agent-options' ? { agentMergeOptions: undefined } : {}),
			};
			const { widget, preferences, submissions } = createWidget({ prepare: async () => restrictedDetails }, undefined, { preferences: remembered });
			await widget.ready;
			const beforeSubmit = preferences.read();
			submit(widget);
			await timeout(0);
			assert.deepStrictEqual({
				beforeSubmit, rememberedMode: preferences.read().mergeMode, rememberedMethod: preferences.read().mergeMethod,
				rememberedAction: preferences.read().primaryAction, rememberedAgentOptions: preferences.read().agentMergeOptions,
				submittedAgent: submissions[0].agentMerge, submittedOptions: submissions[0].agentMergeOptions,
				submittedAuto: submissions[0].autoMergeMethod, dropdown: !!widget.domNode.querySelector('.monaco-dropdown-button'),
			}, {
				beforeSubmit: remembered, rememberedMode: remembered.mergeMode, rememberedMethod: 'REBASE',
				rememberedAction: 'sendToChat', rememberedAgentOptions: agentMergeOptions,
				submittedAgent: restriction === 'agent-options', submittedOptions: undefined,
				submittedAuto: restriction === 'merge-method' ? 'MERGE' : restriction === 'chat' ? 'REBASE' : undefined,
				dropdown: false,
			});
		});
	}

	test('draft temporarily disables remembered auto-merge without forgetting it', async () => {
		const { widget, preferences } = createWidget(undefined, undefined, { preferences: { draft: true, mergeMode: 'auto', mergeMethod: 'REBASE' } });
		await widget.ready;
		const before = element(widget, '[role="radio"][aria-label="Auto-Merge"]').getAttribute('aria-checked');
		element(widget, '.create-pr-draft [role="checkbox"]').click();
		assert.deepStrictEqual({
			before, after: element(widget, '[role="radio"][aria-label="Auto-Merge"]').getAttribute('aria-checked'),
			method: element(widget, '.create-pr-field [role="radio"][aria-checked="true"]').textContent,
			preferences: preferences.read(),
		}, { before: 'false', after: 'true', method: 'Auto-Merge', preferences: { draft: false, mergeMode: 'auto', mergeMethod: 'REBASE' } });
	});

	for (const { name, overrides, draft, reason } of [
		{
			name: 'disabled repository auto-merge',
			overrides: { autoMergeAllowed: false },
			draft: false,
			reason: 'GitHub auto-merge is disabled for this repository. Ask a repository administrator to enable "Allow auto-merge" in the repository\'s Settings > General > Pull Requests.',
		},
		{
			name: 'unavailable repository settings',
			overrides: { autoMergeAllowed: false, mergeMethods: [] },
			draft: false,
			reason: 'Repository merge settings could not be loaded or no merge methods are enabled. Check your GitHub access and the repository\'s Settings > General > Pull Requests.',
		},
		{
			name: 'no enabled merge methods',
			overrides: { mergeMethods: [] },
			draft: false,
			reason: 'Repository merge settings could not be loaded or no merge methods are enabled. Check your GitHub access and the repository\'s Settings > General > Pull Requests.',
		},
		{
			name: 'draft pull requests',
			overrides: {},
			draft: true,
			reason: 'Mark the pull request ready before enabling GitHub auto-merge.',
		},
	]) {
		test(`explains ${name} in the auto-merge hover and accessible description`, async () => {
			const items = sinon.spy(Radio.prototype, 'setItems');
			const { widget, submissions } = createWidget({ prepare: async () => ({ ...details, ...overrides }) }, undefined, { initialDraft: draft });
			await widget.ready;
			const autoMerge = element(widget, '[role="radio"][aria-label="Auto-Merge"]');
			autoMerge.click();
			assert.deepStrictEqual({
				tooltip: items.getCalls().flatMap(call => call.args[0]).filter(item => item.text === 'Auto-Merge').at(-1)?.tooltip,
				description: autoMerge.getAttribute('aria-description'),
				disabled: autoMerge.getAttribute('aria-disabled'),
				selected: autoMerge.getAttribute('aria-checked'),
				submissions,
			}, { tooltip: reason, description: reason, disabled: 'true', selected: 'false', submissions: [] });
		});
	}

	for (const outcome of ['success', 'failure'] as const) {
		test(`updates auto-merge guidance after loading ${outcome}`, async () => {
			const items = sinon.spy(Radio.prototype, 'setItems');
			const generation = new DeferredPromise<ISessionPullRequestDetails>();
			const { widget } = createWidget({ prepare: () => generation.p });
			const readState = () => {
				const autoMerge = element(widget, '[role="radio"][aria-label="Auto-Merge"]');
				return {
					tooltip: items.getCalls().flatMap(call => call.args[0]).filter(item => item.text === 'Auto-Merge').at(-1)?.tooltip,
					description: autoMerge.getAttribute('aria-description'),
					disabled: autoMerge.getAttribute('aria-disabled'),
				};
			};
			const before = readState();
			if (outcome === 'success') {
				await generation.complete(details);
			} else {
				await generation.error(new Error('Repository unavailable'));
			}
			await widget.ready;
			const reason = 'Repository merge settings could not be loaded. Check your GitHub access and retry loading the pull request details.';
			assert.deepStrictEqual({ before, after: readState() }, {
				before: { tooltip: 'Checking GitHub auto-merge availability...', description: 'Checking GitHub auto-merge availability...', disabled: 'false' },
				after: outcome === 'success'
					? { tooltip: 'Auto-Merge', description: null, disabled: 'false' }
					: { tooltip: reason, description: reason, disabled: 'true' },
			});
		});
	}

	test('sending from the context-view menu closes only on successful send and does not call onCreated', async () => {
		const { host, anchor, contextView } = createContextView();
		const completion = new DeferredPromise<void>();
		let created = 0;
		let sent = 0;
		contextView.show(anchor, {
			operationId: 'create-pr', prepare: async () => details, prepareChatRequest: async query => ({ query }), create: async () => assert.fail('Must not create directly'),
		}, { sendToChat: async () => { sent++; await completion.p; } }, () => created++);
		await timeout(0);
		host.querySelector<HTMLElement>('.monaco-dropdown-button')!.click();
		const retainedDuringMenu = !!host.querySelector('[role="dialog"]');
		chooseMenuAction('Send Create PR Message');
		await timeout(0);
		const retainedDuringSend = !!host.querySelector('[role="dialog"]');
		await completion.complete();
		await timeout(0);
		assert.deepStrictEqual({
			retainedDuringMenu, retainedDuringSend, closed: !host.querySelector('[role="dialog"]'), created, sent,
		}, { retainedDuringMenu: true, retainedDuringSend: true, closed: true, created: 0, sent: 1 });
	});

	for (const outcome of ['success', 'failure'] as const) {
		test(`chat ${outcome} cannot close or steal focus from a newer form`, async () => {
			const { host, anchor, contextView, storage, errors } = createContextView();
			new CreatePullRequestPreferences(storage, store.add(new NullLogService())).update({ primaryAction: 'sendToChat' });
			const completion = new DeferredPromise<void>();
			const creation: ISessionPullRequestCreation = {
				operationId: 'create-pr', prepare: async () => details, prepareChatRequest: async query => ({ query }), create: async () => assert.fail('Must not create directly'),
			};
			contextView.show(anchor, creation, { sendToChat: () => completion.p });
			await timeout(0);
			host.querySelector<HTMLElement>('.create-pr-submit')!.click();
			contextView.show(anchor, creation);
			await timeout(0);
			const newTitle = host.querySelector<HTMLInputElement>('input')!;
			newTitle.focus();
			if (outcome === 'failure') {
				await completion.error(new Error('Message failed'));
			} else {
				await completion.complete();
			}
			await timeout(0);
			assert.deepStrictEqual({
				retained: newTitle.isConnected, focused: dom.getActiveElement() === newTitle,
				errors: errors.map(error => typeof error === 'string' ? error : error.message),
			}, { retained: true, focused: true, errors: outcome === 'failure' ? ['Message failed'] : [] });
		});
	}

	test('opens with editable fields before generation finishes', async () => {
		const generation = new DeferredPromise<ISessionPullRequestDetails>();
		const { widget, submissions } = createWidget({ prepare: () => generation.p });
		const before = {
			title: element<HTMLInputElement>(widget, 'input').value,
			description: element<HTMLTextAreaElement>(widget, 'textarea').value,
			editable: !element<HTMLInputElement>(widget, 'input').disabled,
			canCreate: element(widget, '.create-pr-buttons > .monaco-button:last-child').getAttribute('aria-disabled'),
			loading: loadingState(widget),
		};
		await generation.complete(details);
		await widget.ready;
		assert.deepStrictEqual({
			before,
			title: element<HTMLInputElement>(widget, 'input').value,
			description: element<HTMLTextAreaElement>(widget, 'textarea').value,
			canCreate: element(widget, '.create-pr-buttons > .monaco-button:last-child').getAttribute('aria-disabled'),
			loading: loadingState(widget),
			submissions,
		}, {
			before: {
				title: '',
				description: '',
				editable: true,
				canCreate: 'true',
				loading: {
					spinners: [{ hidden: false, decorative: 'true' }, { hidden: false, decorative: 'true' }],
					busy: ['true', 'true'],
					statusHidden: true,
					status: '',
				},
			},
			title: details.title,
			description: details.description,
			canCreate: 'false',
			loading: {
				spinners: [{ hidden: true, decorative: 'true' }, { hidden: true, decorative: 'true' }],
				busy: ['false', 'false'],
				statusHidden: true,
				status: '',
			},
			submissions: [],
		});
	});

	for (const field of ['input', 'textarea'] as const) {
		test(`generation preserves edits to ${field} and fills the other field`, async () => {
			const generation = new DeferredPromise<ISessionPullRequestDetails>();
			const { widget } = createWidget({ prepare: () => generation.p });
			input(widget, field, 'My own text');
			await generation.complete(details);
			await widget.ready;
			assert.deepStrictEqual({
				title: element<HTMLInputElement>(widget, 'input').value,
				description: element<HTMLTextAreaElement>(widget, 'textarea').value,
			}, {
				title: field === 'input' ? 'My own text' : details.title,
				description: field === 'textarea' ? 'My own text' : details.description,
			});
		});
	}

	test('generation preserves an intentionally cleared field', async () => {
		const generation = new DeferredPromise<ISessionPullRequestDetails>();
		const { widget } = createWidget({ prepare: () => generation.p });
		input(widget, 'textarea', 'Temporary');
		input(widget, 'textarea', '');
		await generation.complete(details);
		await widget.ready;
		assert.strictEqual(element<HTMLTextAreaElement>(widget, 'textarea').value, '');
	});

	test('explains branch creation for changes on the base branch', async () => {
		const { widget } = createWidget({ prepare: async () => ({ ...details, branchName: details.baseBranchName }) });
		await widget.ready;
		assert.deepStrictEqual({
			base: element(widget, '.create-pr-base-branch').textContent,
			source: element(widget, '.create-pr-source-branch').textContent,
			description: element(widget, '.create-pr-branches').getAttribute('aria-label'),
		}, { base: 'main', source: 'New branch', description: 'A new branch will be created from main' });
	});

	test('places the repository after the heading and the base to the left of the source', async () => {
		const { widget } = createWidget({ prepare: async () => ({ ...details, baseBranchName: 'release/1.0' }) });
		await widget.ready;
		const repository = element(widget, '.create-pr-repository');
		const heading = element(widget, '.create-pr-heading');
		const branches = element(widget, '.create-pr-branches');
		assert.deepStrictEqual({
			repository: repository.textContent,
			inlineRepository: heading.contains(repository),
			separator: element(widget, '.create-pr-heading-separator').getAttribute('aria-hidden'),
			branchOrder: [...branches.children].map(node => node.classList.contains('codicon-arrow-left') ? 'left-arrow' : node.textContent),
			direction: branches.getAttribute('aria-label'),
			baseFullLabel: element(widget, '.create-pr-base-branch').getAttribute('aria-label'),
			sourceFullLabel: element(widget, '.create-pr-source-branch').getAttribute('aria-label'),
			loading: element(widget, '.create-pr-branches-loading').hidden,
		}, {
			repository: 'microsoft/vscode',
			inlineRepository: true,
			separator: 'true',
			branchOrder: ['release/1.0', 'left-arrow', 'fix/keyboard-navigation'],
			direction: 'Merge source branch fix/keyboard-navigation into base branch release/1.0',
			baseFullLabel: 'Base branch: release/1.0',
			sourceFullLabel: 'Source branch: fix/keyboard-navigation',
			loading: true,
		});
	});

	test('hides the repository separator and branch diagram until metadata arrives', async () => {
		const generation = new DeferredPromise<ISessionPullRequestDetails>();
		const { widget } = createWidget({ prepare: () => generation.p });
		const before = {
			repositoryHidden: element(widget, '.create-pr-repository-context').hidden,
			branchesHidden: element(widget, '.create-pr-branches').hidden,
			loadingHidden: element(widget, '.create-pr-branches-loading').hidden,
		};
		await generation.complete(details);
		await widget.ready;
		assert.deepStrictEqual({
			before,
			after: {
				repositoryHidden: element(widget, '.create-pr-repository-context').hidden,
				branchesHidden: element(widget, '.create-pr-branches').hidden,
				loadingHidden: element(widget, '.create-pr-branches-loading').hidden,
			},
		}, {
			before: { repositoryHidden: true, branchesHidden: true, loadingHidden: false },
			after: { repositoryHidden: false, branchesHidden: false, loadingHidden: true },
		});
	});

	test('preserves full long names in the header labels', async () => {
		const branchName = 'feature/keep-keyboard-focus-when-switching-between-agent-sessions';
		const baseBranchName = 'release/long-term-support-branch';
		const repository = 'organization-with-a-long-name/repository-with-a-long-name';
		const { widget } = createWidget({ prepare: async () => ({ ...details, branchName, baseBranchName, repository }) });
		await widget.ready;
		assert.deepStrictEqual([
			element(widget, '.create-pr-repository').getAttribute('aria-label'),
			element(widget, '.create-pr-base-branch').getAttribute('aria-label'),
			element(widget, '.create-pr-source-branch').getAttribute('aria-label'),
		], [repository, `Base branch: ${baseBranchName}`, `Source branch: ${branchName}`]);
	});

	test('draft explanation uses a pointer hover and remains available to screen readers', async () => {
		const { widget, hovers } = createWidget();
		await widget.ready;
		const checkbox = element(widget, '.create-pr-draft [role="checkbox"]');
		const description = element(widget, `[id="${checkbox.getAttribute('aria-describedby')}"]`);
		const [target, options] = hovers[0];
		const hover = typeof options === 'function' ? options() : options;
		const draftText = element(widget, '.create-pr-draft .create-pr-option-text');
		draftText.click();
		assert.deepStrictEqual({
			hidden: description.hidden,
			description: description.textContent,
			hover: hover.content,
			pointer: hover.style === HoverStyle.Pointer,
			hoverOnLabel: target === draftText,
			label: checkbox.getAttribute('aria-label'),
			checked: checkbox.getAttribute('aria-checked'),
			focused: dom.getActiveElement() === checkbox,
		}, {
			hidden: true,
			description: 'Keep the pull request in draft until it is ready for review.',
			hover: 'Keep the pull request in draft until it is ready for review.',
			pointer: true,
			hoverOnLabel: true,
			label: 'Create as Draft',
			checked: 'true',
			focused: true,
		});
		widget.dispose();
		assert.strictEqual(hovers.length, 0);
	});

	test('Agent Merge explanations appear only on info icons and remain accessible from checkboxes', async () => {
		const { widget, hovers } = createWidget();
		await widget.ready;
		select(widget, 'Agent Merge');
		const rows = [...widget.domNode.querySelectorAll<HTMLElement>('.create-pr-agent-merge .create-pr-agent-merge-option')];
		assert.deepStrictEqual(rows.map(row => {
			const checkbox = row.querySelector<HTMLElement>('[role="checkbox"]')!;
			const description = element(widget, `[id="${checkbox.getAttribute('aria-describedby')}"]`);
			const info = row.querySelector<HTMLElement>('.create-pr-agent-merge-info')!;
			const rowHovers = hovers.filter(([target]) => row.contains(target));
			assert.deepStrictEqual(rowHovers.map(([target]) => target), [info]);
			const hover = rowHovers[0];
			const options = typeof hover[1] === 'function' ? hover[1]() : hover[1];
			const text = row.querySelector<HTMLElement>('.create-pr-agent-merge-label-text')!;
			const checked = checkbox.getAttribute('aria-checked');
			info.click();
			const infoDoesNotToggleCheckbox = checkbox.getAttribute('aria-checked') === checked;
			text.click();
			return {
				label: checkbox.getAttribute('aria-label'),
				description: description.textContent,
				hidden: description.hidden,
				hoverMatchesDescription: options.content === description.textContent,
				pointer: options.style === HoverStyle.Pointer,
				grouped: !!hover[2]?.groupId && hover[2].groupId === hovers.find(([target]) => target.classList.contains('create-pr-agent-merge-info'))?.[2]?.groupId,
				infoFollowsLabel: text.nextElementSibling === info,
				infoDoesNotToggleCheckbox,
				labelTogglesCheckbox: checkbox.getAttribute('aria-checked') !== checked,
				labelFocusesCheckbox: dom.getActiveElement() === checkbox,
			};
		}), [
			{
				label: 'Address Reviews',
				description: 'Agent Merge will automatically ask the agent to address feedback when the pull request has unresolved review comments.',
				hidden: true,
				hoverMatchesDescription: true,
				pointer: true,
				grouped: true,
				infoFollowsLabel: true,
				infoDoesNotToggleCheckbox: true,
				labelTogglesCheckbox: true,
				labelFocusesCheckbox: true,
			},
			{
				label: 'Fix CI Failures',
				description: 'Agent Merge will automatically ask the agent to investigate and fix failures when required CI checks fail.',
				hidden: true,
				hoverMatchesDescription: true,
				pointer: true,
				grouped: true,
				infoFollowsLabel: true,
				infoDoesNotToggleCheckbox: true,
				labelTogglesCheckbox: true,
				labelFocusesCheckbox: true,
			},
			{
				label: 'Resolve Conflicts and Behind Branches',
				description: 'Agent Merge will automatically ask the agent to update the source branch when it has merge conflicts or falls behind the base branch.',
				hidden: true,
				hoverMatchesDescription: true,
				pointer: true,
				grouped: true,
				infoFollowsLabel: true,
				infoDoesNotToggleCheckbox: true,
				labelTogglesCheckbox: true,
				labelFocusesCheckbox: true,
			},
		]);
	});

	test('draft clears auto-merge and leaves Agent Merge available', async () => {
		const { widget, submissions } = createWidget();
		await widget.ready;
		select(widget, 'Auto-Merge');
		element(widget, '.create-pr-draft [role="checkbox"]').click();
		submit(widget);
		await timeout(0);
		assert.deepStrictEqual(submissions, [{
			title: details.title,
			description: details.description,
			draft: true,
			agentMerge: false,
		}]);
	});

	for (const mode of ['Merge Manually', 'Agent Merge', 'Auto-Merge']) {
		test(`submits edited details with ${mode}`, async () => {
			const { widget, submissions, created } = createWidget();
			await widget.ready;
			input(widget, 'input', 'My title');
			input(widget, 'textarea', '');
			select(widget, mode);
			if (mode === 'Auto-Merge') {
				select(widget, 'Rebase');
			}
			submit(widget);
			await timeout(0);
			assert.deepStrictEqual({ submissions, created: created() }, {
				submissions: [{
					title: 'My title',
					description: '',
					draft: false,
					agentMerge: mode === 'Agent Merge',
					...(mode === 'Agent Merge' ? { agentMergeOptions } : {}),
					...(mode === 'Auto-Merge' ? { autoMergeMethod: 'REBASE' } : {}),
				}],
				created: 1,
			});
		});
	}

	test('honors repository merge methods and hides unavailable Agent Merge', async () => {
		const { widget } = createWidget({
			prepare: async () => ({ ...details, mergeMethods: ['MERGE'], agentMergeAvailable: false }),
		});
		await widget.ready;
		select(widget, 'Auto-Merge');
		assert.deepStrictEqual(
			[...widget.domNode.querySelectorAll('[role="radio"]')].filter(node => !node.closest('[hidden]')).map(node => ({ label: node.textContent, checked: node.getAttribute('aria-checked') })),
			[
				{ label: 'Merge Manually', checked: 'false' },
				{ label: 'Auto-Merge', checked: 'true' },
				{ label: 'Merge Commit', checked: 'true' },
			],
		);
	});

	function agentMergeState(widget: CreatePullRequestWidget) {
		const section = element(widget, '.create-pr-agent-merge');
		return {
			hidden: section.hidden,
			actions: [...section.querySelectorAll('[role="checkbox"]')].map(checkbox => ({
				label: checkbox.getAttribute('aria-label'),
				checked: checkbox.getAttribute('aria-checked'),
				disabled: checkbox.getAttribute('aria-disabled'),
			})),
			policy: section.querySelector('[role="radio"][aria-checked="true"]')?.textContent,
		};
	}

	test('selecting Agent Merge reveals the effective session configuration', async () => {
		const { widget } = createWidget();
		await widget.ready;
		const initiallyHidden = element(widget, '.create-pr-agent-merge').hidden;
		select(widget, 'Agent Merge');
		assert.deepStrictEqual({ initiallyHidden, state: agentMergeState(widget) }, {
			initiallyHidden: true,
			state: {
				hidden: false,
				actions: [
					{ label: 'Address Reviews', checked: 'false', disabled: 'false' },
					{ label: 'Fix CI Failures', checked: 'true', disabled: 'false' },
					{ label: 'Resolve Conflicts and Behind Branches', checked: 'false', disabled: 'false' },
				],
				policy: 'If Unchanged',
			},
		});
	});

	test('submits the session options shown in the Agent Merge controls', async () => {
		const { widget, submissions } = createWidget();
		await widget.ready;
		select(widget, 'Agent Merge');
		element(widget, '[role="checkbox"][aria-label="Address Reviews"]').click();
		element(widget, '[role="checkbox"][aria-label="Fix CI Failures"]').click();
		element(widget, '[role="checkbox"][aria-label="Resolve Conflicts and Behind Branches"]').click();
		select(widget, 'When Ready');
		submit(widget);
		await timeout(0);
		assert.deepStrictEqual(submissions, [{
			title: details.title,
			description: details.description,
			draft: false,
			agentMerge: true,
			agentMergeOptions: { addressReviews: true, fixCI: false, resolveConflicts: true, mergePullRequest: 'always' },
		}]);
	});

	for (const otherMode of ['Merge Manually', 'Auto-Merge']) {
		test(`switching to ${otherMode} retains edits without submitting Agent Merge options`, async () => {
			const { widget, submissions } = createWidget();
			await widget.ready;
			select(widget, 'Agent Merge');
			element(widget, '[role="checkbox"][aria-label="Address Reviews"]').click();
			select(widget, 'Off');
			select(widget, otherMode);
			const hidden = element(widget, '.create-pr-agent-merge').hidden;
			select(widget, 'Agent Merge');
			const restored = agentMergeState(widget);
			select(widget, otherMode);
			submit(widget);
			await timeout(0);
			assert.deepStrictEqual({
				hidden,
				restoredReview: restored.actions[0].checked,
				restoredPolicy: restored.policy,
				submitted: submissions[0],
			}, {
				hidden: true,
				restoredReview: 'true',
				restoredPolicy: 'Off',
				submitted: {
					title: details.title,
					description: details.description,
					draft: false,
					agentMerge: false,
					...(otherMode === 'Auto-Merge' ? { autoMergeMethod: 'SQUASH' } : {}),
				},
			});
		});
	}

	test('retrying text generation does not reset edited Agent Merge configuration', async () => {
		const { widget, submissions } = createWidget({
			prepare: async () => ({ ...details, generationError: 'Unavailable' }),
		});
		await widget.ready;
		select(widget, 'Agent Merge');
		element(widget, '[role="checkbox"][aria-label="Address Reviews"]').click();
		select(widget, 'When Ready');
		element(widget, '.create-pr-generation > .monaco-button').click();
		await timeout(0);
		submit(widget);
		await timeout(0);
		assert.deepStrictEqual(submissions[0].agentMergeOptions, {
			...agentMergeOptions,
			addressReviews: true,
			mergePullRequest: 'always',
		});
	});

	test('cancelling after editing Agent Merge settings makes no submission', async () => {
		let cancelled = false;
		const { widget, submissions } = createWidget(undefined, () => cancelled = true);
		await widget.ready;
		select(widget, 'Agent Merge');
		select(widget, 'When Ready');
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }));
		assert.deepStrictEqual({ submissions, cancelled }, { submissions: [], cancelled: true });
	});

	test('does not send configuration to a host that only supports enabling Agent Merge', async () => {
		const { widget, submissions } = createWidget({ prepare: async () => ({ ...details, agentMergeOptions: undefined }) });
		await widget.ready;
		select(widget, 'Agent Merge');
		submit(widget);
		await timeout(0);
		assert.deepStrictEqual({
			hidden: element(widget, '.create-pr-agent-merge').hidden,
			submitted: submissions[0],
		}, {
			hidden: true,
			submitted: { title: details.title, description: details.description, draft: false, agentMerge: true },
		});
	});

	test('Agent Merge controls support keyboard navigation and disable during submission', async () => {
		const completion = new DeferredPromise<void>();
		const { widget } = createWidget({ create: () => completion.p });
		await widget.ready;
		select(widget, 'Agent Merge');
		const mode = element(widget, '[role="radio"][aria-label="Agent Merge"]');
		mode.focus();
		mode.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 9, bubbles: true }));
		const focusedReview = dom.getActiveElement() === element(widget, '[role="checkbox"][aria-label="Address Reviews"]');
		element(widget, '[role="checkbox"][aria-label="Address Reviews"]').dispatchEvent(new KeyboardEvent('keydown', { keyCode: 32, bubbles: true }));
		const checkedByKeyboard = element(widget, '[role="checkbox"][aria-label="Address Reviews"]').getAttribute('aria-checked');
		submit(widget);
		const disabled = agentMergeState(widget).actions.map(action => action.disabled);
		await completion.complete();
		await timeout(0);
		assert.deepStrictEqual({ focusedReview, checkedByKeyboard, disabled }, { focusedReview: true, checkedByKeyboard: 'true', disabled: ['true', 'true', 'true'] });
	});

	const autopilotDetails: ISessionPullRequestDetails = { ...details, agentMergeAvailable: false, agentMergeOptions: undefined, autopilotAvailable: true };

	function modes(widget: CreatePullRequestWidget) {
		return [...element(widget, '.create-pr-body [role="radiogroup"]').querySelectorAll('[role="radio"]')].map(node => `${node.textContent}${node.getAttribute('aria-checked') === 'true' ? ' (selected)' : ''}`);
	}

	function autopilotState(widget: CreatePullRequestWidget) {
		const section = element(widget, '.create-pr-autopilot');
		return {
			hidden: section.hidden,
			modeDescriptionHidden: element(widget, '.create-pr-merge-description').hidden,
			rules: [...section.querySelectorAll<HTMLElement>('[role="checkbox"]')].filter(checkbox => !checkbox.closest('[hidden]')).map(checkbox => `${checkbox.getAttribute('aria-label')}: ${checkbox.getAttribute('aria-checked')}`),
			policy: section.querySelector('[role="radio"][aria-checked="true"]')?.textContent,
		};
	}

	test('Autopilot is offered only once preparation confirms it, and a remembered Agent Merge choice then selects it', async () => {
		const generation = new DeferredPromise<ISessionPullRequestDetails>();
		const sent: ISessionPullRequestChatOptions[] = [];
		const { widget } = createWidget({ prepare: () => generation.p }, undefined, {
			artifactIntegrations: true,
			preferences: { mergeMode: 'agent', primaryAction: 'sendToChat' },
			sendToChat: async options => { sent.push(options); },
		});
		const loading = modes(widget);
		element(widget, '.create-pr-submit').click();
		await timeout(0);
		await generation.complete(autopilotDetails);
		await widget.ready;
		assert.deepStrictEqual({ loading, sent, loaded: modes(widget), state: autopilotState(widget) }, {
			loading: ['Merge Manually (selected)', 'Auto-Merge'],
			sent: [{ draft: false, agentMerge: false }],
			loaded: ['Merge Manually', 'Autopilot (selected)', 'Auto-Merge'],
			state: {
				hidden: false,
				modeDescriptionHidden: true,
				rules: ['Automatically Address Reviews: true', 'Automatically Fix CI: true', 'Automatically Update Branch: true'],
				policy: 'Off',
			},
		});
	});

	for (const draft of [false, true]) {
		test(`submits the Autopilot rules shown and remembers them, requesting Mark Ready ${draft ? 'for a draft' : 'only for drafts'}`, async () => {
			const { widget, submissions, preferences } = createWidget({ prepare: async () => autopilotDetails }, undefined, {
				preferences: { autopilotOptions: { addressReviews: true, fixCI: true, resolveConflicts: true, markReady: true, merge: 'never' } },
			});
			await widget.ready;
			select(widget, 'Autopilot');
			if (draft) {
				element(widget, '.create-pr-draft [role="checkbox"]').click();
			}
			element(widget, '.create-pr-autopilot [role="checkbox"][aria-label="Automatically Fix CI"]').click();
			[...element(widget, '.create-pr-autopilot').querySelectorAll<HTMLElement>('[role="radio"]')].find(node => node.textContent === 'On')!.click();
			const state = autopilotState(widget);
			submit(widget);
			await timeout(0);
			const autopilot = { addressReviews: true, fixCI: false, resolveConflicts: true, markReady: draft, merge: 'always' };
			assert.deepStrictEqual({ state, submissions, remembered: preferences.read().autopilotOptions }, {
				state: {
					hidden: false,
					modeDescriptionHidden: true,
					rules: ['Automatically Address Reviews: true', 'Automatically Fix CI: false', 'Automatically Update Branch: true', ...(draft ? ['Automatically Mark Ready: true'] : [])],
					policy: 'On',
				},
				submissions: [{ title: details.title, description: details.description, draft, agentMerge: false, autopilot }],
				remembered: { ...autopilot, markReady: true },
			});
		});
	}

	test('hides Autopilot from hosts that do not offer it', async () => {
		const { widget } = createWidget(undefined, undefined, { artifactIntegrations: true, preferences: { mergeMode: 'autopilot' } });
		await widget.ready;
		assert.deepStrictEqual({ modes: modes(widget), hidden: element(widget, '.create-pr-autopilot').hidden }, {
			modes: ['Merge Manually', 'Agent Merge (selected)', 'Auto-Merge'],
			hidden: true,
		});
	});

	test('manual creation remains available after preparation fails', async () => {
		const { widget, submissions } = createWidget({ prepare: async () => { throw new Error('Offline'); } });
		await widget.ready;
		input(widget, 'input', 'Written manually');
		submit(widget);
		await timeout(0);
		assert.deepStrictEqual({
			submissions,
			loading: loadingState(widget),
		}, {
			submissions: [{ title: 'Written manually', description: '', draft: false, agentMerge: false }],
			loading: {
				spinners: [{ hidden: true, decorative: 'true' }, { hidden: true, decorative: 'true' }],
				busy: ['false', 'false'],
				statusHidden: false,
				status: 'Could not load pull request details: Offline Enter your own or retry.',
			},
		});
	});

	test('retry preserves user input while recovering generation', async () => {
		const retried = new DeferredPromise<ISessionPullRequestDetails>();
		let attempts = 0;
		const { widget } = createWidget({
			prepare: () => ++attempts === 1
				? Promise.resolve({ ...details, title: '', description: '', generationError: 'Unavailable' })
				: retried.p,
		});
		await widget.ready;
		input(widget, 'input', 'Keep this title');
		const retry = element(widget, '.create-pr-generation > .monaco-button');
		retry.focus();
		retry.click();
		const duringRetry = loadingState(widget);
		const focusRestored = dom.getActiveElement() === element(widget, 'input');
		await retried.complete(details);
		await timeout(0);
		assert.deepStrictEqual({
			attempts,
			duringRetry,
			focusRestored,
			title: element<HTMLInputElement>(widget, 'input').value,
			description: element<HTMLTextAreaElement>(widget, 'textarea').value,
			loading: loadingState(widget),
		}, {
			attempts: 2,
			duringRetry: {
				spinners: [{ hidden: false, decorative: 'true' }, { hidden: false, decorative: 'true' }],
				busy: ['true', 'true'],
				statusHidden: true,
				status: '',
			},
			focusRestored: true,
			title: 'Keep this title',
			description: details.description,
			loading: {
				spinners: [{ hidden: true, decorative: 'true' }, { hidden: true, decorative: 'true' }],
				busy: ['false', 'false'],
				statusHidden: true,
				status: '',
			},
		});
	});

	test('an empty generation error still offers retry and manual entry', async () => {
		const { widget } = createWidget({ prepare: async () => ({ ...details, title: '', description: '', generationError: '' }) });
		await widget.ready;
		assert.deepStrictEqual({
			status: element(widget, '[role="status"]').textContent,
			retryHidden: element(widget, '.create-pr-generation > .monaco-button').hidden,
		}, { status: 'Could not generate details. Enter your own or retry.', retryHidden: false });
	});

	for (const stage of ['preparation', 'creation'] as const) {
		test(`offers to sign in when ${stage} requires it and loads the details afterwards`, async () => {
			const message = 'Sign in to GitHub with repository access to create a pull request.';
			let preparations = 0;
			let signIns = 0;
			const signInRequired = new SessionPullRequestSignInRequiredError(message, async () => { signIns++; });
			const { widget, created } = createWidget({
				prepare: async () => {
					if (++preparations === 1 && stage === 'preparation') {
						throw signInRequired;
					}
					return details;
				},
				create: async () => { throw signInRequired; },
			});
			await widget.ready;
			if (stage === 'creation') {
				submit(widget);
				await timeout(0);
			}
			const status = () => ({
				hidden: element(widget, '.create-pr-generation').hidden,
				text: element(widget, '[role="status"]').textContent,
				button: element(widget, '.create-pr-generation > .monaco-button').textContent,
				error: element(widget, '[role="alert"]').hidden ? undefined : element(widget, '[role="alert"]').textContent,
			});
			const beforeSignIn = status();
			element(widget, '.create-pr-generation > .monaco-button').click();
			await timeout(0);
			assert.deepStrictEqual({ beforeSignIn, signIns, preparations, afterSignIn: status(), title: element<HTMLInputElement>(widget, 'input').value, created: created() }, {
				beforeSignIn: { hidden: false, text: message, button: 'Sign In', error: undefined },
				signIns: 1,
				preparations: 2,
				afterSignIn: { hidden: true, text: '', button: 'Retry', error: undefined },
				title: details.title,
				created: 0,
			});
		});
	}

	test('creation errors keep the form editable without losing input', async () => {
		const { widget, created } = createWidget({ create: async () => { throw new Error('Push rejected'); } });
		await widget.ready;
		input(widget, 'input', 'Keep my title');
		submit(widget);
		await timeout(0);
		assert.deepStrictEqual({
			title: element<HTMLInputElement>(widget, 'input').value,
			editable: !element<HTMLInputElement>(widget, 'input').disabled,
			error: element(widget, '[role="alert"]').textContent,
			submitting: widget.isSubmitting,
			created: created(),
		}, {
			title: 'Keep my title',
			editable: true,
			error: 'Could not create the pull request: Push rejected',
			submitting: false,
			created: 0,
		});
	});

	for (const field of ['input', 'textarea'] as const) {
		test(`failed keyboard submission restores ${field} focus and Escape handling`, async () => {
			const completion = new DeferredPromise<void>();
			let cancelled = 0;
			const { widget } = createWidget({ create: () => completion.p }, () => cancelled++);
			await widget.ready;
			const input = element<HTMLInputElement | HTMLTextAreaElement>(widget, field);
			input.focus();
			input.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, ctrlKey: !isMacintosh, metaKey: isMacintosh, bubbles: true }));
			const disabledDuringSubmission = input.disabled;
			await completion.error(new Error('Push rejected'));
			await timeout(0);
			const focused = dom.getActiveElement();
			focused?.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }));
			assert.deepStrictEqual({
				disabledDuringSubmission, focusRestored: focused === input, editable: !input.disabled,
				submitting: widget.isSubmitting, cancelled,
			}, {
				disabledDuringSubmission: true, focusRestored: true, editable: true,
				submitting: false, cancelled: 1,
			});
		});
	}

	test('a failed submission does not steal focus moved outside the form', async () => {
		const completion = new DeferredPromise<void>();
		const { widget } = createWidget({ create: () => completion.p });
		await widget.ready;
		widget.focus();
		element(widget, 'input').dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, ctrlKey: !isMacintosh, metaKey: isMacintosh, bubbles: true }));
		const outside = dom.append(document.body, dom.$('button', undefined, 'Another action'));
		store.add(toDisposable(() => outside.remove()));
		outside.focus();
		await completion.error(new Error('Push rejected'));
		await timeout(0);
		assert.strictEqual(dom.getActiveElement(), outside);
	});

	for (const group of ['After creation', 'Merge method']) {
		test(`failed keyboard submission restores the rebuilt ${group} radio`, async () => {
			const completion = new DeferredPromise<void>();
			let cancelled = 0;
			const { widget } = createWidget({ create: () => completion.p }, () => cancelled++);
			await widget.ready;
			select(widget, 'Auto-Merge');
			select(widget, 'Rebase');
			const selector = `[role="radiogroup"][aria-label="${group}"] [aria-checked="true"]`;
			const previousRadio = element(widget, selector);
			previousRadio.focus();
			previousRadio.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, ctrlKey: !isMacintosh, metaKey: isMacintosh, bubbles: true }));
			await completion.error(new Error('Push rejected'));
			await timeout(0);
			const currentRadio = element(widget, selector);
			const focused = dom.getActiveElement();
			focused?.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }));
			assert.deepStrictEqual({
				rebuilt: currentRadio !== previousRadio,
				focused: focused === currentRadio,
				label: currentRadio.textContent,
				submitting: widget.isSubmitting,
				cancelled,
			}, { rebuilt: true, focused: true, label: group === 'After creation' ? 'Auto-Merge' : 'Rebase', submitting: false, cancelled: 1 });
		});
	}

	for (const selector of ['[role="radio"][aria-checked="true"]', '.create-pr-buttons > .monaco-button', '.create-pr-submit', '.monaco-dropdown-button']) {
		test(`Escape from ${selector} cancels before the button consumes the key`, async () => {
			let cancelled = 0;
			const { widget } = createWidget(undefined, () => cancelled++, { sendToChat: async () => { } });
			await widget.ready;
			const control = element(widget, selector);
			control.focus();
			control.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }));
			assert.strictEqual(cancelled, 1);
		});
	}

	test('prevents duplicate submission while creating', async () => {
		const completion = new DeferredPromise<void>();
		let submissions = 0;
		const { widget } = createWidget({ create: async () => { submissions++; await completion.p; } });
		await widget.ready;
		submit(widget);
		submit(widget);
		const during = { submissions, submitting: widget.isSubmitting, inputDisabled: element<HTMLInputElement>(widget, 'input').disabled };
		await completion.complete();
		await timeout(0);
		assert.deepStrictEqual(during, { submissions: 1, submitting: true, inputDisabled: true });
	});

	test('supports keyboard submission, focus wrapping, and Escape', async () => {
		let cancelled = 0;
		const { widget, submissions } = createWidget(undefined, () => cancelled++);
		await widget.ready;
		widget.focus();
		element(widget, 'input').dispatchEvent(new KeyboardEvent('keydown', { keyCode: 9, shiftKey: true, bubbles: true }));
		const wrapped = dom.getActiveElement() === element(widget, '.create-pr-buttons > .monaco-button:last-child');
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, ctrlKey: !isMacintosh, metaKey: isMacintosh, bubbles: true }));
		await timeout(0);
		widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }));
		assert.deepStrictEqual({ wrapped, cancelled, submissions: submissions.length }, { wrapped: true, cancelled: 1, submissions: 1 });
	});

	test('disposal cancels preparation and ignores late results', async () => {
		const generation = new DeferredPromise<ISessionPullRequestDetails>();
		let token: CancellationToken | undefined;
		const { widget } = createWidget({ prepare: cancellation => { token = cancellation; return generation.p; } });
		widget.dispose();
		await generation.complete(details);
		await widget.ready;
		assert.deepStrictEqual({ cancelled: token?.isCancellationRequested, title: element<HTMLInputElement>(widget, 'input').value }, { cancelled: true, title: '' });
	});

	test('container relayout keeps the final Agent Merge controls scrollable after shrinking', async () => {
		const { host, anchor, contextView, relayout } = createContextView();
		contextView.show(anchor, {
			operationId: 'create-pr', prepare: async () => details,
			prepareChatRequest: async query => ({ query }), create: async () => { },
		});
		await timeout(0);
		const dialog = host.querySelector<HTMLElement>('.create-pull-request-widget')!;
		dialog.querySelector<HTMLElement>('[role="radio"][aria-label="Agent Merge"]')!.click();
		const body = dialog.querySelector<HTMLElement>('.create-pr-body')!;
		const controls = dialog.querySelectorAll<HTMLElement>('.create-pr-agent-merge [role="radio"]');
		const finalControl = controls[controls.length - 1];
		dialog.style.maxHeight = 'none';
		body.style.maxHeight = 'none';
		relayout();
		const initiallyFits = body.clientHeight === body.scrollHeight;

		body.style.maxHeight = '160px';
		relayout();
		const wheel = new WheelEvent('wheel', { deltaY: 10000, bubbles: true, cancelable: true });
		// Chromium gives synthetic legacy deltas the wrong sign; keep both representations consistent.
		Object.defineProperty(wheel, 'wheelDeltaY', { value: -10000 });
		body.dispatchEvent(wheel);
		const scrolledToEnd = Math.abs(body.scrollTop - (body.scrollHeight - body.clientHeight)) <= 1 && body.scrollTop > 0;
		const controlVisible = finalControl.getBoundingClientRect().top >= body.getBoundingClientRect().top
			&& finalControl.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom + 1;

		body.style.maxHeight = 'none';
		relayout();
		assert.deepStrictEqual({ initiallyFits, scrolledToEnd, controlVisible, scrollTopAfterGrowing: body.scrollTop }, {
			initiallyFits: true, scrolledToEnd: true, controlVisible: true, scrollTopAfterGrowing: 0,
		});
	});

	test('the real context view opens immediately and restores focus on Escape', async () => {
		const { host, anchor, contextView } = createContextView();
		const generation = new DeferredPromise<ISessionPullRequestDetails>();
		let cancellation: CancellationToken | undefined;
		let created = false;
		anchor.focus();
		contextView.show(anchor, {
			operationId: 'create-pr',
			prepareChatRequest: async query => ({ query }),
			prepare: token => { cancellation = token; return generation.p; },
			create: async () => { created = true; },
		});
		const dialog = host.querySelector<HTMLElement>('[role="dialog"]');
		assert.ok(dialog);
		const focusedInside = dialog.contains(dom.getActiveElement());
		dialog.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }));
		await generation.complete(details);
		await timeout(0);
		assert.deepStrictEqual({
			focusedInside,
			focusRestored: dom.getActiveElement() === anchor,
			cancelled: cancellation?.isCancellationRequested,
			hidden: !host.querySelector('[role="dialog"]'),
			created,
		}, { focusedInside: true, focusRestored: true, cancelled: true, hidden: true, created: false });
	});

	test('Accessibility Help does not discard the form or edits', async () => {
		const { host, anchor, contextService, contextView } = createContextView();
		contextView.show(anchor, { operationId: 'create-pr', prepare: async () => details, prepareChatRequest: async query => ({ query }), create: async () => { } });
		await timeout(0);
		const title = host.querySelector<HTMLInputElement>('input')!;
		title.value = 'Keep my draft';
		title.dispatchEvent(new Event('input', { bubbles: true }));
		const instantiationService = store.add(new TestInstantiationService());
		const help = store.add(instantiationService.invokeFunction(accessor => new SessionsChangesAccessibilityHelp().getProvider(accessor)));
		const popup = contextService.showContextView({
			getAnchor: () => anchor,
			render: container => {
				const content = dom.append(container, dom.$('div', { tabIndex: 0 }, help.provideContent()));
				content.focus();
				content.click();
				return toDisposable(() => content.remove());
			},
		});
		popup.close();
		help.onClose();
		assert.deepStrictEqual({
			formRetained: title.isConnected,
			title: title.value,
			focused: dom.getActiveElement() === title,
		}, { formRetained: true, title: 'Keep my draft', focused: true });
		contextView.close();
	});

	test('clicking outside dismisses the form without creating or stealing focus', async () => {
		const { host, anchor, contextView } = createContextView();
		let created = false;
		contextView.show(anchor, { operationId: 'create-pr', prepare: async () => details, prepareChatRequest: async query => ({ query }), create: async () => { created = true; } });
		await timeout(0);
		const outside = dom.append(host, dom.$('button', undefined, 'Another action'));
		outside.focus();
		outside.click();
		assert.deepStrictEqual({
			closed: !host.querySelector('[role="dialog"]'),
			focused: dom.getActiveElement() === outside,
			created,
		}, { closed: true, focused: true, created: false });
	});

	test('a sign-in dialog the form opened does not dismiss it, and the form loads the details afterwards', async () => {
		const { host, anchor, contextView } = createContextView();
		const signedIn = new DeferredPromise<void>();
		let preparations = 0;
		contextView.show(anchor, {
			operationId: 'create-pr',
			prepare: async () => {
				if (++preparations === 1) {
					throw new SessionPullRequestSignInRequiredError('Sign in with repository access.', () => signedIn.p);
				}
				return details;
			},
			prepareChatRequest: async query => ({ query }),
			create: async () => { },
		});
		await timeout(0);
		const signIn = host.querySelector<HTMLElement>('.create-pr-generation > .monaco-button');
		assert.ok(signIn);
		signIn.click();
		const signInDialogButton = dom.append(host, dom.$('button', undefined, 'Continue with GitHub'));
		store.add(toDisposable(() => signInDialogButton.remove()));
		signInDialogButton.click();
		const openDuringSignIn = !!host.querySelector('[role="dialog"]');
		await signedIn.complete();
		await timeout(0);
		assert.deepStrictEqual({
			openDuringSignIn,
			preparations,
			title: host.querySelector<HTMLInputElement>('[role="dialog"] input')?.value,
		}, { openDuringSignIn: true, preparations: 2, title: details.title });
	});

	for (const closedBy of ['its owner closes while signing in', 'its owner closes while it loads the details', 'the user closes while signing in'] as const) {
		const reopens = closedBy.startsWith('its owner');
		test(`a form that ${closedBy} ${reopens ? 'opens again with its content' : 'stays closed'} once signing in succeeds`, async () => {
			const { host, anchor, contextView } = createContextView();
			const signedIn = new DeferredPromise<void>();
			const reloaded = new DeferredPromise<ISessionPullRequestDetails>();
			const reopened: ICreatePullRequestFormSnapshot[] = [];
			let preparations = 0;
			contextView.show(anchor, {
				operationId: 'create-pr',
				prepare: () => ++preparations === 1
					? Promise.reject(new SessionPullRequestSignInRequiredError('Sign in with repository access.', () => signedIn.p))
					: reloaded.p,
				prepareChatRequest: async query => ({ query }),
				create: async () => { },
			}, { reopen: content => reopened.push(content) });
			await timeout(0);
			const dialog = host.querySelector<HTMLElement>('[role="dialog"]');
			const title = dialog?.querySelector<HTMLInputElement>('input');
			const signIn = dialog?.querySelector<HTMLElement>('.create-pr-generation > .monaco-button');
			assert.ok(dialog && title && signIn);
			title.value = 'Keep my title';
			title.dispatchEvent(new Event('input', { bubbles: true }));
			signIn.click();
			if (closedBy === 'its owner closes while it loads the details') {
				await signedIn.complete();
				await timeout(0);
			}
			if (closedBy === 'the user closes while signing in') {
				dialog.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }));
			} else {
				contextView.dispose();
			}
			await signedIn.complete();
			await reloaded.complete(details);
			await timeout(0);
			assert.deepStrictEqual({ closed: !host.querySelector('[role="dialog"]'), reopened }, {
				closed: true,
				reopened: reopens ? [{ chat: undefined, branchName: undefined, baseBranchName: undefined, content: { title: 'Keep my title', description: undefined } }] : [],
			});
		});
	}

	test('a form opens again from the latest button that shows its operation in its window, once the button is shown', () => {
		const openers = new CreatePullRequestFormOpeners();
		const creation: ISessionPullRequestCreation = { operationId: 'create-pr', prepare: async () => details, prepareChatRequest: async query => ({ query }), create: async () => { } };
		const snapshot = (title: string): ICreatePullRequestFormSnapshot => ({ chat: undefined, branchName: undefined, baseBranchName: undefined, content: { title } });
		const opened: string[] = [];
		const button = (name: string) => {
			// Rendered before it is added to its window, as an action bar renders its items.
			const container = dom.$('div');
			store.add(openers.register(creation, container, snapshot => opened.push(`${name} ${snapshot.content.title}`)));
			return container;
		};
		const windowId = dom.getWindowId(mainWindow);
		const replaced = button('replaced');
		const current = button('current');
		const notShown = button('not shown');
		for (const shown of [replaced, current]) {
			document.body.appendChild(shown);
			store.add(toDisposable(() => shown.remove()));
		}
		openers.open(creation, windowId, snapshot('First'));
		openers.open(creation, windowId + 1, snapshot('Other window'));
		current.remove();
		openers.open(creation, windowId, snapshot('Second'));
		notShown.remove();
		assert.deepStrictEqual(opened, ['current First', 'replaced Second']);
	});

	test('a form is not restored, nor opened, for another chat or branch than its content was written for', async () => {
		const { host, anchor, contextView } = createContextView();
		const creation: ISessionPullRequestCreation = { operationId: 'create-pr', prepare: async () => details, prepareChatRequest: async query => ({ query }), create: async () => { } };
		const chat = URI.parse('agent-host-copilot:/session-1#chat-1');
		const written = { chat: chat.toString(), branchName: 'feature', baseBranchName: 'main', content: { title: 'Written for feature' } };
		contextView.show(anchor, creation, { chat, branchName: 'other', baseBranchName: 'main', restore: written });
		const openedForOtherBranch = !!host.querySelector('[role="dialog"]');
		contextView.show(anchor, creation, { chat, branchName: 'feature', baseBranchName: 'main', restore: written });
		await timeout(0);
		assert.deepStrictEqual({ openedForOtherBranch, title: host.querySelector<HTMLInputElement>('[role="dialog"] input')?.value }, {
			openedForOtherBranch: false,
			title: 'Written for feature',
		});
		contextView.close();
	});

	test('a creation that needs a sign-in after the form closed offers to sign in from its notification and then opens the submitted form again', async () => {
		const { host, anchor, contextView, errors, prompts } = createContextView();
		let signIns = 0;
		const reopened: ICreatePullRequestFormSnapshot[] = [];
		contextView.show(anchor, {
			operationId: 'create-pr',
			prepare: async () => details,
			prepareChatRequest: async query => ({ query }),
			create: async () => { throw new SessionPullRequestSignInRequiredError('Sign in with repository access.', async () => { signIns++; }); },
		}, { branchName: 'feature', baseBranchName: 'main', reopen: snapshot => reopened.push(snapshot) });
		await timeout(0);
		const title = host.querySelector<HTMLInputElement>('[role="dialog"] input');
		const create = host.querySelector<HTMLElement>('.create-pr-buttons > .monaco-button:last-child');
		assert.ok(title && create);
		title.value = 'My own title';
		title.dispatchEvent(new Event('input', { bubbles: true }));
		create.click();
		await timeout(0);
		const offered = prompts.map(prompt => ({ message: prompt.message, choices: prompt.choices.map(choice => choice.label) }));
		// Signing in can render the form's button again, which disposes the view that kept the submitted content.
		contextView.dispose();
		prompts[0]?.choices[0]?.run();
		await timeout(0);
		assert.deepStrictEqual({ offered, signIns, errors, reopened }, {
			offered: [{ message: 'Sign in with repository access.', choices: ['Sign In'] }],
			signIns: 1,
			errors: [],
			reopened: [{ chat: undefined, branchName: 'feature', baseBranchName: 'main', content: { title: 'My own title', description: details.description } }],
		});
	});

	for (const dismissal of ['outside click', 'Escape']) {
		test(`${dismissal} preserves generated content and edits when reopening`, async () => {
			const { host, anchor, contextView } = createContextView();
			let attempts = 0;
			const creation: ISessionPullRequestCreation = {
				operationId: 'create-pr',
				prepareChatRequest: async query => ({ query }),
				prepare: async () => ++attempts === 1 ? details : { ...details, title: 'Regenerated title', description: 'Regenerated description' },
				create: async () => assert.fail('Must not create'),
			};
			contextView.show(anchor, creation);
			await timeout(0);
			const title = host.querySelector<HTMLInputElement>('input')!;
			title.value = 'Keep my edited title';
			title.dispatchEvent(new Event('input', { bubbles: true }));
			if (dismissal === 'Escape') {
				title.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }));
			} else {
				anchor.parentElement!.click();
			}
			const closed = !host.querySelector('[role="dialog"]');
			contextView.show(anchor, creation);
			const restoredImmediately = host.querySelector<HTMLInputElement>('input')!.value;
			await timeout(0);
			assert.deepStrictEqual({
				closed, restoredImmediately,
				title: host.querySelector<HTMLInputElement>('input')!.value,
				description: host.querySelector<HTMLTextAreaElement>('textarea')!.value,
			}, {
				closed: true, restoredImmediately: 'Keep my edited title',
				title: 'Keep my edited title', description: details.description,
			});
		});
	}

	for (const field of ['input', 'textarea'] as const) {
		test(`reopening during generation preserves an intentionally cleared ${field} and fills the untouched field`, async () => {
			const { host, anchor, contextView } = createContextView();
			const generation = new DeferredPromise<ISessionPullRequestDetails>();
			let attempts = 0;
			let cancellation: CancellationToken | undefined;
			const creation: ISessionPullRequestCreation = {
				operationId: 'create-pr',
				prepareChatRequest: async query => ({ query }),
				prepare: token => {
					cancellation ??= token;
					return ++attempts === 1 ? generation.p : Promise.resolve(details);
				},
				create: async () => assert.fail('Must not create'),
			};
			contextView.show(anchor, creation);
			const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(field)!;
			input.value = 'Temporary';
			input.dispatchEvent(new Event('input', { bubbles: true }));
			input.value = '';
			input.dispatchEvent(new Event('input', { bubbles: true }));
			anchor.parentElement!.click();
			contextView.show(anchor, creation);
			await timeout(0);
			await generation.complete({ ...details, title: 'Late title', description: 'Late description' });
			await timeout(0);
			assert.deepStrictEqual({
				cancelled: cancellation?.isCancellationRequested,
				title: host.querySelector<HTMLInputElement>('input')!.value,
				description: host.querySelector<HTMLTextAreaElement>('textarea')!.value,
			}, {
				cancelled: true,
				title: field === 'input' ? '' : details.title,
				description: field === 'textarea' ? '' : details.description,
			});
		});
	}

	for (const action of ['Cancel', 'Create PR', 'Send Create PR Message']) {
		test(`${action} discards previously preserved form content`, async () => {
			const { host, anchor, contextView } = createContextView();
			let created = 0;
			let sent = 0;
			const creation: ISessionPullRequestCreation = {
				operationId: 'create-pr', prepare: async () => details,
				prepareChatRequest: async query => ({ query }), create: async () => { created++; },
			};
			const options = { sendToChat: async () => { sent++; } };
			contextView.show(anchor, creation, options);
			await timeout(0);
			const title = host.querySelector<HTMLInputElement>('input')!;
			title.value = 'Temporary title';
			title.dispatchEvent(new Event('input', { bubbles: true }));
			anchor.parentElement!.click();
			contextView.show(anchor, creation, options);
			await timeout(0);
			const restored = host.querySelector<HTMLInputElement>('input')!.value;
			if (action === 'Cancel') {
				host.querySelector<HTMLElement>('.create-pr-buttons > .monaco-button')!.click();
			} else {
				host.querySelector<HTMLElement>('.monaco-dropdown-button')!.click();
				chooseMenuAction(action);
			}
			await timeout(0);
			const closed = !host.querySelector('[role="dialog"]');
			contextView.show(anchor, creation, options);
			await timeout(0);
			assert.deepStrictEqual({
				restored, closed, created, sent,
				title: host.querySelector<HTMLInputElement>('input')!.value,
				description: host.querySelector<HTMLTextAreaElement>('textarea')!.value,
			}, {
				restored: 'Temporary title', closed: true,
				created: action === 'Create PR' ? 1 : 0, sent: action === 'Send Create PR Message' ? 1 : 0,
				title: details.title, description: details.description,
			});
		});
	}

	for (const change of ['creation', 'chat', 'branchName', 'baseBranchName'] as const) {
		test(`saved form content is not reused after changing ${change}`, async () => {
			const { host, anchor, contextView } = createContextView();
			const creation: ISessionPullRequestCreation = {
				operationId: 'create-pr', prepare: async () => details,
				prepareChatRequest: async query => ({ query }), create: async () => assert.fail('Must not create'),
			};
			const options = { chat: URI.parse('agent-session:/session'), branchName: details.branchName, baseBranchName: details.baseBranchName };
			contextView.show(anchor, creation, options);
			await timeout(0);
			const title = host.querySelector<HTMLInputElement>('input')!;
			title.value = 'Another context';
			title.dispatchEvent(new Event('input', { bubbles: true }));
			contextView.close();
			contextView.show(anchor, change === 'creation' ? { ...creation } : creation, {
				...options, ...(change === 'creation' ? {} : change === 'chat' ? { chat: options.chat.with({ fragment: 'peer' }) } : { [change]: 'another-branch' }),
			});
			await timeout(0);
			const newTitle = host.querySelector<HTMLInputElement>('input')!.value;
			contextView.close();
			contextView.show(anchor, creation, options);
			await timeout(0);
			assert.deepStrictEqual({
				newTitle, originalTitle: host.querySelector<HTMLInputElement>('input')!.value,
			}, {
				newTitle: details.title, originalTitle: change === 'creation' ? 'Another context' : details.title,
			});
		});
	}

	for (const action of ['create', 'sendToChat'] as const) {
		test(`failed ${action} preserves text after dismissal and reopening`, async () => {
			const { host, anchor, contextView, errors } = createContextView();
			const fail = async () => { throw new Error('Submission failed'); };
			const creation: ISessionPullRequestCreation = {
				operationId: 'create-pr', prepare: async () => details,
				prepareChatRequest: async query => ({ query }), create: fail,
			};
			contextView.show(anchor, creation, { sendToChat: fail });
			await timeout(0);
			const description = host.querySelector<HTMLTextAreaElement>('textarea')!;
			description.value = 'Keep my edited description';
			description.dispatchEvent(new Event('input', { bubbles: true }));
			if (action === 'sendToChat') {
				host.querySelector<HTMLElement>('.monaco-dropdown-button')!.click();
				chooseMenuAction('Send Create PR Message');
			} else {
				host.querySelector<HTMLElement>('.create-pr-submit')!.click();
			}
			await timeout(0);
			const errorVisible = action === 'create' ? errors.length === 1 : !host.querySelector<HTMLElement>('[role="alert"]')!.hidden;
			anchor.parentElement!.click();
			contextView.show(anchor, creation);
			await timeout(0);
			assert.deepStrictEqual({
				errorVisible, title: host.querySelector<HTMLInputElement>('input')!.value,
				description: host.querySelector<HTMLTextAreaElement>('textarea')!.value,
			}, { errorVisible: true, title: details.title, description: 'Keep my edited description' });
		});
	}

	test('reopening refreshes prepared identity and capabilities without replacing saved text', async () => {
		const { host, anchor, contextView } = createContextView();
		const context = { workingDirectory: 'file:///repo', repository: details.repository, branchName: details.branchName, baseBranchName: details.baseBranchName };
		const refreshedContext = { ...context, upstreamBranchName: 'origin/fix/keyboard-navigation' };
		const submissions: ISessionPullRequestOptions[] = [];
		let attempts = 0;
		const creation: ISessionPullRequestCreation = {
			operationId: 'create-pr', prepareChatRequest: async query => ({ query }),
			prepare: async () => ++attempts === 1
				? { ...details, context }
				: { ...details, context: refreshedContext, autoMergeAllowed: false, description: 'Regenerated description' },
			create: async options => { submissions.push(options); },
		};
		contextView.show(anchor, creation);
		await timeout(0);
		contextView.close();
		contextView.show(anchor, creation);
		await timeout(0);
		const autoMergeDisabled = host.querySelector('[role="radio"][aria-label="Auto-Merge"]')!.getAttribute('aria-disabled');
		host.querySelector<HTMLElement>('.create-pr-submit')!.click();
		await timeout(0);
		assert.deepStrictEqual({ attempts, autoMergeDisabled, submissions }, {
			attempts: 2, autoMergeDisabled: 'true',
			submissions: [{ title: details.title, description: details.description, draft: false, agentMerge: false, expectedContext: refreshedContext }],
		});
	});

	for (const outcome of ['success', 'failure'] as const) {
		test(`creation ${outcome} cannot close or steal focus from a newer form after a session switch`, async () => {
			const { host, anchor, contextView, errors } = createContextView();
			const completion = new DeferredPromise<void>();
			contextView.show(anchor, { operationId: 'create-pr', prepare: async () => details, prepareChatRequest: async query => ({ query }), create: () => completion.p });
			await timeout(0);
			const input = host.querySelector<HTMLInputElement>('input')!;
			input.focus();
			input.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, ctrlKey: !isMacintosh, metaKey: isMacintosh, bubbles: true }));
			const outside = dom.append(host, dom.$('button', undefined, 'Another action'));
			outside.click();
			const closedWhileSubmitting = !host.querySelector('[role="dialog"]');
			contextView.close();
			contextView.show(anchor, { operationId: 'create-pr', prepare: async () => ({ ...details, title: 'Another session' }), prepareChatRequest: async query => ({ query }), create: async () => { } });
			await timeout(0);
			const newInput = host.querySelector<HTMLInputElement>('input')!;
			newInput.focus();
			const error = new Error('Push rejected');
			if (outcome === 'success') {
				await completion.complete();
			} else {
				await completion.error(error);
			}
			await timeout(0);
			assert.deepStrictEqual({
				closedWhileSubmitting,
				title: host.querySelector<HTMLInputElement>('input')?.value,
				focusRetained: dom.getActiveElement() === newInput,
				errors,
			}, {
				closedWhileSubmitting: true, title: 'Another session', focusRetained: true,
				errors: outcome === 'failure' ? [error] : [],
			});
			contextView.close();
		});
	}

	test('direct creation closes immediately, restores focus, and completes in the background', async () => {
		const { host, anchor, contextView } = createContextView();
		const completion = new DeferredPromise<void>();
		const submissions: ISessionPullRequestOptions[] = [];
		let created = 0;
		anchor.focus();
		contextView.show(anchor, {
			operationId: 'create-pr', prepare: async () => details,
			prepareChatRequest: async query => ({ query }),
			create: async options => { submissions.push(options); await completion.p; },
		}, undefined, () => created++);
		await timeout(0);
		host.querySelector<HTMLElement>('.create-pr-submit')!.click();
		const duringCreation = {
			closed: !host.querySelector('[role="dialog"]'),
			focused: dom.getActiveElement() === anchor,
			created,
		};
		await completion.complete();
		await timeout(0);
		assert.deepStrictEqual({ duringCreation, created, submissions }, {
			duringCreation: { closed: true, focused: true, created: 0 }, created: 1,
			submissions: [{ title: details.title, description: details.description, draft: false, agentMerge: false }],
		});
	});
});
