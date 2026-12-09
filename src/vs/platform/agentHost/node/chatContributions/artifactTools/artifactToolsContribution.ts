/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { AgentHostArtifactIntegrationsConfigKey, AgentHostArtifactToolsConfigKey, platformRootSchema } from '../../../common/agentHostSchema.js';
import { createChatMementoKey, type IAgentHostChatContribution, type IAgentHostChatContributionContext, type IHydrationContext, type IOutgoingTurn, type ISendContribution } from '../../../common/agentHostChatContributionsService.js';
import type { MaterializedTurn } from '../../../common/state/sessionState.js';
import { IAgentConfigurationService } from '../../agentConfigurationService.js';
import { IAgentHostArtifactIntegrationDirectory } from '../../artifactIntegrations/agentHostArtifactIntegrationDirectory.js';
import { createArtifactIntegrationsInstruction } from '../../shared/artifactIntegrationServerTools.js';

const artifactToolsFirstTurnSeenMemento = createChatMementoKey<boolean>('firstTurnSeen', () => false);

/** Adds artifact-tool guidance, including the kinds of artifacts integrations support, to the first turn when artifact tools are enabled. */
export class ArtifactToolsContribution extends Disposable implements IAgentHostChatContribution {

	static readonly id = 'artifactTools';
	readonly order = 200;

	constructor(
		protected readonly _context: IAgentHostChatContributionContext,
		@IAgentConfigurationService private readonly _agentConfigService: IAgentConfigurationService,
		@IAgentHostArtifactIntegrationDirectory private readonly _integrationDirectory: IAgentHostArtifactIntegrationDirectory,
	) {
		super();
	}

	onOutgoingTurn(turn: IOutgoingTurn): ISendContribution | undefined {
		if (!this._agentConfigService.getRootValue(platformRootSchema, AgentHostArtifactToolsConfigKey)
			|| !this._agentConfigService.getRootValue(platformRootSchema, AgentHostArtifactIntegrationsConfigKey)) {
			return undefined;
		}
		const firstTurnSeen = this._context.memento(artifactToolsFirstTurnSeenMemento, turn.chat);
		if (firstTurnSeen.get()) {
			return undefined;
		}
		firstTurnSeen.set(true, undefined);
		const integrations = createArtifactIntegrationsInstruction(this._integrationDirectory.integrations.get());
		return integrations ? { instructions: [integrations] } : undefined;
	}

	onHydrateTurns(context: IHydrationContext, turns: readonly MaterializedTurn[]): readonly MaterializedTurn[] {
		if (turns.length > 0) {
			this._context.memento(artifactToolsFirstTurnSeenMemento, context.chat).set(true, undefined);
		}
		return turns;
	}
}
