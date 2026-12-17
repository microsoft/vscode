/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { FileAccess } from '../../../../../base/common/network.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IChatPetService } from '../../../../../workbench/contrib/chat/browser/chatPetService.js';
import { ChatPetColor } from '../../../../../workbench/contrib/chat/browser/chatPetColors.js';
import { IChatPetWidgetService } from '../../../../../workbench/contrib/chat/browser/widget/chatPetWidgetService.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, waitForFixtureDomCondition } from '../../../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { configureChatPetFixtureFileRoot } from '../../../../test/browser/componentFixtures/chat/chatPetFixtureUtils.js';
import { IUnwrappedHistory, IUnwrappedHistoryService } from '../../browser/unwrappedHistory.js';
import { UnwrappedView } from '../../browser/unwrappedView.js';
import { renderUnwrappedStoryImage } from '../../browser/unwrappedStoryImage.js';
import { unwrappedFinaleStats } from '../../browser/unwrappedStory.js';
import { aggregateUnwrapped } from '../../common/unwrapped.js';
import { UnwrappedLayout, unwrappedImmersiveSetting, unwrappedLayoutSetting } from '../../common/unwrappedConfiguration.js';
import { createUnwrappedFixtureHistory, unwrappedFixtureAsOf, unwrappedFixtureYear } from './unwrappedFixtureData.js';

interface IRenderOptions {
	/** The page to open on, frozen at its settled moment. Leave out to play the story from the gift. */
	readonly page?: string;
	readonly history?: IUnwrappedHistory;
	/** History never finishes loading. */
	readonly loading?: boolean;
	readonly width?: number;
	readonly height?: number;
	/** Plays with motion, following the explorer's animation toggle. Page fixtures stay on their reduced-motion stills. */
	readonly motion?: boolean;
	/** Turns on the immersive experiment. */
	readonly immersive?: boolean;
	/** The immersive layout to show. */
	readonly layout?: UnwrappedLayout;
	/** Opens {@link page} live, with its game playable, instead of as a still. Use with {@link motion}. */
	readonly live?: boolean;
}

const emptyHistory = (): IUnwrappedHistory => ({
	snapshot: aggregateUnwrapped([], unwrappedFixtureYear, unwrappedFixtureAsOf),
	github: undefined, blobby: { enabled: false, unlocked: 0, total: 12 }, sources: [], failedRecords: 0, unavailableSources: [],
});

async function renderUnwrapped(context: ComponentFixtureContext, options: IRenderOptions): Promise<void> {
	const { container, disposableStore, theme } = context;
	configureChatPetFixtureFileRoot(disposableStore);
	const width = options.width ?? 1040;
	const height = options.height ?? 760;
	container.style.width = `${width}px`;
	container.style.height = `${height}px`;
	container.classList.add('monaco-workbench', 'monaco-enable-motion');
	const history = options.history ?? createUnwrappedFixtureHistory();
	const services = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: reg => {
			if (options.motion) {
				reg.defineInstance(IAccessibilityService, new class extends TestAccessibilityService {
					override onDidChangeReducedMotion = Event.signal(context.onDidChangeEnableAnimations);
					override isMotionReduced() { return container.classList.contains('disable-animations') || container.classList.contains('monaco-reduce-motion'); }
				});
			}
			if (options.immersive) {
				reg.defineInstance(IConfigurationService, new TestConfigurationService({ [unwrappedImmersiveSetting]: true, [unwrappedLayoutSetting]: options.layout ?? 'composed' }));
			}
			reg.defineInstance(IUnwrappedHistoryService, {
				_serviceBrand: undefined,
				read: () => options.loading ? new Promise<IUnwrappedHistory>(() => { }) : Promise.resolve(history),
			});
			reg.defineInstance(IChatPetService, new class extends mock<IChatPetService>() {
				override enabled = constObservable(history.blobby.enabled);
				override color = constObservable<ChatPetColor>('stable');
				override toggle() { return true; }
			});
			reg.defineInstance(IChatPetWidgetService, {
				_serviceBrand: undefined,
				register: () => ({ active: constObservable(false), dispose: () => { } }),
				getFocusedJumpGame: () => undefined,
			});
			reg.defineInstance(IContextMenuService, new class extends mock<IContextMenuService>() {
				override showContextMenu() { }
			});
			reg.defineInstance(IFileService, new class extends mock<IFileService>() { });
			reg.defineInstance(IFileDialogService, new class extends mock<IFileDialogService>() {
				override async showSaveDialog() { return undefined; }
			});
		},
	});
	const contextKeyService = disposableStore.add(services.createInstance(ContextKeyService));
	ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
	services.stub(IContextKeyService, contextKeyService);
	const view = disposableStore.add(services.createInstance(UnwrappedView));
	view.quoteRandom = () => 0;
	view.render(container);
	view.layout(width, height);
	if (options.loading) {
		await waitForFixtureDomCondition(container, () => container.querySelector('.unwrapped-card, .unwrapped-immersive')?.getAttribute('data-page') === 'loading', disposableStore);
		return;
	}
	await waitForFixtureDomCondition(container, () => {
		const page = container.querySelector('.unwrapped-card, .unwrapped-immersive')?.getAttribute('data-page');
		return !!page && page !== 'loading';
	}, disposableStore);
	if (options.page && !view.showPage(options.page, !options.live)) {
		throw new Error(`Expected story page ${options.page} is missing`);
	}
}

