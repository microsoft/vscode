/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { encodeHex, VSBuffer } from '../../../base/common/buffer.js';
import { isEqualAuthority } from '../../../base/common/resources.js';
import { IRemoteAgentHostEntry, RemoteAgentHostEntryType } from './remoteAgentHostService.js';
import { parseSSHRemoteAuthority } from './sshRemoteAgentHost.js';

export interface IRemoteAgentHostTrustAuthorities {
	/** Primary `vscode-remote` authority used for persisting and matching trust. */
	readonly primary: string;
	/** Equivalent `vscode-remote` authorities honored when reading or revoking trust. */
	readonly alternates: readonly string[];
}

/**
 * Resolves the VS Code `vscode-remote` authority corresponding to a remote agent host entry,
 * e.g. `ssh-remote+myhost`, `wsl+Ubuntu`, `tunnel+myTunnel`, or `dev-container+...`.
 *
 * Returns `undefined` for entry types without a corresponding VS Code remote authority.
 */
export function resolveRemoteAgentHostEntryAuthority(entry: IRemoteAgentHostEntry): string | undefined {
	switch (entry.connection.type) {
		case RemoteAgentHostEntryType.SSH:
			return `ssh-remote+${sshAuthorityString(entry.connection.sshConfigHost ? { hostName: entry.connection.sshConfigHost } : entry.connection)}`;
		case RemoteAgentHostEntryType.Tunnel:
			return `tunnel+${entry.connection.label ?? `${entry.connection.tunnelId}.${entry.connection.clusterId}`}`;
		case RemoteAgentHostEntryType.WSL:
			return `wsl+${entry.connection.distro}`;
		case RemoteAgentHostEntryType.DevContainer: {
			if (entry.connection.repository) {
				return `dev-container+${encodeHex(VSBuffer.fromString(JSON.stringify(entry.connection.repository)))}`;
			}
			if (entry.connection.environmentId !== undefined) {
				const volume = entry.connection.volume;
				// Dev Containers opens a volume folder without a configuration in the container that its labels identify. It
				// accepts only SSH and Tunnel parent authorities and identifies WSL by a host path, which a volume does not
				// have, so it uses this computer's Docker engine. That is a WSL distribution's only if it has the volume.
				const wsl = entry.connection.hostAuthority?.startsWith('wsl+');
				if (!volume || (wsl && !entry.connection.volumeOnLocalDockerEngine)) {
					return undefined;
				}
				const parentAuthority = wsl ? undefined : entry.connection.hostAuthority;
				return `dev-container+${encodeHex(VSBuffer.fromString(JSON.stringify({ volumeName: volume.volumeName, folder: volume.folder })))}${parentAuthority ? `@${parentAuthority}` : ''}`;
			}
			let { hostPath, hostAuthority } = entry.connection;
			if (hostAuthority?.startsWith('wsl+')) {
				// Dev Containers identifies WSL through a UNC host path, not an @wsl parent authority.
				hostPath = `\\\\wsl.localhost\\${hostAuthority.slice('wsl+'.length)}${hostPath.replace(/\//g, '\\')}`;
				hostAuthority = undefined;
			}
			return `dev-container+${encodeHex(VSBuffer.fromString(hostPath))}${hostAuthority ? `@${hostAuthority}` : ''}`;
		}
		default:
			return undefined;
	}
}

/**
 * Resolves the primary and alternate `vscode-remote` authorities that share Workspace Trust
 * with a remote agent host entry. Returns `undefined` when the entry does not correspond to a
 * VS Code remote authority (e.g. WebSocket, Extension, or Cloud Sandbox).
 *
 * For Dev Tunnels, trust always persists under `tunnel+<tunnelId>.<clusterId>` so distinct
 * tunnels sharing a display name (e.g. across accounts) never merge trust. Display-label
 * equivalence is registered only when {@link allEntries} is provided and confirms that no
 * other known tunnel shares that label.
 */
