/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { IQuickTreeItem } from '../../common/quickInput.js';
import { QUICK_INPUT_ITEM_HEIGHT } from '../quickInputConstants.js';
import { QuickInputTreeRenderer } from './quickInputTreeRenderer.js';

/**
 * Delegate for QuickInputTree that provides height and template information.
 */
export class QuickInputTreeDelegate<T extends IQuickTreeItem> implements IListVirtualDelegate<T> {
	constructor(private readonly minimumItemHeight = 0) { }

	getHeight(_element: T): number {
		return Math.max(QUICK_INPUT_ITEM_HEIGHT, this.minimumItemHeight);
	}

	getTemplateId(_element: T): string {
		return QuickInputTreeRenderer.ID;
	}
}
