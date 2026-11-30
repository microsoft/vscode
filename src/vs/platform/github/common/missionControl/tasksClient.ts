/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { isNumber } from '../../../../base/common/types.js';
import { ApiPaginationOptions, ApiRequestOptions, ApiResponse } from '../client/request.js';
import { pathSegment, withQuery } from '../client/routing.js';
import { SchemaError, parse } from '../client/schema.js';
import { PageOptions } from '../client/types.js';
import { GitHubRequestError } from '../githubTypes.js';
import { PaginatedResponse } from './missionControl.js';
import { MissionControlClient, paginated, parseEnvironmentKind, parseUser } from './missionControlClient.js';
import { AhpPayload, CreateTaskRequest, GetTaskResponse, ITasksClient, ListTaskEventsResponse, ListTasksOptions, ListTasksResponse, MAX_TASK_BATCH_SIZE, PinnedTask, Repository, SessionFeedConnection, SteerTaskRequest, Task, TaskAHPEventsResponse, TaskArtifact, TaskClient, UpdateTaskRequest } from './tasks.js';

export class TasksClient implements ITasksClient {
	constructor(private readonly _client: MissionControlClient) { }

	connectFeed(cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<SessionFeedConnection> {
		return this._client.request({
			domain: 'tasks',
			method: 'GET',
			path: '/feed/connect',
			expectedStatus: 200,
			policy: { credential: true },
			options,
		}, cancellationToken, response => {
			try {
				return parseSessionFeedConnection(response.data);
			} catch (error) {
				if (error instanceof SchemaError) {
					throw new GitHubRequestError('Invalid session feed connection metadata', 'schema', response.status);
				}
				throw error;
			}
		});
	}

	async list(cancellationToken: CancellationToken, options?: ListTasksOptions): Promise<PaginatedResponse<ListTasksResponse>> {
		CancellationToken.throwIfCanceled(cancellationToken);
		const { query, ...requestOptions } = options ?? {};
		if (query?.cursor !== undefined && query.page !== undefined) {
			throw new GitHubRequestError('Task pagination cannot combine cursor and page', 'validation');
		}
		return this._client.requestPages(
			{
				domain: 'tasks',
				method: 'GET',
				path: withQuery('/tasks', { ...query }),
				expectedStatus: 200,
				options: requestOptions,
			},
			cancellationToken,
			response => paginated(response, parseListTasksResponse(response.data)),
			pages => {
				const last = pages[pages.length - 1];
				const pins = pages[0].data.pinned_tasks;
				return { ...last, data: { ...last.data, tasks: pages.flatMap(page => page.data.tasks), ...(pins !== undefined ? { pinned_tasks: pins } : {}) } };
			}
		);
	}

	get(taskId: string, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<GetTaskResponse> {
		return this._client.request({
			domain: 'tasks',
			method: 'GET',
			path: taskPath(taskId),
			expectedStatus: 200,
			options,
		}, cancellationToken, response => parseTaskDetail(response.data, taskId));
	}

	async getBatch(taskIds: readonly string[], cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<readonly Task[]> {
		CancellationToken.throwIfCanceled(cancellationToken);
		if (taskIds.length === 0 || taskIds.length > MAX_TASK_BATCH_SIZE) {
			throw new GitHubRequestError(`Task batches require between 1 and ${MAX_TASK_BATCH_SIZE} IDs`, 'validation');
		}
		const requested = new Set(taskIds);
		return this._client.request({
			domain: 'tasks',
			method: 'GET',
			path: withQuery('/tasks/batch', { task_ids: taskIds.join(',') }),
			expectedStatus: 200,
			options,
		}, cancellationToken, response => parse.refine(
			parseListTasksResponse,
			result => result.tasks.every(task => requested.has(task.id)),
			'Task batch response contained an unrequested task',
		)(response.data).tasks);
	}

	create(request: CreateTaskRequest, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<ApiResponse<GetTaskResponse>> {
		return this._client.request({
			domain: 'tasks',
			method: 'POST',
			path: '/tasks',
			body: {
				...request,
				repositories: request.repositories?.map(repository => ({ owner: repository.owner, name: repository.repo })),
			},
			policy: request.environment_id === 'github-sandbox' ? { rateLimitResource: 'agents:sandbox' } : undefined,
			expectedStatus: [200, 201],
			options,
		}, cancellationToken, response => ({ ...response, data: parseTaskDetail(response.data) }));
	}

	update(taskId: string, request: UpdateTaskRequest, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<GetTaskResponse> {
		if (request.name === undefined && request.sharing_status === undefined) {
			throw new GitHubRequestError('A task update requires at least one property', 'validation');
		}
		return this._client.request({
			domain: 'tasks',
			method: 'PATCH',
			path: taskPath(taskId),
			body: request,
			expectedStatus: 200,
			options,
		}, cancellationToken, response => parseTaskDetail(response.data, taskId));
	}

	delete(taskId: string, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<void> {
		return this._client.request({
			domain: 'tasks',
			method: 'DELETE',
			path: taskPath(taskId),
			expectedStatus: 204,
			responseBody: 'none',
			options,
		}, cancellationToken, () => { });
	}

	setArchived(taskId: string, archived: boolean, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<Task> {
		if (typeof archived !== 'boolean') {
			throw new GitHubRequestError('Task archive state must be a boolean', 'validation');
		}
		return this._client.request({
			domain: 'tasks',
			method: 'POST',
			path: `${taskPath(taskId)}/${archived ? 'archive' : 'unarchive'}`,
			expectedStatus: 200,
			options,
		}, cancellationToken, response => parseTask(response.data, taskId));
	}

	pin(taskId: string, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<string> {
		return this._client.request({
			domain: 'tasks', method: 'PUT', path: `${taskPath(taskId)}/pin`, expectedStatus: [200, 201], options,
		}, cancellationToken, response => parse.object({
			type: parse.exact('task'), task_id: parse.exact(taskId), pinned_at: parse.dateTime,
		})(response.data).pinned_at);
	}

	unpin(taskId: string, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<void> {
		return this._client.request({
			domain: 'tasks', method: 'DELETE', path: `${taskPath(taskId)}/pin`, expectedStatus: 204, responseBody: 'none', options,
		}, cancellationToken, () => { });
	}

	steer(taskId: string, request: SteerTaskRequest, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<void> {
		return this._client.request({
			domain: 'tasks',
			method: 'POST',
			path: `${taskPath(taskId)}/steer`,
			body: request,
			expectedStatus: 202,
			responseBody: 'none',
			options,
		}, cancellationToken, () => { });
	}

	abort(taskId: string, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<void> {
		return this.steer(taskId, { type: 'abort' }, cancellationToken, options);
	}

	getEvents(taskId: string, cancellationToken: CancellationToken, options?: ApiPaginationOptions<PageOptions>): Promise<PaginatedResponse<ListTaskEventsResponse>> {
		const { query, ...requestOptions } = options ?? {};
		return this._client.requestPages(
			{
				domain: 'tasks',
				method: 'GET',
				path: withQuery(`${taskPath(taskId)}/events`, { ...query }),
				expectedStatus: 200,
				policy: { retry: false },
				options: requestOptions,
			},
			cancellationToken,
			response => paginated(response, parseTaskEventsResponse(response.data)),
			pages => ({
				...pages[pages.length - 1],
				data: {
					...pages[pages.length - 1].data,
					events: pages.flatMap(page => page.data.events)
				}
			})
		);
	}

	getAhpEvents(taskId: string, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<TaskAHPEventsResponse> {
		return this._client.request({
			domain: 'tasks',
			method: 'GET',
			path: `${taskPath(taskId)}/events`,
			expectedStatus: 200,
			policy: { retry: false },
			accept: 'application/vnd.github.ahp+json',
			options,
		}, cancellationToken, response => parseTaskAhpEventsResponse(response.data));
	}
}

function taskPath(taskId: string): string {
	return `/tasks/${pathSegment(taskId)}`;
}

const parseSessionFeedConnection = parse.copyObject<SessionFeedConnection>({
	url: parse.nonEmptyString,
	subprotocol: parse.exact('json.webpubsub.azure.v1'),
	group: parse.nonEmptyString,
	expires_at: parse.dateTime,
	reconnect_after: parse.dateTime,
	expires_in: parse.optional(parse.nonNegativeInteger),
	reconnect_in: parse.optional(parse.nonNegativeInteger),
	frame_schema_version: parse.exact(1),
});

const parseRepository = parse.object<Repository>({
	id: parse.optional(parse.integer),
	name: parse.optional(parse.string),
	full_name: parse.optional(parse.string),
	owner: parse.optional(parseUser),
});

const parseTaskState = parse.oneOf('queued', 'in_progress', 'completed', 'failed', 'idle', 'waiting_for_user', 'timed_out', 'cancelled');

const parseTaskClient = parse.object<TaskClient>({
	integration_id: parse.nonEmptyString,
	slug: parse.nonEmptyString,
	creator: parse.boolean,
});

const parseIdentifier = parse.refine(parse.nonEmptyString, value => value.trim().length > 0, 'Expected a non-blank identifier');

const parseTaskFields = parse.object<Task>({
	id: parseIdentifier,
	url: parse.optional(parse.string),
	html_url: parse.optional(parse.string),
	name: parse.optional(parse.string),
	creator: parse.optional(parseUser),
	creator_type: parse.optional(parse.oneOf('user', 'organization')),
	clients: parse.optional(parse.arrayOf(parseTaskClient)),
	user_collaborators: parse.optional(parse.arrayOf(value => isNumber(value) ? parse.integer(value) : parseUser(value))),
	agent_collaborators: parse.optional(parse.arrayOf(parse.object({
		agent_type: parse.optional(parse.string),
		agent_id: parse.optional(parse.integer),
		agent_task_id: parse.optional(parse.string),
		slug: parse.optional(parse.string),
	}))),
	owner: parse.optional(parseUser),
	repository: parse.optional(parseRepository),
	repositories: parse.optional(parse.arrayOf(parseRepository)),
	status: parse.optional(parseTaskState),
	state: parseTaskState,
	session_count: parse.optional(parse.nonNegativeInteger),
	event_type: parse.optional(parse.string),
	artifacts: parse.optional(parse.arrayOf(parseArtifact)),
	archived_at: parse.optional(parse.nullable(parse.dateTime)),
	updated_at: parse.optional(parse.dateTime),
	last_updated_at: parse.optional(parse.dateTime),
	created_at: parse.dateTime,
	remote_steerable: parse.boolean,
	current_environment: parse.optional(parse.nullable(parse.object({
		id: parse.nonEmptyString,
		kind: parseEnvironmentKind,
	}))),
	custom_agent: parse.optional(parse.object({
		id: parse.optional(parse.string),
		name: parse.optional(parse.string),
		is_automation: parse.optional(parse.boolean),
	})),
	experiment_assignment: parse.optional(parse.object({
		experiment_name: parse.string,
		variant: parse.integer,
		variant_name: parse.string,
		assignment_context: parse.string,
	})),
	automation_id: parse.optional(parse.string),
	automation_revision_id: parse.optional(parse.nullable(parse.string)),
	stale_at: parse.optional(parse.dateTime),
	compute: parse.optional(parse.nullable(parse.object({
		provider: parse.optional(parse.oneOf('codespaces', 'sandboxes', '')),
		resource_id: parse.optional(parse.string),
		scope: parse.optional(parse.string),
	}))),
	sharing_status: parse.optional(parse.oneOf('unshared', 'shared', 'unlisted')),
	reserved: parse.optional(parse.boolean),
	reservation_expires_at: parse.optional(parse.dateTime),
	azure_devops_repository_context: parse.optional(parse.object({
		url: parse.string,
		name: parse.optional(parse.string),
		default_branch: parse.optional(parse.string),
	})),
});

const artifactSchema = {
	provider: parse.oneOf('github', 'azure_devops'),
	type: parse.oneOf('pull', 'branch', 'github_resource', 'azure_devops_resource'),
};

const parseArtifactHeader = parse.object(artifactSchema);

const parseBranchArtifact = parse.object<TaskArtifact>({
	...artifactSchema,
	data: parse.object({
		head_ref: parse.string,
		base_ref: parse.string,
	}),
});

const parseAzureDevOpsArtifact = parse.object<TaskArtifact>({
	...artifactSchema,
	data: parse.object({
		url: parse.string
	}),
});

const parseRepositoryArtifact = parse.object<TaskArtifact>({
	...artifactSchema,
	data: parse.object({
		id: parse.integer,
		type: parse.string,
		global_id: parse.optional(parse.string),
		state: parse.optional(parse.oneOf('open', 'draft', 'closed', 'merged')),
	}),
});

function parseArtifact(value: unknown): TaskArtifact {
	switch (parseArtifactHeader(value).type) {
		case 'branch':
			return parseBranchArtifact(value);
		case 'azure_devops_resource':
			return parseAzureDevOpsArtifact(value);
		default:
			return parseRepositoryArtifact(value);
	}
}

function parseTask(value: unknown, expectedId?: string): Task {
	return parse.refine(
		parseTaskFields,
		task => expectedId === undefined || task.id === expectedId,
		'Task response did not match the requested task',
	)(value);
}

function parseTaskDetail(value: unknown, expectedId?: string): GetTaskResponse {
	return {
		...parseTask(value, expectedId),
		...parseTaskSessions(value),
	};
}

const parsePinnedTask = parse.copyObject<PinnedTask>({ task: parseTask, pinned_at: parse.dateTime });
const parsePinKind = parse.object({ type: parse.string });

/** Parses a page of tasks and its optional response metadata. */
export const parseListTasksResponse = parse.object<ListTasksResponse>({
	tasks: parse.arrayOf(parseTask),
	pinned_tasks: parse.optional(value => parse.arrayOf(item => parsePinKind(item).type === 'task' ? parsePinnedTask(item) : undefined)(value).filter(item => item !== undefined)),
	total_active_count: parse.optional(parse.nonNegativeInteger),
	total_waiting_for_user_count: parse.optional(parse.nonNegativeInteger),
	total_archived_count: parse.optional(parse.nonNegativeInteger),
});

const parseTaskSessions = parse.object<Pick<GetTaskResponse, 'sessions' | 'claimed'>>({
	claimed: parse.optional(parse.boolean),
	sessions: parse.optional(parse.arrayOf(parse.object({
		id: parseIdentifier,
		name: parse.optional(parse.string),
		clients: parse.optional(parse.arrayOf(parseTaskClient)),
		user: parse.optional(parseUser),
		owner: parse.optional(parseUser),
		repository: parse.optional(parseRepository),
		repositories: parse.optional(parse.arrayOf(parseRepository)),
		agent_id: parse.optional(parse.integer),
		agent_slug: parse.optional(parse.string),
		agent_task_id: parse.optional(parse.string),
		task_id: parse.optional(parse.string),
		state: parseTaskState,
		created_at: parse.dateTime,
		updated_at: parse.optional(parse.dateTime),
		last_updated_at: parse.optional(parse.dateTime),
		completed_at: parse.optional(parse.dateTime),
		event_type: parse.optional(parse.string),
		event_url: parse.optional(parse.string),
		prompt: parse.optional(parse.string),
		event_content: parse.optional(parse.nullable(parse.string)),
		event_identifiers: parse.optional(parse.strings),
		resource_type: parse.optional(parse.string),
		resource_id: parse.optional(parse.integer),
		resource_number: parse.optional(parse.integer),
		resource_global_id: parse.optional(parse.string),
		resource_state: parse.optional(parse.string),
		head_ref: parse.optional(parse.string),
		base_ref: parse.optional(parse.string),
		workflow_run_id: parse.optional(parse.integer),
		model: parse.optional(parse.string),
		reasoning_effort: parse.optional(parse.string),
		premium_requests: parse.optional(parse.finiteNumber),
		usage: parse.optional(parse.object({
			type: parse.oneOf('ai_credits', 'premium_requests'),
			amount: parse.finiteNumber,
			credits: parse.optional(parse.finiteNumber),
		})),
		remote_steerable: parse.optional(parse.boolean),
		error: parse.optional(parse.object({
			message: parse.optional(parse.string)
		})),
		stale_at: parse.optional(parse.dateTime),
		environment_id: parse.optional(parse.string),
		ahp_resource_uri: parse.optional(parse.string),
	}))),
});

const parseTaskEventsResponse = parse.object<ListTaskEventsResponse>({
	events: parse.arrayOf(parse.object({
		id: parse.nonEmptyString,
		timestamp: parse.dateTime,
		parentId: parse.nullable(parse.string),
		type: parse.nonEmptyString,
		data: parse.jsonValue,
		ephemeral: parse.optional(parse.boolean),
		pending: parse.optional(parse.boolean),
		dismissed: parse.optional(parse.boolean),
		agentId: parse.optional(parse.string),
	})),
	total: parse.nonNegativeInteger,
});

const parseAhpMessage = parse.object<Extract<AhpPayload, { kind: 'message' }>>({
	kind: parse.exact('message'),
	data: parse.amend(parse.jsonObject, parse.object({
		channel: parse.string,
		action: parse.amend(parse.jsonObject, parse.object({
			type: parse.nonEmptyString
		})),
		serverSeq: parse.integer,
		rejectionReason: parse.optional(parse.nullable(parse.string)),
	})),
});

const parseAhpChunk = parse.refine(
	parse.object<Extract<AhpPayload, { kind: 'chunk' }>>({
		kind: parse.exact('chunk'),
		group_id: parse.nonEmptyString,
		seq: parse.nonNegativeInteger,
		total: parse.positiveInteger,
		bytes: parse.string,
	}),
	chunk => chunk.seq < chunk.total && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(chunk.bytes),
	'Invalid AHP chunk',
);

const parseTaskAhpEventsResponse = parse.refine(
	parse.object<TaskAHPEventsResponse>({
		events: parse.arrayOf(parse.amend(parse.jsonObject, parse.object({
			environment_id: parse.optional(parse.string),
			session_id: parse.nonEmptyString,
			ns: parse.oneOf('ahp', 'sdk'),
			seq: parse.nonNegativeInteger,
			at: parse.dateTime,
			project: parse.optional(parse.amend(parse.jsonObject, parse.object({
				uri: parse.optional(parse.string),
				display_name: parse.optional(parse.string),
			}))),
			payload: parse.amend(
				parse.jsonObject,
				payload => payload.kind === 'message' ? parseAhpMessage(payload) : parseAhpChunk(payload),
			),
		}))),
		total: parse.nonNegativeInteger,
	}),
	response => response.total === response.events.length,
	'AHP history total does not match the returned frame count',
);
