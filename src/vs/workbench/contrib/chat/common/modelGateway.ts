/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { StringSHA1 } from '../../../../base/common/hash.js';
import { isObject, isStringArray } from '../../../../base/common/types.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { readByokEndpointsDefinition, type IByokEndpointsDefinition } from '../../../../platform/agentHost/common/byokModelSource.js';

export const ModelGatewaysSettingId = 'chat.modelGateways';
export const MODEL_GATEWAY_VENDOR = 'model-gateway';

export interface IModelGateway {
	readonly name: string;
	readonly baseUrl: string;
	readonly providerId: string;
	readonly clientId: string;
	readonly authorizationServer: string;
	readonly scopes: readonly string[];
	readonly definition: IByokEndpointsDefinition;
}

/** A gateway selection survives credential rotation but cannot silently switch accounts or audiences. */
export function getModelGatewayGroup(gateway: IModelGateway, accountId: string, clientId: string): string {
	const { wireApi, headers } = gateway.definition.models[0].endpoint;
	const routing = Object.entries(headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
	const hash = new StringSHA1();
	// Removing a source affects every client. Only this contributing client owns this approval.
	hash.update(JSON.stringify([clientId, gateway.name, gateway.baseUrl, wireApi, routing, gateway.providerId, gateway.clientId, gateway.authorizationServer, gateway.scopes, accountId]));
	return hash.digest();
}

function isEntraScope(scope: string): boolean {
	if (/^api:\/\/[\w.-]+(?:\/[\w.-]+)+$/.test(scope)) {
		return true;
	}
	// Resources without an identifier URI, such as Azure Databricks, are addressed by their application ID.
	const appIdScope = /^(?<resource>[^/]+)\/[\w.-]+$/.exec(scope);
	if (appIdScope?.groups && isUUID(appIdScope.groups.resource)) {
		return true;
	}
	return isPublicHttpsUrl(scope) && new URL(scope).pathname.length > 1;
}

/** Credentials are acquired in the workbench. Only the validated endpoint definition goes into shared host state. */
export function readModelGateways(value: unknown): IModelGateway[] {
	const invalid = () => new Error(localize('modelGateway.invalid', "Check the name, HTTPS URL, authentication and model list in '{0}'.", ModelGatewaysSettingId));
	if (!Array.isArray(value)) {
		throw invalid();
	}
	const names = new Set<string>();
	return value.map(item => {
		if (!isRecord(item) || Object.keys(item).some(key => !['name', 'baseUrl', 'authentication', 'wireApi', 'models', 'headers'].includes(key))) {
			throw invalid();
		}
		const { name, baseUrl, authentication, wireApi, models, headers } = item;
		if (typeof name !== 'string' || !name.trim() || names.has(name) || typeof baseUrl !== 'string' || !isPublicHttpsUrl(baseUrl)
			|| !isRecord(authentication) || !Array.isArray(models) || (wireApi !== 'responses' && wireApi !== 'completions')) {
			throw invalid();
		}
		names.add(name);
		const { providerId, clientId, tenantId, authorizationServer, scopes } = authentication;
		if (Object.keys(authentication).some(key => !['providerId', 'clientId', 'tenantId', 'authorizationServer', 'scopes'].includes(key))
			|| typeof providerId !== 'string' || !providerId.trim() || typeof clientId !== 'string' || !clientId.trim()
			|| !isStringArray(scopes) || !scopes.length || !scopes.every(scope => /^\S+$/.test(scope))) {
			throw invalid();
		}
		let issuer: string;
		if (providerId === 'microsoft') {
			if (authorizationServer !== undefined || typeof tenantId !== 'string' || !isUUID(tenantId) || !isUUID(clientId)
				|| !scopes.every(isEntraScope)) {
				throw new Error(localize('modelGateway.entra', "Specify a Microsoft tenant ID, client ID and delegated API scopes such as api://<resource-app-id>/access_as_user or <resource-app-id>/user_impersonation."));
			}
			issuer = `https://login.microsoftonline.com/${tenantId}`;
		} else {
			if (tenantId !== undefined || typeof authorizationServer !== 'string' || !isPublicHttpsUrl(authorizationServer)) {
				throw invalid();
			}
			issuer = new URL(authorizationServer).href;
		}
		const endpoint = { type: 'openai', wireApi, baseUrl: new URL(baseUrl).href, headers };
		const definition = readByokEndpointsDefinition({
			requiresCredential: true,
			models: models.map(model => {
				if (!isObject(model) || Object.hasOwn(model, 'aliases') || Object.hasOwn(model, 'endpoint')) {
					throw invalid();
				}
				return { ...model, endpoint };
			}),
		});
		return { name, baseUrl: endpoint.baseUrl, providerId, clientId, authorizationServer: issuer, scopes: [...scopes].sort(), definition };
	});
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return isObject(value);
}

/** Excludes loopback, private, link-local and single-label host names. */
export function isPublicHttpsUrl(baseUrl: string): boolean {
	let url: URL;
	try {
		url = new URL(baseUrl);
	} catch {
		return false;
	}
	if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
		return false;
	}
	const host = url.hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1').replace(/\.$/, '');
	if (host.includes(':')) {
		return !(host === '::' || host === '::1' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith('::ffff:'));
	}
	const ipv4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
	if (ipv4) {
		const first = Number(ipv4[1]);
		const second = Number(ipv4[2]);
		return !(first === 0 || first === 10 || first === 127 || (first === 100 && second >= 64 && second <= 127) || (first === 169 && second === 254) || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168));
	}
	return host.includes('.') && !/(^|\.)(localhost|local|internal|home\.arpa)$/.test(host);
}
