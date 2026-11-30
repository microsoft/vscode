/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../base/common/buffer.js';
import { IStringDictionary } from '../../../base/common/collections.js';
import { AGENTS_AUTHORITY } from '../../../base/common/network.js';
import { PerformanceMark } from '../../../base/common/performance.js';
import { isLinuxSnap, isMacintosh, isNative, isTahoeOrNewer, isWeb } from '../../../base/common/platform.js';
import { env } from '../../../base/common/process.js';
import { URI, UriComponents, UriDto } from '../../../base/common/uri.js';
import { ISandboxConfiguration } from '../../../base/parts/sandbox/common/sandboxTypes.js';
import { IConfigurationService, isConfigured } from '../../configuration/common/configuration.js';
import { IEditorOptions } from '../../editor/common/editor.js';
import { NativeParsedArgs } from '../../environment/common/argv.js';
import { FileType } from '../../files/common/files.js';
import { ILoggerResource, LogLevel } from '../../log/common/log.js';
import { PolicyDefinition, PolicyValue } from '../../policy/common/policy.js';
import { IPartsSplash } from '../../theme/common/themeService.js';
import { IUserDataProfile } from '../../userDataProfile/common/userDataProfile.js';
import { IAnyWorkspaceIdentifier, ISingleFolderWorkspaceIdentifier, IWorkspaceIdentifier } from '../../workspace/common/workspace.js';

export const WindowMinimumSize = {
	WIDTH: 400,
	WIDTH_WITH_VERTICAL_PANEL: 600,
	HEIGHT: 270
};

export interface IPoint {
	readonly x: number;
	readonly y: number;
}

export interface IRectangle extends IPoint {
	readonly width: number;
	readonly height: number;
}

export interface IBaseOpenWindowsOptions {

	/**
	 * Whether to reuse the window or open a new one.
	 */
	readonly forceReuseWindow?: boolean;

	/**
	 * The remote authority to use when windows are opened with either
	 * - no workspace (empty window)
	 * - a workspace that is neither `file://` nor `vscode-remote://`
	 * Use 'null' for a local window.
	 * If not set, defaults to the remote authority of the current window.
	 */
	readonly remoteAuthority?: string | null;

	readonly forceProfile?: string;
	readonly forceTempProfile?: boolean;
}

export interface IOpenWindowOptions extends IBaseOpenWindowsOptions {
	readonly forceNewWindow?: boolean;
	readonly preferNewWindow?: boolean;

	readonly noRecentEntry?: boolean;

	readonly addMode?: boolean;
	readonly removeMode?: boolean;

	readonly diffMode?: boolean;
	readonly mergeMode?: boolean;
	readonly gotoLineMode?: boolean;

	readonly waitMarkerFileURI?: URI;

	/**
	 * When set, the opened window is asked to open the chat session identified
	 * by this resource once it is ready. Used to hand off a session (e.g. from
	 * the Agents window) so the new window restores both the folder and session.
	 */
	readonly chatSessionToOpen?: URI;
}

export interface IAddRemoveFoldersRequest {
	readonly foldersToAdd: UriComponents[];
	readonly foldersToRemove: UriComponents[];
}

interface IOpenedWindow {
	readonly id: number;
	readonly title: string;
	readonly filename?: string;
}

export interface IOpenedMainWindow extends IOpenedWindow {
	readonly workspace?: IAnyWorkspaceIdentifier;
	readonly dirty: boolean;
	readonly iconPath?: URI;
}

export interface IOpenedAuxiliaryWindow extends IOpenedWindow {
	readonly parentId: number;
}

export function isOpenedAuxiliaryWindow(candidate: IOpenedMainWindow | IOpenedAuxiliaryWindow): candidate is IOpenedAuxiliaryWindow {
	return typeof (candidate as IOpenedAuxiliaryWindow).parentId === 'number';
}

export interface IOpenEmptyWindowOptions extends IBaseOpenWindowsOptions {

	/**
	 * Opens the new empty window in Agents mode, showing the sessions of this
	 * folder. Ignored where the window can't switch into Agents mode.
	 */
	readonly agentsModeScope?: URI;

	/**
	 * Opens the new empty window in Agents mode, showing this session, or this
	 * chat of it, and opening it. Ignored where the window can't switch into
	 * Agents mode. Never set together with {@link agentsModeScope}.
	 */
	readonly agentsModeSession?: { readonly session: URI; readonly chat?: URI };
}

