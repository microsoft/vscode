/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { ISpacesService, SPACES_CHANNEL_NAME } from '../../../../platform/spaces/common/spaces.js';

// @ts-expect-error: interface is implemented via proxy
export class SpacesService implements ISpacesService {

	declare readonly _serviceBrand: undefined;

	constructor(
		@IMainProcessService mainProcessService: IMainProcessService,
		@INativeHostService nativeHostService: INativeHostService
	) {
		return ProxyChannel.toService<ISpacesService>(mainProcessService.getChannel(SPACES_CHANNEL_NAME), {
			context: nativeHostService.windowId
		});
	}
}

registerSingleton(ISpacesService, SpacesService, InstantiationType.Delayed);
