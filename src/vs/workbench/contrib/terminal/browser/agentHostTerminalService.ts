/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { isEqualAuthority } from '../../../../base/common/resources.js';
import { hasKey } from '../../../../base/common/types.js';
import { IObservable, observableValue, transaction } from '../../../../base/common/observable.js';
import { isWeb } from '../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { AgentHostClientConnectionKind } from '../../../../platform/agentHost/common/agentHostTelemetry.js';
import { AGENT_HOST_SCHEME, agentHostAuthority } from '../../../../platform/agentHost/common/agentHostUri.js';
import { IAgentConnection } from '../../../../platform/agentHost/common/agentService.js';
import { IRemoteAgentHostService } from '../../../../platform/agentHost/common/remoteAgentHostService.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IShellLaunchConfig, ITerminalLogService } from '../../../../platform/terminal/common/terminal.js';
import { AgentHostPty } from './agentHostPty.js';
import { AgentHostOutputChannel } from './agentHostOutputChannel.js';
import { AhpTerminalCommandSource } from './ahpTerminalCommandSource.js';
import { ITerminalChatService, ITerminalInstance, ITerminalLocationOptions, ITerminalService } from './terminal.js';
import { ITerminalProfileProvider, ITerminalProfileService } from '../common/terminal.js';

export interface IAgentHostTerminalCreateOptions {
	/**
	 * Fixed terminal name. When omitted, the terminal is titled by its running
	 * process, like a local terminal.
	 */
	readonly name?: string;
	/** Initial working directory. */
	readonly cwd?: URI;
	/** Terminal location (panel, editor, split, etc.). */
	readonly location?: ITerminalLocationOptions;
}

export interface IAgentHostEntry {
	/** Display name for the profile. */
	readonly name: string;
	/** Address or identifier for the host. */
	readonly address: string;
	/** Getter for the connection (may be lazily resolved). */
	readonly getConnection: () => IAgentConnection | undefined;
	/**
	 * Waits for the connection of a host that is still connecting, for a
	 * terminal requested while {@link getConnection} has none. Resolves
	 * `undefined` if the host does not connect; no terminal opens then.
	 */
	readonly waitForConnection?: () => Promise<IAgentConnection | undefined>;
	/**
	 * The working directory of this host's profile terminals when none is
	 * given. Takes precedence over {@link IAgentHostTerminalService.setDefaultCwd},
	 * which applies to every host.
	 */
	readonly getDefaultCwd?: () => URI | undefined;
}

/** A registered {@link IAgentHostEntry}. Dispose it to remove the entry. */
export interface IAgentHostEntryRegistration extends IDisposable {
	/** Renames the entry's profile, e.g. after its host was renamed. */
	setName(name: string): void;
}

export interface IAgentHostTerminalProfileInfo {
	readonly extensionIdentifier: string;
	readonly profileId: string;
	readonly title: string;
	readonly address: string;
}

/**
 * Tracks the {@link AgentHostPty} produced by one terminal creation's
 * `customPtyImplementation` factory. The factory can legitimately run after
 * the terminal instance was disposed (the process launch is driven
 * asynchronously once the instance's xterm is ready), so — unlike
 * `MutableDisposable`, which silently leaks a value set after disposal —
 * setting a pty on a disposed registration disposes the pty locally without
 * sending `disposeTerminal` to the host, and never touches the active pty map
 * (a stale registration must not overwrite or delete a replacement's entry).
 */
interface IAgentHostPtyRegistration extends IDisposable {
	setPty(pty: AgentHostPty): void;
}

/**
 * A command lifecycle event of the pty keyed by {@link key}. `isNew` is false for a command the terminal already
 * reported, or one replayed from its history when the pty attached.
 */
type AgentHostPtyCommandLifecycleEvent =
	| { readonly kind: 'executed'; readonly key: string; readonly commandId: string; readonly isNew: boolean }
	| { readonly kind: 'finished'; readonly key: string; readonly commandId: string; readonly exitCode: number | undefined };

/** What is known of an agent host terminal from its creation. */
interface IAgentHostTerminalRegistration {
	/** The terminal URI its pty is keyed by. */
	readonly key: string;
	/** The client id of the connection that created it. */
	readonly clientId: string;
	/** The stable address of its owning host, when the connection is registered. */
	readonly address: string | undefined;
	/** The working directory it was created to start in, if any. */
	readonly cwd?: URI;
}