/** A multi-root workspace of an editor window. */
export interface IAgentsWindowWorkspace {
	/** The workspace's `.code-workspace` file; absent for an untitled workspace, whose folders are selected without a workspace. */
	readonly file?: UriComponents;
	/** The workspace's folders, in their order. Never empty. */
	readonly folders: readonly UriComponents[];
}

export interface IAgentsWindowDraft {
	readonly inputText: string;
	/** URI-aware serialized chat attachments, including exported image data. */
	readonly attachments: string;
}

export function isAgentsWindowDraft(value: unknown): value is IAgentsWindowDraft {
	const draft = value as Partial<IAgentsWindowDraft> | undefined;
	return !!draft && typeof draft.inputText === 'string' && typeof draft.attachments === 'string';
}

export interface IAgentsWindowNewSessionLink {
	readonly workspaceUri?: URI;
	readonly draft: IAgentsWindowDraft;
}

export function parseExternalAgentsWindowNewSessionLinkUri(uri: URI | string, productUrlProtocol: string): IAgentsWindowNewSessionLink | undefined {
	const parsed = typeof uri === 'string' ? URI.parse(uri) : uri;
	if (parsed.scheme !== productUrlProtocol || parsed.authority !== AGENTS_AUTHORITY || parsed.path !== '/new') {
		return undefined;
	}

	const params = new URLSearchParams(parsed.query);
	const workspace = params.get('workspace');
	const prompt = params.get('prompt');
	if (!prompt || workspace === '') {
		return undefined;
	}

	try {
		return {
			workspaceUri: workspace === null ? undefined : URI.parse(workspace, true),
			draft: { inputText: prompt, attachments: '[]' },
		};
	} catch {
		return undefined;
	}
}

/**
 * Query parameter of a `file` or `vscode-remote` product protocol link naming a
 * chat session resource to open in the window the link opens.
 */
export const CHAT_SESSION_LINK_QUERY_PARAM = 'session';

/**
 * Query parameter of a `file` or `vscode-remote` product protocol link naming a
 * Copilot CLI session, by its CLI session id, to open in the window the link
 * opens. The window decides which provider opens the session, so callers such
 * as the Copilot CLI's `/code` command do not depend on a provider-specific URI.
 */
export const COPILOT_CLI_SESSION_LINK_QUERY_PARAM = 'copilotCliSession';

/**
 * A chat session to open in the window that a product protocol link opens.
 */
export type ChatSessionToOpen =
	| { readonly kind: 'resource'; readonly resource: string }
	| { readonly kind: 'copilotCli'; readonly sessionId: string };

/**
 * Whether `sessionId` is a valid Copilot CLI session id. Mirrors the Copilot CLI
 * runtime's rule (non-empty ASCII letters, digits, `_` and `-`), with an upper
 * bound on the length.
 */
export function isValidCopilotCliSessionId(sessionId: string): boolean {
	return /^[A-Za-z0-9_-]{1,256}$/.test(sessionId);
}

/**
 * Removes the chat session parameters from the query of a product protocol
 * link and returns the link without them, along with the chat session to open,
 * if any.
 *
 * Both parameters are always removed, even when their values are invalid, so
 * that they never reach the window that opens for the link. A link without
 * either parameter is returned unchanged.
 */
export function extractChatSessionToOpen(uri: URI): { readonly uri: URI; readonly chatSessionToOpen: ChatSessionToOpen | undefined } {
	const params = new URLSearchParams(uri.query);
	const resource = params.get(CHAT_SESSION_LINK_QUERY_PARAM);
	const copilotCliSessionId = params.get(COPILOT_CLI_SESSION_LINK_QUERY_PARAM);
	if (resource === null && copilotCliSessionId === null) {
		return { uri, chatSessionToOpen: undefined };
	}

	params.delete(CHAT_SESSION_LINK_QUERY_PARAM);
	params.delete(COPILOT_CLI_SESSION_LINK_QUERY_PARAM);
	const uriWithoutChatSession = uri.with({ query: params.toString() });

	if (resource) {
		return { uri: uriWithoutChatSession, chatSessionToOpen: { kind: 'resource', resource } };
	}

	if (copilotCliSessionId && isValidCopilotCliSessionId(copilotCliSessionId)) {
		return { uri: uriWithoutChatSession, chatSessionToOpen: { kind: 'copilotCli', sessionId: copilotCliSessionId } };
	}

	return { uri: uriWithoutChatSession, chatSessionToOpen: undefined };
}

