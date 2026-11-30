/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import type { URI } from '../../../../../base/common/uri.js';
import type { CustomizationManagementMcpInventory, CustomizationManagementUninstallResult, ICustomizationManagementBinding, ICustomizationManagementMcpServer, ICustomizationManagementProvider } from '../../common/customizationManagement/customizationManagementProvider.js';

export class TestCustomizationManagementProvider implements ICustomizationManagementProvider {
	private readonly inventories = new ResourceMap<ISettableObservable<CustomizationManagementMcpInventory>>();

	constructor(private readonly review: (server: ICustomizationManagementMcpServer, token: CancellationToken) => Promise<boolean> = async () => true) { }

	setInventory(sessionResource: URI, inventory: CustomizationManagementMcpInventory): void {
		const existing = this.inventories.get(sessionResource);
		if (existing) {
			existing.set(inventory, undefined);
		} else {
			this.inventories.set(sessionResource, observableValue(this, inventory));
		}
	}

	bind(sessionResource: URI): ICustomizationManagementBinding | undefined {
		const targetInventory = this.inventories.get(sessionResource);
		if (!targetInventory) {
			return undefined;
		}
		const inventory = targetInventory;
		const review = this.review;
		return new class extends Disposable implements ICustomizationManagementBinding {
			readonly mcp = {
				inventory,
				uninstall: async (id: string, token: CancellationToken): Promise<CustomizationManagementUninstallResult> => {
					const before = this.getServer(id);
					if (!before) {
						return { kind: 'stale' };
					}
					if (before.uninstall.kind === 'unavailable') {
						return { kind: 'unsupported', reason: before.uninstall.reason };
					}
					if (token.isCancellationRequested || !await review(before, token) || token.isCancellationRequested) {
						throw new CancellationError();
					}
					const current = this.getServer(id);
					if (!current) {
						return { kind: 'stale' };
					}
					if (current.uninstall.kind === 'unavailable') {
						return { kind: 'unsupported', reason: current.uninstall.reason };
					}
					const state = inventory.get();
					if (state.kind !== 'ready') {
						return { kind: 'stale' };
					}
					inventory.set({ kind: 'ready', servers: state.servers.filter(server => server.id !== id) }, undefined);
					return { kind: 'uninstalled' };
				},
			};

			private getServer(id: string): ICustomizationManagementMcpServer | undefined {
				const state = inventory.get();
				return !this._store.isDisposed && state.kind === 'ready' ? state.servers.find(server => server.id === id) : undefined;
			}
		}();
	}
}
