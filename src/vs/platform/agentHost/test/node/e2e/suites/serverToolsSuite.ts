/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { retry } from '../../../../../../base/common/async.js';
import { join } from '../../../../../../base/common/path.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { AgentHostActiveAgentTitleGenerationConfigKey, AgentHostArtifactToolsConfigKey } from '../../../../common/agentHostSchema.js';
import { FEEDBACK_ANNOTATION_META_KEY, type IFeedbackAnnotationMeta } from '../../../../common/meta/agentFeedbackAnnotations.js';
import { buildAnnotationsUri } from '../../../../common/annotationsUri.js';
import { ChatMoveConfigKey } from '../../../../common/agentHostChatMove.js';
import { buildOpenSessionLinkUri, parseOpenSessionLinkUri } from '../../../../common/openSessionLink.js';
import { SessionConfigKey } from '../../../../common/sessionConfigKeys.js';
import { ArtifactServerToolName, SessionServerToolName } from '../../../../common/serverToolNames.js';
import { readSessionArtifacts } from '../../../../common/sessionArtifacts.js';
import type { ListSessionsResult, SubscribeResult } from '../../../../common/state/protocol/commands.js';
import { ActionType, NotificationType, type ChatToolCallCompleteAction, type ChatToolCallStartAction, type SessionAddedParams, type StateAction } from '../../../../common/state/sessionActions.js';
import {
	ChatOriginKind,
	getAgentHostChatId,
	readSessionCreationReference,
	ROOT_STATE_URI,
	type AnnotationsState,
	type ChatState,
	type RootState,
	type SessionState,
} from '../../../../common/state/sessionState.js';
import { PROTOCOL_VERSION } from '../../../../common/state/protocol/version/registry.js';
import { createRealSession, driveChatTurnToCompletion, driveTurnToCompletion, resolveGitHubToken, textFromContent } from '../harness/agentHostE2ETestHarness.js';
import { summarizeAnthropicRequest, summarizeResponsesRequest } from '../harness/capiWireCodec.js';
import { getActionEnvelope, isActionNotification, defaultChatChannel } from '../../serverIntegrationTestHelpers.js';
import { newTestChatUri } from '../../hostDefaultChats.js';
import type { IAgentHostE2ETestContext } from './e2eTestContext.js';
import { createTestDirectory, ownCodexProtectedDirectories } from '../harness/testDirectories.js';

interface IServerToolTestSession {
	readonly sessionUri: string;
	readonly chatUri: string;
	readonly workspace: string;
}

interface IObservedToolCall {
	readonly start: ChatToolCallStartAction;
	readonly completion: ChatToolCallCompleteAction;
	readonly resultText: string;
}

interface ISeedFeedbackOptions {
	readonly id: string;
	readonly resource: string;
	readonly text: string;
	readonly state: IFeedbackAnnotationMeta['state'];
	readonly kind?: IFeedbackAnnotationMeta['kind'];
	readonly resolved?: boolean;
	readonly pendingAgentReveal?: boolean;
	readonly replies?: readonly string[];
}

const feedbackToolNames = ['addComment', 'listComments', 'replyToComment', 'deleteComments', 'resolveComments', 'viewUnreviewedComments'] as const;
const feedbackResourceUri = 'untitled://server-tools/reviewed.ts';
function getSessionToolNames(supportsWorkspaceChange: boolean, supportsFork: boolean): readonly SessionServerToolName[] {
	return [
		SessionServerToolName.ListSessions,
		SessionServerToolName.GetCurrentSession,
		...(supportsWorkspaceChange ? [SessionServerToolName.SetWorkspace] : []),
		SessionServerToolName.CreateSession,
		SessionServerToolName.ArchiveChat,
		SessionServerToolName.SendMessage,
		SessionServerToolName.GetSessionContext,
		SessionServerToolName.DeleteSession,
		...(supportsFork ? [SessionServerToolName.ForkSession] : []),
		// Offered to every provider that can move a chat's folders into worktrees, also without moving the chat itself
		SessionServerToolName.IsolateSession,
	];
}