export const enum AgentsWindowOpenSource {
	CommandPalette = 'commandPalette',
	KeyboardShortcut = 'keyboardShortcut',
	TitleBar = 'titleBar',
	ChatTitleBar = 'chatTitleBar',
	ChatViewTitle = 'chatViewTitle',
	CurrentChatHandoff = 'currentChatHandoff',
	EmptyWorkspaceCurrentChatHandoff = 'emptyWorkspaceCurrentChatHandoff',
	ParallelWorkEmptyChatHandoff = 'parallelWorkEmptyChatHandoff',
	ContinueInAgentsWindow = 'continueInAgentsWindow',
	ParallelWorkSameWindow = 'parallelWorkSameWindow',
	ParallelWorkAllWindows = 'parallelWorkAllWindows',
	WelcomeTryOut = 'welcomeTryOut',
	CommandLine = 'commandLine',
	Link = 'link',
	AgentsLauncher = 'agentsLauncher',
	Unknown = 'unknown',
}

/** The IPC channel on which the main process asks the Agents window to show the Agents Launcher, with its {@link IAgentsLauncherOptions}. */
export const AGENTS_LAUNCHER_IPC_CHANNEL = 'vscode:showAgentsLauncher';

/** How the Agents Launcher shows, as `workbench.action.agentsLauncher` takes it, such as from the `args` of a keybinding. */
export interface IAgentsLauncherOptions {
	/**
	 * The workspace its composer starts in: `''` for a chat without a workspace, as picking Chat in its workspace picker does.
	 * The workspace it has stays when undefined. Folder paths are not supported yet.
	 */
	readonly workspace?: string;
}

export function isAgentsWindowOpenSource(value: unknown): value is AgentsWindowOpenSource {
	switch (value) {
		case AgentsWindowOpenSource.CommandPalette:
		case AgentsWindowOpenSource.KeyboardShortcut:
		case AgentsWindowOpenSource.TitleBar:
		case AgentsWindowOpenSource.ChatTitleBar:
		case AgentsWindowOpenSource.ChatViewTitle:
		case AgentsWindowOpenSource.CurrentChatHandoff:
		case AgentsWindowOpenSource.EmptyWorkspaceCurrentChatHandoff:
		case AgentsWindowOpenSource.ParallelWorkEmptyChatHandoff:
		case AgentsWindowOpenSource.ContinueInAgentsWindow:
		case AgentsWindowOpenSource.ParallelWorkSameWindow:
		case AgentsWindowOpenSource.ParallelWorkAllWindows:
		case AgentsWindowOpenSource.WelcomeTryOut:
		case AgentsWindowOpenSource.CommandLine:
		case AgentsWindowOpenSource.Link:
		case AgentsWindowOpenSource.AgentsLauncher:
		case AgentsWindowOpenSource.Unknown:
			return true;
		default:
			return false;
	}
}

export type IWindowOpenable = IWorkspaceToOpen | IFolderToOpen | IFileToOpen;

export interface IBaseWindowOpenable {
	label?: string;
}

export interface IWorkspaceToOpen extends IBaseWindowOpenable {
	readonly workspaceUri: URI;
}

export interface IFolderToOpen extends IBaseWindowOpenable {
	readonly folderUri: URI;
}

export interface IFileToOpen extends IBaseWindowOpenable {
	readonly fileUri: URI;
}

export function isWorkspaceToOpen(uriToOpen: IWindowOpenable): uriToOpen is IWorkspaceToOpen {
	return !!(uriToOpen as IWorkspaceToOpen).workspaceUri;
}

export function isFolderToOpen(uriToOpen: IWindowOpenable): uriToOpen is IFolderToOpen {
	return !!(uriToOpen as IFolderToOpen).folderUri;
}

export function isFileToOpen(uriToOpen: IWindowOpenable): uriToOpen is IFileToOpen {
	return !!(uriToOpen as IFileToOpen).fileUri;
}

export const enum MenuSettings {
	MenuStyle = 'window.menuStyle',
	MenuBarVisibility = 'window.menuBarVisibility'
}

export const enum MenuStyleConfiguration {
	CUSTOM = 'custom',
	NATIVE = 'native',
	INHERIT = 'inherit',
}

