/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash, randomBytes } from 'crypto';
import type { CipherSuite } from '@hpke/core';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IMissionControlCredentialSealingRequest } from '../../common/agentService.js';
import { sealAgentHostCredential } from '../../common/agentHostCredentialSealing.js';
import type { AuthenticateParams } from '../../common/agent.js';
import type { IRelayAuthenticatedParams } from '../../common/state/sessionTransport.js';
import type { IHostEncryptionKey } from '../../common/cloudSandboxAgentHost.js';
import { AhpErrorCodes, isModelSourceAuthenticateTarget, JsonRpcErrorCodes, ProtocolError } from '../../common/state/sessionProtocol.js';
import { CategorizedConnectionError } from '../../common/connectionTelemetry.js';

type KeyUse = 'auth-token' | 'mcp-auth-token' | 'model-source-token';
type KeyAlgorithm = 'x25519-sealedbox' | 'hpke-x25519-hkdf-sha256-aes256gcm';

interface ISealingKey {
	readonly use: KeyUse;
	readonly algorithm: KeyAlgorithm;
	readonly publicKey: Uint8Array;
	readonly privateKey: Uint8Array;
	readonly keyId: string;
}

type Sodium = typeof import('libsodium-wrappers').default;

async function createHpkeCipherSuite(): Promise<CipherSuite> {
	const hpke = await import('@hpke/core');
	return new hpke.CipherSuite({
		kem: new hpke.DhkemX25519HkdfSha256(),
		kdf: new hpke.HkdfSha256(),
		aead: new hpke.Aes256Gcm(),
	});
}

/** The caller supplies a recipient key authenticated through MC HTTPS or a trusted direct connection. */
export async function sealMissionControlCredential(request: IMissionControlCredentialSealingRequest): Promise<string> {
	const sodium = (await import('libsodium-wrappers')).default;
	await sodium.ready;
	return sealAgentHostCredential(request, sodium, createHpkeCipherSuite);
}

/** Process-local sealing keys; private material never crosses IPC or the relay. */
export class MissionControlSealing extends Disposable {
	private static _implementation: Sodium | undefined;
	private static _hpkeImplementation: CipherSuite | undefined;
	private readonly _sodium: Sodium;
	private readonly _hpke: CipherSuite;
	private _keys: readonly ISealingKey[];

	constructor(keys?: readonly { use: KeyUse; privateKey: Uint8Array; algorithm?: KeyAlgorithm }[]) {
		super();
		const sodium = MissionControlSealing._implementation;
		const hpke = MissionControlSealing._hpkeImplementation;
		if (!sodium || !hpke) {
			throw new Error('Mission Control sealing is not initialized');
		}
		this._sodium = sodium;
		this._hpke = hpke;
		const uses: readonly KeyUse[] = ['auth-token', 'mcp-auth-token', 'model-source-token'];
		const algorithms: readonly KeyAlgorithm[] = ['x25519-sealedbox', 'hpke-x25519-hkdf-sha256-aes256gcm'];
		this._keys = (keys ?? uses.flatMap(use => algorithms.map(algorithm => ({
			use, algorithm, privateKey: sodium.crypto_box_keypair().privateKey,
		})))).map(key => {
			const publicKey = sodium.crypto_scalarmult_base(key.privateKey);
			return { ...key, algorithm: key.algorithm ?? 'x25519-sealedbox', publicKey, keyId: createHash('sha256').update(publicKey).digest().subarray(0, 8).toString('base64url') };
		});
		this._register(toDisposable(() => {
			for (const key of this._keys) {
				sodium.memzero(key.privateKey);
			}
			this._keys = [];
		}));
	}

	static async ready(): Promise<void> {
		const sodium = (await import('libsodium-wrappers')).default;
		await sodium.ready;
		this._implementation = sodium;
		this._hpkeImplementation ??= await createHpkeCipherSuite();
	}

	get advertisedKeys(): readonly IHostEncryptionKey[] {
		return this._keys.map(key => ({
			key_id: key.keyId, use: key.use, algorithm: key.algorithm, public_key: Buffer.from(key.publicKey).toString('base64'),
		}));
	}

	get rootMeta(): Record<string, unknown> {
		return { 'copilot.encryptionKeys': this.advertisedKeys.map(key => ({ keyId: key.key_id, use: key.use, algorithm: key.algorithm, publicKey: key.public_key })) };
	}

