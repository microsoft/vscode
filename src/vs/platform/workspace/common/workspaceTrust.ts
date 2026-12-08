/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { IDisposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

export enum WorkspaceTrustScope {
	Local = 0,
	Remote = 1
}

export interface WorkspaceTrustRequestButton {
	readonly label: string;
	readonly type: 'ContinueWithTrust' | 'ContinueWithoutTrust' | 'Manage' | 'Cancel';
}

export interface ResourceTrustRequestOptions {
	readonly uri: URI;
	/**
	 * All the resources to trust together, `uri` among them. Those not yet trusted are asked for in one request and
	 * trusted or not together.
	 */
	readonly uris?: readonly URI[];
	/**
	 * The saved workspace file the resources are in. As an editor window trusts a workspace, it is trusted together
	 * with them, but it is not one of them: a request shows it as the workspace, not as a folder.
	 */
	readonly workspaceFile?: URI;
	readonly message?: string;
	/** The message for when several of {@link uris} are asked for, as those already trusted are not. */
	readonly pluralMessage?: string;
	/** Label of the remote agent environment hosting the resource, when it is not on this computer. */
	readonly remoteHostLabel?: string;
}

export interface WorkspaceTrustRequestOptions {
	readonly buttons?: WorkspaceTrustRequestButton[];
	readonly message?: string;
}

export const IWorkspaceTrustEnablementService = createDecorator<IWorkspaceTrustEnablementService>('workspaceTrustEnablementService');

export interface IWorkspaceTrustEnablementService {
	readonly _serviceBrand: undefined;

	isWorkspaceTrustEnabled(): boolean;
}

export interface IWorkspaceTrustAuthorityMapping {
	readonly scheme: string;
	readonly authority: string;
	readonly targetScheme: string;
	readonly targetAuthority: string;
	/**
	 * Additional authorities under {@link targetScheme} that identify the same remote
	 * host (for example a Dev Tunnel's `<tunnelId>.<clusterId>` alongside its label,
	 * or an SSH authority with/without explicit default port 22). Checked when reading
	 * or revoking trust; newly granted trust is persisted under {@link targetAuthority}.
	 */
	readonly alternateTargetAuthorities?: readonly string[];
}

export const IWorkspaceTrustManagementService = createDecorator<IWorkspaceTrustManagementService>('workspaceTrustManagementService');

export interface IWorkspaceTrustManagementService {
	readonly _serviceBrand: undefined;

	readonly onDidChangeTrust: Event<boolean>;
	readonly onDidChangeTrustedFolders: Event<void>;

	readonly workspaceResolved: Promise<void>;
	readonly workspaceTrustInitialized: Promise<void>;
	acceptsOutOfWorkspaceFiles: boolean;

	isWorkspaceTrusted(): boolean;
	isWorkspaceTrustForced(): boolean;

	canSetParentFolderTrust(): boolean;
	setParentFolderTrust(trusted: boolean): Promise<void>;

	canSetWorkspaceTrust(): boolean;
	setWorkspaceTrust(trusted: boolean): Promise<void>;

	isWorkspaceTrustSourceResolved(): boolean;
	resolveWorkspaceTrust(): Promise<void>;

	/** Rechecks changed source providers, returning untrusted if no stable source can be verified. */
	getUriTrustInfo(uri: URI): Promise<IWorkspaceTrustUriInfo>;
	/** Uses saved virtual identities directly; rejects if a required source provider changes before updating approvals. */
	setUrisTrust(uri: URI[], trusted: boolean): Promise<void>;

	/** Automatically trusts an exact scheme and authority for the registration's lifetime, without persisting user trust. */
	registerTrustedAuthority(scheme: string, authority: string): IDisposable;

	/**
	 * Shares Workspace Trust between an exact `(scheme, authority)` and `(targetScheme, targetAuthority)`
	 * (plus any {@link IWorkspaceTrustAuthorityMapping.alternateTargetAuthorities}) for the registration's lifetime.
	 * Legacy trust persisted directly under `(scheme, authority)` stays honored and is cleared on revocation.
	 */
	registerTrustAuthorityMapping(mapping: IWorkspaceTrustAuthorityMapping): IDisposable;

	getTrustedUris(): URI[];
	/** Preserves unchanged approvals; rejects if a newly resolved source's provider changes before persistence. */
	setTrustedUris(uris: URI[]): Promise<void>;

	addWorkspaceTrustTransitionParticipant(participant: IWorkspaceTrustTransitionParticipant): IDisposable;
}

export const enum WorkspaceTrustUriResponse {
	Open = 1,
	OpenInNewWindow = 2,
	Cancel = 3
}

export const IWorkspaceTrustRequestService = createDecorator<IWorkspaceTrustRequestService>('workspaceTrustRequestService');

export interface IWorkspaceTrustRequestService {
	readonly _serviceBrand: undefined;

	readonly onDidInitiateOpenFilesTrustRequest: Event<void>;
	readonly onDidInitiateWorkspaceTrustRequest: Event<WorkspaceTrustRequestOptions | undefined>;
	readonly onDidInitiateWorkspaceTrustRequestOnStartup: Event<void>;
	readonly onDidInitiateResourcesTrustRequest: Event<ResourceTrustRequestOptions>;

	completeOpenFilesTrustRequest(result: WorkspaceTrustUriResponse, saveResponse?: boolean): Promise<void>;
	requestOpenFilesTrust(openFiles: URI[]): Promise<WorkspaceTrustUriResponse>;

	completeResourcesTrustRequest(uri: URI, result: WorkspaceTrustUriResponse): Promise<void>;
	requestResourcesTrust(options: ResourceTrustRequestOptions): Promise<boolean | undefined>;

	cancelWorkspaceTrustRequest(): void;
	completeWorkspaceTrustRequest(trusted?: boolean): Promise<void>;
	requestWorkspaceTrust(options?: WorkspaceTrustRequestOptions): Promise<boolean | undefined>;
	requestWorkspaceTrustOnStartup(): void;
}

export interface IWorkspaceTrustTransitionParticipant {
	participate(trusted: boolean): Promise<void>;
}

export interface IWorkspaceTrustUriInfo {
	uri: URI;
	trusted: boolean;
}

export interface IWorkspaceTrustInfo {
	uriTrustInfo: IWorkspaceTrustUriInfo[];
}
