/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/welcomeSignInCard.css';
import { $, reset } from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { autorun, IObservable, observableFromEvent } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ChatConfiguration, getWelcomeSignInStyle, WelcomeSignInStyle } from '../../common/constants.js';

/** A style that shows a card, that is, any but {@link WelcomeSignInStyle.Button}. */
export type WelcomeSignInCardStyle = Exclude<WelcomeSignInStyle, WelcomeSignInStyle.Button>;

/** Whether the user hid the sign-in card, on every machine that syncs the profile. */
const HIDDEN_STORAGE_KEY = 'chat.welcomePage.signIn.cardHidden';

/** Shows the sign-in card again after the user hid it, see {@link WelcomeSignInCard.hide}. */
export function resetWelcomeSignInCardHidden(storageService: IStorageService): void {
	storageService.remove(HIDDEN_STORAGE_KEY, StorageScope.PROFILE);
}

/**
 * The content of the card selected by {@link ChatConfiguration.WelcomePageSignInStyle}, which explains to signed-out users what
 * signing in with GitHub brings. The banner that hosts it decides when it is shown and adds its sign-in button.
 */
export class WelcomeSignInCard extends Disposable {

	readonly element: HTMLElement;

	/** The selected style. {@link WelcomeSignInStyle.Button} shows no card. */
	readonly style: IObservable<WelcomeSignInStyle>;

	/** Whether the user hid the card, which brings back the sign-in button on its own. */
	readonly hidden: IObservable<boolean>;

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();
		this.element = $('.welcome-sign-in-card-content');
		this.style = observableFromEvent(this,
			Event.filter(configurationService.onDidChangeConfiguration, e => e.affectsConfiguration(ChatConfiguration.WelcomePageSignInStyle)),
			() => getWelcomeSignInStyle(configurationService),
		);
		this.hidden = observableFromEvent(this,
			storageService.onDidChangeValue(StorageScope.PROFILE, HIDDEN_STORAGE_KEY, this._store),
			() => storageService.getBoolean(HIDDEN_STORAGE_KEY, StorageScope.PROFILE, false),
		);
		this._register(autorun(reader => {
			const style = this.style.read(reader);
			reset(this.element, ...(style === WelcomeSignInStyle.Button ? [] : renderWelcomeSignInCardContent(style)));
		}));
	}

	/** Hides the card in this profile, also on other machines that sync it, until {@link resetWelcomeSignInCardHidden}. */
	hide(): void {
		this.storageService.store(HIDDEN_STORAGE_KEY, true, StorageScope.PROFILE, StorageTarget.USER);
	}
}

/**
 * Leading AI models that GitHub Copilot offers, which the models cards name. They are product names without a version, so
 * that they stay true across releases, and aren't translated. Non-breaking spaces keep each name on one line. The build
 * evaluates each `localize` key on its own, so every call repeats its translator comment inline.
 */
const FEATURED_MODELS = ['GPT\u00a0Astra', 'Claude\u00a0Opus', 'Gemini\u00a0Neon'] as const;

type WelcomeSignInBenefit = readonly [ThemeIcon, string];

/** The text of a card: one sentence for the compact cards, otherwise a title and its benefits. */
type WelcomeSignInCardText =
	| { readonly summary: string; readonly title?: undefined; readonly benefits?: undefined }
	| { readonly summary?: undefined; readonly title: string; readonly benefits: readonly WelcomeSignInBenefit[] };

/** Renders the GitHub mark, and the title and benefits of a card style, or for a compact card, its one sentence. */
export function renderWelcomeSignInCardContent(style: WelcomeSignInCardStyle): HTMLElement[] {
	const mark = $('.welcome-sign-in-card-mark', { 'aria-hidden': 'true' }, $(ThemeIcon.asCSSSelector(Codicon.githubInverted)));
	const text = getWelcomeSignInCardText(style);
	if (text.summary !== undefined) {
		return [mark, $('.welcome-sign-in-card-summary', {}, text.summary)];
	}
	return [
		mark,
		$('.welcome-sign-in-card-text', {},
			$('.welcome-sign-in-card-title', { role: 'heading', 'aria-level': '2' }, text.title),
			$('ul.welcome-sign-in-card-benefits', {}, ...text.benefits.map(([icon, benefit]) => $('li', {}, $(ThemeIcon.asCSSSelector(icon), { 'aria-hidden': 'true' }), $('span', {}, benefit)))),
		),
	];
}

