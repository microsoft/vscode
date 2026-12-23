/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { IObservable } from '../../../../../base/common/observable.js';
import { ChatAIDisabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { SyncDescriptor0 } from '../../../../../platform/instantiation/common/descriptors.js';
import { mcpAccessConfig, McpAccessValue } from '../../../../../platform/mcp/common/mcpManagement.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';

export function observableMcpAccess(configurationService: IConfigurationService): IObservable<McpAccessValue> {
	const aiDisabled = observableConfigValue(ChatAIDisabledSettingId, false, configurationService);
	const access = observableConfigValue(mcpAccessConfig, McpAccessValue.All, configurationService);
	return aiDisabled.map((disabled, reader) => disabled ? McpAccessValue.None : access.read(reader));
}

export interface IMcpDiscovery extends IDisposable {
	readonly fromGallery: boolean;
	start(): void;
}

class McpDiscoveryRegistry {
	private readonly _discovery: SyncDescriptor0<IMcpDiscovery>[] = [];

	register(discovery: SyncDescriptor0<IMcpDiscovery>): void {
		this._discovery.push(discovery);
	}

	getAll(): readonly SyncDescriptor0<IMcpDiscovery>[] {
		return this._discovery;
	}
}

export const mcpDiscoveryRegistry = new McpDiscoveryRegistry();



