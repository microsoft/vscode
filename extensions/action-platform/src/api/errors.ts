/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
export class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly code?: string,
		readonly body?: unknown
	) {
		super(message);
		this.name = 'ApiError';
	}

	get isUnauthorized(): boolean {
		return this.status === 401;
	}

	static from(status: number, statusText: string, body: unknown): ApiError {
		const payload = isRecord(body) ? body : {};
		const detail = payload.detail;
		let code = typeof payload.error === 'string' ? payload.error : undefined;
		let message: string | undefined;

		if (!code && isRecord(detail) && typeof detail.code === 'string') {
			code = detail.code;
		}

		if (typeof detail === 'string') {
			message = detail;
		} else if (isRecord(detail) && typeof detail.detail === 'string') {
			message = detail.detail;
		} else if (typeof payload.error_description === 'string') {
			message = payload.error_description;
		}

		return new ApiError(status, message ?? code ?? (statusText || `HTTP ${status}`), code, body);
	}
}

export class NotSignedInError extends Error {
	constructor() {
		super('Not signed in to Action Platform.');
		this.name = 'NotSignedInError';
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}
