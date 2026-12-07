/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { renderAsPlaintext } from '../../../../../../base/browser/markdownRenderer.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { URI } from '../../../../../../base/common/uri.js';
import { vArray, vObj, vOptionalProp, vString, vUnknown } from '../../../../../../base/common/validation.js';
import { isAuthRequiredError } from '../../../../../../platform/agentHost/common/agentHostCredentials.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { createPullRequestChatMeta, createPullRequestConversationMeta, createPullRequestOperationMeta, createPullRequestValidationMeta, PREPARE_PULL_REQUEST_OPERATION_ID, readPullRequestDetailsResult } from '../../../../../../platform/agentHost/common/meta/agentPullRequestOperationMeta.js';
import { InvokeChangesetOperationResult } from '../../../../../../platform/agentHost/common/state/protocol/channels-changeset/commands.js';
import type { ProtectedResourceMetadata } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { ISessionChangesetOperation } from '../../../../../services/sessions/common/session.js';
import { ISendRequestOptions } from '../../../common/sessionsProvider.js';
import { ISessionPullRequestChatOptions, ISessionPullRequestCreation, ISessionPullRequestDetails, ISessionPullRequestOperation, ISessionPullRequestOptions, SessionPullRequestSignInRequiredError } from '../../../common/pullRequestCreation.js';

const authRequiredErrorDataValidator = vObj({ resources: vArray(vUnknown()) });
const protectedResourceValidator = vObj({
	resource: vString(),
	authorization_servers: vOptionalProp(vArray(vString())),
	scopes_supported: vOptionalProp(vArray(vString())),
});

/** The protected resources an `AuthRequired` error names. VS Code hosts used to send them as a bare array. */
function readAuthRequiredResources(data: unknown): ProtectedResourceMetadata[] {
	const resources = Array.isArray(data) ? data : authRequiredErrorDataValidator.validate(data).content?.resources ?? [];
	return resources.filter((resource): resource is ProtectedResourceMetadata => !protectedResourceValidator.validate(resource).error);
}

export class AgentHostPullRequestCreation implements ISessionPullRequestCreation {
	readonly operationId = 'create-pr';

	constructor(
		private readonly _getConnection: () => IAgentConnection | undefined,
		private readonly _getChannel: () => URI | undefined,
		private readonly _invokeOperation: (operationId: string, metadata: Record<string, unknown>) => Promise<InvokeChangesetOperationResult | undefined>,
		private readonly _getBackendChatResource: (chat: URI) => URI | undefined = () => undefined,
		/** Signs in to the resources the host requires, such as repository access; without it, the host's error is reported as is. */
		private readonly _signIn?: (resources: readonly ProtectedResourceMetadata[]) => Promise<void>,
	) { }

	mapOperations(operations: readonly ISessionChangesetOperation[]): readonly ISessionChangesetOperation[] {
		const canPrepare = operations.some(operation => operation.id === PREPARE_PULL_REQUEST_OPERATION_ID);
		return operations
			.filter(operation => operation.id !== PREPARE_PULL_REQUEST_OPERATION_ID)
			.map(operation => canPrepare && operation.id === this.operationId
				? { ...operation, pullRequestCreation: this } satisfies ISessionPullRequestOperation
				: operation);
	}

	async prepare(token: CancellationToken, chat?: URI): Promise<ISessionPullRequestDetails> {
		return readPullRequestDetailsResult(await this._invokePreparation(token, this._conversationMeta(chat)));
	}

	async prepareChatRequest(query: string, options: ISessionPullRequestChatOptions): Promise<ISendRequestOptions> {
		if (options.expectedContext) {
			await this._invokePreparation(CancellationToken.None, createPullRequestValidationMeta(options.expectedContext));
		}
		return { query, metadata: createPullRequestChatMeta(options) };
	}

	private async _invokePreparation(token: CancellationToken, metadata?: Record<string, unknown>): Promise<InvokeChangesetOperationResult> {
		const connection = this._getConnection();
		const channel = this._getChannel();
		if (!connection || !channel) {
			throw new Error('Cannot prepare a pull request because the agent host connection or changeset is unavailable.');
		}
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		let result: InvokeChangesetOperationResult;
		try {
			result = await connection.invokeChangesetOperation({
				operationId: PREPARE_PULL_REQUEST_OPERATION_ID,
				channel: channel.toString(),
				...(metadata ? { _meta: metadata } : {}),
			});
		} catch (error) {
			throw this._toSignInRequired(error);
		}
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		return result;
	}

	async create(options: ISessionPullRequestOptions, chat?: URI): Promise<string | void> {
		let result: InvokeChangesetOperationResult | undefined;
		try {
			result = await this._invokeOperation(this.operationId, { ...createPullRequestOperationMeta(options), ...this._conversationMeta(chat) });
		} catch (error) {
			throw this._toSignInRequired(error);
		}
		if (!result) {
			throw new CancellationError();
		}
		return typeof result.message === 'string' ? result.message
			: result.message ? renderAsPlaintext({ value: result.message.markdown }) : undefined;
	}

	/** Lets the form offer a sign-in when the host names the resources it requires, instead of only reporting the error. */
	private _toSignInRequired(error: unknown): unknown {
		const signIn = this._signIn;
		if (!signIn || !isAuthRequiredError(error)) {
			return error;
		}
		const resources = readAuthRequiredResources(error.data);
		return resources.length > 0 ? new SessionPullRequestSignInRequiredError(error.message, () => signIn(resources)) : error;
	}

	/** Names the host chat whose conversation the details describe; omitted when the chat has no host counterpart. */
	private _conversationMeta(chat: URI | undefined): Record<string, unknown> | undefined {
		const backendChat = chat && this._getBackendChatResource(chat);
		return backendChat ? createPullRequestConversationMeta(backendChat.toString()) : undefined;
	}
}
