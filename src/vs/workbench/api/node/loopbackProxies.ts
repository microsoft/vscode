/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as net from 'net';
import { ILogService } from '../../../platform/log/common/log.js';
import { isLoopbackHost } from '../../../platform/remote/common/remoteHosts.js';

const probeTimeout = 1000;

/**
 * Wraps the proxy resolution of the local machine for a remote extension host and drops the loopback proxies in its
 * results that are not reachable from the remote. A loopback address names the remote machine there, not the local
 * one, e.g., in WSL without mirrored networking or in a container. When that leaves a direct connection, there is no
 * result: `@vscode/proxy-agent` then connects directly without caching that, so a proxy that becomes reachable is
 * used again once its probe, cached for `probeCacheDuration` milliseconds, expires.
 */
export function dropUnreachableLoopbackProxies(resolveProxy: (url: string) => Promise<string | undefined>, log: ILogService, probeCacheDuration = 30 * 1000): (url: string) => Promise<string | undefined> {
	const probes = new Map<string, { reachable: Promise<boolean>; time: number }>();
	const isReachable = (proxy: { authority: string; host: string; port: number }) => {
		const now = Date.now();
		let probe = probes.get(proxy.authority);
		if (!probe || now - probe.time >= probeCacheDuration) {
			probe = { reachable: canConnect(proxy.host, proxy.port), time: now };
			probes.set(proxy.authority, probe);
		}
		return probe.reachable;
	};
	const warned = new Set<string>();
	return async url => {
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
		return kept.length && kept[0] !== 'DIRECT' ? kept.join('; ') : undefined;
	};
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