/** The image people share from the last page, drawn exactly as it is copied or saved. */
async function renderShareImage(context: ComponentFixtureContext): Promise<void> {
	const { container, disposableStore, theme } = context;
	container.classList.add('monaco-workbench');
	createEditorServices(disposableStore, { colorTheme: theme });
	configureChatPetFixtureFileRoot(disposableStore);
	const history = createUnwrappedFixtureHistory();
	const canvas = container.appendChild(container.ownerDocument.createElement('canvas'));
	canvas.style.cssText = 'display: block; width: 360px;';
	const color = (id: string, fallback: string) => theme.getColor(id)?.toString() ?? fallback;
	const logo = container.ownerDocument.createElement('img');
	logo.src = FileAccess.asBrowserUri('vs/workbench/contrib/unwrapped/browser/media/vscode-icon.svg').toString(true);
	await logo.decode();
	renderUnwrappedStoryImage(canvas, {
		brand: 'VS Code Reflections',
		eyebrow: `${unwrappedFixtureYear} Unwrapped`,
		title: 'Happy coding!',
		caption: 'You\'re The Marathoner.',
		stats: unwrappedFinaleStats(history),
		palette: {
			accent: color('charts.blue', '#57a3f8'), fg: color('foreground', '#bfbfbf'), muted: color('descriptionForeground', '#8c8c8c'),
			add: color('charts.green', '#86cf86'), remove: color('charts.red', '#ef8773'), gold: color('charts.yellow', '#e0b97f'),
			blue: color('charts.blue', '#57a3f8'), purple: color('charts.purple', '#ad80d7'), green: color('charts.green', '#86cf86'),
			orange: color('charts.orange', '#cd861a'), red: color('charts.red', '#ef8773'),
		},
		background: color('editor.background', '#121314'),
		logo,
	});
}

const highContrast = { additionalThemes: ['darkHighContrast', 'lightHighContrast'] } as const;
const page = (id: string, extra: Partial<IRenderOptions> = {}) => defineComponentFixture({ render: context => renderUnwrapped(context, { page: id, ...extra }) });
const reflections = (id: string, extra: Partial<IRenderOptions> = {}) => page(id, { immersive: true, ...extra });
/** A page with its game playable: press Space or the water to play, or Right Arrow to watch the computer play. */
const game = (id: string) => defineComponentFixture({ labels: { kind: 'animated' }, virtualTime: { enabled: false }, render: context => renderUnwrapped(context, { page: id, immersive: true, motion: true, live: true }) });

