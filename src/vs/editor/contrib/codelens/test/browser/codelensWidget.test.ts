/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../common/core/range.js';
import { Command } from '../../../../common/languages.js';
import { withTestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { CodeLensHelper, CodeLensWidget } from '../../browser/codelensWidget.js';

suite('CodeLensWidget', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	test('a completed click spanning a refresh runs the latest command', () => {
		withTestCodeEditor('text', {}, editor => {
			const added = sinon.spy(editor, 'addContentWidget');
			const range = new Range(1, 1, 1, 1);
			const helper = new CodeLensHelper();
			const zones = { addZone: () => 'lens', removeZone: () => { }, layoutZone: () => { } };
			const calls: Command[] = [];
			const widget = new CodeLensWidget([{ symbol: { range }, provider: { provideCodeLenses: () => undefined } }], editor, helper, zones, 20, () => { }, command => calls.push(command));
			try {
				const command = { id: 'test.openDialog', title: '$(info) Open Dialog', arguments: [1] };
				const other = { id: 'test.other', title: 'Other' };
				widget.updateCommands([{ range, command }, { range, command: other }]);
				const node = added.firstCall.args[0].getDomNode();
				const icon = node.querySelector<HTMLElement>('a .codicon')!;
				const otherLink = node.querySelectorAll('a')[1];
				icon.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

				const refreshed = { ...command, arguments: [2], tooltip: 'Updated tooltip' };
				widget.updateCommands([{ range, command: refreshed }, { range, command: { ...other, id: 'test.replacement' } }]);
				assert.strictEqual(node.querySelector('a .codicon'), icon, 'the pressed target must stay attached');
				assert.notStrictEqual(node.querySelectorAll('a')[1], otherLink, 'a different command must not inherit a press');
				icon.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
				assert.deepStrictEqual(calls, [], 'press and release without a click must not run a command');
				icon.click();
				assert.deepStrictEqual(calls, [refreshed]);
			} finally {
				widget.dispose(helper, zones);
			}
		});
	});
});
