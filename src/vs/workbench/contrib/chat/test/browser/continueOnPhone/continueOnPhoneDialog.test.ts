/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { MockKeybindingService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILayoutService } from '../../../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { ContinueOnPhoneDialog } from '../../../browser/continueOnPhone/continueOnPhoneDialog.js';

suite('ContinueOnPhoneDialog', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('opens the store links as written, keeping the encoded Google Play referrer', () => {
		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		disposables.add(toDisposable(() => container.remove()));
		const opened: (URI | string)[] = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ILayoutService, { activeContainer: container });
		instantiationService.stub(IKeybindingService, new MockKeybindingService());
		instantiationService.stub(IHostService, { onDidChangeFocus: Event.None, setWindowDimmed: async () => { } });
		instantiationService.stub(IOpenerService, {
			open: async (target: URI | string) => {
				opened.push(target);
				return true;
			}
		});
		disposables.add(instantiationService.createInstance(ContinueOnPhoneDialog, { url: URI.parse('https://github.com/copilot/tasks/1?source=vscode') }));

		for (const link of container.querySelectorAll<HTMLAnchorElement>('.continue-on-phone-hint a')) {
			link.click();
		}

		assert.deepStrictEqual(opened, [
			'https://apps.apple.com/app/apple-store/id1477376905?ct=vscode-continue-on-mobile&mt=8&pt=524675',
			'https://play.google.com/store/apps/details?id=com.github.android&referrer=utm_campaign%3Dvscode-continue-on-mobile%26utm_medium%3Ddesktop%26utm_source%3Dvscode',
		]);
	});
});
