/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType, getActiveWindow, isHTMLInputElement } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IActionPlatformCliCredentials } from '../../../../platform/actionPlatformRequest/common/actionPlatformCli.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ActionPlatformApiError, ActionPlatformCommands, ActionPlatformSettings, normalizeServerUrl } from '../common/actionPlatform.js';
import { hostOf } from '../common/actionPlatformHttp.js';
import {
	ACTION_PLATFORM_WELCOME_DISMISSED_KEY,
	ActionPlatformSignInModel,
	ActionPlatformSignInState,
	resolveSignInServer,
} from '../common/actionPlatformSignIn.js';
import { IActionPlatformBackend } from './actionPlatformBackendService.js';
import { ActionPlatformAuthenticationProvider, IActionPlatformSignInResult } from './actionPlatformAuthenticationProvider.js';
import { ACTION_PLATFORM_OPEN_WORKSPACES_COMMAND } from './actionPlatformWorkspacesEditor.js';
import './media/actionPlatformWelcome.css';

const SVG_NS = 'http://www.w3.org/2000/svg';
const LOGO_PATH = 'M0 6270 m6603 3465 c46 -24 121 -96 393 -375 759 -778 1430 -1475 1969 -2045 203 -214 415 -437 470 -495 313 -324 375 -395 395 -448 30 -78 26 -154 -9 -227 -26 -54 -205 -236 -1662 -1692 -1353 -1352 -1643 -1636 -1684 -1655 l-50 -23 -1144 -3 -1143 -2 33 37 c18 21 341 353 719 738 377 385 771 790 875 900 104 110 306 324 450 475 385 404 515 544 515 552 0 5 -567 9 -1259 10 l-1259 3 237 246 c130 135 393 410 585 612 l349 367 906 2 905 3 -309 330 c-314 334 -730 780 -975 1045 -74 80 -355 382 -625 670 -269 289 -577 620 -684 735 -107 116 -208 225 -225 243 l-30 32 1099 -2 1100 -3 58 -30z m-2243 -589 c9 -6 148 -150 310 -321 162 -170 381 -400 487 -510 l192 -200 1 -602 0 -603 -1160 0 c-1121 0 -1162 1 -1198 19 -20 10 -87 70 -149 133 -96 99 -113 122 -127 168 -14 47 -16 156 -16 905 l0 851 28 55 c18 35 42 64 70 84 l44 30 701 5 c729 6 792 4 817 -14z m987 -4291 l3 -280 -413 -415 c-227 -228 -578 -583 -781 -788 -278 -282 -380 -379 -415 -395 -45 -21 -59 -22 -488 -25 -490 -3 -495 -3 -533 60 -19 32 -20 49 -20 538 0 330 4 519 11 545 9 34 80 109 472 503 254 255 482 475 507 490 83 50 100 51 905 49 l750 -2 2 -280z';
const SUCCESS_CLOSE_DELAY = 8000;

type WelcomeView = 'choose' | 'token' | 'flow';

interface ICliOption {
	readonly credentials: IActionPlatformCliCredentials;
	readonly account?: string;
}

export class ActionPlatformWelcome extends Disposable {

	private readonly model = this._register(new ActionPlatformSignInModel());
	private readonly visible = this._register(new MutableDisposable<DisposableStore>());
	private readonly flowCts = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly closeTimer = this._register(new MutableDisposable());

	private overlay: HTMLElement | undefined;
	private body: HTMLElement | undefined;
	private view: WelcomeView = 'choose';
	private showServer = false;
	private serverValue = '';
	private cliOption: ICliOption | undefined;
	private retry: () => void = () => this.signInWithBrowser();
	private previouslyFocused: HTMLElement | undefined;
	private closeButton: HTMLElement | undefined;
	private focusables: HTMLElement[] = [];
	private serverInput: HTMLInputElement | undefined;

	constructor(
		private readonly provider: ActionPlatformAuthenticationProvider,
		@ILayoutService private readonly layoutService: ILayoutService,
		@IStorageService private readonly storageService: IStorageService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IActionPlatformBackend private readonly backend: IActionPlatformBackend,
	) {
		super();

		this._register(this.model.onDidChange(state => this.onState(state)));
	}

	get isDismissed(): boolean {
		return this.storageService.getBoolean(ACTION_PLATFORM_WELCOME_DISMISSED_KEY, StorageScope.APPLICATION, false);
	}

	get isVisible(): boolean {
		return !!this.overlay;
	}

