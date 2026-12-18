/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { derived, IObservable } from '../../../../../base/common/observable.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { ChatConfiguration } from '../../common/constants.js';
import { CHAT_DEFAULT_MAX_CONTENT_WIDTH, IChatLayoutService } from '../../common/widget/chatLayoutService.js';

const FONT_SIZE = 13;

export class ChatLayoutService extends Disposable implements IChatLayoutService {
	declare readonly _serviceBrand: undefined;

	readonly fontFamily: IObservable<string | null>;
	readonly fontSize: IObservable<number>;
	readonly maxContentWidth: IObservable<number>;

	constructor(@IConfigurationService configurationService: IConfigurationService) {
		super();

		const chatFontFamily = observableConfigValue<string>('chat.fontFamily', 'default', configurationService);
		this.fontFamily = derived(reader => {
			const fontFamily = chatFontFamily.read(reader);
			return fontFamily === 'default' ? null : fontFamily;
		});

		this.fontSize = observableConfigValue<number>('chat.fontSize', FONT_SIZE, configurationService);

		const maxContentWidth = observableConfigValue<number>(ChatConfiguration.MaxContentWidth, CHAT_DEFAULT_MAX_CONTENT_WIDTH, configurationService);
		this.maxContentWidth = derived(reader => {
			const value = maxContentWidth.read(reader);
			if (typeof value !== 'number' || Number.isNaN(value)) {
				return CHAT_DEFAULT_MAX_CONTENT_WIDTH;
			}
			// 0 (or less) lifts the cap.
			return value <= 0 ? Number.POSITIVE_INFINITY : value;
		});
	}
}