export function hasNativeContextMenu(configurationService: IConfigurationService, titleBarStyle?: TitlebarStyle): boolean {
	if (isWeb) {
		return false;
	}

	const nativeTitle = hasNativeTitlebar(configurationService, titleBarStyle);
	const windowConfigurations = configurationService.getValue<IWindowSettings | undefined>('window');

	if (windowConfigurations?.menuStyle === MenuStyleConfiguration.NATIVE) {
		// Do not support native menu with custom title bar
		if (!isMacintosh && !nativeTitle) {
			return false;
		}
		return true;
	}

	if (windowConfigurations?.menuStyle === MenuStyleConfiguration.CUSTOM) {
		return false;
	}

	return nativeTitle; // Default to inherit from title bar style
}

export function hasNativeMenu(configurationService: IConfigurationService, titleBarStyle?: TitlebarStyle): boolean {
	if (isWeb) {
		return false;
	}

	if (isMacintosh) {
		return true;
	}

	return hasNativeContextMenu(configurationService, titleBarStyle);
}

export type MenuBarVisibility = 'classic' | 'visible' | 'toggle' | 'hidden' | 'compact';

export function getMenuBarVisibility(configurationService: IConfigurationService): MenuBarVisibility {
	const menuBarVisibility = configurationService.getValue<MenuBarVisibility | 'default'>(MenuSettings.MenuBarVisibility);

	if (menuBarVisibility === 'default' || (menuBarVisibility === 'compact' && hasNativeMenu(configurationService)) || (isMacintosh && isNative)) {
		return 'classic';
	} else {
		return menuBarVisibility;
	}
}

export interface IWindowsConfiguration {
	readonly window: IWindowSettings;
}

export interface IWindowSettings {
	readonly openFilesInNewWindow: 'on' | 'off' | 'default';
	readonly openFoldersInNewWindow: 'on' | 'off' | 'default';
	readonly openWithoutArgumentsInNewWindow: 'on' | 'off';
	readonly restoreWindows: 'preserve' | 'all' | 'folders' | 'one' | 'none';
	readonly restoreFullscreen: boolean;
	readonly zoomLevel: number;
	readonly titleBarStyle: TitlebarStyle;
	readonly controlsStyle: WindowControlsStyle;
	readonly menuStyle: MenuStyleConfiguration;
	readonly autoDetectHighContrast: boolean;
	readonly autoDetectColorScheme: boolean;
	readonly menuBarVisibility: MenuBarVisibility;
	readonly newWindowDimensions: 'default' | 'inherit' | 'offset' | 'maximized' | 'fullscreen';
	readonly nativeTabs: boolean;
	readonly nativeFullScreen: boolean;
	readonly enableMenuBarMnemonics: boolean;
	readonly closeWhenEmpty: boolean;
	readonly clickThroughInactive: boolean;
	readonly newWindowProfile: string;
	readonly density: IDensitySettings;
	readonly border: 'off' | 'default' | 'system' | string /* color in RGB or other formats */;
}

export interface IDensitySettings {
	readonly editorTabHeight: 'default' | 'compact';
	readonly layout: 'default' | 'compact';
}

export const enum TitleBarSetting {
	TITLE_BAR_STYLE = 'window.titleBarStyle',
	CUSTOM_TITLE_BAR_VISIBILITY = 'window.customTitleBarVisibility',
}

export const enum TitlebarStyle {
	NATIVE = 'native',
	CUSTOM = 'custom',
}

export const enum WindowControlsStyle {
	NATIVE = 'native',
	CUSTOM = 'custom',
	HIDDEN = 'hidden'
}

export const enum CustomTitleBarVisibility {
	AUTO = 'auto',
	WINDOWED = 'windowed',
	NEVER = 'never',
}

export function hasCustomTitlebar(configurationService: IConfigurationService, titleBarStyle?: TitlebarStyle): boolean {
	// Returns if it possible to have a custom title bar in the curren session
	// Does not imply that the title bar is visible
	return true;
}

export function hasNativeTitlebar(configurationService: IConfigurationService, titleBarStyle?: TitlebarStyle): boolean {
	if (!titleBarStyle) {
		titleBarStyle = getTitleBarStyle(configurationService);
	}

	return titleBarStyle === TitlebarStyle.NATIVE;
}

