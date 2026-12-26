/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as path from 'path';
import * as sinon from 'sinon';
import { EventEmitter, FileSystemWatcher, LogOutputChannel, RelativePattern, Uri, workspace } from 'vscode';
import { DotGitWatcher, Repository } from '../repository';

suite('git upstream watcher', () => {
	teardown(() => sinon.restore());

	test('is only created again when the upstream changes', () => {
		const active = new Set<string>();
		let created = 0;
		sinon.stub(workspace, 'createFileSystemWatcher').callsFake(pattern => {
			const name = path.basename((pattern as RelativePattern).baseUri?.fsPath ?? (pattern as unknown as { base: string }).base);
			const none = new EventEmitter<Uri>().event;
			active.add(name);
			created++;
			return { onDidCreate: none, onDidChange: none, onDidDelete: none, dispose: () => active.delete(name) } as unknown as FileSystemWatcher;
		});

		const onDidRunGitStatus = new EventEmitter<void>();
		const repository = { dotGit: { path: Uri.file('/r/.git').fsPath }, HEAD: undefined as unknown, onDidRunGitStatus: onDidRunGitStatus.event };
		const watcher = new DotGitWatcher(repository as unknown as Repository, {} as LogOutputChannel);
		const createdFor = (upstream: string | undefined) => {
			const before = created;
			repository.HEAD = { upstream: upstream ? { remote: 'origin', name: upstream } : undefined };
			onDidRunGitStatus.fire();
			onDidRunGitStatus.fire();
			return { created: created - before, active: [...active].filter(name => name === 'main' || name === 'topic') };
		};
		const result = [createdFor('main'), createdFor('main'), createdFor('topic'), createdFor(undefined), createdFor('topic')];
		watcher.dispose();

		assert.deepStrictEqual({ result, active: [...active] }, {
			result: [
				{ created: 1, active: ['main'] },
				{ created: 0, active: ['main'] },
				{ created: 1, active: ['topic'] },
				{ created: 0, active: [] },
				{ created: 1, active: ['topic'] }
			],
			active: []
		});
	});

	test('is created again after the next git status if that failed', () => {
		let attempts = 0;
		sinon.stub(workspace, 'createFileSystemWatcher').callsFake(pattern => {
			const none = new EventEmitter<Uri>().event;
			const name = path.basename((pattern as RelativePattern).baseUri?.fsPath ?? (pattern as unknown as { base: string }).base);
			if (name === 'main' && ++attempts === 1) {
				throw new Error('Failed to watch');
			}
			return { onDidCreate: none, onDidChange: none, onDidDelete: none, dispose: () => { } } as unknown as FileSystemWatcher;
		});

		const onDidRunGitStatus = new EventEmitter<void>();
		const warn = sinon.stub();
		const repository = { dotGit: { path: Uri.file('/r/.git').fsPath }, HEAD: { upstream: { remote: 'origin', name: 'main' } }, onDidRunGitStatus: onDidRunGitStatus.event };
		const watcher = new DotGitWatcher(repository as unknown as Repository, { warn } as unknown as LogOutputChannel);
		const attemptsAfterStatus = Array.from({ length: 3 }, () => {
			onDidRunGitStatus.fire();
			return attempts;
		});
		watcher.dispose();

		assert.deepStrictEqual({ attemptsAfterStatus, warnings: warn.callCount }, { attemptsAfterStatus: [2, 2, 2], warnings: 1 });
	});
});
