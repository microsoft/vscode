/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { readModelGateways } from '../../common/modelGateway.js';

suite('Model gateways', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const azureDatabricks = '2ff814a6-3304-4ab8-85cb-cd0e6f879c1d';

	function acceptsEntraScope(scope: string): boolean {
		try {
			readModelGateways([{
				name: 'Gateway',
				baseUrl: 'https://example.com/v1',
				wireApi: 'responses',
				authentication: { providerId: 'microsoft', tenantId: '11111111-1111-1111-1111-111111111111', clientId: '22222222-2222-2222-2222-222222222222', scopes: [scope] },
				models: [{ id: 'model' }],
			}]);
			return true;
		} catch {
			return false;
		}
	}

	test('accepts Entra scopes for an identifier URI or a resource application ID', () => {
		const scopes = [
			`${azureDatabricks}/user_impersonation`,
			`${azureDatabricks.toUpperCase()}/user_impersonation`,
			`${azureDatabricks}/.default`,
			`api://${azureDatabricks}/access_as_user`,
			'https://example.com/scope',
		];
		assert.deepStrictEqual(scopes.filter(scope => !acceptsEntraScope(scope)), []);
	});

	test('rejects other Entra scopes', () => {
		const scopes = [
			azureDatabricks,
			`${azureDatabricks}/a/b`,
			'not-a-guid/user_impersonation',
			`${azureDatabricks}/`,
			`${azureDatabricks}/bad scope`,
			'http://example.com/scope',
			'https://localhost/scope',
		];
		assert.deepStrictEqual(scopes.filter(acceptsEntraScope), []);
	});
});
