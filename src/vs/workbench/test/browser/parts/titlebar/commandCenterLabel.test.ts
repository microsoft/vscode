/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IResolvedFolderLocation } from '../../../../../platform/workspace/common/folderLocations.js';
import { CommandCenterLabel } from '../../../../browser/parts/titlebar/commandCenterLabel.js';

suite('CommandCenterLabel', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const hoverDelegate = {} as IHoverDelegate;

	function createLocation(description?: string, icon = Codicon.gitBranch): IResolvedFolderLocation {
		return { uri: URI.file('/work/repo.worktrees/feature'), label: 'feature', description, icon, providerId: 'test', builtIn: true };
	}

	function createLabel(hovers: string[] = [], tooltip?: () => string | undefined, hoverContents?: Map<HTMLElement, () => string | HTMLElement | undefined>) {
		const element = document.createElement('div');
		const hoverService = new class extends mock<IHoverService>() {
			override setupManagedHover(_delegate: IHoverDelegate, target: HTMLElement, content: string | HTMLElement | (() => string | HTMLElement | undefined)) {
				hovers.push(String(content));
				hoverContents?.set(target, typeof content === 'function' ? content : () => content);
				return toDisposable(() => hovers.push('disposed')) as ReturnType<IHoverService['setupManagedHover']>;
			}
		}();
		return { element, label: disposables.add(new CommandCenterLabel(element, hoverDelegate, tooltip, hoverService)) };
	}

	test('renders the name, then the location icon and label, read once and described by the hover with the description', () => {
		const hovers: string[] = [];
		const { element, label } = createLabel(hovers);

		label.update('repo', createLocation('feature-branch'));
		const withDescription = {
			hasLocation: element.classList.contains('has-folder-location'),
			aria: element.getAttribute('aria-label'),
			text: element.textContent,
			nameHasIcon: !!element.querySelector('.folder-location-name .codicon'),
			groupIcon: !!element.querySelector('.folder-location-group > .folder-location-icon.codicon-git-branch'),
		};
		label.update('repo', createLocation());
		label.dispose();

		assert.deepStrictEqual([withDescription, element.getAttribute('aria-label'), hovers], [
			{ hasLocation: true, aria: 'repo, Folder Location, feature', text: 'repo·feature', nameHasIcon: false, groupIcon: true },
			'repo, Folder Location, feature',
			[`feature (alternate location of 'repo')\nfeature-branch`, 'disposed', `feature (alternate location of 'repo')`, 'disposed'],
		]);
	});

	test('renders the location own icon', () => {
		const { element, label } = createLabel();
		label.update('repo', { ...createLocation(), icon: Codicon.worktree });

		assert.deepStrictEqual([...element.querySelectorAll('.codicon')].map(icon => icon.classList.contains('codicon-worktree')), [true]);
	});

	test('resets to plain text at the primary location', () => {
		const { element, label } = createLabel();
		label.update('repo', createLocation('feature-branch'));

		label.update('repo', undefined);

		assert.deepStrictEqual({
			hasLocation: element.classList.contains('has-folder-location'),
			aria: element.getAttribute('aria-label'),
			html: element.innerHTML,
		}, { hasLocation: false, aria: null, html: 'repo' });
	});

	test('renders a session workspace title as the Agents window does, read as it and with hovers for truncated names', () => {
		const hovers: string[] = [];
		const { element, label } = createLabel(hovers);
		const render = () => ({
			aria: element.getAttribute('aria-label'),
			parts: [...element.querySelectorAll('[class^="agent-sessions-titlebar-"]:not([class$="-group"])')].map(part => `${part.className}${part.textContent ? ` ${part.textContent}` : ''}${part.ariaHidden ? ' (hidden)' : ''}`),
		});

		label.update('isolate-the-workspace', createLocation(), { label: 'agent-host-protocol', icon: Codicon.repo, branch: 'agents/isolate-the-workspace' });
		const withBranch = render();
		label.update('vscode', undefined, { label: 'vscode', icon: Codicon.folderCompact, branch: undefined });
		const withoutBranch = render();
		label.update('repo', undefined);
		label.dispose();

		assert.deepStrictEqual({ withBranch, withoutBranch, reset: element.innerHTML, hovers: hovers.length }, {
			withBranch: {
				aria: 'agent-host-protocol, branch agents/isolate-the-workspace',
				parts: [
					'agent-sessions-titlebar-workspace-icon codicon codicon-repo (hidden)',
					'agent-sessions-titlebar-workspace agent-host-protocol',
					'agent-sessions-titlebar-separator · (hidden)',
					'agent-sessions-titlebar-branch-icon codicon codicon-git-branch-compact (hidden)',
					'agent-sessions-titlebar-branch agents/isolate-the-workspace',
				],
			},
			withoutBranch: {
				aria: 'vscode',
				parts: ['agent-sessions-titlebar-workspace-icon codicon codicon-folder-compact (hidden)', 'agent-sessions-titlebar-workspace vscode'],
			},
			reset: 'repo',
			hovers: 6,
		});
	});

	test('a session workspace title keeps the command center hover over names that fit, and shows truncated names in full', () => {
		const hoverContents = new Map<HTMLElement, () => string | HTMLElement | undefined>();
		const { element, label } = createLabel([], () => 'Open Quick Access (⌘P)', hoverContents);
		mainWindow.document.body.appendChild(element);
		disposables.add(toDisposable(() => element.remove()));

		label.update('repo', undefined, { label: 'agent-host-protocol', icon: Codicon.repo, branch: 'agents/a-really-long-branch-name-that-will-not-fit' });
		const name = element.querySelector<HTMLElement>('.agent-sessions-titlebar-workspace')!;
		const branch = element.querySelector<HTMLElement>('.agent-sessions-titlebar-branch')!;
		branch.style.cssText = 'width: 40px; overflow: hidden; white-space: nowrap;';

		assert.deepStrictEqual([hoverContents.get(name)?.(), hoverContents.get(branch)?.()], ['Open Quick Access (⌘P)', 'agents/a-really-long-branch-name-that-will-not-fit']);
	});

	test('renders the workspace icon color and clears it when the workspace changes', () => {
		const { element, label } = createLabel();
		label.update('Personal', undefined, { label: 'Personal (Workspace)', icon: Codicon.beaker, color: 'var(--vscode-terminal-ansiBlue)', branch: undefined });
		const initial = element.querySelector<HTMLElement>('.codicon-beaker')?.style.color;
		label.update('Other', undefined, { label: 'Other (Workspace)', icon: Codicon.folder, branch: undefined });

		assert.deepStrictEqual({
			initial,
			color: element.querySelector<HTMLElement>('.codicon-folder')?.style.color,
			aria: element.getAttribute('aria-label'),
			hidden: element.querySelector('.codicon-folder')?.getAttribute('aria-hidden'),
		}, { initial: 'var(--vscode-terminal-ansiBlue)', color: '', aria: 'Other (Workspace)', hidden: 'true' });
	});
});

