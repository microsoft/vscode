/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IObservable } from '../../../../../base/common/observable.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';

export const IChatLayoutService = createDecorator<IChatLayoutService>('chatLayoutService');

/** Default of `chat.maxContentWidth`: the maximum width in pixels of chat messages and the chat input. */
export const CHAT_DEFAULT_MAX_CONTENT_WIDTH = 950;

export interface IChatLayoutService {
	readonly _serviceBrand: undefined;

	readonly fontFamily: IObservable<string | null>;
	readonly fontSize: IObservable<number>;

	/**
	 * The maximum width in pixels of chat messages and the chat input, from `chat.maxContentWidth`.
	 * `Number.POSITIVE_INFINITY` when the content may use the full available width.
	 */
	readonly maxContentWidth: IObservable<number>;
}

/**
 * Converts a maximum content width in pixels to a CSS `max-width` value.
 */
export function toCssMaxContentWidth(maxContentWidth: number): string {
	return Number.isFinite(maxContentWidth) ? `${maxContentWidth}px` : 'none';
}
