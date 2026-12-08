/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { toWorkspaceFolder, Workspace as BaseWorkspace } from '../../../../../platform/workspace/common/workspace.js';
import { TestContextService } from '../../../../test/common/workbenchTestServices.js';
import { McpWorkspaceInstallTargetService } from '../../common/mcpWorkspaceInstallTargetService.js';

suite('MCP workspace install targets', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('offers the workspace file of a workspace, but not of a temporary one, such as the one an editor window in Agents mode shows several folders in', () => {
		const folders = [URI.file('/project'), URI.file('/tools')].map(folder => toWorkspaceFolder(folder));
		const targetsIn = (transient: boolean) => new McpWorkspaceInstallTargetService(new TestContextService(new BaseWorkspace('id', folders, transient, URI.file('/my.code-workspace'), () => false)))
			.getTargets()
			.map(target => target === ConfigurationTarget.WORKSPACE ? 'workspace file' : target.uri.path);

		assert.deepStrictEqual({ workspace: targetsIn(false), transient: targetsIn(true) }, {
			workspace: ['/project', '/tools', 'workspace file'],
			transient: ['/project', '/tools'],
		});
	});
});
