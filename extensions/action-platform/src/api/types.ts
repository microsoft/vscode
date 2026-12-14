/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
export interface Named {
	readonly id: string;
	readonly name: string;
}

export interface OrganizationRef extends Named {
	readonly slug: string;
}

export interface AppRef extends Named {
	readonly registry_id: string;
}

export interface Me {
	readonly user: { readonly id: string; readonly name?: string | null; readonly email?: string | null };
	readonly organization: OrganizationRef | null;
	readonly organizations: OrganizationRef[] | null;
	readonly role: string | null;
	readonly role_label: string | null;
	readonly scope: string[] | null;
	readonly permissions: Record<string, boolean>;
	readonly token: string | null;
	readonly project: Named | null;
	readonly app: AppRef | null;
}

export interface DeviceCode {
	readonly device_code: string;
	readonly user_code: string;
	readonly verification_uri: string;
	readonly verification_uri_complete: string;
	readonly expires_in: number;
	readonly interval: number;
}

export interface DeviceToken {
	readonly access_token: string;
	readonly token_type?: string;
	readonly scope: string;
	readonly expires_in: number;
}

export interface TokenIssued {
	readonly id: string;
	readonly token: string;
	readonly token_type?: string;
	readonly scope: string[];
	readonly expires_at: string;
	readonly organization: OrganizationRef | null;
	readonly project: Named | null;
	readonly app: AppRef | null;
}

export type JobStatus = 'queued' | 'running' | 'done' | 'failed';

export interface Job {
	readonly id: string;
	readonly kind: string;
	readonly status: JobStatus;
	readonly attempts: number;
	readonly no_worker?: boolean;
	readonly result?: unknown;
	readonly error: string | null;
	readonly finished_at: string | null;
}
