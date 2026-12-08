/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getWindow } from '../../../../base/browser/dom.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';

export function getNotificationActivityBarColumnWidth(container: HTMLElement): number {
	return container.classList.contains('agent-sessions-workbench') && container.classList.contains('session-activity-bar-column-visible')
		? parseFloat(container.style.getPropertyValue('--session-activity-bar-column-width')) || 34
		: 0;
}

export function observeNotificationActivityBarColumn(container: HTMLElement, onChange: () => void): IDisposable {
	if (!container.classList.contains('agent-sessions-workbench')) {
		return Disposable.None;
	}

	let width = getNotificationActivityBarColumnWidth(container);
	const observer = new (getWindow(container).MutationObserver)(() => {
		const currentWidth = getNotificationActivityBarColumnWidth(container);
		if (width !== currentWidth) {
			width = currentWidth;
			onChange();
		}
	});
	observer.observe(container, { attributes: true, attributeFilter: ['class', 'style'] });
	return toDisposable(() => observer.disconnect());
}
