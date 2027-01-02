/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ConfigurationTarget, Disposable, Event, EventEmitter, TextEditorChange, TextEditorChangeKind, Uri, workspace } from 'vscode';
import { GitBlameController, mapModifiedLineNumberToOriginalLineNumber } from '../blame';
import type { Model } from '../model';
import type { Repository } from '../repository';

suite('git blame', () => {
	test('formats absolute and relative author and committer dates independently', () => {
		const hour = 60 * 60 * 1000;
		const now = Date.now();
		const authorDate = now - 3 * 24 * hour;
		const committerDate = now - 2 * hour;
		const template = '${authorDate} (${authorDateAgo}) / ${committerDate} (${committerDateAgo}) / ${unknown}';
		const message = GitBlameController.prototype.formatBlameInformationMessage(Uri.file('/f.txt'), template, {
			hash: 'a'.repeat(40), authorDate, committerDate, ranges: []
		});

		assert.strictEqual(message, `${new Date(authorDate).toLocaleString()} (3 days ago) / ${new Date(committerDate).toLocaleString()} (2 hours ago) / \${unknown}`);
	});

	test('maps line numbers past several changes to the committed file', () => {
		// The first 3 committed lines are deleted and 2 lines are added after the committed line 6
		const changes: TextEditorChange[] = [
			{ original: { startLineNumber: 1, endLineNumberExclusive: 4 }, modified: { startLineNumber: 1, endLineNumberExclusive: 1 }, kind: TextEditorChangeKind.Deletion },
			{ original: { startLineNumber: 7, endLineNumberExclusive: 7 }, modified: { startLineNumber: 4, endLineNumberExclusive: 6 }, kind: TextEditorChangeKind.Addition }
		];

		assert.deepStrictEqual([1, 2, 3, 6, 9].map(lineNumber => mapModifiedLineNumberToOriginalLineNumber(lineNumber, changes)), [4, 5, 6, 7, 10]);
	});

	test('listens to the git status of a repository only while blame is enabled', async () => {
		const config = workspace.getConfiguration('git');
		const previous = config.inspect<boolean>('blame.statusBarItem.enabled')?.globalValue;

		let listenerCount = 0;
		const onDidRunGitStatus: Event<void> = (_listener, _thisArgs, disposables) => {
			listenerCount++;
			const disposable = new Disposable(() => listenerCount--);
			disposables?.push(disposable);
			return disposable;
		};

		const onDidOpenRepository = new EventEmitter<Repository>();
		const onDidCloseRepository = new EventEmitter<Repository>();
		const controller = new GitBlameController({
			repositories: [{ onDidRunGitStatus } satisfies Pick<Repository, 'onDidRunGitStatus'> as Repository],
			onDidOpenRepository: onDidOpenRepository.event,
			onDidCloseRepository: onDidCloseRepository.event,
			getRepository: _hint => undefined
		} satisfies Pick<Model, 'repositories' | 'onDidOpenRepository' | 'onDidCloseRepository' | 'getRepository'> as Model);

		try {
			const listenerCounts: number[] = [];
			// Ends with blame turned off, as disposing the controller does not remove its editor listeners
			for (const enabled of [true, false, true, false]) {
				await config.update('blame.statusBarItem.enabled', enabled, ConfigurationTarget.Global);
				listenerCounts.push(listenerCount);
			}

			assert.deepStrictEqual(listenerCounts, [1, 0, 1, 0]);
		} finally {
			controller.dispose();
			onDidOpenRepository.dispose();
			onDidCloseRepository.dispose();
			await config.update('blame.statusBarItem.enabled', previous, ConfigurationTarget.Global);
		}
	});
});
