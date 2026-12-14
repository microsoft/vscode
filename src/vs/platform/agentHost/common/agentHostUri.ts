/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64, encodeBase64, encodeHex, VSBuffer } from '../../../base/common/buffer.js';
import { Disposable, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { Schemas } from '../../../base/common/network.js';
import { isEqualAuthority } from '../../../base/common/resources.js';
import { escapeRegExpCharacters } from '../../../base/common/strings.js';
import { URI } from '../../../base/common/uri.js';
import { createURITransformer } from '../../../base/common/uriTransformer.js';
import type { ResourceLabelFormatter } from '../../label/common/label.js';
import { PathStyle } from './state/protocol/common/commands.js';

/**
 * The URI scheme for accessing files on a remote agent host.
 *
 * The original file path is kept verbatim as the URI path so resource
 * labels, language detection, and path comparisons see a real path. The
 * original scheme, authority, query, and content path (when different) are carried in a single
 * url-safe-base64 `_ah` query parameter so any remote resource can be
 * represented without assuming `file://`:
 *
 * ```
 * vscode-agent-host://[connectionAuthority][originalPath]?_ah=[meta]#[originalFragment]
 * ```
 *
 * where `meta` is {@link IAgentHostUriMeta} as url-safe-base64-encoded
 * JSON. Encoding the metadata as a single opaque parameter (rather than
 * raw JSON) keeps the query a well-formed parameter list, so unrelated
 * query parameters such as `vscodeLinkType` can coexist on the wrapped
 * URI without corrupting the metadata. For example,
 * `file:///home/user/foo.ts` on remote `my-server` becomes:
 * ```
 * vscode-agent-host://my-server/home/user/foo.ts?_ah=eyJzY2hlbWUiOiJmaWxlIn0
 * ```
 */
export const AGENT_HOST_SCHEME = 'vscode-agent-host';

export function isAgentHostUriOnAuthority(resource: URI, authority: string): boolean {
	return resource.scheme === AGENT_HOST_SCHEME && isEqualAuthority(resource.authority, authority);
}

/**
 * Maps resource URIs between the Agent Host and its client.
 */
export interface IAgentHostResourceUriMapper {
	/** Authority used for wrapped client resources, absent for identity mappings. */
	readonly connectionAuthority?: string;
	fromAgentHost(resource: URI): URI;
	toAgentHost(resource: URI): URI;
}

export const identityAgentHostResourceUriMapper: IAgentHostResourceUriMapper = {
	fromAgentHost: resource => resource,
	toAgentHost: resource => resource,
};

/**
 * Query parameter that carries the {@link IAgentHostUriMeta} payload.
 */
const AGENT_HOST_META_PARAM = '_ah';

/**
 * Metadata carried in the query of a {@link AGENT_HOST_SCHEME} URI so the
 * original URI can be reconstructed while keeping the path label-friendly.
 */
interface IAgentHostUriMeta {
	/** Original URI scheme (e.g. `file`, `git-blob`). */
	readonly scheme: string;
	/** Original URI authority, omitted when empty. */
	readonly authority?: string;
	/** Original content URI path when the wrapper displays the file's path instead. */
	readonly path?: string;
	/** Original URI query, omitted when empty. */
	readonly query?: string;
	/**
	 * Set when the wrapped URI came from a protocol `ContentRef` rather than
	 * from the host's filesystem. Omitted otherwise. See
	 * {@link toAgentHostContentUri}.
	 */
	readonly contentRef?: true;
	/** Full file identity, so snapshots for same-path files remain distinct. */
	readonly fileUri?: string;
}

/**
 * Wraps a remote URI into a {@link AGENT_HOST_SCHEME} URI that can be
 * resolved through the agent host filesystem provider.
 *
 * @param originalUri The URI on the remote (e.g. `file:///path` or
 *   `agenthost-content:///sessionId/...`)
 * @param connectionAuthority The sanitized connection identifier used as
 *   the URI authority (from {@link agentHostAuthority}).
 */
export function toAgentHostUri(originalUri: URI, connectionAuthority: string): URI {
	return wrapAgentHostUri(originalUri, connectionAuthority, false);
}

/**
 * Wraps a `ContentRef` for `resourceRead`, optionally displaying its file's path
 * while preserving the original content URI. Directly resolvable local filesystem URIs stay unchanged.
 */
export function toAgentHostContentUri(originalUri: URI, connectionAuthority: string, fileUri?: URI): URI {
	return wrapAgentHostUri(originalUri, connectionAuthority, true, fileUri);
}

/**
 * Maps a host-side URI into client space.
 *
 * Content references use {@link toAgentHostContentUri}, with `fileUri` providing
 * the file identity for labels and comparisons when available.
 */
export type AgentHostUriMapper = (uri: URI, options?: { readonly contentRef?: boolean; readonly fileUri?: URI }) => URI;

/** Schemes this window reads directly, so the local agent host's URIs with them stay unwrapped. */
const localWindowSchemes = new Set<string>([Schemas.file, Schemas.vscodeRemote]);

/**
 * Lets this window read the local agent host's URIs with `scheme` directly,
 * for example the scheme of an open virtual workspace whose files a local
 * session reports.
 */
export function registerLocalAgentHostWindowScheme(scheme: string): IDisposable {
	if (localWindowSchemes.has(scheme)) {
		return Disposable.None;
	}
	localWindowSchemes.add(scheme);
	return toDisposable(() => localWindowSchemes.delete(scheme));
}

/** The schemes the local agent host's URIs keep unwrapped, so chat must also allow them as links. */
export function getLocalAgentHostWindowSchemes(): readonly string[] {
	return [...localWindowSchemes];
}

function wrapAgentHostUri(originalUri: URI, connectionAuthority: string, contentRef: boolean, fileUri?: URI): URI {
	if (connectionAuthority === LOCAL_AGENT_HOST_AUTHORITY && localWindowSchemes.has(originalUri.scheme)) {
		return originalUri;
	}

	const displayPath = fileUri?.path ?? originalUri.path;
	const path = displayPath && !displayPath.startsWith('/') ? `/${displayPath}` : displayPath;
	const meta: IAgentHostUriMeta = {
		scheme: originalUri.scheme,
		...(originalUri.authority ? { authority: originalUri.authority } : {}),
		...(path !== originalUri.path ? { path: originalUri.path } : {}),
		...(originalUri.query ? { query: originalUri.query } : {}),
		...(contentRef ? { contentRef: true } as const : {}),
		...(fileUri ? { fileUri: fileUri.toString() } : {}),
	};
	const params = new URLSearchParams();
	params.set(AGENT_HOST_META_PARAM, encodeBase64(VSBuffer.fromString(JSON.stringify(meta)), false, true));
	return URI.from({
		scheme: AGENT_HOST_SCHEME,
		authority: connectionAuthority,
		path: path || '/',
		query: params.toString(),
		fragment: originalUri.fragment,
	});
}

/**
 * Reads the {@link IAgentHostUriMeta} payload off a {@link AGENT_HOST_SCHEME}
 * URI, or `undefined` when it is absent or malformed.
 */
function readAgentHostUriMeta(agentHostUri: URI): Partial<IAgentHostUriMeta> | undefined {
	const encoded = agentHostUri.query ? new URLSearchParams(agentHostUri.query).get(AGENT_HOST_META_PARAM) : null;
	if (!encoded) {
		return undefined;
	}
	try {
		return JSON.parse(decodeBase64(encoded).toString()) as Partial<IAgentHostUriMeta>;
	} catch {
		return undefined;
	}
}

/**
 * Whether the URI wraps a protocol `ContentRef` — content read with
 * `resourceRead`, never resolved with `resourceResolve`.
 *
 * See {@link toAgentHostContentUri}.
 */
export function isAgentHostContentRefUri(agentHostUri: URI): boolean {
	if (agentHostUri.scheme !== AGENT_HOST_SCHEME) {
		return false;
	}
	return readAgentHostUriMeta(agentHostUri)?.contentRef === true;
}

/**
 * Whether the URI represents a host filesystem path under {@link AGENT_HOST_SCHEME}
 * (either bare/normalized without `_ah` metadata, or wrapping a `file:` URI at the
 * same path without a separate authority or `contentRef` marker).
 */
export function isAgentHostFileUri(agentHostUri: URI): boolean {
	if (agentHostUri.scheme !== AGENT_HOST_SCHEME) {
		return false;
	}
	const encoded = agentHostUri.query ? new URLSearchParams(agentHostUri.query).get(AGENT_HOST_META_PARAM) : null;
	if (!encoded) {
		return true;
	}
	const meta = readAgentHostUriMeta(agentHostUri);
	return !!meta && !meta.contentRef && meta.scheme === Schemas.file && !meta.authority && meta.path === undefined;
}

/**
 * Extracts the original URI from a {@link AGENT_HOST_SCHEME} URI.
 *
 * The inverse of {@link toAgentHostUri}.
 */
export function fromAgentHostUri(agentHostUri: URI): URI {
	if (agentHostUri.scheme !== AGENT_HOST_SCHEME) {
		return agentHostUri;
	}

	const meta = readAgentHostUriMeta(agentHostUri);

	if (!meta || typeof meta.scheme !== 'string') {
		// Missing/invalid metadata — fall back to treating the path as a
		// file path so callers get a usable URI instead of an exception.
		return URI.from({ scheme: Schemas.file, path: agentHostUri.path, fragment: agentHostUri.fragment });
	}

	return URI.from({
		scheme: meta.scheme,
		authority: meta.authority || undefined,
		path: typeof meta.path === 'string' ? meta.path : agentHostUri.path,
		query: meta.query || '',
		fragment: agentHostUri.fragment,
	});
}

export function createAgentHostResourceUriMapper(connectionAuthority: string): IAgentHostResourceUriMapper {
	return {
		connectionAuthority,
		fromAgentHost: resource => toAgentHostUri(resource, connectionAuthority),
		toAgentHost: resource => unwrapOwnAgentHostUri(resource, connectionAuthority),
	};
}

/** Unwraps resources of this connection only; another connection's wrapped resources name files on that host, not this one. */
function unwrapOwnAgentHostUri(resource: URI, connectionAuthority: string): URI {
	return resource.scheme === AGENT_HOST_SCHEME && !isEqualAuthority(resource.authority, connectionAuthority) ? resource : fromAgentHostUri(resource);
}

/**
 * Maps the editor's remote filesystem to host-local files while retaining the window's workspace identities.
 */
export function createEditorRemoteAgentHostResourceUriMapper(remoteAuthority: string, connectionAuthority: string): IAgentHostResourceUriMapper {
	const transformer = createURITransformer(remoteAuthority);
	return {
		connectionAuthority,
		toAgentHost: resource => resource.scheme === Schemas.vscodeRemote && isEqualAuthority(resource.authority, remoteAuthority)
			? URI.revive(transformer.transformIncoming(resource))
			: unwrapOwnAgentHostUri(resource, connectionAuthority),
		fromAgentHost: resource => {
			if (resource.scheme === Schemas.file) {
				return URI.revive(transformer.transformOutgoing(resource));
			}
			return resource.scheme === Schemas.vscodeRemote ? resource : toAgentHostUri(resource, connectionAuthority);
		},
	};
}

/**
 * Strips the redundant `ws://` scheme from an address. The transport layer
 * already defaults to `ws://`, so only `wss://` needs to be preserved.
 */
export function normalizeRemoteAgentHostAddress(address: string): string {
	if (address.startsWith('ws://')) {
		return address.slice('ws://'.length);
	}
	return address;
}

const REMOTE_LOCAL_AGENT_HOST_AUTHORITY = 'remote_local';
const HEX_AGENT_HOST_AUTHORITY_PREFIX = 'hex-';

/**
 * Encode a remote address into an identifier that is safe for use in
 * both URI schemes and case-insensitive URI authorities without collisions.
 *
 * The reserved `local` name becomes `remote_local`; lowercase alphanumeric
 * addresses pass through; lowercase host-like addresses replace `:` with `__`;
 * all other values use lowercase hex with a reserved `hex-` prefix.
 */
export function agentHostAuthority(address: string): string {
	const normalized = normalizeRemoteAgentHostAddress(address);
	if (normalized === 'local') {
		return REMOTE_LOCAL_AGENT_HOST_AUTHORITY;
	}
	if (/^[a-z0-9]+$/.test(normalized)) {
		return normalized;
	}
	if (/^[a-z0-9.:\-]+$/.test(normalized) && !/^hex-/i.test(normalized)) {
		return normalized.replaceAll(':', '__');
	}
	return `${HEX_AGENT_HOST_AUTHORITY_PREFIX}${encodeHex(VSBuffer.fromString(normalized))}`;
}

/**
 * A regular expression source that matches the start of the {@link agentHostAuthority} of every address starting with
 * `addressPrefix`, and of no other address. The prefix is a scheme-like one, such as `tunnel:`; `ws://` and the reserved
 * `local` address are rewritten before they are encoded, so they can't be matched by their prefix.
 */
export function agentHostAuthorityPrefixPattern(addressPrefix: string): string {
	const forms = [`${HEX_AGENT_HOST_AUTHORITY_PREFIX}${encodeHex(VSBuffer.fromString(addressPrefix))}`];
	if (/^[a-z0-9.:\-]+$/.test(addressPrefix) && !/^hex-/i.test(addressPrefix)) {
		forms.push(addressPrefix.replaceAll(':', '__'));
	}
	return `(?:${forms.map(escapeRegExpCharacters).join('|')})`;
}

/**
 * Authority of the in-process agent host.
 */
export const LOCAL_AGENT_HOST_AUTHORITY = 'local';

/**
 * Fallback label formatter for {@link AGENT_HOST_SCHEME} URIs of hosts
 * whose path style is unknown. The URI path is already the original
 * resource path, so the label is the path verbatim.
 *
 * Deliberately lossless: without knowing the host's path style,
 * neither `\` separators nor drive letter normalization can be applied
 * safely, since `/c:/repo/a.ts` is a valid POSIX path too and rendering it
 * as `C:/repo/a.ts` would name a different resource. Hosts whose path style
 * is known get {@link agentHostLabelFormatter} instead.
 */
export const AGENT_HOST_LABEL_FORMATTER: ResourceLabelFormatter = {
	scheme: AGENT_HOST_SCHEME,
	formatting: {
		label: '${path}',
		separator: '/',
	},
};

/**
 * Label formatter for {@link AGENT_HOST_SCHEME} URIs of an agent host whose
 * path style is known, so its paths render the way they do natively
 * on that host (`C:\a\b` instead of `/c:/a/b`). This matters because such
 * URIs are shown side by side with plain `file:` URIs — for example as the
 * original side of a diff — which are always rendered natively.
 *
 * Registered per authority since the path style cannot be derived
 * from the client: a Windows client may be connected to a POSIX host.
 */
export function agentHostLabelFormatter(authority: string, pathStyle: PathStyle): ResourceLabelFormatter {
	const isWindows = pathStyle === PathStyle.Windows;
	return {
		scheme: AGENT_HOST_SCHEME,
		authority,
		formatting: {
			label: '${path}',
			separator: isWindows ? '\\' : '/',
			normalizeDriveLetter: isWindows,
		},
	};
}

/**
 * Label formatter for the {@link AGENT_HOST_SCHEME} URIs of one agent host
 * connection: its paths in the host's style when known, and its name as the
 * workspace suffix that the label service returns as its host label.
 */
export function agentHostConnectionLabelFormatter(authority: string, name: string, pathStyle: PathStyle | undefined): ResourceLabelFormatter {
	const pathFormatting = pathStyle === undefined
		? AGENT_HOST_LABEL_FORMATTER.formatting
		: agentHostLabelFormatter(authority, pathStyle).formatting;
	return {
		scheme: AGENT_HOST_SCHEME,
		authority,
		formatting: {
			...pathFormatting,
			workspaceSuffix: name,
		},
	};
}
