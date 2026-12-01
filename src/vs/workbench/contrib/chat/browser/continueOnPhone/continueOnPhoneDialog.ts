/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/continueOnPhone.css';
import { $, addDisposableListener, append, EventType } from '../../../../../base/browser/dom.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Dialog, DialogContentsAlignment } from '../../../../../base/browser/ui/dialog/dialog.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { encodeQrCode, IQrCode } from '../../../../../base/common/qrCode.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { createWorkbenchDialogOptions } from '../../../../browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../services/host/browser/host.js';

/** GitHub Mobile's landing page, which links to the App Store and Google Play. */
const GITHUB_MOBILE_URL = 'https://github.com/mobile';

/** The light modules around the symbol that scanners need to find it. */
const QUIET_ZONE_MODULES = 4;

export interface IContinueOnPhoneOptions {
	/** The page the phone opens, such as a GitHub task page, which GitHub Mobile opens in the app. */
	readonly url: URI;
	/** The title of the session the phone continues. */
	readonly title?: string;
}

/** Shows a QR code that continues a session on a phone, and its link for copying. */
export class ContinueOnPhoneDialog extends Disposable {

	private readonly _dialog: Dialog;

	constructor(
		private readonly _options: IContinueOnPhoneOptions,
		@ILayoutService layoutService: ILayoutService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IHostService hostService: IHostService,
		@IOpenerService private readonly _openerService: IOpenerService,
		@IClipboardService private readonly _clipboardService: IClipboardService,
	) {
		super();
		const slots: { body?: HTMLElement } = {};
		this._dialog = this._register(new Dialog(
			layoutService.activeContainer,
			localize('continueOnPhone.title', "Continue on Your Phone"),
			[localize('continueOnPhone.copyLink', "Copy Link"), localize('continueOnPhone.close', "Close")],
			createWorkbenchDialogOptions({
				type: 'none',
				icon: Codicon.deviceMobile,
				cancelId: 1,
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
		const result = await this._dialog.show();
		if (result.button === 0) {
			await this._clipboardService.writeText(this._options.url.toString(true));
			status(localize('continueOnPhone.copied', "Link copied"));
		}
	}

	private _renderBody(container: HTMLElement): void {
		const url = this._options.url.toString(true);
		const element = append(container, $('.continue-on-phone'));
		append(element, $('p.continue-on-phone-description', undefined, this._options.title
			? localize('continueOnPhone.descriptionWithTitle', "Scan the QR code with your phone's camera to continue \"{0}\" in GitHub Mobile.", this._options.title)
			: localize('continueOnPhone.description', "Scan the QR code with your phone's camera to continue in GitHub Mobile.")));

		const qr = append(element, $('.continue-on-phone-qr', {
			role: 'img',
			'aria-label': localize('continueOnPhone.qrLabel', "QR code for {0}", url),
		}));
		qr.appendChild(renderQrCodeSvg(encodeQrCode(url)));

		const link = append(element, $<HTMLAnchorElement>('a.continue-on-phone-link', { href: url }, url));
		this._register(addDisposableListener(link, EventType.CLICK, e => {
			e.preventDefault();
			this._openerService.open(this._options.url, { openExternal: true });
		}));

		const hint = append(element, $('p.continue-on-phone-hint', undefined, localize('continueOnPhone.noApp', "Don't have GitHub Mobile?"), ' '));
		const getApp = append(hint, $<HTMLAnchorElement>('a', { href: GITHUB_MOBILE_URL }, localize('continueOnPhone.getApp', "Get the app")));
		this._register(addDisposableListener(getApp, EventType.CLICK, e => {
			e.preventDefault();
			this._openerService.open(URI.parse(GITHUB_MOBILE_URL), { openExternal: true });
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