/** A registered terminal profile with the title it was registered with. */
interface IAgentHostProfileRegistration extends IDisposable {
	readonly title: string;
}

const AGENT_HOST_PROFILE_EXT_ID = 'vscode.agent-host-terminal';

export const IAgentHostTerminalService = createDecorator<IAgentHostTerminalService>('agentHostTerminalService');

export interface IAgentHostTerminalService {
	readonly _serviceBrand: undefined;

	/** Observable list of registered agent host terminal profiles. */
	readonly profiles: IObservable<readonly IAgentHostTerminalProfileInfo[]>;

	/**
	 * Ensures a named profile exists for the given address, expanding any
	 * collapsed quickpick profile if needed. Returns the profile info, or
	 * `undefined` if no entry is registered for the address.
	 */
	getProfileForConnection(address: string): IAgentHostTerminalProfileInfo | undefined;

	/**
	 * Registers an agent host entry. The service reconciles entries into
	 * terminal profiles automatically.
	 */
	registerEntry(entry: IAgentHostEntry): IAgentHostEntryRegistration;

	/**
	 * Creates a new interactive terminal on the given agent host connection.
	 */
	createTerminal(connection: IAgentConnection, options?: IAgentHostTerminalCreateOptions): Promise<ITerminalInstance>;

	/**
	 * Creates a terminal for the agent host registered at the given address,
	 * resolving the connection from the registered entry, and waiting for it
	 * if the host is still connecting. Returns `undefined` if no entry is
	 * registered for the address or its host does not connect.
	 */
	createTerminalForEntry(address: string, options?: IAgentHostTerminalCreateOptions): Promise<ITerminalInstance | undefined>;

	/**
	 * Reconnects all active terminals that belonged to {@link address}
	 * to a new agent host connection. Terminals from other hosts are left alone.
	 */
	reconnectTerminals(newConnection: IAgentConnection, address: string): Promise<{ recovered: number; total: number }>;

	/**
	 * Attaches to an existing server-side terminal by subscribing to its
	 * state without creating a new process.
	 */
	reviveTerminal(connection: IAgentConnection, terminalUri: URI, terminalToolSessionId: string): Promise<ITerminalInstance>;

	/** Attach a non-pty output channel directly to chat without creating a terminal instance. */
	attachOutputTerminal(connection: IAgentConnection, terminalUri: URI, terminalToolSessionId: string): IDisposable;

	/**
	 * Sets the default cwd used by profile providers when no explicit cwd
	 * is provided and the host has no {@link IAgentHostEntry.getDefaultCwd}.
	 * Call with `undefined` to clear.
	 */
	setDefaultCwd(cwd: URI | undefined): void;

	/**
	 * The address of the agent host a terminal runs on, or `undefined` when it
	 * is not an agent host terminal or its host is no longer registered. It is
	 * known as soon as the terminal service fires `onDidCreateInstance` for a
	 * terminal that {@link createTerminal} creates.
	 */
	getAgentHostAddress(instance: ITerminalInstance): string | undefined;

	/**
	 * Whether a shell command is pending or executing in the given agent host
	 * terminal. Returns `undefined` when the command state is unknown.
	 */
	isCommandExecuting(instance: ITerminalInstance): boolean | undefined;

	/**
	 * Fires once, with the exit code of the first shell command that starts in the given agent host terminal after
	 * the caller subscribes, when its host reports that this command finished: these terminals have no command
	 * detection of their own. Commands replayed from the terminal's history are not taken for it. Returns
	 * `undefined` when the terminal is not an agent host terminal.
	 */
	onDidFinishCommand(instance: ITerminalInstance): Event<number | undefined> | undefined;

	/**
	 * Records that a command line is about to be submitted to the shell
	 * prompt of the given agent host terminal, so that
	 * {@link isCommandExecuting} reports it as busy until the shell reports
	 * that the command started executing.
	 */
	markCommandPending(instance: ITerminalInstance): void;

	/**
	 * The working directory the given agent host terminal started in and its
	 * current one, as filesystem paths on the host. Returns `undefined` when
	 * the terminal is not an agent host terminal.
	 */
	getCwd(instance: ITerminalInstance): { readonly initial: string; readonly current: string } | undefined;

