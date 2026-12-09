/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { AgentFeedbackReviewCommandId } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { IChat, ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ICodeReviewService } from '../../../../../workbench/contrib/sessions/browser/codeReviewService.js';
import { IAgentFeedbackService } from '../../../../../workbench/contrib/sessions/browser/agentFeedback.js';
import { AgentFeedbackKind, AgentFeedbackState, IAgentFeedback } from '../../../../../workbench/contrib/sessions/browser/agentFeedbackModel.js';
import { registerAgentFeedbackReviewCommands } from '../../browser/agentFeedbackReviewCommands.js';
import { IFocusedSessionHostService, ISessionHost } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { constObservable } from '../../../../../base/common/observable.js';

suite('AgentFeedbackReviewCommands', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('routes peer chat review commands to the owning session and preserves session resources', async () => {
		const sessionResource = URI.parse('agent-host-copilotcli:/session-1');
		const peerChatResource = sessionResource.with({ fragment: 'peer-chat-1' });
		const fileResource = URI.file('/workspace/file.ts');
		const session = new class extends mock<ISession>() {
			override readonly resource = sessionResource;
		}();
		const chat = new class extends mock<IChat>() {
			override readonly resource = peerChatResource;
		}();
		const feedback: IAgentFeedback = {
			id: 'comment-1',
			text: 'Review this',
			resourceUri: fileResource,
			range: new Range(3, 1, 3, 5),
			sessionResource,
			kind: AgentFeedbackKind.AgentReview,
			state: AgentFeedbackState.Created,
		};

		const operations: string[] = [];
		const feedbackService = new class extends mock<IAgentFeedbackService>() {
			override getFeedback(resource: URI): readonly IAgentFeedback[] {
				operations.push(`get:${resource.toString()}`);
				return [feedback];
			}

			override async revealFeedback(resource: URI, feedbackId: string): Promise<void> {
				operations.push(`reveal:${resource.toString()}:${feedbackId}`);
			}

			override removeFeedback(resource: URI, feedbackId: string): void {
				operations.push(`remove:${resource.toString()}:${feedbackId}`);
			}

			override acceptFeedback(resource: URI, feedbackId: string, options?: { readonly revealToAgent?: boolean }): void {
				operations.push(`accept:${resource.toString()}:${feedbackId}:${options?.revealToAgent === true}`);
			}
		}();
		const sessionsManagementService = new class extends mock<ISessionsManagementService>() {
			override getSessionForChatResource(resource: URI): { session: ISession; chat: IChat } | undefined {
				return resource.toString() === peerChatResource.toString() ? { session, chat } : undefined;
			}
		}();
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IAgentFeedbackService, feedbackService);
		instantiationService.stub(ISessionsManagementService, sessionsManagementService);
		instantiationService.stub(ICodeReviewService, new class extends mock<ICodeReviewService>() { });
		store.add(registerAgentFeedbackReviewCommands());

		const getComments = CommandsRegistry.getCommand(AgentFeedbackReviewCommandId.GetComments)?.handler;
		const reveal = CommandsRegistry.getCommand(AgentFeedbackReviewCommandId.Reveal)?.handler;
		const remove = CommandsRegistry.getCommand(AgentFeedbackReviewCommandId.Delete)?.handler;
		const accept = CommandsRegistry.getCommand(AgentFeedbackReviewCommandId.Accept)?.handler;
		assert.ok(getComments && reveal && remove && accept);

		const peerChatComments = getComments(instantiationService, peerChatResource);
		const sessionComments = getComments(instantiationService, sessionResource);
		await reveal(instantiationService, peerChatResource, feedback.id);
		remove(instantiationService, peerChatResource, feedback.id);
		accept(instantiationService, peerChatResource, [feedback.id]);

		assert.deepStrictEqual({
			peerChatComments,
			sessionComments,
			operations,
		}, {
			peerChatComments: [{
				id: 'comment-1',
				kindLabel: 'Agent Review',
				text: 'Review this',
				fileUri: fileResource,
			}],
			sessionComments: [{
				id: 'comment-1',
				kindLabel: 'Agent Review',
				text: 'Review this',
				fileUri: fileResource,
			}],
			operations: [
				`get:${sessionResource.toString()}`,
				`get:${sessionResource.toString()}`,
				`reveal:${sessionResource.toString()}:comment-1`,
				`get:${sessionResource.toString()}`,
				`remove:${sessionResource.toString()}:comment-1`,
				`accept:${sessionResource.toString()}:comment-1:true`,
			],
		});
	});

	test('links pull request review threads to their mirrored comments in any state', () => {
		const sessionResource = URI.parse('agent-host-copilotcli:/session-2');
		const peerChatResource = sessionResource.with({ fragment: 'peer-chat-1' });
		const fileResource = URI.file('/workspace/file.ts');
		const session = new class extends mock<ISession>() {
			override readonly resource = sessionResource;
		}();
		const chat = new class extends mock<IChat>() {
			override readonly resource = peerChatResource;
		}();
		const feedbackItem = (id: string, kind: AgentFeedbackKind, state: AgentFeedbackState, sourcePRReviewCommentId?: string): IAgentFeedback => ({
			id,
			text: 'Review this',
			resourceUri: fileResource,
			range: new Range(3, 1, 3, 5),
			sessionResource,
			kind,
			state,
			...(sourcePRReviewCommentId ? { sourcePRReviewCommentId } : {}),
		});
		const feedback: IAgentFeedback[] = [
			feedbackItem('mirror-created', AgentFeedbackKind.PRReview, AgentFeedbackState.Created, 'PRRT_created'),
			// An addressed thread still links, unlike the `created`-only review list.
			feedbackItem('mirror-submitted', AgentFeedbackKind.PRReview, AgentFeedbackState.Submitted, 'PRRT_submitted'),
			// No pull request thread behind these, so neither is linkable.
			feedbackItem('mirror-without-source', AgentFeedbackKind.PRReview, AgentFeedbackState.Created),
			feedbackItem('agent-review', AgentFeedbackKind.AgentReview, AgentFeedbackState.Created),
		];

		const requestedResources: string[] = [];
		const feedbackService = new class extends mock<IAgentFeedbackService>() {
			override getFeedback(resource: URI): readonly IAgentFeedback[] {
				requestedResources.push(resource.toString());
				return feedback;
			}
		}();
		const sessionsManagementService = new class extends mock<ISessionsManagementService>() {
			override getSessionForChatResource(resource: URI): { session: ISession; chat: IChat } | undefined {
				return resource.toString() === peerChatResource.toString() ? { session, chat } : undefined;
			}
		}();
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IAgentFeedbackService, feedbackService);
		instantiationService.stub(ISessionsManagementService, sessionsManagementService);
		instantiationService.stub(ICodeReviewService, new class extends mock<ICodeReviewService>() { });
		store.add(registerAgentFeedbackReviewCommands());

		const getThreadLinks = CommandsRegistry.getCommand(AgentFeedbackReviewCommandId.GetPullRequestThreadLinks)?.handler;
		assert.ok(getThreadLinks);

		const links = getThreadLinks(instantiationService, peerChatResource);

		assert.deepStrictEqual({ links, requestedResources }, {
			links: [
				{ pullRequestThreadId: 'PRRT_created', commentId: 'mirror-created' },
				{ pullRequestThreadId: 'PRRT_submitted', commentId: 'mirror-submitted' },
			],
			requestedResources: [sessionResource.toString()],
		});
	});

	test('reveals the comment mirroring a pull request thread in an explicit session or focused session', async () => {
		const sessionA = URI.parse('agent-host-copilotcli:/session-a');
		const sessionB = URI.parse('agent-host-copilotcli:/session-b');
		const feedbackBySession = new Map<string, readonly IAgentFeedback[]>([
			[sessionA.toString(), [
				{ id: 'agent-review', text: 'Other', resourceUri: URI.file('/workspace/a.ts'), range: new Range(1, 1, 1, 1), sessionResource: sessionA, kind: AgentFeedbackKind.AgentReview, state: AgentFeedbackState.Created, sourcePRReviewCommentId: 'PRRT_1' },
				{ id: 'mirror-a', text: 'Review A', resourceUri: URI.file('/workspace/a.ts'), range: new Range(2, 1, 2, 1), sessionResource: sessionA, kind: AgentFeedbackKind.PRReview, state: AgentFeedbackState.Submitted, sourcePRReviewCommentId: 'PRRT_1' },
			]],
			[sessionB.toString(), [
				{ id: 'mirror-b', text: 'Review B', resourceUri: URI.file('/workspace/b.ts'), range: new Range(5, 1, 5, 1), sessionResource: sessionB, kind: AgentFeedbackKind.PRReview, state: AgentFeedbackState.Created, sourcePRReviewCommentId: 'PRRT_1' },
			]],
		]);
		let focusedSession: ISession | undefined = new class extends mock<ISession>() {
			override readonly resource = sessionB;
		}();
		const revealed: string[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IAgentFeedbackService, new class extends mock<IAgentFeedbackService>() {
			override getFeedback(resource: URI): readonly IAgentFeedback[] {
				return feedbackBySession.get(resource.toString()) ?? [];
			}
			override async revealFeedback(resource: URI, feedbackId: string): Promise<void> {
				revealed.push(`${resource.toString()}:${feedbackId}`);
			}
		}());
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override getSession(resource: URI): ISession | undefined {
				return feedbackBySession.has(resource.toString()) ? new class extends mock<ISession>() { override readonly resource = resource; }() : undefined;
			}
			override getSessionForChatResource(): undefined {
				return undefined;
			}
		}());
		instantiationService.stub(IAgentHostConnectionsService, new class extends mock<IAgentHostConnectionsService>() {
			override resolveSessionResourceIdentity(resource: URI) {
				return resource.scheme === 'agent-host-copilotcli' ? { connectionAuthority: 'local', backendSession: resource.with({ scheme: 'copilotcli' }) } : undefined;
			}
			override getSessionResource(backendSession: URI): URI | undefined {
				return backendSession.scheme === 'copilotcli' ? backendSession.with({ scheme: 'agent-host-copilotcli' }) : undefined;
			}
		}());
		instantiationService.stub(IFocusedSessionHostService, new class extends mock<IFocusedSessionHostService>() {
			override getFocusedHost(): ISessionHost {
				return new class extends mock<ISessionHost>() {
					override readonly session = constObservable(focusedSession);
				}();
			}
		}());
		store.add(registerAgentFeedbackReviewCommands());

		const revealThread = CommandsRegistry.getCommand(AgentFeedbackReviewCommandId.RevealPullRequestThread)?.handler;
		assert.ok(revealThread);

		// Explicit backend session URI targets session A even while session B has focus.
		const explicitBackend = await revealThread(instantiationService, 'PRRT_1', 'copilotcli:/session-a');
		// Explicit frontend session URI also targets session A regardless of focus.
		const explicitFrontend = await revealThread(instantiationService, 'PRRT_1', sessionA);
		// Explicit unknown session never falls back to the focused session.
		const explicitUnknown = await revealThread(instantiationService, 'PRRT_1', 'ahp-session:/unknown');
		// Omitting the session targets the focused session (session B).
		const focused = await revealThread(instantiationService, 'PRRT_1');
		const unmirrored = await revealThread(instantiationService, 'PRRT_2');
		focusedSession = undefined;
		const unfocused = await revealThread(instantiationService, 'PRRT_1');

		assert.deepStrictEqual({ explicitBackend, explicitFrontend, explicitUnknown, focused, unmirrored, unfocused, revealed }, {
			explicitBackend: true,
			explicitFrontend: true,
			explicitUnknown: false,
			focused: true,
			unmirrored: false,
			unfocused: false,
			revealed: [
				`${sessionA.toString()}:mirror-a`,
				`${sessionA.toString()}:mirror-a`,
				`${sessionB.toString()}:mirror-b`,
			],
		});
	});
});
