/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

export interface IAuthenticationMcpUsage {
	mcpServerId: string;
	mcpServerName: string;
	lastUsed: number;
	scopes?: string[];
}

export const IAuthenticationMcpUsageService = createDecorator<IAuthenticationMcpUsageService>('IAuthenticationMcpUsageService');
export interface IAuthenticationMcpUsageService {
	readonly _serviceBrand: undefined;
	/**
	 * Reads the usages for an account
	 * @param providerId The id of the authentication provider to get usages for
	 * @param accountName The name of the account to get usages for
	 */
	readAccountUsages(providerId: string, accountName: string,): IAuthenticationMcpUsage[];
	/**
	 * Adds a usage for an account
	 * @param providerId The id of the authentication provider to get usages for
	 * @param accountName The name of the account to get usages for
	 * @param mcpServerId The id of the MCP server to add a usage for
	 * @param mcpServerName The name of the MCP server to add a usage for
	 */
	addAccountUsage(providerId: string, accountName: string, scopes: ReadonlyArray<string>, mcpServerId: string, mcpServerName: string): void;
}

export class AuthenticationMcpUsageService extends Disposable implements IAuthenticationMcpUsageService {
	_serviceBrand: undefined;

	constructor(
		@IStorageService private readonly _storageService: IStorageService,
	) {
		super();
	}

	readAccountUsages(providerId: string, accountName: string): IAuthenticationMcpUsage[] {
		const accountKey = `${providerId}-${accountName}-mcpserver-usages`;
		const storedUsages = this._storageService.get(accountKey, StorageScope.APPLICATION);
		let usages: IAuthenticationMcpUsage[] = [];
		if (storedUsages) {
			try {
				usages = JSON.parse(storedUsages);
			} catch (e) {
				// ignore
			}
		}

		return usages;
	}

	addAccountUsage(providerId: string, accountName: string, scopes: string[], mcpServerId: string, mcpServerName: string): void {
		const accountKey = `${providerId}-${accountName}-mcpserver-usages`;
		const usages = this.readAccountUsages(providerId, accountName);

		const existingUsageIndex = usages.findIndex(usage => usage.mcpServerId === mcpServerId);
		if (existingUsageIndex > -1) {
			usages.splice(existingUsageIndex, 1, {
				mcpServerId,
				mcpServerName,
				scopes,
				lastUsed: Date.now()
			});
		} else {
			usages.push({
				mcpServerId,
				mcpServerName,
				scopes,
				lastUsed: Date.now()
			});
		}

		this._storageService.store(accountKey, JSON.stringify(usages), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}
}

registerSingleton(IAuthenticationMcpUsageService, AuthenticationMcpUsageService, InstantiationType.Delayed);
