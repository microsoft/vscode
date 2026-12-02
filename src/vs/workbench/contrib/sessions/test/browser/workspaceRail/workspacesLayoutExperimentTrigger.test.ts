/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { SessionWorkspacesLayoutExperimentTrigger } from '../../../browser/workspaceRail/workspacesLayoutExperimentTrigger.js';
import { SESSIONS_WORKSPACES_ENABLED_SETTING, SESSIONS_WORKSPACES_LAYOUT_SETTING, SessionWorkspacesLayout } from '../../../common/sessionConfig.js';

suite('SessionWorkspacesLayoutExperimentTrigger', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('reports the trigger in a window that offers workspaces, in either layout, and not while workspaces are off', () => {
		const run = (workspacesEnabled: boolean, layout: SessionWorkspacesLayout) => {
			const telemetryService = new TestExperimentTriggerTelemetryService();
			store.add(new SessionWorkspacesLayoutExperimentTrigger(
				new TestConfigurationService({ [SESSIONS_WORKSPACES_ENABLED_SETTING]: workspacesEnabled, [SESSIONS_WORKSPACES_LAYOUT_SETTING]: layout }),
				upcastPartial<IProductService>({ quality: 'insider' }),
				telemetryService,
			));
			return telemetryService.triggers;
		};
		const triggered = [`config.${SESSIONS_WORKSPACES_LAYOUT_SETTING}`];

		assert.deepStrictEqual({
			sections: run(true, SessionWorkspacesLayout.Sections),
			rail: run(true, SessionWorkspacesLayout.Rail),
			workspacesOff: run(false, SessionWorkspacesLayout.Rail),
		}, {
			sections: triggered,
			rail: triggered,
			workspacesOff: [],
		});
	});
});
