/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as vscode from 'vscode';
import { Emitter, Event } from '../../../../base/common/event.js';
import { mock, upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { AbstractDebugAdapter } from '../../../contrib/debug/common/abstractDebugAdapter.js';
import { ExtensionDescriptionRegistry } from '../../../services/extensions/common/extensionDescriptionRegistry.js';
import { nullExtensionDescription } from '../../../services/extensions/common/extensions.js';
import { IDebugSessionDto, MainThreadDebugServiceShape } from '../../common/extHost.protocol.js';
import { IExtHostCommands } from '../../common/extHostCommands.js';
import { IExtHostConfiguration } from '../../common/extHostConfiguration.js';
import { ExtHostDebugServiceBase, ExtHostDebugSession } from '../../common/extHostDebugService.js';
import { IExtHostEditorTabs } from '../../common/extHostEditorTabs.js';
import { IExtHostExtensionService } from '../../common/extHostExtensionService.js';
import { IExtHostTesting } from '../../common/extHostTesting.js';
import { DebugAdapterInlineImplementation } from '../../common/extHostTypes.js';
import { IExtHostVariableResolverProvider } from '../../common/extHostVariableResolverService.js';
import { IExtHostWorkspace } from '../../common/extHostWorkspace.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('Extension host inline debug adapters', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const message: DebugProtocol.ProtocolMessage = { type: 'event', seq: 1 };

	function createService(debugAdapter?: AbstractDebugAdapter) {
		const proxy = new class extends mock<MainThreadDebugServiceShape>() {
			override $registerDebugTypes(): void { }
			override async $registerDebugAdapterDescriptorFactory(): Promise<void> { }
			override $unregisterDebugAdapterDescriptorFactory(): void { }
			override $sessionCached(): void { }
		};
		const service = store.add(new class extends ExtHostDebugServiceBase {
			createInlineAdapter(implementation: vscode.DebugAdapter) {
				return this.createDebugAdapter(
					new DebugAdapterInlineImplementation(implementation),
					new ExtHostDebugSession(proxy, 'test', 'test', 'test', undefined, { type: 'test', request: 'launch', name: 'test' }, undefined)
				);
			}
			protected override createDebugAdapter(descriptor: vscode.DebugAdapterDescriptor, session: ExtHostDebugSession) {
				return debugAdapter ?? super.createDebugAdapter(descriptor, session);
			}
			protected override logDebugAdapterTrackerError(): void { }
		}(
			SingleProxyRPCProtocol(proxy),
			new class extends mock<IExtHostWorkspace>() { },
			upcastPartial<IExtHostExtensionService>({
				async getExtensionRegistry(): Promise<ExtensionDescriptionRegistry> {
					return new class extends mock<ExtensionDescriptionRegistry>() {
						override readonly onDidChange = Event.None;
						override getAllExtensionDescriptions() { return []; }
					};
				}
			}),
			new class extends mock<IExtHostConfiguration>() { },
			new class extends mock<IExtHostEditorTabs>() { },
			new class extends mock<IExtHostVariableResolverProvider>() { },
			new class extends mock<IExtHostCommands>() { },
			new class extends mock<IExtHostTesting>() { }
		));
		return { service, proxy };
	}

	function createAdapter(implementation: vscode.DebugAdapter) {
		const { service } = createService();
		const adapter = service.createInlineAdapter(implementation);
		assert.ok(adapter);
		return store.add(adapter);
	}

	test('stopping releases a subscription to a longer-lived publisher', async () => {
		const emitter = store.add(new Emitter<vscode.DebugProtocolMessage>());
		let disposed = 0;
		const adapter = createAdapter({
			onDidSendMessage: emitter.event,
			handleMessage() { },
			dispose() { disposed++; }
		});
		await adapter.startSession();
		await adapter.stopSession();
		assert.deepStrictEqual({ hasListeners: emitter.hasListeners(), disposed }, { hasListeners: false, disposed: 1 });
	});

	test('disposing releases the subscription', () => {
		const emitter = store.add(new Emitter<vscode.DebugProtocolMessage>());
		const adapter = createAdapter({
			onDidSendMessage: emitter.event,
			handleMessage() { },
			dispose() { }
		});
		adapter.dispose();
		assert.strictEqual(emitter.hasListeners(), false);
	});

	test('stopping preserves communication for surviving adapters', async () => {
		const emitter = store.add(new Emitter<vscode.DebugProtocolMessage>());
		const received: string[] = [];
		const sent: vscode.DebugProtocolMessage[] = [];
		const create = (name: string) => {
			const adapter = createAdapter({
				onDidSendMessage: emitter.event,
				handleMessage: message => sent.push(message),
				dispose() { emitter.fire(message); }
			});
			adapter.onMessage(() => received.push(name));
			return adapter;
		};
		const first = create('first');
		const second = create('second');
		first.sendMessage(message);
		emitter.fire(message);
		await first.stopSession();
		second.sendMessage(message);
		emitter.fire(message);
		await second.stopSession();
		assert.deepStrictEqual({ received, sent, hasListeners: emitter.hasListeners() }, {
			received: ['first', 'second', 'second', 'second'],
			sent: [message, message],
			hasListeners: false
		});
	});

	test('stopping releases the subscription when implementation disposal throws', () => {
		const emitter = store.add(new Emitter<vscode.DebugProtocolMessage>());
		const error = new Error('implementation disposal failed');
		const adapter = createAdapter({
			onDidSendMessage: emitter.event,
			handleMessage() { },
			dispose() { throw error; }
		});
		assert.throws(() => adapter.stopSession(), /^Error: implementation disposal failed$/);
		assert.strictEqual(emitter.hasListeners(), false);
	});

	test('stopping the adapter when a tracker throws', async () => {
		let stopped = false;
		const adapter = new class extends AbstractDebugAdapter {
			override get onError(): Event<Error> { return Event.None; }
			override get onExit(): Event<number | null> { return Event.None; }
			startSession(): Promise<void> { return Promise.resolve(); }
			stopSession(): Promise<void> {
				stopped = true;
				this.dispose();
				return Promise.resolve();
			}
			sendMessage(): void { }
		};
		const { service } = createService(adapter);
		const session: IDebugSessionDto = {
			id: 'session',
			type: 'test',
			name: 'test',
			parent: undefined,
			folderUri: undefined,
			configuration: { type: 'test', request: 'launch', name: 'test' }
		};
		const extension = {
			...nullExtensionDescription,
			identifier: new ExtensionIdentifier('sample.debug'),
			contributes: { debuggers: [{ type: 'test', label: 'Test' }] }
		};
		store.add(service.registerDebugAdapterDescriptorFactory(extension, 'test', {
			createDebugAdapterDescriptor: () => new DebugAdapterInlineImplementation({
				onDidSendMessage: Event.None,
				handleMessage() { },
				dispose() { }
			})
		}));
		store.add(service.registerDebugAdapterTrackerFactory('test', {
			createDebugAdapterTracker: () => ({
				onWillStopSession() {
					throw new Error('tracker failed');
				}
			})
		}));

		await service.$startDASession(1, session);
		await service.$stopDASession(1);

		assert.strictEqual(stopped, true);
	});
});
