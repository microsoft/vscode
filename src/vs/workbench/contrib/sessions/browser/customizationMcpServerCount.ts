/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { derived, IObservable, observableSignalFromEvent, waitForState } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IAgentHostCustomizationService } from '../../chat/browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { getEffectiveMcpServerCount } from '../../chat/browser/aiCustomization/mcpServerCount.js';
import { ICustomizationHarnessService } from '../../chat/common/customizationHarnessService.js';
import { IMcpService } from '../../mcp/common/mcpTypes.js';

export const IAICustomizationMcpServerCountService = createDecorator<IAICustomizationMcpServerCountService>('aiCustomizationMcpServerCountService');

export interface IAICustomizationMcpServerCountService {
	readonly _serviceBrand: undefined;
	readonly count: IObservable<number>;
	whenSessionLoaded(sessionResource: URI, token: CancellationToken): Promise<void>;
}

export class AICustomizationMcpServerCountService extends Disposable implements IAICustomizationMcpServerCountService {
	declare readonly _serviceBrand: undefined;

	private readonly agentHostCustomizationsChanged: IObservable<void>;
	readonly count: IObservable<number>;

	constructor(
		@IMcpService private readonly mcpService: IMcpService,
		@IAgentHostCustomizationService private readonly agentHostCustomizationService: IAgentHostCustomizationService,
		@ICustomizationHarnessService private readonly customizationHarnessService: ICustomizationHarnessService,
	) {
		super();
		this.agentHostCustomizationsChanged = observableSignalFromEvent(this, this.agentHostCustomizationService.onDidChangeCustomizations);
		this.count = derived(this, reader => {
			this.agentHostCustomizationsChanged.read(reader);
			this.customizationHarnessService.activeHarness.read(reader);
			this.customizationHarnessService.availableHarnesses.read(reader);
			const sessionResource = this.customizationHarnessService.activeSessionResource.read(reader);
			return getEffectiveMcpServerCount(
				this.mcpService.servers.read(reader),
				this.agentHostCustomizationService.getMcpServers(sessionResource),
				reader,
				this.customizationHarnessService.getActiveDescriptor().hiddenMcpServerCollectionIds,
			);
		});
	}

	async whenSessionLoaded(sessionResource: URI, token: CancellationToken): Promise<void> {
		const snapshot = this.agentHostCustomizationService.observeCustomizationSnapshot?.(sessionResource);
		if (snapshot) {
			await waitForState(snapshot, Boolean, undefined, token);
		} else {
			await this.agentHostCustomizationService.whenCustomizationsReady(sessionResource, token);
		}
	}
}