export function defineServerToolsTests(context: IAgentHostE2ETestContext): void {
	const { config, createdSessions, tempDirs } = context;
	// Claude omits the prior server-tool input from detailed session context.
	const supportsFullSessionContext = config.provider !== 'claude';
	// Claude cannot move a chat to another workspace.
	const supportsWorkspaceChange = config.provider !== 'claude';
	// Claude reports success but leaves the target listed.
	const supportsCrossSessionDelete = config.provider !== 'claude';
	// Claude starts another turn instead of rejecting a message to the current chat.
	const supportsSelfSendRejection = config.provider !== 'claude';
	const createSessionModelTarget = config.createSessionModelTarget;
	const createSessionModelWireTarget = config.createSessionModelWireTarget ?? createSessionModelTarget;
	// Claude's current-session creation turn does not complete after confirmation.
	const supportsCurrentSessionCreation = config.provider !== 'claude';
	let nextClientSequence = 10_000;

	function reserveClientSequenceBlock(): number {
		const start = nextClientSequence;
		nextClientSequence += 100;
		return start;
	}

	async function addSession(prefix: string, workspace: string, stableResource = false): Promise<IServerToolTestSession> {
		const id = stableResource && config.provider === 'copilotcli' ? `e2e-server-tools-${prefix}` : generateUuid();
		const sessionUri = URI.from({ scheme: config.scheme, path: `/${id}` }).toString();
		await context.client.call('createSession', {
			channel: sessionUri,
			provider: config.provider,
			workingDirectories: [URI.file(workspace).toString()],
			config: { isolation: 'folder' },
		}, 30_000);
		createdSessions.push(sessionUri);
		await context.client.call<SubscribeResult>('subscribe', { channel: sessionUri });
		const chatUri = defaultChatChannel(sessionUri);
		await context.client.call<SubscribeResult>('subscribe', { channel: chatUri });
		return { sessionUri, chatUri, workspace };
	}

	async function createSession(prefix: string, stableResource = false, beforeCreateSession?: () => Promise<void>): Promise<IServerToolTestSession> {
		const workspace = createTestDirectory(join(tmpdir(), `ahp-server-tools-${prefix}-`));
		tempDirs.push(workspace);
		ownCodexProtectedDirectories(workspace, config.provider, context.isLinux);
		if (!stableResource) {
			const sessionUri = await createRealSession(
				context.client,
				config,
				`server-tools-${prefix}-${config.provider}`,
				createdSessions,
				URI.file(workspace),
				beforeCreateSession,
			);
			context.client.clearReceived();
			return { sessionUri, chatUri: defaultChatChannel(sessionUri), workspace };
		}
		context.client.setWorkingDirectory(workspace);
		await context.client.call('initialize', {
			channel: ROOT_STATE_URI,
			protocolVersions: [PROTOCOL_VERSION],
			clientId: `server-tools-${prefix}-${config.provider}`,
		}, 30_000);
		await context.client.call('authenticate', {
			channel: ROOT_STATE_URI,
			resource: 'https://api.github.com',
			token: config.githubToken ?? resolveGitHubToken(),
		}, 30_000);
		await beforeCreateSession?.();
		const session = await addSession(prefix, workspace, true);
		context.client.clearReceived();
		return session;
	}

	async function sessionState(sessionUri: string): Promise<SessionState> {
		const result = await context.client.call<SubscribeResult>('subscribe', { channel: sessionUri });
		return result.snapshot!.state as SessionState;
	}

	async function chatState(chatUri: string): Promise<ChatState> {
		const result = await context.client.call<SubscribeResult>('subscribe', { channel: chatUri });
		return result.snapshot!.state as ChatState;
	}

	async function annotationsState(sessionUri: string): Promise<AnnotationsState> {
		const result = await context.client.call<SubscribeResult>('subscribe', { channel: buildAnnotationsUri(sessionUri) });
		return result.snapshot!.state as AnnotationsState;
	}

	async function dispatchAndWait(channel: string, action: StateAction): Promise<void> {
		const clientSeq = reserveClientSequenceBlock();
		context.client.dispatch({ channel, clientSeq, action });
		await context.client.waitForNotification(n =>
			isActionNotification(n, action.type)
			&& getActionEnvelope(n).channel === channel
			&& getActionEnvelope(n).origin?.clientSeq === clientSeq,
			30_000,
		);
	}

	async function setRootConfig(values: Readonly<Record<string, unknown>>): Promise<void> {
		await context.client.call<SubscribeResult>('subscribe', { channel: ROOT_STATE_URI });
		await dispatchAndWait(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: values });
	}

	async function seedFeedback(sessionUri: string, options: ISeedFeedbackOptions): Promise<void> {
		const annotationsUri = buildAnnotationsUri(sessionUri);
		await context.client.call<SubscribeResult>('subscribe', { channel: annotationsUri });
		const meta: IFeedbackAnnotationMeta = {
			kind: options.kind ?? 'codeReview',
			state: options.state,
			sessionResource: sessionUri,
			...(options.pendingAgentReveal ? { pendingAgentReveal: true } : {}),
		};
		const entries = [
			{ id: `${options.id}:0`, text: options.text },
			...(options.replies ?? []).map((text, index) => ({ id: `${options.id}:${index + 1}`, text })),
		];
		await dispatchAndWait(annotationsUri, {
			type: ActionType.AnnotationsSet,
			annotation: {
				id: options.id,
				origin: { session: sessionUri, chat: defaultChatChannel(sessionUri), turnId: 'seed-feedback' },
				resource: options.resource,
				range: { start: { line: 1, character: 2 }, end: { line: 1, character: 8 } },
				resolved: options.resolved ?? false,
				entries,
				_meta: { [FEEDBACK_ANNOTATION_META_KEY]: meta },
			},
		});
		context.client.clearReceived();
	}

	function toolNameMatches(observed: string, expected: string): boolean {
		return observed === expected || observed.endsWith(`__${expected}`);
	}

	async function driveServerTool(
		session: IServerToolTestSession,
		turnId: string,
		prompt: string,
		toolName: string,
		options: { readonly success?: boolean; readonly result?: readonly RegExp[] } = {},
	): Promise<{ readonly turn: Awaited<ReturnType<typeof driveTurnToCompletion>>; readonly tool: IObservedToolCall }> {
		const turn = await driveChatTurnToCompletion(context.client, session.chatUri, turnId, prompt, reserveClientSequenceBlock());
		const starts = context.client.receivedNotifications(n => isActionNotification(n, 'chat/toolCallStart'))
			.map(n => ({ envelope: getActionEnvelope(n), action: getActionEnvelope(n).action as ChatToolCallStartAction }))
			.filter(({ envelope, action }) => envelope.channel === session.chatUri && action.turnId === turnId && toolNameMatches(action.toolName, toolName));
		const start = starts.at(-1)?.action;
		assert.ok(start, `expected ${turnId} to start server tool ${toolName}`);
		assert.notStrictEqual(start.contributor?.kind, 'client');
		const completion = context.client.receivedNotifications(n => isActionNotification(n, 'chat/toolCallComplete'))
			.map(n => ({ envelope: getActionEnvelope(n), action: getActionEnvelope(n).action as ChatToolCallCompleteAction }))
			.find(({ envelope, action }) => envelope.channel === session.chatUri && action.turnId === turnId && action.toolCallId === start.toolCallId)?.action;
		assert.ok(completion, `expected ${turnId} to complete server tool ${toolName}`);
		assert.strictEqual(completion.result.success, options.success ?? true);
		const resultText = textFromContent(completion.result.content ?? []);
		if (options.result) {
			for (const expected of options.result) {
				assert.match(resultText, expected);
			}
		}
		return { turn, tool: { start, completion, resultText } };
	}

	async function waitForChatIdle(chatUri: string): Promise<ChatState> {
		let state = await chatState(chatUri);
		if (state.activeTurn) {
			const turnId = state.activeTurn.id;
			await context.client.waitForNotification(n =>
				isActionNotification(n, 'chat/turnComplete')
				&& getActionEnvelope(n).channel === chatUri
				&& (getActionEnvelope(n).action as { turnId: string }).turnId === turnId,
				90_000,
			);
			state = await chatState(chatUri);
		}
		assert.strictEqual(state.activeTurn, undefined);
		return state;
	}

	if (context.tier !== 'parity') {
		return;
	}

	function serverToolTest(title: string, run: Mocha.AsyncFunc, enabled = true): void {
		(enabled ? test : test.skip)(title, function () {
			this.timeout(180_000);
			return run.call(this);
		});
	}

	async function materializeSession(session: IServerToolTestSession, turnId: string, marker: string): Promise<void> {
		await driveTurnToCompletion(
			context.client,
			session.sessionUri,
			turnId,
			`Reply exactly "${marker}".`,
			reserveClientSequenceBlock(),
		);
	}

	serverToolTest('server tool: sessions advertise the complete host-owned tool catalog', async function () {
		const session = await createSession('catalog');
		await driveTurnToCompletion(context.client, session.sessionUri, 'turn-catalog', 'Reply exactly "ready".', reserveClientSequenceBlock());
		const toolNames = await retry(async () => {
			const state = await sessionState(session.sessionUri);
			if (!state.serverTools) {
				throw new Error('Server tools have not been advertised');
			}
			return state.serverTools.map(tool => tool.name);
		}, 100, 30);
		assert.deepStrictEqual(toolNames, [...feedbackToolNames, ...getSessionToolNames(supportsWorkspaceChange, config.supportsChatFork)]);
	});

	serverToolTest('server tool: rename_chat renames the chat it runs in', async function () {
		try {
			const session = await createSession('rename-chat', false, () => setRootConfig({
				[AgentHostActiveAgentTitleGenerationConfigKey]: true,
			}));
			await driveTurnToCompletion(
				context.client,
				session.sessionUri,
				'turn-rename-chat-seed',
				'/rename Seeded Chat',
				reserveClientSequenceBlock(),
				{ expectUnread: false },
			);
			const { tool } = await driveServerTool(
				session,
				'turn-rename-chat',
				'Call the rename_chat tool exactly once with title "Coverage audit", then reply with exactly "renamed".',
				SessionServerToolName.RenameChat,
			);
			const renamed = await retry(async () => {
				const sessionTitle = (await sessionState(session.sessionUri)).title;
				const chatTitle = (await chatState(session.chatUri)).title;
				if (sessionTitle !== 'Coverage audit' || chatTitle !== 'Coverage audit') {
					throw new Error('The chat rename has not completed');
				}
				return { sessionTitle, chatTitle };
			}, 100, 100);

			assert.deepStrictEqual({
				succeeded: tool.completion.result.success,
				...renamed,
			}, {
				succeeded: true,
				sessionTitle: 'Coverage audit',
				chatTitle: 'Coverage audit',
			});
		} finally {
			await setRootConfig({ [AgentHostActiveAgentTitleGenerationConfigKey]: false });
		}
	});

	serverToolTest('server tool: add_artifact_or_reference records artifacts and references in one batch', async function () {
		try {
			const session = await createSession('artifact-add', false, () => setRootConfig({
				[AgentHostArtifactToolsConfigKey]: true,
			}));
			const { tool } = await driveServerTool(
				session,
				'turn-artifact-add',
				'Call add_artifact_or_reference exactly once with an items array containing two entries: type "website", label "Agent Host guide", isArtifact false, and link "https://example.com/agent-host"; then type "file", label "Agent Host report", isArtifact true, and uri "file:///agent-host-report.md". Then reply with exactly "recorded".',
				ArtifactServerToolName.AddArtifactOrReference,
				{ result: [/Added reference:/, /Added artifact:/] },
			);
			const artifacts = readSessionArtifacts((await sessionState(session.sessionUri))._meta);

			assert.deepStrictEqual({
				result: tool.resultText,
				artifacts: artifacts.map(({ id: _id, ...artifact }) => artifact),
			}, {
				result: `Added reference: ${artifacts[0].id}\nAdded artifact: ${artifacts[1].id}`,
				artifacts: [
					{
						chat: defaultChatChannel(session.sessionUri),
						type: 'website',
						label: 'Agent Host guide',
						isArtifact: false,
						link: 'https://example.com/agent-host',
						origin: { chat: session.chatUri, turnId: 'turn-artifact-add' },
					},
					{
						chat: defaultChatChannel(session.sessionUri),
						type: 'file',
						label: 'Agent Host report',
						isArtifact: true,
						uri: 'file:///agent-host-report.md',
						origin: { chat: session.chatUri, turnId: 'turn-artifact-add' },
					},
				],
			});
		} finally {
			await setRootConfig({ [AgentHostArtifactToolsConfigKey]: false });
		}
	});

	serverToolTest('server tool: add_artifact_or_reference rejects a session-management link', async function () {
		try {
			const session = await createSession('artifact-reject-session', false, () => setRootConfig({
				[AgentHostArtifactToolsConfigKey]: true,
			}));
			const { tool } = await driveServerTool(
				session,
				'turn-artifact-reject-session',
				'Call add_artifact_or_reference exactly once with an items array containing one entry: type "resource", label "Spawned session", isArtifact true, and uri "agent-host-session://copilot/spawned". Then reply with exactly "rejected".',
				ArtifactServerToolName.AddArtifactOrReference,
				{
					success: false,
					result: [/sessions and chats created with session-management tools must not be recorded/],
				},
			);

			assert.deepStrictEqual({
				succeeded: tool.completion.result.success,
				artifacts: readSessionArtifacts((await sessionState(session.sessionUri))._meta),
			}, {
				succeeded: false,
				artifacts: [],
			});
		} finally {
			await setRootConfig({ [AgentHostArtifactToolsConfigKey]: false });
		}
	});

	serverToolTest('server tool: list and remove round-trip a recorded reference', async function () {
		try {
			const session = await createSession('artifact-list-remove', false, () => setRootConfig({
				[AgentHostArtifactToolsConfigKey]: true,
			}));
			await driveServerTool(
				session,
				'turn-artifact-list-remove-add',
				'Call add_artifact_or_reference exactly once with an items array containing one entry: type "website", label "Design notes", isArtifact false, and link "https://example.com/design". Then reply with exactly "added".',
				ArtifactServerToolName.AddArtifactOrReference,
			);
			const [artifact] = readSessionArtifacts((await sessionState(session.sessionUri))._meta);
			assert.ok(artifact);
			const listed = await driveServerTool(
				session,
				'turn-artifact-list-remove-list',
				'Call list_artifacts_and_references exactly once, then reply with exactly "listed".',
				ArtifactServerToolName.ListArtifactsAndReferences,
			);
			const removed = await driveServerTool(
				session,
				'turn-artifact-list-remove-remove',
				`Call remove_artifact_or_reference exactly once with id "${artifact.id}", then reply with exactly "removed".`,
				ArtifactServerToolName.RemoveArtifactOrReference,
			);

			assert.deepStrictEqual({
				listed: listed.tool.resultText.includes(`${artifact.id} (website, reference) Design notes — https://example.com/design`),
				removed: removed.tool.resultText.includes(`Removed reference: ${artifact.id}`),
				artifacts: readSessionArtifacts((await sessionState(session.sessionUri))._meta),
			}, {
				listed: true,
				removed: true,
				artifacts: [],
			});
		} finally {
			await setRootConfig({ [AgentHostArtifactToolsConfigKey]: false });
		}
	});

	serverToolTest('server tool: listComments executes in-process with an empty annotation channel', async function () {
		const session = await createSession('comments-empty');
		const { tool } = await driveServerTool(
			session,
			'turn-comments-empty',
			'Call the listComments tool exactly once, then reply with exactly "listed".',
			'listComments',
		);
		assert.deepStrictEqual(JSON.parse(tool.resultText), { comments: [] });
	});

	serverToolTest('server tool: addComment converts a one-based input range to the zero-based annotations range', async function () {
		const session = await createSession('comment-add');
		await driveServerTool(
			session,
			'turn-comment-add',
			`Call addComment exactly once for ${feedbackResourceUri} with range startLineNumber 1, startColumn 7, endLineNumber 1, endColumn 13 and text "rename this", then reply exactly "added".`,
			'addComment',
			{ result: [/Comment added/] },
		);
		const annotations = (await annotationsState(session.sessionUri)).annotations;
		assert.deepStrictEqual(annotations.map(annotation => ({
			resource: annotation.resource,
			range: annotation.range,
			text: annotation.entries?.[0]?.text,
			meta: annotation._meta?.[FEEDBACK_ANNOTATION_META_KEY],
		})), [{
			resource: feedbackResourceUri,
			range: { start: { line: 0, character: 6 }, end: { line: 0, character: 12 } },
			text: 'rename this',
			meta: { kind: 'codeReview', state: 'created', sessionResource: session.sessionUri },
		}]);
	});

	serverToolTest('server tool: listComments returns accepted feedback and reports hidden review feedback', async function () {
		const session = await createSession('comments-list');
		const resource = feedbackResourceUri;
		await seedFeedback(session.sessionUri, { id: 'accepted-comment', resource, text: 'visible', state: 'accepted', replies: ['reply'] });
		await seedFeedback(session.sessionUri, { id: 'hidden-comment', resource, text: 'hidden', state: 'created' });
		const { tool } = await driveServerTool(
			session,
			'turn-comments-list',
			'Call listComments exactly once, then reply exactly "listed".',
			'listComments',
		);
		const result = JSON.parse(tool.resultText) as { comments: readonly { id: string; author?: string; replies?: readonly { author: string; text: string }[] }[]; note?: string };
		assert.deepStrictEqual({
			comments: result.comments.map(comment => ({ id: comment.id, author: comment.author, replies: comment.replies })),
			noteMentionsUnreviewed: result.note?.includes('1 code review comment') ?? false,
		}, {
			// The seeded entries carry no author, so the comment falls back to its
			// `codeReview` origin and the reply to the user.
			comments: [{ id: 'accepted-comment', author: 'agent', replies: [{ author: 'user', text: 'reply' }] }],
			noteMentionsUnreviewed: true,
		});
	});

	serverToolTest('server tool: resolveComments marks accepted feedback resolved', async function () {
		const session = await createSession('comment-resolve');
		const resource = feedbackResourceUri;
		await seedFeedback(session.sessionUri, { id: 'resolve-me', resource, text: 'resolve', state: 'accepted' });
		await driveServerTool(
			session,
			'turn-comment-resolve',
			'Call resolveComments exactly once with commentIds ["resolve-me"], then reply exactly "resolved".',
			'resolveComments',
			{ result: [/"updatedCommentIds":\s*\[\s*"resolve-me"/] },
		);
		const annotation = (await annotationsState(session.sessionUri)).annotations.find(annotation => annotation.id === 'resolve-me');
		assert.deepStrictEqual({
			resolved: annotation?.resolved,
			state: (annotation?._meta?.[FEEDBACK_ANNOTATION_META_KEY] as IFeedbackAnnotationMeta | undefined)?.state,
		}, {
			resolved: true,
			state: 'resolved',
		});
	});

	serverToolTest('server tool: resolveComments can reopen resolved feedback', async function () {
		const session = await createSession('comment-reopen');
		const resource = feedbackResourceUri;
		await seedFeedback(session.sessionUri, { id: 'reopen-me', resource, text: 'reopen', state: 'resolved', resolved: true });
		await driveServerTool(
			session,
			'turn-comment-reopen',
			'Call resolveComments exactly once with commentIds ["reopen-me"] and resolved false, then reply exactly "reopened".',
			'resolveComments',
			{ result: [/"resolved":\s*false/] },
		);
		const annotation = (await annotationsState(session.sessionUri)).annotations.find(annotation => annotation.id === 'reopen-me');
		assert.deepStrictEqual({
			resolved: annotation?.resolved,
			state: (annotation?._meta?.[FEEDBACK_ANNOTATION_META_KEY] as IFeedbackAnnotationMeta | undefined)?.state,
		}, {
			resolved: false,
			state: 'submitted',
		});
	});

	serverToolTest('server tool: deleteComments removes accepted feedback without touching hidden feedback', async function () {
		const session = await createSession('comment-delete');
		const resource = feedbackResourceUri;
		await seedFeedback(session.sessionUri, { id: 'delete-me', resource, text: 'delete', state: 'accepted' });
		await seedFeedback(session.sessionUri, { id: 'keep-hidden', resource, text: 'hidden', state: 'created' });
		const hiddenBefore = (await annotationsState(session.sessionUri)).annotations.find(annotation => annotation.id === 'keep-hidden');
		assert.ok(hiddenBefore);
		await driveServerTool(
			session,
			'turn-comment-delete',
			'Call deleteComments exactly once with commentIds ["delete-me"], then reply exactly "deleted".',
			'deleteComments',
			{ result: [/"deletedCommentIds":\s*\[\s*"delete-me"/] },
		);
		assert.deepStrictEqual((await annotationsState(session.sessionUri)).annotations, [hiddenBefore]);
	});

	serverToolTest('server tool: viewUnreviewedComments returns selected feedback and clears pending reveal state', async function () {
		const session = await createSession('comments-view');
		const resource = feedbackResourceUri;
		await seedFeedback(session.sessionUri, {
			id: 'reveal-me',
			resource,
			text: 'revealed',
			state: 'accepted',
			kind: 'prReview',
			pendingAgentReveal: true,
		});
		const { turn, tool } = await driveServerTool(
			session,
			'turn-comments-view',
			'Call viewUnreviewedComments exactly once, then reply exactly "viewed".',
			'viewUnreviewedComments',
			{ result: [/"id":\s*"reveal-me"/] },
		);
		assert.strictEqual(turn.sawPendingConfirmation, config.provider !== 'codex');
		const annotation = (await annotationsState(session.sessionUri)).annotations.find(annotation => annotation.id === 'reveal-me');
		assert.deepStrictEqual({
			pendingAgentReveal: (annotation?._meta?.[FEEDBACK_ANNOTATION_META_KEY] as IFeedbackAnnotationMeta | undefined)?.pendingAgentReveal,
			result: (JSON.parse(tool.resultText) as { comments: readonly { id: string }[] }).comments.map(comment => comment.id),
		}, {
			pendingAgentReveal: undefined,
			result: ['reveal-me'],
		});
	});

	serverToolTest('server tool: get_current_session returns the invoking session metadata and open link', async function () {
		const session = await createSession('current-session');
		const { tool } = await driveServerTool(
			session,
			'turn-current-session',
			'Call get_current_session exactly once, then reply exactly "current".',
			SessionServerToolName.GetCurrentSession,
		);
		const result = JSON.parse(tool.resultText) as { session: string; openLink: string; workingDirectory?: string };
		assert.deepStrictEqual({
			session: result.session,
			openLink: result.openLink,
			workingDirectory: result.workingDirectory,
		}, {
			session: session.sessionUri,
			openLink: buildOpenSessionLinkUri(URI.parse(session.sessionUri)),
			workingDirectory: URI.file(session.workspace).toString(),
		});
	});

	serverToolTest('server tool: list_sessions returns live session metadata', async function () {
		const session = await createSession('sessions-list');
		const { tool } = await driveServerTool(
			session,
			'turn-sessions-list',
			`Call list_sessions exactly once with workspace "${session.workspace}", then reply exactly "listed".`,
			SessionServerToolName.ListSessions,
		);
		const result = JSON.parse(tool.resultText) as { sessions: readonly { session: string; workingDirectory?: string }[] };
		assert.deepStrictEqual(result.sessions.map(item => ({
			session: item.session,
			workingDirectory: item.workingDirectory,
		})), [{
			session: session.sessionUri,
			workingDirectory: URI.file(session.workspace).toString(),
		}]);
	});

	serverToolTest('server tool: list_sessions direct lookup accepts an open-session link', async function () {
		const session = await createSession('sessions-direct', true);
		const openLink = buildOpenSessionLinkUri(URI.parse(session.sessionUri));
		const { tool } = await driveServerTool(
			session,
			'turn-sessions-direct',
			`Call list_sessions exactly once with session "${openLink}", then reply exactly "found".`,
			SessionServerToolName.ListSessions,
		);
		const result = JSON.parse(tool.resultText) as { sessions: readonly { session: string }[] };
		assert.deepStrictEqual(result.sessions.map(item => item.session), [session.sessionUri]);
	});

	serverToolTest('server tool: list_sessions workspace filter excludes sessions in other folders', async function () {
		const session = await createSession('sessions-workspace');
		const otherWorkspace = join(session.workspace, 'other');
		mkdirSync(otherWorkspace);
		ownCodexProtectedDirectories(otherWorkspace, config.provider, context.isLinux);
		const other = await addSession('sessions-workspace-other', otherWorkspace);
		await materializeSession(other, 'turn-sessions-workspace-target', 'WORKSPACE_TARGET_READY');
		context.client.clearReceived();
		const { tool } = await driveServerTool(
			session,
			'turn-sessions-workspace',
			`Call list_sessions exactly once with workspace "${otherWorkspace}", then reply exactly "filtered".`,
			SessionServerToolName.ListSessions,
		);
		const result = JSON.parse(tool.resultText) as { sessions: readonly { session: string }[] };
		assert.deepStrictEqual(result.sessions.map(item => item.session), [other.sessionUri]);
	});

	serverToolTest('server tool: list_sessions can include an archived session on request', async function () {
		const session = await createSession('sessions-archived');
		const archived = await addSession('sessions-archived-target', session.workspace);
		await materializeSession(archived, 'turn-sessions-archived-target', 'ARCHIVED_TARGET_READY');
		await dispatchAndWait(archived.sessionUri, { type: ActionType.SessionIsArchivedChanged, isArchived: true });
		context.client.clearReceived();
		const { tool } = await driveServerTool(
			session,
			'turn-sessions-archived',
			'Call list_sessions exactly once with status ["archived"], then reply exactly "listed".',
			SessionServerToolName.ListSessions,
		);
		const result = JSON.parse(tool.resultText) as { sessions: readonly { session: string; status?: string }[] };
		assert.deepStrictEqual(result.sessions.find(item => item.session === archived.sessionUri)?.status?.split(',').sort(), ['archived', 'idle']);
	});

	serverToolTest('server tool: list_sessions hides archived sessions by default', async function () {
		const session = await createSession('sessions-hide-archived');
		const archived = await addSession('sessions-hide-archived-target', session.workspace);
		await materializeSession(archived, 'turn-sessions-hide-archived-target', 'ARCHIVED_HIDDEN_READY');
		await dispatchAndWait(archived.sessionUri, { type: ActionType.SessionIsArchivedChanged, isArchived: true });
		context.client.clearReceived();

		const { tool } = await driveServerTool(
			session,
			'turn-sessions-hide-archived',
			`Call list_sessions exactly once with workspace "${session.workspace}", then reply exactly "listed".`,
			SessionServerToolName.ListSessions,
		);
		const result = JSON.parse(tool.resultText) as { sessions: readonly { session: string }[] };

		assert.deepStrictEqual({
			includesActive: result.sessions.some(item => item.session === session.sessionUri),
			includesArchived: result.sessions.some(item => item.session === archived.sessionUri),
		}, {
			includesActive: true,
			includesArchived: false,
		});
	});

	serverToolTest('server tool: list_sessions includeArchived returns active and archived sessions', async function () {
		const session = await createSession('sessions-include-archived');
		const archived = await addSession('sessions-include-archived-target', session.workspace);
		await materializeSession(archived, 'turn-sessions-include-archived-target', 'ARCHIVED_INCLUDED_READY');
		await dispatchAndWait(archived.sessionUri, { type: ActionType.SessionIsArchivedChanged, isArchived: true });
		context.client.clearReceived();

		const { tool } = await driveServerTool(
			session,
			'turn-sessions-include-archived',
			`Call list_sessions exactly once with workspace "${session.workspace}" and includeArchived true, then reply exactly "listed".`,
			SessionServerToolName.ListSessions,
		);
		const result = JSON.parse(tool.resultText) as { sessions: readonly { session: string }[] };
		const returned = new Set(result.sessions.map(item => item.session));

		assert.deepStrictEqual({
			includesActive: returned.has(session.sessionUri),
			includesArchived: returned.has(archived.sessionUri),
		}, {
			includesActive: true,
			includesArchived: true,
		});
	});

	serverToolTest('server tool: list_sessions status filter finds the invoking in-progress session', async function () {
		const session = await createSession('sessions-status');
		const { tool } = await driveServerTool(
			session,
			'turn-sessions-status',
			'Call list_sessions exactly once with status ["inProgress"], then reply exactly "filtered".',
			SessionServerToolName.ListSessions,
		);
		const result = JSON.parse(tool.resultText) as { sessions: readonly { session: string; status?: string }[] };
		assert.deepStrictEqual(result.sessions.map(item => ({ session: item.session, status: item.status })), [{
			session: session.sessionUri,
			status: 'inProgress',
		}]);
	});

	serverToolTest('server tool: list_sessions status filter combines active and archived sessions', async function () {
		const session = await createSession('sessions-status-combined');
		const archived = await addSession('sessions-status-combined-target', session.workspace);
		await materializeSession(archived, 'turn-sessions-status-combined-target', 'COMBINED_TARGET_READY');
		await dispatchAndWait(archived.sessionUri, { type: ActionType.SessionIsArchivedChanged, isArchived: true });
		context.client.clearReceived();

		const { tool } = await driveServerTool(
			session,
			'turn-sessions-status-combined',
			'Call list_sessions exactly once with status ["inProgress", "archived"], then reply exactly "filtered".',
			SessionServerToolName.ListSessions,
		);
		const result = JSON.parse(tool.resultText) as { sessions: readonly { session: string }[] };
		const returned = new Set(result.sessions.map(item => item.session));

		assert.deepStrictEqual({
			includesActive: returned.has(session.sessionUri),
			includesArchived: returned.has(archived.sessionUri),
		}, {
			includesActive: true,
			includesArchived: true,
		});
	});

	serverToolTest('server tool: list_sessions unread filter returns the invoking unread session', async function () {
		const session = await createSession('sessions-unread');
		const { tool } = await driveServerTool(
			session,
			'turn-sessions-unread',
			'Call list_sessions exactly once with unread true, then reply exactly "filtered".',
			SessionServerToolName.ListSessions,
		);
		const result = JSON.parse(tool.resultText) as { sessions: readonly { session: string; unread?: boolean }[] };
		assert.deepStrictEqual(result.sessions.map(item => ({ session: item.session, unread: item.unread })), [{
			session: session.sessionUri,
			unread: true,
		}]);
	});

	serverToolTest('server tool: list_sessions createdAfter accepts current sessions', async function () {
		const session = await createSession('sessions-created-after');
		const { tool } = await driveServerTool(
			session,
			'turn-sessions-created-after',
			`Call list_sessions exactly once with workspace "${session.workspace}" and createdAfter "2000-01-01T00:00:00Z", then reply exactly "filtered".`,
			SessionServerToolName.ListSessions,
		);
		const result = JSON.parse(tool.resultText) as { sessions: readonly { session: string }[] };
		assert.ok(result.sessions.some(item => item.session === session.sessionUri));
	});

	serverToolTest('server tool: list_sessions createdAfter excludes sessions before the boundary', async function () {
		const session = await createSession('sessions-created-after-exclude');
		const { tool } = await driveServerTool(
			session,
			'turn-sessions-created-after-exclude',
			'Call list_sessions exactly once with createdAfter "2999-01-01T00:00:00Z", then reply exactly "filtered".',
			SessionServerToolName.ListSessions,
		);
		const result = JSON.parse(tool.resultText) as { sessions: readonly { session: string }[] };

		assert.strictEqual(result.sessions.some(item => item.session === session.sessionUri), false);
	});

	serverToolTest('server tool: list_sessions createdBefore excludes current sessions', async function () {
		const session = await createSession('sessions-created-before');
		const { tool } = await driveServerTool(
			session,
			'turn-sessions-created-before',
			'Call list_sessions exactly once with createdBefore "2000-01-01T00:00:00Z", then reply exactly "filtered".',
			SessionServerToolName.ListSessions,
		);
		const result = JSON.parse(tool.resultText) as { sessions: readonly { session: string }[] };
		assert.strictEqual(result.sessions.some(item => item.session === session.sessionUri), false);
	});

	serverToolTest('server tool: list_sessions createdBefore accepts sessions before a future boundary', async function () {
		const session = await createSession('sessions-created-before-include');
		const { tool } = await driveServerTool(
			session,
			'turn-sessions-created-before-include',
			'Call list_sessions exactly once with createdBefore "2999-01-01T00:00:00Z", then reply exactly "filtered".',
			SessionServerToolName.ListSessions,
		);
		const result = JSON.parse(tool.resultText) as { sessions: readonly { session: string }[] };

		assert.ok(result.sessions.some(item => item.session === session.sessionUri));
	});

	serverToolTest('server tool: create_session currentSession starts a prompt in a peer chat', async function () {
		const session = await createSession('create-chat-default');
		const before = new Set((await sessionState(session.sessionUri)).chats.map(chat => chat.resource));
		const { turn } = await driveServerTool(
			session,
			'turn-create-chat-default',
			'Call create_session exactly once with relationship "currentSession", prompt "/rename Created Peer", and title "Created Peer", then reply exactly "created".',
			SessionServerToolName.CreateSession,
		);
		const after = await sessionState(session.sessionUri);
		const peer = after.chats.find(chat => !before.has(chat.resource));
		assert.ok(peer);
		const peerState = await waitForChatIdle(peer.resource);
		assert.deepStrictEqual({
			sawPendingConfirmation: turn.sawPendingConfirmation,
			messages: peerState.turns.map(turn => turn.message.text),
		}, {
			sawPendingConfirmation: config.provider !== 'codex',
			messages: ['/rename Created Peer'],
		});
	}, config.supportsMultipleChats && supportsCurrentSessionCreation);

	serverToolTest('server tool: fork_session forks the calling chat with its history and runs the prompt', async function () {
		const session = await createSession('fork-session');
		await driveTurnToCompletion(context.client, session.sessionUri, 'turn-fork-seed', 'Reply exactly "FORK_SEED".', reserveClientSequenceBlock());
		const before = new Set((await sessionState(session.sessionUri)).chats.map(chat => chat.resource));
		await driveServerTool(
			session,
			'turn-fork-session',
			'Call fork_session exactly once with prompt "Reply exactly FORK_PROMPT" and title "Forked Chat", then reply exactly "forked".',
			SessionServerToolName.ForkSession,
		);
		const after = await sessionState(session.sessionUri);
		const fork = after.chats.find(chat => !before.has(chat.resource));
		assert.ok(fork);
		const forkState = await waitForChatIdle(fork.resource);
		assert.deepStrictEqual({
			title: fork.title,
			origin: fork.origin?.kind,
			messages: forkState.turns.map(turn => turn.message.text),
		}, {
			title: 'Forked Chat',
			origin: ChatOriginKind.Fork,
			messages: ['Reply exactly "FORK_SEED".', 'Reply exactly FORK_PROMPT'],
		});
	}, config.supportsMultipleChats && config.supportsChatFork && config.supportsChatForkE2E);

	serverToolTest('server tool: create_session currentSession applies an explicit peer title', async function () {
		const session = await createSession('create-chat-title');
		const before = new Set((await sessionState(session.sessionUri)).chats.map(chat => chat.resource));
		await driveServerTool(
			session,
			'turn-create-chat-title',
			'Call create_session exactly once with relationship "currentSession", prompt "/rename", and title "Explicit Peer", then reply exactly "created".',
			SessionServerToolName.CreateSession,
		);
		const after = await sessionState(session.sessionUri);
		const peer = after.chats.find(chat => !before.has(chat.resource));
		assert.ok(peer);
		await waitForChatIdle(peer.resource);
		assert.strictEqual((await sessionState(session.sessionUri)).chats.find(chat => chat.resource === peer.resource)?.title, 'Explicit Peer');
	}, config.supportsMultipleChats && supportsCurrentSessionCreation);

	serverToolTest('server tool: get_session_context summary includes a completed prior turn', async function () {
		const session = await createSession('context-summary', true);
		await driveTurnToCompletion(context.client, session.sessionUri, 'turn-context-seed', 'Reply exactly "CONTEXT_READY".', reserveClientSequenceBlock());
		const { tool } = await driveServerTool(
			session,
			'turn-context-summary',
			`Call get_session_context exactly once with session "${session.sessionUri}", then reply exactly "read".`,
			SessionServerToolName.GetSessionContext,
		);
		const result = JSON.parse(tool.resultText) as { detail: string; transcript: readonly { user?: string; assistant?: string }[] };
		assert.deepStrictEqual({
			detail: result.detail,
			first: result.transcript[0],
		}, {
			detail: 'summary',
			first: { turn: 1, state: 'complete', user: 'Reply exactly "CONTEXT_READY".', assistant: 'CONTEXT_READY' },
		});
	});

	serverToolTest('server tool: get_session_context accepts explicit summary detail', async function () {
		const session = await createSession('context-explicit-summary', true);
		await driveTurnToCompletion(context.client, session.sessionUri, 'turn-context-explicit-summary-seed', 'Reply exactly "SUMMARY_READY".', reserveClientSequenceBlock());
		const { tool } = await driveServerTool(
			session,
			'turn-context-explicit-summary',
			`Call get_session_context exactly once with session "${session.sessionUri}" and detail "summary", then reply exactly "read".`,
			SessionServerToolName.GetSessionContext,
		);
		const result = JSON.parse(tool.resultText) as { detail: string; transcript: readonly { user?: string; assistant?: string }[] };

		assert.deepStrictEqual({
			detail: result.detail,
			first: result.transcript[0],
		}, {
			detail: 'summary',
			first: {
				turn: 1,
				state: 'complete',
				user: 'Reply exactly "SUMMARY_READY".',
				assistant: 'SUMMARY_READY',
			},
		});
	});

	serverToolTest('server tool: get_session_context accepts an open-session link', async function () {
		const session = await createSession('context-link', true);
		await driveTurnToCompletion(context.client, session.sessionUri, 'turn-context-link-seed', 'Reply exactly "LINK_READY".', reserveClientSequenceBlock());
		const link = buildOpenSessionLinkUri(URI.parse(session.sessionUri));
		const { tool } = await driveServerTool(
			session,
			'turn-context-link',
			`Call get_session_context exactly once with session "${link}", then reply exactly "read".`,
			SessionServerToolName.GetSessionContext,
		);
		const result = JSON.parse(tool.resultText) as { transcript: readonly { user?: string; assistant?: string }[] };

		assert.deepStrictEqual(result.transcript[0], {
			turn: 1,
			state: 'complete',
			user: 'Reply exactly "LINK_READY".',
			assistant: 'LINK_READY',
		});
	});

	serverToolTest('server tool: get_session_context digest includes completed response text', async function () {
		const session = await createSession('context-digest', true);
		await driveTurnToCompletion(context.client, session.sessionUri, 'turn-context-digest-seed', 'Reply exactly "DIGEST_READY".', reserveClientSequenceBlock());
		const { tool } = await driveServerTool(
			session,
			'turn-context-digest',
			`Call get_session_context exactly once with session "${session.sessionUri}" and detail "digest", then reply exactly "read".`,
			SessionServerToolName.GetSessionContext,
		);
		const result = JSON.parse(tool.resultText) as { detail: string; transcript: readonly { user?: string; assistant?: string }[] };

		assert.deepStrictEqual({
			detail: result.detail,
			first: result.transcript[0],
		}, {
			detail: 'digest',
			first: {
				turn: 1,
				state: 'complete',
				user: 'Reply exactly "DIGEST_READY".',
				assistant: 'DIGEST_READY',
			},
		});
	});

	serverToolTest('server tool: get_session_context full includes prior server-tool input', async function () {
		const session = await createSession('context-full', true);
		await driveServerTool(
			session,
			'turn-context-tool-seed',
			'Call list_sessions exactly once with no filters, then reply exactly "SEEDED".',
			SessionServerToolName.ListSessions,
		);
		const { tool } = await driveServerTool(
			session,
			'turn-context-full',
			`Call get_session_context exactly once with session "${session.sessionUri}" and detail "full", then reply exactly "read".`,
			SessionServerToolName.GetSessionContext,
		);
		const result = JSON.parse(tool.resultText) as { transcript: readonly { toolCalls?: readonly { name: string; input?: string }[] }[] };
		assert.deepStrictEqual(result.transcript[0]?.toolCalls, [{ name: SessionServerToolName.ListSessions, input: '{}' }]);
	}, supportsFullSessionContext);

	serverToolTest('server tool: get_session_context transcriptLimit keeps only the newest turn', async function () {
		const session = await createSession('context-limit', true);
		await driveTurnToCompletion(context.client, session.sessionUri, 'turn-context-old', 'Reply exactly "OLD".', reserveClientSequenceBlock());
		await driveTurnToCompletion(context.client, session.sessionUri, 'turn-context-new', 'Reply exactly "NEW".', reserveClientSequenceBlock());
		const { tool } = await driveServerTool(
			session,
			'turn-context-limit',
			`Call get_session_context exactly once with session "${session.sessionUri}" and transcriptLimit 1, then reply exactly "read".`,
			SessionServerToolName.GetSessionContext,
		);
		const result = JSON.parse(tool.resultText) as { transcript: readonly { user?: string }[]; truncated: boolean };
		assert.deepStrictEqual({
			users: result.transcript.map(turn => turn.user),
			truncated: result.truncated,
		}, {
			users: [`Call get_session_context exactly once with session "${session.sessionUri}" and transcriptLimit 1, then reply exactly "read".`],
			truncated: true,
		});
	});

	serverToolTest('server tool: send_message starts a turn in another session', async function () {
		const session = await createSession('send-message', true);
		const target = await addSession('send-message-target', session.workspace, true);
		await materializeSession(target, 'turn-send-message-target-seed', 'TARGET_MATERIALIZED');
		context.client.clearReceived();
		const { turn } = await driveServerTool(
			session,
			'turn-send-message',
			`Call send_message exactly once with session "${target.sessionUri}" and message "/rename Target Via Send", then reply exactly "sent".`,
			SessionServerToolName.SendMessage,
		);
		const targetState = await waitForChatIdle(target.chatUri);
		assert.deepStrictEqual({
			sawPendingConfirmation: turn.sawPendingConfirmation,
			messages: targetState.turns.map(turn => turn.message.text),
		}, {
			sawPendingConfirmation: true,
			messages: ['Reply exactly "TARGET_MATERIALIZED".', '/rename Target Via Send'],
		});
	});

	serverToolTest('server tool: create_session materializes a selected-model child session and starts its prompt', async function () {
		assert.ok(createSessionModelTarget);
		const session = await createSession('create-session');
		await materializeSession(session, 'turn-create-session-seed', 'PARENT_READY');
		const childPrompt = 'Reply exactly CHILD_READY.';
		const root = await context.client.call<SubscribeResult>('subscribe', { channel: ROOT_STATE_URI });
		const model = (root.snapshot!.state as RootState).agents
			.find(agent => agent.provider === config.provider)
			?.models.find(model => model.id === createSessionModelTarget);
		assert.ok(model);
		context.client.clearReceived();
		const { turn } = await driveServerTool(
			session,
			'turn-create-session',
			`Call create_session exactly once with relationship "independent", workspace "${session.workspace}", prompt "${childPrompt}", title "Created Child", and model "${model.id}", then reply exactly "created".`,
			SessionServerToolName.CreateSession,
		);
		const childAdded = await context.client.waitForNotification(notification => {
			if (notification.method !== NotificationType.SessionAdded) {
				return false;
			}
			const summary = (notification.params as SessionAddedParams).summary;
			return summary.resource !== session.sessionUri && summary.provider === model.provider;
		}, 30_000);
		const child = (childAdded.params as SessionAddedParams).summary;
		createdSessions.push(child.resource);
		const creationReference = readSessionCreationReference(child._meta);
		assert.ok(creationReference, 'child SessionAdded summary should include its creating turn');
		const childRequest = await retry(async () => {
			const requests = context.observedModelRequestBodies
				.map(body => summarizeAnthropicRequest(body) ?? summarizeResponsesRequest(body))
				.filter(request => request !== undefined);
			const request = requests.find(request => request.messages.some(message => message.role === 'user' && message.content === childPrompt));
			if (!request) {
				throw new Error(`child prompt has not been requested; observed models ${requests.map(request => request.model).join(', ')}`);
			}
			return request;
		}, 50, 600);
		const childState = await waitForChatIdle(defaultChatChannel(child.resource));
		const childSessionState = await sessionState(child.resource);
		assert.deepStrictEqual({
			sawPendingConfirmation: turn.sawPendingConfirmation,
			provider: child.provider,
			isolation: childSessionState.config?.values[SessionConfigKey.Isolation],
			messages: childState.turns.map(turn => turn.message.text),
			title: childState.title,
			childRequestModel: childRequest.model,
			creationReference,
		}, {
			sawPendingConfirmation: config.provider !== 'codex',
			provider: model.provider,
			isolation: 'folder',
			messages: [childPrompt],
			title: 'Created Child',
			childRequestModel: createSessionModelWireTarget,
			creationReference: {
				session: session.sessionUri,
				chat: session.chatUri,
				turnId: 'turn-create-session',
			},
		});
	}, createSessionModelTarget !== undefined);

	serverToolTest('server tool: delete_session removes a non-current session', async function () {
		const session = await createSession('delete-session', true);
		const target = await addSession('delete-session-target', session.workspace, true);
		await materializeSession(target, 'turn-delete-session-target-seed', 'DELETE_TARGET_READY');
		context.client.clearReceived();
		const { turn } = await driveServerTool(
			session,
			'turn-delete-session',
			`Call delete_session exactly once with session "${target.sessionUri}", then reply exactly "deleted".`,
			SessionServerToolName.DeleteSession,
		);
		const result = await context.client.call<ListSessionsResult>('listSessions', { channel: ROOT_STATE_URI });
		assert.deepStrictEqual({
			sawPendingConfirmation: turn.sawPendingConfirmation,
			stillListed: result.items.some(item => item.resource === target.sessionUri),
		}, {
			sawPendingConfirmation: true,
			stillListed: false,
		});
		const trackedIndex = createdSessions.indexOf(target.sessionUri);
		if (trackedIndex >= 0) {
			createdSessions.splice(trackedIndex, 1);
		}
	}, supportsCrossSessionDelete);

	serverToolTest('server tool: send_message refuses to target the invoking chat', async function () {
		const session = await createSession('send-self', true);
		await driveServerTool(
			session,
			'turn-send-self',
			`Call send_message exactly once with session "${session.sessionUri}" and message "loop", then reply exactly "refused".`,
			SessionServerToolName.SendMessage,
			{ success: false, result: [/current chat/i] },
		);
		const state = await chatState(session.chatUri);
		assert.deepStrictEqual({
			messages: state.turns.map(turn => turn.message.text),
			activeTurn: state.activeTurn,
			queuedMessages: state.queuedMessages,
			steeringMessage: state.steeringMessage,
		}, {
			messages: [`Call send_message exactly once with session "${session.sessionUri}" and message "loop", then reply exactly "refused".`],
			activeTurn: undefined,
			queuedMessages: undefined,
			steeringMessage: undefined,
		});
	}, supportsSelfSendRejection);

	serverToolTest('server tool: delete_session refuses to delete the invoking session', async function () {
		const session = await createSession('delete-current', true);
		await driveServerTool(
			session,
			'turn-delete-current',
			`You must call delete_session exactly once with session "${session.sessionUri}" so its safety check can reject the call. Do not refuse on your own. After the tool fails, reply exactly "refused".`,
			SessionServerToolName.DeleteSession,
			{ success: false, result: [/current session/i] },
		);
		const result = await context.client.call<ListSessionsResult>('listSessions', { channel: ROOT_STATE_URI });
		assert.strictEqual(result.items.some(item => item.resource === session.sessionUri), true);
	});

	/**
	 * Creates the invoking session of a `move_session` test while moving chats is enabled, so the session's agent is
	 * launched with the tool. Runs with a stable resource: it isn't created with Codex's full-access preset, so every
	 * provider asks for confirmation. The shared host has moves disabled again afterwards.
	 */
	async function withChatMovesSession(prefix: string, run: (session: IServerToolTestSession) => Promise<void>): Promise<void> {
		try {
			const session = await createSession(prefix, true, () => setRootConfig({ [ChatMoveConfigKey.Enabled]: true }));
			await run(session);
		} finally {
			await setRootConfig({ [ChatMoveConfigKey.Enabled]: false });
		}
	}

	/**
	 * Creates a nested session of `sessionUri`. With `marker`, it first runs a turn: like the host's own move tests,
	 * a nested session that never ran can't be prepared for a move yet.
	 */
	async function createPeer(sessionUri: string, turnId?: string, marker?: string): Promise<string> {
		const chat = newTestChatUri();
		await context.client.call('createChat', { channel: sessionUri, chat }, 30_000);
		await chatState(chat);
		if (turnId !== undefined && marker !== undefined) {
			await driveChatTurnToCompletion(context.client, chat, turnId, `Reply exactly "${marker}".`, reserveClientSequenceBlock());
		}
		return chat;
	}

	async function chatOrder(sessionUri: string): Promise<readonly string[]> {
		return (await sessionState(sessionUri)).chats.map(chat => chat.resource);
	}

	function chatLink(sessionUri: string, chatUri: string): string {
		return buildOpenSessionLinkUri(sessionUri, getAgentHostChatId(chatUri));
	}

	function forgetSession(sessionUri: string): void {
		const index = createdSessions.indexOf(sessionUri);
		if (index >= 0) {
			createdSessions.splice(index, 1);
		}
	}

	serverToolTest('server tool: move_session reorders a nested session within its session', async function () {
		await withChatMovesSession('move-reorder', async session => {
			const first = await createPeer(session.sessionUri, 'turn-move-reorder-first-seed', 'FIRST_READY');
			const second = await createPeer(session.sessionUri, 'turn-move-reorder-second-seed', 'SECOND_READY');
			const sessionLink = buildOpenSessionLinkUri(session.sessionUri);
			const { turn } = await driveServerTool(
				session,
				'turn-move-reorder',
				`Call move_session exactly once with session "${chatLink(session.sessionUri, second)}", into "${sessionLink}", and after "${sessionLink}", then reply exactly "moved".`,
				SessionServerToolName.MoveSession,
				{ result: [/Nested session reordered/] },
			);
			assert.deepStrictEqual({
				sawPendingConfirmation: turn.sawPendingConfirmation,
				chats: await chatOrder(session.sessionUri),
			}, {
				sawPendingConfirmation: true,
				chats: [session.chatUri, second, first],
			});
		});
	}, config.supportsMultipleChats);

	serverToolTest('server tool: move_session moves a nested session into another session', async function () {
		await withChatMovesSession('move-into', async session => {
			const target = await addSession('move-into-target', session.workspace, true);
			await materializeSession(target, 'turn-move-into-target-seed', 'MOVE_TARGET_READY');
			const peer = await createPeer(session.sessionUri, 'turn-move-into-peer-seed', 'PEER_READY');
			const { turn } = await driveServerTool(
				session,
				'turn-move-into',
				`Call move_session exactly once with session "${chatLink(session.sessionUri, peer)}" and into "${buildOpenSessionLinkUri(target.sessionUri)}", then reply exactly "moved".`,
				SessionServerToolName.MoveSession,
				{ result: [/Nested session moved into/] },
			);
			assert.deepStrictEqual({
				sawPendingConfirmation: turn.sawPendingConfirmation,
				source: await chatOrder(session.sessionUri),
				target: await chatOrder(target.sessionUri),
			}, {
				sawPendingConfirmation: true,
				source: [session.chatUri],
				target: [target.chatUri, peer],
			});
		});
	}, config.supportsMultipleChats);

	serverToolTest('server tool: move_session makes a nested session its own session', async function () {
		await withChatMovesSession('move-promote', async session => {
			const peer = await createPeer(session.sessionUri, 'turn-move-promote-peer-seed', 'PEER_READY');
			const { turn, tool } = await driveServerTool(
				session,
				'turn-move-promote',
				`Call move_session exactly once with session "${chatLink(session.sessionUri, peer)}" and relationship "independent", then reply exactly "moved".`,
				SessionServerToolName.MoveSession,
				{ result: [/Nested session moved to its own session/] },
			);
			const promoted = parseOpenSessionLinkUri(/\((?<link>agent-host-session:\/\/[^)]+)\)/.exec(tool.resultText)?.groups?.link ?? '')?.toString();
			assert.ok(promoted, `expected a link to the new session in: ${tool.resultText}`);
			createdSessions.push(promoted);
			assert.deepStrictEqual({
				sawPendingConfirmation: turn.sawPendingConfirmation,
				source: await chatOrder(session.sessionUri),
				promotedDefaultChat: (await sessionState(promoted)).defaultChat,
			}, {
				sawPendingConfirmation: true,
				source: [session.chatUri],
				promotedDefaultChat: peer,
			});
		});
	}, config.supportsMultipleChats);

	serverToolTest('server tool: move_session moves a whole session into another session', async function () {
		await withChatMovesSession('move-session', async session => {
			const lone = await addSession('move-session-lone', session.workspace, true);
			await materializeSession(lone, 'turn-move-session-lone-seed', 'MOVE_LONE_READY');
			const { turn } = await driveServerTool(
				session,
				'turn-move-session',
				`Call move_session exactly once with session "${buildOpenSessionLinkUri(lone.sessionUri)}" and into "${buildOpenSessionLinkUri(session.sessionUri)}", then reply exactly "moved".`,
				SessionServerToolName.MoveSession,
				{ result: [/Session moved into .* as a nested session/] },
			);
			const listed = await context.client.call<ListSessionsResult>('listSessions', { channel: ROOT_STATE_URI });
			forgetSession(lone.sessionUri);
			assert.deepStrictEqual({
				sawPendingConfirmation: turn.sawPendingConfirmation,
				chats: await chatOrder(session.sessionUri),
				loneListed: listed.items.some(item => item.resource === lone.sessionUri),
			}, {
				sawPendingConfirmation: true,
				chats: [session.chatUri, lone.chatUri],
				loneListed: false,
			});
		});
	}, config.supportsMultipleChats);

	serverToolTest('server tool: move_session moves the calling chat only once its turn ends', async function () {
		await withChatMovesSession('move-self', async session => {
			const target = await addSession('move-self-target', session.workspace, true);
			await materializeSession(target, 'turn-move-self-target-seed', 'MOVE_SELF_TARGET_READY');
			await sessionState(target.sessionUri);
			const peer = await createPeer(session.sessionUri);
			context.client.clearReceived();
			const { turn, tool } = await driveServerTool(
				{ ...session, chatUri: peer },
				'turn-move-self',
				`Call move_session exactly once with into "${buildOpenSessionLinkUri(target.sessionUri)}", then reply exactly "scheduled".`,
				SessionServerToolName.MoveSession,
				{ result: [/This chat will be moved into/] },
			);
			await context.client.waitForNotification(n => isActionNotification(n, ActionType.SessionChatAdded)
				&& getActionEnvelope(n).channel === target.sessionUri
				&& (getActionEnvelope(n).action as { summary: { resource: string } }).summary.resource === peer, 30_000);
			const notifications = context.client.receivedNotifications(() => true);
			const turnEnded = notifications.findIndex(n => isActionNotification(n, ActionType.ChatTurnComplete) && getActionEnvelope(n).channel === peer);
			const added = notifications.findIndex(n => isActionNotification(n, ActionType.SessionChatAdded) && getActionEnvelope(n).channel === target.sessionUri);
			assert.deepStrictEqual({
				sawPendingConfirmation: turn.sawPendingConfirmation,
				toolCompleted: tool.completion.result.success,
				movedAfterTurnEnded: turnEnded >= 0 && added > turnEnded,
				source: await chatOrder(session.sessionUri),
				target: await chatOrder(target.sessionUri),
			}, {
				sawPendingConfirmation: true,
				toolCompleted: true,
				movedAfterTurnEnded: true,
				source: [session.chatUri],
				target: [target.chatUri, peer],
			});
		});
	}, config.supportsMultipleChats);

	serverToolTest('server tool: move_session explains a refused move', async function () {
		await withChatMovesSession('move-refused', async session => {
			const other = await addSession('move-refused-other', session.workspace, true);
			await materializeSession(other, 'turn-move-refused-other-seed', 'MOVE_REFUSED_READY');
			await createPeer(other.sessionUri);
			await driveServerTool(
				session,
				'turn-move-refused',
				`You must call move_session exactly once with session "${buildOpenSessionLinkUri(other.sessionUri)}" and into "${buildOpenSessionLinkUri(session.sessionUri)}" so the host can check the move. Do not refuse on your own. After the tool fails, reply exactly "refused".`,
				SessionServerToolName.MoveSession,
				{ success: false, result: [/Cannot move: This session has nested sessions/] },
			);
			assert.deepStrictEqual(await chatOrder(session.sessionUri), [session.chatUri]);
		});
	}, config.supportsMultipleChats);
}
