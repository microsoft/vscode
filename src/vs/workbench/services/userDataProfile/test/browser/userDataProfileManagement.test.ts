/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { extUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IUserDataProfile, IUserDataProfilesService, toUserDataProfile } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { IAnyWorkspaceIdentifier, IWorkspaceContextService, toWorkspaceFolder, Workspace } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchEnvironmentService } from '../../../environment/common/environmentService.js';
import { IExtensionService } from '../../../extensions/common/extensions.js';
import { UserDataProfileManagementService } from '../../browser/userDataProfileManagement.js';
import { IUserDataProfileService } from '../../common/userDataProfile.js';
import { IAgentsModeService } from '../../../agentsMode/common/agentsMode.js';

suite('UserDataProfileManagementService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const projectWorkspaceFile = URI.file('/user/project.code-workspace');
	const sessionFolder = URI.file('/work/session');

	/** Switches the profile of a window on its project workspace file, in Agents mode showing the folder of a session if `agentsMode`. */
	async function switchProfile(agentsMode: boolean, otherProfileWorkspaces?: URI[]): Promise<{ associated: IAnyWorkspaceIdentifier[]; current: string }> {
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
		// In Agents mode the window shows the session's folder under its own workspace id
		const workspace = agentsMode
			? new Workspace('window-id', [toWorkspaceFolder(sessionFolder)], false, null, () => false, undefined, sessionFolder)
			: new Workspace('window-id', [], false, projectWorkspaceFile, () => false);
		instantiationService.stub(IWorkspaceContextService, {
			getWorkspace: () => workspace,
		});
		instantiationService.stub(IAgentsModeService, { getWindowWorkspace: () => agentsMode ? { id: 'window-id', configPath: projectWorkspaceFile } : undefined });
		instantiationService.stub(IWorkbenchEnvironmentService, { remoteAuthority: undefined });
		instantiationService.stub(IUriIdentityService, { extUri });
		instantiationService.stub(IExtensionService, {
			stopExtensionHosts: async () => true,
			startExtensionHosts: async () => { },
		});

		const service = disposables.add(instantiationService.createInstance(UserDataProfileManagementService));
		await service.switchProfile(otherProfile);
		return { associated, current: current.id };
	}

	test('associates a workspace window with its workspace file', async () => {
		assert.deepStrictEqual(await switchProfile(false), {
			associated: [{ id: 'window-id', configPath: projectWorkspaceFile }],
			current: 'default'
		});
	});

	test('in Agents mode associates the profile with the window\'s own workspace, not the session\'s folder it shows', async () => {
		assert.deepStrictEqual(await switchProfile(true, [sessionFolder]), await switchProfile(false, [sessionFolder]));
	});
});
