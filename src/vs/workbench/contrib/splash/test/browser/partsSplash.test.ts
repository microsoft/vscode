/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ISizeService } from '../../../../../platform/theme/common/sizeService.js';
import { getPartsSplashToStore, IPartsSplash } from '../../../../../platform/theme/common/themeService.js';
import { TitleBarSetting } from '../../../../../platform/window/common/window.js';
import { IEditorGroupsService, IEditorPart } from '../../../../services/editor/common/editorGroupsService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { ColorThemeData } from '../../../../services/themes/common/colorThemeData.js';
import { IWorkbenchThemeService } from '../../../../services/themes/common/workbenchThemeService.js';
import { PartsSplash } from '../../browser/partsSplash.js';
import { ISplashStorageService } from '../../browser/splash.js';

suite('PartsSplash', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('Agents invalidates the editor splash only on the title bar style change', async () => {
		const configuration = new TestConfigurationService();
		store.add(configuration.onDidChangeConfigurationEmitter);
		const onSave = store.add(new Emitter<IPartsSplash>());
		const onDidChangeSizes = store.add(new Emitter<void>());
		const theme = ColorThemeData.createUnloadedTheme('vs-dark');
		const editorSplash = (titleBarHeight: number) => upcastPartial<IPartsSplash>({
			layoutInfo: upcastPartial<NonNullable<IPartsSplash['layoutInfo']>>({ titleBarHeight })
		});

		store.add(new PartsSplash(
			upcastPartial<IWorkbenchThemeService>({ getBaseColorTheme: () => theme, onDidColorThemeChange: Event.None }),
			upcastPartial<IWorkbenchLayoutService>({ onDidLayoutMainContainer: Event.None }),
			upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true }),
			configuration,
			upcastPartial<ISplashStorageService>({ saveWindowSplash: async splash => onSave.fire(splash) }),
			upcastPartial<IEditorGroupsService>({ mainPart: upcastPartial<IEditorPart>({ onDidLayout: Event.None }) }),
			upcastPartial<ILifecycleService>({ when: async () => { } }),
			upcastPartial<ISizeService>({ onDidChangeSizes: onDidChangeSizes.event }),
		));

		const initial = getPartsSplashToStore(await Event.toPromise(onSave.event), editorSplash(35));
		const nextSave = Event.toPromise(onSave.event);
		configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
			affectsConfiguration: key => key === TitleBarSetting.TITLE_BAR_STYLE
		}));
		const invalidated = getPartsSplashToStore(await nextSave, initial);

		// An editor opened before Agents restarts can already save the new title bar layout.
		const laterSave = Event.toPromise(onSave.event);
		onDidChangeSizes.fire();
		const updated = getPartsSplashToStore(await laterSave, editorSplash(0));

		assert.deepStrictEqual([initial.layoutInfo, invalidated.layoutInfo, updated.layoutInfo], [
			{ titleBarHeight: 35 }, undefined, { titleBarHeight: 0 }
		]);
	});
});
