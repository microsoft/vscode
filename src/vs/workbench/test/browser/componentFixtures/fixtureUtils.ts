/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// This should be the only place that is allowed to import from @vscode/component-explorer
// eslint-disable-next-line local/code-import-patterns
import { defineFixture, defineFixtureGroup, defineFixtureVariants, defineFlow, FixtureInputControlOptions, FlowExport } from '@vscode/component-explorer';

export { defineFlow };
// eslint-disable-next-line local/code-import-patterns
export type { DefineFlowOptions, FlowEdge, FlowExport, FlowNode, FlowNodeInfo, FlowNodeRender } from '@vscode/component-explorer';
// eslint-disable-next-line local/code-import-patterns, local/code-amd-node-module
import { z } from 'zod';
import { DisposableStore, DisposableTracker, IDisposable, IReference, MutableDisposable, setDisposableTracker, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { $, ModifierKeyEmitter } from '../../../../base/browser/dom.js';
import { getBaseLayerHoverDelegate, setBaseLayerHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate2.js';
import { disableScrollbarRevealOnScroll } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
// eslint-disable-next-line local/code-import-patterns
import '../../../../../../build/vite/style.css';
import '../../../browser/media/style.css';
// Import auxiliaryBarPart.css here (before any contrib/chat CSS) so the cascade
// matches the product: chat.css loads later and overrides the auxiliarybar
// rules where applicable. Fixtures that wrap content in `.part.auxiliarybar`
// rely on these rules to recolor inline editors with `--vscode-sideBar-background`.
import '../../../browser/parts/auxiliarybar/media/auxiliaryBarPart.css';

// Theme
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IExtensionResourceLoaderService } from '../../../../platform/extensionResourceLoader/common/extensionResourceLoader.js';
import { ThemeTypeSelector } from '../../../../platform/theme/common/theme.js';
import { IColorTheme, IFileIconTheme, IThemeService } from '../../../../platform/theme/common/themeService.js';
import { FileIconThemeData, FileIconThemeLoader } from '../../../services/themes/browser/fileIconThemeData.js';
import { ColorThemeData } from '../../../services/themes/common/colorThemeData.js';
import { ExtensionData } from '../../../services/themes/common/workbenchThemeService.js';
import { ensureGlobalStylesInstalled, getStylesheetDocumentFiles, overrideStylesheetOrder, ReverseStylesheetsOption } from './fixtureUtilsCss.js';

// Instantiation
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { TestInstantiationService } from '../../../../platform/instantiation/test/common/instantiationServiceMock.js';

// Test service implementations
import { Emitter, Event } from '../../../../base/common/event.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { IInlineCompletionsService, InlineCompletionsService } from '../../../../editor/browser/services/inlineCompletionsService.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { ILanguageConfigurationService } from '../../../../editor/common/languages/languageConfigurationRegistry.js';
import { IEditorWorkerService } from '../../../../editor/common/services/editorWorker.js';
import { ILanguageFeatureDebounceService, LanguageFeatureDebounceService } from '../../../../editor/common/services/languageFeatureDebounce.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { LanguageFeaturesService } from '../../../../editor/common/services/languageFeaturesService.js';
import { LanguageService } from '../../../../editor/common/services/languageService.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { ModelService } from '../../../../editor/common/services/modelService.js';
import { ITextResourcePropertiesService } from '../../../../editor/common/services/textResourceConfiguration.js';
import { ITreeSitterLibraryService } from '../../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import { ICodeLensCache } from '../../../../editor/contrib/codelens/browser/codeLensCache.js';
import { IOutlineModelService, OutlineModelService } from '../../../../editor/contrib/documentSymbols/browser/outlineModel.js';
import { TestCodeEditorService, TestCommandService } from '../../../../editor/test/browser/editorTestServices.js';
import { TestLanguageConfigurationService } from '../../../../editor/test/common/modes/testLanguageConfigurationService.js';
import { TestEditorWorkerService } from '../../../../editor/test/common/services/testEditorWorkerService.js';
import { TestTextResourcePropertiesService } from '../../../../editor/test/common/services/testTextResourcePropertiesService.js';
import { TestTreeSitterLibraryService } from '../../../../editor/test/common/services/testTreeSitterLibraryService.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { IActionViewItemService, NullActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { IChatPhoneInputPresenter } from '../../../contrib/chat/browser/widget/input/chatPhoneInputPresenter.js';
import { AgentHostModelRouterStatusService, IAgentHostModelRouterStatusService } from '../../../contrib/chat/browser/agentSessions/agentHost/agentHostModelRouterStatusService.js';
import { AgentHostModelSourceStatusService, IAgentHostModelSourceStatusService } from '../../../contrib/chat/browser/agentSessions/agentHost/agentHostModelSourceStatusService.js';
import { IChatPasteTargetService } from '../../../contrib/chat/browser/chat.js';
import { IChatWindowService } from '../../../contrib/chatWindow/browser/chatWindow.js';
import { ChatPasteTargetService } from '../../../contrib/chat/browser/attachments/chatPasteTargetService.js';
import { IMenuService } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { TestClipboardService } from '../../../../platform/clipboard/test/common/testClipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IDataChannelService, NullDataChannelService } from '../../../../platform/dataChannel/common/dataChannel.js';
import { IDefaultAccountService, MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED } from '../../../../platform/defaultAccount/common/defaultAccount.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { TestDialogService } from '../../../../platform/dialogs/test/common/testDialogService.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { MockContextKeyService, MockKeybindingService } from '../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { ILoggerService, ILogService, NullLoggerService, NullLogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../platform/notification/test/common/testNotificationService.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { NullOpenerService } from '../../../../platform/opener/test/common/nullOpenerService.js';
import { IManagedSettingsService, NullManagedSettingsService } from '../../../../platform/policy/common/copilotManagedSettings.js';
import { AccountPolicyGateState, IAccountPolicyGateService } from '../../../services/policies/common/accountPolicyService.js';
import { StorageValue } from '../../../../base/parts/storage/common/storage.js';
import { IApplicationSharedStorageValueChangeEvent, IApplicationStorageValueChangeEvent, IProfileStorageValueChangeEvent, IStorageEntry, IStorageService, IStorageTargetChangeEvent, IStorageValueChangeEvent, IWillSaveStateEvent, IWorkspaceStorageValueChangeEvent, StorageScope, StorageTarget, WillSaveStateReason } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryServiceShape } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { TestThemeService } from '../../../../platform/theme/test/common/testThemeService.js';
import { IUndoRedoService } from '../../../../platform/undoRedo/common/undoRedo.js';
import { UndoRedoService } from '../../../../platform/undoRedo/common/undoRedoService.js';
import { IUserDataProfile, toUserDataProfile } from '../../../../platform/userDataProfile/common/userDataProfile.js';
import { IUserDataProfileService } from '../../../services/userDataProfile/common/userDataProfile.js';
import { IUserInteractionService } from '../../../../platform/userInteraction/browser/userInteractionService.js';
import { IActionWidgetService } from '../../../../platform/actionWidget/browser/actionWidget.js';
import { IAnyWorkspaceIdentifier, IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IActivityService } from '../../../services/activity/common/activity.js';
import { TestActivityService, TestContextService } from '../../common/workbenchTestServices.js';
import { TestMenuService } from '../workbenchTestServices.js';
import { IAccessibilitySignalService } from '../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { InMemoryTextModelService } from '../../../../editor/common/services/inMemoryTextModelService.js';
import { AGENT_FEEDBACK_NEW_SESSION_RESOURCE, IAgentFeedbackService } from '../../../contrib/sessions/browser/agentFeedback.js';
import { IChatEditingService } from '../../../contrib/chat/common/editing/chatEditingService.js';
import { ISessionsManagementService } from '../../../contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../contrib/sessions/browser/sessionsService.js';
import { ISessionsHostLayoutService } from '../../../services/sessions/browser/sessionsHostLayoutService.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { SessionHost, SessionHostKind } from '../../../services/sessions/browser/sessionHost.js';
import { ISessionChangesStatsCache, SessionChangesStatsCache } from '../../../services/sessions/common/sessionChangesStatsCache.js';
import { ICodeReviewService, PRReviewStateKind } from '../../../contrib/sessions/browser/codeReviewService.js';
import { constObservable } from '../../../../base/common/observable.js';
import { IPreferencesService } from '../../../services/preferences/common/preferences.js';

// Editor
import { ITextModel } from '../../../../editor/common/model.js';
import { applyFixtureFocus, createFixtureUserInteractionService } from './fixtureFocus.js';
import { registerFixtureLanguages, registerFixtureSyntaxHighlighting } from './fixtureSyntaxHighlighting.js';

export { applyFixtureFocus, createFixtureUserInteractionService };

import './fixtures.css';

