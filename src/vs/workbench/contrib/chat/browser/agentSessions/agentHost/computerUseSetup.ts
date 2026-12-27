/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { structuralEquals } from '../../../../../../base/common/equals.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { Event, Relay } from '../../../../../../base/common/event.js';
import { Disposable, MutableDisposable, toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, IObservable, observableFromEventOpts, waitForState } from '../../../../../../base/common/observable.js';
import { isMacintosh, isNative } from '../../../../../../base/common/platform.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../../../nls.js';
import { Action2 } from '../../../../../../platform/actions/common/actions.js';
import { AgentHostComputerUseEnabledSettingId, IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { COMPUTER_USE_REQUEST_KEY, COMPUTER_USE_TURN_ON_REQUEST_KEY, type ComputerUseAvailabilityState, type IComputerUseRequest, type IComputerUseSetupActionV1, type IComputerUseStatusV1, type IComputerUseTurnOnRequest } from '../../../../../../platform/agentHost/common/computerUse.js';
import { getComputerUseActivationMessage, readComputerUseAvailabilityFromRootState, readComputerUseStatusFromRootState } from '../../../../../../platform/agentHost/common/meta/computerUse.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { ROOT_STATE_URI, type RootState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { createDecorator, IInstantiationService, type ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../../platform/notification/common/notification.js';
import { NotificationTelemetryId } from '../../../../../../platform/notification/common/notificationTelemetry.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import type { IWorkbenchContribution } from '../../../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { ENABLE_COMPUTER_USE_COMMAND_ID, TURN_ON_COMPUTER_USE_COMMAND_ID } from '../../../common/constants.js';
import { ComputerUseSetupDialog, type IComputerUseHelperAppSupport, type IComputerUseSetupModel } from './computerUseSetupDialog.js';

export const IComputerUseSetupService = createDecorator<IComputerUseSetupService>('computerUseSetupService');

/**
 * How turning Computer Use on from the workbench ended:
 * - `turnedOn`: the host turned it on.
 * - `alreadyOn`: it was on, so nothing was asked.
 * - `blocked`: the user's organization turned it off.
 * - `unavailable`: the host doesn't offer it, e.g. it isn't installed yet, or the host can't tell.
 * - `failed`: the host didn't turn it on in time, or stopped offering it while asked.
 */
export type ComputerUseTurnOnOutcome = 'turnedOn' | 'alreadyOn' | 'blocked' | 'unavailable' | 'failed';

/** How long {@link IComputerUseSetupService.turnOn} waits for the host to publish a state other than `off`. */
const COMPUTER_USE_TURN_ON_TIMEOUT_MS = 15_000;

/**
 * The client side of Computer Use on the local Agent Host: whether its Copilot chats offer it and whether it is on,
 * turning it on, and on macOS, its permission setup with its published status, the user's actions, and the one setup
 * modal. Other hosts publish nothing, so nothing is offered for them.
 */
export interface IComputerUseSetupService extends IComputerUseSetupModel {
	readonly _serviceBrand: undefined;

	/** What the local Agent Host publishes about Computer Use for its Copilot chats; `undefined` while it publishes nothing. */
	readonly availability: IObservable<ComputerUseAvailabilityState | undefined>;

	/**
	 * Turns Computer Use on for Copilot on the local Agent Host, as `/computer on` does, and resolves with how it ended.
	 * Asks the host only while it reports `off`.
	 */
	turnOn(): Promise<ComputerUseTurnOnOutcome>;

	/** Opens the setup modal for setup `setupId`, or brings the open modal to it, while that setup waits; does nothing otherwise. */
	open(setupId: string): void;

	/** Lets the setup modal hand Copilot Computer Use to System Settings by hand; desktop clients register it. */
	registerHelperAppSupport(support: IComputerUseHelperAppSupport): IDisposable;
}

/** Whether this client can show the macOS permission setup: only native macOS windows, whose local Agent Host shares their machine. */
export function isComputerUseSetupPlatform(): boolean {
	return isMacintosh && isNative;
}

/** The text of the chat card that stands for a setup, live or restored. */
export function getComputerUseSetupCardText(): { readonly title: string; readonly message: string } {
	return {
		title: localize('computerUseSetup.card.title', "Computer Use needs permission to control apps and capture their windows."),
		message: localize('computerUseSetup.card.message', "Copilot continues your task once macOS confirms both permissions."),
	};
}

/** The text of the chat card that asks to turn on Computer Use, live or restored. The message is Markdown source. */
export function getComputerUseActivationCardText(reason: string | undefined): { readonly title: string; readonly message: string } {
	return {
		title: localize('computerUseActivation.card.title', "Turn on Computer Use?"),
		message: getComputerUseActivationMessage(reason),
	};
}

export class ComputerUseSetupService extends Disposable implements IComputerUseSetupService {
	declare readonly _serviceBrand: undefined;

	readonly status: IObservable<IComputerUseStatusV1 | undefined>;
	readonly availability: IObservable<ComputerUseAvailabilityState | undefined>;

	private _helperApp: IComputerUseHelperAppSupport | undefined;
	get helperApp(): IComputerUseHelperAppSupport | undefined {
		return this._helperApp;
	}

	private readonly _dialog = this._register(new MutableDisposable<ComputerUseSetupDialog>());

	constructor(
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		// The local host swaps its protocol client on every restart.
		const relay = this._register(new Relay<RootState>());
		const bind = () => { relay.input = this._agentHostService.rootState.onDidChange; };
		bind();
		this._register(this._agentHostService.onAgentHostStart(bind));
		this.status = observableFromEventOpts<IComputerUseStatusV1 | undefined, unknown>(
			{ owner: this, debugName: 'computerUseSetupStatus', equalsFn: structuralEquals },
			Event.any<unknown>(relay.event, this._agentHostService.onAgentHostStart),
			() => isComputerUseSetupPlatform() ? readComputerUseStatusFromRootState(this._agentHostService.rootState.value) : undefined,
		);
		this.availability = observableFromEventOpts<ComputerUseAvailabilityState | undefined, unknown>(
			{ owner: this, debugName: 'computerUseAvailability' },
			Event.any<unknown>(relay.event, this._agentHostService.onAgentHostStart),
			() => readComputerUseAvailabilityFromRootState(this._agentHostService.rootState.value),
		);
	}

	async turnOn(): Promise<ComputerUseTurnOnOutcome> {
		const state = this.availability.get();
		if (state !== 'off') {
			return state === 'on' ? 'alreadyOn' : state === 'blocked' ? 'blocked' : 'unavailable';
		}
		// A fresh nonce every time, so a repeated gesture is a new request; the host clears the key as it claims it.
		const request: IComputerUseTurnOnRequest = { nonce: generateUuid() };
		this._agentHostService.dispatch(ROOT_STATE_URI, {
			type: ActionType.RootConfigChanged,
			config: { [COMPUTER_USE_TURN_ON_REQUEST_KEY]: request },
		});
		const cancellation = new CancellationTokenSource();
		const timer = disposableTimeout(() => cancellation.cancel(), COMPUTER_USE_TURN_ON_TIMEOUT_MS);
		try {
			const settled = await waitForState(this.availability, candidate => candidate !== 'off', undefined, cancellation.token);
			return settled === 'on' ? 'turnedOn' : settled === 'blocked' ? 'blocked' : 'failed';
		} catch (error) {
			if (!isCancellationError(error)) {
				throw error;
			}
			this._logService.warn('[ComputerUse] The agent host didn\'t turn on Computer Use in time');
			return 'failed';
		} finally {
			timer.dispose();
			cancellation.dispose();
		}
	}

	request(setupId: string, { action, permission }: IComputerUseSetupActionV1): boolean {
		const setup = this.status.get()?.setups.find(candidate => candidate.id === setupId);
		const offered = setup?.state === 'needsPermissions' && setup.actions.some(candidate => candidate.action === action && candidate.permission === permission);
		if (!setup || !offered) {
			this._logService.trace(`[ComputerUse] Not sending '${action}': setup ${setupId} doesn't offer it now`);
			return false;
		}
		// A fresh nonce every time, so a repeated gesture is a new request; the host clears the key as it claims it.
		const request: IComputerUseRequest = { nonce: generateUuid(), setupId, round: setup.round, action, ...(permission ? { permission } : {}) };
		this._agentHostService.dispatch(ROOT_STATE_URI, {
			type: ActionType.RootConfigChanged,
			config: { [COMPUTER_USE_REQUEST_KEY]: request },
		});
		return true;
	}

	registerHelperAppSupport(support: IComputerUseHelperAppSupport): IDisposable {
		this._helperApp = support;
		return toDisposable(() => {
			if (this._helperApp === support) {
				this._helperApp = undefined;
			}
		});
	}

	open(setupId: string): void {
		if (!isComputerUseSetupPlatform()) {
			return;
		}
		const state = this.status.get()?.setups.find(candidate => candidate.id === setupId)?.state;
		if (state !== 'needsPermissions' && state !== 'working') {
			this._logService.trace(`[ComputerUse] Not opening setup ${setupId}: it doesn't wait for the user`);
			return;
		}
		const open = this._dialog.value;
		if (open) {
			open.reveal(setupId);
			return;
		}
		const dialog = this._instantiationService.createInstance(ComputerUseSetupDialog, this, setupId);
		this._dialog.value = dialog;
		void dialog.show().finally(() => {
			if (this._dialog.value === dialog) {
				this._dialog.clear();
			}
		});
	}
}

/**
 * Mirrors the local Agent Host's Computer Use availability into {@link ChatContextKeys.computerUseAvailability}. Only in
 * desktop windows without a remote: elsewhere the window's Agent Host runs on another machine and gets no experiment
 * assignments.
 */
export class ComputerUseAvailabilityContextKeyContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.chat.computerUseAvailabilityContextKey';

	constructor(
		@IComputerUseSetupService computerUseSetupService: IComputerUseSetupService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
	) {
		super();
		if (!isNative || environmentService.remoteAuthority) {
			return;
		}
		const availability = ChatContextKeys.computerUseAvailability.bindTo(contextKeyService);
		this._register(autorun(reader => availability.set(computerUseSetupService.availability.read(reader) ?? '')));
	}
}