export function getTitleBarStyle(configurationService: IConfigurationService): TitlebarStyle {
	if (isWeb) {
		return TitlebarStyle.CUSTOM;
	}

	const configuration = configurationService.getValue<IWindowSettings | undefined>('window');
	if (configuration) {
		const useNativeTabs = isMacintosh && configuration.nativeTabs === true;
		if (useNativeTabs) {
			return TitlebarStyle.NATIVE; // native tabs on macOS do not work with custom title style
		}

		const useSimpleFullScreen = isMacintosh && configuration.nativeFullScreen === false;
		if (useSimpleFullScreen) {
			return TitlebarStyle.NATIVE; // simple fullscreen does not work well with custom title style (https://github.com/microsoft/vscode/issues/63291)
		}

		const style = configuration.titleBarStyle;
		if (style === TitlebarStyle.NATIVE || style === TitlebarStyle.CUSTOM) {
			return style;
		}
	}

	return TitlebarStyle.CUSTOM; // default to custom on all OS
}

export function getWindowControlsStyle(configurationService: IConfigurationService, snapEnvironment?: { isLinuxSnap: boolean; xdgSessionType: string | undefined }): WindowControlsStyle {
	if (isWeb || isMacintosh || getTitleBarStyle(configurationService) === TitlebarStyle.NATIVE) {
		return WindowControlsStyle.NATIVE; // only supported on Windows/Linux desktop with custom titlebar
	}

	const linuxSnap = snapEnvironment?.isLinuxSnap ?? isLinuxSnap;
	const xdgSessionType = snapEnvironment ? snapEnvironment.xdgSessionType : env.XDG_SESSION_TYPE;
	const controlsStyle = configurationService.inspect<WindowControlsStyle>('window.controlsStyle');
	const isControlsStyleExplicitlyConfigured = isConfigured(controlsStyle) || controlsStyle.policyValue !== undefined || controlsStyle.memoryValue !== undefined;
	if (linuxSnap && xdgSessionType === 'wayland' && !isControlsStyleExplicitlyConfigured) {
		return WindowControlsStyle.CUSTOM;
	}

	if (controlsStyle.value === WindowControlsStyle.CUSTOM || controlsStyle.value === WindowControlsStyle.HIDDEN) {
		return controlsStyle.value;
	}

	return WindowControlsStyle.NATIVE; // default to native on all OS
}

export const DEFAULT_CUSTOM_TITLEBAR_HEIGHT = 35; // includes space for command center

/** Centers macOS traffic lights vertically, optionally keeping their horizontal inset independent of height. */
export function getMacOSWindowControlsPosition(height: number, osVersion: string, horizontalInset?: number): IPoint | null {
	const buttonHeight = isTahoeOrNewer(osVersion) ? 14 : 16;
	const offset = Math.floor((height - buttonHeight) / 2);
	return !offset && horizontalInset === undefined ? null : { x: horizontalInset ?? offset + 1, y: offset };
}

export function useWindowControlsOverlay(configurationService: IConfigurationService): boolean {
	if (isWeb) {
		return false; // only supported on desktop instances
	}

	if (hasNativeTitlebar(configurationService)) {
		return false; // only supported when title bar is custom
	}

	if (!isMacintosh) {
		const setting = getWindowControlsStyle(configurationService);
		if (setting === WindowControlsStyle.CUSTOM || setting === WindowControlsStyle.HIDDEN) {
			return false; // explicitly disabled by choice
		}
	}

	return true; // default
}

export function useNativeFullScreen(configurationService: IConfigurationService): boolean {
	const windowConfig = configurationService.getValue<IWindowSettings | undefined>('window');
	if (!windowConfig || typeof windowConfig.nativeFullScreen !== 'boolean') {
		return true; // default
	}

	if (windowConfig.nativeTabs) {
		return true; // https://github.com/electron/electron/issues/16142
	}

	return windowConfig.nativeFullScreen !== false;
}


export interface IPath<T = IEditorOptions> extends IPathData<T> {

	/**
	 * The file path to open within the instance
	 */
	fileUri?: URI;
}

export interface IPathData<T = IEditorOptions> {

	/**
	 * The file path to open within the instance
	 */
	readonly fileUri?: UriComponents;

	/**
	 * Optional editor options to apply in the file
	 */
	readonly options?: T;

	/**
	 * A hint that the file exists. if true, the
	 * file exists, if false it does not. with
	 * `undefined` the state is unknown.
	 */
	readonly exists?: boolean;

	/**
	 * A hint about the file type of this path.
	 * with `undefined` the type is unknown.
	 */
	readonly type?: FileType;

	/**
	 * Specifies if the file should be only be opened
	 * if it exists.
	 */
	readonly openOnlyIfExists?: boolean;
}

export interface IPathsToWaitFor extends IPathsToWaitForData {
	paths: IPath[];
	waitMarkerFileUri: URI;
}

