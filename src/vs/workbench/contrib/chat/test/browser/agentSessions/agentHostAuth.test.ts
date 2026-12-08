/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { bufferToStream, VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { Event } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { isObject } from '../../../../../../base/common/types.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ModelSourceStatus, type ModelSource, type ProtectedResourceMetadata } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { MODEL_ROUTER_MODEL_SOURCE_FORMAT } from '../../../../../../platform/agentHost/common/modelRouter.js';
import { AuthenticateTargetKind, type McpServerAuthenticateTarget } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { AuthRequiredReason } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import type { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { AgentHostMcpOAuthMetadataService, IAgentHostMcpOAuthMetadataService } from '../../../../../../platform/agentHost/common/agentHostMcpOAuthMetadataService.js';
import { CHAT_AUTOMATIONS_RUN_IN_BACKGROUND_SETTING } from '../../../../../../platform/agentHost/common/automationConfig.js';
import { readAgentEntitlementHint } from '../../../../../../platform/agentHost/common/meta/agentEntitlementHintMeta.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import type { IDefaultAccount } from '../../../../../../base/common/defaultAccount.js';
import { gitHubCopilotResource, gitHubRepoResource } from '../../../../../../platform/agentHost/common/githubEndpoints.js';
import { deriveGitHubEndpoints } from '../../../../../../platform/github/common/githubEndpoints.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { type AgentInfo } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { IRequestService } from '../../../../../../platform/request/common/request.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IAuthenticationMcpAccessService } from '../../../../../services/authentication/browser/authenticationMcpAccessService.js';
import { IAuthenticationMcpService } from '../../../../../services/authentication/browser/authenticationMcpService.js';
import { IAuthenticationMcpUsageService } from '../../../../../services/authentication/browser/authenticationMcpUsageService.js';
import { IAuthenticationService, type AuthenticationSession, type IAuthenticationProvider, type IAuthenticationProviderSessionOptions } from '../../../../../services/authentication/common/authentication.js';
import { IDynamicAuthenticationProviderStorageService } from '../../../../../services/authentication/common/dynamicAuthenticationProviderStorage.js';
import { CHAT_SETUP_ACTION_ID } from '../../../browser/actions/chatActions.js';
import { AgentHostAuthenticationRecovery, authenticateCopilotConnectorCredential, autoAuthenticateMcpServer, authenticateProtectedResources, resolveAuthenticationInteractively, resolveProtectedResourceAuthentication, resolveSessionForResource, AgentHostAuthTokenCache, agentHostMcpServerId, resolveMcpServerAuthentication, modelRequiresAgentAuthentication, revokeAuthenticationForRemovedSessions, selectAuthenticationSession, type AuthenticationSessionSelection, type IAgentHostAuthenticationOptions, type IAgentHostAuthenticateRequest, AgentHostInteractiveAuthentication } from '../../../browser/agentSessions/agentHost/agentHostAuth.js';
import { createAgentModelByokMeta } from '../../../../../../platform/agentHost/common/agentModelByokMeta.js';

const mcpAuthenticationTarget: McpServerAuthenticateTarget = {
	kind: AuthenticateTargetKind.McpServer,
	session: 'other-agent://tenant/conversations/opaque-session?revision=1',
	customizationId: 'urn:example:mcp:account-a',
};

class TestCommandService extends mock<ICommandService>() {
	readonly calls: { commandId: string; args: unknown[] }[] = [];
	result: unknown = { success: true, dialogSkipped: false };
	onExecute: (() => void | Promise<void>) | undefined;

	override async executeCommand<R = unknown>(commandId: string, ...args: unknown[]): Promise<R | undefined> {
		this.calls.push({ commandId, args });
		await this.onExecute?.();
		return this.result as R;
	}
}

class TestAuthTelemetryService extends mock<ITelemetryService>() {
	readonly events: { name: string; data: Record<string, unknown> }[] = [];

	override publicLog2<E, C>(name: string, data?: E): void {
		assert.ok(isObject(data));
		const properties: Record<string, unknown> = Object.fromEntries(Object.entries(data));
		for (const key of ['windowAgeMs', 'durationMs']) {
			if (Object.hasOwn(properties, key)) {
				assert.ok(typeof properties[key] === 'number' && Number.isFinite(properties[key]) && properties[key] >= 0);
				properties[key] = '<duration>';
			}
		}
		this.events.push({ name, data: properties });
	}
}

function createAuthInstantiationService(disposables: Pick<DisposableStore, 'add'>, authenticationService: IAuthenticationService, commandService = new TestCommandService(), signInProviderId = 'provider-1'): TestInstantiationService {
	const instantiationService = disposables.add(new TestInstantiationService());
	instantiationService.stub(IAuthenticationService, authenticationService);
	instantiationService.stub(ICommandService, commandService);
	instantiationService.stub(ILogService, new NullLogService());
	instantiationService.stub(ITelemetryService, NullTelemetryService);
	instantiationService.stub(IConfigurationService, new TestConfigurationService());
	instantiationService.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
		override readonly currentDefaultAccount = null;
		override getDefaultAccountAuthenticationProvider() { return { id: signInProviderId, name: 'Sign-In Provider', enterprise: false }; }
	}());
	return instantiationService;
}

function createMockAuthService(overrides: {
	getOrActivateProviderIdForServer?: (serverUri: URI, resourceUri: URI) => Promise<string | undefined>;
	getSessions?: (providerId: string, scopes: string[] | undefined, options: any, activate: boolean) => Promise<readonly { id?: string; scopes: readonly string[]; accessToken: string; expiresAfter?: number; account?: { id: string; label: string } }[]>;
	createSession?: (providerId: string, scopes: string[], options: any) => Promise<{ accessToken: string }>;
	createDynamicAuthenticationProvider?: (...args: Parameters<IAuthenticationService['createDynamicAuthenticationProvider']>) => Promise<{ readonly id: string } | undefined>;
	getProvider?: IAuthenticationService['getProvider'];
	isDynamicAuthenticationProvider?: (providerId: string) => boolean;
	isAuthenticationProviderRegistered?: (providerId: string) => boolean;
	declaredProviders?: IAuthenticationService['declaredProviders'];
	unregisterAuthenticationProvider?: (providerId: string) => void;
}): IAuthenticationService {
	return {
		getOrActivateProviderIdForServer: overrides.getOrActivateProviderIdForServer ?? (() => Promise.resolve(undefined)),
		getSessions: overrides.getSessions ?? (() => Promise.resolve([])),
		createSession: overrides.createSession ?? (() => Promise.reject(new Error('Unexpected createSession call'))),
		createDynamicAuthenticationProvider: overrides.createDynamicAuthenticationProvider ?? (() => Promise.resolve(undefined)),
		getProvider: overrides.getProvider ?? (() => { throw new Error('Unexpected getProvider call'); }),
		isDynamicAuthenticationProvider: overrides.isDynamicAuthenticationProvider ?? (() => false),
		isAuthenticationProviderRegistered: overrides.isAuthenticationProviderRegistered ?? (() => true),
		declaredProviders: overrides.declaredProviders ?? [],
		unregisterAuthenticationProvider: overrides.unregisterAuthenticationProvider ?? (() => { }),
	} as unknown as IAuthenticationService;
}

suite('agentHostMcpServerId', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('is stable for the same authority, server name and resource url', () => {
		// The key must not depend on the (per-session / per-sync) customization id, so remembered
		// auth survives reloads. Same inputs must always produce the same key.
		const a = agentHostMcpServerId('remote-host', 'GitHub', 'https://api.githubcopilot.com/mcp/');
		const b = agentHostMcpServerId('remote-host', 'GitHub', 'https://api.githubcopilot.com/mcp/');
		assert.strictEqual(a, b);
		assert.strictEqual(a, 'agent-host-mcp:remote-host/GitHub/https%3A%2F%2Fapi.githubcopilot.com%2Fmcp%2F');
	});

	test('differs when authority, name or url differ', () => {
		const base = agentHostMcpServerId('host-1', 'GitHub', 'https://a.example/mcp');
		const keys = new Set([
			base,
			agentHostMcpServerId('host-2', 'GitHub', 'https://a.example/mcp'),
			agentHostMcpServerId('host-1', 'Other', 'https://a.example/mcp'),
			agentHostMcpServerId('host-1', 'GitHub', 'https://b.example/mcp'),
		]);
		assert.strictEqual(keys.size, 4);
	});
});

suite('resolveSessionForResource', () => {

	const log = new NullLogService();
	const resource = URI.parse('https://api.example.com');

	ensureNoDisposablesAreLeakedInTestSuite();

	test('returns undefined when no authorization servers provided', async () => {
		const authService = createMockAuthService({});
		const token = (await resolveSessionForResource(resource, [], ['read'], authService, log, 'test'))?.accessToken;
		assert.strictEqual(token, undefined);
	});

	test('returns undefined when no provider matches the server', async () => {
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve(undefined),
		});
		const token = (await resolveSessionForResource(resource, ['https://auth.example.com'], ['read'], authService, log, 'test'))?.accessToken;
		assert.strictEqual(token, undefined);
	});

	test('returns token from exact scope match', async () => {
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => {
				if (scopes && scopes.length === 1 && scopes[0] === 'read') {
					return Promise.resolve([{ scopes: ['read'], accessToken: 'exact-token' }]);
				}
				return Promise.resolve([]);
			},
		});
		const token = (await resolveSessionForResource(resource, ['https://auth.example.com'], ['read'], authService, log, 'test'))?.accessToken;
		assert.strictEqual(token, 'exact-token');
	});

	test('falls back to narrowest superset session when exact match fails', async () => {
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => {
				if (scopes !== undefined) {
					// Exact match returns empty
					return Promise.resolve([]);
				}
				// All sessions — return two superset options
				return Promise.resolve([
					{ scopes: ['read', 'write', 'admin'], accessToken: 'wide-token' },
					{ scopes: ['read', 'write'], accessToken: 'narrow-token' },
				]);
			},
		});
		const token = (await resolveSessionForResource(resource, ['https://auth.example.com'], ['read'], authService, log, 'test'))?.accessToken;
		assert.strictEqual(token, 'narrow-token');
	});

	test('returns undefined when no session has matching scopes', async () => {
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => {
				if (scopes !== undefined) {
					return Promise.resolve([]);
				}
				// No session contains the 'read' scope
				return Promise.resolve([
					{ scopes: ['write'], accessToken: 'wrong-token' },
				]);
			},
		});
		const token = (await resolveSessionForResource(resource, ['https://auth.example.com'], ['read'], authService, log, 'test'))?.accessToken;
		assert.strictEqual(token, undefined);
	});

	test('tries multiple authorization servers in order', async () => {
		const calls: string[] = [];
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: (serverUri) => {
				calls.push(serverUri.toString());
				if (serverUri.toString() === 'https://auth2.example.com/') {
					return Promise.resolve('provider-2');
				}
				return Promise.resolve(undefined);
			},
			getSessions: () => Promise.resolve([{ scopes: ['read'], accessToken: 'server2-token' }]),
		});
		const token = (await resolveSessionForResource(
			resource,
			['https://auth1.example.com', 'https://auth2.example.com'],
			['read'], authService, log, 'test',
		))?.accessToken;
		assert.strictEqual(token, 'server2-token');
		assert.strictEqual(calls.length, 2);
	});
});

suite('selectAuthenticationSession', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const session = (id: string, accountId: string, scopes: readonly string[]): AuthenticationSession => ({ id, accessToken: `${id}-token`, account: { id: accountId, label: accountId }, scopes });
	const aBroad = session('a-broad', 'a', ['read', 'write']);
	const aRead = session('a-read', 'a', ['read']);
	const aOther = session('a-other', 'a', ['user:email']);
	const bRead = session('b-read', 'b', ['read']);

	test('selects by account preference and sole-account fallback', () => {
		const select = (sessions: readonly AuthenticationSession[], accountId?: string, fallbackToSoleAccount = false) =>
			selectAuthenticationSession(sessions, ['read'], accountId === undefined && !fallbackToSoleAccount ? undefined : { accountId, fallbackToSoleAccount });
		const summarize = (selection: AuthenticationSessionSelection) => selection.kind === 'selected' ? `${selection.session.id}:${selection.match}` : selection.kind;
		assert.deepStrictEqual({
			narrowestWithoutPreference: summarize(select([aBroad, bRead, aRead])),
			preferredAccount: summarize(select([bRead, aBroad, aRead], 'a')),
			preferredAccountSuperset: summarize(select([bRead, aBroad], 'a')),
			strictPreferenceDoesNotFallBack: summarize(select([bRead, aOther], 'a')),
			fallbackWithOtherAccountsIsMismatch: summarize(select([bRead, aOther], 'a', true)),
			fallbackToSoleAccount: summarize(select([bRead], undefined, true)),
			soleAccountWithoutScopes: summarize(select([aOther], 'a', true)),
		}, {
			narrowestWithoutPreference: 'b-read:exact',
			preferredAccount: 'a-read:exact',
			preferredAccountSuperset: 'a-broad:superset',
			strictPreferenceDoesNotFallBack: 'none',
			fallbackWithOtherAccountsIsMismatch: 'accountMismatch',
			fallbackToSoleAccount: 'b-read:exact',
			soleAccountWithoutScopes: 'none',
		});
	});
});

suite('AgentHostAuthTokenCache', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('forwards the first token and skips it after completion', async () => {
		const cache = new AgentHostAuthTokenCache();
		let authenticateCalls = 0;
		const authenticate = async () => { authenticateCalls++; };

		const results = [
			await cache.authenticate('https://api.example.com', ['read'], 'tok1', authenticate),
			await cache.authenticate('https://api.example.com', ['read'], 'tok1', authenticate),
		];

		assert.deepStrictEqual({ results, authenticateCalls }, { results: [true, false], authenticateCalls: 1 });
	});

	test('a rejected response is surfaced and does not suppress a same-token retry', async () => {
		const cache = new AgentHostAuthTokenCache();
		let accepted = false;
		let calls = 0;
		const authenticate = async () => { calls++; return { authenticated: accepted }; };
		await assert.rejects(cache.authenticate('https://service.example/token', ['read'], 'token', authenticate), /did not accept/);
		accepted = true;
		const forwarded = await cache.authenticate('https://service.example/token', ['read'], 'token', authenticate);
		const repeated = await cache.authenticate('https://service.example/token', ['read'], 'token', authenticate);
		assert.deepStrictEqual({ calls, forwarded, repeated }, { calls: 2, forwarded: true, repeated: false });
	});

	test('tracks identical MCP tokens independently by host session and customization id', async () => {
		const cache = new AgentHostAuthTokenCache();
		const targets = [
			mcpAuthenticationTarget,
			{ ...mcpAuthenticationTarget, customizationId: 'opaque/account-b/server' },
			{ ...mcpAuthenticationTarget, session: 'other-agent://tenant/conversations/another-session' },
			undefined,
		];
		const forwarded: (McpServerAuthenticateTarget | undefined)[] = [];
		const results: boolean[] = [];
		for (const target of [...targets, ...targets]) {
			results.push(await cache.authenticate('https://mcp.slack.com', ['read'], 'shared-token', async () => {
				forwarded.push(target);
			}, undefined, undefined, target));
		}
		assert.deepStrictEqual({ results, forwarded }, { results: [true, true, true, true, false, false, false, false], forwarded: targets });
	});

	test('preserves entitlement hints when waiting for an earlier same-token authentication', async () => {
		const cache = new AgentHostAuthTokenCache();
		const pending = new DeferredPromise<void>();
		const calls: string[] = [];
		const entitlement = { trackingId: 'analytics', sku: 'free' };
		const first = cache.authenticate('resource', [], 'token', async () => { calls.push('initial'); await pending.p; }, 'account');
		const changed = cache.authenticate('resource', [], 'token', async () => { calls.push('changed'); }, 'account', entitlement);
		pending.complete();
		const results = await Promise.all([first, changed]);
		const repeated = await cache.authenticate('resource', [], 'token', async () => { calls.push('repeated'); }, 'account', entitlement);
		assert.deepStrictEqual({ calls, results, repeated }, { calls: ['initial', 'changed'], results: [true, true], repeated: false });
	});

	test('same-token callers await the in-flight authentication', async () => {
		const cache = new AgentHostAuthTokenCache();
		const authentication = new DeferredPromise<void>();
		let authenticateCalls = 0;
		const authenticate = async () => {
			authenticateCalls++;
			await authentication.p;
		};
		let secondSettled = false;

		const first = cache.authenticate('https://api.example.com', ['read'], 'tok1', authenticate);
		const second = cache.authenticate('https://api.example.com', ['read'], 'tok1', authenticate).then(result => {
			secondSettled = true;
			return result;
		});
		await Promise.resolve();
		const beforeCompletion = { authenticateCalls, secondSettled };
		authentication.complete();

		assert.deepStrictEqual({
			beforeCompletion,
			results: await Promise.all([first, second]),
			authenticateCalls,
		}, {
			beforeCompletion: { authenticateCalls: 1, secondSettled: false },
			results: [true, false],
			authenticateCalls: 1,
		});
	});

	test('forwards changed account provenance even when the token is unchanged', async () => {
		const cache = new AgentHostAuthTokenCache();
		let calls = 0;
		const send = async () => { calls++; };
		const results = [
			await cache.authenticate('resource', ['repo'], 'token', send),
			await cache.authenticate('resource', ['repo'], 'token', send, 'account-a'),
			await cache.authenticate('resource', ['repo'], 'token', send, 'account-a'),
			await cache.authenticate('resource', ['repo'], 'token', send, 'account-b'),
		];
		assert.deepStrictEqual({ results, calls }, { results: [true, true, false, true], calls: 3 });
	});

	test('different tokens are serialized for the same resource and scopes', async () => {
		const cache = new AgentHostAuthTokenCache();
		const firstAuthentication = new DeferredPromise<void>();
		const calls: string[] = [];

		const first = cache.authenticate('https://api.example.com', ['read'], 'tok1', async () => {
			calls.push('tok1');
			await firstAuthentication.p;
		});
		const second = cache.authenticate('https://api.example.com', ['read'], 'tok2', async () => {
			calls.push('tok2');
		});
		await Promise.resolve();
		const beforeCompletion = [...calls];
		firstAuthentication.complete();
		await Promise.all([first, second]);

		assert.deepStrictEqual({ beforeCompletion, calls }, { beforeCompletion: ['tok1'], calls: ['tok1', 'tok2'] });
	});

	test('a completed token waits for a newer in-flight authentication', async () => {
		const cache = new AgentHostAuthTokenCache();
		const newerAuthentication = new DeferredPromise<void>();
		const calls: string[] = [];
		await cache.authenticate('https://api.example.com', ['read'], 'tok1', async () => {
			calls.push('tok1');
		});
		const newer = cache.authenticate('https://api.example.com', ['read'], 'tok2', async () => {
			calls.push('tok2');
			await newerAuthentication.p;
		});
		let olderSettled = false;
		const older = cache.authenticate('https://api.example.com', ['read'], 'tok1', async () => {
			calls.push('tok1');
		}).then(result => {
			olderSettled = true;
			return result;
		});
		await Promise.resolve();
		const beforeCompletion = { calls: [...calls], olderSettled };
		newerAuthentication.complete();

		assert.deepStrictEqual({
			beforeCompletion,
			results: await Promise.all([newer, older]),
			calls,
		}, {
			beforeCompletion: { calls: ['tok1', 'tok2'], olderSettled: false },
			results: [true, true],
			calls: ['tok1', 'tok2', 'tok1'],
		});
	});

	test('clear cancels queued authentication from the previous generation', async () => {
		const cache = new AgentHostAuthTokenCache();
		const firstAuthentication = new DeferredPromise<void>();
		const calls: string[] = [];
		const first = cache.authenticate('https://api.example.com', ['read'], 'tok1', async () => {
			calls.push('tok1');
			await firstAuthentication.p;
		});
		const queued = cache.authenticate('https://api.example.com', ['read'], 'tok2', async () => {
			calls.push('tok2');
		});
		cache.clear();
		await cache.authenticate('https://api.example.com', ['read'], 'tok3', async () => {
			calls.push('tok3');
		});
		firstAuthentication.complete();

		await assert.rejects(first);
		await assert.rejects(queued);
		assert.deepStrictEqual(calls, ['tok1', 'tok3']);
	});

	test('scoped clear does not cancel unrelated in-flight authentication', async () => {
		const cache = new AgentHostAuthTokenCache();
		const unrelatedAuthentication = new DeferredPromise<void>();
		let unrelatedCalls = 0;
		const unrelated = cache.authenticate('https://other.example.com', ['read'], 'other-token', async () => {
			unrelatedCalls++;
			await unrelatedAuthentication.p;
		});
		cache.clear('https://api.example.com', ['read']);
		unrelatedAuthentication.complete();

		assert.deepStrictEqual({
			result: await unrelated,
			unrelatedCalls,
			repeated: await cache.authenticate('https://other.example.com', ['read'], 'other-token', async () => {
				unrelatedCalls++;
			}),
		}, {
			result: true,
			unrelatedCalls: 1,
			repeated: false,
		});
	});

	test('tokens for distinct scopes and resources are tracked independently', async () => {
		const cache = new AgentHostAuthTokenCache();
		let authenticateCalls = 0;
		const authenticate = async () => { authenticateCalls++; };

		await Promise.all([
			cache.authenticate('https://api.example.com', ['read'], 'read-token', authenticate),
			cache.authenticate('https://api.example.com', ['write'], 'write-token', authenticate),
			cache.authenticate('https://other.example.com', ['read'], 'read-token', authenticate),
		]);

		assert.strictEqual(authenticateCalls, 3);
	});

	test('failed authentication is not cached', async () => {
		const cache = new AgentHostAuthTokenCache();
		let authenticateCalls = 0;
		await assert.rejects(cache.authenticate('https://api.example.com', ['read'], 'tok1', async () => {
			authenticateCalls++;
			throw new Error('failed');
		}), /failed/);
		await cache.authenticate('https://api.example.com', ['read'], 'tok1', async () => {
			authenticateCalls++;
		});

		assert.strictEqual(authenticateCalls, 2);
	});

	test('clear forgets every completed token', async () => {
		const cache = new AgentHostAuthTokenCache();
		let authenticateCalls = 0;
		const authenticate = async () => { authenticateCalls++; };
		await cache.authenticate('https://api.example.com', ['read'], 'tok1', authenticate);
		await cache.authenticate('https://other.example.com', ['read'], 'tok2', authenticate);
		cache.clear();
		await cache.authenticate('https://api.example.com', ['read'], 'tok1', authenticate);
		await cache.authenticate('https://other.example.com', ['read'], 'tok2', authenticate);

		assert.strictEqual(authenticateCalls, 4);
	});
});

