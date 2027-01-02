/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IKeyboardEvent } from '../../keybinding/common/keybinding.js';
import { IPickerQuickAccessItem } from '../../quickinput/browser/pickerQuickAccess.js';
import { Event } from '../../../base/common/event.js';
import { IAction } from '../../../base/common/actions.js';
import { IQuickPickItem } from '../../quickinput/common/quickInput.js';
import { IDisposable, Disposable, toDisposable } from '../../../base/common/lifecycle.js';

export const IAccessibleViewService = createDecorator<IAccessibleViewService>('accessibleViewService');

export const enum AccessibleViewProviderId {
	Terminal = 'terminal',
	TerminalChat = 'terminal-chat',
	TerminalHelp = 'terminal-help',
	DiffEditor = 'diffEditor',
	MultiDiffEditorFileList = 'multiDiffEditorFileList',
	MergeEditor = 'mergeEditor',
	PanelChat = 'panelChat',
	ChatHtmlPreview = 'chatHtmlPreview',
	CustomizationMigrations = 'customizationMigrations',
	CustomizationDiscovery = 'customizationDiscovery',
	ModelRouters = 'modelRouters',
	AppearanceCustomization = 'appearanceCustomization',
	Remotes = 'remotes',
	McpServerConfiguration = 'mcpServerConfiguration',
	ChatTerminalOutput = 'chatTerminalOutput',
	ChatBackgroundShellOutput = 'chatBackgroundShellOutput',
	ChatThinking = 'chatThinking',
	InlineChat = 'inlineChat',
	AgentChat = 'agentChat',
	QuickChat = 'quickChat',
	InlineCompletions = 'inlineCompletions',
	KeybindingsEditor = 'keybindingsEditor',
	SandboxProfiles = 'sandboxProfiles',
	Notebook = 'notebook',
	ReplEditor = 'replEditor',
	Editor = 'editor',
	Hover = 'hover',
	Notification = 'notification',
	EmptyEditorHint = 'emptyEditorHint',
	Comments = 'comments',
	CommentThread = 'commentThread',
	Repl = 'repl',
	ReplHelp = 'replHelp',
	RunAndDebug = 'runAndDebug',
	Walkthrough = 'walkthrough',
	ChatLevelUp = 'chatLevelUp',
	ReleaseNotes = 'releaseNotes',
	SourceControl = 'scm',
	EditorFindHelp = 'editorFindHelp',
	SearchHelp = 'searchHelp',
	TerminalFindHelp = 'terminalFindHelp',
	WebviewFindHelp = 'webviewFindHelp',
	OutputFindHelp = 'outputFindHelp',
	ChatFindHelp = 'chatFindHelp',
	ChatViewSessionsList = 'chatViewSessionsList',
	ProblemsFilterHelp = 'problemsFilterHelp',
	SessionsChat = 'sessionsChat',
	ArtifactDetails = 'artifactDetails',
	SessionsStorageCleanup = 'sessionsStorageCleanup',
	SessionWorkspaceEditor = 'sessionWorkspaceEditor',
	SessionsChanges = 'sessionsChanges',
	EmptyFileEditorSearch = 'emptyFileEditorSearch',
	SessionsListNotification = 'sessionsListNotification',
	SessionsGetStarted = 'sessionsGetStarted',
	SessionCanvas = 'sessionCanvas',
	Survey = 'survey',
	Automations = 'automations',
	AgentsWindowExtensions = 'agentsWindowExtensions',
	CustomizationsPanel = 'customizationsPanel',
	ConnectionDiagnostics = 'connectionDiagnostics',
	SessionPorts = 'sessionPorts',
	SessionDesktop = 'sessionDesktop',
	BrowserElementCommenting = 'browserElementCommenting',
	ScreenshotTool = 'screenshotTool',
	ChatPetAchievements = 'chatPetAchievements',
	/** Shared by the jump game's accessibility help and current-state view. */
	ChatPetJumpGame = 'chatPetJumpGame',
	ChatPlanNudge = 'chatPlanNudge',
}

export const enum AccessibleViewType {
	Help = 'help',
	View = 'view'
}

export const enum NavigationType {
	Previous = 'previous',
	Next = 'next'
}

export interface IAccessibleViewOptions {
	readMoreUrl?: string;
	/**
	 * Defaults to markdown
	 */
	language?: string;
	/**
	 * Set for content that VS Code did not author, such as model output.
	 * Its links cannot be opened, and extensions cannot read it or act on it.
	 */
	untrustedContent?: boolean;
	type: AccessibleViewType;
	/**
	 * By default, places the cursor on the top line of the accessible view.
	 * If set to 'initial-bottom', places the cursor on the bottom line initially and returns it to the bottom when the content changes.
	 * If set to 'initial-bottom-preserve', places the cursor on the bottom line initially and preserves its position when the content changes.
	 * If set to 'bottom', places the cursor on the bottom line of the accessible view.
	 */
	position?: 'bottom' | 'initial-bottom' | 'initial-bottom-preserve';
	/**
	 * @returns a string that will be used as the content of the help dialog
	 * instead of the one provided by default.
	 */
	customHelp?: () => string;
	/**
	 * If this provider might want to request to be shown again, provide an ID.
	 */
	id?: AccessibleViewProviderId;

