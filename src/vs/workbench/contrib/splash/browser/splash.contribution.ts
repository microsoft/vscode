/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { ISplashStorageService } from './splash.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { PartsSplash } from './partsSplash.js';
import { getPartsSplashToStore, IPartsSplash } from '../../../../platform/theme/common/themeService.js';

const SPLASH_STORAGE_KEY = 'monaco-parts-splash';

registerSingleton(ISplashStorageService, class SplashStorageService implements ISplashStorageService {

	declare readonly _serviceBrand: undefined;

	async saveWindowSplash(splash: IPartsSplash): Promise<void> {
		const raw = JSON.stringify(getPartsSplashToStore(splash, splash.preserveLayoutInfo ? this.getStoredSplash() : undefined));
		localStorage.setItem(SPLASH_STORAGE_KEY, raw);
	}

	private getStoredSplash(): IPartsSplash | undefined {
		try {
			const raw = localStorage.getItem(SPLASH_STORAGE_KEY);
			return raw ? JSON.parse(raw) : undefined;
		} catch {
			return undefined;
		}
	}

}, InstantiationType.Delayed);

registerWorkbenchContribution2(
	PartsSplash.ID,
	PartsSplash,
	WorkbenchPhase.BlockStartup
);
