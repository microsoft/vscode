/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CancellationToken } from '../../../../../base/common/cancellation.js';
import type { IDisposable } from '../../../../../base/common/lifecycle.js';
import type { IObservable } from '../../../../../base/common/observable.js';
import type { URI } from '../../../../../base/common/uri.js';

export interface ICustomizationManagementMcpServer {
	/** Opaque within this binding; stable across refreshes and never reassigned to a different entry. */
	readonly id: string;
	readonly name: string;
	readonly label: string;
	readonly description?: string;
	readonly origin: {
		readonly kind: 'user' | 'workspace' | 'host' | 'extension' | 'plugin' | 'connector' | 'builtin' | 'organization' | 'account' | 'unknown';
		readonly label?: string;
		/** A display or navigation resource in client URI space, not a mutation target. */
		readonly uri?: URI;
	};
	readonly uninstall: { readonly kind: 'available' } | { readonly kind: 'unavailable'; readonly reason: string };
}

export type CustomizationManagementMcpInventory =
	| { readonly kind: 'loading' }
	| { readonly kind: 'ready'; readonly servers: readonly ICustomizationManagementMcpServer[] }
	| { readonly kind: 'unavailable'; readonly reason: string };

export type CustomizationManagementUninstallResult =
	| { readonly kind: 'uninstalled' }
	| { readonly kind: 'stale' }
	| { readonly kind: 'unsupported'; readonly reason: string };

export interface ICustomizationManagementBinding extends IDisposable {
	readonly mcp: {
		readonly inventory: IObservable<CustomizationManagementMcpInventory>;
		/**
		 * Revalidate this binding and entry before applying the removal, including after any review. Reject with
		 * CancellationError when cancelled before apply; propagate backend failures rather than reporting success.
		 */
		uninstall(id: string, token: CancellationToken): Promise<CustomizationManagementUninstallResult>;
	};
}

export interface ICustomizationManagementProvider {
	/**
	 * Bind to the exact target, or return undefined if this provider cannot manage it. Consumers dispose
	 * bindings on target change or teardown; disposed or invalidated bindings must not apply new writes.
	 */
	bind(sessionResource: URI): ICustomizationManagementBinding | undefined;
}
