/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export const IActionPlatformChannel = createDecorator<IActionPlatformChannel>('actionPlatformChannel');

/**
 * The main-process channel for Action Platform requests and git, when the window has one.
 */
export interface IActionPlatformChannel {
	readonly _serviceBrand: undefined;
	readonly channel: IChannel | undefined;
}

class NoActionPlatformChannel implements IActionPlatformChannel {
	declare readonly _serviceBrand: undefined;
	readonly channel = undefined;
}

registerSingleton(IActionPlatformChannel, NoActionPlatformChannel, InstantiationType.Delayed);
