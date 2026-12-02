/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { supportsAgentsMode } from '../../common/agentsModeEnablement.js';

suite('Agents mode enablement', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('is only supported in local editor windows with a backup path, whatever the Agents mode setting', () => {
		const local = { remoteAuthority: undefined, isExtensionDevelopment: false, isSessionsWindow: false };

		assert.deepStrictEqual({
			local: supportsAgentsMode(local, true),
			noBackup: supportsAgentsMode(local, false),
			remote: supportsAgentsMode({ ...local, remoteAuthority: 'ssh-remote+host' }, true),
			extensionDevelopment: supportsAgentsMode({ ...local, isExtensionDevelopment: true }, true),
			agentsWindow: supportsAgentsMode({ ...local, isSessionsWindow: true }, true),
		}, { local: true, noBackup: false, remote: false, extensionDevelopment: false, agentsWindow: false });
	});
});
