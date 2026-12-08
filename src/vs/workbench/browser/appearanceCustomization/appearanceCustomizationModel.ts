/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAnchor } from '../../../base/browser/ui/contextview/contextview.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { StopWatch } from '../../../base/common/stopwatch.js';
import { ContextKeyExpr } from '../../../platform/contextkey/common/contextkey.js';
import { AppearanceColorKind, AppearanceIconKind, getAppearanceColorKind, getAppearanceIconKind, IAppearanceColor } from '../../common/appearanceCustomization/appearanceValue.js';

export const mixedAppearanceValue = Symbol('mixedAppearanceValue');
export type AppearanceCustomizationValue = string | undefined | typeof mixedAppearanceValue;
export type AppearanceCustomizationControl = 'name' | 'color' | 'icon';

export const enum AppearanceCustomizationSettings {
	ENABLED = 'workbench.appearanceCustomization.enabled',
}

/** Whether session groups, sections and terminals offer the appearance items, see {@link AppearanceCustomizationSettings.ENABLED}. */
export const AppearanceCustomizationEnabledContext = ContextKeyExpr.equals(`config.${AppearanceCustomizationSettings.ENABLED}`, true);

export interface IAppearanceCustomizationPatch {
	readonly name?: string;
	readonly icon?: string;
	readonly color?: string;
}

export interface IAppearanceCustomizationSummary {
	readonly hadChanges: boolean;
	readonly changedParts: readonly AppearanceCustomizationControl[];
	readonly iconKind: AppearanceIconKind | 'mixed';
	readonly colorKind: AppearanceColorKind | 'mixed';
	readonly interactionCount: number;
	readonly pointerInteractionCount: number;
	readonly keyboardInteractionCount: number;
	readonly usedIconFilter: boolean;
	readonly usedCustomColor: boolean;
	readonly durationMs: number;
}

export interface IAppearanceCustomizationOptions {
	readonly anchor: HTMLElement | IAnchor;
	readonly focusTarget: HTMLElement;
	readonly targetLabel: string;
	readonly targetCount?: number;
	readonly name?: {
		readonly value: string;
		readonly state: 'editable' | 'disabled' | 'mixed';
		/** A blank group name becomes New Group; an empty terminal name restores its automatic title. */
		readonly emptyValue: string;
	};
	readonly appearance: {
		readonly icon: AppearanceCustomizationValue;
		readonly color: AppearanceCustomizationValue;
	};
	readonly capabilities: {
		readonly name: boolean;
		readonly customColor: boolean;
		readonly emoji: boolean;
	};
	/** The theme colors offered as presets, in order; session groups, workspaces and terminals pass `APPEARANCE_PRESET_COLORS`. */
	readonly palette: readonly IAppearanceColor[];
	/**
	 * Theme colors that are not offered but that a target can already have, for example a normal ANSI color stored
	 * before the presets. They only name the current color, for example in the accessible view.
	 */
	readonly otherColors?: readonly IAppearanceColor[];
	readonly initialControl?: AppearanceCustomizationControl;
	/** Gestures preceding the opening, for example the context click and Customize selection. */
	readonly initialInteractionCount?: number;
	readonly apply: (patch: IAppearanceCustomizationPatch) => void;
	/** Clears icon and color together. Used by Reset to Default only when {@link resetProperty} is not provided. */
	readonly reset: () => void;
	/** Clears only one appearance property, leaving the other property and the name unchanged. */
	readonly resetProperty?: (property: AppearanceCustomizationProperty) => void;
	readonly onClose: (summary: IAppearanceCustomizationSummary) => void;
}

export type AppearanceCustomizationProperty = 'icon' | 'color';

/** Options for {@link AppearanceCustomization.createMenuActions}, whose Reset to Default rows clear a single property. */
export interface IAppearanceMenuOptions extends Omit<IAppearanceCustomizationOptions, 'initialControl'> {
	readonly resetProperty: (property: AppearanceCustomizationProperty) => void;
}

