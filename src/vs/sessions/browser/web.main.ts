/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { onUnexpectedError } from '../../base/common/errors.js';
import { ServiceCollection } from '../../platform/instantiation/common/serviceCollection.js';
import { ILogService } from '../../platform/log/common/log.js';
import { IRemoteAuthorityResolverService } from '../../platform/remote/common/remoteAuthorityResolver.js';
import { IStorageService } from '../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../platform/uriIdentity/common/uriIdentity.js';
import { IAnyWorkspaceIdentifier, IWorkspaceContextService } from '../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService } from '../../platform/workspace/common/workspaceTrust.js';
import { IBrowserWorkbenchEnvironmentService } from '../../workbench/services/environment/browser/environmentService.js';
import { IWorkbenchConfigurationService } from '../../workbench/services/configuration/common/configuration.js';
import { IUserDataProfileService } from '../../workbench/services/userDataProfile/common/userDataProfile.js';
import { BrowserUserDataProfilesService } from '../../platform/userDataProfile/browser/userDataProfile.js';
import { FileService } from '../../platform/files/common/fileService.js';
import { IPolicyService } from '../../platform/policy/common/policy.js';
import { IRemoteAgentService } from '../../workbench/services/remote/common/remoteAgentService.js';
import { IWorkspaceEditingService } from '../../workbench/services/workspaces/common/workspaceEditing.js';
import { WorkspaceTrustEnablementService, WorkspaceTrustManagementService } from '../../workbench/services/workspaces/common/workspaceTrust.js';
import { CanonicalUriService } from '../../workbench/services/workspaces/common/canonicalUriService.js';
import { ICanonicalUriService } from '../../platform/workspace/common/canonicalUri.js';
import { BrowserMain, IBrowserMainWorkbench } from '../../workbench/browser/web.main.js';
import { getWorkspaceIdentifier } from '../../platform/workspaces/common/workspaceIdentifier.js';
import { AgentsWorkspaceContextService } from '../../workbench/services/configuration/browser/agents/agentsWorkspaceContextService.js';
import { AgentsConfigurationService } from '../../workbench/services/configuration/browser/agents/agentsConfigurationService.js';
import { ConfigurationCache } from '../../workbench/services/configuration/common/configurationCache.js';
import { Schemas } from '../../base/common/network.js';
import { createSessionsWorkbench, SessionsWorkbenchFactory } from './workbenchFactory.js';
import { IWorkbenchConstructionOptions } from '../../workbench/browser/web.api.js';
import { IAgentsModeService, NullAgentsModeService } from '../../workbench/services/agentsMode/common/agentsMode.js';

export class SessionsBrowserMain extends BrowserMain {

	/** Entry points can select a presentation while sharing service initialization. */
	constructor(
		domElement: HTMLElement,
		configuration: IWorkbenchConstructionOptions,
		private readonly workbenchFactory: SessionsWorkbenchFactory = createSessionsWorkbench,
	) {
		super(domElement, configuration);
	}

	protected override createWorkbench(domElement: HTMLElement, serviceCollection: ServiceCollection, logService: ILogService): IBrowserMainWorkbench {
		return this.workbenchFactory(domElement, undefined, serviceCollection, logService);
	}

	protected override async createWorkspaceConfigAndStorageServices(
		serviceCollection: ServiceCollection,
		_workspace: IAnyWorkspaceIdentifier,
		environmentService: IBrowserWorkbenchEnvironmentService,
		userDataProfileService: IUserDataProfileService,
		_userDataProfilesService: BrowserUserDataProfilesService,
		fileService: FileService,
		_remoteAgentService: IRemoteAgentService,
		uriIdentityService: IUriIdentityService,
		policyService: IPolicyService,
		logService: ILogService,
		remoteAuthorityResolverService: IRemoteAuthorityResolverService,
	): Promise<{ configurationService: IWorkbenchConfigurationService; storageService: IStorageService }> {
		// Use sessions workspace/configuration services instead of the standard
		// WorkspaceService. This mirrors what SessionsMain does on desktop:
		// the agents window manages workspace folders in-memory without creating
		// workspace file watchers or other resources.

		// Workspace — use a stable synthetic workspace identifier for agents
		const workspaceIdentifier = getWorkspaceIdentifier(environmentService.agentSessionsWorkspace);
		const workspaceContextService = new AgentsWorkspaceContextService(workspaceIdentifier, uriIdentityService);

		serviceCollection.set(IWorkspaceContextService, workspaceContextService);
		serviceCollection.set(IWorkspaceEditingService, workspaceContextService);

		// Configuration — AgentsConfigurationService works against the
		// in-memory workspace model rather than a real .code-workspace file on disk.
		const configurationCache = new ConfigurationCache([Schemas.file, Schemas.vscodeUserData], environmentService, fileService);
		const configurationService = new AgentsConfigurationService(
			userDataProfileService,
			workspaceContextService,
			uriIdentityService,
			fileService,
			policyService,
			logService,
			configurationCache,
			environmentService,
		);

		try {
			await configurationService.initialize();
		} catch (error) {
			onUnexpectedError(error);
		}

		serviceCollection.set(IWorkbenchConfigurationService, configurationService);

		// Storage
		const storageService = await this.createStorageService(workspaceIdentifier, logService, userDataProfileService);
		serviceCollection.set(IStorageService, storageService);

		// Workspace Trust Service
		const canonicalUriService = this._register(new CanonicalUriService());
		serviceCollection.set(ICanonicalUriService, canonicalUriService);

		const workspaceTrustEnablementService = new WorkspaceTrustEnablementService(configurationService, environmentService);
		serviceCollection.set(IWorkspaceTrustEnablementService, workspaceTrustEnablementService);

		// Agents mode: this window can't switch into it
		const agentsModeService = new NullAgentsModeService();
		serviceCollection.set(IAgentsModeService, agentsModeService);

		const workspaceTrustManagementService = new WorkspaceTrustManagementService(configurationService, remoteAuthorityResolverService, storageService, uriIdentityService, environmentService, workspaceContextService, workspaceTrustEnablementService, fileService, canonicalUriService, logService, agentsModeService);
		serviceCollection.set(IWorkspaceTrustManagementService, workspaceTrustManagementService);

		return { configurationService, storageService };
	}
}