// Import color registrations to ensure colors are available
import { IdleDeadline, installFakeRunWhenIdle } from '../../../../base/common/async.js';
import { buildHistoryFromTasks, renderSwimlanes } from '../../../../base/test/common/executionGraph.js';
import { pushRandomOverwrite } from '../../../../base/test/common/randomOverwrite.js';
import {
	captureGlobalTimeApi,
	createLoggingTimeApi,
	createTraceRoot,
	createVirtualTimeApi,
	drainMicrotasksEmbedding,
	nextMacrotask,
	pushGlobalTimeApi,
	TraceContext,
	untilTime,
	VirtualClock,
	VirtualTimeProcessor,
} from '../../../../base/test/common/virtualScheduling/index.js';
import '../../../../platform/theme/common/colors/baseColors.js';
import '../../../../platform/theme/common/colors/editorColors.js';
import '../../../../platform/theme/common/colors/listColors.js';
import '../../../../platform/theme/common/colors/miscColors.js';
import '../../../common/theme.js';

// eslint-disable-next-line local/code-import-patterns
import sourceMapSupport from 'source-map-support';
sourceMapSupport.install({
	environment: 'browser',
	handleUncaughtExceptions: false,
	retrieveSourceMap: (source: string) => {
		const mapUrl = source + '.map';
		try {
			const xhr = new XMLHttpRequest();
			xhr.open('GET', mapUrl, false);
			xhr.send();
			if (xhr.status === 200) {
				return { url: null as never, map: xhr.responseText };
			}
		} catch { }
		return null;
	},
});

// Parsing a source map sorts with Math.random, millions of times for a large bundle. Format stacks
// with the native generator, so that a fixture's seeded Math.random (pushRandomOverwrite) yields
// the same values whether or not an earlier fixture on the page has already parsed the map.
const nativeRandom = Math.random;
const sourceMappedPrepareStackTrace = Error.prepareStackTrace;
if (sourceMappedPrepareStackTrace) {
	Error.prepareStackTrace = (error, stackTraces) => {
		const random = Math.random;
		Math.random = nativeRandom;
		try {
			return sourceMappedPrepareStackTrace(error, stackTraces);
		} finally {
			Math.random = random;
		}
	};
}

/**
 * A storage service that never stores anything and always returns the default/fallback value.
 * This is useful for fixtures where we want consistent behavior without persisted state.
 */
class NullStorageService implements IStorageService {

	async readApplicationSharedValue(): Promise<string | undefined> { return undefined; }
	async compareAndSwapApplicationSharedValue(): Promise<{ swapped: boolean; currentValue: string | undefined }> { return { swapped: false, currentValue: undefined }; }

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeValue = new Emitter<IStorageValueChangeEvent>();
	onDidChangeValue(scope: StorageScope.WORKSPACE, key: string | undefined, disposable: DisposableStore): Event<IWorkspaceStorageValueChangeEvent>;
	onDidChangeValue(scope: StorageScope.PROFILE, key: string | undefined, disposable: DisposableStore): Event<IProfileStorageValueChangeEvent>;
	onDidChangeValue(scope: StorageScope.APPLICATION, key: string | undefined, disposable: DisposableStore): Event<IApplicationStorageValueChangeEvent>;
	onDidChangeValue(scope: StorageScope.APPLICATION_SHARED, key: string | undefined, disposable: DisposableStore): Event<IApplicationSharedStorageValueChangeEvent>;
	onDidChangeValue(scope: StorageScope, key: string | undefined, disposable: DisposableStore): Event<IStorageValueChangeEvent> {
		return Event.filter(this._onDidChangeValue.event, e => e.scope === scope && (key === undefined || e.key === key), disposable);
	}

	private readonly _onDidChangeTarget = new Emitter<IStorageTargetChangeEvent>();
	readonly onDidChangeTarget: Event<IStorageTargetChangeEvent> = this._onDidChangeTarget.event;

	private readonly _onWillSaveState = new Emitter<IWillSaveStateEvent>();
	readonly onWillSaveState: Event<IWillSaveStateEvent> = this._onWillSaveState.event;

	get(key: string, scope: StorageScope, fallbackValue: string): string;
	get(key: string, scope: StorageScope, fallbackValue?: string): string | undefined;
	get(_key: string, _scope: StorageScope, fallbackValue?: string): string | undefined {
		return fallbackValue;
	}

	getBoolean(key: string, scope: StorageScope, fallbackValue: boolean): boolean;
	getBoolean(key: string, scope: StorageScope, fallbackValue?: boolean): boolean | undefined;
	getBoolean(_key: string, _scope: StorageScope, fallbackValue?: boolean): boolean | undefined {
		return fallbackValue;
	}

	getNumber(key: string, scope: StorageScope, fallbackValue: number): number;
	getNumber(key: string, scope: StorageScope, fallbackValue?: number): number | undefined;
	getNumber(_key: string, _scope: StorageScope, fallbackValue?: number): number | undefined {
		return fallbackValue;
	}

	getObject<T extends object>(key: string, scope: StorageScope, fallbackValue: T): T;
	getObject<T extends object>(key: string, scope: StorageScope, fallbackValue?: T): T | undefined;
	getObject<T extends object>(_key: string, _scope: StorageScope, fallbackValue?: T): T | undefined {
		return fallbackValue;
	}

	store(_key: string, _value: string | boolean | number | undefined | null, _scope: StorageScope, _target: StorageTarget): void {
		// no-op
	}

	storeAll(_entries: IStorageEntry[], _external: boolean): void {
		// no-op
	}

	remove(_key: string, _scope: StorageScope): void {
		// no-op
	}

	isNew(_scope: StorageScope): boolean {
		return true;
	}

	flush(_reason?: WillSaveStateReason): Promise<void> {
		return Promise.resolve();
	}

	storeImmediately(_key: string, _value: StorageValue, _scope: StorageScope, _target: StorageTarget): Promise<void> {
		return Promise.resolve();
	}

	optimize(_scope: StorageScope): Promise<void> {
		return Promise.resolve();
	}

	log(): void {
		// no-op
	}

	keys(_scope: StorageScope, _target: StorageTarget): string[] {
		return [];
	}

	switch(): Promise<void> {
		return Promise.resolve();
	}

	hasScope(_scope: IAnyWorkspaceIdentifier | IUserDataProfile): boolean {
		return false;
	}
}


// ============================================================================
// Themes
// ============================================================================

// Eagerly bundle the built-in color theme JSON files so they can be served
// through the IExtensionResourceLoaderService code path. The
// rspack config maps these JSON files to `asset/source`, so they are imported
// as raw text (not parsed JSON) — this lets VS Code's JSONC parser handle
// comments and trailing commas the way it does in the real product.
/* eslint-disable local/code-import-patterns */
import dark_2026 from '../../../../../../extensions/theme-defaults/themes/2026-dark.json' with { type: 'json' };
import dark_modern from '../../../../../../extensions/theme-defaults/themes/dark_modern.json' with { type: 'json' };
import dark_plus from '../../../../../../extensions/theme-defaults/themes/dark_plus.json' with { type: 'json' };
import dark_vs from '../../../../../../extensions/theme-defaults/themes/dark_vs.json' with { type: 'json' };
import hc_black from '../../../../../../extensions/theme-defaults/themes/hc_black.json' with { type: 'json' };
import hc_light from '../../../../../../extensions/theme-defaults/themes/hc_light.json' with { type: 'json' };
import light_2026 from '../../../../../../extensions/theme-defaults/themes/2026-light.json' with { type: 'json' };
import light_modern from '../../../../../../extensions/theme-defaults/themes/light_modern.json' with { type: 'json' };
import light_plus from '../../../../../../extensions/theme-defaults/themes/light_plus.json' with { type: 'json' };
import light_vs from '../../../../../../extensions/theme-defaults/themes/light_vs.json' with { type: 'json' };
import abyss from '../../../../../../extensions/theme-abyss/themes/abyss-color-theme.json' with { type: 'json' };
import monokai from '../../../../../../extensions/theme-monokai/themes/monokai-color-theme.json' with { type: 'json' };
import quietlight from '../../../../../../extensions/theme-quietlight/themes/quietlight-color-theme.json' with { type: 'json' };
import solarized_dark from '../../../../../../extensions/theme-solarized-dark/themes/solarized-dark-color-theme.json' with { type: 'json' };
import solarized_light from '../../../../../../extensions/theme-solarized-light/themes/solarized-light-color-theme.json' with { type: 'json' };
import { mainWindow } from '../../../../base/browser/window.js';
/* eslint-enable local/code-import-patterns */

function toThemeJsonText(theme: string | object): string {
	return typeof theme === 'string' ? theme : JSON.stringify(theme);
}

export type ComponentFixtureFileIconTheme = 'none' | 'vs-seti' | 'vs-minimal' | 'vscode-modern-icons' | 'vscode-modern-color-icons';
type BuiltInComponentFixtureFileIconTheme = Exclude<ComponentFixtureFileIconTheme, 'none'>;

