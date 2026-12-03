/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getErrorMessage } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { createDecorator, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ICustomizationHarnessService, ICustomizationPluginUpdateCheck, ICustomizationPluginUpdateProvider, ICustomizationPluginUpdateResult } from '../../common/customizationHarnessService.js';

export interface IPluginUpdatesState {
	/** Undefined when the active harness can't check for plugin updates. */
	readonly provider: ICustomizationPluginUpdateProvider | undefined;
	readonly sessionResource: URI;
	readonly checks: readonly ICustomizationPluginUpdateCheck[];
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
	/** Checks again; with `refreshMarketplaces`, refreshes marketplace catalogs first. */
	check(refreshMarketplaces?: boolean): Promise<void>;
	/** Updates the given plugins, or every installed plugin when omitted, then checks again. */
	update(plugins?: readonly ICustomizationPluginUpdateCheck[]): Promise<readonly ICustomizationPluginUpdateResult[]>;
}

export function getPluginUpdateSpec(check: Pick<ICustomizationPluginUpdateCheck, 'name' | 'marketplace'>): string {
	return `${check.name}@${check.marketplace}`;
}

export class PluginUpdatesService extends Disposable implements IPluginUpdatesService {
	declare readonly _serviceBrand: undefined;

	private readonly _state: ISettableObservable<IPluginUpdatesState>;
	readonly state: IObservable<IPluginUpdatesState>;
	readonly updatesAvailable: IObservable<readonly ICustomizationPluginUpdateCheck[]>;
	private generation = 0;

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
				reader.store.add(Event.debounce(provider.onDidChangeUpdates, () => undefined, 500)(() => { void this.check(); }));
				void this.check();
			}
		}));
	}

	async check(refreshMarketplaces?: boolean): Promise<void> {
		const { provider, sessionResource, checks } = this._state.get();
		if (!provider) {
			return;
		}
		const generation = ++this.generation;
		this._state.set({ provider, sessionResource, checks, loading: true }, undefined);
		try {
			const result = refreshMarketplaces ? await provider.refreshAndCheckForUpdates(sessionResource) : await provider.checkForUpdates(sessionResource);
			if (generation === this.generation) {
				this._state.set({ provider, sessionResource, checks: result, loading: false }, undefined);
			}
		} catch (error) {
			if (generation === this.generation) {
				this._state.set({ provider, sessionResource, checks: [], loading: false, error: getErrorMessage(error) }, undefined);
			}
		}
	}

	async update(plugins?: readonly ICustomizationPluginUpdateCheck[]): Promise<readonly ICustomizationPluginUpdateResult[]> {
		const { provider } = this._state.get();
		if (!provider) {
			throw new Error(localize('pluginUpdates.unsupported', "Plugin updates aren't available for the selected agent."));
		}
		try {
			return await provider.update(plugins?.map(getPluginUpdateSpec));
		} finally {
			if (this._state.get().provider === provider) {
				await this.check();
			}
		}
	}
}

/** Badges the Actions Needed section while installed plugins have updates available. */
export function getPluginUpdatesSectionBadge(accessor: ServicesAccessor): IObservable<string | undefined> {
	const updates = accessor.get(IPluginUpdatesService).updatesAvailable;
	return derived(reader => {
		const count = updates.read(reader).length;
		return count === 0 ? undefined : count === 1
			? localize('pluginUpdates.badgeOne', "1 plugin update available")
			: localize('pluginUpdates.badgeMany', "{0} plugin updates available", count);
	});
}
