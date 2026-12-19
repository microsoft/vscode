/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as http from 'http';
import type * as https from 'https';
import { pipeline, type Readable } from 'stream';
import { parse as parseUrl } from 'url';
import { Promises, timeout } from '../../../base/common/async.js';
import { streamToBufferReadableStream } from '../../../base/common/buffer.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { CancellationError, getErrorMessage } from '../../../base/common/errors.js';
import * as streams from '../../../base/common/stream.js';
import { isBoolean, isNumber } from '../../../base/common/types.js';
import { IHeaders, IRequestContext, IRequestOptions } from '../../../base/parts/request/common/request.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { INativeEnvironmentService } from '../../environment/common/environment.js';
import { getResolvedShellEnv } from '../../shell/node/shellEnv.js';
import { ILogService } from '../../log/common/log.js';
import { AbstractRequestService, AuthInfo, Credentials, IRequestService, systemCertificatesNodeDefault } from '../common/request.js';
import { Agent, getProxyAgent } from './proxy.js';
import { createGunzip } from 'zlib';

const TRANSIENT_ERROR_CODES = new Set([
	'EAI_AGAIN',     // DNS lookup timed out
	'ECONNREFUSED',  // Connection refused by server
	'EHOSTDOWN',     // Host is down
	'EHOSTUNREACH',  // No route to host
	'ENETDOWN',      // Network is down
	'ENETUNREACH',   // Network is unreachable
	'EPROTO'         // Protocol error (TLS/SSL handshake failure)
]);

const IDEMPOTENT_HTTP_METHODS_REGEX = /^(GET|HEAD|OPTIONS)$/i;
const ORIGIN_CREDENTIAL_HEADERS = new Set(['authorization', 'cookie', 'cookie2']);

function isTransientError(error: unknown): boolean {
	if (error instanceof Error) {
		const code = (error as NodeJS.ErrnoException).code;
		return !!code && TRANSIENT_ERROR_CODES.has(code);
	}
	return false;
}

export interface IRawRequestFunction {
	(options: http.RequestOptions, callback?: (res: http.IncomingMessage) => void): http.ClientRequest;
}

export interface NodeRequestOptions extends IRequestOptions {
	agent?: Agent;
	strictSSL?: boolean;
	ca?: string[];
	isChromiumNetwork?: boolean;
	getRawRequest?(options: IRequestOptions): IRawRequestFunction;
}

/**
 * This service exposes the `request` API, while using the global
 * or configured proxy settings.
 */
export class RequestService extends AbstractRequestService implements IRequestService {

	declare readonly _serviceBrand: undefined;

	private proxyUrl?: string;
	private strictSSL: boolean | undefined;
	private authorization?: string;
	private shellEnvErrorLogged?: boolean;
	private certificatesErrorLogged?: boolean;