const fileIconThemeResources = {
	'vs-seti': URI.parse(new URL('./extensions/theme-seti/icons/vs-seti-icon-theme.json', document.baseURI).href),
	'vs-minimal': URI.parse(new URL('./extensions/theme-defaults/fileicons/vs_minimal-icon-theme.json', document.baseURI).href),
	'vscode-modern-icons': URI.parse(new URL('./extensions/theme-modern-icons/fileicons/vscode-modern-icons-icon-theme.json', document.baseURI).href),
	'vscode-modern-color-icons': URI.parse(new URL('./extensions/theme-modern-icons/fileicons/vscode-modern-color-icons-icon-theme.json', document.baseURI).href),
} satisfies Record<BuiltInComponentFixtureFileIconTheme, URI>;
const fileIconThemeResourceUrls = new Set(Object.values(fileIconThemeResources).map(resource => resource.toString(true)));

const themeJsonModules: Record<string, string> = {
	'/extensions/theme-defaults/themes/2026-dark.json': toThemeJsonText(dark_2026),
	'/extensions/theme-defaults/themes/2026-light.json': toThemeJsonText(light_2026),
	'/extensions/theme-defaults/themes/dark_modern.json': toThemeJsonText(dark_modern),
	'/extensions/theme-defaults/themes/dark_plus.json': toThemeJsonText(dark_plus),
	'/extensions/theme-defaults/themes/dark_vs.json': toThemeJsonText(dark_vs),
	'/extensions/theme-defaults/themes/hc_black.json': toThemeJsonText(hc_black),
	'/extensions/theme-defaults/themes/hc_light.json': toThemeJsonText(hc_light),
	'/extensions/theme-defaults/themes/light_modern.json': toThemeJsonText(light_modern),
	'/extensions/theme-defaults/themes/light_plus.json': toThemeJsonText(light_plus),
	'/extensions/theme-defaults/themes/light_vs.json': toThemeJsonText(light_vs),
	'/extensions/theme-abyss/themes/abyss-color-theme.json': toThemeJsonText(abyss),
	'/extensions/theme-monokai/themes/monokai-color-theme.json': toThemeJsonText(monokai),
	'/extensions/theme-quietlight/themes/quietlight-color-theme.json': toThemeJsonText(quietlight),
	'/extensions/theme-solarized-dark/themes/solarized-dark-color-theme.json': toThemeJsonText(solarized_dark),
	'/extensions/theme-solarized-light/themes/solarized-light-color-theme.json': toThemeJsonText(solarized_light),
};

const fixtureExtensionResourceLoaderService = new class implements IExtensionResourceLoaderService {
	declare readonly _serviceBrand: undefined;
	async readExtensionResource(uri: URI): Promise<string> {
		const content = themeJsonModules[uri.path];
		if (content !== undefined) {
			return content;
		}

		const resourceUrl = uri.toString(true);
		if (fileIconThemeResourceUrls.has(resourceUrl)) {
			const response = await fetch(resourceUrl);
			if (!response.ok) {
				throw new Error(`Failed to load fixture file icon theme ${resourceUrl}: ${response.status} ${response.statusText}`);
			}
			return response.text();
		}

		throw new Error(`Fixture extension resource not found: ${uri.toString()}`);
	}
	supportsExtensionGalleryResources(): Promise<boolean> { return Promise.resolve(false); }
	isExtensionGalleryResource(): Promise<boolean> { return Promise.resolve(false); }
	getExtensionGalleryResourceURL(): Promise<URI | undefined> { return Promise.resolve(undefined); }
};

function createBuiltInTheme(themePath: string, uiTheme: ThemeTypeSelector, extensionName = 'theme-defaults'): ColorThemeData {
	const location = URI.parse(`file://${themePath}`);
	return ColorThemeData.fromExtensionTheme(
		{ id: themePath, path: themePath, uiTheme, _watch: false },
		location,
		ExtensionData.fromName('vscode', extensionName, true)
	);
}

export const darkTheme = createBuiltInTheme('/extensions/theme-defaults/themes/2026-dark.json', ThemeTypeSelector.VS_DARK);
export const lightTheme = createBuiltInTheme('/extensions/theme-defaults/themes/light_modern.json', ThemeTypeSelector.VS);
const darkHighContrastTheme = createBuiltInTheme('/extensions/theme-defaults/themes/hc_black.json', ThemeTypeSelector.HC_BLACK);
const lightHighContrastTheme = createBuiltInTheme('/extensions/theme-defaults/themes/hc_light.json', ThemeTypeSelector.HC_LIGHT);

function createBuiltInFileIconTheme(id: BuiltInComponentFixtureFileIconTheme, extensionName: string): FileIconThemeData {
	const location = fileIconThemeResources[id];
	return FileIconThemeData.fromExtensionTheme(
		{ id, path: location.path, _watch: false },
		location,
		ExtensionData.fromName('vscode', extensionName, true)
	);
}

const fileIconThemes = {
	none: FileIconThemeData.noIconTheme,
	'vs-seti': createBuiltInFileIconTheme('vs-seti', 'vscode-theme-seti'),
	'vs-minimal': createBuiltInFileIconTheme('vs-minimal', 'theme-defaults'),
	'vscode-modern-icons': createBuiltInFileIconTheme('vscode-modern-icons', 'vscode-modern-icons'),
	'vscode-modern-color-icons': createBuiltInFileIconTheme('vscode-modern-color-icons', 'vscode-modern-icons'),
} satisfies Record<ComponentFixtureFileIconTheme, FileIconThemeData>;
const defaultFileIconTheme = fileIconThemes['vs-seti'];

type ComponentFixtureThemeVariant = {
	readonly label: string;
	readonly background: 'dark' | 'light';
	readonly theme: ColorThemeData;
};

const darkThemeVariant = { label: 'Dark', background: 'dark', theme: darkTheme } as const satisfies ComponentFixtureThemeVariant;
const lightThemeVariant = { label: 'Light', background: 'light', theme: lightTheme } as const satisfies ComponentFixtureThemeVariant;
const additionalThemeVariants = {
	darkModern: { label: 'DarkModern', background: 'dark', theme: createBuiltInTheme('/extensions/theme-defaults/themes/dark_modern.json', ThemeTypeSelector.VS_DARK) },
	light2026: { label: 'Light2026', background: 'light', theme: createBuiltInTheme('/extensions/theme-defaults/themes/2026-light.json', ThemeTypeSelector.VS) },
	darkPlus: { label: 'DarkPlus', background: 'dark', theme: createBuiltInTheme('/extensions/theme-defaults/themes/dark_plus.json', ThemeTypeSelector.VS_DARK) },
	lightPlus: { label: 'LightPlus', background: 'light', theme: createBuiltInTheme('/extensions/theme-defaults/themes/light_plus.json', ThemeTypeSelector.VS) },
	visualStudioDark: { label: 'VisualStudioDark', background: 'dark', theme: createBuiltInTheme('/extensions/theme-defaults/themes/dark_vs.json', ThemeTypeSelector.VS_DARK) },
	visualStudioLight: { label: 'VisualStudioLight', background: 'light', theme: createBuiltInTheme('/extensions/theme-defaults/themes/light_vs.json', ThemeTypeSelector.VS) },
	darkHighContrast: { label: 'DarkHighContrast', background: 'dark', theme: darkHighContrastTheme },
	lightHighContrast: { label: 'LightHighContrast', background: 'light', theme: lightHighContrastTheme },
	abyss: { label: 'Abyss', background: 'dark', theme: createBuiltInTheme('/extensions/theme-abyss/themes/abyss-color-theme.json', ThemeTypeSelector.VS_DARK, 'theme-abyss') },
	monokai: { label: 'Monokai', background: 'dark', theme: createBuiltInTheme('/extensions/theme-monokai/themes/monokai-color-theme.json', ThemeTypeSelector.VS_DARK, 'theme-monokai') },
	quietLight: { label: 'QuietLight', background: 'light', theme: createBuiltInTheme('/extensions/theme-quietlight/themes/quietlight-color-theme.json', ThemeTypeSelector.VS, 'theme-quietlight') },
	solarizedDark: { label: 'SolarizedDark', background: 'dark', theme: createBuiltInTheme('/extensions/theme-solarized-dark/themes/solarized-dark-color-theme.json', ThemeTypeSelector.VS_DARK, 'theme-solarized-dark') },
	solarizedLight: { label: 'SolarizedLight', background: 'light', theme: createBuiltInTheme('/extensions/theme-solarized-light/themes/solarized-light-color-theme.json', ThemeTypeSelector.VS, 'theme-solarized-light') },
} as const satisfies Record<string, ComponentFixtureThemeVariant>;
export type ComponentFixtureAdditionalTheme = keyof typeof additionalThemeVariants;

const themeLoadedPromises = new WeakMap<ColorThemeData, Promise<void>>();
function ensureThemeLoaded(theme: ColorThemeData): Promise<void> {
	let themeLoadedPromise = themeLoadedPromises.get(theme);
	if (!themeLoadedPromise) {
		themeLoadedPromise = theme.ensureLoaded(fixtureExtensionResourceLoaderService);
		themeLoadedPromises.set(theme, themeLoadedPromise);
	}
	return themeLoadedPromise;
}