suite('AgentHostAuthenticationRecovery', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('cancels recovery when its enablement generation becomes stale', async () => {
		const sessions = new DeferredPromise<readonly { scopes: string[]; accessToken: string }[]>();
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: () => sessions.p,
		});
		const commandService = new TestCommandService();
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
		const recovery = new AgentHostAuthenticationRecovery(NullTelemetryService);
		const authenticateCalls: string[] = [];
		let current = true;
		const recoveryPromise = instantiationService.invokeFunction(accessor => recovery.recover(accessor, {
			resource: 'https://api.example.com',
			authorization_servers: ['https://auth.example.com'],
			scopes_supported: ['read'],
		}, {
			logPrefix: '[AgentHost]',
			isCurrent: () => current,
			authenticate: async request => { authenticateCalls.push(request.token); },
		}));

		current = false;
		recovery.clear();
		sessions.complete([{ scopes: ['read'], accessToken: 'tok-1' }]);

		await assert.rejects(recoveryPromise, /Canceled/);
		assert.deepStrictEqual({
			commandCalls: commandService.calls.length,
			authenticateCalls,
		}, {
			commandCalls: 0,
			authenticateCalls: [],
		});
	});

	test('force-forwards the post-sign-in token when session-change handling repopulates the cache', async () => {
		const token = { value: 'tok-1' };
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => Promise.resolve(scopes ? [{
				id: 'session-id',
				account: { id: 'account-1', label: 'Account 1' },
				scopes,
				accessToken: token.value,
			}] : []),
		});
		const commandService = new TestCommandService();
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
		const cache = new AgentHostAuthTokenCache();
		const recovery = new AgentHostAuthenticationRecovery(NullTelemetryService);
		const resource: ProtectedResourceMetadata = {
			resource: 'https://api.example.com',
			authorization_servers: ['https://auth.example.com'],
			scopes_supported: ['read'],
		};
		const authenticateCalls: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: cache,
			logPrefix: '[AgentHost]',
			authenticate: async request => { authenticateCalls.push(request.token); },
		};

		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		commandService.onExecute = async () => {
			token.value = 'tok-2';
			await cache.authenticate(resource.resource, resource.scopes_supported, token.value, async () => {
				authenticateCalls.push(token.value);
			});
		};
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));

		assert.deepStrictEqual({
			commandCalls: commandService.calls.length,
			authenticateCalls,
		}, {
			commandCalls: 1,
			authenticateCalls: ['tok-1', 'tok-2', 'tok-2'],
		});

		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		assert.strictEqual(commandService.calls.length, 2);
	});

	test('does not prompt again when the host still requires the credential its sign-in produced, but does when it expires', async () => {
		const token = { value: 'tok-1' };
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => Promise.resolve(scopes ? [{
				id: 'session-id',
				account: { id: 'account-1', label: 'Account 1' },
				scopes,
				accessToken: token.value,
			}] : []),
		});
		const commandService = new TestCommandService();
		let signIns = 0;
		commandService.onExecute = () => { token.value = `tok-${++signIns + 1}`; };
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
		const recovery = new AgentHostAuthenticationRecovery(NullTelemetryService);
		const resource: ProtectedResourceMetadata = {
			resource: 'https://api.example.com',
			authorization_servers: ['https://auth.example.com'],
			scopes_supported: ['read'],
		};
		const authenticateCalls: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => { authenticateCalls.push(request.token); },
		};

		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options, AuthRequiredReason.Required));
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options, AuthRequiredReason.Required));
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options, AuthRequiredReason.Required));
		const afterRefusedSignIn = { commandCalls: commandService.calls.length, authenticateCalls: [...authenticateCalls] };
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options, AuthRequiredReason.Expired));

		assert.deepStrictEqual({
			afterRefusedSignIn,
			commandCalls: commandService.calls.length,
			authenticateCalls,
		}, {
			afterRefusedSignIn: { commandCalls: 1, authenticateCalls: ['tok-1', 'tok-2'] },
			commandCalls: 2,
			authenticateCalls: ['tok-1', 'tok-2', 'tok-3'],
		});
	});

	test('never prompts for a resource the host only needs on demand, but still re-sends its credential', async () => {
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => Promise.resolve(scopes ? [{
				id: 'session-id',
				account: { id: 'account-1', label: 'Account 1' },
				scopes,
				accessToken: 'tok-1',
			}] : []),
		});
		const commandService = new TestCommandService();
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
		const recovery = new AgentHostAuthenticationRecovery(NullTelemetryService);
		const resource: ProtectedResourceMetadata = {
			resource: 'https://api.example.com/repos',
			authorization_servers: ['https://auth.example.com'],
			scopes_supported: ['repo'],
			required: false,
		};
		const authenticateCalls: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => { authenticateCalls.push(request.token); },
		};

		for (const reason of [AuthRequiredReason.Required, AuthRequiredReason.Required, AuthRequiredReason.Expired]) {
			await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options, reason));
		}

		assert.deepStrictEqual({ commandCalls: commandService.calls.length, authenticateCalls }, { commandCalls: 0, authenticateCalls: ['tok-1'] });
	});

	test('keeps a dismissed sign-in closed until a sign-in replaces the credential', async () => {
		const token = { value: 'tok-1' };
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => Promise.resolve(scopes ? [{
				id: 'session-id',
				account: { id: 'account-1', label: 'Account 1' },
				scopes,
				accessToken: token.value,
			}] : []),
		});
		const commandService = new TestCommandService();
		commandService.result = { success: undefined, dialogSkipped: false };
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
		const recovery = new AgentHostAuthenticationRecovery(NullTelemetryService);
		const resource: ProtectedResourceMetadata = {
			resource: 'https://api.example.com',
			authorization_servers: ['https://auth.example.com'],
			scopes_supported: ['read'],
		};
		const authenticateCalls: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => { authenticateCalls.push(request.token); },
		};
		const recover = (reason: AuthRequiredReason) => instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options, reason));

		await recover(AuthRequiredReason.Required);
		await recover(AuthRequiredReason.Required);
		await recover(AuthRequiredReason.Required);
		await recover(AuthRequiredReason.Expired);
		recovery.clear();
		await recover(AuthRequiredReason.Expired);
		await recover(AuthRequiredReason.Required);
		const afterDismissal = { commandCalls: commandService.calls.length, authenticateCalls: [...authenticateCalls] };
		token.value = 'tok-2';
		await recover(AuthRequiredReason.Required);
		await recover(AuthRequiredReason.Required);

		assert.deepStrictEqual({
			afterDismissal,
			commandCalls: commandService.calls.length,
			authenticateCalls,
		}, {
			afterDismissal: { commandCalls: 1, authenticateCalls: ['tok-1', 'tok-1'] },
			commandCalls: 2,
			authenticateCalls: ['tok-1', 'tok-1', 'tok-2'],
		});
	});

	test('prompts again after a dismissed broader fallback is replaced while the rejected exact session remains', async () => {
		const account = { id: 'account-1', label: 'Account 1' };
		const exactSession = { id: 'exact-session', scopes: ['read'], accessToken: 'stale-token', account };
		const broaderSession = { id: 'broader-session', scopes: ['read', 'write'], accessToken: 'fresh-token', account };
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => Promise.resolve(scopes ? [exactSession] : [exactSession, broaderSession]),
		});
		const commandService = new TestCommandService();
		commandService.result = { success: undefined, dialogSkipped: false };
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
		const recovery = new AgentHostAuthenticationRecovery(NullTelemetryService);
		const resource: ProtectedResourceMetadata = {
			resource: 'https://api.example.com',
			authorization_servers: ['https://auth.example.com'],
			scopes_supported: ['read'],
		};
		const authenticateCalls: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => { authenticateCalls.push(request.token); },
		};
		const recover = () => instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options, AuthRequiredReason.Expired));

		await recover();
		await recover();
		await recover();
		await recover();
		const afterDismissal = { commandCalls: commandService.calls.length, authenticateCalls: [...authenticateCalls] };
		broaderSession.accessToken = 'replacement-token';
		await recover();
		await recover();

		assert.deepStrictEqual({
			afterDismissal,
			commandCalls: commandService.calls.length,
			authenticateCalls,
		}, {
			afterDismissal: { commandCalls: 1, authenticateCalls: ['stale-token', 'fresh-token'] },
			commandCalls: 2,
			authenticateCalls: ['stale-token', 'fresh-token', 'replacement-token'],
		});
	});

	test('tries a broader matching session once before prompting again', async () => {
		const account = { id: 'account-1', label: 'Account 1' };
		const exactSession = { id: 'exact-session', scopes: ['read'], accessToken: 'stale-token', account };
		const broaderSession = { id: 'broader-session', scopes: ['read', 'write'], accessToken: 'fresh-token', account };
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => Promise.resolve(scopes ? [exactSession] : [exactSession, broaderSession]),
		});
		const commandService = new TestCommandService();
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
		const recovery = new AgentHostAuthenticationRecovery(NullTelemetryService);
		const resource: ProtectedResourceMetadata = {
			resource: 'https://api.example.com',
			authorization_servers: ['https://auth.example.com'],
			scopes_supported: ['read'],
		};
		const authenticateCalls: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => { authenticateCalls.push(request.token); },
		};

		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		const afterFallback = { commandCalls: commandService.calls.length, authenticateCalls: [...authenticateCalls] };
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));

		assert.deepStrictEqual({
			afterFallback,
			commandCalls: commandService.calls.length,
			authenticateCalls,
		}, {
			afterFallback: { commandCalls: 0, authenticateCalls: ['stale-token', 'fresh-token'] },
			commandCalls: 1,
			authenticateCalls: ['stale-token', 'fresh-token', 'fresh-token'],
		});
	});

	test('defers when the quarantined replacement cannot be resolved yet', async () => {
		const account = { id: 'account-1', label: 'Account 1' };
		const exactSession = { id: 'exact-session', scopes: ['read'], accessToken: 'stale-token', account };
		const broaderSession = { id: 'broader-session', scopes: ['read', 'write'], accessToken: 'fresh-token', account };
		let providerReady = true;
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'provider-1',
			getSessions: async (_providerId, scopes) => {
				if (scopes) {
					return [exactSession];
				}
				if (!providerReady) {
					throw new Error('Authentication provider unavailable');
				}
				return [exactSession, broaderSession];
			},
		});
		const commandService = new TestCommandService();
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
		const recovery = new AgentHostAuthenticationRecovery(NullTelemetryService);
		const resource: ProtectedResourceMetadata = {
			resource: 'https://api.example.com',
			authorization_servers: ['https://auth.example.com'],
			scopes_supported: ['read'],
		};
		const authenticateCalls: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => { authenticateCalls.push(request.token); },
		};

		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		providerReady = false;
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));

		assert.deepStrictEqual({ commandCalls: commandService.calls.length, authenticateCalls }, {
			commandCalls: 0,
			authenticateCalls: ['stale-token', 'fresh-token'],
		});
	});

	test('prompts when the broader session is removed after replacing a rejected exact session', async () => {
		const account = { id: 'account-1', label: 'Account 1' };
		const exactSession = { id: 'exact-session', scopes: ['read'], accessToken: 'stale-token', account };
		const broaderSession = { id: 'broader-session', scopes: ['read', 'write'], accessToken: 'fresh-token', account };
		let broaderSessionAvailable = true;
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => Promise.resolve(scopes ? [exactSession] : [exactSession, ...(broaderSessionAvailable ? [broaderSession] : [])]),
		});
		const commandService = new TestCommandService();
		commandService.result = { success: undefined, dialogSkipped: false };
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
		const recovery = new AgentHostAuthenticationRecovery(NullTelemetryService);
		const resource: ProtectedResourceMetadata = {
			resource: 'https://api.example.com',
			authorization_servers: ['https://auth.example.com'],
			scopes_supported: ['read'],
		};
		const authenticateCalls: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => { authenticateCalls.push(request.token); },
		};

		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		broaderSessionAvailable = false;
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));

		assert.deepStrictEqual({
			commandCalls: commandService.calls.length,
			authenticateCalls,
		}, {
			commandCalls: 1,
			authenticateCalls: ['stale-token', 'fresh-token'],
		});
	});

	test('does not switch accounts without interactive sign-in', async () => {
		const exactSession = {
			id: 'exact-session',
			scopes: ['read'],
			accessToken: 'stale-token',
			account: { id: 'account-1', label: 'Account 1' },
		};
		const otherAccountSession = {
			id: 'other-account-session',
			scopes: ['read', 'write'],
			accessToken: 'other-account-token',
			account: { id: 'account-2', label: 'Account 2' },
		};
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => Promise.resolve(scopes ? [exactSession] : [exactSession, otherAccountSession]),
		});
		const commandService = new TestCommandService();
		commandService.result = { success: undefined, dialogSkipped: false };
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
		const recovery = new AgentHostAuthenticationRecovery(NullTelemetryService);
		const resource: ProtectedResourceMetadata = {
			resource: 'https://api.example.com',
			authorization_servers: ['https://auth.example.com'],
			scopes_supported: ['read'],
		};
		const authenticateCalls: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => { authenticateCalls.push(request.token); },
		};

		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));

		assert.deepStrictEqual({
			commandCalls: commandService.calls.length,
			authenticateCalls,
		}, {
			commandCalls: 1,
			authenticateCalls: ['stale-token'],
		});
	});

	test('does not forward credential removal and resets escalation when the current token disappears', async () => {
		const token = { value: 'tok-1' as string | undefined };
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => Promise.resolve(token.value && scopes ? [{ scopes, accessToken: token.value }] : []),
		});
		const commandService = new TestCommandService();
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
		const recovery = new AgentHostAuthenticationRecovery(NullTelemetryService);
		const resource: ProtectedResourceMetadata = {
			resource: 'https://api.example.com',
			authorization_servers: ['https://auth.example.com'],
			scopes_supported: ['read'],
		};
		const authenticateCalls: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => { authenticateCalls.push(request.token); },
		};

		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		token.value = undefined;
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		token.value = 'tok-1';
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));

		assert.deepStrictEqual({
			commandCalls: commandService.calls.length,
			authenticateCalls,
		}, {
			commandCalls: 0,
			authenticateCalls: ['tok-1', 'tok-1'],
		});
	});
});

suite('AgentHost authentication telemetry', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const resource: ProtectedResourceMetadata = {
		resource: 'https://private.example.com',
		authorization_servers: ['https://auth.example.com'],
		scopes_supported: ['read'],
	};
	const account = { id: 'private-account-id', label: 'Private Account' };
	const exactSession: AuthenticationSession = { id: 'private-session-id', scopes: ['read'], accessToken: 'private-token', account };
	const broaderSession: AuthenticationSession = { id: 'private-broader-session-id', scopes: ['read', 'write'], accessToken: 'private-broader-token', account };

	test('reports the recovery decisions and cancelled sign-in without session data', async () => {
		const telemetry = new TestAuthTelemetryService();
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'private-provider-id',
			getSessions: async (_providerId, scopes) => scopes ? [exactSession] : [exactSession, broaderSession],
		});
		const commandService = new TestCommandService();
		commandService.result = { success: undefined, dialogSkipped: false };
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService, 'private-provider-id');
		instantiationService.stub(ITelemetryService, telemetry);
		const recovery = instantiationService.createInstance(AgentHostAuthenticationRecovery);
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async () => { },
		};

		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));

		assert.deepStrictEqual(telemetry.events, [
			{ name: 'agentHost.authRecovery', data: { trigger: 'hostChallenge', action: 'forwardCurrent', initialSessionMatch: 'exact', quarantinePresent: false, windowAgeMs: '<duration>' } },
			{ name: 'agentHost.authRecovery', data: { trigger: 'hostChallenge', action: 'forwardAlternative', initialSessionMatch: 'exact', quarantinePresent: false, windowAgeMs: '<duration>' } },
			{ name: 'agentHost.authRecovery', data: { trigger: 'hostChallenge', action: 'prompt', initialSessionMatch: 'exact', quarantinePresent: true, windowAgeMs: '<duration>' } },
			{ name: 'agentHost.authSignInResult', data: { trigger: 'hostChallenge', result: 'cancelled', credentialChanged: undefined, sessionMatch: undefined, durationMs: '<duration>' } },
		]);
	});

	test('reports one decision for concurrent challenges', async () => {
		const telemetry = new TestAuthTelemetryService();
		const sessions = new DeferredPromise<AuthenticationSession[]>();
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'private-provider-id',
			getSessions: async () => sessions.p,
		});
		const instantiationService = createAuthInstantiationService(disposables, authService);
		instantiationService.stub(ITelemetryService, telemetry);
		const recovery = instantiationService.createInstance(AgentHostAuthenticationRecovery);
		const options: IAgentHostAuthenticationOptions = { logPrefix: '[AgentHost]', authenticate: async () => { } };
		const first = instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		const second = instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
		sessions.complete([exactSession]);
		await Promise.all([first, second]);

		assert.deepStrictEqual(telemetry.events, [
			{ name: 'agentHost.authRecovery', data: { trigger: 'hostChallenge', action: 'forwardCurrent', initialSessionMatch: 'exact', quarantinePresent: false, windowAgeMs: '<duration>' } },
		]);
	});

	test('does not emit recovery telemetry for ordinary background authentication', async () => {
		const telemetry = new TestAuthTelemetryService();
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'private-provider-id',
			getSessions: async () => [exactSession],
		});
		const instantiationService = createAuthInstantiationService(disposables, authService);
		instantiationService.stub(ITelemetryService, telemetry);
		const agents: AgentInfo[] = [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [], protectedResources: [resource] }];
		await instantiationService.invokeFunction(authenticateProtectedResources, agents, {
			logPrefix: '[AgentHost]',
			authenticate: async () => { },
		});

		assert.deepStrictEqual(telemetry.events, []);
	});

	test('distinguishes provider unavailability from missing sessions', async () => {
		const telemetry = new TestAuthTelemetryService();
		for (const available of [false, true]) {
			const authService = createMockAuthService({
				getOrActivateProviderIdForServer: async () => {
					if (!available) {
						throw new Error('Private provider error');
					}
					return 'private-provider-id';
				},
			});
			const instantiationService = createAuthInstantiationService(disposables, authService);
			instantiationService.stub(ITelemetryService, telemetry);
			const recovery = instantiationService.createInstance(AgentHostAuthenticationRecovery);
			await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, {
				logPrefix: '[AgentHost]',
				authenticate: async () => { assert.fail('Should not forward a token'); },
			}));
		}
		assert.deepStrictEqual(telemetry.events, [
			{ name: 'agentHost.authRecovery', data: { trigger: 'hostChallenge', action: 'defer', initialSessionMatch: 'unavailable', quarantinePresent: false, windowAgeMs: '<duration>' } },
			{ name: 'agentHost.authRecovery', data: { trigger: 'hostChallenge', action: 'noSession', initialSessionMatch: 'none', quarantinePresent: false, windowAgeMs: '<duration>' } },
		]);
	});

	test('reports session creation without counting repeated cached forwards', async () => {
		const telemetry = new TestAuthTelemetryService();
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'private-provider-id',
			getSessions: async (_providerId, scopes) => scopes ? [] : [broaderSession],
		});
		const instantiationService = createAuthInstantiationService(disposables, authService);
		instantiationService.stub(ITelemetryService, telemetry);
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async () => { },
		};

		await instantiationService.invokeFunction(resolveAuthenticationInteractively, [resource], options);
		await instantiationService.invokeFunction(resolveAuthenticationInteractively, [resource], options);

		assert.deepStrictEqual(telemetry.events, [
			{ name: 'agentHost.authRecovery', data: { trigger: 'sessionCreation', action: 'forwardCurrent', initialSessionMatch: 'superset', quarantinePresent: false, windowAgeMs: '<duration>' } },
		]);
	});

	test('reports the actual scopes when a scoped lookup returns a broader session', async () => {
		const telemetry = new TestAuthTelemetryService();
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'private-provider-id',
			getSessions: async () => [broaderSession],
		});
		const instantiationService = createAuthInstantiationService(disposables, authService);
		instantiationService.stub(ITelemetryService, telemetry);
		await instantiationService.invokeFunction(resolveAuthenticationInteractively, [resource], {
			logPrefix: '[AgentHost]',
			authenticate: async () => { },
		});

		assert.deepStrictEqual(telemetry.events, [
			{ name: 'agentHost.authRecovery', data: { trigger: 'sessionCreation', action: 'forwardCurrent', initialSessionMatch: 'superset', quarantinePresent: false, windowAgeMs: '<duration>' } },
		]);
	});

	for (const match of ['unchanged', 'exact', 'superset'] as const) {
		test(`reports sign-in credential selection: ${match}`, async () => {
			const telemetry = new TestAuthTelemetryService();
			let signedIn = false;
			const signedInSession = match === 'superset' ? broaderSession : {
				...exactSession,
				accessToken: match === 'unchanged' ? exactSession.accessToken : 'private-new-token',
			};
			const authService = createMockAuthService({
				getOrActivateProviderIdForServer: async () => 'private-provider-id',
				getSessions: async (_providerId, scopes) => {
					const session = signedIn ? signedInSession : exactSession;
					return scopes && session.scopes.length !== scopes.length ? [] : [session];
				},
			});
			const commandService = new TestCommandService();
			commandService.onExecute = () => { signedIn = true; };
			const instantiationService = createAuthInstantiationService(disposables, authService, commandService, 'private-provider-id');
			instantiationService.stub(ITelemetryService, telemetry);
			const recovery = instantiationService.createInstance(AgentHostAuthenticationRecovery);
			const options: IAgentHostAuthenticationOptions = { logPrefix: '[AgentHost]', authenticate: async () => { } };

			await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));
			await instantiationService.invokeFunction(accessor => recovery.recover(accessor, resource, options));

			assert.deepStrictEqual({ events: telemetry.events.length, result: telemetry.events.at(-1) }, {
				events: 3,
				result: {
					name: 'agentHost.authSignInResult',
					data: { trigger: 'hostChallenge', result: 'tokenForwarded', credentialChanged: match !== 'unchanged', sessionMatch: match === 'superset' ? 'superset' : 'exact', durationMs: '<duration>' },
				},
			});
		});
	}

	for (const outcome of ['setupFailure', 'forwardFailure', 'superseded', 'noSession', 'providerUnavailable', 'noPreviousCredential', 'deduplicated'] as const) {
		test(`reports sign-in ${outcome} without hiding errors or claiming authentication success`, async () => {
			const telemetry = new TestAuthTelemetryService();
			let signedIn = false;
			let current = true;
			const failure = new Error('Private error with private-token');
			const commandService = new TestCommandService();
			if (outcome === 'setupFailure') {
				commandService.result = { success: false, error: failure };
			}
			commandService.onExecute = () => {
				signedIn = true;
				current = outcome !== 'superseded';
			};
			const authService = createMockAuthService({
				getOrActivateProviderIdForServer: async () => 'private-provider-id',
				getSessions: async (_providerId, scopes) => {
					if (signedIn && outcome === 'providerUnavailable') {
						throw failure;
					}
					return signedIn && outcome !== 'noSession' && !scopes ? [broaderSession] : [];
				},
			});
			const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
			instantiationService.stub(ITelemetryService, telemetry);
			const operation = instantiationService.invokeFunction(resolveAuthenticationInteractively, [resource], {
				logPrefix: '[AgentHost]',
				isCurrent: () => current,
				authTokenCache: outcome === 'deduplicated' ? new class extends AgentHostAuthTokenCache {
					override async authenticate(): Promise<boolean> { return false; }
				}() : undefined,
				authenticate: async () => {
					if (outcome === 'forwardFailure') {
						throw failure;
					}
				},
			});

			if (outcome === 'setupFailure' || outcome === 'forwardFailure') {
				await assert.rejects(operation, error => error === failure);
			} else if (outcome === 'superseded') {
				await assert.rejects(operation, isCancellationError);
			} else {
				assert.strictEqual(await operation, outcome === 'noPreviousCredential');
			}
			const expectedResult = outcome === 'noPreviousCredential' ? 'tokenForwarded'
				: outcome === 'noSession' || outcome === 'providerUnavailable' ? 'noSessionResolved'
					: outcome === 'superseded' || outcome === 'deduplicated' ? outcome : 'failed';
			const expectedMatch = outcome === 'noSession' ? 'none'
				: outcome === 'providerUnavailable' ? 'unavailable'
					: outcome === 'forwardFailure' || outcome === 'noPreviousCredential' || outcome === 'deduplicated' ? 'superset' : undefined;
			assert.deepStrictEqual(telemetry.events, [
				{ name: 'agentHost.authRecovery', data: { trigger: 'sessionCreation', action: 'prompt', initialSessionMatch: 'none', quarantinePresent: false, windowAgeMs: '<duration>' } },
				{ name: 'agentHost.authSignInResult', data: { trigger: 'sessionCreation', result: expectedResult, credentialChanged: undefined, sessionMatch: expectedMatch, durationMs: '<duration>' } },
			]);
		});
	}
});

