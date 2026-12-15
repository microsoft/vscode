/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IIssueInput, ownerRepository } from '../common/actionPlatformNewTaskForm.js';

/**
 * Discreet badge of the header with the provider icon, the repository and the number of the issue a task comes from; a click opens the issue.
 */
export class NewTaskSourceBadge extends Disposable {

	readonly element: HTMLButtonElement;

	constructor(parent: HTMLElement, issue: IIssueInput, hoverService: IHoverService, openerService: IOpenerService) {
		super();

		const repository = ownerRepository(issue.url);
		const name = repository?.split('/').pop() ?? repository ?? '';
		const label = name ? localize('actionPlatform.newTask.sourceLabel', "{0} #{1}", name, issue.number) : `#${issue.number}`;
		const tooltip = localize('actionPlatform.newTask.sourceTooltip', "Open {0} in the browser\n{1}", repository ? `${repository}#${issue.number}` : `#${issue.number}`, issue.title || issue.url);

		this.element = append(parent, $<HTMLButtonElement>('button.ap-nt-source'));
		this.element.type = 'button';
		this.element.setAttribute('aria-label', tooltip);
		append(this.element, $(`span${ThemeIcon.asCSSSelector(Codicon.github)}`));
		append(this.element, $('span.ap-nt-source-label')).textContent = label;
		append(this.element, $(`span${ThemeIcon.asCSSSelector(Codicon.linkExternal)}`));
		this._register(hoverService.setupDelayedHover(this.element, { content: tooltip }));
		this._register(addDisposableListener(this.element, EventType.CLICK, () => openerService.open(URI.parse(issue.url), { openExternal: true })));
	}
}
