/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equalSets } from '../../../base/common/collections.js';
import { Disposable, type IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { equals } from '../../../base/common/objects.js';
import { type IObservable, observableValue } from '../../../base/common/observable.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { type AgentProvider } from '../common/agent.js';
import { toAgentHostTelemetryProvider } from '../common/agentHostTelemetryProvider.js';
import type { IAgentHostManagedSettingsPermissions } from '../common/agentHostManagedSettings.js';
import { intersectManagedDomainBoundaries } from '../common/agentHostManagedRules.js';

export const IAgentHostManagedSettingsService = createDecorator<IAgentHostManagedSettingsService>('agentHostManagedSettingsService');

/** Policy names the ACP family; provider IDs identify individually configured peers. */
export function harnessPolicyId(provider: AgentProvider): AgentProvider {
	return toAgentHostTelemetryProvider(provider);
}

type ManagedPolicySource = () => Promise<{
	readonly deniedHarnesses: ReadonlySet<AgentProvider>;
	/** Checked at publication so an invalidation after resolution cannot publish a stale snapshot. */
	readonly isCurrent?: () => boolean;
}>;

/** The host's effective enterprise managed policy. */
export interface IAgentHostManagedPolicy {
	readonly permissions: IAgentHostManagedSettingsPermissions;
	readonly deniedHarnesses: ReadonlySet<AgentProvider>;
}

/** Publishes the effective policy and resolves current policy for authorization. */
export interface IAgentHostManagedSettingsService {
	readonly _serviceBrand: undefined;
	/** Last known policy for advertising and display. No harnesses are denied until the first successful resolution. */
	readonly policy: IObservable<IAgentHostManagedPolicy>;
	/** Installs the lazy source, which rejects when policy cannot be determined. */
	setSource(resolve: ManagedPolicySource): IDisposable;
	/** Resolves and publishes current policy, rejecting if it cannot be determined. */
	resolve(): Promise<IAgentHostManagedPolicy>;
	/** Transitional client contribution until the policy source provides permissions. */
	setClientPermissions(clientId: string, permissions: IAgentHostManagedSettingsPermissions): void;
	removeClient(clientId: string): void;
}

export class AgentHostManagedSettingsService extends Disposable implements IAgentHostManagedSettingsService {
	declare readonly _serviceBrand: undefined;

	private readonly _policy = observableValue<IAgentHostManagedPolicy>(this, { permissions: {}, deniedHarnesses: new Set() });
	readonly policy: IObservable<IAgentHostManagedPolicy> = this._policy;
	private _source: { resolve: ManagedPolicySource } | undefined;
	private readonly _permissionsByClient = new Map<string, IAgentHostManagedSettingsPermissions>();

	setClientPermissions(clientId: string, permissions: IAgentHostManagedSettingsPermissions): void {
		if (Object.keys(permissions).length === 0) {
			this._permissionsByClient.delete(clientId);
		} else {
			this._permissionsByClient.set(clientId, permissions);
		}
		this._updatePermissions();
	}

	removeClient(clientId: string): void {
		if (this._permissionsByClient.delete(clientId)) {
			this._updatePermissions();
		}
	}

	setSource(resolve: ManagedPolicySource): IDisposable {
		const source = { resolve };
		this._source = source;
		return toDisposable(() => {
			if (this._source === source) {
				this._source = undefined;
			}
		});
	}

	async resolve(): Promise<IAgentHostManagedPolicy> {
		const source = this._source;
		if (!source || this._store.isDisposed) {
			throw new Error('Managed policy source is unavailable');
		}
		const { deniedHarnesses, isCurrent } = await source.resolve();
		if (this._source !== source || this._store.isDisposed || isCurrent?.() === false) {
			throw new Error('Managed policy request is no longer current');
		}
		const policy = this._policy.get();
		if (equalSets(policy.deniedHarnesses, deniedHarnesses)) {
			return policy;
		}
		const updated = { ...policy, deniedHarnesses };
		this._policy.set(updated, undefined);
		return updated;
	}

	private _updatePermissions(): void {
		const permissions: IAgentHostManagedSettingsPermissions = {};
		const deny = new Set<string>();
		const ask = new Set<string>();
		let limitTo: string[] | undefined;
		for (const contribution of this._permissionsByClient.values()) {
			if (contribution.disableBypassPermissionsMode === 'disable') {
				permissions.disableBypassPermissionsMode = 'disable';
			}
			if (contribution.deny) {
				contribution.deny.forEach(rule => deny.add(rule));
			}
			if (contribution.ask) {
				contribution.ask.forEach(rule => ask.add(rule));
			}
			limitTo = intersectManagedDomainBoundaries(limitTo, contribution.limitTo);
		}
		if (deny.size > 0) {
			permissions.deny = [...deny];
		}
		if (ask.size > 0) {
			permissions.ask = [...ask];
		}
		if (limitTo !== undefined) {
			permissions.limitTo = limitTo;
		}
		const policy = this._policy.get();
		if (!equals(policy.permissions, permissions)) {
			this._policy.set({ ...policy, permissions }, undefined);
		}
	}
}
