/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { autorun } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { ICustomizationManagementMcpServer, ICustomizationManagementProvider } from '../../common/customizationManagement/customizationManagementProvider.js';

const firstTarget = URI.parse('test-harness:/first');
const secondTarget = URI.parse('test-harness:/second');
const firstServer: ICustomizationManagementMcpServer = { id: 'one', name: 'shared', label: 'Shared', origin: { kind: 'user' }, uninstall: { kind: 'available' } };
const secondServer: ICustomizationManagementMcpServer = { ...firstServer, id: 'two', origin: { kind: 'workspace' } };
const pluginServer: ICustomizationManagementMcpServer = { ...firstServer, id: 'plugin', origin: { kind: 'plugin' }, uninstall: { kind: 'unavailable', reason: 'Provided by a plugin' } };

export function customizationManagementContractTests(
	name: string,
	createProvider: (
		review: () => Promise<boolean>,
		targets: readonly { readonly target: URI; readonly servers: readonly ICustomizationManagementMcpServer[] }[],
	) => ICustomizationManagementProvider,
): void {
	suite(name, () => {
		const store = ensureNoDisposablesAreLeakedInTestSuite();

		function create(review: () => Promise<boolean>): ICustomizationManagementProvider {
			return createProvider(review, [
				{ target: firstTarget, servers: [firstServer, secondServer, pluginServer] },
				{ target: secondTarget, servers: [firstServer] },
			]);
		}

		function bind(provider: ICustomizationManagementProvider, target: URI) {
			const binding = provider.bind(target);
			assert.ok(binding);
			return store.add(binding);
		}

		test('publishes the removal of only the selected entry despite matching names and IDs elsewhere', async () => {
			const provider = create(async () => true);
			const first = bind(provider, firstTarget);
			const second = bind(provider, secondTarget);
			const changes: string[][] = [];
			store.add(autorun(reader => {
				const inventory = first.mcp.inventory.read(reader);
				if (inventory.kind === 'ready') {
					changes.push(inventory.servers.map(server => server.id));
				}
			}));

			const result = await first.mcp.uninstall(firstServer.id, CancellationToken.None);
			assert.deepStrictEqual({ result, changes, other: second.mcp.inventory.get() }, {
				result: { kind: 'uninstalled' },
				changes: [[firstServer.id, secondServer.id, pluginServer.id], [secondServer.id, pluginServer.id]],
				other: { kind: 'ready', servers: [firstServer] },
			});
		});

		test('does not apply an uninstall confirmed after the binding was disposed', async () => {
			const enteredReview = new DeferredPromise<void>();
			const decision = new DeferredPromise<boolean>();
			const provider = create(async () => {
				await enteredReview.complete();
				return decision.p;
			});
			const first = bind(provider, firstTarget);
			const uninstall = first.mcp.uninstall(firstServer.id, CancellationToken.None);
			await enteredReview.p;
			first.dispose();
			const second = bind(provider, secondTarget);
			await decision.complete(true);

			assert.deepStrictEqual({
				result: await uninstall,
				original: bind(provider, firstTarget).mcp.inventory.get(),
				current: second.mcp.inventory.get(),
			}, {
				result: { kind: 'stale' },
				original: { kind: 'ready', servers: [firstServer, secondServer, pluginServer] },
				current: { kind: 'ready', servers: [firstServer] },
			});
		});

		test('distinguishes cancellation from unsupported and missing entries', async () => {
			let reviews = 0;
			const provider = create(async () => {
				reviews++;
				return false;
			});
			const { mcp } = bind(provider, firstTarget);

			await assert.rejects(mcp.uninstall(firstServer.id, CancellationToken.None), CancellationError);
			assert.deepStrictEqual({
				unsupported: await mcp.uninstall(pluginServer.id, CancellationToken.None),
				missing: await mcp.uninstall('missing', CancellationToken.None),
				reviews,
				inventory: mcp.inventory.get(),
			}, {
				unsupported: { kind: 'unsupported', reason: 'Provided by a plugin' },
				missing: { kind: 'stale' },
				reviews: 1,
				inventory: { kind: 'ready', servers: [firstServer, secondServer, pluginServer] },
			});
		});
	});
}
