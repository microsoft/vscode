/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../base/browser/dom.js';
import { ISerializableView } from '../../../../base/browser/ui/grid/grid.js';
import { Emitter } from '../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { derived, IObservable, observableValue } from '../../../../base/common/observable.js';
import { MenuActivityBar } from '../activitybar/menuActivityBar.js';

/** The space the column keeps beside the bar, towards the parts next to it. */
const COLUMN_GAP = 4;

/**
 * The fixed-width column of a window's grid, beside its activity bar, that the Sessions Activity Bar of the window's
 * Sessions list shows in: spanning the window's height from the title bar to the status bar, like the activity bar.
 * The window shows it while a bar is in it; see {@link occupied}.
 */
export class SessionsActivityBarColumn implements ISerializableView {

	static readonly ID = 'workbench.parts.sessionsActivityBarColumn';

	readonly element = $('.sessions-activity-bar-column');

	readonly minimumWidth = MenuActivityBar.getWidth(false) + COLUMN_GAP;
	readonly maximumWidth = this.minimumWidth;
	readonly minimumHeight = 0;
	readonly maximumHeight = Number.POSITIVE_INFINITY;

	private readonly _onDidChange = new Emitter<undefined>();
	readonly onDidChange = this._onDidChange.event;

	private readonly occupants: object[] = [];
	private readonly _occupant = observableValue<object | undefined>(this, undefined);
	/** The bar that the column shows: of the shown bars, the one shown last, as a window can have more than one Sessions list. */
	readonly occupant: IObservable<object | undefined> = this._occupant;
	/** Whether a shown bar is in the column. */
	readonly occupied: IObservable<boolean> = derived(this, reader => this._occupant.read(reader) !== undefined);

	setOccupied(occupant: object, occupied: boolean): void {
		const index = this.occupants.indexOf(occupant);
		if (occupied === (index !== -1)) {
			return;
		}
		if (occupied) {
			this.occupants.push(occupant);
		} else {
			this.occupants.splice(index, 1);
		}
		this._occupant.set(this.occupants.at(-1), undefined);
	}

	layout(): void { }

	toJSON(): object {
		return { type: SessionsActivityBarColumn.ID };
	}

	dispose(): void {
		this._onDidChange.dispose();
	}
}

const hosts = new Map<HTMLElement, SessionsActivityBarColumn>();

/** Registers `column` for the Sessions lists within `scope`, such as a window. */
export function registerSessionsActivityBarHost(scope: HTMLElement, column: SessionsActivityBarColumn): IDisposable {
	hosts.set(scope, column);
	return toDisposable(() => {
		if (hosts.get(scope) === column) {
			hosts.delete(scope);
		}
	});
}

/** The column registered for the nearest scope among `element` and its ancestors. */
export function findSessionsActivityBarHost(element: HTMLElement): SessionsActivityBarColumn | undefined {
	for (let candidate: HTMLElement | null = element; candidate; candidate = candidate.parentElement) {
		const host = hosts.get(candidate);
		if (host) {
			return host;
		}
	}
	return undefined;
}
