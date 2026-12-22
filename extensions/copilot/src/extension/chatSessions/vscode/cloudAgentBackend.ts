/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AgentTaskCreatePullRequestResponse, AgentTaskGetResponse, AgentTaskSessionEvent, AgentTaskState } from '@vscode/copilot-api';
import { GithubRepoId } from '../../../platform/git/common/gitService';

/**
 * Raw reference to a pull request artifact attached to a task. The provider resolves it to the
 * full pull request when needed for display.
 */
export interface PullArtifactRef {
	readonly globalId?: string;
	readonly databaseId?: number;
	readonly headRef?: string;
}

export interface CloudDelegationResult {
	readonly taskId: string;
	readonly taskUrl: string;
	readonly title: string;
	readonly sessionId: string;
}

export interface CreateCloudSessionParams {
	readonly owner: string;
	readonly repo: string;
	readonly title: string | undefined;
	readonly prompt: string;
	readonly problemStatement: string;
	readonly baseRef: string;
	readonly headRef?: string;
	readonly customAgent?: string;
	readonly model?: string;
	readonly partnerAgentId?: number;
}

export interface CloudSessionData {
	readonly taskId: string;
	readonly eventType?: string;
	/** The creating client's slug from task attribution, independent of the triggering event. */
	readonly application?: string;
	readonly automationId?: string;
	readonly title: string;
	readonly state: AgentTaskState;
	readonly createdAt: string;
	readonly updatedAt?: string;
	readonly completedAt?: string;
	readonly pullArtifact?: PullArtifactRef;
	readonly repo?: { readonly owner: string; readonly name: string; readonly host?: string };
	readonly diffRefs?: { readonly owner: string; readonly repo: string; readonly baseRef: string; readonly headRef: string };
}

export interface TaskContent {
	readonly task: AgentTaskGetResponse;
	readonly turns: readonly AgentTaskSessionEvent[];
	readonly pullArtifact?: PullArtifactRef;
}

export interface TaskEventRead {
	readonly events: readonly AgentTaskSessionEvent[];
	/** False when a page failed or pagination stopped before the reported total. */
	readonly complete: boolean;
}

export interface CloudAgentBackend {
	fetchSession(taskId: string): Promise<CloudSessionData>;

	fetchSessionList(
		repoIds: GithubRepoId[] | undefined,
		isAgentWorkspace: boolean,
	): Promise<CloudSessionData[]>;

	createSession(params: CreateCloudSessionParams): Promise<CloudDelegationResult>;

	fetchTaskContent(taskId: string): Promise<TaskContent | undefined>;

	/** History only. Undefined for ordinary tasks; empty when an automation's display prompt is unavailable. */
	getInitialAutomationPrompt(task: AgentTaskGetResponse): Promise<string | undefined>;

	fetchTaskEvents(taskId: string): Promise<TaskEventRead>;

	sendFollowUpToTask(taskId: string, prompt: string): Promise<boolean>;

	createPullRequestForTask(task: AgentTaskGetResponse): Promise<AgentTaskCreatePullRequestResponse>;
}
