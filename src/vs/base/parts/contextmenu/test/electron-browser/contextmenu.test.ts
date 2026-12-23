/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../common/event.js';
import { mock, upcastPartial } from '../../../../test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../test/common/utils.js';
import { IpcRenderer, IpcRendererEvent } from '../../../sandbox/electron-browser/electronTypes.js';
import { getContextMenuCloseChannel } from '../../common/contextmenu.js';
import { popup } from '../../electron-browser/contextmenu.js';

suite('Native context menu popup', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('closing an earlier popup does not consume the cancellation of a later popup', () => {
		const messages = store.add(new Emitter<{ channel: string; itemId?: number }>());
		const close: (() => void)[] = [];
		const ipc = new class extends mock<IpcRenderer>() {
			override once(channel: string, listener: (event: IpcRendererEvent, ...args: unknown[]) => void) {
				const message = Event.once(Event.filter(messages.event, e => e.channel === channel));
				store.add(message(e => listener(upcastPartial<IpcRendererEvent>({}), e.itemId)));
				return this;
			}

			override send(_channel: string, id: number, _items: unknown, onClickChannel: string) {
				close.push(() => {
					messages.fire({ channel: onClickChannel, itemId: -1 });
					messages.fire({ channel: getContextMenuCloseChannel(id) });
				});
			}
		}();
		const hidden: string[] = [];
		popup([{ label: 'First' }], undefined, () => hidden.push('first'), ipc);
		popup([{ label: 'Second' }], undefined, () => hidden.push('second'), ipc);

		close[0]();
		const afterFirst = [...hidden];
		close[1]();
		assert.deepStrictEqual({ afterFirst, hidden, listening: messages.hasListeners() }, {
			afterFirst: ['first'], hidden: ['first', 'second'], listening: false
		});
	});
});
