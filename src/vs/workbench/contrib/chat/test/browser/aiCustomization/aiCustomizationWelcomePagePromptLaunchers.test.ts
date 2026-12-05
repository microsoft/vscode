/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { PromptLaunchersAICustomizationWelcomePage } from '../../../browser/aiCustomization/aiCustomizationWelcomePagePromptLaunchers.js';
import { ICustomizationMigrationCategorySummary, IWelcomePageCallbacks } from '../../../browser/aiCustomization/aiCustomizationWelcomePage.js';
import { CustomizationMigrationCategoryId } from '../../../browser/aiCustomization/customizationMigrationCategories.js';
import { IAICustomizationWorkspaceService } from '../../../common/aiCustomizationWorkspaceService.js';
import { AICustomizationManagementSection } from '../../../browser/aiCustomization/aiCustomizationManagement.js';

suite('aiCustomizationWelcomePagePromptLaunchers', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('welcome submission delegates harness selection without inserting init', () => {
		const parent = document.createElement('div');
		document.body.appendChild(parent);
		store.add(toDisposable(() => parent.remove()));
		const calls: { query: string; options: Parameters<IWelcomePageCallbacks['prefillChat']>[1] }[] = [];
		const page = store.add(new PromptLaunchersAICustomizationWelcomePage(
			parent,
			{ showGettingStartedBanner: true },
			new class extends mock<IWelcomePageCallbacks>() {
				override prefillChat(query: string, options?: Parameters<IWelcomePageCallbacks['prefillChat']>[1]): void {
					calls.push({ query, options });
				}
			}(),
			new class extends mock<ICommandService>() { }(),
			new class extends mock<IAICustomizationWorkspaceService>() {
				override readonly isSessionsWindow = false;
				override readonly managementSections = [];
			}(),
			new class extends mock<IHoverService>() {
				override setupManagedHover(): ReturnType<IHoverService['setupManagedHover']> {
					return new class extends mock<ReturnType<IHoverService['setupManagedHover']>>() {
						override dispose(): void { }
					}();
				}
			}(),
			'Copilot',
		));
		const input = page.container.querySelector<HTMLInputElement>('.welcome-prompts-input')!;
		input.value = 'Prefer concise commits.';
		input.dispatchEvent(new mainWindow.Event('input'));
		page.container.querySelector<HTMLButtonElement>('.welcome-prompts-input-submit')!.click();
		assert.deepStrictEqual(calls, [{
			query: 'Prefer concise commits.',
			options: { isPartialQuery: false, newChat: true, generateCustomizations: true },
		}]);
	});

	test('Enter submits the welcome input, except while an IME is composing', () => {
		const parent = document.createElement('div');
		document.body.appendChild(parent);
		store.add(toDisposable(() => parent.remove()));
		const queries: string[] = [];
		const page = store.add(new PromptLaunchersAICustomizationWelcomePage(
			parent,
			{ showGettingStartedBanner: true },
			new class extends mock<IWelcomePageCallbacks>() {
				override prefillChat(query: string): void {
					queries.push(query);
				}
			}(),
			new class extends mock<ICommandService>() { }(),
			new class extends mock<IAICustomizationWorkspaceService>() {
				override readonly isSessionsWindow = false;
				override readonly managementSections = [];
			}(),
			new class extends mock<IHoverService>() {
				override setupManagedHover(): ReturnType<IHoverService['setupManagedHover']> {
					return new class extends mock<ReturnType<IHoverService['setupManagedHover']>>() {
						override dispose(): void { }
					}();
				}
			}(),
			'Copilot',
		));
		const input = page.container.querySelector<HTMLInputElement>('.welcome-prompts-input')!;
		const pressEnter = (init: KeyboardEventInit) => {
			const event = new mainWindow.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
			input.dispatchEvent(event);
			return event.defaultPrevented;
		};
		input.value = '커밋 메시지는 한국어로';
		input.dispatchEvent(new mainWindow.Event('input'));

		const composing = [pressEnter({ isComposing: true }), pressEnter({ keyCode: 229 })];
		const queriesWhileComposing = [...queries];
		const valueWhileComposing = input.value;
		const committed = pressEnter({});

		assert.deepStrictEqual({ composing, queriesWhileComposing, valueWhileComposing, committed, queries, value: input.value }, {
			composing: [false, false],
			queriesWhileComposing: [],
			valueWhileComposing: '커밋 메시지는 한국어로',
			committed: true,
			queries: ['커밋 메시지는 한국어로'],
			value: '',
		});
	});

	test('migration card has one native interactive target', () => {
		const parent = document.createElement('div');
		document.body.appendChild(parent);
		let reviewedMigrations = false;
		const callbacks: IWelcomePageCallbacks = {
			selectSection() { },
			selectSectionWithMarketplace() { },
			openMarketplaceItem() { },
			closeEditor() { },
			async createCustomization() { },
			reviewMigrations: () => reviewedMigrations = true,
			prefillChat() { },
		};
		const page = store.add(new PromptLaunchersAICustomizationWelcomePage(
			parent,
			{ showGettingStartedBanner: false },
			callbacks,
			{} as ICommandService,
			{ isSessionsWindow: true, managementSections: [] } as unknown as IAICustomizationWorkspaceService,
			{} as IHoverService,
			'Copilot',
		));
		const category: ICustomizationMigrationCategorySummary = {
			id: CustomizationMigrationCategoryId.UserData,
			label: 'VS Code Profile Customizations',
			description: 'Move customizations.',
			actionLabel: 'Migrate...',
			actionAriaLabel: 'Migrate User Data customizations',
			count: 1,
		};

		store.add(toDisposable(() => parent.remove()));
		page.setMigrationCategories([category]);
		const card = parent.querySelector<HTMLButtonElement>('.welcome-prompts-migration-card');
		parent.classList.add('ai-customization-management-editor');
		parent.style.setProperty('--vscode-inputValidation-warningForeground', 'rgb(1, 2, 3)');
		card?.click();
		page.focus();

		assert.deepStrictEqual({
			cardTagName: card?.tagName,
			buttonCount: card?.querySelectorAll('button').length,
			focusedCard: document.activeElement === card,
			actionColor: mainWindow.getComputedStyle(card!.querySelector('.welcome-prompts-card-action-label')!).color,
			reviewedMigrations,
		}, {
			cardTagName: 'BUTTON',
			buttonCount: 0,
			focusedCard: true,
			actionColor: 'rgb(1, 2, 3)',
			reviewedMigrations: true,
		});
	});

	test('category cards are single native navigation targets', () => {
		const parent = document.createElement('div');
		document.body.appendChild(parent);
		const selectedSections: AICustomizationManagementSection[] = [];
		const page = store.add(new PromptLaunchersAICustomizationWelcomePage(
			parent,
			{ showGettingStartedBanner: false },
			{
				selectSection: section => selectedSections.push(section),
				selectSectionWithMarketplace() { },
				openMarketplaceItem() { },
				closeEditor() { },
				async createCustomization() { },
				reviewMigrations() { },
				prefillChat() { },
			},
			{} as ICommandService,
			{
				isSessionsWindow: true,
				managementSections: [
					AICustomizationManagementSection.Plugins,
					AICustomizationManagementSection.McpServers,
					AICustomizationManagementSection.Skills,
					AICustomizationManagementSection.Instructions,
					AICustomizationManagementSection.Agents,
					AICustomizationManagementSection.Hooks,
					AICustomizationManagementSection.Tools,
				],
			} as unknown as IAICustomizationWorkspaceService,
			{} as IHoverService,
			'Copilot',
		));

		store.add(toDisposable(() => parent.remove()));
		page.rebuildCards(new Set([
			AICustomizationManagementSection.Agents,
			AICustomizationManagementSection.Skills,
			AICustomizationManagementSection.Instructions,
			AICustomizationManagementSection.Hooks,
			AICustomizationManagementSection.McpServers,
			AICustomizationManagementSection.Plugins,
			AICustomizationManagementSection.Tools,
		]));
		const cards = [...parent.querySelectorAll<HTMLButtonElement>('.welcome-prompts-navigation-card')];
		const card = cards.find(candidate => candidate.getAttribute('aria-label') === 'Open Agents');
		card?.click();
		assert.deepStrictEqual({
			cardLabels: cards.map(candidate => candidate.querySelector('.welcome-prompts-card-label')?.textContent),
			tagName: card?.tagName,
			nestedButtons: card?.querySelectorAll('button').length,
			selectedSections,
		}, {
			cardLabels: ['Plugins', 'MCP Servers', 'Skills', 'Instructions', 'Agents', 'Hooks', 'Tools'],
			tagName: 'BUTTON',
			nestedButtons: 0,
			selectedSections: [AICustomizationManagementSection.Agents],
		});
	});
});
