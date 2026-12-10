/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/unwrappedMixtape.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IUnwrappedExperience, IUnwrappedExperienceContext, IUnwrappedExperienceDescriptor } from './unwrappedCelebration.js';

/** Mixtape: Your year as a song. Press Play to hear it while the editor plays along. */
class UnwrappedMixtape extends Disposable implements IUnwrappedExperience {
	readonly moments: readonly string[] = ['finale'];
	readonly help: readonly string[] = [];
	private readonly element: HTMLElement;

	constructor(container: HTMLElement, private readonly context: IUnwrappedExperienceContext) {
		super();
		this.element = DOM.append(container, DOM.$('.unwrapped-mixtape'));
		this.element.tabIndex = 0;
		this._register(toDisposable(() => this.element.remove()));
		DOM.append(this.element, DOM.$('h2')).textContent = localize('unwrapped.mixtape.label', "Mixtape");
		const stats = DOM.append(this.element, DOM.$('ul'));
		for (const stat of this.context.year.finale) {
			DOM.append(stats, DOM.$('li')).textContent = stat.text;
		}
		this._register(this.context.renderShareActions(this.element, { onReplay: () => this.restart() }));
	}

	layout(_width: number, _height: number): void { }

	focus(): void {
		this.element.focus();
	}

	restart(): void { }

	setVisible(_visible: boolean): void { }

	showMoment(moment: string): boolean {
		return this.moments.includes(moment);
	}
}

export const unwrappedMixtape: IUnwrappedExperienceDescriptor = {
	id: 'mixtape',
	label: localize('unwrapped.mixtape.label', "Mixtape"),
	description: localize('unwrapped.mixtape.description', "Your year as a song. Press Play to hear it while the editor plays along."),
	create: (instantiationService, container, context) => instantiationService.createInstance(UnwrappedMixtape, container, context),
};