export class AppearanceCustomizationModel {
	private readonly _onDidChange = new Emitter<void>();
	/** Fires after the model applied or reset a value. */
	readonly onDidChange: Event<void> = this._onDidChange.event;
	private readonly stopwatch = StopWatch.create();
	private closed = false;
	private pointerInteractions = 0;
	private keyboardInteractions = 0;
	usedIconFilter = false;
	usedCustomColor = false;
	name: string | undefined;
	icon: AppearanceCustomizationValue;
	color: AppearanceCustomizationValue;

	constructor(readonly options: IAppearanceCustomizationOptions) {
		this.name = options.name?.value;
		this.icon = options.appearance.icon;
		this.color = options.appearance.color;
	}

	get isDefault(): boolean {
		return this.icon === undefined && this.color === undefined;
	}

	interact(event: globalThis.Event | undefined): void {
		// Enter and Space on a button dispatch a click with no click count
		if (event?.type.startsWith('key') || event?.type === 'click' && (event as MouseEvent).detail === 0) {
			this.keyboardInteractions++;
		} else {
			this.pointerInteractions++;
		}
	}

	apply(patch: IAppearanceCustomizationPatch): void {
		const changed: { name?: string; icon?: string; color?: string } = {};
		for (const part of ['name', 'icon', 'color'] as const) {
			if (patch[part] !== undefined && patch[part] !== this[part]) {
				changed[part] = patch[part];
			}
		}
		if (Object.keys(changed).length === 0) {
			return;
		}
		this.options.apply(changed);
		Object.assign(this, changed);
		this._onDidChange.fire();
	}

	/** Takes values the host changed itself, without applying them again. */
	sync(appearance: { readonly icon: AppearanceCustomizationValue; readonly color: AppearanceCustomizationValue; readonly name?: string }): void {
		if (appearance.icon !== this.icon || appearance.color !== this.color || (appearance.name !== undefined && appearance.name !== this.name)) {
			this.icon = appearance.icon;
			this.color = appearance.color;
			if (appearance.name !== undefined) {
				this.name = appearance.name;
			}
			this._onDidChange.fire();
		}
	}

	isDefaultProperty(property: AppearanceCustomizationProperty): boolean {
		return this.options.resetProperty ? this[property] === undefined : this.isDefault;
	}

	/** Without a per-property callback, Reset to Default keeps its legacy meaning and clears both properties. */
	resetProperty(property: AppearanceCustomizationProperty): void {
		if (this.isDefaultProperty(property)) {
			return;
		}
		if (this.options.resetProperty) {
			this.options.resetProperty(property);
			this[property] = undefined;
			this._onDidChange.fire();
		} else {
			this.reset();
		}
	}

	reset(): void {
		this.options.reset();
		this.icon = undefined;
		this.color = undefined;
		this._onDidChange.fire();
	}

	summary(): IAppearanceCustomizationSummary {
		const changedParts: AppearanceCustomizationControl[] = [];
		if (this.name !== this.options.name?.value) {
			changedParts.push('name');
		}
		if (this.icon !== this.options.appearance.icon) {
			changedParts.push('icon');
		}
		if (this.color !== this.options.appearance.color) {
			changedParts.push('color');
		}
		return {
			hadChanges: changedParts.length > 0,
			changedParts,
			iconKind: this.icon === mixedAppearanceValue ? 'mixed' : getAppearanceIconKind(this.icon),
			colorKind: this.color === mixedAppearanceValue ? 'mixed' : getAppearanceColorKind(this.color),
			interactionCount: (this.options.initialInteractionCount ?? 0) + this.pointerInteractions + this.keyboardInteractions,
			pointerInteractionCount: this.pointerInteractions,
			keyboardInteractionCount: this.keyboardInteractions,
			usedIconFilter: this.usedIconFilter,
			usedCustomColor: this.usedCustomColor,
			durationMs: this.stopwatch.elapsed(),
		};
	}

	close(): void {
		if (!this.closed) {
			this.closed = true;
			this._onDidChange.dispose();
			this.options.onClose(this.summary());
		}
	}

	get isClosed(): boolean {
		return this.closed;
	}
}
