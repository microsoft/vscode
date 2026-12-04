/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { AgentsModeActive } from '../../browser/agentSessions/agentsModeActions.js';
import { AgentsModeContribution } from '../../electron-browser/agentSessions/agentsModeContribution.js';

suite('Agents mode contribution', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('follows the mode in its context key and leaves the layout alone as the window enters and leaves the mode', () => {
		const configuration = new TestConfigurationService();
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const context = disposables.add(new ContextKeyService(configuration));
		const onDidChange = disposables.add(new Emitter<boolean>());
		const agentsModeService: Partial<IAgentsModeService> = { isSupported: true, isActive: false, onDidChange: onDidChange.event };
		// Strict: the contribution gets no other service, such as the layout service, so it can't change the layout
		const instantiation = disposables.add(new TestInstantiationService(undefined, true));
		instantiation.stub(IContextKeyService, context);
		instantiation.stub(IAgentsModeService, agentsModeService);

		disposables.add(instantiation.createInstance(AgentsModeContribution));
		const states = [context.getContextKeyValue<boolean>(AgentsModeActive.key)];
		for (const active of [true, false]) {
			onDidChange.fire(active);
			states.push(context.getContextKeyValue<boolean>(AgentsModeActive.key));
		}

		assert.deepStrictEqual(states, [false, true, false]);
	});
});
