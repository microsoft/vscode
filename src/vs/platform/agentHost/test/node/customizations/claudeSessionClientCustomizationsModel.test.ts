/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { ISyncedCustomization } from '../../../common/agentPluginManager.js';
import { CustomizationLoadStatus, CustomizationType, customizationId } from '../../../common/state/sessionState.js';
import { CustomizationEnablementKind, McpServerStatus, type CustomizationEnablement } from '../../../common/state/protocol/state.js';
import { SessionClientCustomizationsDiff } from '../../../node/claude/customizations/claudeSessionClientCustomizationsModel.js';
import { createNoopCustomizationEnablementService } from '../testCustomizationEnablementService.js';

function synced(uri: string, opts: { dir?: string; enabled?: boolean; nonce?: string; name?: string; enablement?: readonly CustomizationEnablement[]; childEnablement?: Readonly<Record<string, readonly CustomizationEnablement[]>> } = {}): ISyncedCustomization {
	return {
		customization: {
			type: CustomizationType.Plugin,
			id: customizationId(uri),
			uri,
			name: opts.name ?? uri,
			...(opts.enabled === false ? {
				// TODO: Step 2 selects the persisted enablement scope.
				enablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }],
			} : {}),
			...(opts.enablement !== undefined ? { enablement: [...opts.enablement] } : {}),
			...(opts.childEnablement !== undefined ? { childEnablement: opts.childEnablement } : {}),
			load: { kind: CustomizationLoadStatus.Loaded },
			...(opts.nonce !== undefined ? { nonce: opts.nonce } : {}),
		},
		...(opts.dir !== undefined ? { pluginDir: URI.file(opts.dir) } : {}),
	};
}

