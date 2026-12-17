/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { toTelemetryToolId } from '../../node/agentHostToolTelemetryId.js';
import { CopilotExtensionsReloadToolName, createCopilotExtensionTools } from '../../node/copilot/copilotExtensionTools.js';
import { CheckModelRouterToolName, createCopilotModelRouterTools, type IModelRouterToolHost } from '../../node/copilot/copilotModelRouterTools.js';

suite('Agent Host tool telemetry IDs', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reports host-created Copilot tools that the runtime treats as telemetry safe by name', () => {
		const tools = [
			...createCopilotExtensionTools(true, async () => { }, new NullLogService()),
			...createCopilotModelRouterTools(true, {} as IModelRouterToolHost, new NullLogService()),
		];
		assert.deepStrictEqual(tools.map(tool => ({
			name: tool.name,
			safeForTelemetry: tool.metadata?.['github.com/copilot:safeForTelemetry'],
			reported: toTelemetryToolId(tool.name),
		})), [CopilotExtensionsReloadToolName, CheckModelRouterToolName].map(name => ({
			name,
			safeForTelemetry: { name: true, inputsNames: false },
			reported: name,
		})));
	});
});
