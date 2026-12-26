/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../../../base/common/uri.js';
import { localize } from '../../../../../../../nls.js';
import { IProductService } from '../../../../../../../platform/product/common/productService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../../platform/storage/common/storage.js';
import { ILanguageModelPickerInput, ILanguageModelPickerNotice } from '../../../languageModels/languageModelPicker.js';

const CACHE_BREAK_HINT_DISMISSED_STORAGE_KEY = 'chat.cacheBreakHintDismissed';

/**
 * Warns that a change resets the chat's prompt cache, until the user dismisses it: one notice for choosing
 * another model, which Auto does by itself, and one for changing a model's options.
 */
export function getCacheBreakNotices(
	chat: {
		/** Whether the chat has a prompt cache to lose. */
		readonly cacheWarm: boolean;
		readonly noModelsAvailable: boolean;
		readonly selectedModelIsAuto: boolean;
	},
	storageService: IStorageService,
	productService: IProductService,
): Pick<ILanguageModelPickerInput, 'listNotice' | 'detailsNotice'> {
	if (!chat.cacheWarm || chat.noModelsAvailable || storageService.getBoolean(CACHE_BREAK_HINT_DISMISSED_STORAGE_KEY, StorageScope.APPLICATION, false)) {
		return {};
	}
	const url = productService.defaultChatAgent?.optimizeUsageDocumentationUrl;
	const notice = (text: string): ILanguageModelPickerNotice => ({
		text,
		link: url ? { label: localize('chat.cacheBreak.learnMore', "Learn more"), uri: URI.parse(url) } : undefined,
		dismiss: () => storageService.store(CACHE_BREAK_HINT_DISMISSED_STORAGE_KEY, true, StorageScope.APPLICATION, StorageTarget.USER),
	});
	return {
		listNotice: chat.selectedModelIsAuto ? undefined : notice(localize('chat.modelPicker.cacheBreakHint', "Switching models mid-session resets the prompt cache and may increase cost.")),
		detailsNotice: notice(localize('chat.config.cacheBreakHint', "Changing these options mid-session resets the prompt cache and may increase cost.")),
	};
}
