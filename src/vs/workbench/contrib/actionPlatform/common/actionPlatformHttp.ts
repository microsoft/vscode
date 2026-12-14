/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { localize } from '../../../../nls.js';
import { IActionPlatformCliCredentials } from '../../../../platform/actionPlatformRequest/common/actionPlatformCli.js';
import {
	ActionPlatformKeyringResult,
	ActionPlatformRequestCommand,
	IActionPlatformRequest,
	IActionPlatformResponse,
} from '../../../../platform/actionPlatformRequest/common/actionPlatformRequest.js';
import { asText, IRequestService } from '../../../../platform/request/common/request.js';
import { ACTION_PLATFORM_CLIENT_NAME, ActionPlatformApiError } from './actionPlatform.js';

export interface IActionPlatformTransport {
	request(request: IActionPlatformRequest, token: CancellationToken): Promise<IActionPlatformResponse>;
	deviceName(): Promise<string | undefined>;
	cliCredentials(): Promise<IActionPlatformCliCredentials | undefined>;
	cliKeyringToken(): Promise<ActionPlatformKeyringResult>;
}

export class ActionPlatformNetworkError extends Error {

	constructor(readonly host: string) {
		super(localize('actionPlatform.unreachable', "Could not reach {0}. Check the server URL and your connection.", host));
		this.name = 'ActionPlatformNetworkError';
	}
}

export interface IActionPlatformRequestInit {
	readonly method?: string;
	readonly body?: unknown;
	readonly accessToken?: string;
	readonly organization?: string;
}

export async function sendActionPlatformRequest<T>(transport: IActionPlatformTransport, server: string, path: string, init: IActionPlatformRequestInit, token: CancellationToken): Promise<T> {
	const headers: Record<string, string> = {
		'Accept': 'application/json',
		'x-action-platform-client': ACTION_PLATFORM_CLIENT_NAME
	};

	if (init.accessToken) {
		headers.Authorization = `Bearer ${init.accessToken}`;
	}

	if (init.organization) {
		headers['X-Organization'] = init.organization;
	}

	if (init.body !== undefined) {
		headers['Content-Type'] = 'application/json';
	}

	let response: IActionPlatformResponse;

	try {
		response = await transport.request({
			method: init.method ?? 'GET',
			url: `${server}/${path.replace(/^\/+/, '')}`,
			headers,
			body: init.body === undefined ? undefined : JSON.stringify(init.body)
		}, token);
	} catch (err) {
		if (isCancellationError(err) || token.isCancellationRequested) {
			throw err;
		}

		throw new ActionPlatformNetworkError(hostOf(server));
	}

	const data = response.body ? safeParse(response.body) : undefined;

	if (response.status < 200 || response.status >= 300) {
		throw ActionPlatformApiError.from(response.status, data);
	}

	return data as T;
}

export class ChannelActionPlatformTransport implements IActionPlatformTransport {

	constructor(private readonly channel: IChannel) { }

	request(request: IActionPlatformRequest, token: CancellationToken): Promise<IActionPlatformResponse> {
		return this.channel.call<IActionPlatformResponse>(ActionPlatformRequestCommand.Request, request, token);
	}

	deviceName(): Promise<string | undefined> {
		return this.channel.call<string | undefined>(ActionPlatformRequestCommand.DeviceName);
	}

	cliCredentials(): Promise<IActionPlatformCliCredentials | undefined> {
		return this.channel.call<IActionPlatformCliCredentials | undefined>(ActionPlatformRequestCommand.CliCredentials);
	}

	cliKeyringToken(): Promise<ActionPlatformKeyringResult> {
		return this.channel.call<ActionPlatformKeyringResult>(ActionPlatformRequestCommand.CliKeyringToken);
	}
}

export class RequestServiceActionPlatformTransport implements IActionPlatformTransport {

	constructor(private readonly requestService: IRequestService) { }

	async request(request: IActionPlatformRequest, token: CancellationToken): Promise<IActionPlatformResponse> {
		const context = await this.requestService.request({
			type: request.method,
			url: request.url,
			headers: request.headers,
			data: request.body,
			callSite: 'actionPlatform.authentication'
		}, token);

		return { status: context.res.statusCode ?? 0, headers: {}, body: await asText(context) ?? '' };
	}

	async deviceName(): Promise<string | undefined> {
		return undefined;
	}

	async cliCredentials(): Promise<IActionPlatformCliCredentials | undefined> {
		return undefined;
	}

	async cliKeyringToken(): Promise<ActionPlatformKeyringResult> {
		return { kind: 'unsupported' };
	}
}

export function hostOf(server: string): string {
	try {
		return new URL(server).host;
	} catch {
		return server;
	}
}

function safeParse(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}