	show(): void {
		if (this.overlay) {
			return;
		}

		const store = new DisposableStore();

		this.visible.value = store;
		this.view = 'choose';
		this.showServer = false;
		this.model.reset();
		this.previouslyFocused = getActiveWindow().document.activeElement as HTMLElement | undefined;

		const overlay = this.overlay = append(this.layoutService.activeContainer, $('.action-platform-welcome-overlay'));
		const card = append(overlay, $('.action-platform-welcome-card'));

		card.setAttribute('role', 'dialog');
		card.setAttribute('aria-modal', 'true');
		card.setAttribute('aria-labelledby', 'action-platform-welcome-title');

		const close = append(card, $<HTMLButtonElement>('button.action-platform-welcome-close'));

		close.type = 'button';
		close.setAttribute('aria-label', localize('actionPlatform.welcome.close', "Close"));
		close.appendChild(renderIcon(Codicon.close));
		this.closeButton = close;
		store.add(addDisposableListener(close, EventType.CLICK, () => this.dismiss()));

		this.body = append(card, $('.action-platform-welcome-body'));

		store.add(addDisposableListener(overlay, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			const event = new StandardKeyboardEvent(e);

			e.stopPropagation();

			if (event.keyCode === KeyCode.Escape) {
				e.preventDefault();
				this.onEscape();
			} else if (event.keyCode === KeyCode.Tab) {
				this.trapTab(e, event.shiftKey);
			}
		}));

