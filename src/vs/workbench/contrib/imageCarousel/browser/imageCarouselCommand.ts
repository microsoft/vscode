/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IImageCarouselCollection } from './imageCarouselTypes.js';

/**
 * Opens the Images Preview. Takes {@link IOpenImageCarouselCollectionArgs} or
 * {@link IOpenImageCarouselSingleImageArgs}, followed by the optional originating window ID. Each workbench registers its own
 * presentation: the desktop opens an editor, the phone a full-screen viewer.
 */
export const OPEN_IMAGE_CAROUSEL_COMMAND_ID = 'workbench.action.chat.openImageInCarousel';

export interface IOpenImageCarouselCollectionArgs {
	readonly collection: IImageCarouselCollection;
	readonly startIndex: number;
}

export interface IOpenImageCarouselSingleImageArgs {
	readonly name: string;
	readonly mimeType: string;
	readonly data: Uint8Array;
	readonly title?: string;
}

function isCollectionArgs(args: unknown): args is IOpenImageCarouselCollectionArgs {
	return typeof args === 'object' && args !== null
		&& typeof (args as IOpenImageCarouselCollectionArgs).collection === 'object'
		&& typeof (args as IOpenImageCarouselCollectionArgs).startIndex === 'number';
}

function isSingleImageArgs(args: unknown): args is IOpenImageCarouselSingleImageArgs {
	return typeof args === 'object' && args !== null
		&& typeof (args as IOpenImageCarouselSingleImageArgs).name === 'string'
		&& typeof (args as IOpenImageCarouselSingleImageArgs).mimeType === 'string'
		&& (args as IOpenImageCarouselSingleImageArgs).data instanceof Uint8Array;
}

/**
 * Reads the arguments of {@link OPEN_IMAGE_CAROUSEL_COMMAND_ID} as a collection,
 * or returns `undefined` when they are neither form.
 */
export function toImageCarouselCollectionArgs(args: unknown): IOpenImageCarouselCollectionArgs | undefined {
	if (isCollectionArgs(args)) {
		return args;
	}
	if (isSingleImageArgs(args)) {
		return {
			collection: {
				id: generateUuid(),
				title: args.title ?? localize('imageCarousel.title', "Images Preview"),
				sections: [{
					title: '',
					images: [{
						id: generateUuid(),
						name: args.name,
						mimeType: args.mimeType,
						data: VSBuffer.wrap(args.data),
					}],
				}],
			},
			startIndex: 0,
		};
	}
	return undefined;
}
