/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { isLinux } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { isSessionWorkspaceFileTrustRequired } from '../../common/sessionWorkspaces.js';

suite('sessionWorkspaces', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a workspace file the Agents window owns, or an untitled one, takes no trust of its own; any other saved one does, also on another scheme', () => {
		const userData = (path: string) => URI.from({ scheme: 'vscode-userdata', path });
		const environmentService = upcastPartial<IEnvironmentService>({ untitledWorkspacesHome: userData('/user/Workspaces') });
		const trustRequired = (uri: URI) => isSessionWorkspaceFileTrustRequired(uri, environmentService);

		assert.deepStrictEqual({
			owned: trustRequired(userData('/user/AgentsWorkspaces/1/Agents.code-workspace')),
			// Compared without case on any scheme but `file`
			ownedOtherCase: trustRequired(userData('/USER/agentsworkspaces/1/Agents.code-workspace')),
			// Only `<home>/<id>/<name>.code-workspace` is a file the Agents window wrote
			inHome: trustRequired(userData('/user/AgentsWorkspaces/Agents.code-workspace')),
			nested: trustRequired(userData('/user/AgentsWorkspaces/1/2/Agents.code-workspace')),
			untitled: trustRequired(userData('/user/Workspaces/1/workspace.json')),
			user: trustRequired(URI.file('/work/agents.code-workspace')),
			otherScheme: trustRequired(URI.file('/user/AgentsWorkspaces/1/Agents.code-workspace')),
		}, {
			owned: false,
			ownedOtherCase: false,
			inHome: true,
			nested: true,
			untitled: false,
			user: true,
			otherScheme: true,
		});
	});

	test('a workspace file the Agents window owns on the local disk is compared without case except on Linux', () => {
		const environmentService = upcastPartial<IEnvironmentService>({ untitledWorkspacesHome: URI.file('/user/Workspaces') });
		const trustRequired = (uri: URI) => isSessionWorkspaceFileTrustRequired(uri, environmentService);

		assert.deepStrictEqual({
			owned: trustRequired(URI.file('/user/AgentsWorkspaces/1/Agents.code-workspace')),
			ownedOtherCase: trustRequired(URI.file('/USER/agentsworkspaces/1/Agents.code-workspace')),
		}, {
			owned: false,
			ownedOtherCase: isLinux,
		});
	});
});
