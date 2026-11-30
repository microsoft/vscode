/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { toWorkspaceFolder, WorkbenchMode, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { Workspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { TestContextService } from '../../../../test/common/workbenchTestServices.js';
import { IAgentsModeService } from '../../../agentsMode/common/agentsMode.js';
import { McpWorkspaceInstallTargetService } from '../../common/mcpWorkspaceInstallTargetService.js';

suite('MCP workspace install targets', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	class TestWorkspaceContextService extends TestContextService {
		constructor(workspace: Workspace, private readonly mode: WorkbenchMode) {
			super(workspace);
		}
		override getWorkbenchState(): WorkbenchState {
			return WorkbenchState.WORKSPACE;
		}
		override getWorkbenchMode(): WorkbenchMode {
			return this.mode;
		}
	}

	test('in Agents mode, offers the workspace file only with two or more folders, as in a multi-root window', () => {
		const folders = [URI.file('/project'), URI.file('/tools')];
		const targetsIn = (mode: WorkbenchMode, folderCount: number) => {
			const workspace = new Workspace('id', folders.slice(0, folderCount).map(folder => toWorkspaceFolder(folder)), URI.file('/agent-sessions.code-workspace'));
			return new McpWorkspaceInstallTargetService(new TestWorkspaceContextService(workspace, mode), upcastPartial<IAgentsModeService>({ isActive: mode === WorkbenchMode.Agents })).getTargets()
				.map(target => target === ConfigurationTarget.WORKSPACE ? 'workspace file' : target.uri.path);
		};

		assert.deepStrictEqual({
			editor: targetsIn(WorkbenchMode.Editor, 1),
			agentsWithoutFolders: targetsIn(WorkbenchMode.Agents, 0),
			agentsWithFolder: targetsIn(WorkbenchMode.Agents, 1),
			agentsWithFolders: targetsIn(WorkbenchMode.Agents, 2),
		}, {
			editor: ['/project', 'workspace file'],
			agentsWithoutFolders: [],
			agentsWithFolder: ['/project'],
			agentsWithFolders: ['/project', '/tools', 'workspace file'],
		});
	});
});
