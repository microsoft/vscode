/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { RemoteAuthorities, Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import product from '../../../product/common/product.js';
import { IProductService } from '../../../product/common/productService.js';
import { RemoteAuthorityResolverError, RemoteAuthorityResolverErrorCode, WebSocketRemoteConnection } from '../../common/remoteAuthorityResolver.js';
import { RemoteAuthorityResolverService } from '../../electron-browser/remoteAuthorityResolverService.js';
import { ElectronRemoteResourceLoader } from '../../electron-browser/electronRemoteResourceLoader.js';

suite('RemoteAuthorityResolverService', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('issue #147318: RemoteAuthorityResolverError keeps the same type', async () => {
		const productService: IProductService = { _serviceBrand: undefined, ...product };
		const service = new RemoteAuthorityResolverService(productService, new (mock<ElectronRemoteResourceLoader>())(), async () => { });
		const result = service.resolveAuthority('test+x');
		service._setResolvedAuthorityError('test+x', new RemoteAuthorityResolverError('something', RemoteAuthorityResolverErrorCode.TemporarilyNotAvailable));
		try {
			await result;
			assert.fail();
		} catch (err) {
			assert.strictEqual(RemoteAuthorityResolverError.isTemporarilyNotAvailable(err), true);
		}
		service.dispose();
	});

	test('getConnectionData falls back to the resolved authority token', async () => {
		const productService: IProductService = { _serviceBrand: undefined, ...product };
		const service = new RemoteAuthorityResolverService(productService, new (mock<ElectronRemoteResourceLoader>())(), async () => { });
		const result = service.resolveAuthority('test+x');
		service._setResolvedAuthority({ authority: 'test+x', connectTo: new WebSocketRemoteConnection('localhost', 1234), connectionToken: 'abc' });
		await result;
		assert.strictEqual(service.getConnectionData('test+x')?.connectionToken, 'abc');
		service._setAuthorityConnectionToken('test+x', 'env');
		assert.strictEqual(service.getConnectionData('test+x')?.connectionToken, 'env');
		service.dispose();
	});

	test('waits for endpoint registration and registers a token changed during resolution', async () => {
		const productService: IProductService = { _serviceBrand: undefined, ...product };
		const registered = new DeferredPromise<void>();
		const resources: (string | undefined)[] = [];
		const service = new RemoteAuthorityResolverService(productService, new (mock<ElectronRemoteResourceLoader>())(), async (_authority, resource) => {
			resources.push(resource);
			await registered.p;
		});
		try {
			const result = service.resolveAuthority('test+registration');
			service._setResolvedAuthority({ authority: 'test+registration', connectTo: new WebSocketRemoteConnection('::1', 1234), connectionToken: 'initial' });
			assert.strictEqual(service.getConnectionData('test+registration'), null);
			service._setAuthorityConnectionToken('test+registration', 'rotated');
			await registered.complete();
			await result;
			const updated = Event.toPromise(service.onDidChangeConnectionData);
			service._setAuthorityConnectionToken('test+registration', 'final');
			await updated;
			service._clearResolvedAuthority('test+registration');

			assert.deepStrictEqual(resources.map(resource => {
				if (resource === undefined) {
					return undefined;
				}
				const uri = URI.parse(resource);
				return { scheme: uri.scheme, authority: uri.authority, path: uri.path, token: new URLSearchParams(uri.query).get('tkn') };
			}), [
				{ scheme: Schemas.vscodeRemoteResource, authority: '[::1]:1234', path: `${RemoteAuthorities.getServerRootPath()}/${Schemas.vscodeRemoteResource}`, token: 'initial' },
				{ scheme: Schemas.vscodeRemoteResource, authority: '[::1]:1234', path: `${RemoteAuthorities.getServerRootPath()}/${Schemas.vscodeRemoteResource}`, token: 'rotated' },
				{ scheme: Schemas.vscodeRemoteResource, authority: '[::1]:1234', path: `${RemoteAuthorities.getServerRootPath()}/${Schemas.vscodeRemoteResource}`, token: 'final' },
				undefined,
			]);
		} finally {
			service.dispose();
		}
	});

	test('propagates endpoint registration failures to authority resolution', async () => {
		const productService: IProductService = { _serviceBrand: undefined, ...product };
		const service = new RemoteAuthorityResolverService(productService, new (mock<ElectronRemoteResourceLoader>())(), async () => {
			throw new Error('registration failed');
		});
		try {
			const result = service.resolveAuthority('test+failure');
			service._setResolvedAuthority({ authority: 'test+failure', connectTo: new WebSocketRemoteConnection('localhost', 1234), connectionToken: undefined });
			await assert.rejects(result, /registration failed/);
		} finally {
			service.dispose();
		}
	});

	test('ignores superseded endpoint registrations', async () => {
		const productService: IProductService = { _serviceBrand: undefined, ...product };
		const registrations: DeferredPromise<void>[] = [];
		const service = new RemoteAuthorityResolverService(productService, new (mock<ElectronRemoteResourceLoader>())(), () => {
			const registration = new DeferredPromise<void>();
			registrations.push(registration);
			return registration.p;
		});
		try {
			const result = service.resolveAuthority('test+replacement');
			service._setResolvedAuthority({ authority: 'test+replacement', connectTo: new WebSocketRemoteConnection('localhost', 1234), connectionToken: undefined });
			service._setResolvedAuthority({ authority: 'test+replacement', connectTo: new WebSocketRemoteConnection('localhost', 5678), connectionToken: undefined });
			await registrations[0].complete();
			assert.strictEqual(service.getConnectionData('test+replacement'), null);
			await registrations[1].complete();
			await result;
			assert.deepStrictEqual(service.getConnectionData('test+replacement'), {
				connectTo: new WebSocketRemoteConnection('localhost', 5678),
				connectionToken: undefined,
			});
		} finally {
			service.dispose();
		}
	});
});
