/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyValue } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IActivity, IActivityService, NumberBadge } from '../../../../services/activity/common/activity.js';
import { IStatusbarService } from '../../../../services/statusbar/browser/statusbar.js';
import { IEditorGroupContextKeyProvider, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { ITitleService } from '../../../../services/title/browser/titleService.js';
import { SCMActiveRepositoryController, SCMActiveResourceContextKeyController } from '../../browser/activity.js';
import { ISCMHistoryProvider } from '../../common/history.js';
import { ISCMProvider, ISCMRepository, ISCMResource, ISCMResourceGroup, ISCMService, ISCMViewService } from '../../common/scm.js';

suite('SCMActiveRepositoryController', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('uses and clears the active repository name override', () => {
		const provider = new class extends mock<ISCMProvider>() {
			override readonly name = 'worktree';
			override readonly activeRepositoryName = observableValue<string | undefined>(this, undefined);
			override readonly historyProvider = observableValue<ISCMHistoryProvider | undefined>(this, undefined);
			override readonly statusBarCommands = observableValue(this, undefined);
		}();
		const repository = new class extends mock<ISCMRepository>() {
			override readonly provider = provider;
		}();
		const scmViewService = new class extends mock<ISCMViewService>() {
			override readonly activeRepository = observableValue(this, { repository, pinned: false });
			override readonly repositories = [repository];
			override readonly visibleRepositories = [];
			override readonly onDidChangeRepositories = Event.None;
			override readonly onDidChangeVisibleRepositories = Event.None;
		}();
		const contextKeyService = disposables.add(new MockContextKeyService());
		const titleService = new class extends mock<ITitleService>() {
			override registerVariables(): void { }
		}();

		disposables.add(new SCMActiveRepositoryController(
			new class extends mock<IActivityService>() { }(),
			new TestConfigurationService({ scm: { countBadge: 'off' } }),
			contextKeyService,
			scmViewService,
			new class extends mock<IStatusbarService>() { }(),
			titleService
		));

		const names = [contextKeyService.getContextKeyValue('scmActiveRepositoryName')];
		provider.activeRepositoryName.set('repository', undefined);
		names.push(contextKeyService.getContextKeyValue('scmActiveRepositoryName'));
		provider.activeRepositoryName.set(undefined, undefined);
		names.push(contextKeyService.getContextKeyValue('scmActiveRepositoryName'));

		assert.deepStrictEqual(names, ['worktree', 'repository', 'worktree']);
	});

	test('count badge "all" sums the repositories that are not selected in the Repositories view', () => {
		const createRepository = (name: string, resourceCount: number) => {
			const provider = new class extends mock<ISCMProvider>() {
				override readonly name = name;
				override readonly count = observableValue<number | undefined>(this, undefined);
				override readonly groups = [new class extends mock<ISCMResourceGroup>() {
					override readonly resources = new Array<ISCMResource>(resourceCount);
				}()];
				override readonly onDidChangeResources = Event.None;
			}();
			return new class extends mock<ISCMRepository>() {
				override readonly provider = provider;
			}();
		};
		const repository1 = createRepository('repository1', 1);
		const repository2 = createRepository('repository2', 2);

		// Single selection mode: only the first repository is selected in the Repositories view
		const scmViewService = new class extends mock<ISCMViewService>() {
			override readonly activeRepository = observableValue<{ repository: ISCMRepository; pinned: boolean } | undefined>(this, undefined);
			override readonly repositories = [repository1, repository2];
			override readonly visibleRepositories = [repository1];
			override readonly onDidChangeRepositories = Event.None;
			override readonly onDidChangeVisibleRepositories = Event.None;
		}();
		const badges: number[] = [];
		const activityService = new class extends mock<IActivityService>() {
			override showViewActivity(_viewId: string, activity: IActivity): IDisposable {
				badges.push((activity.badge as NumberBadge).number);
				return toDisposable(() => { });
			}
		}();
		const titleService = new class extends mock<ITitleService>() {
			override registerVariables(): void { }
		}();

		disposables.add(new SCMActiveRepositoryController(
			activityService,
			new TestConfigurationService({ scm: { countBadge: 'all' } }),
			disposables.add(new MockContextKeyService()),
			scmViewService,
			new class extends mock<IStatusbarService>() { }(),
			titleService
		));

		assert.deepStrictEqual(badges, [3]);
	});
});

suite('SCMActiveResourceContextKeyController', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('updates the context keys once per change, however many repositories there are', () => {
		const onDidAddRepository = disposables.add(new Emitter<ISCMRepository>());
		const onDidRemoveRepository = disposables.add(new Emitter<ISCMRepository>());
		const repositories = new Set<ISCMRepository>();
		const scmService = new class extends mock<ISCMService>() {
			override readonly onDidAddRepository = onDidAddRepository.event;
			override readonly onDidRemoveRepository = onDidRemoveRepository.event;
			override get repositories() { return repositories.values(); }
		}();

		const updates = new Map<string, number>();
		const editorGroupsService = new class extends mock<IEditorGroupsService>() {
			override registerContextKeyProvider<T extends ContextKeyValue>(provider: IEditorGroupContextKeyProvider<T>): IDisposable {
				const key = provider.contextKey.key;
				updates.set(key, 0);
				return provider.onDidChange!(() => updates.set(key, updates.get(key)! + 1));
			}
		}();
		const takeUpdates = () => {
			const result = Object.fromEntries(updates);
			updates.forEach((_, key) => updates.set(key, 0));
			return result;
		};

		disposables.add(new SCMActiveResourceContextKeyController(editorGroupsService, scmService, new class extends mock<IUriIdentityService>() { }()));

		const addRepository = () => {
			const onDidChangeResources = disposables.add(new Emitter<void>());
			const repository = new class extends mock<ISCMRepository>() {
				override readonly provider = new class extends mock<ISCMProvider>() {
					override readonly onDidChangeResources = onDidChangeResources.event;
				}();
			}();
			repositories.add(repository);
			onDidAddRepository.fire(repository);
			return { repository, onDidChangeResources };
		};

		const once = { scmActiveResourceHasChanges: 1, scmActiveResourceRepository: 1 };
		const first = addRepository();
		assert.deepStrictEqual(takeUpdates(), once);
		addRepository();
		assert.deepStrictEqual(takeUpdates(), once);
		addRepository();
		assert.deepStrictEqual(takeUpdates(), once);

		first.onDidChangeResources.fire();
		assert.deepStrictEqual(takeUpdates(), once);

		repositories.delete(first.repository);
		onDidRemoveRepository.fire(first.repository);
		assert.deepStrictEqual(takeUpdates(), once);
	});
});
