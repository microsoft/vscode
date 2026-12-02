/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { AgentSandboxSettingId } from '../../../../../../platform/sandbox/common/settings.js';
import { readSandboxSetting } from '../../common/sandboxSettingsReader.js';

suite('sandboxSettingsReader', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the terminal still reads effective enablement and normalizes legacy booleans', () => {
		const key = AgentSandboxSettingId.AgentSandboxEnabled;
		assert.deepStrictEqual([undefined, true, false, 'on', 'off'].map(value =>
			readSandboxSetting(new TestConfigurationService({ [key]: value }), new NullLogService(), key)), [undefined, 'on', 'off', 'on', 'off']);
	});
});
