/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IGitHubCredentials, withGitHubCredentialDeadline } from '../githubCredentialService.js';
import { normalizeReadApiBaseUri, resolveReadApiUrl } from '../githubEndpoints.js';
import { IGitHubTransport, validateSsoAuthorizationUrl } from '../githubTransport.js';
import { GitHubRequestError, GitHubResponseMetadata } from '../githubTypes.js';
import { AccountHandle, RequestError } from '../types.js';
import { ApiRequest, ApiResponse, BufferedApiRequestProvider, parseRequest } from './request.js';
import { pathSegment } from './routing.js';

export function connectorsAccount(host: string, account: AccountHandle): AccountHandle {
	return account.host.toLowerCase() === host.toLowerCase() ? account : {
		host, accountId: JSON.stringify([account.host.toLowerCase(), account.accountId]),
	};
}

/** Keep only documented recovery signals, never the service's error text or account details. */
function connectorErrorMetadata(error: RequestError, method: string): GitHubResponseMetadata | undefined {
	if (method === 'PUT' && error.statusCode === 409) {
		switch (error.responseBody?.trim()) {
			case 'Connection changed; retry the request': return { connectorConflict: 'connectionChanged' };
			case 'Consent already in progress': return { connectorConflict: 'consentInProgress' };
		}
	}
	if (error.statusCode !== 403 || error.kind !== 'authorization') {
		return undefined;
	}
	const metadata = error instanceof GitHubRequestError ? error.responseMetadata : undefined;
	let body: unknown;
	if (error.responseBody && error.responseBody.length <= 16 * 1024) {
		try {
			body = JSON.parse(error.responseBody);
		} catch (error) {
			if (!(error instanceof SyntaxError)) {
				throw error;
			}
		}
	}
	const record = body && typeof body === 'object' ? body as Record<string, unknown> : undefined;
	const ssoRequired = record?.error === 'sso_required' || (record?.error === undefined && metadata?.ssoRequired);
	if (!ssoRequired) {
		return undefined;
	}
	const url = typeof record?.sso_url === 'string' ? record.sso_url : undefined;
	const ssoAuthorizationUrl = validateSsoAuthorizationUrl(metadata?.ssoAuthorizationUrl, 'https://github.com') ?? validateSsoAuthorizationUrl(url, 'https://github.com');
	return ssoAuthorizationUrl ? { ssoRequired: true, ssoAuthorizationUrl } : { ssoRequired: true };
}

/** Enforces Connector routes and bounds while leaving credential authorization to the service. */
export class LocalConnectorsRequestProvider extends BufferedApiRequestProvider {
	constructor(
		private readonly apiBaseUri: string,
		private readonly credentials: IGitHubCredentials,
		private readonly transport: IGitHubTransport,
		clientToken?: CancellationToken,
		clientError?: () => Error | undefined,
	) {
		super(clientToken, clientError);
	}

	protected async execute(request: Omit<ApiRequest, 'body'>, cancellationToken: CancellationToken, bodyText?: string): Promise<ApiResponse<string | undefined>> {
		const metadata = parseRequest(request);
		const catalog = metadata.method === 'GET' && metadata.path === '/plugins';
		const disconnect = metadata.method === 'DELETE';

		if ((disconnect ? metadata.responseBody !== 'none' : metadata.responseBody !== undefined && metadata.responseBody !== 'json') || metadata.redirect
			|| (metadata.method === 'PUT' ? bodyText !== '{"client_source":"VS_CODE"}' : bodyText !== undefined)) {
			throw new GitHubRequestError('Invalid Copilot connectors operation', 'validation');
		}

		if (!catalog) {
			const match = /^\/connectors\/managed\/(?<name>[^/?#]+)\/connection$/.exec(metadata.path);
			if (!(metadata.method === 'PUT' || metadata.method === 'DELETE') || !match?.groups) {
				throw new GitHubRequestError('Invalid Copilot connectors operation', 'validation');
			}
			let name: string;
			try {
				name = decodeURIComponent(match.groups.name);
			} catch {
				throw new GitHubRequestError('Invalid Copilot connector name encoding', 'validation');
			}
			if (name.length > 4096 || pathSegment(name) !== match.groups.name) {
				throw new GitHubRequestError('Invalid Copilot connector name', 'validation');
			}
		}

		const { url } = resolveReadApiUrl(normalizeReadApiBaseUri(this.apiBaseUri), metadata.path);
		const credential = await withGitHubCredentialDeadline(cancellationToken, cancellationToken => this.credentials.getCredential(cancellationToken), undefined, metadata.options?.deadline);
		const lifetime = new DisposableStore();
		try {
			const combinedToken = CancellationToken.any([cancellationToken, credential.cancellationToken], lifetime);
			CancellationToken.throwIfCanceled(combinedToken);
			const response = await this.transport.restText(connectorsAccount(url.host, credential.account), credential.token, {
				domain: 'connectors',
				method: metadata.method,
				url: url.href,
				bodyText,
				accept: 'application/json',
				apiVersion: null,
				responseBody: metadata.responseBody,
				maximumResponseBytes: 5 * 1024 * 1024,
				etag: catalog && !metadata.options?.noCache,
				coalesce: false,
				retry: false,
				followRedirects: false,
				caller: metadata.options?.caller ?? 'copilotConnectors',
				deadline: metadata.options?.deadline,
				priority: metadata.options?.priority,
			}, combinedToken);

			CancellationToken.throwIfCanceled(combinedToken);

			const status = response.revalidatedStatusCode ?? response.statusCode;
			if (status !== (disconnect ? 204 : 200)) {
				throw new GitHubRequestError('Copilot connectors returned an unexpected status', 'malformedResponse', status);
			}

			return { data: response.data, status };
		} catch (error) {
			CancellationToken.throwIfCanceled(cancellationToken);
			if (isCancellationError(error)) {
				error = credential.cancellationError ?? error;
			}
			this.credentials.handleRequestError(credential, error);
			if (error instanceof RequestError) {
				throw new GitHubRequestError('Copilot connectors request failed', error.kind, error.statusCode, undefined, undefined, undefined, connectorErrorMetadata(error, metadata.method));
			}
			throw error;
		} finally {
			lifetime.dispose();
		}
	}
}