type ComputerUseTurnOnCommandEvent = {
	outcome: ComputerUseTurnOnOutcome;
};

type ComputerUseTurnOnCommandClassification = {
	owner: 'Giuspepe';
	comment: 'Reports how turning on Computer Use from the workbench ended, such as from the link of the Computer Use chat tip, so a click can be told apart from a turn-on.';
	outcome: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'How it ended: turnedOn, alreadyOn, blocked, unavailable or failed.' };
};

/** The notification that tells the user how turning Computer Use on ended. */
export function getComputerUseTurnOnNotification(outcome: ComputerUseTurnOnOutcome): { readonly severity: Severity; readonly message: string } {
	switch (outcome) {
		case 'turnedOn':
			return { severity: Severity.Info, message: localize('computerUseTurnOn.turnedOn', "Computer Use is on. It stays on for Copilot on this computer until you run /computer off.") };
		case 'alreadyOn':
			return { severity: Severity.Info, message: localize('computerUseTurnOn.alreadyOn', "Computer Use is already on.") };
		case 'blocked':
			return { severity: Severity.Info, message: localize('computerUseTurnOn.blocked', "Your organization turned off Computer Use.") };
		case 'unavailable':
			return { severity: Severity.Info, message: localize('computerUseTurnOn.unavailable', "Computer Use isn't available in Copilot chats right now.") };
		case 'failed':
			return { severity: Severity.Warning, message: localize('computerUseTurnOn.failed', "Couldn't turn on Computer Use. Type /computer on in a Copilot chat to try again.") };
	}
}

