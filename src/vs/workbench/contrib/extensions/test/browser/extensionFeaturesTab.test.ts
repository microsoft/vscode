/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ExtensionIdentifier, IExtensionDescription, IExtensionManifest } from '../../../../../platform/extensions/common/extensions.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { TestColorTheme, TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { PANEL_SECTION_BORDER } from '../../../../common/theme.js';
import { IExtensionFeatureAccessData, IExtensionFeaturesManagementService } from '../../../../services/extensionManagement/common/extensionFeatures.js';
import { IExtensionService, IExtensionsStatus } from '../../../../services/extensions/common/extensions.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ExtensionFeaturesTab } from '../../browser/extensionFeaturesTab.js';

suite('ExtensionFeaturesTab', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('runtime status disposes the previous content when it changes', () => {
		const identifier = new ExtensionIdentifier('publisher.name');
		let isRunning = true;
		let failed = 0;
		const onDidChangeExtensionsStatus = disposables.add(new Emitter<ExtensionIdentifier[]>());
		const onDidChangeAccessData = disposables.add(new Emitter<{ extension: ExtensionIdentifier; featureId: string; accessData: IExtensionFeatureAccessData }>({ onListenerError: () => { failed++; } }));
		let rendered = 0;
		const undisposed = new Set<number>();
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IThemeService, new TestThemeService(new TestColorTheme({ [PANEL_SECTION_BORDER]: '#000000' })));
		instantiationService.stub(IExtensionService, upcastPartial<IExtensionService>({
			get extensions() { return isRunning ? [upcastPartial<IExtensionDescription>({ identifier })] : []; },
			onDidChangeExtensionsStatus: onDidChangeExtensionsStatus.event,
			getExtensionsStatus: (): Record<string, IExtensionsStatus> => isRunning ? { [identifier.value]: upcastPartial<IExtensionsStatus>({ messages: [], runtimeErrors: [] }) } : {},
		}));
		instantiationService.stub(IExtensionFeaturesManagementService, upcastPartial<IExtensionFeaturesManagementService>({
			onDidChangeAccessData: onDidChangeAccessData.event,
			onDidChangeEnablement: Event.None,
			getAccessData: () => undefined,
		}));
		instantiationService.stub(IMarkdownRendererService, upcastPartial<IMarkdownRendererService>({
			render: () => {
				const id = ++rendered;
				undisposed.add(id);
				return { element: $('div', undefined, String(id)), dispose: () => { undisposed.delete(id); } };
			},
		}));

		const manifest = upcastPartial<IExtensionManifest>({ publisher: 'publisher', name: 'name', main: 'main.js' });
		const tab = instantiationService.createInstance(ExtensionFeaturesTab, manifest, undefined);
		const read = () => ({ visible: tab.domNode.querySelector('.runtime-status')?.textContent, undisposed: [...undisposed] });
		const initial = read();
		onDidChangeExtensionsStatus.fire([identifier]);
		const statusChanged = read();
		const fireAccessData = () => onDidChangeAccessData.fire({ extension: identifier, featureId: 'test', accessData: { accessTimes: [] } });
		fireAccessData();
		const accessDataChanged = read();
		isRunning = false; // the status of an extension that was disabled is gone
		fireAccessData();
		const afterFailure = read();
		tab.dispose();

		assert.deepStrictEqual({ initial, statusChanged, accessDataChanged, afterFailure, failed, disposed: [...undisposed] }, {
			initial: { visible: '1', undisposed: [1] },
			statusChanged: { visible: '2', undisposed: [2] },
			accessDataChanged: { visible: '3', undisposed: [3] },
			afterFailure: { visible: '3', undisposed: [3] },
			failed: 1,
			disposed: [],
		});
	});
});
