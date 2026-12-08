/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { agentHostConnectionKinds } from '../../../../../../platform/agentHost/test/common/testAgentHostResourceUriMappers.js';
import { toClientUri, toHostUriString } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostSessionFolders.js';

suite('agentHostSessionFolders URI boundary', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const api = URI.file('/work/api');

	for (const kind of agentHostConnectionKinds) {
		test(`maps a client URI to the host's URI string and back, once each way (${kind.name})`, () => {
			const host = toHostUriString(kind.toClient(api), uri => kind.resourceUris.toAgentHost(uri));
			assert.deepStrictEqual({
				host,
				client: toClientUri(host, uri => kind.resourceUris.fromAgentHost(uri)).toString(),
			}, { host: api.toString(), client: kind.toClient(api).toString() });
		});
	}

	test('leaves a URI as it is without a mapper', () => {
		assert.deepStrictEqual([toHostUriString(api, undefined), toClientUri(api.toString(), undefined).toString()], [api.toString(), api.toString()]);
	});
});
