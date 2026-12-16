/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, derived, IObservable, observableValue, transaction } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { fromAgentHostUri, toAgentHostContentUri, toAgentHostUri } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IMultiDiffSourceResolver, IMultiDiffSourceResolverService } from '../../../multiDiffEditor/browser/multiDiffSourceResolverService.js';
import { IChat, ISession, ISessionChangeset, ISessionFileChange, ISessionWorkspace, UNCOMMITTED_CHANGES_CHANGESET_ID } from '../../../../services/sessions/common/session.js';
import { ChangesMultiDiffSourceResolver, getChangesEditorChanges, observeChangesEditorChat } from '../../browser/changesMultiDiffSourceResolver.js';
import { ChangesViewMode, SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING, toggleSessionChangesTestFilesSeparated } from '../../../sessions/common/changes.js';
import type { IChangesRepository, IChangesRepositoryGroup } from '../../../sessions/common/changesRepositories.js';
import { ISessionChangesService } from '../../../../services/sessions/common/sessionChangesService.js';
import { ISessionsService } from '../../../sessions/browser/sessionsService.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../sessions/common/sessionsManagement.js';
import { IChangesSessionObservables, IChangesViewService } from '../../../sessions/common/changesViewService.js';
import { ITestSessionWithChat, ITestShownChat, sessionHostServiceOf, testGridPanes } from '../../../sessions/test/browser/sessionHostTestUtils.js';

function noSessions(): ISessionsService {
	return new class extends mock<ISessionsService>() {
		readonly activeSession = constObservable<ITestSessionWithChat | undefined>(undefined);
		readonly mainWindowActiveSession = constObservable<ITestSessionWithChat | undefined>(undefined);
		readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
		readonly gridShown = constObservable<readonly (ITestSessionWithChat | undefined)[]>([]);
		override readonly slotPanes = testGridPanes(this.gridShown);
	}();
}

function noManagement(): ISessionsManagementService {
	return new class extends mock<ISessionsManagementService>() {
		override readonly onDidChangeSessions = Event.None;
		override getSession(): ISession | undefined { return undefined; }
	}();
}