const fileIconThemeLoadedPromises = new WeakMap<FileIconThemeData, Promise<string | undefined>>();
function ensureFileIconThemeLoaded(theme: FileIconThemeData): Promise<string | undefined> {
	let fileIconThemeLoadedPromise = fileIconThemeLoadedPromises.get(theme);
	if (!fileIconThemeLoadedPromise) {
		fileIconThemeLoadedPromise = (async () => {
			if (theme.isLoaded) {
				return theme.styleSheetContent;
			}
			const languageService = new LanguageService();
			try {
				return await theme.ensureLoaded(new FileIconThemeLoader(fixtureExtensionResourceLoaderService, languageService));
			} finally {
				languageService.dispose();
			}
		})();
		fileIconThemeLoadedPromises.set(theme, fileIconThemeLoadedPromise);
	}
	return fileIconThemeLoadedPromise;
}

export async function setupTheme(
	container: HTMLElement,
	theme: ColorThemeData,
	fileIconThemeId: ComponentFixtureFileIconTheme = 'vs-seti',
	fileIconThemeScope: HTMLElement = container
): Promise<IFileIconTheme> {
	const fileIconTheme = fileIconThemes[fileIconThemeId];
	const [, fileIconThemeStyleSheetContent] = await Promise.all([
		ensureThemeLoaded(theme),
		ensureFileIconThemeLoaded(fileIconTheme),
	]);
	const fileIconThemeClassName = fileIconThemeId === 'none' ? undefined : `component-fixture-file-icon-theme-${fileIconThemeId}`;
	if (fileIconThemeClassName && fileIconThemeStyleSheetContent === undefined) {
		throw new Error(`Fixture file icon theme '${fileIconThemeId}' did not produce a stylesheet.`);
	}

	await ensureGlobalStylesInstalled(theme, fileIconThemeClassName && fileIconThemeStyleSheetContent !== undefined ? {
		scopeSelector: `.${fileIconThemeClassName}`,
		styleSheetContent: fileIconThemeStyleSheetContent,
	} : undefined);
	container.classList.add('component-fixture', 'monaco-workbench', getPlatformClass(), 'disable-animations', ...theme.classNames);
	fileIconThemeScope.classList.toggle('component-fixture-file-icon-theme-vs-seti', fileIconThemeId === 'vs-seti');
	fileIconThemeScope.classList.toggle('component-fixture-file-icon-theme-vs-minimal', fileIconThemeId === 'vs-minimal');
	fileIconThemeScope.classList.toggle('component-fixture-file-icon-theme-vscode-modern-icons', fileIconThemeId === 'vscode-modern-icons');
	fileIconThemeScope.classList.toggle('component-fixture-file-icon-theme-vscode-modern-color-icons', fileIconThemeId === 'vscode-modern-color-icons');
	if (fileIconThemeClassName) {
		container.classList.add('file-icons-enabled');
	}
	return fileIconTheme;
}

/**
 * The recognized fields of the per-render `input` (passed via the CLI `--input`
 * flag), parsed once into a typed shape by {@link parseFixtureInput}.
 */
interface FixtureRenderInput {
	/** Whether all stylesheet documents should be reversed. */
	readonly reverseStylesheets: boolean;
	/** The stylesheet document range to reverse, when set. */
	readonly reverseStylesheetsRange: Exclude<ReverseStylesheetsOption, boolean> | undefined;
	/** Whether CSS animations and transitions are enabled. */
	readonly enableAnimations: boolean;
	/** Whether fixture-provided focus state and initial focus are enabled. */
	readonly overrideFocus: boolean;
	/** Whether the render should return its virtual-time trace as `output`. */
	readonly outputTimeTrace: boolean;
	/** Whether the render should return the bundled stylesheet files as `output`. */
	readonly outputStylesheetFiles: boolean;
}

/**
 * Parses the untyped render `input` into the recognized {@link FixtureRenderInput}
 * fields. Unknown/extra fields are ignored; missing fields default to off.
 */
function parseFixtureInput(input: unknown): FixtureRenderInput {
	if (!input || typeof input !== 'object') {
		return { reverseStylesheets: false, reverseStylesheetsRange: undefined, enableAnimations: false, overrideFocus: true, outputTimeTrace: false, outputStylesheetFiles: false };
	}
	const record = input as Record<string, unknown>;
	return {
		reverseStylesheets: record.reverseStylesheets === true,
		reverseStylesheetsRange: parseReverseStylesheetsRange(record.reverseStylesheetsRange),
		enableAnimations: record.enableAnimations === true,
		overrideFocus: record.overrideFocus !== false,
		outputTimeTrace: !!record.outputTimeTrace,
		outputStylesheetFiles: !!record.outputStylesheetFiles,
	};
}

function parseReverseStylesheetsRange(value: unknown): Exclude<ReverseStylesheetsOption, boolean> | undefined {
	if (value && typeof value === 'object') {
		const range = value as Record<string, unknown>;
		if (typeof range.fromIndex === 'number' && typeof range.toIndex === 'number') {
			return { fromIndex: range.fromIndex, toIndex: range.toIndex };
		}
	}
	return undefined;
}

function getReverseStylesheetsOption(input: unknown): ReverseStylesheetsOption {
	const parsedInput = parseFixtureInput(input);
	return parsedInput.reverseStylesheetsRange ?? parsedInput.reverseStylesheets;
}

/** Inputs exposed as Component Explorer controls. */
const fixtureInputSchema = z.object({
	reverseStylesheets: z.boolean().default(false).describe('Reverse the order of the bundled CSS documents to surface cascade-order dependencies.'),
	reverseStylesheetsRange: z.object({
		fromIndex: z.number(),
		toIndex: z.number(),
	}).optional().describe('Reverse the bundled CSS documents in this half-open index range.'),
	enableAnimations: z.boolean().default(false).describe('Enable CSS animations and transitions.'),
	overrideFocus: z.boolean().default(true).describe('Override focus for deterministic screenshots. Turn off to use natural browser and DOM focus while exploring interactively.'),
	outputTimeTrace: z.boolean().default(false).describe('Return the render\'s virtual-time trace as its output.'),
	outputStylesheetFiles: z.boolean().default(false).describe('Return the bundled stylesheet files as the render output.'),
});

function getPlatformClass(): string {
	const alwaysUseMac = true;
	if (alwaysUseMac) {
		return 'mac';
	} else {
		const ua = navigator.userAgent;
		if (ua.includes('Macintosh')) {
			return 'mac';
		}
		if (ua.includes('Linux')) {
			return 'linux';
		}
		return 'windows';
	}
}


// ============================================================================
// Services
// ============================================================================

export interface ServiceRegistration {
	define<T>(id: ServiceIdentifier<T>, ctor: new (...args: never[]) => T): void;
	defineInstance<T>(id: ServiceIdentifier<T>, instance: T): void;
	/** Like defineInstance but accepts a partial mock - provides type checking on provided properties */
	definePartialInstance<T>(id: ServiceIdentifier<T>, instance: Partial<T>): void;
}

export interface CreateServicesOptions {
	/**
	 * The color theme to use for the theme service.
	 */
	colorTheme?: IColorTheme;
	/**
	 * The file icon theme to use for the theme service.
	 */
	fileIconTheme?: IFileIconTheme;
	/**
	 * Additional services to register after the base editor services.
	 */
	additionalServices?: (registration: ServiceRegistration) => void;
}

class FixtureDisposableStore extends DisposableStore {
	constructor(readonly overrideFocus: boolean) {
		super();
	}
}

/**
 * `ILogService` for fixtures that forwards `warn`, `error`, and `critical`
 * to the browser console so that errors logged during render (e.g. from
 * `try/catch` blocks that swallow errors into the log) become visible in
 * the component-explorer console panel.
 */
export class FixtureLogService extends NullLogService {
	override warn(message: string, ...args: unknown[]): void {
		console.warn(message, ...args);
	}
	override error(message: string | Error, ...args: unknown[]): void {
		console.error(message, ...args);
	}
	override critical(message: string | Error, ...args: unknown[]): void {
		console.error(message, ...args);
	}
}

/**
 * `ModelService` for fixtures that disposes all owned text models when the
 * service itself is disposed. This is safe because `TestInstantiationService`
 * is the first item added to the fixture's `DisposableStore`, so it disposes
 * last (LIFO) — after all widgets have already torn down.
 */
export class FixtureModelService extends ModelService {
	override dispose(): void {
		for (const model of this.getModels()) {
			if (!model.isDisposed()) {
				model.dispose();
			}
		}
		super.dispose();
	}
}

/**
 * `ITextModelService` for fixtures that resolves URIs against `IModelService`.
 * Models created via `createTextModel` (which uses `IModelService.createModel`)
 * are automatically resolvable. URIs without a backing model fail loudly so
 * that callers don't silently receive a null `textEditorModel`.
 */
export class FixtureTextModelService extends InMemoryTextModelService {
	constructor(@IModelService private readonly _modelService: IModelService) {
		super(_modelService);
	}

