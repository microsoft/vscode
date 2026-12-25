/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../base/common/async.js';
import { getErrorMessage } from '../../../../base/common/errors.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ILogService } from '../../../log/common/log.js';
import { COMPUTER_USE_AVAILABILITY_KEY, COMPUTER_USE_TURN_ON_REQUEST_KEY, isComputerUseTurnOnRequest, type ComputerUseAvailabilityState, type IComputerUseAvailabilityV1 } from '../../common/computerUse.js';
import { IAgentConfigurationService } from '../agentConfigurationService.js';
import { findBuiltinPlugin, isComputerUseTurnedOffByPolicy, type ICopilotRuntimePlugin } from './copilotComputerUseActivationTool.js';

const MAX_REMEMBERED_NONCES = 128;

/** Managed settings as the runtime resolves them without a session. */
export interface ICopilotComputerUseManagedSettings {
	/** Whether the runtime couldn't determine the policy, e.g. after a failed fetch. */
	readonly failClosed: boolean;
	/** The effective managed settings; absent when no policy is in force. */
	readonly settings?: unknown;
}

/** What publishing Computer Use availability needs from the Copilot agent, which passes it to {@link CopilotComputerUseAvailability}. */
export interface ICopilotComputerUseRuntime {
	/** Whether this is the local Agent Host and its current startup configuration offers Computer Use. */
	isOffered(): boolean;
	/** Whether this is the local Agent Host, which offers Computer Use once its setting is on. */
	canOffer(): boolean;
	/** The shared runtime's plugins, as `plugins.list` reports them; `undefined` while it doesn't run. Throws when it can't list them. */
	listPlugins(): Promise<readonly ICopilotRuntimePlugin[] | undefined>;
	/** The account's and device's managed settings, resolved without a session; `undefined` while the shared runtime doesn't run or when resolving needs a session. */
	resolveManagedSettings(): Promise<ICopilotComputerUseManagedSettings | undefined>;
	/** Turns the built-in plugin on in the shared runtime, which saves the choice for Copilot on this machine, as `/computer on` does. */
	enablePlugin(): Promise<void>;
	/** Reloads the plugins of the live chats on the shared runtime, so they start the plugin's tools. */
	reloadLiveChats(): Promise<void>;
}

/**
 * The availability to publish for the Copilot chats on the shared runtime; `undefined` (publish nothing) when the
 * runtime couldn't list its plugins or the organization's policy is unknown. An organization's choice wins over the
 * user's.
 */
export function getComputerUseAvailability(plugins: readonly ICopilotRuntimePlugin[] | undefined, turnedOffByPolicy: boolean | undefined): ComputerUseAvailabilityState | undefined {
	if (!plugins || turnedOffByPolicy === undefined) {
		return undefined;
	}
	if (turnedOffByPolicy) {
		return 'blocked';
	}
	const plugin = findBuiltinPlugin(plugins);
	return !plugin ? 'notInstalled' : plugin.enabled ? 'on' : 'off';
}

/**
 * Publishes `vscode.computerUse.availability` for this host's Copilot chats on the shared runtime, and turns Computer
 * Use on when a client writes `vscode.computerUse.turnOnRequest`, claiming each nonce and clearing the key before
 * acting. The runtime owns on and off and reports no changes, so the agent asks for a refresh whenever they can have
 * changed: after its shared client starts, after any chat's turn ends (which covers `/computer on|off` and the agent's
 * card), and when its credentials change. Publishes only changes, and withdraws the value on dispose. This is
 * presentation only: the runtime and the activation tool still enforce the organization's policy.
 */
export class CopilotComputerUseAvailability extends Disposable {

	private _published: ComputerUseAvailabilityState | undefined;
	/** From the last policy read; `undefined` while unknown, which publishes nothing and is read again on the next refresh. */
	private _turnedOffByPolicy: boolean | undefined;
	private _policyStale = true;
	private readonly _seenNonces = new Set<string>();
	/** Runs refreshes and turn-ons one at a time, so a turn-on acts on the state it just read. */
	private readonly _queue = new Sequencer();

	constructor(
		private readonly _runtime: ICopilotComputerUseRuntime,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._discardStaleRequest();
		this._register(this._configurationService.onDidRootConfigChange(() => this._handleTurnOnRequest()));
		this._register(toDisposable(() => {
			if (this._published !== undefined) {
				this._published = undefined;
				this._configurationService.publishRootTransientValues?.({ [COMPUTER_USE_AVAILABILITY_KEY]: null });
			}
		}));
	}

