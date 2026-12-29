/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as sinon from 'sinon';
import { CancellationTokenSource, commands, ExtensionContext, extensions, TabInputTextDiff, TimelineTriggerKind, Uri, window, workspace } from 'vscode';
import type { GitExtensionImpl } from '../api/extension';
import { CommandCenter } from '../commands';
import * as main from '../main';
import type { Model } from '../model';
import { Operation } from '../operation';
import { getWorkspaceTimelinePage, GitTimelineItem, GitTimelineProvider, isTimelineRelevantOperation, isTimelineRelevantRepositoryChange, TimelineUpstreamTracker } from '../timelineProvider';

suite('git timeline', () => {
	interface TestCommit {
		readonly hash: string;
		readonly timestamp: number;
	}

	/**
	 * Pages through the workspace timeline of the given repository histories, requesting each page like the provider
	 * does with `git log -n <limit + 1> --skip <skip>`.
	 */
	function getPages(histories: Record<string, TestCommit[]>, limit: number): string[][] {
		const pages: string[][] = [];
		let skipByRoot: Record<string, number> | undefined;
		do {
			const logs = Object.entries(histories)
				.filter(([root]) => skipByRoot === undefined || skipByRoot[root] !== undefined)
				.map(([root, commits]) => {
					const skip = skipByRoot?.[root] ?? 0;
					return { root, skip, commits: commits.slice(skip, skip + limit + 1) };
				});

			const { page, nextSkip } = getWorkspaceTimelinePage(logs, limit, commit => commit.timestamp);
			pages.push(page.map(({ commit }) => commit.hash));
			skipByRoot = nextSkip;
		} while (skipByRoot !== undefined && pages.length < 10);

		return pages;
	}

	test('workspace timeline pages through repositories newest first', () => {
		assert.deepStrictEqual(getPages({
			'/a': [{ hash: 'a3', timestamp: 6 }, { hash: 'a2', timestamp: 4 }, { hash: 'a1', timestamp: 1 }],
			'/b': [{ hash: 'b3', timestamp: 5 }, { hash: 'b2', timestamp: 3 }, { hash: 'b1', timestamp: 2 }],
		}, 2), [['a3', 'b3'], ['a2', 'b2'], ['b1', 'a1']]);
	});

	test('workspace timeline does not skip commits whose log order differs from their timestamps', () => {
		// e.g. author dates when commits were rebased
		assert.deepStrictEqual(getPages({
			'/a': [{ hash: 'A', timestamp: 100 }, { hash: 'B', timestamp: 1 }, { hash: 'C', timestamp: 90 }],
			'/b': [{ hash: 'D', timestamp: 95 }],
		}, 2), [['A', 'D'], ['B', 'C']]);
	});

	test('timeline ignores the FETCH_HEAD writes of a fetch', () => {
		assert.deepStrictEqual(['FETCH_HEAD', 'HEAD', 'index', 'ORIG_HEAD', 'refs/heads/main'].map(name => isTimelineRelevantRepositoryChange(Uri.file(`/repo/.git/${name}`))), [false, true, true, true, true]);
	});

	test('timeline refreshes after a fetch only when it moves the upstream commit', () => {
		assert.deepStrictEqual([
			isTimelineRelevantOperation({ operation: Operation.Fetch(false), error: undefined }, 'a', 'a'),
			isTimelineRelevantOperation({ operation: Operation.Fetch(true), error: undefined }, undefined, undefined),
			isTimelineRelevantOperation({ operation: Operation.Fetch(false), error: undefined }, 'a', 'b'),
			isTimelineRelevantOperation({ operation: Operation.Fetch(false), error: undefined }, undefined, 'b'),
			isTimelineRelevantOperation({ operation: Operation.Commit, error: undefined }, 'a', 'a'),
			isTimelineRelevantOperation({ operation: Operation.Commit, error: new Error() }, 'a', 'a'),
			isTimelineRelevantOperation({ operation: Operation.Status, error: undefined }, 'a', 'a'),
			isTimelineRelevantOperation({ operation: Operation.Log(false), error: undefined }, 'a', 'a'),
		], [false, false, true, true, true, false, false, false]);
	});

	test('timeline refreshes after a fetch that moves or creates the upstream, also when a read-only operation reports the new upstream first', () => {
		const tracker = new TimelineUpstreamTracker();
		tracker.track('/repo', 'a');
		tracker.track('/other', undefined);

		assert.deepStrictEqual([
			// An auto-fetch that brings nothing
			tracker.onDidRunOperation('/repo', { operation: Operation.GetRefs, error: undefined }, 'a'),
			tracker.onDidRunOperation('/repo', { operation: Operation.Fetch(false), error: undefined }, 'a'),
			// A fetch that moves the upstream: GetRefs completes after HEAD was updated, before the fetch
			tracker.onDidRunOperation('/repo', { operation: Operation.GetRefs, error: undefined }, 'b'),
			tracker.onDidRunOperation('/repo', { operation: Operation.Fetch(false), error: undefined }, 'b'),
			// A status that finds the upstream moved by a fetch outside of VS Code, then one that finds nothing new
			tracker.onDidRunOperation('/repo', { operation: Operation.Status, error: undefined }, 'c'),
			tracker.onDidRunOperation('/repo', { operation: Operation.Status, error: undefined }, 'c'),
			// A fetch that creates the upstream of HEAD in another repository
			tracker.onDidRunOperation('/other', { operation: Operation.Fetch(true), error: undefined }, 'x'),
		], [false, false, false, true, true, false, true]);
	});

	suite('renamed file', () => {
		let root: string;
		let uri: Uri;
		let commandCenter: CommandCenter;
		let provider: GitTimelineProvider;
		let items: GitTimelineItem[];

		suiteSetup(async () => {
			const extension = extensions.getExtension<GitExtensionImpl>('vscode.git');
			assert.ok(extension);
			await extension.activate();
			const model = extension.exports.model;
			assert.ok(model);
			// The tests can run in another instance of the module than the activated extension
			sinon.stub(main, 'getExtensionContext').returns({ extensionUri: extension.extensionUri } as ExtensionContext);

			root = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vscode-git-timeline-')));
			await model.git.init(root, { defaultBranch: 'main' });
			await model.git.exec(root, ['config', 'user.name', 'Timeline Tester']);
			await model.git.exec(root, ['config', 'user.email', 'timeline@example.com']);
			await model.git.exec(root, ['config', 'commit.gpgsign', 'false']);
			await model.git.exec(root, ['config', 'core.autocrlf', 'false']);

			const commit = async (name: string, content: string) => {
				await fs.promises.writeFile(path.join(root, name), content);
				await model.git.exec(root, ['add', name]);
				await model.git.exec(root, ['commit', '-m', content.trim().split('\n').at(-1)!]);
			};

			await commit('old.txt', 'one\n');
			await commit('old.txt', 'one\ntwo\n');
			await fs.promises.mkdir(path.join(root, 'folder'));
			await model.git.exec(root, ['mv', 'old.txt', 'folder/new.txt']);
			await commit('folder/new.txt', 'one\ntwo\nthree\n');
			await commit('folder/new.txt', 'one\ntwo\nthree\nfour\n');

			assert.ok(await extension.exports.getAPI(1).openRepository(Uri.file(root)));
			uri = Uri.file(path.join(root, 'folder', 'new.txt'));

			// Without repositories, so that it does not register a second timeline provider
			const timelineModel: Pick<Model, 'repositories' | 'getRepository' | 'onDidOpenRepository' | 'onDidCloseRepository' | 'onDidChangeRepository' | 'getSourceControlHistoryItemDetailsProviders'> = {
				repositories: [],
				getRepository: hint => model.getRepository(hint),
				onDidOpenRepository: model.onDidOpenRepository,
				onDidCloseRepository: model.onDidCloseRepository,
				onDidChangeRepository: model.onDidChangeRepository,
				getSourceControlHistoryItemDetailsProviders: () => []
			};
			commandCenter = Object.create(CommandCenter.prototype);
			provider = new GitTimelineProvider(timelineModel as Model, commandCenter);

			const tokenSource = new CancellationTokenSource();
			const timeline = await provider.provideTimeline(uri, { triggerKind: TimelineTriggerKind.Automatic }, tokenSource.token);
			tokenSource.dispose();
			items = timeline.items.filter(item => GitTimelineItem.is(item));
		});

		suiteTeardown(async () => {
			sinon.restore();
			provider?.dispose();
			await commands.executeCommand('workbench.action.closeAllEditors');
			if (root) {
				await commands.executeCommand('git.close', Uri.file(root));
				await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
			}
		});

		async function getText(uri: Uri): Promise<string> {
			return (await workspace.openTextDocument(uri)).getText();
		}

		test('opens the changes of each commit with the name the file had', async () => {
			const diffs = await Promise.all(items.map(async item => {
				const [originalUri, modifiedUri, title] = item.command!.arguments!;
				return { title, original: await getText(originalUri), modified: await getText(modifiedUri) };
			}));

			const [four, three, two, one] = items.map(item => item.shortRef);
			assert.deepStrictEqual(diffs, [
				{ title: `new.txt (${three}) \u2194 new.txt (${four})`, original: 'one\ntwo\nthree\n', modified: 'one\ntwo\nthree\nfour\n' },
				{ title: `old.txt (${two}) \u2194 new.txt (${three})`, original: 'one\ntwo\n', modified: 'one\ntwo\nthree\n' },
				{ title: `old.txt (${one}) \u2194 old.txt (${two})`, original: 'one\n', modified: 'one\ntwo\n' },
				{ title: `old.txt (${items[3].shortPreviousRef}) \u2194 old.txt (${one})`, original: '', modified: 'one\n' },
			]);
		});

		test('compares selected commits across the rename', async () => {
			await commandCenter.timelineSelectForCompare(items[3], uri, 'git-history');
			await commandCenter.timelineCompareWithSelected(items[0], uri, 'git-history');

			const tab = window.tabGroups.activeTabGroup.activeTab;
			assert.ok(tab?.input instanceof TabInputTextDiff);
			assert.deepStrictEqual({
				label: tab.label,
				original: await getText(tab.input.original),
				modified: await getText(tab.input.modified)
			}, {
				label: `old.txt (${items[3].shortRef}) \u2194 new.txt (${items[0].shortRef})`,
				original: 'one\n',
				modified: 'one\ntwo\nthree\nfour\n'
			});
		});
	});
});
