/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { Gesture, EventType as TouchEventType } from '../../../../../../base/browser/touch.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { IAction, toAction } from '../../../../../../base/common/actions.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, IObservable, IReader, observableSignal } from '../../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { ActionListItemKind, IActionListDelegate, IActionListItem, IActionListItemHover, IActionListItemInlineToggle, IActionListOptions } from '../../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { createAgentHostSandboxToggle, equalsAgentHostSandboxTogglePresentation, getAgentHostSandboxCollapsedState, preserveAgentHostSandboxToggleSelection } from '../../../../../../platform/agentHost/browser/agentHostSandboxToggle.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { AgentSandboxEnabledSettingValue, isAgentSandboxEnabledValue } from '../../../../../../platform/sandbox/common/settings.js';
import { maybeConfirmElevatedPermissionLevel } from '../../../../chat/common/chatPermissionWarnings.js';
import { ChatConfiguration, ChatPermissionLevel, isChatPermissionLevel } from '../../../../chat/common/constants.js';
import { getOrganizationDefaultApprovalLevel } from '../../../../chat/common/agentHostConfigPolicy.js';
import { equalsUnavailablePermissionLevels, getOfferedPermissionLevels, getPermissionLevelBadge, getPermissionLevelUnavailablePresentation, IModePickerPermissions, IPermissionLevelUnavailablePresentation, IUnavailablePermissionLevel } from '../../../../chat/browser/agentSessions/agentHost/agentHostModePickerPresentation.js';
import { reportNewChatPickerClosed } from '../../../browser/newChatPickerTelemetry.js';

const devContainerSandboxDocumentationUrl = 'https://aka.ms/vscode-sandboxing-devcontainers';

/**
 * Strategy for the per-provider parts of {@link PermissionPicker}: how to read
 * back the current level (if at all), whether the picker should be visible
 * given the active session, and where to write the user's selection.
 *
 * Implementations live with the provider they back (e.g.
 * `AgentHostPermissionPickerDelegate` in the agent-host folder).
 */
export interface IPermissionPickerDelegate {
	readonly isPolicyRestricted?: () => boolean;
	/**
	 * If provided, the picker's trigger label reactively tracks this. If
	 * omitted, the picker manages its own internal state and starts at
	 * {@link ChatPermissionLevel.Default}.
	 */
	readonly currentPermissionLevel?: IObservable<ChatPermissionLevel | undefined>;

	/**
	 * If provided, the picker hides itself when this is `false`. Used by
	 * delegates whose applicability depends on the active session.
	 */
	readonly isApplicable?: IObservable<boolean>;

	/** Whether the picker is temporarily unavailable while its backing config resolves. */
	readonly isResolving?: IObservable<boolean>;

	/**
	 * The ordered set of permission levels the picker should offer. When
	 * omitted, the picker offers the default Copilot set
	 * (`Default` / `Bypass` / `Autopilot`). Agent-host sessions offer the
	 * supported subset of `Default` / `Assisted` / `Bypass`.
	 */
	readonly availableLevels?: readonly ChatPermissionLevel[];

	/** Supported levels the session does not currently allow. They are shown disabled and are never selectable. */
	readonly unavailableLevels?: IObservable<readonly IUnavailablePermissionLevel[]>;

	/**
	 * The setting id the elevated-level warning dialog links to as "make this
	 * the default". Defaults to `chat.permissions.default`; agent-host sessions
	 * pass `chat.defaultConfiguration`.
	 */
	readonly defaultSettingKey?: string;
	getPermissionLevelMeta(level: ChatPermissionLevel, meta: IPermissionLevelMeta): IPermissionLevelMeta;

	/**
	 * Called after the user selects a level (and any required confirmation
	 * dialog has been accepted).
	 */
	setPermissionLevel(level: ChatPermissionLevel): void | Promise<void>;

