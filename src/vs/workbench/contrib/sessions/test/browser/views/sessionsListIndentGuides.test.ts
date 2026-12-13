/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../../base/browser/dom.js';
import { RenderIndentGuides } from '../../../../../../base/browser/ui/tree/abstractTree.js';
import { ObjectTree } from '../../../../../../base/browser/ui/tree/objectTree.js';
import { ITreeRenderer } from '../../../../../../base/browser/ui/tree/tree.js';
import { timeout } from '../../../../../../base/common/async.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ColorScheme } from '../../../../../../platform/theme/common/theme.js';
import { TestColorTheme } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { defaultListStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import { ISessionGroupAppearance, ISessionGroupsService } from '../../../browser/sessionGroupsService.js';
import { ISessionGroupItem, ISessionSection, SessionListItem } from '../../../browser/views/sessionsListCommon.js';
import { getSessionListHeaderGuideColor } from '../../../browser/views/sessionsListHelpers.js';
import { SessionRowIndent, SessionsListIndentGuides } from '../../../browser/views/sessionsListIndentGuides.js';
import { ISession } from '../../../../../services/sessions/common/session.js';
import '../../../browser/media/sessionsList.css';

suite('Sessions list indent guide colors', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const appearances = new Map<string, ISessionGroupAppearance>();
	const groupsService = upcastPartial<ISessionGroupsService>({
		getSectionAppearance: id => appearances.get(id),
	});
	const darkTheme = new TestColorTheme({
		'editor.background': '#181818',
		'sideBar.background': '#181818',
		'quickInput.background': '#181818',
		'input.background': '#181818',
	});

	setup(() => appearances.clear());

	function section(id: string, color?: string): ISessionSection {
		return {
			id, label: id, sessions: [],
			workspace: color === undefined ? undefined : { uri: URI.file('/workspace.code-workspace'), known: true, color },
		};
	}

	function group(color?: string): ISessionGroupItem {
		return {
			group: { id: 'group', name: 'Group', createdAt: 0, color },
			depth: 0, sessions: [], subtreeSessions: [], isEmpty: false, editing: false,
		};
	}

	test('uses the header owner and preserves defaults and comparison exclusions', () => {
		appearances.set('workspace:known', { color: 'terminal.ansiRed' });
		appearances.set('workspace:folder', { color: 'terminal.ansiCyan' });
		appearances.set('environment:local', { color: 'terminal.ansiGreen' });
		appearances.set('repository:owner/repo', { color: 'terminal.ansiYellow' });
		appearances.set('recent', { color: 'terminal.ansiRed' });
		const comparison: ISessionGroupItem = {
			...group('terminal.ansiMagenta'),
			comparison: { id: 'comparison', title: 'Compare', launching: false, summary: () => '', configuration: '' },
		};
		const items: SessionListItem[] = [
			section('workspace:known', 'terminal.ansiBlue'),
			{ ...section('workspace:known'), workspace: { uri: URI.file('/workspace.code-workspace'), known: true } },
			section('workspace:folder'),
			section('environment:local'),
			section('repository:owner/repo'),
			group('terminal.ansiMagenta'),
			group(),
			comparison,
			section('recent'),
			section('environment:uncolored'),
			{ placeholder: true, sectionId: 'environment:local', label: 'Empty' },
		];
		assert.deepStrictEqual(items.map(item => getSessionListHeaderGuideColor(item, groupsService, darkTheme)), [
			'var(--vscode-terminal-ansiBlue)', undefined, 'var(--vscode-terminal-ansiCyan)',
			'var(--vscode-terminal-ansiGreen)', undefined,
			'var(--vscode-terminal-ansiMagenta)', undefined, undefined, undefined, undefined, undefined,
		]);
	});

	test('keeps custom-color contrast and high-contrast theme fallback for every header owner', () => {
		const results = [];
		for (const type of [ColorScheme.DARK, ColorScheme.LIGHT, ColorScheme.HIGH_CONTRAST_DARK, ColorScheme.HIGH_CONTRAST_LIGHT]) {
			const background = type === ColorScheme.LIGHT || type === ColorScheme.HIGH_CONTRAST_LIGHT ? '#ffffff' : '#181818';
			const theme = new TestColorTheme({
				'editor.background': background, 'sideBar.background': background,
				'quickInput.background': background, 'input.background': background,
			}, type);
			for (const color of ['#808080', background, 'terminal.ansiBlue']) {
				appearances.set('environment:local', { color });
				results.push([section('workspace:known', color), section('environment:local'), group(color)]
					.map(item => getSessionListHeaderGuideColor(item, groupsService, theme)));
			}
		}
		const preset = Array(3).fill('var(--vscode-terminal-ansiBlue)');
		const custom = Array(3).fill('#808080');
		const fallback = Array(3).fill(undefined);
		assert.deepStrictEqual(results, [
			custom, fallback, preset, custom, fallback, preset,
			fallback, fallback, preset, fallback, fallback, preset,
		]);
	});

	test('keeps guide color and activation with workspace owners at flattened presentation depths', async () => {
		const workspaces = section('workspaces');
		const first = section('workspace:first', 'terminal.ansiBlue');
		const second = section('workspace:second', 'terminal.ansiGreen');
		const firstSession = upcastPartial<ISession>({ sessionId: 'first' });
		const secondSession = upcastPartial<ISession>({ sessionId: 'second' });
		const container = dom.append(document.body, dom.$('.sessions-list-control.indent-items'));
		store.add(toDisposable(() => container.remove()));
		container.style.setProperty('--vscode-spacing-size160', '16px');
		container.style.setProperty('--vscode-spacing-size20', '2px');
		container.style.setProperty('--vscode-terminal-ansiBlue', '#0000ff');
		container.style.setProperty('--vscode-terminal-ansiGreen', '#00ff00');
		// Separate Groups and Workspaces keeps the workspace headers at presentation depth 0, below a tree-only parent.
		const guides = new SessionsListIndentGuides<SessionListItem>(
			item => ({ depth: 0, indent: item === firstSession || item === secondSession ? SessionRowIndent.Item : SessionRowIndent.Header }),
			() => tree,
			item => getSessionListHeaderGuideColor(item, groupsService, darkTheme),
		);
		const renderer: ITreeRenderer<SessionListItem, void, HTMLElement> = {
			templateId: 'row',
			renderTemplate: container => container,
			renderElement: (node, _index, contents) => { contents.textContent = node.element === firstSession ? 'First session' : 'Header'; },
			disposeTemplate: () => { },
		};
		const tree: ObjectTree<SessionListItem> = store.add(new ObjectTree('flattened guide colors', container, {
			getHeight: () => 24, getTemplateId: () => 'row',
		}, [guides.wrapRenderer(renderer)], { renderIndentGuides: RenderIndentGuides.Always, indent: 16 }));
		tree.style({ ...defaultListStyles, treeInactiveIndentGuidesStroke: '#888888', treeIndentGuidesStroke: '#aaaaaa' });
		tree.layout(200, 300);
		tree.setChildren(null, [{
			element: workspaces, children: [
				{ element: first, children: [{ element: firstSession }] },
				{ element: second, children: [{ element: secondSession }] },
			]
		}]);
		const readPaint = () => {
			guides.refresh();
			return [firstSession, secondSession].map(session => {
				const row = Array.from(container.querySelectorAll<HTMLElement>('.monaco-list-row')).find(row => guides.getElement(row) === session)!;
				const indent = row.querySelector<HTMLElement>('.monaco-tl-indent')!.getBoundingClientRect();
				return Array.from(row.querySelectorAll<HTMLElement>('.indent-guide'))
					.filter(guide => guide.getBoundingClientRect().width > 0 && guide.getBoundingClientRect().left < indent.right)
					.map(guide => dom.getWindow(guide).getComputedStyle(guide).borderColor);
			});
		};
		const results = [];
		for (const setActive of [(item: SessionListItem) => tree.setFocus([item]), (item: SessionListItem) => tree.setSelection([item])]) {
			tree.setFocus([]);
			tree.setSelection([]);
			for (const item of [workspaces, first, second, firstSession]) {
				setActive(item);
				await timeout(0);
				results.push(readPaint());
			}
		}
		tree.updateOptions({ renderIndentGuides: RenderIndentGuides.None });
		tree.updateOptions({ renderIndentGuides: RenderIndentGuides.Always });
		const recreated = readPaint();
		const expected = [
			[['rgb(136, 136, 136)'], ['rgb(136, 136, 136)']],
			[['rgb(0, 0, 255)'], ['rgb(136, 136, 136)']],
			[['rgb(136, 136, 136)'], ['rgb(0, 255, 0)']],
			[['rgb(0, 0, 255)'], ['rgb(136, 136, 136)']],
		];
		assert.deepStrictEqual({ results, recreated }, { results: [...expected, ...expected], recreated: expected[3] });
	});

	test('refreshes mixed ancestors and tints only active header guides, not nested session guides', async () => {
		const outer = group('terminal.ansiMagenta');
		const workspace = section('workspace:known', 'terminal.ansiBlue');
		const environment = section('environment:local');
		const child = upcastPartial<ISession>({ sessionId: 'child' });
		const chat: SessionListItem = { placeholder: true, sectionId: environment.id, label: 'Nested chat' };
		appearances.set(environment.id, { color: 'terminal.ansiGreen' });
		const depths = new Map<SessionListItem, number>([[outer, 0], [workspace, 1], [environment, 2], [child, 3], [chat, 4]]);
		const container = dom.append(document.body, dom.$('.sessions-list-control'));
		store.add(toDisposable(() => container.remove()));
		container.style.setProperty('--vscode-terminal-ansiMagenta', '#ff00ff');
		container.style.setProperty('--vscode-terminal-ansiBlue', '#0000ff');
		container.style.setProperty('--vscode-terminal-ansiGreen', '#00ff00');
		const guides = new SessionsListIndentGuides<SessionListItem>(
			item => ({ depth: depths.get(item)!, indent: SessionRowIndent.Header }),
			() => tree,
			item => getSessionListHeaderGuideColor(item, groupsService, darkTheme),
		);
		const renderer: ITreeRenderer<SessionListItem, void, HTMLElement> = {
			templateId: 'row',
			renderTemplate: container => container,
			renderElement: (node, _index, contents) => { contents.textContent = node.element === child ? 'Child' : 'Header'; },
			disposeTemplate: () => { },
		};
		const tree: ObjectTree<SessionListItem> = store.add(new ObjectTree('guide colors', container, {
			getHeight: () => 24, getTemplateId: () => 'row',
		}, [guides.wrapRenderer(renderer)], { renderIndentGuides: RenderIndentGuides.Always, indent: 16 }));
		tree.style({ ...defaultListStyles, treeInactiveIndentGuidesStroke: '#888888', treeIndentGuidesStroke: '#aaaaaa' });
		tree.layout(200, 300);
		tree.setChildren(null, [{ element: outer, children: [{ element: workspace, children: [{ element: environment, children: [{ element: child, children: [{ element: chat }] }] }] }] }]);
		const readPaint = () => {
			guides.refresh();
			const row = Array.from(container.querySelectorAll<HTMLElement>('.monaco-list-row')).find(row => guides.getElement(row) === chat)!;
			return Array.from(row.querySelectorAll<HTMLElement>('.indent-guide')).map(guide => dom.getWindow(guide).getComputedStyle(guide).borderColor);
		};
		const inactivePaint = readPaint();
		tree.setSelection([environment]);
		await timeout(0);
		const sectionPaint = readPaint();
		tree.setSelection([child]);
		await timeout(0);
		const nestedSessionPaint = readPaint();
		tree.setSelection([workspace]);
		await timeout(0);
		const workspacePaint = readPaint();
		tree.setSelection([outer]);
		await timeout(0);
		const groupPaint = readPaint();
		assert.deepStrictEqual({ inactivePaint, sectionPaint, nestedSessionPaint, workspacePaint, groupPaint }, {
			inactivePaint: ['rgb(136, 136, 136)', 'rgb(136, 136, 136)', 'rgb(136, 136, 136)', 'rgb(136, 136, 136)'],
			sectionPaint: ['rgb(136, 136, 136)', 'rgb(136, 136, 136)', 'rgb(0, 255, 0)', 'rgb(136, 136, 136)'],
			nestedSessionPaint: ['rgb(136, 136, 136)', 'rgb(136, 136, 136)', 'rgb(136, 136, 136)', 'rgb(170, 170, 170)'],
			workspacePaint: ['rgb(136, 136, 136)', 'rgb(0, 0, 255)', 'rgb(136, 136, 136)', 'rgb(136, 136, 136)'],
			groupPaint: ['rgb(255, 0, 255)', 'rgb(136, 136, 136)', 'rgb(136, 136, 136)', 'rgb(136, 136, 136)'],
		});
		const readColors = () => {
			guides.refresh();
			const row = Array.from(container.querySelectorAll<HTMLElement>('.monaco-list-row')).find(row => guides.getElement(row) === child)!;
			return Array.from(row.querySelectorAll<HTMLElement>('.indent-guide')).map(guide => ({
				colored: guide.classList.contains('session-indent-guide-colored'),
				color: guide.style.getPropertyValue('--session-indent-guide-color'),
			}));
		};
		const initial = readColors();
		appearances.set(environment.id, { color: 'terminal.ansiCyan' });
		const changed = readColors();
		appearances.delete(environment.id);
		const reset = readColors();
		appearances.set(environment.id, { color: '#181818' });
		const unreadable = readColors();
		assert.deepStrictEqual({ initial, changed, reset, unreadable }, {
			initial: [
				{ colored: true, color: 'var(--vscode-terminal-ansiMagenta)' },
				{ colored: true, color: 'var(--vscode-terminal-ansiBlue)' },
				{ colored: true, color: 'var(--vscode-terminal-ansiGreen)' },
			],
			changed: [
				{ colored: true, color: 'var(--vscode-terminal-ansiMagenta)' },
				{ colored: true, color: 'var(--vscode-terminal-ansiBlue)' },
				{ colored: true, color: 'var(--vscode-terminal-ansiCyan)' },
			],
			reset: [
				{ colored: true, color: 'var(--vscode-terminal-ansiMagenta)' },
				{ colored: true, color: 'var(--vscode-terminal-ansiBlue)' },
				{ colored: false, color: '' },
			],
			unreadable: [
				{ colored: true, color: 'var(--vscode-terminal-ansiMagenta)' },
				{ colored: true, color: 'var(--vscode-terminal-ansiBlue)' },
				{ colored: false, color: '' },
			],
		});
	});
});
