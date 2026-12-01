/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createSandbox } from 'sinon';
import { $, scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { IAction } from '../../../../../base/common/actions.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, observableValue, waitForState } from '../../../../../base/common/observable.js';
import { extUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { AccessibilitySignal, IAccessibilitySignalService } from '../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { SESSIONS_MARK_AS_DONE_CONFETTI_SETTING } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IResourceEditorInput } from '../../../../../platform/editor/common/editor.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IGitHubAccountClient } from '../../../../../platform/github/common/account/account.js';
import { IssueSearchItem } from '../../../../../platform/github/common/core/search.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IInputBox, IQuickInputService, IQuickPick, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IChatService } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IsSessionsWindowContext } from '../../../../../workbench/common/contextkeys.js';
import { ChatEntitlementContextKeys } from '../../../../../workbench/services/chat/common/chatEntitlementService.js';
import { IChatModel, IChatRequestNeedsInputInfo } from '../../../../../workbench/contrib/chat/common/model/chatModel.js';
import { MockChatService } from '../../../../../workbench/contrib/chat/test/common/chatService/mockChatService.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { SESSIONS_FOCUS_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { SessionsList } from '../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { SessionsGrouping, SessionsSorting } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { ISessionsProvidersService, SessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsRecentWorkspacesService } from '../../../../../workbench/contrib/sessions/browser/sessionsRecentWorkspacesService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISendRequestSentEvent, ISessionsChangeEvent, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { ISessionWorkspacesService } from '../../../../../workbench/contrib/sessions/common/sessionWorkspaces.js';
import { TestSessionWorkspacesService } from '../../../../../workbench/contrib/sessions/test/browser/testSessionWorkspacesService.js';
import { GitHubApiClient } from '../../../../../workbench/services/github/browser/githubApiClient.js';
import { DEFAULT_EDITOR_ASSOCIATION } from '../../../../../workbench/common/editor.js';
import { IEditorService, MODAL_GROUP } from '../../../../../workbench/services/editor/common/editorService.js';
import { ISession, ISessionArtifact, ISessionWorkspace, SessionArtifactKind } from '../../../../../workbench/services/sessions/common/session.js';
import { ITextFileService } from '../../../../../workbench/services/textfile/common/textfiles.js';
import { IUserDataProfileService } from '../../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { FocusEditorInput, InboxFocusControl, observeSessionFocus } from '../../browser/views/inboxFocus.js';
import { FocusManager } from '../../browser/views/focusManager.js';
import { ISessionFocusService, SessionFocusService } from '../../browser/sessionFocus.js';
import { SessionFocusTool } from '../../browser/sessionFocusTool.js';
import { createListHarness, createTestSession } from './sessionsListTestUtils.js';

suite('Inbox focus priorities', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const identity = upcastPartial<IUriIdentityService>({ extUri });

	async function setupFocus(existing?: ReturnType<typeof workbenchInstantiationService>, workspaces = new TestSessionWorkspacesService()) {
		const instantiation = existing ?? workbenchInstantiationService({}, store);
		if (!existing) {
			instantiation.stub(ISessionsManagementService, { onDidChangeSessions: Event.None, getSessions: () => [] });
		}
		const files = store.add(new FileService(new NullLogService()));
		const profile = instantiation.get(IUserDataProfileService).currentProfile;
		store.add(files.registerProvider(profile.location.scheme, store.add(new InMemoryFileSystemProvider())));
		await files.createFolder(profile.location);
		instantiation.stub(IFileService, files);
		instantiation.stub(IUriIdentityService, identity);
		instantiation.stub(IStorageService, store.add(new InMemoryStorageService()));
		instantiation.stub(ISessionWorkspacesService, workspaces);
		let dirty = false;
		instantiation.stub(ITextFileService, upcastPartial<ITextFileService>({ isDirty: () => dirty }));
		const model = store.add(instantiation.createInstance(SessionFocusService));
		model.setEnabled(true);
		instantiation.stub(ISessionFocusService, model);
		await model.ready;
		return { files, model, instantiation, setDirty: (value: boolean) => { dirty = value; } };
	}

	async function selectItem(quickInput: IQuickInputService, label: string) {
		await timeout(0);
		const picker = quickInput.currentQuickInput as IQuickPick<IQuickPickItem>;
		const item = picker.items.find(item => item.label === label);
		assert.ok(item, `Missing ${label}`);
		picker.activeItems = [item];
		await quickInput.accept();
	}

	test('chooses the GitHub item type and folder before showing repository results, all anchored to Focus', async () => {
		const instantiation = workbenchInstantiationService({}, store);
		instantiation.stub(IUriIdentityService, identity);
		instantiation.stub(IStorageService, store.add(new InMemoryStorageService()));
		instantiation.stub(ISessionsService, {});
		const sessionsChanged = store.add(new Emitter<ISessionsChangeEvent>());
		const sessions: ISession[] = [];
		const provider = upcastPartial<ISessionsProvider>({ id: 'test', getSessions: () => sessions, onDidChangeSessions: Event.None });
		const providers = store.add(instantiation.createInstance(SessionsProvidersService));
		store.add(providers.registerProvider(provider));
		instantiation.stub(ISessionsProvidersService, providers);
		instantiation.stub(ISessionsManagementService, { onDidSendRequest: Event.None, onDidChangeSessions: sessionsChanged.event });
		instantiation.stub(ISessionsRecentWorkspacesService, { getRecentWorkspaces: () => [], isWorkspaceDismissed: uri => uri.path === '/acme/dismissed', onDidChangeRecentWorkspaces: Event.None });
		const workspaces = new TestSessionWorkspacesService();
		instantiation.stub(ISessionWorkspacesService, workspaces);
		const quickInput = instantiation.get(IQuickInputService);
		const calls: string[] = [];
		const searched = store.add(new Emitter<void>());
		const account = upcastPartial<IGitHubAccountClient>({
			search: upcastPartial<IGitHubAccountClient['search']>({
				issuesAndPullRequests: async (query, _token, options) => {
					calls.push(`${query} ${options?.query?.sort}-${options?.query?.order}`);
					searched.fire();
					return { total_count: 2, incomplete_results: false, items: [31, 17].map(number => upcastPartial<IssueSearchItem>({ number, title: 'Repository result', html_url: `https://github.com/acme/one/issues/${number}` })) };
				}
			})
		});
		instantiation.stubInstance(GitHubApiClient, {
			...Disposable.None,
			authenticate: async scopes => { calls.push(`authenticate ${scopes.join(',')}`); },
			withClient: (task, token) => task(account, token ?? CancellationToken.None),
		});
		const host = document.body.appendChild($('div'));
		store.add(toDisposable(() => host.remove()));
		await setupFocus(instantiation, workspaces);
		const control = store.add(instantiation.createInstance(FocusManager, host, undefined, async () => { }));
		const toolbar = host.querySelector<HTMLElement>('.session-focus-tools')!;
		const button = toolbar.querySelector<HTMLElement>('.monaco-button')!;
		control.focus();
		assert.strictEqual(document.activeElement, button);
		const currentPicker = async () => {
			await timeout(0);
			const picker = quickInput.currentQuickInput as IQuickPick<IQuickPickItem>;
			assert.strictEqual(picker?.anchor, toolbar);
			return picker;
		};
		const select = async (label: string) => {
			await currentPicker();
			await selectItem(quickInput, label);
		};
		for (const type of ['Issue', 'Pull Request']) {
			button.click();
			await select(`Use a GitHub ${type}`);
			if (type === 'Issue') {
				const folders = await currentPicker();
				assert.deepStrictEqual(folders.items.map(item => item.label), ['$(folder-opened) Browse...']);
				for (const repo of ['one', 'one', 'dismissed']) {
					sessions.push(createTestSession(`session${sessions.length}`, { workspaceLabel: repo, folders: [URI.parse(`https://github.com/acme/${repo}`)] }).session);
				}
				sessionsChanged.fire({ added: sessions, removed: [], changed: [] });
				assert.deepStrictEqual(folders.items.map(item => item.label), ['Recent', '$(folder) one', '', '$(folder-opened) Browse...']);
				await select('$(folder) one');
			} else {
				workspaces.managedWorkspaces.set([{
					uri: URI.file('/work.code-workspace'), name: 'Work', owned: true,
					folders: [URI.file('/one'), URI.parse('https://github.com/acme/two')],
				}], undefined);
				await select('two');
			}
			const picker = await currentPicker();
			if (type === 'Issue') {
				assert.deepStrictEqual([picker.sortByLabel, picker.items.map(item => item.label)], [false, ['#31 Repository result', '#17 Repository result']]);
				picker.value = 'https://github.com/acme/two/issues/17';
				await timeout(0);
				assert.strictEqual(picker.items.length, 0);
				const typedSearch = Event.toPromise(searched.event);
				picker.value = 'layout is:closed';
				await typedSearch;
				const nextSearch = Event.toPromise(searched.event);
				picker.value = 'https://github.com/acme/one/issues/17';
				await nextSearch;
				await timeout(0);
				assert.deepStrictEqual(picker.items.map(item => item.label), ['#17 Repository result']);
				await selectItem(quickInput, '#17 Repository result');
				await timeout(0);
				assert.strictEqual((quickInput.currentQuickInput as IInputBox).value, 'Repository result');
				quickInput.currentQuickInput?.hide();
			} else {
				control.dispose();
				assert.strictEqual(quickInput.currentQuickInput, undefined);
			}
			await timeout(0);
		}
		assert.deepStrictEqual(calls, ['authenticate repo', 'repo:acme/one is:issue is:open assignee:@me updated-desc', 'repo:acme/one is:issue is:open assignee:@me "layout" "is:closed" updated-desc', 'repo:acme/one is:issue is:open assignee:@me 17 updated-desc', 'authenticate repo', 'repo:acme/two is:pr is:open assignee:@me updated-desc']);
	});

	test('changing the experimental setting mounts and disposes the complete feature only in an eligible Inbox', async () => {
		const configuration = new TestConfigurationService();
		store.add(configuration.onDidChangeConfigurationEmitter);
		const eligible = observableValue('inboxWithChat', true);
		const instantiation = workbenchInstantiationService({}, store);
		instantiation.stub(IUriIdentityService, identity);
		instantiation.stub(ISessionWorkspacesService, new TestSessionWorkspacesService());
		instantiation.stub(IStorageService, store.add(new InMemoryStorageService()));
		const sent = store.add(new Emitter<ISendRequestSentEvent>());
		instantiation.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({ onDidSendRequest: sent.event }));
		instantiation.stub(ISessionsService, upcastPartial<ISessionsService>({}));
		const { model } = await setupFocus(instantiation);
		await model.add({ text: 'Multi-folder handoff' });
		const host = $('div');
		const { session } = createTestSession('Multi-folder handoff');
		const list = upcastPartial<SessionsList>({ appliesScopeBarPick: () => false });
		let opened: { input: FocusEditorInput; group: number } | undefined;
		instantiation.stub(IEditorService, {}, 'openEditor', async (input: FocusEditorInput, _options: object, group: number) => { opened = { input, group }; });
		const focus = observeSessionFocus(configuration, eligible, () => instantiation.createInstance(InboxFocusControl, host, list));
		store.add(autorun(reader => { focus.read(reader); }));
		const set = async (value: boolean) => {
			const key = SESSIONS_FOCUS_ENABLED_SETTING;
			await configuration.setUserConfiguration(key, value);
			configuration.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER, affectedKeys: new Set([key]), change: { keys: [key], overrides: [] }, affectsConfiguration: id => id === key,
			});
		};
		const send = () => sent.fire(upcastPartial<ISendRequestSentEvent>({ session, isNewSession: false }));
		const managerAvailable = () => focus.get()?.showManager.get() ?? false;
		const states = [managerAvailable()];
		await set(true);
		states.push(managerAvailable());
		focus.get()!.openManager();
		assert.ok(opened?.group === MODAL_GROUP && opened.input instanceof FocusEditorInput);
		await set(false);
		assert.ok(opened.input.isDisposed());
		send();
		const whileOff = model.focuses.get()[0].activity;
		states.push(managerAvailable());
		await set(true);
		send();
		eligible.set(false, undefined);
		states.push(managerAvailable());
		eligible.set(true, undefined);
		assert.deepStrictEqual({ states, notice: host.childElementCount, whileOff, activity: model.focuses.get()[0].activity[session.sessionId]?.kind }, {
			states: [false, true, false, false], notice: 0, whileOff: {}, activity: undefined,
		});
	});

	test('the empty prompt creates a workspace focus inline and stays dismissed across remounts', async () => {
		const uri = URI.file('/work.code-workspace');
		const { model, instantiation } = await setupFocus(undefined, new TestSessionWorkspacesService([{ uri, name: 'Work', owned: true, folders: [] }]));
		const host = mainWindow.document.body.appendChild($('.monaco-workbench'));
		store.add(toDisposable(() => host.remove()));
		const list = upcastPartial<SessionsList>({ appliesScopeBarPick: () => false, focus: () => { } });
		const mount = () => store.add(instantiation.createInstance(InboxFocusControl, host, list));
		let control = mount();
		const prompt = () => host.querySelector<HTMLElement>('[aria-label="Set a focus…"]')!;
		prompt().click();
		const input = host.querySelector('input')!;
		assert.strictEqual(mainWindow.document.activeElement, input);
		host.querySelector<HTMLElement>('[aria-haspopup="listbox"]')!.click();
		await selectItem(instantiation.get(IQuickInputService), 'Work');
		input.value = 'Ship keyboard navigation';
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		const [focus] = await waitForState(model.focuses, items => items.length > 0);
		assert.deepStrictEqual([focus.text, focus.workspace, host.childElementCount, control.showManager.get()], ['Ship keyboard navigation', uri.toString(), 0, true]);
		await model.remove(focus.id);
		assert.strictEqual(control.showManager.get(), false);
		host.querySelector<HTMLElement>('[aria-label="Dismiss Focus Prompt"]')!.click();
		control.dispose();
		control = mount();
		assert.deepStrictEqual([host.childElementCount, control.showManager.get()], [0, true]);
	});

	test('the composer disables save for blank titles and closing it discards the draft and restores focus', async () => {
		const { model, instantiation } = await setupFocus();
		const host = mainWindow.document.body.appendChild($('.monaco-workbench'));
		store.add(toDisposable(() => host.remove()));
		store.add(instantiation.createInstance(InboxFocusControl, host, upcastPartial<SessionsList>({ appliesScopeBarPick: () => false })));
		const prompt = host.querySelector<HTMLElement>('[aria-label="Set a focus…"]')!;
		prompt.click();
		const input = host.querySelector('input')!;
		const save = host.querySelector<HTMLElement>('[aria-label="Set Focus"]')!;
		const disabled = () => save.getAttribute('aria-disabled') === 'true';
		const states = [disabled()];
		for (const text of ['Draft', '  ', 'Discard this']) {
			input.value = text;
			input.dispatchEvent(new InputEvent('input'));
			states.push(disabled());
		}
		host.querySelector<HTMLElement>('[aria-label="Close Focus Input"]')!.click();
		assert.deepStrictEqual([states, host.contains(input), mainWindow.document.activeElement === prompt, model.focuses.get()], [[true, false, true, false], false, true, []]);
	});

	test('a focus header retains its draft on recycle and offers the same edit and clear actions as time passes', () => runWithFakedTimers({ startTime: new Date(2026, 10, 1, 23, 59, 59).getTime() }, async () => {
		const { model, instantiation } = await setupFocus();
		await model.add({ text: 'Original' });
		const session = createTestSession('Linked work').session;
		await model.setLink(model.focuses.get()[0].id, session, { kind: 'linked' });
		const host = mainWindow.document.body.appendChild($('.monaco-workbench'));
		store.add(toDisposable(() => host.remove()));
		const list = upcastPartial<SessionsList>({ appliesScopeBarPick: () => false, focus: () => { } });
		let menuActions: readonly IAction[] = [];
		instantiation.stub(IContextMenuService, { showContextMenu: delegate => { menuActions = delegate.getActions?.() ?? []; } });
		const control = store.add(instantiation.createInstance(InboxFocusControl, host, list));
		const sections = derived(reader => control.sections(reader));
		const render = () => {
			const [section] = sections.get();
			const label = host.appendChild($('span'));
			label.textContent = section.label;
			const toolbar = host.appendChild($('div'));
			const rendered = store.add(section.render(label, toolbar));
			return { label, toolbar, dispose: () => { rendered.dispose(); label.remove(); toolbar.remove(); } };
		};
		let header = render();
		header.label.click();
		const input = host.querySelector('input')!;
		input.value = 'Uncommitted';
		input.setSelectionRange(2, 5);
		header.dispose();
		header = render();
		assert.deepStrictEqual([input.isConnected, mainWindow.document.activeElement === input, input.value, input.selectionStart, input.selectionEnd], [true, true, 'Uncommitted', 2, 5]);
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		assert.strictEqual(header.label.textContent, 'Original');
		await timeout(1000);
		header.dispose();
		header = render();
		sections.get()[0].showContextMenu(header.label);
		assert.deepStrictEqual([menuActions.map(action => action.label), model.priority(session)], [['Edit Focus', 'Clear Focus'], 0]);
		await menuActions[0].run();
		const rename = header.label.querySelector('input')!;
		rename.value = 'Updated';
		rename.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		await waitForState(model.focuses, items => items[0]?.text === 'Updated');
		header.dispose();
		header = render();
		sections.get()[0].showContextMenu(header.label);
		await menuActions.find(action => action.label === 'Clear Focus')!.run();
		await waitForState(model.focuses, items => items.length === 0);
		assert.ok(host.querySelector('[aria-label="Set a focus…"]'));
	}));

	test('limits matches by workspace identity, then explains the strongest available evidence', async () => {
		const old = URI.file('/a.code-workspace');
		const file = URI.file('/renamed.code-workspace');
		const folder = URI.file('/shared');
		const { model } = await setupFocus(undefined, new TestSessionWorkspacesService([{ uri: file, name: 'Renamed', folders: [folder], owned: true, previousUris: [old] }]));
		const url = 'https://github.com/acme/app/pull/42';
		await model.add({ text: 'Multi-folder handoff', workspace: old.toString(), reference: { kind: 'pr', url, branch: { repository: 'acme/fork', name: 'handoff' } } });
		const make = (workspaceFile: URI | undefined, repository: string, title: string, linked = false): ISession => {
			const { session } = createTestSession(title, { workspaceFile, workspaceResource: folder, repository });
			const workspace = session.workspace.get()!;
			return {
				...session,
				workspace: constObservable({ ...workspace, folders: workspace.folders.map(f => ({ ...f, gitRepository: { ...f.gitRepository!, branchName: 'handoff' } })) }),
				artifacts: constObservable(linked ? [{ id: 'ref', label: 'Reference', kind: SessionArtifactKind.PullRequest, isGitHub: true, isArtifact: false, link: URI.parse(url) }] : []),
			};
		};
		assert.deepStrictEqual([
			make(file, 'acme/fork', 'Multi-folder handoff', true),
			make(file, 'acme/fork', 'Multi-folder handoff'),
			make(file, 'acme/other', 'Fix multi-folder handoff'),
			make(file, 'acme/other', 'Theme cleanup'),
			make(URI.file('/b.code-workspace'), 'acme/fork', 'Multi-folder handoff', true),
			make(undefined, 'acme/fork', 'Multi-folder handoff', true),
		].map(session => model.evidence(model.focuses.get()[0], session)), ['PR #42 in acme/app', 'On PR branch handoff', 'Title mentions "multi folder handoff"', undefined, undefined, undefined]);
	});

	test('matches distinctive single-word and unsegmented focus titles, not short incidental words', async () => {
		const { model } = await setupFocus();
		// allow-any-unicode-next-line
		const titles = ['Accessibility', '改进工作区会话管理功能', 'Fix'];
		for (const text of titles) {
			await model.add({ text });
		}
		assert.deepStrictEqual(model.focuses.get().map(focus => !!model.evidence(focus, createTestSession(focus.text).session)), [true, true, false]);
	});

	test('a linked row follows the strongest live evidence, not the focus title or an unaccepted proposal', async () => {
		const { model } = await setupFocus();
		const url = 'https://github.com/acme/app/pull/42';
		await model.add({ text: 'Manual focus' });
		await model.add({ text: 'Keyboard navigation', reference: { kind: 'pr', url, branch: { repository: 'acme/app', name: 'feature' } } });
		const [manual, github] = model.focuses.get();
		const base = createTestSession('Keyboard navigation', { repository: 'acme/app' }).session;
		const initialWorkspace = base.workspace.get()!;
		const workspace = observableValue('workspace', initialWorkspace);
		const artifacts = observableValue<readonly ISessionArtifact[]>('artifacts', []);
		const session = { ...base, workspace, artifacts };
		const snapshots: (string | undefined)[] = [];
		store.add(autorun(reader => {
			const reason = model.reason(session, reader);
			if (reason !== snapshots.at(-1)) {
				snapshots.push(reason);
			}
		}));
		await model.setLink(github.id, session, { kind: 'proposed', reason: 'Changes keyboard navigation' });
		assert.strictEqual(model.priority(session), undefined);
		await model.setLink(manual.id, session, { kind: 'linked' });
		await model.setLink(github.id, session, { kind: 'linked' });
		workspace.set({ ...initialWorkspace, folders: initialWorkspace.folders.map(f => ({ ...f, gitRepository: { ...f.gitRepository!, branchName: 'feature' } })) }, undefined);
		artifacts.set([{ id: 'ref', label: 'PR', kind: SessionArtifactKind.PullRequest, link: URI.parse(url), isGitHub: true, isArtifact: false }], undefined);
		artifacts.set([], undefined);
		workspace.set(initialWorkspace, undefined);
		assert.deepStrictEqual(snapshots, [
			'Suggested link to Keyboard navigation: Changes keyboard navigation', 'Linked by you', 'Accepted suggestion: Changes keyboard navigation',
			'On PR branch feature', 'PR #42 in acme/app', 'On PR branch feature', 'Accepted suggestion: Changes keyboard navigation',
		]);
	});

	test('renaming focuses preserves workspace links, bullet syntax and handwritten notes across reload', async () => {
		const { model, files, instantiation } = await setupFocus();
		const uri = URI.file('/a.code-workspace');
		const session = createTestSession('Implementation', { workspaceFile: uri }).session;
		await model.add({ text: 'First', workspace: uri.toString() });
		const [first] = model.focuses.get();
		await model.setLink(first.id, session, { kind: 'linked' });
		const file = model.document.resource;
		const original = (await files.readFile(file)).value.toString();
		await files.writeFile(file, VSBuffer.fromString(`${original}2) Another\n   a handwritten note\n`));
		await model.document.refresh();
		await model.rename(model.focuses.get()[1].id, '[x] Literal');
		const second = model.focuses.get()[1];
		await model.rename(first.id, 'Renamed');
		model.dispose();
		const restored = store.add(instantiation.createInstance(SessionFocusService));
		restored.setEnabled(true);
		await restored.ready;
		assert.deepStrictEqual({
			focuses: restored.focuses.get().map(f => [f.id, f.text, f.workspace]),
			priority: restored.priority(session), markdown: (await files.readFile(file)).value.toString(),
		}, {
			focuses: [[first.id, 'Renamed', uri.toString()], [second.id, '[x] Literal', undefined]],
			priority: 0, markdown: `${original.replace('First', 'Renamed')}2) [ ] [x] Literal <!-- focus:${second.id} -->\n   a handwritten note\n`,
		});
		restored.dispose();
	});

	test('links the exact GitHub item without a user turn, but not a mention, another repository, or a dismissed match', async () => {
		const instantiation = workbenchInstantiationService({}, store);
		const artifacts = observableValue<readonly ISessionArtifact[]>('artifacts', []);
		const session = { ...createTestSession('Track the fix').session, artifacts };
		instantiation.stub(ISessionsManagementService, { onDidChangeSessions: Event.None, getSessions: () => [session] });
		const { model } = await setupFocus(instantiation);
		const issue = 'https://github.com/acme/app/issues/42';
		const pr = 'https://github.com/acme/app/pull/43';
		for (const [url, kind] of [[issue, 'issue'], [pr, 'pr']] as const) {
			await model.add({ text: url, reference: { url, kind } });
		}
		const record = (url: string, kind: SessionArtifactKind, isArtifact: boolean) => ({ id: url, label: url, kind, link: URI.parse(url), isGitHub: true, isArtifact });
		const snapshots: (number | undefined)[] = [];
		store.add(autorun(reader => { snapshots.push(model.priority(session, reader)); }));
		artifacts.set([record(issue, SessionArtifactKind.Issue, false), record(pr.replace('/acme/', '/other/'), SessionArtifactKind.PullRequest, true)], undefined);
		assert.strictEqual(model.priority(session), undefined);
		artifacts.set([record(issue, SessionArtifactKind.Issue, true)], undefined);
		assert.strictEqual(model.reason(session), 'Issue #42 in acme/app');
		artifacts.set([], undefined);
		const [first, second] = model.focuses.get();
		await model.setLink(first.id, session, { kind: 'proposed', reason: 'Mentions this issue' });
		await model.setLink(first.id, session, { kind: 'dismissed' });
		artifacts.set([record(issue, SessionArtifactKind.Issue, true), record(pr, SessionArtifactKind.PullRequest, true)], undefined);
		assert.deepStrictEqual([model.priority(session), model.focuses.get().map(f => f.activity[session.sessionId]?.kind), await model.setLink(second.id, session, { kind: 'proposed', reason: 'Already linked' })], [1, ['dismissed', 'linked'], false]);
		model.unlink(second.id, session.sessionId);
		model.setEnabled(false);
		model.setEnabled(true);
		await model.ready;
		assert.deepStrictEqual([model.priority(session), model.focuses.get().map(f => f.activity[session.sessionId]?.kind)], [undefined, ['dismissed', 'dismissed']]);
		artifacts.set([], undefined);
		assert.deepStrictEqual(snapshots.filter((value, i) => !i || snapshots[i - 1] !== value), [undefined, 0, undefined, 1, undefined]);
	});

	test('saved Markdown and UI share priorities; decisions survive renaming and reload', async () => {
		const { files, model, instantiation, setDirty } = await setupFocus();
		const file = model.document.resource;
		const notes = 'Notes\n```md\n- Not a focus\n```\n- [x] Already done\n';
		const updated = new Promise<void>(resolve => store.add(autorun(reader => {
			if (model.focuses.read(reader).length === 2) {
				resolve();
			}
		})));
		await files.writeFile(file, VSBuffer.fromString(`${notes}- First\n- [ ] Second\n  - A note about Second\n`));
		await updated;
		const { session } = createTestSession('Work');
		const proposal = { kind: 'proposed', reason: 'Works on the change' } as const;
		await model.setLink(model.focuses.get()[0].id, session, proposal);
		const first = model.focuses.get()[0].id;
		await model.setLink(first, session, { kind: 'dismissed' });
		await model.setLink(model.focuses.get()[1].id, session, { kind: 'linked' });
		const second = model.focuses.get()[1].id;
		setDirty(true);
		await assert.rejects(model.document.move(second, first), /Save your changes/);
		setDirty(false);
		await model.document.move(second, first);
		const content = (await files.readFile(file)).value.toString();
		assert.strictEqual(content, `${notes}- [ ] Second <!-- focus:${second} -->\n  - A note about Second\n- First <!-- focus:${first} -->\n`);
		await files.writeFile(file, VSBuffer.fromString(content.replace('Second', 'Renamed')));
		const restored = store.add(instantiation.createInstance(SessionFocusService));
		restored.setEnabled(true);
		await restored.ready;
		assert.deepStrictEqual([restored.focuses.get().map(f => f.text), restored.priority(session), await restored.setLink(first, session, proposal)], [['Renamed', 'First'], 0, false]);
	});

	for (const confetti of ['enabled', 'disabled', 'reduced motion']) {
		test(`the inline Mark as Done action removes its Markdown item and priority (confetti: ${confetti})`, async () => {
			const { model, files, instantiation, setDirty } = await setupFocus();
			const completed = new DeferredPromise<string>();
			const failed = new DeferredPromise<string>();
			const signals: AccessibilitySignal[] = [];
			const telemetry = new TestExperimentTriggerTelemetryService();
			instantiation.stub(ITelemetryService, telemetry);
			instantiation.stub(IConfigurationService, new TestConfigurationService({ [SESSIONS_MARK_AS_DONE_CONFETTI_SETTING]: confetti !== 'disabled' }));
			instantiation.stub(IAccessibilityService, new class extends TestAccessibilityService {
				override isMotionReduced() { return confetti === 'reduced motion'; }
				override status(message: string) { void completed.complete(message); }
			}());
			instantiation.stub(IAccessibilitySignalService, { playSignal: async signal => { signals.push(signal); } });
			instantiation.stub(INotificationService, { error: error => { void failed.complete(String(error)); } });
			instantiation.stub(ISessionsService, {});
			instantiation.stub(ISessionsManagementService, {});
			await model.add({ text: 'Ship' });
			await model.add({ text: 'Follow up' });
			const [first, remaining] = model.focuses.get();
			const { session } = createTestSession('Implementation');
			await model.setLink(first.id, session, { kind: 'linked' });
			const host = mainWindow.document.body.appendChild($('.monaco-workbench'));
			store.add(toDisposable(() => host.remove()));
			store.add(instantiation.createInstance(FocusManager, host, undefined, async () => { }));
			const list = host.querySelector<HTMLElement>('.monaco-list')!;
			const check = host.querySelector<HTMLElement>('[role="button"][aria-label="Mark Ship as done"]')!;
			assert.strictEqual(mainWindow.getComputedStyle(check).visibility, 'hidden');
			list.focus();
			assert.strictEqual(mainWindow.getComputedStyle(check).visibility, 'visible');
			list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', keyCode: 9, bubbles: true, cancelable: true }));
			assert.strictEqual(mainWindow.document.activeElement?.ariaLabel, 'Mark Ship as done', `Tab focused ${mainWindow.document.activeElement?.tagName}.${mainWindow.document.activeElement?.className}; action tabindex=${check.tabIndex}`);
			check.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', keyCode: 9, bubbles: true }));
			setDirty(true);
			check.click();
			assert.match(await failed.p, /Save your changes/);
			assert.deepStrictEqual([mainWindow.getComputedStyle(check).visibility, model.priority(session), signals.length, telemetry.triggers.length, host.querySelector('.animation-overlay')], ['visible', 0, 0, 0, null]);
			setDirty(false);
			for (const type of ['keydown', 'keyup']) {
				check.dispatchEvent(new KeyboardEvent(type, { key: ' ', code: 'Space', keyCode: 32, bubbles: true, cancelable: true }));
			}
			const announced = await completed.p;
			assert.deepStrictEqual({
				announced, active: model.focuses.get().map(f => f.text), priority: model.priority(session), archived: session.isArchived.get(),
				file: (await files.readFile(model.document.resource)).value.toString(), focus: mainWindow.document.activeElement === list && host.querySelector('.monaco-list-row.focused')?.textContent,
				animated: !!host.querySelector('.animation-confetti-particle'), signals, triggers: telemetry.triggers,
			}, {
				announced: 'Completed Ship.', active: ['Follow up'], priority: undefined, archived: false,
				file: `# Focus\n\n- [ ] Follow up <!-- focus:${remaining.id} -->\n`, focus: 'Follow upAll Workspaces',
				animated: confetti === 'enabled', signals: confetti === 'enabled' ? [AccessibilitySignal.confetti] : [],
				triggers: confetti === 'reduced motion' ? [] : [`config.${SESSIONS_MARK_AS_DONE_CONFETTI_SETTING}`],
			});
			await model.remove(remaining.id);
			assert.strictEqual(mainWindow.document.activeElement?.textContent, 'Add Focus...');
		});
	}

	test('Edit Focus Markdown opens a personal file and follows the active profile', async () => {
		const { model, files, instantiation } = await setupFocus();
		const profiles = instantiation.get(IUserDataProfileService);
		const original = profiles.currentProfile;
		await model.add({ text: 'Personal work' });
		await profiles.updateCurrentProfile({ ...original, id: 'alternate', location: URI.joinPath(original.location, 'alternate') });
		const opened = new Promise<IResourceEditorInput>(resolve => instantiation.stub(IEditorService, {}, 'openEditor', async (input: IResourceEditorInput) => {
			resolve(input);
		}));
		const host = mainWindow.document.body.appendChild($('div'));
		store.add(toDisposable(() => host.remove()));
		instantiation.stub(ISessionsService, {});
		instantiation.stub(ISessionsManagementService, {});
		store.add(instantiation.createInstance(FocusManager, host, undefined, async () => { }));
		const markdown = Array.from(host.querySelectorAll<HTMLElement>('.monaco-button')).find(button => button.textContent === 'Edit Focus Markdown');
		assert.ok(markdown);
		markdown.click();
		const { resource, options } = await opened;
		assert.deepStrictEqual([resource.toString(), options?.override, (await files.readFile(resource)).value.toString(), model.focuses.get()], [
			URI.joinPath(profiles.currentProfile.location, 'focus.md').toString(), DEFAULT_EDITOR_ASSOCIATION.id, '# Focus\n\n', [],
		]);
		await profiles.updateCurrentProfile(original);
		assert.deepStrictEqual(model.focuses.get().map(f => f.text), ['Personal work']);
	});

	test('Manage Focus distinguishes same-title priorities by scope and can remove a single link', async () => {
		const uri = URI.file('/work.code-workspace');
		const { model, instantiation } = await setupFocus(undefined, new TestSessionWorkspacesService([{ uri, name: 'Work', owned: true, folders: [] }]));
		await model.add({ text: 'Ship' });
		await model.add({ text: 'Ship', workspace: uri.toString() });
		const [global, scoped] = model.focuses.get();
		const session = createTestSession('Implementation', { workspaceFile: uri }).session;
		await model.setLink(global.id, session, { kind: 'linked' });
		await model.setLink(scoped.id, session, { kind: 'linked' });
		const host = mainWindow.document.body.appendChild($('.monaco-workbench'));
		store.add(toDisposable(() => host.remove()));
		let actions: readonly IAction[] = [];
		instantiation.stub(IContextMenuService, { showContextMenu: delegate => { actions = delegate.getActions?.() ?? []; } });
		instantiation.stub(ISessionsService, {});
		store.add(instantiation.createInstance(FocusManager, host, undefined, async () => { }));
		const rows = Array.from(host.querySelectorAll<HTMLElement>('.monaco-list-row'));
		rows[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
		const removing = actions.find(action => action.id === 'focus.unlinkSession')!.run();
		await selectItem(instantiation.get(IQuickInputService), 'Implementation');
		await removing;
		assert.deepStrictEqual({
			scopes: rows.map(row => [row.querySelector('.label-description')?.textContent, row.getAttribute('aria-label')]),
			priority: model.priority(session),
		}, { scopes: [['All Workspaces', 'Ship, All Workspaces'], ['Work', 'Ship, Work']], priority: 1 });
	});

	test('accepting a suggestion promotes the session below pending confirmations without reopening Inbox', async () => {
		const sessions = ['approval', 'candidate', 'unrelated', 'dismissed'].map((name, i) => createTestSession(name, { createdAt: new Date(i + 1) }).session);
		const [approval, candidate, , dismissed] = sessions;
		const { instantiationService, createContainer } = createListHarness(store, sessions);
		const chats = new MockChatService();
		instantiationService.stub(IChatService, chats);
		instantiationService.stub(ISessionsListModelService, store.add(instantiationService.createInstance(SessionsListModelService)));
		const pending = observableValue<IChatRequestNeedsInputInfo | undefined>('pending', { title: 'Run tests?' });
		chats.addSession(upcastPartial<IChatModel>({ sessionResource: approval.mainChat.get().resource, requestNeedsInput: pending, getRequests: () => [], onDidChange: Event.None }));
		const candidateInput = observableValue<IChatRequestNeedsInputInfo | undefined>('candidateInput', undefined);
		chats.addSession(upcastPartial<IChatModel>({ sessionResource: candidate.mainChat.get().resource, requestNeedsInput: candidateInput, getRequests: () => [], onDidChange: Event.None }));
		const { model: focus, files } = await setupFocus(instantiationService);
		await focus.add({ text: 'Ship the workspace picker' });
		await focus.add({ text: 'Tests' });
		const [period, second] = focus.focuses.get().map(f => f.id);
		for (const session of [candidate, dismissed]) {
			await focus.setLink(period, session, { kind: 'proposed', reason: 'Changes the workspace picker' });
		}
		const control = observableValue<InboxFocusControl | undefined>('focusControl', undefined);
		const list = store.add(instantiationService.createInstance(SessionsList, createContainer(), {
			grouping: () => SessionsGrouping.Inbox, sorting: () => SessionsSorting.Updated, onSessionOpen: () => { },
			getFocusPriority: (session, reader) => control.read(reader)?.priority(session, reader),
			focusSections: derived(reader => control.read(reader)?.sections(reader) ?? []),
		}));
		list.layout(600, 400);
		const host = createContainer();
		control.set(store.add(instantiationService.createInstance(InboxFocusControl, host, list)), undefined);
		const dialog = createContainer();
		let menuActions: readonly IAction[] = [];
		instantiationService.stub(IContextMenuService, { showContextMenu: delegate => { menuActions = delegate.getActions?.() ?? []; } });
		store.add(instantiationService.createInstance(FocusManager, dialog, undefined, async () => { }));
		const quickInput = instantiationService.get(IQuickInputService);
		const review = async (session: ISession, decision: string) => {
			dialog.querySelector<HTMLElement>('.monaco-list-row')!.click();
			const reviewAction = menuActions.find(action => action.label === 'Review Suggested Links');
			assert.ok(reviewAction);
			const reviewing = reviewAction.run();
			await selectItem(quickInput, session.title.get());
			await selectItem(quickInput, decision);
			await reviewing;
		};
		const order = async () => {
			await new Promise<void>(resolve => store.add(scheduleAtNextAnimationFrame(mainWindow, () => resolve(), -1000)));
			return list.getTreeSnapshot().flatMap(node => node.type === 'section' && node.id.startsWith('inbox:') ? [[node.label, ...node.children.flatMap(row => row.type === 'session' ? [row.session.sessionId] : [])]] : []);
		};
		const proposed = await order();
		await review(dismissed, 'Dismiss for This Focus');
		await review(candidate, 'Accept Link');
		const accepted = await order();
		candidateInput.set({ title: 'Approve changes?' }, undefined);
		const waiting = await order();
		candidateInput.set(undefined, undefined);
		const resumed = await order();
		await focus.setLink(second, sessions[2], { kind: 'linked' });
		await focus.setLink(second, candidate, { kind: 'linked' });
		const both = await order();
		const waitForTop = (id: string) => new Promise<void>(resolve => store.add(autorun(reader => {
			if (focus.focuses.read(reader)[0]?.id === id) {
				resolve();
			}
		})));
		const rows = () => Array.from(dialog.querySelectorAll<HTMLElement>('.monaco-list-row')).sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index));
		const priorities = dialog.querySelector<HTMLElement>('.monaco-list')!;
		const transfer = new DataTransfer();
		rows()[1].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
		rows()[0].dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
		rows()[0].dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer }));
		await waitForTop(second);
		const dropped = await order();
		const fromDisk = await files.readFile(focus.document.resource);
		assert.ok(fromDisk.value.toString().indexOf(second) < fromDisk.value.toString().indexOf(period));
		rows()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
		priorities.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown', altKey: true }));
		await waitForTop(period);
		const keyboard = await order();
		assert.ok(mainWindow.document.activeElement === priorities && rows()[1].classList.contains('focused'));
		rows()[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
		const moves = menuActions.filter(action => action.id === 'focus.moveUp' || action.id === 'focus.moveDown');
		assert.deepStrictEqual(moves.map(action => [action.label, action.enabled]), [['Move Up', true], ['Move Down', false]]);
		await moves[0].run();
		assert.deepStrictEqual(await order(), dropped);
		menuActions = [];
		priorities.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'F10', keyCode: 121, shiftKey: true }));
		const down = menuActions.find(action => action.id === 'focus.moveDown');
		assert.ok(down?.enabled);
		await down.run();
		await files.writeFile(focus.document.resource, fromDisk.value);
		await waitForTop(second);
		const edited = await order();
		pending.set(undefined, undefined);
		const afterApproval = await order();
		await focus.remove(period);
		await focus.remove(second);
		const needsYou = ['Needs you', 'approval'];
		const first = 'Ship the workspace picker';
		const other = 'Everything else';
		assert.deepStrictEqual({ proposed, accepted, waiting, resumed, both, dropped, keyboard, edited, afterApproval, cleared: await order() }, {
			proposed: [needsYou, [other, 'dismissed', 'unrelated', 'candidate']],
			accepted: [needsYou, [first, 'candidate'], [other, 'dismissed', 'unrelated']],
			waiting: [['Needs you', 'candidate', 'approval'], [other, 'dismissed', 'unrelated']], resumed: accepted,
			both: [needsYou, [first, 'candidate'], ['Tests', 'unrelated'], [other, 'dismissed']],
			dropped: [needsYou, ['Tests', 'unrelated', 'candidate'], [other, 'dismissed']],
			keyboard: both, edited: dropped,
			afterApproval: [['Tests', 'unrelated', 'candidate'], [other, 'dismissed', 'approval']],
			cleared: [['Inbox', 'dismissed', 'unrelated', 'candidate', 'approval']],
		});
	});

	test('agent reads and proposes only for its invoking session, never confirms a link', async () => {
		const workspace = URI.file('/a.code-workspace');
		const { model: focus, instantiation } = await setupFocus();
		await focus.add({ text: 'Ship multi-folder support', workspace: workspace.toString() });
		const { session } = createTestSession('Implementation', { workspaceFile: workspace });
		const { session: other } = createTestSession('Other', { workspaceFile: URI.file('/b.code-workspace') });
		const context = store.add(new ContextKeyService(new TestConfigurationService({ [SESSIONS_FOCUS_ENABLED_SETTING]: true })));
		IsSessionsWindowContext.bindTo(context).set(true);
		ChatContextKeys.enabled.bindTo(context).set(true);
		const hidden = ChatEntitlementContextKeys.Setup.hidden.bindTo(context);
		const tool = new SessionFocusTool(focus, upcastPartial<ISessionsManagementService>({
			getSessionForChatResource: resource => [session, other].find(s => extUri.isEqual(s.resource, resource)) === session ? { session, chat: session.mainChat.get() } : undefined,
			getSession: resource => extUri.isEqual(resource, other.resource) ? other : undefined,
		}), context, instantiation.get(INotificationService));
		const invoke = (caller: URI, parameters: Record<string, string>) => tool.invoke({
			callId: 'call', toolId: 'vscode_sessionFocus', originatingChatResource: caller, context: { sessionResource: session.resource }, parameters,
		});
		const focusId = focus.focuses.get()[0].id;
		const propose = { action: 'propose', reason: 'Implements the new folder picker', focusId };
		assert.deepStrictEqual((await invoke(session.resource, { action: 'read' })).content, [{ kind: 'text', value: JSON.stringify([{ focusId, focus: 'Ship multi-folder support', status: 'unlinked' }]) }]);
		const unavailable = (await invoke(other.resource, { action: 'read' })).content;
		await invoke(other.resource, propose);
		await invoke(session.resource, propose);
		await invoke(session.resource, { action: 'linked', focusId });
		await focus.add({ text: 'Tests' });
		await tool.confirmUserMessage(session.resource, 'Do not add this session to my focus.');
		await tool.confirmUserMessage(session.resource, 'This is part of my focus.');
		assert.deepStrictEqual(Object.values(focus.focuses.get()[0].activity).map(entry => entry.kind), ['proposed']);
		await tool.confirmUserMessage(session.resource, 'This is part of my focus: Ship multi-folder support.');
		hidden.set(true);
		await tool.confirmUserMessage(session.resource, 'Link this session to my focus: Tests.');
		assert.deepStrictEqual({ disabled: (await invoke(session.resource, { action: 'read' })).content, outside: unavailable, links: Object.entries(focus.focuses.get()[0].activity).map(([id, entry]) => [id, entry.kind]) }, {
			disabled: [{ kind: 'text', value: 'No focus is available for this session.' }],
			outside: [{ kind: 'text', value: 'No focus is available for this session.' }],
			links: [[session.sessionId, 'linked']],
		});
		assert.deepStrictEqual(focus.focuses.get()[1].activity, {});
	});

	test('a first-turn focus decision follows the permanent session ID, not another workspace', async () => {
		const workspace = URI.file('/a.code-workspace');
		const { model: focus } = await setupFocus();
		await focus.add({ text: 'Ship the workspace picker', workspace: workspace.toString() });
		const period = focus.focuses.get()[0].id;
		const session = (title: string, workspaceFile = workspace) => createTestSession(title, { workspaceFile }).session;
		const draft = session('Draft');
		const permanent = session('Picker implementation');
		await focus.setLink(period, draft, { kind: 'linked' });
		focus.migrateSessionIdentities([{ from: draft.sessionId, to: permanent }]);
		const linked = focus.focuses.get()[0].activity;
		await focus.setLink(period, draft, { kind: 'proposed', reason: 'Changes the picker' });
		focus.migrateSessionIdentities([{ from: draft.sessionId, to: session('Other', URI.file('/b.code-workspace')) }]);
		const expected = { [permanent.sessionId]: { kind: 'linked', title: 'Picker implementation', resource: permanent.resource.toString() } };
		assert.deepStrictEqual([linked, focus.focuses.get()[0].activity], [expected, expected]);
	});

	test('reconciles persisted links and dismissals when a provider restores a replacement identity', async () => {
		const { model, instantiation } = await setupFocus();
		await model.add({ text: 'Testing' });
		await model.add({ text: 'Release' });
		const [linked, dismissed] = model.focuses.get().map(f => f.id);
		const old = createTestSession('Old').session;
		await model.setLink(linked, old, { kind: 'linked' });
		await model.setLink(dismissed, old, { kind: 'proposed', reason: 'Release work' });
		await model.setLink(dismissed, old, { kind: 'dismissed' });
		model.dispose();
		const restored = store.add(instantiation.createInstance(SessionFocusService));
		const replacement = { ...createTestSession('Restored').session, previousIdentities: [old] };
		restored.restorePreviousIdentities([replacement]);
		restored.setEnabled(true);
		await restored.ready;
		assert.deepStrictEqual(restored.focuses.get().map(f => Object.entries(f.activity).map(([id, entry]) => [id, entry.kind, entry.resource])), [
			[[replacement.sessionId, 'linked', replacement.resource.toString()]],
			[[replacement.sessionId, 'dismissed', replacement.resource.toString()]],
		]);
	});

	test('a handoff during the first edit of a handwritten focus saves the link on the replacement', async () => {
		const { model, files } = await setupFocus();
		await files.writeFile(model.document.resource, VSBuffer.fromString('- Ship\n'));
		await model.document.refresh();
		const draft = createTestSession('Draft').session;
		const permanent = createTestSession('Permanent').session;
		const saving = model.setLink(model.focuses.get()[0].id, draft, { kind: 'linked' });
		model.migrateSessionIdentities([{ from: draft.sessionId, to: permanent }]);
		assert.deepStrictEqual([await saving, model.priority(draft), model.priority(permanent)], [true, undefined, 0]);
	});

	test('a disabled focus retains a handed-off link until its workspace is known and the session unarchives', async () => {
		const { model } = await setupFocus();
		const workspaceFile = URI.file('/a.code-workspace');
		await model.add({ text: 'Testing', workspace: workspaceFile.toString() });
		const draft = createTestSession('Draft', { workspaceFile }).session;
		await model.setLink(model.focuses.get()[0].id, draft, { kind: 'linked' });
		const target = createTestSession('Restored', { workspaceFile, isArchived: true });
		const workspace = observableValue<ISessionWorkspace | undefined>('workspace', undefined);
		const to = { ...target.session, workspace };
		model.setEnabled(false);
		model.migrateSessionIdentities([{ from: draft.sessionId, to }]);
		model.setEnabled(true);
		await model.ready;
		const before = model.priority(to);
		target.isArchived.set(false, undefined);
		const unarchived = model.priority(to);
		workspace.set(target.session.workspace.get(), undefined);
		assert.deepStrictEqual([before, unarchived, model.priority(to), model.priority(draft)], [undefined, undefined, 0, undefined]);
	});

	test('a disabled service neither reads nor watches the Focus document', async () => {
		const { model, files, instantiation } = await setupFocus();
		model.dispose();
		const sandbox = createSandbox();
		store.add(toDisposable(() => sandbox.restore()));
		const read = sandbox.spy(files, 'readFile');
		const watch = sandbox.spy(files, 'createWatcher');
		const fresh = store.add(instantiation.createInstance(SessionFocusService));
		await fresh.ready;
		const disabled = [read.callCount, watch.callCount];
		fresh.setEnabled(true);
		await fresh.ready;
		const close = sandbox.spy(watch.firstCall.returnValue, 'dispose');
		fresh.setEnabled(false);
		assert.deepStrictEqual([disabled, read.callCount, watch.callCount, close.calledOnce], [[0, 0], 1, 1, true]);
	});
});