	/**
	 * The working directory the given agent host terminal was created to start
	 * in, or `undefined` when it is not an agent host terminal or was created
	 * without one. Unlike {@link getCwd}, it is known as soon as the terminal
	 * service fires `onDidCreateInstance` for a terminal that
	 * {@link createTerminal} creates, before the host starts its shell.
	 */
	getRequestedCwd(instance: ITerminalInstance): URI | undefined;
}

export class AgentHostTerminalService extends Disposable implements IAgentHostTerminalService {
	declare readonly _serviceBrand: undefined;

	private readonly _entries: IAgentHostEntry[] = [];
	private readonly _usedHosts = new Set<string>();
	private readonly _profileRegistrations = this._register(new DisposableMap<string, IAgentHostProfileRegistration>());
	private readonly _profiles = observableValue<readonly IAgentHostTerminalProfileInfo[]>('agentHostTerminalProfiles', []);
	readonly profiles: IObservable<readonly IAgentHostTerminalProfileInfo[]> = this._profiles;

	private _defaultCwd: URI | undefined;

	/** Revived terminal instances, keyed by terminal URI string. */
	private readonly _revivedInstances = new Map<string, ITerminalInstance>();
	/** Active AgentHostPty instances and their owning host, keyed by terminal URI string. */
	private readonly _activePtys = new Map<string, { pty: AgentHostPty; clientId: string; address: string | undefined }>();
	/** The {@link _activePtys} key, connection and requested cwd of each agent host terminal, keyed by instance id. */
	private readonly _instanceKeys = new Map<number, IAgentHostTerminalRegistration>();
	/**
	 * The {@link _activePtys} key, connection and requested cwd of each agent host
	 * terminal the terminal service is creating, keyed by the launch config its
	 * instance keeps, so that they are known from the moment its instance exists.
	 */
	private readonly _creatingInstanceKeys = new Map<IShellLaunchConfig, IAgentHostTerminalRegistration>();
	private readonly _pendingRevives = new Map<string, Promise<ITerminalInstance>>();
	private readonly _onDidPtyCommandEvent = this._register(new Emitter<AgentHostPtyCommandLifecycleEvent>());

	constructor(
		@ITerminalService private readonly _terminalService: ITerminalService,
		@ITerminalChatService private readonly _terminalChatService: ITerminalChatService,
		@ITerminalProfileService private readonly _terminalProfileService: ITerminalProfileService,
		@IQuickInputService private readonly _quickInputService: IQuickInputService,
		@ITerminalLogService private readonly _logService: ITerminalLogService,
		@IRemoteAgentHostService private readonly _remoteAgentHostService: IRemoteAgentHostService,
	) {
		super();
		this._register(this._terminalProfileService.registerDefaultProfileOverrideResolver(cwd => {
			if (cwd.scheme !== AGENT_HOST_SCHEME) {
				return undefined;
			}
			const entry = this._entries.find(candidate => isEqualAuthority(agentHostAuthority(candidate.address), cwd.authority));
			const profile = entry && this.getProfileForConnection(entry.address);
			return profile && {
				extensionIdentifier: profile.extensionIdentifier,
				id: profile.profileId,
				title: profile.title,
			};
		}));
	}

	// #region Profile management

	registerEntry(entry: IAgentHostEntry): IAgentHostEntryRegistration {
		let current = entry;
		this._entries.push(current);
		this._reconcile();
		return {
			setName: name => {
				const idx = this._entries.indexOf(current);
				if (idx < 0 || current.name === name) {
					return;
				}
				current = { ...current, name };
				this._entries[idx] = current;
				this._reconcile();
			},
			dispose: () => {
				const idx = this._entries.indexOf(current);
				if (idx >= 0) {
					this._entries.splice(idx, 1);
					this._reconcile();
				}
			},
		};
	}

	getProfileForConnection(address: string): IAgentHostTerminalProfileInfo | undefined {
		const entry = this._entries.find(e => e.address === address);
		if (!entry) {
			return undefined;
		}
		// Expand the collapsed quickpick profile into a named one if needed
		if (!this._profileRegistrations.has(address)) {
			this._usedHosts.add(address);
			this._reconcile();
		}
		return this._profiles.get().find(p => p.address === address);
	}

	setDefaultCwd(cwd: URI | undefined): void {
		this._defaultCwd = cwd;
	}

