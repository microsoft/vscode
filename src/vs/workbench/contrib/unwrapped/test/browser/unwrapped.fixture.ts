/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mock } from '../../../../../base/test/common/mock.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IChatPetService } from '../../../../../workbench/contrib/chat/browser/chatPetService.js';
import { ChatPetColor } from '../../../../../workbench/contrib/chat/browser/chatPetColors.js';
import { IChatPetWidgetService } from '../../../../../workbench/contrib/chat/browser/widget/chatPetWidgetService.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, waitForFixtureDomCondition } from '../../../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { configureChatPetFixtureFileRoot } from '../../../../test/browser/componentFixtures/chat/chatPetFixtureUtils.js';
import { IUnwrappedHistoryService } from '../../browser/unwrappedHistory.js';
import { UnwrappedView } from '../../browser/unwrappedView.js';
import { aggregateUnwrapped, IUnwrappedTurn } from '../../common/unwrapped.js';

const start = new Date(2026, 3, 10, 12).getTime();
const asOf = new Date(2026, 11, 3, 12).getTime();
const turns: readonly IUnwrappedTurn[] = Array.from({ length: 42 }, (_, index) => ({
	id: String(index), session: `fixture-session-${index % 4}`, harness: index % 2 ? 'Copilot' : 'Claude',
	startedAt: start + index * 3_600_000, endedAt: start + index * 3_600_000 + 900_000, duration: 900_000, completed: true,
	model: { id: 'fixture', attribution: 'reported', displayName: 'Fixture model with a deliberately long historical display label' },
	tokens: [{ model: 'fixture', inputTokens: 123_456, outputTokens: 12_345, cachedTokens: 100_000 }],
	skills: ['Fixture test skill'], mcpServers: [{ name: 'Fixture MCP server' }],
}));

async function renderUnwrapped(context: ComponentFixtureContext, options: { empty?: boolean; partial?: boolean; summary?: boolean; model?: boolean; narrow?: boolean; focus?: boolean; focusRestored?: boolean }): Promise<void> {
	const { container, disposableStore, theme } = context;
	configureChatPetFixtureFileRoot(disposableStore);
	container.style.width = options.narrow ? '340px' : '1000px';
	container.classList.add('monaco-workbench');
	const snapshot = aggregateUnwrapped(options.empty ? [] : options.partial ? turns.slice(0, 1).map(turn => ({ ...turn, tokens: undefined, endedAt: undefined, duration: undefined, skills: undefined, mcpServers: undefined })) : turns, 2026, asOf);
	const services = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: reg => {
			reg.defineInstance(IUnwrappedHistoryService, {
				_serviceBrand: undefined,
				read: async () => ({ snapshot, github: undefined, blobby: { enabled: false, unlocked: 3, total: 12 }, sources: ['Fixture local history'], failedRecords: options.partial ? 1 : 0, unavailableSources: ['Fixture unavailable harness'] }),
			});
			reg.defineInstance(IChatPetService, new class extends mock<IChatPetService>() {
				override enabled = constObservable(false);
				override color = constObservable<ChatPetColor>('stable');
				override toggle() { return true; }
			});
			reg.defineInstance(IChatPetWidgetService, {
				_serviceBrand: undefined,
				register: () => ({ active: constObservable(false), dispose: () => { } }),
				getFocusedJumpGame: () => undefined,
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
	const view = disposableStore.add(services.createInstance(UnwrappedView));
	view.render(container);
	await waitForFixtureDomCondition(container, () => !!container.querySelector('h2'), disposableStore);
	const chapters = container.querySelectorAll<HTMLElement>('.unwrapped-chapters .monaco-button');
	if (options.summary || options.model) {
		const target = options.summary ? chapters.item(chapters.length - 1) : [...chapters].find(button => button.textContent === 'Model Rotation');
		if (!target) {
			throw new Error('Expected recap chapter is missing');
		}
		target.click();
	}
	if (options.summary) {
		if (!container.querySelector('.unwrapped-export')) {
			throw new Error('Expected summary dashboard is missing');
		}
	}
	if (options.focus) {
		const target = chapters.item(0);
		context.focus({ focus: () => target.focus() });
	}
	if (options.focusRestored) {
		const blobby = [...chapters].find(button => button.textContent?.startsWith('Blobby'));
		if (!blobby) {
			throw new Error('Expected Blobby chapter is missing');
		}
		blobby.click();
		const action = container.querySelector<HTMLElement>('.unwrapped-chapter-action .monaco-button');
		const heading = container.querySelector<HTMLElement>('.unwrapped-story-title');
		if (!action || !heading) {
			throw new Error('Expected Blobby action and chapter heading are missing');
		}
		context.focus({ focus: () => action.focus() });
		action.click();
		if (container.ownerDocument.activeElement !== heading) {
			throw new Error('Enabling Blobby did not restore focus to the chapter heading');
		}
	}
}

const highContrast = { additionalThemes: ['darkHighContrast', 'lightHighContrast'] } as const;

export default defineThemedFixtureGroup({ path: 'sessions/unwrapped/' }, {
	Overview: defineComponentFixture({ ...highContrast, render: context => renderUnwrapped(context, {}) }),
	PartialHistory: defineComponentFixture({ render: context => renderUnwrapped(context, { partial: true }) }),
	Empty: defineComponentFixture({ render: context => renderUnwrapped(context, { empty: true }) }),
	LongModelLabel: defineComponentFixture({ render: context => renderUnwrapped(context, { model: true }) }),
	SummaryPreview: defineComponentFixture({ ...highContrast, render: context => renderUnwrapped(context, { summary: true }) }),
	Narrow: defineComponentFixture({ ...highContrast, render: context => renderUnwrapped(context, { narrow: true }) }),
	ChapterFocus: defineComponentFixture({ ...highContrast, render: context => renderUnwrapped(context, { focus: true }) }),
	FocusRestored: defineComponentFixture({ render: context => renderUnwrapped(context, { focusRestored: true }) }),
});