	constructor(
		private readonly machine: 'local' | 'remote',
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@INativeEnvironmentService private readonly environmentService: INativeEnvironmentService,
		@ILogService logService: ILogService,
	) {
		super(logService);
		this.configure();
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('http')) {
				this.configure();
			}
		}));
	}

	private configure() {
		this.proxyUrl = this.getConfigValue<string>('http.proxy');
		this.strictSSL = !!this.getConfigValue<boolean>('http.proxyStrictSSL');
		this.authorization = this.getConfigValue<string>('http.proxyAuthorization');
	}

	async request(options: NodeRequestOptions, token: CancellationToken): Promise<IRequestContext> {
		const { proxyUrl, strictSSL } = this;

		let shellEnv: typeof process.env | undefined = undefined;
		try {
			shellEnv = await getResolvedShellEnv(this.configurationService, this.logService, this.environmentService.args, process.env);
		} catch (error) {
			if (!this.shellEnvErrorLogged) {
				this.shellEnvErrorLogged = true;
				this.logService.error(`resolving shell environment failed`, getErrorMessage(error));
			}
		}

		const env = {
			...process.env,
			...shellEnv
		};
		const ca = options.isChromiumNetwork ? undefined : await this.getTrustedCertificates(options.url);
		const agent = options.agent ? options.agent : await getProxyAgent(options.url || '', env, { proxyUrl, strictSSL, ca });

		options.agent = agent;
		options.strictSSL = strictSSL;
		options.ca ??= ca;

		// Chromium fails requests that set Proxy-* headers with net::ERR_INVALID_ARGUMENT and authenticates with the proxy itself.
		if (this.authorization && !options.isChromiumNetwork) {
			options.headers = {
				...(options.headers || {}),
				'Proxy-Authorization': this.authorization
			};
		}

		return this.logAndRequest(options, () => nodeRequest(options, token));
	}

	async resolveProxy(url: string): Promise<string | undefined> {
		return undefined; // currently not implemented in node
	}

	async lookupAuthorization(authInfo: AuthInfo): Promise<Credentials | undefined> {
		return undefined; // currently not implemented in node
	}

	async lookupKerberosAuthorization(urlStr: string): Promise<string | undefined> {
		try {
			const spnConfig = this.getConfigValue<string>('http.proxyKerberosServicePrincipal');
			const response = await lookupKerberosAuthorization(urlStr, spnConfig, this.logService, 'RequestService#lookupKerberosAuthorization');
			return 'Negotiate ' + response;
		} catch (err) {
			this.logService.debug('RequestService#lookupKerberosAuthorization Kerberos authentication failed', err);
			return undefined;
		}
	}

	async loadCertificates(): Promise<string[]> {
		const proxyAgent = await import('@vscode/proxy-agent');
		return proxyAgent.loadSystemCertificates({
			loadSystemCertificatesFromNode: () => this.getConfigValue<boolean>('http.systemCertificatesNode', systemCertificatesNodeDefault),
			log: this.logService,
		});
	}

	/**
	 * The CA certificates to trust for an HTTPS request made with Node.js networking: the system certificates when
	 * `http.systemCertificates` is enabled, together with Node.js' default certificates (including those from
	 * `NODE_EXTRA_CA_CERTS`), which an explicit `ca` would otherwise replace.
	 */
	private async getTrustedCertificates(url: string | undefined): Promise<string[] | undefined> {
		if (!url || parseUrl(url).protocol !== 'https:' || !this.getConfigValue<boolean>('http.systemCertificates', true)) {
			return undefined;
		}
		try {
			const [{ getCACertificates }, systemCertificates] = await Promise.all([import('tls'), this.loadCertificates()]);
			return systemCertificates.length ? [...getCACertificates('default'), ...systemCertificates] : undefined;
		} catch (error) {
			if (!this.certificatesErrorLogged) {
				this.certificatesErrorLogged = true;
				this.logService.error(`loading system certificates failed`, getErrorMessage(error));
			}
			return undefined;
		}
	}

	private getConfigValue<T>(key: string, fallback?: T): T | undefined {
		if (this.machine === 'remote') {
			return this.configurationService.getValue<T>(key);
		}
		const values = this.configurationService.inspect<T>(key);
		return values.userLocalValue ?? values.defaultValue ?? fallback;
	}
}

export async function lookupKerberosAuthorization(urlStr: string, spnConfig: string | undefined, logService: ILogService, logPrefix: string) {
	const importKerberos = await import('kerberos');
	const kerberos = importKerberos.default || importKerberos;
	const url = new URL(urlStr);
	const spn = spnConfig
		|| (process.platform === 'win32' ? `HTTP/${url.hostname}` : `HTTP@${url.hostname}`);
	logService.debug(`${logPrefix} Kerberos authentication lookup`, `proxyURL:${url}`, `spn:${spn}`);
	const client = await kerberos.initializeClient(spn);
	return client.step('');
}

async function getNodeRequest(options: IRequestOptions): Promise<IRawRequestFunction> {
	const endpoint = parseUrl(options.url!);
	const module = endpoint.protocol === 'https:' ? await import('https') : await import('http');

	return module.request;
}

