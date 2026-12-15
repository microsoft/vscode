/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getErrorMessage } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ICustomizationHarnessService, ICustomizationMarketplaceInfo, ICustomizationPluginUpdateCheck, ICustomizationPluginUpdateProvider, ICustomizationPluginUpdateResult } from '../../common/customizationHarnessService.js';

export interface IPluginUpdatesState {
	/** Undefined when the active harness can't check for plugin updates. */
	readonly provider: ICustomizationPluginUpdateProvider | undefined;
	readonly sessionResource: URI;
	readonly checks: readonly ICustomizationPluginUpdateCheck[];
	readonly marketplaces?: readonly ICustomizationMarketplaceInfo[];
	readonly loading: boolean;
	/** Set when the check itself failed, so availability is unknown. */
	readonly error?: string;
}

export const IPluginUpdatesService = createDecorator<IPluginUpdatesService>('pluginUpdatesService');

/** Tracks plugin update availability for the active customization session. */
export interface IPluginUpdatesService {
	readonly _serviceBrand: undefined;
	readonly state: IObservable<IPluginUpdatesState>;
	/** Installed plugins with an update available. */
	readonly updatesAvailable: IObservable<readonly ICustomizationPluginUpdateCheck[]>;
	readonly updating: IObservable<boolean>;
	/** Checks again; with `refreshMarketplaces`, refreshes the named marketplace or all marketplaces first. */
	check(refreshMarketplaces?: boolean, marketplace?: string): Promise<IPluginUpdatesState | undefined>;
	/** Updates the given plugins, or every installed plugin when omitted, then checks again. */
	update(plugins?: readonly ICustomizationPluginUpdateCheck[]): Promise<readonly ICustomizationPluginUpdateResult[]>;
	/** Refreshes catalogs and applies available updates only for locally owned, manually updated marketplaces. */
	checkAndApply(plugin?: Pick<ICustomizationPluginUpdateCheck, 'name' | 'marketplace'>): Promise<readonly ICustomizationPluginUpdateResult[]>;
}

export function getPluginUpdateSpec(check: Pick<ICustomizationPluginUpdateCheck, 'name' | 'marketplace'>): string {
	return `${check.name}@${check.marketplace}`;
}

/**
 * Whether plugins from the marketplace are updated manually on this machine. This includes managed marketplaces whose
 * admin leaves auto-update off; the agent host still excludes plugins the organization installs.
 */
export function isManualPluginUpdateMarketplace(marketplace: ICustomizationMarketplaceInfo): boolean {
	return marketplace.team ? marketplace.autoUpdate !== true : marketplace.available && marketplace.autoUpdate === false;
}

export class PluginUpdatesService extends Disposable implements IPluginUpdatesService {
	declare readonly _serviceBrand: undefined;

	private readonly _state: ISettableObservable<IPluginUpdatesState>;
	readonly state: IObservable<IPluginUpdatesState>;
	readonly updatesAvailable: IObservable<readonly ICustomizationPluginUpdateCheck[]>;
	private readonly _updating = observableValue(this, false);
	readonly updating: IObservable<boolean> = this._updating;
	private generation = 0;
	private refreshingGeneration: number | undefined;

	constructor(
		@ICustomizationHarnessService private readonly harnessService: ICustomizationHarnessService,
	) {
		super();
		this._state = observableValue<IPluginUpdatesState>(this, { provider: undefined, sessionResource: harnessService.activeSessionResource.get(), checks: [], loading: false });
		this.state = this._state;
		this.updatesAvailable = derived(this, reader => this._state.read(reader).checks.filter(check => check.updateAvailable && !check.error));
		this._register(autorun(reader => {
			this.harnessService.availableHarnesses.read(reader);
			const sessionResource = this.harnessService.activeSessionResource.read(reader);
			const provider = this.harnessService.getDescriptorForSession(sessionResource)?.pluginUpdateProvider;
			this.generation++;
			this._state.set({ provider, sessionResource, checks: [], loading: !!provider }, undefined);
			if (provider) {
				const changes = Event.filter(provider.onDidChangeUpdates, () => this.refreshingGeneration !== this.generation);
				reader.store.add(Event.debounce(changes, () => undefined, 500)(() => { void this.check(); }));
				void this.check();
			}
		}));
	}

