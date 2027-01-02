/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { StorageScope } from '../../../../../platform/storage/common/storage.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { getSessionChatPillMenu, SessionChatPillKind, SessionChatPillVisibility } from '../../common/sessionChatPills.js';

suite('SessionChatPills', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('groups kinds with data ahead of those without, and omits the never-hideable Changes pill', () => {
		const menu = getSessionChatPillMenu(
			new Set([SessionChatPillKind.Changes, SessionChatPillKind.PullRequests, SessionChatPillKind.Subagents]),
			new Set([SessionChatPillKind.PullRequests]),
		);

		assert.deepStrictEqual(menu, {
			withData: [
				{ kind: SessionChatPillKind.PullRequests, label: 'Pull Requests', checked: false },
				{ kind: SessionChatPillKind.Subagents, label: 'Subagents', checked: true },
			],
			withoutData: [
				{ kind: SessionChatPillKind.Issues, label: 'Issues', checked: true },
				{ kind: SessionChatPillKind.Artifacts, label: 'Artifacts', checked: true },
				{ kind: SessionChatPillKind.References, label: 'References', checked: true },
				{ kind: SessionChatPillKind.Customizations, label: 'Customizations', checked: true },
				{ kind: SessionChatPillKind.Canvases, label: 'Canvases', checked: true },
				{ kind: SessionChatPillKind.Browsers, label: 'Browsers', checked: true },
				{ kind: SessionChatPillKind.BackgroundShells, label: 'Background Shells', checked: true },
				{ kind: SessionChatPillKind.Host, label: 'Host', checked: true },
			],
		});
	});

	test('offers Hide for the right-clicked pill, but never for Changes', () => {
		const kindsWithData = new Set([SessionChatPillKind.Changes, SessionChatPillKind.Issues]);

		assert.deepStrictEqual({
			issues: getSessionChatPillMenu(kindsWithData, new Set(), SessionChatPillKind.Issues).hide,
			changes: getSessionChatPillMenu(kindsWithData, new Set(), SessionChatPillKind.Changes).hide,
			noTarget: getSessionChatPillMenu(kindsWithData, new Set()).hide,
		}, {
			issues: { kind: SessionChatPillKind.Issues, label: 'Hide "Issues" Pill' },
			changes: undefined,
			noTarget: undefined,
		});
	});

	test('limits the menu to the pill kinds offered by the surface', () => {
		assert.deepStrictEqual(
			getSessionChatPillMenu(
				new Set([SessionChatPillKind.PullRequests, SessionChatPillKind.Browsers, SessionChatPillKind.Canvases]),
				new Set(),
				SessionChatPillKind.Browsers,
				[SessionChatPillKind.Changes, SessionChatPillKind.Artifacts, SessionChatPillKind.PullRequests, SessionChatPillKind.Canvases],
			),
			{
				withData: [
					{ kind: SessionChatPillKind.PullRequests, label: 'Pull Requests', checked: true },
					{ kind: SessionChatPillKind.Canvases, label: 'Canvases', checked: true },
				],
				withoutData: [
					{ kind: SessionChatPillKind.Artifacts, label: 'Artifacts', checked: true },
				],
			},
		);
	});

	test('hides customizations and subagents by default, and always shows changes', () => {
		const visibility = disposables.add(new SessionChatPillVisibility(disposables.add(new TestStorageService())));

		assert.deepStrictEqual({
			customizations: visibility.isVisible(SessionChatPillKind.Customizations, undefined),
			subagents: visibility.isVisible(SessionChatPillKind.Subagents, undefined),
			backgroundShells: visibility.isVisible(SessionChatPillKind.BackgroundShells, undefined),
			canvases: visibility.isVisible(SessionChatPillKind.Canvases, undefined),
			artifacts: visibility.isVisible(SessionChatPillKind.Artifacts, undefined),
			references: visibility.isVisible(SessionChatPillKind.References, undefined),
			changes: visibility.isVisible(SessionChatPillKind.Changes, undefined),
		}, {
			customizations: false,
			subagents: false,
			backgroundShells: true,
			canvases: true,
			artifacts: true,
			references: true,
			changes: true,
		});
	});

	test('encapsulates PR filtering separately from hiding the whole pill', () => {
		const visibility = disposables.add(new SessionChatPillVisibility(disposables.add(new TestStorageService())));
		const states = ['open', 'draft', 'closed', 'merged', undefined] as const;
		const initiallyShowAll = visibility.pullRequests.showAll.get();
		visibility.pullRequests.setShowAll(false);
		const filtered = {
			pillVisible: visibility.isVisible(SessionChatPillKind.PullRequests, undefined),
			states: states.map(state => visibility.pullRequests.isVisible(state, undefined)),
		};
		visibility.hide(SessionChatPillKind.PullRequests);
		visibility.pullRequests.setShowAll(true);

		assert.deepStrictEqual({
			initiallyShowAll,
			filtered,
			pillVisibleAfterHide: visibility.isVisible(SessionChatPillKind.PullRequests, undefined),
			statesAfterShowAll: states.map(state => visibility.pullRequests.isVisible(state, undefined)),
		}, {
			initiallyShowAll: true,
			filtered: { pillVisible: true, states: [true, true, false, false, true] },
			pillVisibleAfterHide: false,
			statesAfterShowAll: [true, true, true, true, true],
		});
	});

	test('changes cannot be hidden or toggled off', () => {
		const visibility = disposables.add(new SessionChatPillVisibility(disposables.add(new TestStorageService())));
		visibility.hide(SessionChatPillKind.Changes);
		visibility.toggle(SessionChatPillKind.Changes);

		assert.deepStrictEqual({
			visible: visibility.isVisible(SessionChatPillKind.Changes, undefined),
			hiddenKinds: [...visibility.readHiddenKinds(undefined)],
		}, {
			visible: true,
			hiddenKinds: [SessionChatPillKind.Customizations, SessionChatPillKind.Subagents],
		});
	});

	test('persists independent subagent and pull request filters without changing pill visibility', () => {
		const storageService = disposables.add(new TestStorageService());
		const visibility = disposables.add(new SessionChatPillVisibility(storageService));
		visibility.toggle(SessionChatPillKind.Subagents);
		const initiallyShowAll = visibility.subagents.showAll.get();
		visibility.subagents.setShowAll(false);
		const restored = disposables.add(new SessionChatPillVisibility(storageService));
		const filtered = {
			subagents: restored.subagents.showAll.get(),
			pullRequests: restored.pullRequests.showAll.get(),
			pillVisible: restored.isVisible(SessionChatPillKind.Subagents, undefined),
			application: storageService.getBoolean('sessions.chatPills.subagents.showAll', StorageScope.APPLICATION),
			profile: storageService.getBoolean('sessions.chatPills.subagents.showAll', StorageScope.PROFILE),
			workspace: storageService.getBoolean('sessions.chatPills.subagents.showAll', StorageScope.WORKSPACE),
		};
		visibility.hide(SessionChatPillKind.Subagents);
		visibility.pullRequests.setShowAll(false);
		visibility.subagents.setShowAll(true);
		const after = disposables.add(new SessionChatPillVisibility(storageService));

		assert.deepStrictEqual({
			initiallyShowAll,
			filtered,
			after: {
				subagents: after.subagents.showAll.get(),
				pullRequests: after.pullRequests.showAll.get(),
				pillVisible: after.isVisible(SessionChatPillKind.Subagents, undefined),
			},
		}, {
			initiallyShowAll: true,
			filtered: { subagents: false, pullRequests: true, pillVisible: true, application: false, profile: undefined, workspace: undefined },
			after: { subagents: true, pullRequests: false, pillVisible: false },
		});
	});

	test('hides a pill, then toggles it off and on again, persisting the choice', () => {
		const storageService = disposables.add(new TestStorageService());
		const visibility = disposables.add(new SessionChatPillVisibility(storageService));

		const initiallyVisible = visibility.isVisible(SessionChatPillKind.PullRequests, undefined);
		visibility.hide(SessionChatPillKind.PullRequests);
		const afterHide = {
			pullRequests: visibility.isVisible(SessionChatPillKind.PullRequests, undefined),
			issues: visibility.isVisible(SessionChatPillKind.Issues, undefined),
			restored: disposables.add(new SessionChatPillVisibility(storageService)).isVisible(SessionChatPillKind.PullRequests, undefined),
		};
		visibility.hide(SessionChatPillKind.PullRequests);
		visibility.toggle(SessionChatPillKind.PullRequests);

		assert.deepStrictEqual({
			initiallyVisible,
			afterHide,
			afterShow: visibility.isVisible(SessionChatPillKind.PullRequests, undefined),
		}, {
			initiallyVisible: true,
			afterHide: { pullRequests: false, issues: true, restored: false },
			afterShow: true,
		});
	});
});
