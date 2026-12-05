/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Approved video codec/container candidates, ordered by recording preference.
 * Consumers must still query recording and playback support in the current runtime.
 */
export const supportedVideoFormats = [
	{ mimeType: 'video/mp4;codecs=avc1.42001E', label: 'MP4', extension: 'mp4' },
	{ mimeType: 'video/webm;codecs=vp8', label: 'WebM', extension: 'webm' },
] as const;
