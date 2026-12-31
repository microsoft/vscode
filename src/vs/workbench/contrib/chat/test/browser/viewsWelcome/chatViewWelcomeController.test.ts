/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { ChatViewWelcomePart } from '../../../browser/viewsWelcome/chatViewWelcomeController.js';

suite('ChatViewWelcomePart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('adds the rule for an image icon only once', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const content = { title: 'Title', message: 'Message', icon: URI.file('/icons/chat-session.svg') };
		store.add(instantiationService.createInstance(ChatViewWelcomePart, content, undefined));
		const { element } = store.add(instantiationService.createInstance(ChatViewWelcomePart, content, undefined));

		const iconId = [...element.querySelector('.custom-icon')!.classList].find(name => name.startsWith('chat-welcome-icon-'))!;
		const rules = [...mainWindow.document.styleSheets]
			.flatMap(sheet => [...sheet.cssRules])
			.filter(rule => rule.cssText.includes(iconId));
		assert.strictEqual(rules.length, 1);
	});
});