	async open(token: string, use: KeyUse, resource: string): Promise<{ token: string; connection?: Record<string, unknown>; target?: Record<string, unknown>; registration?: string }> {
		if (this._store.isDisposed) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidRequest, 'Mission Control sealing is closed');
		}
		const parts = token.split('.');
		if (parts.length !== 4 || parts[0] !== 'copilot-sealed' || parts[1] !== 'v1' || token.length > 64 * 1024) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Relay authentication requires a sealed v1 token');
		}
		const box = Buffer.from(parts[3], 'base64url');
		if (!/^[A-Za-z0-9_-]{11}$/.test(parts[2]) || box.toString('base64url') !== parts[3] || box.length < 48) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Invalid sealed token');
		}
		const key = this._keys.find(key => key.keyId === parts[2] && key.use === use);
		if (!key) {
			throw new ProtocolError(AhpErrorCodes.Conflict, 'Unknown sealing key or mismatched purpose; refresh the trusted keys and seal again');
		}
		let plaintext: Uint8Array;
		try {
			if (key.algorithm === 'hpke-x25519-hkdf-sha256-aes256gcm') {
				const privateKeyData = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), key.privateKey]);
				let privateKey: CryptoKey;
				try {
					privateKey = await globalThis.crypto.subtle.importKey('pkcs8', privateKeyData, 'X25519', false, ['deriveBits']);
				} finally {
					privateKeyData.fill(0);
				}
				const publicKey = await globalThis.crypto.subtle.importKey('raw', Uint8Array.from(key.publicKey), 'X25519', true, []);
				const recipient = await this._hpke.createRecipientContext({
					recipientKey: { privateKey, publicKey },
					enc: box.subarray(0, 32),
				});
				plaintext = new Uint8Array(await recipient.open(box.subarray(32)));
			} else {
				plaintext = this._sodium.crypto_box_seal_open(box, key.publicKey, key.privateKey);
			}
		} catch {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Unable to open sealed token');
		}
		try {
			if (this._store.isDisposed) {
				throw new ProtocolError(JsonRpcErrorCodes.InvalidRequest, 'Mission Control sealing is closed');
			}
			const inner: unknown = JSON.parse(Buffer.from(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength).toString('utf8'));
			if (!isObject(inner) || inner.cty !== 'text' || typeof inner.value !== 'string' || !inner.value
				|| !isObject(inner.ctx) || inner.ctx.purpose !== use
				|| (inner.ctx.resource !== undefined && inner.ctx.resource !== resource)
				|| (inner.ctx.connection !== undefined && !isObject(inner.ctx.connection))
				|| (inner.ctx.target !== undefined && !isObject(inner.ctx.target))
				|| (inner.ctx.registration !== undefined && typeof inner.ctx.registration !== 'string')
				// A model source key must name the resource, source and registration it was sealed for.
				|| (use === 'model-source-token' && (inner.ctx.resource === undefined || inner.ctx.target === undefined || inner.ctx.registration === undefined))) {
				throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Invalid sealed authentication context');
			}
			return {
				token: inner.value, connection: inner.ctx.connection,
				...(inner.ctx.target ? { target: inner.ctx.target } : {}),
				...(typeof inner.ctx.registration === 'string' ? { registration: inner.ctx.registration } : {}),
			};
		} catch (error) {
			if (error instanceof ProtocolError) {
				throw error;
			}
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Invalid sealed authentication plaintext');
		} finally {
			this._sodium.memzero(plaintext);
		}
	}
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates a GitHub credential without retaining it or exposing response content. */
export async function resolveMissionControlOwner(fetcher: typeof fetch, apiOrigin: string, credential: string): Promise<string> {
	return (await resolveMissionControlIdentity(fetcher, apiOrigin, credential)).owner;
}

function parseMissionControlExpiration(expiration: string): number {
	const normalized = expiration.replace(/^(?<date>\d{4}-\d{2}-\d{2}) (?<time>\d{2}:\d{2}:\d{2}) UTC$/, '$<date>T$<time>Z');
	const fields = /^(?<date>\d{4}-\d{2}-\d{2})T(?<time>\d{2}:\d{2}:\d{2})(?:\.(?<milliseconds>\d{1,3}))?Z$/.exec(normalized)?.groups;
	if (!fields) {
		throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'GitHub returned an invalid credential expiration');
	}
	const canonical = `${fields.date}T${fields.time}.${(fields.milliseconds ?? '').padEnd(3, '0')}Z`;
	const expiresAt = Date.parse(canonical);
	if (!Number.isFinite(expiresAt) || new Date(expiresAt).toISOString() !== canonical) {
		throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'GitHub returned an invalid credential expiration');
	}
	return expiresAt;
}

/** Keeps the HTTP status for local diagnostics; JSON-RPC responses serialize only code, message, and data. */
class GitHubIdentityError extends ProtocolError {
	constructor(code: number, message: string, readonly status: number, cause?: Error) {
		super(code, message);
		this.cause = cause;
	}
}