	/** Lists the runtime's plugins again, and with `policy` also resolves the organization's policy again, then publishes what changed. */
	async refresh(options?: { readonly policy?: boolean }): Promise<void> {
		if (options?.policy) {
			this._policyStale = true;
		}
		await this._queue.queue(() => this._update());
	}

	private async _update(): Promise<ComputerUseAvailabilityState | undefined> {
		const offered = this._runtime.isOffered();
		if (!offered && !this._runtime.canOffer()) {
			this._policyStale = true;
			this._publish(undefined);
			return undefined;
		}
		if (this._policyStale) {
			this._policyStale = false;
			this._turnedOffByPolicy = await this._readPolicy();
			if (this._turnedOffByPolicy === undefined) {
				this._policyStale = true;
			}
		}
		if (!offered) {
			// Clients can offer to turn on the host's setting, but only once the organization's policy is known to allow it
			const state = this._turnedOffByPolicy === undefined ? undefined : this._turnedOffByPolicy ? 'blocked' : 'disabled';
			this._publish(state);
			return state;
		}
		let plugins: readonly ICopilotRuntimePlugin[] | undefined;
		try {
			plugins = await this._runtime.listPlugins();
		} catch (error) {
			this._logService.warn(`[ComputerUse] Could not list the runtime's plugins: ${getErrorMessage(error)}`);
		}
		const state = getComputerUseAvailability(plugins, this._turnedOffByPolicy);
		this._publish(state);
		return state;
	}

	/** Whether the organization turned Computer Use off; `undefined` when that can't be determined, so nothing is offered. */
	private async _readPolicy(): Promise<boolean | undefined> {
		try {
			const managedSettings = await this._runtime.resolveManagedSettings();
			return managedSettings && !managedSettings.failClosed ? isComputerUseTurnedOffByPolicy(managedSettings.settings) : undefined;
		} catch (error) {
			this._logService.warn(`[ComputerUse] Could not resolve the organization's policy: ${getErrorMessage(error)}`);
			return undefined;
		}
	}

	private _publish(state: ComputerUseAvailabilityState | undefined): void {
		if (state === this._published || this._store.isDisposed) {
			return;
		}
		this._published = state;
		const value: IComputerUseAvailabilityV1 | null = state ? { schemaVersion: 1, state } : null;
		this._configurationService.publishRootTransientValues?.({ [COMPUTER_USE_AVAILABILITY_KEY]: value });
	}

	private _discardStaleRequest(): void {
		if (this._configurationService.getRootConfigValues?.()[COMPUTER_USE_TURN_ON_REQUEST_KEY] !== undefined) {
			this._logService.info('[ComputerUse] Discarding a turn-on request written before this host could take it');
			this._configurationService.updateRootConfig({ [COMPUTER_USE_TURN_ON_REQUEST_KEY]: undefined });
		}
	}

	private _handleTurnOnRequest(): void {
		const value = this._configurationService.getRootConfigValues?.()[COMPUTER_USE_TURN_ON_REQUEST_KEY];
		if (value === undefined) {
			return;
		}
		const request = isComputerUseTurnOnRequest(value) ? value : undefined;
		const isNew = !!request && !this._seenNonces.has(request.nonce);
		if (request) {
			this._seenNonces.add(request.nonce);
			if (this._seenNonces.size > MAX_REMEMBERED_NONCES) {
				const oldest = this._seenNonces.values().next().value;
				if (oldest !== undefined) {
					this._seenNonces.delete(oldest);
				}
			}
		}
		// Clearing re-enters this handler synchronously, which returns early on the cleared key.
		this._configurationService.updateRootConfig({ [COMPUTER_USE_TURN_ON_REQUEST_KEY]: undefined });
		if (!request) {
			this._logService.warn('[ComputerUse] Ignoring a malformed turn-on request');
			return;
		}
		if (isNew) {
			void this._turnOn();
		}
	}

	/** Turns Computer Use on, on fresh policy and only while it is off. The published state is the reply. */
	private _turnOn(): Promise<void> {
		this._policyStale = true;
		return this._queue.queue(async () => {
			const state = await this._update();
			if (state !== 'off') {
				this._logService.info(`[ComputerUse] Not turning on Computer Use: it is ${state ?? 'not offered'}`);
				return;
			}
			try {
				await this._runtime.enablePlugin();
			} catch (error) {
				this._logService.warn(`[ComputerUse] Could not turn on Computer Use: ${getErrorMessage(error)}`);
				return;
			}
			if (await this._update() === 'on') {
				this._runtime.reloadLiveChats().catch(error => this._logService.warn(`[ComputerUse] Could not start Computer Use in live chats: ${getErrorMessage(error)}`));
			} else {
				this._logService.warn('[ComputerUse] The runtime didn\'t turn on Computer Use');
			}
		});
	}
}