		this.render();
		overlay.classList.add('visible');
		this.focusFirst();
		this.loadCliOption();
	}

	dismiss(): void {
		this.cancelFlow();
		this.storageService.store(ACTION_PLATFORM_WELCOME_DISMISSED_KEY, true, StorageScope.APPLICATION, StorageTarget.USER);
		this.hide();
	}

	private hide(): void {
		this.closeTimer.clear();
		this.renderStore.clear();
		this.overlay?.remove();
		this.overlay = undefined;
		this.body = undefined;
		this.closeButton = undefined;
		this.focusables = [];
		this.serverInput = undefined;
		this.visible.clear();
		this.previouslyFocused?.focus();
		this.previouslyFocused = undefined;
	}

	private useLocally(): void {
		this.cancelFlow();
		this.backend.setMode('local');
		this.storageService.store(ACTION_PLATFORM_WELCOME_DISMISSED_KEY, true, StorageScope.APPLICATION, StorageTarget.USER);
		this.hide();
		this.commandService.executeCommand(ActionPlatformCommands.AddLocalFolder);
	}

	private onEscape(): void {
		if (this.model.isBusy) {
			this.cancelFlow();

			return;
		}

		if (this.view === 'token') {
			this.view = 'choose';
			this.render();
			this.focusFirst();

			return;
		}

		this.dismiss();
	}

	private onState(state: ActionPlatformSignInState): void {
		if (!this.overlay) {
			return;
		}

		if (state.kind === 'idle') {
			this.view = 'choose';
		} else if (state.kind === 'cancelled') {
			this.view = 'choose';
			this.model.reset();

			return;
		} else {
			this.view = 'flow';
		}

		this.render();
		this.focusFirst();

		if (state.kind === 'success') {
			this.backend.setMode('remote');
			this.storageService.store(ACTION_PLATFORM_WELCOME_DISMISSED_KEY, true, StorageScope.APPLICATION, StorageTarget.USER);
			this.closeTimer.value = disposableTimeout(() => this.hide(), SUCCESS_CLOSE_DELAY);
		}
	}

	private async loadCliOption(): Promise<void> {
		const credentials = await this.provider.cliCredentials().catch(() => undefined);
		const server = normalizeServerUrl(credentials?.server);

		if (!credentials || !server) {
			return;
		}

		let account: string | undefined;

		if (credentials.token) {
			const me = await this.provider.fetchMeWithToken(server, credentials.token, CancellationToken.None).catch(() => undefined);

			if (!me) {
				return;
			}

			account = me.user.email || me.user.name || me.user.id;
		}

		this.cliOption = { credentials: { ...credentials, server }, account };

		if (this.overlay && this.view === 'choose') {
			this.render();
		}
	}

	private render(): void {
		if (!this.body) {
			return;
		}

		const store = new DisposableStore();

		this.renderStore.value = store;
		this.focusables = [];
		this.serverInput = undefined;
		clearNode(this.body);

		if (this.view === 'token') {
			this.renderToken(this.body, store);
		} else if (this.view === 'flow') {
			this.renderFlow(this.body, store);
		} else {
			this.renderChoose(this.body, store);
		}
	}

	private renderHeader(container: HTMLElement): void {
		const header = append(container, $('.action-platform-welcome-header'));

		header.appendChild(createLogo());

		const title = append(header, $('h2.action-platform-welcome-title'));

		title.id = 'action-platform-welcome-title';
		title.textContent = localize('actionPlatform.welcome.title', "Welcome to Action Studio");
	}

	private renderChoose(container: HTMLElement, store: DisposableStore): void {
		this.renderHeader(container);
		append(container, $('p.action-platform-welcome-lead')).textContent = localize('actionPlatform.welcome.lead', "Sign in to Action Platform to ship your apps from the editor.");

		const list = append(container, $('ul.action-platform-welcome-benefits'));
		const benefits = [
			localize('actionPlatform.welcome.benefit.account', "One account across your organizations"),
			localize('actionPlatform.welcome.benefit.keychain', "Secure token stored in your OS keychain"),
			localize('actionPlatform.welcome.benefit.server', "Works with your own Action Platform server")
		];

		for (const text of benefits) {
			const item = append(list, $('li'));

			item.appendChild(renderIcon(Codicon.check));
			append(item, $('span')).textContent = text;
		}

		const actions = append(container, $('.action-platform-welcome-actions'));

		if (this.cliOption) {
			const option = this.cliOption;
			const label = option.account
				? localize('actionPlatform.welcome.cliContinue', "Continue as {0}", option.account)
				: localize('actionPlatform.welcome.cliKeyring', "Use My Existing CLI Login");
			const cli = this.button(actions, label, 'secondary', store, () => this.signInWithCli(option));

			cli.title = hostOf(option.credentials.server);
		}

		this.button(actions, localize('actionPlatform.welcome.signIn', "Sign in with Action Platform"), 'primary', store, () => this.signInWithBrowser());
		this.button(actions, localize('actionPlatform.welcome.useLocally', "Use Locally"), 'secondary', store, () => this.useLocally()).title = localize('actionPlatform.welcome.useLocallyTitle', "Work with folders on this machine, without an Action Platform server");

		if (this.serverFieldVisible()) {
			const field = append(actions, $('.action-platform-welcome-field'));
			const label = append(field, $<HTMLLabelElement>('label'));
			const input = append(field, $<HTMLInputElement>('input.action-platform-welcome-input'));

			label.textContent = localize('actionPlatform.welcome.serverLabel', "Server URL");
			label.htmlFor = 'action-platform-welcome-server';
			input.id = 'action-platform-welcome-server';
			this.serverInput = input;
			this.focusables.push(input);
			input.type = 'url';
			input.placeholder = localize('actionPlatform.welcome.serverPlaceholder', "https://your-server.example.com");
			input.value = this.serverValue;
			input.spellcheck = false;
			store.add(addDisposableListener(input, EventType.INPUT, () => this.serverValue = input.value));
			store.add(addDisposableListener(input, EventType.KEY_DOWN, (e: KeyboardEvent) => {
				if (e.key === 'Enter') {
					this.signInWithBrowser();
				}
			}));
		}

		const links = append(container, $('.action-platform-welcome-links'));

		if (!this.serverFieldVisible()) {
			this.link(links, localize('actionPlatform.welcome.selfHosted', "Use a self-hosted server"), store, () => {
				this.showServer = true;
				this.render();
				this.serverInput?.focus();
			});
		}

		this.link(links, localize('actionPlatform.welcome.useToken', "Use a token instead"), store, () => this.showTokenView());
		this.link(links, localize('actionPlatform.welcome.skip', "Continue without signing in"), store, () => this.dismiss());
	}

	showTokenView(): void {
		this.view = 'token';
		this.render();
		this.focusFirst();
	}

	private renderToken(container: HTMLElement, store: DisposableStore): void {
		this.renderHeader(container);
		append(container, $('p.action-platform-welcome-lead')).textContent = localize('actionPlatform.welcome.tokenLead', "Paste an API token created in the Action Platform web app.");

		const field = append(container, $('.action-platform-welcome-field'));
		const label = append(field, $<HTMLLabelElement>('label'));
		const input = append(field, $<HTMLInputElement>('input.action-platform-welcome-input'));

		label.textContent = localize('actionPlatform.welcome.tokenLabel', "API token");
		label.htmlFor = 'action-platform-welcome-token';
		input.id = 'action-platform-welcome-token';
		this.focusables.push(input);
		input.type = 'password';
		input.autocomplete = 'off';
		input.spellcheck = false;

		const actions = append(container, $('.action-platform-welcome-actions'));
		const submit = () => {
			const value = input.value;

			input.value = '';
			this.signInWithToken(value);
		};

		store.add(addDisposableListener(input, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key === 'Enter') {
				submit();
			}
		}));
		this.button(actions, localize('actionPlatform.welcome.tokenSubmit', "Sign In with Token"), 'primary', store, submit);

		const links = append(container, $('.action-platform-welcome-links'));

		this.link(links, localize('actionPlatform.welcome.back', "Back"), store, () => {
			this.view = 'choose';
			this.render();
			this.focusFirst();
		});
	}

	private renderFlow(container: HTMLElement, store: DisposableStore): void {
		const state = this.model.state;

		this.renderHeader(container);

		const live = append(container, $('.action-platform-welcome-flow'));

		live.setAttribute('aria-live', 'polite');

		if (state.kind === 'success') {
			const done = append(live, $('.action-platform-welcome-success'));

			done.appendChild(renderIcon(Codicon.passFilled));
			append(done, $('span')).textContent = state.organization
				? localize('actionPlatform.welcome.signedInOrg', "Signed in as {0} · {1}", state.account, state.organization)
				: localize('actionPlatform.welcome.signedIn', "Signed in as {0}", state.account);

			const actions = append(container, $('.action-platform-welcome-actions'));

			this.button(actions, localize('actionPlatform.welcome.openWorkspaces', "Open Workspaces"), 'primary', store, () => {
				this.hide();
				this.commandService.executeCommand(ACTION_PLATFORM_OPEN_WORKSPACES_COMMAND);
			});

			return;
		}

		if (state.kind === 'error') {
			const error = append(live, $('.action-platform-welcome-error'));

			error.setAttribute('role', 'alert');
			error.appendChild(renderIcon(Codicon.error));
			append(error, $('span')).textContent = state.message;

			const actions = append(container, $('.action-platform-welcome-actions'));

			this.button(actions, localize('actionPlatform.welcome.tryAgain', "Try Again"), 'primary', store, () => this.retry());

			const links = append(container, $('.action-platform-welcome-links'));

			this.link(links, localize('actionPlatform.welcome.back', "Back"), store, () => {
				this.model.reset();
			});

			return;
		}

		const steps = append(live, $('ol.action-platform-welcome-steps'));
		const code = state.kind === 'awaitingApproval' ? state : undefined;
		const first = append(steps, $('li'));

		append(first, $('.action-platform-welcome-step-title')).textContent = localize('actionPlatform.welcome.step.code', "Your code");

		if (code) {
			const row = append(first, $('.action-platform-welcome-code-row'));

			append(row, $('code.action-platform-welcome-code')).textContent = code.userCode;

			const copy = this.button(row, localize('actionPlatform.welcome.copy', "Copy"), 'secondary', store, async () => {
				await this.clipboardService.writeText(code.userCode);
				copy.textContent = localize('actionPlatform.welcome.copied', "Copied");
			});
		} else {
			append(first, $('.action-platform-welcome-muted')).textContent = localize('actionPlatform.welcome.contacting', "Contacting the server…");
		}

		const second = append(steps, $('li'));

		append(second, $('.action-platform-welcome-step-title')).textContent = localize('actionPlatform.welcome.step.approve', "Approve in your browser");

		if (code) {
			this.link(second, localize('actionPlatform.welcome.openAgain', "Open again"), store, () => this.openerService.open(URI.parse(code.verificationUri), { openExternal: true }));
		}

		const third = append(steps, $('li'));
		const waiting = append(third, $('.action-platform-welcome-waiting'));

		waiting.appendChild(renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')));
		append(waiting, $('span')).textContent = localize('actionPlatform.welcome.waiting', "Waiting for approval…");

		const actions = append(container, $('.action-platform-welcome-actions'));

		this.button(actions, localize('actionPlatform.welcome.cancel', "Cancel"), 'secondary', store, () => this.cancelFlow());
	}

	private button(container: HTMLElement, label: string, kind: 'primary' | 'secondary', store: DisposableStore, run: () => unknown): HTMLButtonElement {
		const button = append(container, $<HTMLButtonElement>(`button.action-platform-welcome-button.${kind}`));

		button.type = 'button';
		this.focusables.push(button);
		button.textContent = label;
		store.add(addDisposableListener(button, EventType.CLICK, () => run()));

		return button;
	}

	private link(container: HTMLElement, label: string, store: DisposableStore, run: () => unknown): HTMLButtonElement {
		const link = append(container, $<HTMLButtonElement>('button.action-platform-welcome-link'));

		link.type = 'button';
		this.focusables.push(link);
		link.textContent = label;
		store.add(addDisposableListener(link, EventType.CLICK, () => run()));

		return link;
	}

	private signInWithBrowser(): void {
		const configured = this.configurationService.getValue<string>(ActionPlatformSettings.ServerUrl);
		const server = resolveSignInServer(this.serverFieldVisible() ? this.serverValue : undefined, configured);

		this.retry = () => this.signInWithBrowser();

		if (!server) {
			this.showServerError();

			return;
		}

		this.run(async token => {
			if (this.serverFieldVisible() && this.serverValue.trim()) {
				await this.configurationService.updateValue(ActionPlatformSettings.ServerUrl, server, ConfigurationTarget.USER);
			}

			return this.provider.signInWithDeviceFlow(server, async (userCode, verificationUri) => {
				this.model.codeReceived(userCode, verificationUri);
				await this.openerService.open(URI.parse(verificationUri), { openExternal: true });
			}, token);
		});
	}

	private signInWithToken(value: string): void {
		const configured = this.configurationService.getValue<string>(ActionPlatformSettings.ServerUrl);
		const server = resolveSignInServer(this.serverFieldVisible() ? this.serverValue : undefined, configured);

		this.retry = () => this.showTokenView();

		if (!server) {
			this.showServerError();

			return;
		}

		this.run(token => this.provider.signInWithToken(server, value, token));
	}

	private signInWithCli(option: ICliOption): void {
		const server = option.credentials.server;

		this.retry = () => this.signInWithBrowser();
		this.run(async token => {
			let accessToken = option.credentials.token;

			if (!accessToken) {
				const result = await this.provider.cliKeyringToken().catch(() => undefined);

				if (result?.kind !== 'token') {
					throw new Error(result?.kind === 'unsupported'
						? localize('actionPlatform.welcome.cliUnsupported', "Reading the CLI login is not supported on this system. Sign in with the browser instead.")
						: localize('actionPlatform.welcome.cliUnavailable', "Could not read your CLI login. Sign in with the browser instead."));
				}

				accessToken = result.token;
			}

			return this.provider.signInWithToken(server, accessToken, token);
		});
	}

	private serverFieldVisible(): boolean {
		return this.showServer || !normalizeServerUrl(this.configurationService.getValue<string>(ActionPlatformSettings.ServerUrl));
	}

	private showServerError(): void {
		this.model.start();
		this.model.fail(localize('actionPlatform.welcome.serverInvalid', "Enter a valid https:// server URL."));
	}

	private async run(task: (token: CancellationToken) => Promise<IActionPlatformSignInResult>): Promise<void> {
		if (!this.model.start()) {
			return;
		}

		const cts = new CancellationTokenSource();

		this.flowCts.value = cts;

		try {
			const { session, me } = await task(cts.token);

			this.model.succeed(session.account.label, me.organization?.name ?? me.organization?.slug);
		} catch (err) {
			if (isCancellationError(err) || cts.token.isCancellationRequested) {
				this.model.cancel();
			} else {
				this.model.fail(friendlyMessage(err));
			}
		} finally {
			if (this.flowCts.value === cts) {
				this.flowCts.clear();
			}
		}
	}

	private cancelFlow(): void {
		this.flowCts.value?.cancel();
		this.model.cancel();
	}

	private focusFirst(): void {
		const target = this.focusables.find(element => isHTMLInputElement(element))
			?? this.focusables.find(element => element.classList.contains('primary'))
			?? this.focusables[0];

		target?.focus();
	}

	private trapTab(e: KeyboardEvent, backwards: boolean): void {
		const focusable = this.closeButton ? [this.closeButton, ...this.focusables] : this.focusables;

		if (!focusable.length) {
			return;
		}

		const active = getActiveWindow().document.activeElement;
		const index = focusable.indexOf(active as HTMLElement);
		const next = backwards
			? (index <= 0 ? focusable.length - 1 : index - 1)
			: (index === focusable.length - 1 ? 0 : index + 1);

		e.preventDefault();
		focusable[next].focus();
	}
}

function friendlyMessage(err: unknown): string {
	if (err instanceof ActionPlatformApiError) {
		return localize('actionPlatform.welcome.apiError', "Action Platform answered: {0}", err.message);
	}

	return toErrorMessage(err);
}

function createLogo(): SVGElement {
	const svg = document.createElementNS(SVG_NS, 'svg');
	const group = document.createElementNS(SVG_NS, 'g');
	const path = document.createElementNS(SVG_NS, 'path');

	svg.setAttribute('viewBox', '0 0 1254 1254');
	svg.setAttribute('aria-hidden', 'true');
	svg.classList.add('action-platform-welcome-logo');
	group.setAttribute('transform', 'translate(0,1254) scale(0.1,-0.1)');
	group.setAttribute('fill', '#ffffff');
	path.setAttribute('d', LOGO_PATH);
	group.appendChild(path);
	svg.appendChild(group);

	return svg;
}