	async check(refreshMarketplaces?: boolean, marketplace?: string): Promise<IPluginUpdatesState | undefined> {
		const { provider, sessionResource, checks, marketplaces } = this._state.get();
		if (!provider || (!refreshMarketplaces && this.refreshingGeneration === this.generation)) {
			return undefined;
		}
		const generation = ++this.generation;
		if (refreshMarketplaces) {
			this.refreshingGeneration = generation;
		}
		this._state.set({ provider, sessionResource, checks, marketplaces, loading: true }, undefined);
		let state: IPluginUpdatesState;
		try {
			const [result, marketplaces] = await Promise.all([
				refreshMarketplaces ? provider.refreshAndCheckForUpdates(sessionResource, marketplace) : provider.checkForUpdates(sessionResource),
				this.harnessService.getDescriptorForSession(sessionResource)?.marketplaceManagementProvider?.list(sessionResource),
			]);
			state = { provider, sessionResource, checks: result, marketplaces, loading: false };
		} catch (error) {
			state = { provider, sessionResource, checks: [], marketplaces, loading: false, error: getErrorMessage(error) };
		} finally {
			if (this.refreshingGeneration === generation) {
				this.refreshingGeneration = undefined;
			}
		}
		if (generation === this.generation) {
			this._state.set(state, undefined);
			return state;
		}
		return undefined;
	}

	async update(plugins?: readonly ICustomizationPluginUpdateCheck[]): Promise<readonly ICustomizationPluginUpdateResult[]> {
		const { provider, sessionResource } = this._state.get();
		if (!provider) {
			throw new Error(localize('pluginUpdates.unsupported', "Plugin updates aren't available for the selected agent."));
		}
		try {
			return await provider.update(plugins?.map(getPluginUpdateSpec), plugins ? sessionResource : undefined);
		} finally {
			if (this._state.get().provider === provider) {
				await this.check();
			}
		}
	}

	async checkAndApply(plugin?: Pick<ICustomizationPluginUpdateCheck, 'name' | 'marketplace'>): Promise<readonly ICustomizationPluginUpdateResult[]> {
		if (this._updating.get()) {
			throw new Error(localize('pluginUpdates.busy', "Plugin updates are already in progress."));
		}
		this._updating.set(true, undefined);
		try {
			const state = await this.check(true, plugin?.marketplace);
			if (!state || !isEqual(state.sessionResource, this.harnessService.activeSessionResource.get())) {
				throw new Error(localize('pluginUpdates.sessionChanged', "The selected agent changed. Check for plugin updates again."));
			}
			if (state.error) {
				throw new Error(state.error);
			}
			if (!state.marketplaces) {
				throw new Error(localize('pluginUpdates.marketplacesUnavailable', "Marketplace auto-update preferences are unavailable for the selected agent."));
			}
			const marketplaces = new Set(state.marketplaces.filter(isManualPluginUpdateMarketplace).map(marketplace => marketplace.name));
			if (plugin && !marketplaces.has(plugin.marketplace)) {
				throw new Error(localize('pluginUpdates.notManual', "This plugin is updated automatically or is not managed locally."));
			}
			const checks = state.checks.filter(check => marketplaces.has(check.marketplace) && (!plugin || getPluginUpdateSpec(check) === getPluginUpdateSpec(plugin)));
			if (plugin && checks.length === 0) {
				throw new Error(localize('pluginUpdates.missingStatus', "The selected agent did not report an update status for this plugin."));
			}
			const results: ICustomizationPluginUpdateResult[] = checks.filter(check => check.error || !check.updateAvailable).map(check => ({
				name: check.name, marketplace: check.marketplace, success: !check.error, changed: false, error: check.error,
			}));
			const updates = checks.filter(check => check.updateAvailable && !check.error);
			if (updates.length > 0) {
				results.push(...await this.update(updates));
			}
			return results;
		} finally {
			this._updating.set(false, undefined);
		}
	}
}

registerSingleton(IPluginUpdatesService, PluginUpdatesService, InstantiationType.Delayed);