suite('autoAuthenticateMcpServer', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('reuses remembered server access silently and pushes tokens only when allowed', async () => {
		const results: {
			authenticated: boolean;
			serverIds: string[];
			sessionRequests: { scopes: readonly string[] | undefined; silent: boolean | undefined }[];
			authenticateRequests: { resource: string; scopes?: readonly string[]; token: string }[];
		}[] = [];
		for (const allowed of [true, false]) {
			const serverIds: string[] = [];
			const sessionRequests: { scopes: readonly string[] | undefined; silent: boolean | undefined }[] = [];
			const authenticateRequests: { resource: string; scopes?: readonly string[]; token: string }[] = [];
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IAuthenticationService, createMockAuthService({
				isDynamicAuthenticationProvider: () => true,
				getSessions: async (_providerId, scopes, options) => {
					sessionRequests.push({ scopes, silent: options.silent });
					return [{
						id: 'docs-session', scopes: ['read'], accessToken: 'docs-token',
						account: { id: 'account-id', label: 'Docs Account' },
					}];
				},
			}));
			instantiationService.stub(IAuthenticationMcpAccessService, {
				isAccessAllowedForUrl: (_providerId, _accountName, serverId) => {
					serverIds.push(serverId);
					return allowed;
				},
			});
			instantiationService.stub(IAuthenticationMcpService, { getAccountPreference: () => undefined });
			instantiationService.stub(IAuthenticationMcpUsageService, { addAccountUsage: () => { } });
			instantiationService.stub(IDynamicAuthenticationProviderStorageService, {
				getClientRegistration: async () => ({ clientId: 'docs-client' }),
			});
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(ILabelService, { getHostLabel: () => 'Host' });
			const connection = new class extends mock<IAgentConnection>() {
				override async authenticate(request: { resource: string; scopes?: readonly string[]; token: string }) {
					authenticateRequests.push(request);
					return { authenticated: true };
				}
			}();
			const authenticated = await instantiationService.invokeFunction(autoAuthenticateMcpServer,
				connection, { scheme: 'vscode-agent-host', authority: '' }, 'Docs', {
				resource: {
					resource: 'https://docs.example/mcp',
					authorization_servers: ['https://issuer.example'],
					scopes_supported: ['read', 'write'],
				},
				oauthClient: { clientId: 'docs-client' },
				requiredScopes: ['read'],
			}, mcpAuthenticationTarget);
			results.push({ authenticated, serverIds, sessionRequests, authenticateRequests });
		}
		assert.deepStrictEqual(results, [true, false].map(allowed => ({
			authenticated: allowed,
			serverIds: [agentHostMcpServerId('', 'Docs', 'https://docs.example/mcp')],
			sessionRequests: [{ scopes: ['read'], silent: true }],
			authenticateRequests: allowed ? [{ target: mcpAuthenticationTarget, resource: 'https://docs.example/mcp', scopes: ['read'], token: 'docs-token' }] : [],
		})));
	});

	test('forwards an MCP token for a GitHub MCP step-up challenge that echoes the Copilot Connector scope', async () => {
		// The built-in GitHub MCP server echoes the scopes of the credential it was given plus the one it needs.
		const requiredScopes = ['read:user', 'user:email', 'write:plugin_gateway_connections', 'repo'];
		const sessionRequests: (readonly string[] | undefined)[] = [];
		const authenticateRequests: { resource: string; scopes?: readonly string[]; token: string }[] = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAuthenticationService, createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'github',
			getSessions: async (_providerId, scopes) => {
				sessionRequests.push(scopes);
				return [{ id: 'step-up', scopes: requiredScopes, accessToken: 'step-up-token', account: { id: 'account-id', label: 'Account' } }];
			},
		}));
		instantiationService.stub(IAuthenticationMcpAccessService, { isAccessAllowedForUrl: () => true });
		instantiationService.stub(IAuthenticationMcpService, { getAccountPreference: () => undefined });
		instantiationService.stub(IAuthenticationMcpUsageService, { addAccountUsage: () => { } });
		instantiationService.stub(IDynamicAuthenticationProviderStorageService, {});
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(ILabelService, { getHostLabel: () => 'Host' });
		const connection = new class extends mock<IAgentConnection>() {
			override async authenticate(request: { resource: string; scopes?: readonly string[]; token: string }) {
				authenticateRequests.push({ resource: request.resource, scopes: request.scopes, token: request.token });
				return { authenticated: true };
			}
		}();
		const resource = { resource: 'https://api.githubcopilot.com/mcp/', resource_name: 'GitHub MCP Server', authorization_servers: ['https://github.com/login/oauth'] };
		const authenticated = await instantiationService.invokeFunction(autoAuthenticateMcpServer, connection, { scheme: 'vscode-agent-host', authority: '' }, 'github-mcp-server', {
			resource,
			requiredScopes,
		}, mcpAuthenticationTarget);
		assert.deepStrictEqual({ authenticated, sessionRequests, authenticateRequests }, {
			authenticated: true,
			sessionRequests: [requiredScopes],
			authenticateRequests: [{ resource: resource.resource, scopes: requiredScopes, token: 'step-up-token' }],
		});
	});
});

