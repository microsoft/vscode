/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { decodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { registerMobileSheetNavigation } from '../../../../../workbench/contrib/sessions/browser/mobile/mobileSheetNavigation.js';
import { defineComponentFixture, defineThemedFixtureGroup } from '../../../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { MobileNavigationStack } from '../../../../browser/mobileNavigationStack.js';
import { MobileImageViewer } from '../../browser/mobileImageViewer.js';

export default defineThemedFixtureGroup({ path: 'sessions/mobile/' }, {
	Media: defineComponentFixture({
		virtualTime: { enabled: false },
		render: ({ container, disposableStore }) => {
			container.style.cssText = 'width: min(390px, 100vw); height: min(640px, 100vh); contain: layout;';
			const opener = dom.append(container, dom.$('button', { type: 'button' }, 'Open media'));
			const viewer = disposableStore.add(new MutableDisposable<MobileImageViewer>());
			const navigation = disposableStore.add(new MobileNavigationStack());
			disposableStore.add(registerMobileSheetNavigation(container, dismiss => navigation.registerSheet(dismiss)));
			disposableStore.add(dom.addDisposableListener(opener, dom.EventType.CLICK, () => {
				viewer.clear();
				opener.focus();
				viewer.value = new MobileImageViewer(container, {
					collection: {
						id: 'media', title: 'Media', sections: [{
							title: 'Attachments', images: [
								{ id: 'image', name: 'Image', mimeType: 'image/svg+xml', data: VSBuffer.fromString('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>') },
								// A one-frame, 16x16 VP8 clip exposes the browser's real playback controls.
								{ id: 'video', name: 'Video', mimeType: 'video/webm', data: decodeBase64('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIG7TbuMU6uEElTDZ1OsggEI7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmlSrXsYMPQkBNgIRMYXZmV0GETGF2ZhZUrmvIrgEAAAAAAAA/14EBc8WIAAAAAAAAAAGcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4Q7msoA4JCwgRC6gRCagQJVsIRVuYEBElTDZ6xzc6ljwItjxYgAAAAAAAAAAWfImEWjh0VOQ09ERVJEh4tMYXZjIGxpYnZweB9DtnWo54EAo6OBAACAEAIAnQEqEAAQAABHCIWFiJmEiAICAAwNYAD+/6tQgA==') },
								{ id: 'captioned', name: 'Captioned image', mimeType: 'image/svg+xml', data: VSBuffer.fromString('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>'), caption: 'The attachment shows the full conversation with the changes highlighted. '.repeat(5) },
							]
						}]
					},
					startIndex: 0,
				}, async () => { throw new Error('Expected inline media'); });
			}));
		},
	}),
});
