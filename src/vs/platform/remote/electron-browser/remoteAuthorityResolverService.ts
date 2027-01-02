/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
//
import { DeferredPromise } from '../../../base/common/async.js';
import * as errors from '../../../base/common/errors.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { RemoteAuthorities, Schemas } from '../../../base/common/network.js';
import { URI } from '../../../base/common/uri.js';
import { ipcRenderer } from '../../../base/parts/sandbox/electron-browser/globals.js';
import { IProductService } from '../../product/common/productService.js';
import { REGISTER_REMOTE_RESOURCE_CHANNEL } from '../common/electronRemoteResources.js';
import { IRemoteAuthorityResolverService, IRemoteConnectionData, RemoteConnectionType, ResolvedAuthority, ResolvedOptions, ResolverResult } from '../common/remoteAuthorityResolver.js';
import { ElectronRemoteResourceLoader } from './electronRemoteResourceLoader.js';

export class RemoteAuthorityResolverService extends Disposable implements IRemoteAuthorityResolverService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeConnectionData = this._register(new Emitter<void>());
	public readonly onDidChangeConnectionData = this._onDidChangeConnectionData.event;

	private readonly _resolveAuthorityRequests: Map<string, DeferredPromise<ResolverResult>>;
	private readonly _remoteResourceRegistrations = new Map<string, Promise<void>>();
	private readonly _connectionTokens: Map<string, string>;
	private readonly _canonicalURIRequests: Map<string, { input: URI; result: DeferredPromise<URI> }>;
	private _canonicalURIProvider: ((uri: URI) => Promise<URI>) | null;

	constructor(
		@IProductService productService: IProductService,
		private readonly remoteResourceLoader: ElectronRemoteResourceLoader,
		private readonly registerRemoteResource: (authority: string, resource: string | undefined) => Promise<void> = async (authority, resource) => {
			await ipcRenderer.invoke(REGISTER_REMOTE_RESOURCE_CHANNEL, authority, resource);
		},
	) {
		super();
		this._resolveAuthorityRequests = new Map<string, DeferredPromise<ResolverResult>>();
		this._connectionTokens = new Map<string, string>();
		this._canonicalURIRequests = new Map();
		this._canonicalURIProvider = null;

		RemoteAuthorities.setServerRootPath(productService, undefined); // on the desktop we don't support custom server base paths
	}

	resolveAuthority(authority: string): Promise<ResolverResult> {
		if (!this._resolveAuthorityRequests.has(authority)) {
			this._resolveAuthorityRequests.set(authority, new DeferredPromise());
		}
		return this._resolveAuthorityRequests.get(authority)!.p;
	}

	async getCanonicalURI(uri: URI): Promise<URI> {
		const key = uri.toString();
		const existing = this._canonicalURIRequests.get(key);
		if (existing) {
			return existing.result.p;
		}

		const result = new DeferredPromise<URI>();
		this._canonicalURIProvider?.(uri).then((uri) => result.complete(uri), (err) => result.error(err));
		this._canonicalURIRequests.set(key, { input: uri, result });
		return result.p;
	}

	getConnectionData(authority: string): IRemoteConnectionData | null {
		if (!this._resolveAuthorityRequests.has(authority)) {
			return null;
		}
		const request = this._resolveAuthorityRequests.get(authority)!;
		if (!request.isResolved) {
			return null;
		}
		const connectionToken = this._connectionTokens.get(authority) ?? request.value!.authority.connectionToken;
		return {
			connectTo: request.value!.authority.connectTo,
			connectionToken: connectionToken
		};
	}

	_clearResolvedAuthority(authority: string): void {
		this._remoteResourceRegistrations.delete(authority);
		this.registerRemoteResource(authority, undefined).catch(errors.onUnexpectedError);
		if (this._resolveAuthorityRequests.has(authority)) {
			this._resolveAuthorityRequests.get(authority)!.cancel();
			this._resolveAuthorityRequests.delete(authority);
		}
	}

	_setResolvedAuthority(resolvedAuthority: ResolvedAuthority, options?: ResolvedOptions): void {
		if (this._resolveAuthorityRequests.has(resolvedAuthority.authority)) {
			const request = this._resolveAuthorityRequests.get(resolvedAuthority.authority)!;
			if (resolvedAuthority.connectTo.type === RemoteConnectionType.WebSocket) {
				RemoteAuthorities.set(resolvedAuthority.authority, resolvedAuthority.connectTo.host, resolvedAuthority.connectTo.port);
			} else {
				RemoteAuthorities.setDelegate(this.remoteResourceLoader.getResourceUriProvider());
			}
			const connectionToken = this._connectionTokens.get(resolvedAuthority.authority) ?? resolvedAuthority.connectionToken;
			const resource = resolvedAuthority.connectTo.type === RemoteConnectionType.WebSocket
				? this.getRemoteResourceUrl(resolvedAuthority.authority, connectionToken)
				: undefined;
			const registered = this.registerRemoteResource(resolvedAuthority.authority, resource);
			this._remoteResourceRegistrations.set(resolvedAuthority.authority, registered);
			registered.then(() => {
				if (this._resolveAuthorityRequests.get(resolvedAuthority.authority) === request && this._remoteResourceRegistrations.get(resolvedAuthority.authority) === registered) {
					if (connectionToken !== (this._connectionTokens.get(resolvedAuthority.authority) ?? resolvedAuthority.connectionToken)) {
						this._setResolvedAuthority(resolvedAuthority, options);
						return;
					}
					if (connectionToken !== undefined) {
						RemoteAuthorities.setConnectionToken(resolvedAuthority.authority, connectionToken);
					}
					request.complete({ authority: resolvedAuthority, options });
					this._onDidChangeConnectionData.fire();
				}
			}, error => {
				if (this._remoteResourceRegistrations.get(resolvedAuthority.authority) === registered) {
					request.error(error);
				} else {
					errors.onUnexpectedError(error);
				}
			});
		}
	}

	_setResolvedAuthorityError(authority: string, err: any): void {
		if (this._resolveAuthorityRequests.has(authority)) {
			const request = this._resolveAuthorityRequests.get(authority)!;
			// Avoid that this error makes it to telemetry
			request.error(errors.ErrorNoTelemetry.fromError(err));
		}
	}

	async _setAuthorityConnectionToken(authority: string, connectionToken: string): Promise<void> {
		const connectionData = this.getConnectionData(authority);
		if (connectionData?.connectTo.type === RemoteConnectionType.WebSocket) {
			await this.registerRemoteResource(authority, this.getRemoteResourceUrl(authority, connectionToken));
		} else if (this._resolveAuthorityRequests.get(authority)?.isResolved === false) {
			this._connectionTokens.set(authority, connectionToken);
			return;
		}
		this._connectionTokens.set(authority, connectionToken);
		RemoteAuthorities.setConnectionToken(authority, connectionToken);
		this._onDidChangeConnectionData.fire();
	}

	private getRemoteResourceUrl(authority: string, connectionToken: string | undefined): string | undefined {
		const resource = RemoteAuthorities.rewrite(URI.from({ scheme: Schemas.vscodeRemote, authority, path: '/' }));
		if (resource.scheme !== Schemas.vscodeRemoteResource) {
			return undefined;
		}
		const query = new URLSearchParams({ path: '/' });
		if (connectionToken !== undefined) {
			query.set('tkn', connectionToken);
		}
		return resource.with({ query: query.toString() }).toString(true);
	}

	_setCanonicalURIProvider(provider: (uri: URI) => Promise<URI>): void {
		this._canonicalURIProvider = provider;
		this._canonicalURIRequests.forEach(({ result, input }) => {
			this._canonicalURIProvider!(input).then((uri) => result.complete(uri), (err) => result.error(err));
		});
	}
}
