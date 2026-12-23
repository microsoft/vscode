/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { autorun, constObservable } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFolder, WorkbenchMode } from '../../../../../../platform/workspace/common/workspace.js';
import { IAgentsModeService } from '../../../../../services/agentsMode/common/agentsMode.js';
import { IRecentSessionWorkspace } from '../../../../../services/sessions/common/sessionWorkspaces.js';
import { TestSessionWorkspacesService } from '../testSessionWorkspacesService.js';
import { EditorWindowComposerFoldersService } from '../../../browser/editorWindow/editorWindowComposerFolders.js';

suite('EditorWindowComposerFoldersService', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(folders: URI[], scope: { value: URI | undefined; readonly onDidChange?: Event<URI | undefined> } = { value: URI.file('/workspace') }, mode: { value: WorkbenchMode; readonly onDidChange?: Event<WorkbenchMode> } = { value: WorkbenchMode.Editor }, ownFolders: readonly URI[] = folders, own?: { readonly workspaceFile: URI; readonly workspaces: readonly IRecentSessionWorkspace[] }): EditorWindowComposerFoldersService {
		return new EditorWindowComposerFoldersService(upcastPartial<IWorkspaceContextService>({
			onDidChangeWorkspaceFolders: Event.None,
			getWorkspace: () => upcastPartial<IWorkspace>({ folders: folders.map(uri => upcastPartial<IWorkspaceFolder>({ uri })) }),
			onDidChangeWorkbenchScope: scope.onDidChange ?? Event.None,
			getWorkbenchScope: () => scope.value,
			onDidChangeWorkbenchMode: mode.onDidChange ?? Event.None,
			getWorkbenchMode: () => mode.value,
		}), upcastPartial<IAgentsModeService>({
			onDidChange: Event.None,
			windowFolders: ownFolders,
			getWindowWorkspace: () => own ? { id: 'multi', configPath: own.workspaceFile } : undefined,
		}), new TestSessionWorkspacesService(own?.workspaces));
	}

	test('offers the window\'s folders, or those of the provider set last, until each provider is disposed, also one set twice', () => {
		const service = createService([URI.file('/repo')]);
		const folders = () => service.getComposerFolderOptions().allowedFolders?.get().map(folder => folder.path);
		const worktrees = () => ({ allowedFolders: constObservable([URI.file('/repo'), URI.file('/repo.worktrees/a')]) });
		const steps = [folders()];

		const first = service.setComposerFolderOptions(worktrees);
		const second = service.setComposerFolderOptions(worktrees);
		steps.push(folders());
		first.dispose();
		steps.push(folders());
		second.dispose();
		steps.push(folders());

		assert.deepStrictEqual(steps, [['/repo'], ['/repo', '/repo.worktrees/a'], ['/repo', '/repo.worktrees/a'], ['/repo']]);
	});

	test('the options a composer took before a provider was set follow the provider, its presentation too, and the window\'s folders again once it goes', () => {
		const service = createService([URI.file('/repo')]);
		// Taken once, as a composer created during restore takes them
		const options = service.getComposerFolderOptions();
		const read = () => ({ folders: options.allowedFolders?.get().map(folder => folder.path), worktree: options.getFolderPresentation?.(URI.file('/repo.worktrees/a'))?.description });
		const before = read();

		const provider = service.setComposerFolderOptions(() => ({
			allowedFolders: constObservable([URI.file('/repo'), URI.file('/repo.worktrees/a')]),
			getFolderPresentation: folder => ({ label: folder.path, description: 'Worktree' }),
		}));
		const provided = read();
		provider.dispose();

		assert.deepStrictEqual({ before, provided, after: read() }, {
			before: { folders: ['/repo'], worktree: undefined },
			provided: { folders: ['/repo', '/repo.worktrees/a'], worktree: 'Worktree' },
			after: { folders: ['/repo'], worktree: undefined },
		});
	});

	test('retargets every registered composer, of the chat part and of the Chat view alike, until it is no longer registered', () => {
		const service = createService([]);
		const calls: string[] = [];
		const composer = (name: string) => ({ retargetFolder: (to: URI, from?: URI) => { calls.push(`${name} ${from?.path} -> ${to.path}`); return true; } });

		const chatPart = service.registerComposer(composer('chat part'));
		const chatView = service.registerComposer(composer('chat view'));
		service.retargetComposerFolders(URI.file('/repo.worktrees/a'), URI.file('/repo'));
		chatPart.dispose();
		service.retargetComposerFolders(URI.file('/repo'), URI.file('/repo.worktrees/a'));
		chatView.dispose();

		assert.deepStrictEqual(calls, ['chat part /repo -> /repo.worktrees/a', 'chat view /repo -> /repo.worktrees/a', 'chat view /repo.worktrees/a -> /repo']);
	});

	test('while the window is about all sessions (Agents mode), offers no folders, so composers create sessions anywhere, also with a provider; a window about its workspace keeps them', () => {
		const onDidChange = store.add(new Emitter<URI | undefined>());
		const scope: { value: URI | undefined; readonly onDidChange: Event<URI | undefined> } = { value: URI.file('/workspace'), onDidChange: onDidChange.event };
		const service = createService([URI.file('/repo')], scope);
		const provider = service.setComposerFolderOptions(() => ({ allowedFolders: constObservable([URI.file('/repo'), URI.file('/repo.worktrees/a')]) }));
		const options = service.getComposerFolderOptions();
		const read = () => ({ folders: options.allowedFolders?.get().map(folder => folder.path), elsewhere: service.toAllowedFolder(URI.file('/other'))?.path });
		const workspace = read();

		scope.value = undefined;
		onDidChange.fire(scope.value);
		const all = read();

		scope.value = URI.file('/workspace');
		onDidChange.fire(scope.value);
		const back = read();
		provider.dispose();

		assert.deepStrictEqual({ workspace, all, back }, {
			workspace: { folders: ['/repo', '/repo.worktrees/a'], elsewhere: undefined },
			all: { folders: [], elsewhere: '/other' },
			back: { folders: ['/repo', '/repo.worktrees/a'], elsewhere: undefined },
		});
	});

	test('in the Agents mode, offers the window\'s own folder, not the shown session\'s, unless it has none or shows all workspaces (no scope), also with a provider, following the scope and mode', () => {
		const run = (ownFolders: URI[]) => {
			const onDidChangeScope = store.add(new Emitter<URI | undefined>());
			const onDidChangeMode = store.add(new Emitter<WorkbenchMode>());
			// The window shows the session's folder, which its scope follows unless the Sessions list sets it
			const scope: { value: URI | undefined; readonly onDidChange: Event<URI | undefined> } = { value: URI.file('/shown'), onDidChange: onDidChangeScope.event };
			const mode = { value: WorkbenchMode.Agents, onDidChange: onDidChangeMode.event };
			const service = createService([URI.file('/shown')], scope, mode, ownFolders);
			const provider = service.setComposerFolderOptions(() => ({ allowedFolders: constObservable([URI.file('/repo')]) }));
			const options = service.getComposerFolderOptions();
			const read = () => options.allowedFolders?.get().map(folder => folder.path);
			const changeScope = (value: URI | undefined) => { scope.value = value; onDidChangeScope.fire(value); };
			const changeMode = (value: WorkbenchMode) => { mode.value = value; onDidChangeMode.fire(value); };

			const showing = read();
			changeScope(ownFolders[0]);
			const showOnly = read();
			changeScope(undefined);
			const showAll = read();
			changeScope(ownFolders[0]);
			const showOnlyAgain = read();
			// In the mode the agent's isolation picker offers New Worktree, as in the Agents window, not the folder picker
			const offersNewWorktree = options.offersNewWorktree?.get();
			const offersQuickChat = options.offersQuickChat?.get();
			changeMode(WorkbenchMode.Editor);
			const editor = read();
			const editorOffersNewWorktree = options.offersNewWorktree?.get();
			const editorOffersQuickChat = options.offersQuickChat?.get();
			provider.dispose();
			return { showing, showOnly, showAll, showOnlyAgain, editor, offersNewWorktree, editorOffersNewWorktree, offersQuickChat, editorOffersQuickChat };
		};

		assert.deepStrictEqual({
			empty: run([]),
			folder: run([URI.file('/own')]),
			workspace: run([URI.file('/alpha'), URI.file('/beta')]),
			remote: run([URI.from({ scheme: 'vscode-remote', authority: 'host', path: '/own' })]),
		}, {
			// Anywhere, as the Agents window: also while it shows a session's folder
			empty: { showing: [], showOnly: [], showAll: [], showOnlyAgain: [], editor: [], offersNewWorktree: false, editorOffersNewWorktree: true, offersQuickChat: true, editorOffersQuickChat: false },
			folder: { showing: ['/own'], showOnly: ['/own'], showAll: [], showOnlyAgain: ['/own'], editor: ['/repo'], offersNewWorktree: false, editorOffersNewWorktree: true, offersQuickChat: true, editorOffersQuickChat: false },
			workspace: { showing: ['/alpha'], showOnly: ['/alpha'], showAll: [], showOnlyAgain: ['/alpha'], editor: ['/repo'], offersNewWorktree: false, editorOffersNewWorktree: true, offersQuickChat: true, editorOffersQuickChat: false },
			// A remote folder is not one this window can start a session in: anywhere, as with all workspaces
			remote: { showing: [], showOnly: [], showAll: [], showOnlyAgain: [], editor: ['/repo'], offersNewWorktree: false, editorOffersNewWorktree: true, offersQuickChat: true, editorOffersQuickChat: false },
		});
	});

	test('in the Agents mode, a multi-root window creates its sessions in its own workspace while its folder is offered and the Workspaces know its file with that folder first', () => {
		const alpha = URI.file('/alpha');
		const beta = URI.file('/beta');
		const workspaceFile = URI.file('/multi.code-workspace');
		const run = (workspaces: readonly IRecentSessionWorkspace[]) => {
			const onDidChangeScope = store.add(new Emitter<URI | undefined>());
			const scope: { value: URI | undefined; readonly onDidChange: Event<URI | undefined> } = { value: alpha, onDidChange: onDidChangeScope.event };
			const service = createService([URI.file('/shown')], scope, { value: WorkbenchMode.Agents }, [alpha, beta], { workspaceFile, workspaces });
			const read = () => service.getComposerFolderOptions().allowedWorkspace?.get()?.path;
			const showOnly = read();
			scope.value = undefined;
			onDidChangeScope.fire(undefined);
			return { showOnly, showAll: read() };
		};

		assert.deepStrictEqual({
			known: run([{ uri: workspaceFile, name: 'multi', folders: [alpha, beta], owned: false }]),
			unknown: run([]),
			otherDefaultFolder: run([{ uri: workspaceFile, name: 'multi', folders: [beta, alpha], owned: false }]),
			missing: run([{ uri: workspaceFile, name: 'multi', folders: [alpha, beta], owned: false, missing: true }]),
		}, {
			known: { showOnly: '/multi.code-workspace', showAll: undefined },
			unknown: { showOnly: undefined, showAll: undefined },
			otherDefaultFolder: { showOnly: undefined, showAll: undefined },
			missing: { showOnly: undefined, showAll: undefined },
		});
	});

	test('leaving the Agents mode never offers the window\'s new scope as a folder before the mode change is announced, such as the file of a multi-root workspace', () => {
		const onDidChangeScope = store.add(new Emitter<URI | undefined>());
		const onDidChangeMode = store.add(new Emitter<WorkbenchMode>());
		const scope: { value: URI | undefined; readonly onDidChange: Event<URI | undefined> } = { value: URI.file('/alpha'), onDidChange: onDidChangeScope.event };
		const mode = { value: WorkbenchMode.Agents, onDidChange: onDidChangeMode.event };
		const service = createService([URI.file('/alpha'), URI.file('/beta')], scope, mode);
		const seen: string[][] = [];
		store.add(autorun(reader => seen.push((service.getComposerFolderOptions().allowedFolders?.read(reader) ?? []).map(folder => folder.path))));

		// As the window switches out of the mode: its state changes at once, and the scope is announced before the mode
		scope.value = URI.file('/multi.code-workspace');
		mode.value = WorkbenchMode.Editor;
		onDidChangeScope.fire(scope.value);
		onDidChangeMode.fire(mode.value);

		assert.deepStrictEqual(seen.filter((folders, index) => index === 0 || JSON.stringify(folders) !== JSON.stringify(seen[index - 1])), [['/alpha'], ['/alpha', '/beta']]);
	});
});
