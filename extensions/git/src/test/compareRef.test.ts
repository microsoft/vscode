/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { EventEmitter, QuickPick, QuickPickItem, SourceControlHistoryItem, window } from 'vscode';
import { RefType } from '../api/git.constants';
import { CommandCenter } from '../commands';
import { Repository } from '../repository';

type ComparedRef = { id: string | undefined; displayId: string | undefined };
type CompareRepository = Pick<Repository, 'root' | 'getRefs' | 'resolveCommit'>;

interface ICompareRefHarness {
	pickRef(items: Promise<QuickPickItem[]>, placeHolder: string, createInputItems?: (value: string) => QuickPickItem[]): Promise<QuickPickItem | undefined>;
	_openChangesBetweenRefs(repository: CompareRepository, source: ComparedRef, target: ComparedRef): Promise<void>;
}

const pickRef = Reflect.get(CommandCenter.prototype, 'pickRef') as ICompareRefHarness['pickRef'];
const compareRef = Reflect.get(CommandCenter.prototype, 'compareRef') as (this: ICompareRefHarness, repository: CompareRepository, historyItem: Pick<SourceControlHistoryItem, 'id'>) => Promise<void>;

suite('git.graph.compareRef', () => {
	let quickPick: QuickPick<QuickPickItem>;
	let accept: EventEmitter<void>;
	let hide: EventEmitter<void>;
	let change: EventEmitter<string>;
	let ready: Promise<void>;
	let repository: CompareRepository;
	let resolveCommit: sinon.SinonStub<[string], Promise<string>>;
	let comparisons: { source: ComparedRef; target: ComparedRef }[];
	let harness: ICompareRefHarness;

	setup(() => {
		quickPick = window.createQuickPick();
		accept = new EventEmitter<void>();
		hide = new EventEmitter<void>();
		change = new EventEmitter<string>();
		sinon.stub(quickPick, 'show');
		sinon.stub(quickPick, 'onDidAccept').callsFake(accept.event);
		sinon.stub(quickPick, 'onDidHide').callsFake(hide.event);
		sinon.stub(quickPick, 'onDidChangeValue').callsFake(change.event);
		sinon.stub(window, 'createQuickPick').returns(quickPick);
		ready = new Promise<void>(resolve => {
			sinon.stub(quickPick, 'busy').set((busy: boolean) => {
				if (!busy) {
					resolve();
				}
			});
		});
		resolveCommit = sinon.stub<[string], Promise<string>>().resolves('resolved-commit');
		repository = {
			root: '/repository',
			getRefs: async () => [
				{ type: RefType.Head, name: 'main', commit: 'branch-commit' },
				{ type: RefType.RemoteHead, name: 'origin/main', commit: 'remote-commit' },
				{ type: RefType.Tag, name: 'v1', commit: 'tag-commit' }
			],
			resolveCommit
		};
		comparisons = [];
		harness = {
			pickRef,
			_openChangesBetweenRefs: async (_repository, source, target) => {
				comparisons.push({ source, target });
			}
		};
	});

	teardown(() => {
		sinon.restore();
		quickPick.dispose();
		accept.dispose();
		hide.dispose();
		change.dispose();
	});

	function enterValue(value: string): void {
		quickPick.value = value;
		change.fire(value);
	}

	test('compares an entered commit with the clicked history item', async () => {
		const comparing = compareRef.call(harness, repository, { id: 'clicked-commit' });
		await ready;
		enterValue(' HEAD~2 ');
		quickPick.activeItems = [quickPick.items[quickPick.items.length - 1]];
		accept.fire();
		await comparing;

		assert.deepStrictEqual({
			resolved: resolveCommit.getCalls().map(call => call.args),
			comparisons
		}, {
			resolved: [['HEAD~2']],
			comparisons: [{
				source: { id: 'resolved-commit', displayId: 'HEAD~2' },
				target: { id: 'clicked-commit', displayId: 'clicked-commit' }
			}]
		});
	});

	test('uses the stored commit when an existing reference is selected', async () => {
		const comparing = compareRef.call(harness, repository, { id: 'clicked-commit' });
		await ready;
		enterValue('main');
		quickPick.activeItems = [quickPick.items.find(item => item.label.endsWith(' main'))!];
		accept.fire();
		await comparing;

		assert.deepStrictEqual(comparisons, [{
			source: { id: 'branch-commit', displayId: 'main' },
			target: { id: 'clicked-commit', displayId: 'clicked-commit' }
		}]);
		sinon.assert.notCalled(resolveCommit);
	});

	test('replaces the input item and removes it when the input is cleared', async () => {
		const comparing = compareRef.call(harness, repository, { id: 'clicked-commit' });
		await ready;
		const refs = [...quickPick.items];
		enterValue('HEAD~1');
		enterValue('HEAD~2');
		const inputItems = quickPick.items.filter(item => item.alwaysShow);
		enterValue('   ');
		const cleared = [...quickPick.items];
		hide.fire();
		await comparing;

		assert.deepStrictEqual({
			inputLabels: inputItems.map(item => item.label),
			cleared,
			comparisons
		}, {
			inputLabels: ['$(git-commit) Compare with commit HEAD~2'],
			cleared: refs,
			comparisons: []
		});
		sinon.assert.notCalled(resolveCommit);
	});

	test('does not add input items to other reference pickers', async () => {
		const refs = [{ label: 'main' }];
		const picking = pickRef(Promise.resolve(refs), 'Select a reference');
		await ready;
		enterValue('HEAD~2');
		quickPick.activeItems = refs;
		accept.fire();
		const result = await picking;

		assert.deepStrictEqual({ items: quickPick.items, result }, { items: refs, result: refs[0] });
	});
});
