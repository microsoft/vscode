/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { EventEmitter, FileDecoration, FileDecorationProvider, Uri, window } from 'vscode';
import { GitDecorations } from '../decorationProvider';
import { Status } from '../api/git.constants';
import type { Model } from '../model';
import type { Repository } from '../repository';

suite('git decorations of many repositories', () => {
	const decoration: FileDecoration = { badge: 'M' };
	let providers: FileDecorationProvider[];
	let onDidOpenRepository: EventEmitter<Repository>;
	let onDidCloseRepository: EventEmitter<Repository>;
	let decorations: GitDecorations;

	setup(() => {
		providers = [];
		sinon.stub(window, 'registerFileDecorationProvider').callsFake(provider => {
			providers.push(provider);
			return { dispose: () => { providers = providers.filter(p => p !== provider); } };
		});
		onDidOpenRepository = new EventEmitter<Repository>();
		onDidCloseRepository = new EventEmitter<Repository>();
		decorations = new GitDecorations({
			repositories: [], getRepository: () => undefined,
			onDidOpenRepository: onDidOpenRepository.event,
			onDidCloseRepository: onDidCloseRepository.event,
			onDidChangeIgnoreRules: new EventEmitter<void>().event
		} as unknown as Model);
	});

	teardown(() => {
		decorations.dispose();
		sinon.restore();
	});

	function openRepository(root: string, submodules: { path: string }[] = []) {
		const onDidRunGitStatus = new EventEmitter<void>();
		const change = Uri.file(`${root}/changed.txt`);
		const repository = {
			root: Uri.file(root).fsPath, submodules, indexChanges: [], untrackedChanges: [], mergeChanges: [],
			workingTreeChanges: [{ type: Status.MODIFIED, original: change, resourceUri: change, resourceDecoration: decoration }],
			historyProvider: { onDidChangeCurrentHistoryItemRefs: new EventEmitter<void>().event },
			onDidRunGitStatus: onDidRunGitStatus.event
		} as unknown as Repository;
		onDidOpenRepository.fire(repository);
		return { repository, onDidRunGitStatus };
	}

	// The provider of ignored files asks git, so it is left out
	const getBadges = (file: string) => providers.slice(1)
		.map(provider => (provider.provideFileDecoration(Uri.file(file), undefined!) as FileDecoration | undefined)?.badge)
		.filter(badge => badge !== undefined);

	// The workbench drops all decorations for `undefined`, and events with more than 250 resources are capped
	function recordEvents(): (string[] | undefined)[] {
		const events: (string[] | undefined)[] = [];
		providers[1].onDidChangeFileDecorations!(e => events.push((e as Uri[] | undefined)?.map(uri => uri.path)));
		return events;
	}

	test('registers the same number of providers for any number of repositories', () => {
		const before = providers.length;
		for (let i = 0; i < 20; i++) {
			openRepository(`/r${i}`);
		}

		assert.deepStrictEqual({ added: providers.length - before, first: getBadges('/r0/changed.txt'), last: getBadges('/r19/changed.txt'), other: getBadges('/r0/other.txt') },
			{ added: 0, first: ['M'], last: ['M'], other: [] });
	});

	test('decorates the folder of a submodule that is open too', () => {
		openRepository('/parent', [{ path: 'lib' }]);
		openRepository('/parent/lib');

		assert.deepStrictEqual({ folder: getBadges('/parent/lib'), file: getBadges('/parent/lib/changed.txt') }, { folder: ['S'], file: ['M'] });
	});

	test('reports changed decorations, and removes the ones of a closed repository', () => {
		const { repository, onDidRunGitStatus } = openRepository('/a');
		openRepository('/b');
		const events = recordEvents();

		Object.assign(repository, { workingTreeChanges: [] });
		onDidRunGitStatus.fire();
		onDidRunGitStatus.fire();
		const afterStatus = getBadges('/a/changed.txt');
		Object.assign(repository, { untrackedChanges: [{ type: Status.UNTRACKED, original: Uri.file('/a/new.txt'), resourceUri: Uri.file('/a/new.txt'), resourceDecoration: decoration }] });
		onDidRunGitStatus.fire();
		onDidCloseRepository.fire(repository);

		assert.deepStrictEqual({ events, afterStatus, closed: getBadges('/a/new.txt'), open: getBadges('/b/changed.txt') },
			{ events: [['/a/changed.txt'], ['/a/new.txt'], ['/a/new.txt']], afterStatus: [], closed: [], open: ['M'] });
	});

	test('reports all resources of a repository with many changes, in events that are not capped', () => {
		const { repository, onDidRunGitStatus } = openRepository('/a');
		const events = recordEvents();

		Object.assign(repository, {
			workingTreeChanges: Array.from({ length: 600 }, (_, i) => {
				const uri = Uri.file(`/a/${i}.txt`);
				return { type: Status.MODIFIED, original: uri, resourceUri: uri, resourceDecoration: decoration };
			})
		});
		onDidRunGitStatus.fire();
		const opened = events.splice(0);
		onDidCloseRepository.fire(repository);

		const summarize = (events: (string[] | undefined)[]) => ({ sizes: events.map(e => e?.length), distinct: new Set(events.flat()).size });
		// 600 new ones, and changed.txt that is not changed anymore
		assert.deepStrictEqual({ opened: summarize(opened), closed: summarize(events) },
			{ opened: { sizes: [250, 250, 101], distinct: 601 }, closed: { sizes: [250, 250, 100], distinct: 600 } });
	});
});