	override async createModelReference(resource: URI): Promise<IReference<IResolvedTextEditorModel>> {
		const model = this._modelService.getModel(resource);
		if (!model) {
			throw new Error(`FixtureTextModelService: no model registered for ${resource.toString()}`);
		}
		return super.createModelReference(resource);
	}
}

/**
 * Creates a TestInstantiationService with all services needed for CodeEditorWidget.
 * Additional services can be registered via the options callback.
 */
export function createEditorServices(disposables: DisposableStore, options?: CreateServicesOptions): TestInstantiationService {
	const services = new ServiceCollection();
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const serviceIdentifiers: ServiceIdentifier<any>[] = [];

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const define = <T>(id: ServiceIdentifier<T>, ctor: new (...args: any[]) => T) => {
		if (!services.has(id)) {
			services.set(id, new SyncDescriptor(ctor));
		}
		serviceIdentifiers.push(id);
	};

	const defineInstance = <T>(id: ServiceIdentifier<T>, instance: T) => {
		if (!services.has(id)) {
			services.set(id, instance);
		}
		serviceIdentifiers.push(id);
	};

	const definePartialInstance = <T>(id: ServiceIdentifier<T>, instance: Partial<T>) => {
		defineInstance(id, instance as T);
	};

	// Base editor services
	define(IAccessibilityService, TestAccessibilityService);
	define(IKeybindingService, MockKeybindingService);
	define(IClipboardService, TestClipboardService);
	define(IEditorWorkerService, TestEditorWorkerService);
	defineInstance(IOpenerService, NullOpenerService);
	define(INotificationService, TestNotificationService);
	define(IDialogService, TestDialogService);
	define(IUndoRedoService, UndoRedoService);
	const languageService = disposables.add(new LanguageService());
	registerFixtureLanguages(disposables, languageService);
	defineInstance(ILanguageService, languageService);
	define(ILanguageConfigurationService, TestLanguageConfigurationService);
	define(IConfigurationService, TestConfigurationService);
	define(ITextResourcePropertiesService, TestTextResourcePropertiesService);
	defineInstance(IStorageService, new NullStorageService());
	defineInstance(IThemeService, new TestThemeService(options?.colorTheme, options?.fileIconTheme ?? defaultFileIconTheme));
	define(ILogService, FixtureLogService);
	define(IModelService, FixtureModelService);
	define(ICodeEditorService, TestCodeEditorService);
	define(IContextKeyService, MockContextKeyService);
	define(ICommandService, TestCommandService);
	define(ITelemetryService, NullTelemetryServiceShape);
	define(ILoggerService, NullLoggerService);
	define(IDataChannelService, NullDataChannelService);
	define(IEnvironmentService, class extends mock<IEnvironmentService>() {
		declare readonly _serviceBrand: undefined;
		override isBuilt: boolean = true;
		override isExtensionDevelopment: boolean = false;
	});
	define(ILanguageFeatureDebounceService, LanguageFeatureDebounceService);
	define(ILanguageFeaturesService, LanguageFeaturesService);
	define(IOutlineModelService, OutlineModelService);
	define(ITreeSitterLibraryService, TestTreeSitterLibraryService);
	define(IInlineCompletionsService, InlineCompletionsService);
	defineInstance(ICodeLensCache, {
		_serviceBrand: undefined,
		put: () => { },
		get: () => undefined,
		delete: () => { },
	});
	defineInstance(IHoverService, {
		_serviceBrand: undefined,
		getStickyHover: () => undefined,
		showDelayedHover: () => undefined,
		setupDelayedHover: () => ({ dispose: () => { } }),
		setupDelayedHoverAtMouse: () => ({ dispose: () => { } }),
		showInstantHover: () => undefined,
		hideHover: () => { },
		showAndFocusLastHover: () => { },
		setupManagedHover: () => ({ dispose: () => { }, show: () => { }, hide: () => { }, update: () => { } }),
		showManagedHover: () => { },
	});
	defineInstance(IDefaultAccountService, {
		_serviceBrand: undefined,
		onDidChangeDefaultAccount: new Emitter<null>().event,
		onDidChangePolicyData: new Emitter<null>().event,
		policyData: null,
		currentDefaultAccount: null,
		copilotTokenInfo: null,
		onDidChangeCopilotTokenInfo: new Emitter<null>().event,
		managedSettingsFetchStatus: null,
		managedSettingsFetchedAt: null,
		managedSettingsRawResponse: null,
		managedSettingsCompatibilityError: null,
		onDidChangeManagedSettingsCompatibilityError: Event.None,
		managedSettingsFreshness: MANAGED_SETTINGS_FRESHNESS_NOT_REQUIRED,
		onDidChangeManagedSettingsFreshness: Event.None,
		getDefaultAccount: async () => null,
		getDefaultAccountAuthenticationProvider: () => ({ id: 'test', name: 'Test', scopes: [], enterprise: false }),
		resolveGitHubUrl: (path: string) => `https://github.com/${path}`,
		setDefaultAccountProvider: () => { },
		refresh: async () => null,
		signIn: async () => null,
		signOut: async () => { },
		rememberMicrosoftAccount: async () => { },
		forgetMicrosoftAccount: async () => { },
	});

	const overrideFocus = disposables instanceof FixtureDisposableStore ? disposables.overrideFocus : true;
	defineInstance(IUserInteractionService, createFixtureUserInteractionService(overrideFocus));

	definePartialInstance(IActionWidgetService, {
		_serviceBrand: undefined,
		show: () => { },
		hide: () => { },
		get isVisible() { return false; },
	});

	defineInstance(IAccessibilitySignalService, {
		_serviceBrand: undefined,
		playSignal: async () => { },
		playSignals: async () => { },
		playSignalLoop: () => ({ dispose: () => { } }),
		getEnabledState: () => ({ value: false, onDidChange: Event.None, onChange: () => ({ dispose: () => { } }) }),
		getDelayMs: () => 0,
		playSound: async () => { },
		isSoundEnabled: () => false,
		isAnnouncementEnabled: () => false,
		onSoundEnabledChanged: () => Event.None,
	});

	define(ITextModelService, FixtureTextModelService);

	defineInstance(IAgentFeedbackService, {
		_serviceBrand: undefined,
		onDidChangeFeedback: Event.None,
		onDidChangeFeedbackVisibility: Event.None,
		onDidChangeNavigation: Event.None,
		onDidChangeFeedbackScope: Event.None,
		activeFeedbackSessionResource: constObservable(AGENT_FEEDBACK_NEW_SESSION_RESOURCE),
		onDidAddFeedback: Event.None,
		onDidConvertFeedback: Event.None,
		onDidAddReply: Event.None,
		onDidSubmitFeedback: Event.None,
		onDidRevealSessionComment: Event.None,
		addFeedback: () => undefined!,
		removeFeedback: () => { },
		updateFeedback: () => { },
		updateFeedbackSourcePullRequest: () => { },
		acceptFeedback: () => { },
		addReply: () => { },
		getFeedback: () => [],
		isAgentHostSession: () => false,
		showFeedbackInEditor: () => { },
		hideFeedbackInEditor: () => { },
		getVisibleResolvedFeedbackIds: () => new Set(),
		hasLoadedFeedback: () => true,
		getSessionForFile: () => undefined,
		getChatChanges: () => [],
		getFeedbackSessionResource: () => undefined,
		registerFeedbackResourceScope: () => toDisposable(() => { }),
		getMostRecentSessionForResource: () => undefined,
		revealFeedback: async () => { },
		revealSessionComment: async () => { },
		getNextFeedback: () => undefined,
		getNextNavigableItem: () => undefined,
		setNavigationAnchor: () => { },
		getNavigationBearing: () => ({ activeIdx: -1, totalCount: 0 }),
		clearFeedback: () => { },
		markFeedbackSubmitted: () => { },
		submitFeedback: async () => false,
		addFeedbackAndSubmit: async () => { },
		setFeedbackResolved: async () => { },
	});

	definePartialInstance(IChatEditingService, {
		_serviceBrand: undefined,
		editingSessionsObs: constObservable([]),
		startOrContinueGlobalEditingSession: () => undefined!,
		getEditingSession: () => undefined,
	});

	definePartialInstance(ISessionsManagementService, {
		_serviceBrand: undefined,
		getSession: () => undefined,
		getSessions: () => [],
	});

	definePartialInstance(ISessionsService, {
		_serviceBrand: undefined,
		// The main window's host, which shows no session.
		gridHost: new SessionHost({
			kind: SessionHostKind.MainWindow,
			parent: undefined,
			session: constObservable(undefined), chat: constObservable(undefined),
			contextKeyService: () => { throw new Error('The fixture grid host binds no context keys'); },
			windowId: constObservable(mainWindow.vscodeWindowId),
		}),
	});

	// The real cache: it only reads and writes the (null) storage service, and
	// the changes pill it feeds reads it directly.
	define(ISessionChangesStatsCache, SessionChangesStatsCache);

	definePartialInstance(ICodeReviewService, {
		_serviceBrand: undefined,
		getPRReviewState: () => constObservable({ kind: PRReviewStateKind.None }),
		resolvePRReviewThread: async () => { },
		markPRReviewCommentConverted: () => { },
	});

	definePartialInstance(IPreferencesService, {
		_serviceBrand: undefined,
		openSettings: async () => undefined,
	});

	// Allow additional services to override defaults
	options?.additionalServices?.({
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		define: <T>(id: ServiceIdentifier<T>, ctor: new (...args: any[]) => T) => {
			services.set(id, new SyncDescriptor(ctor));
			serviceIdentifiers.push(id);
		},
		defineInstance: <T>(id: ServiceIdentifier<T>, instance: T) => {
			services.set(id, instance);
			serviceIdentifiers.push(id);
		},
		definePartialInstance: <T>(id: ServiceIdentifier<T>, instance: Partial<T>) => {
			services.set(id, instance as T);
			serviceIdentifiers.push(id);
		},
	});

	// The Agents workbench is its own session host layout, with itself as the docked side pane. Unless a fixture defines
	// one, resolve the host layout to the fixture's workbench layout service the same way, when it is first used.
	if (!services.has(ISessionsHostLayoutService)) {
		services.set(ISessionsHostLayoutService, new Proxy({}, {
			get: (_target, property) => {
				const layout = instantiationService.get(IWorkbenchLayoutService);
				return property === 'sidePane' ? layout : Reflect.get(layout, property);
			}
		}) as ISessionsHostLayoutService);
	}

	// Pass `_properDispose: true` so the underlying `InstantiationService`'s
	// dispose runs, which disposes services it instantiated lazily from
	// `SyncDescriptor`s (e.g. MenuService, ContextKeyService). Without this,
	// production services with internal Disposables leak past the fixture.
	//
	// Don't add TestInstantiationService to disposables immediately — it must
	// dispose runs, which disposes services it instantiated lazily from
	// `SyncDescriptor`s (e.g. MenuService, ContextKeyService). Without this,
	// production services with internal Disposables leak past the fixture.
	const instantiationService = disposables.add(new TestInstantiationService(services, true, undefined, true));

	disposables.add(toDisposable(() => {
		for (const id of serviceIdentifiers) {
			const instanceOrDescriptor = services.get(id);
			if (typeof instanceOrDescriptor?.dispose === 'function') {
				instanceOrDescriptor.dispose();
			}
		}
	}));

	return instantiationService;
}