export default defineThemedFixtureGroup({ path: 'sessions/unwrapped/' }, {
	Story: defineComponentFixture({ ...highContrast, labels: { kind: 'animated' }, virtualTime: { enabled: false }, render: context => renderUnwrapped(context, { motion: true }) }),
	Loading: defineComponentFixture({ render: context => renderUnwrapped(context, { loading: true }) }),
	Gift: page('gift'),
	Intro: page('intro'),
	Year: defineComponentFixture({ ...highContrast, render: context => renderUnwrapped(context, { page: 'year' }) }),
	Tokens: page('tokens'),
	Rhythm: page('rhythm'),
	Longest: page('longest'),
	Models: page('models'),
	Toolkit: page('toolkit'),
	Projects: page('projects'),
	Editor: page('editor'),
	Languages: page('languages'),
	Commits: page('commits'),
	Extensions: page('extensions'),
	GitHub: page('github'),
	Blobby: page('blobby'),
	Verdict: page('verdict'),
	Finale: defineComponentFixture({ ...highContrast, render: context => renderUnwrapped(context, { page: 'finale' }) }),
	EditorOnlyYear: page('editor', { history: createUnwrappedFixtureHistory({ withoutChat: true }) }),
	Empty: defineComponentFixture({ render: context => renderUnwrapped(context, { history: emptyHistory() }) }),
	Small: page('year', { width: 420, height: 560 }),
	ShareImage: defineComponentFixture({ render: renderShareImage }),
	Reflections: defineComponentFixture({ labels: { kind: 'animated' }, virtualTime: { enabled: false }, render: context => renderUnwrapped(context, { motion: true, immersive: true }) }),
	ComposedCover: reflections('opening', { layout: 'composed' }),
	ComposedYear: reflections('year', { layout: 'composed' }),
	ComposedTokens: reflections('tokens', { layout: 'composed' }),
	ComposedRhythm: reflections('rhythm', { layout: 'composed' }),
	ComposedLongest: reflections('longest', { layout: 'composed' }),
	ComposedModels: reflections('models', { layout: 'composed' }),
	ComposedLanguages: reflections('languages', { layout: 'composed' }),
	ComposedCommits: reflections('commits', { layout: 'composed' }),
	ComposedGitHub: reflections('github', { layout: 'composed' }),
	ComposedVerdict: reflections('verdict', { layout: 'composed' }),
	ComposedNext: reflections('next', { layout: 'composed' }),
	ComposedTeam: reflections('team', { layout: 'composed' }),
	ComposedFinale: reflections('finale', { layout: 'composed' }),
	WaterlineCover: reflections('opening', { layout: 'waterline' }),
	WaterlineYear: reflections('year', { layout: 'waterline' }),
	WaterlineTokens: reflections('tokens', { layout: 'waterline' }),
	WaterlineRhythm: reflections('rhythm', { layout: 'waterline' }),
	WaterlineLongest: reflections('longest', { layout: 'waterline' }),
	WaterlineModels: reflections('models', { layout: 'waterline' }),
	WaterlineLanguages: reflections('languages', { layout: 'waterline' }),
	WaterlineCommits: reflections('commits', { layout: 'waterline' }),
	WaterlineGitHub: reflections('github', { layout: 'waterline' }),
	WaterlineVerdict: reflections('verdict', { layout: 'waterline' }),
	WaterlineNext: reflections('next', { layout: 'waterline' }),
	WaterlineTeam: reflections('team', { layout: 'waterline' }),
	WaterlineFinale: reflections('finale', { layout: 'waterline' }),
	PostcardCover: reflections('opening', { layout: 'postcard' }),
	PostcardYear: reflections('year', { layout: 'postcard' }),
	PostcardTokens: reflections('tokens', { layout: 'postcard' }),
	PostcardRhythm: reflections('rhythm', { layout: 'postcard' }),
	PostcardLongest: reflections('longest', { layout: 'postcard' }),
	PostcardModels: reflections('models', { layout: 'postcard' }),
	PostcardLanguages: reflections('languages', { layout: 'postcard' }),
	PostcardCommits: reflections('commits', { layout: 'postcard' }),
	PostcardGitHub: reflections('github', { layout: 'postcard' }),
	PostcardVerdict: reflections('verdict', { layout: 'postcard' }),
	PostcardNext: reflections('next', { layout: 'postcard' }),
	PostcardTeam: reflections('team', { layout: 'postcard' }),
	PostcardFinale: reflections('finale', { layout: 'postcard' }),
	TodayCover: reflections('opening', { layout: 'today' }),
	TodayYear: reflections('year', { layout: 'today' }),
	TodayTokens: reflections('tokens', { layout: 'today' }),
	TodayRhythm: reflections('rhythm', { layout: 'today' }),
	TodayLongest: reflections('longest', { layout: 'today' }),
	TodayModels: reflections('models', { layout: 'today' }),
	TodayLanguages: reflections('languages', { layout: 'today' }),
	TodayCommits: reflections('commits', { layout: 'today' }),
	TodayGitHub: reflections('github', { layout: 'today' }),
	TodayVerdict: reflections('verdict', { layout: 'today' }),
	TodayNext: reflections('next', { layout: 'today' }),
	TodayFinale: reflections('finale', { layout: 'today' }),
	ComposedEditorOnlyYear: reflections('year', { history: createUnwrappedFixtureHistory({ withoutChat: true }) }),
	ComposedEditorOnlyRhythm: reflections('editorRhythm', { history: createUnwrappedFixtureHistory({ withoutChat: true }) }),
	ComposedTryChat: reflections('tryChat', { history: createUnwrappedFixtureHistory({ withoutChat: true }) }),
	GameSkip: game('opening'),
	GameLilyPads: game('year'),
	GameRipples: game('tokens'),
	GameFishing: game('longest'),
	GameKoi: game('languages'),
	GameFerry: game('github'),
	LightCover: reflections('opening', { history: createUnwrappedFixtureHistory({ usage: 'low' }) }),
	LightYear: reflections('year', { history: createUnwrappedFixtureHistory({ usage: 'low' }) }),
	LightTokens: reflections('tokens', { history: createUnwrappedFixtureHistory({ usage: 'low' }) }),
	LightRhythm: reflections('rhythm', { history: createUnwrappedFixtureHistory({ usage: 'low' }) }),
	LightLongest: reflections('longest', { history: createUnwrappedFixtureHistory({ usage: 'low' }) }),
	LightModels: reflections('models', { history: createUnwrappedFixtureHistory({ usage: 'low' }) }),
	LightLanguages: reflections('languages', { history: createUnwrappedFixtureHistory({ usage: 'low' }) }),
	LightCommits: reflections('commits', { history: createUnwrappedFixtureHistory({ usage: 'low' }) }),
	LightVerdict: reflections('verdict', { history: createUnwrappedFixtureHistory({ usage: 'low' }) }),
	LightNext: reflections('next', { history: createUnwrappedFixtureHistory({ usage: 'low' }) }),
	LightTeam: reflections('team', { history: createUnwrappedFixtureHistory({ usage: 'low' }) }),
	LightFinale: reflections('finale', { history: createUnwrappedFixtureHistory({ usage: 'low' }) }),
	HeavyCover: reflections('opening', { history: createUnwrappedFixtureHistory({ usage: 'high' }) }),
	HeavyYear: reflections('year', { history: createUnwrappedFixtureHistory({ usage: 'high' }) }),
	HeavyTokens: reflections('tokens', { history: createUnwrappedFixtureHistory({ usage: 'high' }) }),
	HeavyRhythm: reflections('rhythm', { history: createUnwrappedFixtureHistory({ usage: 'high' }) }),
	HeavyLongest: reflections('longest', { history: createUnwrappedFixtureHistory({ usage: 'high' }) }),
	HeavyModels: reflections('models', { history: createUnwrappedFixtureHistory({ usage: 'high' }) }),
	HeavyLanguages: reflections('languages', { history: createUnwrappedFixtureHistory({ usage: 'high' }) }),
	HeavyCommits: reflections('commits', { history: createUnwrappedFixtureHistory({ usage: 'high' }) }),
	HeavyGitHub: reflections('github', { history: createUnwrappedFixtureHistory({ usage: 'high' }) }),
	HeavyVerdict: reflections('verdict', { history: createUnwrappedFixtureHistory({ usage: 'high' }) }),
	HeavyNext: reflections('next', { history: createUnwrappedFixtureHistory({ usage: 'high' }) }),
	HeavyTeam: reflections('team', { history: createUnwrappedFixtureHistory({ usage: 'high' }) }),
	HeavyFinale: reflections('finale', { history: createUnwrappedFixtureHistory({ usage: 'high' }) }),
	ReflectionsSmall: reflections('year', { width: 420, height: 560 }),
	ReflectionsLoading: defineComponentFixture({ render: context => renderUnwrapped(context, { loading: true, immersive: true }) }),
});
