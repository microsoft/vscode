/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { SessionLabelsService } from '../../browser/sessionLabelsService.js';
import { SESSION_LABEL_COLORS } from '../../common/sessionLabelColors.js';

suite('SessionLabelsService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let storageService: InMemoryStorageService;
	let deleted: Emitter<ISession>;
	let replaced: Emitter<{ readonly from: ISession; readonly to: ISession }>;
	let changed: Emitter<ISessionsChangeEvent>;

	const session = (sessionId: string) => upcastPartial<ISession>({ sessionId });

	function createService(): SessionLabelsService {
		return disposables.add(new SessionLabelsService(storageService, upcastPartial<ISessionsManagementService>({
			getSessions: () => [],
			onDidChangeSessions: changed.event,
			onDidDeleteSession: deleted.event,
			onDidReplaceSession: replaced.event as ISessionsManagementService['onDidReplaceSession'],
		})));
	}

	function snapshot(service: SessionLabelsService, sessionIds: readonly string[]) {
		return Object.fromEntries(sessionIds.map(sessionId => [sessionId, service.getSessionLabels(sessionId).map(label => label.name)]));
	}

	setup(() => {
		storageService = disposables.add(new InMemoryStorageService());
		deleted = disposables.add(new Emitter<ISession>());
		replaced = disposables.add(new Emitter<{ readonly from: ISession; readonly to: ISession }>());
		changed = disposables.add(new Emitter<ISessionsChangeEvent>());
	});

	test('keeps labels in order with the primary first, and makes the next label primary as the primary is removed', () => {
		const service = createService();
		const bug = service.createLabel('Bug');
		const docs = service.createLabel('Docs');
		const urgent = service.createLabel(' Urgent ');
		const events: string[][] = [];
		disposables.add(service.onDidChange(e => events.push([...e.sessionsChanged])));

		service.updateSessionLabels(['a', 'b'], { add: [bug.id, docs.id] });
		service.updateSessionLabels(['b'], { primary: urgent.id });
		service.updateSessionLabels(['a'], { remove: [bug.id] });
		const afterUpdates = snapshot(service, ['a', 'b', 'c']);
		// Unchanged sessions fire nothing
		service.updateSessionLabels(['a'], { add: [docs.id] });

		assert.deepStrictEqual({
			labels: service.getLabels().map(label => label.name),
			existing: service.createLabel('bug').id === bug.id,
			renamedToExisting: service.renameLabel(docs.id, 'BUG'),
			afterUpdates,
			events,
		}, {
			labels: ['Bug', 'Docs', 'Urgent'],
			existing: true,
			renamedToExisting: false,
			afterUpdates: { a: ['Docs'], b: ['Urgent', 'Bug', 'Docs'], c: [] },
			events: [['a', 'b'], ['b'], ['a']],
		});
	});

	test('lists the most recently used labels first, and gives a new label the standard color that the fewest labels have', () => {
		const service = createService();
		const bug = service.createLabel('Bug');
		const docs = service.createLabel('Docs');
		const urgent = service.createLabel('Urgent', '#123456');
		const afterCreate = service.getRecentLabels(10).map(label => label.name);
		service.updateSessionLabels(['a'], { add: [docs.id] });
		service.updateSessionLabels(['b'], { primary: bug.id });
		// Removing a label is no use of it
		service.updateSessionLabels(['a'], { remove: [docs.id] });

		assert.deepStrictEqual({
			afterCreate,
			afterUse: service.getRecentLabels(10).map(label => label.name),
			limited: service.getRecentLabels(2).map(label => label.name),
			reloaded: createService().getRecentLabels(10).map(label => label.name),
			colors: [bug, docs, urgent].map(label => label.color),
		}, {
			afterCreate: ['Urgent', 'Docs', 'Bug'],
			afterUse: ['Bug', 'Docs', 'Urgent'],
			limited: ['Bug', 'Docs'],
			reloaded: ['Bug', 'Docs', 'Urgent'],
			colors: [SESSION_LABEL_COLORS[0].color, SESSION_LABEL_COLORS[1].color, '#123456'],
		});
	});

	test('deleting a label removes it from its sessions, and restoring it puts it back where it was', () => {
		const service = createService();
		const bug = service.createLabel('Bug');
		const docs = service.createLabel('Docs');
		service.updateSessionLabels(['a'], { add: [bug.id, docs.id] });
		service.updateSessionLabels(['b'], { add: [docs.id, bug.id] });

		const deletedLabel = service.deleteLabel(docs.id)!;
		const afterDelete = { labels: service.getLabels().map(label => label.name), sessions: snapshot(service, ['a', 'b']) };
		service.restoreLabel(deletedLabel);

		assert.deepStrictEqual({ afterDelete, afterRestore: snapshot(service, ['a', 'b']) }, {
			afterDelete: { labels: ['Bug'], sessions: { a: ['Bug'], b: ['Bug'] } },
			afterRestore: { a: ['Bug', 'Docs'], b: ['Docs', 'Bug'] },
		});
	});

	test('keeps workspace labels apart from session labels, and deletes, restores and persists them', () => {
		const service = createService();
		const bug = service.createLabel('Bug');
		const docs = service.createLabel('Docs');
		const events: { sessions: string[]; workspaces: string[] }[] = [];
		disposables.add(service.onDidChange(e => events.push({ sessions: [...e.sessionsChanged], workspaces: [...e.workspacesChanged ?? []] })));

		service.updateWorkspaceLabels(['w1', 'w2'], { add: [bug.id] });
		service.updateWorkspaceLabels(['w2'], { primary: docs.id });
		const workspaces = () => Object.fromEntries(['w1', 'w2'].map(key => [key, service.getWorkspaceLabels(key).map(label => label.name)]));
		const afterUpdates = workspaces();
		const deletedLabel = service.deleteLabel(bug.id)!;
		const afterDelete = workspaces();
		service.restoreLabel(deletedLabel);

		assert.deepStrictEqual({
			afterUpdates,
			sessions: snapshot(service, ['w1', 'w2']),
			afterDelete,
			afterRestore: workspaces(),
			reloaded: Object.fromEntries(['w1', 'w2'].map(key => [key, createService().getWorkspaceLabels(key).map(label => label.name)])),
			events,
		}, {
			afterUpdates: { w1: ['Bug'], w2: ['Docs', 'Bug'] },
			sessions: { w1: [], w2: [] },
			afterDelete: { w1: [], w2: ['Docs'] },
			afterRestore: { w1: ['Bug'], w2: ['Docs', 'Bug'] },
			reloaded: { w1: ['Bug'], w2: ['Docs', 'Bug'] },
			events: [
				{ sessions: [], workspaces: ['w1', 'w2'] },
				{ sessions: [], workspaces: ['w2'] },
				{ sessions: [], workspaces: ['w1', 'w2'] },
				{ sessions: [], workspaces: ['w1', 'w2'] },
			],
		});
	});

	test('keeps labels while a session drops out of the list, moves them to a replacing session, drops them when it is deleted, and restores them from storage', () => {
		const service = createService();
		const bug = service.createLabel('Bug');
		service.updateSessionLabels(['a', 'b', 'c'], { add: [bug.id] });

		changed.fire({ added: [], removed: [session('a')], changed: [] });
		replaced.fire({ from: session('b'), to: session('b2') });
		deleted.fire(session('c'));

		assert.deepStrictEqual({
			current: snapshot(service, ['a', 'b', 'b2', 'c']),
			reloaded: snapshot(createService(), ['a', 'b', 'b2', 'c']),
		}, {
			current: { a: ['Bug'], b: [], b2: ['Bug'], c: [] },
			reloaded: { a: ['Bug'], b: [], b2: ['Bug'], c: [] },
		});
	});
});
