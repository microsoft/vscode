/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createSingleCallFunction } from '../../../../../base/common/functional.js';
import { Disposable, IDisposable, IReference } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICustomizationHarness, ICustomizationHarnessOperations } from './customizationHarness.js';

/**
 * Shares one set of operations per chat session between everyone who
 * acquires it, and disposes them when the last reference is released or the
 * harness is disposed.
 */
export abstract class CustomizationHarnessBase extends Disposable implements ICustomizationHarness {

	private readonly _sessions = new Map<string, { readonly operations: ICustomizationHarnessOperations & IDisposable; count: number }>();

	constructor(readonly id: string) {
		super();
	}

	acquire(sessionResource: URI): IReference<ICustomizationHarnessOperations> {
		if (this._store.isDisposed) {
			throw new Error(`Customization harness '${this.id}' is disposed.`);
		}
		const key = sessionResource.toString();
		let entry = this._sessions.get(key);
		if (!entry) {
			entry = { operations: this.createOperations(sessionResource), count: 0 };
			this._sessions.set(key, entry);
		}
		const acquired = entry;
		acquired.count++;
		return {
			object: acquired.operations,
			dispose: createSingleCallFunction(() => {
				if (--acquired.count === 0 && this._sessions.get(key) === acquired) {
					this._sessions.delete(key);
					acquired.operations.dispose();
				}
			}),
		};
	}

	protected abstract createOperations(sessionResource: URI): ICustomizationHarnessOperations & IDisposable;

	override dispose(): void {
		for (const { operations } of this._sessions.values()) {
			operations.dispose();
		}
		this._sessions.clear();
		super.dispose();
	}
}
