/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../../base/common/async.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import type { IRecordedPullRequestAssociationResult } from '../../common/agentHostGitStateService.js';
import type { IAgentServerToolDefinition } from '../../common/agentServerTools.js';
import type { AgentHostStateManager } from '../agentHostStateManager.js';
import { AGENT_HOST_SESSION_LINK_SCHEME } from '../../common/openSessionLink.js';
import { ArtifactServerToolName, LEGACY_ARTIFACT_SERVER_TOOL_NAMES } from '../../common/serverToolNames.js';
import { parseSessionArtifactInputs, SessionArtifactCollection, type ISessionArtifactInput, type SessionArtifactAddOutcome } from '../../common/sessionArtifactCollection.js';
import { SESSION_ARTIFACT_TYPES, SessionArtifactType, type ISessionArtifact } from '../../common/sessionArtifacts.js';
import { type ToolDefinition } from '../../common/state/sessionState.js';
import type { IServerToolDisplay, IServerToolGroup, IServerToolExecutionContext } from './agentServerToolHost.js';
import { assertArtifactChangesAllowed } from './artifactIntegrationServerTools.js';
import { getArtifactChangeOwner, SessionArtifacts } from './sessionArtifacts.js';
import type { IAgentHostArtifactRecordedReport, IAgentHostArtifactRemovedReport } from '../agentHostTelemetryReporter.js';

const artifactClassification = 'An issue or pull request you create or attempt to fix, change, or unblock is an artifact, including one you only comment on, label, assign, close, or reopen; inspection or review alone makes it a reference.';

const artifactInputSchema: NonNullable<ToolDefinition['inputSchema']> = {
	type: 'object',
	properties: {
		type: {
			type: 'string',
			enum: [...SESSION_ARTIFACT_TYPES],
			description: 'The kind of artifact or reference. Use `resource` only when no other kind applies.',
		},
		label: { type: 'string', description: 'Short label shown to the user.' },
		isArtifact: {
			type: 'boolean',
			description: `Required. \`true\` for an artifact, \`false\` for a reference. ${artifactClassification} Other artifacts are deliverables the user requested or standalone results they are clearly likely to reopen, download, or reuse, such as a report the user asked for. References are existing resources the user should look at because of this task.`,
		},
		link: { type: 'string', description: 'URL of the pull request, issue, commit or website. Required for those kinds.' },
		uri: { type: 'string', description: 'Absolute URI including its scheme. For a local file, pass a file URI such as `file:///C:/path/to/file`, not a plain file system path such as `C:\\path\\to\\file`. Required for the `file` and `resource` kinds.' },
		commitHash: { type: 'string', description: 'The commit hash. Required for the `commit` kind.' },
	},
	required: ['type', 'label', 'isArtifact'],
};

/** Offered only while chat resources are enabled (`chat.resources.enabled`): how the chat shows a recorded file. */
const artifactModeProperty = {
	type: 'string',
	enum: ['pinned', 'aboveInput'],
	description: 'Optional, for files. How the chat shows the file; omit it to list the file with the others. `pinned` gives it a pill of its own. `aboveInput` also shows it above the chat input, for example a status or plan Markdown file you keep updating. The user can change it afterwards. Recording the file again with another mode asks again.',
};

const artifactInputSchemaWithMode: NonNullable<ToolDefinition['inputSchema']> = {
	...artifactInputSchema,
	properties: { ...artifactInputSchema.properties, mode: artifactModeProperty },
};

function createAddArtifactInputSchema(inputSchema: NonNullable<ToolDefinition['inputSchema']>): NonNullable<ToolDefinition['inputSchema']> {
	return {
		type: 'object',
		properties: {
			items: {
				type: 'array',
				minItems: 1,
				description: 'Artifacts and references to record in this call. Batch related entries when practical.',
				items: inputSchema,
			},
		},
		required: ['items'],
	};
}

