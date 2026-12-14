/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ACTION_PLATFORM_REQUEST_CHANNEL } from '../../../../platform/actionPlatformRequest/common/actionPlatformRequest.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { IActionPlatformChannel } from '../common/actionPlatformChannel.js';

class MainProcessActionPlatformChannel implements IActionPlatformChannel {

	declare readonly _serviceBrand: undefined;

	readonly channel: IChannel;

	constructor(@IMainProcessService mainProcessService: IMainProcessService) {
		this.channel = mainProcessService.getChannel(ACTION_PLATFORM_REQUEST_CHANNEL);
	}
}

registerSingleton(IActionPlatformChannel, MainProcessActionPlatformChannel, InstantiationType.Delayed);