export async function resolveMissionControlIdentity(fetcher: typeof fetch, apiOrigin: string, credential: string): Promise<{ owner: string; expiresAt?: number }> {
	if (!/^[\x21-\x7e]+$/.test(credential)) {
		throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Invalid GitHub credential encoding');
	}
	const response = await fetcher(new URL('user', `${apiOrigin.replace(/\/$/, '')}/`), {
		headers: { Authorization: `Bearer ${credential}`, Accept: 'application/vnd.github+json' },
		redirect: 'error',
		signal: AbortSignal.timeout(15_000),
	});
	if (!response.ok) {
		const rateLimited = response.status === 403 && (response.headers.has('Retry-After') || response.headers.get('X-RateLimit-Remaining') === '0');
		const denied = response.status === 401 || (response.status === 403 && !rateLimited);
		throw new GitHubIdentityError(denied ? JsonRpcErrorCodes.InvalidParams : JsonRpcErrorCodes.InternalError, `GitHub identity validation failed (${response.status})`, response.status,
			rateLimited ? new CategorizedConnectionError('AgentHostThrottled', 'GitHub rate limit exceeded') : undefined);
	}
	let user: unknown;
	try {
		user = await response.json();
	} catch (error) {
		if (error instanceof SyntaxError) {
			throw new CategorizedConnectionError('AgentHostInvalidResponse', 'GitHub identity validation returned invalid JSON', { cause: error });
		}
		throw error;
	}
	if (!isObject(user) || !Number.isSafeInteger(user.id) || (user.id as number) <= 0 || user.type !== 'User') {
		throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Mission Control requires a canonical GitHub user identity');
	}
	const expiration = response.headers.get('GitHub-Authentication-Token-Expiration');
	const expiresAt = expiration === null ? undefined : parseMissionControlExpiration(expiration);
	if (expiresAt !== undefined && expiresAt <= Date.now()) {
		throw new ProtocolError(AhpErrorCodes.AuthRequired, 'GitHub credential has expired');
	}
	return { owner: String(user.id), expiresAt };
}

/** One challenge and replay ledger per AHP handshake generation. */
export class MissionControlAuthentication extends Disposable {
	private readonly _onDidExpire = this._register(new Emitter<void>());
	readonly onDidExpire = this._onDidExpire.event;
	private readonly _expiryTimer = this._register(new RunOnceScheduler(() => this._checkExpiration(), 0));
	private _challenge = randomBytes(16).toString('hex');
	private readonly _seen = new Map<string, number>();
	private _time = 0;
	private _generation = 0;
	private _authenticated = false;
	private _closed = false;
	private _expiresAt: number | undefined;
	private _authorizationGeneration = 0;
	private _identityAttempt = 0;
	private _identityValidation: Promise<IRelayAuthenticatedParams> | undefined;

	constructor(
		private readonly _sealing: MissionControlSealing,
		private readonly _owner: string,
		private readonly _apiOrigin: string,
		private readonly _fetch: typeof fetch,
		private readonly _requireBinding: boolean,
		private readonly _isCurrentIdentityAuthority: () => boolean = () => true,
	) { super(); }

	beginHandshake(): void {
		this._generation++;
		this._authorizationGeneration++;
		this._authenticated = false;
		this._expiresAt = undefined;
		this._expiryTimer.cancel();
		this._challenge = randomBytes(16).toString('hex');
		this._seen.clear();
		this._identityValidation = undefined;
	}

	get authenticated(): boolean {
		this._checkExpiration();
		return this._authenticated && !this._closed && this._isCurrentIdentityAuthority();
	}

	get resource(): string {
		return this._apiOrigin;
	}

	get owner(): string {
		return this._owner;
	}

	captureAuthorization(): () => void {
		const generation = this._authorizationGeneration;
		const check = () => {
			if (!this.authenticated || generation !== this._authorizationGeneration) {
				throw new ProtocolError(AhpErrorCodes.AuthRequired, 'Relay identity authentication is required', {
					resources: [{ resource: this.resource, required: true }],
				});
			}
		};
		check();
		return check;
	}

	private _checkExpiration(): void {
		if (!this._authenticated || this._expiresAt === undefined) {
			return;
		}
		const remaining = this._expiresAt - Date.now();
		if (remaining > 0) {
			if (!this._expiryTimer.isScheduled()) {
				this._expiryTimer.schedule(Math.min(remaining, 0x7fffffff));
			}
			return;
		}
		this._authenticated = false;
		this._authorizationGeneration++;
		this._expiryTimer.cancel();
		this._onDidExpire.fire();
	}

	override dispose(): void {
		this._closed = true;
		this._generation++;
		this._authenticated = false;
		this._seen.clear();
		this._identityValidation = undefined;
		super.dispose();
	}

	get handshakeMeta(): Record<string, unknown> {
		return {
			'copilot.encryptionRequired': ['auth-token', 'mcp-auth-token', 'model-source-token'],
			'copilot.authChallenge': { challenge: this._challenge, responseMaxAgeSeconds: 300, required: this._requireBinding },
		};
	}

