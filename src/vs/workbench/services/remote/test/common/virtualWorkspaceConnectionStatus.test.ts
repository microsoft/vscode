/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { VirtualWorkspaceConnectionStatusService } from '../../common/virtualWorkspaceConnectionStatus.js';

suite('VirtualWorkspaceConnectionStatusService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('notifies only when the status of an authority changes and ignores authority casing', () => {
		const service = store.add(new VirtualWorkspaceConnectionStatusService());
		const changes: string[] = [];
		store.add(service.onDidChangeStatus(({ scheme, authority }) => {
			const status = service.getStatus(scheme, authority);
			changes.push(`${scheme}://${authority} ${status ? `${status.state}${status.readOnly ? ' readOnly' : ''}` : 'none'}`);
		}));

		service.setStatus('remote', 'Host', { state: 'connecting' });
		service.setStatus('remote', 'host', { state: 'connecting' });
		service.setStatus('remote', 'host', { state: 'connected' });
		service.setStatus('remote', 'host', { state: 'connected', readOnly: false });
		service.setStatus('remote', 'HOST', { state: 'connected', readOnly: true });
		service.setStatus('other', 'host', { state: 'disconnected' });
		service.setStatus('remote', 'host', undefined);
		service.setStatus('remote', 'host', undefined);

		assert.deepStrictEqual({ changes, other: service.getStatus('other', 'HOST') }, {
			changes: [
				'remote://Host connecting',
				'remote://host connected',
				'remote://HOST connected readOnly',
				'other://host disconnected',
				'remote://host none',
			],
			other: { state: 'disconnected' },
		});
	});
});
