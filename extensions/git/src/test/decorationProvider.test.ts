/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'mocha';
import * as assert from 'assert';
import * as path from 'path';
import * as sinon from 'sinon';
import { EventEmitter, Uri } from 'vscode';
import { GitIgnoreDecorationProvider } from '../decorationProvider';
import type { Repository } from '../repository';
import { GitErrorCodes } from '../api/git.constants';

suite('git ignore decorations', () => {
	const root = path.resolve('/git-ignore-decorations/repository');
	let clock: sinon.SinonFakeTimers;
	let onDidCloseRepository: EventEmitter<Repository>;
	let provider: GitIgnoreDecorationProvider;
	let checkedPaths: string[][];
	let checkIgnoreError: { gitErrorCode?: string } | undefined;
	let repository: Repository;

	setup(() => {
		clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		onDidCloseRepository = new EventEmitter<Repository>();
		checkedPaths = [];
		checkIgnoreError = undefined;
		repository = {
			root,
			checkIgnore: async (paths: string[]) => {
				checkedPaths.push(paths);
				if (checkIgnoreError) {
					throw checkIgnoreError;
				}
				return new Set(paths);
			}
		} satisfies Pick<Repository, 'root' | 'checkIgnore'> as Repository;
		const onDidOpenRepository = new EventEmitter<Repository>();
		provider = new GitIgnoreDecorationProvider({
			getRepository: () => repository,
			onDidOpenRepository: onDidOpenRepository.event,
			onDidCloseRepository: onDidCloseRepository.event
		});
	});

	teardown(() => {
		provider.dispose();
		onDidCloseRepository.dispose();
		clock.restore();
	});

	test('checks pending paths once the debounce elapses', async () => {
		const uri = Uri.file(path.join(root, 'ignored.txt'));
		const decoration = provider.provideFileDecoration(uri);

		clock.tick(500);

		// Compare against `fsPath`, which the provider passes on and which lowercases Windows drive letters.
		assert.deepStrictEqual({ checkedPaths, ignored: !!(await decoration) }, { checkedPaths: [[uri.fsPath]], ignored: true });
	});

	test('does not run check-ignore for a repository closed before the debounce elapses', async () => {
		const decoration = provider.provideFileDecoration(Uri.file(path.join(root, 'ignored.txt')));

		onDidCloseRepository.fire(repository);
		clock.tick(500);

		assert.deepStrictEqual({ checkedPaths, decoration: await decoration }, { checkedPaths: [], decoration: undefined });
	});

	test('does not decorate or reject paths that are inside a submodule', async () => {
		checkIgnoreError = { gitErrorCode: GitErrorCodes.IsInSubmodule };
		const unhandled = trackUnhandledRejections();

		const decorations = Promise.allSettled([
			provider.provideFileDecoration(Uri.file(path.join(root, 'submodule', 'a.txt'))),
			provider.provideFileDecoration(Uri.file(path.join(root, 'submodule', 'b.txt')))
		]);
		clock.tick(500);

		assert.deepStrictEqual({ decorations: await decorations, unhandled: await unhandled() }, {
			decorations: [{ status: 'fulfilled', value: undefined }, { status: 'fulfilled', value: undefined }],
			unhandled: []
		});
	});

	test('rejects pending decorations without unhandled rejections when check-ignore fails', async () => {
		checkIgnoreError = { gitErrorCode: GitErrorCodes.NotAGitRepository };
		const consoleError = sinon.stub(console, 'error');
		const unhandled = trackUnhandledRejections();

		try {
			const decorations = Promise.allSettled([
				provider.provideFileDecoration(Uri.file(path.join(root, 'a.txt'))),
				provider.provideFileDecoration(Uri.file(path.join(root, 'b.txt')))
			]);
			clock.tick(500);

			assert.deepStrictEqual({ decorations: await decorations, unhandled: await unhandled() }, {
				decorations: [{ status: 'rejected', reason: checkIgnoreError }, { status: 'rejected', reason: checkIgnoreError }],
				unhandled: []
			});
		} finally {
			consoleError.restore();
		}
	});
});

/**
 * Collects the promise rejections that Node.js reports as unhandled until the returned function is called.
 */
function trackUnhandledRejections(): () => Promise<unknown[]> {
	const reasons: unknown[] = [];
	const listener = (reason: unknown) => reasons.push(reason);
	process.on('unhandledRejection', listener);

	return async () => {
		await new Promise(resolve => setImmediate(resolve));
		process.off('unhandledRejection', listener);
		return reasons;
	};
}
