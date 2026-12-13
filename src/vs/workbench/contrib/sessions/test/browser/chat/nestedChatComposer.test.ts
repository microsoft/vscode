/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { IManagedHoverContentOrFactory } from '../../../../../../base/browser/ui/hover/hover.js';
import { IHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegate.js';
import { getBaseLayerHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegate2.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../../../base/common/errors.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { constObservable, IObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { createFileSystemProviderError, FileSystemProviderErrorCode } from '../../../../../../platform/files/common/files.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { ActionListItemKind, ActionListWidget, IActionListDelegate, IActionListItem, IActionListOptions } from '../../../../../../platform/actionWidget/browser/actionList.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { NullOpenerService } from '../../../../../../platform/opener/test/common/nullOpenerService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IMenuService } from '../../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { MockContextKeyService, MockKeybindingService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IChat, SessionStatus } from '../../../../../services/sessions/common/session.js';
import { INestedChatFolderInfo, INestedChatWorkspace, INestedChatWorkspaceSupport, NestedChatWorkspaceError } from '../../../common/sessionsProvider.js';
import { NewChatInSessionWidget } from '../../../browser/chat/newChatInSessionWidget.js';
import { defaultNewSessionPresentation, DefaultNewSessionPresentation } from '../../../browser/chat/defaultNewSessionPresentation.js';
import { getNoWorkspaceChoicePresentation } from '../../../browser/chat/noWorkspaceChoice.js';
import { INestedChatWorkspaceHost, NestedChatWorkspaceControls } from '../../../browser/chat/nestedChatWorkspacePicker.js';

suite('Sessions - New Nested Session composer', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const repo = URI.file('/repo');
	const other = URI.file('/other');
	const git: INestedChatFolderInfo = { supportsWorktree: true, defaultBranch: 'main' };

	function support(sessionFolder: URI | undefined, multipleFolders = true): INestedChatWorkspaceSupport {
		return {
			sessionFolder,
			sessionFolderWorktree: undefined,
			multipleFolders,
			browseActions: [{ label: 'Browse...', icon: Codicon.folderOpened, providerId: 'p', run: async () => undefined }],
		};
	}

	/** Picks the list entry whose label matches, the way a user does in the action widget; with `realList`, shows the entries in a real action list instead. */
	function createControls(value: IObservable<INestedChatWorkspaceSupport | undefined>, folderInfo: INestedChatFolderInfo = git, host: Partial<Pick<INestedChatWorkspaceHost, 'describeFolder' | 'describeNoWorkspace' | 'folderExists' | 'resolveFolder' | 'sessionWorkspace'>> & { chatFolders?: readonly URI[]; recentFolders?: readonly URI[]; realList?: boolean } = {}) {
		let pick: string | undefined;
		const shown: string[][] = [];
		const updates: string[][] = [];
		const accessibilityProviderKeys: string[][] = [];
		const lists: { rows: string[]; icons: (string | undefined)[]; options: { className: string | undefined; inlineDescription: boolean | undefined } }[] = [];
		let realList: { focusRow(label: string): void; focusedRow(): string | undefined; update(items: readonly IActionListItem<unknown>[]): void } | undefined;
		const instantiationService = store.add(new TestInstantiationService());
		const hoverDelegate: IHoverDelegate = { placement: 'element', delay: 500, showHover: () => undefined };
		const hovers = new Map<HTMLElement, { delegate: IHoverDelegate; content: IManagedHoverContentOrFactory }>();
		instantiationService.stub(IActionWidgetService, {
			isVisible: false,
			hide: () => { },
			updateItems: <T>(items: readonly IActionListItem<T>[]) => {
				updates.push(items.map(item => item.kind === ActionListItemKind.Separator ? '---' : item.label ?? ''));
				realList?.update(items);
			},
			show: <T>(user: string, supportsPreview: boolean, items: readonly IActionListItem<T>[], delegate: IActionListDelegate<T>, _anchor: HTMLElement, _container: HTMLElement | undefined, _actionBarActions: unknown, accessibilityProvider: object | undefined, listOptions?: IActionListOptions) => {
				accessibilityProviderKeys.push(Object.keys(accessibilityProvider ?? {}));
				shown.push(items.map(item => item.label ?? ''));
				lists.push({
					rows: items.map(item => item.kind === ActionListItemKind.Separator ? '---' : `${item.label}${item.description ? ` · ${item.description}` : ''}`),
					icons: items.map(item => item.group?.icon?.id),
					options: { className: listOptions?.className, inlineDescription: listOptions?.inlineDescription },
				});
				if (host.realList) {
					const widget = store.add(instantiationService.createInstance(ActionListWidget<T>, user, supportsPreview, items, delegate, undefined, listOptions));
					const wrapper = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
					wrapper.classList.add('action-widget');
					wrapper.append(widget.domNode);
					store.add(toDisposable(() => wrapper.remove()));
					widget.layout(400, 400);
					widget.domNode.querySelector<HTMLElement>('.monaco-list')?.focus();
					realList = {
						focusRow: label => {
							for (let i = 0; i < items.length && widget.getFocusedElement()?.label !== label; i++) {
								widget.focusNext();
							}
						},
						focusedRow: () => widget.getFocusedElement()?.label,
						update: updated => widget.updateItems(updated as readonly IActionListItem<T>[]),
					};
					return;
				}
				const item = items.find(candidate => candidate.label === pick);
				if (item?.item) {
					delegate.onSelect(item.item);
				}
			},
		} as Partial<IActionWidgetService>);
		instantiationService.set(IOpenerService, NullOpenerService);
		instantiationService.stub(IMenuService, { getMenuActions: () => [] });
		instantiationService.stub(IContextKeyService, new MockContextKeyService());
		instantiationService.stub(IKeybindingService, new MockKeybindingService());
		instantiationService.stub(ICommandService, {});
		instantiationService.stub(ILabelService, {
			getUriBasenameLabel: (uri: URI) => uri.path.split('/').pop() ?? '',
			getUriLabel: (uri: URI) => uri.path,
		} as Partial<ILabelService>);
		const hoverService: Partial<IHoverService> = {
			setupDelayedHover: () => toDisposable(() => { }),
			setupManagedHover: (delegate, target, content) => {
				hovers.set(target, { delegate, content });
				return { dispose: () => hovers.delete(target), show: () => { }, hide: () => { }, update: () => { } };
			},
		};
		instantiationService.stub(IHoverService, hoverService);
		// Toolbar items set up their hovers through the base layer delegate.
		// A test may create several controls: the latest takes over the stub.
		(getBaseLayerHoverDelegate().setupManagedHover as Partial<sinon.SinonStub>).restore?.();
		const setupManagedHover = sinon.stub(getBaseLayerHoverDelegate(), 'setupManagedHover').callsFake((delegate, target, content) => hoverService.setupManagedHover!(delegate, target, content));
		store.add(toDisposable(() => setupManagedHover.restore()));
		const controls = store.add(instantiationService.createInstance(NestedChatWorkspaceControls, {
			support: value,
			resolveFolder: host.resolveFolder ?? (async () => folderInfo),
			getBranches: async () => ['main', 'release'],
			getFolderSources: () => ({ chatFolders: host.chatFolders ?? [], recentFolders: host.recentFolders ?? [URI.file('/recent')], canOpenLocalFolder: true }),
			describeNoWorkspace: host.describeNoWorkspace ?? (() => getNoWorkspaceChoicePresentation(undefined)),
			describeFolder: host.describeFolder ?? (() => undefined),
			sessionWorkspace: host.sessionWorkspace,
			folderExists: host.folderExists ?? (async () => true),
			openLocalFolder: async () => URI.file('/opened'),
		}));
		const row = mainWindow.document.createElement('div');
		controls.renderFolderPicker(row, hoverDelegate);
		const repositoryContainer = mainWindow.document.createElement('div');
		const repositoryControls = store.add(controls.renderRepositoryControls(repositoryContainer, hoverDelegate));
		const trigger = () => row.querySelector<HTMLElement>('.nested-chat-folder-picker .action-label')!;
		return {
			controls, shown, updates, lists, accessibilityProviderKeys, trigger,
			focusRow: (label: string) => realList!.focusRow(label),
			focusedRow: () => realList!.focusedRow(),
			tooltip() {
				const content = hovers.get(trigger().closest<HTMLElement>('.action-item')!)?.content;
				const resolved = typeof content === 'function' ? content() : content;
				const markdown = resolved && typeof resolved === 'object' ? Reflect.get(resolved, 'markdown') : undefined;
				return typeof markdown === 'function' ? markdown() : resolved;
			},
			hoverPresentation() {
				return Array.from(hovers, ([target, hover]) => ({
					nativeTitle: target.title,
					sharedDelegate: hover.delegate === hoverDelegate,
					placement: hover.delegate.placement,
				}));
			},
			async pickFolder(label: string) {
				pick = label;
				trigger().click();
				await new Promise(resolve => setTimeout(resolve, 0));
			},
			async pickIsolation(label: string) {
				pick = label;
				repositoryContainer.querySelector<HTMLElement>('.sessions-chat-isolation-picker .action-label')!.click();
				await new Promise(resolve => setTimeout(resolve, 0));
			},
			isolationIcon() {
				const icon = repositoryContainer.querySelector<HTMLElement>('.sessions-chat-isolation-picker .action-label .codicon')!;
				return { className: icon.className, ariaHidden: icon.getAttribute('aria-hidden') };
			},
			state() {
				const repository = repositoryContainer.querySelector<HTMLElement>('.nested-chat-repository-controls')!;
				return {
					visible: !row.querySelector<HTMLElement>('.nested-chat-folder-picker')!.hidden,
					folder: trigger().textContent,
					canPickFolder: trigger().tabIndex === 0,
					worktreeOffered: !repository.hidden && repositoryControls.visible.get(),
					petPlatforms: controls.getChatPetPlatformElements().length,
				};
			},
			repositoryState() {
				const isolation = repositoryContainer.querySelector<HTMLElement>('.sessions-chat-isolation-picker .action-label')!;
				const branch = repositoryContainer.querySelector<HTMLElement>('.nested-chat-branch-picker')!;
				const branchTrigger = branch.querySelector<HTMLElement>('.action-label')!;
				return {
					isolation: `${isolation.getAttribute('aria-label')} [${isolation.role}]`,
					branch: branch.hidden ? 'hidden' : `${branchTrigger.getAttribute('aria-label')} [${branchTrigger.role}]${branch.querySelector('.codicon-chevron-down') ? ' with chevron' : ''}`,
					separator: !repositoryContainer.querySelector<HTMLElement>('.nested-chat-repository-separator')!.hidden,
				};
			},
		};
	}

	test('picker visibility and options per session', async () => {
		const ws = createControls(constObservable(support(repo)));
		const wl = createControls(constObservable(support(undefined)));
		const singleFolder = createControls(constObservable(support(repo, false)));
		const oldHostOrCloud = createControls(constObservable(undefined));
		await new Promise(resolve => setTimeout(resolve, 0));
		await ws.pickFolder('nothing');
		await wl.pickFolder('nothing');
		await singleFolder.pickFolder('nothing');
		assert.deepStrictEqual({
			ws: { ...ws.state(), items: ws.shown[0] },
			wl: { ...wl.state(), items: wl.shown[0] },
			singleFolder: { ...singleFolder.state(), items: singleFolder.shown[0] },
			oldHostOrCloud: { visible: oldHostOrCloud.state().visible, worktreeOffered: oldHostOrCloud.state().worktreeOffered, petPlatforms: oldHostOrCloud.state().petPlatforms },
		}, {
			ws: { visible: true, folder: 'repo', canPickFolder: true, worktreeOffered: true, petPlatforms: 1, items: ['repo', 'recent', 'Chat', '', 'Browse...', 'Open Folder...'] },
			wl: { visible: true, folder: 'Chat', canPickFolder: true, worktreeOffered: false, petPlatforms: 1, items: ['recent', 'Chat', '', 'Browse...', 'Open Folder...'] },
			singleFolder: { visible: true, folder: 'repo', canPickFolder: false, worktreeOffered: true, petPlatforms: 1, items: undefined },
			oldHostOrCloud: { visible: false, worktreeOffered: false, petPlatforms: 0 },
		});
	});

	test('lists the session folder, the nested chats\' folders, recent folders and Chat like New Session, each folder once', async () => {
		const recentFolders = ['a', 'repo', 'b', 'c', 'd', 'e', 'f', 'g'].map(name => URI.file(`/work/${name}`));
		const chatFolders = ['wt', 'repo', 'b', 'wt'].map(name => URI.file(`/work/${name}`));
		const h = createControls(constObservable(support(URI.file('/work/repo'))), git, { chatFolders, recentFolders, describeFolder: folder => folder.path === '/work/a' ? { label: 'a [host]', description: '/work' } : undefined });
		await h.pickFolder('nothing');
		assert.deepStrictEqual(h.lists, [{
			icons: ['folder', 'folder', 'folder', 'folder', 'folder', 'folder', 'folder', 'folder', 'comment', undefined, 'folder-opened', 'folder-opened'],
			rows: ['repo · /work', 'wt · /work', 'b · /work', 'a [host] · /work', 'c · /work', 'd · /work', 'e · /work', 'f · /work', 'Chat · Start without a backing workspace', '---', 'Browse...', 'Open Folder...'],
			options: { className: 'sessions-new-chat-picker-list', inlineDescription: true },
		}]);
	});

	test('drops the folders of nested sessions that no longer exist from the open picker, and keeps those it can\'t check', async () => {
		const [gone, cannotTell, kept] = ['gone', 'cannotTell', 'kept'].map(name => URI.file(`/work/${name}`));
		const checked: string[] = [];
		const h = createControls(constObservable(support(URI.file('/work/repo'))), git, {
			chatFolders: [gone, cannotTell, URI.file('/work/repo'), kept],
			recentFolders: [gone, URI.file('/work/recent')],
			folderExists: async folder => {
				checked.push(folder.path);
				return folder.path === '/work/gone' ? false : folder.path === '/work/cannotTell' ? undefined : true;
			},
		});
		await new Promise(resolve => setTimeout(resolve, 0));
		checked.length = 0;
		await h.pickFolder('nothing');
		const firstChecks = [...checked];
		await h.pickFolder('nothing');
		assert.deepStrictEqual({ shown: h.shown, updates: h.updates, firstChecks, recheckedOnReopen: checked.slice(firstChecks.length) }, {
			shown: [
				['repo', 'gone', 'cannotTell', 'kept', 'recent', 'Chat', '', 'Browse...', 'Open Folder...'],
				['repo', 'cannotTell', 'kept', 'recent', 'Chat', '', 'Browse...', 'Open Folder...'],
			],
			updates: [['repo', 'cannotTell', 'kept', 'recent', 'Chat', '---', 'Browse...', 'Open Folder...']],
			firstChecks: ['/work/gone', '/work/cannotTell', '/work/kept'],
			recheckedOnReopen: ['/work/cannotTell', '/work/kept'],
		});
	});

	test('keeps the row the user moved to focused when the open picker drops a missing folder', async () => {
		let answerGone: ((exists: boolean) => void) | undefined;
		const h = createControls(constObservable(support(URI.file('/work/repo'))), git, {
			realList: true,
			chatFolders: [URI.file('/work/gone'), URI.file('/work/kept')],
			recentFolders: [URI.file('/work/recent')],
			folderExists: folder => folder.path === '/work/gone' ? new Promise(resolve => { answerGone = resolve; }) : Promise.resolve(true),
		});
		await new Promise(resolve => setTimeout(resolve, 0));
		h.trigger().click();
		h.focusRow('kept');
		const beforeCheck = h.focusedRow();
		answerGone!(false);
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({ beforeCheck, updates: h.updates, afterCheck: h.focusedRow() }, {
			beforeCheck: 'kept',
			updates: [['repo', 'kept', 'recent', 'Chat', '---', 'Browse...', 'Open Folder...']],
			afterCheck: 'kept',
		});
	});

	test('the default of a session created in a workspace reads as the workspace, which the chat works in when kept', async () => {
		const h = createControls(constObservable(support(URI.file('/work/api'))), git, {
			recentFolders: [URI.file('/work/web'), URI.file('/work/tools')],
			sessionWorkspace: constObservable({ label: 'Product', description: 'api, web', icon: Codicon.rocket }),
		});
		await new Promise(resolve => setTimeout(resolve, 0));
		const trigger = () => {
			const workspace = h.controls.getWorkspace();
			return { label: h.state().folder, icon: h.trigger().querySelector('.codicon')?.classList.contains(`codicon-${Codicon.rocket.id}`), ariaLabel: h.trigger().getAttribute('aria-label'), workspace: workspace?.kind === 'folder' ? `${workspace.isolation} ${workspace.folder.path}` : workspace };
		};
		const asWorkspace = trigger();
		await h.pickFolder('web');
		const otherFolder = trigger();
		assert.deepStrictEqual({ asWorkspace, list: { rows: h.lists[0].rows.slice(0, 3), icons: h.lists[0].icons.slice(0, 3) }, otherFolder }, {
			asWorkspace: { label: 'Product', icon: true, ariaLabel: 'Pick Folder for the Nested Session, Product', workspace: undefined },
			list: { rows: ['Product · api, web', 'web · /work', 'tools · /work'], icons: [Codicon.rocket.id, 'folder', 'folder'] },
			otherFolder: { label: 'web', icon: false, ariaLabel: 'Pick Folder for the Nested Session, web', workspace: 'folder /work/web' },
		});
	});

	test('leaves the row\'s accessible label to the action list so the worktree note is announced', async () => {
		const h = createControls(constObservable({ ...support(URI.file('/work/wt')), sessionFolderWorktree: { branch: 'agents/fix', repositoryLabel: 'repo' } }));
		await h.pickFolder('nothing');
		assert.deepStrictEqual(h.accessibilityProviderKeys, [['getWidgetAriaLabel']]);
	});

	test('presents Chat the way New Session does for the session\'s provider', async () => {
		const present = async (provider: { id: string; label: string; icon: ThemeIcon } | undefined) => {
			const h = createControls(constObservable(support(URI.file('/work/repo'))), git, { describeNoWorkspace: () => getNoWorkspaceChoicePresentation(provider) });
			await h.pickFolder('nothing');
			const row = h.lists[0].rows.findIndex(candidate => candidate.endsWith('Start without a backing workspace'));
			return { row: h.lists[0].rows[row], icon: h.lists[0].icons[row] };
		};
		assert.deepStrictEqual({
			standard: await present(undefined),
			local: await present({ id: 'local-agent-host', label: 'Local', icon: Codicon.deviceDesktop }),
			remote: await present({ id: 'remote-agent-host-dev', label: 'Dev Box', icon: Codicon.remote }),
		}, {
			standard: { row: 'Chat · Start without a backing workspace', icon: Codicon.comment.id },
			local: { row: 'This Computer · Start without a backing workspace', icon: Codicon.deviceDesktop.id },
			remote: { row: 'Chat [Dev Box] · Start without a backing workspace', icon: Codicon.remote.id },
		});
	});

	test('a session folder that no longer exists is neither preselected nor offered, and the trigger says why', async () => {
		const missing = createControls(constObservable(support(repo)), git, { folderExists: async folder => folder.path !== '/repo' });
		const cannotTell = createControls(constObservable(support(repo)), git, { folderExists: async () => undefined });
		const singleFolder = createControls(constObservable(support(repo, false)), git, { folderExists: async () => false });
		await new Promise(resolve => setTimeout(resolve, 0));
		await missing.pickFolder('nothing');
		const describe = async (h: ReturnType<typeof createControls>) => ({ folder: h.state().folder, title: h.trigger().title, tooltip: await h.tooltip(), description: h.trigger().getAttribute('aria-description'), workspace: h.controls.getWorkspace() });
		assert.deepStrictEqual({
			missing: { ...await describe(missing), items: missing.shown[0] },
			cannotTell: await describe(cannotTell),
			singleFolder: await describe(singleFolder),
		}, {
			missing: {
				folder: 'Chat',
				title: '',
				tooltip: 'Chat. The session\'s folder repo no longer exists.',
				description: 'The session\'s folder repo no longer exists.',
				workspace: { kind: 'scratch' },
				items: ['recent', 'Chat', '', 'Browse...', 'Open Folder...'],
			},
			cannotTell: { folder: 'repo', title: '', tooltip: 'repo', description: null, workspace: undefined },
			singleFolder: { folder: 'repo', title: '', tooltip: 'Folder for the Nested Session, repo', description: null, workspace: undefined },
		});
	});

	test('folder, isolation, and branch pickers share the composer hover delegate', async () => {
		const harness = createControls(constObservable(support(repo)));
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual(harness.hoverPresentation(), Array.from({ length: 3 }, () => ({
			nativeTitle: '',
			sharedDelegate: true,
			placement: 'element',
		})));
	});

	test('a send waits for the check of the session folder', async () => {
		const answers: ((exists: boolean | undefined) => void)[] = [];
		const folderExists = () => new Promise<boolean | undefined>(resolve => answers.push(resolve));
		const missing = createControls(constObservable(support(repo)), git, { folderExists });
		const cannotTell = createControls(constObservable(support(repo)), git, { folderExists });
		const workspaces = [missing.controls.resolveWorkspace(), cannotTell.controls.resolveWorkspace()];
		answers[0](false);
		answers[1](undefined);
		assert.deepStrictEqual(await Promise.all(workspaces), [{ kind: 'scratch' }, undefined]);
	});

	test('only a folder that is definitely gone counts as missing', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const folderExists = Reflect.get(NewChatInSessionWidget.prototype, '_folderExists') as (folder: URI, token: CancellationToken) => Promise<boolean | undefined>;
		const check = (stat: () => Promise<unknown>, token = CancellationToken.None) => folderExists.call({ fileService: { stat } }, repo, token);
		const cancelled = new CancellationTokenSource();
		cancelled.cancel();
		assert.deepStrictEqual({
			found: await check(async () => ({})),
			notFound: await check(() => Promise.reject(createFileSystemProviderError('gone', FileSystemProviderErrorCode.FileNotFound))),
			unavailable: await check(() => Promise.reject(createFileSystemProviderError('disconnected', FileSystemProviderErrorCode.Unavailable))),
			unknownError: await check(() => Promise.reject(new Error('boom'))),
			noAnswer: await check(() => new Promise(() => { })),
			cancelled: await check(() => new Promise(() => { }), cancelled.token),
		}, { found: true, notFound: false, unavailable: undefined, unknownError: undefined, noAnswer: undefined, cancelled: undefined });
		cancelled.dispose();
	}));

	test('the selection maps to the requested workspace, and a new session starts over', async () => {
		const value = observableValue<INestedChatWorkspaceSupport | undefined>('support', support(repo));
		const h = createControls(value, git, { recentFolders: [other] });
		const before = h.controls.getWorkspace();
		await h.pickFolder('Chat');
		const scratch = { workspace: h.controls.getWorkspace(), worktreeOffered: h.state().worktreeOffered };
		await h.pickFolder('other');
		const otherFolder = h.controls.getWorkspace();
		// A capability update of the same session keeps the choice; a session switch resets (the widget calls `reset`).
		value.set({ ...support(repo), browseActions: [] }, undefined);
		const afterFolderUpdate = h.controls.getWorkspace();
		value.set(support(undefined), undefined);
		h.controls.reset();
		assert.deepStrictEqual({ before, scratch, otherFolder, afterFolderUpdate, afterSessionChange: h.controls.getWorkspace(), label: h.state().folder }, {
			before: undefined,
			scratch: { workspace: { kind: 'scratch' }, worktreeOffered: false },
			otherFolder: { kind: 'folder', folder: other, isolation: 'folder' },
			afterFolderUpdate: { kind: 'folder', folder: other, isolation: 'folder' },
			afterSessionChange: undefined,
			label: 'Chat',
		});
	});

	test('the isolation dropdown offers Branch and New Worktree, and only a worktree shows the branch picker', async () => {
		const h = createControls(constObservable(support(repo)));
		await new Promise(resolve => setTimeout(resolve, 0));
		const initial = { ...h.repositoryState(), icon: h.isolationIcon(), workspace: h.controls.getWorkspace() };
		await h.pickIsolation('New Worktree');
		await new Promise(resolve => setTimeout(resolve, 0));
		const worktree = { ...h.repositoryState(), icon: h.isolationIcon(), items: h.shown.at(-1), itemIcons: h.lists.at(-1)?.icons, workspace: h.controls.getWorkspace() };
		await h.pickIsolation('Branch');
		const folder = { ...h.repositoryState(), icon: h.isolationIcon(), workspace: h.controls.getWorkspace() };

		assert.deepStrictEqual({ initial, worktree, folder }, {
			initial: { isolation: 'Isolation: Branch [button]', branch: 'hidden', separator: false, icon: { className: 'codicon codicon-git-branch-checkout', ariaHidden: 'true' }, workspace: undefined },
			worktree: {
				isolation: 'Isolation: New Worktree [button]',
				branch: 'Pick Branch, main [button]',
				separator: true,
				icon: { className: 'codicon codicon-worktree', ariaHidden: 'true' },
				items: ['Branch', 'New Worktree'],
				itemIcons: ['git-branch-checkout', 'worktree'],
				workspace: { kind: 'folder', folder: repo, isolation: 'worktree', baseBranch: 'main' },
			},
			folder: { isolation: 'Isolation: Branch [button]', branch: 'hidden', separator: false, icon: { className: 'codicon codicon-git-branch-checkout', ariaHidden: 'true' }, workspace: undefined },
		});
	});

	test('Open Folder selects the folder picked in the dialog', async () => {
		const h = createControls(constObservable(support(repo)), { supportsWorktree: false, defaultBranch: undefined });
		await h.pickFolder('Open Folder...');
		await new Promise(resolve => setTimeout(resolve, 0));
		const workspace = h.controls.getWorkspace();
		assert.deepStrictEqual({ workspace: workspace?.kind === 'folder' ? `${workspace.folder.path} ${workspace.isolation}` : workspace, label: h.state().folder }, { workspace: '/opened folder', label: 'opened' });
	});

	test('a non-Git folder offers no worktree', async () => {
		const h = createControls(constObservable(support(repo)), { supportsWorktree: false, defaultBranch: undefined });
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.strictEqual(h.state().worktreeOffered, false);
	});

	test('opening resolves the default folder once, and a host gaining support selects it', async () => {
		const value = observableValue<INestedChatWorkspaceSupport | undefined>('support', undefined);
		let resolves = 0;
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IActionWidgetService, { isVisible: false, hide: () => { } } as Partial<IActionWidgetService>);
		instantiationService.stub(ILabelService, { getUriBasenameLabel: (uri: URI) => uri.path.split('/').pop() ?? '' } as Partial<ILabelService>);
		const controls = store.add(instantiationService.createInstance(NestedChatWorkspaceControls, {
			support: value,
			resolveFolder: async () => { resolves++; return git; },
			getBranches: async () => [],
			getFolderSources: () => ({ chatFolders: [], recentFolders: [], canOpenLocalFolder: false }),
			describeNoWorkspace: () => getNoWorkspaceChoicePresentation(undefined),
			describeFolder: () => undefined,
			folderExists: async () => true,
			openLocalFolder: async () => undefined,
		}));
		const unsupported = { resolves, workspace: controls.getWorkspace() };
		value.set(support(repo), undefined);
		value.set({ ...support(repo), browseActions: [] }, undefined);
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({ unsupported, resolves }, { unsupported: { resolves: 0, workspace: undefined }, resolves: 1 });
	});

	test('refresh re-reads the chosen folder for the new agent, and falls back to the session folder when the choice is no longer offered', async () => {
		const value = observableValue<INestedChatWorkspaceSupport | undefined>('support', support(repo));
		let resolves = 0;
		let info: INestedChatFolderInfo = git;
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IActionWidgetService, { isVisible: false, hide: () => { } } as Partial<IActionWidgetService>);
		instantiationService.stub(ILabelService, { getUriBasenameLabel: (uri: URI) => uri.path.split('/').pop() ?? '' } as Partial<ILabelService>);
		const controls = store.add(instantiationService.createInstance(NestedChatWorkspaceControls, {
			support: value,
			resolveFolder: async () => { resolves++; return info; },
			getBranches: async () => [],
			getFolderSources: () => ({ chatFolders: [], recentFolders: [], canOpenLocalFolder: false }),
			describeNoWorkspace: () => getNoWorkspaceChoicePresentation(undefined),
			describeFolder: () => undefined,
			folderExists: async () => true,
			openLocalFolder: async () => undefined,
		}));
		const settle = () => new Promise(resolve => setTimeout(resolve, 0));
		const h = { controls, pick: (folder: URI) => Reflect.get(controls, '_select').call(controls, { kind: 'folder', folder }) };
		await settle();
		h.pick(other);
		await settle();
		const resolvesBefore = resolves;

		// The new agent still offers other folders, but this one has no worktrees for it.
		info = { supportsWorktree: false, defaultBranch: undefined };
		controls.refresh();
		await settle();
		const reread = { workspace: controls.getWorkspace(), resolves: resolves - resolvesBefore };

		// The new agent works only in the session folder.
		value.set(support(repo, false), undefined);
		controls.refresh();
		await settle();

		assert.deepStrictEqual({ reread, fallback: controls.getWorkspace() }, {
			reread: { workspace: { kind: 'folder', folder: other, isolation: 'folder' }, resolves: 1 },
			// The default: the session folder without a worktree, which needs no request.
			fallback: undefined,
		});
	});

	test('a chat sent right after a refresh waits for the folder to be re-read, so its kept worktree choice is requested', async () => {
		const answers: (() => void)[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IActionWidgetService, { isVisible: false, hide: () => { } } as Partial<IActionWidgetService>);
		instantiationService.stub(ILabelService, { getUriBasenameLabel: (uri: URI) => uri.path.split('/').pop() ?? '' } as Partial<ILabelService>);
		const controls = store.add(instantiationService.createInstance(NestedChatWorkspaceControls, {
			support: constObservable(support(repo)),
			resolveFolder: () => new Promise<INestedChatFolderInfo>(resolve => answers.push(() => resolve(git))),
			getBranches: async () => [],
			getFolderSources: () => ({ chatFolders: [], recentFolders: [], canOpenLocalFolder: false }),
			describeNoWorkspace: () => getNoWorkspaceChoicePresentation(undefined),
			describeFolder: () => undefined,
			folderExists: async () => true,
			openLocalFolder: async () => undefined,
		}));
		const settle = () => new Promise(resolve => setTimeout(resolve, 0));
		const answerAll = () => answers.splice(0).forEach(answer => answer());
		Reflect.get(controls, '_select').call(controls, { kind: 'folder', folder: other });
		answerAll();
		await settle();
		Reflect.get(controls, '_setWorktree').call(controls, true);

		// The new chat's agent changed: the folder is re-read, and the chat is sent before that finishes.
		controls.refresh();
		const sent = controls.resolveWorkspace();
		const whileReading = controls.getWorkspace();
		answerAll();

		assert.deepStrictEqual({ whileReading, sent: await sent }, {
			whileReading: { kind: 'folder', folder: other, isolation: 'worktree', baseBranch: 'main' },
			sent: { kind: 'folder', folder: other, isolation: 'worktree', baseBranch: 'main' },
		});
	});

	test('keeps repository controls and their selection stable while refreshing the same folder for another harness', async () => {
		const answers: ((info: INestedChatFolderInfo) => void)[] = [];
		const h = createControls(constObservable(support(repo)), git, {
			resolveFolder: () => new Promise(resolve => answers.push(resolve)),
		});
		answers.shift()!(git);
		await h.controls.resolveWorkspace();
		await h.pickIsolation('New Worktree');
		const before = { state: h.state(), repository: h.repositoryState() };

		h.controls.refresh();
		const refreshing = { state: h.state(), repository: h.repositoryState() };
		h.controls.refresh();
		const refreshingAgain = { state: h.state(), repository: h.repositoryState() };
		const superseded = answers.shift()!;
		answers.shift()!(git);
		await h.controls.resolveWorkspace();
		superseded({ supportsWorktree: false, defaultBranch: undefined });
		await Promise.resolve();

		assert.deepStrictEqual({
			refreshing,
			refreshingAgain,
			refreshed: { state: h.state(), repository: h.repositoryState() },
		}, { refreshing: before, refreshingAgain: before, refreshed: before });
	});

	test('a selection made during refresh is not overwritten by the refreshed folder', async () => {
		const refreshed = new DeferredPromise<INestedChatFolderInfo>();
		let resolveFolder = async () => git;
		const h = createControls(constObservable(support(repo)), git, { resolveFolder: () => resolveFolder() });
		await h.controls.resolveWorkspace();
		await h.pickIsolation('New Worktree');
		resolveFolder = () => refreshed.p;
		h.controls.refresh();
		await h.pickIsolation('Branch');
		await refreshed.complete(git);
		assert.strictEqual(await h.controls.resolveWorkspace(), undefined);
	});

	test('a send waits for a superseding refresh before using its capabilities or handling its failure', async () => {
		const previousHandler = errorHandler.getUnexpectedErrorHandler();
		const errors: Error[] = [];
		setUnexpectedErrorHandler(error => errors.push(error));
		const results: { sentBeforeLatest: boolean; workspace: INestedChatWorkspace | undefined; worktreeOffered: boolean }[] = [];
		const failure = new Error('Folder resolution failed');
		try {
			for (const fails of [false, true]) {
				const superseded = new DeferredPromise<INestedChatFolderInfo>();
				const refreshed = new DeferredPromise<INestedChatFolderInfo>();
				let resolveFolder = async () => git;
				const h = createControls(constObservable(support(repo)), git, { resolveFolder: () => resolveFolder() });
				await h.controls.resolveWorkspace();
				await h.pickIsolation('New Worktree');
				resolveFolder = () => superseded.p;
				h.controls.refresh();
				let sentSettled = false;
				const sent = h.controls.resolveWorkspace().then(workspace => {
					sentSettled = true;
					return workspace;
				});
				resolveFolder = () => refreshed.p;
				h.controls.refresh();
				await superseded.complete(git);
				await new Promise(resolve => setTimeout(resolve, 0));
				const sentBeforeLatest = sentSettled;
				if (fails) {
					await refreshed.error(failure);
				} else {
					await refreshed.complete({ supportsWorktree: false, defaultBranch: undefined });
				}
				results.push({ sentBeforeLatest, workspace: await sent, worktreeOffered: h.state().worktreeOffered });
			}
		} finally {
			setUnexpectedErrorHandler(previousHandler);
		}
		assert.deepStrictEqual({ results, errors }, {
			results: [{ sentBeforeLatest: false, workspace: undefined, worktreeOffered: false }, { sentBeforeLatest: false, workspace: undefined, worktreeOffered: false }],
			errors: [failure],
		});
	});

	test('a send waits for the latest folder existence check after a refresh is superseded', async () => {
		const superseded = new DeferredPromise<boolean>();
		const refreshed = new DeferredPromise<boolean>();
		let folderExists = async () => true;
		const h = createControls(constObservable(support(repo)), git, { folderExists: () => folderExists() });
		await h.controls.resolveWorkspace();
		await h.pickIsolation('New Worktree');
		folderExists = () => superseded.p;
		h.controls.refresh();
		let sentSettled = false;
		const sent = h.controls.resolveWorkspace().then(workspace => {
			sentSettled = true;
			return workspace;
		});
		folderExists = () => refreshed.p;
		h.controls.refresh();
		await superseded.complete(true);
		await new Promise(resolve => setTimeout(resolve, 0));
		const sentBeforeLatest = sentSettled;
		await refreshed.complete(false);
		assert.deepStrictEqual({ sentBeforeLatest, workspace: await sent }, { sentBeforeLatest: false, workspace: { kind: 'scratch' } });
	});

	function createPresentationInstantiationService(storageService = store.add(new InMemoryStorageService())) {
		const instantiationService = store.add(new TestInstantiationService());
		const configurationService = new TestConfigurationService();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IAccessibilityService, new TestAccessibilityService());
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		return instantiationService;
	}

	/** The input's shared harness picker, rendering its slot like the real one. */
	function fakeHarnessPicker(isVisible: IObservable<boolean>) {
		return {
			isVisible,
			render: (container: HTMLElement, options?: { className?: string }) => {
				container.appendChild(mainWindow.document.createElement('div')).className = `sessions-chat-picker-slot ${options?.className}`;
			},
		};
	}

	test('renders the New Session structure: the options row in the centered content, the repository controls where New Session has them', () => {
		const supported = observableValue<INestedChatWorkspaceSupport | undefined>('support', support(repo));
		const offersWorktree = observableValue('offersWorktree', true);
		// Hidden unless the session offers its chats more than one harness (and behind the setting).
		const harnessVisible = observableValue('harnessVisible', false);
		const placements: (string | undefined)[] = [];
		const parent = mainWindow.document.createElement('div');
		const owner = {
			_register: <T extends IDisposable>(disposable: T) => store.add(disposable),
			options: { newSessionPresentation: defaultNewSessionPresentation },
			instantiationService: createPresentationInstantiationService(),
			_workspaceSupport: supported,
			_workspaceControls: {
				renderFolderPicker: (row: HTMLElement) => row.appendChild(mainWindow.document.createElement('div')).classList.add('nested-chat-folder-picker'),
				offersWorktree,
			},
			_newChatInput: {
				render: (content: HTMLElement) => content.appendChild(mainWindow.document.createElement('div')).classList.add('new-chat-input-container'),
				placeRepositoryControls: (host?: HTMLElement) => placements.push(host?.className),
				hostNoticeContainerElement: undefined,
				sessionTypePicker: fakeHarnessPicker(harnessVisible),
			},
			storageService: { getBoolean: () => true },
			_renderSubSessionTip: Reflect.get(NewChatInSessionWidget.prototype, '_renderSubSessionTip'),
		};
		(Reflect.get(NewChatInSessionWidget.prototype, 'render') as (parent: HTMLElement) => void).call(owner, parent);
		const structure = () => {
			const describe = (element: Element): string => `${element.className}${element instanceof HTMLElement && element.hidden ? '[hidden]' : ''}`;
			const content = parent.querySelector('.new-chat-widget-content')!;
			return [...content.children].map(child => [describe(child), ...[...child.querySelectorAll('.sessions-workspace-category-picker > *')].map(describe)]);
		};
		const experimentalLayout = { structure: structure(), placements: placements.splice(0) };
		// "Chat" or a folder without Git: no worktree, so no tray to show or hide.
		offersWorktree.set(false, undefined);
		const noWorktree = structure()[0];
		supported.set(undefined, undefined);
		const unsupported = structure()[0][0];
		// More than one harness: the harness picker follows the repository controls in the tray, which it fills even
		// without a worktree to offer, and keeps the row shown on a host without nested chat workspaces.
		harnessVisible.set(true, undefined);
		const details = parent.querySelector('.new-chat-session-options-details')!;
		const withHarness = {
			row: structure()[0][0],
			tray: structure()[0][2],
			trayChildren: [...details.children].map(child => child.className),
		};

		assert.deepStrictEqual({ experimentalLayout, noWorktree, unsupported, withHarness }, {
			experimentalLayout: {
				structure: [
					['new-session-workspace-picker-container', 'nested-chat-folder-picker', 'new-chat-session-options-details', 'monaco-button new-chat-session-options-toggle codicon codicon-chevron-left-compact'],
					['new-chat-input-container'],
				],
				// In the options tray, like New Session's experimental layout.
				placements: ['new-chat-repository-controls-host'],
			},
			noWorktree: ['new-session-workspace-picker-container', 'nested-chat-folder-picker', 'new-chat-session-options-details[hidden]', 'monaco-button new-chat-session-options-toggle codicon codicon-chevron-left-compact[hidden]'],
			unsupported: 'new-session-workspace-picker-container[hidden]',
			withHarness: {
				row: 'new-session-workspace-picker-container',
				tray: 'new-chat-session-options-details',
				trayChildren: ['new-chat-repository-controls-host', 'sessions-chat-picker-slot sessions-chat-session-type-picker sessions-workspace-category-picker-slot'],
			},
		});
	});

	test('the tray starts from New Session\'s choice, and a choice made here leaves New Session\'s untouched', () => {
		const storage = store.add(new InMemoryStorageService());
		storage.store('agentSessions.newSession.sessionOptionsExpanded2', false, StorageScope.PROFILE, StorageTarget.USER);
		const parent = mainWindow.document.createElement('div');
		const row = parent.appendChild(mainWindow.document.createElement('div'));
		const presentation = store.add(createPresentationInstantiationService(storage).createInstance(DefaultNewSessionPresentation, true));
		store.add(presentation.renderWorkspaceOptions(parent, row, {
			hoverDelegate: { placement: 'element', delay: 500, showHover: () => undefined },
			getRepositoryControlId: () => undefined,
		}));
		const toggle = parent.querySelector<HTMLElement>('.new-chat-session-options-toggle')!;
		const initial = toggle.getAttribute('aria-expanded');
		toggle.click();

		assert.deepStrictEqual({
			initial,
			expanded: toggle.getAttribute('aria-expanded'),
			newSession: storage.getBoolean('agentSessions.newSession.sessionOptionsExpanded2', StorageScope.PROFILE),
			nested: storage.getBoolean('sessions.nestedSession.sessionOptionsExpanded', StorageScope.PROFILE),
		}, { initial: 'false', expanded: 'true', newSession: false, nested: true });
	});

	suite('send', () => {

		type Send = (query: string, attachments?: undefined, background?: boolean, userInteraction?: never) => Promise<boolean>;

		function chat(name: string, status = SessionStatus.Untitled): IChat {
			return { resource: URI.parse(`chat:/${name}`), status: constObservable(status) } as Partial<IChat> as IChat;
		}

		function createSend(initialWorkspace: INestedChatWorkspace | undefined, options: { placeholder?: IChat; activeElsewhere?: IChat; refuse?: Error; supported?: boolean; failSend?: () => boolean; disposeDuringApply?: boolean; sessionDuringCheck?: string } = {}) {
			let workspace = initialWorkspace;
			const placeholder = options.placeholder ?? chat('placeholder');
			const activeChat = observableValue<IChat>('activeChat', options.activeElsewhere ?? placeholder);
			const session = { sessionId: 's', activeChat, chats: constObservable([placeholder]) };
			const calls: string[] = [];
			const owner = {
				send: Reflect.get(NewChatInSessionWidget.prototype, '_send') as Send,
				_applyWorkspace: Reflect.get(NewChatInSessionWidget.prototype, '_applyWorkspace'),
				_appliedWorkspace: undefined as { chat: URI; workspace: INestedChatWorkspace } | undefined,
				_store: { isDisposed: false },
				_session: observableValue<object>('session', session),
				_chat: constObservable<IChat | undefined>(placeholder),
				_workspaceSupport: constObservable(options.supported === false ? undefined : support(repo)),
				_workspaceControls: {
					resolveWorkspace: async () => {
						if (options.sessionDuringCheck) {
							owner._session.set({ ...session, sessionId: options.sessionDuringCheck }, undefined);
						}
						return workspace;
					},
					reset: () => calls.push('reset'),
				},
				sessionsService: {
					openNewChatInSession: async () => { calls.push('open composer chat'); },
				},
				sessionsManagementService: {
					applyNestedChatWorkspace: async (_session: unknown, target: IChat, applied: INestedChatWorkspace) => {
						calls.push(`apply ${target.resource.path} ${JSON.stringify(applied)}`);
						if (options.disposeDuringApply) {
							owner._store.isDisposed = true;
						}
						if (options.refuse) {
							throw options.refuse;
						}
					},
					sendRequest: async (_session: unknown, target: IChat, request: { query: string; background?: boolean; onDidCreateResponse?: unknown }) => {
						calls.push(`send ${target.resource.path} ${request.query}${request.background ? ' background' : ''}${request.onDidCreateResponse ? ' measured' : ''}`);
						if (options.failSend?.()) {
							throw new Error('send failed');
						}
					},
					createNewChatInSession: async () => { calls.push('create'); },
					deleteChat: async () => { calls.push('delete'); return true; },
				},
				notificationService: { error: (message: string) => calls.push(`error ${message}`) },
				logService: { error: () => { } },
			};
			const interaction = { handoff: () => calls.push('handoff'), cancel: (reason: string) => calls.push(`cancel ${reason}`), onDidCreateResponse: () => { } };
			const send = (background?: boolean) => owner.send.call(owner, 'hello', undefined, background, interaction as never);
			return {
				send, calls, chats: () => session.chats.get().length,
				sendWith: (next: INestedChatWorkspace) => { workspace = next; return send(); },
			};
		}

		test('the default selection sends to the composer chat as is', async () => {
			const h = createSend(undefined);
			assert.deepStrictEqual({ sent: await h.send(), calls: h.calls }, { sent: true, calls: ['handoff', 'send /placeholder hello measured'] });
		});

		test('sends to the composer chat while another chat of the session is active', async () => {
			const h = createSend({ kind: 'scratch' }, { activeElsewhere: chat('other', SessionStatus.Completed) });
			assert.deepStrictEqual({ sent: await h.send(), calls: h.calls }, {
				sent: true,
				calls: ['apply /placeholder {"kind":"scratch"}', 'handoff', 'send /placeholder hello measured', 'reset'],
			});
		});

		test('an old host keeps today\'s send', async () => {
			const h = createSend({ kind: 'scratch' }, { supported: false });
			assert.deepStrictEqual({ sent: await h.send(), calls: h.calls }, { sent: true, calls: ['handoff', 'send /placeholder hello measured'] });
		});

		test('another workspace is applied to the composer chat, which then gets the request', async () => {
			const h = createSend({ kind: 'scratch' });
			assert.deepStrictEqual({ sent: await h.send(), calls: h.calls, chats: h.chats() }, {
				sent: true,
				calls: ['apply /placeholder {"kind":"scratch"}', 'handoff', 'send /placeholder hello measured', 'reset'],
				chats: 1,
			});
		});

		test('a background send applies the workspace, then opens a fresh composer chat', async () => {
			const h = createSend({ kind: 'scratch' });
			assert.deepStrictEqual({ sent: await h.send(true), calls: h.calls }, {
				sent: true,
				calls: ['apply /placeholder {"kind":"scratch"}', 'open composer chat', 'handoff', 'send /placeholder hello background measured', 'reset'],
			});
		});

		test('a refused workspace sends nothing, keeps the draft and says why', async () => {
			const folder = { kind: 'folder', folder: other, isolation: 'folder' } as const;
			const h = createSend(folder, { refuse: new NestedChatWorkspaceError('refused', 'Refused because.') });
			assert.deepStrictEqual({ sent: await h.send(), calls: h.calls }, {
				sent: false,
				calls: [`apply /placeholder ${JSON.stringify(folder)}`, 'error Refused because.', 'cancel error'],
			});
		});

		test('a failed send after the workspace was applied leaves one chat and restores the draft', async () => {
			const h = createSend({ kind: 'scratch' }, { failSend: () => true });
			assert.deepStrictEqual({ sent: await h.send(), calls: h.calls, chats: h.chats() }, {
				sent: false,
				calls: ['apply /placeholder {"kind":"scratch"}', 'handoff', 'send /placeholder hello measured', 'cancel error'],
				chats: 1,
			});
		});

		test('sending again after a failed send reuses the applied workspace, a different choice applies again', async () => {
			let fail = true;
			const worktree: INestedChatWorkspace = { kind: 'folder', folder: other, isolation: 'worktree', baseBranch: 'main' };
			const folder: INestedChatWorkspace = { kind: 'folder', folder: repo, isolation: 'folder' };
			const h = createSend(undefined, { failSend: () => fail });
			const results = [await h.sendWith(worktree), await h.sendWith(worktree), await h.sendWith(folder)];
			fail = false;
			results.push(await h.sendWith(folder));
			assert.deepStrictEqual({ results, applies: h.calls.filter(call => call.startsWith('apply') || call === 'reset') }, {
				results: [false, false, false, true],
				applies: [`apply /placeholder ${JSON.stringify(worktree)}`, `apply /placeholder ${JSON.stringify(folder)}`, 'reset'],
			});
		});

		test('a composer closed while the workspace is applied still sends, unmeasured, and creates nothing', async () => {
			const h = createSend({ kind: 'scratch' }, { disposeDuringApply: true });
			assert.deepStrictEqual({ sent: await h.send(true), calls: h.calls }, {
				sent: true,
				calls: ['apply /placeholder {"kind":"scratch"}', 'cancel cancelled', 'send /placeholder hello background'],
			});
		});

		test('a session switch while the folder is checked sends nothing to the old session\'s chat, a refreshed session object still sends', async () => {
			const switched = createSend({ kind: 'scratch' }, { sessionDuringCheck: 'other' });
			const refreshed = createSend({ kind: 'scratch' }, { sessionDuringCheck: 's' });
			assert.deepStrictEqual({
				switched: { sent: await switched.send(), calls: switched.calls },
				refreshed: { sent: await refreshed.send(), calls: refreshed.calls },
			}, {
				switched: { sent: false, calls: ['cancel cancelled'] },
				refreshed: { sent: true, calls: ['apply /placeholder {"kind":"scratch"}', 'handoff', 'send /placeholder hello measured', 'reset'] },
			});
		});

		test('a chat that already started never gets a workspace', async () => {
			const h = createSend({ kind: 'scratch' }, { placeholder: chat('placeholder', SessionStatus.Completed) });
			assert.deepStrictEqual({ sent: await h.send(), calls: h.calls.map(call => call.startsWith('error') ? 'error' : call) }, {
				sent: false,
				calls: ['error', 'cancel error'],
			});
		});
	});
});
