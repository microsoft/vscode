/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IOpener, IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IOpenURLOptions } from '../../../../../platform/url/common/url.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../environment/browser/environmentService.js';
import { BrowserURLService } from '../../browser/urlService.js';

suite('BrowserURLService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const uri = URI.parse('vscode-insiders://test.ha-poc-ext/pwn?proof=HA');

	function createService(): { service: BrowserURLService; callback: Emitter<URI>; opener: IOpener } {
		const callback = store.add(new Emitter<URI>());
		const environmentService = upcastPartial<IBrowserWorkbenchEnvironmentService>({
			options: { urlCallbackProvider: { onCallback: callback.event, create: () => uri } }
		});
		let opener: IOpener | undefined;
		const openerService = upcastPartial<IOpenerService>({
			registerOpener: value => {
				opener = value;
				return toDisposable(() => { opener = undefined; });
			}
		});
		const productService = upcastPartial<IProductService>({ urlProtocol: 'vscode-insiders' });
		const service = store.add(new BrowserURLService(environmentService, openerService, productService));
		assert.ok(opener);
		return { service, callback, opener };
	}

	test('callback URIs reach handlers without bypassing consent', async () => {
		const { service, callback } = createService();
		const handled = new Promise<{ uri: string; trusted: boolean }>(resolve => {
			store.add(service.registerHandler({
				handleURL: async (resource, options) => {
					resolve({ uri: resource.toString(), trusted: options?.trusted === true });
					return true;
				}
			}));
		});

		callback.fire(uri);
		assert.deepStrictEqual(await handled, { uri: uri.toString(), trusted: false });
	});

	test('opened protocol URIs require consent unless explicitly trusted by the caller', async () => {
		const { service, opener } = createService();
		const calls: { uri: string; trusted: boolean }[] = [];
		store.add(service.registerHandler({
			handleURL: async (resource, options?: IOpenURLOptions) => {
				calls.push({ uri: resource.toString(), trusted: options?.trusted === true });
				return true;
			}
		}));

		const external = await opener.open(uri, { openExternal: true });
		const internal = await opener.open(uri);
		const explicitlyTrusted = await service.open(uri, { trusted: true });
		assert.deepStrictEqual({ external, internal, explicitlyTrusted, calls }, {
			external: false,
			internal: true,
			explicitlyTrusted: true,
			calls: [{ uri: uri.toString(), trusted: false }, { uri: uri.toString(), trusted: true }]
		});
	});
});
