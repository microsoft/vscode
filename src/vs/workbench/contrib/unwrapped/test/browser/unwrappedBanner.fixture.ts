/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { configureChatPetFixtureFileRoot } from '../../../../test/browser/componentFixtures/chat/chatPetFixtureUtils.js';
import { createEditorServices, defineComponentFixture, defineThemedFixtureGroup, waitForFixtureDomCondition } from '../../../../test/browser/componentFixtures/fixtureUtils.js';
import { OPEN_UNWRAPPED_COMMAND_ID, UnwrappedBanner } from '../../browser/unwrappedCard.js';

function banner(width: number) {
	return defineComponentFixture({
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		labels: { kind: 'animated' },
		virtualTime: { enabled: false },
		render: async ({ container, disposableStore, theme, onDidChangeEnableAnimations }) => {
			configureChatPetFixtureFileRoot(disposableStore);
			container.style.width = `${width}px`;
			container.classList.add('monaco-workbench');
			const services = createEditorServices(disposableStore, {
				colorTheme: theme,
				additionalServices: reg => {
					reg.defineInstance(IWorkbenchLayoutService, new class extends mock<IWorkbenchLayoutService>() {
						override getContainer() { return container; }
					});
					reg.defineInstance(IAccessibilityService, new class extends TestAccessibilityService {
						override onDidChangeReducedMotion = Event.signal(onDidChangeEnableAnimations);
						override isMotionReduced() { return container.classList.contains('disable-animations') || container.classList.contains('monaco-reduce-motion'); }
					});
				},
			});
			const card = disposableStore.add(services.createInstance(UnwrappedBanner, container, OPEN_UNWRAPPED_COMMAND_ID));
			await waitForFixtureDomCondition(card.element, () => Number(card.element.firstElementChild?.getAttribute('width')) > 0, disposableStore);
		},
	});
}

export default defineThemedFixtureGroup({ path: 'sessions/unwrapped/' }, {
	Chat: banner(380),
	Narrow: banner(216),
	Agents: banner(800),
});
