/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IObservable, IReader } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export interface IChatSessionContext {
	/** Undefined while the composer has no session. Display metadata does not establish a session identity. */
	readonly sessionResource: URI | undefined;
	readonly sessionType?: string;
	readonly projectRoot?: URI;
	readonly repositoryRoot?: URI;
	readonly labels?: {
		readonly harness?: string;
		readonly workspace?: string;
		readonly environment?: string;
	};
}

export const IActiveChatSessionService = createDecorator<IActiveChatSessionService>('activeChatSessionService');

/** The current chat or unbound composer, derived from the window's owning UI model. */
export interface IActiveChatSessionService {
	readonly _serviceBrand: undefined;
	readonly activeContext: IObservable<IChatSessionContext | undefined>;
	/** Resolves an explicit target without changing the current context or falling back to another chat. */
	getContext(resource: URI, reader?: IReader): IChatSessionContext | undefined;
}
