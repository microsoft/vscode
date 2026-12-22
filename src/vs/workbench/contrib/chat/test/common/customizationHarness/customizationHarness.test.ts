/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable, waitForState } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICustomizationHarnessOperations } from '../../../common/customizationHarness/customizationHarness.js';
import { CustomizationHarnessBase } from '../../../common/customizationHarness/customizationHarnessBase.js';
import { CustomizationInventoryLoader } from '../../../common/customizationHarness/customizationInventoryLoader.js';

suite('CustomizationHarness', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('inventory loader reloads on change and keeps the last snapshot when a reload fails', async () => {
		const changed = disposables.add(new Emitter<void>());
		const results: (readonly string[] | Error)[] = [['a', 'b'], new Error('offline'), ['c']];
		const loader = disposables.add(new CustomizationInventoryLoader(async () => {
			const result = results.shift()!;
			if (result instanceof Error) {
				throw result;
			}
			return result;
		}, changed.event));

		const loaded = await waitForState(loader.inventory, inventory => inventory.resolved);
		await loader.refresh();
		const failed = loader.inventory.get();
		changed.fire();
		const reloaded = await waitForState(loader.inventory, inventory => inventory.items[0] === 'c');

		assert.deepStrictEqual([loaded, failed, reloaded], [
			{ resolved: true, items: ['a', 'b'] },
			{ resolved: true, items: ['a', 'b'], error: 'offline' },
			{ resolved: true, items: ['c'] },
		]);
	});

	test('harness shares operations per session until the last reference is released', () => {
		class TestOperations extends Disposable implements ICustomizationHarnessOperations {
			readonly marketplaces = constObservable(undefined);
			readonly plugins = constObservable(undefined);
			readonly mcpServers = constObservable(undefined);
			readonly catalog = constObservable(undefined);
			disposed = false;
			constructor(readonly sessionResource: URI) {
				super();
			}
			override dispose(): void {
				this.disposed = true;
				super.dispose();
			}
		}
		const created: TestOperations[] = [];
		class TestHarness extends CustomizationHarnessBase {
			protected createOperations(sessionResource: URI): TestOperations {
				const operations = new TestOperations(sessionResource);
				created.push(operations);
				return operations;
			}
		}
		const harness = disposables.add(new TestHarness('test'));
		const session = URI.parse('test:/session');

		const first = harness.acquire(session);
		const second = harness.acquire(session);
		const other = harness.acquire(URI.parse('test:/other'));
		first.dispose();
		const disposedAfterFirstRelease = created[0].disposed;
		second.dispose();
		const third = harness.acquire(session);
		third.dispose();
		other.dispose();

		assert.deepStrictEqual({
			sessions: created.map(operations => operations.sessionResource.toString()),
			shared: first.object === second.object,
			disposedAfterFirstRelease,
			disposed: created.map(operations => operations.disposed),
		}, {
			sessions: ['test:/session', 'test:/other', 'test:/session'],
			shared: true,
			disposedAfterFirstRelease: false,
			disposed: [true, true, true],
		});
	});
});