	/**
	 * Optional hover content for delegates that need provider-specific copy.
	 */
	getPermissionLevelHover?(level: ChatPermissionLevel, meta: IPermissionLevelMeta): string | undefined;
	readonly isSandboxToggleApplicable?: () => boolean;
	readonly getSandboxToggleSettingId?: () => string | undefined;
	/** Tracks asynchronous setting ID changes, including agent host switches. */
	readonly sandboxToggleSettingId?: IObservable<string | undefined>;
	readonly getSandboxToggleProvider?: () => string | undefined;
	readonly sandboxEnabled?: IObservable<boolean | undefined>;
	readonly sandboxConfirmedEnabled?: IObservable<boolean | undefined>;
	readonly sandboxApplyFailed?: IObservable<boolean>;
	readonly sandboxSelectionRejected?: IObservable<boolean>;
	readonly sandboxDevContainer?: IObservable<boolean>;
	readonly sandboxDevContainerSupported?: IObservable<boolean | undefined>;
	setSandboxEnabled?(enabled: boolean): void | Promise<void>;
	readonly managedSandboxEnforced?: IObservable<boolean>;
	readonly managedSandboxAllowsBypass?: IObservable<boolean>;
	readonly sandboxToggleConfigurationKeys?: readonly string[];
}

export interface IPermissionLevelMeta {
	readonly label: string;
	readonly detail: string;
	readonly icon: ThemeIcon;
	readonly hover?: string;
}

/** Default level set offered when a delegate does not specify {@link IPermissionPickerDelegate.availableLevels}. */
export const DEFAULT_PERMISSION_LEVELS: readonly ChatPermissionLevel[] = [
	ChatPermissionLevel.Default,
	ChatPermissionLevel.AutoApprove,
	ChatPermissionLevel.Autopilot,
];

export function getPermissionLevelMeta(level: ChatPermissionLevel): IPermissionLevelMeta {
	switch (level) {
		case ChatPermissionLevel.Assisted:
			return {
				label: localize('permissions.assisted', "Assisted permissions"),
				detail: localize('permissions.assisted.subtext', "Evaluates risk before running tools"),
				icon: Codicon.sparkle,
				hover: localize('permissions.assisted.description', "An LLM judge evaluates each tool call. If it doesn't approve the call, you decide whether to run it."),
			};
		case ChatPermissionLevel.AutoApprove:
			return {
				label: localize('permissions.autoApprove', "Allow all"),
				detail: localize('permissions.autoApprove.subtext', "Runs tool calls without asking"),
				icon: Codicon.warning,
			};
		case ChatPermissionLevel.Autopilot:
			return {
				label: localize('permissions.autopilot', "Autopilot (Preview)"),
				detail: localize('permissions.autopilot.subtext', "Works autonomously within permissions"),
				icon: Codicon.rocket,
				hover: localize('permissions.autopilot.description', "Auto-approve all tool calls and continue until the task is done. Autopilot may increase costs."),
			};
		case ChatPermissionLevel.Default:
		default:
			return {
				label: localize('permissions.default', "Default permissions"),
				detail: localize('permissions.default.subtext', "Asks when approval settings don't apply"),
				icon: Codicon.shield,
			};
	}
}

interface IPermissionItem {
	readonly level?: ChatPermissionLevel;
	readonly kind?: 'sandbox' | 'learnMore';
	readonly label: string;
	readonly icon: ThemeIcon;
	readonly checked: boolean;
}

export class PermissionPicker extends Disposable {

	protected _currentLevel: ChatPermissionLevel = ChatPermissionLevel.Default;
	protected _triggerElement: HTMLElement | undefined;
	protected readonly _renderDisposables = this._register(new DisposableStore());
	private readonly _pickerDisposables = this._register(new DisposableStore());
	private readonly _sandboxDefaultChanged = observableSignal(this);

	constructor(
		protected readonly _delegate: IPermissionPickerDelegate,
		@IActionWidgetService protected readonly actionWidgetService: IActionWidgetService,
		@IConfigurationService protected readonly configurationService: IConfigurationService,
		@IDialogService protected readonly dialogService: IDialogService,
		@IOpenerService protected readonly openerService: IOpenerService,
		@IStorageService protected readonly storageService: IStorageService,
		@ITelemetryService protected readonly telemetryService: ITelemetryService,
		@IHoverService protected readonly hoverService: IHoverService,
		@IAgentHostEnablementService private readonly agentHostEnablementService: IAgentHostEnablementService,
	) {
		super();
	}

