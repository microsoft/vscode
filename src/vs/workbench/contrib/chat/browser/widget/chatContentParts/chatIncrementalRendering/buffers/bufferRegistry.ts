/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IIncrementalRenderingBuffer } from './buffer.js';
import { OffBuffer } from './offBuffer.js';
import { ParagraphBuffer } from './paragraphBuffer.js';
import { WordBuffer } from './wordBuffer.js';

/** Options passed to buffer factories in {@link BUFFER_MODES}. */
export interface IBufferModeOptions {
	readonly backslashDelimiters?: boolean;
}

/**
 * Registry of all available buffering strategies.
 * To add a new buffer, add an entry here.
 */
export const BUFFER_MODES = {
	off: (_domNode: HTMLElement, _options?: IBufferModeOptions): IIncrementalRenderingBuffer => new OffBuffer(),
	word: (_domNode: HTMLElement, options?: IBufferModeOptions): IIncrementalRenderingBuffer => new WordBuffer(options?.backslashDelimiters),
	paragraph: (_domNode: HTMLElement, _options?: IBufferModeOptions): IIncrementalRenderingBuffer => new ParagraphBuffer(),
} as const satisfies Record<string, (domNode: HTMLElement, options?: IBufferModeOptions) => IIncrementalRenderingBuffer>;

export type BufferModeName = keyof typeof BUFFER_MODES;