	private _reconcile(): void {
		const entries = this._entries;
		const desiredProfiles = new Map<string, IAgentHostEntry>();

		if (entries.length === 0) {
			// No hosts — no profiles
		} else if (entries.length === 1) {
			desiredProfiles.set(entries[0].address, entries[0]);
		} else {
			// Multiple hosts — show named profiles for used ones
			let displaying = 0;
			for (const address of this._usedHosts) {
				const entry = entries.find(e => e.address === address);
				if (entry) {
					displaying++;
					desiredProfiles.set(entry.address, entry);
				}
			}
			if (displaying === entries.length - 1) {
				const missing = entries.find(e => !this._usedHosts.has(e.address));
				if (missing) {
					desiredProfiles.set(missing.address, missing);
				}
			} else if (displaying < entries.length) {
				desiredProfiles.set('__quickpick__', {
					name: localize('agentHostTerminal.pick', "Agent Host\u2026"),
					address: '__quickpick__',
					getConnection: () => undefined,
				});
			}
		}

		// Diff registrations. Remove stale ones first: a renamed profile is
		// registered again under the same id, and disposing its old
		// registration afterwards would remove the new profile provider.
		for (const [key, registration] of [...this._profileRegistrations]) {
			const entry = desiredProfiles.get(key);
			if (!entry || registration.title !== this._getProfileTitle(key, entry)) {
				this._profileRegistrations.deleteAndDispose(key);
			}
		}
		for (const [key, entry] of desiredProfiles) {
			if (!this._profileRegistrations.has(key)) {
				this._profileRegistrations.set(key, this._registerProfile(key, entry, entries));
			}
		}

		// Update observable
		const infos: IAgentHostTerminalProfileInfo[] = [];
		for (const [key, entry] of desiredProfiles) {
			infos.push({
				extensionIdentifier: AGENT_HOST_PROFILE_EXT_ID,
				profileId: key,
				title: this._getProfileTitle(key, entry),
				address: key,
			});
		}
		transaction(tx => { this._profiles.set(infos, tx); });
	}

	private _getProfileTitle(key: string, entry: IAgentHostEntry): string {
		return key === '__quickpick__'
			? localize('agentHostTerminal.pick', "Agent Host\u2026")
			: localize('agentHostTerminal.profileName', "Agent Host ({0})", entry.name);
	}

	private _registerProfile(key: string, entry: IAgentHostEntry, allEntries: IAgentHostEntry[]): IAgentHostProfileRegistration {
		const provider: ITerminalProfileProvider = {
			createContributedTerminalProfile: async (options) => {
				let cwd: URI | undefined;
				if (options.cwd) {
					if (typeof options.cwd === 'string') {
						cwd = options.cwd.startsWith(`${AGENT_HOST_SCHEME}:`) ? URI.parse(options.cwd) : URI.file(options.cwd);
					} else {
						cwd = options.cwd;
					}
				}
				// A folder on a host, such as the workspace folder picked for a new
				// terminal, opens the terminal on that host, whichever profile it uses.
				const requestedEntry = cwd?.scheme === AGENT_HOST_SCHEME ? this._entries.find(e => isEqualAuthority(agentHostAuthority(e.address), cwd.authority)) : undefined;
				if (cwd?.scheme === AGENT_HOST_SCHEME && !requestedEntry) {
					throw new Error(localize('agentHostTerminal.hostNotRegistered', "No Agent Host is registered for the selected folder."));
				}
				let target: IAgentHostEntry | undefined = requestedEntry ?? entry;

				if (!requestedEntry && key === '__quickpick__') {
					const picks: (IQuickPickItem & { address: string })[] = allEntries.map(e => ({
						label: localize('agentHostTerminal.profileName', "Agent Host ({0})", e.name),
						address: e.address,
					}));
					const pick = await this._quickInputService.pick(picks, {
						placeHolder: localize('agentHostTerminal.pickHost', "Select an agent host to open a terminal on"),
					});
					if (!pick) {
						throw new CancellationError();
					}
					this._usedHosts.add(pick.address);
					this._reconcile();
					target = allEntries.find(e => e.address === pick.address);
				}

				if (!target) {
					throw new Error(localize('agentHostTerminal.hostNoLongerAvailable', "The selected Agent Host is no longer available."));
				}
				const connection = await this._resolveConnection(target);
				if (!connection) {
					// The host connection flow owns the error shown to the user.
					throw new CancellationError();
				}

				let location: ITerminalLocationOptions | undefined;
				if (options.location && typeof options.location === 'object' && hasKey(options.location, { parentTerminal: true })) {
					const parent = this._terminalService.getInstanceFromId(options.location.parentTerminal);
					if (!parent) {
						throw new CancellationError();
					}
					location = { parentTerminal: parent };
				} else {
					location = options.location;
				}
				const instance = await this.createTerminal(connection, {
					cwd: cwd ?? target.getDefaultCwd?.() ?? this._defaultCwd,
					location,
				});
				return instance.instanceId;
			},
		};

		const title = this._getProfileTitle(key, entry);
		const store = new DisposableStore();
		store.add(this._terminalProfileService.registerTerminalProfileProvider(
			AGENT_HOST_PROFILE_EXT_ID,
			key,
			provider,
		));
		store.add(this._terminalProfileService.registerInternalContributedProfile({
			extensionIdentifier: AGENT_HOST_PROFILE_EXT_ID,
			id: key,
			title,
			icon: 'remote',
		}));
		return { title, dispose: () => store.dispose() };
	}

