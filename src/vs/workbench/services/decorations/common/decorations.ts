/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { URI } from '../../../../base/common/uri.js';
import { Event } from '../../../../base/common/event.js';
import { ColorIdentifier } from '../../../../platform/theme/common/colorRegistry.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { ThemeIcon } from '../../../../base/common/themables.js';

export const IDecorationsService = createDecorator<IDecorationsService>('IFileDecorationsService');

/**
 * Stable marker class set on a label alongside the generated, per-color
 * {@link IDecoration.labelClassName}. Because that class carries a hashed
 * suffix, styling "labels that carry a decoration color" would otherwise need a
 * `[class*="..."]` substring match. Substring matches on `class` make every
 * class mutation in the workbench pay style invalidation, so use this marker
 * instead.
 */
export const DECORATION_LABEL_COLOR_CLASS = 'monaco-decoration-itemColor';

/**
 * Stable marker class set on a label with generated badge classes.
 */
export const DECORATION_BADGE_CLASS = 'monaco-decoration-badge';

/**
 * Stable marker class set on a label with a text decoration badge.
 */
export const DECORATION_TEXT_BADGE_CLASS = 'monaco-decoration-text-badge';

export interface IDecorationData {
	readonly weight?: number;
	readonly color?: ColorIdentifier;
	readonly letter?: string | ThemeIcon;
	readonly tooltip?: string;
	readonly ariaLabel?: string;
	/** Description for ancestor folders when this decoration bubbles. */
	readonly bubbleAriaLabel?: string;
	readonly strikethrough?: boolean;
	readonly bubble?: boolean;
}

export interface IDecoration extends IDisposable {
	readonly tooltip: string;
	/** The highest-priority description available for this resource or its bubbled badge. */
	readonly ariaLabel?: string;
	readonly strikethrough: boolean;
	readonly labelClassName: string;
	readonly badgeClassName: string;
	readonly iconClassName: string;
	readonly isTextBadge: boolean;
	readonly badgeText?: string;
}

export interface IDecorationsProvider {
	readonly label: string;
	/** Resources whose decorations must bubble before they are requested individually. */
	readonly initialResources?: readonly URI[];
	readonly onDidChange: Event<readonly URI[]>;
	provideDecorations(uri: URI, token: CancellationToken): IDecorationData | Promise<IDecorationData | undefined> | undefined;
}

export interface IResourceDecorationChangeEvent {
	affectsResource(uri: URI): boolean;
}

export interface IDecorationsService {

	readonly _serviceBrand: undefined;

	readonly onDidChangeDecorations: Event<IResourceDecorationChangeEvent>;

	registerDecorationsProvider(provider: IDecorationsProvider): IDisposable;

	getDecoration(uri: URI, includeChildren: boolean): IDecoration | undefined;

	/**
	 * Remove cached decorations and pending requests for a resource that no longer exists.
	 * Fires `onDidChangeDecorations` for the resource, so labels that still show it query it
	 * again and recreate its entry: release them before or right after calling this.
	 */
	clearCachedDecorations(uri: URI): void;
}
