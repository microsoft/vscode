/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as vscode from 'vscode';
import { ApiError } from './errors';

export const CLIENT_NAME = 'action-studio';

export interface HttpOptions {
	readonly method?: string;
	readonly body?: unknown;
	readonly query?: Record<string, string | number | boolean | undefined>;
	readonly accessToken?: string;
	readonly organization?: string;
	readonly token?: vscode.CancellationToken;
}

export async function httpRequest<T>(server: string, path: string, options: HttpOptions = {}): Promise<T> {
	const url = new URL(path.replace(/^\/+/, ''), server.replace(/\/+$/, '') + '/');

	for (const [key, value] of Object.entries(options.query ?? {})) {
		if (value !== undefined) {
			url.searchParams.set(key, String(value));
		}
	}

	const headers: Record<string, string> = {
		'Accept': 'application/json',
		'x-action-platform-client': CLIENT_NAME
	};

	if (options.accessToken) {
		headers['Authorization'] = `Bearer ${options.accessToken}`;
	}

	if (options.organization) {
		headers['X-Organization'] = options.organization;
	}

	if (options.body !== undefined) {
		headers['Content-Type'] = 'application/json';
	}

	const controller = new AbortController();
	const cancellation = options.token?.onCancellationRequested(() => controller.abort());

	try {
		const response = await fetch(url, {
			method: options.method ?? 'GET',
			headers,
			body: options.body === undefined ? undefined : JSON.stringify(options.body),
			signal: controller.signal
		});
		const text = await response.text();
		const data = text ? safeParse(text) : undefined;

		if (!response.ok) {
			throw ApiError.from(response.status, response.statusText, data);
		}

		return data as T;
	} catch (err) {
		if (options.token?.isCancellationRequested) {
			throw new vscode.CancellationError();
		}

		throw err;
	} finally {
		cancellation?.dispose();
	}
}

function safeParse(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}
