/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Log, LookupProxyAuthorization } from '@vscode/proxy-agent';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { ILogService } from '../../log/common/log.js';
import { INativeHostService } from '../../native/common/native.js';

export async function createNativeProxyAuth(nativeHostService: INativeHostService, configurationService: IConfigurationService, logService: ILogService): Promise<{ log: Log; lookupProxyAuthorization: LookupProxyAuthorization }> {
	const { createProxyAuthorizationLookup } = await import('@vscode/proxy-agent');
	// Proxy-agent diagnostics can contain full URLs and authentication challenges.
	const log: Log = {
		trace: () => logService.trace('[NativeProxy] Proxy resolver trace'),
		debug: () => logService.debug('[NativeProxy] Proxy resolver diagnostic'),
		info: () => logService.info('[NativeProxy] Proxy resolver information'),
		warn: () => logService.warn('[NativeProxy] Proxy or certificate lookup warning'),
		error: () => logService.error('[NativeProxy] Proxy or certificate lookup failed'),
	};
	const lookup = createProxyAuthorizationLookup({
		log,
		lookupAuthorization: authInfo => nativeHostService.lookupAuthorization(authInfo),
		lookupKerberosAuthorization: url => nativeHostService.lookupKerberosAuthorization(new URL(url).origin),
	});
	return {
		log,
		lookupProxyAuthorization: async (url, challenge, state) => {
			const authorization = configurationService.inspect<string>('http.proxyAuthorization');
			const configured = authorization.userLocalValue ?? authorization.defaultValue;
			if (!configured) {
				return lookup(url, challenge, state);
			}
			if (state.configuredProxyAuthorizationSent) {
				return undefined;
			}
			state.configuredProxyAuthorizationSent = true;
			return configured;
		},
	};
}
