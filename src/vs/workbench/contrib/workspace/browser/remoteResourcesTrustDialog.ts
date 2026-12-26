/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/workspaceTrustRequest.css';
import { $, addDisposableListener, append, DisposableResizeObserver, EventHelper, EventType, getWindow } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { DomScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { ScrollbarVisibility } from '../../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { createWorkbenchDialogOptions } from '../../../browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../services/host/browser/host.js';

const LEARN_MORE_URL = 'https://aka.ms/vscode-workspace-trust';

/** The localized text of a request to trust resources on a remote agent environment. */
export interface IRemoteResourcesTrustDialogContent {
	readonly message: string;
	readonly trustLabel: string;
	readonly instruction: string;
	readonly environment: string;
	readonly scope: string;
	readonly resourceIcon: ThemeIcon;
	readonly resources: readonly string[];
	readonly saved: string;
}

/**
 * Asks to trust resources on a remote agent environment. It renders its own body so the
 * resource list uses the workbench scrollbar instead of a native one.
 */
export class RemoteResourcesTrustDialog extends Disposable {

	constructor(
		private readonly content: IRemoteResourcesTrustDialogContent,
		@ILayoutService private readonly layoutService: ILayoutService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IHostService private readonly hostService: IHostService,
		@IOpenerService private readonly openerService: IOpenerService,
	) {
		super();
	}

	/** Resolves `true` when the user chooses to trust the resources. */
	async show(): Promise<boolean> {
		const store = this._register(new DisposableStore());
		try {
			let body: IRemoteResourcesTrustBody | undefined;
			const options = createWorkbenchDialogOptions({
				type: 'info',
				icon: Codicon.shield,
				cancelId: 1,
				renderBody: container => body = store.add(renderRemoteResourcesTrustBody(container, this.content, this.openerService)),
			}, this.keybindingService, this.layoutService, this.hostService);
			const dialog = store.add(new Dialog(
				this.layoutService.activeContainer,
				this.content.message,
				[this.content.trustLabel, localize('remoteTrustCancel', "Cancel")],
				{
					...options,
					// The list has nothing to focus, so its scroll keys work from the dialog's link and buttons
					keyEventProcessor: event => {
						if (!body?.scrollByKeyboard(event)) {
							options.keyEventProcessor?.(event);
						}
					},
				},
			));
			const result = dialog.show();
			// The dialog is visible once shown, so the list can measure its content
			body?.layout();
			return (await result).button === 0;
		} finally {
			store.dispose();
		}
	}
}

export interface IRemoteResourcesTrustBody extends IDisposable {
	/** Measures the resource list again after the body becomes visible. */
	layout(): void;
	/** Scrolls the resource list for Up, Down, Page Up, and Page Down; returns whether it handled the key. */
	scrollByKeyboard(event: StandardKeyboardEvent): boolean;
}

export function renderRemoteResourcesTrustBody(container: HTMLElement, content: IRemoteResourcesTrustDialogContent, openerService: IOpenerService): IRemoteResourcesTrustBody {
	const store = new DisposableStore();
	container.classList.add('workspace-trust-request');

	append(container, $('p.workspace-trust-instruction')).textContent = content.instruction;

	const environment = append(container, $('p.workspace-trust-environment'));
	append(environment, renderDecorativeIcon(Codicon.remote));
	append(environment, $('span')).textContent = content.environment;

	const scope = append(container, $('p.workspace-trust-scope'));
	scope.id = 'workspace-trust-scope';
	scope.textContent = content.scope;

	const resources = append(container, $('.workspace-trust-resources'));
	const list = $('ul');
	list.setAttribute('aria-labelledby', scope.id);
	for (const resource of content.resources) {
		const item = append(list, $('li'));
		append(item, renderDecorativeIcon(content.resourceIcon));
		append(item, $('span')).textContent = resource;
	}
	const scrollable = store.add(new DomScrollableElement(list, {
		vertical: ScrollbarVisibility.Auto,
		horizontal: ScrollbarVisibility.Hidden,
		useShadows: false,
	}));
	append(resources, scrollable.getDomNode());
	// Moving a screen reader's reading cursor through the list scrolls it natively
	store.add(addDisposableListener(list, EventType.SCROLL, () => scrollable.scanDomNode()));
	const resizeObserver = store.add(new DisposableResizeObserver('workspaceTrustResources', () => scrollable.scanDomNode(), getWindow(container)));
	store.add(resizeObserver.observe(list));

	append(container, $('p.workspace-trust-saved')).textContent = content.saved;

	const learnMore = append(append(container, $('p.workspace-trust-learn-more')), $<HTMLAnchorElement>('a'));
	learnMore.textContent = localize('remoteTrustLearnMore', "Learn more about Workspace Trust");
	learnMore.href = LEARN_MORE_URL;
	store.add(addDisposableListener(learnMore, EventType.CLICK, e => {
		EventHelper.stop(e, true);
		void openerService.open(URI.parse(LEARN_MORE_URL), { skipValidation: true });
	}));

	return {
		layout: () => scrollable.scanDomNode(),
		scrollByKeyboard: event => {
			const line = Math.max(1, Math.min(list.firstElementChild?.clientHeight ?? 0, Math.floor(list.clientHeight / 2)));
			const page = Math.max(list.clientHeight - line, 1);
			const delta = event.equals(KeyCode.UpArrow) ? -line
				: event.equals(KeyCode.DownArrow) ? line
					: event.equals(KeyCode.PageUp) ? -page
						: event.equals(KeyCode.PageDown) ? page
							: 0;
			if (!delta || list.scrollHeight <= list.clientHeight) {
				return false;
			}
			EventHelper.stop(event, true);
			list.scrollTop += delta;
			scrollable.scanDomNode();
			return true;
		},
		dispose: () => store.dispose(),
	};
}

function renderDecorativeIcon(icon: ThemeIcon): HTMLElement {
	const element = renderIcon(icon);
	element.setAttribute('aria-hidden', 'true');
	return element;
}