function resolveRedirectTarget(currentUrl: string, location: string): { url: string; crossOrigin: boolean } | undefined {
	try {
		const current = new URL(currentUrl);
		const target = new URL(location, current);
		if (target.protocol === 'http:' || target.protocol === 'https:') {
			return { url: target.toString(), crossOrigin: current.origin !== target.origin };
		}
	} catch {
		// An invalid redirect is returned to the caller without following it.
	}
	return undefined;
}

function stripRedirectHeaders(headers: IHeaders | undefined, crossOrigin: boolean, removeBody: boolean): IHeaders | undefined {
	if (!headers || (!crossOrigin && !removeBody)) {
		return headers;
	}
	const result: IHeaders = {};
	for (const name of Object.keys(headers)) {
		const normalizedName = name.toLowerCase();
		if (crossOrigin && ORIGIN_CREDENTIAL_HEADERS.has(normalizedName)) {
			continue;
		}
		switch (normalizedName) {
			case 'content-type':
			case 'content-encoding':
			case 'content-language':
			case 'content-location':
			case 'content-length':
			case 'origin':
				if (removeBody) {
					continue;
				}
				break;
		}
		result[name] = headers[name];
	}
	return result;
}

export async function nodeRequest(options: NodeRequestOptions, token: CancellationToken): Promise<IRequestContext> {
	const maxRetries = 3;
	let lastError: Error | undefined;
	const isIdempotent = IDEMPOTENT_HTTP_METHODS_REGEX.test(options.type || 'GET');

	for (let attempt = 1; attempt <= maxRetries; attempt++) {
		try {
			return await nodeRequestAttempt(options, token);
		} catch (error) {
			lastError = error as Error;
			if (error instanceof CancellationError) {
				throw error;
			}

			if (!isIdempotent || !isTransientError(error) || attempt === maxRetries) {
				throw error;
			}

			await timeout(100 * attempt, token);
		}
	}

	throw lastError;
}

