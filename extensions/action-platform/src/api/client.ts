/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as vscode from 'vscode';
import { getOrganization } from '../config';
import { ApiError, NotSignedInError } from './errors';
import { HttpOptions, httpRequest } from './http';
import { Job, Me } from './types';

export interface Credentials {
	readonly sessionId: string;
	readonly server: string;
	readonly accessToken: string;
}

export interface CredentialSource {
	current(): Promise<Credentials | undefined>;
	unauthorized(sessionId: string): Promise<void>;
}

type RequestOptions = Omit<HttpOptions, 'accessToken' | 'organization'>;

const JOB_POLL_MS = 2000;

export class ActionPlatformClient {

	constructor(private readonly credentials: CredentialSource) { }

	async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
		const creds = await this.credentials.current();

		if (!creds) {
			throw new NotSignedInError();
		}

		try {
			return await httpRequest<T>(creds.server, path, { ...options, accessToken: creds.accessToken, organization: getOrganization() });
		} catch (err) {
			if (err instanceof ApiError && err.isUnauthorized) {
				await this.credentials.unauthorized(creds.sessionId);
			}

			throw err;
		}
	}

	me(token?: vscode.CancellationToken): Promise<Me> {
		return this.request<Me>('/api/v1/me', { token });
	}

	job(id: string, token?: vscode.CancellationToken): Promise<Job> {
		return this.request<Job>(`/api/v1/jobs/${enc(id)}`, { token });
	}

	async waitForJob(id: string, token?: vscode.CancellationToken, onUpdate?: (job: Job) => void): Promise<Job> {
		for (; ;) {
			const job = await this.job(id, token);
			onUpdate?.(job);

			if (job.status === 'done' || job.status === 'failed') {
				return job;
			}

			await delay(JOB_POLL_MS, token);
		}
	}
}

export function delay(ms: number, token?: vscode.CancellationToken): Promise<void> {
	return new Promise((resolve, reject) => {
		if (token?.isCancellationRequested) {
			reject(new vscode.CancellationError());

			return;
		}

		const timer = setTimeout(() => {
			listener?.dispose();
			resolve();
		}, ms);
		const listener = token?.onCancellationRequested(() => {
			clearTimeout(timer);
			listener?.dispose();
			reject(new vscode.CancellationError());
		});
	});
}

function enc(value: string): string {
	return encodeURIComponent(value);
}