	// #endregion

	async createTerminalForEntry(address: string, options?: IAgentHostTerminalCreateOptions): Promise<ITerminalInstance | undefined> {
		const entry = this._entries.find(e => e.address === address);
		if (!entry) {
			return undefined;
		}
		const connection = await this._resolveConnection(entry);
		if (!connection) {
			return undefined;
		}
		return this.createTerminal(connection, options);
	}

	private async _resolveConnection(entry: IAgentHostEntry): Promise<IAgentConnection | undefined> {
		return entry.getConnection() ?? await entry.waitForConnection?.();
	}

	async createTerminal(connection: IAgentConnection, options?: IAgentHostTerminalCreateOptions): Promise<ITerminalInstance> {
		const terminalUri = URI.from({ scheme: Schemas.agentHostTerminal, path: `/${generateUuid()}` });
		const name = options?.name;
		const key = terminalUri.toString();
		const address = this._getHostAddress(connection);
		const ptyRegistration = this._createPtyRegistration(key, connection.clientId, address);
		const launchCwd = options?.cwd && address && connection.clientConnectionKind !== AgentHostClientConnectionKind.Local && options.cwd.scheme === Schemas.file
			? connection.resourceUris.fromAgentHost(options.cwd)
			: options?.cwd;

		const config: IShellLaunchConfig = {
			cwd: launchCwd,
			customPtyImplementation: (id, cols, rows) => {
				const pty = new AgentHostPty(id, connection, terminalUri, {
					name,
					cwd: options?.cwd,
				}, this._logService);
				if (cols > 0 && rows > 0) {
					pty.resize(cols, rows);
				}
				ptyRegistration.setPty(pty);
				return pty;
			},
			name,
			hostLabel: this._getHostLabel(connection),
			isRemotePty: connection.clientConnectionKind !== AgentHostClientConnectionKind.Local,
			isFeatureTerminal: false,
		};

		let instance: ITerminalInstance;
		const registration: IAgentHostTerminalRegistration = { key, clientId: connection.clientId, address, cwd: options?.cwd };
		this._creatingInstanceKeys.set(config, registration);
		try {
			instance = await this._terminalService.createTerminal({ config, location: options?.location });
		} catch (error) {
			ptyRegistration.dispose();
			throw error;
		} finally {
			this._creatingInstanceKeys.delete(config);
		}

		this._registerInstancePtyCleanup(instance, registration, ptyRegistration);

		return instance;
	}

	async reviveTerminal(connection: IAgentConnection, terminalUri: URI, terminalToolSessionId: string): Promise<ITerminalInstance> {
		const key = terminalUri.toString();
		const pending = this._pendingRevives.get(key);
		if (pending) {
			return pending;
		}
		const revive = this._doReviveTerminal(connection, terminalUri, terminalToolSessionId, key).finally(() => {
			if (this._pendingRevives.get(key) === revive) {
				this._pendingRevives.delete(key);
			}
		});
		this._pendingRevives.set(key, revive);
		return revive;
	}

	attachOutputTerminal(connection: IAgentConnection, terminalUri: URI, terminalToolSessionId: string): IDisposable {
		const store = new DisposableStore();
		const source = store.add(new AgentHostOutputChannel(connection, terminalUri));
		store.add(this._terminalChatService.registerOutputSource(terminalToolSessionId, source));
		return store;
	}

