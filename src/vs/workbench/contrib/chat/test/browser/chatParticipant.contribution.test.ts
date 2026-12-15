/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import Severity from '../../../../../base/common/severity.js';
import { upcastDeepPartial, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IViewContainersRegistry, ViewContainerLocation, Extensions as ViewExtensions } from '../../../../common/views.js';
import { EnablementState } from '../../../../services/extensionManagement/common/extensionManagement.js';
import { IExtension, IExtensionsNotification, IExtensionsWorkbenchService } from '../../../extensions/common/extensions.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';

suite('ChatCompatibilityNotifier', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const chatExtensionId = 'GitHub.copilot-chat';
	let notifierModule: typeof import('../../browser/chatCompatibilityNotifier.js');
	let containersBeforeImport: string[];
	let containersAfterImport: string[];

	suiteSetup(async () => {
		const registry = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry);
		containersBeforeImport = registry.getViewContainers(ViewContainerLocation.AuxiliaryBar).map(container => container.id);
		notifierModule = await import('../../browser/chatCompatibilityNotifier.js');
		containersAfterImport = registry.getViewContainers(ViewContainerLocation.AuxiliaryBar).map(container => container.id);
	});

	test('does not register auxiliary view containers when imported', () => {
		assert.deepStrictEqual(containersAfterImport, containersBeforeImport);
	});

	function notificationFor(enablementState: EnablementState): IExtensionsNotification {
		return {
			message: 'notification',
			severity: Severity.Warning,
			extensions: [upcastPartial<IExtension>({ identifier: { id: chatExtensionId }, version: '0.38.0', enablementState })],
		};
	}

	function createNotifier(initial: IExtensionsNotification | undefined) {
		let notification = initial;
		const onDidChangeExtensionsNotification = disposables.add(new Emitter<IExtensionsNotification | undefined>());
		const extensionsWorkbenchService = upcastPartial<IExtensionsWorkbenchService>({
			onDidChangeExtensionsNotification: onDidChangeExtensionsNotification.event,
			getExtensionsNotification: () => notification,
		});
		const contextKeyService = new MockContextKeyService();
		const productService = upcastDeepPartial<IProductService>({ nameLong: 'Code - OSS', defaultChatAgent: { chatExtensionId } });
		disposables.add(new notifierModule.ChatCompatibilityNotifier(extensionsWorkbenchService, contextKeyService, productService));
		return {
			isInvalid: () => contextKeyService.getContextKeyValue(ChatContextKeys.extensionInvalid.key),
			setNotification: (value: IExtensionsNotification | undefined) => {
				notification = value;
				onDidChangeExtensionsNotification.fire(value);
			},
		};
	}

	test('does not report the chat extension as incompatible when it is listed for another reason', () => {
		// Restart-required (updated, awaiting reload) and disallowed notifications also list the chat extension
		const states = [EnablementState.EnabledGlobally, EnablementState.DisabledByAllowlist];
		assert.deepStrictEqual(states.map(state => createNotifier(notificationFor(state)).isInvalid()), [false, false]);
	});

	test('reports the chat extension as incompatible only while it is disabled as invalid', () => {
		const notifier = createNotifier(notificationFor(EnablementState.DisabledByInvalidExtension));
		const invalidBeforeUpdate = notifier.isInvalid();
		notifier.setNotification(notificationFor(EnablementState.EnabledGlobally));
		assert.deepStrictEqual([invalidBeforeUpdate, notifier.isInvalid()], [true, false]);
	});
});
