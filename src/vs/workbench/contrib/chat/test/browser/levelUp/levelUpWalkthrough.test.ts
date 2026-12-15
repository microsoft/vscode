/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService, TestExperimentConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { openLevelUpInsteadOfWalkthrough } from '../../../browser/levelUp/levelUpWalkthrough.js';
import { getLevelUpWalkthroughLevels } from '../../../common/levelUp/levelUpGroupings.js';

suite('Level Up walkthrough', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function open(walkthroughId: string, options: { enabled: boolean; chatEnabled?: boolean }) {
		const telemetryService = new TestExperimentTriggerTelemetryService();
		const executed: unknown[][] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ITelemetryService, telemetryService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ chat: { levelUp: { enabled: options.enabled } } }));
		instantiationService.stub(IContextKeyService, new class extends mock<IContextKeyService>() {
			override contextMatchesRules() { return options.chatEnabled ?? true; }
		}());
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<R>(id: string, ...args: unknown[]): Promise<R> {
				executed.push([id, ...args]);
				return undefined as R;
			}
		}());
		const opened = instantiationService.invokeFunction(accessor => openLevelUpInsteadOfWalkthrough(accessor, walkthroughId));
		return { opened, triggers: telemetryService.triggers, executed };
	}

	test('opens Level Up instead of the Copilot walkthrough when enabled, after the experiment trigger in every arm', () => {
		const copilotWalkthrough = 'GitHub.copilot-chat#copilotWelcome';

		assert.deepStrictEqual({
			treatment: open(copilotWalkthrough, { enabled: true }),
			control: open(copilotWalkthrough, { enabled: false }),
			chatDisabled: open(copilotWalkthrough, { enabled: true, chatEnabled: false }),
			otherWalkthrough: open('Setup', { enabled: true }),
		}, {
			treatment: { opened: true, triggers: ['config.chat.levelUp.enabled'], executed: [['workbench.action.chat.openLevelUp', { source: 'copilotWalkthrough' }]] },
			control: { opened: false, triggers: ['config.chat.levelUp.enabled'], executed: [] },
			chatDisabled: { opened: false, triggers: ['config.chat.levelUp.enabled'], executed: [] },
			otherWalkthrough: { opened: false, triggers: [], executed: [] },
		});
	});

	test('labels its card with the groups that an experiment assigns, after the trigger in every arm', () => {
		const levels = (assigned: Record<string, unknown>, userSettings?: Record<string, unknown>) => {
			const telemetryService = new TestExperimentTriggerTelemetryService();
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(ITelemetryService, telemetryService);
			instantiationService.stub(IConfigurationService, new TestExperimentConfigurationService(assigned, userSettings));
			return { labels: instantiationService.invokeFunction(getLevelUpWalkthroughLevels), triggers: telemetryService.triggers };
		};

		assert.deepStrictEqual({
			level: levels({}),
			goal: levels({ 'chat.levelUp.grouping': 'goal' }),
			// The experiment can't change what users see who chose a grouping themselves
			userStage: levels({ 'chat.levelUp.grouping': 'goal' }, { 'chat.levelUp.grouping': 'stage' }),
			unknown: levels({ 'chat.levelUp.grouping': 'alphabetical' }),
		}, {
			level: { labels: ['Beginner', 'Intermediate', 'Advanced'], triggers: ['config.chat.levelUp.grouping'] },
			goal: { labels: ['Stay in Control', 'Customize Your Agent', 'Work in Parallel', 'Automate Your Work'], triggers: ['config.chat.levelUp.grouping'] },
			userStage: { labels: ['Quick Wins', 'Make It Yours', 'Scale Up'], triggers: [] },
			unknown: { labels: ['Beginner', 'Intermediate', 'Advanced'], triggers: ['config.chat.levelUp.grouping'] },
		});
	});
});
