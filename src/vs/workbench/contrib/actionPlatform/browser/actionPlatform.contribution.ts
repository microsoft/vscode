/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { isWeb } from '../../../../base/common/platform.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ACTION_PLATFORM_DEFAULT_SCOPE } from '../../../../platform/actionPlatformRequest/common/actionPlatformCli.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { convertInternalMediaPathToFileURI, IWalkthroughsService } from '../../welcomeGettingStarted/browser/gettingStartedService.js';
import {
	ACTION_PLATFORM_AUTH_PROVIDER_ID,
	ACTION_PLATFORM_AUTH_PROVIDER_LABEL,
	ActionPlatformCommands,
	ActionPlatformSettings,
	normalizeServerUrl,
} from '../common/actionPlatform.js';
import { ActionPlatformAuthenticationProvider, IActionPlatformSession } from './actionPlatformAuthenticationProvider.js';
import { IActionPlatformBackend } from './actionPlatformBackendService.js';
import { IActionPlatformService } from './actionPlatformService.js';
import './actionPlatformWorkspacesView.js';
import './actionPlatformOrganizationsView.js';
import { ACTION_PLATFORM_OPEN_WORKSPACES_COMMAND } from './actionPlatformWorkspacesEditor.js';
import './actionPlatformPipelines.js';
import './actionPlatformDelivery.js';
import './actionPlatformContext.js';
import './actionPlatformLook.js';
import './actionPlatformQuickSetup.js';
import './actionPlatformTasksService.js';
import './actionPlatformInitiativesService.js';
import './actionPlatformInitiativeEditor.js';
import './actionPlatformTasksEditor.js';
import './actionPlatformNewTaskEditor.js';
import './actionPlatformTasksView.js';
import './actionPlatformAgentRuntime.js';
import './actionPlatformContextUpdates.js';
import './actionPlatformTaskEngineService.js';
import './actionPlatformMissionControlEditor.js';
import './actionPlatformEventBus.js';
import './actionPlatformAgentsEditor.js';
import './actionPlatformAppIssues.js';
import './actionPlatformWorktrees.js';
import './actionPlatformWorktreesWorkbench.js';
import './actionPlatformAgentChanges.js';
import './actionPlatformCliStatus.js';
import './actionPlatformTaskDetailView.js';
import './actionPlatformLocalMode.js';
import './actionPlatformDirtyGuard.js';
import './actionPlatformUsageDashboard.js';
import { ActionPlatformWelcome } from './actionPlatformWelcome.js';
import { shouldShowWelcome } from '../common/actionPlatformSignIn.js';

const SignedInContext = new RawContextKey<boolean>('actionPlatform.signedIn', false, localize('actionPlatform.signedInContext', "Whether the user is signed in to Action Platform"));

const category = localize2('actionPlatform.category', "Action Platform");

const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);

configurationRegistry.registerConfiguration({
	id: 'actionPlatform',
	title: localize('actionPlatform.configurationTitle', "Action Platform"),
	type: 'object',
	properties: {
		[ActionPlatformSettings.ServerUrl]: {
			type: 'string',
			default: '',
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			markdownDescription: localize('actionPlatform.serverUrl', "URL of the Action Platform server (for example, a self-hosted install). When empty, the address is asked for at sign-in.")
		},
		[ActionPlatformSettings.Organization]: {
			type: 'string',
			default: '',
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			markdownDescription: localize('actionPlatform.organization', "Organization (id or slug) sent in the `X-Organization` header, for tokens that reach every organization. When empty, it is not sent.")
		},
		[ActionPlatformSettings.TokenScope]: {
			type: 'string',
			default: ACTION_PLATFORM_DEFAULT_SCOPE,
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			markdownDescription: localize('actionPlatform.tokenScope', "Scopes of the token issued at sign-in, separated by commas or spaces: `read`, `write`, `release`, `admin`. `read` is always included; the organization role still limits what is allowed. Applies on the next sign-in.")
		}
	}
});

