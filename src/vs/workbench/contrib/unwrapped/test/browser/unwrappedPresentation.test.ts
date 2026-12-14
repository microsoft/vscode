/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { formatSplitShare, formatUnwrappedRankingCount, unwrappedChapters, unwrappedChapterText, unwrappedFunFacts, unwrappedNextSteps, unwrappedShareCaption, unwrappedSummary, unwrappedVerdict } from '../../browser/unwrappedPresentation.js';
import { unwrappedExportFileName, wrapUnwrappedText } from '../../browser/unwrappedImageExport.js';
import { aggregateCommits, aggregateEditorActivity, aggregateUnwrapped, parseUnwrappedUsage, rankUnwrappedUsage, recordUnwrappedUsage } from '../../common/unwrapped.js';

suite('VS Code Unwrapped presentation', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const timestamp = new Date(2026, 3, 10, 12).getTime();

	test('omits unsupported chapters but preserves rhythm and summary with partial data', () => {
		const snapshot = aggregateUnwrapped([{ id: 'turn', session: 'session', startedAt: timestamp, completed: false, harness: 'harness' }], 2026, timestamp + 1);
		assert.deepStrictEqual(unwrappedChapters(snapshot).map(chapter => chapter.id), ['year', 'rhythm', 'summary']);
	});

	const usage = {
		since: timestamp - 1,
		languages: [{ name: 'Rust', count: 45 }],
		extensions: [{ name: 'Python', count: 12 }, { name: 'GitLens', count: 3 }],
	};

	test('tells an editor-only story with projects and Blobby but without AI chapters or verdict', () => {
		const at = (day: number, hour: number) => new Date(2026, 3, day, hour).getTime();
		const editor = {
			...aggregateEditorActivity([
				{ timestamp: at(6, 9), file: 'a', language: 'TypeScript' },
				{ timestamp: at(7, 9), file: 'a', language: 'TypeScript' },
				{ timestamp: at(8, 22), file: 'b', language: 'Python' },
				{ timestamp: at(8, 23), file: 'c', language: undefined },
			], 2026, timestamp, usage),
			projects: [{ name: 'website', count: 3 }, { name: 'scripts', count: 1 }],
		};
		const snapshot = { ...aggregateUnwrapped([], 2026, timestamp), editor };
		const chapters = unwrappedChapters(snapshot, undefined, { enabled: false, unlocked: 0, total: 10 }, { suggestChat: true });
		const extensions = chapters.find(chapter => chapter.id === 'extensions');
		const projects = chapters.find(chapter => chapter.id === 'projects');
		assert.deepStrictEqual({
			editor: { saves: editor.saves, files: editor.files, activeDays: editor.activeDays, longestStreak: editor.longestStreak, languages: editor.languages },
			chapters: chapters.map(chapter => chapter.id),
			withoutChat: unwrappedChapters(snapshot).map(chapter => chapter.id),
			action: chapters.find(chapter => chapter.id === 'tryChat')?.action?.id,
			learnMore: chapters.find(chapter => chapter.id === 'extensions')?.learnMore?.link,
			extensions: extensions && [extensions.title, ...extensions.ranking!.map(item => formatUnwrappedRankingCount(extensions, item.count))],
			projects: projects && [projects.title, ...projects.ranking!.map(item => formatUnwrappedRankingCount(projects, item.count))],
			verdict: unwrappedVerdict(snapshot),
		}, {
			editor: { saves: 4, files: 3, activeDays: 3, longestStreak: 3, languages: [{ name: 'Python', count: 1 }, { name: 'TypeScript', count: 1 }] },
			chapters: ['editor', 'editorRhythm', 'languages', 'projects', 'extensions', 'blobby', 'tryChat', 'summary'],
			withoutChat: ['editor', 'editorRhythm', 'languages', 'projects', 'extensions', 'summary'],
			action: 'openChat',
			learnMore: 'https://code.visualstudio.com/docs/configure/extensions/extension-marketplace',
			extensions: ['Powered by Python.', '12 days', '3 days'],
			projects: ['Home base: website', '3 days', '1 day'],
			verdict: undefined,
		});
	});

	test('shows AI and editor chapters together for people who use Chat', () => {
		const editor = aggregateEditorActivity([{ timestamp: timestamp - 1, file: 'a', language: 'TypeScript' }], 2026, timestamp, usage);
		const snapshot = { ...aggregateUnwrapped([{ id: 'turn', session: 'session', startedAt: timestamp, completed: false, harness: 'harness' }], 2026, timestamp + 1), editor };
		assert.deepStrictEqual(unwrappedChapters(snapshot, undefined, undefined, { suggestChat: true }).map(chapter => chapter.id), ['year', 'rhythm', 'editor', 'editorRhythm', 'languages', 'extensions', 'summary']);
	});

	test('builds extensions and languages from tracked usage without Local History saves', () => {
		const editor = aggregateEditorActivity([], 2026, timestamp, usage);
		const snapshot = { ...aggregateUnwrapped([], 2026, timestamp), editor };
		const languages = unwrappedChapters(snapshot).find(chapter => chapter.id === 'languages');
		assert.deepStrictEqual({
			chapters: unwrappedChapters(snapshot, undefined, undefined, { suggestChat: true }).map(chapter => chapter.id),
			languages: languages && [languages.title, formatUnwrappedRankingCount(languages, languages.ranking![0].count)],
			empty: unwrappedChapters({ ...aggregateUnwrapped([], 2026, timestamp), editor: aggregateEditorActivity([], 2026, timestamp) }, undefined, undefined, { suggestChat: true }).map(chapter => chapter.id),
		}, {
			chapters: ['languages', 'extensions', 'tryChat', 'summary'],
			languages: ['Fluent in Rust.', '45m'],
			empty: [],
		});
	});

	test('recaps authored commits with streaks, weekdays and the biggest day for lines added', () => {
		const at = (day: number, hour: number) => new Date(2026, 3, day, hour).getTime();
		const git = aggregateCommits([
			{ id: 'a', timestamp: at(6, 9), insertions: 10, deletions: 2 },
			{ id: 'a', timestamp: at(6, 9), insertions: 10, deletions: 2 }, // the same commit seen from a second clone
			{ id: 'b', timestamp: at(6, 9), insertions: 10, deletions: 2 }, // a different commit that looks the same
			{ id: 'c', timestamp: at(6, 15), insertions: 30, deletions: 0 },
			{ id: 'd', timestamp: at(7, 10), insertions: 5, deletions: 1 },
			{ id: 'e', timestamp: at(9, 10), insertions: 100, deletions: 20 },
			{ id: 'f', timestamp: new Date(2025, 11, 31).getTime(), insertions: 1, deletions: 1 },
		], 2026, timestamp)!;
		const snapshot = { ...aggregateUnwrapped([], 2026, timestamp), editor: { ...aggregateEditorActivity([], 2026, timestamp), git } };
		const chapter = unwrappedChapters(snapshot).find(chapter => chapter.id === 'commits');
		assert.deepStrictEqual({
			git: { commits: git.commits, activeDays: git.activeDays, longestStreak: git.longestStreak, insertions: git.insertions, deletions: git.deletions, biggestDay: git.biggestDay },
			chapters: unwrappedChapters(snapshot).map(chapter => chapter.id),
			title: chapter?.title,
			learnMore: chapter?.learnMore?.link,
		}, {
			git: { commits: 5, activeDays: 3, longestStreak: 2, insertions: 155, deletions: 25, biggestDay: { date: new Date(2026, 3, 9).getTime(), count: 100 } },
			chapters: ['commits', 'summary'],
			title: 'Committed to the craft.',
			learnMore: 'https://code.visualstudio.com/docs/sourcecontrol/overview',
		});
	});
	test('records language minutes and counts each extension once per day', () => {
		const day = (date: number) => new Date(2026, 3, date, 12).getTime();
		const sample = (minutes: number) => ({ minutes, language: { id: 'ts', name: 'TypeScript' }, extensions: [{ id: 'a.b', name: 'AB' }] });
		let stored = recordUnwrappedUsage(undefined, day(1), sample(0));
		stored = recordUnwrappedUsage(stored, day(1), sample(1));
		stored = recordUnwrappedUsage(stored, day(1), sample(1));
		stored = recordUnwrappedUsage(parseUnwrappedUsage(JSON.stringify(stored)), day(2), sample(1));
		assert.deepStrictEqual({
			since: stored.since,
			languages: rankUnwrappedUsage(stored.languages, 'minutes'),
			extensions: rankUnwrappedUsage(stored.extensions, 'days'),
		}, {
			since: day(1),
			languages: [{ name: 'TypeScript', count: 3 }],
			extensions: [{ name: 'AB', count: 2 }],
		});
	});
	test('suggests next-year ideas from what the year is missing, AI first and then the top language', () => {
		const editor = aggregateEditorActivity([{ timestamp: timestamp - 1, file: 'a', language: 'Rust' }], 2026, timestamp, usage);
		const turn = { session: 'session', startedAt: timestamp, completed: true };
		const beginner = aggregateUnwrapped([{ ...turn, id: 'one', harness: 'Copilot' }], 2026, timestamp + 1);
		const expert = aggregateUnwrapped([
			{ ...turn, id: 'one', harness: 'Copilot', model: { id: 'a', attribution: 'selected' }, skills: ['skill'], mcpServers: [{ name: 'server' }] },
			{ ...turn, id: 'two', session: 'other', harness: 'Claude', model: { id: 'b', attribution: 'selected' } },
		], 2026, timestamp + 1);
		const ids = (snapshot: Parameters<typeof unwrappedNextSteps>[0], suggestChat = true) => unwrappedNextSteps(snapshot, { suggestChat }).map(step => step.id);
		assert.deepStrictEqual({
			beginner: ids({ ...beginner, editor }),
			expert: ids({ ...expert, editor }),
			noChat: ids({ ...aggregateUnwrapped([], 2026, timestamp), editor }),
			chatDisabled: ids({ ...aggregateUnwrapped([], 2026, timestamp), editor }, false),
			empty: ids(aggregateUnwrapped([], 2026, timestamp), false),
		}, {
			beginner: ['customize', 'mcp', 'extensions'],
			expert: ['parallel', 'extensions', 'git'],
			noChat: ['chat', 'extensions', 'git'],
			chatDisabled: ['extensions', 'git'],
			empty: ['tips'],
		});
	});

	test('keeps small nonzero split shares visible', () => {
		const output = 2.7 / 778.8 * 100;
		assert.deepStrictEqual([output, 100 - output, 0.01, 99.99, 0, 100, 42.4].map(formatSplitShare), ['0.3', '99.7', '<0.1', '>99.9', '0', '100', '42']);
	});

	test('picks the verdict archetype in priority order', () => {
		const at = (hour: number) => ({ id: `${hour}`, session: `${hour}`, harness: 'Copilot', startedAt: new Date(2026, 3, 10, hour).getTime(), completed: false });
		const asOf = new Date(2026, 11, 1).getTime();
		assert.deepStrictEqual([
			unwrappedVerdict(aggregateUnwrapped([at(23), at(1), at(14)], 2026, asOf))?.id,
			unwrappedVerdict(aggregateUnwrapped([at(6), at(7), at(14)], 2026, asOf))?.id,
			unwrappedVerdict(aggregateUnwrapped([], 2026, asOf)),
		], ['nightOwl', 'earlyBird', undefined]);
	});

	test('fun facts skip topics already used as verdict evidence', () => {
		const snapshot = aggregateUnwrapped([{ id: 'turn', session: 'session', harness: 'Copilot', startedAt: timestamp, completed: false }], 2026, new Date(2026, 11, 1).getTime());
		const all = unwrappedFunFacts(snapshot);
		const verdict = unwrappedVerdict(snapshot);
		const skipped = unwrappedFunFacts(snapshot, undefined, verdict?.topics);
		assert.ok(verdict && skipped.length < all.length && skipped.every(fact => all.some(other => other.text === fact.text)));
	});

	test('keeps identifiers out of exports even when they are the highest-ranked labels', () => {
		const snapshot = aggregateUnwrapped([{
			id: 'PRIVATE_TURN', session: 'PRIVATE_SESSION', harness: 'PRIVATE_HARNESS', model: { id: 'PRIVATE_MODEL', attribution: 'reported', displayName: 'PRIVATE_MODEL_DISPLAY_NAME' }, skills: ['private-skill'], mcpServers: [{ name: 'PRIVATE_SERVER', displayName: 'PRIVATE_SERVER_DISPLAY_NAME' }, { name: 'PRIVATE_SERVER' }], project: 'PRIVATE_PROJECT',
			startedAt: timestamp, completed: true,
		}], 2026, timestamp + 1);
		const github = { login: 'PRIVATE_LOGIN', pullRequestsOpened: 3, pullRequestsMerged: 2, pullRequestsReviewed: 1, issuesOpened: 0, repositories: [{ name: 'PRIVATE_REPO', count: 3 }] };
		const text = unwrappedSummary(snapshot, github).join('\n');
		assert.deepStrictEqual({ leaksIdentifier: [text, unwrappedShareCaption(snapshot)].some(value => /PRIVATE_|private[- ]skill/i.test(value)), disclosesPartial: text.includes('Partial'), recordsTurns: text.includes('Recorded chat turns: 1'), recordsMerged: text.includes('pull requests merged: 2') }, {
			leaksIdentifier: false, disclosesPartial: true, recordsTurns: true, recordsMerged: true,
		});
	});

	test('adds a share hashtag to the summary and a short caption with the persona', () => {
		const snapshot = aggregateUnwrapped([{ id: 'turn', session: 'session', harness: 'Copilot', startedAt: new Date(2026, 3, 10, 23).getTime(), completed: false }], 2026, new Date(2026, 11, 1).getTime());
		assert.deepStrictEqual({
			caption: unwrappedShareCaption(snapshot),
			summaryEnding: unwrappedSummary(snapshot).slice(-2),
		}, {
			caption: 'My VS Code Reflections 2026: The Night Owl\nRecorded chat turns: 1\n\n#vscodereflections',
			summaryEnding: ['', '#vscodereflections'],
		});
	});

	test('adds project and GitHub chapters before the summary when that data exists', () => {
		const snapshot = aggregateUnwrapped([{ id: 'turn', session: 'session', startedAt: timestamp, completed: false, harness: 'harness', project: 'owner/repo' }], 2026, timestamp + 1);
		const github = { login: 'me', pullRequestsOpened: 1, pullRequestsMerged: 1, pullRequestsReviewed: 0, issuesOpened: 0, repositories: [] };
		assert.deepStrictEqual(unwrappedChapters(snapshot, github).map(chapter => chapter.id), ['year', 'rhythm', 'projects', 'github', 'summary']);
	});

	test('gives every story chapter supporting facts derived from recorded totals', () => {
		const snapshot = aggregateUnwrapped([
			{ id: 'a', session: 'one', startedAt: timestamp, completed: false, harness: 'harness' },
			{ id: 'b', session: 'one', startedAt: timestamp + 1, completed: false, harness: 'harness' },
			{ id: 'c', session: 'two', startedAt: timestamp + 2, completed: false, harness: 'other' },
		], 2026, timestamp + 3);
		const github = { login: 'me', pullRequestsOpened: 4, pullRequestsMerged: 3, pullRequestsReviewed: 2, issuesOpened: 1, repositories: [] };
		const chapters = unwrappedChapters(snapshot, github, { enabled: true, unlocked: 1, total: 4 });
		const facts = (id: string) => chapters.find(chapter => chapter.id === id)?.facts?.map(fact => fact.value);
		assert.deepStrictEqual({
			year: facts('year'), github: facts('github'), blobby: facts('blobby'),
			withoutFacts: chapters.filter(chapter => chapter.id !== 'summary' && !chapter.facts?.length).map(chapter => chapter.id),
		}, {
			year: ['2', '1', '1', '3'], github: ['4', '2', '1'], blobby: ['4', '3', '25%'],
			withoutFacts: [],
		});
	});

	test('adds a Blobby chapter and summary line when the pet is enabled', () => {
		const snapshot = aggregateUnwrapped([{ id: 'turn', session: 'session', startedAt: timestamp, completed: false, harness: 'harness' }], 2026, timestamp + 1);
		const blobby = { enabled: true, unlocked: 3, total: 7 };
		assert.deepStrictEqual({
			chapters: unwrappedChapters(snapshot, undefined, blobby).map(chapter => chapter.id),
			action: unwrappedChapters(snapshot, undefined, blobby).find(chapter => chapter.id === 'blobby')?.action,
			summary: unwrappedSummary(snapshot, undefined, blobby).includes('Blobby accessories unlocked: 3 of 7'),
		}, {
			chapters: ['year', 'rhythm', 'blobby', 'summary'],
			action: undefined,
			summary: true,
		});
	});

	test('keeps the Blobby chapter with an enable action, but leaves it out of exports, when the pet is off', () => {
		const snapshot = aggregateUnwrapped([{ id: 'turn', session: 'session', startedAt: timestamp, completed: false, harness: 'harness' }], 2026, timestamp + 1);
		const blobby = { enabled: false, unlocked: 0, total: 7 };
		const chapter = unwrappedChapters(snapshot, undefined, blobby).find(chapter => chapter.id === 'blobby');
		assert.deepStrictEqual({
			title: chapter?.title,
			action: chapter?.action?.id,
			summary: unwrappedSummary(snapshot, undefined, blobby).some(line => line.startsWith('Blobby')),
		}, {
			title: 'Meet your new friend.',
			action: 'enableBlobby',
			summary: false,
		});
	});

	test('exports the same summary when the scan time changes but the recorded activity does not', () => {
		const turns = [{ id: 'turn', session: 'session', harness: 'harness', startedAt: timestamp, completed: true }];
		const first = aggregateUnwrapped(turns, 2026, timestamp + 1);
		const later = aggregateUnwrapped(turns, 2026, new Date(2026, 3, 11).getTime());
		assert.deepStrictEqual(
			unwrappedSummary(first),
			unwrappedSummary(later),
		);
	});

	test('wraps long labels and unbroken text without clipping any exported line', () => {
		const lines = wrapUnwrappedText('A long localized phrase withoutbreaksinthefinalword', text => text.length, 12);
		assert.deepStrictEqual({ fits: lines.every(line => line.length <= 12), content: lines.join('').replace(/\s/g, '') }, {
			fits: true, content: 'Alonglocalizedphrasewithoutbreaksinthefinalword',
		});
	});

	test('wraps at word boundaries when the words fit', () => {
		assert.deepStrictEqual(wrapUnwrappedText('Not a complete usage or billing record.', text => text.length, 20), [
			'Not a complete usage', 'or billing record.',
		]);
	});

	test('names a page image after its page, so a set of pages saves side by side', () => {
		assert.deepStrictEqual([unwrappedExportFileName(2026), unwrappedExportFileName(2026, 'rhythm'), unwrappedExportFileName(2026, 'Chapter: Tokens!')], [
			'VS-Code-Reflections-2026.png', 'VS-Code-Reflections-2026-rhythm.png', 'VS-Code-Reflections-2026-chapter-tokens.png',
		]);
	});

	test('uses the same friendly names in headlines, rankings, and Accessible View', () => {
		const base = { session: 'session', harness: 'harness', startedAt: timestamp, completed: true };
		const snapshot = aggregateUnwrapped([
			{ ...base, id: 'one', model: { id: 'first-model', attribution: 'selected', displayName: 'Model (Preview)' }, skills: ['test-skill'], mcpServers: [{ name: 'server', displayName: 'Friendly Server' }, { name: 'server' }, { name: 'older-server' }] },
			{ ...base, id: 'two', model: { id: 'other-model', attribution: 'reported' } },
		], 2026, timestamp + 1);
		const chapters = unwrappedChapters(snapshot);
		const models = chapters.find(chapter => chapter.id === 'models')!;
		const toolkit = chapters.find(chapter => chapter.id === 'toolkit')!;
		assert.deepStrictEqual({
			modelTitle: models.title,
			models: models.ranking,
			toolkitTitle: toolkit.title,
			tools: toolkit.ranking,
			accessible: [unwrappedChapterText(models).includes('Model (Preview) (selected)'), unwrappedChapterText(toolkit).includes('Friendly Server · MCP calls')],
		}, {
			modelTitle: 'Your #1: Model (Preview)',
			models: [{ name: 'Model (Preview) (selected)', count: 1 }, { name: 'other-model (reported)', count: 1 }],
			toolkitTitle: 'Powered by Friendly Server',
			tools: [{ name: 'Friendly Server · MCP calls', count: 2 }, { name: 'Older Server · MCP calls', count: 1 }, { name: 'Test Skill · skill references', count: 1 }],
			accessible: [true, true],
		});
	});

	test('ranks named tools only while keeping ID-only activity in the totals', () => {
		const guid = 'ab123456-1234-4321-8765-abcdefabcdef';
		const opaque = 'cc-McPtEsT000000002';
		const snapshot = aggregateUnwrapped([{
			id: 'turn', session: 'session', harness: 'Copilot', startedAt: timestamp, completed: true,
			skills: ['create-canvas', 'Docs: API Review', 'orchestrate', guid],
			mcpServers: [
				{ name: 'github-mcp-server' }, { name: 'github-mcp-server' }, { name: 'github-mcp-server' },
				{ name: 'cc-McPtEsT000000001', displayName: 'Design Tools' }, { name: 'cc-McPtEsT000000001', displayName: 'cc-McPtEsT000000001' },
				{ name: guid, displayName: 'Documentation' }, { name: `{${guid}}` }, { name: '   ' },
				{ name: opaque }, { name: opaque }, { name: opaque }, { name: opaque },
			],
		}], 2026, timestamp + 1);
		const toolkit = unwrappedChapters(snapshot).find(chapter => chapter.id === 'toolkit')!;
		const accessible = unwrappedChapterText(toolkit);
		assert.deepStrictEqual({
			title: toolkit.title,
			total: toolkit.amount,
			facts: toolkit.facts?.map(fact => fact.value),
			ranking: toolkit.ranking,
			accessible: accessible.includes('Documentation · MCP calls: 1') && !accessible.includes(opaque) && !accessible.includes(guid),
		}, {
			title: 'Powered by GitHub',
			total: 16,
			facts: ['4', '4', '12', '6'],
			ranking: [
				{ name: 'GitHub · MCP calls', count: 3 },
				{ name: 'Design Tools · MCP calls', count: 2 },
				{ name: 'Documentation · MCP calls', count: 1 },
				{ name: 'Create Canvas · skill references', count: 1 },
				{ name: 'Docs: API Review · skill references', count: 1 },
				{ name: 'Orchestrate · skill references', count: 1 },
			],
			accessible: true,
		});
	});

	test('keeps the toolkit totals and omits the ranking when every tool has only an ID', () => {
		const guid = 'ab123456-1234-4321-8765-abcdefabcdef';
		const snapshot = aggregateUnwrapped([{
			id: 'turn', session: 'session', harness: 'Copilot', startedAt: timestamp, completed: true,
			mcpServers: [{ name: guid }],
		}], 2026, timestamp + 1);
		const toolkit = unwrappedChapters(snapshot).find(chapter => chapter.id === 'toolkit')!;
		assert.deepStrictEqual({ title: toolkit.title, total: toolkit.amount, ranking: toolkit.ranking }, {
			title: 'Tools of the trade',
			total: 1,
			ranking: undefined,
		});
	});
});
