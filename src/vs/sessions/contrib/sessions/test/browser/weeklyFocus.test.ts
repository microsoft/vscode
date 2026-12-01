/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { Emitter } from '../../../../../base/common/event.js';
import { autorun, constObservable, observableValue } from '../../../../../base/common/observable.js';
import { extUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { SESSIONS_FOCUS_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { SessionsList } from '../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISendRequestSentEvent, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionWorkspacesService } from '../../../../../workbench/contrib/sessions/common/sessionWorkspaces.js';
import { TestSessionWorkspacesService } from '../../../../../workbench/contrib/sessions/test/browser/testSessionWorkspacesService.js';
import { ISession, SessionArtifactKind } from '../../../../../workbench/services/sessions/common/session.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { InboxFocusControl, observeWeeklyFocus } from '../../browser/views/inboxFocus.js';
import { WeeklyFocus } from '../../browser/weeklyFocus.js';
import { createTestSession } from './sessionsListTestUtils.js';

suite('Weekly Inbox focus', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const identity = upcastPartial<IUriIdentityService>({ extUri });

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
		const model = store.add(instantiation.createInstance(WeeklyFocus, Date.now));
		model.start({ text: 'Multi-folder handoff' });
		const host = $('div');
		const { session } = createTestSession('Multi-folder handoff');
		const list = upcastPartial<SessionsList>({ getVisibleSessions: () => [session] });
		const focus = observeWeeklyFocus(configuration, eligible, () => instantiation.createInstance(InboxFocusControl, host, list, constObservable(true)));
		store.add(autorun(reader => { focus.read(reader); }));
		const set = async (value: boolean) => {
			const key = SESSIONS_FOCUS_ENABLED_SETTING;
			await configuration.setUserConfiguration(key, value);
			configuration.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER, affectedKeys: new Set([key]), change: { keys: [key], overrides: [] }, affectsConfiguration: id => id === key,
			});
		};
		const send = () => sent.fire(upcastPartial<ISendRequestSentEvent>({ session, isNewSession: false }));
		const labels = [host.textContent];
		await set(true);
		labels.push(host.textContent);
		const pendingOpen = focus.get()?.onOpeningMatch(session);
		assert.ok(pendingOpen);
		await set(false);
		pendingOpen();
		send();
		const whileOff = model.current.get()!.activity;
		labels.push(host.textContent);
		await set(true);
		send();
		eligible.set(false, undefined);
		labels.push(host.textContent);
		eligible.set(true, undefined);
		assert.deepStrictEqual({ labels, whileOff, activity: model.current.get()!.activity[session.sessionId]?.kind }, {
			labels: ['', 'This week’s focus: Multi-folder handoff', '', ''], whileOff: {}, activity: 'worked',
		});
	});

	test('limits matches by workspace identity, then explains the strongest available evidence', () => {
		const old = URI.file('/a.code-workspace');
		const file = URI.file('/renamed.code-workspace');
		const folder = URI.file('/shared');
		const model = store.add(new WeeklyFocus(Date.now, store.add(new InMemoryStorageService()), new TestSessionWorkspacesService([{ uri: file, name: 'Renamed', folders: [folder], owned: true, previousUris: [old] }]), identity));
		const url = 'https://github.com/acme/app/pull/42';
		model.start({ text: 'Multi-folder handoff', workspace: old.toString(), reference: { kind: 'pr', url, branch: { repository: 'acme/fork', name: 'handoff' } } });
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
		].map(session => model.reason(session)), ['Focus: references acme/app#42', 'Focus: on PR branch handoff', 'Focus: title mentions “multi folder handoff”', undefined, undefined, undefined]);
	});

	test('recap remembers acted-on matches and rejections across reload, expiry, and renewal', () => {
		const storage = store.add(new InMemoryStorageService());
		let now = new Date(2026, 10, 29, 23, 59).getTime(); // Sunday, local time
		const open = () => store.add(new WeeklyFocus(() => now, storage, new TestSessionWorkspacesService(), identity));
		const original = open();
		original.start({ text: 'Multi-folder handoff' });
		const id = original.active.get()!.id;
		const rows = ['read', 'replied', 'wrong', 'seen'].map(resourceId => createTestSession('Multi-folder handoff', { resourceId }).session);
		rows.forEach(session => original.reason(session));
		original.record(id, rows[0], 'opened');
		original.record(id, rows[1], 'opened');
		original.record(id, rows[1], 'worked');
		original.record(id, rows[1], 'opened');
		original.record(id, rows[2], 'opened');
		original.record(id, rows[2], 'dismissed');
		original.dispose();
		const restored = open();
		assert.strictEqual(restored.reason(rows[2]), undefined);
		now = new Date(2026, 10, 30).getTime();
		restored.record(id, rows[3], 'worked');
		assert.strictEqual(restored.reason(rows[0]), undefined);
		restored.markPrompted(id);
		restored.start(restored.current.get()!);
		assert.deepStrictEqual(restored.history.get().periods.map(period => ({
			prompted: !!period.prompted, links: Object.entries(period.activity).map(([row, entry]) => [row, entry.kind]),
		})), [{ prompted: false, links: [] }, { prompted: true, links: [['read', 'opened'], ['replied', 'worked'], ['wrong', 'dismissed']] }]);
	});
});