export function resolveRemoteAgentHostTrustAuthorities(
	entry: IRemoteAgentHostEntry,
	allEntries?: readonly IRemoteAgentHostEntry[],
): IRemoteAgentHostTrustAuthorities | undefined {
	if (entry.connection.type === RemoteAgentHostEntryType.Tunnel) {
		const { tunnelId, clusterId, label } = entry.connection;
		const primary = `tunnel+${tunnelId}.${clusterId}`;
		const alternates: string[] = [];
		if (label && !isEqualAuthority(label, `${tunnelId}.${clusterId}`) && allEntries && isTunnelLabelUnambiguous(entry.connection, allEntries)) {
			alternates.push(`tunnel+${label}`);
		}
		return { primary, alternates };
	}

	const primary = resolveRemoteAgentHostEntryAuthority(entry);
	if (!primary) {
		return undefined;
	}

	const alternates: string[] = [];
	if (entry.connection.type === RemoteAgentHostEntryType.SSH) {
		const alternateSSH = getAlternateSSHRemoteAuthority(primary);
		if (alternateSSH && !isEqualAuthority(alternateSSH, primary)) {
			alternates.push(alternateSSH);
		}
	}

	return { primary, alternates };
}

function isTunnelLabelUnambiguous(
	connection: { readonly tunnelId: string; readonly clusterId: string; readonly label?: string },
	allEntries: readonly IRemoteAgentHostEntry[],
): boolean {
	if (!connection.label) {
		return false;
	}
	const ownId = `${connection.tunnelId}.${connection.clusterId}`;
	for (const other of allEntries) {
		if (other.connection.type !== RemoteAgentHostEntryType.Tunnel) {
			continue;
		}
		const otherId = `${other.connection.tunnelId}.${other.connection.clusterId}`;
		if (isEqualAuthority(otherId, ownId)) {
			continue;
		}
		if (isEqualAuthority(other.connection.label ?? other.name, connection.label) || isEqualAuthority(otherId, connection.label)) {
			return false;
		}
	}
	return true;
}

/**
 * Canonicalizes a hex-encoded Remote - SSH authority that encodes a plain lowercase host
 * name with no user or port (e.g. `ssh-remote+<hex({"hostName":"mybox"})>` → `ssh-remote+mybox`).
 * Never equates explicit and omitted ports or case-folds mixed-case host aliases.
 */
export function canonicalizeSSHRemoteAuthority(authority: string): string | undefined {
	if (!authority.startsWith('ssh-remote+')) {
		return undefined;
	}
	const rawHost = authority.slice('ssh-remote+'.length);
	if (!/^[0-9a-f]+$/i.test(rawHost) || rawHost.length % 2 !== 0) {
		return undefined;
	}
	const parsed = parseSSHRemoteAuthority(authority);
	if (!parsed || parsed.user !== undefined || parsed.port !== undefined) {
		return undefined;
	}
	const canonical = `ssh-remote+${sshAuthorityString(parsed)}`;
	return isEqualAuthority(canonical, authority) ? undefined : canonical;
}

/**
 * Returns the hex-encoded JSON equivalent of a plain lowercase Remote - SSH authority
 * with no user or port (e.g. `ssh-remote+mybox` → `ssh-remote+<hex({"hostName":"mybox"})>`),
 * or `undefined` when no syntactic alternate exists.
 */
export function getAlternateSSHRemoteAuthority(authority: string): string | undefined {
	if (!authority.startsWith('ssh-remote+')) {
		return undefined;
	}
	const rawHost = authority.slice('ssh-remote+'.length);
	if (!rawHost || rawHost.toLowerCase() !== rawHost || /[\/\\+@:\s]/.test(rawHost)) {
		return undefined;
	}
	// Do not double-encode an authority that is already hex-encoded JSON.
	const parsed = parseSSHRemoteAuthority(authority);
	if (!parsed || parsed.user !== undefined || parsed.port !== undefined || parsed.hostName !== rawHost) {
		return undefined;
	}
	const encoded = `ssh-remote+${encodeHex(VSBuffer.fromString(JSON.stringify({ hostName: rawHost })))}`;
	return isEqualAuthority(encoded, authority) ? undefined : encoded;
}

/**
 * Encodes an SSH host into the authority string of the Remote - SSH extension, mirroring its
 * `HostInfo.toAuthorityString`. The string identifies the remote, e.g. for recently opened folders.
 * An SSH config alias is passed as the host name without user or port.
 */
export function sshAuthorityString(host: { readonly hostName: string; readonly user?: string; readonly port?: number }): string {
	const hostName = host.hostName;
	if (!host.user && !host.port && hostName.toLowerCase() === hostName && !/[\/\\+]/.test(hostName)) {
		return hostName;
	}

	const obj: Record<string, string | number> = { hostName };
	if (host.user) {
		obj.user = host.user;
	}
	if (host.port) {
		obj.port = host.port;
	}

	const json = JSON.stringify(obj);
	return encodeHex(VSBuffer.fromString(json));
}
