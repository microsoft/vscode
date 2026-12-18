/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/levelUp.css';
import { $, addDisposableListener, append, clearNode, Dimension, DisposableResizeObserver, EventType, getWindow, isAncestorOfActiveElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { equals } from '../../../../../base/common/arrays.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpression, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Link } from '../../../../../platform/opener/browser/link.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { logUnconfiguredSettingExperimentTrigger } from '../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IColorTheme, IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../../common/editor.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IWebviewElement, IWebviewService } from '../../../webview/browser/webview.js';
import { mcpServerIcon } from '../aiCustomization/aiCustomizationIcons.js';
import { renderCustomizationMarketplaceIcon } from '../aiCustomization/aiCustomizationPresentation.js';
import { ICopilotConnectorsService } from '../aiCustomization/copilotConnectorsService.js';
import { LEVEL_UP_GROUPING_SETTING_ID } from '../../common/levelUp/levelUpEntryPoints.js';
import { getLevelUpGrouping, getLevelUpGroups, getLevelUpTopicGroup, ILevelUpGroup, LevelUpGrouping } from '../../common/levelUp/levelUpGroupings.js';
import { getLevelUpTopics, ILevelUpAction, ILevelUpTopic } from '../../common/levelUp/levelUpTopics.js';
import { detectWorkspaceConnectors, IDetectedWorkspaceConnector } from '../../common/levelUp/levelUpWorkspaceConnectors.js';
import { LevelUpEditorInput } from './levelUpEditorInput.js';
import { LevelUpActionKind, LevelUpTopicNavigation, logLevelUpActionRun, logLevelUpAnimation, logLevelUpTopicViewed, parseLevelUpAnimationMessage } from './levelUpTelemetry.js';
import { renderIllustration } from './levelUpIllustration.js';

const SELECTED_TOPIC_STORAGE_KEY = 'chat.levelUp.selectedTopic';

/** Below this width, the topics move above the content. */
const NARROW_WIDTH = 760;

/**
 * Teaches techniques for working with agents. Topics are listed in groups on the side, such as by level from beginner
 * to advanced, as {@link LEVEL_UP_GROUPING_SETTING_ID} says; the selected topic shows its explanation, actions to try
 * it, and an animation. When the editor is narrow, the groups are above the content, and only one group shows its topics.
 */
export class LevelUpEditor extends EditorPane {

	static readonly ID = 'workbench.editor.chatLevelUp';

	private root!: HTMLElement;
	private subtitle!: HTMLElement;
	private sections!: HTMLElement;
	private scrollable!: DomScrollableElement;
	private text!: HTMLElement;
	private footer!: HTMLElement;
	/** The title of the selected topic. */
	private title: HTMLElement | undefined;
	/** The buttons and links of the selected topic, if it has any. */
	private topicActions: HTMLElement | undefined;
	private webview!: IWebviewElement;

	private readonly navDisposables = this._register(new DisposableStore());
	private readonly topicDisposables = this._register(new DisposableStore());
	private readonly topicButtons = new Map<string, HTMLElement>();
	private readonly groupSections = new Map<string, { readonly section: HTMLElement; readonly toggle?: HTMLElement }>();
	private readonly listIdPrefix = `level-up-${generateUuid()}`;

	private grouping = LevelUpGrouping.Level;
	private groups = getLevelUpGroups(this.grouping);
	private allTopics = getLevelUpTopics();
	private topics: readonly ILevelUpTopic[] = [];
	private workspaceConnectors: readonly IDetectedWorkspaceConnector[] = [];
	private readonly workspaceConnectorDetection = this._register(new MutableDisposable());
	private connectedConnectors: ReadonlySet<string> = new Set();
	/** The icons of the selected topic's actions, by the name of the connector they show. */
	private readonly connectorIcons = new Map<HTMLElement, string>();
	private readonly connectorIconDisposables = this._register(new MutableDisposable<DisposableStore>());
	private selectedTopicId: string | undefined;
	/** The topic whose animation shows. */
	private illustratedTopicId: string | undefined;
	private narrow = false;
	/** The group whose topics show when the editor is narrow. */
	private expandedGroup: string | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService private readonly telemetry: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService private readonly storage: IStorageService,
		@IWebviewService private readonly webviewService: IWebviewService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@ICopilotConnectorsService private readonly copilotConnectorsService: ICopilotConnectorsService,
	) {
		super(LevelUpEditor.ID, group, telemetry, themeService, storage);
		this.selectedTopicId = this.storage.get(SELECTED_TOPIC_STORAGE_KEY, StorageScope.PROFILE);
	}

	protected createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.level-up-editor'));

		const nav = append(this.root, $('nav.level-up-nav', { 'aria-label': localize('levelUp.topics', "Topics") }));
		const header = append(nav, $('.level-up-nav-header'));
		append(header, $('h2.level-up-nav-title')).textContent = localize('levelUp.title', "Level Up with Copilot");
		this.subtitle = append(header, $('p.level-up-nav-subtitle'));
		this.sections = append(nav, $('.level-up-sections'));
		this._register(addDisposableListener(this.sections, EventType.KEY_DOWN, e => this.onNavKeyDown(new StandardKeyboardEvent(e))));

		const main = $('.level-up-main');
		const topic = append(main, $('article.level-up-topic'));
		this.text = append(topic, $('.level-up-text'));
		const illustration = append(topic, $('.level-up-illustration'));
		this.footer = append(topic, $('.level-up-footer'));
		this.scrollable = this._register(new DomScrollableElement(main, {
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Auto,
		}));
		append(this.root, this.scrollable.getDomNode());
		// The topic and its viewport change size after rendering, such as when its text reflows or a level opens above it.
		const resizeObserver = this._register(new DisposableResizeObserver('levelUpEditor', () => this.scrollable.scanDomNode(), getWindow(parent)));
		this._register(resizeObserver.observe(topic));
		this._register(resizeObserver.observe(this.scrollable.getDomNode()));

		// The webview is mounted once: moving its frame would reload it.
		this.webview = this._register(this.webviewService.createWebviewElement({
			title: localize('levelUp.animation', "Animation"),
			options: { disableServiceWorker: true },
			contentOptions: { allowScripts: true },
			extension: undefined,
		}));
		this.webview.mountTo(illustration, getWindow(illustration));
		// The illustration doesn't scroll, so the wheel over it scrolls the page, as it does elsewhere.
		this._register(this.webview.onDidWheel(e => this.scrollable.delegateScrollFromMouseWheelEvent({ ...e, preventDefault: () => { }, stopPropagation: () => { } })));
		this._register(this.webview.onMessage(e => {
			const message = parseLevelUpAnimationMessage(e.message);
			const topic = this.selectedTopic();
			if (message && topic) {
				logLevelUpAnimation(this.telemetry, topic, message);
			}
		}));

		this._register(this.contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(this.whenKeys)) {
				this.render();
			}
		}));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (this.input && e.affectsConfiguration(LEVEL_UP_GROUPING_SETTING_ID)) {
				// Removing the user's grouping shows the one the experiment assigns, so the trigger comes first here too
				logUnconfiguredSettingExperimentTrigger(this.telemetry, this.configurationService, LEVEL_UP_GROUPING_SETTING_ID);
				this.render();
			}
		}));

		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => this.detectWorkspaceConnectors()));
		this.detectWorkspaceConnectors();
		this.connectedConnectors = this.getConnectedConnectors();
		this.allTopics = this.createTopics();
		this._register(this.copilotConnectorsService.onDidChange(() => this.onDidChangeConnectors()));
		// Reads the catalog without signing in, so that the Connectors topic knows which connectors are connected
		const cts = new CancellationTokenSource();
		this._register(toDisposable(() => cts.dispose(true)));
		this.copilotConnectorsService.getConnectors(cts.token).catch(() => { /* Without the catalog, no connector counts as connected */ });
	}

	protected override onThemeChange(theme: IColorTheme): void {
		super.onThemeChange(theme);
		this.renderConnectorIcons();
	}

	/** Shows the logos of the connectors from the catalog, or no icon when the catalog has none for a connector. */
	private renderConnectorIcons(): void {
		const store = this.connectorIconDisposables.value = new DisposableStore();
		const connectors = this.copilotConnectorsService.connectors;
		for (const [container, name] of this.connectorIcons) {
			const icon = connectors.find(connector => connector.name === name)?.icon;
			container.hidden = !icon;
			if (icon) {
				renderCustomizationMarketplaceIcon(container, mcpServerIcon, icon, this.theme.type, store);
			}
		}
	}

	/** Looks for services that the workspace uses, so that the Connectors topic can suggest their connectors first. */
	private detectWorkspaceConnectors(): void {
		const cts = new CancellationTokenSource();
		this.workspaceConnectorDetection.value = toDisposable(() => cts.dispose(true));
		const folders = this.workspaceContextService.getWorkspace().folders.map(folder => folder.uri);
		detectWorkspaceConnectors(this.fileService, folders, cts.token).then(workspaceConnectors => {
			if (cts.token.isCancellationRequested || equals(workspaceConnectors, this.workspaceConnectors, (a, b) => a.connector.name === b.connector.name && a.evidence === b.evidence)) {
				return;
			}
			this.workspaceConnectors = workspaceConnectors;
			this.updateConnectorsTopic();
		}, onUnexpectedError);
	}

	private onDidChangeConnectors(): void {
		const connected = this.getConnectedConnectors();
		if (connected.size === this.connectedConnectors.size && [...connected].every(name => this.connectedConnectors.has(name))) {
			this.renderConnectorIcons();
			return;
		}
		this.connectedConnectors = connected;
		this.updateConnectorsTopic();
	}

	private getConnectedConnectors(): ReadonlySet<string> {
		return new Set(this.copilotConnectorsService.connectors.filter(connector => connector.connectionStatus === 'connected').map(connector => connector.name));
	}

	private createTopics(): readonly ILevelUpTopic[] {
		return getLevelUpTopics({ workspaceConnectors: this.workspaceConnectors, connectedConnectors: this.connectedConnectors });
	}

	/** Only the Connectors topic depends on the workspace and the connected connectors, so other topics keep their place and animation. */
	private updateConnectorsTopic(): void {
		this.allTopics = this.createTopics();
		this.topics = this.applicableTopics();
		if (this.input && this.selectedTopicId === 'connectors') {
			this.renderTopic(true);
		}
	}

	/** The topics that apply, ordered by group, so that Previous and Next go through them as the list shows them. */
	private applicableTopics(): readonly ILevelUpTopic[] {
		const groupIds = this.groups.groups.map(group => group.id);
		return this.allTopics
			.filter(topic => !topic.when || this.contextKeyService.contextMatchesRules(topic.when))
			.sort((a, b) => groupIds.indexOf(this.groupOf(a)) - groupIds.indexOf(this.groupOf(b)));
	}

	private groupOf(topic: ILevelUpTopic): string {
		return getLevelUpTopicGroup(topic, this.grouping);
	}

	override async setInput(input: LevelUpEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		// An experiment decides how the topics are grouped, so the trigger comes before they show, in every arm
		logUnconfiguredSettingExperimentTrigger(this.telemetry, this.configurationService, LEVEL_UP_GROUPING_SETTING_ID);
		this.render(LevelUpTopicNavigation.Open);
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (visible) {
			// Hidden editors are detached from the document, which destroys the content of the webview.
			this.webview.reinitializeAfterDismount();
		}
	}

	override layout(dimension: Dimension): void {
		this.root.style.width = `${dimension.width}px`;
		this.root.style.height = `${dimension.height}px`;
		const narrow = dimension.width < NARROW_WIDTH;
		this.root.classList.toggle('narrow', narrow);
		if (narrow !== this.narrow) {
			this.narrow = narrow;
			this.renderNav();
		}
		this.scrollable.scanDomNode();
	}

	override focus(): void {
		super.focus();
		const visible = this.visibleTopicButtons();
		const selected = this.selectedTopicId ? this.topicButtons.get(this.selectedTopicId) : undefined;
		(selected && visible.includes(selected) ? selected : visible[0])?.focus();
	}

	private selectTopic(id: string, navigation: LevelUpTopicNavigation): void {
		const topic = this.topics.find(topic => topic.id === id);
		if (topic) {
			this.selectedTopicId = id;
			this.expandedGroup = this.groupOf(topic);
			this.storage.store(SELECTED_TOPIC_STORAGE_KEY, id, StorageScope.PROFILE, StorageTarget.USER);
			this.updateNav();
			this.renderTopic();
			logLevelUpTopicViewed(this.telemetry, topic, navigation);
		}
	}

	/** Selects a topic with the Previous or Next button, which goes away with the topic it is in, so focus moves to the new topic's title. */
	private selectTopicFromFooter(id: string, navigation: LevelUpTopicNavigation): void {
		this.selectTopic(id, navigation);
		this.title?.focus();
	}

	private selectedTopic(): ILevelUpTopic | undefined {
		return this.topics.find(topic => topic.id === this.selectedTopicId);
	}

	private get whenKeys(): Set<string> {
		return new Set(this.allTopics.flatMap(topic => [topic, ...topic.actions ?? [], ...topic.links ?? []].flatMap(item => item.when?.keys() ?? [])));
	}

	private applies(when: ContextKeyExpression | undefined): boolean {
		return !when || this.contextKeyService.contextMatchesRules(when);
	}

	/**
	 * @param navigation How the topic that shows was reached, when this shows it to the user for the first time. Without
	 * it, a topic that already shows keeps its animation, as when only its buttons change.
	 */
	private render(navigation?: LevelUpTopicNavigation): void {
		this.grouping = getLevelUpGrouping(this.configurationService);
		this.groups = getLevelUpGroups(this.grouping);
		this.subtitle.textContent = this.groups.description;
		this.sections.classList.toggle('level-up-icon-groups', !this.groups.steps);
		this.topics = this.applicableTopics();
		if (!this.topics.some(topic => topic.id === this.selectedTopicId)) {
			this.selectedTopicId = this.topics[0]?.id;
		}
		const topic = this.selectedTopic();
		this.expandedGroup = topic && this.groupOf(topic);
		this.renderNav();
		this.renderTopic(!navigation && !!topic && topic.id === this.illustratedTopicId);
		if (topic && navigation) {
			logLevelUpTopicViewed(this.telemetry, topic, navigation);
		}
	}

	private renderNav(): void {
		const restoreFocus = isAncestorOfActiveElement(this.sections);
		this.navDisposables.clear();
		this.topicButtons.clear();
		this.groupSections.clear();
		clearNode(this.sections);

		this.groups.groups.forEach((group, groupIndex) => {
			const topics = this.topics.filter(topic => this.groupOf(topic) === group.id);
			if (!topics.length) {
				return;
			}
			const listId = `${this.listIdPrefix}-${group.id}`;
			const section = append(this.sections, $('section.level-up-section'));
			let toggle: HTMLElement | undefined;
			if (this.narrow) {
				toggle = append(section, $('button.level-up-section-title.level-up-section-toggle', { type: 'button', 'aria-controls': listId }));
				this.navDisposables.add(addDisposableListener(toggle, EventType.CLICK, () => this.expandGroup(group.id)));
			}
			const title = toggle ?? append(section, $('h3.level-up-section-title'));
			append(title, this.groupMarker(group, groupIndex));
			append(title, $('span.level-up-section-label')).textContent = group.label;
			if (toggle) {
				append(toggle, $(`span.level-up-section-chevron${ThemeIcon.asCSSSelector(Codicon.chevronDown)}`, { 'aria-hidden': 'true' }));
			}

			// The body collapses to nothing, so that a group opens and closes smoothly
			const body = append(section, $('.level-up-section-body'));
			const list = append(append(body, $('.level-up-section-clip')), $('ul.level-up-topic-list', { id: listId, 'aria-label': group.label }));
			for (const topic of topics) {
				const button = append(append(list, $('li')), $('button.level-up-topic-button', { type: 'button' }));
				button.textContent = topic.keyword;
				this.navDisposables.add(addDisposableListener(button, EventType.CLICK, () => this.selectTopic(topic.id, LevelUpTopicNavigation.List)));
				this.topicButtons.set(topic.id, button);
			}
			this.groupSections.set(group.id, { section, toggle });
		});
		this.updateNav();

		if (restoreFocus) {
			this.focus();
		}
	}

	/** Shows the selected topic and, when the editor is narrow, which group shows its topics. */
	private updateNav(): void {
		for (const [id, button] of this.topicButtons) {
			const selected = id === this.selectedTopicId;
			button.classList.toggle('selected', selected);
			if (selected) {
				button.setAttribute('aria-current', 'true');
			} else {
				button.removeAttribute('aria-current');
			}
		}
		for (const [groupId, { section, toggle }] of this.groupSections) {
			const expanded = !this.narrow || groupId === this.expandedGroup;
			section.classList.toggle('expanded', expanded);
			toggle?.setAttribute('aria-expanded', String(expanded));
		}
	}

	private expandGroup(groupId: string): void {
		this.expandedGroup = groupId;
		this.updateNav();
	}

	private visibleTopicButtons(): HTMLElement[] {
		return this.topics
			.filter(topic => !this.narrow || this.groupOf(topic) === this.expandedGroup)
			.map(topic => this.topicButtons.get(topic.id))
			.filter(button => !!button);
	}

	/** How far along the steps a group is, like the levels of a game, or the icon of a group that isn't a step. */
	private groupMarker(group: ILevelUpGroup, groupIndex: number): HTMLElement {
		if (this.groups.steps) {
			return stepPips(this.groups.groups.length, groupIndex);
		}
		return $(`span.level-up-group-icon${group.icon ? ThemeIcon.asCSSSelector(group.icon) : ''}`, { 'aria-hidden': 'true' });
	}

	/**
	 * @param refresh Whether the selected topic only changed its text, as when the Connectors topic suggests other
	 * connectors. The animation and scroll position stay, and so does focus on the topic's controls.
	 */
	private renderTopic(refresh = false): void {
		const focusedControl = refresh ? this.topicControls().findIndex(control => isAncestorOfActiveElement(control)) : -1;
		this.topicDisposables.clear();
		this.topicActions = undefined;
		this.connectorIcons.clear();
		this.connectorIconDisposables.clear();
		clearNode(this.text);
		this.title = undefined;
		clearNode(this.footer);

		const index = this.topics.findIndex(topic => topic.id === this.selectedTopicId);
		const topic = this.topics[index];
		if (!topic) {
			this.webview.setHtml('');
			this.illustratedTopicId = undefined;
			return;
		}

		const eyebrow = append(this.text, $('.level-up-eyebrow'));
		const groupIndex = this.groups.groups.findIndex(group => group.id === this.groupOf(topic));
		const group = this.groups.groups[groupIndex];
		append(eyebrow, this.groupMarker(group, groupIndex));
		append(eyebrow, $('span')).textContent = group.label;
		// The title can take focus, for when the control that had it goes away with the previous topic
		this.title = append(this.text, $('h1.level-up-title', { tabindex: '-1' }));
		this.title.textContent = topic.title;
		append(this.text, $('p.level-up-summary')).textContent = topic.summary;

		append(this.text, $('h2.level-up-steps-title')).textContent = topic.stepsTitle ?? localize('levelUp.howTo', "How to use it");
		const steps = append(this.text, $('ul.level-up-steps'));
		for (const step of topic.steps) {
			const item = append(steps, $('li'));
			if (step.term) {
				append(item, $('strong')).textContent = step.term;
				item.append(' ');
			}
			item.append(step.text);
		}

		if (topic.tip) {
			const tip = append(this.text, $('p.level-up-tip'));
			append(tip, $(ThemeIcon.asCSSSelector(Codicon.lightbulb), { 'aria-hidden': 'true' }));
			append(tip, $('span')).textContent = topic.tip;
		}

		const topicActions = topic.actions?.filter(action => this.applies(action.when)) ?? [];
		const topicLinks = topic.links?.filter(link => this.applies(link.when)) ?? [];
		if (topicActions.length || topicLinks.length) {
			const actions = this.topicActions = append(this.text, $('.level-up-actions'));
			topicActions.forEach((action, actionIndex) => {
				const button = this.topicDisposables.add(new Button(actions, { ...defaultButtonStyles, secondary: actionIndex > 0 }));
				button.label = action.label;
				if (action.connector) {
					button.element.classList.add('level-up-connector-action');
					const icon = $('span.level-up-action-icon', { 'aria-hidden': 'true' });
					button.element.prepend(icon);
					this.connectorIcons.set(icon, action.connector);
				}
				this.topicDisposables.add(button.onDidClick(() => this.run(topic, action, LevelUpActionKind.Button, actionIndex === 0)));
			});
			if (this.connectorIcons.size) {
				this.renderConnectorIcons();
				// The catalog is usually loaded already; this only reads it, without signing in
				const cts = new CancellationTokenSource();
				this.topicDisposables.add(toDisposable(() => cts.dispose(true)));
				this.copilotConnectorsService.getConnectors(cts.token).then(() => {
					if (!cts.token.isCancellationRequested) {
						this.renderConnectorIcons();
					}
				}, () => { /* Without the catalog, the actions show no logos */ });
			}
			for (const link of topicLinks) {
				this.topicDisposables.add(this.instantiationService.createInstance(Link, actions, { label: link.label, href: '' }, { opener: () => this.run(topic, link, LevelUpActionKind.Link, false) }));
			}
		}

		const previous = this.topics[index - 1];
		const next = this.topics[index + 1];
		if (previous) {
			const button = this.topicDisposables.add(new Button(this.footer, { ...defaultButtonStyles, secondary: true }));
			button.label = localize('levelUp.previous', "Previous: {0}", previous.keyword);
			this.topicDisposables.add(button.onDidClick(() => this.selectTopicFromFooter(previous.id, LevelUpTopicNavigation.Previous)));
		}
		if (next) {
			const button = this.topicDisposables.add(new Button(this.footer, { ...defaultButtonStyles, secondary: true }));
			button.element.classList.add('level-up-next');
			button.label = localize('levelUp.next', "Next: {0}", next.keyword);
			this.topicDisposables.add(button.onDidClick(() => this.selectTopicFromFooter(next.id, LevelUpTopicNavigation.Next)));
		}

		if (!refresh) {
			this.webview.setHtml(renderIllustration(topic.illustration(), topic.illustrationLabel));
			this.illustratedTopicId = topic.id;
			this.scrollable.setScrollPosition({ scrollTop: 0 });
		}
		this.scrollable.scanDomNode();
		if (focusedControl >= 0) {
			const controls = this.topicControls();
			controls[Math.min(focusedControl, controls.length - 1)]?.focus();
		}
	}

	/** The buttons and links of the selected topic, in order. Each button and link is one element. */
	private topicControls(): HTMLElement[] {
		return [...this.topicActions?.children ?? [], ...this.footer.children].filter(isHTMLElement);
	}

	private run(topic: ILevelUpTopic, action: ILevelUpAction, kind: LevelUpActionKind, isPrimary: boolean): void {
		logLevelUpActionRun(this.telemetry, topic, action, kind, isPrimary);
		this.commandService.executeCommand(action.commandId, ...(action.args ?? [])).catch(onUnexpectedError);
	}

	/** The arrow keys move between the topics that show. */
	private onNavKeyDown(event: StandardKeyboardEvent): void {
		const forward = event.equals(KeyCode.DownArrow) || event.equals(KeyCode.RightArrow);
		if (!forward && !event.equals(KeyCode.UpArrow) && !event.equals(KeyCode.LeftArrow)) {
			return;
		}
		const buttons = this.visibleTopicButtons();
		const current = buttons.findIndex(button => button === event.target);
		if (current === -1) {
			return;
		}
		event.preventDefault();
		buttons[(current + (forward ? 1 : -1) + buttons.length) % buttons.length].focus();
	}
}

/** One pip for each step, filled up to the step, like the levels of a game. */
function stepPips(stepCount: number, stepIndex: number): HTMLElement {
	const pips = $('span.level-up-pips', { 'aria-hidden': 'true' });
	for (let i = 0; i < stepCount; i++) {
		append(pips, $('span.level-up-pip' + (i <= stepIndex ? '.reached' : '')));
	}
	return pips;
}
