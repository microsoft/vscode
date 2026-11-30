/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IUserDataProfile, IUserDataProfilesService, toUserDataProfile } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { IAnyWorkspaceIdentifier, IWorkspaceContextService, Workspace } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchEnvironmentService } from '../../../environment/common/environmentService.js';
import { IExtensionService } from '../../../extensions/common/extensions.js';
import { UserDataProfileManagementService } from '../../browser/userDataProfileManagement.js';
import { IUserDataProfileService } from '../../common/userDataProfile.js';
import { IAgentsModeService } from '../../../agentsMode/common/agentsMode.js';

suite('UserDataProfileManagementService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const agentsWorkspaceFile = URI.file('/user/agent-sessions.code-workspace');
	const projectWorkspaceFile = URI.file('/user/project.code-workspace');

	async function switchProfile(agentsModeActive: boolean, otherProfileWorkspaces?: URI[]): Promise<{ associated: IAnyWorkspaceIdentifier[]; current: string }> {
		const instantiationService = disposables.add(new TestInstantiationService());
		const defaultProfile = toUserDataProfile('default', 'Default', URI.file('/profiles/default'), URI.file('/cache'));
		const otherProfile: IUserDataProfile = { ...toUserDataProfile('other', 'Other', URI.file('/profiles/other'), URI.file('/cache')), workspaces: otherProfileWorkspaces };
		const associated: IAnyWorkspaceIdentifier[] = [];
		let current: IUserDataProfile = defaultProfile;

		instantiationService.stub(IUserDataProfilesService, {
			profiles: [defaultProfile, otherProfile],
			onDidChangeProfiles: Event.None,
			setProfileForWorkspace: async (workspace: IAnyWorkspaceIdentifier) => { associated.push(workspace); },
		});
		instantiationService.stub(IUserDataProfileService, {
			get currentProfile() { return current; },
			onDidChangeCurrentProfile: Event.None,
			updateCurrentProfile: async (profile: IUserDataProfile) => { current = profile; },
		});
		// In Agents mode the editor window's workspace carries the Agents window's workspace file
		const workspace = new Workspace('window-id', [], false, agentsModeActive ? agentsWorkspaceFile : projectWorkspaceFile, () => false);
		instantiationService.stub(IWorkspaceContextService, {
			getWorkspace: () => workspace,
		});
		instantiationService.stub(IAgentsModeService, { isActive: agentsModeActive });
		instantiationService.stub(IWorkbenchEnvironmentService, { remoteAuthority: undefined, agentSessionsWorkspace: agentsWorkspaceFile });
		instantiationService.stub(IExtensionService, {
			stopExtensionHosts: async () => true,
			startExtensionHosts: async () => { },
		});

		const service = disposables.add(instantiationService.createInstance(UserDataProfileManagementService));
		await service.switchProfile(otherProfile);
		return { associated, current: current.id };
	}

	test('switches an Agents mode window like the empty window it was opened as', async () => {
		assert.deepStrictEqual(await switchProfile(true), { associated: [{ id: 'window-id' }], current: 'other' });
	});

	test('switches an Agents mode window to a profile associated with the Agents window\'s workspace file', async () => {
		assert.deepStrictEqual(await switchProfile(true, [agentsWorkspaceFile]), { associated: [{ id: 'window-id' }], current: 'other' });
	});

	test('associates a workspace window with its workspace file', async () => {
		assert.deepStrictEqual(await switchProfile(false), {
			associated: [{ id: 'window-id', configPath: projectWorkspaceFile }],
			current: 'default'
		});
	});
});
