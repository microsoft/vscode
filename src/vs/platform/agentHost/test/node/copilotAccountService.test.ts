/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { Account, AccountAuthenticateBeginRequest, AccountAuthenticateStep, CopilotClient, CopilotSession, EntraTokenProvider } from '@microsoft/copilot-sdk';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ICopilotHomeService } from '../../../environment/common/copilotHome.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import type { AuthenticateParams, IAgent } from '../../common/agent.js';
import { copilotEntraClientId, copilotEntraDiscoveryResource, copilotEntraEmuAudience, copilotEntraM365Audience, copilotEntraResources } from '../../common/copilotEntraAuthentication.js';
import { IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostAuthenticationService, IAgentHostAuthenticationService } from '../../node/agentHostAuthenticationService.js';
import { CopilotAccountService } from '../../node/copilot/copilotAccountService.js';

type AdvanceRequest = Parameters<CopilotClient['rpc']['account']['authenticate']['advance']>[0];

suite('Copilot account resource authentication', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const contexts: CopilotAccountService[] = [];
	teardown(async () => { await Promise.all(contexts.splice(0).map(context => context.reset())); });

	const baseAccount: Account = {
		accountId: 'runtime-entra',
		host: 'https://login.microsoftonline.com/organizations',
		login: 'entra-user',
		kind: 'entra',
		supportsInference: false,
	};
	const githubAccount: Account = {
		accountId: 'runtime-github',
		host: 'https://github.com',
		login: 'emu-user',
		kind: 'entraEmu',
		supportsInference: true,
		derivedFrom: baseAccount.accountId,
	};
	const m365Account: Account = {
		accountId: 'runtime-m365',
		host: 'https://m365.example',
		login: 'm365-user',
		kind: 'microsoft365Copilot',
		supportsInference: true,
		derivedFrom: baseAccount.accountId,
	};
	const completed = (account: Account): AccountAuthenticateStep => ({ kind: 'completed', account });
	const unavailable: AccountAuthenticateStep = { kind: 'failed', reason: 'unavailable', message: 'Not available' };

	function fixture(enabled = true) {
		const authentication = store.add(new AgentHostAuthenticationService(new NullLogService()));
		const instantiation = store.add(new InstantiationService(new ServiceCollection(
			[IAgentHostAuthenticationService, authentication], [ILogService, new NullLogService()],
			[ICopilotHomeService, upcastPartial<ICopilotHomeService>({ home: URI.file('/test-copilot-home') })],
			[IAgentConfigurationService, upcastPartial<IAgentConfigurationService>({ copilotM365EnabledAtStartup: enabled })],
		), true));
		const context = store.add(instantiation.createInstance(CopilotAccountService));
		contexts.push(context);
		const unrelatedAccount: Account = {
			accountId: 'unrelated-github',
			host: 'https://github.com',
			login: 'other-user',
			kind: 'gitHub',
			supportsInference: true,
		};
		const state = {
			accounts: new Map<string, Account>([[unrelatedAccount.accountId, unrelatedAccount]]),
			activeAccountId: '',
			steps: new Map<AccountAuthenticateBeginRequest['kind'], AccountAuthenticateStep>([
				['entra', completed(baseAccount)],
				['entraEmu', completed(githubAccount)],
				['microsoft365Copilot', completed(m365Account)],
			]),
			beginRequests: [] as AccountAuthenticateBeginRequest[],
			cancelledFlows: [] as string[],
			loggedOut: [] as string[],
			created: 0,
			disconnected: 0,
			deleted: 0,
			accountListCalls: [] as string[],
			flowRequests: new Map<string, AccountAuthenticateBeginRequest>(),
			pendingAdvance: undefined as DeferredPromise<AccountAuthenticateStep> | undefined,
			advanceStarted: new DeferredPromise<void>(),
		};
		const makeSession = (sessionId: string) => new class extends mock<CopilotSession>() {
			override get sessionId() { return sessionId; }
			override get rpc() {
				return upcastPartial<CopilotSession['rpc']>({
					account: upcastPartial<CopilotSession['rpc']['account']>({
						getActive: async () => state.accounts.get(state.activeAccountId) ?? null,
						setActive: async ({ accountId }) => { state.activeAccountId = accountId; },
					}),
				});
			}
			override async disconnect() { state.disconnected++; }
		}();
		const client = new class extends mock<CopilotClient>() {
			override get rpc() {
				return upcastPartial<CopilotClient['rpc']>({
					account: upcastPartial<CopilotClient['rpc']['account']>({
						authenticate: upcastPartial<CopilotClient['rpc']['account']['authenticate']>({
							begin: async (request: AccountAuthenticateBeginRequest) => {
								state.beginRequests.push(request);
								const flowId = `flow-${state.beginRequests.length}`;
								state.flowRequests.set(flowId, request);
								return { flowId };
							},
							advance: async (request: AdvanceRequest) => {
								const authRequest = state.flowRequests.get(request.flowId);
								assert.ok(authRequest);
								if (state.pendingAdvance && !state.advanceStarted.isSettled) {
									state.advanceStarted.complete();
									return state.pendingAdvance.p;
								}
								const step = state.steps.get(authRequest.kind);
								assert.ok(step);
								if (step.kind === 'completed') {
									state.accounts.set(step.account.accountId, step.account);
								}
								return step;
							},
							cancel: async ({ flowId }) => {
								state.cancelledFlows.push(flowId);
								state.pendingAdvance?.complete({ kind: 'failed', reason: 'cancelled', message: 'Cancelled' });
							},
						}),
						list: async () => {
							state.accountListCalls.push('original');
							return [...state.accounts.values()];
						},
						logout: async ({ accountId }) => {
							assert.ok(accountId);
							state.loggedOut.push(accountId);
							state.accounts.delete(accountId);
						},
					}),
				});
			}
			override async createSession() {
				state.created++;
				return makeSession(`setup-${state.created}`);
			}
			override async deleteSession() { state.deleted++; }
		}();
		const runtime = Promise.resolve(client);
		const provider = new class extends mock<IAgent>() {
			override readonly id = 'copilotcli';
			override getProtectedResources() { return context.getProtectedResources(); }
			override async authenticate() { return false; }
			override validateAuthentication(params: AuthenticateParams) {
				context.authentication?.validateAuthentication(params, context.getProtectedResources().find(resource => resource.resource === params.resource));
			}
			override async handleAuthenticationToken(params: AuthenticateParams) {
				if (!await context.authentication?.authenticate(params, context.getProtectedResources().find(resource => resource.resource === params.resource))) {
					return false;
				}
				return true;
			}
			override async completeAuthentication(params: AuthenticateParams) {
				if (params.token && (params.resource === copilotEntraDiscoveryResource || context.state.get().kind === 'choiceRequired')) {
					await context.authenticate(runtime, params);
				}
			}
		}();
		const credential = (service?: 'github' | 'm365', accountId = 'entra-identity'): AuthenticateParams => {
			const audience = service === 'github' ? copilotEntraEmuAudience : copilotEntraM365Audience;
			return {
				resource: service ? copilotEntraResources.get(audience)! : copilotEntraDiscoveryResource,
				scopes: service ? [`${audience}/${service === 'github' ? 'user_impersonation' : '.default'}`] : ['User.Read'],
				token: 'synthetic-only', accountId,
			};
		};
		return { context, state, client, runtime, credential, authenticate: (params = credential()) => authentication.authenticate(params, [provider]) };
	}

	test('client authentication discovers accounts without selecting one and selection activates it on the setup session', async () => {
		const f = fixture();
		const discovery = await f.authenticate();
		const beforeSelection = { state: f.context.state.get().kind, created: f.state.created, resources: f.context.getProtectedResources().map(resource => resource.resource_name) };
		const selected = await f.authenticate(f.credential('m365'));

		assert.deepStrictEqual({
			discovery, beforeSelection, selected, activeAccountId: f.state.activeAccountId,
			beginKinds: f.state.beginRequests.map(request => request.kind), loggedOut: f.state.loggedOut,
			choice: f.context.requireReady().choice.service,
		}, {
			discovery: { authenticated: true },
			beforeSelection: { state: 'choiceRequired', created: 0, resources: [undefined, 'GitHub Copilot', 'Microsoft 365 Copilot'] },
			selected: { authenticated: true }, activeAccountId: m365Account.accountId,
			beginKinds: ['entra', 'entraEmu', 'microsoft365Copilot'], loggedOut: [githubAccount.accountId],
			choice: 'm365',
		});
	});

	test('a definitively unavailable service allows the other service to be selected automatically', async () => {
		const f = fixture();
		f.state.steps.set('entraEmu', unavailable);

		const result = await f.authenticate();

		assert.deepStrictEqual({ result, state: f.context.state.get().kind, choice: f.context.requireReady().choice.service, active: f.state.activeAccountId, created: f.state.created }, {
			result: { authenticated: true }, state: 'ready', choice: 'm365', active: m365Account.accountId, created: 1,
		});
	});

	test('a transient service discovery failure does not silently select the other service', async () => {
		const f = fixture();
		f.state.steps.set('entraEmu', { kind: 'failed', reason: 'github-verification-unavailable', message: 'Temporary verification failure' });

		await f.authenticate();

		assert.deepStrictEqual({ state: f.context.state.get().kind, created: f.state.created, tried: f.state.beginRequests.map(request => request.kind) }, {
			state: 'error', created: 0, tried: ['entra', 'entraEmu', 'microsoft365Copilot'],
		});
	});

	test('each conversation explicitly selects the saved account and confirms the active account', async () => {
		const f = fixture();
		await f.authenticate();
		await f.authenticate(f.credential('github'));
		const context = f.context.requireReady();
		const conversation = new class extends mock<CopilotSession>() {
			override get sessionId() { return 'conversation'; }
			override get rpc() {
				return upcastPartial<CopilotSession['rpc']>({
					account: upcastPartial<CopilotSession['rpc']['account']>({
						getActive: async () => f.state.accounts.get(f.state.activeAccountId) ?? null,
						setActive: async ({ accountId }) => { f.state.activeAccountId = accountId; },
					}),
				});
			}
		}();

		await f.context.authenticateSession(conversation, f.client, context, CancellationToken.None);

		assert.deepStrictEqual({ active: f.state.activeAccountId, choice: context.choice.accountId, contextUnchanged: f.context.state.get() === context }, {
			active: githubAccount.accountId, choice: githubAccount.accountId, contextUnchanged: true,
		});
	});

	test('runtime replacement restores the same saved service account and selects it on a fresh setup session', async () => {
		const f = fixture();
		await f.authenticate();
		await f.authenticate(f.credential('m365'));
		const context = f.context.requireReady();
		await f.context.releaseSession();

		await f.context.getSession(context, f.runtime);

		assert.deepStrictEqual({
			active: f.state.activeAccountId, selected: context.choice.accountId, created: f.state.created,
			beginKinds: f.state.beginRequests.slice(3).map(request => request.kind), contextUnchanged: f.context.state.get() === context,
		}, {
			active: m365Account.accountId, selected: m365Account.accountId, created: 2,
			beginKinds: ['entra', 'microsoft365Copilot'], contextUnchanged: true,
		});
	});

	test('restoration rejects a service account whose stable identity changed', async () => {
		const f = fixture();
		await f.authenticate();
		await f.authenticate(f.credential('m365'));
		const context = f.context.requireReady();
		await f.context.releaseSession();
		f.state.steps.set('microsoft365Copilot', completed({ ...m365Account, accountId: 'different-account' }));

		await assert.rejects(f.context.getSession(context, f.runtime), /no longer available/);

		assert.strictEqual(f.context.state.get().kind, 'error');
	});

	test('sign-out removes this Entra identity and its derived service accounts without touching unrelated accounts', async () => {
		const f = fixture();
		await f.authenticate();
		await f.authenticate(f.credential('m365'));

		await f.context.reset();

		assert.deepStrictEqual({ remaining: [...f.state.accounts.keys()], loggedOut: [...f.state.loggedOut].sort() }, {
			remaining: ['unrelated-github'], loggedOut: [baseAccount.accountId, githubAccount.accountId, m365Account.accountId].sort(),
		});
	});

	test('sign-out uses the current runtime client after runtime replacement', async () => {
		const f = fixture();
		await f.authenticate();
		await f.authenticate(f.credential('m365'));
		await f.context.releaseSession();
		const replacement = new class extends mock<CopilotClient>() {
			override get rpc() {
				return upcastPartial<CopilotClient['rpc']>({
					account: upcastPartial<CopilotClient['rpc']['account']>({
						list: async () => {
							f.state.accountListCalls.push('replacement');
							return [...f.state.accounts.values()];
						},
						logout: async ({ accountId }) => {
							assert.ok(accountId);
							f.state.loggedOut.push(accountId);
							f.state.accounts.delete(accountId);
						},
					}),
				});
			}
		}();

		await f.context.reset(() => Promise.resolve(replacement));

		assert.deepStrictEqual({
			listCalls: f.state.accountListCalls, remaining: [...f.state.accounts.keys()], loggedOut: [...f.state.loggedOut].sort(),
		}, {
			listCalls: ['replacement'], remaining: ['unrelated-github'],
			loggedOut: [baseAccount.accountId, githubAccount.accountId, m365Account.accountId].sort(),
		});
	});

	test('reset does not acquire a runtime client when there are no saved Microsoft accounts', async () => {
		const f = fixture();
		let acquired = false;

		await f.context.reset(() => {
			acquired = true;
			return Promise.resolve(f.client);
		});

		assert.strictEqual(acquired, false);
	});

	test('cancelling account authentication before it completes publishes no account choice', async () => {
		const f = fixture();
		f.state.pendingAdvance = new DeferredPromise<AccountAuthenticateStep>();
		const discovery = f.authenticate();
		await f.state.advanceStarted.p;
		const reset = f.context.reset();
		await reset;
		await discovery;

		assert.deepStrictEqual({ state: f.context.state.get(), created: f.state.created, cancelled: f.state.cancelledFlows.length }, {
			state: { kind: 'legacy' }, created: 0, cancelled: 1,
		});
	});

	test('the startup gate rejects Microsoft discovery', async () => {
		const f = fixture(false);
		await assert.rejects(f.context.authenticate(f.runtime, f.credential()), /unavailable/);
		assert.deepStrictEqual({ state: f.context.state.get(), created: f.state.created }, { state: { kind: 'legacy' }, created: 0 });
	});

	test('Microsoft 365 selection declines a GitHub token request without asking a client for it', async () => {
		const f = fixture();
		await f.authenticate();
		await f.authenticate(f.credential('m365'));
		const requestToken = (service: 'github' | 'm365') => f.context.authenticationOptions!.tokenProvider!({
			kind: 'token', clientId: copilotEntraClientId, accountId: 'entra-identity', reason: 'renewal',
			audience: service === 'github' ? copilotEntraEmuAudience : copilotEntraM365Audience,
			scopes: [`${service === 'github' ? copilotEntraEmuAudience : copilotEntraM365Audience}/${service === 'github' ? 'user_impersonation' : '.default'}`],
			skipCachedAccessToken: false,
		}, CancellationToken.None as Parameters<EntraTokenProvider>[1]);

		assert.deepStrictEqual(await requestToken('github'), { kind: 'unavailable' });
	});
});