async function nodeRequestAttempt(options: NodeRequestOptions, token: CancellationToken): Promise<IRequestContext> {
	return Promises.withAsyncBody<IRequestContext>(async (resolve, reject) => {
		const endpoint = parseUrl(options.url!);
		const hasOriginCredentials = !!endpoint.auth || options.user !== undefined || options.password !== undefined
			|| Object.keys(options.headers ?? {}).some(name => ORIGIN_CREDENTIAL_HEADERS.has(name.toLowerCase()));
		const manualRedirects = !options.isChromiumNetwork || isNumber(options.followRedirects) || hasOriginCredentials;
		const followRedirects = isNumber(options.followRedirects) ? options.followRedirects : options.isChromiumNetwork ? 20 : 3;
		const rawRequest = options.getRawRequest
			? options.getRawRequest(options)
			: await getNodeRequest(options);

		const opts: https.RequestOptions & { cache?: 'default' | 'no-store' | 'reload' | 'no-cache' | 'force-cache' | 'only-if-cached'; redirect?: 'manual'; url?: string } = {
			hostname: endpoint.hostname,
			port: endpoint.port ? parseInt(endpoint.port) : (endpoint.protocol === 'https:' ? 443 : 80),
			protocol: endpoint.protocol,
			path: endpoint.path,
			method: options.type || 'GET',
			headers: options.headers,
			agent: options.agent,
			rejectUnauthorized: isBoolean(options.strictSSL) ? options.strictSSL : true
		};

		if (options.user && options.password) {
			opts.auth = options.user + ':' + options.password;
		}

		if (options.ca) {
			opts.ca = options.ca;
		}

		if (options.disableCache) {
			opts.cache = 'no-store';
		}

		if (options.isChromiumNetwork) {
			if (manualRedirects) {
				opts.redirect = 'manual';
			}
			// Electron reparses Node-style paths as URLs, which changes leading double slashes.
			opts.url = options.url;
		}

		const followRedirect = (statusCode: number | undefined, location: string | undefined, method = options.type): boolean => {
			const target = statusCode && statusCode >= 300 && statusCode < 400 && followRedirects > 0 && location
				? resolveRedirectTarget(options.url!, location)
				: undefined;
			if (target) {
				const removeBody = method !== (options.type || 'GET') && (method === 'GET' || method === 'HEAD');
				nodeRequest({
					...options,
					url: target.url,
					type: method,
					data: removeBody ? undefined : options.data,
					followRedirects: followRedirects - 1,
					headers: stripRedirectHeaders(options.headers, target.crossOrigin, removeBody),
					user: target.crossOrigin ? undefined : options.user,
					password: target.crossOrigin ? undefined : options.password
				}, token).then(resolve, reject);
				return true;
			}
			return false;
		};

		let responseUrl = options.url;
		let body: Readable | undefined;
		const req = rawRequest(opts, (res: http.IncomingMessage) => {
			let stream: Readable = res;
			if (!options.isChromiumNetwork && followRedirect(res.statusCode, res.headers['location'])) {
				res.resume();
			} else {
				// Responses from Electron net module should be treated as response
				// from browser, which will apply gzip filter and decompress the response
				// using zlib before passing the result to us. Following step can be bypassed
				// in this case and proceed further.
				// Refs https://source.chromium.org/chromium/chromium/src/+/main:net/url_request/url_request_http_job.cc;l=1266-1318
				if (!options.isChromiumNetwork && res.headers['content-encoding'] === 'gzip') {
					// Unlike pipe(), pipeline() fails the decompressed stream when the response is cut short. Errors reach readers through that stream.
					stream = pipeline(res, createGunzip(), () => { });
				}

				body = stream;
				resolve({
					res,
					stream: streamToBufferReadableStream(stream),
					url: responseUrl,
					requestHasAuthorization: Object.entries(options.headers ?? {}).some(([name, value]) => name.toLowerCase() === 'authorization' && !!value),
				} satisfies IRequestContext);
			}
			// Cancellation aborts the request until its body has been read, not just until the headers arrive.
			stream.on('end', () => cancellationListener.dispose());
			stream.on('close', () => cancellationListener.dispose());
		});

		req.on('error', reject);
		if (options.isChromiumNetwork) {
			req.on('redirect', (_statusCode: number, _method: string, url: string) => responseUrl = url);
		}

		if (options.isChromiumNetwork && manualRedirects) {
			req.on('redirect', (statusCode: number, method: string, redirectUrl: string, headers: IHeaders) => {
				// Abort synchronously so Chromium cannot follow with the original credentials.
				req.abort();
				if (!followRedirect(statusCode, redirectUrl, method)) {
					resolve({ res: { statusCode, headers }, stream: streams.emptyStream() });
				}
			});
		}

		// Handle timeout
		if (options.timeout) {
			// Chromium network requests do not support the `timeout` option
			if (options.isChromiumNetwork) {
				// Use Node's setTimeout for Chromium network requests
				const timeout = setTimeout(() => {
					req.abort();
					reject(new Error(`Request timeout after ${options.timeout}ms`));
				}, options.timeout);

				// Clear timeout when request completes
				req.on('response', () => clearTimeout(timeout));
				req.on('error', () => clearTimeout(timeout));
				req.on('abort', () => clearTimeout(timeout));
			} else {
				req.setTimeout(options.timeout);
			}
		}

		// Chromium will abort the request if forbidden headers are set.
		// Ref https://source.chromium.org/chromium/chromium/src/+/main:services/network/public/cpp/header_util.cc;l=14-48;
		// for additional context.
		if (options.isChromiumNetwork) {
			req.removeHeader('Content-Length');
		}

		if (options.data) {
			if (typeof options.data === 'string') {
				req.write(options.data);
			}
		}

		req.end();

		const cancellationListener = token.onCancellationRequested(() => {
			cancellationListener.dispose();
			// Fail the body before aborting: Electron ends an aborted response without an error, which would leave its readers waiting.
			body?.destroy(new CancellationError());
			req.abort();

			reject(new CancellationError());
		});

		req.on('error', () => cancellationListener.dispose());
		req.on('abort', () => cancellationListener.dispose());
	});
}
