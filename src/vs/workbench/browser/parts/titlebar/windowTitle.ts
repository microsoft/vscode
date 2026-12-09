/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { dirname, basename } from '../../../../base/common/resources.js';
import { ITitleProperties, ITitleVariable } from './titlebarPart.js';
import { IConfigurationService, IConfigurationChangeEvent, isConfigured } from '../../../../platform/configuration/common/configuration.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { EditorResourceAccessor, Verbosity, SideBySideEditor } from '../../../common/editor.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { IWorkspaceContextService, WorkbenchState, IWorkspaceFolder, isEmptyWorkspaceIdentifier, isWorkspaceIdentifier } from '../../../../platform/workspace/common/workspace.js';
import { isWindows, isWeb, isMacintosh, isNative } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { trim } from '../../../../base/common/strings.js';
import { template } from '../../../../base/common/labels.js';
import { ILabelService, Verbosity as LabelVerbosity } from '../../../../platform/label/common/label.js';
import { Emitter } from '../../../../base/common/event.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { Schemas } from '../../../../base/common/network.js';
import { getVirtualWorkspaceLocation } from '../../../../platform/workspace/common/virtualWorkspace.js';
import { IUserDataProfileService } from '../../../services/userDataProfile/common/userDataProfile.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { ICodeEditor, isCodeEditor, isDiffEditor } from '../../../../editor/browser/editorBrowser.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { getWindowById } from '../../../../base/browser/dom.js';
import { CodeWindow } from '../../../../base/browser/window.js';
import { IDecorationsService } from '../../../services/decorations/common/decorations.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IWorkspaceFolderLocationService } from '../../../../platform/workspace/common/folderLocations.js';
import { IAgentsModeService } from '../../../services/agentsMode/common/agentsMode.js';
import { getFocusedSessionChatSource, IFocusedSessionHostService } from '../../../services/sessions/browser/sessionHost.js';
import { ISessionWorkspaceTitle } from '../../../services/sessions/browser/sessionWorkspaceTitle.js';
import { getSessionWorkspaceDisplayInfo } from '../../../services/sessions/common/sessionWorkspaceDisplay.js';
import { autorun, derived, IObservable, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { getAgentsWorkspaceLabel, IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../services/sessions/common/sessionWorkspaces.js';
import { getSessionWorkspaceCssColor, getSessionWorkspaceIcon } from '../../../services/sessions/common/sessionWorkspaceAppearance.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { COMMAND_CENTER_ACTIVEBACKGROUND, COMMAND_CENTER_BACKGROUND, TITLE_BAR_ACTIVE_BACKGROUND, TITLE_BAR_INACTIVE_BACKGROUND } from '../../../common/theme.js';

const enum WindowSettingNames {
	titleSeparator = 'window.titleSeparator',
	title = 'window.title',
}

export const defaultWindowTitle = (() => {
	if (isMacintosh && isNative) {
		return '${activeEditorShort}${separator}${rootName}${separator}${folderLocation}${separator}${profileName}'; // macOS has native dirty indicator
	}

	const base = '${dirty}${activeEditorShort}${separator}${rootName}${separator}${folderLocation}${separator}${profileName}${separator}${appName}';
	if (isWeb) {
		return base + '${separator}${remoteName}'; // Web: always show remote name
	}

	return base;
})();
export const defaultWindowTitleSeparator = isMacintosh ? ' \u2014 ' : ' - ';

/**
 * The backgrounds that the command center paints at rest and on hover, over the active and the inactive title bar.
 * A workspace icon whose custom color is not readable on them gets no color of its own, so it keeps the command
 * center's foreground.
 */
const COMMAND_CENTER_SURFACES = [
	[COMMAND_CENTER_BACKGROUND, TITLE_BAR_ACTIVE_BACKGROUND],
	[COMMAND_CENTER_BACKGROUND, TITLE_BAR_INACTIVE_BACKGROUND],
	[COMMAND_CENTER_ACTIVEBACKGROUND, TITLE_BAR_ACTIVE_BACKGROUND],
	[COMMAND_CENTER_ACTIVEBACKGROUND, TITLE_BAR_INACTIVE_BACKGROUND],
];

export class WindowTitle extends Disposable {

	private static readonly NLS_USER_IS_ADMIN = isWindows ? localize('userIsAdmin', "[Administrator]") : localize('userIsSudo', "[Superuser]");
	private static readonly NLS_EXTENSION_HOST = localize('devExtensionWindowTitlePrefix', "[Extension Development Host]");
	private static readonly TITLE_DIRTY = '\u25cf ';

	private readonly properties: ITitleProperties = { isPure: true, isAdmin: false, prefix: undefined };
	private readonly variables = new Map<string /* context key */, string /* name */>();

	private readonly activeEditorListeners = this._register(new DisposableStore());
	private readonly titleUpdater = this._register(new RunOnceScheduler(() => this.doUpdateTitle(), 0));

	private readonly onDidChangeEmitter = this._register(new Emitter<void>());
	readonly onDidChange = this.onDidChangeEmitter.event;

	get value() { return this.title ?? ''; }
	get workspaceName() { return this.labelService.getWorkspaceLabel(this.contextService.getWorkspace()); }

	/** The label of the alternate folder location, or an empty string while the folder is at its primary location. */
	get folderLocation(): string {
		const folder = this.contextService.getWorkspace().folders[0];
		return (folder && this.labelService.getFolderLocationLabel(folder.uri)) ?? '';
	}

	/** The alternate folder location the folder is at, or `undefined` while it is at its primary location. */
	get folderLocationInfo() {
		const folder = this.contextService.getWorkspace().folders[0];
		return folder ? this.folderLocationService.getLocation(folder) : undefined;
	}

	/** The workspace presentation in Agents mode: the window's own workspace, or an empty window's focused session. */
	get sessionWorkspaceTitle(): ISessionWorkspaceTitle | undefined {
		return this._sessionWorkspaceTitle.get();
	}

	private readonly _sessionWorkspaceTitle: IObservable<ISessionWorkspaceTitle | undefined>;
	private readonly _agentsWindowName: IObservable<string | undefined>;
	get fileName() {
		const activeEditor = this.editorService.activeEditor;
		if (!activeEditor) {
			return undefined;
		}
		const fileName = activeEditor.getTitle(Verbosity.SHORT);
		const dirty = activeEditor?.isDirty() && !activeEditor.isSaving() ? WindowTitle.TITLE_DIRTY : '';
		return `${dirty}${fileName}`;
	}

	/**
	 * The label of the command center. While the folder is at an alternate location it is always the
	 * folder name, independent of the window title format and `showFileName`. With `fileNameAsFallback` the
	 * file name is only used when there is no workspace name.
	 */
	getCommandCenterLabel(options: { showFileName: boolean; fileNameAsFallback?: boolean }): string {
		const { prefix, suffix } = this.getTitleDecorations();
		let label = this.workspaceName;
		if (!this.folderLocationInfo) {
			if (this.isCustomTitleFormat()) {
				label = this.getWindowTitle();
			} else if (options.showFileName && (!options.fileNameAsFallback || !label) && this.fileName !== undefined) {
				label = this.fileName;
			}
		}
		if (!label) {
			label = localize('commandCenterLabel.search', "Search");
		}
		if (prefix) {
			label = localize('commandCenterLabel.prefix', "{0} {1}", prefix, label);
		}
		if (suffix) {
			label = localize('commandCenterLabel.suffix', "{0} {1}", label, suffix);
		}

		return label.replaceAll(/\r\n|\r|\n/g, '\u23CE');
	}

	private title: string | undefined;
	private commandCenterKey = '';

	private titleIncludesFocusedView: boolean = false;
	private titleIncludesEditorState: boolean = false;

	private readonly windowId: number;

	constructor(
		targetWindow: CodeWindow,
		@IConfigurationService protected readonly configurationService: IConfigurationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IEditorService private readonly editorService: IEditorService,
		@IBrowserWorkbenchEnvironmentService protected readonly environmentService: IBrowserWorkbenchEnvironmentService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@ILabelService private readonly labelService: ILabelService,
		@IUserDataProfileService private readonly userDataProfileService: IUserDataProfileService,
		@IProductService private readonly productService: IProductService,
		@IViewsService private readonly viewsService: IViewsService,
		@IDecorationsService private readonly decorationsService: IDecorationsService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IWorkspaceFolderLocationService private readonly folderLocationService: IWorkspaceFolderLocationService,
		@IAgentsModeService agentsModeService: IAgentsModeService,
		@IFocusedSessionHostService focusedSessionHostService: IFocusedSessionHostService,
		@ISessionWorkspacesService sessionWorkspacesService: ISessionWorkspacesService,
		@IThemeService themeService: IThemeService,
	) {
		super();

		// The session whose folders the window shows (see WorkspaceFolderManagementContribution)
		const agentsModeChanged = observableSignalFromEvent(this, agentsModeService.onDidChange);
		const themeChanged = observableSignalFromEvent(this, themeService.onDidColorThemeChange);
		// The window's own workspace file when the session workspaces don't list it, such as an untitled one: read once, so
		// that the title shows the name, icon and color the file gives it
		const resolvedWindowWorkspace = observableValue<{ readonly uri: URI; readonly workspace: IRecentSessionWorkspace } | undefined>(this, undefined);
		this._register(autorun(reader => {
			agentsModeChanged.read(reader);
			const windowWorkspace = agentsModeService.isActive ? agentsModeService.getWindowWorkspace() : undefined;
			if (!isWorkspaceIdentifier(windowWorkspace)) {
				return;
			}
			sessionWorkspacesService.workspaces.read(reader);
			if (sessionWorkspacesService.getWorkspace(windowWorkspace.configPath)) {
				return;
			}
			const uri = windowWorkspace.configPath;
			if (resolvedWindowWorkspace.read(undefined)?.uri.toString() === uri.toString()) {
				return;
			}
			let disposed = false;
			reader.store.add({ dispose: () => disposed = true });
			sessionWorkspacesService.resolveWorkspaceFile(uri).then(workspace => {
				if (!disposed) {
					resolvedWindowWorkspace.set({ uri, workspace }, undefined);
				}
			}, () => { /* the title then shows the workspace as the label service names it */ });
		}));
		// The name of a window whose workspace file the session workspaces don't list, such as one that shows a label or group of
		// the Sessions list: it names the window, not the folders of the session it shows
		this._agentsWindowName = derived(this, reader => {
			agentsModeChanged.read(reader);
			const windowWorkspace = agentsModeService.isActive ? agentsModeService.getWindowWorkspace() : undefined;
			if (!isWorkspaceIdentifier(windowWorkspace)) {
				return undefined;
			}
			sessionWorkspacesService.workspaces.read(reader);
			const resolved = resolvedWindowWorkspace.read(reader);
			return !sessionWorkspacesService.getWorkspace(windowWorkspace.configPath) && resolved && resolved.uri.toString() === windowWorkspace.configPath.toString()
				? resolved.workspace.name
				: undefined;
		});
		this._sessionWorkspaceTitle = derived(this, reader => {
			agentsModeChanged.read(reader);
			if (!agentsModeService.isActive) {
				return undefined;
			}
			const windowWorkspace = agentsModeService.getWindowWorkspace();
			if (isWorkspaceIdentifier(windowWorkspace)) {
				sessionWorkspacesService.workspaces.read(reader);
				const listed = sessionWorkspacesService.getWorkspace(windowWorkspace.configPath);
				// A workspace file the session workspaces don't list has no folders of its own, such as the one of a window that
				// shows a label or group of the Sessions list: it is named as its file names it, for the Agents and not as a workspace
				const agentsWindowName = this._agentsWindowName.read(reader);
				const workspace = listed ?? (agentsWindowName !== undefined ? resolvedWindowWorkspace.read(reader)?.workspace : undefined);
				themeChanged.read(reader);
				return {
					label: agentsWindowName !== undefined ? getAgentsWorkspaceLabel(agentsWindowName) : workspace ? localize('commandCenterWorkspace', "{0} (Workspace)", workspace.name) : this.labelService.getWorkspaceLabel(windowWorkspace),
					icon: getSessionWorkspaceIcon(workspace?.icon),
					color: getSessionWorkspaceCssColor(workspace?.color, themeService.getColorTheme(), COMMAND_CENTER_SURFACES, 'none'),
					branch: undefined,
				};
			}
			if (!isEmptyWorkspaceIdentifier(windowWorkspace)) {
				return undefined;
			}
			const source = getFocusedSessionChatSource(focusedSessionHostService);
			const info = getSessionWorkspaceDisplayInfo(source.session.read(reader), source.chat.read(reader), reader, sessionWorkspacesService);
			return info && { label: info.label, icon: info.icon, branch: info.branch };
		});
		this._register(autorun(reader => {
			this._sessionWorkspaceTitle.read(reader);
			this.titleUpdater.schedule();
		}));

		this.windowId = targetWindow.vscodeWindowId;

		this.checkTitleVariables();

		this.registerListeners();
	}

	private registerListeners(): void {
		this._register(this.configurationService.onDidChangeConfiguration(e => this.onConfigurationChanged(e)));
		this._register(this.editorService.onDidActiveEditorChange(() => this.onActiveEditorChange()));
		this._register(this.contextService.onDidChangeWorkspaceFolders(() => this.titleUpdater.schedule()));
		this._register(this.contextService.onDidChangeWorkbenchState(() => this.titleUpdater.schedule()));
		this._register(this.folderLocationService.onDidChangeLocation(() => this.titleUpdater.schedule()));
		this._register(this.contextService.onDidChangeWorkspaceName(() => this.titleUpdater.schedule()));
		this._register(this.labelService.onDidChangeFormatters(() => this.titleUpdater.schedule()));
		this._register(this.userDataProfileService.onDidChangeCurrentProfile(() => this.titleUpdater.schedule()));
		this._register(this.viewsService.onDidChangeFocusedView(() => {
			if (this.titleIncludesFocusedView) {
				this.titleUpdater.schedule();
			}
		}));
		this._register(this.contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(this.variables)) {
				this.titleUpdater.schedule();
			}
		}));
		this._register(this.accessibilityService.onDidChangeScreenReaderOptimized(() => this.titleUpdater.schedule()));
	}

	private onConfigurationChanged(event: IConfigurationChangeEvent): void {
		const affectsTitleConfiguration = event.affectsConfiguration(WindowSettingNames.title);
		if (affectsTitleConfiguration) {
			this.checkTitleVariables();
		}

		if (affectsTitleConfiguration || event.affectsConfiguration(WindowSettingNames.titleSeparator)) {
			this.titleUpdater.schedule();
		}
	}

	private checkTitleVariables(): void {
		const titleTemplate = this.configurationService.getValue<unknown>(WindowSettingNames.title);
		if (typeof titleTemplate === 'string') {
			this.titleIncludesFocusedView = titleTemplate.includes('${focusedView}');
			this.titleIncludesEditorState = titleTemplate.includes('${activeEditorState}');
		}
	}

	private onActiveEditorChange(): void {

		// Dispose old listeners
		this.activeEditorListeners.clear();

		// Calculate New Window Title
		this.titleUpdater.schedule();

		// Apply listener for dirty and label changes
		const activeEditor = this.editorService.activeEditor;
		if (activeEditor) {
			this.activeEditorListeners.add(activeEditor.onDidChangeDirty(() => this.titleUpdater.schedule()));
			this.activeEditorListeners.add(activeEditor.onDidChangeLabel(() => this.titleUpdater.schedule()));
		}

		// Apply listeners for tracking focused code editor
		if (this.titleIncludesFocusedView) {
			const activeTextEditorControl = this.editorService.activeTextEditorControl;
			const textEditorControls: ICodeEditor[] = [];
			if (isCodeEditor(activeTextEditorControl)) {
				textEditorControls.push(activeTextEditorControl);
			} else if (isDiffEditor(activeTextEditorControl)) {
				textEditorControls.push(activeTextEditorControl.getOriginalEditor(), activeTextEditorControl.getModifiedEditor());
			}

			for (const textEditorControl of textEditorControls) {
				this.activeEditorListeners.add(textEditorControl.onDidBlurEditorText(() => this.titleUpdater.schedule()));
				this.activeEditorListeners.add(textEditorControl.onDidFocusEditorText(() => this.titleUpdater.schedule()));
			}
		}

		// Apply listener for decorations to track editor state
		if (this.titleIncludesEditorState) {
			this.activeEditorListeners.add(this.decorationsService.onDidChangeDecorations(() => this.titleUpdater.schedule()));
		}
	}

	private doUpdateTitle(): void {
		const title = this.getFullWindowTitle();

		// The command center renders the folder location and the session of an empty window in Agents mode itself, so it
		// needs to refresh even if the title text is unchanged
		const folderLocation = this.folderLocationInfo;
		const folderLocationKey = folderLocation ? `${folderLocation.uri.toString()}|${folderLocation.label}|${folderLocation.description ?? ''}|${folderLocation.icon?.id ?? ''}` : '';
		const sessionWorkspaceTitle = this.sessionWorkspaceTitle;
		const commandCenterKey = `${folderLocationKey}|${sessionWorkspaceTitle ? `${sessionWorkspaceTitle.label}|${sessionWorkspaceTitle.icon?.id ?? ''}|${sessionWorkspaceTitle.color ?? ''}|${sessionWorkspaceTitle.branch ?? ''}` : ''}`;
		const commandCenterChanged = commandCenterKey !== this.commandCenterKey;
		this.commandCenterKey = commandCenterKey;

		if (title === this.title) {
			if (commandCenterChanged) {
				this.onDidChangeEmitter.fire();
			}
		} else {

			// Always set the native window title to identify us properly to the OS
			let nativeTitle = title;
			if (!trim(nativeTitle)) {
				nativeTitle = this.productService.nameLong;
			}

			const window = getWindowById(this.windowId, true).window;
			if (!window.document.title && isMacintosh && nativeTitle === this.productService.nameLong) {
				// TODO@electron macOS: if we set a window title for
				// the first time and it matches the one we set in
				// `windowImpl.ts` somehow the window does not appear
				// in the "Windows" menu. As such, we set the title
				// briefly to something different to ensure macOS
				// recognizes we have a window.
				// See: https://github.com/microsoft/vscode/issues/191288
				window.document.title = `${this.productService.nameLong} ${WindowTitle.TITLE_DIRTY}`;
			}

			window.document.title = nativeTitle;
			this.title = title;

			this.onDidChangeEmitter.fire();
		}
	}

	private getFullWindowTitle(): string {
		const { prefix, suffix } = this.getTitleDecorations();

		let title = this.getWindowTitle() || this.productService.nameLong;
		if (prefix) {
			title = `${prefix} ${title}`;
		}

		if (suffix) {
			title = `${title} ${suffix}`;
		}

		// Replace non-space whitespace
		return title.replace(/[^\S ]/g, ' ');
	}

	getTitleDecorations() {
		let prefix: string | undefined;
		let suffix: string | undefined;

		if (this.properties.prefix) {
			prefix = this.properties.prefix;
		}

		if (this.environmentService.isExtensionDevelopment) {
			prefix = !prefix
				? WindowTitle.NLS_EXTENSION_HOST
				: `${WindowTitle.NLS_EXTENSION_HOST} - ${prefix}`;
		}

		if (this.properties.isAdmin) {
			suffix = WindowTitle.NLS_USER_IS_ADMIN;
		}

		return { prefix, suffix };
	}

	updateProperties(properties: ITitleProperties): void {
		const isAdmin = typeof properties.isAdmin === 'boolean' ? properties.isAdmin : this.properties.isAdmin;
		const isPure = typeof properties.isPure === 'boolean' ? properties.isPure : this.properties.isPure;
		const prefix = typeof properties.prefix === 'string' ? properties.prefix : this.properties.prefix;

		if (isAdmin !== this.properties.isAdmin || isPure !== this.properties.isPure || prefix !== this.properties.prefix) {
			this.properties.isAdmin = isAdmin;
			this.properties.isPure = isPure;
			this.properties.prefix = prefix;

			this.titleUpdater.schedule();
		}
	}

	registerVariables(variables: ITitleVariable[]): void {
		let changed = false;

		for (const { name, contextKey } of variables) {
			if (!this.variables.has(contextKey)) {
				this.variables.set(contextKey, name);

				changed = true;
			}
		}

		if (changed) {
			this.titleUpdater.schedule();
		}
	}

	/**
	 * Possible template values:
	 *
	 * {activeEditorLong}: e.g. /Users/Development/myFolder/myFileFolder/myFile.txt
	 * {activeEditorMedium}: e.g. myFolder/myFileFolder/myFile.txt
	 * {activeEditorShort}: e.g. myFile.txt
	 * {activeEditorLanguageId}: e.g. typescript
	 * {activeFolderLong}: e.g. /Users/Development/myFolder/myFileFolder
	 * {activeFolderMedium}: e.g. myFolder/myFileFolder
	 * {activeFolderShort}: e.g. myFileFolder
	 * {rootName}: e.g. myFolder1, myFolder2, myFolder3
	 * {rootPath}: e.g. /Users/Development
	 * {folderName}: e.g. myFolder
	 * {folderPath}: e.g. /Users/Development/myFolder
	 * {folderLocation}: e.g. my-location, only while the folder is at an alternate location
	 * {appName}: e.g. VS Code
	 * {remoteName}: e.g. SSH
	 * {dirty}: indicator
	 * {focusedView}: e.g. Terminal
	 * {separator}: conditional separator
	 * {activeEditorState}: e.g. Modified
	 */
	getWindowTitle(): string {
		const editor = this.editorService.activeEditor;
		const workspace = this.contextService.getWorkspace();

		// Compute root
		let root: URI | undefined;
		if (workspace.configuration) {
			root = workspace.configuration;
		} else if (workspace.folders.length) {
			root = workspace.uri ?? workspace.folders[0].uri;
		}

		// Compute active editor folder
		const editorResource = EditorResourceAccessor.getOriginalUri(editor, { supportSideBySide: SideBySideEditor.PRIMARY });
		let editorFolderResource = editorResource ? dirname(editorResource) : undefined;
		if (editorFolderResource?.path === '.') {
			editorFolderResource = undefined;
		}

		// Compute folder resource
		// Single Root Workspace: always the root single workspace in this case
		// Otherwise: root folder of the currently active file if any
		let folder: IWorkspaceFolder | undefined = undefined;
		if (this.contextService.getWorkbenchState() === WorkbenchState.FOLDER) {
			folder = workspace.folders[0];
		} else if (editorResource) {
			folder = this.contextService.getWorkspaceFolder(editorResource) ?? undefined;
		}

		// Compute remote
		// vscode-remtoe: use as is
		// otherwise figure out if we have a virtual folder opened
		let remoteName: string | undefined = undefined;
		if (this.environmentService.remoteAuthority && !isWeb) {
			remoteName = this.labelService.getHostLabel(Schemas.vscodeRemote, this.environmentService.remoteAuthority);
		} else {
			const virtualWorkspaceLocation = getVirtualWorkspaceLocation(workspace);
			if (virtualWorkspaceLocation) {
				remoteName = this.labelService.getHostLabel(virtualWorkspaceLocation.scheme, virtualWorkspaceLocation.authority);
			}
		}

		// Variables
		const activeEditorShort = editor ? editor.getTitle(Verbosity.SHORT) : '';
		const activeEditorMedium = editor ? editor.getTitle(Verbosity.MEDIUM) : activeEditorShort;
		const activeEditorLong = editor ? editor.getTitle(Verbosity.LONG) : activeEditorMedium;
		const activeFolderShort = editorFolderResource ? basename(editorFolderResource) : '';
		const activeFolderMedium = editorFolderResource ? this.labelService.getUriLabel(editorFolderResource, { relative: true }) : '';
		const activeFolderLong = editorFolderResource ? this.labelService.getUriLabel(editorFolderResource) : '';
		const agentsWindowName = this._agentsWindowName.get();
		const rootName = agentsWindowName !== undefined ? getAgentsWorkspaceLabel(agentsWindowName) : this.labelService.getWorkspaceLabel(workspace);
		const rootNameShort = agentsWindowName ?? this.labelService.getWorkspaceLabel(workspace, { verbose: LabelVerbosity.SHORT });
		const rootPath = root ? this.labelService.getUriLabel(root) : '';
		const folderName = folder ? folder.name : '';
		const folderPath = folder ? this.labelService.getUriLabel(folder.uri) : '';
		const folderLocation = this.folderLocation;
		const dirty = editor?.isDirty() && !editor.isSaving() ? WindowTitle.TITLE_DIRTY : '';
		const appName = this.productService.nameLong;
		const profileName = this.userDataProfileService.currentProfile.isDefault ? '' : this.userDataProfileService.currentProfile.name;
		const focusedView: string = this.viewsService.getFocusedViewName();
		const activeEditorState = editorResource ? this.decorationsService.getDecoration(editorResource, false)?.tooltip : undefined;
		const activeEditorLanguageId = this.editorService.activeTextEditorLanguageId;

		const variables: Record<string, string> = {};
		for (const [contextKey, name] of this.variables) {
			variables[name] = this.contextKeyService.getContextKeyValue(contextKey) ?? '';
		}

		let titleTemplate = this.configurationService.getValue<string>(WindowSettingNames.title);
		if (typeof titleTemplate !== 'string') {
			titleTemplate = defaultWindowTitle;
		}

		if (!this.titleIncludesEditorState && this.accessibilityService.isScreenReaderOptimized() && this.configurationService.getValue('accessibility.windowTitleOptimized')) {
			titleTemplate += '${separator}${activeEditorState}';
		}

		let separator = this.configurationService.getValue<string>(WindowSettingNames.titleSeparator);
		if (typeof separator !== 'string') {
			separator = defaultWindowTitleSeparator;
		}

		return template(titleTemplate, {
			...variables,
			activeEditorShort,
			activeEditorLong,
			activeEditorMedium,
			activeEditorLanguageId,
			activeFolderShort,
			activeFolderMedium,
			activeFolderLong,
			rootName,
			rootPath,
			rootNameShort,
			folderName,
			folderPath,
			folderLocation,
			dirty,
			appName,
			remoteName,
			profileName,
			focusedView,
			activeEditorState,
			separator: { label: separator }
		});
	}

	isCustomTitleFormat(): boolean {
		if (this.accessibilityService.isScreenReaderOptimized() || this.titleIncludesEditorState) {
			return true;
		}
		const title = this.configurationService.inspect<string>(WindowSettingNames.title);
		const titleSeparator = this.configurationService.inspect<string>(WindowSettingNames.titleSeparator);

		if (isConfigured(title) || isConfigured(titleSeparator)) {
			return true;
		}

		// Check if the default value is overridden from the configuration registry
		const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
		const configurationProperties = configurationRegistry.getConfigurationProperties();
		return title.defaultValue !== configurationProperties[WindowSettingNames.title]?.defaultDefaultValue;
	}
}