suite('ChangesMultiDiffSourceResolver', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createResolver(
		changesViewService: IChangesViewService,
		resolverService: IMultiDiffSourceResolverService,
		sessionChangesService: ISessionChangesService,
		sessionHostService: ReturnType<typeof sessionHostServiceOf>,
		sessionsManagementService: ISessionsManagementService,
		configurationService = new TestConfigurationService(),
		storageService = disposables.add(new InMemoryStorageService()),
	): ChangesMultiDiffSourceResolver {
		return new ChangesMultiDiffSourceResolver(changesViewService, resolverService, sessionChangesService, sessionHostService, sessionsManagementService, configurationService, storageService);
	}

	test('publishes file changes while the active session remains loading', async () => {
		const sessionResource = URI.parse('agent-host:test-session');
		const sourceResource = URI.parse('changes-multi-diff-source:test-session');
		const branchChange = createChange('/workspace/branch.ts');
		const turnChange = createChange('/workspace/turn.ts');
		const activeChanges = observableValue<readonly ISessionFileChange[]>('activeChanges', [branchChange]);
		const loading = observableValue('loading', true);

		const changesViewService = new class extends mock<IChangesViewService>() {
			override readonly activeSessionResourceObs = observableValue<URI | undefined>(this, sessionResource);
			override readonly activeSessionChangesObs = activeChanges;
			override readonly activeSessionLoadingObs = loading;
			override readonly viewModeObs = observableValue<ChangesViewMode>(this, ChangesViewMode.List);
		}();
		let resolver: IMultiDiffSourceResolver | undefined;
		const resolverService = new class extends mock<IMultiDiffSourceResolverService>() {
			override registerResolver(value: IMultiDiffSourceResolver) {
				resolver = value;
				return Disposable.None;
			}
		}();
		const sessionChangesService = new class extends mock<ISessionChangesService>() {
			override getChatResource(): URI | undefined { return undefined; }
			override getSessionResource(resource: URI): URI | undefined {
				return resource.toString() === sourceResource.toString() ? sessionResource : undefined;
			}
		}();
		disposables.add(createResolver(changesViewService, resolverService, sessionChangesService, sessionHostServiceOf(disposables, noSessions()), noManagement()));
		const source = await resolver!.resolveDiffSource(sourceResource, CancellationToken.None);
		const observedChanges: string[][] = [];
		const recordChanges = () => observedChanges.push(source.resources.value.map(item => item.modifiedUri!.path));

		recordChanges();
		disposables.add(source.resources.onDidChange(recordChanges));
		activeChanges.set([turnChange], undefined);

		assert.deepStrictEqual(observedChanges, [
			['/workspace/branch.ts'],
			['/workspace/turn.ts'],
		]);
	});

	test('publishes the changes of a visible session that is not the active one', async () => {
		const sessionResource = URI.parse('agent-host:test-session');
		const sourceResource = URI.parse('changes-multi-diff-source:test-session');
		const sessionChanges = observableValue<readonly ISessionFileChange[]>('sessionChanges', [createChange('/workspace/visible.ts')]);
		let chainsCreated = 0;
		const visibleSession = upcastPartial<ITestSessionWithChat>({ sessionId: 'visible', resource: sessionResource });
		const sessionsService = new class extends mock<ISessionsService>() {
			readonly activeSession = constObservable<ITestSessionWithChat | undefined>(upcastPartial<ITestSessionWithChat>({ sessionId: 'active', resource: URI.parse('agent-host:active') }));
			readonly mainWindowActiveSession = constObservable<ITestSessionWithChat | undefined>(undefined);
			readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
			readonly gridShown = constObservable<readonly (ITestSessionWithChat | undefined)[]>([visibleSession]);
			override readonly slotPanes = testGridPanes(this.gridShown);
		}();
		const changesViewService = new class extends mock<IChangesViewService>() {
			override readonly viewModeObs = observableValue<ChangesViewMode>(this, ChangesViewMode.List);
			override getSessionChanges() {
				chainsCreated++;
				return upcastPartial<IChangesSessionObservables>({ resourceObs: constObservable<URI | undefined>(sessionResource), changesObs: sessionChanges, loadingObs: constObservable(false) });
			}
		}();
		let resolver: IMultiDiffSourceResolver | undefined;
		const resolverService = new class extends mock<IMultiDiffSourceResolverService>() {
			override registerResolver(value: IMultiDiffSourceResolver) {
				resolver = value;
				return Disposable.None;
			}
		}();
		const sessionChangesService = new class extends mock<ISessionChangesService>() {
			override getChatResource(): URI | undefined { return undefined; }
			override getSessionResource(): URI { return sessionResource; }
		}();
		// The resolver and its listeners go before the hosts they observe.
		const resolverStore = disposables.add(new DisposableStore());
		resolverStore.add(createResolver(changesViewService, resolverService, sessionChangesService, sessionHostServiceOf(disposables, sessionsService), noManagement()));
		const source = await resolver!.resolveDiffSource(sourceResource, CancellationToken.None);
		const observed: string[][] = [];
		const record = () => observed.push(source.resources.value.map(item => item.modifiedUri!.path));

		record();
		resolverStore.add(source.resources.onDidChange(record));
		sessionChanges.set([createChange('/workspace/updated.ts')], undefined);
		sessionChanges.set([createChange('/workspace/again.ts')], undefined);

		assert.deepStrictEqual(observed, [['/workspace/visible.ts'], ['/workspace/updated.ts'], ['/workspace/again.ts']]);
		assert.strictEqual(chainsCreated, 1);
	});

	test('preserves the previous diff and its working directories while another session is active', async () => {
		const sessionResource = URI.parse('agent-host:test-session');
		const otherSessionResource = URI.parse('agent-host:other-session');
		const sourceResource = URI.parse('changes-multi-diff-source:test-session');
		const workspaceOf = (workingDirectory: URI) => upcastPartial<ISessionWorkspace>({ folders: [{ root: workingDirectory, workingDirectory, name: 'repo', description: undefined }] });
		const sessionA: ITestShownChat = {
			session: upcastPartial<ISession>({ sessionId: 'test-session', resource: sessionResource, workspace: constObservable(workspaceOf(URI.file('/repo-a'))) }),
			chat: undefined,
		};
		const sessionB: ITestShownChat = {
			session: upcastPartial<ISession>({ sessionId: 'other-session', resource: otherSessionResource, workspace: constObservable(workspaceOf(URI.file('/repo-b'))) }),
			chat: undefined,
		};
		const activeShown = observableValue<ITestShownChat | undefined>('activeShown', sessionA);
		const sessionsService = new class extends mock<ISessionsService>() {
			readonly activeSession = activeShown;
			readonly mainWindowActiveSession = activeShown;
			readonly windowSessions = constObservable<readonly ITestShownChat[]>([]);
			readonly gridShown = constObservable<readonly (ITestShownChat | undefined)[]>([]);
			override readonly slotPanes = testGridPanes(this.gridShown);
		}();
		const activeSessionResource = observableValue<URI | undefined>('activeSessionResource', sessionResource);
		const activeChanges = observableValue<readonly ISessionFileChange[]>('activeChanges', [
			createChange('/repo-a/a/file.ts'),
			createChange('/repo-a/z/file.ts'),
		]);

		const changesViewService = new class extends mock<IChangesViewService>() {
			override readonly activeSessionResourceObs = activeSessionResource;
			override readonly activeSessionChangesObs = activeChanges;
			override readonly viewModeObs = observableValue<ChangesViewMode>(this, ChangesViewMode.List);
		}();
		let resolver: IMultiDiffSourceResolver | undefined;
		const resolverService = new class extends mock<IMultiDiffSourceResolverService>() {
			override registerResolver(value: IMultiDiffSourceResolver) {
				resolver = value;
				return Disposable.None;
			}
		}();
		const sessionChangesService = new class extends mock<ISessionChangesService>() {
			override getChatResource(): URI | undefined { return undefined; }
			override getSessionResource(resource: URI): URI | undefined {
				return resource.toString() === sourceResource.toString() ? sessionResource : undefined;
			}
		}();
		const configurationService = new TestConfigurationService({
			[SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING]: { 'a/**': true },
		});
		const storageService = disposables.add(new InMemoryStorageService());
		toggleSessionChangesTestFilesSeparated(storageService);
		disposables.add(createResolver(changesViewService, resolverService, sessionChangesService, sessionHostServiceOf(disposables, sessionsService), noManagement(), configurationService, storageService));
		const source = await resolver!.resolveDiffSource(sourceResource, CancellationToken.None);
		const observedChanges: string[][] = [];
		const recordChanges = () => observedChanges.push(source.resources.value.map(item => item.modifiedUri!.path));

		recordChanges();
		disposables.add(source.resources.onDidChange(recordChanges));
		transaction(tx => {
			activeShown.set(sessionB, tx);
			activeSessionResource.set(otherSessionResource, tx);
			activeChanges.set([createChange('/repo-b/other.ts')], tx);
		});

		assert.deepStrictEqual(observedChanges, [
			['/repo-a/z/file.ts', '/repo-a/a/file.ts'],
		]);
	});

	test('keeps the changes of a session the main window stops showing while its own changes load, but not on later loads', async () => {
		const sessionResource = URI.parse('agent-host:test-session');
		const sourceResource = URI.parse('changes-multi-diff-source:test-session');
		const chat = upcastPartial<IChat>({ resource: URI.parse('agent-host-chat:/test-session/main') });
		const session = upcastPartial<ITestSessionWithChat>({ sessionId: 'test-session', resource: sessionResource, activeChat: constObservable(chat) });
		const otherSession = upcastPartial<ITestSessionWithChat>({ sessionId: 'other-session', resource: URI.parse('agent-host:other-session') });
		const mainWindowActiveSession = observableValue<ITestSessionWithChat | undefined>('mainWindowActiveSession', session);
		const sessionsService = new class extends mock<ISessionsService>() {
			readonly activeSession = mainWindowActiveSession;
			readonly mainWindowActiveSession = mainWindowActiveSession;
			readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
			// The main window still hosts the session after it shows another one, as it does while switching sessions.
			readonly gridShown = constObservable<readonly (ITestSessionWithChat | undefined)[]>([session]);
			override readonly slotPanes = testGridPanes(this.gridShown);
		}();
		const branch = upcastPartial<ISessionChangeset>({ id: 'branch' });
		const ownChangeset = observableValue<ISessionChangeset | undefined>('ownChangeset', undefined);
		const ownChanges = observableValue<readonly ISessionFileChange[]>('ownChanges', []);
		const ownLoading = observableValue('ownLoading', true);
		const changesViewService = new class extends mock<IChangesViewService>() {
			override readonly activeSessionResourceObs = derived(reader => mainWindowActiveSession.read(reader)?.resource);
			override readonly activeSessionChangesetObs = constObservable<ISessionChangeset | undefined>(branch);
			override readonly activeSessionChangesObs = derived(reader => [createChange(mainWindowActiveSession.read(reader) === session ? '/workspace/viewed.ts' : '/workspace/other.ts')]);
			override readonly viewModeObs = observableValue<ChangesViewMode>(this, ChangesViewMode.List);
			override getSessionChanges() {
				return upcastPartial<IChangesSessionObservables>({ resourceObs: constObservable<URI | undefined>(sessionResource), changesetObs: ownChangeset, changesObs: ownChanges, loadingObs: ownLoading });
			}
		}();
		let resolver: IMultiDiffSourceResolver | undefined;
		const resolverService = new class extends mock<IMultiDiffSourceResolverService>() {
			override registerResolver(value: IMultiDiffSourceResolver) {
				resolver = value;
				return Disposable.None;
			}
		}();
		const sessionChangesService = new class extends mock<ISessionChangesService>() {
			override getChatResource(): URI | undefined { return undefined; }
			override getSessionResource(): URI { return sessionResource; }
		}();
		// The resolver and its listeners go before the hosts they observe.
		const resolverStore = disposables.add(new DisposableStore());
		resolverStore.add(createResolver(changesViewService, resolverService, sessionChangesService, sessionHostServiceOf(disposables, sessionsService), noManagement()));
		const source = await resolver!.resolveDiffSource(sourceResource, CancellationToken.None);
		const observed: string[][] = [];
		const record = () => observed.push(source.resources.value.map(item => item.modifiedUri!.path));

		record();
		resolverStore.add(source.resources.onDidChange(record));
		mainWindowActiveSession.set(otherSession, undefined);
		ownChangeset.set(branch, undefined);
		transaction(tx => {
			ownChanges.set([createChange('/workspace/viewed.ts'), createChange('/workspace/new.ts')], tx);
			ownLoading.set(false, tx);
		});
		// Another changeset whose changes still load, as when it is picked in a window the session moved into.
		transaction(tx => {
			ownChangeset.set(upcastPartial<ISessionChangeset>({ id: 'turn' }), tx);
			ownChanges.set([], tx);
			ownLoading.set(true, tx);
		});

		// Reporting no changes while the session's own changes first load would drop the diffs and the view state of their
		// files, such as which are collapsed; later loads show what the session's own changes report.
		assert.deepStrictEqual(observed, [
			['/workspace/viewed.ts'],
			['/workspace/new.ts', '/workspace/viewed.ts'],
			[],
		]);
	});

	/** A session with two chats, X and Y, each with changes of its own, and the services a resolver reads them from. */
	function twoChats() {
		const sessionResource = URI.parse('agent-host:test-session');
		const chat = (name: string) => upcastPartial<IChat>({ resource: URI.parse(`agent-host-chat:/test-session/${name}`) });
		const chatX = chat('x');
		const chatY = chat('y');
		const session = upcastPartial<ISession>({ sessionId: 'test-session', resource: sessionResource, chats: constObservable<readonly IChat[]>([chatX, chatY]) });
		const changesOf = new Map([[chatX, observableValue<readonly ISessionFileChange[]>('x', [createChange('/workspace/x.ts')])], [chatY, observableValue<readonly ISessionFileChange[]>('y', [createChange('/workspace/y.ts')])]]);
		/** A wrapper of the session that shows `chat`, as a window does. */
		const wrapper = (activeChat: IChat) => upcastPartial<ITestSessionWithChat>({ sessionId: 'test-session', resource: sessionResource, activeChat: constObservable(activeChat) });
		const mainWindowWrapper = wrapper(chatX);
		const mainWindowActiveSession = observableValue<ITestSessionWithChat | undefined>('mainWindowActiveSession', mainWindowWrapper);
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', mainWindowWrapper);
		const windowSessions = observableValue<readonly ITestSessionWithChat[]>('windowSessions', []);
		const visibleSessions = observableValue<readonly (ITestSessionWithChat | undefined)[]>('visibleSessions', [mainWindowWrapper]);
		const sessionsService = new class extends mock<ISessionsService>() {
			readonly activeSession = activeSession;
			readonly mainWindowActiveSession = mainWindowActiveSession;
			readonly windowSessions = windowSessions;
			readonly gridShown = visibleSessions;
			override readonly slotPanes = testGridPanes(this.gridShown);
		}();
		const management = new class extends mock<ISessionsManagementService>() {
			override readonly onDidChangeSessions = Event.None;
			override getSession(resource: URI): ISession | undefined { return resource.toString() === sessionResource.toString() ? session : undefined; }
		}();
		const changesViewService = new class extends mock<IChangesViewService>() {
			override readonly viewModeObs = observableValue<ChangesViewMode>(this, ChangesViewMode.List);
			// The main window's active session's changes: of its active chat.
			override readonly activeSessionResourceObs = derived(reader => mainWindowActiveSession.read(reader)?.resource);
			override readonly activeSessionChangesObs = derived(reader => {
				const active = mainWindowActiveSession.read(reader)?.activeChat.read(reader);
				return active ? changesOf.get(active)!.read(reader) : [];
			});
			override getSessionChanges(sessionObs: IObservable<ISession | undefined>, chatObs?: IObservable<IChat | undefined>): IChangesSessionObservables {
				const chatOf = chatObs ?? derived(reader => (sessionObs.read(reader) as ITestSessionWithChat | undefined)?.activeChat.read(reader));
				return upcastPartial<IChangesSessionObservables>({
					resourceObs: derived(reader => sessionObs.read(reader)?.resource),
					changesObs: derived(reader => {
						const of = chatOf.read(reader);
						return of ? changesOf.get(of)!.read(reader) : [];
					}),
					loadingObs: constObservable(false),
				});
			}
		}();
		const sources = new Map([['x', URI.parse('changes-multi-diff-source:x')], ['y', URI.parse('changes-multi-diff-source:y')], ['main', URI.parse('changes-multi-diff-source:main')]]);
		const sessionChangesService = new class extends mock<ISessionChangesService>() {
			override getSessionResource(): URI { return sessionResource; }
			override getChatResource(resource: URI): URI | undefined {
				return resource.toString() === sources.get('x')!.toString() ? chatX.resource : resource.toString() === sources.get('y')!.toString() ? chatY.resource : undefined;
			}
		}();
		const resolver = disposables.add(createResolver(changesViewService, new class extends mock<IMultiDiffSourceResolverService>() {
			override registerResolver() { return Disposable.None; }
		}(), sessionChangesService, sessionHostServiceOf(disposables, sessionsService), management));
		return { resolver, sources, chatX, chatY, changesOf, wrapper, mainWindowActiveSession, activeSession, windowSessions, visibleSessions };
	}

	test('two Changes editors of two chats of a session, in one window, each show the changes of their own chat, whichever chat or session is active', async () => {
		const { resolver, sources, chatX, chatY, changesOf, wrapper, mainWindowActiveSession, activeSession } = twoChats();
		const x = await resolver.resolveDiffSource(sources.get('x')!);
		const y = await resolver.resolveDiffSource(sources.get('y')!);
		const files = () => ({ x: x.resources.value.map(item => item.modifiedUri!.path), y: y.resources.value.map(item => item.modifiedUri!.path) });
		const observed = [files()];
		// The main window shows chat Y, then another session; a window of chat Y has focus.
		mainWindowActiveSession.set(wrapper(chatY), undefined);
		observed.push(files());
		mainWindowActiveSession.set(undefined, undefined);
		activeSession.set(wrapper(chatY), undefined);
		observed.push(files());
		changesOf.get(chatX)!.set([createChange('/workspace/x2.ts')], undefined);
		observed.push(files());

		assert.deepStrictEqual(observed, [
			{ x: ['/workspace/x.ts'], y: ['/workspace/y.ts'] },
			{ x: ['/workspace/x.ts'], y: ['/workspace/y.ts'] },
			{ x: ['/workspace/x.ts'], y: ['/workspace/y.ts'] },
			{ x: ['/workspace/x2.ts'], y: ['/workspace/y.ts'] },
		]);
	});

	test('the main window\'s Changes editor shows the chat the main window shows, not the chat of another window of its session that has focus', async () => {
		const { resolver, sources, chatY, wrapper, activeSession } = twoChats();
		const main = await resolver.resolveDiffSource(sources.get('main')!);
		const files = () => main.resources.value.map(item => item.modifiedUri!.path);
		const observed = [files()];
		// A window that shows chat Y of the same session has focus: it is the active session.
		activeSession.set(wrapper(chatY), undefined);
		observed.push(files());

		assert.deepStrictEqual(observed, [['/workspace/x.ts'], ['/workspace/x.ts']]);
	});

	test('the main window\'s Changes editor, moved into a window that shows its session, such as when its chat opens in a window of its own, shows the chat that window shows', async () => {
		const { resolver, sources, chatY, wrapper, mainWindowActiveSession, activeSession, windowSessions, visibleSessions } = twoChats();
		const moved = await resolver.resolveDiffSource(sources.get('main')!);
		const files = () => moved.resources.value.map(item => item.modifiedUri!.path);
		const observed = [files()];
		// The session leaves the main window, which shows another session, for a window that shows its chat Y and has focus.
		const windowSession = wrapper(chatY);
		transaction(tx => {
			visibleSessions.set([], tx);
			mainWindowActiveSession.set(undefined, tx);
			windowSessions.set([windowSession], tx);
			activeSession.set(windowSession, tx);
		});
		observed.push(files());
		// Resolved again there, as the window's editor area restores or re-opens it.
		const reopened = await resolver.resolveDiffSource(sources.get('main')!);

		assert.deepStrictEqual({ observed, reopened: reopened.resources.value.map(item => item.modifiedUri!.path) }, { observed: [['/workspace/x.ts'], ['/workspace/y.ts']], reopened: ['/workspace/y.ts'] });
	});

	test('orders the diffs like the Changes view when its view mode changes', async () => {
		const sessionResource = URI.parse('agent-host:test-session');
		const viewMode = observableValue<ChangesViewMode>('viewMode', ChangesViewMode.List);
		const resolver = disposables.add(createResolver(
			new class extends mock<IChangesViewService>() {
				override readonly activeSessionResourceObs = observableValue<URI | undefined>(this, sessionResource);
				override readonly activeSessionChangesObs = observableValue<readonly ISessionFileChange[]>(this, [
					createChange('/workspace/src/b.ts'),
					createChange('/workspace/a.ts'),
					createChange('/workspace/src/lib/c.ts'),
				]);
				override readonly viewModeObs = viewMode;
			}(),
			new class extends mock<IMultiDiffSourceResolverService>() {
				override registerResolver() { return Disposable.None; }
			}(),
			new class extends mock<ISessionChangesService>() {
				override getChatResource(): URI | undefined { return undefined; }
				override getSessionResource() { return sessionResource; }
			}(),
			sessionHostServiceOf(disposables, noSessions()),
			noManagement(),
		));
		const source = await resolver.resolveDiffSource(URI.parse('changes-multi-diff-source:test-session'));
		const observedChanges: string[][] = [];
		const recordChanges = () => observedChanges.push(source.resources.value.map(item => item.modifiedUri!.path));

		recordChanges();
		disposables.add(source.resources.onDidChange(recordChanges));
		viewMode.set(ChangesViewMode.Tree, undefined);
		viewMode.set(ChangesViewMode.List, undefined);

		assert.deepStrictEqual(observedChanges, [
			['/workspace/a.ts', '/workspace/src/b.ts', '/workspace/src/lib/c.ts'],
			['/workspace/src/lib/c.ts', '/workspace/src/b.ts', '/workspace/a.ts'],
			['/workspace/a.ts', '/workspace/src/b.ts', '/workspace/src/lib/c.ts'],
		]);
	});

	test('orders separated test files after other files using user and workspace folder glob patterns', async () => {
		const sessionResource = URI.parse('agent-host:test-session');
		const changes = observableValue<readonly ISessionFileChange[]>('changes', [
			createChange('/workspace/src/app.test.ts'),
			createChange('/workspace/src/app.ts'),
			createChange('/workspace/test/helper.ts'),
		]);
		const configurationService = new TestConfigurationService({
			[SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING]: { '**/test/**': true, '**/*.test.ts': true },
		});
		const storageService = disposables.add(new InMemoryStorageService());
		const resolver = disposables.add(createResolver(
			new class extends mock<IChangesViewService>() {
				override readonly activeSessionResourceObs = constObservable<URI | undefined>(sessionResource);
				override readonly activeSessionChangesObs = changes;
				override readonly viewModeObs = constObservable(ChangesViewMode.List);
			}(),
			new class extends mock<IMultiDiffSourceResolverService>() {
				override registerResolver() { return Disposable.None; }
			}(),
			new class extends mock<ISessionChangesService>() {
				override getChatResource(): URI | undefined { return undefined; }
				override getSessionResource() { return sessionResource; }
			}(),
			sessionHostServiceOf(disposables, noSessions()),
			noManagement(),
			configurationService,
			storageService,
		));
		const source = await resolver.resolveDiffSource(URI.parse('changes-multi-diff-source:test-session'));
		const observed: string[][] = [];
		const record = () => observed.push(source.resources.value.map(item => item.modifiedUri!.path));

		record();
		disposables.add(source.resources.onDidChange(record));
		toggleSessionChangesTestFilesSeparated(storageService);
		await configurationService.setUserConfiguration(SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING, { '**/test/**': false, '**/*.test.ts': true }, URI.file('/workspace'));
		configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
			affectsConfiguration: key => key === SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING,
		}));

		assert.deepStrictEqual(observed, [
			['/workspace/src/app.test.ts', '/workspace/src/app.ts', '/workspace/test/helper.ts'],
			['/workspace/src/app.ts', '/workspace/src/app.test.ts', '/workspace/test/helper.ts'],
			['/workspace/src/app.ts', '/workspace/test/helper.ts', '/workspace/src/app.test.ts'],
		]);
	});

	test('matches separated test files relative to the active chat worktree when it differs from the session workspace', async () => {
		const sessionResource = URI.parse('agent-host:worktree-session');
		const sessionFolder = URI.file('/workspace');
		const worktreeFolder = URI.file('/test/worktree');
		const workspaceOf = (workingDirectory: URI) => upcastPartial<ISessionWorkspace>({ folders: [{ root: workingDirectory, workingDirectory, name: 'repo', description: undefined }] });
		const chat = upcastPartial<IChat>({ resource: URI.parse('agent-host:worktree-chat'), workspace: constObservable(workspaceOf(worktreeFolder)) });
		const session = upcastPartial<ISession>({ sessionId: 'worktree-session', resource: sessionResource, workspace: constObservable(workspaceOf(sessionFolder)), chats: constObservable([chat]) });
		const active: ITestShownChat = { session, chat };
		const sessionsService = new class extends mock<ISessionsService>() {
			readonly activeSession = constObservable<ITestShownChat | undefined>(active);
			readonly mainWindowActiveSession = constObservable<ITestShownChat | undefined>(active);
			readonly windowSessions = constObservable<readonly ITestShownChat[]>([active]);
			readonly gridShown = constObservable<readonly (ITestShownChat | undefined)[]>([]);
			override readonly slotPanes = testGridPanes(this.gridShown);
		}();
		const storageService = disposables.add(new InMemoryStorageService());
		toggleSessionChangesTestFilesSeparated(storageService);
		const resolver = disposables.add(createResolver(
			new class extends mock<IChangesViewService>() {
				override readonly activeSessionResourceObs = constObservable<URI | undefined>(sessionResource);
				override readonly activeSessionChangesetObs = constObservable<ISessionChangeset | undefined>(upcastPartial<ISessionChangeset>({ id: UNCOMMITTED_CHANGES_CHANGESET_ID }));
				override readonly activeSessionChangesObs = constObservable<readonly ISessionFileChange[]>([
					createChange('/test/worktree/src/app.test.ts'),
					createChange('/test/worktree/src/zebra.ts'),
				]);
				override readonly viewModeObs = constObservable(ChangesViewMode.List);
			}(),
			new class extends mock<IMultiDiffSourceResolverService>() {
				override registerResolver() { return Disposable.None; }
			}(),
			new class extends mock<ISessionChangesService>() {
				override getChatResource(): URI | undefined { return undefined; }
				override getSessionResource() { return sessionResource; }
			}(),
			sessionHostServiceOf(disposables, sessionsService),
			noManagement(),
			new TestConfigurationService(),
			storageService,
		));
		const source = await resolver.resolveDiffSource(URI.parse('changes-multi-diff-source:worktree-session'));

		assert.deepStrictEqual(source.resources.value.map(item => item.modifiedUri!.path), [
			'/test/worktree/src/zebra.ts',
			'/test/worktree/src/app.test.ts',
		]);
	});

	test('groups separated test diffs per repository and puts Other Changes last in list and tree modes', async () => {
		const sessionResource = URI.parse('agent-host:multi-repo');
		const repoA = upcastPartial<IChangesRepository>({ root: URI.file('/workspace/repo-a'), folder: URI.file('/workspace/repo-a'), name: 'repo-a' });
		const repoB = upcastPartial<IChangesRepository>({ root: URI.file('/workspace/repo-b'), folder: URI.file('/workspace/repo-b'), name: 'repo-b' });
		const repositories = [repoA, repoB];
		const pickedRepository = observableValue<IChangesRepository | undefined>('pickedRepository', undefined);
		const viewMode = observableValue<ChangesViewMode>('viewMode', ChangesViewMode.List);
		const allChanges = [
			createChange('/workspace/repo-a/a.test.ts'),
			createChange('/workspace/repo-a/b.ts'),
			createChange('/workspace/repo-a/src/nested.ts'),
			createChange('/workspace/repo-b/b.test.ts'),
			createChange('/workspace/repo-b/m.ts'),
			createChange('/outside/other.test.ts'),
			createChange('/outside/a.ts'),
			createChange('/outside/sub/b.ts'),
		];
		const activeChanges = derived(reader => {
			const picked = pickedRepository.read(reader);
			return picked ? allChanges.filter(c => c.modifiedUri!.path.startsWith(`${picked.root.path}/`)) : allChanges;
		});
		const storageService = disposables.add(new InMemoryStorageService());
		toggleSessionChangesTestFilesSeparated(storageService);
		const resolver = disposables.add(createResolver(
			new class extends mock<IChangesViewService>() {
				override readonly activeSessionResourceObs = constObservable<URI | undefined>(sessionResource);
				override readonly activeSessionChangesObs = activeChanges;
				override readonly activeSessionRepositoriesObs = constObservable<readonly IChangesRepository[]>(repositories);
				override readonly activeSessionRepositoryObs = pickedRepository;
				override readonly viewModeObs = viewMode;
				override groupByRepository<T>(items: readonly T[], getResource: (item: T) => URI, repos: readonly IChangesRepository[]): IChangesRepositoryGroup<T>[] {
					const byRepo = new Map<IChangesRepository | undefined, T[]>();
					for (const item of items) {
						const path = getResource(item).path;
						const repo = repos.find(r => path.startsWith(`${r.root.path}/`));
						const bucket = byRepo.get(repo) ?? [];
						bucket.push(item);
						byRepo.set(repo, bucket);
					}
					const groups: IChangesRepositoryGroup<T>[] = [];
					for (const repo of repos) {
						const repoItems = byRepo.get(repo);
						if (repoItems?.length) {
							groups.push({ repository: repo, items: repoItems, failure: undefined });
						}
					}
					const outside = byRepo.get(undefined);
					if (outside?.length) {
						groups.push({ repository: undefined, items: outside, failure: undefined });
					}
					return groups;
				}
			}(),
			new class extends mock<IMultiDiffSourceResolverService>() {
				override registerResolver() { return Disposable.None; }
			}(),
			new class extends mock<ISessionChangesService>() {
				override getChatResource(): URI | undefined { return undefined; }
				override getSessionResource() { return sessionResource; }
			}(),
			sessionHostServiceOf(disposables, noSessions()),
			noManagement(),
			new TestConfigurationService(),
			storageService,
		));
		const source = await resolver.resolveDiffSource(URI.parse('changes-multi-diff-source:multi-repo'));
		const paths = () => source.resources.value.map(item => item.modifiedUri!.path);

		const listAll = paths();
		viewMode.set(ChangesViewMode.Tree, undefined);
		const treeAll = paths();
		pickedRepository.set(repoB, undefined);
		const pickedB = paths();

		assert.deepStrictEqual({ listAll, treeAll, pickedB }, {
			listAll: [
				'/workspace/repo-a/b.ts',
				'/workspace/repo-a/src/nested.ts',
				'/workspace/repo-a/a.test.ts',
				'/workspace/repo-b/m.ts',
				'/workspace/repo-b/b.test.ts',
				'/outside/a.ts',
				'/outside/sub/b.ts',
				'/outside/other.test.ts',
			],
			treeAll: [
				'/workspace/repo-a/src/nested.ts',
				'/workspace/repo-a/b.ts',
				'/workspace/repo-a/a.test.ts',
				'/workspace/repo-b/m.ts',
				'/workspace/repo-b/b.test.ts',
				// Other Changes always sorts flat like ChangesViewPane.buildRepositoryChildren (a.ts before sub/b.ts).
				'/outside/a.ts',
				'/outside/sub/b.ts',
				'/outside/other.test.ts',
			],
			pickedB: [
				'/workspace/repo-b/m.ts',
				'/workspace/repo-b/b.test.ts',
			],
		});
	});

	for (const { name, initial, updated } of [
		{ name: 'path', initial: { path: '/repo/docs/index.html' }, updated: { path: '/repo/src/index.html' } },
		{ name: 'scheme', initial: { scheme: 'other-file' }, updated: { scheme: 'another-file' } },
		{ name: 'authority', initial: { authority: 'first' }, updated: { authority: 'second' } },
		{ name: 'query', initial: { query: 'ref=main' }, updated: { query: 'ref=feature' } },
		{ name: 'fragment', initial: { fragment: 'L1' }, updated: { fragment: 'L2' } },
	]) {
		test(`keeps same-content files distinct and publishes ${name} updates`, async () => {
			const sessionResource = URI.parse('agent-host:test-session');
			const content = URI.parse('opaque-content://store/7f3a');
			const file = URI.file('/repo/index.html');
			const initialFile = file.with(initial);
			const updatedFile = file.with(updated);
			const makeChange = (file: URI): ISessionFileChange => ({
				uri: toAgentHostUri(file, 'remote'),
				modifiedUri: toAgentHostContentUri(content, 'remote', file),
				insertions: 1,
				deletions: 0,
			});
			const changes = observableValue<readonly ISessionFileChange[]>('changes', [
				makeChange(file),
				makeChange(initialFile),
			]);
			const resolver = disposables.add(createResolver(
				new class extends mock<IChangesViewService>() {
					override readonly activeSessionResourceObs = observableValue<URI | undefined>(this, sessionResource);
					override readonly activeSessionChangesObs = changes;
					override readonly viewModeObs = observableValue<ChangesViewMode>(this, ChangesViewMode.List);
				}(),
				new class extends mock<IMultiDiffSourceResolverService>() {
					override registerResolver() { return Disposable.None; }
				}(),
				new class extends mock<ISessionChangesService>() {
					override getChatResource(): URI | undefined { return undefined; }
					override getSessionResource() { return sessionResource; }
				}(),
				sessionHostServiceOf(disposables, noSessions()),
				noManagement(),
			));
			const source = await resolver.resolveDiffSource(URI.parse('changes-multi-diff-source:test-session'));
			const snapshot = () => ({
				files: source.resources.value.map(item => ({
					labelPath: item.modifiedUri!.path,
					openFile: fromAgentHostUri(item.goToFileUri!).toString(),
					content: fromAgentHostUri(item.modifiedUri!).toString(),
				})).sort((a, b) => a.openFile.localeCompare(b.openFile)),
				unique: new Set(source.resources.value.map(item => item.getKey())).size,
			});
			const observed = [snapshot()];
			disposables.add(source.resources.onDidChange(() => observed.push(snapshot())));

			changes.set([makeChange(file), makeChange(updatedFile)], undefined);

			assert.deepStrictEqual(observed, [initialFile, updatedFile].map(changedFile => ({
				files: [file, changedFile].map(file => ({
					labelPath: file.path,
					openFile: file.toString(),
					content: content.toString(),
				})).sort((a, b) => a.openFile.localeCompare(b.openFile)),
				unique: 2,
			})));
		});
	}

	test('keeps the chat a Changes editor names observed, once its session is known, until disposed, without observing other chats or churning as the chats change', () => {
		const sessionResource = URI.parse('agent-host:test-session');
		const live = new Map<string, number>();
		let observeCalls = 0;
		const chat = (name: string, observable = true) => upcastPartial<IChat>({
			resource: URI.parse(`agent-host-chat:/test-session/${name}`),
			observeChanges: observable ? () => {
				observeCalls++;
				live.set(name, (live.get(name) ?? 0) + 1);
				return toDisposable(() => live.set(name, live.get(name)! - 1));
			} : undefined,
		});
		const chatX = chat('x');
		const chatY = chat('y');
		const chatZ = chat('z', false);
		const chats = observableValue<readonly IChat[]>('chats', [chatX, chatY, chatZ]);
		const session = upcastPartial<ISession>({ sessionId: 'test-session', resource: sessionResource, chats });
		let known = false;
		const onDidChangeSessions = disposables.add(new Emitter<ISessionsChangeEvent>());
		const management = new class extends mock<ISessionsManagementService>() {
			override readonly onDidChangeSessions = onDidChangeSessions.event;
			override getSession(resource: URI): ISession | undefined { return known && resource.toString() === sessionResource.toString() ? session : undefined; }
		}();
		const state = () => ({ x: live.get('x') ?? 0, y: live.get('y') ?? 0, observeCalls });

		const x = observeChangesEditorChat(management, sessionResource, chatX.resource);
		const z = observeChangesEditorChat(management, sessionResource, chatZ.resource);
		const unknownSession = state();
		known = true;
		onDidChangeSessions.fire(upcastPartial<ISessionsChangeEvent>({}));
		const observed = state();
		chats.set([chatY, chatX, chatZ], undefined);
		const reordered = state();
		x.dispose();
		z.dispose();

		assert.deepStrictEqual({ unknownSession, observed, reordered, released: state() }, {
			unknownSession: { x: 0, y: 0, observeCalls: 0 },
			observed: { x: 1, y: 0, observeCalls: 1 },
			reordered: { x: 1, y: 0, observeCalls: 1 },
			released: { x: 0, y: 0, observeCalls: 1 },
		});
	});

	test('a Changes editor of a chat reports its changes loading only while that chat\'s are, and one of a session never does', () => {
		const chatX = upcastPartial<IChat>({ resource: URI.parse('agent-host-chat:/test-session/x') });
		const sessionResource = URI.parse('agent-host:test-session');
		const changesetLoading = observableValue('changesetLoading', true);
		const chats = observableValue<readonly IChat[]>('chats', [chatX]);
		const session = upcastPartial<ISession>({ sessionId: 'test-session', resource: sessionResource, chats });
		const management = new class extends mock<ISessionsManagementService>() {
			override readonly onDidChangeSessions = Event.None;
			override getSession(): ISession | undefined { return session; }
		}();
		const changesViewService = new class extends mock<IChangesViewService>() {
			override getSessionChanges(): IChangesSessionObservables {
				return upcastPartial<IChangesSessionObservables>({ changesObs: constObservable([]), changesetLoadingObs: changesetLoading });
			}
		}();
		const owner = {};
		const ofChat = getChangesEditorChanges(owner, changesViewService, sessionHostServiceOf(disposables, noSessions()), management, sessionResource, chatX.resource);
		const ofSession = getChangesEditorChanges(owner, changesViewService, sessionHostServiceOf(disposables, noSessions()), management, sessionResource, undefined);
		const loading = () => ({ chat: ofChat.loading.get(), session: ofSession.loading.get() });
		const whileLoading = loading();
		changesetLoading.set(false, undefined);
		const loaded = loading();
		changesetLoading.set(true, undefined);
		chats.set([], undefined);
		const chatGone = loading();

		assert.deepStrictEqual({ whileLoading, loaded, chatGone }, {
			whileLoading: { chat: true, session: false },
			loaded: { chat: false, session: false },
			chatGone: { chat: false, session: false },
		});
	});
});

function createChange(path: string): ISessionFileChange {
	const resource = URI.file(path);
	return upcastPartial<ISessionFileChange>({
		uri: resource,
		modifiedUri: resource,
	});
}