	private async _doReviveTerminal(connection: IAgentConnection, terminalUri: URI, terminalToolSessionId: string, key: string): Promise<ITerminalInstance> {
		const existing = this._revivedInstances.get(key);
		if (existing) {
			return existing;
		}
		const store = new DisposableStore();
		const commandSource = store.add(new AhpTerminalCommandSource());
		const address = this._getHostAddress(connection);
		const ptyRegistration = this._createPtyRegistration(key, connection.clientId, address);

		const instancePromise = Promise.resolve().then(() => this._terminalService.createTerminal({
			config: {
				customPtyImplementation: (id, cols, rows) => {
					const pty = new AgentHostPty(id, connection, terminalUri, {
						attachOnly: true,
					}, this._logService);
					if (cols > 0 && rows > 0) {
						pty.resize(cols, rows);
					}

					if (!store.isDisposed) {
						commandSource.connect(instance, pty);
					}

					ptyRegistration.setPty(pty);
					return pty;
				},
				icon: ThemeIcon.fromId(Codicon.chatSparkle.id),
				hostLabel: this._getHostLabel(connection),
				isRemotePty: connection.clientConnectionKind !== AgentHostClientConnectionKind.Local,
				isFeatureTerminal: true,
				hideFromUser: true,
			},
		}));
		store.add(this._terminalChatService.registerAhpCommandSource(terminalToolSessionId, commandSource, instancePromise));
		let instance: ITerminalInstance;
		try {
			instance = await instancePromise;
		} catch (error) {
			store.dispose();
			ptyRegistration.dispose();
			throw error;
		}
		this._terminalChatService.registerTerminalInstanceWithToolSession(terminalToolSessionId, instance);

		this._revivedInstances.set(key, instance);
		instance.store.add(store);
		this._registerInstancePtyCleanup(instance, { key, clientId: connection.clientId, address, cwd: undefined }, ptyRegistration);

		return instance;
	}

	/** Creates the registration that owns the pty produced for {@link key}. */
	private _createPtyRegistration(key: string, clientId: string, address: string | undefined): IAgentHostPtyRegistration {
		let pty: AgentHostPty | undefined;
		const commandListeners = new DisposableStore();
		// Every command id this terminal reported, so a replayed command is not mistaken for one that just started.
		const knownCommandIds = new Set<string>();
		let isDisposed = false;
		return {
			setPty: value => {
				if (isDisposed) {
					value.dispose();
					return;
				}
				pty = value;
				commandListeners.clear();
				commandListeners.add(value.onCommandExecuted(e => {
					const isNew = e.replay !== 'attach' && !knownCommandIds.has(e.commandId);
					knownCommandIds.add(e.commandId);
					this._onDidPtyCommandEvent.fire({ kind: 'executed', key, commandId: e.commandId, isNew });
				}));
				commandListeners.add(value.onCommandFinished(e => this._onDidPtyCommandEvent.fire({ kind: 'finished', key, commandId: e.commandId, exitCode: e.exitCode })));
				this._activePtys.set(key, { pty, clientId, address });
			},
			dispose: () => {
				if (isDisposed) {
					return;
				}
				isDisposed = true;
				commandListeners.dispose();
				if (this._activePtys.get(key)?.pty === pty) {
					this._activePtys.delete(key);
				}
				pty?.dispose();
			},
		};
	}

	/**
	 * Ties the registration's lifetime to the terminal instance so the local
	 * pty is disposed even on paths that never call `shutdown()`.
	 */
	private _registerInstancePtyCleanup(instance: ITerminalInstance, registration: IAgentHostTerminalRegistration, ptyRegistration: IAgentHostPtyRegistration): void {
		const { key } = registration;
		this._instanceKeys.set(instance.instanceId, registration);
		const cleanup = () => {
			if (this._instanceKeys.get(instance.instanceId)?.key === key) {
				this._instanceKeys.delete(instance.instanceId);
			}
			if (this._revivedInstances.get(key) === instance) {
				this._revivedInstances.delete(key);
			}
			// Instance disposal can bypass PTY shutdown (for example Detach Session).
			ptyRegistration.dispose();
		};
		if (instance.isDisposed) {
			cleanup();
		} else {
			instance.store.add(instance.onDisposed(cleanup));
		}
	}

