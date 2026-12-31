/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { renderIllustration } from '../../../browser/levelUp/levelUpIllustration.js';
import { getLevelUpTopics } from '../../../common/levelUp/levelUpTopics.js';

suite('Level Up illustrations', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('allow only their own styles and script, and are labeled', () => {
		const html = renderIllustration({ width: 456, height: 274, markup: '<svg></svg>', css: '.shape { opacity: 0; }' }, 'Agents "at work" <now>');
		const nonce = /'nonce-([^']+)'/.exec(html)?.[1];

		assert.deepStrictEqual({
			contentSecurityPolicy: /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1],
			styles: [...html.matchAll(/<style([^>]*)>/g)].map(match => match[1]),
			scripts: [...html.matchAll(/<script([^>]*)>/g)].map(match => match[1]),
			label: /role="img" aria-label="([^"]*)"/.exec(html)?.[1],
		}, {
			contentSecurityPolicy: `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';`,
			styles: [` nonce="${nonce}"`, ` nonce="${nonce}"`],
			scripts: [` nonce="${nonce}"`],
			label: 'Agents &quot;at work&quot; &lt;now&gt;',
		});
	});

	test('use theme colors only', () => {
		const problems: string[] = [];
		for (const topic of getLevelUpTopics()) {
			const { markup, css } = topic.illustration();
			if (/#[0-9a-f]{3,8}\b|rgba?\(/i.test(markup + css)) {
				problems.push(`${topic.id}: color that is not a theme color`);
			}
			if (/undefined|NaN/.test(markup + css)) {
				problems.push(`${topic.id}: invalid markup`);
			}
		}

		assert.deepStrictEqual(problems, []);
	});
});
