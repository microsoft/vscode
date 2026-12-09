/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { mock } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { IAgentConnection } from '../../../../../../../platform/agentHost/common/agentService.js';
import { InvokeChangesetOperationParams, InvokeChangesetOperationResult } from '../../../../../../../platform/agentHost/common/state/protocol/channels-changeset/commands.js';
import { createPullRequestChatMeta, createPullRequestConversationMeta, createPullRequestOperationMeta, createPullRequestValidationMeta, PREPARE_PULL_REQUEST_OPERATION_ID } from '../../../../../../../platform/agentHost/common/meta/agentPullRequestOperationMeta.js';
import { AhpErrorCodes, ProtocolError } from '../../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { SessionPullRequestSignInRequiredError } from '../../../../common/pullRequestCreation.js';
import { AgentHostPullRequestCreation } from '../../browser/agentHostPullRequestCreation.js';

suite('AgentHostPullRequestCreation', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const channel = URI.parse('changeset:/session-1');
	const options = { title: 'Title', description: '', draft: false, agentMerge: false };
	const context = { workingDirectory: 'file:///repo', repository: 'microsoft/vscode', branchName: 'feature/test', baseBranchName: 'main' };

	test('validates through the read-only preparation operation and forwards identity on creation', async () => {
		const invocations: InvokeChangesetOperationParams[] = [];
		const connection = new class extends mock<IAgentConnection>() {
			override async invokeChangesetOperation(params: InvokeChangesetOperationParams): Promise<InvokeChangesetOperationResult> {
				invocations.push(params);
				return {};
			}
		}();
		const creation = new AgentHostPullRequestCreation(() => connection, () => channel, (operationId, metadata) =>
			connection.invokeChangesetOperation({ operationId, channel: channel.toString(), _meta: metadata }));
		const chatRequest = await creation.prepareChatRequest('Create the PR', { ...options, expectedContext: context });
		assert.deepStrictEqual(chatRequest, {
			query: 'Create the PR',
			metadata: { 'vscode.pullRequest': { draft: false, agentMerge: false, expectedContext: context } },
		});
		await creation.create({ ...options, expectedContext: context });
		assert.deepStrictEqual(invocations, [
			{ channel: channel.toString(), operationId: PREPARE_PULL_REQUEST_OPERATION_ID, _meta: createPullRequestValidationMeta(context) },
			{ channel: channel.toString(), operationId: 'create-pr', _meta: createPullRequestOperationMeta({ ...options, expectedContext: context }) },
		]);
	});

	test('names the backend chat the form was opened from when preparing and creating', async () => {
		const invocations: InvokeChangesetOperationParams[] = [];
		const connection = new class extends mock<IAgentConnection>() {
			override async invokeChangesetOperation(params: InvokeChangesetOperationParams): Promise<InvokeChangesetOperationResult> {
				invocations.push(params);
				return { followUp: { content: { uri: `data:application/json,${encodeURIComponent(JSON.stringify({ ...context, title: '', description: '', repository: context.repository, autoMergeAllowed: false, mergeMethods: [], agentMergeAvailable: false }))}`, contentType: 'application/json' } } };
			}
		}();
		const peerChat = URI.parse('agent-host-copilot:/session-1#peer');
		const backendChat = URI.parse('ahp-chat://peer/c2Vzc2lvbi0x');
		const creation = new AgentHostPullRequestCreation(() => connection, () => channel, (operationId, metadata) =>
			connection.invokeChangesetOperation({ operationId, channel: channel.toString(), _meta: metadata }),
			chat => chat.toString() === peerChat.toString() ? backendChat : undefined);

		await creation.prepare(CancellationToken.None, peerChat);
		await creation.create(options, peerChat);
		await creation.prepare(CancellationToken.None, URI.parse('agent-host-copilot:/session-1#unknown'));
		await creation.create(options);

		assert.deepStrictEqual(invocations.map(({ operationId, _meta }) => ({ operationId, _meta })), [
			{ operationId: PREPARE_PULL_REQUEST_OPERATION_ID, _meta: createPullRequestConversationMeta(backendChat.toString()) },
			{ operationId: 'create-pr', _meta: { ...createPullRequestOperationMeta(options), ...createPullRequestConversationMeta(backendChat.toString()) } },
			{ operationId: PREPARE_PULL_REQUEST_OPERATION_ID, _meta: undefined },
			{ operationId: 'create-pr', _meta: createPullRequestOperationMeta(options) },
		]);
	});

	test('prepares a chat request without waiting for generated details', async () => {
		const creation = new AgentHostPullRequestCreation(() => assert.fail('Must not prepare details'), () => channel, async () => assert.fail('Must not create directly'));
		const options = { draft: true, agentMerge: false };
		assert.deepStrictEqual(await creation.prepareChatRequest('Create the PR', options), {
			query: 'Create the PR', metadata: createPullRequestChatMeta(options),
		});
	});

	test('reports an unavailable connection or channel', async () => {
		const withoutConnection = new AgentHostPullRequestCreation(() => undefined, () => channel, async () => ({}));
		const withoutChannel = new AgentHostPullRequestCreation(() => new class extends mock<IAgentConnection>() { }(), () => undefined, async () => ({}));

		await assert.rejects(() => withoutConnection.prepare(CancellationToken.None), /connection or changeset is unavailable/);
		await assert.rejects(() => withoutChannel.prepare(CancellationToken.None), /connection or changeset is unavailable/);
		await assert.rejects(() => withoutConnection.prepareChatRequest('Create the PR', { ...options, expectedContext: context }), /connection or changeset is unavailable/);
	});

	test('discards preparation results when cancelled in flight', async () => {
		const result = new DeferredPromise<InvokeChangesetOperationResult>();
		const connection = new class extends mock<IAgentConnection>() {
			override invokeChangesetOperation(): Promise<InvokeChangesetOperationResult> {
				return result.p;
			}
		}();
		const creation = new AgentHostPullRequestCreation(() => connection, () => channel, async () => ({}));
		const cancellation = disposables.add(new CancellationTokenSource());
		const prepared = creation.prepare(cancellation.token);
		cancellation.cancel();
		const rejected = assert.rejects(prepared, /Canceled/);
		await result.complete({});
		await rejected;
	});

	test('reports a cancelled submission', async () => {
		const creation = new AgentHostPullRequestCreation(() => undefined, () => channel, async () => undefined);
		await assert.rejects(() => creation.create(options), /Canceled/);
	});

	test('offers a sign-in for the resources an authentication error names and reports other errors as they are', async () => {
		const repository = { resource: 'https://api.github.com/repos', authorization_servers: ['https://github.com/login/oauth'], scopes_supported: ['repo'] };
		const failures = [
			{ error: new ProtocolError(AhpErrorCodes.AuthRequired, 'Sign in for repository access.', { resources: [repository] }), canSignIn: true },
			{ error: new ProtocolError(AhpErrorCodes.AuthRequired, 'Older VS Code host.', [repository]), canSignIn: true },
			{ error: new ProtocolError(AhpErrorCodes.AuthRequired, 'Signing in is not offered.', { resources: [repository] }), canSignIn: false },
			{ error: new ProtocolError(AhpErrorCodes.AuthRequired, 'No usable resource.', { resources: [{ scopes_supported: ['repo'] }] }), canSignIn: true },
			{ error: new Error('Offline'), canSignIn: true },
		];
		const signIns: string[][] = [];
		const outcomes: { message: string; signIn: boolean }[] = [];
		for (const { error, canSignIn } of failures) {
			const connection = new class extends mock<IAgentConnection>() {
				override async invokeChangesetOperation(): Promise<InvokeChangesetOperationResult> { throw error; }
			}();
			const creation = new AgentHostPullRequestCreation(() => connection, () => channel, async () => { throw error; }, undefined,
				canSignIn ? async resources => { signIns.push(resources.map(resource => resource.resource)); } : undefined);
			for (const operation of [() => creation.prepare(CancellationToken.None), () => creation.create(options)]) {
				const thrown = await operation().then(() => assert.fail('Expected the operation to fail'), (error: Error) => error);
				if (thrown instanceof SessionPullRequestSignInRequiredError) {
					await thrown.signIn();
				}
				outcomes.push({ message: thrown.message, signIn: thrown instanceof SessionPullRequestSignInRequiredError });
			}
		}
		assert.deepStrictEqual({ outcomes, signIns }, {
			outcomes: [
				{ message: 'Sign in for repository access.', signIn: true },
				{ message: 'Sign in for repository access.', signIn: true },
				{ message: 'Older VS Code host.', signIn: true },
				{ message: 'Older VS Code host.', signIn: true },
				{ message: 'Signing in is not offered.', signIn: false },
				{ message: 'Signing in is not offered.', signIn: false },
				{ message: 'No usable resource.', signIn: false },
				{ message: 'No usable resource.', signIn: false },
				{ message: 'Offline', signIn: false },
				{ message: 'Offline', signIn: false },
			],
			signIns: [[repository.resource], [repository.resource], [repository.resource], [repository.resource]],
		});
	});

	test('preserves plain-text outcomes and renders markdown outcomes as plain text', async () => {
		const outcomes = [
			undefined,
			'Created; auto-merge could not be enabled.',
			{ markdown: '**Created**; auto-merge could not be enabled.' },
		];
		const messages: (string | void)[] = [];
		for (const message of outcomes) {
			const creation = new AgentHostPullRequestCreation(() => undefined, () => channel, async () => ({ message }));
			messages.push(await creation.create(options));
		}
		assert.deepStrictEqual(messages, [
			undefined,
			'Created; auto-merge could not be enabled.',
			'Created; auto-merge could not be enabled.',
		]);
	});
});