/**
 * Registers additional services needed by workbench components (merge editor, etc.).
 * Use with createEditorServices additionalServices option.
 */
export function registerWorkbenchServices(registration: ServiceRegistration): void {
	registration.defineInstance(IManagedSettingsService, new NullManagedSettingsService());
	registration.define(IAgentHostModelSourceStatusService, AgentHostModelSourceStatusService);
	registration.define(IAgentHostModelRouterStatusService, AgentHostModelRouterStatusService);
	const accountPolicyGateService = {
		_serviceBrand: undefined,
		gateInfo: { state: AccountPolicyGateState.Inactive },
		onDidChangeGateInfo: Event.None,
		async whenInitialized(): Promise<void> { },
	};
	registration.defineInstance(IAccountPolicyGateService, accountPolicyGateService);
	// No chat windows: the command center's session widget asks for one only as the user picks a session
	registration.definePartialInstance(IChatWindowService, { getWindow: () => undefined });
	registration.definePartialInstance(IUserDataProfileService, { currentProfile: toUserDataProfile('default', 'Default', URI.file('/fixture/profile'), URI.file('/fixture/cache')), onDidChangeCurrentProfile: Event.None });
	registration.defineInstance(IContextMenuService, {
		showContextMenu: () => { },
		onDidShowContextMenu: () => ({ dispose: () => { } }),
		onDidHideContextMenu: () => ({ dispose: () => { } }),
		_serviceBrand: undefined,
	});

	registration.defineInstance(IContextViewService, {
		showContextView: () => ({ close: () => { } }),
		hideContextView: () => { },
		getContextViewElement: () => { throw new Error('Not implemented'); },
		layout: () => { },
		anchorAlignment: 0,
		_serviceBrand: undefined,
	});

	registration.defineInstance(ILabelService, {
		getUriLabel: (uri: URI) => uri.path,
		getUriBasenameLabel: (uri: URI) => uri.path.split('/').pop() ?? '',
		getWorkspaceLabel: () => '',
		getFolderLocationLabel: () => undefined,
		registerWorkspaceLabelDecorator: () => ({ dispose: () => { } }),
		getHostLabel: () => '',
		getSeparator: () => '/',
		registerFormatter: () => ({ dispose: () => { } }),
		onDidChangeFormatters: () => ({ dispose: () => { } }),
		getUriHome: () => undefined,
		registerCachedFormatter: () => ({ dispose: () => { } }),
		_serviceBrand: undefined,
		getHostTooltip: () => '',
	});

	// A single-folder workspace, so components that render paths relative to a
	// workspace folder have one to resolve against.
	registration.define(IWorkspaceContextService, TestContextService);
	registration.define(IMenuService, TestMenuService);
	registration.define(IActionViewItemService, NullActionViewItemService);
	// View panes render their title badge from the activity service; fixtures show none
	registration.defineInstance(IActivityService, new TestActivityService());

	// No-op phone presenter so chat-input fixtures don't crash on
	// `chatPhoneInputPresenter.enabled.get()`. The real impl is in
	// `vs/sessions` and only attaches in the agents window — desktop
	// fixtures see the no-op (`enabled === false`, sheet calls resolve
	// immediately) which matches desktop runtime behavior.
	registration.defineInstance(IChatPhoneInputPresenter, {
		_serviceBrand: undefined,
		enabled: constObservable(false),
		registerSessionModelPicker: () => ({ dispose: () => { } }),
		getSessionModelPicker: () => undefined,
		showCombinedModeAndModelSheet: () => Promise.resolve(),
		setImpl: () => ({ dispose: () => { } }),
	});

	// Chat-input fixtures use trusted workspace and folder state.
	registration.defineInstance(IWorkspaceTrustManagementService, new class extends mock<IWorkspaceTrustManagementService>() {
		override onDidChangeTrust = Event.None;
		override onDidChangeTrustedFolders = Event.None;
		override readonly workspaceTrustInitialized = Promise.resolve();
		override isWorkspaceTrusted() { return true; }
		override async getUriTrustInfo(uri: URI) { return { uri, trusted: true }; }
	}());
	registration.defineInstance(IWorkspaceTrustRequestService, new class extends mock<IWorkspaceTrustRequestService>() {
		override async requestWorkspaceTrust() { return true; }
	}());

	// Chat inputs register themselves as paste targets while rendering; the real
	// service is a plain registry with no dependencies, so use it directly.
	registration.defineInstance(IChatPasteTargetService, new ChatPasteTargetService());
}


// ============================================================================
// Text Models
// ============================================================================

/**
 * Creates a text model using the ModelService.
 */
export function createTextModel(
	instantiationService: TestInstantiationService,
	text: string,
	uri: URI,
	languageId?: string
): ITextModel {
	const modelService = instantiationService.get(IModelService);
	const languageService = instantiationService.get(ILanguageService);
	const languageSelection = languageId ? languageService.createById(languageId) : null;
	const model = modelService.createModel(text, languageSelection, uri);
	model.tokenization.forceTokenization(model.getLineCount());
	return model;
}


// ============================================================================
// Fixture Adapters
// ============================================================================

export interface ThemedFixtureGroupLabels {
	readonly kind?: 'screenshot' | 'animated';
	readonly blocksCi?: boolean;
	readonly flaky?: true;
}

function resolveLabels(labels: ThemedFixtureGroupLabels | undefined): string[] {
	const result: string[] = [];
	if (labels?.kind === 'screenshot') {
		result.push('.screenshot');
	} else if (labels?.kind === 'animated') {
		result.push('animated');
	}
	if (labels?.blocksCi) {
		result.push('blocks-ci');
	}
	if (labels?.flaky) {
		result.push('flaky');
	}
	return result;
}

export class DisposableStackStore implements IDisposable {
	private readonly _items: IDisposable[] = [];
	private _isDisposed = false;

	add<T extends IDisposable>(item: T): T {
		if (this._isDisposed) {
			item.dispose();
			console.warn('Adding to a disposed DisposableStackStore');
		} else {
			this._items.push(item);
		}
		return item;
	}

	dispose(): void {
		this._isDisposed = true;
		while (this._items.length > 0) {
			this._items.pop()!.dispose();
		}
	}
}

const fixtureHoverServices = new Map<HTMLElement, IHoverService>();
let constructingFixtureHoverService: IHoverService | undefined;
let restoreFixtureHoverDelegate: (() => void) | undefined;