suite('resolveMcpServerAuthentication', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	for (const { allowInteraction, rootMetadata } of [
		{ allowInteraction: false, rootMetadata: false },
		{ allowInteraction: true, rootMetadata: false },
		{ allowInteraction: false, rootMetadata: true },
		{ allowInteraction: true, rootMetadata: true },
	]) {
		test(`discovers ${rootMetadata ? 'root' : 'legacy'} MCP authentication with interaction ${allowInteraction}`, async () => {
			const resource = 'https://mcp.example.com/v1/mcp';
			const issuer = 'https://mcp.example.com';
			const authenticationResource = rootMetadata ? issuer : resource;
			const metadata = {
				issuer,
				authorization_endpoint: `${issuer}/v1/authorize`,
				token_endpoint: `${issuer}/v1/token`,
				registration_endpoint: `${issuer}/v1/register`,
			};
			const requests: { url: string | undefined; headers: object | undefined }[] = [];
			const providers: { issuer: string; resource: string; metadata: object }[] = [];
			const sessionOptions: IAuthenticationProviderSessionOptions[] = [];
			const forwarded: IAgentHostAuthenticateRequest[] = [];
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IAuthenticationService, createMockAuthService({
				createDynamicAuthenticationProvider: async (server, discovered, protectedResource) => {
					assert.ok(protectedResource);
					providers.push({ issuer: server.toString(true), resource: protectedResource.resource, metadata: discovered });
					return { id: 'provider' };
				},
				getSessions: async (_providerId, _scopes, options) => {
					sessionOptions.push(options);
					return [{ id: 'session', scopes: ['read'], accessToken: 'token', account: { id: 'account', label: 'Account' } }];
				},
			}));
			instantiationService.stub(IAuthenticationMcpAccessService, {
				isAccessAllowedForUrl: () => true,
			});
			instantiationService.stub(IAuthenticationMcpService, {
				getAccountPreference: () => undefined,
			});
			instantiationService.stub(IAuthenticationMcpUsageService, { addAccountUsage: () => { } });
			instantiationService.stub(IDynamicAuthenticationProviderStorageService, {
				getClientRegistration: async () => ({ clientId: 'persisted-client', clientSecret: 'secret' }),
			});
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(IAgentHostMcpOAuthMetadataService, new AgentHostMcpOAuthMetadataService(new class extends mock<IRequestService>() {
				override async request(options: Parameters<IRequestService['request']>[0]) {
					requests.push({ url: options.url, headers: options.headers });
					const body = rootMetadata && options.url === `${issuer}/.well-known/oauth-protected-resource`
						? { resource: issuer, authorization_servers: [issuer] }
						: options.url === `${issuer}/.well-known/oauth-authorization-server` ? metadata : undefined;
					return {
						res: { headers: {}, statusCode: body ? 200 : 404 },
						stream: bufferToStream(VSBuffer.fromString(body ? JSON.stringify(body) : '')),
					};
				}
			}()));

			const result = await instantiationService.invokeFunction(resolveMcpServerAuthentication, { resource, resource_name: 'Legacy' }, {
				allowInteraction,
				logPrefix: '[Test]',
				target: mcpAuthenticationTarget,
				mcpServerId: 'legacy',
				mcpServerName: 'Legacy',
				mcpServerUrl: resource,
				scopes: ['read'],
				authenticate: async request => { forwarded.push(request); },
			});

			assert.deepStrictEqual({ result, requests, providers, sessionOptions, forwarded }, {
				result: true,
				requests: [
					`${issuer}/.well-known/oauth-protected-resource/v1/mcp`,
					`${issuer}/.well-known/oauth-protected-resource`,
					`${issuer}/.well-known/oauth-authorization-server`,
				].map(url => ({ url, headers: { Accept: 'application/json' } })),
				providers: [{ issuer: `${issuer}/`, resource: authenticationResource, metadata }],
				sessionOptions: [{ authorizationServer: URI.parse(issuer), resource: authenticationResource, silent: !allowInteraction }],
				forwarded: [{ target: mcpAuthenticationTarget, resource, scopes: ['read'], token: 'token' }],
			});
		});
	}

	for (const allowInteraction of [false, true]) {
		test(`protected resource discovery failures ${allowInteraction ? 'propagate interactively' : 'stay silent'} without forwarding a token`, async () => {
			const warnings: string[] = [];
			const forwarded: IAgentHostAuthenticateRequest[] = [];
			const failure = new Error('Invalid protected resource metadata');
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IAuthenticationService, createMockAuthService({}));
			instantiationService.stub(IAuthenticationMcpAccessService, {});
			instantiationService.stub(IAuthenticationMcpService, {});
			instantiationService.stub(IAuthenticationMcpUsageService, {});
			instantiationService.stub(IDynamicAuthenticationProviderStorageService, {});
			instantiationService.stub(IAgentHostMcpOAuthMetadataService, {
				resolveResource: async () => { throw failure; },
			});
			instantiationService.stub(ILogService, new class extends NullLogService {
				override warn(message: string): void { warnings.push(message); }
			}());
			const operation = instantiationService.invokeFunction(resolveMcpServerAuthentication, { resource: 'https://mcp.example/v1/mcp' }, {
				allowInteraction,
				logPrefix: '[Test]',
				target: undefined,
				mcpServerId: 'server',
				mcpServerName: 'Server',
				mcpServerUrl: 'https://mcp.example/v1/mcp',
				scopes: [],
				authenticate: async request => { forwarded.push(request); },
			});
			if (allowInteraction) {
				await assert.rejects(operation, error => error === failure);
			} else {
				assert.strictEqual(await operation, false);
			}
			assert.deepStrictEqual({ warnings, forwarded }, {
				warnings: ['[Test] Failed to discover MCP authentication for Server'],
				forwarded: [],
			});
		});
	}

	for (const stage of ['metadata', 'provider']) {
		for (const { allowInteraction, fallback, cancelled } of [
			{ allowInteraction: false, fallback: 'none', cancelled: false },
			{ allowInteraction: true, fallback: 'none', cancelled: false },
			{ allowInteraction: false, fallback: 'succeeds', cancelled: false },
			{ allowInteraction: true, fallback: 'succeeds', cancelled: false },
			{ allowInteraction: true, fallback: 'fails', cancelled: false },
			{ allowInteraction: true, fallback: 'succeeds', cancelled: true },
		]) {
			test(`${stage} failure with interaction ${allowInteraction}, fallback ${fallback} and cancellation ${cancelled}`, async () => {
				const firstIssuer = 'https://first.example/';
				const secondIssuer = 'https://second.example/';
				const failure = cancelled ? new CancellationError() : new Error(`${stage} failed`);
				const fallbackFailure = new Error(`Fallback ${stage} failed`);
				const metadataRequests: string[] = [];
				const forwarded: IAgentHostAuthenticateRequest[] = [];
				const instantiationService = disposables.add(new TestInstantiationService());
				instantiationService.stub(IAuthenticationService, createMockAuthService({
					createDynamicAuthenticationProvider: async authorizationServer => {
						if (stage === 'provider' && (authorizationServer.toString(true) === firstIssuer || fallback === 'fails')) {
							throw authorizationServer.toString(true) === firstIssuer ? failure : fallbackFailure;
						}
						return { id: 'provider' };
					},
					getSessions: async () => [{ id: 'session', scopes: [], accessToken: 'token', account: { id: 'account', label: 'Account' } }],
				}));
				instantiationService.stub(IAuthenticationMcpAccessService, { isAccessAllowedForUrl: () => true });
				instantiationService.stub(IAuthenticationMcpService, { getAccountPreference: () => undefined });
				instantiationService.stub(IAuthenticationMcpUsageService, { addAccountUsage: () => { } });
				instantiationService.stub(IDynamicAuthenticationProviderStorageService, { getClientRegistration: async () => ({ clientId: 'persisted-client' }) });
				instantiationService.stub(ILogService, new NullLogService());

				const operation = instantiationService.invokeFunction(resolveMcpServerAuthentication, {
					resource: 'https://mcp.example.com',
					authorization_servers: fallback === 'none' ? [firstIssuer] : [firstIssuer, secondIssuer],
				}, {
					allowInteraction,
					logPrefix: '[Test]',
					target: mcpAuthenticationTarget,
					mcpServerId: 'server',
					mcpServerName: 'Server',
					mcpServerUrl: 'https://mcp.example.com',
					scopes: [],
					authorizationServerMetadataFetcher: async authorizationServer => {
						metadataRequests.push(authorizationServer);
						if (stage === 'metadata' && (authorizationServer === firstIssuer || fallback === 'fails')) {
							throw authorizationServer === firstIssuer ? failure : fallbackFailure;
						}
						return { metadata: { issuer: authorizationServer, response_types_supported: ['code'] }, discoveryUrl: `${authorizationServer}.well-known/oauth-authorization-server`, errors: [] };
					},
					authenticate: async request => { forwarded.push(request); },
				});
				if (allowInteraction && (cancelled || fallback !== 'succeeds')) {
					await assert.rejects(operation, error => error === (fallback === 'fails' ? fallbackFailure : failure));
				} else {
					assert.strictEqual(await operation, fallback === 'succeeds');
				}

				assert.deepStrictEqual({ metadataRequests, forwarded }, {
					metadataRequests: fallback === 'none' || cancelled ? [firstIssuer] : [firstIssuer, secondIssuer],
					forwarded: fallback === 'succeeds' && !cancelled ? [{ target: mcpAuthenticationTarget, resource: 'https://mcp.example.com', scopes: [], token: 'token' }] : [],
				});
			});
		}
	}

	test('preserves OAuth context when selecting an account', async () => {
		const authorizationServer = URI.parse('https://issuer.example/tenant');
		const resource = 'https://resource.example/mcp';
		const oauthClient = { clientId: 'client-a', clientSecret: 'client-secret' };
		const session: AuthenticationSession = {
			id: 'session', accessToken: 'token', account: { id: 'account', label: 'Account' }, scopes: ['read']
		};
		const selections: (IAuthenticationProviderSessionOptions | undefined)[] = [];
		const authService = createMockAuthService({
			isDynamicAuthenticationProvider: () => true,
			getSessions: async () => [session],
			getProvider: () => new class extends mock<IAuthenticationProvider>() {
				override readonly supportsMultipleAccounts = true;
			}(),
		});
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAuthenticationService, authService);
		instantiationService.stub(IAuthenticationMcpAccessService, {
			isAccessAllowedForUrl: () => false,
			updateAllowedMcpServers: () => { },
		});
		instantiationService.stub(IAuthenticationMcpService, {
			getAccountPreference: () => undefined,
			updateAccountPreference: () => { },
			selectSession: async (_providerId, _serverId, _serverName, _scopes, _sessions, options) => {
				selections.push(options);
				return session;
			},
		});
		instantiationService.stub(IAuthenticationMcpUsageService, { addAccountUsage: () => { } });
		instantiationService.stub(IDynamicAuthenticationProviderStorageService, {
			getClientRegistration: async () => oauthClient,
		});
		instantiationService.stub(ILogService, new NullLogService());

		const authenticated = await instantiationService.invokeFunction(resolveMcpServerAuthentication, {
			resource,
			authorization_servers: [authorizationServer.toString(true)],
		}, {
			allowInteraction: true,
			logPrefix: '[Test]',
			target: mcpAuthenticationTarget,
			mcpServerId: 'server',
			mcpServerName: 'Server',
			mcpServerUrl: resource,
			oauthClient,
			scopes: ['read'],
			authenticate: async () => { },
		});

		assert.deepStrictEqual({ authenticated, selections }, {
			authenticated: true,
			selections: [{ authorizationServer, resource, ...oauthClient }]
		});
	});

	test('uses challenge scopes without replacing the protected resource scope catalog', async () => {
		const requestedScopes: (readonly string[] | undefined)[] = [];
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => {
				requestedScopes.push(scopes);
				return Promise.resolve([]);
			},
		});
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAuthenticationService, authService);
		instantiationService.stub(IAuthenticationMcpAccessService, {});
		instantiationService.stub(IAuthenticationMcpService, {
			getAccountPreference: () => undefined,
		});
		instantiationService.stub(IAuthenticationMcpUsageService, {});
		instantiationService.stub(IDynamicAuthenticationProviderStorageService, {});
		instantiationService.stub(ILogService, new NullLogService());

		const result = await instantiationService.invokeFunction(resolveMcpServerAuthentication, {
			resource: 'https://mcp.example.com',
			authorization_servers: ['https://auth.example.com'],
			scopes_supported: ['repo', 'read:org', 'notifications'],
		}, {
			allowInteraction: false,
			logPrefix: '[AgentHost]',
			target: mcpAuthenticationTarget,
			mcpServerId: 'server-id',
			mcpServerName: 'Example',
			mcpServerUrl: 'https://mcp.example.com',
			scopes: ['notifications'],
			authenticate: async () => { },
		});

		assert.deepStrictEqual({ result, requestedScopes }, {
			result: false,
			requestedScopes: [['notifications']],
		});
	});

	test('uses supported scopes when the challenge does not specify scopes', async () => {
		const requestedScopes: (readonly string[])[] = [];
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => {
				requestedScopes.push(scopes ?? []);
				return Promise.resolve([]);
			},
		});
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAuthenticationService, authService);
		instantiationService.stub(IAuthenticationMcpAccessService, {});
		instantiationService.stub(IAuthenticationMcpService, {
			getAccountPreference: () => undefined,
		});
		instantiationService.stub(IAuthenticationMcpUsageService, {});
		instantiationService.stub(IDynamicAuthenticationProviderStorageService, {});
		instantiationService.stub(ILogService, new NullLogService());

		const result = await instantiationService.invokeFunction(resolveMcpServerAuthentication, {
			resource: 'https://mcp.slack.com',
			resource_name: 'Slack API',
			authorization_servers: ['https://mcp.slack.com'],
			scopes_supported: ['search:read.public', 'chat:write'],
		}, {
			allowInteraction: false,
			logPrefix: '[AgentHost]',
			target: mcpAuthenticationTarget,
			mcpServerId: 'slack',
			mcpServerName: 'Slack',
			mcpServerUrl: 'https://mcp.slack.com',
			scopes: [],
			authenticate: async () => { },
		});

		assert.deepStrictEqual({ result, requestedScopes }, {
			result: false,
			requestedScopes: [['search:read.public', 'chat:write']],
		});
	});

	test('does not eagerly request GitHub MCP supported scopes', async () => {
		const requestedScopes: (readonly string[])[] = [];
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => {
				requestedScopes.push(scopes ?? []);
				return Promise.resolve([]);
			},
		});
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAuthenticationService, authService);
		instantiationService.stub(IAuthenticationMcpAccessService, {});
		instantiationService.stub(IAuthenticationMcpService, {
			getAccountPreference: () => undefined,
		});
		instantiationService.stub(IAuthenticationMcpUsageService, {});
		instantiationService.stub(IDynamicAuthenticationProviderStorageService, {});
		instantiationService.stub(ILogService, new NullLogService());

		const result = await instantiationService.invokeFunction(resolveMcpServerAuthentication, {
			resource: 'https://api.githubcopilot.com/mcp',
			resource_name: 'GitHub MCP Server',
			authorization_servers: ['https://github.com/login/oauth'],
			scopes_supported: ['repo', 'notifications'],
		}, {
			allowInteraction: false,
			logPrefix: '[AgentHost]',
			target: mcpAuthenticationTarget,
			mcpServerId: 'github',
			mcpServerName: 'GitHub',
			mcpServerUrl: 'https://api.githubcopilot.com/mcp',
			scopes: [],
			authenticate: async () => { },
		});

		assert.deepStrictEqual({ result, requestedScopes }, {
			result: false,
			requestedScopes: [[]],
		});
	});

	test('does not create a dynamic provider silently without a persisted registration', async () => {
		const warnings: string[] = [];
		const providerCreations: string[] = [];
		const metadataRequests: string[] = [];
		const logService = new class extends NullLogService {
			override warn(message: string): void {
				warnings.push(message);
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAuthenticationService, createMockAuthService({
			createDynamicAuthenticationProvider: async authorizationServer => {
				providerCreations.push(authorizationServer.toString(true));
				return undefined;
			},
		}));
		instantiationService.stub(IAuthenticationMcpAccessService, {});
		instantiationService.stub(IAuthenticationMcpService, {
			getAccountPreference: () => undefined,
		});
		instantiationService.stub(IAuthenticationMcpUsageService, {});
		instantiationService.stub(IDynamicAuthenticationProviderStorageService, {
			getClientRegistration: () => Promise.resolve(undefined),
		});
		instantiationService.stub(ILogService, logService);

		const result = await instantiationService.invokeFunction(resolveMcpServerAuthentication, {
			resource: 'https://mcp.example.com',
			authorization_servers: ['https://auth.example.com'],
		}, {
			allowInteraction: false,
			logPrefix: '[AgentHost]',
			target: mcpAuthenticationTarget,
			mcpServerId: 'server-id',
			mcpServerName: 'Example',
			mcpServerUrl: 'https://mcp.example.com',
			scopes: [],
			authorizationServerMetadataFetcher: async authorizationServer => {
				metadataRequests.push(authorizationServer);
				throw new Error('Unexpected metadata request');
			},
			authenticate: async () => { },
		});

		assert.deepStrictEqual({ result, warnings, metadataRequests, providerCreations }, {
			result: false,
			warnings: [],
			metadataRequests: [],
			providerCreations: [],
		});
	});

	test('fetches authorization server metadata through the request service', async () => {
		const requestedUrls: string[] = [];
		const providerCreations: string[] = [];
		const warnings: string[] = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAuthenticationService, createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve(undefined),
			createDynamicAuthenticationProvider: async (authorizationServer, metadata) => {
				providerCreations.push(`${authorizationServer.toString(true)} ${metadata.issuer}`);
				return { id: 'avalara' };
			},
			getSessions: () => Promise.resolve([]),
		}));
		instantiationService.stub(IAuthenticationMcpAccessService, {});
		instantiationService.stub(IAuthenticationMcpService, {
			getAccountPreference: () => undefined,
		});
		instantiationService.stub(IAuthenticationMcpUsageService, {});
		instantiationService.stub(IDynamicAuthenticationProviderStorageService, {
			getClientRegistration: () => Promise.resolve({ clientId: 'avalara-client' }),
		});
		instantiationService.stub(ILogService, new class extends NullLogService {
			override warn(message: string, error?: Error): void {
				warnings.push(`${message}: ${error?.message}`);
			}
		}());
		const requestService = new class extends mock<IRequestService>() {
			override async request(options: Parameters<IRequestService['request']>[0]) {
				assert.ok(options.url);
				requestedUrls.push(options.url);
				const metadata = options.url.endsWith('/.well-known/openid-configuration')
					? JSON.stringify({
						issuer: 'https://identity.avalara.com',
						authorization_endpoint: 'https://identity.avalara.com/connect/authorize',
						token_endpoint: 'https://identity.avalara.com/connect/token',
					})
					: '';
				return {
					res: { headers: {}, statusCode: metadata ? 200 : 404 },
					stream: bufferToStream(VSBuffer.fromString(metadata)),
				};
			}
		}();
		instantiationService.stub(IAgentHostMcpOAuthMetadataService, new AgentHostMcpOAuthMetadataService(requestService));

		const result = await instantiationService.invokeFunction(resolveMcpServerAuthentication, {
			resource: 'https://mcp.avalara.com/elr',
			authorization_servers: ['https://identity.avalara.com/'],
		}, {
			allowInteraction: false,
			logPrefix: '[AgentHost]',
			target: mcpAuthenticationTarget,
			mcpServerId: 'avalara',
			mcpServerName: 'Avalara',
			mcpServerUrl: 'https://mcp.avalara.com/elr',
			scopes: [],
			authenticate: async () => { },
		});

		assert.deepStrictEqual({ result, requestedUrls, providerCreations, warnings }, {
			result: false,
			requestedUrls: [
				'https://identity.avalara.com/.well-known/oauth-authorization-server',
				'https://identity.avalara.com/.well-known/openid-configuration',
			],
			providerCreations: ['https://identity.avalara.com/ https://identity.avalara.com'],
			warnings: [],
		});
	});

	test('restores a persisted dynamically registered provider without user interaction', async () => {
		const dynamicProviderId = 'https://mcp.notion.com/ https://mcp.notion.com/mcp';
		const providerCreations: { clientId: string | undefined; clientSecret: string | undefined }[] = [];
		const sessionRequests: { silent: boolean | undefined }[] = [];
		const authenticateRequests: { resource: string; scopes?: readonly string[]; token: string }[] = [];
		const authService = createMockAuthService({
			createDynamicAuthenticationProvider: async (_authorizationServer, _metadata, _resource, clientId, clientSecret) => {
				providerCreations.push({ clientId, clientSecret });
				return { id: dynamicProviderId };
			},
			getSessions: (_providerId, _scopes, options) => {
				sessionRequests.push({ silent: options.silent });
				return Promise.resolve([{
					id: 'notion-session',
					scopes: [],
					accessToken: 'notion-token',
					account: { id: 'account-id', label: 'Notion Account' },
				}]);
			},
		});
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAuthenticationService, authService);
		instantiationService.stub(IAuthenticationMcpAccessService, {
			isAccessAllowedForUrl: () => true,
		});
		instantiationService.stub(IAuthenticationMcpService, {
			getAccountPreference: () => 'Notion Account',
		});
		instantiationService.stub(IAuthenticationMcpUsageService, {
			addAccountUsage: () => { },
		});
		instantiationService.stub(IDynamicAuthenticationProviderStorageService, {
			getClientRegistration: () => Promise.resolve({ clientId: 'notion-client-id', clientSecret: 'notion-client-secret' }),
		});
		instantiationService.stub(ILogService, new NullLogService());

		const result = await instantiationService.invokeFunction(resolveMcpServerAuthentication, {
			resource: 'https://mcp.notion.com/mcp',
			authorization_servers: ['https://mcp.notion.com'],
		}, {
			allowInteraction: false,
			logPrefix: '[AgentHost]',
			target: mcpAuthenticationTarget,
			mcpServerId: 'notion',
			mcpServerName: 'notion',
			mcpServerUrl: 'https://mcp.notion.com/mcp',
			scopes: [],
			authorizationServerMetadataFetcher: async authorizationServer => ({
				metadata: {
					issuer: authorizationServer,
					response_types_supported: ['code'],
				},
				discoveryUrl: `${authorizationServer}/.well-known/oauth-authorization-server`,
				errors: [],
			}),
			authenticate: async request => {
				authenticateRequests.push(request);
			},
		});

		assert.deepStrictEqual({ result, providerCreations, sessionRequests, authenticateRequests }, {
			result: true,
			providerCreations: [{ clientId: 'notion-client-id', clientSecret: 'notion-client-secret' }],
			sessionRequests: [{ silent: true }],
			authenticateRequests: [{
				target: mcpAuthenticationTarget,
				resource: 'https://mcp.notion.com/mcp',
				scopes: [],
				token: 'notion-token',
			}],
		});
	});

	test('serializes authentication for the same OAuth client with distinct host-advertised targets', async () => {
		const dynamicProviderId = 'https://mcp.example.com/ https://mcp.example.com/resource client:shared-client';
		const firstSessionStarted = new DeferredPromise<void>();
		const firstSessionGate = new DeferredPromise<void>();
		const providerCreations: string[] = [];
		const sessionRequests: string[] = [];
		const authenticateRequests: IAgentHostAuthenticateRequest[] = [];
		let activeClient: string | undefined;
		let providerActive = false;
		const authService = createMockAuthService({
			isDynamicAuthenticationProvider: providerId => providerId === dynamicProviderId && providerActive,
			createDynamicAuthenticationProvider: async (_authorizationServer, _metadata, _resource, clientId) => {
				activeClient = clientId;
				providerActive = true;
				providerCreations.push(clientId ?? '');
				return { id: dynamicProviderId };
			},
			unregisterAuthenticationProvider: () => {
				providerActive = false;
			},
			getSessions: async () => {
				const clientId = activeClient ?? '';
				sessionRequests.push(clientId);
				if (sessionRequests.length === 1) {
					firstSessionStarted.complete();
					await firstSessionGate.p;
				}
				return [{
					id: `${clientId}-session`,
					scopes: [],
					accessToken: `${clientId}-token`,
					account: { id: 'account-id', label: 'MCP Account' },
				}];
			},
		});
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAuthenticationService, authService);
		instantiationService.stub(IAuthenticationMcpAccessService, {
			isAccessAllowedForUrl: () => true,
		});
		instantiationService.stub(IAuthenticationMcpService, {
			getAccountPreference: () => 'MCP Account',
		});
		instantiationService.stub(IAuthenticationMcpUsageService, {
			addAccountUsage: () => { },
		});
		instantiationService.stub(IDynamicAuthenticationProviderStorageService, {
			getClientRegistration: providerId => Promise.resolve(providerId === dynamicProviderId && activeClient ? { clientId: activeClient } : undefined),
			removeDynamicProvider: async () => {
				activeClient = undefined;
			},
		});
		instantiationService.stub(ILogService, new NullLogService());
		const protectedResource = {
			resource: 'https://mcp.example.com/resource',
			authorization_servers: ['https://mcp.example.com'],
		};
		const options = (clientId: string) => ({
			allowInteraction: true,
			logPrefix: '[AgentHost]',
			target: { ...mcpAuthenticationTarget, customizationId: `opaque/${clientId}/server` },
			mcpServerId: clientId,
			mcpServerName: 'Example',
			mcpServerUrl: 'https://mcp.example.com/resource',
			oauthClient: { clientId: 'shared-client' },
			scopes: [],
			authorizationServerMetadataFetcher: async (authorizationServer: string) => ({
				metadata: {
					issuer: authorizationServer,
					response_types_supported: ['code'],
				},
				discoveryUrl: `${authorizationServer}/.well-known/oauth-authorization-server`,
				errors: [],
			}),
			authenticate: async (request: IAgentHostAuthenticateRequest) => {
				authenticateRequests.push(request);
			},
		});

		const first = instantiationService.invokeFunction(resolveMcpServerAuthentication, protectedResource, options('first-client'));
		const second = instantiationService.invokeFunction(resolveMcpServerAuthentication, protectedResource, options('second-client'));
		await firstSessionStarted.p;
		const beforeResolution = {
			providerCreations: [...providerCreations],
			sessionRequests: [...sessionRequests],
		};
		firstSessionGate.complete();
		const results = await Promise.all([first, second]);

		assert.deepStrictEqual({
			beforeResolution,
			results,
			providerCreations,
			sessionRequests,
			authenticateRequests,
		}, {
			beforeResolution: {
				providerCreations: ['shared-client'],
				sessionRequests: ['shared-client'],
			},
			results: [true, true],
			providerCreations: ['shared-client'],
			sessionRequests: ['shared-client', 'shared-client'],
			authenticateRequests: ['first-client', 'second-client'].map(clientId => ({
				target: { ...mcpAuthenticationTarget, customizationId: `opaque/${clientId}/server` },
				resource: protectedResource.resource,
				scopes: [],
				token: 'shared-client-token',
			})),
		});
	});

	for (const legacyRegistration of ['none', 'matching', 'different-secret']) {
		test(`isolates static OAuth clients sharing a resource with ${legacyRegistration} legacy registration`, async () => {
			const useLegacyProvider = legacyRegistration === 'matching';
			const legacyProviderId = 'https://mcp.slack.com/ https://mcp.slack.com';
			const firstProviderId = useLegacyProvider ? legacyProviderId : `${legacyProviderId} client:github-slack-client`;
			const secondProviderId = `${legacyProviderId} client:slack-client`;
			const registrations = new Map<string, { clientId: string; clientSecret?: string }>();
			const activeProviders = new Set<string>();
			if (legacyRegistration !== 'none') {
				registrations.set(legacyProviderId, { clientId: 'github-slack-client', clientSecret: legacyRegistration === 'matching' ? 'configured-secret' : 'previous-secret' });
				activeProviders.add(legacyProviderId);
			}
			const providerCreations: string[] = [];
			const sessionRequests: { providerId: string; silent: boolean }[] = [];
			const removedProviders: string[] = [];
			const authenticateRequests: IAgentHostAuthenticateRequest[] = [];
			const authService = createMockAuthService({
				isDynamicAuthenticationProvider: providerId => activeProviders.has(providerId),
				createDynamicAuthenticationProvider: async (_authorizationServer, _metadata, _resource, clientId, clientSecret, providerId) => {
					assert.ok(providerId && clientId);
					providerCreations.push(providerId);
					registrations.set(providerId, { clientId, clientSecret });
					activeProviders.add(providerId);
					return { id: providerId };
				},
				unregisterAuthenticationProvider: providerId => {
					removedProviders.push(providerId);
					activeProviders.delete(providerId);
				},
				getSessions: async (providerId, _scopes, options) => {
					sessionRequests.push({ providerId, silent: options.silent });
					const clientId = activeProviders.has(providerId) ? registrations.get(providerId)?.clientId : undefined;
					return clientId ? [{
						id: `${clientId}-session`,
						scopes: [],
						accessToken: `${clientId}-token`,
						account: { id: 'account-id', label: 'Slack Account' },
					}] : [];
				},
			});
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IAuthenticationService, authService);
			instantiationService.stub(IAuthenticationMcpAccessService, { isAccessAllowedForUrl: () => true });
			instantiationService.stub(IAuthenticationMcpService, { getAccountPreference: () => 'Slack Account' });
			instantiationService.stub(IAuthenticationMcpUsageService, { addAccountUsage: () => { } });
			instantiationService.stub(IDynamicAuthenticationProviderStorageService, {
				getClientRegistration: providerId => Promise.resolve(registrations.get(providerId)),
				removeDynamicProvider: async providerId => {
					removedProviders.push(providerId);
					registrations.delete(providerId);
				},
			});
			instantiationService.stub(ILogService, new NullLogService());
			const protectedResource = {
				resource: 'https://mcp.slack.com',
				authorization_servers: ['https://mcp.slack.com'],
			};
			const authenticate = (serverName: string, clientId: string, allowInteraction: boolean) => instantiationService.invokeFunction(resolveMcpServerAuthentication, protectedResource, {
				allowInteraction,
				logPrefix: '[AgentHost]',
				target: { ...mcpAuthenticationTarget, customizationId: `opaque/${serverName}/server` },
				mcpServerId: serverName,
				mcpServerName: serverName,
				mcpServerUrl: protectedResource.resource,
				oauthClient: { clientId, clientSecret: clientId === 'github-slack-client' ? 'configured-secret' : undefined },
				scopes: [],
				authorizationServerMetadataFetcher: async authorizationServer => ({
					metadata: { issuer: authorizationServer, response_types_supported: ['code'] },
					discoveryUrl: `${authorizationServer}/.well-known/oauth-authorization-server`,
					errors: [],
				}),
				authenticate: async request => { authenticateRequests.push(request); },
			});

			const results = [
				await authenticate('github-slack', 'github-slack-client', true),
				await authenticate('slack', 'slack-client', true),
				await authenticate('github-slack', 'github-slack-client', false),
			];
			activeProviders.clear();
			results.push(await authenticate('github-slack', 'github-slack-client', false));
			results.push(await authenticate('slack', 'slack-client', false));

			assert.deepStrictEqual({ results, providerCreations, sessionRequests, removedProviders, authenticateRequests, registeredProviders: [...registrations.keys()] }, {
				results: [true, true, true, true, true],
				providerCreations: useLegacyProvider
					? [secondProviderId, firstProviderId, secondProviderId]
					: [firstProviderId, secondProviderId, firstProviderId, secondProviderId],
				sessionRequests: [
					{ providerId: firstProviderId, silent: false },
					{ providerId: secondProviderId, silent: false },
					{ providerId: firstProviderId, silent: true },
					{ providerId: firstProviderId, silent: true },
					{ providerId: secondProviderId, silent: true },
				],
				removedProviders: [],
				authenticateRequests: ['github-slack', 'slack', 'github-slack', 'github-slack', 'slack'].map(serverName => ({
					target: { ...mcpAuthenticationTarget, customizationId: `opaque/${serverName}/server` },
					resource: protectedResource.resource,
					scopes: [],
					token: `${serverName === 'github-slack' ? 'github-slack-client' : 'slack-client'}-token`,
				})),
				registeredProviders: legacyRegistration === 'different-secret' ? [legacyProviderId, firstProviderId, secondProviderId] : [firstProviderId, secondProviderId],
			});
		});
	}

	test('restores a persisted configured provider without user interaction', async () => {
		const dynamicProviderId = 'https://mcp.slack.com/ https://mcp.slack.com';
		const providerCreations: string[] = [];
		const authenticateRequests: { resource: string; scopes?: readonly string[]; token: string }[] = [];
		let isProviderActive = false;
		const authService = createMockAuthService({
			isDynamicAuthenticationProvider: providerId => providerId === dynamicProviderId && isProviderActive,
			createDynamicAuthenticationProvider: async (_authorizationServer, _metadata, _resource, clientId) => {
				providerCreations.push(clientId ?? '');
				isProviderActive = true;
				return { id: dynamicProviderId };
			},
			getSessions: () => Promise.resolve([{
				id: 'slack-session',
				scopes: ['search:read.public'],
				accessToken: 'slack-token',
				account: { id: 'account-id', label: 'Slack Account' },
			}]),
		});
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAuthenticationService, authService);
		instantiationService.stub(IAuthenticationMcpAccessService, {
			isAccessAllowedForUrl: () => true,
		});
		instantiationService.stub(IAuthenticationMcpService, {
			getAccountPreference: () => 'Slack Account',
		});
		instantiationService.stub(IAuthenticationMcpUsageService, {
			addAccountUsage: () => { },
		});
		instantiationService.stub(IDynamicAuthenticationProviderStorageService, {
			getClientRegistration: () => Promise.resolve({ clientId: 'slack-client-id' }),
		});
		instantiationService.stub(ILogService, new NullLogService());

		const result = await instantiationService.invokeFunction(resolveMcpServerAuthentication, {
			resource: 'https://mcp.slack.com',
			authorization_servers: ['https://mcp.slack.com'],
			scopes_supported: ['search:read.public'],
		}, {
			allowInteraction: false,
			logPrefix: '[AgentHost]',
			target: mcpAuthenticationTarget,
			mcpServerId: 'slack',
			mcpServerName: 'Slack',
			mcpServerUrl: 'https://mcp.slack.com',
			oauthClient: { clientId: 'slack-client-id' },
			scopes: [],
			authorizationServerMetadataFetcher: async authorizationServer => ({
				metadata: {
					issuer: authorizationServer,
					response_types_supported: ['code'],
				},
				discoveryUrl: `${authorizationServer}/.well-known/oauth-authorization-server`,
				errors: [],
			}),
			authenticate: async request => {
				authenticateRequests.push(request);
			},
		});

		assert.deepStrictEqual({ result, providerCreations, authenticateRequests }, {
			result: true,
			providerCreations: ['slack-client-id'],
			authenticateRequests: [{
				target: mcpAuthenticationTarget,
				resource: 'https://mcp.slack.com',
				scopes: ['search:read.public'],
				token: 'slack-token',
			}],
		});
	});

	test('keeps configured public and confidential clients separate when a client secret changes', async () => {
		const dynamicProviderId = 'https://mcp.slack.com/ https://mcp.slack.com';
		const providerCreations: { authorizationServer: string; resource: string | undefined; clientId: string | undefined; clientSecret: string | undefined; providerId: string | undefined }[] = [];
		const sessionRequests: { clientId: string | undefined; clientSecret: string | undefined }[] = [];
		const sessionCreations: { clientId: string | undefined; clientSecret: string | undefined }[] = [];
		const authenticateRequests: { resource: string; scopes?: readonly string[]; token: string }[] = [];
		const removedProviders: string[] = [];
		const registeredClients = new Map<string, { clientId?: string; clientSecret?: string }>();
		let getSessionsCall = 0;
		const provider: IAuthenticationProvider = {
			id: dynamicProviderId,
			label: 'Slack',
			supportsMultipleAccounts: false,
			onDidChangeSessions: Event.None,
			getSessions: () => Promise.reject(new Error('Unexpected provider getSessions call')),
			createSession: () => Promise.reject(new Error('Unexpected provider createSession call')),
			removeSession: () => Promise.reject(new Error('Unexpected provider removeSession call')),
		};
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.reject(new Error('Configured clients must not use a built-in provider')),
			getSessions: (_providerId, _scopes, options) => {
				sessionRequests.push({ clientId: options.clientId, clientSecret: options.clientSecret });
				getSessionsCall++;
				return Promise.resolve(getSessionsCall === 1 ? [{
					scopes: ['search:read.public'],
					accessToken: 'public-token',
					account: { id: 'account-id', label: 'Slack Account' },
				}] : []);
			},
			createSession: (_providerId, _scopes, options) => {
				sessionCreations.push({ clientId: options.clientId, clientSecret: options.clientSecret });
				return Promise.resolve({
					id: 'confidential-session',
					accessToken: 'confidential-token',
					account: { id: 'account-id', label: 'Slack Account' },
					scopes: ['search:read.public'],
				});
			},
			createDynamicAuthenticationProvider: async (authorizationServer, _metadata, resource, clientId, clientSecret, providerId) => {
				providerCreations.push({
					authorizationServer: authorizationServer.toString(true),
					resource: resource?.resource,
					clientId,
					clientSecret,
					providerId,
				});
				const id = providerId ?? dynamicProviderId;
				registeredClients.set(id, { clientId, clientSecret });
				return { id };
			},
			getProvider: () => provider,
			isDynamicAuthenticationProvider: providerId => registeredClients.has(providerId),
			unregisterAuthenticationProvider: providerId => {
				removedProviders.push(providerId);
				registeredClients.delete(providerId);
			},
		});
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAuthenticationService, authService);
		instantiationService.stub(IAuthenticationMcpAccessService, {
			isAccessAllowedForUrl: () => true,
			updateAllowedMcpServers: () => { },
		});
		instantiationService.stub(IAuthenticationMcpService, {
			getAccountPreference: () => 'Slack Account',
			updateAccountPreference: () => { },
		});
		instantiationService.stub(IAuthenticationMcpUsageService, {
			addAccountUsage: () => { },
		});
		instantiationService.stub(IDynamicAuthenticationProviderStorageService, {
			getClientRegistration: providerId => Promise.resolve(registeredClients.get(providerId)),
			removeDynamicProvider: async providerId => {
				removedProviders.push(providerId);
			},
		});
		instantiationService.stub(ILogService, new NullLogService());

		const results: boolean[] = [];
		for (const oauthClient of [
			{ clientId: 'public-client-id' },
			{ clientId: 'confidential-client-id', clientSecret: 'confidential-client-secret' },
			{ clientId: 'confidential-client-id', clientSecret: 'updated-secret' },
		]) {
			results.push(await instantiationService.invokeFunction(resolveMcpServerAuthentication, {
				resource: 'https://mcp.slack.com',
				authorization_servers: ['https://mcp.slack.com'],
				scopes_supported: ['search:read.public'],
			}, {
				allowInteraction: true,
				logPrefix: '[AgentHost]',
				target: mcpAuthenticationTarget,
				mcpServerId: 'slack',
				mcpServerName: 'Slack',
				mcpServerUrl: 'https://mcp.slack.com',
				oauthClient,
				scopes: ['search:read.public'],
				authorizationServerMetadataFetcher: async authorizationServer => ({
					metadata: {
						issuer: authorizationServer,
						response_types_supported: ['code'],
					},
					discoveryUrl: `${authorizationServer}/.well-known/oauth-authorization-server`,
					errors: [],
				}),
				authenticate: async request => {
					authenticateRequests.push(request);
				},
			}));
		}

		assert.deepStrictEqual({
			results,
			providerCreations,
			sessionRequests,
			sessionCreations,
			authenticateRequests,
			removedProviders,
		}, {
			results: [true, true, true],
			providerCreations: [
				{
					authorizationServer: 'https://mcp.slack.com/',
					resource: 'https://mcp.slack.com',
					clientId: 'public-client-id',
					clientSecret: undefined,
					providerId: `${dynamicProviderId} client:public-client-id`,
				},
				{
					authorizationServer: 'https://mcp.slack.com/',
					resource: 'https://mcp.slack.com',
					clientId: 'confidential-client-id',
					clientSecret: 'confidential-client-secret',
					providerId: `${dynamicProviderId} client:confidential-client-id`,
				},
				{
					authorizationServer: 'https://mcp.slack.com/',
					resource: 'https://mcp.slack.com',
					clientId: 'confidential-client-id',
					clientSecret: 'updated-secret',
					providerId: `${dynamicProviderId} client:confidential-client-id`,
				},
			],
			sessionRequests: [
				{ clientId: 'public-client-id', clientSecret: undefined },
				{ clientId: 'confidential-client-id', clientSecret: 'confidential-client-secret' },
				{ clientId: 'confidential-client-id', clientSecret: 'updated-secret' },
			],
			sessionCreations: [
				{ clientId: 'confidential-client-id', clientSecret: 'confidential-client-secret' },
				{ clientId: 'confidential-client-id', clientSecret: 'updated-secret' },
			],
			authenticateRequests: [
				{
					target: mcpAuthenticationTarget,
					resource: 'https://mcp.slack.com',
					scopes: ['search:read.public'],
					token: 'public-token',
				},
				{
					target: mcpAuthenticationTarget,
					resource: 'https://mcp.slack.com',
					scopes: ['search:read.public'],
					token: 'confidential-token',
				},
				{
					target: mcpAuthenticationTarget,
					resource: 'https://mcp.slack.com',
					scopes: ['search:read.public'],
					token: 'confidential-token',
				},
			],
			removedProviders: [`${dynamicProviderId} client:confidential-client-id`, `${dynamicProviderId} client:confidential-client-id`],
		});
	});
});

