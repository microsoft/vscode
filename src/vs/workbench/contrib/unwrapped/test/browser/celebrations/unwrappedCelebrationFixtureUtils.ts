/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../../base/browser/dom.js';
import { Event } from '../../../../../../base/common/event.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IFileDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, waitForFixtureDomCondition } from '../../../../../test/browser/componentFixtures/fixtureUtils.js';
import { ChatContextKeys } from '../../../../chat/common/actions/chatContextKeys.js';
import { configureChatPetFixtureFileRoot } from '../../../../../test/browser/componentFixtures/chat/chatPetFixtureUtils.js';
import { IUnwrappedExperienceDescriptor } from '../../../browser/celebrations/unwrappedCelebration.js';
import { UnwrappedCelebrationView } from '../../../browser/celebrations/unwrappedCelebrationView.js';
import { IUnwrappedHistory, IUnwrappedHistoryService } from '../../../browser/unwrappedHistory.js';
import { aggregateUnwrapped } from '../../../common/unwrapped.js';
import { createUnwrappedFixtureHistory, unwrappedFixtureAsOf, unwrappedFixtureYear } from '../unwrappedFixtureData.js';

export interface IUnwrappedCelebrationFixtureOptions {
	/** A named moment, settled and still. Leave out to start the celebration from the beginning. */
	readonly moment?: string;
	/** Plays with motion, following the explorer's Enable Animations toggle. */
	readonly motion?: boolean;
	/** Starts the way someone with reduced motion sees it. */
	readonly reduced?: boolean;
	readonly width?: number;
	readonly height?: number;
	readonly history?: IUnwrappedHistory;
}

const emptyHistory = (): IUnwrappedHistory => ({
	snapshot: aggregateUnwrapped([], unwrappedFixtureYear, unwrappedFixtureAsOf),
	github: undefined, blobby: { enabled: false, unlocked: 0, total: 12 }, sources: [], failedRecords: 0, unavailableSources: [],
});

/** Renders one celebration with the synthetic sample year, sized like an editor on a laptop. */
export async function renderUnwrappedCelebration(context: ComponentFixtureContext, descriptor: IUnwrappedExperienceDescriptor, options: IUnwrappedCelebrationFixtureOptions = {}): Promise<UnwrappedCelebrationView> {
	const { container, disposableStore, theme } = context;
	// Lets FileAccess resolve the logo in the explorer.
	configureChatPetFixtureFileRoot(disposableStore);
	const width = options.width ?? 1280;
	const height = options.height ?? 800;
	container.style.width = `${width}px`;
	container.style.height = `${height}px`;
	container.classList.add('monaco-workbench', 'monaco-enable-motion');
	const history = options.history ?? createUnwrappedFixtureHistory();
	const services = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: reg => {
			if (options.motion) {
				reg.defineInstance(IAccessibilityService, new class extends TestAccessibilityService {
					override onDidChangeReducedMotion = Event.signal(context.onDidChangeEnableAnimations);
					override isMotionReduced() { return container.classList.contains('disable-animations') || container.classList.contains('monaco-reduce-motion'); }
				});
			} else if (options.reduced) {
				reg.defineInstance(IAccessibilityService, new class extends TestAccessibilityService {
					override isMotionReduced() { return true; }
				});
			}
			reg.defineInstance(IUnwrappedHistoryService, {
				_serviceBrand: undefined,
				read: () => Promise.resolve(history),
			});
			reg.defineInstance(IFileService, new class extends mock<IFileService>() { });
			reg.defineInstance(IFileDialogService, new class extends mock<IFileDialogService>() {
				override async showSaveDialog() { return undefined; }
			});
		},
	});
	const contextKeyService = disposableStore.add(services.createInstance(ContextKeyService));
	ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
	services.stub(IContextKeyService, contextKeyService);
	const view = disposableStore.add(services.createInstance(UnwrappedCelebrationView, descriptor));
	view.render(container);
	view.layout(width, height);
	if (options.motion) {
		// Capture scripts turn motion on, then ask for a fresh start with this event.
		disposableStore.add(DOM.addDisposableListener(container, 'unwrapped-restart', () => view.restart()));
	}
	await waitForFixtureDomCondition(container, () => container.querySelector('.unwrapped-celebration')?.getAttribute('aria-busy') === 'false', disposableStore);
	if (options.moment && !view.showMoment(options.moment)) {
		throw new Error(`Expected celebration moment ${options.moment} is missing`);
	}
	return view;
}

const highContrast = { additionalThemes: ['darkHighContrast', 'lightHighContrast'] } as const;

function capitalize(value: string): string {
	return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * The standard fixtures for a celebration: Live plays with motion; one still per moment (also in both high contrast
 * themes); Reduced starts the way someone with reduced motion sees it; Small, EditorOnly and Empty cover the edges.
 */
export function unwrappedCelebrationFixtures(descriptor: IUnwrappedExperienceDescriptor, moments: readonly string[]): Record<string, ReturnType<typeof defineComponentFixture>> {
	const finale = moments[moments.length - 1];
	const fixtures: Record<string, ReturnType<typeof defineComponentFixture>> = {
		Live: defineComponentFixture({ labels: { kind: 'animated' }, virtualTime: { enabled: false }, render: context => renderUnwrappedCelebration(context, descriptor, { motion: true }).then(() => { }) }),
		Reduced: defineComponentFixture({ ...highContrast, render: context => renderUnwrappedCelebration(context, descriptor, { reduced: true }).then(() => { }) }),
	};
	for (const moment of moments) {
		fixtures[`Moment${capitalize(moment)}`] = defineComponentFixture({ ...highContrast, render: context => renderUnwrappedCelebration(context, descriptor, { moment }).then(() => { }) });
	}
	fixtures.Small = defineComponentFixture({ render: context => renderUnwrappedCelebration(context, descriptor, { moment: finale, width: 480, height: 640 }).then(() => { }) });
	fixtures.EditorOnly = defineComponentFixture({ render: context => renderUnwrappedCelebration(context, descriptor, { moment: finale, history: createUnwrappedFixtureHistory({ withoutChat: true }) }).then(() => { }) });
	fixtures.Empty = defineComponentFixture({ render: context => renderUnwrappedCelebration(context, descriptor, { history: emptyHistory() }).then(() => { }) });
	return fixtures;
}