suite('SessionClientCustomizationsDiff', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('fresh diff is empty and not dirty', () => {
		const diff = disposables.add(new SessionClientCustomizationsDiff());
		assert.deepStrictEqual(diff.model.state.get().synced, []);
		assert.strictEqual(diff.hasDifference, false);
	});

	test('setSyncedCustomizations flips dirty and fires onDidChange', () => {
		const diff = disposables.add(new SessionClientCustomizationsDiff());
		let fires = 0;
		disposables.add(diff.onDidChange(() => fires++));
		diff.model.setSyncedCustomizations('c1', [synced('https://a', { dir: '/p/a' })], []);
		assert.strictEqual(diff.hasDifference, true);
		assert.strictEqual(fires, 1);
	});

	test('consume records applied paths and detects desired path drift', () => {
		const diff = disposables.add(new SessionClientCustomizationsDiff());
		diff.model.setSyncedCustomizations('c1', [synced('https://a', { dir: '/p/a' })], []);
		const paths = [URI.file('/p/a')];
		assert.deepStrictEqual(diff.consume(paths), paths);
		assert.deepStrictEqual({
			hasDifference: diff.hasDifferenceFrom(paths),
			hasPathDrift: diff.hasDifferenceFrom([]),
		}, {
			hasDifference: false,
			hasPathDrift: true,
		});
	});

	test('markDirty re-flips after failed downstream reload', () => {
		const diff = disposables.add(new SessionClientCustomizationsDiff());
		diff.model.setSyncedCustomizations('c1', [synced('https://a', { dir: '/p/a' })], []);
		diff.consume([URI.file('/p/a')]);
		assert.strictEqual(diff.hasDifference, false);
		diff.markDirty();
		assert.strictEqual(diff.hasDifference, true);
	});

	test('structurally-equivalent re-send is deduped (no fire, no dirty)', () => {
		const diff = disposables.add(new SessionClientCustomizationsDiff());
		diff.model.setSyncedCustomizations('c1', [synced('https://a', { dir: '/p/a' })], []);
		diff.consume([URI.file('/p/a')]);
		let fires = 0;
		disposables.add(diff.onDidChange(() => fires++));
		diff.model.setSyncedCustomizations('c1', [synced('https://a', { dir: '/p/a' })], []);
		assert.strictEqual(fires, 0);
		assert.strictEqual(diff.hasDifference, false);
	});

	test('equivalent deserialized enablement snapshots are deduped', () => {
		const diff = disposables.add(new SessionClientCustomizationsDiff());
		const enablement: readonly CustomizationEnablement[] = [{ kind: CustomizationEnablementKind.Global, enabled: false }];
		diff.model.setSyncedCustomizations('c1', [synced('https://a', {
			dir: '/p/a',
			enablement,
			childEnablement: {
				first: [{ kind: CustomizationEnablementKind.Global, enabled: false }],
				second: [{ kind: CustomizationEnablementKind.Global, enabled: true }],
			},
		})], []);
		diff.consume([URI.file('/p/a')]);
		let fires = 0;
		disposables.add(diff.onDidChange(() => fires++));

		diff.model.setSyncedCustomizations('c1', [synced('https://a', {
			dir: '/p/a',
			enablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }],
			childEnablement: {
				second: [{ kind: CustomizationEnablementKind.Global, enabled: true }],
				first: [{ kind: CustomizationEnablementKind.Global, enabled: false }],
			},
		})], []);

		assert.deepStrictEqual({ fires, hasDifference: diff.hasDifference }, { fires: 0, hasDifference: false });
	});

	test('child enablement changes flip dirty with the same plugin nonce', () => {
		const diff = disposables.add(new SessionClientCustomizationsDiff());
		diff.model.setSyncedCustomizations('c1', [synced('https://a', {
			dir: '/p/a',
			nonce: 'v1',
			childEnablement: { bundled: [{ kind: CustomizationEnablementKind.Global, enabled: false }] },
		})], []);
		diff.consume([URI.file('/p/a')]);

		diff.model.setSyncedCustomizations('c1', [synced('https://a', {
			dir: '/p/a',
			nonce: 'v1',
			childEnablement: { bundled: [{ kind: CustomizationEnablementKind.Global, enabled: true }] },
		})], []);

		assert.strictEqual(diff.hasDifference, true);
	});

	test('nonce change at same URI / pluginDir flips dirty', () => {
		const diff = disposables.add(new SessionClientCustomizationsDiff());
		diff.model.setSyncedCustomizations('c1', [synced('https://a', { dir: '/p/a', nonce: 'v1' })], []);
		diff.consume([URI.file('/p/a')]);
		diff.model.setSyncedCustomizations('c1', [synced('https://a', { dir: '/p/a', nonce: 'v2' })], []);
		assert.strictEqual(diff.hasDifference, true);
	});

	test('name change at same URI flips dirty (state observable fires for workbench refetch)', () => {
		const diff = disposables.add(new SessionClientCustomizationsDiff());
		diff.model.setSyncedCustomizations('c1', [synced('https://a', { dir: '/p/a', name: 'A' })], []);
		diff.consume([URI.file('/p/a')]);
		let fires = 0;
		disposables.add(diff.onDidChange(() => fires++));
		diff.model.setSyncedCustomizations('c1', [synced('https://a', { dir: '/p/a', name: 'A renamed' })], []);
		assert.strictEqual(fires, 1);
		assert.strictEqual(diff.hasDifference, true);
	});

	test('merges multiple clients and dedupes by id (first client wins); removeClient drops a client', () => {
		const diff = disposables.add(new SessionClientCustomizationsDiff());
		diff.model.setSyncedCustomizations('c1', [synced('https://a', { dir: '/p/a' })], []);
		diff.model.setSyncedCustomizations('c2', [synced('https://b', { dir: '/p/b' })], []);
		assert.deepStrictEqual(
			diff.model.state.get().synced.map(item => item.customization.uri),
			['https://a', 'https://b'],
		);

		diff.model.removeClient('c1');
		assert.deepStrictEqual(
			diff.model.state.get().synced.map(item => item.customization.uri),
			['https://b'],
		);
	});

	test('a client resend changes enablement precedence without changing the synced winner', () => {
		const diff = disposables.add(new SessionClientCustomizationsDiff());
		const { model } = diff;
		const owner = URI.parse('claude:/session');
		const service = createNoopCustomizationEnablementService();
		const inputs: [string, readonly CustomizationEnablement[]][] = [];
		service.applyClientGlobalEnablement = (session, target, enablement) => {
			inputs.push([target.name, enablement]);
			return service.resolve(session, target);
		};
		const first = synced('https://a', { name: 'First' });
		const second = synced('https://a', { name: 'Second' });
		const enabled = { kind: CustomizationEnablementKind.Global, enabled: true } as const;
		const disabled = { kind: CustomizationEnablementKind.Global, enabled: false } as const;
		const firstInput = { ...first.customization, enablement: [enabled] };
		const secondInput = { ...second.customization, enablement: [disabled], childEnablement: { bundled: [disabled] } };
		const candidate = {
			...first.customization,
			children: [{
				type: CustomizationType.McpServer,
				id: 'bundled',
				uri: 'file:///p/a/.mcp.json',
				name: 'bundled',
				state: { kind: McpServerStatus.Starting },
			}],
		} satisfies typeof first.customization;
		const readInputs = (): typeof inputs => {
			model.resolveEnablement(service, owner, [candidate]);
			return inputs.splice(0);
		};
		model.setSyncedCustomizations('c1', [first], [firstInput]);
		model.setSyncedCustomizations('c2', [second], [secondInput]);
		const before = readInputs();
		diff.consume([]);
		let notifications = 0;
		disposables.add(diff.onDidChange(() => notifications++));
		model.setSyncedCustomizations('c1', [first], [firstInput]);
		const after = readInputs();
		model.removeClient('c2');

		assert.deepStrictEqual({
			before,
			after,
			afterRemoval: readInputs(),
			synced: model.state.get().synced.map(item => item.customization.name),
			notifications,
			dirty: diff.hasDifference,
		}, {
			before: [['First', [disabled]], ['bundled', [disabled]]],
			after: [['First', [enabled]], ['bundled', [disabled]]],
			afterRemoval: [['First', [enabled]]],
			synced: ['First'],
			notifications: 0,
			dirty: false,
		});
	});
});
