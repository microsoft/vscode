/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { DisposableStore, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../../platform/hover/test/browser/nullHoverService.js';
import { getIconsStyleSheet } from '../../../../../../../platform/theme/browser/iconsStyleSheet.js';
import '../../../../../../../base/browser/ui/codicons/codiconStyles.js';
import { workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { ChatAutoModeResolutionContentPart } from '../../../../browser/widget/chatContentParts/chatAutoModeResolutionContentPart.js';
import { IChatContentPartRenderContext } from '../../../../browser/widget/chatContentParts/chatContentParts.js';
import { IChatAutoModeResolutionPart } from '../../../../common/chatService/chatService.js';
import { ChatConfiguration } from '../../../../common/constants.js';
import { IChatResponseViewModel } from '../../../../common/model/chatViewModel.js';
import '../../../../browser/widget/media/chat.css';
import '../../../../browser/widget/chatContentParts/media/chatThinkingContent.css';

suite('ChatAutoModeResolutionContentPart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a model router\'s routing line shows the router icon while routing and once it picked; Auto\'s line does not', () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IHoverService, NullHoverService);
		const host = mainWindow.document.body.appendChild($('.interactive-session'));
		disposables.add(toDisposable(() => host.remove()));
		const context = upcastPartial<IChatContentPartRenderContext>({ element: upcastPartial<IChatResponseViewModel>({ isComplete: false }), contentIndex: 0, content: [] });

		const render = (part: Omit<IChatAutoModeResolutionPart, 'kind'>) => {
			const contentPart = disposables.add(instantiationService.createInstance(ChatAutoModeResolutionContentPart, { kind: 'autoModeResolution', ...part }, context));
			host.appendChild(contentPart.domNode);
			const icon = contentPart.domNode.querySelector<HTMLElement>('.chat-used-context-label .monaco-icon-button > .codicon:first-child')!;
			return { icon: [...icon.classList].find(c => c.startsWith('codicon-')), visible: mainWindow.getComputedStyle(icon).display !== 'none', ariaHidden: icon.getAttribute('aria-hidden') };
		};

		assert.deepStrictEqual({
			routerRouting: render({ router: 'Daily Driver' }),
			routerPicked: render({ router: 'Daily Driver', routeName: 'quick', resolved: { id: 'haiku', name: 'Claude Haiku 5.5' }, effort: 'low' }),
			auto: render({ resolved: { id: 'haiku', name: 'Claude Haiku 5.5' } }),
		}, {
			routerRouting: { icon: 'codicon-chat-model-router', visible: true, ariaHidden: 'true' },
			routerPicked: { icon: 'codicon-chat-model-router', visible: true, ariaHidden: 'true' },
			auto: { icon: 'codicon-check-compact', visible: false, ariaHidden: null },
		});
	});

	test('a wrapped routing title keeps the router icon on its first line', () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IHoverService, NullHoverService);
		const host = mainWindow.document.body.appendChild($('.interactive-session'));
		disposables.add(toDisposable(() => host.remove()));
		// The router icon is a registered icon, so its glyph comes from the icons stylesheet.
		host.appendChild($('style')).textContent = disposables.add(getIconsStyleSheet(undefined)).getCSS().toString();
		const value = host.appendChild($('.interactive-item-container.interactive-response')).appendChild($('.value'));
		value.style.width = '120px';
		const context = upcastPartial<IChatContentPartRenderContext>({ element: upcastPartial<IChatResponseViewModel>({ isComplete: true }), contentIndex: 0, content: [] });
		const part = disposables.add(instantiationService.createInstance(ChatAutoModeResolutionContentPart, {
			kind: 'autoModeResolution', router: 'Daily Driver', routeName: 'quick', resolved: { id: 'haiku', name: 'Claude Haiku 5.5' }, effort: 'low',
		}, context));
		value.appendChild(part.domNode);

		const icon = part.domNode.querySelector<HTMLElement>('.monaco-icon-button > .codicon:first-child')!.getBoundingClientRect();
		const label = part.domNode.querySelector<HTMLElement>('.monaco-button-mdlabel')!;
		const labelBox = label.getBoundingClientRect();
		const lineHeight = parseFloat(mainWindow.getComputedStyle(label).lineHeight);
		assert.deepStrictEqual({
			wraps: labelBox.height > lineHeight * 1.5,
			iconOnFirstLine: Math.abs(icon.top - labelBox.top) < 1 && Math.abs(icon.height - lineHeight) < 1,
		}, { wraps: true, iconOnFirstLine: true });
	});

	test('leads a routed row with the logo of the model\'s provider while model logos are shown', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		const showModelLogos = (value: boolean) => {
			configurationService.setUserConfiguration(ChatConfiguration.ModelLogos, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([ChatConfiguration.ModelLogos]),
				change: { keys: [ChatConfiguration.ModelLogos], overrides: [] },
				affectsConfiguration: key => key === ChatConfiguration.ModelLogos,
			} satisfies IConfigurationChangeEvent);
		};
		const context = upcastPartial<IChatContentPartRenderContext>({ element: upcastPartial<IChatResponseViewModel>({ isComplete: true }), contentIndex: 0, content: [] });
		const rows = ([
			{ kind: 'autoModeResolution', resolved: { id: 'claude-opus-5.5', name: 'Claude Opus 5.5' }, fusion: true },
			// The routing service wrote this sentence, so the logo cannot go inside it.
			{ kind: 'autoModeResolution', resolved: { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini', reason: 'Auto selected gpt-5.4-mini for its fit to your request.' } },
			{ kind: 'autoModeResolution', resolved: { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' } },
			// A model router's line leads with the router's icon instead.
			{ kind: 'autoModeResolution', router: 'Daily Driver', resolved: { id: 'claude-haiku-5.5', name: 'Claude Haiku 5.5' } },
		] satisfies IChatAutoModeResolutionPart[]).map(content => store.add(instantiationService.createInstance(ChatAutoModeResolutionContentPart, content, context)).domNode);
		const snapshot = () => rows.map(row => {
			const logo = row.querySelector('.chat-model-provider-logo');
			return logo ? `${logo.className} | ${logo.nextElementSibling?.textContent}` : row.textContent;
		});
		const off = snapshot();
		showModelLogos(true);
		const on = snapshot();
		showModelLogos(false);

		const withoutLogos = ['Copilot Fusion routed task to Claude Opus 5.5', 'Auto selected gpt-5.4-mini for its fit to your request.', 'Auto routed task to DeepSeek V4 Pro', 'Daily Driver picked Claude Haiku 5.5'];
		assert.deepStrictEqual({ off, on, offAgain: snapshot() }, {
			off: withoutLogos,
			on: [
				'chat-model-provider-logo codicon codicon-chat-model-provider-claude | Copilot Fusion routed task to Claude Opus 5.5',
				'chat-model-provider-logo codicon codicon-chat-model-provider-openai | Auto selected gpt-5.4-mini for its fit to your request.',
				'Auto routed task to DeepSeek V4 Pro',
				'Daily Driver picked Claude Haiku 5.5',
			],
			offAgain: withoutLogos,
		});
	});

	test('puts the logo and the text of a routed row in the columns of the tool rows\' icons and text', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		(instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(ChatConfiguration.ModelLogos, true);
		const workbench = mainWindow.document.body.appendChild($('.monaco-workbench'));
		store.add(toDisposable(() => workbench.remove()));
		// The gutter a tool row gives its icon and its text: the icon a fifth of its size in, the text 24px in.
		for (const [name, value] of [
			['--vscode-codiconFontSize-compact', '12px'],
			['--vscode-spacing-size240', '24px'],
			['--vscode-spacing-size40', '4px'],
		]) {
			workbench.style.setProperty(name, value);
		}
		const value = append(append(append(workbench, $('.interactive-session')), $('.interactive-item-container.interactive-response')), $('.value'));
		const context = upcastPartial<IChatContentPartRenderContext>({ element: upcastPartial<IChatResponseViewModel>({ isComplete: true }), contentIndex: 0, content: [] });
		const row = value.appendChild(store.add(instantiationService.createInstance(ChatAutoModeResolutionContentPart, {
			kind: 'autoModeResolution', resolved: { id: 'gpt-6-luna', name: 'GPT-6 Luna' }, fusion: true,
		}, context)).domNode);
		const logo = row.querySelector('.chat-model-provider-logo');
		const offset = (element: Element | null | undefined) => element && Math.round((element.getBoundingClientRect().left - row.getBoundingClientRect().left) * 10) / 10;

		const columns = { logo: offset(logo), logoWidth: logo?.getBoundingClientRect().width, text: offset(logo?.nextElementSibling) };
		// The row's checkmark takes the icon column when checkmarks are shown, so the logo is left out.
		row.classList.add('show-checkmarks');

		assert.deepStrictEqual({ columns, logoShownWithCheckmark: !!logo?.getClientRects().length }, { columns: { logo: 2.4, logoWidth: 12, text: 24 }, logoShownWithCheckmark: false });
	});
});
