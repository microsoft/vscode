/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ProxyAgentParams } from '@vscode/proxy-agent';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { getErrorMessage } from '../../../base/common/errors.js';
import { CancellableFetch, createCancellableFetch } from '../../../base/parts/request/common/fetch.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { INativeEnvironmentService } from '../../environment/common/environment.js';
import { ILogService } from '../../log/common/log.js';
import { INativeHostService } from '../../native/common/native.js';
import { systemCertificatesNodeDefault } from '../../request/common/request.js';
import { createNativeProxyAuth } from '../../request/node/nativeProxyAuth.js';
import { getResolvedShellEnv } from '../../shell/node/shellEnv.js';

/** Creates a proxy-aware GitHub fetch using the utility process's native-host networking. */
export function createFetch(
	nativeHostService: INativeHostService,
	configurationService: IConfigurationService,
	environmentService: INativeEnvironmentService,
	logService: ILogService,
): CancellableFetch {
	let fetchPromise: Promise<typeof globalThis.fetch> | undefined;
	return (input, init, token, lifetime) => createCancellableFetch(async (input, init) => {
		const fetch = await (fetchPromise ??= createProxyFetch());
		CancellationToken.throwIfCanceled(token);
		return fetch(input, init);
	})(input, init, token, lifetime);

	async function createProxyFetch(): Promise<typeof globalThis.fetch> {
		const [{ createFetchPatch, createProxyResolver, LogLevel }, { getCACertificates }, proxyAuth] = await Promise.all([
			import('@vscode/proxy-agent'),
			import('tls'),
			createNativeProxyAuth(nativeHostService, configurationService, logService),
		]);

		let shellEnv: NodeJS.ProcessEnv | undefined;
		try {
			shellEnv = await getResolvedShellEnv(configurationService, logService, environmentService.args, process.env);
		} catch (error) {
			logService.error('[GitHubService] Resolving shell environment failed', getErrorMessage(error));
		}

		const getConfigurationValue = <T>(key: string, fallback: T): T => {
			const value = configurationService.inspect<T>(key);
			return value.userLocalValue ?? value.defaultValue ?? fallback;
		};

		const params: ProxyAgentParams = {
			...proxyAuth,
			resolveProxy: url => nativeHostService.resolveProxy(url),
			getProxyURL: () => getConfigurationValue('http.proxy', ''),
			getProxySupport: () => 'override',
			getNoProxyConfig: () => getConfigurationValue<string[]>('http.noProxy', []),
			isAdditionalFetchSupportEnabled: () => true,
			isWebSocketPatchEnabled: () => false,
			addCertificatesV1: () => getConfigurationValue('http.systemCertificates', true),
			addCertificatesV2: () => false,
			loadSystemCertificatesFromNode: () => getConfigurationValue('http.systemCertificatesNode', systemCertificatesNodeDefault),
			loadAdditionalCertificates: async () => [...getCACertificates('default'), ...await nativeHostService.loadCertificates()],
			getLogLevel: () => LogLevel.Error,
			proxyResolveTelemetry: () => { },
			isUseHostProxyEnabled: () => true,
			getNetworkInterfaceCheckInterval: () => getConfigurationValue('http.experimental.networkInterfaceCheckInterval', 300) * 1000,
			env: { ...process.env, ...shellEnv },
		};

		let fetch: typeof globalThis.fetch | undefined;
		return (input, init) => {
			// Proxy construction can load certificates, so wait for the caller's cancellation check.
			fetch ??= createFetchPatch(params, globalThis.fetch, createProxyResolver(params).resolveProxyURL);
			return fetch(input, init);
		};
	}
}