interface IPathsToWaitForData {
	readonly paths: IPathData[];
	readonly waitMarkerFileUri: UriComponents;
}

export interface IOpenFileRequest {
	readonly filesToOpenOrCreate?: IPathData[];
	readonly filesToDiff?: IPathData[];
	readonly filesToMerge?: IPathData[];
}

/**
 * Additional context for the request on native only.
 */
export interface INativeOpenFileRequest extends IOpenFileRequest {
	readonly termProgram?: string;
	readonly filesToWait?: IPathsToWaitForData;
}

export interface INativeRunActionInWindowRequest {
	readonly id: string;
	readonly from: 'menu' | 'touchbar' | 'mouse' | 'systemWideKeybinding';
	readonly args?: unknown[];
}

export interface INativeRunKeybindingInWindowRequest {
	readonly userSettingsLabel: string;
}

export interface IColorScheme {
	readonly dark: boolean;
	readonly highContrast: boolean;
}

export interface IWindowConfiguration {
	remoteAuthority?: string;

	filesToOpenOrCreate?: IPath[];
	filesToDiff?: IPath[];
	filesToMerge?: IPath[];
}

export interface IOSConfiguration {
	readonly release: string;
	readonly hostname: string;
	readonly arch: string;
}

/**
 * The alternate location a single-folder window was at, persisted so that
 * the window can start at it again after a reload or restart.
 */
export interface IWindowFolderLocation {

	/** The resource of the alternate location. */
	readonly uri: string;

	/** The label of the alternate location. */
	readonly label: string;

	/** The identifier of the provider that resolved the alternate location. */
	readonly providerId: string;
}

export interface INativeWindowConfiguration extends IWindowConfiguration, NativeParsedArgs, ISandboxConfiguration {
	mainPid: number;
	handle?: VSBuffer;

	machineId: string;
	sqmId: string;
	devDeviceId: string;
	isPortable: boolean;

	execPath: string;
	backupPath?: string;

	profiles: {
		home: UriComponents;
		all: readonly UriDto<IUserDataProfile>[];
		profile: UriDto<IUserDataProfile>;
	};

	homeDir: string;
	tmpDir: string;
	userDataDir: string;

	partsSplash?: IPartsSplash;

	workspace?: IWorkspaceIdentifier | ISingleFolderWorkspaceIdentifier;

	/** Set when the single-folder `workspace` (its primary location) is at an alternate location. */
	folderLocation?: IWindowFolderLocation;

	/** Set when the window was meant to start at an alternate location that no longer exists. */
	folderLocationMissing?: { readonly label: string };

	isInitialStartup?: boolean;
	logLevel: LogLevel;
	loggers: UriDto<ILoggerResource>[];

	fullscreen?: boolean;
	maximized?: boolean;
	accessibilitySupport?: boolean;
	colorScheme: IColorScheme;
	autoDetectHighContrast?: boolean;
	autoDetectColorScheme?: boolean;
	isCustomZoomLevel?: boolean;

	perfMarks: PerformanceMark[];

	filesToWait?: IPathsToWaitFor;

	os: IOSConfiguration;
	policiesData?: IStringDictionary<{ definition: PolicyDefinition; value: PolicyValue }>;

	isSessionsWindow?: boolean;

	/**
	 * Whether the window is in Agents mode. Main remembers it per window
	 * across reloads and restarts.
	 */
	agentsMode?: boolean;

	/**
	 * The folder whose sessions an empty window that was opened in Agents mode
	 * starts on.
	 */
	agentsModeScope?: UriComponents;

	/**
	 * The session, or the chat of it, that an empty window that was opened in
	 * Agents mode starts on. Set for the first open only: a window restored
	 * after a restart has none.
	 */
	agentsModeSession?: { session: UriComponents; chat?: UriComponents };
}

/**
 * According to Electron docs: `scale := 1.2 ^ level`.
 * https://github.com/electron/electron/blob/master/docs/api/web-contents.md#contentssetzoomlevellevel
 */
export function zoomLevelToZoomFactor(zoomLevel = 0): number {
	return 1.2 ** zoomLevel;
}

export const DEFAULT_EMPTY_WINDOW_SIZE = { width: 1200, height: 800 } as const;
export const DEFAULT_WORKSPACE_WINDOW_SIZE = { width: 1440, height: 900 } as const;
export const DEFAULT_AUX_WINDOW_SIZE = { width: 1024, height: 768 } as const;
