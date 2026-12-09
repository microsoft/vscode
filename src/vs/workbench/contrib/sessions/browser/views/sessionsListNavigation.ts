/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { IObservable, observableValue } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';

/** A contributed custom-view destination, shared by both sidebar layouts. */
export interface ISessionsListNavigationItem {
	readonly id: string;
	readonly label: string;
	readonly icon: ThemeIcon;
	readonly viewId: string;
	readonly when: ContextKeyExpression;
}

const registeredItems = observableValue<readonly ISessionsListNavigationItem[]>('sessionsListNavigationItems', []);
export const sessionsListNavigationItems: IObservable<readonly ISessionsListNavigationItem[]> = registeredItems;

export function registerSessionsListNavigationItem(item: ISessionsListNavigationItem): IDisposable {
	registeredItems.set([...registeredItems.get(), item], undefined);
	return toDisposable(() => registeredItems.set(registeredItems.get().filter(candidate => candidate !== item), undefined));
}
