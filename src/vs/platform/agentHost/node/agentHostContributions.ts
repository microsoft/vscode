/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore, IDisposable } from '../../../base/common/lifecycle.js';
import { IArtifactIntegrationRegistry } from '../../artifactIntegrations/common/artifactIntegrationRegistry.js';
import { IInstantiationService, ServicesAccessor } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import { IAgentHostChangesetOperationService } from '../common/agentHostChangesetOperationService.js';
import { AgentHostAcceptChangesOperationContribution } from './agentHostAcceptChangesOperationProvider.js';
import { AgentHostBaseBranchOperationContribution } from './agentHostBaseBranchOperationProvider.js';
import { AgentHostCheckoutOperationContribution } from './agentHostCheckoutOperationProvider.js';
import { IAgentHostStateManager } from './agentHostStateManager.js';
import { AgentHostCommitOperationContribution } from './agentHostCommitOperationProvider.js';
import { IAgentHostCompletions } from './agentHostCompletions.js';
import { AgentHostDiscardChangesOperationContribution } from './agentHostDiscardChangesOperationProvider.js';
import { AgentHostFileCompletionProvider } from './agentHostFileCompletionProvider.js';
import { AgentHostMergeOperationContribution } from './agentHostMergeOperationProvider.js';
import { AgentHostPullRequestOperationContribution } from './agentHostPullRequestOperationProvider.js';
import { AgentHostRenameCompletionProvider } from './agentHostRenameCommand.js';
import { AgentCommandCompletionProvider } from './localCommands/agentLocalCommand.js';
import { AgentHostSyncOperationContribution } from './agentHostSyncOperationProvider.js';
import { AgentHostWorkspaceFiles } from './agentHostWorkspaceFiles.js';
import { AgentHostChatCompletionProvider } from './agentHostChatCompletionProvider.js';
import { CodexCompactCompletionProvider } from './codexCompactCommand.js';
import { IAgentHostChatContributions } from '../common/agentHostChatContributionsService.js';
import { registerBuiltInChatContributions } from './chatContributions/builtInChatContributions.js';
import { GitHubPullRequestArtifactIntegration } from './artifactIntegrations/githubPullRequestArtifactIntegration.js';
import { AGENT_BUILTIN_CUSTOMIZATION_SCHEME, AGENT_BUILTIN_SKILL_SCHEME } from '../common/agentHostCustomizationUri.js';
import { IAgentHostResourceProviders } from './agentHostResourceProviders.js';
import { CopilotBuiltinSkillResourceProvider } from './copilot/copilotBuiltinSkills.js';

export function activateAgentHostContributions(accessor: ServicesAccessor, instantiationService: IInstantiationService): DisposableStore {
	const store = new DisposableStore();
	try {
		store.add(accessor.get(IArtifactIntegrationRegistry).register(instantiationService.createInstance(GitHubPullRequestArtifactIntegration), 'github.pullRequest.v1'));
		store.add(registerChangesetOperationContributions(accessor.get(IAgentHostChangesetOperationService), instantiationService));

		const completions = accessor.get(IAgentHostCompletions);
		const stateManager = accessor.get(IAgentHostStateManager);
		const logService = accessor.get(ILogService);
		const workspaceFiles = store.add(instantiationService.createInstance(AgentHostWorkspaceFiles));
		store.add(completions.registerProvider(new AgentHostFileCompletionProvider(stateManager, workspaceFiles, logService)));
		store.add(completions.registerProvider(new AgentHostChatCompletionProvider(stateManager)));
		store.add(completions.registerProvider(new AgentHostRenameCompletionProvider(
			session => (stateManager.getSessionState(session)?.turns.length ?? 0) > 0,
		)));
		store.add(completions.registerProvider(new AgentCommandCompletionProvider(channel => stateManager.getSessionState(channel))));
		store.add(completions.registerProvider(new CodexCompactCompletionProvider(
			session => (stateManager.getSessionState(session)?.turns.length ?? 0) > 0,
			session => stateManager.getSessionSummary(session)?.provider,
		)));
		store.add(registerBuiltInChatContributions(accessor.get(IAgentHostChatContributions)));
		const resources = accessor.get(IAgentHostResourceProviders);
		const builtinSkills = new CopilotBuiltinSkillResourceProvider();
		store.add(resources.registerProvider(AGENT_BUILTIN_SKILL_SCHEME, builtinSkills));
		store.add(resources.registerProvider(AGENT_BUILTIN_CUSTOMIZATION_SCHEME, builtinSkills));
		return store;
	} catch (error) {
		store.dispose();
		throw error;
	}
}

/**
 * Registers the built-in changeset operations. A changeset lists its operations in this order, and clients show the
 * first as the primary action, so Create PR stays ahead of Merge Changes when both are offered.
 */
export function registerChangesetOperationContributions(changesetOperationService: IAgentHostChangesetOperationService, instantiationService: IInstantiationService): IDisposable {
	const store = new DisposableStore();
	try {
		store.add(changesetOperationService.registerContribution(instantiationService.createInstance(AgentHostCommitOperationContribution)));
		store.add(changesetOperationService.registerContribution(instantiationService.createInstance(AgentHostPullRequestOperationContribution)));
		store.add(changesetOperationService.registerContribution(instantiationService.createInstance(AgentHostMergeOperationContribution)));
		store.add(changesetOperationService.registerContribution(instantiationService.createInstance(AgentHostSyncOperationContribution)));
		store.add(changesetOperationService.registerContribution(instantiationService.createInstance(AgentHostAcceptChangesOperationContribution)));
		store.add(changesetOperationService.registerContribution(instantiationService.createInstance(AgentHostDiscardChangesOperationContribution)));
		store.add(changesetOperationService.registerContribution(instantiationService.createInstance(AgentHostCheckoutOperationContribution)));
		store.add(changesetOperationService.registerContribution(instantiationService.createInstance(AgentHostBaseBranchOperationContribution)));
		return store;
	} catch (error) {
		store.dispose();
		throw error;
	}
}
