/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatViewPane.css';
import { $, addDisposableListener, append, clearNode, EventHelper, EventType, getActiveElement, getWindow, isAncestor, isAncestorOfActiveElement, setVisibility } from '../../../../../../base/browser/dom.js';
import { StandardMouseEvent } from '../../../../../../base/browser/mouseEvent.js';
import { IActionViewItem } from '../../../../../../base/browser/ui/actionbar/actionbar.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { IDropdownMenuActionViewItemOptions } from '../../../../../../base/browser/ui/dropdown/dropdownActionViewItem.js';
import { Orientation, Sash } from '../../../../../../base/browser/ui/sash/sash.js';
import { DomScrollableElement } from '../../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { IAction } from '../../../../../../base/common/actions.js';
import { cancelOnDispose, CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { isCancellationError, onUnexpectedError } from '../../../../../../base/common/errors.js';
import { Event } from '../../../../../../base/common/event.js';
import { MutableDisposable, toDisposable, DisposableStore, IDisposable } from '../../../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../../../base/common/map.js';
import { MarshalledId } from '../../../../../../base/common/marshallingIds.js';
import { autorun, derived, IObservable, IReader, observableFromEvent, observableSignal, observableValue, runOnChange } from '../../../../../../base/common/observable.js';
import { getComparisonKey, isEqual } from '../../../../../../base/common/resources.js';
import { ScrollbarVisibility } from '../../../../../../base/common/scrollable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { ChatCustomizationsActionViewItem, ChatCustomizationsHover } from '../../aiCustomization/chatCustomizationsHover.js';
import { MenuWorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import { MenuId, MenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { defaultButtonStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import { editorBackground } from '../../../../../../platform/theme/common/colorRegistry.js';
import { ChatViewTitleControl } from './chatViewTitleControl.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { isDark } from '../../../../../../platform/theme/common/theme.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { IViewPaneOptions, ViewPane } from '../../../../../browser/parts/views/viewPane.js';
import { Memento } from '../../../../../common/memento.js';
import { SIDE_BAR_FOREGROUND } from '../../../../../common/theme.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../../common/views.js';
import { ILifecycleService, StartupKind } from '../../../../../services/lifecycle/common/lifecycle.js';
import { IChatViewTitleActionContext } from '../../../common/actions/chatActions.js';
import { IChatAgentService } from '../../../common/participants/chatAgents.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { IChatModel, IChatModelInputState } from '../../../common/model/chatModel.js';
import { CHAT_PROVIDER_ID } from '../../../common/participants/chatParticipantContribTypes.js';
import { IChatModelReference, IChatService } from '../../../common/chatService/chatService.js';
import { IChatSessionsService, localChatSessionType, ResolvedChatSessionsExtensionPoint } from '../../../common/chatSessionsService.js';
import { AICustomizationManagementCommands, IAICustomizationWorkspaceService } from '../../../common/aiCustomizationWorkspaceService.js';
import { IChatOpen, IChatOpenDiagnosticsService } from '../../../common/chatOpenDiagnosticsService.js';
import { LocalChatSessionUri, getChatSessionType, getNewChatSessionResource, isUntitledChatSession } from '../../../common/model/chatUri.js';
import { ChatAgentLocation, ChatConfiguration, ChatModeKind, getDefaultNewChatSessionType, getDefaultNewChatSessionTypeAndReasonFromServices, getLocalFallbackSessionTypeSelectionReason, isLocalAgentHostSessionTypeDisabledByPolicy, getLocalChatFallbackRefusal, SessionTypeSelectionReason } from '../../../common/constants.js';
import { AgentSessionsControl } from '../../agentSessions/agentSessionsControl.js';
import { ACTION_ID_NEW_CHAT } from '../../actions/chatActions.js';
import { ChatWidget, layoutChatWidgetForInputHeight } from '../../widget/chatWidget.js';
import { ChatViewWelcomeController, IViewWelcomeDelegate } from '../../viewsWelcome/chatViewWelcomeController.js';
import { IChatViewsWelcomeDescriptor } from '../../viewsWelcome/chatViewsWelcome.js';
import { IWorkbenchLayoutService, LayoutSettings, Position } from '../../../../../services/layout/browser/layoutService.js';
import { AgentSessionsViewerOrientation, AgentSessionsViewerPosition } from '../../agentSessions/agentSessions.js';
import { IChatViewSessionsListControl } from './chatViewSessionsList.js';
import { IProgressService } from '../../../../../../platform/progress/common/progress.js';
import { CHAT_WIDGET_VIEW_STATE_CACHE_LIMIT, ChatViewId, IChatWidgetService, IChatWidgetViewModelChangeEvent, IChatWidgetViewState, setModelPreservingInputTypedWhileLoading } from '../../chat.js';
import { IChatViewHostNewChatOptions, IChatViewHostService, IChatViewHostShownSession, IChatViewNewChatComposer, ChatViewNewChatComposerDescriptor, IChatViewNewChatTarget } from '../../chatViewHost.js';
import { IActivityService, ProgressBadge } from '../../../../../services/activity/common/activity.js';
import { DeferredPromise, disposableTimeout, raceCancellation, RunOnceScheduler } from '../../../../../../base/common/async.js';
import { AgentSessionsFilter, AgentSessionsGrouping } from '../../agentSessions/agentSessionsFilter.js';
import { AgentSessionsWorktreeOpener } from '../../agentSessions/agentSessionsWorktreeOpener.js';
import { AgentSessionsListDelegate } from '../../agentSessions/agentSessionsViewer.js';
import { IAgentSessionsService } from '../../agentSessions/agentSessionsService.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { requiresCopilotAgentHost, IManagedSettingsService } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { IAccountPolicyGateService, whenAccountPolicySettled } from '../../../../../services/policies/common/accountPolicyService.js';
import { AgentHostSessionInputPills } from '../../agentSessions/agentHost/agentHostSessionInputPills.js';
import { IAgentHostUntitledProvisionalSessionService } from '../../agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { HoverPosition } from '../../../../../../base/browser/ui/hover/hoverWidget.js';
import { IAgentSession } from '../../agentSessions/agentSessionsModel.js';
import { ChatEntitlementContextKeys, IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { toErrorMessage } from '../../../../../../base/common/errorMessage.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { IMicCaptureService } from '../../voiceClient/micCaptureService.js';
import { ITtsPlaybackService } from '../../voiceClient/ttsPlaybackService.js';
import { IVoiceSessionController } from '../../voiceClient/voiceSessionController.js';
import { IVoiceInputModeService, SimulatedVoiceState } from '../../voiceInputMode/voiceInputMode.js';
import { readVoiceGlowIntensity, resolveVoiceGlowColors, shouldRenderVoiceInputGlow } from '../../voiceClient/voiceGlow.js';
import { createVoiceGlowController } from '../../voiceClient/voiceGlowController.js';
import { acceptVoiceInput } from '../../voiceClient/voiceInputUtils.js';
import { IVoiceModelSelectionResult, resolveVoiceModel } from '../../voiceClient/voiceToolDispatchService.js';
import { IAgentTitleBarStatusService } from '../../agentSessions/experiments/agentTitleBarStatusService.js';
import { IVoicePlaybackService } from '../../../common/voicePlaybackService.js';
import { VOICE_AGENT_PROGRESS_SETTING } from '../../../common/voiceClient/voiceClientService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { ILocalChatAvailabilityService } from '../../../common/localChatAvailability.js';

interface IChatViewPaneState extends Partial<IChatModelInputState> {
	/**
	 * @deprecated This is kept around to support old view states. However it should not be set on new states and `sessionResource` should be used instead.
	 */
	sessionId?: string;
	sessionResource?: URI;

	sessionsSidebarWidth?: number;
}

interface IChatSessionAcquisitionResult {
	modelRef: IChatModelReference | undefined;
	localFallbackSelectionReason?: SessionTypeSelectionReason;
}

type ChatViewPaneOpenedClassification = {
	owner: 'sbatten';
	comment: 'Event fired when the chat view pane is opened';
};

type ChatViewSessionsLayout = {
	configuredOrientation: 'stacked' | 'sideBySide';
	effectiveOrientation: 'stacked' | 'sideBySide';
	sessionsVisible: boolean;
	sessionsEnabled: boolean;
	position: 'left' | 'right';
	chatViewLocation: 'auxiliaryBar' | 'sidebar' | 'panel';
	chatViewMaximized: boolean;
};

type ChatViewSessionsLayoutEvent = ChatViewSessionsLayout & {
	reason: 'initial' | 'orientationChanged' | 'visibilityChanged';
};

type ChatViewSessionsLayoutClassification = {
	configuredOrientation: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The configured orientation of the sessions list (`chat.viewSessions.orientation`): stacked or sideBySide.' };
	effectiveOrientation: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The orientation of the sessions list actually in use, which falls back to stacked when the chat view is too narrow for side by side.' };
	sessionsVisible: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the sessions list is shown in the chat view.' };
	sessionsEnabled: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the sessions list is enabled in the chat view (`chat.viewSessions.enabled`).' };
	position: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Which side of the chat the side by side sessions list is on: left or right.' };
	chatViewLocation: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Where the chat view is located: auxiliaryBar, sidebar or panel.' };
	chatViewMaximized: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the chat view is in the secondary side bar and the secondary side bar is maximized.' };
	reason: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Why the layout is reported: initial (first time the chat view is shown in the window), orientationChanged or visibilityChanged.' };
	owner: 'sandy081';
	comment: 'Reports the layout of the sessions list in the chat view, to measure how the sessions list in the chat view is used.';
};

export class ChatViewPane extends ViewPane implements IViewWelcomeDelegate {

	private readonly memento: Memento<IChatViewPaneState>;
	private readonly viewState: IChatViewPaneState;

	private viewPaneContainer: HTMLElement | undefined;
	private readonly chatViewLocationContext: IContextKey<ViewContainerLocation>;

	private lastDimensions: { height: number; width: number } | undefined;
	private readonly lastDimensionsPerOrientation: Map<AgentSessionsViewerOrientation, { height: number; width: number }> = new Map();

	private welcomeController: ChatViewWelcomeController | undefined;

	private restoringSession: Promise<void> | undefined;
	private readonly loadSessionCts = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly _openDiagnostics = this._register(new MutableDisposable<IChatOpen>());
	private readonly _applyModelCts = this._register(new MutableDisposable<CancellationTokenSource>());
	/** While > 0 the sessions list is suppressed so a session transition's transiently-empty widget does not reveal it (see {@link beginSessionsListSuppression}). */
	private _sessionsListSuppressionCount = 0;
	private readonly modelRef = this._register(new MutableDisposable<IChatModelReference>());
	private readonly widgetViewStates = new LRUCache<string, IChatWidgetViewState>(CHAT_WIDGET_VIEW_STATE_CACHE_LIMIT);

	private readonly activityBadge = this._register(new MutableDisposable());
	private readonly _currentSessionResource = observableValue<URI | undefined>(this, undefined);
	/** Why the view sets the chat it shows, while it sets it: it restores the chat it last showed, or the user brought one up. */
	private _showReason: IChatViewHostShownSession['reason'] = 'open';
	private readonly _shownSession = observableValue<IChatViewHostShownSession | undefined>(this, undefined);
	/** How often it reported the chat it shows ({@link shownSession}): whether a load reported its chat itself. */
	private _shownReports = 0;
	/** The chat the view shows, and whether it shows it as the user brought it up or as it restored it. */
	readonly shownSession: IObservable<IChatViewHostShownSession | undefined> = this._shownSession;
	private readonly customizationMigrationsAvailable = observableValue(this, false);
	/**
	 * Session resource of the last-focused chat widget, or this pane's own
	 * session when no chat widget is focused. Used to bind the voice glow /
	 * transcript to the single input voice targets, so with several chat inputs
	 * open (e.g. this pane plus a chat editor) only the focused one lights up.
	 */
	private _focusedSessionResource!: IObservable<URI | undefined>;

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService2: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IStorageService private readonly storageService: IStorageService,
		@IChatService private readonly chatService: IChatService,
		@IChatAgentService private readonly chatAgentService: IChatAgentService,
		@ILogService private readonly logService: ILogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IChatSessionsService private readonly chatSessionsService: IChatSessionsService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IProgressService private readonly progressService: IProgressService,
		@IAgentSessionsService private readonly agentSessionsService: IAgentSessionsService,
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
		@ICommandService private readonly commandService: ICommandService,
		@IActivityService private readonly activityService: IActivityService,
		@IHostService private readonly hostService: IHostService,
		@IChatViewHostService private readonly chatViewHostService: IChatViewHostService,
		@IMicCaptureService private readonly micCaptureService: IMicCaptureService,
		@ITtsPlaybackService private readonly ttsPlaybackService: ITtsPlaybackService,
		@IVoiceSessionController private readonly voiceSessionController: IVoiceSessionController,
		@IVoiceInputModeService private readonly voiceInputModeService: IVoiceInputModeService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@IAgentTitleBarStatusService _agentTitleBarStatusService: IAgentTitleBarStatusService,
		@IVoicePlaybackService _voicePlaybackService: IVoicePlaybackService,
		@IWorkbenchEnvironmentService _workbenchEnvironmentService: IWorkbenchEnvironmentService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IAgentHostEnablementService private readonly agentHostEnablementService: IAgentHostEnablementService,
		@ILocalChatAvailabilityService private readonly localChatAvailabilityService: ILocalChatAvailabilityService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IAICustomizationWorkspaceService private readonly aiCustomizationWorkspaceService: IAICustomizationWorkspaceService,
		@IManagedSettingsService private readonly managedSettingsService: IManagedSettingsService,
		@IAccountPolicyGateService private readonly accountPolicyGateService: IAccountPolicyGateService,
		@IChatOpenDiagnosticsService private readonly chatOpenDiagnosticsService: IChatOpenDiagnosticsService,
		@IAgentHostUntitledProvisionalSessionService private readonly provisionalSessionService: IAgentHostUntitledProvisionalSessionService,
	) {
		super(options, keybindingService2, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
		this.element.classList.add('chat-viewpane-container');

		// View state for the ViewPane is currently global per-provider basically,
		// but some other strictly per-model state will require a separate memento.
		this.memento = new Memento(`interactive-session-view-${CHAT_PROVIDER_ID}`, this.storageService);
		this.viewState = this.memento.getMemento(StorageScope.WORKSPACE, StorageTarget.MACHINE);
		if (
			lifecycleService.startupKind !== StartupKind.ReloadedWindow &&
			this.configurationService.getValue<boolean>(ChatConfiguration.RestoreLastPanelSession) === false
		) {
			// clear persisted session on fresh start
			this.viewState.sessionId = undefined;
			this.viewState.sessionResource = undefined;
		}
		this.sessionsViewerVisible = false; // will be updated from layout code
		this.sessionsViewerSidebarWidth = Math.max(ChatViewPane.SESSIONS_SIDEBAR_MIN_WIDTH, this.viewState.sessionsSidebarWidth ?? ChatViewPane.SESSIONS_SIDEBAR_DEFAULT_WIDTH);

		// Contextkeys
		this.chatViewLocationContext = ChatContextKeys.panelLocation.bindTo(contextKeyService);
		this.sessionsViewerOrientationContext = ChatContextKeys.agentSessionsViewerOrientation.bindTo(contextKeyService);
		this.sessionsViewerPositionContext = ChatContextKeys.agentSessionsViewerPosition.bindTo(contextKeyService);
		this.sessionsViewerVisibilityContext = ChatContextKeys.agentSessionsViewerVisible.bindTo(contextKeyService);

		this.updateContextKeys();

		// Tracks the session of the last-focused chat widget so the voice UI can
		// bind to exactly one input even when several are open.
		this._focusedSessionResource = observableFromEvent(this,
			this.chatWidgetService.onDidChangeFocusedSession,
			() => this.chatWidgetService.lastFocusedWidget?.viewModel?.sessionResource);

		this.registerListeners();
	}

	private updateContextKeys(): void {
		const { position, location } = this.getViewPositionAndLocation();

		this.chatViewLocationContext.set(location ?? ViewContainerLocation.AuxiliaryBar);
		this.sessionsViewerOrientationContext.set(this.sessionsViewerOrientation);
		this.sessionsViewerPositionContext.set(position === Position.RIGHT ? AgentSessionsViewerPosition.Right : AgentSessionsViewerPosition.Left);
	}

	private getViewPositionAndLocation(): { position: Position; location: ViewContainerLocation } {
		const viewLocation = this.viewDescriptorService.getViewLocationById(this.id);
		const sideBarPosition = this.layoutService.getSideBarPosition();
		const panelPosition = this.layoutService.getPanelPosition();

		let sideSessionsOnRightPosition: boolean;
		switch (viewLocation) {
			case ViewContainerLocation.Sidebar:
				sideSessionsOnRightPosition = sideBarPosition === Position.RIGHT;
				break;
			case ViewContainerLocation.Panel:
				sideSessionsOnRightPosition = panelPosition !== Position.LEFT;
				break;
			default:
				sideSessionsOnRightPosition = sideBarPosition === Position.LEFT;
				break;
		}

		return {
			position: sideSessionsOnRightPosition ? Position.RIGHT : Position.LEFT,
			location: viewLocation ?? ViewContainerLocation.AuxiliaryBar,
		};
	}

	private getSessionHoverPosition() {
		const viewLocation = this.viewDescriptorService.getViewLocationById(this.id);
		const sideBarPosition = this.layoutService.getSideBarPosition();

		if (this.sessionsViewerOrientation === AgentSessionsViewerOrientation.SideBySide) {
			return viewLocation === ViewContainerLocation.Sidebar && sideBarPosition === Position.RIGHT ? HoverPosition.LEFT : HoverPosition.RIGHT;
		}

		return {
			[Position.LEFT]: HoverPosition.RIGHT,
			[Position.RIGHT]: HoverPosition.LEFT,
			[Position.TOP]: HoverPosition.BELOW,
			[Position.BOTTOM]: HoverPosition.ABOVE
		}[viewLocation === ViewContainerLocation.Panel ? this.layoutService.getPanelPosition() : sideBarPosition];
	}

	private updateViewPaneClasses(fromEvent: boolean): void {
		const activityBarLocationDefault = this.configurationService.getValue<string>(LayoutSettings.ACTIVITY_BAR_LOCATION) === 'default';
		this.viewPaneContainer?.classList.toggle('activity-bar-location-default', activityBarLocationDefault);
		this.viewPaneContainer?.classList.toggle('activity-bar-location-other', !activityBarLocationDefault);

		const { position, location } = this.getViewPositionAndLocation();

		this.viewPaneContainer?.classList.toggle('chat-view-location-auxiliarybar', location === ViewContainerLocation.AuxiliaryBar);
		this.viewPaneContainer?.classList.toggle('chat-view-location-sidebar', location === ViewContainerLocation.Sidebar);
		this.viewPaneContainer?.classList.toggle('chat-view-location-panel', location === ViewContainerLocation.Panel);

		this.viewPaneContainer?.classList.toggle('chat-view-position-left', position === Position.LEFT);
		this.viewPaneContainer?.classList.toggle('chat-view-position-right', position === Position.RIGHT);

		if (fromEvent) {
			this.relayout();
		}
	}

	private registerListeners(): void {

		// Agent changes
		this._register(this.chatAgentService.onDidChangeAgents(() => this.onDidChangeAgents()));

		// Session changes
		this._register(this.chatSessionsService.onDidCommitSession(async (e) => {
			if (!this.modelRef.value) {
				return;
			}

			if (!isEqual(e.original, this.modelRef.value.object.sessionResource)) {
				return;
			}

			const modelRef = await this.chatService.acquireOrLoadSession(e.committed, ChatAgentLocation.Chat, CancellationToken.None, 'ChatViewPane#onDidCommitSession');
			// The chat the first request made: a session the user did not pick
			await this.showModel(CancellationToken.None, modelRef, undefined, undefined, undefined, undefined, 'commit');
		}));

		// Layout changes
		this._register(Event.any(
			Event.filter(this.configurationService.onDidChangeConfiguration, e => e.affectsConfiguration('workbench.sideBar.location')),
			this.layoutService.onDidChangePanelPosition,
			this.layoutService.onDidChangePartVisibility,
			Event.filter(this.viewDescriptorService.onDidChangeContainerLocation, e => e.viewContainer === this.viewDescriptorService.getViewContainerByViewId(this.id))
		)(() => {
			this.updateContextKeys();
			this.updateViewPaneClasses(true /* layout here */);
		}));
		this._register(Event.filter(this.viewDescriptorService.onDidChangeContainerLocation, e => e.viewContainer === this.viewDescriptorService.getViewContainerByViewId(this.id))(() => this.updateActions()));

		// Settings changes
		this._register(Event.filter(this.configurationService.onDidChangeConfiguration, e => {
			return e.affectsConfiguration(LayoutSettings.ACTIVITY_BAR_LOCATION);
		})(() => this.updateViewPaneClasses(true)));

		this.registerSessionsListTitle();
	}

	/** The title follows the list that is or is to be provided, also while the body is not rendered, such as of a view restored collapsed. */
	private registerSessionsListTitle(): void {
		this._register(autorun(reader => this.setSessionsListTitleActive(!!(this.chatViewHostService.sessionsList.read(reader) ?? this.chatViewHostService.sessionsListExpected.read(reader)))));
	}

	private onDidChangeAgents(): void {
		if (this.chatAgentService.getDefaultAgent(ChatAgentLocation.Chat)) {
			// A chat that loads, such as one that another window opens here as this window starts, supersedes restoring the chat
			// the view showed last: its widget shows no chat while it waits for the chat's provider, whose agents change meanwhile
			if (!this._widget?.viewModel && !this.restoringSession && this._loadingSessionCount === 0) {
				this._applyModelCts.value?.cancel();
				const cts = this._applyModelCts.value = new CancellationTokenSource();
				this.restoringSession =
					this.acquireTransferredOrPersistedSession(cts.token, 'ChatViewPane#onDidChangeAgents').then(async session => {
						if (!this._widget || cts.token.isCancellationRequested) {
							session.modelRef?.dispose();
							return; // renderBody has not been called yet
						}

						// The widget may be hidden at this point, because welcome views were allowed. Use setVisible to
						// avoid doing a render while the widget is hidden. This is changing the condition in `shouldShowWelcome`
						// so it should fire onDidChangeViewWelcomeState.
						const wasVisible = this._widget.visible;
						try {
							this._widget.setVisible(false);

							await this.showModel(cts.token, session.modelRef, true, !session.modelRef, undefined, session.localFallbackSelectionReason, 'restore');
						} finally {
							this._widget.setVisible(wasVisible);
						}
					}).catch(error => {
						if (!isCancellationError(error)) {
							this.logService.error('ChatViewPane#onDidChangeAgents failed', error);
						}
					});

				const restoringSession = this.restoringSession;
				restoringSession.finally(() => {
					if (this.restoringSession === restoringSession) {
						this.restoringSession = undefined;
						this.sessionsLayoutScheduler?.schedule();
					}
				});
			}
		}

		this._onDidChangeViewWelcomeState.fire();
	}

	private getTransferredOrPersistedSessionInfo(): URI | undefined {
		if (this.chatService.transferredSessionResource) {
			return this.chatService.transferredSessionResource;
		}

		if (this.viewState.sessionResource) {
			return this.viewState.sessionResource;
		}

		return this.viewState.sessionId ? LocalChatSessionUri.forSession(this.viewState.sessionId) : undefined;
	}

	protected override renderBody(parent: HTMLElement): void {
		super.renderBody(parent);

		this.telemetryService.publicLog2<{}, ChatViewPaneOpenedClassification>('chatViewPaneOpened');

		this.viewPaneContainer = parent;
		this.viewPaneContainer.classList.add('chat-viewpane');
		this.updateViewPaneClasses(false);

		// Controls wrapper — sessions + chat live inside here
		const controlsWrapper = append(parent, $('.voice-agent-controls-wrapper'));
		this.createControls(controlsWrapper);

		// Voice bar — hidden by default, voice is activated via mic button in toolbar.
		// The widget is still created for PTT keybinding support and session binding.
		this._voiceBarContainer = $('.voice-agent-bar-host');
		this._voiceBarContainer.style.display = 'none';
		this._updateVoiceBar(this._voiceBarContainer);

		// Transcript overlay — shown inside the input container when voice is active
		const inputContainerEl = this._widget.inputPart.inputContainerElement;
		if (inputContainerEl) {
			this._setupVoiceTranscriptOverlay(inputContainerEl);
		}

		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('agents.voice.enabled')) {
				this._updateVoiceBar(this._voiceBarContainer!);
			}
		}));

		this.setupContextMenu(parent);

		this.applyModel();
	}

	private createControls(parent: HTMLElement): void {

		// Sessions Control
		this.createSessionsControl(parent);

		// Welcome Control (used to show chat specific extension provided welcome views via `chatViewsWelcome` contribution point)
		const welcomeController = this.welcomeController = this._register(this.instantiationService.createInstance(ChatViewWelcomeController, parent, this, ChatAgentLocation.Chat));

		// Chat Control
		const chatWidget = this.createChatControl(parent);

		// Controls Listeners
		this.registerControlsListeners(chatWidget, welcomeController);

		// Update sessions control visibility when all controls are created
		this.updateSessionsControlVisibility();
	}

	//#region Voice Agent Bar

	private _voiceBarContainer: HTMLElement | undefined;
	private readonly _voiceBarDisposables = this._register(new DisposableStore());

	private _updateVoiceBar(container: HTMLElement): void {
		this._voiceBarDisposables.clear();
		container.replaceChildren();

		// Always keep the container hidden — voice UI is now the mic toolbar
		// button + transcript overlay. We still register the command bridges
		// needed by VoiceSessionController.
		container.style.display = 'none';

		if (this.configurationService.getValue<boolean>('agents.voice.enabled')) {
			// Voice command bridge — lets the VoiceSessionController reach into the chat widget
			this._voiceBarDisposables.add(CommandsRegistry.registerCommand('_chat.voice.acceptInput', (_accessor, text: string, expectedSessionId?: string) => {
				const widget = this._getVoiceSubmissionWidget(expectedSessionId);
				if (expectedSessionId && widget?.viewModel?.sessionResource.toString() !== expectedSessionId) {
					return false;
				}
				return acceptVoiceInput(widget, text, this.configurationService.getValue<boolean>(VOICE_AGENT_PROGRESS_SETTING) === true);
			}));
			this._voiceBarDisposables.add(CommandsRegistry.registerCommand('_chat.voice.switchToSession', async (_accessor, resourceStr: string): Promise<boolean> => {
				if (!resourceStr) {
					return false;
				}
				try {
					const resource = URI.parse(resourceStr);
					this.viewState.sessionResource = resource;
					this.applyModel();
					await this.restoringSession;
					const restoredResource = this._widget?.viewModel?.sessionResource;
					return !!restoredResource && isEqual(restoredResource, resource);
				} catch {
					return false;
				}
			}));
			this._voiceBarDisposables.add(CommandsRegistry.registerCommand('_chat.voice.getCurrentSession', (_accessor): string | undefined => {
				return this._getVoiceSubmissionWidget()?.viewModel?.sessionResource?.toString();
			}));
			this._voiceBarDisposables.add(CommandsRegistry.registerCommand('_chat.voice.selectModel', (_accessor, requestedModel: string): IVoiceModelSelectionResult => {
				const widget = this._getVoiceActionWidget();
				if (!widget) {
					return { ok: false, reason: 'no_input' };
				}
				const resolved = resolveVoiceModel(widget.inputPart.availableLanguageModels, requestedModel);
				if (!resolved.ok || !resolved.identifier) {
					return resolved;
				}
				return widget.inputPart.switchModelByIdentifier(resolved.identifier, true, true)
					? resolved
					: { ok: false, reason: 'selection_failed', available_models: resolved.available_models };
			}));
		}
	}

	private _getVoiceSubmissionWidget(expectedSessionId?: string) {
		if (expectedSessionId) {
			return this.chatWidgetService.getWidgetBySessionResource(URI.parse(expectedSessionId));
		}
		const focusedWidget = this.chatWidgetService.lastFocusedWidget;
		return focusedWidget?.hasInputFocus() ? focusedWidget : this._widget;
	}

	private _getVoiceActionWidget() {
		const target = this._currentVoiceInputResource();
		return target ? this.chatWidgetService.getWidgetBySessionResource(target) : this._widget;
	}

	/**
	 * The single chat input voice mode is currently bound to. An explicit target
	 * session wins, otherwise the last-focused chat widget's session falls back to
	 * this pane's own session. The glow / transcript render only on
	 * the pane whose session matches this, so with several chat inputs open (e.g.
	 * this pane plus a chat editor) exactly one lights up.
	 */
	private _currentVoiceInputResource(reader?: IReader): URI | undefined {
		const target = reader ? this.voiceSessionController.targetSession.read(reader) : this.voiceSessionController.targetSession.get();
		if (target) {
			return target;
		}
		const focused = reader ? this._focusedSessionResource.read(reader) : this._focusedSessionResource.get();
		return focused ?? this._widget?.viewModel?.sessionResource;
	}

	private _setupVoiceTranscriptOverlay(inputContainerEl: HTMLElement): void {
		inputContainerEl.style.position = 'relative';
		const showTranscriptSetting = observableFromEvent(
			this,
			Event.filter(this.configurationService.onDidChangeConfiguration, e => e.affectsConfiguration('agents.voice.showTranscript')),
			() => this.configurationService.getValue<boolean>('agents.voice.showTranscript') !== false
		);
		const showLiveTranscriptSetting = observableFromEvent(
			this,
			Event.filter(this.configurationService.onDidChangeConfiguration, e => e.affectsConfiguration('agents.voice.liveTranscript')),
			() => this.configurationService.getValue<boolean>('agents.voice.liveTranscript') !== false
		);
		const inputValue = observableFromEvent(
			this,
			this._widget.inputEditor.onDidChangeModelContent,
			() => this._widget.getInput()
		);
		const transcriptOverlay = $('.voice-transcript-overlay');
		const transcriptScrollable = this._register(new DomScrollableElement(transcriptOverlay, {
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Auto,
		}));
		const transcriptOverlayNode = transcriptScrollable.getDomNode();
		transcriptOverlayNode.classList.add('voice-transcript-overlay-scrollable');
		transcriptOverlayNode.style.display = 'none';
		inputContainerEl.append(transcriptOverlayNode);

		// Dynamic audio-reactive glow animation (matches aux window behavior)
		let animFrameId: number | undefined;
		const glowDataArrayRef: { value: Uint8Array | undefined } = { value: undefined };
		const win = getWindow(inputContainerEl);
		const glowController = this._register(createVoiceGlowController(
			inputContainerEl,
			() => isDark(this.themeService.getColorTheme().type) ? 'dark' : 'light',
			() => resolveVoiceGlowColors(this.themeService.getColorTheme()),
		));
		this._register(this.themeService.onDidColorThemeChange(() => glowController.refreshTheme()));
		// Merge the real voice session with any dev/preview simulation so the walkthrough
		// commands drive the input-box glow exactly as a live session would.
		const getEffectiveVoice = () => {
			const sim: SimulatedVoiceState | undefined = this.voiceInputModeService.simulatedVoiceState.get();
			if (sim === 'idle' || sim === 'listening' || sim === 'speaking') {
				return { connected: true, voiceState: sim, simulating: true };
			}
			if (sim === 'off' || sim === 'connecting' || sim === 'dictating') {
				return { connected: false, voiceState: 'idle', simulating: true };
			}
			const voiceState = this.voiceSessionController.voiceState.get();
			return {
				connected: this.voiceSessionController.isConnected.get(),
				voiceState,
				simulating: false,
			};
		};
		const startGlowAnimation = () => {
			if (animFrameId !== undefined) { return; }
			const animate = () => {
				animFrameId = win.requestAnimationFrame(animate);
				const { connected, voiceState, simulating } = getEffectiveVoice();
				// Only glow the input of the session voice is bound to. Mirrors the
				// transcript overlay's ownership test (see below) so the glow and
				// the transcript overlay always render on the same
				// pane and never on a different split/window (#8514) or a chat
				// editor open alongside this pane. A dev/preview simulation bypasses
				// ownership so the walkthrough can light up here.
				const currentSession = this._currentSessionResource.get();
				const boundResource = this._currentVoiceInputResource();
				const isOwner = !!currentSession && !!boundResource && isEqual(currentSession, boundResource);
				const glowActive = shouldRenderVoiceInputGlow(connected, true, simulating || isOwner);

				if (!glowActive) {
					glowController.clear();
					return;
				}

				// Get audio intensity from analyser
				const analyser = this.ttsPlaybackService.analyserNode
					?? (voiceState === 'listening' && !this.voiceSessionController.isMuted.get() ? this.micCaptureService.analyserNode : null)
					?? null;
				let intensity: number;
				if (!analyser && simulating) {
					// No live audio (a simulation): synthesize a lively pulsing intensity
					// so the walkthrough glow behaves like real speech instead of sitting flat.
					const t = Date.now() / 1000;
					intensity = Math.min(1, 0.28 + 0.34 * Math.abs(Math.sin(t * 6.1)) + 0.22 * Math.abs(Math.sin(t * 11.3 + 1)));
				} else {
					intensity = readVoiceGlowIntensity(analyser, glowDataArrayRef);
				}

				glowController.render(intensity, this.accessibilityService.isMotionReduced());
			};
			animFrameId = win.requestAnimationFrame(animate);
		};
		const stopGlowAnimation = () => {
			if (animFrameId !== undefined) {
				win.cancelAnimationFrame(animFrameId);
				animFrameId = undefined;
			}
			glowController.clear();
		};
		this._register(autorun(reader => {
			const connected = this.voiceSessionController.isConnected.read(reader);
			const sim = this.voiceInputModeService.simulatedVoiceState.read(reader);
			const simGlow = sim === 'idle' || sim === 'listening' || sim === 'speaking';
			if (simGlow || (sim === undefined && connected)) {
				startGlowAnimation();
			} else {
				stopGlowAnimation();
			}
		}));
		this._register({ dispose: () => stopGlowAnimation() });

		// Voice transcript is per-session. The transcript is "owned" by the
		// session the user is dictating into (the explicit target session, or the
		// focused session when dictation began) and is only shown in that
		// session's view. Switching focus to a different session hides the
		// transcript here; switching to another existing session stops
		// transcription so it isn't misrouted there. Anything already dictated is
		// submitted to the original session; an idle hands-free turn may instead
		// follow an untitled "New Chat" session before any dictation starts.
		let listeningSession: URI | undefined;
		let ownerSession: URI | undefined;
		this._register(autorun(reader => {
			// Dev/preview: when a walkthrough is simulating, drive the overlay hint from the
			// simulated state + version so each design shows its own instruction.
			const simState = this.voiceInputModeService.simulatedVoiceState.read(reader);
			const simVersion = this.voiceInputModeService.simulatedVersion.read(reader);
			if (simState !== undefined) {
				if (simState === 'idle' && simVersion) {
					transcriptOverlayNode.style.display = '';
					transcriptOverlayNode.classList.remove('has-transcript');
					transcriptOverlay.replaceChildren();
					const hint = $('span.partial');
					switch (simVersion) {
						case 'handsFree':
							hint.textContent = localize('voiceMode.simHint.handsFree', "Hands-free \u2014 just start talking");
							break;
						case 'keyboardHold': {
							const kbLabel = this.keybindingService.lookupKeybinding('workbench.action.chat.voiceInputMode.holdToTalk')?.getLabel();
							hint.textContent = kbLabel
								? localize('voiceMode.pttHint', "Hold {0} to talk", kbLabel)
								: localize('voiceMode.simHint.keyboardHold', "Hold Space to talk");
							break;
						}
						case 'buttonHold':
							hint.textContent = localize('voiceMode.simHint.buttonHold', "Hold the button to talk, tap to turn off");
							break;
						case 'clickToggle':
							hint.textContent = localize('voiceMode.simHint.clickToggle', "Tap the button to start listening");
							break;
					}
					transcriptOverlay.append(hint);
					transcriptScrollable.scanDomNode();
				} else {
					transcriptOverlayNode.style.display = 'none';
					transcriptOverlayNode.classList.remove('has-transcript');
				}
				return;
			}

			const turns = this.voiceSessionController.transcriptTurns.read(reader);
			const connected = this.voiceSessionController.isConnected.read(reader);
			const voiceState = this.voiceSessionController.voiceState.read(reader);
			const targetSession = this.voiceSessionController.targetSession.read(reader);
			const currentSession = this._currentSessionResource.read(reader);
			const showTranscript = showTranscriptSetting.read(reader);
			const showLiveTranscript = showLiveTranscriptSetting.read(reader);
			const hasInput = inputValue.read(reader).length > 0;
			const visible = turns.filter(t => t.text.length > 0 || (t.speaker === 'user' && t.isPartial));
			const hideLiveTranscript = voiceState === 'listening' && !showLiveTranscript;

			if (!connected) {
				listeningSession = undefined;
				ownerSession = undefined;
				transcriptOverlayNode.style.display = 'none';
				transcriptOverlayNode.classList.remove('has-transcript');
				return;
			}

			// Capture / maintain the session the current transcript belongs to.
			if (voiceState === 'listening') {
				if (!listeningSession) {
					listeningSession = targetSession ?? currentSession;
					ownerSession = listeningSession;
				} else if (!targetSession && currentSession && !isEqual(currentSession, listeningSession)) {
					const dictationSession = listeningSession;
					const activelyDictating = turns.some(t => t.speaker === 'user' && t.isPartial && t.text.trim().length > 0);
					if (activelyDictating) {
						// The user has already spoken — submit their words to the
						// session they were dictating into rather than losing them
						// or misrouting to the newly focused session.
						this.voiceSessionController.finishListeningAndSubmitTo(dictationSession);
						listeningSession = undefined;
					} else if (isUntitledChatSession(currentSession)) {
						// Idle hands-free listen following into a fresh New Chat.
						listeningSession = currentSession;
						ownerSession = currentSession;
					} else {
						// Idle listen and the user switched to another existing
						// session before saying anything — nothing to submit.
						this.voiceSessionController.discardListening();
						listeningSession = undefined;
					}
				}
			} else {
				// Allow the next dictation to re-capture the owning session.
				listeningSession = undefined;
			}

			// Don't show a transcript that belongs to a different session here, or
			// on a pane that isn't the single input voice is bound to (focus-aware,
			// so a chat editor open alongside this pane doesn't also show it).
			const boundResource = this._currentVoiceInputResource(reader);
			if (boundResource && currentSession && !isEqual(boundResource, currentSession)) {
				transcriptOverlayNode.style.display = 'none';
				transcriptOverlayNode.classList.remove('has-transcript');
				return;
			}
			const effectiveOwner = targetSession ?? ownerSession;
			if (effectiveOwner && currentSession && !isEqual(effectiveOwner, currentSession)) {
				transcriptOverlayNode.style.display = 'none';
				transcriptOverlayNode.classList.remove('has-transcript');
				return;
			}

			// Show hint when connected but no transcript yet
			if (visible.length === 0 || !showTranscript || hideLiveTranscript) {
				if (hasInput) {
					transcriptOverlayNode.style.display = 'none';
					transcriptOverlayNode.classList.remove('has-transcript');
					return;
				}
				const handsFree = this.configurationService.getValue<boolean>('agents.voice.handsFree') === true;
				if (voiceState === 'listening' && (!showTranscript || hideLiveTranscript) && this.voiceSessionController.isMuted.read(reader)) {
					transcriptOverlayNode.style.display = '';
					transcriptOverlayNode.classList.remove('has-transcript');
					transcriptOverlay.replaceChildren();
					const listening = $('span.listening');
					listening.textContent = localize('voiceMode.mutedUnmuteToSpeak', "Unmute to speak...");
					transcriptOverlay.append(listening);
					transcriptScrollable.scanDomNode();
				} else if (voiceState === 'idle' && visible.length === 0 && showTranscript && !handsFree) {
					transcriptOverlayNode.style.display = '';
					transcriptOverlayNode.classList.remove('has-transcript');
					transcriptOverlay.replaceChildren();
					const hint = $('span.partial');
					const kb = this.keybindingService.lookupKeybinding('workbench.action.chat.voiceInputMode.holdToTalk');
					const kbLabel = kb?.getLabel();
					hint.textContent = kbLabel
						? localize('voiceMode.pttHint', "Hold {0} to talk", kbLabel)
						: localize('voiceMode.clickMicHint', "Click voice mode to talk");
					transcriptOverlay.append(hint);
					transcriptScrollable.scanDomNode();
				} else {
					transcriptOverlayNode.style.display = 'none';
					transcriptOverlayNode.classList.remove('has-transcript');
				}
				return;
			}

			transcriptOverlayNode.style.display = '';
			transcriptOverlayNode.classList.add('has-transcript');
			// Show only the latest visible turn
			const lastTurn = visible[visible.length - 1];
			const contentElements: HTMLElement[] = [];
			if (lastTurn.speaker === 'user') {
				const span = $('span');
				if (lastTurn.isPartial) {
					const committedPart = lastTurn.committed || '';
					const unsurePart = lastTurn.text.slice(committedPart.length);
					if (committedPart) {
						const c = $('span.committed');
						c.textContent = committedPart;
						span.append(c);
					}
					const u = $('span.partial');
					u.textContent = unsurePart + '\u2589';
					span.append(u);
				} else {
					span.className = 'committed';
					span.textContent = lastTurn.text;
				}
				contentElements.push(span);
			} else {
				const div = $('div.assistant-text');
				div.textContent = lastTurn.text;
				contentElements.push(div);
			}
			transcriptOverlay.replaceChildren(...contentElements);
			transcriptScrollable.scanDomNode();
			transcriptScrollable.setScrollPosition({ scrollTop: 0 });
		}));
	}

	//#endregion

	//#region Sessions Control

	private static readonly SESSIONS_SIDEBAR_MIN_WIDTH = 200;
	private static readonly SESSIONS_SIDEBAR_SNAP_THRESHOLD = this.SESSIONS_SIDEBAR_MIN_WIDTH / 2; // snap to hide when dragged below half of minimum width
	private static readonly SESSIONS_SIDEBAR_DEFAULT_WIDTH = 300;
	private static readonly SESSIONS_SIDEBAR_BORDER_WIDTH = 1;
	private static readonly CHAT_WIDGET_DEFAULT_WIDTH = 300;
	private static readonly SESSIONS_SIDEBAR_VIEW_MIN_WIDTH = this.CHAT_WIDGET_DEFAULT_WIDTH + this.SESSIONS_SIDEBAR_DEFAULT_WIDTH;

	private sessionsContainer: HTMLElement | undefined;
	private sessionsTitleContainer: HTMLElement | undefined;
	private sessionsTitle: HTMLElement | undefined;
	private sessionsNewButtonContainer: HTMLElement | undefined;
	private sessionsControlContainer: HTMLElement | undefined;
	private sessionsControl: IChatViewSessionsListControl | undefined;
	/**
	 * New Chat of the Chat view with `ownChat`: a new chat in place of the one it shows, also one still loading, such as of a new
	 * session that a sessions list starts. Returns whether it took New Chat: without `ownChat`, it leaves New Chat to the chat
	 * widget it acts on.
	 */
	async newChat(target?: IChatViewNewChatTarget, options?: IChatViewHostNewChatOptions): Promise<boolean> {
		if (!options?.ownChat) {
			return false;
		}
		// A transition of the Chat view, as loading a chat is: it supersedes a load, restore or New Chat under way, and a later
		// one supersedes it, which then does not show its new chat
		this.loadSessionCts.value?.cancel();
		this._applyModelCts.value?.cancel();
		const transition = this.loadSessionCts.value = new CancellationTokenSource();
		// A new chat aimed somewhere aims the composer that shows for it there, or the next one, such as the one that replaces a
		// composer whose session is loading: that one shows its session rather than an input
		if (target) {
			if (this._newChatComposerView && this._newChatComposerView.composer !== this._startedNewChatComposer) {
				this._newChatComposerView.composer.aim(target);
			} else {
				this._newChatComposerTarget = target;
			}
		}
		// Its own new chat, rather than the chat widget that New Chat acts on, such as one that has focus elsewhere
		this.updateViewState();
		await this.showModel(transition.token);
		if (transition.token.isCancellationRequested) {
			return true;
		}
		this.updateActions();
		this.loadSessionCts.value?.cancel();
		this._applyModelCts.value?.cancel();
		if (!options.preserveFocus) {
			this.focusInput();
		}
		return true;
	}

	get agentSessionsControl(): AgentSessionsControl | undefined { return this.sessionsControl instanceof AgentSessionsControl ? this.sessionsControl : undefined; }
	private sessionsListRevealCount = 0;

	/** Shows the Sessions list for a navigation flow without replacing the current chat or saved layout. */
	revealSessionsList(): IDisposable {
		this.sessionsListRevealCount++;
		this.refreshSessionsControlVisibility();
		return toDisposable(() => {
			this.sessionsListRevealCount--;
			if (!this._store.isDisposed) { this.refreshSessionsControlVisibility(); }
		});
	}

	private sessionsViewerVisible: boolean;
	private sessionsViewerOrientation = AgentSessionsViewerOrientation.Stacked;
	private sessionsViewerOrientationConfiguration: 'stacked' | 'sideBySide' = 'sideBySide';
	private sessionsViewerOrientationContext: IContextKey<AgentSessionsViewerOrientation>;
	private sessionsViewerVisibilityContext: IContextKey<boolean>;
	private sessionsViewerPositionContext: IContextKey<AgentSessionsViewerPosition>;
	private sessionsViewerSidebarWidth: number;
	private sessionsViewerSash: Sash | undefined;
	private readonly sessionsViewerSashDisposables = this._register(new MutableDisposable<DisposableStore>());

	/** Reports the sessions list layout once it settled, so a resize reports at most one change. Accessed with `?.` because tests invoke pane methods on partial hosts. */
	private readonly sessionsLayoutScheduler = this._register(new RunOnceScheduler(() => this.reportSessionsLayout(), 1000));
	private lastReportedSessionsLayout: ChatViewSessionsLayout | undefined;
	/** Number of in-flight {@link loadSession} calls, during which the reported sessions layout is not settled. */
	private _loadingSessionCount = 0;

	private createSessionsControl(parent: HTMLElement): void {
		const sessionsContainer = this.sessionsContainer = parent.appendChild($('.agent-sessions-container'));

		// Sessions Title
		const sessionsTitleContainer = this.sessionsTitleContainer = append(sessionsContainer, $('.agent-sessions-title-container'));
		const sessionsTitle = this.sessionsTitle = append(sessionsTitleContainer, $('span.agent-sessions-title'));
		sessionsTitle.textContent = localize('sessions', "Sessions");
		this._register(addDisposableListener(sessionsTitle, EventType.CLICK, () => {
			this.sessionsControl?.scrollToTop();
			this.sessionsControl?.focus();
		}));

		// Sessions Toolbar
		const sessionsToolbarContainer = append(sessionsTitleContainer, $('.agent-sessions-toolbar'));
		const sessionsToolbar = this._register(this.instantiationService.createInstance(MenuWorkbenchToolBar, sessionsToolbarContainer, MenuId.AgentSessionsToolbar, {
			menuOptions: { shouldForwardArgs: true },
			telemetrySource: 'agentSessionsToolbar'
		}));

		// Sessions Filter, which opens a session of the worktree folder the user picks
		const worktreeOpener = this._register(this.instantiationService.createInstance(AgentSessionsWorktreeOpener));
		const sessionsFilter = this._register(this.instantiationService.createInstance(AgentSessionsFilter, {
			filterMenuId: MenuId.AgentSessionsViewerFilterSubMenu,
			onDidPickWorktree: worktree => worktreeOpener.open(worktree).catch(onUnexpectedError),
			groupResults: () => this.sessionsViewerOrientation === AgentSessionsViewerOrientation.Stacked ? AgentSessionsGrouping.Capped : AgentSessionsGrouping.Date
		}));
		this._register(Event.runAndSubscribe(sessionsFilter.onDidChange, () => {
			sessionsToolbarContainer.classList.toggle('filtered', !sessionsFilter.isDefault());
		}));

		// New Session Button
		const newSessionButtonContainer = this.sessionsNewButtonContainer = append(sessionsContainer, $('.agent-sessions-new-button-container'));
		const newSessionButton = this._register(new Button(newSessionButtonContainer, { ...defaultButtonStyles, secondary: true }));
		newSessionButton.label = localize('newSession', "New Session");
		const createNewChat = () => this.commandService.executeCommand(ACTION_ID_NEW_CHAT, this.getActionsContext());
		this._register(newSessionButton.onDidClick(createNewChat));

		// Sessions Control: the list a provider gives, such as the shared sessions list of editor windows, or else its own. As
		// the provider changes, such as a feature that provides it turning on or off, the Chat view shows the other one
		const sessionsControlContainer = this.sessionsControlContainer = append(sessionsContainer, $('.agent-sessions-control-container'));
		const createSessionsList = () => {
			const store = new DisposableStore();
			clearNode(sessionsControlContainer);
			const provided = this.chatViewHostService.sessionsList.get()?.create(sessionsControlContainer, this.instantiationService, { overrideStyles: this.getLocationBasedColors().listOverrideStyles });
			// The provided list is still to register: no list shows until it does, instead of one it replaces
			if (!provided && this.chatViewHostService.sessionsListExpected.get()) {
				setVisibility(false, sessionsTitleContainer);
				setVisibility(false, newSessionButtonContainer);
				this.sessionsControl = undefined;
				return { sessionsControl: undefined, store };
			}
			// A list of its own header and actions, in place of those of the Chat view's list
			setVisibility(!provided || !provided.hasHeader, sessionsTitleContainer);
			setVisibility(!provided, newSessionButtonContainer);
			const sessionsControl = this.sessionsControl = store.add(provided?.control ?? this.instantiationService.createInstance(AgentSessionsControl, sessionsControlContainer, {
				initiallyVisible: false,
				source: 'chatViewPane',
				filter: sessionsFilter,
				overrideStyles: this.getLocationBasedColors().listOverrideStyles,
				createNewChat,
				getHoverPosition: () => this.getSessionHoverPosition(),
				trackActiveEditorSession: () => {
					return !this._widget || this._widget.isEmpty(); // only track and reveal if chat widget is empty
				},
				overrideSessionOpenOptions: openEvent => {
					if (this.sessionsViewerOrientation === AgentSessionsViewerOrientation.Stacked && !openEvent.sideBySide) {
						return { ...openEvent, editorOptions: { ...openEvent.editorOptions, preserveFocus: false /* focus the chat widget when opening from stacked sessions viewer since this closes the stacked viewer */ } };
					}
					return openEvent;
				},
			}));
			store.add(toDisposable(() => this.sessionsControl = undefined));
			// With content in the center of the empty chat, the Chat view's own list only takes the height of its rows
			if (sessionsControl instanceof AgentSessionsControl) {
				store.add(sessionsControl.onDidChangeContentHeight(() => {
					if (this.sessionsViewerVisible && this.sessionsViewerOrientation === AgentSessionsViewerOrientation.Stacked && (this._widget?.welcomeContentHeight.get() ?? 0) > 0) {
						this.relayoutForInputHeight();
					}
				}));
			}
			sessionsToolbar.context = sessionsControl;
			return { sessionsControl, store };
		};
		// Whether it shows only its sessions, such as while a chat part shows its chats. The chat widget's visibility follows
		// first, for the layout to lay out what shows
		this._register(autorun(reader => {
			const sessionsOnly = this.chatViewHostService.sessionsOnly.read(reader);
			this.viewPaneContainer?.classList.toggle('sessions-only', sessionsOnly);
			if (this._widget) {
				this.updateWidgetVisibility();
			}
			this.relayout();
		}));
		const sessionsList = this._register(new MutableDisposable<DisposableStore>());
		sessionsList.value = createSessionsList().store;
		if (this.chatViewHostService.sessionsList.get() && this.sessionsControl) {
			this.updateActions();
		}
		// What the Chat view's list follows: the provided list, or while there is none, whether one is still to register
		const sessionsListState = derived(this, reader => this.chatViewHostService.sessionsList.read(reader) ?? this.chatViewHostService.sessionsListExpected.read(reader));
		this._register(runOnChange(sessionsListState, () => {
			// Focus moves to the list that replaces the one that had it, or to the chat while that list does not show; focus
			// elsewhere, such as in the chat or an editor, stays
			const hadFocus = isAncestorOfActiveElement(sessionsControlContainer);
			sessionsList.clear();
			const { sessionsControl, store } = createSessionsList();
			sessionsList.value = store;
			this.updateActions();
			sessionsControl?.setVisible(this.isBodyVisible() && this.sessionsViewerVisible);
			this.updateSessionsControlVisibility();
			this.relayout();
			// Whether the list shows once the layout settled, which can show it, such as switching to side by side
			if (hadFocus) {
				if (this.sessionsViewerVisible) {
					sessionsControl?.focus();
				} else {
					this.focusInput();
				}
			}
		}));
		this._register(this.onDidChangeBodyVisibility(() => {
			this.sessionsControl?.setVisible(this.isBodyVisible() && this.sessionsViewerVisible);
			this.sessionsLayoutScheduler?.schedule();
		}));

		// Refresh sessions when window gets focus to compensate for missing events
		this._register(this.hostService.onDidChangeFocus(hasFocus => {
			if (hasFocus) {
				this.sessionsControl?.refresh('automatic');
			}
		}));

		// Deal with orientation configuration
		this._register(Event.runAndSubscribe(Event.filter(this.configurationService.onDidChangeConfiguration, e => e.affectsConfiguration(ChatConfiguration.ChatViewSessionsOrientation)), e => {
			const newSessionsViewerOrientationConfiguration = this.configurationService.getValue<'stacked' | 'sideBySide' | unknown>(ChatConfiguration.ChatViewSessionsOrientation);
			this.doUpdateConfiguredSessionsViewerOrientation(newSessionsViewerOrientationConfiguration, { updateConfiguration: false, layout: !!e });
		}));

	}

	getSessionsViewerOrientation(): AgentSessionsViewerOrientation {
		return this.sessionsViewerOrientation;
	}

	updateConfiguredSessionsViewerOrientation(orientation: 'stacked' | 'sideBySide' | unknown): void {
		return this.doUpdateConfiguredSessionsViewerOrientation(orientation, { updateConfiguration: true, layout: true });
	}

	private doUpdateConfiguredSessionsViewerOrientation(orientation: 'stacked' | 'sideBySide' | unknown, options: { updateConfiguration: boolean; layout: boolean }): void {
		const oldSessionsViewerOrientationConfiguration = this.sessionsViewerOrientationConfiguration;

		let validatedOrientation: 'stacked' | 'sideBySide';
		if (orientation === 'stacked' || orientation === 'sideBySide') {
			validatedOrientation = orientation;
		} else {
			validatedOrientation = 'sideBySide'; // default
		}
		this.sessionsViewerOrientationConfiguration = validatedOrientation;

		if (oldSessionsViewerOrientationConfiguration === this.sessionsViewerOrientationConfiguration) {
			return; // no change from our existing config
		}

		if (options.updateConfiguration) {
			this.configurationService.updateValue(ChatConfiguration.ChatViewSessionsOrientation, validatedOrientation);
		}

		if (options.layout) {
			this.relayout();
		}
	}

	private updateSessionsControlVisibility(): { changed: boolean; visible: boolean } {
		if (!this.sessionsContainer || !this.viewPaneContainer) {
			return { changed: false, visible: false };
		}

		let newSessionsContainerVisible: boolean;
		if (this.chatViewHostService.sessionsOnly.get()) {
			newSessionsContainerVisible = !this.welcomeController?.isShowingWelcome.get(); // only the sessions show
		} else if (this.sessionsListRevealCount > 0) {
			newSessionsContainerVisible = true;
		} else if (!this.configurationService.getValue<boolean>(ChatConfiguration.ChatViewSessionsEnabled)) {
			newSessionsContainerVisible = false; // disabled in settings
		} else {

			// Sessions control: stacked
			if (this.sessionsViewerOrientation === AgentSessionsViewerOrientation.Stacked) {
				newSessionsContainerVisible =
					(!!this.chatEntitlementService.sentiment.completed || this.chatEntitlementService.hasByokModels) &&					// chat is setup (otherwise make room for terms and welcome)
					(!this._widget || (this._widget.isEmpty() && !!this._widget.viewModel && !this._widget.viewModel.model.title)) &&	// chat widget empty (but not when model is loading or has a title)
					this._sessionsListSuppressionCount === 0 &&																			// not mid-transition (a slow session transiently shows an empty widget)
					!this.welcomeController?.isShowingWelcome.get();																	// welcome not showing
			}

			// Sessions control: sidebar
			else {
				newSessionsContainerVisible =
					!this.welcomeController?.isShowingWelcome.get() &&													// welcome not showing
					!!this.lastDimensions && this.lastDimensions.width >= ChatViewPane.SESSIONS_SIDEBAR_VIEW_MIN_WIDTH;	// has sessions or is showing all sessions
			}
		}

		this.viewPaneContainer.classList.toggle('has-sessions-control', newSessionsContainerVisible);

		const sessionsContainerVisible = this.sessionsContainer.style.display !== 'none';
		setVisibility(newSessionsContainerVisible, this.sessionsContainer);
		this.sessionsViewerVisible = newSessionsContainerVisible;
		this.sessionsControl?.setVisible(this.isBodyVisible() && newSessionsContainerVisible);
		this.sessionsViewerVisibilityContext.set(newSessionsContainerVisible);
		this.sessionsLayoutScheduler?.schedule();

		return {
			changed: sessionsContainerVisible !== newSessionsContainerVisible,
			visible: newSessionsContainerVisible
		};
	}

	private reportSessionsLayout(): void {
		if (!this.sessionsContainer || !this.lastDimensions || !this.isBodyVisible()) {
			return; // not rendered, laid out or shown yet
		}

		if (this.restoringSession || this._loadingSessionCount > 0 || this._sessionsListSuppressionCount > 0) {
			return; // session is restoring, loading or transitioning, sessions visibility is not settled
		}

		const { position, location } = this.getViewPositionAndLocation();

		let chatViewLocation: ChatViewSessionsLayout['chatViewLocation'];
		switch (location) {
			case ViewContainerLocation.Sidebar: chatViewLocation = 'sidebar'; break;
			case ViewContainerLocation.Panel: chatViewLocation = 'panel'; break;
			default: chatViewLocation = 'auxiliaryBar'; break;
		}

		const layout: ChatViewSessionsLayout = {
			configuredOrientation: this.sessionsViewerOrientationConfiguration,
			effectiveOrientation: this.sessionsViewerOrientation === AgentSessionsViewerOrientation.SideBySide ? 'sideBySide' : 'stacked',
			sessionsVisible: this.sessionsViewerVisible,
			sessionsEnabled: !!this.configurationService.getValue<boolean>(ChatConfiguration.ChatViewSessionsEnabled),
			position: position === Position.RIGHT ? 'right' : 'left',
			chatViewLocation,
			chatViewMaximized: chatViewLocation === 'auxiliaryBar' && this.layoutService.isAuxiliaryBarMaximized(),
		};

		let reason: ChatViewSessionsLayoutEvent['reason'];
		if (!this.lastReportedSessionsLayout) {
			reason = 'initial';
		} else if (this.lastReportedSessionsLayout.effectiveOrientation !== layout.effectiveOrientation) {
			reason = 'orientationChanged';
		} else if (this.lastReportedSessionsLayout.sessionsVisible !== layout.sessionsVisible) {
			reason = 'visibilityChanged';
		} else {
			return; // no change since last report
		}

		this.lastReportedSessionsLayout = layout;
		this.telemetryService.publicLog2<ChatViewSessionsLayoutEvent, ChatViewSessionsLayoutClassification>('chatViewSessionsLayout', { ...layout, reason });
	}

	private refreshSessionsControlVisibility(): void {
		const { changed } = this.updateSessionsControlVisibility();
		if (changed) {
			this.relayout();
		}
	}

	/**
	 * Suppresses the sessions list until the returned disposable is disposed.
	 * Used to span a whole session transition (e.g. a "Continue in…" migration:
	 * load → materializing send → rebind) so the transiently-empty widget never
	 * falls back to the list.
	 */
	beginSessionsListSuppression(): IDisposable {
		this._sessionsListSuppressionCount++;
		this.refreshSessionsControlVisibility();
		return toDisposable(() => {
			this._sessionsListSuppressionCount--;
			this.refreshSessionsControlVisibility();
		});
	}

	getFocusedSessions(): IAgentSession[] {
		return this.sessionsControl?.getFocus() ?? [];
	}

	//#endregion

	//#region Chat Control

	private static readonly MIN_CHAT_WIDGET_HEIGHT = 116;
	/** Room around the content in the center of the empty chat, for the welcome message and the controls floating above the input. */
	private static readonly WELCOME_CONTENT_PADDING = 64;
	private static readonly MIN_SESSIONS_HEIGHT_WITH_WELCOME_CONTENT = 2 * AgentSessionsListDelegate.ITEM_HEIGHT + AgentSessionsListDelegate.SECTION_HEIGHT;

	private _widget!: ChatWidget;
	get widget(): ChatWidget { return this._widget; }

	private readonly _widgetCreated = new DeferredPromise<ChatWidget>();
	/** Resolves to {@link widget} once the view creates it, as its body first renders. */
	get whenWidget(): Promise<ChatWidget> { return this._widgetCreated.p; }

	private titleControl: ChatViewTitleControl | undefined;

	/** The composer that shows in place of the chat widget while it shows a new chat (see {@link createNewChatComposer}). */
	private readonly _newChatComposer = this._register(new MutableDisposable<DisposableStore>());
	/** The composer, in the container that the view created it in. */
	private _newChatComposerView: { readonly composer: IChatViewNewChatComposer; readonly element: HTMLElement } | undefined;
	/** The composer whose session the view loads, until it retires ({@link showComposerSession}). */
	private _startedNewChatComposer: IChatViewNewChatComposer | undefined;
	/** Fires as a composer retires, so that another shows in its place while a new chat shows. */
	private readonly _newChatComposerRetired = observableSignal(this);
	/** Whether {@link _newChatComposerView} shows in place of the chat widget. */
	private readonly _showsNewChatComposer = observableValue(this, false);
	/** What the next composer aims at, such as the folder of a new session that a sessions list starts. */
	private _newChatComposerTarget: IChatViewNewChatTarget | undefined;

	private createChatControl(parent: HTMLElement): ChatWidget {
		const chatControlsContainer = append(parent, $('.chat-controls-container'));

		const locationBasedColors = this.getLocationBasedColors();

		const editorOverflowWidgetsDomNode = this.layoutService.getContainer(getWindow(chatControlsContainer)).appendChild($('.chat-editor-overflow.monaco-editor'));
		this._register(toDisposable(() => editorOverflowWidgetsDomNode.remove()));

		// Chat Title
		this.createChatTitleControl(chatControlsContainer);

		// Chat Widget
		const scopedInstantiationService = this._register(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, this.scopedContextKeyService])));
		const widget = this._register(scopedInstantiationService.createInstance(
			ChatWidget,
			ChatAgentLocation.Chat,
			{ viewId: this.id },
			{
				autoScroll: mode => mode !== ChatModeKind.Ask,
				readOnlyBannerAtTop: true,
				renderFollowups: true,
				renderArtifactsWidget: false,
				customizationMigrationNotice: {
					workspace: this.aiCustomizationWorkspaceService.activeProjectRoot,
					onDidChangeAvailability: available => this.customizationMigrationsAvailable.set(available, undefined),
				},
				supportsFileReferences: true,
				clear: () => this.clear(),
				enableFind: true,
				rendererOptions: {
					renderTextEditsAsSummary: (uri) => {
						return true;
					},
					referencesExpandedWhenEmptyResponse: false,
					progressMessageAtBottomOfResponse: mode => mode !== ChatModeKind.Ask,
				},
				editorOverflowWidgetsDomNode,
				enableImplicitContext: true,
				enableWorkingSet: 'explicit',
				supportsChangingModes: true,
				dndContainer: parent,
				dndChat: chatControlsContainer,
			},
			{
				listForeground: SIDE_BAR_FOREGROUND,
				listBackground: locationBasedColors.background,
				listShadow: locationBasedColors.listOverrideStyles.treeStickyScrollShadow,
				overlayBackground: locationBasedColors.overlayBackground,
				inputEditorBackground: locationBasedColors.background,
				resultEditorBackground: editorBackground,
			}));
		this._widget = widget;
		widget.render(chatControlsContainer, parent);
		// What a feature drops on the chat, such as a session, opens here, in place of the chat it shows, as one picked in the
		// sessions list does; ahead of the chat, whose input attaches what is dropped on it. Not the sessions list beside the
		// chat, which takes what is dropped on it itself. Nor while a host replaces the Chat view, such as the chat area, where
		// sessions open then, also one picked in the list: the chat here, such as a local chat the host leaves to it, only attaches.
		this._register(autorun(reader => {
			const dropTarget = this.chatViewHostService.dropTarget.read(reader);
			if (dropTarget && !this.chatViewHostService.replaced.read(reader)) {
				reader.store.add(dropTarget.create(chatControlsContainer, () => widget.viewModel?.sessionResource, chats => void this.chatViewHostService.openSession(chats[0]).catch(onUnexpectedError)));
			}
		}));
		// What waits for the widget gets it once it is rendered, as the body renders, once
		this._widgetCreated.complete(widget);
		this._register(scopedInstantiationService.createInstance(AgentHostSessionInputPills, this._widget, 'auto'));

		this.createNewChatComposer(chatControlsContainer, widget);
		this.trackWidgetVisibility();

		return this._widget;
	}

	/**
	 * While a feature provides one ({@link IChatViewHostService.newChatComposer}), its composer shows in place of the chat
	 * widget while the widget shows a new chat, and the chat of the session the composer starts then shows in the widget. A
	 * composer stays, with what was typed in it, while another chat shows, until it starts a session or its feature goes.
	 */
	private createNewChatComposer(container: HTMLElement, widget: ChatWidget): void {
		const showsNewChat = observableFromEvent(this, Event.any(widget.onDidChangeEmptyState, widget.onDidChangeViewModel), () => {
			const resource = widget.viewModel?.sessionResource;
			return !!resource && isUntitledChatSession(resource) && widget.isEmpty();
		});
		let composerDescriptor: ChatViewNewChatComposerDescriptor | undefined;
		// Whether the composer hid the chat widget: the widget is only touched while a composer shows, or to show it again
		let hidesWidget = false;
		this._register(autorun(reader => {
			const descriptor = this.chatViewHostService.newChatComposer.read(reader);
			this._newChatComposerRetired.read(reader);
			if (descriptor !== composerDescriptor) {
				composerDescriptor = descriptor;
				this.disposeNewChatComposer();
			}
			const shows = !!descriptor && showsNewChat.read(reader) && !this.chatViewHostService.sessionsOnly.read(reader) && !this.welcomeController?.isShowingWelcome.read(reader);
			if (shows && descriptor && !this._newChatComposerView) {
				this.createNewChatComposerView(descriptor, container);
			}
			const view = this._newChatComposerView;
			const moveFocus = shows && !this._showsNewChatComposer.read(undefined) && isAncestorOfActiveElement(widget.domNode);
			if (view) {
				setVisibility(shows, view.element);
				view.composer.setVisible(shows && this.isBodyVisible());
			}
			const hideWidget = shows && !!view;
			if (hideWidget !== hidesWidget) {
				hidesWidget = hideWidget;
				setVisibility(!hideWidget, widget.domNode);
			}
			this._showsNewChatComposer.set(shows && !!view, undefined);
			if (shows) {
				this.relayout();
			}
			if (moveFocus) {
				view?.composer.focus();
			}
		}));
		this._register(this.onDidChangeBodyVisibility(visible => this._newChatComposerView?.composer.setVisible(visible && this._showsNewChatComposer.get())));
	}

	private createNewChatComposerView(descriptor: ChatViewNewChatComposerDescriptor, container: HTMLElement): void {
		const store = new DisposableStore();
		const element = append(container, $('.chat-view-new-chat-composer'));
		store.add(toDisposable(() => element.remove()));
		const composer = store.add<IChatViewNewChatComposer>(this.instantiationService.createInstance(descriptor.ctor, ...descriptor.staticArguments, element, this._newChatComposerTarget));
		this._newChatComposerTarget = undefined;
		store.add(composer.onDidStart(resource => void this.showComposerSession(composer, resource).catch(onUnexpectedError)));
		this._newChatComposerView = { composer, element };
		this._newChatComposer.value = store;
	}

	private disposeNewChatComposer(): void {
		this._newChatComposerView = undefined;
		this._newChatComposer.clear();
	}

	/**
	 * Shows the chat of the session that `composer` started in the chat widget, and retires the composer, which shows that
	 * session rather than an input from then on: another composer shows in its place while a new chat shows, such as one
	 * that shows as the chat fails to load, or as New Chat supersedes its load.
	 */
	private async showComposerSession(composer: IChatViewNewChatComposer, resource: URI): Promise<void> {
		const view = this._newChatComposerView;
		const focused = view?.composer === composer && isAncestorOfActiveElement(view.element);
		let shown: IChatModel | undefined;
		this._startedNewChatComposer = composer;
		try {
			shown = await this.loadSession(resource);
		} finally {
			if (this._startedNewChatComposer === composer) {
				this._startedNewChatComposer = undefined;
			}
			if (this._newChatComposerView?.composer === composer) {
				this.disposeNewChatComposer();
				this._newChatComposerRetired.trigger(undefined);
			}
		}
		if (!shown || !isEqual(shown.sessionResource, resource)) {
			return;
		}
		composer.didShowStartedChat(resource);
		// Focus follows into the chat unless the user moved it elsewhere while it loaded
		if (focused && this.isFocusInViewOrNowhere()) {
			this._widget.focusInput();
		}
	}

	/** Whether nothing has focus, or what has focus is in the view. */
	private isFocusInViewOrNowhere(): boolean {
		const active = getActiveElement();
		return !active || active === active.ownerDocument.body || isAncestor(active, this.element);
	}

	/** Updates the chat widget's visibility as the view's body shows or hides, and as its welcome does. */
	private trackWidgetVisibility(): void {
		this._register(this.onDidChangeBodyVisibility(() => this.updateWidgetVisibility()));
		this._register(autorun(reader => this.updateWidgetVisibility(reader)));
	}

	/**
	 * The chat widget is visible while the view's body is, unless the view shows its welcome or only its sessions: a chat it
	 * hides, such as one whose request completes meanwhile, is not marked read. Whether the view shows only its sessions is
	 * followed where the sessions show, which lays out the view once the widget's visibility follows.
	 */
	private updateWidgetVisibility(reader?: IReader): void {
		this._widget.setVisible(this.isBodyVisible() && !this.welcomeController?.isShowingWelcome.read(reader) && !this.chatViewHostService.sessionsOnly.get() && !this._showsNewChatComposer.read(reader));
	}

	override createActionViewItem(action: IAction, options?: IDropdownMenuActionViewItemOptions): IActionViewItem | undefined {
		if (action.id === AICustomizationManagementCommands.OpenEditor && action instanceof MenuItemAction) {
			return this.instantiationService.createInstance(ChatCustomizationsActionViewItem, action, options, this.instantiationService.createInstance(ChatCustomizationsHover), 'chatToolbar', this.customizationMigrationsAvailable, false, undefined);
		}
		return this.sessionsControl?.createActionViewItem?.(action, options, this.titleFitsWidths()) ?? super.createActionViewItem(action, options);
	}

	/**
	 * Whether the title showing the view's actions fits them to its width by the widths they need: that of the secondary side
	 * bar, which shows them while the view is merged with its container. The view's own header, shown otherwise, does not.
	 */
	private titleFitsWidths(): boolean {
		return !super.headerVisible && this.viewDescriptorService.getViewLocationById(this.id) === ViewContainerLocation.AuxiliaryBar;
	}

	override get headerVisible(): boolean {
		return super.headerVisible;
	}

	override set headerVisible(visible: boolean) {
		const changed = visible !== super.headerVisible;
		super.headerVisible = visible;
		if (changed) {
			this.updateActions();
		}
	}

	/** Whether the title is that of the sessions list that a provider gives or is to give, such as "Sessions", rather than the Chat view's own. */
	private sessionsListTitleActive = false;
	private chatTitle: string | undefined;

	override get singleViewPaneContainerTitle(): string | undefined {
		return this.sessionsListTitleActive ? this.sessionsListTitle : super.singleViewPaneContainerTitle;
	}

	private get sessionsListTitle(): string {
		return localize('chatViewSessionsListTitle', "Sessions");
	}

	private setSessionsListTitleActive(active: boolean): void {
		if (this.sessionsListTitleActive === active) {
			return;
		}
		this.sessionsListTitleActive = active;
		this.chatTitle ??= this.title;
		this.updateTitle(active ? this.sessionsListTitle : this.chatTitle);
		this.updateActions();
	}

	private createChatTitleControl(parent: HTMLElement): void {
		this.titleControl = this._register(this.instantiationService.createInstance(ChatViewTitleControl,
			parent,
			{
				focusChat: () => this._widget.focusInput(),
				getInputUri: () => this._widget?.inputPart?.inputUri,
			},
			undefined
		));

		this._register(this.titleControl.onDidChangeHeight(() => {
			this.relayout();
		}));
	}

	//#endregion

	private registerControlsListeners(chatWidget: ChatWidget, welcomeController: ChatViewWelcomeController): void {

		// Sessions control visibility is impacted by multiple things:
		// - chat widget being in empty state or showing a chat
		// - extensions provided welcome view showing or not
		// - configuration setting
		// - `hasByokModels` flipping (BYOK models becoming available or going away)
		const hasByokModelsContextKeys = new Set([ChatEntitlementContextKeys.hasByokModels.key]);
		this._register(Event.any(
			chatWidget.onDidChangeEmptyState,
			Event.fromObservable(welcomeController.isShowingWelcome),
			Event.filter(this.configurationService.onDidChangeConfiguration, e => e.affectsConfiguration(ChatConfiguration.ChatViewSessionsEnabled)),
			Event.filter(this.contextKeyService.onDidChangeContext, e => e.affectsSome(hasByokModelsContextKeys))
		)(() => {
			if (this.sessionsViewerOrientation === AgentSessionsViewerOrientation.Stacked) {
				this.sessionsControl?.clearFocus(); // improve visual appearance when switching visibility by clearing focus
			}
			const { changed: visibilityChanged } = this.updateSessionsControlVisibility();
			if (visibilityChanged) {
				this.relayout();
			}
		}));

		// Track the active chat model and reveal it in the sessions control if side-by-side
		this._register(chatWidget.onDidChangeViewModel(e => {
			const model = chatWidget.viewModel?.model;
			this.titleControl?.update(model);
			this._currentSessionResource.set(chatWidget.viewModel?.sessionResource, undefined);
			this.onDidChangeShownModel(e);

			if (this.sessionsViewerOrientation === AgentSessionsViewerOrientation.Stacked) {
				return; // only reveal in side-by-side mode
			}

			const sessionResource = chatWidget.viewModel?.sessionResource;
			if (sessionResource) {
				const revealed = this.sessionsControl?.reveal(sessionResource);
				if (!revealed) {
					// Session doesn't exist in the list yet (e.g., new untitled session),
					// clear the selection so the list doesn't show stale selection
					this.sessionsControl?.clearFocus();
				}
			}
		}));

		// When sessions change (e.g., after first message in a new session)
		// reveal it unless the user is interacting with the list already
		this._register(this.agentSessionsService.model.onDidChangeSessions(() => {
			if (this.sessionsViewerOrientation === AgentSessionsViewerOrientation.Stacked) {
				return; // only reveal in side-by-side mode
			}

			if (this.sessionsControl?.hasFocusOrSelection()) {
				return; // do not reveal if user is interacting with sessions control
			}

			const sessionResource = chatWidget.viewModel?.sessionResource;
			if (sessionResource) {
				this.sessionsControl?.reveal(sessionResource);
			}
		}));

		// When the currently displayed session is archived, start a new session
		this._register(this.agentSessionsService.model.onDidChangeSessionArchivedState(e => {
			if (e.isArchived()) {
				const currentSessionResource = chatWidget.viewModel?.sessionResource;
				if (currentSessionResource && isEqual(currentSessionResource, e.resource)) {
					this.clear();
				}
			}
		}));

		// When the empty draft's session type is withdrawn (e.g. its feature setting was turned
		// off), start a new draft on the default type so the picker is not stuck on a dead type.
		this._register(this.chatSessionsService.onDidChangeAvailability(() => {
			const model = chatWidget.viewModel?.model;
			const sessionResource = model?.sessionResource;
			if (!sessionResource || model.hasRequests || !isUntitledChatSession(sessionResource)) {
				return;
			}
			const sessionType = getChatSessionType(sessionResource);
			if (sessionType !== localChatSessionType && !this.chatSessionsService.getChatSessionContribution(sessionType)) {
				this.clear();
			}
		}));

		// When showing sessions stacked, adjust the height of the sessions list to make room for chat input
		// and for content in the center of the empty chat, which also depends on the height of the sessions
		this._register(autorun(reader => {
			chatWidget.inputPart.height.read(reader);
			chatWidget.welcomeContentHeight.read(reader);
			if (this.sessionsViewerVisible && this.sessionsViewerOrientation === AgentSessionsViewerOrientation.Stacked) {
				this.relayoutForInputHeight();
			}
		}));

		// Show progress badge when the current session is in progress
		const progressBadgeDisposables = this._register(new MutableDisposable<DisposableStore>());
		const updateProgressBadge = () => {
			progressBadgeDisposables.value = new DisposableStore();

			if (!this.configurationService.getValue<boolean>(ChatConfiguration.ChatViewProgressBadgeEnabled)) {
				this.activityBadge.clear();
				return;
			}

			const model = chatWidget.viewModel?.model;
			if (model) {
				progressBadgeDisposables.value.add(autorun(reader => {
					if (model.requestInProgress.read(reader)) {
						this.activityBadge.value = this.activityService.showViewActivity(this.id, {
							badge: new ProgressBadge(() => localize('sessionInProgress', "Agent Session in Progress"))
						});
					} else {
						this.activityBadge.clear();
					}
				}));
			} else {
				this.activityBadge.clear();
			}
		};
		this._register(chatWidget.onDidChangeViewModel(() => updateProgressBadge()));
		this._register(Event.filter(this.configurationService.onDidChangeConfiguration, e => e.affectsConfiguration(ChatConfiguration.ChatViewProgressBadgeEnabled))(() => updateProgressBadge()));
		updateProgressBadge();
	}

	private setupContextMenu(parent: HTMLElement): void {
		this._register(addDisposableListener(parent, EventType.CONTEXT_MENU, e => {
			EventHelper.stop(e, true);

			this.contextMenuService.showContextMenu({
				menuId: MenuId.ChatWelcomeContext,
				contextKeyService: this.contextKeyService,
				getAnchor: () => new StandardMouseEvent(getWindow(parent), e)
			});
		}));
	}

	//#region Model Management

	/** Waits for the initial Chat session to finish restoring. */
	async whenSessionRestored(): Promise<void> {
		await this.restoringSession;
	}

	private applyModel(): void {
		// Make the initial session resolution cancelable so an explicit request
		// (e.g. New Local Chat via `startNewLocalSession`) can preempt a slow /
		// blocking default-provider resolution instead of waiting for it.
		// Cancel any previous in-flight resolution first: assigning to the
		// MutableDisposable only disposes the old source, and disposing a
		// CancellationTokenSource does not cancel it.
		this._applyModelCts.value?.cancel();
		const cts = this._applyModelCts.value = new CancellationTokenSource();
		this.restoringSession = this._applyModel(cts.token).catch(err => {
			if (!isCancellationError(err)) {
				this.logService.error('ChatViewPane#applyModel failed', err);
			}
		});
		const restoringSession = this.restoringSession;
		restoringSession.finally(() => {
			if (this.restoringSession === restoringSession) {
				this.restoringSession = undefined;
				this.sessionsLayoutScheduler?.schedule();
			}
		});
	}

	private async _applyModel(token: CancellationToken): Promise<void> {
		const session = await this.acquireTransferredOrPersistedSession(token, 'ChatViewPane#applyModel');
		await this.showModel(token, session.modelRef, true, !session.modelRef, undefined, session.localFallbackSelectionReason, 'restore');
	}

	/**
	 * Force-start a new local chat session in the view, bypassing the
	 * default-provider override applied by `showModel()`. Used by the
	 * picker when the user explicitly selects "Local", and by New Local Chat.
	 */
	async startNewLocalSession(sessionTypeSelectionReason: SessionTypeSelectionReason = 'explicitOverride'): Promise<IChatModel | undefined> {
		await whenAccountPolicySettled(this.accountPolicyGateService);
		if (requiresCopilotAgentHost(this.managedSettingsService, this.configurationService)) {
			return this.showModel(CancellationToken.None, undefined, true, true);
		}
		// Preempt any in-flight initial session resolution (e.g. the computed
		// default provider). Without this, opening the view kicks off a default
		// resolution that, when the default is a non-local harness, blocks on
		// agent host activation; canceling it lets this explicit local request
		// win immediately.
		this._applyModelCts.value?.cancel();
		const ref = this.chatService.startNewLocalSession(ChatAgentLocation.Chat, { debugOwner: 'ChatViewPane#startNewLocalSession', sessionTypeSelectionReason });
		return this.showModel(CancellationToken.None, ref);
	}

	/** Why a new chat of the view cannot fall back to a local chat, if it cannot: as no agent is available, or as it failed to start. */
	private getLocalChatFallbackRefusal(reason: 'unavailable' | 'failed'): string | undefined {
		return getLocalChatFallbackRefusal(this.configurationService, this.workspaceContextService.getWorkspace(), requiresCopilotAgentHost(this.managedSettingsService, this.configurationService), this.localChatAvailabilityService.hidden.get(), reason);
	}

	/**
	 * When the remembered or computed default session type is a non-local
	 * provider (for example when the agent host is enabled), return a new session
	 * reference for it instead of the built-in local provider.
	 */
	private async acquireDefaultNewSession(token: CancellationToken, localFallbackSelectionReason?: SessionTypeSelectionReason): Promise<IChatSessionAcquisitionResult> {
		await whenAccountPolicySettled(this.accountPolicyGateService);
		const workspace = this.workspaceContextService.getWorkspace();
		const defaultTypeAndReason = getDefaultNewChatSessionTypeAndReasonFromServices(this.configurationService, this.chatSessionsService, this.storageService, workspace, this.agentHostEnablementService.enabled.get(), { localChatHidden: this.localChatAvailabilityService.hidden.get() }, this.agentHostEnablementService.managedSandboxEnforced.get(), requiresCopilotAgentHost(this.managedSettingsService, this.configurationService));
		if (defaultTypeAndReason.sessionType === localChatSessionType) {
			return { modelRef: this.chatService.startNewLocalSession(ChatAgentLocation.Chat, { debugOwner: 'ChatViewPane#acquireDefaultNewSession', sessionTypeSelectionReason: localFallbackSelectionReason ?? defaultTypeAndReason.selectionReason }) };
		}
		const resource = getNewChatSessionResource(defaultTypeAndReason.sessionType);
		// Whether no agent of the session type is available, rather than one failing to start
		let unavailable = false;
		try {
			const modelRef = await this.chatService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, token, 'ChatViewPane#acquireDefaultNewSession', defaultTypeAndReason.selectionReason);
			unavailable = !modelRef;
			const refusal = modelRef ? undefined : this.getLocalChatFallbackRefusal('unavailable');
			if (refusal) {
				throw new Error(refusal);
			}
			return {
				modelRef,
				localFallbackSelectionReason: getLocalFallbackSessionTypeSelectionReason(defaultTypeAndReason.sessionType, !!modelRef, localFallbackSelectionReason),
			};
		} catch (error) {
			// A cancellation means the caller (e.g. `startNewLocalSession`)
			// deliberately preempted this resolution; propagate it so the
			// initial `applyModel` bails instead of creating a fallback session.
			if (isCancellationError(error)) {
				throw error;
			}
			const refusal = this.getLocalChatFallbackRefusal(unavailable ? 'unavailable' : 'failed');
			if (refusal) {
				this.notificationService.error(refusal);
				throw error;
			}
			this.logService.warn(`[ChatViewPane] Failed to acquire default agent-host session, falling back to local`, error);
			return {
				modelRef: undefined,
				localFallbackSelectionReason: getLocalFallbackSessionTypeSelectionReason(defaultTypeAndReason.sessionType, false, localFallbackSelectionReason),
			};
		}
	}

	private async acquireTransferredOrPersistedSession(token: CancellationToken, debugOwner: string): Promise<IChatSessionAcquisitionResult> {
		const sessionResource = this.getTransferredOrPersistedSessionInfo();
		if (!sessionResource) {
			return { modelRef: undefined };
		}

		let modelRef: IChatModelReference | undefined;
		try {
			modelRef = await this.chatService.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, token, debugOwner);
		} catch (error) {
			if (isCancellationError(error)) {
				throw error;
			}
			// The persisted session may be gone, for example when its agent host was replaced; start a new one instead.
			this.logService.warn(`ChatViewPane: failed to restore ${sessionResource.toString()}, starting a new session`, error);
		}
		if (!modelRef) {
			return {
				modelRef: undefined,
				localFallbackSelectionReason: getLocalFallbackSessionTypeSelectionReason(getChatSessionType(sessionResource), false),
			};
		}

		if (this.shouldSkipRestoredSession(sessionResource, modelRef.object)) {
			modelRef.dispose();
			return { modelRef: undefined };
		}

		return { modelRef };
	}

	private shouldSkipRestoredSession(sessionResource: URI, model: IChatModel): boolean {
		if (model.hasRequests) {
			return false;
		}
		const sessionType = getChatSessionType(sessionResource);
		// An empty draft of a harness that policy disables can only show the read-only banner.
		if (isUntitledChatSession(sessionResource) && isLocalAgentHostSessionTypeDisabledByPolicy(sessionType, this.configurationService)) {
			return true;
		}
		const workspace = this.workspaceContextService.getWorkspace();
		const defaultType = getDefaultNewChatSessionType(this.configurationService, this.chatSessionsService, this.storageService, workspace, this.agentHostEnablementService.enabled.get(), { localChatHidden: this.localChatAvailabilityService.hidden.get() }, this.agentHostEnablementService.managedSandboxEnforced.get(), requiresCopilotAgentHost(this.managedSettingsService, this.configurationService));
		return defaultType !== localChatSessionType
			&& sessionType === localChatSessionType;
	}

	/**
	 * Reports the chat of `sessionResource` as one that the user brought up, also where the view shows it already, such as
	 * one it restored, or one the user picks again in a sessions list, which is reported again.
	 */
	reportOpened(sessionResource: URI): void {
		this.reportShown(sessionResource, 'open');
	}

	/**
	 * Reports the chat of `sessionResource` as one that it restores, also where the view shows it already as opened, such
	 * as the last chat of where the user moved the window's folder.
	 */
	reportRestored(sessionResource: URI): void {
		this.reportShown(sessionResource, 'restore');
	}

	/** Reports the chat of `sessionResource`, where the view shows it, as shown for `reason` ({@link shownSession}). */
	reportShown(sessionResource: URI, reason: IChatViewHostShownSession['reason']): void {
		const shown = this._shownSession.get();
		// Each time the user opens it, also where it is reported as opened already, as where it works may matter again
		if (shown && (reason === 'open' || shown.reason !== reason) && isEqual(shown.resource, sessionResource)) {
			this._shownSession.set({ resource: sessionResource, reason }, undefined);
			this._shownReports++;
		}
	}

	/** Reports the chat its widget shows now, such as the session that its first request made, which the user did not pick. */
	private readonly localChatCommit = this._register(new MutableDisposable());

	/**
	 * A new Local chat keeps its model as its first request is accepted, so no change of the shown model reports its commit:
	 * the first request added to it does ({@link shownSession}, `commit`).
	 */
	private trackLocalChatCommit(): void {
		const model = this._widget?.viewModel?.model;
		if (!model || getChatSessionType(model.sessionResource) !== localChatSessionType || model.getRequests().length > 0) {
			this.localChatCommit.clear();
			return;
		}
		this.localChatCommit.value = model.onDidChange(e => {
			if (e.kind === 'addRequest' && this._widget?.viewModel?.model === model) {
				this.localChatCommit.clear();
				this.updateShownSession('commit');
			}
		});
	}

	private onDidChangeShownModel(e: IChatWidgetViewModelChangeEvent): void {
		this.updateShownSession(e.committed ? 'commit' : undefined);
		this.trackLocalChatCommit();
	}

	/** Reports the chat that the view shows now ({@link shownSession}), as its widget's chat changes. */
	private updateShownSession(reason: IChatViewHostShownSession['reason'] = this._showReason): void {
		const shownResource = this._widget.viewModel?.sessionResource;
		this._shownSession.set(shownResource && { resource: shownResource, reason }, undefined);
		this._shownReports++;
	}

	/** @param showReason why it shows the chat ({@link shownSession}). */
	private async showModel(token: CancellationToken, modelRef?: IChatModelReference | undefined, startNewSession = true, ignoreTransferredSession = false, inputBeforeLoad?: string, localFallbackSelectionReason?: SessionTypeSelectionReason, showReason: IChatViewHostShownSession['reason'] = 'open'): Promise<IChatModel | undefined> {
		if (token.isCancellationRequested || this._store.isDisposed) {
			modelRef?.dispose();
			return undefined;
		}
		const oldModelResource = this._widget.viewModel?.sessionResource;
		if (oldModelResource) {
			this.widgetViewStates.set(getComparisonKey(oldModelResource), this._widget.getViewState());
		}
		// Baseline draft for preserving text typed during loading. `loadSession`
		// opens its load window before calling us, so it passes its own baseline;
		// otherwise this call's own await is the load window. See #325323.
		const baselineInput = inputBeforeLoad ?? this._widget?.getInput() ?? '';

		let ref: IChatModelReference | undefined;
		if (startNewSession) {
			if (modelRef) {
				ref = modelRef;
			} else if (!ignoreTransferredSession && this.chatService.transferredSessionResource) {
				ref = await this.chatService.acquireOrLoadSession(this.chatService.transferredSessionResource, ChatAgentLocation.Chat, token, 'ChatViewPane#showModel');
			} else {
				const defaultSession = await this.acquireDefaultNewSession(token, localFallbackSelectionReason);
				ref = defaultSession.modelRef
					?? this.chatService.startNewLocalSession(ChatAgentLocation.Chat, { debugOwner: 'ChatViewPane#showModel', sessionTypeSelectionReason: defaultSession.localFallbackSelectionReason });
			}
			if (!ref) {
				throw new Error('Could not start chat session');
			}
		}

		if (token.isCancellationRequested || this._store.isDisposed) {
			ref?.dispose();
			return undefined;
		}

		const model = ref?.object;
		const transition = this._store.add(new DisposableStore());
		const pendingRef = transition.add(new MutableDisposable<IChatModelReference>());
		pendingRef.value = ref;
		const transitionToken = cancelOnDispose(transition);
		transition.add(token.onCancellationRequested(() => this._store.delete(transition)));
		try {
			const contribution = model ? await raceCancellation(this.resolveChatSessionContribution(getChatSessionType(model.sessionResource)), transitionToken) : undefined;
			if (model && isUntitledChatSession(model.sessionResource) && !transitionToken.isCancellationRequested) {
				await raceCancellation(this.provisionalSessionService.prepareSessionConfig(model.sessionResource, transitionToken), transitionToken);
			}

			if (transitionToken.isCancellationRequested) {
				return undefined;
			}

			// Rebind before releasing the old model, whose disposal otherwise clears the widget.
			const previousRef = this.modelRef.clearAndLeak();
			this.modelRef.value = pendingRef.clearAndLeak();
			try {
				if (model) {
					if (contribution) {
						this._widget.lockToCodingAgent(contribution.name, contribution.displayName, getChatSessionType(model.sessionResource), contribution.agentHostProviderId);
					} else {
						this._widget.unlockFromCodingAgent();
					}
					this.viewState.sessionResource = model.sessionResource;
					// The reason holds only while the model is set, so a chat shown meanwhile never takes another's reason
					this._showReason = showReason;
					try {
						setModelPreservingInputTypedWhileLoading(this._widget, baselineInput, () => this._widget.setModel(model));
					} finally {
						this._showReason = 'open';
					}
					const widgetViewState = this.widgetViewStates.get(getComparisonKey(model.sessionResource));
					if (widgetViewState) {
						this._widget.restoreViewState(widgetViewState);
					}
				} else {
					this._widget.setModel(model);
				}
			} finally {
				previousRef?.dispose();
			}
		} finally {
			this._store.delete(transition);
		}
		this.setBoundChatResource(model?.sessionResource);

		// Update title control
		this.titleControl?.update(model);

		// Update the toolbar context with new sessionId
		this.updateActions();

		// Mark the old model as read when closing unless explicitly marked unread.
		// Deferred because setRead fires _onDidChangeSessions which synchronously
		// re-renders the sessions list (~250ms), and that doesn't need to block
		// the new chat from displaying.
		if (oldModelResource) {
			const capturedOldResource = oldModelResource;
			disposableTimeout(() => {
				const oldSession = this.agentSessionsService.model.getSession(capturedOldResource);
				if (oldSession && !oldSession.isMarkedUnread()) {
					oldSession.setRead(true);
				}
			}, 0, this._store);
		}

		return model;
	}

	/**
	 * Expose the chat session the widget is bound to on the DOM so test
	 * automation can synchronize with session swaps without polling timeouts.
	 * Mirrors the signal exposed by `ChatEditor` and the Agents Window's
	 * `ChatView`.
	 */
	private setBoundChatResource(sessionResource: URI | undefined): void {
		if (!this.viewPaneContainer) {
			return;
		}
		if (sessionResource) {
			this.viewPaneContainer.dataset.boundChatResource = sessionResource.toString();
		} else {
			delete this.viewPaneContainer.dataset.boundChatResource;
		}
	}

	private async resolveChatSessionContribution(sessionType: string): Promise<ResolvedChatSessionsExtensionPoint | undefined> {
		if (sessionType === localChatSessionType) {
			return undefined;
		}

		let canResolve = false;
		try {
			canResolve = await this.chatSessionsService.canResolveChatSession(sessionType);
		} catch (error) {
			this.logService.warn(`Failed to resolve chat session type '${sessionType}' for locking`, error);
		}

		return canResolve ? this.chatSessionsService.getChatSessionContribution(sessionType) : undefined;
	}

	private async clear(): Promise<void> {
		// Cancel any in-flight loadSession call to prevent it from
		// overwriting the fresh session we are about to create.
		this.loadSessionCts.value?.cancel();

		// Grab the widget's latest view state because it will be loaded back into the widget
		this.updateViewState();
		await this.showModel(CancellationToken.None);

		// Update the toolbar context with new sessionId
		this.updateActions();
	}

	/** @param showReason why it shows the chat ({@link shownSession}). */
	async loadSession(sessionResource: URI, sessionTypeSelectionReason?: SessionTypeSelectionReason, showReason: IChatViewHostShownSession['reason'] = 'open'): Promise<IChatModel | undefined> {
		const t0 = Date.now();
		this.logService.trace(`[ChatViewPane] loadSession start uri=${sessionResource.toString()}`);

		// Opens while the workbench restores, and of new chats, are not user opens.
		const alreadyShown = isEqual(this._widget?.viewModel?.sessionResource, sessionResource);
		this.loadSessionCts.value?.cancel();
		const cts = this.loadSessionCts.value = new CancellationTokenSource();
		const token = cts.token;
		const shownReports = this._shownReports;
		const open = this._openDiagnostics.value = !isUntitledChatSession(sessionResource) && this.layoutService.isRestored()
			? this.chatOpenDiagnosticsService.startOpen('panel', sessionResource, token, alreadyShown)
			: undefined;
		this._loadingSessionCount++;
		try {
			// Capture the input draft up front: the load window (clear + acquire below)
			// opens before `showModel` binds, so text typed during loading must be
			// baselined here to be preserved rather than erased. See #325323.
			const inputBeforeLoad = this._widget?.getInput() ?? '';

			// An explicit selection supersedes restoration, including optional picker preparation.
			this._applyModelCts.value?.cancel();

			if (token.isCancellationRequested) {
				this.logService.trace(`[ChatViewPane] loadSession done total=${Date.now() - t0}ms uri=${sessionResource.toString()} cancelled=true phase=preAcquire`);
				return undefined;
			}

			open?.mark('selectionHandled');

			const loadedModel = await this.progressService.withProgress({ location: ChatViewId, delay: 200 }, async () => {
				let queue: Promise<void> = Promise.resolve();
				let didAcquireSession = false;

				// New chats swap directly to their empty state instead of exposing an unbound widget.
				const clearWidget = isUntitledChatSession(sessionResource) ? undefined : disposableTimeout(() => {
					// Only clear the current model if this loadSession call is still the active one
					// and has not been cancelled. This preserves the "last call wins" behavior.
					if (token.isCancellationRequested || this.loadSessionCts.value !== cts) {
						return;
					}
					// clear current model without starting a new one
					queue = this.showModel(token, undefined, false).then(() => { });
				}, 100);
				const clearWidgetCancellationListener = token.onCancellationRequested(() => clearWidget?.dispose());

				try {
					const newModelRef = await this.chatService.acquireOrLoadSession(sessionResource, ChatAgentLocation.Chat, token, 'ChatViewPane#loadSession', sessionTypeSelectionReason);
					didAcquireSession = !!newModelRef;
					clearWidget?.dispose();
					await queue;

					if (token.isCancellationRequested) {
						newModelRef?.dispose();
						this.logService.trace(`[ChatViewPane] loadSession done total=${Date.now() - t0}ms uri=${sessionResource.toString()} cancelled=true phase=postAcquire`);
						return undefined;
					}

					const localFallbackSelectionReason = getLocalFallbackSessionTypeSelectionReason(getChatSessionType(sessionResource), !!newModelRef);
					const result = await this.showModel(token, newModelRef, true, false, inputBeforeLoad, localFallbackSelectionReason, showReason);
					this.logService.trace(`[ChatViewPane] loadSession done total=${Date.now() - t0}ms uri=${sessionResource.toString()}`);
					return result;
				} catch (err) {
					clearWidget?.dispose();
					await queue;

					if (token.isCancellationRequested) {
						this.logService.trace(`[ChatViewPane] loadSession done total=${Date.now() - t0}ms uri=${sessionResource.toString()} cancelled=true phase=error`);
						return undefined;
					}

					// Recover by starting a fresh empty session so the widget
					// is not left in a broken state without title or back button.
					this.logService.error(`Failed to load chat session '${sessionResource.toString()}'`, err);
					this.notificationService.error(localize('chat.loadSessionFailed', "Failed to open chat session: {0}", toErrorMessage(err)));
					const localFallbackSelectionReason = getLocalFallbackSessionTypeSelectionReason(getChatSessionType(sessionResource), didAcquireSession);
					const result = await this.showModel(token, undefined, true, false, inputBeforeLoad, localFallbackSelectionReason);
					this.logService.trace(`[ChatViewPane] loadSession done total=${Date.now() - t0}ms uri=${sessionResource.toString()} error=true`);
					return result;
				} finally {
					clearWidgetCancellationListener.dispose();
				}
			});

			// Another chat shown instead of the requested one means the load failed.
			if (loadedModel && isEqual(loadedModel.sessionResource, sessionResource)) {
				open?.complete(this._widget?.visible && !this.element.ownerDocument.hidden);
			} else if (!token.isCancellationRequested) {
				open?.fail(new Error('Another chat was shown instead of the requested one'));
			}
			// The chat it shows is reported once for this load: a chat it set is reported already, such as one it showed
			// already is not, and a load that a later one superseded reports nothing, so the latest open's reason stands
			if (!token.isCancellationRequested && this._shownReports === shownReports) {
				this.reportShown(sessionResource, showReason);
			}
			return loadedModel;
		} catch (error) {
			open?.fail(error);
			throw error;
		} finally {
			open?.end();
			this._loadingSessionCount--;
			this.sessionsLayoutScheduler?.schedule();
		}
	}

	//#endregion

	override focus(): void {
		super.focus();

		this.focusInput();
	}

	focusInput(): void {
		// Showing only the sessions, the Chat view has no input of its own: its sessions take focus
		if (this.chatViewHostService.sessionsOnly.get()) {
			this.sessionsControl?.focus();
			return;
		}
		if (this._showsNewChatComposer.get()) {
			this._newChatComposerView?.composer.focus();
			return;
		}
		this._widget.focusInput();
	}

	focusSessions(): boolean {
		if (this.sessionsContainer?.style.display === 'none') {
			return false; // not visible
		}

		this.sessionsControl?.focus();

		return true;
	}

	//#region Layout

	private layoutingBody = false;

	private relayout(): void {
		// Showing only its sessions, the view lays them out though its chat widget is hidden
		if (!this._widget || !(this.chatViewHostService.sessionsOnly.get() ? this.isBodyVisible() : this._widget.visible || this._showsNewChatComposer.get())) {
			return;
		}

		if (this.lastDimensions) {
			this.layoutBody(this.lastDimensions.height, this.lastDimensions.width);
		}
	}

	private relayoutForInputHeight(): void {
		if (this.layoutingBody || !this._widget?.visible || !this.lastDimensions) {
			return;
		}

		this.layoutChatAndSessions(this.lastDimensions.height, this.lastDimensions.width, false);
	}

	protected override layoutBody(height: number, width: number): void {
		if (this.layoutingBody) {
			return; // prevent re-entrancy
		}

		this.layoutingBody = true;
		try {
			this.doLayoutBody(height, width);
		} finally {
			this.layoutingBody = false;
		}
	}

	private doLayoutBody(height: number, width: number): void {
		super.layoutBody(height, width);

		this.lastDimensions = { height, width };
		this.layoutChatAndSessions(height, width, true);
	}

	private layoutChatAndSessions(height: number, width: number, layoutInput: boolean): void {
		let remainingHeight = height;
		const remainingWidth = width;

		// Voice bar is now inside the input container, no separate height deduction needed

		// Title Control
		const titleHeight = this.titleControl?.getHeight() ?? 0;
		remainingHeight -= titleHeight;

		// Sessions Control
		const { heightReduction, widthReduction } = this.layoutSessionsControl(remainingHeight, remainingWidth);

		// In stacked mode the sessions viewer sits above the chat widget, so the
		// widget's layout height is reduced by `heightReduction`. However, the input
		// part's max-height needs to be based on the full `remainingHeight` (before
		// the sessions viewer deduction) so the input can grow freely. As the input
		// grows, an autorun triggers relayout which shrinks the sessions viewer,
		// giving the widget more space and converging to the right sizes.
		const inputMaxHeight = this.sessionsViewerOrientation === AgentSessionsViewerOrientation.Stacked ? remainingHeight : undefined;

		// Chat Widget
		this._widget.setWelcomeContentOffset(titleHeight + heightReduction);
		if (layoutInput) {
			this._widget.setInputPartMaxHeightOverride(inputMaxHeight);
			this._widget.layout(remainingHeight - heightReduction, remainingWidth - widthReduction);
		} else {
			layoutChatWidgetForInputHeight(this._widget, inputMaxHeight, remainingHeight - heightReduction, remainingWidth - widthReduction);
		}
		if (this._showsNewChatComposer.get()) {
			this._newChatComposerView?.composer.layout(remainingWidth - widthReduction, Math.max(0, remainingHeight - heightReduction));
		}

		// Remember last dimensions per orientation
		this.lastDimensionsPerOrientation.set(this.sessionsViewerOrientation, { height, width });
	}

	private layoutSessionsControl(height: number, width: number): { heightReduction: number; widthReduction: number } {
		let heightReduction = 0;
		let widthReduction = 0;

		if (!this.sessionsContainer || !this.sessionsControlContainer || !this.sessionsControl || !this.viewPaneContainer || !this.sessionsTitleContainer || !this.sessionsTitle) {
			return { heightReduction, widthReduction };
		}

		const oldSessionsViewerOrientation = this.sessionsViewerOrientation;
		let newSessionsViewerOrientation: AgentSessionsViewerOrientation;
		const sessionsOnly = !!this.chatViewHostService.sessionsOnly.get();
		switch (sessionsOnly ? 'stacked' : this.sessionsViewerOrientationConfiguration) {
			// Stacked
			case 'stacked':
				newSessionsViewerOrientation = AgentSessionsViewerOrientation.Stacked;
				break;
			// Update orientation based on available width
			default:
				newSessionsViewerOrientation = width >= ChatViewPane.SESSIONS_SIDEBAR_VIEW_MIN_WIDTH ? AgentSessionsViewerOrientation.SideBySide : AgentSessionsViewerOrientation.Stacked;
		}

		this.sessionsViewerOrientation = newSessionsViewerOrientation;

		if (newSessionsViewerOrientation === AgentSessionsViewerOrientation.SideBySide) {
			this.viewPaneContainer.classList.toggle('sessions-control-orientation-sidebyside', true);
			this.viewPaneContainer.classList.toggle('sessions-control-orientation-stacked', false);
			this.sessionsViewerOrientationContext.set(AgentSessionsViewerOrientation.SideBySide);
		} else {
			this.viewPaneContainer.classList.toggle('sessions-control-orientation-sidebyside', false);
			this.viewPaneContainer.classList.toggle('sessions-control-orientation-stacked', true);
			this.sessionsViewerOrientationContext.set(AgentSessionsViewerOrientation.Stacked);
		}

		if (oldSessionsViewerOrientation !== this.sessionsViewerOrientation) {
			const updatePromise = this.sessionsControl.update(); // Changing orientation has an impact to grouping, so we need to update

			// Switching to side-by-side, reveal the current session after elements have loaded
			if (this.sessionsViewerOrientation === AgentSessionsViewerOrientation.SideBySide) {
				updatePromise.then(didUpdate => {
					if (!didUpdate) {
						return;
					}

					const sessionResource = this._widget?.viewModel?.sessionResource;
					if (sessionResource) {
						this.sessionsControl?.reveal(sessionResource);
					}
				});
			}
		}

		// Ensure visibility is in sync before we layout
		const { visible: sessionsContainerVisible } = this.updateSessionsControlVisibility();

		// Handle Sash (only visible in side-by-side)
		if (!sessionsContainerVisible || this.sessionsViewerOrientation === AgentSessionsViewerOrientation.Stacked) {
			this.sessionsViewerSashDisposables.clear();
			this.sessionsViewerSash = undefined;
		} else if (this.sessionsViewerOrientation === AgentSessionsViewerOrientation.SideBySide) {
			if (!this.sessionsViewerSashDisposables.value && this.viewPaneContainer) {
				this.createSessionsViewerSash(this.viewPaneContainer, height, width);
			}
		}

		if (!sessionsContainerVisible) {
			return { heightReduction: 0, widthReduction: 0 };
		}

		const sessionsTitleHeight = this.sessionsTitleContainer.offsetHeight;
		let availableSessionsHeight = height - sessionsTitleHeight;
		let reservedChatWidgetHeight = 0;
		if (this.sessionsViewerOrientation === AgentSessionsViewerOrientation.Stacked) {
			reservedChatWidgetHeight = sessionsOnly ? 0 : Math.max(ChatViewPane.MIN_CHAT_WIDGET_HEIGHT, this._widget?.input?.height.get() ?? 0);
			availableSessionsHeight -= reservedChatWidgetHeight;

			// With content in the center of the empty chat, the Chat view's own list only takes the height of its rows,
			// so the content centers on the whole view, but it keeps some rows when the view is short. A provided list
			// takes the height it gets
			const welcomeContentHeight = this._widget?.welcomeContentHeight.get() ?? 0;
			const sessionsContentHeight = this.agentSessionsControl?.contentHeight ?? 0;
			if (welcomeContentHeight > 0 && sessionsContentHeight > 0) {
				availableSessionsHeight = Math.min(
					availableSessionsHeight,
					sessionsContentHeight,
					Math.max(ChatViewPane.MIN_SESSIONS_HEIGHT_WITH_WELCOME_CONTENT, availableSessionsHeight - welcomeContentHeight - ChatViewPane.WELCOME_CONTENT_PADDING)
				);
			}
		} else {
			availableSessionsHeight -= this.sessionsNewButtonContainer?.offsetHeight ?? 0;
		}
		availableSessionsHeight = Math.max(0, availableSessionsHeight);

		// Show as sidebar
		if (this.sessionsViewerOrientation === AgentSessionsViewerOrientation.SideBySide) {
			const sessionsViewerSidebarWidth = this.computeEffectiveSideBySideSessionsSidebarWidth(width);

			this.sessionsControlContainer.style.height = `${availableSessionsHeight}px`;
			this.sessionsControlContainer.style.width = `${sessionsViewerSidebarWidth}px`;
			this.sessionsControl.layout(availableSessionsHeight, sessionsViewerSidebarWidth);
			this.sessionsViewerSash?.layout();

			heightReduction = 0; // side by side to chat widget
			widthReduction = sessionsViewerSidebarWidth + ChatViewPane.SESSIONS_SIDEBAR_BORDER_WIDTH;
		}

		// Show stacked
		else {
			this.sessionsControlContainer.style.height = `${availableSessionsHeight}px`;
			this.sessionsControlContainer.style.width = ``;
			this.sessionsControl.layout(availableSessionsHeight, width);

			heightReduction = sessionsTitleHeight + availableSessionsHeight;
			widthReduction = 0; // stacked on top of the chat widget
		}

		return { heightReduction, widthReduction };
	}

	private computeEffectiveSideBySideSessionsSidebarWidth(width: number, sessionsViewerSidebarWidth = this.sessionsViewerSidebarWidth): number {
		return Math.max(
			ChatViewPane.SESSIONS_SIDEBAR_MIN_WIDTH,			// never smaller than min width for side by side sessions
			Math.min(
				sessionsViewerSidebarWidth,
				width - ChatViewPane.CHAT_WIDGET_DEFAULT_WIDTH	// never so wide that chat widget is smaller than default width
			)
		);
	}

	getLastDimensions(orientation: AgentSessionsViewerOrientation): { height: number; width: number } | undefined {
		return this.lastDimensionsPerOrientation.get(orientation);
	}

	private createSessionsViewerSash(container: HTMLElement, height: number, width: number): void {
		const disposables = this.sessionsViewerSashDisposables.value = new DisposableStore();

		const sash = this.sessionsViewerSash = disposables.add(new Sash(container, {
			getVerticalSashLeft: () => {
				const sessionsViewerSidebarWidth = this.computeEffectiveSideBySideSessionsSidebarWidth(this.lastDimensions?.width ?? width);
				const { position } = this.getViewPositionAndLocation();
				if (position === Position.RIGHT) {
					return (this.lastDimensions?.width ?? width) - sessionsViewerSidebarWidth;
				}

				return sessionsViewerSidebarWidth;
			}
		}, { orientation: Orientation.VERTICAL }));

		let sashStartWidth: number | undefined;
		disposables.add(sash.onDidStart(() => sashStartWidth = this.sessionsViewerSidebarWidth));
		disposables.add(sash.onDidEnd(() => sashStartWidth = undefined));

		disposables.add(sash.onDidChange(e => {
			if (sashStartWidth === undefined || !this.lastDimensions) {
				return;
			}

			const { position } = this.getViewPositionAndLocation();
			const delta = e.currentX - e.startX;
			const newWidth = position === Position.RIGHT ? sashStartWidth - delta : sashStartWidth + delta;

			if (newWidth < ChatViewPane.SESSIONS_SIDEBAR_SNAP_THRESHOLD) {
				this.updateConfiguredSessionsViewerOrientation('stacked'); // snap to stacked when sized small enough
				return;
			}

			this.sessionsViewerSidebarWidth = this.computeEffectiveSideBySideSessionsSidebarWidth(this.lastDimensions.width, newWidth);
			this.viewState.sessionsSidebarWidth = this.sessionsViewerSidebarWidth;

			this.layoutBody(this.lastDimensions.height, this.lastDimensions.width);
		}));

		disposables.add(sash.onDidReset(() => {
			this.sessionsViewerSidebarWidth = ChatViewPane.SESSIONS_SIDEBAR_DEFAULT_WIDTH;
			this.viewState.sessionsSidebarWidth = this.sessionsViewerSidebarWidth;

			this.relayout();
		}));
	}

	//#endregion

	override saveState(): void {

		// Don't do saveState when no widget, or no viewModel in which case
		// the state has not yet been restored - in that case the default
		// state would overwrite the real state
		if (this._widget?.viewModel) {
			this._widget.saveState();

			this.updateViewState();
			this.memento.saveMemento();
		}

		super.saveState();
	}

	private updateViewState(viewState?: IChatModelInputState): void {
		const newViewState = viewState ?? this._widget.getInputState();
		if (newViewState) {
			for (const [key, value] of Object.entries(newViewState)) {
				(this.viewState as Record<string, unknown>)[key] = value; // Assign all props to the memento so they get saved
			}
		}
	}

	override shouldShowWelcome(): boolean {
		const noPersistedSessions = !this.chatService.hasSessions();
		const hasCoreAgent = this.chatAgentService.getAgents().some(agent => agent.isCore && agent.locations.includes(ChatAgentLocation.Chat));
		const hasDefaultAgent = this.chatAgentService.getDefaultAgent(ChatAgentLocation.Chat) !== undefined; // only false when Hide AI Features has run and unregistered the setup agents
		const shouldShow = !hasCoreAgent && (!hasDefaultAgent || !this._widget?.viewModel && noPersistedSessions);

		this.logService.trace(`ChatViewPane#shouldShowWelcome() = ${shouldShow}: hasCoreAgent=${hasCoreAgent} hasDefaultAgent=${hasDefaultAgent} || noViewModel=${!this._widget?.viewModel} && noPersistedSessions=${noPersistedSessions}`);

		return !!shouldShow;
	}

	getMatchingWelcomeView(): IChatViewsWelcomeDescriptor | undefined {
		return this.welcomeController?.getMatchingWelcomeView();
	}

	override getActionsContext(): IChatViewTitleActionContext | undefined {
		return this._widget?.viewModel ? {
			sessionResource: this._widget.viewModel.sessionResource,
			inputUri: this._widget.inputPart.inputUri,
			$mid: MarshalledId.ChatViewContext
		} : undefined;
	}

}
