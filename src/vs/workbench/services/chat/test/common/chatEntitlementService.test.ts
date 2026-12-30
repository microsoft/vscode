/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ChatEntitlement, ChatEntitlementContext, ChatEntitlementContextKeys, chatRequiresSetup, IChatSetupRequirement } from '../../common/chatEntitlementService.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';

suite('chatRequiresSetup', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function context(overrides: Partial<IChatSetupRequirement> = {}): IChatSetupRequirement {
		return {
			completed: true,
			disabled: false,
			untrusted: false,
			entitlement: ChatEntitlement.Pro,
			anonymous: false,
			hasByokModels: false,
			...overrides,
		};
	}

	test('a completed, signed-up user does not require setup', () => {
		assert.strictEqual(chatRequiresSetup(context()), false);
	});

	test('not completed requires setup', () => {
		assert.strictEqual(chatRequiresSetup(context({ completed: false })), true);
	});

	test('not completed but BYOK models present does not require setup', () => {
		assert.strictEqual(chatRequiresSetup(context({ completed: false, hasByokModels: true })), false);
	});

	test('disabled requires setup', () => {
		assert.strictEqual(chatRequiresSetup(context({ disabled: true })), true);
	});

	test('untrusted requires setup', () => {
		assert.strictEqual(chatRequiresSetup(context({ untrusted: true })), true);
	});

	test('entitlement Available requires setup (sign up)', () => {
		assert.strictEqual(chatRequiresSetup(context({ entitlement: ChatEntitlement.Available })), true);
	});

	test('signed out (Unknown) requires setup', () => {
		// completed: true so the result is driven by the Unknown entitlement, not the "not completed" clause.
		assert.strictEqual(chatRequiresSetup(context({ completed: true, entitlement: ChatEntitlement.Unknown })), true);
	});

	test('signed out but anonymous access enabled does not require setup', () => {
		// Anonymous excepts the "signed out" entitlement clause; the completed
		// clause is satisfied because opting into anonymous completes setup.
		assert.strictEqual(chatRequiresSetup(context({ completed: true, entitlement: ChatEntitlement.Unknown, anonymous: true })), false);
	});

	test('signed out but BYOK models present does not require setup', () => {
		assert.strictEqual(chatRequiresSetup(context({ completed: false, entitlement: ChatEntitlement.Unknown, hasByokModels: true })), false);
	});
});

suite('ChatEntitlementContext', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const proEntitlement = { entitlement: ChatEntitlement.Pro, organisations: ['org'], isStaff: false, sku: 'sku', copilotTrackingId: 'tracking' };

	function createContext(storageService: IStorageService) {
		const contextKeyService = new MockContextKeyService();
		const context = store.add(new ChatEntitlementContext(contextKeyService, storageService, new NullLogService(), new TestConfigurationService(), NullTelemetryService));
		return {
			context,
			snapshot: () => {
				const state = context.state;
				return {
					completed: !!state.completed,
					entitlement: state.entitlement,
					disabled: !!state.disabled,
					untrusted: !!state.untrusted,
					completedKey: contextKeyService.getContextKeyValue<boolean>(ChatEntitlementContextKeys.Setup.completed.key) === true
				};
			}
		};
	}

	test('setup completed in another context on the same profile storage is picked up live and not overwritten', async () => {
		const sharedStorage = store.add(new InMemoryStorageService());
		const namedProfileStorage = store.add(new InMemoryStorageService());

		// Editor, Agents and a named profile window are all open before setup
		const editor = createContext(sharedStorage);
		const agents = createContext(sharedStorage);
		const named = createContext(namedProfileStorage);
		await editor.context.update({ installed: true, disabled: true, untrusted: true, disabledInWorkspace: false });
		await agents.context.update({ installed: true, disabled: false, untrusted: false, disabledInWorkspace: false });
		await named.context.update({ installed: true, disabled: true, untrusted: false, disabledInWorkspace: false });

		// Setup completes in the Agents window
		await agents.context.update(proEntitlement);
		await agents.context.update({ completed: true });
		const editorLive = editor.snapshot();

		// A later extension enablement update in the editor window
		await editor.context.update({ installed: true, disabled: false, untrusted: true, disabledInWorkspace: false });
		const editorAfterUpdate = editor.snapshot();
		const agentsAfterEditorUpdate = agents.snapshot();

		// Restart
		const editorRestarted = createContext(sharedStorage);
		const namedRestarted = createContext(namedProfileStorage);

		assert.deepStrictEqual({
			editorLive,
			editorAfterUpdate,
			agentsAfterEditorUpdate,
			editorRestarted: editorRestarted.snapshot(),
			named: named.snapshot(),
			namedRestarted: namedRestarted.snapshot()
		}, {
			editorLive: { completed: true, entitlement: ChatEntitlement.Pro, disabled: true, untrusted: true, completedKey: true },
			editorAfterUpdate: { completed: true, entitlement: ChatEntitlement.Pro, disabled: false, untrusted: true, completedKey: true },
			agentsAfterEditorUpdate: { completed: true, entitlement: ChatEntitlement.Pro, disabled: false, untrusted: false, completedKey: true },
			editorRestarted: { completed: true, entitlement: ChatEntitlement.Pro, disabled: false, untrusted: true, completedKey: true },
			named: { completed: false, entitlement: ChatEntitlement.Unknown, disabled: true, untrusted: false, completedKey: false },
			namedRestarted: { completed: false, entitlement: ChatEntitlement.Unknown, disabled: true, untrusted: false, completedKey: false }
		});
	});

	test('a later entitlement refresh in a stale context does not reset shared setup completion', async () => {
		const sharedStorage = store.add(new InMemoryStorageService());

		const editor = createContext(sharedStorage);
		const agents = createContext(sharedStorage);

		await agents.context.update(proEntitlement);
		await agents.context.update({ completed: true });
		await editor.context.update(proEntitlement);

		assert.deepStrictEqual({
			editor: editor.snapshot().completed,
			restarted: createContext(sharedStorage).snapshot().completed
		}, { editor: true, restarted: true });
	});
});