	getAgentHostAddress(instance: ITerminalInstance): string | undefined {
		const registration = this._getRegistration(instance);
		if (!registration) {
			return undefined;
		}
		// Reconnection moves the terminal's PTY to the new connection.
		const activePty = this._activePtys.get(registration.key);
		const address = activePty?.address ?? registration.address;
		if (address && this._remoteAgentHostService.connections.some(connection => connection.address === address)) {
			return address;
		}
		const clientId = activePty?.clientId ?? registration.clientId;
		return this._entries.find(entry => entry.getConnection()?.clientId === clientId)?.address;
	}

	private _getHostAddress(connection: IAgentConnection): string | undefined {
		return this._remoteAgentHostService.connections.find(info => info.clientId === connection.clientId)?.address
			?? this._entries.find(entry => entry.getConnection()?.clientId === connection.clientId)?.address;
	}

	getRequestedCwd(instance: ITerminalInstance): URI | undefined {
		return this._getRegistration(instance)?.cwd;
	}

	/** What is known of an agent host terminal from its creation, also while the terminal service creates it. */
	private _getRegistration(instance: ITerminalInstance): IAgentHostTerminalRegistration | undefined {
		return this._instanceKeys.get(instance.instanceId) ?? this._creatingInstanceKeys.get(instance.shellLaunchConfig);
	}

	/**
	 * The name of the remote agent host that owns the given connection, for the terminals created on it,
	 * like `${local}` marks a local terminal in a remote window. Looked up here rather than per entry
	 * because regular windows have no entry for the remote hosts of their chat sessions. Read when each
	 * terminal is created, so new terminals show the host's current name. Desktop only: on the web,
	 * the Agents window shows one host at a time, so the name would repeat on every terminal.
	 */
	private _getHostLabel(connection: IAgentConnection): string | undefined {
		if (isWeb) {
			return undefined;
		}
		const host = this._remoteAgentHostService.connections.find(info => info.clientId === connection.clientId);
		return host && (host.name || host.address);
	}

	isCommandExecuting(instance: ITerminalInstance): boolean | undefined {
		return this._getActivePty(instance)?.isCommandExecuting;
	}

	onDidFinishCommand(instance: ITerminalInstance): Event<number | undefined> | undefined {
		const key = this._getRegistration(instance)?.key;
		if (key === undefined) {
			return undefined;
		}
		// Like the chat terminal tool, take the first command that starts after subscribing as the caller's and match
		// its completion by command id. The pty may start after the caller subscribes, and reconnection may replace
		// it, so follow the terminal's key rather than one pty.
		return (listener, thisArgs, disposables) => {
			let commandId: string | undefined;
			let finished = false;
			return this._onDidPtyCommandEvent.event(e => {
				if (finished || e.key !== key) {
					return;
				}
				if (e.kind === 'executed') {
					if (commandId === undefined && e.isNew) {
						commandId = e.commandId;
					}
				} else if (e.commandId === commandId) {
					finished = true;
					listener.call(thisArgs, e.exitCode);
				}
			}, undefined, disposables);
		};
	}

	markCommandPending(instance: ITerminalInstance): void {
		this._getActivePty(instance)?.markCommandPending();
	}

	getCwd(instance: ITerminalInstance): { readonly initial: string; readonly current: string } | undefined {
		return this._getActivePty(instance)?.cwd;
	}

	private _getActivePty(instance: ITerminalInstance): AgentHostPty | undefined {
		const registration = this._instanceKeys.get(instance.instanceId);
		if (!registration) {
			return undefined;
		}
		return this._activePtys.get(registration.key)?.pty;
	}

	async reconnectTerminals(newConnection: IAgentConnection, address: string): Promise<{ recovered: number; total: number }> {
		const entries = [...this._activePtys.entries()].filter(([, entry]) => entry.address === address && entry.clientId !== newConnection.clientId);
		const total = entries.length;
		let recovered = 0;
		await Promise.all(entries.map(async ([key, entry]) => {
			try {
				if (await entry.pty.reconnect(newConnection) && this._activePtys.get(key) === entry) {
					entry.clientId = newConnection.clientId;
					recovered++;
				} else {
					this._logService.warn(`[AgentHostTerminalService] Failed to reconnect terminal: ${key}`);
				}
			} catch (error) {
				this._logService.warn(`[AgentHostTerminalService] Failed to reconnect terminal: ${key}`, error);
			}
		}));
		return { recovered, total };
	}
}