const removeArtifactInputSchema: ToolDefinition['inputSchema'] = {
	type: 'object',
	properties: {
		id: { type: 'string', description: `The id returned by \`${ArtifactServerToolName.AddArtifactOrReference}\` or \`${ArtifactServerToolName.ListArtifactsAndReferences}\`.` },
	},
	required: ['id'],
};

const listArtifactsInputSchema: ToolDefinition['inputSchema'] = {
	type: 'object',
	properties: {},
};

export const artifactServerToolDefinitions: IAgentServerToolDefinition[] = [
	{
		name: ArtifactServerToolName.AddArtifactOrReference,
		title: 'Add Artifact or Reference',
		description: `Record one or more artifacts or references so they are surfaced next to the chat input. Use \`items\` and batch related entries in one call when practical. ${artifactClassification} Record each such artifact issue or pull request as soon as you create or change it. Beyond those issues and pull requests, registration is optional, not an inventory of everything saved; default to no registration. Other artifacts are deliverables the user requested or standalone results they are clearly likely to reopen, download, or reuse, such as a report or plan the user asked for. References are noteworthy existing resources the user will likely want to view. Generated images are listed as artifacts automatically; do not register them again. Do not record routine files, scratch files, caches, logs, intermediate results, or configuration snapshots unless the user asked for them as deliverables; persistence or location outside the workspace is not an eligibility signal. Do not record incidental resources, commits you create unless the user asks, or sessions and chats created with session-management tools. Never create, copy, or relocate a file solely to have an artifact to register. Adding an artifact promotes a matching reference, preserving its id; duplicates never downgrade artifacts.`,
		inputSchema: createAddArtifactInputSchema(artifactInputSchema),
		annotations: { readOnlyHint: false },
		deferLoading: false,
	},
	{
		name: ArtifactServerToolName.RemoveArtifactOrReference,
		title: 'Remove Artifact or Reference',
		description: 'Remove an artifact or reference recorded in this chat by id. Removing it also pauses any automation its integrations run for it, such as a pull request integration\'s own merge automation. Only available in turns started by a person or a scheduled automation.',
		inputSchema: removeArtifactInputSchema,
		annotations: { readOnlyHint: false, destructiveHint: true },
		deferLoading: true,
	},
	{
		name: ArtifactServerToolName.ListArtifactsAndReferences,
		title: 'List Artifacts and References',
		description: 'List the artifacts and references recorded in this chat, with their ids.',
		inputSchema: listArtifactsInputSchema,
		annotations: { readOnlyHint: true },
		deferLoading: true,
	},
];

/** Host services the artifact tools need beyond the session state. */
export interface IArtifactServerToolAccessor {
	/** Whether the artifact tools are advertised and executable. */
	readonly isEnabled: () => boolean;
	/** Whether agents can choose how the chat shows what they record (`mode`). */
	readonly isChatResourcesEnabled?: () => boolean;
	/** Persists the session-wide artifact and reference collection, including entries from every chat. */
	readonly persist: (session: string, artifacts: readonly ISessionArtifact[]) => void | Promise<void>;
	/** Labels of the automation that integrations run for a recorded artifact, which removal pauses. */
	readonly getEnabledAutomation?: (session: string, artifactId: string, chat: string, turnId: string | undefined) => Promise<readonly string[]>;
	/** Verifies a PR against the invoking chat's folder and associates it when its head branch matches. */
	readonly associatePullRequest?: (chat: string, pullRequestUrl: string) => Promise<boolean>;
	/** Verifies a batch in one GitHub request and persists candidates that need retrying. */
	readonly associatePullRequests?: (chat: string, urls: readonly string[]) => Promise<IRecordedPullRequestAssociationResult>;
	readonly removePendingPullRequest?: (session: string, chat: string, url: string) => Promise<void>;
	readonly reportAssociationError?: (error: unknown) => void;
	/** Reports each entry an add call recorded, promoted or found already recorded, once the change is persisted. */
	readonly reportArtifactRecorded?: (report: IAgentHostArtifactRecordedReport) => void;
	/** Announces the entries an add call recorded, promoted or found already recorded, once the change is persisted. */
	readonly didRecordArtifacts?: (recorded: { readonly session: string; readonly chat: string; readonly turnId: string | undefined; readonly artifactIds: readonly string[] }) => void;
	/** Reports an entry the remove tool removed, once the change is persisted. */
	readonly reportArtifactRemoved?: (report: IAgentHostArtifactRemovedReport) => void;
}

