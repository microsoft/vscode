/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { encodeHex, VSBuffer } from '../../../base/common/buffer.js';
import { isEqualAuthority } from '../../../base/common/resources.js';
import { IRemoteAgentHostEntry, RemoteAgentHostEntryType } from './remoteAgentHostService.js';

export interface IRemoteAgentHostTrustAuthorities {
	/** Primary `vscode-remote` authority used for persisting and matching trust. */
	readonly primary: string;
	/** Equivalent `vscode-remote` authorities (e.g. tunnel ID form or default SSH port variants) honored when reading or revoking trust. */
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
 */
export function resolveRemoteAgentHostTrustAuthorities(entry: IRemoteAgentHostEntry): IRemoteAgentHostTrustAuthorities | undefined {
	const primary = resolveRemoteAgentHostEntryAuthority(entry);
	if (!primary) {
		return undefined;
	}

	const alternates: string[] = [];
	const addAlternate = (authority: string) => {
		if (!isEqualAuthority(authority, primary) && !alternates.some(existing => isEqualAuthority(existing, authority))) {
			alternates.push(authority);
		}
	};

	switch (entry.connection.type) {
		case RemoteAgentHostEntryType.SSH: {
			if (entry.connection.sshConfigHost) {
				const hostName = entry.connection.sshConfigHost;
				// Match both Remote - SSH hex-encoded JSON and plain authority forms (e.g. CLI `--remote ssh-remote+MyHost`).
				addAlternate(`ssh-remote+${encodeHex(VSBuffer.fromString(JSON.stringify({ hostName })))}`);
				if (!/[\/\\+\s]/.test(hostName)) {
					addAlternate(`ssh-remote+${hostName}`);
				}
			} else {
				const { hostName, user, port } = entry.connection;
				if (port === 22) {
					addAlternate(`ssh-remote+${sshAuthorityString({ hostName, user })}`);
				} else if (port === undefined) {
					addAlternate(`ssh-remote+${sshAuthorityString({ hostName, user, port: 22 })}`);
				}
				if (!user && (port === undefined || port === 22) && !/[\/\\+\s]/.test(hostName)) {
					addAlternate(`ssh-remote+${hostName}`);
				}
			}
			break;
		}
		case RemoteAgentHostEntryType.Tunnel: {
			if (entry.connection.label) {
				addAlternate(`tunnel+${entry.connection.tunnelId}.${entry.connection.clusterId}`);
			}
			break;
		}
	}

	return { primary, alternates };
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
