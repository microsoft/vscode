/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as net from 'net';
import { LRUCache } from '../../../base/common/map.js';
import { ILogService } from '../../log/common/log.js';
import { isLoopbackHost } from '../../remote/common/remoteHosts.js';

const probeTimeout = 1000;
const maxDirectOrigins = 100;

/**
 * Wraps a proxy resolution that runs on another machine, such as the local machine of a remote extension host or of
 * an agent host in WSL, and drops the loopback proxies in its results that are not reachable from this machine. A
 * loopback address names this machine here, not the other one, e.g., in WSL without mirrored networking or in a
 * container. When that leaves a direct connection, there is no result: `@vscode/proxy-agent` then connects directly
 * without caching that, so a proxy that becomes reachable is used again. This caches the direct connection per origin
 * itself, and the probes per proxy, for `cacheDuration` milliseconds.
 */
export function dropUnreachableLoopbackProxies(resolveProxy: (url: string) => Promise<string | undefined>, log: ILogService, cacheDuration = 30 * 1000): (url: string) => Promise<string | undefined> {
	const probes = new Map<string, { reachable: Promise<boolean>; time: number }>();
	const isReachable = (proxy: { authority: string; host: string; port: number }) => {
		const now = Date.now();
		let probe = probes.get(proxy.authority);
		if (!probe || now - probe.time >= cacheDuration) {
			probe = { reachable: canConnect(proxy.host, proxy.port), time: now };
			probes.set(proxy.authority, probe);
		}
		return probe.reachable;
	};
	const directOrigins = new LRUCache<string, number>(maxDirectOrigins);
	const warned = new Set<string>();
	return async url => {
		const origin = getOrigin(url);
		const directTime = origin !== undefined ? directOrigins.get(origin) : undefined;
		if (directTime !== undefined && Date.now() - directTime < cacheDuration) {
			return undefined;
		}
		const result = await resolveProxy(url);
		if (!result) {
			return result;
		}
		const entries = result.trim().split(/\s*;\s*/).filter(Boolean);
		const reachable = await Promise.all(entries.map(async entry => {
			const proxy = parseLoopbackProxy(entry);
			if (!proxy || await isReachable(proxy)) {
				return true;
			}
			if (!warned.has(proxy.authority)) {
				warned.add(proxy.authority);
				log.warn(`ProxyResolver#resolveProxy Ignoring the proxy ${proxy.authority} of the local machine because it is not reachable from the remote. If a proxy is required, disable 'http.useLocalProxyConfiguration' in the remote settings and configure 'http.proxy' there.`);
			}
			return false;
		}));
		if (reachable.every(entryReachable => entryReachable)) {
			return result;
		}
		const kept = entries.filter((_, i) => reachable[i]);
		if (kept.length && kept[0] !== 'DIRECT') {
			return kept.join('; ');
		}
		if (origin !== undefined) {
			directOrigins.set(origin, Date.now());
		}
		return undefined;
	};
}

/** The scheme, host and port of `url`, which `@vscode/proxy-agent` caches its proxies by. */
function getOrigin(url: string): string | undefined {
	try {
		const { protocol, host } = new URL(url);
		return `${protocol}//${host}`;
	} catch {
		return undefined;
	}
}

function parseLoopbackProxy(entry: string): { authority: string; host: string; port: number } | undefined {
	const match = /^(?:PROXY|HTTPS?|SOCKS[45]?)\s+(?<host>\[[^\]]+\]|[^\s:]+):(?<port>\d+)$/.exec(entry);
	if (!match?.groups || !isLoopbackHost(match.groups.host)) {
		return undefined;
	}
	const { host, port } = match.groups;
	return { authority: `${host}:${port}`, host: host.replace(/^\[(?<address>.*)\]$/, '$<address>'), port: Number(port) };
}

function canConnect(host: string, port: number): Promise<boolean> {
	return new Promise(resolve => {
		// A `net.Socket` is not delayed by the `net.connect` patch of `@vscode/proxy-agent`.
		const socket = new net.Socket();
		const done = (connected: boolean) => {
			socket.destroy();
			resolve(connected);
		};
		socket.setTimeout(probeTimeout, () => done(false));
		socket.once('connect', () => done(true));
		socket.once('error', () => done(false));
		socket.connect(port, host);
	});
}