/** Registers scoped base-layer hover routing; the returned callback ends synchronous widget construction. */
export function registerFixtureHoverService(container: HTMLElement, service: IHoverService, store: DisposableStore): () => void {
	if (!restoreFixtureHoverDelegate) {
		const fallback = getBaseLayerHoverDelegate();
		const delegate: typeof fallback = {
			showInstantHover: (...args) => fallback.showInstantHover(...args),
			showDelayedHover: (...args) => fallback.showDelayedHover(...args),
			setupDelayedHover: (...args) => fallback.setupDelayedHover(...args),
			setupDelayedHoverAtMouse: (...args) => fallback.setupDelayedHoverAtMouse(...args),
			hideHover: (...args) => fallback.hideHover(...args),
			showAndFocusLastHover: () => fallback.showAndFocusLastHover(),
			showManagedHover: target => fallback.showManagedHover(target),
			setupManagedHover: (options, target, content, hoverOptions) => {
				for (let element: HTMLElement | null = target; element; element = element.parentElement) {
					const owner = fixtureHoverServices.get(element);
					if (owner) {
						return owner.setupManagedHover(options, target, content, hoverOptions);
					}
				}
				return (constructingFixtureHoverService ?? fallback).setupManagedHover(options, target, content, hoverOptions);
			},
		};
		setBaseLayerHoverDelegate(delegate);
		restoreFixtureHoverDelegate = () => {
			if (getBaseLayerHoverDelegate() === delegate) {
				setBaseLayerHoverDelegate(fallback);
			}
		};
	}
	fixtureHoverServices.set(container, service);
	store.add(toDisposable(() => {
		fixtureHoverServices.delete(container);
		if (fixtureHoverServices.size === 0) {
			restoreFixtureHoverDelegate?.();
			restoreFixtureHoverDelegate = undefined;
		}
	}));
	const previous = constructingFixtureHoverService;
	constructingFixtureHoverService = service;
	return () => { constructingFixtureHoverService = previous; };
}

export interface ComponentFixtureContext {
	container: HTMLElement;
	disposableStore: DisposableStore;
	disposableStackStore: DisposableStackStore;
	theme: ColorThemeData;
	fileIconTheme: IFileIconTheme;
	/** Input including schema defaults; parse with the fixture's schema to narrow its type. */
	readonly input: unknown;
	/** Whether deterministic fixture focus overrides natural browser focus. */
	readonly overrideFocus: boolean;
	/** Whether the fixture is being explored rather than captured headlessly. */
	readonly isInteractive: boolean;
	/** Fires after the shared Enable Animations control changes the fixture container state. */
	readonly onDidChangeEnableAnimations: Event<boolean>;
	/** Applies initial focus only while deterministic fixture focus is enabled. */
	focus(target: { focus(): void }): void;
}

export interface ComponentFixtureOptions {
	render: (context: ComponentFixtureContext) => void | Promise<void>;
	/** Reveal headless fixtures only after async setup and virtual-time layout have completed. */
	deferPaint?: boolean;
	labels?: ThemedFixtureGroupLabels;
	virtualTime?: { enabled?: boolean; durationMs?: number; teardownDrainMs?: number };
	/** Base color themes to render; defaults to both dark and light. */
	themes?: readonly ['dark' | 'light', ...('dark' | 'light')[]];
	additionalThemes?: readonly ComponentFixtureAdditionalTheme[];
	fileIconTheme?: ComponentFixtureFileIconTheme;
	expectedVisualDescriptions?: readonly string[];
	/** Additional input fields; unobserved input changes remount the fixture. */
	inputSchema?: z.ZodObject;
	inputControls?: Record<string, FixtureInputControlOptions>;
}

type ThemedFixtures = ReturnType<typeof defineFixtureVariants>;

// Permanent logging layer that detects real timer API usage.
// Includes handler source for identification since bundled stack traces are not useful.
const realTimeApi = captureGlobalTimeApi();

/** Waits for browser-owned readiness without advancing the fixture's virtual clock. */
export async function waitForFixtureCondition(condition: () => boolean, message: string): Promise<void> {
	const requestAnimationFrame = realTimeApi.requestAnimationFrame;
	if (!requestAnimationFrame) {
		throw new Error('Fixture readiness requires browser animation frames');
	}
	let stableFrames = 0;
	for (let frame = 0; frame < 120; frame++) {
		await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
		stableFrames = condition() ? stableFrames + 1 : 0;
		if (stableFrames === 3) {
			return;
		}
	}
	throw new Error(message);
}

/**
 * Resolves once `condition` holds, re-checking it after each DOM mutation under `root`.
 * A condition that never holds fails the render at the explorer's fixture timeout.
 */
export function waitForFixtureDomCondition(root: Node, condition: () => boolean, store: DisposableStore): Promise<void> {
	if (condition()) {
		return Promise.resolve();
	}
	return new Promise<void>(resolve => {
		const observer = new MutationObserver(() => {
			if (condition()) {
				observer.disconnect();
				resolve();
			}
		});
		store.add(toDisposable(() => observer.disconnect()));
		observer.observe(root, { attributes: true, characterData: true, childList: true, subtree: true });
	});
}

const logOutsideTime = false;
if (logOutsideTime) {
	const loggingTimeApi = createLoggingTimeApi(realTimeApi, (name, stack, handler) => {
		const handlerStr = typeof handler === 'function' ? handler.toString().slice(0, 500) : String(handler);
		console.warn(`[ComponentFixture] Real ${name} called outside of virtual time.\nHandler: ${handlerStr}\nStack: ${stack}`);
	});
	pushGlobalTimeApi(loggingTimeApi);
}

let fixtureRenderCounter = 0;
let sourceMapsInitialized = false;

