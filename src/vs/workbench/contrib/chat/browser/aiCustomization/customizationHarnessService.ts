/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import {
	CustomizationHarnessServiceBase,
	ICustomizationHarnessService,
	createVSCodeHarnessDescriptor,

} from '../../common/customizationHarnessService.js';
import { IPromptsService } from '../../common/promptSyntax/service/promptsService.js';
import { SessionType } from '../../common/chatSessionsService.js';
import { URI } from '../../../../../base/common/uri.js';
import { IActiveChatSessionService } from '../../common/activeChatSessionService.js';
import '../activeChatSessionService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { LocalCustomizationHarness } from './localCustomizationHarness.js';

/**
 * Core implementation of the customization harness service.
 *
 * Only the Local harness is registered statically. All other harnesses
 * (e.g. Copilot CLI) are contributed by extensions via the provider API.
 */
export class CustomizationHarnessService extends CustomizationHarnessServiceBase {

	private readonly _localHarness: LocalCustomizationHarness;

	constructor(
		@IPromptsService promptsService: IPromptsService,
		@IActiveChatSessionService activeChatSessionService: IActiveChatSessionService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		const localHarness = instantiationService.createInstance(LocalCustomizationHarness);
		super(
			[{ ...createVSCodeHarnessDescriptor(), operations: localHarness }],
			SessionType.Local,
			promptsService,
			activeChatSessionService.activeContext,
		);
		this._localHarness = localHarness;
	}

	override dispose(): void {
		this._localHarness.dispose();
		super.dispose();
	}

	override getSessionResourceForHarness(harnessId: string): URI {
		// const lastUsedSession = this.agentSessionsService.model.sessions
		// 	.filter(session => session.providerType === harnessId)
		// 	.sort((a, b) => (b.timing.lastRequestEnded ?? b.timing.created) - (a.timing.lastRequestEnded ?? a.timing.created))
		// 	.at(0);

		// if (lastUsedSession) {
		// 	return lastUsedSession.resource;
		// }

		return super.getSessionResourceForHarness(harnessId);
	}
}

registerSingleton(ICustomizationHarnessService, CustomizationHarnessService, InstantiationType.Delayed);
