/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SequencerByKey } from '../../../base/common/async.js';
import { getErrorMessage } from '../../../base/common/errors.js';
import { OperatingSystem } from '../../../base/common/platform.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IAgentHostSessionStateStore, SessionStateMirrorFlush } from '../common/agentHostSessionStateStore.js';
import { applySessionSandboxPathGrant, ISandboxPathGrant, ISessionSandboxPaths, parseSessionSandboxPaths, removeSandboxReadonlyPaths, SESSION_SANDBOX_PATHS_KEY } from '../common/sandboxPathGrant.js';
import { IAgentConfigurationService } from './agentConfigurationService.js';

export const ISessionSandboxPathService = createDecorator<ISessionSandboxPathService>('sessionSandboxPathService');

export interface ISessionSandboxPathService {
	readonly _serviceBrand: undefined;
	load(session: URI): Promise<void>;
	getSavedGrants(session: URI): Promise<ISessionSandboxPaths>;
	forgetGrants(session: URI, selection: { path: string } | 'all'): Promise<void>;
	/** Publishes a runtime-approved grant immediately; the returned promise tracks its persistence. */
	grant(session: URI, grant: ISandboxPathGrant): Promise<void>;
	/** Removes only the session read-only entries superseded by a runtime-approved User grant. */
	removeReadonlyPaths(session: URI, paths: readonly string[], os: OperatingSystem): Promise<void>;
}

/** Serializes durable filesystem preference changes across all chats of an owning session. */
export class SessionSandboxPathService implements ISessionSandboxPathService {
	declare readonly _serviceBrand: undefined;
	private readonly _sequencer = new SequencerByKey<string>();

	constructor(
		@IAgentHostSessionStateStore private readonly _stateStore: IAgentHostSessionStateStore,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
	) { }

	load(session: URI): Promise<void> {
		if (this._configurationService.getSessionSandboxPaths(session.toString())) {
			return Promise.resolve();
		}
		return this._sequencer.queue(session.toString(), async () => {
			const values = await this._stateStore.readWithoutImport(session, [SESSION_SANDBOX_PATHS_KEY]);
			// A live grant can arrive while the database read is pending.
			if (!this._configurationService.getSessionSandboxPaths(session.toString())) {
				this._configurationService.setSessionSandboxPaths(session.toString(), parseSessionSandboxPaths(values.get(SESSION_SANDBOX_PATHS_KEY)));
			}
		});
	}

	async grant(session: URI, grant: ISandboxPathGrant): Promise<void> {
		const paths = applySessionSandboxPathGrant(this._currentPaths(session), grant);
		return this._save(session, paths);
	}

	async getSavedGrants(session: URI): Promise<ISessionSandboxPaths> {
		await this.load(session);
		return this._currentPaths(session);
	}

	async forgetGrants(session: URI, selection: { path: string } | 'all'): Promise<void> {
		await this.load(session);
		let next = parseSessionSandboxPaths(undefined);
		if (selection !== 'all') {
			const current = this._currentPaths(session);
			const readonlyPaths = current.readonlyPaths.filter(path => path !== selection.path);
			const readwritePaths = current.readwritePaths.filter(path => path !== selection.path);
			const removedWrite = readwritePaths.length !== current.readwritePaths.length;
			// The stored read-only overrides are shared; they do not identify their owning write grant.
			if (removedWrite && readwritePaths.length && current.removedReadonlyPaths.length) {
				throw new Error(localize('sandboxGrants.sharedUpgrades', "This session has write grants with shared read-only overrides. Use /sandbox grants reset-all to forget them together and restore inherited rules."));
			}
			if (!removedWrite && readonlyPaths.length === current.readonlyPaths.length) {
				throw new Error(localize('sandboxGrants.notFound', "No session grant matches that path. Use /sandbox grants to list the paths."));
			}
			next = { readonlyPaths, readwritePaths, removedReadonlyPaths: removedWrite ? [] : current.removedReadonlyPaths };
		}
		try {
			await this._save(session, next);
		} catch (error) {
			throw new Error(localize('sandboxGrants.saveFailed', "Could not save the session grant change. Restart the agent host and retry. {0}", getErrorMessage(error)), { cause: error });
		}
	}

	async removeReadonlyPaths(session: URI, paths: readonly string[], os: OperatingSystem): Promise<void> {
		const current = this._configurationService.getSessionSandboxPaths(session.toString());
		if (!current || !paths.length) {
			return;
		}
		const updated = removeSandboxReadonlyPaths(current, paths, os);
		if (updated === current) {
			return;
		}
		return this._save(session, updated);
	}

	private _currentPaths(session: URI): ISessionSandboxPaths {
		return this._configurationService.getSessionSandboxPaths(session.toString()) ?? parseSessionSandboxPaths(undefined);
	}

	private _save(session: URI, paths: ISessionSandboxPaths): Promise<void> {
		this._configurationService.setSessionSandboxPaths(session.toString(), paths);
		return this._sequencer.queue(session.toString(), async () => {
			await this._stateStore.update(session, SESSION_SANDBOX_PATHS_KEY, previous => {
				// Do not overwrite corrupt metadata; save the full live delta so a later grant can recover an earlier failed save.
				parseSessionSandboxPaths(previous);
				return JSON.stringify(paths);
			}, SessionStateMirrorFlush.Immediate);
		});
	}
}
