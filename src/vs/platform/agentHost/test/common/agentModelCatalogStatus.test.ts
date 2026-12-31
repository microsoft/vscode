/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { agentModelCatalogErrorKey, agentModelCatalogStatusKey, readAgentModelCatalogError, readAgentModelCatalogStatus } from '../../common/agentModelCatalogStatus.js';
import type { RootState } from '../../common/state/protocol/state.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';

suite('AgentModelCatalogStatus', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads only valid namespaced statuses', () => {
		const key = agentModelCatalogStatusKey('copilotcli');
		const read = (value: unknown) => readAgentModelCatalogStatus({
			agents: [],
			config: { schema: { type: 'object', properties: {} }, values: { [key]: value } },
		} satisfies RootState, 'copilotcli');

		assert.deepStrictEqual(
			['pending', 'ready', 'error', 'resolved', undefined].map(read),
			['pending', 'ready', 'error', undefined, undefined],
		);
	});

	test('reads a valid error only with an error status', () => {
		const error = { errorType: 'openSslUnavailable', message: 'Install OpenSSL 3.' };
		const read = (status: unknown, value: unknown) => readAgentModelCatalogError({
			agents: [],
			config: { schema: { type: 'object', properties: {} }, values: { [agentModelCatalogStatusKey('copilotcli')]: status, [agentModelCatalogErrorKey('copilotcli')]: value } },
		} satisfies RootState, 'copilotcli');

		assert.deepStrictEqual([
			read('error', { ...error, stack: 'not shown' }),
			read('ready', error),
			read('error', null),
			read('error', { errorType: 'openSslUnavailable', message: '' }),
			read('error', { message: 'Install OpenSSL 3.' }),
		], [error, undefined, undefined, undefined, undefined]);
	});
});