	/**
	 * Keybinding items to configure
	 */
	configureKeybindingItems?: IQuickPickItem[];

	/**
	 * Keybinding items that are already configured
	 */
	configuredKeybindingItems?: IQuickPickItem[];
}


export interface IAccessibleViewContentProvider extends IBasicContentProvider, IDisposable {
	id: AccessibleViewProviderId;
	verbositySettingKey: string;
	/**
	 * Note that a Codicon class should be provided for each action.
	 * If not, a default will be used.
	 */
	onKeyDown?(e: IKeyboardEvent): void;
	/**
	 * When the language is markdown, this is provided by default.
	 */
	getSymbols?(): IAccessibleViewSymbol[];
	/**
	 * Note that this will only take effect if the provider has an ID.
	 */
	readonly onDidRequestClearLastProvider?: Event<AccessibleViewProviderId>;
}


export interface IAccessibleViewSymbol extends IPickerQuickAccessItem {
	markdownToParse?: string;
	firstListItem?: string;
	lineNumber?: number;
	endLineNumber?: number;
}

export interface IPosition {
	lineNumber: number;
	column: number;
}

export interface IAccessibleViewService {
	readonly _serviceBrand: undefined;
	// The provider will be disposed when the view is closed
	show(provider: AccesibleViewContentProvider, position?: IPosition): void;
	showLastProvider(id: AccessibleViewProviderId): void;
	showAccessibleViewHelp(): void;
	next(): void;
	previous(): void;
	navigateToCodeBlock(type: 'next' | 'previous'): void;
	goToSymbol(): void;
	disableHint(): void;
	getPosition(id: AccessibleViewProviderId): IPosition | undefined;
	setPosition(position: IPosition, reveal?: boolean, select?: boolean): void;
	getLastPosition(): IPosition | undefined;
	/**
	 * If the setting is enabled, provides the open accessible view hint as a localized string.
	 * @param verbositySettingKey The setting key for the verbosity of the feature
	 */
	getOpenAriaHint(verbositySettingKey: string): string | null;
	getCodeBlockContext(): ICodeBlockActionContext | undefined;
	configureKeybindings(unassigned: boolean): void;
	openHelpLink(): void;
}


export interface ICodeBlockActionContext {
	code: string;
	languageId?: string;
	codeBlockIndex: number;
	element: unknown;
}

export type AccesibleViewContentProvider = AccessibleContentProvider | ExtensionContentProvider;

export class AccessibleContentProvider extends Disposable implements IAccessibleViewContentProvider {

	/** Releases caller-owned state on teardown, including context-view replacement without onClose. */
	onDispose?: () => void;

	/** The original provider, if this provider is a copy of it. */
	original?: AccesibleViewContentProvider;

	constructor(
		public id: AccessibleViewProviderId,
		public options: IAccessibleViewOptions,
		public provideContent: () => string,
		public onClose: () => void,
		public verbositySettingKey: string,
		public onOpen?: () => IDisposable | void,
		public actions?: IAction[],
		public provideNextContent?: () => string | undefined,
		public providePreviousContent?: () => string | undefined,
		public onDidChangeContent?: Event<void>,
		public onKeyDown?: (e: IKeyboardEvent) => void,
		public getSymbols?: () => IAccessibleViewSymbol[],
		public onDidRequestClearLastProvider?: Event<AccessibleViewProviderId>,
	) {
		super();
		this._register(toDisposable(() => this.onDispose?.()));
	}
}

export function isIAccessibleViewContentProvider(obj: unknown): obj is IAccessibleViewContentProvider {
	if (!obj || typeof obj !== 'object') {
		return false;
	}

	const candidate = obj as Partial<IAccessibleViewContentProvider>;
	return !!candidate.id
		&& !!candidate.options
		&& typeof candidate.provideContent === 'function'
		&& typeof candidate.onClose === 'function'
		&& typeof candidate.verbositySettingKey === 'string';
}

export class ExtensionContentProvider extends Disposable implements IBasicContentProvider {

	/** The original provider, if this provider is a copy of it. */
	original?: AccesibleViewContentProvider;

	constructor(
		public readonly id: string,
		public options: IAccessibleViewOptions,
		public provideContent: () => string,
		public onClose: () => void,
		public onOpen?: () => void,
		public provideNextContent?: () => string | undefined,
		public providePreviousContent?: () => string | undefined,
		public actions?: IAction[],
		public onDidChangeContent?: Event<void>,
	) {
		super();
	}
}

export interface IBasicContentProvider extends IDisposable {
	id: string;
	options: IAccessibleViewOptions;
	onClose(): void;
	provideContent(): string;
	/** May return resources that are released when this showing of the view ends. */
	onOpen?(): IDisposable | void;
	actions?: IAction[];
	providePreviousContent?(): void;
	provideNextContent?(): void;
	readonly onDidChangeContent?: Event<void>;
}