configurationRegistry.registerDefaultConfigurations([{
	overrides: {
		'workbench.welcomePage.experimentalOnboarding': false,
		'chat.disableAIFeatures': true
	}
}]);

let provider: ActionPlatformAuthenticationProvider | undefined;
let welcome: ActionPlatformWelcome | undefined;

async function signIn(authenticationService: IAuthenticationService, notificationService: INotificationService): Promise<void> {
	try {
		await authenticationService.createSession(ACTION_PLATFORM_AUTH_PROVIDER_ID, []);
	} catch (err) {
		if (!isCancellationError(err)) {
			notificationService.error(err);
		}
	}
}

class ActionPlatformContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatform';

	private readonly statusEntry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());
	private readonly updateCts = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly authProvider: ActionPlatformAuthenticationProvider;
	private readonly welcome: ActionPlatformWelcome;
	private startupChecked = false;

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IActionPlatformService actionPlatformService: IActionPlatformService,
		@IAuthenticationService authenticationService: IAuthenticationService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IConfigurationService configurationService: IConfigurationService,
		@IWalkthroughsService walkthroughsService: IWalkthroughsService,
		@IActionPlatformBackend private readonly backend: IActionPlatformBackend,
	) {
		super();

		this.authProvider = actionPlatformService.authProvider;
		provider = this.authProvider;
		this.welcome = this._register(instantiationService.createInstance(ActionPlatformWelcome, this.authProvider));
		welcome = this.welcome;

		if (!authenticationService.declaredProviders.some(p => p.id === ACTION_PLATFORM_AUTH_PROVIDER_ID)) {
			authenticationService.registerDeclaredAuthenticationProvider({ id: ACTION_PLATFORM_AUTH_PROVIDER_ID, label: ACTION_PLATFORM_AUTH_PROVIDER_LABEL });
		}

		authenticationService.registerAuthenticationProvider(ACTION_PLATFORM_AUTH_PROVIDER_ID, this.authProvider);

		const signedIn = SignedInContext.bindTo(contextKeyService);

		this._register(this.authProvider.onDidChangeSessions(e => {
			if (e.added?.length) {
				this.backend.setMode('remote');
			}

			this.update(signedIn);
		}));
		this._register(this.backend.onDidChange(() => this.update(signedIn)));
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ActionPlatformSettings.Organization)) {
				this.update(signedIn);
			}
		}));
		this.update(signedIn);
		this.registerWalkthrough(walkthroughsService);
	}

	override dispose(): void {
		provider = undefined;
		welcome = undefined;
		super.dispose();
	}

	private async update(signedIn: { set(value: boolean): void }): Promise<void> {
		const cts = new CancellationTokenSource();

		this.updateCts.value = cts;

		if (this.backend.mode === 'local') {
			signedIn.set(true);
			this.maybeShowWelcome(true);
			this.setEntry(
				`$(device-desktop) ${localize('actionPlatform.localMode', "Local")}`,
				localize('actionPlatform.localTooltip', "Action Studio works locally, without an Action Platform server."),
				ACTION_PLATFORM_OPEN_WORKSPACES_COMMAND
			);

			return;
		}

		const [session] = await this.authProvider.getSessions(undefined);

		signedIn.set(!!session);
		this.maybeShowWelcome(!!session);

		if (!session) {
			this.setEntry(
				`$(account) ${localize('actionPlatform.signedOut', "Sign in to Action Platform")}`,
				localize('actionPlatform.signInTooltip', "Sign in to Action Platform"),
				ActionPlatformCommands.ShowWelcome
			);

			return;
		}

		this.setEntry(`$(account) ${this.describe(session, undefined)}`, this.signedInTooltip(session), ACTION_PLATFORM_OPEN_WORKSPACES_COMMAND);

		const me = await this.authProvider.fetchMe(session, cts.token);

		if (cts.token.isCancellationRequested || !me) {
			return;
		}

		this.setEntry(`$(account) ${this.describe(session, me.organization?.name ?? me.organization?.slug)}`, this.signedInTooltip(session), ACTION_PLATFORM_OPEN_WORKSPACES_COMMAND);
	}

	private maybeShowWelcome(signedIn: boolean): void {
		if (this.startupChecked) {
			return;
		}

		this.startupChecked = true;

		if (shouldShowWelcome({ signedIn, dismissed: this.welcome.isDismissed, isWeb, explicit: false })) {
			this.welcome.show();
		}
	}

	private signedInTooltip(session: IActionPlatformSession): MarkdownString {
		const tooltip = new MarkdownString(undefined, { isTrusted: { enabledCommands: [ActionPlatformCommands.SignOut, ActionPlatformCommands.SwitchServer] } });

		tooltip.appendMarkdown(localize('actionPlatform.tooltipTitle', "**Action Platform**"));
		tooltip.appendMarkdown('\n\n');
		tooltip.appendText(localize('actionPlatform.tooltipServer', "Server: {0}", session.server));
		tooltip.appendMarkdown(`\n\n[${localize('actionPlatform.tooltipSignOut', "Sign Out")}](command:${ActionPlatformCommands.SignOut}) \u00b7 [${localize('actionPlatform.tooltipSwitchServer', "Switch Server")}](command:${ActionPlatformCommands.SwitchServer})`);

		return tooltip;
	}

	private describe(session: IActionPlatformSession, organization: string | undefined): string {
		return [session.account.label, organization].filter(Boolean).join(' · ');
	}

	private setEntry(text: string, tooltip: string | MarkdownString, command: string | undefined): void {
		const entry = {
			name: localize('actionPlatform.statusName', "Action Platform"),
			text,
			ariaLabel: text.replace(/^\$\([^)]+\) /, ''),
			tooltip,
			command
		};

		if (this.statusEntry.value) {
			this.statusEntry.value.update(entry);
		} else {
			this.statusEntry.value = this.statusbarService.addEntry(entry, 'actionPlatform.status', StatusbarAlignment.LEFT);
		}
	}

	private registerWalkthrough(walkthroughsService: IWalkthroughsService): void {
		const media = (path: string, altText: string) => ({
			type: 'svg' as const,
			altText,
			path: convertInternalMediaPathToFileURI(path).with({ query: JSON.stringify({ moduleId: 'vs/workbench/contrib/welcomeGettingStarted/common/media/' + path }) })
		});
		const id = 'actionPlatform.gettingStarted';

		walkthroughsService.registerWalkthrough({
			id,
			title: localize('actionPlatform.walkthrough.title', "Get started with Action Platform"),
			description: localize('actionPlatform.walkthrough.description', "Connect Action Studio to Action Platform and start working."),
			walkthroughPageTitle: localize('actionPlatform.walkthrough.pageTitle', "Action Platform"),
			order: 100,
			source: localize('actionPlatform.walkthrough.source', "Action Platform"),
			isFeatured: true,
			icon: { type: 'icon', icon: Codicon.rocket },
			when: ContextKeyExpr.true(),
			steps: [
				{
					id: 'signIn',
					title: localize('actionPlatform.walkthrough.signIn.title', "Sign in to Action Platform"),
					description: localize('actionPlatform.walkthrough.signIn.description', "Enter the platform server, confirm the code in the browser and come back to the editor.\n[Sign In](command:{0})", ActionPlatformCommands.SignIn),
					category: id,
					order: 0,
					when: ContextKeyExpr.true(),
					completionEvents: [`onCommand:${ActionPlatformCommands.SignIn}`, `onContext:${SignedInContext.key}`],
					media: media('learn.svg', localize('actionPlatform.walkthrough.signIn.alt', "Sign in"))
				},
				{
					id: 'openFolder',
					title: localize('actionPlatform.walkthrough.openFolder.title', "Open a project with platform.toml"),
					description: localize('actionPlatform.walkthrough.openFolder.description', "Open the folder of an app with a platform.toml at its root.\n[Open Folder](command:workbench.action.files.openFolder)"),
					category: id,
					order: 1,
					when: ContextKeyExpr.true(),
					completionEvents: ['onCommand:workbench.action.files.openFolder', 'onCommand:workbench.action.files.openFileFolder'],
					media: media('openFolder.svg', localize('actionPlatform.walkthrough.openFolder.alt', "Open folder"))
				},
				{
					id: 'settings',
					title: localize('actionPlatform.walkthrough.settings.title', "Review the settings"),
					description: localize('actionPlatform.walkthrough.settings.description', "Adjust the server, organization and token scope.\n[Open Settings](command:{0})", ActionPlatformCommands.OpenSettings),
					category: id,
					order: 2,
					when: ContextKeyExpr.true(),
					completionEvents: [`onCommand:${ActionPlatformCommands.OpenSettings}`],
					media: media('settings.svg', localize('actionPlatform.walkthrough.settings.alt', "Settings"))
				}
			]
		});
	}
}