function getWelcomeSignInCardText(style: WelcomeSignInCardStyle): WelcomeSignInCardText {
	switch (style) {
		case WelcomeSignInStyle.CompactCard:
			return { summary: localize('welcomeSignIn.compact', "Sign in with GitHub to use GitHub Copilot and work with your pull requests, issues and repositories.") };
		case WelcomeSignInStyle.CompactModelsCard:
			return { summary: localize({ key: 'welcomeSignIn.compactModels', comment: ['{0}, {1} and {2} are names of AI models, such as GPT Astra, Claude Opus and Gemini Neon, and are not translated.'] }, "Sign in with GitHub to use GitHub Copilot with {0}, {1}, {2} and more.", ...FEATURED_MODELS) };
		case WelcomeSignInStyle.CopilotCard:
		case WelcomeSignInStyle.CopilotModelsCard:
			return {
				title: localize('welcomeSignIn.copilot.buildTitle', "Build software with GitHub Copilot agents"),
				benefits: [
					style === WelcomeSignInStyle.CopilotCard
						? [Codicon.copilotCompact, localize('welcomeSignIn.copilot.free', "Try the free GitHub Copilot features")]
						: [Codicon.sparkleCompact, localize({ key: 'welcomeSignIn.copilotModels.models', comment: ['{0}, {1} and {2} are names of AI models, such as GPT Astra, Claude Opus and Gemini Neon, and are not translated.'] }, "Pick from {0}, {1}, {2} and more", ...FEATURED_MODELS)],
					getHandOffTasksBenefit(),
					[Codicon.windowCompact, localize('welcomeSignIn.copilot.agentsWindow', "Run several agents at once in the new Agents window")],
				],
			};
		case WelcomeSignInStyle.GitHubCard:
		case WelcomeSignInStyle.GitHubModelsCard:
			return {
				title: localize('welcomeSignIn.github.title', "Connect Velocity to GitHub"),
				benefits: [
					[Codicon.gitPullRequest, localize('welcomeSignIn.github.pullRequests', "Work with your pull requests and issues")],
					[Codicon.repoCompact, localize('welcomeSignIn.github.repositories', "Clone and publish your repositories")],
					style === WelcomeSignInStyle.GitHubCard
						? [Codicon.copilotCompact, localize('welcomeSignIn.github.copilot', "Use GitHub Copilot to chat, edit and run agents")]
						: [Codicon.copilotCompact, getChatWithModelsText()],
				],
			};
		case WelcomeSignInStyle.ModelsCard:
			return {
				title: localize('welcomeSignIn.models.title', "Use leading AI models with GitHub Copilot"),
				benefits: [
					[Codicon.sparkleCompact, getChatWithModelsText()],
					getHandOffTasksBenefit(),
					[Codicon.gitPullRequest, localize('welcomeSignIn.models.github', "Work with your pull requests, issues and repositories")],
				],
			};
	}
}

function getHandOffTasksBenefit(): WelcomeSignInBenefit {
	return [Codicon.agentCompact, localize('welcomeSignIn.copilot.handOffTasks', "Hand off tasks to powerful agents that plan, code and test")];
}

function getChatWithModelsText(): string {
	return localize({ key: 'welcomeSignIn.models.chat', comment: ['{0}, {1} and {2} are names of AI models, such as GPT Astra, Claude Opus and Gemini Neon, and are not translated.'] }, "Chat with {0}, {1}, {2} and more", ...FEATURED_MODELS);
}