suite('modelRequiresAgentAuthentication', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const requiredResource: ProtectedResourceMetadata = { resource: 'https://api.github.com', required: true };
	const byokModel = {
		id: 'gemini/gemini-2.5-pro',
		_meta: createAgentModelByokMeta('gemini/Gemini/gemini-2.5-pro'),
	};
	const copilotModel = { id: 'gpt-5' };
	const agent = {
		models: [byokModel, copilotModel],
		protectedResources: [requiredResource],
	} as AgentInfo;

	test('bypasses required agent auth only for an advertised BYOK model', () => {
		const optionalResourceAgent = { ...agent, protectedResources: [{ ...requiredResource, required: false }] };
		const optionalResourceAgentWithoutByok = { ...optionalResourceAgent, models: [copilotModel] } as AgentInfo;
		assert.deepStrictEqual({
			byok: modelRequiresAgentAuthentication(agent, { id: byokModel.id }),
			copilot: modelRequiresAgentAuthentication(agent, { id: copilotModel.id }),
			unknown: modelRequiresAgentAuthentication(agent, { id: 'unknown' }),
			noSelection: modelRequiresAgentAuthentication(agent, undefined),
			optionalResourceByok: modelRequiresAgentAuthentication(optionalResourceAgent, { id: byokModel.id }),
			optionalResourceCopilot: modelRequiresAgentAuthentication(optionalResourceAgent, { id: copilotModel.id }),
			optionalResourceUnknown: modelRequiresAgentAuthentication(optionalResourceAgent, { id: 'unknown' }),
			optionalResourceWithoutByok: modelRequiresAgentAuthentication(optionalResourceAgentWithoutByok, { id: copilotModel.id }),
			noProtectedResource: modelRequiresAgentAuthentication({ ...agent, protectedResources: [] }, { id: copilotModel.id }),
		}, {
			byok: false,
			copilot: true,
			unknown: true,
			noSelection: true,
			optionalResourceByok: false,
			optionalResourceCopilot: true,
			optionalResourceUnknown: true,
			optionalResourceWithoutByok: false,
			noProtectedResource: false,
		});
	});

	test('bypasses it for a registered model source\'s model, but not for a registered model router or a model of the agent\'s own source', () => {
		const sources: ModelSource[] = [
			{ id: 'registered', provider: 'copilotcli', displayName: 'Mine', registration: { format: 'example.test/source@1', definition: {} }, state: { kind: ModelSourceStatus.Ready } },
			// A model router routes to the agent's own models, with a decision the agent's account makes.
			{ id: 'router', provider: 'copilotcli', displayName: 'Daily', registration: { format: MODEL_ROUTER_MODEL_SOURCE_FORMAT, definition: {} }, state: { kind: ModelSourceStatus.Ready } },
			// The agent's own sources have no registration.
			{ id: 'built-in', provider: 'copilotcli', displayName: 'Copilot', state: { kind: ModelSourceStatus.Ready } },
		];
		const withSources = { ...agent, provider: 'copilotcli', models: [{ id: 'mine', modelSourceId: 'registered' }, { id: 'routed', modelSourceId: 'router' }, { id: 'own', modelSourceId: 'built-in' }] } as AgentInfo;
		// A host whose only registered source is a router, and whose sign-in is optional.
		const onlyRouter = { ...withSources, models: [{ id: 'routed', modelSourceId: 'router' }, { id: 'own', modelSourceId: 'built-in' }], protectedResources: [{ ...requiredResource, required: false }] } as AgentInfo;

		assert.deepStrictEqual({
			registered: modelRequiresAgentAuthentication(withSources, { id: 'mine' }, sources),
			router: modelRequiresAgentAuthentication(withSources, { id: 'routed' }, sources),
			builtIn: modelRequiresAgentAuthentication(withSources, { id: 'own' }, sources),
			// Listing a router does not make a host's optional sign-in required.
			onlyRouterNoSelection: modelRequiresAgentAuthentication(onlyRouter, undefined, sources),
		}, { registered: false, router: true, builtIn: true, onlyRouterNoSelection: false });
	});
});