const ENABLED_AUTOMATION_TIMEOUT = 5_000;

/** The noun an entry is described by, so every message names what it acted on. */
function entryNoun(isArtifact: boolean): string {
	return isArtifact ? 'artifact' : 'reference';
}

function describeAddOutcome(outcome: SessionArtifactAddOutcome, artifact: ISessionArtifact): string {
	switch (outcome) {
		case 'added': return `Added ${entryNoun(artifact.isArtifact)}`;
		case 'promoted': return 'Promoted artifact';
		case 'modeUpdated': return `Updated how the chat shows the ${entryNoun(artifact.isArtifact)}`;
		case 'alreadyRecorded': return 'Already recorded';
	}
}

/** The fields every artifact telemetry report of a tool call shares. Call it once the change is done, so a chat that moved meanwhile is attributed to the session it moved to. */
function toolCallTelemetry(stateManager: AgentHostStateManager, context: IServerToolExecutionContext): Pick<IAgentHostArtifactRecordedReport, 'provider' | 'session' | 'chat' | 'turnId' | 'toolCallId'> {
	return {
		...getArtifactChangeOwner(stateManager, context.chatUri, context.sessionUri),
		chat: context.chatUri,
		turnId: context.turnId,
		toolCallId: context.toolCallId,
	};
}

const REMOVED_ARTIFACT_MESSAGE = 'Removed artifact';
const REMOVED_REFERENCE_MESSAGE = 'Removed reference';

interface IArtifactDisplayInput {
	readonly label?: unknown;
	readonly isArtifact?: unknown;
}

function artifactDisplayInputs(args: unknown): readonly IArtifactDisplayInput[] {
	if (!args || typeof args !== 'object' || Array.isArray(args)) {
		return [];
	}
	const input = args as Record<string, unknown>;
	const items = input.items;
	if (!Array.isArray(items)) {
		return [input];
	}
	return items.map(item => item && typeof item === 'object' && !Array.isArray(item) ? item : {});
}

function describeArtifact(artifact: ISessionArtifact): string {
	const value = artifact.link ?? artifact.uri ?? artifact.commitHash ?? '';
	return `${artifact.id} (${artifact.type}, ${entryNoun(artifact.isArtifact)}) ${artifact.label}${value ? ` — ${value}` : ''}`;
}