	render(container: HTMLElement): HTMLElement {
		this._renderDisposables.clear();

		// Initialize the picker to reflect the configured default permission level
		// (`chat.permissions.default`) whenever it is (re-)rendered. If enterprise
		// policy disables global auto-approval, clamp to Default regardless of the
		// configured default so we never show an elevated level the user can't pick.
		const policyRestricted = this._isPolicyRestricted();
		const configuredDefault = this.configurationService.getValue<string>(ChatConfiguration.DefaultPermissionLevel);
		const initialLevel = isChatPermissionLevel(configuredDefault) ? configuredDefault : ChatPermissionLevel.Default;
		this._currentLevel = policyRestricted ? ChatPermissionLevel.Default : initialLevel;

		const slot = dom.append(container, dom.$('.sessions-chat-picker-slot.sessions-chat-permission-picker'));
		this._renderDisposables.add({ dispose: () => slot.remove() });

		const trigger = dom.append(slot, dom.$('a.action-label'));
		trigger.tabIndex = 0;
		trigger.role = 'button';
		this._triggerElement = trigger;

		this._updateTriggerLabel(trigger);
		if (this._delegate.getPermissionLevelHover) {
			this._renderDisposables.add(this.hoverService.setupDelayedHover(trigger, () => {
				const meta = this._getPermissionLevelMeta(this._currentLevel);
				return { content: this._getTriggerHover(this._currentLevel, meta), appearance: { showPointer: true } };
			}));
		}

		this._renderDisposables.add(Gesture.addTarget(trigger));
		for (const eventType of [dom.EventType.CLICK, TouchEventType.Tap]) {
			this._renderDisposables.add(dom.addDisposableListener(trigger, eventType, (e) => {
				dom.EventHelper.stop(e, true);
				this._showPicker();
			}));
		}

		this._renderDisposables.add(dom.addDisposableListener(trigger, dom.EventType.KEY_DOWN, (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				dom.EventHelper.stop(e, true);
				this._showPicker();
			}
		}));

		const currentPermissionLevel = this._delegate.currentPermissionLevel;
		if (currentPermissionLevel) {
			this._renderDisposables.add(autorun(reader => {
				const level = currentPermissionLevel.read(reader);
				if (level === undefined) {
					return;
				}
				this._currentLevel = level;
				this._updateTriggerLabel(trigger);
			}));
		}

		const isApplicable = this._delegate.isApplicable;
		if (isApplicable) {
			this._renderDisposables.add(autorun(reader => {
				const visible = isApplicable.read(reader);
				slot.style.display = visible ? '' : 'none';
				// Also collapse the wrapping `.action-item` that
				// `MenuWorkbenchToolBar` created for this picker — hiding only
				// the inner slot leaves the wrapper occupying its `min-width`
				// floor and produces a visible empty gap in the chip row when
				// the picker isn't applicable to the active session (e.g.
				// Claude agent host has no `autoApprove` in its schema).
				container.style.display = visible ? '' : 'none';
			}));
		}

		if (this._delegate.isResolving) {
			this._renderDisposables.add(autorun(reader => {
				const disabled = this._isTriggerDisabled(reader);
				slot.classList.toggle('resolving', disabled);
				trigger.ariaDisabled = String(disabled);
			}));
		}
		this._renderDisposables.add(autorun(reader => {
			this._delegate.isResolving?.read(reader);
			this._delegate.isApplicable?.read(reader);
			this._delegate.managedSandboxEnforced?.read(reader);
			this._delegate.sandboxEnabled?.read(reader);
			this._delegate.sandboxConfirmedEnabled?.read(reader);
			this._delegate.sandboxApplyFailed?.read(reader);
			this._delegate.sandboxSelectionRejected?.read(reader);
			this._delegate.sandboxDevContainer?.read(reader);
			this._delegate.sandboxDevContainerSupported?.read(reader);
			this._delegate.sandboxToggleSettingId?.read(reader);
			(this._delegate.managedSandboxAllowsBypass ?? this.agentHostEnablementService.managedSandboxAllowsBypass).read(reader);
			this._updateTriggerLabel(trigger);
		}));
		this._renderDisposables.add(this.configurationService.onDidChangeConfiguration(e => {
			if (this._affectsSandboxToggle(e)) {
				this._updateTriggerLabel(trigger);
			}
		}));