registerWorkbenchContribution2(ActionPlatformContribution.ID, ActionPlatformContribution, WorkbenchPhase.AfterRestored);

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformCommands.SignIn, title: localize2('actionPlatform.signIn', "Sign In"), category, f1: true });
	}

	run(accessor: ServicesAccessor): Promise<void> {
		return signIn(accessor.get(IAuthenticationService), accessor.get(INotificationService));
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformCommands.SignOut, title: localize2('actionPlatform.signOut', "Sign Out"), category, f1: true, precondition: SignedInContext });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const backend = accessor.get(IActionPlatformBackend);

		if (backend.mode === 'local') {
			backend.setMode('remote');

			return;
		}

		await provider?.removeAllSessions();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformCommands.SwitchAccount, title: localize2('actionPlatform.switchAccount', "Switch Account"), category, f1: true, precondition: SignedInContext });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const authenticationService = accessor.get(IAuthenticationService);
		const notificationService = accessor.get(INotificationService);

		await provider?.removeAllSessions();

		return signIn(authenticationService, notificationService);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformCommands.SwitchServer, title: localize2('actionPlatform.switchServer', "Switch Server"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const authenticationService = accessor.get(IAuthenticationService);
		const notificationService = accessor.get(INotificationService);
		const configurationService = accessor.get(IConfigurationService);
		const value = await accessor.get(IQuickInputService).input({
			title: localize('actionPlatform.switchServerTitle', "Action Platform server"),
			prompt: localize('actionPlatform.switchServerPrompt', "URL of the Action Platform server to sign in to"),
			value: configurationService.getValue<string>(ActionPlatformSettings.ServerUrl) ?? '',
			placeHolder: 'https://platform.example.com',
			ignoreFocusLost: true,
			validateInput: async input => normalizeServerUrl(input) ? undefined : localize('actionPlatform.switchServerInvalid', "Enter an http(s) URL.")
		});
		const server = normalizeServerUrl(value);

		if (!server) {
			return;
		}

		await provider?.removeAllSessions();
		await configurationService.updateValue(ActionPlatformSettings.ServerUrl, server, ConfigurationTarget.USER);

		return signIn(authenticationService, notificationService);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformCommands.OpenSettings, title: localize2('actionPlatform.openSettings', "Open Settings"), category, f1: true });
	}

	run(accessor: ServicesAccessor): Promise<unknown> {
		return accessor.get(ICommandService).executeCommand('workbench.action.openSettings', 'actionPlatform.');
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformCommands.ToggleSession, title: localize2('actionPlatform.toggleSession', "Toggle Session"), category, f1: false });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const authenticationService = accessor.get(IAuthenticationService);
		const notificationService = accessor.get(INotificationService);
		const sessions = await provider?.getSessions(undefined);

		if (sessions?.length) {
			await provider?.removeAllSessions();

			return;
		}

		return signIn(authenticationService, notificationService);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformCommands.ShowWelcome, title: localize2('actionPlatform.showWelcome', "Show Welcome"), category, f1: true });
	}

	run(): void {
		welcome?.show();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformCommands.SignInWithToken, title: localize2('actionPlatform.signInWithToken', "Sign In With Token"), category, f1: true });
	}

	run(): void {
		welcome?.show();
		welcome?.showTokenView();
	}
});