export function createArtifactServerToolGroup(accessor?: IArtifactServerToolAccessor): IServerToolGroup {
	const isEnabled = () => accessor?.isEnabled() === true;
	const isChatResourcesEnabled = () => accessor?.isChatResourcesEnabled?.() === true;
	return {
		definitions: artifactServerToolDefinitions,
		getDefinitions: () => isChatResourcesEnabled()
			? artifactServerToolDefinitions.map(definition => definition.name === ArtifactServerToolName.AddArtifactOrReference ? { ...definition, inputSchema: createAddArtifactInputSchema(artifactInputSchemaWithMode) } : definition)
			: artifactServerToolDefinitions,
		legacyToolNames: LEGACY_ARTIFACT_SERVER_TOOL_NAMES,
		isEnabled,
		isEnabledForSession: isEnabled,
		getDisplay(toolName, args, result): IServerToolDisplay | undefined {
			switch (toolName) {
				case ArtifactServerToolName.AddArtifactOrReference: {
					const inputs = artifactDisplayInputs(args);
					if (inputs.length > 1) {
						return {
							displayName: 'Add Artifacts or References',
							invocationMessage: `Add ${inputs.length} artifacts or references`,
							pastTenseMessage: `Added ${inputs.length} artifacts or references`,
						};
					}
					const { label, isArtifact } = inputs[0] ?? {};
					// The flag is only trusted for display when the agent actually sent
					// a boolean; `execute` rejects anything else.
					const noun = typeof isArtifact === 'boolean' ? entryNoun(isArtifact) : 'artifact or reference';
					const suffix = typeof label === 'string' && label.length > 0 ? ` "${label}"` : '';
					return {
						displayName: typeof isArtifact === 'boolean' ? (isArtifact ? 'Add Artifact' : 'Add Reference') : 'Add Artifact or Reference',
						invocationMessage: `Add ${noun}${suffix}`,
						pastTenseMessage: `Added ${noun}${suffix}`,
					};
				}
				case ArtifactServerToolName.RemoveArtifactOrReference: {
					// Only the result says whether an artifact or a reference was removed.
					const text = result?.text ?? '';
					const pastTenseMessage = text.startsWith(REMOVED_REFERENCE_MESSAGE)
						? REMOVED_REFERENCE_MESSAGE
						: text.startsWith(REMOVED_ARTIFACT_MESSAGE) ? REMOVED_ARTIFACT_MESSAGE : undefined;
					return {
						displayName: 'Remove Artifact or Reference',
						invocationMessage: 'Remove artifact or reference',
						...(pastTenseMessage ? { pastTenseMessage } : {}),
					};
				}
				case ArtifactServerToolName.ListArtifactsAndReferences:
					return { displayName: 'List Artifacts and References', invocationMessage: 'List artifacts and references', pastTenseMessage: 'Listed artifacts and references' };
				default:
					return undefined;
			}
		},
		async execute(stateManager, context, toolName, rawArgs): Promise<string> {
			if (!accessor) {
				throw new Error(`${toolName} is unavailable in this host.`);
			}

			const artifacts = new SessionArtifacts(stateManager, context.sessionUri, context.chatUri, accessor.persist);
			switch (toolName) {
				case ArtifactServerToolName.AddArtifactOrReference: {
					// Without chat resources the parameter is not offered, and a mode an agent sends anyway is ignored, even an invalid one.
					const inputs = parseSessionArtifactInputs(rawArgs, ArtifactServerToolName.AddArtifactOrReference, isChatResourcesEnabled());
					for (const input of inputs) {
						if (input.uri && URI.parse(input.uri).scheme === AGENT_HOST_SESSION_LINK_SCHEME) {
							throw new Error(`Invalid ${ArtifactServerToolName.AddArtifactOrReference} input: sessions and chats created with session-management tools must not be recorded as artifacts or references.`);
						}
					}
					const result = await artifacts.mutate(collection => {
						const messages: string[] = [];
						const pullRequestUrls = new Set<string>();
						const recordings: { readonly input: ISessionArtifactInput; readonly artifact: ISessionArtifact; readonly outcome: SessionArtifactAddOutcome }[] = [];
						for (const input of inputs) {
							const result = collection.addOrPromoteArtifact(input, generateUuid, { chat: context.chatUri, ...(context.turnId ? { turnId: context.turnId } : {}) });
							messages.push(`${describeAddOutcome(result.outcome, result.artifact)}: ${result.artifact.id}`);
							recordings.push({ input, artifact: result.artifact, outcome: result.outcome });
							if (input.isArtifact && result.artifact.type === SessionArtifactType.PullRequest && result.artifact.isGitHub && result.artifact.link) {
								pullRequestUrls.add(result.artifact.link);
							}
							collection = new SessionArtifactCollection(result.artifacts);
						}
						return { artifacts: collection.artifacts, messages, pullRequestUrls, recordings };
					});
					if (accessor.reportArtifactRecorded) {
						const shared = toolCallTelemetry(stateManager, context);
						for (const { input, artifact, outcome } of result.recordings) {
							accessor.reportArtifactRecorded({ ...shared, source: 'agentTool', kind: artifact.type, isArtifact: input.isArtifact, outcome, isGitHub: artifact.isGitHub === true, batchSize: result.recordings.length });
						}
					}
					accessor.didRecordArtifacts?.({
						session: getArtifactChangeOwner(stateManager, context.chatUri, context.sessionUri).session,
						chat: context.chatUri,
						turnId: context.turnId,
						artifactIds: result.recordings.map(recording => recording.artifact.id),
					});
					if (accessor.associatePullRequests && result.pullRequestUrls.size) {
						try {
							const associated = await accessor.associatePullRequests(context.chatUri, [...result.pullRequestUrls]);
							for (const url of associated.pending) {
								result.messages.push(`Pull request ${url} was recorded; folder association is pending verification.`);
							}
							for (const url of associated.unmatched) {
								result.messages.push(`Pull request ${url} was recorded but not associated with this chat's working folder.`);
							}
						} catch (error) {
							accessor.reportAssociationError?.(error);
							result.messages.push('Pull request artifacts were recorded, but folder association could not be queued.');
						}
					} else if (accessor.associatePullRequest) {
						for (const url of result.pullRequestUrls) {
							try {
								if (!await accessor.associatePullRequest(context.chatUri, url)) {
									result.messages.push(`Pull request ${url} was recorded but not associated with this chat's working folder.`);
								}
							} catch (error) {
								accessor.reportAssociationError?.(error);
								result.messages.push(`Pull request ${url} was recorded, but folder association could not be verified.`);
							}
						}
					}
					return result.messages.join('\n');
				}
				case ArtifactServerToolName.RemoveArtifactOrReference: {
					const id = (rawArgs as { id?: unknown } | undefined)?.id;
					if (typeof id !== 'string' || id.length === 0) {
						throw new Error(`Invalid ${ArtifactServerToolName.RemoveArtifactOrReference} input: id must be a non-empty string.`);
					}
					assertArtifactChangesAllowed(stateManager, context.chatUri, ArtifactServerToolName.RemoveArtifactOrReference);
					const recorded = artifacts.read().artifacts.find(artifact => artifact.id === id);
					const paused = recorded && (recorded.link || recorded.uri) && accessor.getEnabledAutomation
						? await raceTimeout(accessor.getEnabledAutomation(context.sessionUri, id, context.chatUri, context.turnId).catch(() => []), ENABLED_AUTOMATION_TIMEOUT) ?? []
						: [];
					const result = await artifacts.mutate(collection => collection.remove(id), async result => {
						if (result.removed?.type === SessionArtifactType.PullRequest && result.removed.link && accessor.removePendingPullRequest) {
							try {
								await accessor.removePendingPullRequest(context.sessionUri, result.removed.chat ?? context.chatUri, result.removed.link);
							} catch (error) {
								accessor.reportAssociationError?.(error);
							}
						}
					});
					if (!result.removed) {
						return `No artifact or reference with id ${id}.`;
					}
					accessor.reportArtifactRemoved?.({ ...toolCallTelemetry(stateManager, context), initiator: 'agentTool', kind: result.removed.type, isArtifact: result.removed.isArtifact, isGitHub: result.removed.isGitHub === true });
					const message = result.removed.isArtifact ? REMOVED_ARTIFACT_MESSAGE : REMOVED_REFERENCE_MESSAGE;
					return paused.length
						? `${message}: ${result.removed.id}\nPaused automation: ${paused.join('; ')}.`
						: `${message}: ${result.removed.id}`;
				}
				case ArtifactServerToolName.ListArtifactsAndReferences: {
					const current = artifacts.read().artifacts;
					return current.length === 0
						? 'No artifacts or references recorded for this chat.'
						: current.map(describeArtifact).join('\n');
				}
				default:
					throw new Error(`Unknown artifact tool: ${toolName}`);
			}
		},
	};
}