suite('authenticateProtectedResources', () => {

	const protectedResource: ProtectedResourceMetadata = {
		resource: 'https://api.example.com',
		authorization_servers: ['https://auth.example.com'],
		scopes_supported: ['read'],
	};

	const removedSession = (scopes: readonly string[]): AuthenticationSession => ({
		id: `session-${scopes.join('-')}`,
		accessToken: 'removed-token',
		account: { id: 'account-1', label: 'Account' },
		scopes,
	});

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('cached sign-out reconciliation follows the latest connected account and deduplicates clears', async () => {
		const resource = gitHubCopilotResource(deriveGitHubEndpoints(undefined));
		let sessions: readonly AuthenticationSession[] = [];
		const authentication = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'github',
			getSessions: async () => sessions,
		});
		const instantiation = createAuthInstantiationService(disposables, authentication);
		instantiation.stub(IConfigurationService, new TestConfigurationService({ [CHAT_AUTOMATIONS_RUN_IN_BACKGROUND_SETTING]: true }));
		const requests: IAgentHostAuthenticateRequest[] = [];
		const advertised = [new class extends mock<AgentInfo>() {
			override readonly protectedResources = [resource];
		}()];
		const authenticate = async (authTokenCache: AgentHostAuthTokenCache) => instantiation.invokeFunction(authenticateProtectedResources, advertised, {
			logPrefix: '[test]', authTokenCache, authenticate: async request => { requests.push(request); },
		});
		for (const account of ['A', 'B']) {
			sessions = [{ id: `session-${account}`, scopes: resource.scopes_supported ?? [], accessToken: `token-${account}`, account: { id: account, label: account } }];
			await authenticate(new AgentHostAuthTokenCache());
		}
		sessions = [];
		const reconnected = new AgentHostAuthTokenCache();
		await authenticate(reconnected);
		await authenticate(reconnected);
		assert.deepStrictEqual(requests.map(request => ({ resource: request.resource, scopes: request.scopes, token: request.token, accountId: request.accountId })), [
			{ resource: resource.resource, scopes: resource.scopes_supported, token: 'token-A', accountId: '["github","A",null]' },
			{ resource: resource.resource, scopes: resource.scopes_supported, token: 'token-B', accountId: '["github","B",null]' },
			{ resource: resource.resource, scopes: resource.scopes_supported, token: '', accountId: undefined },
		]);
	});

	for (const scenario of ['unknown provider', 'failed lookup', 'insufficient scopes', 'quarantined session', 'mixed providers', 'no authorization servers'] as const) {
		test(`cached sign-out reconciliation preserves credentials with ${scenario}`, async () => {
			const copilot = gitHubCopilotResource(deriveGitHubEndpoints(undefined));
			const surviving: AuthenticationSession = {
				id: 'surviving', scopes: scenario === 'insufficient scopes' ? ['read:user'] : copilot.scopes_supported ?? [],
				accessToken: 'surviving-token', account: { id: 'account', label: 'Account' },
			};
			const resource = {
				...copilot,
				authorization_servers: scenario === 'no authorization servers' ? [] : [...copilot.authorization_servers ?? [], ...(scenario === 'mixed providers' ? ['https://unknown.example'] : [])],
			};
			const authentication = createMockAuthService({
				getOrActivateProviderIdForServer: async server => scenario === 'unknown provider' || server.authority === 'unknown.example' ? undefined : 'github',
				getSessions: async () => {
					if (scenario === 'failed lookup') {
						throw new Error('Synthetic session lookup failure');
					}
					return scenario === 'insufficient scopes' || scenario === 'quarantined session' ? [surviving] : [];
				},
			});
			const instantiation = createAuthInstantiationService(disposables, authentication);
			instantiation.stub(IConfigurationService, new TestConfigurationService({ [CHAT_AUTOMATIONS_RUN_IN_BACKGROUND_SETTING]: true }));
			const requests: IAgentHostAuthenticateRequest[] = [];
			const authTokenCache = new AgentHostAuthTokenCache();
			if (scenario === 'quarantined session') {
				authTokenCache.rejectSession(resource.resource, resource.scopes_supported, surviving);
			}
			await instantiation.invokeFunction(authenticateProtectedResources, [new class extends mock<AgentInfo>() {
				override readonly protectedResources = [resource];
			}()], {
				logPrefix: '[test]', authTokenCache,
				authenticate: async request => { requests.push(request); },
			});
			assert.deepStrictEqual(requests, []);
		});
	}

	for (const change of ['setting disabled', 'stale connection', 'default account changed'] as const) {
		test(`cached sign-out reconciliation does not forward after ${change} during lookup`, async () => {
			const resource = gitHubCopilotResource(deriveGitHubEndpoints(undefined));
			const lookup = new DeferredPromise<readonly AuthenticationSession[]>();
			const started = new DeferredPromise<void>();
			const authentication = createMockAuthService({
				getOrActivateProviderIdForServer: async () => 'github',
				getSessions: () => { started.complete(); return lookup.p; },
			});
			const instantiation = createAuthInstantiationService(disposables, authentication);
			const configuration = new TestConfigurationService({ [CHAT_AUTOMATIONS_RUN_IN_BACKGROUND_SETTING]: true });
			instantiation.stub(IConfigurationService, configuration);
			let account: IDefaultAccount | null = null;
			instantiation.stub(IDefaultAccountService, {
				get currentDefaultAccount() { return account; },
				getDefaultAccountAuthenticationProvider: () => ({ id: 'github', name: 'GitHub', enterprise: false }),
			});
			let current = true;
			const requests: IAgentHostAuthenticateRequest[] = [];
			const pending = instantiation.invokeFunction(authenticateProtectedResources, [new class extends mock<AgentInfo>() {
				override readonly protectedResources = [resource];
			}()], {
				logPrefix: '[test]', isCurrent: () => current,
				authenticate: async request => { requests.push(request); },
			});
			const completed = change === 'setting disabled' ? pending : assert.rejects(pending, CancellationError);
			await started.p;
			if (change === 'setting disabled') {
				await configuration.setUserConfiguration(CHAT_AUTOMATIONS_RUN_IN_BACKGROUND_SETTING, false);
			} else if (change === 'stale connection') {
				current = false;
			} else {
				account = {
					sessionId: 'new-session', accountName: 'New Account', enterprise: false,
					authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false },
				};
			}
			await lookup.complete([]);
			await completed;
			assert.deepStrictEqual(requests, []);
		});
	}

	test('cached sign-out reconciliation retries an unacknowledged clear', async () => {
		const resource = gitHubCopilotResource(deriveGitHubEndpoints(undefined));
		const instantiation = createAuthInstantiationService(disposables, createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'github',
		}));
		instantiation.stub(IConfigurationService, new TestConfigurationService({ [CHAT_AUTOMATIONS_RUN_IN_BACKGROUND_SETTING]: true }));
		const requests: IAgentHostAuthenticateRequest[] = [];
		const authTokenCache = new AgentHostAuthTokenCache();
		const options: IAgentHostAuthenticationOptions = {
			logPrefix: '[test]', authTokenCache,
			authenticate: async request => {
				requests.push(request);
				if (requests.length === 1) {
					throw new Error('Synthetic transport failure');
				}
			},
		};
		const agents = [new class extends mock<AgentInfo>() { override readonly protectedResources = [resource]; }()];
		await assert.rejects(instantiation.invokeFunction(authenticateProtectedResources, agents, options), /Synthetic transport failure/);
		await instantiation.invokeFunction(authenticateProtectedResources, agents, options);
		assert.deepStrictEqual(requests, [
			{ resource: resource.resource, scopes: resource.scopes_supported, token: '' },
			{ resource: resource.resource, scopes: resource.scopes_supported, token: '' },
		]);
	});

	for (const required of [true, false]) {
		test(`forwards a broader primary sign-in through an exact-scope provider for ${required ? 'required' : 'optional'} resources`, async () => {
			const primary: AuthenticationSession = {
				id: 'primary-session', account: { id: 'selected-account', label: 'Selected' }, accessToken: 'primary-token',
				scopes: ['read:user', 'repo', 'user:email', 'workflow'],
			};
			const authentication = createMockAuthService({
				getOrActivateProviderIdForServer: async () => 'github',
				getSessions: async (_provider, scopes, options: IAuthenticationProviderSessionOptions | undefined) => [primary].filter(session =>
					(!scopes || scopes.length === session.scopes.length && scopes.every(scope => session.scopes.includes(scope)))
					&& (!options?.account || options.account.id === session.account.id)),
			});
			const commands = new TestCommandService();
			const instantiation = createAuthInstantiationService(disposables, authentication, commands);
			instantiation.stub(IDefaultAccountService, {
				currentDefaultAccount: {
					sessionId: primary.id, accountName: primary.account.label, enterprise: false,
					authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false },
				},
			});
			const resource: ProtectedResourceMetadata = { ...protectedResource, scopes_supported: ['read:user', 'user:email'], required };
			const requests: IAgentHostAuthenticateRequest[] = [];
			await instantiation.invokeFunction(authenticateProtectedResources, [new class extends mock<AgentInfo>() {
				override readonly protectedResources = [resource];
			}()], {
				logPrefix: '[test]', authTokenCache: new AgentHostAuthTokenCache(),
				authenticate: async request => { requests.push(request); },
			});
			assert.deepStrictEqual({
				requests: requests.map(request => ({
					resource: request.resource, scopes: request.scopes, token: request.token,
					accountId: request.accountId,
				})),
				prompts: commands.calls.length,
			}, {
				requests: [{ resource: resource.resource, scopes: resource.scopes_supported, token: primary.accessToken, accountId: '["github","selected-account",null]' }],
				prompts: 0,
			});
		});
	}

	for (const cachedCredential of ['additional permissions', 'another account', 'missing primary session'] as const) {
		test(`does not authorize optional resources from cached credentials with ${cachedCredential}`, async () => {
			const primary: AuthenticationSession = {
				id: 'primary-session', account: { id: 'selected-account', label: 'Selected' }, accessToken: 'primary-token', scopes: ['read:user'],
			};
			const cached: AuthenticationSession = {
				...primary, id: 'cached-session', accessToken: 'cached-token', scopes: ['read:user', 'repo'],
				account: cachedCredential === 'another account' ? { id: 'other-account', label: 'Other' } : primary.account,
			};
			const sessions = cachedCredential === 'missing primary session' ? [cached] : [primary, cached];
			const authentication = createMockAuthService({
				getOrActivateProviderIdForServer: async () => 'github',
				getSessions: async (_provider, scopes, options: IAuthenticationProviderSessionOptions | undefined) => sessions.filter(session =>
					(!scopes || scopes.length === session.scopes.length && scopes.every(scope => session.scopes.includes(scope)))
					&& (!options?.account || options.account.id === session.account.id)),
			});
			const commands = new TestCommandService();
			const instantiation = createAuthInstantiationService(disposables, authentication, commands);
			instantiation.stub(IDefaultAccountService, {
				currentDefaultAccount: {
					sessionId: primary.id, accountName: primary.account.label, enterprise: false,
					authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false },
				},
			});
			const requests: IAgentHostAuthenticateRequest[] = [];
			await instantiation.invokeFunction(authenticateProtectedResources, [new class extends mock<AgentInfo>() {
				override readonly protectedResources = [{ ...protectedResource, scopes_supported: ['repo'], required: false }];
			}()], {
				logPrefix: '[test]', authTokenCache: new AgentHostAuthTokenCache(),
				authenticate: async request => { requests.push(request); },
			});
			assert.deepStrictEqual({ requests, prompts: commands.calls.length }, { requests: [], prompts: 0 });
		});
	}

	for (const requirement of [
		{ resource: 'https://graph.microsoft.com', scopes_supported: ['User.Read'] },
		{ resource: 'https://loki.delve.office.com/api/v1/llmapi', scopes_supported: ['42c8f7bd-c7a8-4ba9-bc1c-91edfb716247/.default'] },
		{ resource: 'https://resource.example/api', scopes_supported: [] },
	]) {
		test(`acquires advertised scopes for an enumerated default account without host metadata: ${requirement.resource}`, async () => {
			const account = { id: 'selected-account', label: 'Selected' };
			const identity: AuthenticationSession = { id: 'selected-session', account, scopes: [], accessToken: 'account-list-placeholder' };
			const other: AuthenticationSession = { ...identity, id: 'other-session', account: { id: 'other-account', label: 'Other' } };
			const scoped: AuthenticationSession = { ...identity, scopes: requirement.scopes_supported, accessToken: 'scoped-credential' };
			const calls: Parameters<IAuthenticationService['getSessions']>[] = [];
			const authentication = createMockAuthService({
				getOrActivateProviderIdForServer: async () => 'microsoft',
				getSessions: async (provider, scopes, options, activate) => {
					calls.push([provider, scopes, options, activate]);
					return scopes === undefined ? [other, identity] : [other, scoped];
				},
			});
			const instantiation = createAuthInstantiationService(disposables, authentication);
			instantiation.stub(IDefaultAccountService, {
				currentDefaultAccount: {
					sessionId: identity.id, accountName: account.label, enterprise: false,
					authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false },
				},
			});
			const resource = { ...requirement, authorization_servers: ['https://login.microsoftonline.com/organizations'] };
			const request = await instantiation.invokeFunction(resolveProtectedResourceAuthentication, resource, '[test]');
			assert.deepStrictEqual({ request, scopedQueries: calls.filter(([, scopes]) => scopes !== undefined) }, {
				request: {
					resource: resource.resource, scopes: resource.scopes_supported, token: scoped.accessToken,
					accountId: '["microsoft","selected-account",null]',
				},
				scopedQueries: [['microsoft', resource.scopes_supported, { account, authorizationServer: URI.parse(resource.authorization_servers[0]), silent: true }, true]],
			});
		});
	}

	test('a scoped acquisition cannot return another account in place of the selected identity', async () => {
		const identity: AuthenticationSession = { id: 'selected-session', account: { id: 'selected-account', label: 'Selected' }, scopes: [], accessToken: 'account-list-placeholder' };
		const authentication = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'resource-provider',
			getSessions: async (_provider, scopes) => scopes === undefined ? [identity] : [{
				id: 'other-session', account: { id: 'other-account', label: identity.account.label }, scopes, accessToken: 'wrong-account-credential',
			}],
		});
		const instantiation = createAuthInstantiationService(disposables, authentication);
		instantiation.stub(IDefaultAccountService, {
			currentDefaultAccount: {
				sessionId: identity.id, accountName: identity.account.label, enterprise: false,
				authenticationProvider: { id: 'resource-provider', name: 'Provider', enterprise: false },
			},
		});
		assert.strictEqual(await instantiation.invokeFunction(resolveProtectedResourceAuthentication, protectedResource, '[test]'), undefined);
	});

	test('a scope-less resource resolves the default account after its session is replaced', async () => {
		const refreshed: AuthenticationSession = { id: 'a-refreshed', scopes: ['read'], accessToken: 'a-refreshed-token', account: { id: 'account-a', label: 'A' } };
		const authentication = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'github',
			getSessions: async () => [refreshed],
		});
		const instantiation = createAuthInstantiationService(disposables, authentication);
		instantiation.stub(IDefaultAccountService, {
			// The default account still points at the replaced session until it reconciles.
			currentDefaultAccount: { sessionId: 'a-replaced', accountName: 'A', enterprise: false, authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false } },
		});
		const request = await instantiation.invokeFunction(resolveProtectedResourceAuthentication, { ...protectedResource, scopes_supported: [] }, '[test]');
		assert.strictEqual(request?.token, refreshed.accessToken);
	});

	test('a failed scoped acquisition does not prevent a later authorization server from resolving', async () => {
		const account = { id: 'selected-account', label: 'Selected' };
		const identity: AuthenticationSession = { id: 'selected-session', account, scopes: [], accessToken: 'account-list-placeholder' };
		const servers = ['https://failing.example.com/', 'https://working.example.com/'];
		const scopedServers: (string | undefined)[] = [];
		const authentication = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'microsoft',
			getSessions: async (_provider, scopes, options) => {
				if (scopes === undefined) {
					return [identity];
				}
				const server = options?.authorizationServer?.toString();
				scopedServers.push(server);
				if (server === servers[0]) {
					throw new Error('acquisition failed');
				}
				return [{ ...identity, scopes, accessToken: 'scoped-credential' }];
			},
		});
		const instantiation = createAuthInstantiationService(disposables, authentication);
		instantiation.stub(IDefaultAccountService, {
			currentDefaultAccount: {
				sessionId: identity.id, accountName: account.label, enterprise: false,
				authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false },
			},
		});
		const request = await instantiation.invokeFunction(resolveProtectedResourceAuthentication, { ...protectedResource, authorization_servers: servers }, '[test]');
		assert.deepStrictEqual({ token: request?.token, scopedServers }, { token: 'scoped-credential', scopedServers: servers });
	});

	test('provider-level protected resource authentication does not include an MCP target', async () => {
		const authentication = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'example-provider',
			getSessions: async () => [{ id: 'session', scopes: ['read'], accessToken: 'provider-token', account: { id: 'account', label: 'Account' } }],
		});
		const instantiationService = createAuthInstantiationService(disposables, authentication);
		const agents = [new class extends mock<AgentInfo>() {
			override readonly protectedResources = [protectedResource];
		}()];
		const requests: IAgentHostAuthenticateRequest[] = [];
		await instantiationService.invokeFunction(authenticateProtectedResources, agents, {
			logPrefix: '[Test]',
			authenticate: async request => { requests.push(request); },
		});
		assert.deepStrictEqual(requests, [{
			resource: protectedResource.resource,
			scopes: ['read'],
			token: 'provider-token',
			accountId: '["example-provider","account",null]',
		}]);
	});

	test('a rejected token does not keep the harness off the default account', async () => {
		const aRead: AuthenticationSession = { id: 'a-read', scopes: ['read'], accessToken: 'a-read-token', account: { id: 'account-a', label: 'A' } };
		const aWide: AuthenticationSession = { id: 'a-wide', scopes: ['read', 'repo'], accessToken: 'a-wide-token', account: { id: 'account-a', label: 'A' } };
		const bRead: AuthenticationSession = { id: 'b-read', scopes: ['read'], accessToken: 'b-read-token', account: { id: 'account-b', label: 'B' } };
		const bWide: AuthenticationSession = { id: 'b-wide', scopes: ['read', 'repo'], accessToken: 'b-wide-token', account: { id: 'account-b', label: 'B' } };
		const sessions = [bRead, bWide, aRead, aWide];
		const authentication = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'github',
			getSessions: async (_providerId, scopes) => scopes ? sessions.filter(session => scopes.every(scope => session.scopes.includes(scope))) : sessions,
		});
		const instantiationService = createAuthInstantiationService(disposables, authentication);
		instantiationService.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
			override readonly currentDefaultAccount: IDefaultAccount = { sessionId: aRead.id, accountName: 'A', enterprise: false, authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false } };
		}());
		const cache = new AgentHostAuthTokenCache();
		const tokens: string[] = [];
		const options: IAgentHostAuthenticationOptions = { logPrefix: '[Test]', authTokenCache: cache, authenticate: async request => { tokens.push(request.token); } };
		// The host rejected account B's token before the default account was applied.
		cache.rejectSession(protectedResource.resource, protectedResource.scopes_supported, bRead);
		await instantiationService.invokeFunction(authenticateProtectedResources, [new class extends mock<AgentInfo>() {
			override readonly protectedResources = [protectedResource];
		}()], options);
		const afterSwitch = [...tokens];
		// The host now rejects the default account's token; recovery tries the default account's other session.
		cache.rejectSession(protectedResource.resource, protectedResource.scopes_supported, aRead);
		const recovery = new AgentHostAuthenticationRecovery(NullTelemetryService);
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, protectedResource, options));
		assert.deepStrictEqual({ afterSwitch, afterRecovery: tokens.slice(afterSwitch.length) }, {
			afterSwitch: ['a-read-token'],
			afterRecovery: ['a-wide-token'],
		});
	});

	test('keeps the default account and its entitlement while a refreshed session replaces the default session', async () => {
		const aRefreshed: AuthenticationSession = { id: 'a-refreshed', scopes: ['read'], accessToken: 'a-refreshed-token', account: { id: 'account-a', label: 'A' } };
		const bRead: AuthenticationSession = { id: 'b-read', scopes: ['read'], accessToken: 'b-read-token', account: { id: 'account-b', label: 'B' } };
		const authentication = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'github',
			getSessions: async (_providerId, scopes) => scopes ? [bRead, aRefreshed].filter(session => scopes.every(scope => session.scopes.includes(scope))) : [bRead, aRefreshed],
		});
		const instantiationService = createAuthInstantiationService(disposables, authentication);
		instantiationService.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
			// The default account still points at the replaced session until it reconciles.
			override readonly currentDefaultAccount: IDefaultAccount = {
				sessionId: 'a-replaced', accountName: 'A', enterprise: false, authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false },
				entitlementsData: {
					access_type_sku: 'copilot_enterprise', analytics_tracking_id: 'analytics', chat_enabled: true, assigned_date: '',
					can_signup_for_limited: false, copilot_plan: 'enterprise', organization_login_list: [],
				},
			};
		}());
		const agents = [new class extends mock<AgentInfo>() {
			override readonly protectedResources = [protectedResource];
		}()];
		const requests: { token: string; entitlement: ReturnType<typeof readAgentEntitlementHint> }[] = [];
		const options: IAgentHostAuthenticationOptions = {
			logPrefix: '[Test]',
			authTokenCache: new AgentHostAuthTokenCache(),
			authenticate: async request => { requests.push({ token: request.token, entitlement: readAgentEntitlementHint(request) }); },
		};
		await instantiationService.invokeFunction(authenticateProtectedResources, agents, options);
		await instantiationService.invokeFunction(revokeAuthenticationForRemovedSessions, agents, 'github', [
			{ ...aRefreshed, id: 'a-replaced', accessToken: 'a-replaced-token' },
		], options);
		assert.deepStrictEqual(requests, [{ token: 'a-refreshed-token', entitlement: { trackingId: 'analytics', sku: 'copilot_enterprise' } }]);
	});

	test('follows the default account across account switches and sign-in', async () => {
		const accountA = { id: 'account-a', label: 'A' };
		const accountB = { id: 'account-b', label: 'B' };
		const aDefault: AuthenticationSession = { id: 'a-default', scopes: ['user:email'], accessToken: 'a-default-token', account: accountA };
		const aRead: AuthenticationSession = { id: 'a-read', scopes: ['read'], accessToken: 'a-read-token', account: accountA };
		const bRead: AuthenticationSession = { id: 'b-read', scopes: ['read'], accessToken: 'b-read-token', account: accountB };
		let sessions: readonly AuthenticationSession[] = [bRead, aDefault, aRead];
		let defaultProvider = 'github';
		const authentication = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'github',
			getSessions: async (_providerId, scopes) => scopes
				? sessions.filter(session => scopes.every(scope => session.scopes.includes(scope)))
				: sessions,
		});
		const commandService = new TestCommandService();
		commandService.onExecute = () => { sessions = [...sessions, aRead]; };
		const instantiationService = createAuthInstantiationService(disposables, authentication, commandService);
		instantiationService.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
			override get currentDefaultAccount(): IDefaultAccount {
				return { sessionId: aDefault.id, accountName: 'A', enterprise: false, authenticationProvider: { id: defaultProvider, name: 'GitHub', enterprise: false } };
			}
		}());
		const agents = [new class extends mock<AgentInfo>() {
			override readonly protectedResources = [protectedResource];
		}()];
		const tokens: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			logPrefix: '[Test]',
			authTokenCache: new AgentHostAuthTokenCache(),
			authenticate: async request => { tokens.push(request.token); },
		};
		const steps: Record<string, string[]> = {};
		const step = async (name: string, run: () => Promise<unknown>) => {
			tokens.length = 0;
			await run();
			steps[name] = [...tokens];
		};

		await step('default account preferred over earlier account', () => instantiationService.invokeFunction(authenticateProtectedResources, agents, options));
		defaultProvider = 'other';
		await step('default account of another provider is ignored', () => instantiationService.invokeFunction(authenticateProtectedResources, agents, options));
		defaultProvider = 'github';
		sessions = [bRead, aDefault];
		await step('default account lacking scopes revokes the other account', () => instantiationService.invokeFunction(authenticateProtectedResources, agents, options));
		await step('revocation is not repeated', () => instantiationService.invokeFunction(authenticateProtectedResources, agents, options));
		await step('interactive sign-in forwards the default account', () => instantiationService.invokeFunction(resolveAuthenticationInteractively, [protectedResource], options));
		sessions = [bRead];
		await step('sole signed-in account is used when default session is gone', () => instantiationService.invokeFunction(authenticateProtectedResources, agents, options));

		assert.deepStrictEqual({ steps, prompts: commandService.calls.length }, {
			steps: {
				'default account preferred over earlier account': ['a-read-token'],
				'default account of another provider is ignored': ['b-read-token'],
				'default account lacking scopes revokes the other account': [''],
				'revocation is not repeated': [],
				'interactive sign-in forwards the default account': ['a-read-token'],
				'sole signed-in account is used when default session is gone': ['b-read-token'],
			},
			prompts: 1,
		});
	});

	for (const defaultSession of ['session', 'connector-session']) {
		test(`forwards same-account entitlement changes when default account uses ${defaultSession}`, async () => {
			const baseSession = { id: 'session', scopes: ['read'], accessToken: 'token', account: { id: 'account', label: 'Account' } };
			const authentication = createMockAuthService({
				getOrActivateProviderIdForServer: async () => 'github',
				getSessions: async (_provider, scopes) => scopes ? [baseSession] : [
					baseSession, { ...baseSession, id: 'connector-session', scopes: ['read', 'write:plugin_gateway_connections'] },
				],
			});
			const instantiation = createAuthInstantiationService(disposables, authentication);
			instantiation.stub(IConfigurationService, new TestConfigurationService({
				[CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: true,
			}));
			let sku = 'no_access';
			let sessionId = defaultSession;
			let accountName = 'Account';
			instantiation.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
				override get currentDefaultAccount(): IDefaultAccount {
					return {
						sessionId, accountName, enterprise: false,
						authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false },
						entitlementsData: {
							access_type_sku: sku, analytics_tracking_id: 'analytics', chat_enabled: true, assigned_date: '',
							can_signup_for_limited: false, copilot_plan: 'individual', organization_login_list: [],
						},
					};
				}
			}());
			const agents = [new class extends mock<AgentInfo>() {
				override readonly protectedResources = [{ ...protectedResource, resource: 'https://api.github.com' }];
			}()];
			const observed: ReturnType<typeof readAgentEntitlementHint>[] = [];
			const options: IAgentHostAuthenticationOptions = {
				logPrefix: '[test]', authTokenCache: new AgentHostAuthTokenCache(),
				authenticate: async request => { observed.push(readAgentEntitlementHint(request)); },
			};
			await instantiation.invokeFunction(authenticateProtectedResources, agents, options);
			await instantiation.invokeFunction(authenticateProtectedResources, agents, options);
			sku = 'free_limited_copilot';
			await instantiation.invokeFunction(authenticateProtectedResources, agents, options);
			await instantiation.invokeFunction(resolveAuthenticationInteractively, agents[0].protectedResources, options);
			await instantiation.invokeFunction(revokeAuthenticationForRemovedSessions, agents, 'github', [
				{ ...baseSession, id: 'removed-session', accessToken: 'removed-token' },
			], options);
			await instantiation.invokeFunction(authenticateProtectedResources, agents, options);
			sessionId = 'another-session';
			accountName = 'Another account';
			await instantiation.invokeFunction(authenticateProtectedResources, agents, options);
			assert.deepStrictEqual(observed, [
				{ trackingId: 'analytics', sku: 'no_access' },
				{ trackingId: 'analytics', sku: 'free_limited_copilot' },
				undefined,
			]);
		});
	}

	test('forwards selected account provenance without changing the host resource', async () => {
		const resource = { ...protectedResource, resource: 'https://other-host.example/custom/repository-resource' };
		const account = { id: 'provider-account', label: 'Private account label' };
		const authentication = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'provider',
			getSessions: async () => [{ id: 'session', scopes: ['read'], accessToken: 'token', account }],
		});
		const instantiation = createAuthInstantiationService(disposables, authentication);
		const agents = [new class extends mock<AgentInfo>() { override readonly protectedResources = [resource]; }()];
		const requests: IAgentHostAuthenticateRequest[] = [];
		await instantiation.invokeFunction(authenticateProtectedResources, agents, {
			logPrefix: '[AgentHost]',
			authenticate: async request => {
				requests.push(request);
			},
		});
		assert.deepStrictEqual(requests, [{
			resource: resource.resource,
			scopes: ['read'],
			token: 'token',
			accountId: '["provider","provider-account",null]',
		}]);
	});

	test('account hints survive renewal and distinguish account, provider, and issuer changes', async () => {
		const resource = { ...protectedResource, authorization_servers: [...protectedResource.authorization_servers ?? [], 'https://other-issuer.example/'] };
		let providerId = 'provider';
		let session: AuthenticationSession = {
			id: 'session', scopes: ['read'], accessToken: 'token',
			account: { id: 'account', label: 'Private label' },
		};
		const authentication = createMockAuthService({
			getOrActivateProviderIdForServer: async () => providerId,
			getSessions: async () => [session],
		});
		const instantiation = createAuthInstantiationService(disposables, authentication);
		const agents = [new class extends mock<AgentInfo>() { override readonly protectedResources = [resource]; }()];
		const accountIds: (string | undefined)[] = [];
		const options: IAgentHostAuthenticationOptions = {
			logPrefix: '[test]', authTokenCache: new AgentHostAuthTokenCache(),
			authenticate: async request => { accountIds.push(request.accountId); },
		};
		const forward = () => instantiation.invokeFunction(authenticateProtectedResources, agents, options);
		await forward();
		session = { ...session, id: 'renewed-session', accessToken: 'renewed-token', expiresAfter: 60_000, scopes: ['read', 'write'], account: { ...session.account, label: 'Changed label' } };
		await forward();
		session = { ...session, account: { ...session.account, id: 'other-account' } };
		await forward();
		providerId = 'other-provider';
		await forward();
		session = { ...session, authorizationServer: URI.parse('https://other-issuer.example/') };
		await forward();
		assert.deepStrictEqual(accountIds, [
			'["provider","account",null]',
			'["provider","account",null]',
			'["provider","other-account",null]',
			'["other-provider","other-account",null]',
			'["other-provider","other-account","https://other-issuer.example/"]',
		]);
	});

	for (const enabled of [undefined, false, true]) {
		test(`connector-scoped authentication preference is experiment gated: ${enabled}`, async () => {
			const account = { id: 'active-account', label: 'Active' };
			const scopes = ['read:user', 'user:email'];
			const current: AuthenticationSession = { id: 'current', accessToken: 'current-token', account, scopes };
			const authorized: AuthenticationSession = {
				id: 'authorized', accessToken: 'authorized-token', account, scopes: [...scopes, 'write:plugin_gateway_connections'],
			};
			const otherAccount: AuthenticationSession = {
				id: 'other-current', accessToken: 'other-current-token', account: { id: 'other', label: 'Other' }, scopes,
			};
			const lookups: { scopes: string[] | undefined; accountId: string | undefined; silent: boolean | undefined }[] = [];
			const authService = createMockAuthService({
				getOrActivateProviderIdForServer: async () => 'github',
				getSessions: async (_providerId, requested, options: IAuthenticationProviderSessionOptions) => {
					lookups.push({ scopes: requested, accountId: options.account?.id, silent: options.silent });
					return requested ? [otherAccount, current] : [
						{ ...authorized, id: 'another-account', accessToken: 'another-token', account: { id: 'other', label: 'Other' } },
						{ ...authorized, id: 'broader', accessToken: 'broader-token', scopes: [...authorized.scopes, 'repo'] },
						authorized,
						otherAccount,
						current,
					];
				},
			});
			const commandService = new TestCommandService();
			const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
			instantiationService.stub(IConfigurationService, new TestConfigurationService({
				[CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: enabled,
			}));
			const agents = [new class extends mock<AgentInfo>() {
				override readonly protectedResources = [{ resource: 'https://api.github.com', authorization_servers: ['https://github.com/login/oauth'], scopes_supported: scopes }];
			}()];
			const tokens: string[] = [];
			await instantiationService.invokeFunction(authenticateProtectedResources, agents, {
				logPrefix: '[AgentHost]',
				preferredSessionId: current.id,
				authenticate: async request => { tokens.push(request.token); },
			});
			assert.deepStrictEqual({ tokens, lookups, prompts: commandService.calls }, {
				tokens: [enabled ? 'authorized-token' : 'current-token'],
				lookups: [
					{ scopes, accountId: undefined, silent: undefined },
					...(enabled ? [{ scopes: undefined, accountId: account.id, silent: true }] : []),
				],
				prompts: [],
			});
		});
	}

	test('Copilot Connector credential stays on the default session until a session grants every Copilot and Connector scope', async () => {
		const account = { id: 'active-account', label: 'Active' };
		const current: AuthenticationSession = { id: 'current', accessToken: 'current-token', account, scopes: ['read:user', 'user:email', 'repo', 'workflow'] };
		const narrow: AuthenticationSession = { id: 'narrow', accessToken: 'narrow-token', account, scopes: ['write:plugin_gateway_connections'] };
		const partial: AuthenticationSession = { id: 'partial', accessToken: 'partial-token', account, scopes: ['user:email', 'write:plugin_gateway_connections'] };
		const full: AuthenticationSession = { id: 'full', accessToken: 'full-token', account, scopes: [...current.scopes, 'write:plugin_gateway_connections'] };
		let sessions: readonly AuthenticationSession[] = [current, narrow, partial];
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'github',
			getSessions: async (_providerId, requested) => requested ? [current] : sessions,
		});
		const instantiationService = createAuthInstantiationService(disposables, authService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService({
			[CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: true,
		}));
		const requests: { resource: string; token: string }[] = [];
		const authenticate = async (request: { resource: string; token: string }) => { requests.push({ resource: request.resource, token: request.token }); };
		await instantiationService.invokeFunction(authenticateCopilotConnectorCredential, current.id, authenticate);
		sessions = [current, narrow, partial, full];
		await instantiationService.invokeFunction(authenticateCopilotConnectorCredential, current.id, authenticate);
		assert.deepStrictEqual(requests, [
			{ resource: 'https://api.github.com', token: 'current-token' },
			{ resource: 'https://api.github.com', token: 'full-token' },
		]);
	});

	test('never downgrades the forwarded Copilot credential to a Connector session with fewer scopes', async () => {
		const account = { id: 'active-account', label: 'Active' };
		const current: AuthenticationSession = { id: 'current', accessToken: 'current-token', account, scopes: ['read:user', 'user:email', 'repo', 'workflow'] };
		const narrowConnector: AuthenticationSession = { id: 'narrow-connector', accessToken: 'narrow-connector-token', account, scopes: ['user:email', 'read:user', 'write:plugin_gateway_connections'] };
		const fullConnector: AuthenticationSession = { id: 'full-connector', accessToken: 'full-connector-token', account, scopes: [...current.scopes, 'write:plugin_gateway_connections'] };
		const broaderConnector: AuthenticationSession = { ...fullConnector, id: 'broader-connector', accessToken: 'broader-connector-token', scopes: [...fullConnector.scopes, 'gist'] };
		const forward = async (connectorsEnabled: boolean, sessions: readonly AuthenticationSession[]) => {
			const authService = createMockAuthService({
				getOrActivateProviderIdForServer: async () => 'github',
				getSessions: async () => sessions,
			});
			const instantiationService = createAuthInstantiationService(disposables, authService);
			instantiationService.stub(IConfigurationService, new TestConfigurationService({
				[CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: connectorsEnabled,
			}));
			// The default account picks the account; its narrowest session satisfying the Copilot scopes is resolved first.
			instantiationService.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
				override readonly currentDefaultAccount = {
					sessionId: current.id, accountName: account.label, enterprise: false,
					authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false },
				};
			}());
			const agents = [new class extends mock<AgentInfo>() {
				override readonly protectedResources = [{ resource: 'https://api.github.com', authorization_servers: ['https://github.com/login/oauth'], scopes_supported: ['read:user', 'user:email'] }];
			}()];
			const tokens: string[] = [];
			await instantiationService.invokeFunction(authenticateProtectedResources, agents, {
				logPrefix: '[AgentHost]',
				authenticate: async request => { tokens.push(request.token); },
			});
			return tokens;
		};
		assert.deepStrictEqual({
			narrowOnlyEnabled: await forward(true, [current, narrowConnector]),
			narrowOnlyDisabled: await forward(false, [current, narrowConnector]),
			supersetEnabled: await forward(true, [current, broaderConnector, narrowConnector, fullConnector]),
			supersetDisabled: await forward(false, [current, narrowConnector, fullConnector]),
			connectorOnly: await forward(true, [narrowConnector]),
		}, {
			narrowOnlyEnabled: ['current-token'],
			narrowOnlyDisabled: ['current-token'],
			supersetEnabled: ['full-connector-token'],
			supersetDisabled: ['current-token'],
			connectorOnly: ['narrow-connector-token'],
		});
	});

	test('forwards the Connector session that Connector authorization creates for a narrow default session', async () => {
		// Mirrors a narrow default session (`user:email`) whose earlier Connector authorization produced a session without
		// `repo`. That session is never forwarded; the session a new authorization requests (every scope of the equally
		// narrow Copilot credentials plus the Connector scope) is.
		const account = { id: 'active-account', label: 'Active' };
		const defaultSession: AuthenticationSession = { id: 'default', accessToken: 'default-token', account, scopes: ['user:email'] };
		const copilot: AuthenticationSession = { id: 'copilot', accessToken: 'copilot-token', account, scopes: ['read:user', 'user:email', 'repo', 'workflow'] };
		const codespace: AuthenticationSession = { id: 'codespace', accessToken: 'codespace-token', account, scopes: ['codespace', 'read:user', 'repo', 'user:email'] };
		const narrowConnector: AuthenticationSession = { id: 'narrow-connector', accessToken: 'narrow-connector-token', account, scopes: ['user:email', 'read:user', 'write:plugin_gateway_connections'] };
		const authorizedConnector: AuthenticationSession = { id: 'authorized-connector', accessToken: 'authorized-connector-token', account, scopes: ['user:email', 'read:user', 'repo', 'workflow', 'codespace', 'write:plugin_gateway_connections'] };
		const forward = async (sessions: readonly AuthenticationSession[]) => {
			const authService = createMockAuthService({
				getOrActivateProviderIdForServer: async () => 'github',
				getSessions: async () => sessions,
			});
			const instantiationService = createAuthInstantiationService(disposables, authService);
			instantiationService.stub(IConfigurationService, new TestConfigurationService({
				[CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: true,
			}));
			instantiationService.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
				override readonly currentDefaultAccount = {
					sessionId: defaultSession.id, accountName: account.label, enterprise: false,
					authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false },
				};
			}());
			const agents = [new class extends mock<AgentInfo>() {
				override readonly protectedResources = [{ resource: 'https://api.github.com', authorization_servers: ['https://github.com/login/oauth'], scopes_supported: ['read:user', 'user:email'] }];
			}()];
			const tokens: string[] = [];
			await instantiationService.invokeFunction(authenticateProtectedResources, agents, {
				logPrefix: '[AgentHost]',
				authenticate: async request => { tokens.push(request.token); },
			});
			return tokens;
		};
		assert.deepStrictEqual({
			beforeAuthorization: await forward([defaultSession, copilot, codespace, narrowConnector]),
			afterAuthorization: await forward([defaultSession, copilot, codespace, narrowConnector, authorizedConnector]),
		}, {
			beforeAuthorization: ['copilot-token'],
			afterAuthorization: ['authorized-connector-token'],
		});
	});

	test('Copilot Connector credential stays on the authorized account when another account is returned first', async () => {
		const scopes = ['read:user', 'user:email'];
		const account = { id: 'active-account', label: 'Active' };
		const other = { id: 'other-account', label: 'Other' };
		const otherCurrent: AuthenticationSession = { id: 'other-current', accessToken: 'other-current-token', account: other, scopes };
		const otherFull: AuthenticationSession = { id: 'other-full', accessToken: 'other-full-token', account: other, scopes: [...scopes, 'write:plugin_gateway_connections'] };
		const current: AuthenticationSession = { id: 'current', accessToken: 'current-token', account, scopes };
		const full: AuthenticationSession = { id: 'full', accessToken: 'full-token', account, scopes: [...scopes, 'write:plugin_gateway_connections'] };
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'github',
			getSessions: async (_providerId, requested, options: IAuthenticationProviderSessionOptions) => requested
				? [otherCurrent, current]
				: [otherCurrent, otherFull, current, full].filter(session => !options.account || session.account.id === options.account.id),
		});
		const instantiationService = createAuthInstantiationService(disposables, authService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService({
			[CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: true,
		}));
		const tokens: string[] = [];
		const authenticate = async (request: { token: string }) => { tokens.push(request.token); };
		const authorized = await instantiationService.invokeFunction(authenticateCopilotConnectorCredential, full.id, authenticate);
		const unavailable = await instantiationService.invokeFunction(authenticateCopilotConnectorCredential, 'signed-out-session', authenticate);
		assert.deepStrictEqual({ authorized, unavailable, tokens }, { authorized: true, unavailable: false, tokens: ['full-token'] });
	});

	test('a connector authorization upgrade replaces the token forwarded to a running agent host', async () => {
		const account = { id: 'active-account', label: 'Active' };
		const scopes = ['read:user', 'user:email'];
		const current: AuthenticationSession = { id: 'current', accessToken: 'current-token', account, scopes };
		const authorized: AuthenticationSession = {
			id: 'authorized', accessToken: 'authorized-token', account, scopes: [...scopes, 'write:plugin_gateway_connections'],
		};
		let sessions: readonly AuthenticationSession[] = [current];
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'github',
			getSessions: async (_providerId, requested) => requested ? [current] : sessions,
		});
		const instantiationService = createAuthInstantiationService(disposables, authService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService({
			[CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: true,
		}));
		const agents = [new class extends mock<AgentInfo>() {
			override readonly protectedResources = [{ resource: 'https://api.github.com', authorization_servers: ['https://github.com/login/oauth'], scopes_supported: scopes }];
		}()];
		const tokens: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => { tokens.push(request.token); },
		};
		await instantiationService.invokeFunction(authenticateProtectedResources, agents, options);
		sessions = [current, authorized];
		await instantiationService.invokeFunction(authenticateProtectedResources, agents, options);
		await instantiationService.invokeFunction(authenticateProtectedResources, agents, options);
		assert.deepStrictEqual(tokens, ['current-token', 'authorized-token']);
	});

	for (const alternative of ['other-account', 'missing-base-scope', 'rejected', 'lookup-failed']) {
		test(`connector preference retains usable Copilot authentication for ${alternative}`, async () => {
			const account = { id: 'active-account', label: 'Active' };
			const scopes = ['read:user', 'user:email'];
			const current: AuthenticationSession = { id: 'current', accessToken: 'current-token', account, scopes };
			const authorized: AuthenticationSession = {
				id: 'authorized', accessToken: 'authorized-token',
				account: alternative === 'other-account' ? { id: 'other', label: 'Other' } : account,
				scopes: [...(alternative === 'missing-base-scope' ? [] : scopes), 'write:plugin_gateway_connections'],
			};
			const authService = createMockAuthService({
				getOrActivateProviderIdForServer: async () => 'github',
				getSessions: async (_providerId, requested) => {
					if (!requested && alternative === 'lookup-failed') {
						throw new Error('Provider unavailable');
					}
					return requested ? [current] : [current, authorized];
				},
			});
			const commandService = new TestCommandService();
			const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
			instantiationService.stub(IConfigurationService, new TestConfigurationService({
				[CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: true,
			}));
			const resource = { resource: 'https://api.github.com', authorization_servers: ['https://github.com/login/oauth'], scopes_supported: scopes };
			const agents = [new class extends mock<AgentInfo>() { override readonly protectedResources = [resource]; }()];
			const cache = new AgentHostAuthTokenCache();
			if (alternative === 'rejected') {
				cache.rejectSession(resource.resource, scopes, authorized);
			}
			const tokens: string[] = [];
			await instantiationService.invokeFunction(authenticateProtectedResources, agents, {
				authTokenCache: cache, logPrefix: '[AgentHost]',
				authenticate: async request => { tokens.push(request.token); },
			});
			assert.deepStrictEqual({ tokens, prompts: commandService.calls }, { tokens: ['current-token'], prompts: [] });
		});
	}

	test('skips authenticate when the cached token is unchanged', async () => {
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => {
				if (scopes) {
					return Promise.resolve([{ scopes: ['read'], accessToken: 'cached-token', expiresAfter: 3_600_000 }]);
				}

				return Promise.resolve([]);
			},
		});
		const cache = new AgentHostAuthTokenCache();
		const requests: { resource: string; scopes?: readonly string[]; token: string; expiresIn?: number }[] = [];
		const agents = [{ protectedResources: [protectedResource] }] as unknown as readonly AgentInfo[];
		const instantiationService = createAuthInstantiationService(disposables, authService);

		await instantiationService.invokeFunction(authenticateProtectedResources, agents, {
			authTokenCache: cache,
			logPrefix: '[AgentHost]',
			authenticate: async request => {
				requests.push(request);
			},
		});
		await instantiationService.invokeFunction(authenticateProtectedResources, agents, {
			authTokenCache: cache,
			logPrefix: '[AgentHost]',
			authenticate: async request => {
				requests.push(request);
			},
		});

		assert.deepStrictEqual(requests, [{ resource: protectedResource.resource, scopes: ['read'], token: 'cached-token', expiresIn: 3600 }]);
	});

	test('allows a newly signed-in account after removing a quarantined session', async () => {
		const account = { id: 'account-1', label: 'Account 1' };
		const exactSession: AuthenticationSession = { id: 'exact-session', scopes: ['read'], accessToken: 'stale-token', account };
		const broaderSession: AuthenticationSession = { id: 'broader-session', scopes: ['read', 'write'], accessToken: 'fresh-token', account };
		const newSession: AuthenticationSession = {
			id: 'new-session', scopes: ['read'], accessToken: 'new-account-token',
			account: { id: 'account-2', label: 'Account 2' },
		};
		let sessions = [exactSession, broaderSession];
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'provider-1',
			getSessions: async (_providerId, scopes) => scopes
				? sessions.filter(session => scopes.length === session.scopes.length && scopes.every(scope => session.scopes.includes(scope)))
				: sessions,
		});
		const commandService = new TestCommandService();
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
		const authTokenCache = new AgentHostAuthTokenCache();
		const recovery = new AgentHostAuthenticationRecovery(NullTelemetryService);
		const agents: AgentInfo[] = [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [], protectedResources: [protectedResource] }];
		const tokens: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache,
			logPrefix: '[AgentHost]',
			authenticate: async request => { tokens.push(request.token); },
		};

		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, protectedResource, options));
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, protectedResource, options));
		sessions = [newSession];
		await instantiationService.invokeFunction(revokeAuthenticationForRemovedSessions, agents, 'provider-1', [exactSession, broaderSession], options);
		const success = await instantiationService.invokeFunction(resolveAuthenticationInteractively, [protectedResource], options);

		assert.deepStrictEqual({
			success,
			tokens,
			prompts: commandService.calls.length,
			quarantine: authTokenCache.getRejectedSession(protectedResource.resource, protectedResource.scopes_supported),
		}, {
			success: true,
			tokens: ['stale-token', 'fresh-token', 'new-account-token'],
			prompts: 0,
			quarantine: undefined,
		});
	});

	test('allows a newly signed-in account after a scope-less removal of a quarantined account', async () => {
		const removed: AuthenticationSession = { id: 'removed-session', scopes: ['read'], accessToken: 'removed-token', account: { id: 'account-1', label: 'Account 1' } };
		const added: AuthenticationSession = { id: 'added-session', scopes: ['read'], accessToken: 'added-token', account: { id: 'account-2', label: 'Account 2' } };
		let sessions = [removed];
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'provider-1',
			getSessions: async () => sessions,
		});
		const instantiationService = createAuthInstantiationService(disposables, authService);
		const authTokenCache = new AgentHostAuthTokenCache();
		const agents: AgentInfo[] = [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [], protectedResources: [protectedResource] }];
		const tokens: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache,
			logPrefix: '[AgentHost]',
			authenticate: async request => { tokens.push(request.token); },
		};

		await instantiationService.invokeFunction(authenticateProtectedResources, agents, options);
		authTokenCache.rejectSession(protectedResource.resource, protectedResource.scopes_supported, removed);
		sessions = [added];
		// A provider that enumerates accounts reports the removed account without scopes.
		await instantiationService.invokeFunction(revokeAuthenticationForRemovedSessions, agents, 'provider-1', [{ id: removed.id, scopes: [] }], options);
		await instantiationService.invokeFunction(authenticateProtectedResources, agents, options);

		assert.deepStrictEqual({
			tokens,
			quarantine: authTokenCache.getRejectedSession(protectedResource.resource, protectedResource.scopes_supported),
		}, {
			tokens: ['removed-token', '', 'added-token'],
			quarantine: undefined,
		});
	});

	test('cancels a background lookup that returns a token quarantined while it was pending', async () => {
		const account = { id: 'account-1', label: 'Account 1' };
		const exactSession: AuthenticationSession = { id: 'exact-session', scopes: ['read'], accessToken: 'stale-token', account };
		const broaderSession: AuthenticationSession = { id: 'broader-session', scopes: ['read', 'write'], accessToken: 'fresh-token', account };
		const lookupStarted = new DeferredPromise<void>();
		const pendingSessions = new DeferredPromise<AuthenticationSession[]>();
		let delayNextLookup = false;
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'provider-1',
			getSessions: async (_providerId, scopes) => {
				if (scopes && delayNextLookup) {
					delayNextLookup = false;
					lookupStarted.complete();
					return pendingSessions.p;
				}
				return scopes ? [exactSession] : [exactSession, broaderSession];
			},
		});
		const instantiationService = createAuthInstantiationService(disposables, authService);
		const recovery = new AgentHostAuthenticationRecovery(NullTelemetryService);
		const agents: AgentInfo[] = [{ provider: 'copilotcli', displayName: 'Copilot', description: '', models: [], protectedResources: [protectedResource] }];
		const tokens: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => { tokens.push(request.token); },
		};

		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, protectedResource, options));
		delayNextLookup = true;
		const backgroundAuthentication = instantiationService.invokeFunction(authenticateProtectedResources, agents, options);
		await lookupStarted.p;
		await instantiationService.invokeFunction(accessor => recovery.recover(accessor, protectedResource, options));
		const cancelled = assert.rejects(backgroundAuthentication, isCancellationError);
		pendingSessions.complete([exactSession]);
		await cancelled;

		assert.deepStrictEqual(tokens, ['stale-token', 'fresh-token']);
	});

	test('forwards a token without a malformed session expiry', async () => {
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => Promise.resolve(scopes ? [{ scopes: ['read'], accessToken: 'cached-token', expiresAfter: 0 }] : []),
		});
		const requests: { resource: string; scopes?: readonly string[]; token: string; expiresIn?: number }[] = [];
		const agents = [{ protectedResources: [protectedResource] }] as unknown as readonly AgentInfo[];
		const instantiationService = createAuthInstantiationService(disposables, authService);

		await instantiationService.invokeFunction(authenticateProtectedResources, agents, {
			logPrefix: '[AgentHost]',
			authenticate: async request => {
				requests.push(request);
			},
		});

		assert.deepStrictEqual(requests, [{ resource: protectedResource.resource, scopes: ['read'], token: 'cached-token' }]);
	});

	test('does not infer credential removal when a previously available token disappears', async () => {
		let token: string | undefined = 'cached-token';
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => {
				if (scopes && token) {
					return Promise.resolve([{ scopes: ['read'], accessToken: token }]);
				}

				return Promise.resolve([]);
			},
		});
		const cache = new AgentHostAuthTokenCache();
		const requests: { resource: string; scopes?: readonly string[]; token: string }[] = [];
		const agents = [{ protectedResources: [protectedResource] }] as unknown as readonly AgentInfo[];
		const instantiationService = createAuthInstantiationService(disposables, authService);
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: cache,
			logPrefix: '[AgentHost]',
			authenticate: async request => {
				requests.push(request);
			},
		};

		await instantiationService.invokeFunction(authenticateProtectedResources, agents, options);
		token = undefined;
		await instantiationService.invokeFunction(authenticateProtectedResources, agents, options);
		await instantiationService.invokeFunction(authenticateProtectedResources, agents, options);

		assert.deepStrictEqual(requests, [
			{ resource: protectedResource.resource, scopes: ['read'], token: 'cached-token' },
		]);
	});

	test('does not clear shared authentication while the provider is not ready', async () => {
		let providerReady = false;
		let sharedHostToken: string | undefined = 'other-client-token';
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve(providerReady ? 'provider-1' : undefined),
			isAuthenticationProviderRegistered: () => providerReady,
			declaredProviders: [{
				id: 'provider-1',
				label: 'Provider',
				authorizationServerGlobs: ['https://auth.example.com/*'],
			}],
			getSessions: () => Promise.resolve([{ scopes: ['read'], accessToken: 'healthy-client-token' }]),
		});
		const requests: { resource: string; scopes?: readonly string[]; token: string }[] = [];
		const agents = [{ protectedResources: [protectedResource] }] as unknown as readonly AgentInfo[];
		const instantiationService = createAuthInstantiationService(disposables, authService);
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => {
				requests.push(request);
				sharedHostToken = request.token || undefined;
			},
		};

		await instantiationService.invokeFunction(authenticateProtectedResources, agents, options);
		providerReady = true;
		await instantiationService.invokeFunction(authenticateProtectedResources, agents, options);

		assert.deepStrictEqual({ requests, sharedHostToken }, {
			requests: [{ resource: protectedResource.resource, scopes: ['read'], token: 'healthy-client-token' }],
			sharedHostToken: 'healthy-client-token',
		});
	});

	test('clears shared authentication after an explicit session removal', async () => {
		let sharedHostToken: string | undefined = 'healthy-client-token';
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
		});
		const requests: { resource: string; scopes?: readonly string[]; token: string }[] = [];
		const agents = [{ protectedResources: [protectedResource] }] as unknown as readonly AgentInfo[];
		const instantiationService = createAuthInstantiationService(disposables, authService);

		await instantiationService.invokeFunction(revokeAuthenticationForRemovedSessions, agents, 'provider-1', [removedSession(['read'])], {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => {
				requests.push(request);
				sharedHostToken = request.token || undefined;
			},
		});

		assert.deepStrictEqual({ requests, sharedHostToken }, {
			requests: [{ resource: protectedResource.resource, scopes: ['read'], token: '' }],
			sharedHostToken: undefined,
		});
	});

	for (const forwardedRemoved of [true, false]) {
		test(`a window on Microsoft forwards the remaining GitHub account when another is removed (removed account forwarded: ${forwardedRemoved})`, async () => {
			const copilot = { ...gitHubCopilotResource(deriveGitHubEndpoints(undefined)), required: false };
			const scopes = copilot.scopes_supported!;
			const accountA: AuthenticationSession = { id: 'a', scopes, accessToken: 'a-token', account: { id: 'account-a', label: 'A' } };
			const accountB: AuthenticationSession = { id: 'b', scopes, accessToken: 'b-token', account: { id: 'account-b', label: 'B' } };
			const authService = createMockAuthService({
				getOrActivateProviderIdForServer: () => Promise.resolve('github'),
				getSessions: () => Promise.resolve([accountB]),
			});
			const instantiationService = createAuthInstantiationService(disposables, authService);
			instantiationService.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
				override readonly currentDefaultAccount: IDefaultAccount = { sessionId: 'microsoft-session', accountName: 'M', enterprise: false, authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false } };
			}());
			const cache = new AgentHostAuthTokenCache();
			if (forwardedRemoved) {
				await cache.authenticate(copilot.resource, scopes, accountA.accessToken, async () => { }, accountA.account.id, undefined, undefined, { sessionId: accountA.id, accountId: accountA.account.id });
			}
			const tokens: string[] = [];
			await instantiationService.invokeFunction(revokeAuthenticationForRemovedSessions, [{ protectedResources: [copilot] }] as unknown as readonly AgentInfo[], 'github', [{ id: accountA.id, scopes }], {
				logPrefix: '[Test]', authTokenCache: cache, authenticate: async request => { tokens.push(request.token); },
			});
			assert.deepStrictEqual(tokens, [accountB.accessToken]);
		});
	}

	test('a window on Microsoft sends no GitHub Copilot credential on the connect path', async () => {
		const copilot = { ...gitHubCopilotResource(deriveGitHubEndpoints(undefined)), required: false };
		const repo = gitHubRepoResource(deriveGitHubEndpoints(undefined));
		const session = (id: string, scopes: string[]): AuthenticationSession => ({ id, scopes, accessToken: `${id}-token`, account: { id: 'account', label: 'Account' } });
		const defaultAccount = (provider: string, sessionId: string): IDefaultAccount => ({ sessionId, accountName: 'Account', enterprise: false, authenticationProvider: { id: provider, name: provider, enterprise: false } });
		const forwardedFor = async (account: IDefaultAccount, sessions: AuthenticationSession[]) => {
			const authService = createMockAuthService({
				getOrActivateProviderIdForServer: () => Promise.resolve('github'),
				getSessions: (_provider, requested) => Promise.resolve(requested ? sessions.filter(s => requested.every(scope => s.scopes.includes(scope))) : sessions),
			});
			const instantiationService = createAuthInstantiationService(disposables, authService);
			instantiationService.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
				override readonly currentDefaultAccount = account;
			}());
			const resources: string[] = [];
			await instantiationService.invokeFunction(authenticateProtectedResources, [{ protectedResources: [copilot, repo] }] as unknown as readonly AgentInfo[], {
				logPrefix: '[Test]', authTokenCache: new AgentHostAuthTokenCache(), authenticate: async request => { resources.push(request.resource); },
			});
			return resources;
		};
		const wide = session('wide', ['read:user', 'user:email', 'repo']);
		const narrow = session('narrow', ['read:user', 'user:email']);
		assert.deepStrictEqual({
			onMicrosoft: await forwardedFor(defaultAccount('microsoft', 'microsoft-session'), [wide]),
			onGitHubWithRepo: await forwardedFor(defaultAccount('github', wide.id), [wide]),
			onGitHubWithoutRepo: await forwardedFor(defaultAccount('github', narrow.id), [narrow]),
		}, {
			onMicrosoft: [],
			onGitHubWithRepo: [copilot.resource, repo.resource],
			onGitHubWithoutRepo: [copilot.resource],
		});
	});

	test('forwards the surviving token instead of revoking when another account remains', async () => {
		let sharedHostToken: string | undefined = 'removed-account-token';
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: () => Promise.resolve([{ scopes: ['read'], accessToken: 'surviving-account-token' }]),
		});
		const requests: { resource: string; scopes?: readonly string[]; token: string }[] = [];
		const agents = [{ protectedResources: [protectedResource] }] as unknown as readonly AgentInfo[];
		const instantiationService = createAuthInstantiationService(disposables, authService);

		await instantiationService.invokeFunction(revokeAuthenticationForRemovedSessions, agents, 'provider-1', [removedSession(['read'])], {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => {
				requests.push(request);
				sharedHostToken = request.token || undefined;
			},
		});

		assert.deepStrictEqual({ requests, sharedHostToken }, {
			requests: [{ resource: protectedResource.resource, scopes: ['read'], token: 'surviving-account-token' }],
			sharedHostToken: 'surviving-account-token',
		});
	});

	test('leaves resources the removed session could not satisfy untouched', async () => {
		// One provider commonly serves several resources with different scope sets.
		// Signing out of an account that never covered a resource must not make this
		// client re-evaluate -- and possibly revoke -- a credential another client owns.
		let sharedHostToken: string | undefined = 'other-client-token';
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
		});
		const requests: { resource: string; scopes?: readonly string[]; token: string }[] = [];
		const agents = [{ protectedResources: [protectedResource] }] as unknown as readonly AgentInfo[];
		const instantiationService = createAuthInstantiationService(disposables, authService);

		await instantiationService.invokeFunction(revokeAuthenticationForRemovedSessions, agents, 'provider-1', [removedSession(['repo'])], {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => {
				requests.push(request);
				sharedHostToken = request.token || undefined;
			},
		});

		assert.deepStrictEqual({ requests, sharedHostToken }, { requests: [], sharedHostToken: 'other-client-token' });
	});

	test('repairs host authentication after an external clear without replacing the cache', async () => {
		let sharedHostToken: string | undefined;
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: () => Promise.resolve([{ scopes: ['read'], accessToken: 'healthy-client-token' }]),
		});
		const cache = new AgentHostAuthTokenCache();
		const requests: { resource: string; scopes?: readonly string[]; token: string }[] = [];
		const agents = [{ protectedResources: [protectedResource] }] as unknown as readonly AgentInfo[];
		const instantiationService = createAuthInstantiationService(disposables, authService);
		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: cache,
			logPrefix: '[AgentHost]',
			authenticate: async request => {
				requests.push(request);
				sharedHostToken = request.token || undefined;
			},
		};

		await instantiationService.invokeFunction(authenticateProtectedResources, agents, options);
		sharedHostToken = undefined;
		cache.clear();
		await instantiationService.invokeFunction(authenticateProtectedResources, agents, options);

		assert.deepStrictEqual({ requests, sharedHostToken }, {
			requests: [
				{ resource: protectedResource.resource, scopes: ['read'], token: 'healthy-client-token' },
				{ resource: protectedResource.resource, scopes: ['read'], token: 'healthy-client-token' },
			],
			sharedHostToken: 'healthy-client-token',
		});
	});
});

