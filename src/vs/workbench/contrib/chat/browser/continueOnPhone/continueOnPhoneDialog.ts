/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/continueOnPhone.css';
import { $, addDisposableListener, append, EventType } from '../../../../../base/browser/dom.js';
import { Dialog, DialogContentsAlignment } from '../../../../../base/browser/ui/dialog/dialog.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { parseLinkedText } from '../../../../../base/common/linkedText.js';
import { encodeQrCode, IQrCode } from '../../../../../base/common/qrCode.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { createWorkbenchDialogOptions } from '../../../../browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../services/host/browser/host.js';

const APP_STORE_URL = 'https://apps.apple.com/app/github/id1477376905';
const GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details?id=com.github.android';

/** The light modules around the symbol that scanners need to find it. */
const QUIET_ZONE_MODULES = 4;

export interface IContinueOnPhoneOptions {
	/** The page the phone opens, such as a GitHub task page, which GitHub Mobile opens in the app. */
	readonly url: URI;
	/** The title of the session the phone continues. */
	readonly title?: string;
}

/** Shows a QR code that opens a session in GitHub Mobile, and its link. */
export class ContinueOnPhoneDialog extends Disposable {

	private readonly _dialog: Dialog;

	constructor(
		private readonly _options: IContinueOnPhoneOptions,
		@ILayoutService layoutService: ILayoutService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IHostService hostService: IHostService,
		@IOpenerService private readonly _openerService: IOpenerService,
	) {
		super();
		const slots: { body?: HTMLElement } = {};
		this._dialog = this._register(new Dialog(
			layoutService.activeContainer,
			localize('continueOnPhone.title', "Open on Mobile"),
			[localize('continueOnPhone.close', "Close")],
			createWorkbenchDialogOptions({
				type: 'none',
				icon: Codicon.deviceMobile,
				cancelId: 0,
				alignment: DialogContentsAlignment.Vertical,
				renderBody: container => { slots.body = container; },
				extraClasses: ['continue-on-phone-dialog'],
			}, keybindingService, layoutService, hostService),
		));
		if (slots.body) {
			this._renderBody(slots.body);
		}
	}

	/** Shows the modal, and resolves once it closed. */
	async show(): Promise<void> {
		await this._dialog.show();
	}

	private _renderBody(container: HTMLElement): void {
		const url = this._options.url.toString(true);
		const element = append(container, $('.continue-on-phone'));
		append(element, $('p.continue-on-phone-description', undefined, this._options.title
			? localize('continueOnPhone.descriptionWithTitle', "Scan with your phone or tablet to open \"{0}\" in GitHub Mobile.", this._options.title)
			: localize('continueOnPhone.description', "Scan with your phone or tablet to open this session in GitHub Mobile.")));

		const qr = append(element, $('.continue-on-phone-qr', {
			role: 'img',
			'aria-label': localize('continueOnPhone.qrLabel', "QR code for {0}", url),
		}));
		qr.appendChild(renderQrCodeSvg(encodeQrCode(url)));

		this._appendLink(element, url, url, 'continue-on-phone-link');

		const hint = append(element, $('p.continue-on-phone-hint'));
		const getApp = localize({ key: 'continueOnPhone.getApp', comment: ['{Locked="]({0})"}', '{Locked="]({1})"}'] }, "Don't have GitHub Mobile? Get it for [iOS]({0}) or [Android]({1}).", APP_STORE_URL, GOOGLE_PLAY_URL);
		for (const node of parseLinkedText(getApp).nodes) {
			if (typeof node === 'string') {
				append(hint, node);
			} else {
				this._appendLink(hint, node.label, node.href);
			}
		}
	}

	private _appendLink(container: HTMLElement, label: string, href: string, className?: string): void {
		const link = append(container, $<HTMLAnchorElement>(className ? `a.${className}` : 'a', { href }, label));
		this._register(addDisposableListener(link, EventType.CLICK, e => {
			e.preventDefault();
			this._openerService.open(URI.parse(href), { openExternal: true });
		}));
	}
}

/**
 * Renders the symbol with its quiet zone as dark modules on a light background in every theme, since phone cameras
 * read inverted or low-contrast codes poorly.
 */
export function renderQrCodeSvg(code: IQrCode): SVGSVGElement {
	const namespace = 'http://www.w3.org/2000/svg';
	const extent = code.size + QUIET_ZONE_MODULES * 2;
	const svg = document.createElementNS(namespace, 'svg');
	svg.setAttribute('viewBox', `0 0 ${extent} ${extent}`);
	svg.setAttribute('shape-rendering', 'crispEdges');
	svg.setAttribute('aria-hidden', 'true');

	const background = document.createElementNS(namespace, 'rect');
	background.setAttribute('width', String(extent));
	background.setAttribute('height', String(extent));
	background.setAttribute('fill', '#ffffff');
	svg.appendChild(background);

	// One subpath per horizontal run of dark modules.
	let path = '';
	for (let y = 0; y < code.size; y++) {
		for (let x = 0; x < code.size; x++) {
			if (code.isDark(x, y)) {
				let run = 1;
				while (code.isDark(x + run, y)) {
					run++;
				}
				path += `M${x + QUIET_ZONE_MODULES} ${y + QUIET_ZONE_MODULES}h${run}v1h-${run}z`;
				x += run - 1;
			}
		}
	}
	const modules = document.createElementNS(namespace, 'path');
	modules.setAttribute('d', path);
	modules.setAttribute('fill', '#000000');
	svg.appendChild(modules);
	return svg;
}
