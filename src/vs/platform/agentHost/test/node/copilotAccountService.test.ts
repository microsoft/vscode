/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { Account, CopilotClient, CopilotSession, EntraTokenProvider } from '@microsoft/copilot-sdk';
import { DeferredPromise, raceTimeout, timeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { URI } from '../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../base/test/common/virtualScheduling/index.js';
import { ICopilotHomeService } from '../../../environment/common/copilotHome.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import type { AuthenticateParams, IAgent } from '../../common/agent.js';
import { copilotEntraClientId, copilotEntraDiscoveryResource, copilotEntraEmuAudience, copilotEntraM365Audience, copilotEntraResources, createCopilotEntraNoCredentialAnswer } from '../../common/copilotEntraAuthentication.js';
import { IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostAuthenticationService, IAgentHostAuthenticationService } from '../../node/agentHostAuthenticationService.js';
import { CopilotAccountService } from '../../node/copilot/copilotAccountService.js';

suite('Copilot account resource authentication', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const contexts: CopilotAccountService[] = [];
	teardown(async () => { await Promise.all(contexts.splice(0).map(context => context.reset())); });

	const choices = [
		{ kind: 'microsoft365Copilot' as const, host: 'https://m365.example', login: 'Microsoft name', accountId: 'opaque-m365' },
		{ kind: 'entraEmu' as const, host: 'https://github.com', login: 'emu-login', accountId: 'opaque-emu' },
	];
	const saved = (account: typeof choices[number]): Account => ({ ...account, supportsInference: true, derivedFrom: 'runtime-base' });

	function fixture(enabled = true) {
		const authentication = store.add(new AgentHostAuthenticationService(new NullLogService()));
		const instantiation = store.add(new InstantiationService(new ServiceCollection(
			[IAgentHostAuthenticationService, authentication], [ILogService, new NullLogService()],
			[ICopilotHomeService, upcastPartial<ICopilotHomeService>({ home: URI.file('/test-copilot-home') })],
			[IAgentConfigurationService, upcastPartial<IAgentConfigurationService>({ copilotM365EnabledAtStartup: enabled })],
		), true));
		const context = store.add(instantiation.createInstance(CopilotAccountService));
		contexts.push(context);
		const state = {
			/** The service accounts the runtime can save for the Microsoft account. */
			accounts: choices,
			/** Makes saving the Microsoft account itself fail. */
			failure: undefined as string | undefined,
			/** A service account the runtime would save only as plain text. */
			plaintextOnly: undefined as typeof choices[number]['kind'] | undefined,
			/** The logins the host ended before the runtime finished them. */
			ended: [] as string[],
			selected: '', created: 0, disconnected: 0, deleted: 0,
			/** Holds discovery open after the runtime starts it. */
			discovery: undefined as DeferredPromise<void> | undefined,
			starting: undefined as DeferredPromise<CopilotSession> | undefined,
			started: new DeferredPromise<void>(),
			creating: new DeferredPromise<void>(),
		};
		const session = new class extends mock<CopilotSession>() {
			override get sessionId() { return 'setup-session'; }
			override get rpc() {
				return upcastPartial<CopilotSession['rpc']>({
					account: upcastPartial<CopilotSession['rpc']['account']>({
						getActive: async () => saved(state.accounts.find(choice => choice.accountId === state.selected)!),
						setActive: async request => { state.selected = request.accountId; },
					}),
				});
			}
			override async disconnect() { state.disconnected++; }
		}();
		const client = new class extends mock<CopilotClient>() {
			override async createSession() { state.created++; state.creating.complete(); return state.starting?.p ?? session; }
			override async deleteSession() { state.deleted++; }
			override get rpc() {
				return upcastPartial<CopilotClient['rpc']>({
					account: upcastPartial<CopilotClient['rpc']['account']>({
						authenticate: {
							// The flow is named after the kind of account it saves.
							begin: async request => ({ flowId: request.kind }),
							advance: async ({ flowId }) => {
								state.started.complete();
								if (flowId === 'entra') {
									await state.discovery?.p;
									return state.failure
										? { kind: 'failed', reason: 'other', message: state.failure }
										: { kind: 'completed', account: { kind: 'entra', host: 'https://login.example', login: 'entra-login', accountId: 'runtime-base', supportsInference: false } };
								}
								if (flowId === state.plaintextOnly) {
									return { kind: 'plaintext-consent-required' };
								}
								const account = state.accounts.find(choice => choice.kind === flowId);
								return account ? { kind: 'completed', account: saved(account) } : { kind: 'failed', reason: 'unavailable', message: `${flowId} is unavailable` };
							},
							cancel: async ({ flowId }) => { state.ended.push(flowId); },
						},
					}),
				});
			}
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
		const authenticate = (params = credential()) => authentication.authenticate(params, [provider]);
		return { context, state, session, client, runtime, credential, authenticate };
	}

	function conversationSession(scenario: 'normal' | 'refused' | 'missing-active' | 'wrong-active-service' | 'wrong-active-handle' | 'wrong-active-host' = 'normal') {
		const calls: string[] = [];
		let selected: typeof choices[number] | undefined;
		const session = new class extends mock<CopilotSession>() {
			override get sessionId() { return 'conversation'; }
			override get rpc() {
				return upcastPartial<CopilotSession['rpc']>({
					account: upcastPartial<CopilotSession['rpc']['account']>({
						setActive: async request => {
							calls.push(`select:${request.accountId}`);
							if (scenario === 'refused') {
								throw new Error('Selected authentication is no longer available');
							}
							selected = choices.find(choice => choice.accountId === request.accountId);
						},
						getActive: async () => scenario === 'missing-active' || !selected ? null : saved({
							...(scenario === 'wrong-active-service' ? choices.find(choice => choice !== selected)! : selected),
							...(scenario === 'wrong-active-handle' ? { accountId: 'other-account' } : {}),
							...(scenario === 'wrong-active-host' ? { host: 'https://other.example' } : {}),
						}),
					}),
				});
			}
			override async disconnect() { calls.push('disconnect'); }
		}();
		return { session, calls };
	}

	for (const service of ['github', 'm365'] as const) {
		test(`ordinary resource authentication discovers and activates ${service} without operation metadata`, async () => {
			const f = fixture();
			const discovery = await f.authenticate();
			const offered = f.context.getProtectedResources().map(resource => resource.resource);
			const beforeChoice = f.context.state.get().kind;
			const selection = await f.authenticate(f.credential(service));
			const current = f.context.requireReady();
			assert.deepStrictEqual({ discovery, beforeChoice, offered, selection, service: current.choice.service, selected: f.state.selected }, {
				discovery: { authenticated: true }, beforeChoice: 'choiceRequired',
				offered: [copilotEntraDiscoveryResource, ...choices.map(choice => copilotEntraResources.get(choice.kind === 'microsoft365Copilot' ? copilotEntraM365Audience : copilotEntraEmuAudience))],
				selection: { authenticated: true }, service, selected: service === 'github' ? 'opaque-emu' : 'opaque-m365',
			});
		});
	}

	test('the published resources name each offered service and leave a credential request unnamed', async () => {
		const published = (f: ReturnType<typeof fixture>) => f.context.getProtectedResources().map(resource => ({ resource: resource.resource, name: resource.resource_name }));
		const requestToken = (f: ReturnType<typeof fixture>, service: 'github' | 'm365', cancellation = CancellationToken.None) => f.context.authenticationOptions!.tokenProvider!({
			kind: 'token', clientId: copilotEntraClientId, accountId: 'entra-identity', reason: 'renewal',
			audience: service === 'github' ? copilotEntraEmuAudience : copilotEntraM365Audience, scopes: [...f.credential(service).scopes!], skipCachedAccessToken: false,
		}, cancellation as Parameters<EntraTokenProvider>[1]);

		const both = fixture();
		await both.authenticate();
		const offeredBoth = published(both);
		await requestToken(both, 'github');
		const offeredBothOneRequested = published(both);

		// Discovery asks for the Microsoft 365 credential, gives up on it, and completes with GitHub Copilot alone.
		const one = fixture();
		one.state.accounts = [choices[1]];
		one.state.discovery = new DeferredPromise<void>();
		const discovering = one.authenticate();
		await one.state.started.p;
		const cancellation = store.add(new CancellationTokenSource());
		const requested = requestToken(one, 'm365', cancellation.token);
		cancellation.cancel();
		await requested;
		one.state.discovery.complete();
		await discovering;

		const discovery = { resource: copilotEntraDiscoveryResource, name: undefined };
		const github = { resource: both.credential('github').resource, name: 'GitHub Copilot' };
		const m365 = { resource: both.credential('m365').resource, name: 'Microsoft 365 Copilot' };
		assert.deepStrictEqual({ offeredBoth, offeredBothOneRequested, offeredOneOtherNotGiven: published(one) }, {
			offeredBoth: [discovery, m365, github],
			offeredBothOneRequested: [discovery, m365, github],
			offeredOneOtherNotGiven: [discovery, github, { resource: m365.resource, name: undefined }],
		});
	});

	test('the Microsoft sign-in delivered again while two services are offered keeps the offer and starts no second login', async () => {
		const f = fixture();
		await f.authenticate();
		const offered = () => f.context.getProtectedResources().map(resource => resource.resource_name);
		const before = { kind: f.context.state.get().kind, offered: offered(), logins: f.state.created };
		const again = await f.authenticate();
		const after = { kind: f.context.state.get().kind, offered: offered(), logins: f.state.created, released: f.state.disconnected };
		const selection = await f.authenticate(f.credential('m365'));
		assert.deepStrictEqual({ before, again, after, selection, selected: f.state.selected }, {
			before: { kind: 'choiceRequired', offered: [undefined, 'Microsoft 365 Copilot', 'GitHub Copilot'], logins: 1 },
			again: { authenticated: true },
			after: { kind: 'choiceRequired', offered: [undefined, 'Microsoft 365 Copilot', 'GitHub Copilot'], logins: 1, released: 0 },
			selection: { authenticated: true }, selected: 'opaque-m365',
		});
	});

	test('a target is not accepted before discovery or for a different Microsoft identity', async () => {
		const f = fixture();
		await assert.rejects(f.authenticate(f.credential('m365')));
		await f.authenticate();
		await assert.rejects(f.authenticate(f.credential('m365', 'another-account')));
		assert.deepStrictEqual({ kind: f.context.state.get().kind, selected: f.state.selected }, { kind: 'choiceRequired', selected: '' });
	});

	test('selection honors the runtime-advertised scopes rather than a fixed service scope', async () => {
		const f = fixture();
		await f.authenticate();
		const scopes = [`${copilotEntraEmuAudience}/.default`];
		await f.context.authenticationOptions!.tokenProvider!({
			kind: 'token', clientId: copilotEntraClientId, accountId: 'entra-identity', reason: 'renewal',
			audience: copilotEntraEmuAudience, scopes, skipCachedAccessToken: false,
		}, CancellationToken.None as Parameters<EntraTokenProvider>[1]);
		const offered = f.context.getProtectedResources().find(resource => resource.resource === f.credential('github').resource)?.scopes_supported;
		const result = await f.authenticate({ ...f.credential('github'), scopes });
		assert.deepStrictEqual({ offered, result, service: f.context.requireReady().choice.service }, {
			offered: scopes, result: { authenticated: true }, service: 'github',
		});
	});

	test('discovery acquires a challenged credential through normal authentication before completing', async () => {
		const f = fixture();
		f.state.discovery = new DeferredPromise<void>();
		const discovering = f.authenticate();
		await f.state.started.p;
		const credential = f.credential('m365');
		const token = f.context.authenticationOptions!.tokenProvider!({
			kind: 'token', clientId: copilotEntraClientId, accountId: 'entra-identity', reason: 'renewal',
			audience: copilotEntraM365Audience, scopes: [...credential.scopes!], skipCachedAccessToken: false,
		}, CancellationToken.None as Parameters<EntraTokenProvider>[1]);
		const accepted = await f.authenticate(credential);
		const acquired = await token;
		f.state.discovery.complete();
		assert.deepStrictEqual({ accepted, token: acquired, discovery: await discovering, kind: f.context.state.get().kind, selected: f.state.selected }, {
			accepted: { authenticated: true }, token: { kind: 'token', accountId: 'entra-identity', accessToken: 'synthetic-only' },
			discovery: { authenticated: true }, kind: 'choiceRequired', selected: '',
		});
	});

	test('a ready conversation returns a credential challenge for the other service without waiting and retries after delivery', async () => {
		const f = fixture();
		await f.authenticate();
		await f.authenticate(f.credential('github'));
		const context = f.context.requireReady();
		const credential = f.credential('m365');
		const request: Parameters<EntraTokenProvider>[0] = {
			kind: 'token', clientId: copilotEntraClientId, accountId: 'entra-identity', reason: 'renewal',
			audience: copilotEntraM365Audience, scopes: [...credential.scopes!], skipCachedAccessToken: false,
		};
		const challenged = await f.context.authenticationOptions!.tokenProvider!(request, CancellationToken.None as Parameters<EntraTokenProvider>[1]);
		const accepted = await f.authenticate(credential);
		const retried = await f.context.authenticationOptions!.tokenProvider!(request, CancellationToken.None as Parameters<EntraTokenProvider>[1]);
		assert.deepStrictEqual({ challenged, accepted, retried, selectionUnchanged: f.context.state.get() === context }, {
			challenged: { kind: 'unavailable' }, accepted: { authenticated: true },
			retried: { kind: 'token', accountId: 'entra-identity', accessToken: 'synthetic-only' }, selectionUnchanged: true,
		});
	});

	test('a context ready on Microsoft 365 Copilot declines the GitHub Copilot credential without asking a client for it', async () => {
		const published = (f: ReturnType<typeof fixture>) => f.context.getProtectedResources().map(resource => ({ resource: resource.resource, name: resource.resource_name }));
		const requestToken = (f: ReturnType<typeof fixture>, service: 'github' | 'm365', skipCachedAccessToken = false) => f.context.authenticationOptions!.tokenProvider!({
			kind: 'token', clientId: copilotEntraClientId, accountId: 'entra-identity', reason: 'renewal',
			audience: service === 'github' ? copilotEntraEmuAudience : copilotEntraM365Audience, scopes: [...f.credential(service).scopes!], skipCachedAccessToken,
		}, CancellationToken.None as Parameters<EntraTokenProvider>[1]);

		// A client supplies the GitHub Copilot credential while both services are being discovered, so the host holds it.
		const m365 = fixture();
		m365.state.discovery = new DeferredPromise<void>();
		const discovering = m365.authenticate();
		await m365.state.started.p;
		const discoveryToken = requestToken(m365, 'github');
		await m365.authenticate(m365.credential('github'));
		await discoveryToken;
		m365.state.discovery.complete();
		await discovering;
		await m365.authenticate(m365.credential('m365'));
		const publishedBefore = published(m365);
		const readyOnM365 = { github: await requestToken(m365, 'github'), githubRejected: await requestToken(m365, 'github', true), m365: await requestToken(m365, 'm365') };

		const github = fixture();
		await github.authenticate();
		await github.authenticate(github.credential('github'));

		const token = { kind: 'token', accountId: 'entra-identity', accessToken: 'synthetic-only' };
		assert.deepStrictEqual({ readyOnM365, publishedUnchanged: published(m365), readyOnGitHub: { github: await requestToken(github, 'github') } }, {
			readyOnM365: { github: { kind: 'unavailable' }, githubRejected: { kind: 'unavailable' }, m365: token },
			publishedUnchanged: publishedBefore,
			readyOnGitHub: { github: token },
		});
	});

	test('a ready conversation waits for a client to replace the expired credential of its own service', async () => {
		await runWithFakedTimers({}, async () => {
			const readyWithExpiredCredential = async () => {
				const f = fixture();
				await f.authenticate();
				await f.authenticate({ ...f.credential('m365'), expiresIn: 1 });
				await timeout(1_001);
				return f;
			};
			const requestToken = (f: ReturnType<typeof fixture>) => f.context.authenticationOptions!.tokenProvider!({
				kind: 'token', clientId: copilotEntraClientId, accountId: 'entra-identity', reason: 'renewal',
				audience: copilotEntraM365Audience, scopes: [...f.credential('m365').scopes!], skipCachedAccessToken: false,
			}, CancellationToken.None as Parameters<EntraTokenProvider>[1]);

			const replaced = await readyWithExpiredCredential();
			const requested = Promise.resolve(requestToken(replaced));
			const answeredBeforeDelivery = await raceTimeout(requested, 3_000);
			await replaced.authenticate({ ...replaced.credential('m365'), token: 'replacement-credential' });

			const unanswered = await readyWithExpiredCredential();
			const asked = Date.now();
			const refused = await requestToken(unanswered);

			assert.deepStrictEqual({ answeredBeforeDelivery, replaced: await requested, unanswered: { refused, waitedSeconds: (Date.now() - asked) / 1000 } }, {
				answeredBeforeDelivery: undefined,
				replaced: { kind: 'token', accountId: 'entra-identity', accessToken: 'replacement-credential' },
				unanswered: { refused: { kind: 'unavailable' }, waitedSeconds: 30 },
			});
		});
	});

	test('an empty token from the host\'s account for a service credential stops the wait for that credential and changes nothing else', async () => {
		await runWithFakedTimers({}, async () => {
			const requestToken = (f: ReturnType<typeof fixture>, service: 'github' | 'm365') => Promise.resolve(f.context.authenticationOptions!.tokenProvider!({
				kind: 'token', clientId: copilotEntraClientId, accountId: 'entra-identity', reason: 'renewal',
				audience: service === 'github' ? copilotEntraEmuAudience : copilotEntraM365Audience, scopes: [...f.credential(service).scopes!], skipCachedAccessToken: false,
			}, CancellationToken.None as Parameters<EntraTokenProvider>[1]));
			const decline = (f: ReturnType<typeof fixture>, service: 'github' | 'm365', accountId = 'entra-identity') => f.authenticate(createCopilotEntraNoCredentialAnswer(f.credential(service).resource, f.credential(service).scopes, accountId));
			const askedFor = (f: ReturnType<typeof fixture>) => f.context.authentication!.getProtectedResources().map(resource => resource.resource);
			/** Asks for a credential, leaves the request unanswered for three seconds, then has a client decline it. */
			const declineHeldRequest = async (f: ReturnType<typeof fixture>, service: 'github' | 'm365') => {
				const asked = Date.now();
				const requested = requestToken(f, service);
				// The host rejects an empty token from another Microsoft account and keeps waiting.
				const otherAccount = await decline(f, service, 'another-account').then(() => undefined, error => error.message);
				const answeredBeforeDecline = await raceTimeout(requested, 3_000);
				await decline(f, service);
				return { otherAccount, answeredBeforeDecline, answer: await requested, waitedSeconds: (Date.now() - asked) / 1000 };
			};

			// While services are discovered, the service that cannot be had is declined and the other one is then set up.
			const discovering = fixture();
			discovering.state.discovery = new DeferredPromise<LoginStep>();
			const discovered = discovering.authenticate();
			await discovering.state.started.p;
			const whileDiscovering = { ...await declineHeldRequest(discovering, 'github'), state: discovering.context.state.get().kind };
			discovering.state.discovery.complete(both);
			await discovered;
			await discovering.authenticate(discovering.credential('m365'));
			const afterDiscovery = discovering.context.requireReady().choice.service;

			// Ready on GitHub Copilot, the other service's credential is asked for at every sign-in and answered at once.
			const otherService = fixture();
			await otherService.authenticate();
			await otherService.authenticate(otherService.credential('github'));
			const readyOnGitHub = otherService.context.requireReady();
			await requestToken(otherService, 'm365');
			await decline(otherService, 'm365');

			// Ready on Microsoft 365 Copilot, its own credential has expired and the client cannot replace it.
			const expired = fixture();
			await expired.authenticate();
			await expired.authenticate({ ...expired.credential('m365'), expiresIn: 1 });
			const readyOnM365 = expired.context.requireReady();
			await timeout(1_001);
			const whileExpired = await declineHeldRequest(expired, 'm365');

			const held = { otherAccount: 'Microsoft authentication requires the original account.', answeredBeforeDecline: undefined, answer: { kind: 'unavailable' }, waitedSeconds: 3 };
			assert.deepStrictEqual({
				whileDiscovering, afterDiscovery,
				otherService: { stillReady: otherService.context.state.get() === readyOnGitHub, askedFor: askedFor(otherService) },
				expired: { ...whileExpired, stillReady: expired.context.state.get() === readyOnM365, askedFor: askedFor(expired) },
			}, {
				whileDiscovering: { ...held, state: 'discovering' }, afterDiscovery: 'm365',
				otherService: { stillReady: true, askedFor: [copilotEntraDiscoveryResource, copilotEntraResources.get(copilotEntraM365Audience)] },
				expired: { ...held, stillReady: true, askedFor: [copilotEntraDiscoveryResource, copilotEntraResources.get(copilotEntraM365Audience)] },
			});
		});
	});

	test('credential waiting honors SDK cancellation without a second client operation', async () => {
		const f = fixture();
		f.state.discovery = new DeferredPromise<void>();
		const discovering = f.authenticate();
		await f.state.started.p;
		const cancellation = store.add(new CancellationTokenSource());
		const token = f.context.authenticationOptions!.tokenProvider!({
			kind: 'token', clientId: copilotEntraClientId, accountId: 'entra-identity', reason: 'renewal',
			audience: copilotEntraM365Audience, scopes: [`${copilotEntraM365Audience}/.default`], skipCachedAccessToken: false,
		}, cancellation.token as Parameters<EntraTokenProvider>[1]);
		cancellation.cancel();
		f.state.discovery.complete();
		await discovering;
		assert.deepStrictEqual(await token, { kind: 'cancelled' });
	});

	test('a confirmed automatic service remains usable without claiming complete discovery', async () => {
		const f = fixture();
		f.state.accounts = [choices[0]];
		const result = await f.authenticate();
		assert.deepStrictEqual({ result, kind: f.context.state.get().kind, service: f.context.requireReady().choice.service }, {
			result: { authenticated: true }, kind: 'ready', service: 'm365',
		});
	});

	test('a service the runtime cannot save without asking is not offered and its login is ended', async () => {
		const f = fixture();
		f.state.plaintextOnly = 'entraEmu';
		const result = await f.authenticate();
		assert.deepStrictEqual({ result, service: f.context.requireReady().choice.service, ended: f.state.ended }, {
			result: { authenticated: true }, service: 'm365', ended: ['entraEmu'],
		});
	});

	test('runtime replacement restores the selected service without another client authentication', async () => {
		const f = fixture();
		await f.authenticate();
		await f.authenticate(f.credential('m365'));
		const selected = f.context.requireReady();
		await f.context.releaseSession();
		await Promise.all([f.context.getSession(selected, f.runtime), f.context.getSession(selected, f.runtime)]);
		assert.deepStrictEqual({ contextUnchanged: f.context.requireReady() === selected, created: f.state.created, released: f.state.deleted }, {
			contextUnchanged: true, created: 2, released: 1,
		});
	});

	for (const service of ['m365', 'github'] as const) {
		test(`a restoring sign-in that names the ${service} account differently ${service === 'm365' ? 'restores it and signs in a new conversation' : 'is refused'}`, async () => {
			const f = fixture();
			await f.authenticate();
			await f.authenticate(f.credential(service));
			const selected = f.context.requireReady();
			await f.context.releaseSession();
			f.state.accounts = choices.map(choice => ({ ...choice, login: `restored-${choice.login}` }));
			const conversation = conversationSession();
			const restored = await f.context.authenticateSession(conversation.session, f.client, selected, CancellationToken.None).then(() => true, error => error.message);
			assert.deepStrictEqual({ restored, activated: f.state.selected, contextUnchanged: f.context.state.get() === selected, calls: conversation.calls }, service === 'm365'
				? { restored: true, activated: 'opaque-m365', contextUnchanged: true, calls: ['select:opaque-m365'] }
				: { restored: 'The selected Copilot service is no longer available.', activated: 'opaque-emu', contextUnchanged: false, calls: [] });
		});
	}

	test('a failed runtime restoration can be retried unless the runtime disowns the selected service', async () => {
		const f = fixture();
		await f.authenticate();
		await f.authenticate(f.credential('m365'));
		const selected = f.context.requireReady();
		await f.context.releaseSession();
		f.state.failure = 'offline';
		await assert.rejects(f.context.getSession(selected, f.runtime), /offline/);
		const afterTransientFailure = f.context.state.get() === selected;
		f.state.failure = undefined;
		f.state.accounts = [choices[1]];
		await assert.rejects(f.context.getSession(selected, f.runtime), /no longer available/);
		assert.deepStrictEqual({ afterTransientFailure, state: f.context.state.get(), released: f.state.deleted }, {
			afterTransientFailure: true, state: { kind: 'error', entraAccountId: 'entra-identity', stage: 'discovery' }, released: 3,
		});
	});

	test('a new conversation selects the saved account of the chosen service', async () => {
		const f = fixture();
		await f.authenticate();
		await f.authenticate(f.credential('m365'));
		const conversation = conversationSession();
		await f.context.authenticateSession(conversation.session, f.client, f.context.requireReady(), CancellationToken.None);
		assert.deepStrictEqual(conversation.calls, ['select:opaque-m365']);
	});

	test('signing in a new conversation restores the setup session and keeps the ready context', async () => {
		const f = fixture();
		await f.authenticate();
		await f.authenticate(f.credential('m365'));
		const context = f.context.requireReady();
		await f.context.releaseSession();
		const conversation = conversationSession();
		await f.context.authenticateSession(conversation.session, f.client, context, CancellationToken.None);
		assert.deepStrictEqual({ contextUnchanged: f.context.state.get() === context, calls: conversation.calls, created: f.state.created }, {
			contextUnchanged: true, calls: ['select:opaque-m365'], created: 2,
		});
	});

	for (const scenario of ['refused', 'missing-active', 'wrong-active-service', 'wrong-active-handle', 'wrong-active-host'] as const) {
		test(`new conversation rejects ${scenario} without changing setup`, async () => {
			const f = fixture();
			await f.authenticate();
			await f.authenticate(f.credential('m365'));
			const context = f.context.requireReady();
			const conversation = conversationSession(scenario);
			await assert.rejects(f.context.authenticateSession(conversation.session, f.client, context, CancellationToken.None));
			assert.deepStrictEqual({ calls: conversation.calls, setupUnchanged: f.context.state.get() === context }, { calls: ['select:opaque-m365'], setupUnchanged: true });
		});
	}

	test('a conversation is not signed in to an account that is no longer selected', async () => {
		const f = fixture();
		await f.authenticate();
		await f.authenticate(f.credential('m365'));
		const stale = f.context.requireReady();
		await f.context.reset();
		await f.authenticate();
		await f.authenticate(f.credential('m365'));
		const conversation = conversationSession();
		await assert.rejects(f.context.authenticateSession(conversation.session, f.client, stale, CancellationToken.None), isCancellationError);
		assert.deepStrictEqual(conversation.calls, []);
	});

	for (const source of ['request', 'authority'] as const) {
		test(`${source} cancellation ends a pending conversation sign-in`, async () => {
			const f = fixture();
			await f.authenticate();
			await f.authenticate(f.credential('m365'));
			const started = new DeferredPromise<void>();
			const selecting = new DeferredPromise<void>();
			const cancellation = store.add(new CancellationTokenSource());
			const conversation = upcastPartial<CopilotSession>({
				sessionId: 'conversation',
				rpc: upcastPartial<CopilotSession['rpc']>({
					account: upcastPartial<CopilotSession['rpc']['account']>({
						setActive: async () => { started.complete(); return selecting.p; },
						getActive: async () => { assert.fail('A cancelled sign-in must not be confirmed'); },
					}),
				}),
			});
			const rejected = assert.rejects(f.context.authenticateSession(conversation, f.client, f.context.requireReady(), cancellation.token), isCancellationError);
			await started.p;
			if (source === 'request') {
				cancellation.cancel();
			} else {
				await f.context.reset();
			}
			await rejected;
			selecting.complete();
		});
	}

	test('failed discovery exposes neither invented choices nor readiness', async () => {
		const f = fixture();
		f.state.accounts = [];
		const result = await f.authenticate();
		assert.deepStrictEqual({ result, state: f.context.state.get(), resources: f.context.getProtectedResources().map(resource => resource.resource), deleted: f.state.deleted }, {
			result: { authenticated: false }, state: { kind: 'error', entraAccountId: 'entra-identity', stage: 'discovery' },
			resources: [copilotEntraDiscoveryResource], deleted: 1,
		});
	});

	test('sign-out cancels pending discovery without publishing late choices', async () => {
		const f = fixture();
		f.state.discovery = new DeferredPromise<void>();
		const discovering = f.authenticate();
		await f.state.started.p;
		await f.authenticate({ resource: copilotEntraDiscoveryResource, token: '' });
		f.state.discovery.complete();
		assert.deepStrictEqual({ result: await discovering, state: f.context.state.get(), disconnected: f.state.disconnected, deleted: f.state.deleted, ended: f.state.ended }, {
			result: { authenticated: false }, state: { kind: 'legacy' }, disconnected: 1, deleted: 1, ended: ['entra'],
		});
	});

	test('a setup session created after sign-out is still released', async () => {
		const f = fixture();
		f.state.starting = new DeferredPromise<CopilotSession>();
		const discovering = f.authenticate();
		await f.state.creating.p;
		await f.context.reset();
		f.state.starting.complete(f.session);
		await discovering;
		assert.deepStrictEqual({ state: f.context.state.get(), disconnected: f.state.disconnected, deleted: f.state.deleted }, {
			state: { kind: 'legacy' }, disconnected: 1, deleted: 1,
		});
	});

	test('the startup gate rejects Microsoft discovery', async () => {
		const f = fixture(false);
		await assert.rejects(f.context.authenticate(f.runtime, f.credential()), /unavailable/);
		assert.deepStrictEqual({ state: f.context.state.get(), created: f.state.created }, { state: { kind: 'legacy' }, created: 0 });
	});
});
