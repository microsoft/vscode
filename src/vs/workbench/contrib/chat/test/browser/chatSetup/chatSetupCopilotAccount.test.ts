/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, raceCancellation, raceTimeout, Sequencer, timeout } from '../../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Lazy } from '../../../../../../base/common/lazy.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CopilotServiceKind, IDefaultAccount } from '../../../../../../base/common/defaultAccount.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { AuthenticateParams } from '../../../../../../platform/agentHost/common/agent.js';
import { copilotEntraClientId, copilotEntraDiscoveryResource, copilotEntraM365Audience, copilotEntraEmuAudience, copilotEntraResources, isCopilotEntraNoCredentialAnswer } from '../../../../../../platform/agentHost/common/copilotEntraAuthentication.js';
import { ProtectedResourceMetadata } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { AuthRequiredReason, INotification, NotificationType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { ROOT_STATE_URI, RootState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { AgentHostCopilotM365EnabledSettingId } from '../../../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IDialogService, IPrompt } from '../../../../../../platform/dialogs/common/dialogs.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { IProgressOptions, IProgressService } from '../../../../../../platform/progress/common/progress.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { IActivityService } from '../../../../../services/activity/common/activity.js';
import { AuthenticationSession, IAuthenticationService } from '../../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, ChatEntitlementContext, ChatEntitlementRequests } from '../../../../../services/chat/common/chatEntitlementService.js';
import { ILifecycleService } from '../../../../../services/lifecycle/common/lifecycle.js';
import { TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IExtensionsWorkbenchService } from '../../../../extensions/common/extensions.js';
import { gitHubEnterpriseUrisSetting } from '../../../../../services/accounts/common/githubEnterprise.js';
import { ChatSetupController } from '../../../browser/chatSetup/chatSetupController.js';
import { ChatSetupStep, ChatSetupStrategy, IChatSetupRunOptions } from '../../../browser/chatSetup/chatSetup.js';
import { ChatSetup } from '../../../browser/chatSetup/chatSetupRunner.js';

suite('Microsoft Copilot resource setup UI', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const discovery: ProtectedResourceMetadata = {
		resource: copilotEntraDiscoveryResource, authorization_servers: ['https://login.microsoftonline.com/organizations'],
		scopes_supported: ['User.Read'], required: false,
	};
	const services: readonly ProtectedResourceMetadata[] = [
		{ resource: copilotEntraResources.get(copilotEntraEmuAudience)!, resource_name: 'GitHub Copilot', authorization_servers: discovery.authorization_servers, scopes_supported: [`${copilotEntraEmuAudience}/user_impersonation`], required: false },
		{ resource: copilotEntraResources.get(copilotEntraM365Audience)!, resource_name: 'Microsoft 365 Copilot', authorization_servers: discovery.authorization_servers, scopes_supported: [`${copilotEntraM365Audience}/.default`], required: false },
	];
	const unrelated: ProtectedResourceMetadata = { resource: 'https://other.example', scopes_supported: ['unrelated'] };
	/** A credential the host asks for, which unlike a service it offers carries no name. */
	const requirement: ProtectedResourceMetadata = { resource: services[0].resource, authorization_servers: services[0].authorization_servers, scopes_supported: services[0].scopes_supported, required: false };

	function fixture() {
		const changed = store.add(new Emitter<RootState>());
		const exited = store.add(new Emitter<number>());
		const notifications = store.add(new Emitter<INotification>());
		const available = observableValue('connectionAvailable', true);
		let root: RootState | Error = { agents: [] };
		const calls: string[] = [];
		/** The results of `commandCenter.chatInstall`, each with its provider. */
		const installs: string[] = [];
		const events: string[] = [];
		const deliveries: AuthenticateParams[] = [];
		const account = { id: 'opaque-account', label: 'Microsoft Account' };
		const state = {
			offered: services, pick: undefined as number | undefined, sessions: [] as AuthenticationSession[],
			credentialAccount: account, credentialScopes: undefined as readonly string[] | undefined,
			silentCredential: true, needsServiceConsent: false, rejectResource: undefined as string | undefined,
			signIn: undefined as Promise<void> | undefined, publication: undefined as Promise<void> | undefined,
			activation: undefined as Promise<void> | undefined, retry: false,
			discovery: undefined as DeferredPromise<void> | undefined,
			challenge: undefined as ProtectedResourceMetadata | undefined, challengeBeforePublication: false, challengeSatisfiedElsewhere: false,
			leftover: undefined as ProtectedResourceMetadata | undefined,
			refused: undefined as ProtectedResourceMetadata | undefined,
			consentError: undefined as Error | undefined, finishDiscoveryOnCredential: false, progress: false,
			cancelProgress: undefined as (() => void) | undefined,
			/** The service choices as handed to the dialog service, which stacks the buttons in this order; the first is the default one. */
			prompts: [] as (Pick<IPrompt<unknown>, 'type' | 'message' | 'detail' | 'cancelButton' | 'custom'> & { readonly buttons: readonly string[] })[],
			/** While set, the service choice stays open until its token is cancelled, and is answered only then. */
			promptStaysOpen: false,
			defaultAccount: null as IDefaultAccount | null, accountKept: true, remembered: [] as { id: string; service: CopilotServiceKind }[], forgotten: 0, started: 0, deliveredBeforeInstall: undefined as number | undefined,
			/** While set, the remembered account is stored at once but the update that follows it does not finish. */
			rememberPending: undefined as DeferredPromise<void> | undefined,
			/** The GitHub sign-ins asked of the default account service, with the default account each found. */
			linked: [] as { options: unknown; defaultAccount: string | undefined }[], linkError: undefined as Error | undefined,
		};
		const publish = (resources: readonly ProtectedResourceMetadata[]) => {
			root = { agents: [{ provider: 'different-advertised-copilot-id', displayName: 'Agent', description: '', models: [], protectedResources: [...resources] }] };
			changed.fire(root);
		};
		publish([unrelated, discovery]);
		const subscription = { get value() { return root; }, get verifiedValue() { return root instanceof Error ? undefined : root; }, onDidChange: changed.event, onDidError: Event.None, onWillApplyAction: Event.None, onDidApplyAction: Event.None };
		const signInStarted = new DeferredPromise<void>();
		const discoveryDelivered = new DeferredPromise<void>();
		const activationStarted = new DeferredPromise<void>();
		const retryShown = new DeferredPromise<void>();
		const promptShown = new DeferredPromise<void>();
		const challengeAnswered = new DeferredPromise<void>();
		const consentFailed = new DeferredPromise<void>();
		const rememberStarted = new DeferredPromise<void>();
		const isRefused = (scopes: readonly string[]) => !!state.refused?.scopes_supported?.every(scope => scopes.includes(scope));
		const host = upcastPartial<IAgentHostService>({
			connectionAvailable: available, rootState: subscription, onAgentHostExit: exited.event, onDidNotification: notifications.event,
			startAgentHost() { state.started++; },
			authenticate: async request => {
				deliveries.push(request);
				if (!request.token) {
					events.push(`empty token for ${request.resource === discovery.resource ? 'discovery' : request.resource}`);
					// Like the real host, keep the account for a "no credential" answer to a credential it is waiting for. Any other empty token signs out.
					if (!isCopilotEntraNoCredentialAnswer(request) || request.resource !== state.challenge?.resource) {
						publish([unrelated, discovery]);
					}
					return { authenticated: true };
				}
				if (state.rejectResource === request.resource) {
					return { authenticated: false };
				}
				if (request.resource === discovery.resource) {
					const pending = state.discovery;
					if (state.challenge) {
						const challenge: INotification = { type: NotificationType.AuthRequired, channel: ROOT_STATE_URI, resource: state.challenge, reason: AuthRequiredReason.Required };
						if (state.challengeBeforePublication) {
							notifications.fire(challenge);
						}
						publish([discovery, state.challenge]);
						if (!state.challengeBeforePublication) {
							notifications.fire(challenge);
						}
						if (state.challengeSatisfiedElsewhere) {
							publish([discovery]);
						}
					}
					void discoveryDelivered.complete();
					await pending?.p;
					// Like the real host, keep advertising a requirement that was never given a credential.
					const challenged = state.challenge;
					const outstanding = [
						...(state.leftover ? [state.leftover] : []),
						...(challenged && !state.challengeSatisfiedElsewhere && !state.offered.some(offered => offered.resource === challenged.resource)
							&& !deliveries.some(delivery => delivery.token && delivery.resource === challenged.resource) ? [challenged] : []),
					];
					if (state.publication) {
						publish([discovery, ...outstanding]);
						void state.publication.then(() => publish([discovery, ...outstanding, ...state.offered]));
					} else {
						publish([discovery, ...outstanding, ...state.offered]);
					}
				} else {
					if (request.resource === state.challenge?.resource) {
						void challengeAnswered.complete();
						if (state.finishDiscoveryOnCredential) {
							void state.discovery?.complete();
						}
					}
					void activationStarted.complete();
					await state.activation;
				}
				return { authenticated: true };
			},
		});
		const configuration = new TestConfigurationService({ [AgentHostCopilotM365EnabledSettingId]: true });
		const context = store.add(new ChatEntitlementContext(store.add(new MockContextKeyService()), store.add(new TestStorageService()), new NullLogService(), configuration, NullTelemetryService));
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IAgentHostService, host);
		instantiation.stub(IConfigurationService, configuration);
		instantiation.stub(ITelemetryService, {
			...NullTelemetryService,
			publicLog2: (name: string, data?: object) => {
				const event: Partial<Record<'installResult' | 'provider', string>> = { ...data };
				if (name === 'commandCenter.chatInstall') {
					installs.push(`${event.installResult} ${event.provider}`);
				}
			},
		});
		instantiation.stub(ILogService, new NullLogService());
		instantiation.stub(IProductService, { quality: 'stable' });
		instantiation.stub(IActivityService, { showViewContainerActivity: () => Disposable.None });
		instantiation.stub(IProgressService, {
			withProgress: async (options: IProgressOptions & { readonly command?: string }, task, onDidCancel) => {
				state.progress = true;
				state.cancelProgress = options.cancellable && !options.command ? onDidCancel : undefined;
				try {
					return await task({ report() { } });
				} finally {
					state.progress = false;
					state.cancelProgress = undefined;
				}
			}
		});
		instantiation.stub(IExtensionsWorkbenchService, { local: [], install: async () => { calls.push('install'); state.deliveredBeforeInstall = deliveries.length; return undefined!; } });
		instantiation.stub(ILifecycleService, { willShutdown: false });
		instantiation.stub(IDefaultAccountService, {
			getDefaultAccountAuthenticationProvider: () => ({ id: 'github', name: 'GitHub', enterprise: false }),
			get currentDefaultAccount() { return state.defaultAccount; },
			rememberMicrosoftAccount: async (remembered, service) => {
				state.remembered.push({ id: remembered.id, service });
				state.defaultAccount = state.accountKept ? { authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false }, sessionId: 'microsoft-session', accountName: remembered.label, enterprise: false } : null;
				void rememberStarted.complete();
				await state.rememberPending?.p;
			},
			forgetMicrosoftAccount: async () => { await timeout(0); events.push('forgotten'); state.forgotten++; state.defaultAccount = null; },
			signIn: async options => {
				state.linked.push({ options, defaultAccount: state.defaultAccount?.accountName });
				if (state.linkError) {
					throw state.linkError;
				}
				return null;
			},
		});
		instantiation.stub(IWorkspaceTrustManagementService, { isWorkspaceTrusted: () => true });
		instantiation.stub(IWorkspaceTrustRequestService, { requestWorkspaceTrust: async () => true });
		instantiation.stub(IDialogService, {
			confirm: async () => {
				calls.push('retry');
				void retryShown.complete();
				const confirmed = state.retry;
				state.retry = false;
				state.rejectResource = undefined;
				return { confirmed };
			},
			prompt: async <T>(prompt: IPrompt<T>) => {
				const buttons = prompt.buttons ?? [];
				state.prompts.push({ type: prompt.type, message: prompt.message, detail: prompt.detail, buttons: buttons.map(button => button.label), cancelButton: prompt.cancelButton, custom: prompt.custom });
				if (state.promptStaysOpen) {
					void promptShown.complete();
					assert.ok(prompt.token);
					await raceCancellation(new DeferredPromise<void>().p, prompt.token);
				}
				return { result: state.pick === undefined ? undefined : await buttons[state.pick].run({}) };
			}
		});
		instantiation.stub(IQuickInputService, {});
		const credential = (scopes: readonly string[]): AuthenticationSession => ({ id: 'microsoft-session', account: state.credentialAccount, scopes: state.credentialScopes ?? scopes, accessToken: 'synthetic', expiresAfter: 120000 });
		instantiation.stub(IAuthenticationService, {
			getSessions: async (provider, scopes, options) => {
				assert.strictEqual(provider, 'microsoft');
				if (!scopes) {
					return state.sessions;
				}
				assert.deepStrictEqual([options?.clientId, options?.authorizationServer?.toString(), options?.account?.id], [copilotEntraClientId, discovery.authorization_servers![0], account.id]);
				assert.ok(Array.isArray(scopes));
				const granted = state.sessions.some(session => scopes.every(scope => session.scopes.includes(scope)));
				return state.silentCredential && !isRefused(scopes) && (!state.needsServiceConsent || scopes.includes('User.Read') || granted) ? [credential(scopes)] : [];
			},
			createSession: async (_provider, scopes, options) => {
				calls.push('signIn');
				assert.deepStrictEqual([options?.clientId, options?.authorizationServer?.toString()], [copilotEntraClientId, discovery.authorization_servers![0]]);
				void signInStarted.complete();
				await state.signIn;
				assert.ok(Array.isArray(scopes));
				if (state.consentError && (!state.refused || isRefused(scopes))) {
					void consentFailed.complete();
					throw state.consentError;
				}
				const session = credential(scopes);
				state.sessions = [session];
				return session;
			},
		});
		const requests = upcastPartial<ChatEntitlementRequests>({ signIn: async () => { calls.push('legacy'); return {}; } });
		const controller = store.add(instantiation.createInstance(ChatSetupController, context, requests));
		const runner = instantiation.createInstance(ChatSetup, context, new Lazy(() => controller));
		const run = (cancellationToken?: CancellationTokenSource['token'], options?: Pick<IChatSetupRunOptions, 'returnCopilotServices' | 'copilotService'>) => runner.run({ setupStrategy: ChatSetupStrategy.SetupWithMicrosoftProvider, disableChatViewReveal: true, cancellationToken, ...options });
		return {
			host, publish, events, failRootState: () => { root = new Error('The agent host state is unavailable.'); }, available, state, calls, installs, deliveries, context, configuration, controller, requests, instantiation, run, account, credential, signInStarted, discoveryDelivered, activationStarted, notifications, retryShown, promptShown, challengeAnswered, consentFailed, rememberStarted,
			disconnect: () => { available.set(false, undefined); exited.fire(0); }
		};
	}

	for (const beforePublication of [false, true]) {
		test(`answers nested consent while discovery is still pending${beforePublication ? ' when the challenge precedes its resource' : ''}`, async () => {
			const f = fixture();
			const discovery = new DeferredPromise<void>();
			f.state.discovery = discovery;
			f.state.sessions = [f.credential(['User.Read'])];
			f.state.offered = [services[0]];
			f.state.challenge = services[0];
			f.state.challengeBeforePublication = beforePublication;
			f.state.needsServiceConsent = true;
			f.state.finishDiscoveryOnCredential = true;
			const cancellation = store.add(new CancellationTokenSource());
			const pending = f.run(cancellation.token);
			try {
				const result = await raceTimeout(pending, 500);
				assert.deepStrictEqual({ success: result?.success, answered: f.challengeAnswered.isResolved, calls: f.calls, resources: f.deliveries.map(request => request.resource), scopes: f.state.sessions.map(session => session.scopes) }, {
					success: true, answered: true, calls: ['signIn', 'install'], resources: [copilotEntraDiscoveryResource, services[0].resource, services[0].resource], scopes: [services[0].scopes_supported],
				});
			} finally {
				cancellation.cancel();
				await discovery.complete();
				await pending;
			}
		});
	}

	test('a requirement satisfied elsewhere before its prompt starts does not fail choosing that service', async () => {
		const f = fixture();
		const pendingDiscovery = new DeferredPromise<void>();
		f.state.discovery = pendingDiscovery;
		f.state.sessions = [f.credential(['User.Read'])];
		f.state.offered = [services[0]];
		f.state.challenge = services[0];
		f.state.challengeSatisfiedElsewhere = true;
		const cancellation = store.add(new CancellationTokenSource());
		const pending = f.run(cancellation.token);
		try {
			await f.discoveryDelivered.p;
			const returnedBeforeHostResult = await raceTimeout(pending, 50) !== undefined;
			await pendingDiscovery.complete();
			const result = await raceTimeout(pending, 500);
			assert.deepStrictEqual({ returnedBeforeHostResult, success: result?.success, calls: f.calls, delivered: f.deliveries.map(request => request.resource) }, {
				returnedBeforeHostResult: false, success: true, calls: ['install'], delivered: [discovery.resource, services[0].resource],
			});
		} finally {
			cancellation.cancel();
			await pendingDiscovery.complete();
			await pending;
		}
	});

	test('a queued requirement satisfied elsewhere does not fail the service already chosen', async () => {
		const f = fixture();
		const pendingDiscovery = new DeferredPromise<void>();
		const prompt = new DeferredPromise<void>();
		f.state.discovery = pendingDiscovery;
		f.state.sessions = [f.credential(['User.Read'])];
		f.state.offered = [services[1]];
		f.state.challenge = requirement;
		f.state.refused = services[0];
		f.state.consentError = new CancellationError();
		f.state.signIn = prompt.p;
		const cancellation = store.add(new CancellationTokenSource());
		const pending = f.run(cancellation.token);
		try {
			await raceTimeout(f.signInStarted.p, 500);
			const requirement: ProtectedResourceMetadata = { resource: services[1].resource, authorization_servers: services[1].authorization_servers, scopes_supported: services[1].scopes_supported, required: false };
			f.publish([discovery, services[0], requirement]);
			f.notifications.fire({ type: NotificationType.AuthRequired, channel: ROOT_STATE_URI, resource: requirement, reason: AuthRequiredReason.Required });
			await pendingDiscovery.complete();
			const returnedBehindOpenPrompt = await raceTimeout(pending, 50) !== undefined;
			await prompt.complete();
			const result = await raceTimeout(pending, 500);
			assert.deepStrictEqual({ returnedBehindOpenPrompt, success: result?.success, calls: f.calls, delivered: f.deliveries.map(request => request.resource) }, {
				returnedBehindOpenPrompt: false, success: true, calls: ['signIn', 'install'], delivered: [discovery.resource, services[0].resource, services[1].resource],
			});
		} finally {
			cancellation.cancel();
			await prompt.complete();
			await pendingDiscovery.complete();
			await pending;
		}
	});

	for (const [kind, consentError] of [['refused', new Error('access_denied')], ['declined', new CancellationError()]] as const) {
		test(`a ${kind} permission for one service sends the host an empty token that names the account, and setup succeeds with the other service`, async () => {
			const f = fixture();
			const pendingDiscovery = new DeferredPromise<void>();
			f.state.discovery = pendingDiscovery;
			f.state.sessions = [f.credential(['User.Read'])];
			f.state.offered = [services[1]];
			f.state.challenge = requirement;
			f.state.refused = services[0];
			f.state.consentError = consentError;
			const cancellation = store.add(new CancellationTokenSource());
			const pending = f.run(cancellation.token);
			try {
				await raceTimeout(f.consentFailed.p, 500);
				f.notifications.fire({ type: NotificationType.AuthRequired, channel: ROOT_STATE_URI, resource: requirement, reason: AuthRequiredReason.Required });
				const beforeHostResult = { returned: await raceTimeout(pending, 50) !== undefined, failureShown: f.retryShown.isSettled };
				await pendingDiscovery.complete();
				const result = await raceTimeout(pending, 500);
				const accountId = '["microsoft","opaque-account",null]';
				assert.deepStrictEqual({ beforeHostResult, success: result?.success, choices: f.state.prompts.length, calls: f.calls, delivered: f.deliveries.map(request => ({ resource: request.resource, scopes: request.scopes, credential: !!request.token, accountId: request.accountId })) }, {
					beforeHostResult: { returned: false, failureShown: false }, success: true, choices: 0, calls: ['signIn', 'install'],
					delivered: [
						{ resource: discovery.resource, scopes: discovery.scopes_supported, credential: true, accountId },
						{ resource: services[0].resource, scopes: services[0].scopes_supported, credential: false, accountId },
						{ resource: services[1].resource, scopes: services[1].scopes_supported, credential: true, accountId },
					],
				});
			} finally {
				cancellation.cancel();
				await pendingDiscovery.complete();
				await pending;
			}
		});
	}

	test('a permission declined after another client supplied that credential tells the host nothing, as an empty token would then end the account', async () => {
		const f = fixture();
		const publication = new DeferredPromise<void>();
		const prompt = new DeferredPromise<void>();
		f.state.publication = publication.p;
		f.state.sessions = [f.credential(['User.Read'])];
		f.state.offered = [services[1]];
		f.state.challenge = requirement;
		f.state.refused = services[0];
		f.state.consentError = new CancellationError();
		f.state.signIn = prompt.p;
		const pending = f.run();
		await raceTimeout(f.signInStarted.p, 500);
		// Another client supplied the credential, so the host no longer asks for it.
		f.publish([discovery]);
		await prompt.complete();
		await raceTimeout(f.consentFailed.p, 500);
		await timeout(0);
		await publication.complete();
		const result = await raceTimeout(pending, 500);
		assert.deepStrictEqual({ success: result?.success, emptyTokens: f.deliveries.filter(request => !request.token).map(request => request.resource) }, { success: true, emptyTokens: [] });
	});

	test('a setup cancelled while a service permission is being asked for tells the host nothing about that service', async () => {
		const f = fixture();
		const pendingDiscovery = new DeferredPromise<void>();
		f.state.discovery = pendingDiscovery;
		f.state.sessions = [f.credential(['User.Read'])];
		f.state.challenge = requirement;
		f.state.refused = services[0];
		f.state.signIn = new DeferredPromise<void>().p;
		const cancellation = store.add(new CancellationTokenSource());
		const pending = f.run(cancellation.token);
		await raceTimeout(f.signInStarted.p, 500);
		cancellation.cancel();
		await pendingDiscovery.complete();
		await pending;
		await timeout(0);
		assert.deepStrictEqual(f.deliveries.filter(request => !request.token).map(request => request.resource), [discovery.resource]);
	});

	test('a requirement left advertised by an earlier attempt is not offered as a service', async () => {
		const f = fixture();
		f.state.sessions = [f.credential(['User.Read'])];
		f.state.offered = [services[1]];
		f.state.leftover = requirement;
		f.publish([discovery, requirement, services[1]]);
		const result = await raceTimeout(f.run(), 500);
		assert.deepStrictEqual({ success: result?.success, choices: f.state.prompts.length, delivered: f.deliveries.map(request => request.resource) }, {
			success: true, choices: 0, delivered: [discovery.resource, services[1].resource],
		});
	});

	test('a requirement the host is still asking for is not mistaken for a published service', async () => {
		const f = fixture();
		const publication = new DeferredPromise<void>();
		f.state.publication = publication.p;
		f.state.sessions = [f.credential(['User.Read'])];
		f.state.offered = [services[1]];
		f.state.challenge = requirement;
		f.state.refused = services[0];
		f.state.consentError = new Error('access_denied');
		const pending = f.run();
		await raceTimeout(f.consentFailed.p, 500);
		const beforePublication = { returned: await raceTimeout(pending, 50) !== undefined, failureShown: f.retryShown.isSettled, choices: f.state.prompts.length };
		await publication.complete();
		const result = await raceTimeout(pending, 500);
		assert.deepStrictEqual({ beforePublication, success: result?.success, choices: f.state.prompts.length, delivered: f.deliveries.map(request => request.resource) }, {
			beforePublication: { returned: false, failureShown: false, choices: 0 }, success: true, choices: 0, delivered: [discovery.resource, services[0].resource, services[1].resource],
		});
	});

	test('a declined permission leaves the outcome to the host, and Cancel after its failure retains sign-in', async () => {
		const f = fixture();
		const pendingDiscovery = new DeferredPromise<void>();
		f.state.discovery = pendingDiscovery;
		f.state.sessions = [f.credential(['User.Read'])];
		f.state.challenge = services[0];
		f.state.refused = services[0];
		f.state.consentError = new CancellationError();
		const cancellation = store.add(new CancellationTokenSource());
		const pending = f.run(cancellation.token);
		try {
			await raceTimeout(f.consentFailed.p, 500);
			const failureShownBeforeHostResult = await raceTimeout(pending, 50) !== undefined || f.retryShown.isSettled;
			await pendingDiscovery.error(new Error('No usable service'));
			const result = await raceTimeout(pending, 500);
			assert.deepStrictEqual({
				failureShownBeforeHostResult, success: result?.success, handled: result?.errorAlreadyHandled,
				calls: f.calls, emptyTokens: f.deliveries.filter(request => !request.token).map(request => request.resource),
				signedIn: f.state.sessions.length,
			}, {
				failureShownBeforeHostResult: false, success: false, handled: true, calls: ['signIn', 'retry'],
				emptyTokens: [services[0].resource, discovery.resource], signedIn: 1,
			});
		} finally {
			cancellation.cancel();
			await pendingDiscovery.complete();
			await pending;
		}
	});

	test('a provider sign-in failure does not revoke a binding setup never started', async () => {
		const f = fixture();
		f.state.consentError = new Error('Provider sign-in failed');
		const result = await f.run();
		assert.deepStrictEqual({ success: result.success, calls: f.calls, deliveries: f.deliveries }, {
			success: false, calls: ['signIn', 'retry'], deliveries: [],
		});
	});

	test('a repeated answered challenge fails without prompting again', async () => {
		const f = fixture();
		const pendingDiscovery = new DeferredPromise<void>();
		f.state.discovery = pendingDiscovery;
		f.state.sessions = [f.credential(['User.Read'])];
		f.state.challenge = services[0];
		f.state.needsServiceConsent = true;
		const cancellation = store.add(new CancellationTokenSource());
		const pending = f.run(cancellation.token);
		try {
			await raceTimeout(f.challengeAnswered.p, 500);
			f.notifications.fire({ type: NotificationType.AuthRequired, channel: ROOT_STATE_URI, resource: services[0], reason: AuthRequiredReason.Required });
			const result = await raceTimeout(pending, 500);
			assert.deepStrictEqual({ answered: f.challengeAnswered.isResolved, success: result?.success, calls: f.calls, revoked: f.deliveries.filter(request => !request.token).length }, {
				answered: true, success: false, calls: ['signIn', 'retry'], revoked: 1,
			});
		} finally {
			cancellation.cancel();
			await pendingDiscovery.complete();
			await pending;
		}
	});

	for (const cancelRetry of [false, true]) {
		test(`Retry after an early failure stays in progress behind the old request${cancelRetry ? ' and can be cancelled' : ''}`, async () => {
			const f = fixture();
			const oldDiscovery = new DeferredPromise<void>();
			const newDiscovery = new DeferredPromise<void>();
			const queued = new DeferredPromise<void>();
			const requests: AuthenticateParams[] = [];
			const sequence = new Sequencer();
			const authenticate = f.host.authenticate;
			f.host.authenticate = request => {
				if (request.resource !== discovery.resource || !request.token) {
					return authenticate(request);
				}
				requests.push(request);
				if (requests.length === 2) {
					void queued.complete();
				}
				return sequence.queue(() => authenticate(request));
			};
			f.state.discovery = oldDiscovery;
			f.state.sessions = [f.credential(['User.Read'])];
			f.state.offered = [services[0]];
			f.state.challenge = services[0];
			f.state.needsServiceConsent = true;
			f.state.retry = true;
			const cancellation = store.add(new CancellationTokenSource());
			const pending = f.run(cancellation.token);
			try {
				await raceTimeout(f.challengeAnswered.p, 500);
				f.notifications.fire({ type: NotificationType.AuthRequired, channel: ROOT_STATE_URI, resource: services[0], reason: AuthRequiredReason.Required });
				await raceTimeout(f.retryShown.p, 500);
				f.state.discovery = newDiscovery;
				f.state.finishDiscoveryOnCredential = true;
				await raceTimeout(queued.p, 500);
				const waiting = { queued: queued.isResolved, step: f.controller.step, progress: f.state.progress, oldPending: !oldDiscovery.isSettled };
				if (cancelRetry) {
					f.state.cancelProgress?.();
				} else {
					await oldDiscovery.error(new Error('Old discovery timed out'));
				}
				const result = await raceTimeout(pending, 500);
				assert.deepStrictEqual({
					waiting, returned: result !== undefined, success: result?.success,
					retries: f.calls.filter(call => call === 'retry').length, installed: f.calls.includes('install'),
					revoked: f.deliveries.filter(request => !request.token).length,
				}, {
					waiting: { queued: true, step: ChatSetupStep.SigningIn, progress: true, oldPending: true },
					returned: true, success: cancelRetry ? undefined : true, retries: 1, installed: !cancelRetry, revoked: cancelRetry ? 1 : 0,
				});
			} finally {
				cancellation.cancel();
				await oldDiscovery.complete();
				await newDiscovery.complete();
				await pending;
			}
		});
	}

	for (const lateError of [false, true]) {
		test(`a late discovery ${lateError ? 'error' : 'result'} after Cancel cannot overwrite a newer setup or reopen failure UI`, async () => {
			const f = fixture();
			const oldDiscovery = new DeferredPromise<void>();
			f.state.discovery = oldDiscovery;
			f.state.sessions = [f.credential(['User.Read'])];
			f.state.challenge = services[0];
			f.state.needsServiceConsent = true;
			const cancellation = store.add(new CancellationTokenSource());
			const pending = f.run(cancellation.token);
			try {
				await raceTimeout(f.challengeAnswered.p, 500);
				f.notifications.fire({ type: NotificationType.AuthRequired, channel: ROOT_STATE_URI, resource: services[0], reason: AuthRequiredReason.Required });
				const failed = await raceTimeout(pending, 500);
				f.state.discovery = undefined;
				f.state.challenge = undefined;
				f.state.offered = [services[1]];
				const fresh = await f.run();
				if (lateError) {
					await oldDiscovery.error(new Error('Late native failure'));
				} else {
					await oldDiscovery.complete();
				}
				f.notifications.fire({ type: NotificationType.AuthRequired, channel: ROOT_STATE_URI, resource: services[0], reason: AuthRequiredReason.Required });
				await pending;
				assert.deepStrictEqual({
					failed: failed?.success, fresh: fresh.success, completed: f.context.state.completed, step: f.controller.step,
					retries: f.calls.filter(call => call === 'retry').length, installs: f.calls.filter(call => call === 'install').length,
				}, { failed: false, fresh: true, completed: true, step: ChatSetupStep.Initial, retries: 1, installs: 1 });
			} finally {
				cancellation.cancel();
				await oldDiscovery.complete();
				await pending;
			}
		});
	}

	for (const pick of [0, 1]) {
		test(`ordinary discovery authentication asks which of two services to use and authenticates only choice ${pick}`, async () => {
			const f = fixture();
			// The host offers Microsoft 365 Copilot first.
			f.state.offered = [services[1], services[0]];
			f.state.pick = pick;
			const result = await f.run();
			assert.deepStrictEqual({
				success: result.success, completed: f.context.state.completed, calls: f.calls,
				choices: f.state.prompts, delivered: f.deliveries,
				remembered: f.state.remembered, linked: f.state.linked,
			}, {
				success: true, completed: true, calls: ['signIn', 'install'],
				choices: [{ type: 'none', message: 'Choose a Copilot Service', detail: 'Your Microsoft account can use more than one Copilot service.', buttons: ['GitHub Copilot', 'Microsoft 365 Copilot'], cancelButton: true, custom: { icon: Codicon.copilotLarge, alignment: 'vertical' } }],
				delivered: [discovery, services[pick]].map(resource => ({
					resource: resource.resource, scopes: resource.scopes_supported, token: 'synthetic', expiresIn: 120,
					accountId: '["microsoft","opaque-account",null]',
				})),
				remembered: [{ id: f.account.id, service: pick === 0 ? 'github' : 'm365' }],
				// Only the GitHub service has a GitHub account to link.
				linked: pick === 0 ? [{ options: { provider: 'microsoft', account: f.account }, defaultAccount: f.account.label }] : [],
			});
		});
	}

	test('a published service name is the label of its button, unchanged', async () => {
		const f = fixture();
		// The dialog service reads a doubled ampersand as a mnemonic and a single one as itself.
		f.state.offered = [services[0], { ...services[1], resource_name: 'Research & Development Copilot' }];
		await f.run();
		assert.deepStrictEqual(f.state.prompts.map(prompt => prompt.buttons), [['GitHub Copilot', 'Research & Development Copilot']]);
	});

	for (const answeredLate of [false, true]) {
		test(`the agent host exiting while the service choice is open ends setup without a choice${answeredLate ? ', also when a service is then chosen' : ''}`, async () => {
			const f = fixture();
			f.state.promptStaysOpen = true;
			f.state.pick = answeredLate ? 0 : undefined;
			const pending = f.run();
			await f.promptShown.p;
			f.disconnect();
			const result = await raceTimeout(pending, 500);
			assert.deepStrictEqual({ returned: result !== undefined, success: result?.success, calls: f.calls, delivered: f.deliveries.map(request => request.resource), completed: f.context.state.completed }, {
				returned: true, success: undefined, calls: ['signIn'], delivered: [discovery.resource], completed: undefined,
			});
		});
	}

	test('setup sends no credential of its own for a challenge once the host names the services', async () => {
		const f = fixture();
		f.state.pick = 1;
		f.state.challenge = requirement;
		const result = await f.run();
		assert.deepStrictEqual({ success: result.success, answered: f.challengeAnswered.isResolved, delivered: f.deliveries.map(request => request.resource) }, {
			success: true, answered: false, delivered: [discovery.resource, services[1].resource],
		});
	});

	test('waits for resource publication after the accepted discovery response', async () => {
		const f = fixture();
		const publication = new DeferredPromise<void>();
		f.state.publication = publication.p;
		f.state.offered = [services[1]];
		const pending = f.run();
		await f.discoveryDelivered.p;
		const before = { choices: f.state.prompts.length, delivered: f.deliveries.length, completed: f.context.state.completed };
		await publication.complete();
		const result = await pending;
		assert.deepStrictEqual({ before, success: result.success, choices: f.state.prompts.length, resources: f.deliveries.map(request => request.resource) }, {
			before: { choices: 0, delivered: 1, completed: undefined }, success: true, choices: 0, resources: [discovery.resource, services[1].resource],
		});
	});

	test('chooser cancellation retains sign-in and resume offers both services again', async () => {
		const f = fixture();
		const first = await f.run();
		const canceled = { result: first.success, resources: f.deliveries.map(request => request.resource), completed: f.context.state.completed };
		f.state.pick = 1;
		const second = await f.run();
		assert.deepStrictEqual({ canceled, resumed: second.success, choices: f.state.prompts.length, signIns: f.calls.filter(call => call === 'signIn').length }, {
			canceled: { result: undefined, resources: [discovery.resource], completed: undefined }, resumed: true, choices: 2, signIns: 1,
		});
	});

	test('a caller that asks itself gets the offered services, GitHub Copilot first, and the service it then names is set up without a dialog or a second sign-in', async () => {
		const f = fixture();
		// The host offers Microsoft 365 Copilot first.
		f.state.offered = [services[1], services[0]];
		const first = await f.run(undefined, { returnCopilotServices: true });
		const returned = { success: first.success, services: first.copilotServices, completed: f.context.state.completed, delivered: f.deliveries.map(request => request.resource), remembered: [...f.state.remembered] };
		const second = await f.run(undefined, { copilotService: 'm365' });
		assert.deepStrictEqual({
			returned, named: { success: second.success, services: second.copilotServices, completed: f.context.state.completed, remembered: f.state.remembered },
			choices: f.state.prompts.length, calls: f.calls, delivered: f.deliveries.map(request => request.resource),
		}, {
			returned: {
				success: undefined, services: [{ service: 'github', label: 'GitHub Copilot' }, { service: 'm365', label: 'Microsoft 365 Copilot' }],
				completed: undefined, delivered: [discovery.resource], remembered: [],
			},
			named: { success: true, services: undefined, completed: true, remembered: [{ id: f.account.id, service: 'm365' }] },
			choices: 0, calls: ['signIn', 'install'], delivered: [discovery.resource, discovery.resource, services[1].resource],
		});
	});

	test('a named service is used and nothing is returned when the caller also asks for the offered services', async () => {
		const f = fixture();
		const result = await f.run(undefined, { returnCopilotServices: true, copilotService: 'github' });
		assert.deepStrictEqual({ success: result.success, services: result.copilotServices, choices: f.state.prompts.length, remembered: f.state.remembered }, {
			success: true, services: undefined, choices: 0, remembered: [{ id: f.account.id, service: 'github' }],
		});
	});

	test('an account offered one service is set up without a question, also for a caller that asks itself', async () => {
		const f = fixture();
		f.state.offered = [services[1]];
		const result = await f.run(undefined, { returnCopilotServices: true });
		assert.deepStrictEqual({ success: result.success, services: result.copilotServices, choices: f.state.prompts.length, remembered: f.state.remembered }, {
			success: true, services: undefined, choices: 0, remembered: [{ id: f.account.id, service: 'm365' }],
		});
	});

	test('a named service that is not offered fails setup, and the offered one is not taken in its place', async () => {
		const f = fixture();
		f.state.offered = [services[0]];
		const result = await f.run(undefined, { copilotService: 'm365' });
		assert.deepStrictEqual({ success: result.success, handled: result.errorAlreadyHandled, error: result.error?.message, calls: f.calls, remembered: f.state.remembered, completed: f.context.state.completed }, {
			success: false, handled: true, error: 'The selected Copilot service is no longer offered by the agent host.', calls: ['signIn', 'retry'], remembered: [], completed: undefined,
		});
	});

	test('Retry after a failure sets up the named service without asking', async () => {
		const f = fixture();
		f.state.rejectResource = services[1].resource;
		f.state.retry = true;
		const result = await f.run(undefined, { copilotService: 'm365' });
		assert.deepStrictEqual({ success: result.success, choices: f.state.prompts.length, calls: f.calls, remembered: f.state.remembered }, {
			success: true, choices: 0, calls: ['signIn', 'retry', 'install'], remembered: [{ id: f.account.id, service: 'm365' }],
		});
	});

	test('a setup that fails for a caller that asks itself shows its Retry box once and reports the failure as handled', async () => {
		const f = fixture();
		f.state.rejectResource = discovery.resource;
		const result = await f.run(undefined, { returnCopilotServices: true });
		assert.deepStrictEqual({ success: result.success, handled: result.errorAlreadyHandled, services: result.copilotServices, calls: f.calls }, {
			success: false, handled: true, services: undefined, calls: ['signIn', 'retry'],
		});
	});

	for (const rejected of [discovery, services[1]]) {
		test(`rejected authentication for ${rejected.resource} cannot complete setup`, async () => {
			const f = fixture();
			f.state.offered = [services[1]];
			f.state.rejectResource = rejected.resource;
			const result = await f.run();
			assert.deepStrictEqual({ success: result.success, handled: result.errorAlreadyHandled, calls: f.calls, completed: f.context.state.completed }, {
				success: false, handled: true, calls: ['signIn', 'retry'], completed: undefined,
			});
		});
	}

	test('retry reuses Microsoft sign-in after a discovery failure', async () => {
		const f = fixture();
		f.state.offered = [services[1]];
		f.state.rejectResource = discovery.resource;
		f.state.retry = true;
		assert.deepStrictEqual({ result: (await f.run()).success, calls: f.calls }, { result: true, calls: ['signIn', 'retry', 'install'] });
	});

	test('concurrent callers share the same handled authentication failure', async () => {
		const f = fixture();
		f.state.rejectResource = discovery.resource;
		const results = await Promise.all([f.run(), f.run()]);
		assert.deepStrictEqual({ sameResult: results[0] === results[1], success: results[0].success, handled: results[0].errorAlreadyHandled, calls: f.calls, delivered: f.deliveries.length }, {
			sameResult: true, success: false, handled: true, calls: ['signIn', 'retry'], delivered: 2,
		});
	});

	test('a cold host is started before waiting for connection availability', async () => {
		const f = fixture();
		f.state.offered = [services[1]];
		f.available.set(false, undefined);
		f.host.startAgentHost = () => {
			f.calls.push('start');
			f.available.set(true, undefined);
		};
		assert.deepStrictEqual({ success: (await f.run()).success, calls: f.calls }, { success: true, calls: ['start', 'signIn', 'install'] });
	});

	test('cancelling native sign-in releases the shared runner and ignores late credentials', async () => {
		const f = fixture();
		const signIn = new DeferredPromise<void>();
		f.state.signIn = signIn.p;
		const cancellation = store.add(new CancellationTokenSource());
		const pending = f.run(cancellation.token);
		await f.signInStarted.p;
		cancellation.cancel();
		const canceled = await raceTimeout(pending, 100);
		await signIn.complete();
		await pending;
		const deliveredBeforeResume = f.deliveries.length;
		f.state.offered = [services[1]];
		assert.deepStrictEqual({ canceled: canceled?.success, returned: canceled !== undefined, deliveredBeforeResume, resumed: (await f.run()).success, signIns: f.calls.filter(call => call === 'signIn').length }, {
			canceled: undefined, returned: true, deliveredBeforeResume: 0, resumed: true, signIns: 1,
		});
	});

	test('cancelled publication wait cannot continue from a later resource update', async () => {
		const f = fixture();
		const publication = new DeferredPromise<void>();
		f.state.publication = publication.p;
		const cancellation = store.add(new CancellationTokenSource());
		const pending = f.run(cancellation.token);
		await f.discoveryDelivered.p;
		cancellation.cancel();
		const result = await pending;
		await publication.complete();
		assert.deepStrictEqual({ result: result.success, choices: f.state.prompts.length, resources: f.deliveries.map(request => request.resource), installed: f.calls.includes('install') }, {
			result: undefined, choices: 0, resources: [discovery.resource, discovery.resource], installed: false,
		});
	});

	test('a target withdrawn during consent is not authenticated', async () => {
		const f = fixture();
		f.state.sessions = [f.credential(['User.Read'])];
		f.state.offered = [services[1]];
		const consent = new DeferredPromise<void>();
		f.state.needsServiceConsent = true;
		f.state.signIn = consent.p;
		const pending = f.run();
		await f.signInStarted.p;
		f.publish([discovery]);
		await consent.complete();
		const result = await pending;
		assert.deepStrictEqual({ success: result.success, deliveredTargets: f.deliveries.filter(request => request.resource !== discovery.resource).length, installed: f.calls.includes('install') }, {
			success: false, deliveredTargets: 0, installed: false,
		});
	});

	test('disconnection with a retained resource snapshot cannot install or complete setup', async () => {
		const f = fixture();
		f.state.offered = [services[1]];
		const activation = new DeferredPromise<void>();
		f.state.activation = activation.p;
		const pending = f.run();
		await f.activationStarted.p;
		f.disconnect();
		await activation.complete();
		const result = await pending;
		assert.deepStrictEqual({ success: result.success, installed: f.calls.includes('install'), completed: f.context.state.completed }, {
			success: false, installed: false, completed: undefined,
		});
	});

	test('Microsoft credentials must match the selected identity', async () => {
		const f = fixture();
		f.state.sessions = [f.credential(['User.Read'])];
		f.state.credentialAccount = { ...f.account, id: 'different-account' };
		f.state.silentCredential = false;
		const result = await f.run();
		assert.deepStrictEqual({ success: result.success, calls: f.calls, delivered: f.deliveries }, { success: false, calls: ['signIn', 'retry'], delivered: [] });
	});

	test('an account-only session cannot substitute for Copilot-client consent', async () => {
		const f = fixture();
		f.state.sessions = [f.credential([])];
		f.state.silentCredential = false;
		f.state.credentialScopes = [];
		const result = await f.run();
		assert.deepStrictEqual({ success: result.success, calls: f.calls, delivered: f.deliveries }, { success: false, calls: ['signIn', 'retry'], delivered: [] });
	});

	test('Microsoft setup fails on a host that does not offer it and, like GitHub, is not refused when AI features are off', async () => {
		const outcomes = [];
		for (const condition of ['unsupported', 'hidden', 'admin'] as const) {
			const f = fixture();
			f.state.offered = [services[1]];
			if (condition === 'unsupported') {
				f.publish([]);
			} else {
				await f.configuration.setUserConfiguration(condition === 'hidden' ? 'chat.disableAIFeatures' : 'chat.agent.enabled', condition === 'hidden');
			}
			const result = await f.run();
			outcomes.push({ condition, success: result.success, calls: f.calls, delivered: f.deliveries.length });
		}
		assert.deepStrictEqual(outcomes, [
			{ condition: 'unsupported', success: false, calls: ['retry'], delivered: 0 },
			...['hidden', 'admin'].map(condition => ({ condition, success: true, calls: ['signIn', 'install'], delivered: 2 })),
		]);
	});

	test('GitHub and GHE follow the ordinary sign-in path with the gate on or off', async () => {
		const observed = [];
		for (const enabled of [false, true]) {
			for (const provider of ['github', 'github-enterprise', 'google', 'apple', ...(!enabled ? ['microsoft'] : [])]) {
				const f = fixture();
				await f.configuration.setUserConfiguration(AgentHostCopilotM365EnabledSettingId, enabled);
				await f.configuration.setUserConfiguration(gitHubEnterpriseUrisSetting, ['https://contoso.ghe.com']);
				const account: IDefaultAccount = { sessionId: 'chosen', accountName: 'GitHub', authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false }, enterprise: false };
				f.requests.signIn = async () => { f.calls.push(provider); return { defaultAccount: account, entitlements: { entitlement: ChatEntitlement.Pro } }; };
				const result = await f.controller.setupWithProvider({ useEnterpriseProvider: provider === 'github-enterprise', useSocialProvider: ['github', 'github-enterprise'].includes(provider) ? undefined : provider });
				observed.push({ enabled, provider, result, calls: f.calls, delivered: f.deliveries });
			}
		}
		assert.deepStrictEqual(observed, [false, true].flatMap(enabled => ['github', 'github-enterprise', 'google', 'apple', ...(!enabled ? ['microsoft'] : [])].map(provider => ({
			enabled, provider, result: true, calls: [provider, 'install'], delivered: enabled ? [{ resource: discovery.resource, scopes: discovery.scopes_supported, token: '' }] : [],
		}))));
	});

	test('a setup that is not the Microsoft one tells an advertised discovery requirement to leave the account before install', async () => {
		const outcomes = [];
		for (const condition of ['setting off', 'advertised', 'not advertised', 'no state', 'no connection', 'window on Microsoft'] as const) {
			const f = fixture();
			await f.configuration.setUserConfiguration(AgentHostCopilotM365EnabledSettingId, condition !== 'setting off');
			if (condition === 'window on Microsoft') {
				f.state.defaultAccount = { authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false }, sessionId: 'microsoft-session', accountName: 'Microsoft', enterprise: false };
			}
			if (condition === 'not advertised') {
				f.publish([unrelated]);
			} else if (condition === 'no state') {
				f.failRootState();
			} else if (condition === 'no connection') {
				f.available.set(false, undefined);
			}
			f.requests.signIn = async () => ({ defaultAccount: { sessionId: 'chosen', accountName: 'GitHub', authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false }, enterprise: false }, entitlements: { entitlement: ChatEntitlement.Pro } });
			const result = await f.controller.setupWithProvider({});
			outcomes.push({ condition, result, delivered: f.deliveries.map(request => request.token), beforeInstall: f.state.deliveredBeforeInstall, started: f.state.started });
		}
		assert.deepStrictEqual(outcomes, [
			{ condition: 'setting off', result: true, delivered: [], beforeInstall: 0, started: 0 },
			{ condition: 'advertised', result: true, delivered: [''], beforeInstall: 1, started: 0 },
			{ condition: 'not advertised', result: true, delivered: [], beforeInstall: 0, started: 0 },
			{ condition: 'no state', result: true, delivered: [], beforeInstall: 0, started: 0 },
			{ condition: 'no connection', result: true, delivered: [], beforeInstall: 0, started: 0 },
			{ condition: 'window on Microsoft', result: true, delivered: [], beforeInstall: 0, started: 0 },
		]);
	});

	test('a setup that signs in with no provider signs up for Copilot Free only an account that has a GitHub account', async () => {
		const microsoft: IDefaultAccount = { authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false }, sessionId: 'microsoft-session', accountName: 'Microsoft', enterprise: false };
		const gitHub: IDefaultAccount = { authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false }, sessionId: 'github-session', accountName: 'GitHub', enterprise: false };
		const outcomes = [];
		for (const [window, account, hasGitHubSession, chosen] of [
			['on a Microsoft account without a GitHub account', microsoft, false, false],
			['on a Microsoft account with its linked GitHub account', { ...microsoft, linkedGitHubAccount: gitHub }, true, false],
			['on a GitHub account whose session is gone', gitHub, false, false],
			['on a Microsoft account, with GitHub chosen in the sign-in dialog', microsoft, true, true],
		] as const) {
			const f = fixture();
			f.state.defaultAccount = account;
			// Signed in, not yet resolved: neither signed up nor known to be ineligible.
			await f.context.update({ entitlement: ChatEntitlement.Unresolved, organisations: undefined, isStaff: undefined, sku: undefined, copilotTrackingId: undefined });
			let signUps = 0;
			f.requests.signUpFree = async () => { signUps++; return hasGitHubSession ? true : undefined; };
			f.requests.signIn = async () => { f.calls.push('signIn'); return { defaultAccount: gitHub, entitlements: { entitlement: ChatEntitlement.Unresolved } }; };
			const result = chosen ? await f.controller.setupWithProvider({}) : await f.controller.setup({});
			outcomes.push({ window, result, signUps, calls: f.calls, installs: f.installs });
		}
		assert.deepStrictEqual(outcomes, [
			{ window: 'on a Microsoft account without a GitHub account', result: true, signUps: 0, calls: ['install'], installs: ['installed microsoft'] },
			{ window: 'on a Microsoft account with its linked GitHub account', result: true, signUps: 1, calls: ['install'], installs: ['installed microsoft'] },
			{ window: 'on a GitHub account whose session is gone', result: false, signUps: 1, calls: [], installs: ['failedNoSession github'] },
			{ window: 'on a Microsoft account, with GitHub chosen in the sign-in dialog', result: true, signUps: 1, calls: ['signIn', 'install'], installs: ['installed github'] },
		]);
	});

	test('a failure telling the host to leave the Microsoft account does not fail a setup that is not the Microsoft one', async () => {
		const f = fixture();
		f.requests.signIn = async () => ({ defaultAccount: { sessionId: 'chosen', accountName: 'GitHub', authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false }, enterprise: false }, entitlements: { entitlement: ChatEntitlement.Pro } });
		(f.host as { authenticate: unknown }).authenticate = async () => { throw new Error('unreachable'); };
		const result = await f.controller.setupWithProvider({});
		assert.deepStrictEqual({ result, calls: f.calls }, { result: true, calls: ['install'] });
	});

	test('Microsoft setup remembers its account before it completes', async () => {
		const f = fixture();
		f.state.sessions = [f.credential(['User.Read'])];
		f.state.offered = [services[0]];
		const result = await f.run();
		assert.deepStrictEqual({ success: result.success, remembered: f.state.remembered, forgotten: f.state.forgotten, linked: f.state.linked }, {
			success: true, remembered: [{ id: f.account.id, service: 'github' }], forgotten: 0,
			linked: [{ options: { provider: 'microsoft', account: f.account }, defaultAccount: f.account.label }],
		});
	});

	for (const linkError of [new Error('Cancelled'), new Error('boom')]) {
		test(`a GitHub account link that fails (${linkError.message}) does not fail Microsoft setup`, async () => {
			const f = fixture();
			f.state.sessions = [f.credential(['User.Read'])];
			f.state.offered = [services[0]];
			f.state.linkError = linkError;
			const result = await f.run();
			assert.deepStrictEqual({ success: result.success, defaultAccount: f.state.defaultAccount?.accountName, forgotten: f.state.forgotten, linked: f.state.linked.length }, {
				success: true, defaultAccount: f.account.label, forgotten: 0, linked: 1,
			});
		});
	}

	/** The continuation after a pending remember outlives the setup that started it, so these tests let it run to its end with a timer before asserting. */
	for (const alreadyOnAccount of [false, true]) {
		test(`a setup abandoned while its account is being remembered ${alreadyOnAccount ? 'does not forget an account the window was already on' : 'forgets that account'}`, async () => {
			const f = fixture();
			f.state.sessions = [f.credential(['User.Read'])];
			f.state.offered = [services[0]];
			f.state.rememberPending = new DeferredPromise<void>();
			if (alreadyOnAccount) {
				f.state.defaultAccount = { authenticationProvider: { id: 'microsoft', name: 'Microsoft', enterprise: false }, sessionId: 'microsoft-session', accountName: f.account.label, enterprise: false };
			}
			const pending = f.run();
			await f.rememberStarted.p;
			f.notifications.fire({ type: NotificationType.AuthRequired, channel: ROOT_STATE_URI, resource: discovery, reason: AuthRequiredReason.Required });
			const result = await pending;
			await f.state.rememberPending.complete();
			await timeout(10);
			assert.deepStrictEqual({ success: result.success, forgotten: f.state.forgotten, remembered: f.state.defaultAccount?.accountName }, {
				success: false, forgotten: alreadyOnAccount ? 0 : 1, remembered: alreadyOnAccount ? f.account.label : undefined,
			});
		});
	}

	test('a setup cancelled while its account is being remembered does not succeed and forgets that account', async () => {
		const f = fixture();
		f.state.sessions = [f.credential(['User.Read'])];
		f.state.offered = [services[0]];
		f.state.rememberPending = new DeferredPromise<void>();
		const cancellation = store.add(new CancellationTokenSource());
		const pending = f.run(cancellation.token);
		await f.rememberStarted.p;
		cancellation.cancel();
		await f.state.rememberPending.complete();
		const result = await pending;
		await timeout(10);
		assert.deepStrictEqual({ succeeded: result?.success === true, forgotten: f.state.forgotten, remembered: f.state.defaultAccount?.accountName, order: f.events }, {
			succeeded: false, forgotten: 1, remembered: undefined, order: ['forgotten', 'empty token for discovery'],
		});
	});

	test('Microsoft setup does not complete when this window did not adopt the Microsoft account', async () => {
		const f = fixture();
		f.state.sessions = [f.credential(['User.Read'])];
		f.state.offered = [services[0]];
		f.state.accountKept = false;
		const result = await f.run();
		assert.deepStrictEqual({ success: result.success, calls: f.calls, remembered: f.state.remembered, forgotten: f.state.forgotten, linked: f.state.linked }, { success: false, calls: ['install', 'retry'], remembered: [{ id: f.account.id, service: 'github' }], forgotten: 1, linked: [] });
	});
});
