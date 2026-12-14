/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { derived, IObservable } from '../../../../../base/common/observable.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { ChatConfiguration } from '../constants.js';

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
 * Observes `chat.maxContentWidth` in pixels, `Number.POSITIVE_INFINITY` when it is `0` (no limit).
 * Prefer {@link IChatLayoutService.maxContentWidth} where the service is available.
 */
export function observeChatMaxContentWidth(configurationService: IConfigurationService): IObservable<number> {
	const maxContentWidth = observableConfigValue<number>(ChatConfiguration.MaxContentWidth, CHAT_DEFAULT_MAX_CONTENT_WIDTH, configurationService);
	return derived(reader => {
		const value = maxContentWidth.read(reader);
		if (typeof value !== 'number' || Number.isNaN(value)) {
			return CHAT_DEFAULT_MAX_CONTENT_WIDTH;
		}
		return value <= 0 ? Number.POSITIVE_INFINITY : value;
	});
}

/**
 * Converts a maximum content width in pixels to a CSS `max-width` value.
 */
export function toCssMaxContentWidth(maxContentWidth: number): string {
	return Number.isFinite(maxContentWidth) ? `${maxContentWidth}px` : 'none';
}