/**
 * Turns Computer Use on, as the link of the Computer Use chat tip does. Leaves the chat as it is, so an empty chat stays
 * ready for the user's task, and tells the user how it ended. Not in the Command Palette, so the tip's `commandClicked`
 * counts only its link.
 */
export class TurnOnComputerUseAction extends Action2 {
	constructor() {
		super({
			id: TURN_ON_COMPUTER_USE_COMMAND_ID,
			title: localize2('turnOnComputerUse', "Turn On Computer Use"),
			f1: false,
			precondition: ChatContextKeys.enabled,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const computerUseSetupService = accessor.get(IComputerUseSetupService);
		const notificationService = accessor.get(INotificationService);
		const telemetryService = accessor.get(ITelemetryService);
		const outcome = await computerUseSetupService.turnOn();
		telemetryService.publicLog2<ComputerUseTurnOnCommandEvent, ComputerUseTurnOnCommandClassification>('computerUseTurnOnCommand', { outcome });
		notificationService.notify({ ...getComputerUseTurnOnNotification(outcome), telemetry: NotificationTelemetryId.ComputerUseTurnOn });
	}
}

/**
 * Turns on the setting that offers Computer Use to Copilot chats, as the button of Level Up does while it is off. VS Code
 * then asks to restart, because the Copilot runtime registers its Computer Use plugin when it starts. Not in the Command
 * Palette, which the Settings editor covers.
 */
export class EnableComputerUseAction extends Action2 {
	constructor() {
		super({
			id: ENABLE_COMPUTER_USE_COMMAND_ID,
			title: localize2('enableComputerUse', "Enable Computer Use"),
			f1: false,
			precondition: ChatContextKeys.enabled,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IConfigurationService).updateValue(AgentHostComputerUseEnabledSettingId, true, ConfigurationTarget.USER);
	}
}