		return slot;
	}

	focus(): void {
		this._triggerElement?.focus();
	}

	setFocusable(focusable: boolean): void {
		if (this._triggerElement) {
			this._triggerElement.tabIndex = focusable ? 0 : -1;
		}
	}

	showPicker(): void {
		this._showPicker();
	}

	get presentation(): IModePickerPermissions {
		const level = this._delegate.currentPermissionLevel?.get() ?? this._currentLevel;
		const sandboxed = this._delegate.isSandboxToggleApplicable?.() === true && this._isSandboxingEnabled();
		const label = this._getPermissionLevelMeta(level).label;
		return {
			label,
			level,
			sandboxed,
		};
	}

	getActionListItems(isCurrentContext: () => boolean): readonly IActionListItem<IAction>[] {
		this._currentLevel = this._delegate.currentPermissionLevel?.get() ?? this._currentLevel;
		return this._getActionItems().map(item => {
			const permission = item.item;
			return {
				...item,
				filterItems: undefined,
				item: permission ? toAction({
					id: `permissionPicker.${permission.level ?? permission.kind}`,
					label: permission.label,
					checked: permission.level ? permission.checked : undefined,
					enabled: !item.disabled,
					run: () => this._selectItem(permission, isCurrentContext),
				}) : undefined,
			};
		});
	}

	private _getActionItems(): IActionListItem<IPermissionItem>[] {
		// Only pickers seeded from `chat.defaultConfiguration` start from the organization's default.
		const organizationDefault = this._delegate.defaultSettingKey === ChatConfiguration.DefaultConfiguration ? getOrganizationDefaultApprovalLevel(this.configurationService) : undefined;
		const items: IActionListItem<IPermissionItem>[] = this._getOfferedLevels().map(level => {
			const meta = this._getPermissionLevelMeta(level);
			const unavailable = this._getUnavailablePresentation(level);
			const disabled = !!unavailable;
			const hover = unavailable ? unavailable.hover : this._getPermissionLevelHover(level, meta);
			return {
				kind: ActionListItemKind.Action,
				...getPermissionLevelBadge(level, disabled, organizationDefault),
				group: { kind: ActionListItemKind.Header, title: '', icon: meta.icon },
				item: {
					level,
					label: meta.label,
					icon: meta.icon,
					checked: this._currentLevel === level,
				},
				label: meta.label,
				...(unavailable ? { description: unavailable.description, ariaDescription: unavailable.ariaDescription } : { detail: meta.detail }),
				...(hover ? { hover: { content: hover } } : {}),
				disabled,
			} satisfies IActionListItem<IPermissionItem>;
		});

		const sandboxToggle = this._getSandboxStandaloneToggle();
		if (sandboxToggle) {
			const disabled = sandboxToggle.disabled === true;
			const hover = this._getSandboxToggleHover(sandboxToggle);
			items.push({
				kind: ActionListItemKind.Separator,
				label: '',
				disabled: false,
			});
			items.push({
				kind: ActionListItemKind.Action,
				group: { kind: ActionListItemKind.Header, title: '', icon: Codicon.shield },
				item: {
					kind: 'sandbox',
					label: sandboxToggle.label,
					icon: Codicon.shield,
					checked: false,
				},
				label: sandboxToggle.label,
				standaloneToggle: sandboxToggle,
				...(hover ? { hover } : {}),
				disabled,
			});
		}

		items.push({
			kind: ActionListItemKind.Separator,
			label: '',
			disabled: false,
		});
		items.push({
			kind: ActionListItemKind.Action,
			group: { kind: ActionListItemKind.Header, title: '', icon: Codicon.blank },
			item: {
				kind: 'learnMore',
				label: localize('permissions.learnMore', "Learn more about permissions"),
				icon: Codicon.blank,
				checked: false,
			},
			label: localize('permissions.learnMore', "Learn more about permissions"),
			hideIcon: false,
			disabled: false,
		});
		return items;
	}

	private async _selectItem(item: IPermissionItem, isCurrentContext?: () => boolean): Promise<void> {
		this.actionWidgetService.hide();
		if (item.level) {
			if (!this._isResolving() && !this._isLevelUnavailable(item.level)) {
				await this._selectLevel(item.level, isCurrentContext);
			}
		} else if (item.kind === 'learnMore') {
			await this.openerService.open(URI.parse('https://aka.ms/vscode/docs/permissions'));
		}
	}

	protected _showPicker(): void {
		if (!this._triggerElement || this.actionWidgetService.isVisible || this._isTriggerDisabled()) {
			return;
		}

		const items = this._getActionItems();
		const triggerElement = this._triggerElement;
		const delegate: IActionListDelegate<IPermissionItem> = {
			onSelect: item => this._selectItem(item),
			onHide: () => {
				this._pickerDisposables.clear();
				triggerElement.focus();
			},
		};

		const listOptions: IActionListOptions = { minWidth: items.some(item => item.badge) ? 300 : 255 };
		this.actionWidgetService.show<IPermissionItem>(
			'permissionPicker',
			false,
			items,
			delegate,
			this._triggerElement,
			undefined,
			[],
			{
				getWidgetAriaLabel: () => localize('permissionPicker.ariaLabel', "Permission Picker"),
			},
			listOptions,
		);
		this._pickerDisposables.add(this.watchActionItems(items));
	}

	/** Keeps open picker items current with sandbox changes and closes them when unavailable levels change. */
	watchActionItems<T>(items: readonly IActionListItem<T>[]): IDisposable {
		const disposables = new DisposableStore();
		const unavailableLevels = this._delegate.unavailableLevels;
		if (unavailableLevels) {
			const shown = unavailableLevels.get();
			disposables.add(autorun(reader => {
				if (!equalsUnavailablePermissionLevels(unavailableLevels.read(reader), shown)) {
					this.actionWidgetService.hide();
				}
			}));
		}
		disposables.add(this.watchSandboxToggle(items));
		return disposables;
	}

	watchSandboxToggle<T>(items: readonly IActionListItem<T>[]): IDisposable {
		const sandboxToggle = items.find(item => item.standaloneToggle)?.standaloneToggle;
		const settingId = this._delegate.getSandboxToggleSettingId?.();
		let previousToggle = sandboxToggle;
		if (!sandboxToggle && !this._delegate.sandboxToggleSettingId) {
			return Disposable.None;
		}
		const disposables = new DisposableStore();
		disposables.add(this.configurationService.onDidChangeConfiguration(e => {
			if (this._affectsSandboxToggle(e)) {
				this._sandboxDefaultChanged.trigger(undefined);
			}
		}));
		disposables.add(autorun(reader => {
			this._delegate.sandboxToggleSettingId?.read(reader);
			if (this._delegate.getSandboxToggleSettingId?.() !== settingId) {
				this.actionWidgetService.hide();
				return;
			}
			this._delegate.managedSandboxEnforced?.read(reader);
			this._delegate.sandboxEnabled?.read(reader);
			this._delegate.sandboxConfirmedEnabled?.read(reader);
			const preserveSandboxSelection = this._delegate.sandboxApplyFailed?.read(reader) === true
				|| this._delegate.sandboxSelectionRejected?.read(reader) === true;
			this._delegate.sandboxDevContainer?.read(reader);
			this._delegate.sandboxDevContainerSupported?.read(reader);
			this._sandboxDefaultChanged.read(reader);
			(this._delegate.managedSandboxAllowsBypass ?? this.agentHostEnablementService.managedSandboxAllowsBypass).read(reader);
			const standaloneToggle = this._getSandboxStandaloneToggle();
			preserveAgentHostSandboxToggleSelection(previousToggle, standaloneToggle, preserveSandboxSelection);
			if (equalsAgentHostSandboxTogglePresentation(previousToggle, standaloneToggle)) {
				return;
			}
			previousToggle = standaloneToggle;
			const disabled = standaloneToggle?.disabled === true;
			this.actionWidgetService.updateItems(items.map(item => item.standaloneToggle ? {
				...item,
				label: standaloneToggle?.label ?? item.label,
				item: item.item && standaloneToggle ? { ...item.item, label: standaloneToggle.label } : item.item,
				standaloneToggle,
				disabled,
				hover: standaloneToggle && this._getSandboxToggleHover(standaloneToggle),
			} : item));
		}));
		return disposables;
	}

	protected _isTriggerDisabled(reader?: IReader): boolean {
		return this._isResolving(reader);
	}

	private _isResolving(reader?: IReader): boolean {
		return this._delegate.isResolving?.read(reader) ?? false;
	}

	protected _isPolicyRestricted(): boolean {
		return this._delegate.isPolicyRestricted?.() ?? this.configurationService.inspect<boolean>(ChatConfiguration.GlobalAutoApprove).policyValue === false;
	}

	/** Selectable levels plus supported levels the session does not currently allow, in display order. */
	protected _getOfferedLevels(): readonly ChatPermissionLevel[] {
		return getOfferedPermissionLevels(this._delegate.availableLevels ?? DEFAULT_PERMISSION_LEVELS, this._delegate.unavailableLevels?.get());
	}

	protected _isLevelUnavailable(level: ChatPermissionLevel): boolean {
		return !!this._getUnavailablePresentation(level);
	}

	/** Default is never unavailable; elevated levels are disabled by the legacy auto-approval policy or withheld by the host. */
	protected _getUnavailablePresentation(level: ChatPermissionLevel): IPermissionLevelUnavailablePresentation | undefined {
		if (level === ChatPermissionLevel.Default) {
			return undefined;
		}
		const withheld = this._delegate.unavailableLevels?.get().find(entry => entry.level === level);
		const legacyPolicy = this._isPolicyRestricted();
		return legacyPolicy || withheld ? getPermissionLevelUnavailablePresentation(legacyPolicy || withheld?.byPolicy === true) : undefined;
	}

	protected async _selectLevel(level: ChatPermissionLevel, isCurrentContext?: () => boolean): Promise<void> {
		const confirmed = await maybeConfirmElevatedPermissionLevel(level, this.dialogService, this.storageService, {
			defaultSettingKey: this._delegate.defaultSettingKey,
			levelLabel: this._getPermissionLevelMeta(level).label,
		});
		if (!confirmed || isCurrentContext?.() === false || this._isLevelUnavailable(level)) {
			reportNewChatPickerClosed(this.telemetryService, {
				id: 'NewChatPermissionPicker',
				name: 'NewChatPermissionPicker',
				optionIdBefore: this._currentLevel,
				optionIdAfter: this._currentLevel,
				optionLabelBefore: undefined,
				optionLabelAfter: undefined,
				isPII: false,
			});
			return;
		}

		reportNewChatPickerClosed(this.telemetryService, {
			id: 'NewChatPermissionPicker',
			name: 'NewChatPermissionPicker',
			optionIdBefore: this._currentLevel,
			optionIdAfter: level,
			optionLabelBefore: undefined,
			optionLabelAfter: undefined,
			isPII: false,
		});

		this._currentLevel = level;
		this._updateTriggerLabel(this._triggerElement);
		await this._delegate.setPermissionLevel(level);
	}

	private _updateTriggerLabel(trigger: HTMLElement | undefined): void {
		if (!trigger) {
			return;
		}

		dom.clearNode(trigger);
		const meta = this._getPermissionLevelMeta(this._currentLevel);
		const sandboxed = this._isSandboxToggleAvailable() && this._isSandboxingEnabled();
		const accessibleLabel = sandboxed
			? localize('permissionPicker.sandboxedLabel', "{0} (sandboxed)", meta.label)
			: meta.label;

		dom.append(trigger, renderIcon(meta.icon));
		const labelSpan = dom.append(trigger, dom.$('span.sessions-chat-dropdown-label'));
		labelSpan.textContent = meta.label;
		if (sandboxed) {
			const sandboxIcon = dom.append(trigger, renderIcon(Codicon.shield));
			sandboxIcon.classList.add('sessions-chat-sandbox-icon');
			sandboxIcon.ariaHidden = 'true';
		}

		const hover = this._getPermissionLevelHover(this._currentLevel, meta);
		trigger.ariaLabel = hover
			? localize('permissionPicker.triggerAriaLabelWithDescription', "Pick Permission Level, {0}, {1}", accessibleLabel, hover)
			: localize('permissionPicker.triggerAriaLabel', "Pick Permission Level, {0}", accessibleLabel);

		trigger.classList.toggle('warning', this._currentLevel === ChatPermissionLevel.Autopilot || this._currentLevel === ChatPermissionLevel.Assisted);
		trigger.classList.toggle('info', this._currentLevel === ChatPermissionLevel.AutoApprove);
	}

	private _getSandboxStandaloneToggle() {
		if (!this._isSandboxToggleAvailable()) {
			return undefined;
		}
		return createAgentHostSandboxToggle(() => this._readSandboxToggleState(), checked => this._delegate.setSandboxEnabled?.(checked));
	}

	/**
	 * Explains Dev Container sandboxing, which relaxes the container's isolation, and links to its
	 * documentation from a footer action that keyboard users reach with Tab.
	 */
	private _getSandboxToggleHover(toggle: IActionListItemInlineToggle): IActionListItemHover | undefined {
		if (this._delegate.sandboxDevContainer?.get() === true || this._delegate.sandboxDevContainerSupported?.get() === false) {
			return {
				content: toggle.title,
				expandable: true,
				showIndicator: false,
				tabThroughPanel: true,
				actions: [{
					commandId: 'vscode.open',
					label: localize('permissionPicker.devContainerSandboxLearnMore', "Learn More"),
					run: () => { void this.openerService.open(URI.parse(devContainerSandboxDocumentationUrl)); },
				}],
			};
		}
		return toggle.disabled ? { content: toggle.title } : undefined;
	}

	private _isSandboxToggleAvailable(): boolean {
		return this._delegate.isSandboxToggleApplicable?.() === true
			&& this._delegate.setSandboxEnabled !== undefined
			&& this._delegate.getSandboxToggleSettingId?.() !== undefined;
	}

	private _isSandboxingEnabled(): boolean {
		return this._delegate.sandboxDevContainerSupported?.get() !== false
			&& (getAgentHostSandboxCollapsedState(this._readSandboxToggleState()) ?? false);
	}

	private _readSandboxToggleState() {
		const settingId = this._delegate.getSandboxToggleSettingId?.();
		return {
			provider: this._delegate.getSandboxToggleProvider?.(),
			sessionEnabled: this._delegate.sandboxEnabled?.get(),
			confirmedEnabled: this._delegate.sandboxConfirmedEnabled?.get(),
			applyFailed: this._delegate.sandboxApplyFailed?.get(),
			rejectedSelection: this._delegate.sandboxSelectionRejected?.get(),
			globalEnabled: settingId !== undefined && isAgentSandboxEnabledValue(this.configurationService.getValue<AgentSandboxEnabledSettingValue>(settingId)),
			managedEnabled: this._delegate.managedSandboxEnforced?.get() === true,
			allowsBypass: (this._delegate.managedSandboxAllowsBypass ?? this.agentHostEnablementService.managedSandboxAllowsBypass).get(),
			devContainer: this._delegate.sandboxDevContainer?.get(),
			devContainerSandboxSupported: this._delegate.sandboxDevContainerSupported?.get(),
		};
	}

	private _affectsSandboxToggle(event: IConfigurationChangeEvent): boolean {
		const settingId = this._delegate.getSandboxToggleSettingId?.();
		return (settingId !== undefined && event.affectsConfiguration(settingId))
			|| this._delegate.sandboxToggleConfigurationKeys?.some(key => event.affectsConfiguration(key)) === true;
	}

	private _getPermissionLevelHover(level: ChatPermissionLevel, meta: IPermissionLevelMeta): string | undefined {
		return this._delegate.getPermissionLevelHover?.(level, meta) ?? meta.hover;
	}

	private _getTriggerHover(level: ChatPermissionLevel, meta: IPermissionLevelMeta): string {
		const hover = this._getPermissionLevelHover(level, meta) ?? '';
		return this._isSandboxToggleAvailable() && this._isSandboxingEnabled()
			? localize('permissionPicker.sandboxedHover', "{0} Sandbox is on.", hover)
			: hover;
	}

	protected _getPermissionLevelMeta(level: ChatPermissionLevel): IPermissionLevelMeta {
		const meta = getPermissionLevelMeta(level);
		return this._delegate.getPermissionLevelMeta(level, meta);
	}
}