suite('resolveAuthenticationInteractively', () => {

	const protectedResource: ProtectedResourceMetadata = {
		resource: 'https://api.example.com',
		authorization_servers: ['https://auth.example.com'],
		scopes_supported: ['read'],
	};

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	for (const signedIn of [false, true]) {
		test(`explicit recovery opens product sign-in ${signedIn ? 'even with a refused existing session' : 'without an existing session'}`, async () => {
			let hasSession = signedIn;
			const commands = new TestCommandService();
			commands.onExecute = () => { hasSession = true; };
			const authentication = createMockAuthService({
				getOrActivateProviderIdForServer: async () => 'provider-1',
				getSessions: async () => hasSession ? [{ scopes: ['read'], accessToken: 'same-token' }] : [],
			});
			const instantiation = createAuthInstantiationService(disposables, authentication, commands);
			const interactive = instantiation.createInstance(AgentHostInteractiveAuthentication);
			const forwarded: { resource: string; token: string; scopes?: readonly string[] }[] = [];
			await interactive.request(protectedResource, {
				logPrefix: '[Test]', isCurrent: () => true,
				authenticate: async request => { forwarded.push(request); },
			});
			assert.deepStrictEqual({
				commands: commands.calls.map(call => call.commandId), forwarded,
			}, {
				commands: [CHAT_SETUP_ACTION_ID],
				forwarded: [{ resource: protectedResource.resource, scopes: ['read'], token: 'same-token' }],
			});
		});
	}

	test('explicit recovery forwards the replacement when sign-in replaces the default session', async () => {
		const account = { id: 'account-1', label: 'Account 1' };
		let session: AuthenticationSession = { id: 'old-session', scopes: ['read'], accessToken: 'old-token', account };
		const commands = new TestCommandService();
		commands.onExecute = () => { session = { ...session, id: 'new-session', accessToken: 'new-token' }; };
		const authentication = createMockAuthService({
			getOrActivateProviderIdForServer: async () => 'provider-1',
			getSessions: async () => [session],
		});
		const instantiation = createAuthInstantiationService(disposables, authentication, commands);
		instantiation.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
			override get currentDefaultAccount(): IDefaultAccount {
				return { sessionId: session.id, accountName: account.label, enterprise: false, authenticationProvider: { id: 'provider-1', name: 'Provider', enterprise: false } };
			}
		}());
		const tokens: string[] = [];
		await instantiation.createInstance(AgentHostInteractiveAuthentication).request(protectedResource, {
			logPrefix: '[Test]', isCurrent: () => true,
			authenticate: async request => { tokens.push(request.token); },
		});
		assert.deepStrictEqual({ prompts: commands.calls.length, tokens }, { prompts: 1, tokens: ['new-token'] });
	});

	test('explicit recovery can be retried after cancellation without forwarding a credential', async () => {
		const commands = new TestCommandService();
		commands.result = undefined;
		const instantiation = createAuthInstantiationService(disposables, createMockAuthService({}), commands);
		const interactive = instantiation.createInstance(AgentHostInteractiveAuthentication);
		const forwarded: string[] = [];
		const options: IAgentHostAuthenticationOptions = {
			logPrefix: '[Test]', isCurrent: () => true,
			authenticate: async request => { forwarded.push(request.resource); },
		};
		const outcomes = [await interactive.request(protectedResource, options), await interactive.request(protectedResource, options)];
		assert.deepStrictEqual({ prompts: commands.calls.length, forwarded, outcomes }, { prompts: 2, forwarded: [], outcomes: ['dismissed', 'dismissed'] });
	});

	test('explicit recovery cannot forward credentials after its connection becomes stale', async () => {
		let current = true;
		const commands = new TestCommandService();
		commands.onExecute = () => { current = false; };
		const instantiation = createAuthInstantiationService(disposables, createMockAuthService({}), commands);
		const interactive = instantiation.createInstance(AgentHostInteractiveAuthentication);
		const forwarded: string[] = [];
		await assert.rejects(interactive.request(protectedResource, {
			logPrefix: '[Test]', isCurrent: () => current,
			authenticate: async request => { forwarded.push(request.resource); },
		}), isCancellationError);
		assert.deepStrictEqual(forwarded, []);
	});

	test('uses an existing token before prompting and dedupes repeated checks', async () => {
		let createSessionCalls = 0;
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => {
				if (scopes) {
					return Promise.resolve([{ scopes: ['read'], accessToken: 'existing-token' }]);
				}

				return Promise.resolve([]);
			},
			createSession: async () => {
				createSessionCalls++;
				return { accessToken: 'new-token' };
			},
		});
		const requests: { resource: string; scopes?: readonly string[]; token: string }[] = [];
		const cache = new AgentHostAuthTokenCache();
		const instantiationService = createAuthInstantiationService(disposables, authService);

		const options: IAgentHostAuthenticationOptions = {
			authTokenCache: cache,
			logPrefix: '[AgentHost]',
			authenticate: async request => {
				requests.push(request);
			},
		};
		const results = [
			await instantiationService.invokeFunction(resolveAuthenticationInteractively, [protectedResource], options),
			await instantiationService.invokeFunction(resolveAuthenticationInteractively, [protectedResource], options),
		];

		assert.deepStrictEqual({ results, requests, createSessionCalls }, {
			results: [true, true],
			requests: [{ resource: protectedResource.resource, scopes: ['read'], token: 'existing-token' }],
			createSessionCalls: 0,
		});
	});

	test('uses a non-rejected existing session before prompting', async () => {
		const account = { id: 'account-1', label: 'Account 1' };
		const exactSession = { id: 'exact-session', scopes: ['read'], accessToken: 'stale-token', account };
		const broaderSession = { id: 'broader-session', scopes: ['read', 'write'], accessToken: 'fresh-token', account };
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: (_providerId, scopes) => Promise.resolve(scopes ? [exactSession] : [exactSession, broaderSession]),
		});
		const commandService = new TestCommandService();
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);
		const authTokenCache = new AgentHostAuthTokenCache();
		authTokenCache.rejectSession(protectedResource.resource, protectedResource.scopes_supported, exactSession);
		const requests: { resource: string; scopes?: readonly string[]; token: string }[] = [];

		const success = await instantiationService.invokeFunction(resolveAuthenticationInteractively, [protectedResource], {
			authTokenCache,
			logPrefix: '[AgentHost]',
			authenticate: async request => {
				requests.push(request);
			},
		});

		assert.deepStrictEqual({ success, commandCalls: commandService.calls.length, requests }, {
			success: true,
			commandCalls: 0,
			requests: [{
				resource: protectedResource.resource, scopes: ['read'], token: 'fresh-token',
				accountId: '["provider-1","account-1",null]',
			}],
		});
	});

	test('uses the product sign-in flow and forwards its token', async () => {
		let signedIn = false;
		const commandService = new TestCommandService();
		commandService.onExecute = () => { signedIn = true; };
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: () => Promise.resolve(signedIn ? [{ scopes: ['read'], accessToken: 'signed-in-token' }] : []),
		});
		const requests: { resource: string; scopes?: readonly string[]; token: string }[] = [];
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);

		const success = await instantiationService.invokeFunction(resolveAuthenticationInteractively, [protectedResource], {
			authTokenCache: new AgentHostAuthTokenCache(),
			logPrefix: '[AgentHost]',
			authenticate: async request => {
				requests.push(request);
			},
		});

		assert.deepStrictEqual({ success, commandCalls: commandService.calls, requests }, {
			success: true,
			commandCalls: [{
				commandId: CHAT_SETUP_ACTION_ID,
				args: [undefined, {
					telemetrySource: 'agentHost',
					forceSignInDialog: true,
					additionalScopes: ['read'],
					dialogTitle: 'Sign in to use GitHub Copilot',
					disableChatViewReveal: true,
					returnResult: true,
				}],
			}],
			requests: [{ resource: protectedResource.resource, scopes: ['read'], token: 'signed-in-token' }],
		});
	});

	test('does not fall back to direct provider login when product sign-in is canceled', async () => {
		const commandService = new TestCommandService();
		commandService.result = { success: undefined, dialogSkipped: false };
		let createSessionCalls = 0;
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: () => Promise.resolve([]),
			createSession: async () => {
				createSessionCalls++;
				return { accessToken: 'unexpected-token' };
			},
		});
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);

		const success = await instantiationService.invokeFunction(resolveAuthenticationInteractively, [protectedResource], {
			logPrefix: '[AgentHost]',
			authenticate: async () => { },
		});

		assert.deepStrictEqual({ success, createSessionCalls }, { success: false, createSessionCalls: 0 });
	});

	test('propagates product sign-in failures', async () => {
		const commandService = new TestCommandService();
		commandService.result = { success: false, dialogSkipped: false, error: new Error('Bad credentials') };
		const authService = createMockAuthService({
			getOrActivateProviderIdForServer: () => Promise.resolve('provider-1'),
			getSessions: () => Promise.resolve([]),
		});
		const instantiationService = createAuthInstantiationService(disposables, authService, commandService);

		await assert.rejects(instantiationService.invokeFunction(resolveAuthenticationInteractively, [protectedResource], {
			logPrefix: '[AgentHost]',
			authenticate: async () => { },
		}), /Bad credentials/);
	});
});
