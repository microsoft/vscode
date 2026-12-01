/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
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

	function createLabel(hovers: string[] = []) {
		const element = document.createElement('div');
		const hoverService = new class extends mock<IHoverService>() {
			override setupManagedHover(_delegate: IHoverDelegate, _element: HTMLElement, content: string | HTMLElement | (() => string | HTMLElement)) {
				hovers.push(String(content));
				return toDisposable(() => hovers.push('disposed')) as ReturnType<IHoverService['setupManagedHover']>;
			}
		}();
		return { element, label: disposables.add(new CommandCenterLabel(element, hoverDelegate, hoverService)) };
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

	test('in an empty window in Agents mode, renders the Agents window icon first, read and described by its hover as the empty window', () => {
		const hovers: string[] = [];
		const { element, label } = createLabel(hovers);
		const render = () => ({
			aria: element.getAttribute('aria-label'),
			text: element.textContent,
			icons: [...element.children].filter(child => child.classList.contains('agents-window-icon')).map(icon => ({ first: icon === element.firstElementChild, hidden: icon.ariaHidden, codicon: icon.classList.contains('codicon-agent'), logo: icon.classList.contains('agents-window-logo') })),
		});

		label.update('repo', undefined, Codicon.agent);
		const codicon = render();
		label.update('repo', undefined, 'logo');
		const logo = render();
		label.update('repo', createLocation(), 'logo');
		const withLocation = render();
		label.update('repo', undefined);
		const reset = { aria: element.getAttribute('aria-label'), html: element.innerHTML, hasIcon: element.classList.contains('has-agents-window-icon') };

		assert.deepStrictEqual({ codicon, logo, withLocation, reset, hovers }, {
			codicon: { aria: 'Empty Window, repo', text: 'repo', icons: [{ first: true, hidden: 'true', codicon: true, logo: false }] },
			logo: { aria: 'Empty Window, repo', text: 'repo', icons: [{ first: true, hidden: 'true', codicon: false, logo: true }] },
			withLocation: { aria: 'Empty Window, repo, Folder Location, feature', text: 'repo·feature', icons: [{ first: true, hidden: 'true', codicon: false, logo: true }] },
			reset: { aria: null, html: 'repo', hasIcon: false },
			hovers: ['Empty Window, repo', 'disposed', 'Empty Window, repo', 'disposed', 'Empty Window, repo', `feature (alternate location of 'repo')`, 'disposed', 'disposed'],
		});
	});
});