/** Creates themed fixtures, awaiting the render promise and virtual-time layout before reporting readiness. */
export function defineComponentFixture(options: ComponentFixtureOptions): ThemedFixtures {
	const createFixture = (themeVariant: ComponentFixtureThemeVariant) => defineFixture({
		isolation: 'none',
		displayMode: { type: 'component' },
		background: themeVariant.background,
		expectedVisualDescriptions: options.expectedVisualDescriptions,
		inputSchema: fixtureInputSchema.extend(options.inputSchema?.shape ?? {}),
		inputControls: {
			reverseStylesheets: { placement: 'sidebar', label: 'Reverse Stylesheets' },
			enableAnimations: { placement: 'sidebar', label: 'Enable Animations' },
			overrideFocus: { placement: 'sidebar', label: 'Override Focus' },
			...options.inputControls,
		},
		render: async (fixtureHost: HTMLElement, context) => {
			const container = $('.component-fixture-container');
			fixtureHost.appendChild(container);
			const input = parseFixtureInput(context.input);
			const disposableStore = new FixtureDisposableStore(input.overrideFocus);
			const { label: themeLabel, theme } = themeVariant;

			// Replace Math.random with a seeded PRNG so fixtures render deterministically.
			disposableStore.add(pushRandomOverwrite(42));

			// Auto-hiding scrollbars would otherwise flash on layout changes and race the screenshot.
			if (context.host.kind === 'headless') {
				context.addDisposable(disableScrollbarRevealOnScroll());
			}

			// Do not enable virtual time in explorer ui or flow boards, as multiple fixtures are rendered in parallel.
			const inParallelHost = context.host.kind === 'explorer-ui' || Boolean(container.closest('.ce-flow'));
			const virtualTimeEnabled = (options.virtualTime?.enabled ?? true) && !inParallelHost;
			// Detect disposable leaks the same way unit tests do (`ensureNoDisposablesAreLeakedInTestSuite`).
			// The tracker is global and therefore unsafe when fixtures render in parallel,
			// so it is only enabled when rendering a single fixture outside the explorer UI.
			const leakDetectionEnabled = true && !inParallelHost;
			if (leakDetectionEnabled && !sourceMapsInitialized) {
				// Initialize source maps before async render timeouts start, not on the first fixture error.
				void new Error().stack;
				sourceMapsInitialized = true;
			}
			// Warm up the `ModifierKeyEmitter` singleton before the leak tracker
			// starts so its long-lived `DisposableStore` (created on first
			// `MenuEntryActionViewItem.render`) doesn't show up as a leak in
			// the first fixture that uses a menu toolbar.
			if (leakDetectionEnabled) {
				ModifierKeyEmitter.getInstance();
			}
			const tracker = leakDetectionEnabled ? new DisposableTracker() : undefined;
			if (tracker) {
				setDisposableTracker(tracker);
			}

			// Virtual time infrastructure lives across the whole fixture
			// lifetime (render + dispose). This lets us advance virtual time
			// during dispose to drain async cleanup work (e.g. `Promise.race`
			// guards behind `timeout(1000)` that hold references until they
			// settle) before the leak tracker checks for undisposed objects.
			//
			// Seed the clock with a fixed wall-clock time so any code under
			// test that reads `Date.now()` / `new Date()` produces the same
			// values run after run. Real time would otherwise leak in
			// through this seed and make screenshots that include
			// time-derived labels (e.g. "1 hour ago", "Today") drift
			// across days, hour boundaries, and DST changes.
			const clock = new VirtualClock(new Date('2026-05-14T12:00:00Z').getTime());
			const p = new VirtualTimeProcessor(
				clock,
				drainMicrotasksEmbedding(realTimeApi),
				realTimeApi,
				{ defaultMaxEvents: 100 },
			);
			const virtualTimeApi = createVirtualTimeApi(clock, { fakeRequestAnimationFrame: true });
			const teardownDrainMs = options.virtualTime?.teardownDrainMs ?? 1100;
			// Installed while the render is pending. A render that outlives the explorer's
			// timeout must not keep its virtual clock global, or the explorer's dispose and the
			// next fixture would schedule work on a clock that nothing advances.
			let renderTimeApi: IDisposable | undefined;
			const uninstallRenderTimeApi = () => {
				renderTimeApi?.dispose();
				renderTimeApi = undefined;
			};

			// Single async dispose orchestrates teardown order:
			//   1. dispose user disposables (synchronous part)
			//   2. drain virtual time (so timers scheduled during dispose
			//      — like `Promise.race([..., timeout(1000)])` — settle and
			//      release their captured references)
			//   3. tear down virtual time (uninstall global API, dispose `p`)
			//   4. stop tracker and check for leaks
			// All on one disposable so the steps run in order.
			context.addDisposable({
				dispose: async () => {
					// Re-push virtual time so any `setTimeout`/`setInterval`
					// calls made by `dispose()` of fixture-owned objects
					// land in `p` and can be drained below. Render unpushes
					// virtual time when it completes (so screenshot capture
					// etc. can use real timers), so we have to push again.
					uninstallRenderTimeApi();
					let teardownTimeApi: IDisposable | undefined;
					if (virtualTimeEnabled) {
						teardownTimeApi = pushGlobalTimeApi(virtualTimeApi);
					}

					try {
						disposableStore.dispose();
					} catch (e) {
						console.error(`[ComponentFixture] error disposing fixture: ${e instanceof Error ? e.stack : e}`);
					}

					if (virtualTimeEnabled) {
						try {
							await p.run({
								until: untilTime(clock.now + teardownDrainMs),
								maxEvents: 1000,
							});
						} catch (e) {
							console.error(`[ComponentFixture] error draining virtual time during teardown: ${e instanceof Error ? e.stack : e}`);
						}
					}

					teardownTimeApi?.dispose();
					p.dispose();

					if (tracker) {
						setDisposableTracker(null);
						const result = tracker.computeLeakingDisposables();
						if (result) {
							throw new Error(`There are ${result.leaks.length} undisposed disposables!${result.details}`);
						}
					}
				},
			});

			async function actualRender() {
				const [fileIconTheme] = await Promise.all([
					setupTheme(container, theme, options.fileIconTheme, fixtureHost),
					ensureThemeLoaded(darkTheme),
				]);
				await registerFixtureSyntaxHighlighting(disposableStore, fixtureHost, darkTheme, theme);

				const stylesheetOrderOverride = disposableStore.add(new MutableDisposable<IDisposable>());
				const onDidChangeEnableAnimations = disposableStore.add(new Emitter<boolean>());
				const updateStylesheetOrder = (input: unknown) => {
					const option = getReverseStylesheetsOption(input);
					stylesheetOrderOverride.clear();
					if (option !== false) {
						stylesheetOrderOverride.value = overrideStylesheetOrder(option);
					}
				};
				context.watchInput('reverseStylesheets', (_value, input) => updateStylesheetOrder(input));
				context.watchInput('reverseStylesheetsRange', (_value, input) => updateStylesheetOrder(input));
				context.watchInput('enableAnimations', value => {
					const enabled = value === true;
					container.classList.toggle('disable-animations', !enabled);
					onDidChangeEnableAnimations.fire(enabled);
				});

				if (virtualTimeEnabled) {
					renderTimeApi = pushGlobalTimeApi(virtualTimeApi);

					disposableStore.add(installFakeRunWhenIdle((_targetWindow, callback, _timeout?) => {
						const stackTrace = new Error();
						const trace = TraceContext.instance.currentTrace().child('runWhenIdle', stackTrace);
						return clock.schedule({
							time: clock.now,
							run: () => {
								const deadline: IdleDeadline = {
									didTimeout: true,
									timeRemaining: () => 50,
								};
								callback(deadline);
							},
							source: {
								toString() { return 'runWhenIdle'; },
								get stackTrace() { return stackTrace.stack; },
							},
							trace,
						});
					}));
				}

				try {
					const disposableStackStore = disposableStore.add(new DisposableStackStore());
					const result = options.render({
						container,
						disposableStore,
						disposableStackStore,
						theme,
						fileIconTheme,
						input: context.input,
						overrideFocus: input.overrideFocus,
						isInteractive: context.host.kind !== 'headless',
						onDidChangeEnableAnimations: onDidChangeEnableAnimations.event,
						focus: target => applyFixtureFocus(input.overrideFocus, target),
					});

					const p2 = virtualTimeEnabled
						? p.run({
							until: untilTime(clock.now + (options.virtualTime?.durationMs ?? 1000)),
							maxEvents: 200,
						})
						: Promise.resolve();

					await Promise.all([
						result instanceof Promise ? result : Promise.resolve(),
						p2,
					]);
				} catch (e) {
					if (virtualTimeEnabled && p.history.length > 0) {
						const startTime = p.history[0].time;
						const history = buildHistoryFromTasks(p.history, startTime);
						console.error(`[ComponentFixture] ${themeLabel} virtual-time history (${p.history.length} tasks):\n${renderSwimlanes(history)}`);
					}
					throw e;
				} finally {
					// Unpush virtual time so the post-render flow (screenshot
					// capture, stability checks, …) runs with real timers.
					uninstallRenderTimeApi();
				}
			}

			// Every render gets its own trace root so that any diagnostics
			// output by the scheduler / processor shows exactly which fixture
			// caused each queued or historical timer, plus the full chain of
			// setTimeout/rAF calls that led to it.
			const fixtureRoot = createTraceRoot(`render#${++fixtureRenderCounter}(${themeLabel})`);

			const deferPaint = options.deferPaint === true && context.host.kind === 'headless';
			const originalOpacity = fixtureHost.style.opacity;
			if (deferPaint) {
				fixtureHost.style.opacity = '0';
			}
			try {
				await TraceContext.instance.runAsHandler(fixtureRoot, actualRender, {
					// Trace-reset escapes virtual time so it actually fires.
					afterMicrotaskClosure: cb => nextMacrotask(realTimeApi, cb),
				});
			} finally {
				if (deferPaint) {
					fixtureHost.style.opacity = originalOpacity;
				}
			}

			if (input.outputTimeTrace && virtualTimeEnabled && p.history.length > 0) {
				const startTime = p.history[0].time;
				const history = buildHistoryFromTasks(p.history, startTime);
				return { output: renderSwimlanes(history) };
			}

			// The order-dependency bisection driver asks for the list of bundled
			// stylesheet documents so it can name a conflicting document by index
			// without itself parsing the bundle. Keeping this knowledge in the
			// runtime means the driver only deals in indices and image hashes.
			if (input.outputStylesheetFiles) {
				return { output: { stylesheetFiles: await getStylesheetDocumentFiles() } };
			}
			return undefined;
		},
	});

	const labels = resolveLabels(options.labels);
	const baseFixtures = Object.fromEntries((options.themes ?? ['dark', 'light']).map(theme => {
		const themeVariant = theme === 'dark' ? darkThemeVariant : lightThemeVariant;
		return [themeVariant.label, createFixture(themeVariant)];
	}));
	const additionalFixtures = Object.fromEntries((options.additionalThemes ?? []).map(additionalTheme => {
		const themeVariant = additionalThemeVariants[additionalTheme];
		return [themeVariant.label, createFixture(themeVariant)];
	}));
	return defineFixtureVariants(labels.length > 0 ? { labels } : {}, {
		...baseFixtures,
		...additionalFixtures,
	});
}

interface ThemedFixtureGroupOptions {
	readonly path?: string;
	readonly labels?: ThemedFixtureGroupLabels;
}

type ThemedFixtureGroupFixtures = Record<string, ThemedFixtures | ReturnType<typeof defineFixtureGroup> | FlowExport>;

/**
 * Creates a nested fixture group from themed fixtures.
 * E.g., { MergeEditor: { Dark: ..., Light: ... } } becomes a nested group: MergeEditor > Dark/Light
 */
export function defineThemedFixtureGroup(options: ThemedFixtureGroupOptions, fixtures: ThemedFixtureGroupFixtures): ReturnType<typeof defineFixtureGroup>;
export function defineThemedFixtureGroup(fixtures: ThemedFixtureGroupFixtures): ReturnType<typeof defineFixtureGroup>;
export function defineThemedFixtureGroup(optionsOrFixtures: ThemedFixtureGroupOptions | ThemedFixtureGroupFixtures, fixtures?: ThemedFixtureGroupFixtures): ReturnType<typeof defineFixtureGroup> {
	if (fixtures) {
		const options = optionsOrFixtures as ThemedFixtureGroupOptions;
		return defineFixtureGroup({
			labels: resolveLabels(options.labels),
			path: options.path,
		}, fixtures as ThemedFixtureGroupFixtures);
	}
	return defineFixtureGroup(optionsOrFixtures as ThemedFixtureGroupFixtures);
}