	async authenticate(params: AuthenticateParams): Promise<IRelayAuthenticatedParams> {
		if (this._closed || !this._isCurrentIdentityAuthority()) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidRequest, 'Relay authentication is closed');
		}
		const generation = this._generation;
		const resource = new URL(params.resource);
		const identity = !params.target && resource.origin === new URL(this._apiOrigin).origin;
		if (!identity && !this.authenticated) {
			const validation = this._identityValidation;
			if (!validation) {
				throw new ProtocolError(JsonRpcErrorCodes.InvalidRequest, 'Authenticate the relay identity before MCP resources');
			}
			await validation;
			if (!this.authenticated || generation !== this._generation) {
				throw new ProtocolError(JsonRpcErrorCodes.InvalidRequest, 'Relay identity authentication is unavailable');
			}
		}
		const attempt = identity ? ++this._identityAttempt : this._identityAttempt;
		const checkAuthorization = identity ? undefined : this.captureAuthorization();
		const authentication = this._authenticate(params, identity, generation, attempt, checkAuthorization);
		if (!identity) {
			return authentication;
		}
		// Publish the whole identity operation before asynchronous decryption so MCP requests can wait for it.
		this._identityValidation = authentication;
		try {
			return await authentication;
		} finally {
			if (this._identityValidation === authentication) {
				this._identityValidation = undefined;
			}
		}
	}

	private async _authenticate(params: AuthenticateParams, identity: boolean, generation: number, attempt: number, checkAuthorization?: () => void): Promise<IRelayAuthenticatedParams> {
		const modelSource = isModelSourceAuthenticateTarget(params.target) ? params.target : undefined;
		const opened = await this._sealing.open(params.token ?? '', identity ? 'auth-token' : modelSource ? 'model-source-token' : 'mcp-auth-token', params.resource);
		if (this._closed || generation !== this._generation || !this._isCurrentIdentityAuthority()) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidRequest, 'Relay authentication belongs to an expired handshake');
		}
		if (modelSource && (opened.target?.kind !== modelSource.kind || opened.target.modelSourceId !== modelSource.modelSourceId)) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Sealed model source credential is for another target');
		}
		const binding = opened.connection;
		// A model source key is never accepted unbound, whatever the transition mode: no deployed client seals one without a binding.
		if (!binding && (this._requireBinding || modelSource)) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'A connection-bound sealed token is required');
		}
		if (binding) {
			this._time = Math.max(this._time, Math.floor(Date.now() / 1000));
			for (const [nonce, expiry] of this._seen) {
				if (expiry < this._time) {
					this._seen.delete(nonce);
				}
			}
			if (binding.challenge !== this._challenge || typeof binding.nonce !== 'string' || !/^[0-9a-f]{32}$/.test(binding.nonce)
				|| !Number.isSafeInteger(binding.issuedAt) || Math.abs(this._time - (binding.issuedAt as number)) > 300
				|| this._seen.has(binding.nonce) || this._seen.size >= 1024) {
				throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Invalid or replayed sealed connection binding');
			}
			this._seen.set(binding.nonce, (binding.issuedAt as number) + 300);
		}
		let expiresAt: number | undefined;
		if (identity) {
			const validated = await resolveMissionControlIdentity(this._fetch, this._apiOrigin, opened.token);
			expiresAt = validated.expiresAt;
			if (validated.owner !== this._owner) {
				throw new ProtocolError(JsonRpcErrorCodes.InvalidParams, 'Credential does not belong to the registered owner');
			}
		}
		if (this._closed || generation !== this._generation || !this._isCurrentIdentityAuthority()) {
			throw new ProtocolError(JsonRpcErrorCodes.InvalidRequest, 'Relay authentication belongs to an expired handshake');
		}
		checkAuthorization?.();
		if (identity) {
			if (attempt !== this._identityAttempt) {
				throw new ProtocolError(JsonRpcErrorCodes.InvalidRequest, 'Relay identity authentication was superseded');
			}
			if (expiresAt !== undefined && expiresAt <= Date.now()) {
				throw new ProtocolError(AhpErrorCodes.AuthRequired, 'GitHub credential has expired');
			}
			this._checkExpiration();
			this._expiresAt = expiresAt;
			this._expiryTimer.cancel();
			this._authenticated = true;
			this._checkExpiration();
		}
		if (!identity) {
			// The caller checks the registration against the source it holds before applying a model source key.
			return { ...params, token: opened.token, ...(modelSource ? { modelSourceRegistration: opened.registration } : {}) };
		}
		const { expiresIn: _expiresIn, ...validatedParams } = params;
		return {
			...validatedParams,
			token: opened.token,
			...(expiresAt !== undefined ? { expiresIn: (expiresAt - Date.now()) / 1000 } : {}),
		};
	}
}
