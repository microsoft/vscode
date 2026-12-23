/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { Extensions, IConfigurationRegistry, ManagedSettingsPresentationValue } from '../../../../platform/configuration/common/configurationRegistry.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IManagedSettingsService } from '../../../../platform/policy/common/copilotManagedSettings.js';
import { Registry } from '../../../../platform/registry/common/platform.js';

export const IManagedSettingsPresentationService = createDecorator<IManagedSettingsPresentationService>('managedSettingsPresentationService');

/** Presentation-only restrictions; does not replace runtime policy enforcement. */
export interface IManagedSettingsPresentationService {
	readonly _serviceBrand: undefined;
	/** Fires with the settings whose {@link getValue} or {@link getDefaultDescription} changed. */
	readonly onDidChange: Event<ReadonlySet<string>>;
	getValue(setting: string, localValue?: unknown): ManagedSettingsPresentationValue | undefined;
	/** Explains a default the organization supplies for a setting without locking it. */
	getDefaultDescription(setting: string): string | undefined;
}

interface IManagedSettingPresentation {
	readonly value?: ManagedSettingsPresentationValue;
	readonly defaultDescription?: string;
}

export class ManagedSettingsPresentationService extends Disposable implements IManagedSettingsPresentationService {
	declare readonly _serviceBrand: undefined;

	private readonly registry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
	private presentations = new Map<string, IManagedSettingPresentation>();
	private readonly _onDidChange = this._register(new Emitter<ReadonlySet<string>>());
	readonly onDidChange = this._onDidChange.event;

	constructor(
		@IManagedSettingsService private readonly managedSettingsService: IManagedSettingsService,
	) {
		super();
		this.update();
		this._register(managedSettingsService.onDidChangeManagedSettings(() => this.update()));
		this._register(this.registry.onDidUpdateConfiguration(() => this.update()));
		// A default description can name models that publish late; their owner notifies a schema update.
		this._register(this.registry.onDidSchemaChange(() => this.update()));
	}

	getValue(setting: string, localValue?: unknown): ManagedSettingsPresentationValue | undefined {
		return this.registry.getConfigurationProperties()[setting]?.managedSettingsPresentation?.(key => this.managedSettingsService.getManagedSettingValue(key), localValue);
	}

	getDefaultDescription(setting: string): string | undefined {
		return this.registry.getConfigurationProperties()[setting]?.managedDefaultDescription?.(this.managedSettingsService.getManagedSettings());
	}

	private update(): void {
		const presentations = new Map<string, IManagedSettingPresentation>();
		const changed = new Set<string>();
		for (const [key, property] of Object.entries(this.registry.getConfigurationProperties())) {
			if (!property.managedSettingsPresentation && !property.managedDefaultDescription) {
				continue;
			}
			const presentation: IManagedSettingPresentation = { value: this.getValue(key), defaultDescription: this.getDefaultDescription(key) };
			if (presentation.value !== undefined || presentation.defaultDescription !== undefined) {
				presentations.set(key, presentation);
			}
			if (!equals(presentation.value, this.presentations.get(key)?.value) || presentation.defaultDescription !== this.presentations.get(key)?.defaultDescription) {
				changed.add(key);
			}
		}
		for (const key of this.presentations.keys()) {
			if (!presentations.has(key)) {
				changed.add(key);
			}
		}
		this.presentations = presentations;
		if (changed.size) {
			this._onDidChange.fire(changed);
		}
	}
}

registerSingleton(IManagedSettingsPresentationService, ManagedSettingsPresentationService, InstantiationType.Delayed);
