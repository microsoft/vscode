/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { timeout } from '../../../../../../base/common/async.js';
import { MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { isLocation, Location } from '../../../../../../editor/common/languages.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ISharedWebContentExtractorService } from '../../../../../../platform/webContentExtractor/common/webContentExtractor.js';
import { DEFAULT_LABELS_CONTAINER, ResourceLabels } from '../../../../../browser/labels.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { IBrowserViewWorkbenchService } from '../../../../browserView/common/browserView.js';
import { ChatAttachmentModel } from '../../../browser/attachments/chatAttachmentModel.js';
import { IChatAttachmentResolveService } from '../../../browser/attachments/chatAttachmentResolveService.js';
import { ChatImplicitContexts } from '../../../browser/attachments/chatImplicitContext.js';
import { ImplicitContextAttachmentWidget, ImplicitContextPressGuard, isImplicitContextAlreadyAttached } from '../../../browser/attachments/implicitContextAttachment.js';
import { IChatContextService } from '../../../browser/contextContrib/chatContextService.js';
import { IChatRequestStringVariableEntry } from '../../../common/attachments/chatVariableEntries.js';

suite('ImplicitContextAttachment', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** Renders the implicit context chips the way the chat input does: rebuilt on every change. */
	function renderImplicitContext() {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ chat: { implicitContext: { suggestedContext: true } } }));
		instantiationService.stub(ISharedWebContentExtractorService, {});
		instantiationService.stub(IChatAttachmentResolveService, {});
		instantiationService.stub(IChatContextService, {});
		instantiationService.stub(IBrowserViewWorkbenchService, {});

		const container = dom.$('.chat-attached-context');
		mainWindow.document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));

		const implicitContext = store.add(new ChatImplicitContexts());
		const attachmentModel = store.add(instantiationService.createInstance(ChatAttachmentModel));
		const labels = store.add(instantiationService.createInstance(ResourceLabels, DEFAULT_LABELS_CONTAINER));
		const widget = store.add(new MutableDisposable());
		const render = () => {
			dom.clearNode(container);
			widget.value = instantiationService.createInstance(
				ImplicitContextAttachmentWidget,
				() => undefined,
				(uri, range, handle) => isImplicitContextAlreadyAttached(attachmentModel.attachments, uri, range, handle),
				implicitContext,
				labels,
				attachmentModel,
				container,
			);
		};
		const pressGuard = store.add(new ImplicitContextPressGuard(container));
		store.add(implicitContext.onDidChangeValue(() => pressGuard.runWhenReleased(render)));
		store.add(attachmentModel.onDidChange(render));

		/** Presses the button of the chip, lets the press change the implicit context, and releases where it was pressed. */
		const clickButton = async (changeDuringPress: () => void) => {
			const button = container.querySelector<HTMLElement>('.implicit .monaco-button')!;
			button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
			changeDuringPress();
			// A button that was removed during the press does not get the click
			const releasedOn = button.isConnected ? button : container;
			releasedOn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
			if (button.isConnected) {
				button.click();
			}
			await timeout(0);
		};

		const state = () => ({
			attached: attachmentModel.attachments.map(attachment => isLocation(attachment.value) ? `${attachment.value.uri.path}:${attachment.value.range.startLineNumber}-${attachment.value.range.endLineNumber}` : String(attachment.value)),
			chips: Array.from(container.querySelectorAll('.implicit'), chip => chip.ariaLabel),
			enabled: implicitContext.values.map(value => value.enabled),
		});

		return { container, implicitContext, clickButton, state };
	}

	test('pins the selection of the pressed chip when the press changes the implicit context', async () => {
		const { implicitContext, clickButton, state } = renderImplicitContext();
		const selectionInOtherWindow: Location = { uri: URI.file('/workspace/auxiliary.ts'), range: new Range(3, 1, 5, 10) };
		const selectionInFocusedWindow: Location = { uri: URI.file('/workspace/main.ts'), range: new Range(1, 1, 2, 4) };
		implicitContext.setValues([{ value: selectionInOtherWindow, isSelection: true }]);

		await clickButton(() => implicitContext.setValues([{ value: selectionInFocusedWindow, isSelection: true }]));

		assert.deepStrictEqual(state(), {
			attached: ['/workspace/auxiliary.ts:3-5'],
			chips: ['Suggested context, file, main.ts file:///workspace, line 1 to line 2'],
			enabled: [false],
		});
	});

	test('adds the file of the pressed chip when the press removes the implicit context', async () => {
		const { implicitContext, clickButton, state } = renderImplicitContext();
		implicitContext.setValues([{ value: URI.file('/workspace/auxiliary.ts'), isSelection: false }]);

		await clickButton(() => implicitContext.setValues([]));

		assert.deepStrictEqual(state(), {
			attached: ['file:///workspace/auxiliary.ts'],
			chips: [],
			enabled: [],
		});
	});

	test('disables the context of the pressed chip when the press sets the same context again', async () => {
		const { implicitContext, clickButton, state } = renderImplicitContext();
		const file = URI.file('/workspace/auxiliary.ts');
		implicitContext.setEnabled(true);
		implicitContext.setValues([{ value: file, isSelection: false }]);

		await clickButton(() => implicitContext.setValues([{ value: file, isSelection: false }]));

		assert.deepStrictEqual(state(), {
			attached: [],
			chips: ['Suggested context, file, auxiliary.ts file:///workspace'],
			enabled: [false],
		});
	});

	test('keeps the pressed chip until a context menu that ends the press has opened for it', async () => {
		const { container, implicitContext, state } = renderImplicitContext();
		implicitContext.setValues([{ value: URI.file('/workspace/auxiliary.ts'), isSelection: false }]);
		const chip = container.querySelector<HTMLElement>('.implicit')!;
		let chipWhenMenuOpens: boolean | undefined;
		store.add(dom.addDisposableListener(chip, dom.EventType.CONTEXT_MENU, () => chipWhenMenuOpens = chip.isConnected));

		chip.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		implicitContext.setValues([{ value: URI.file('/workspace/main.ts'), isSelection: false }]);
		chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
		await timeout(0);

		assert.deepStrictEqual({ chipWhenMenuOpens, ...state() }, {
			chipWhenMenuOpens: true,
			attached: [],
			chips: ['Suggested context, file, main.ts file:///workspace'],
			enabled: [false],
		});
	});

	test('matches refreshed string context by resource URI', () => {
		const uri = URI.parse('pr://github/microsoft/vscode/195');
		const attachment: IChatRequestStringVariableEntry = {
			kind: 'string',
			id: 'vscode.implicit.string',
			name: '#195 Support for adding, editing, and deleting comments',
			value: 'pull request context',
			uri,
			handle: 1,
		};

		assert.deepStrictEqual({
			refreshedHandle: isImplicitContextAlreadyAttached([attachment], uri, undefined, 2),
			differentResource: isImplicitContextAlreadyAttached([attachment], URI.parse('pr://github/microsoft/vscode/196'), undefined, 2),
			activeResource: isImplicitContextAlreadyAttached([attachment], uri, undefined, undefined),
		}, {
			refreshedHandle: true,
			differentResource: false,
			activeResource: false,
		});
	});
});
