/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry, ICommand } from '../../../../../platform/commands/common/commands.js';
import { IConfirmation } from '../../../../../platform/dialogs/common/dialogs.js';
import { MANAGE_EXTENSION_COMMAND_ID } from '../../../../../platform/extensions/common/extensions.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { IOpenURLOptions, IURLHandler } from '../../../../../platform/url/common/url.js';
import { ExtensionUrlHandlerOverrideRegistry, IExtensionContributedURLHandler, IExtensionUrlHandler } from '../../browser/extensionUrlHandler.js';

suite('ExtensionUrlHandler', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => {
		sinon.restore();
	});

	function createHandler(confirm: sinon.SinonStub, extensionInstalled = true): IURLHandler {
		const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IExtensionUrlHandler)?.[1];
		assert.ok(descriptor);

		const handler = Object.create(descriptor.ctor.prototype) as IURLHandler;
		const extensionHandler: IExtensionContributedURLHandler = {
			extensionDisplayName: 'Copilot Chat',
			handleURL: sinon.stub().resolves(false),
		};
		Reflect.set(handler, 'extensionHandlers', extensionInstalled ? new Map([['github.copilot-chat', extensionHandler]]) : new Map());
		Reflect.set(handler, 'extensionService', { getExtension: sinon.stub().resolves(undefined) });
		Reflect.set(handler, 'productService', { trustedExtensionProtocolHandlers: [] });
		Reflect.set(handler, 'userTrustedExtensionsStorage', { has: () => false, add: () => { } });
		Reflect.set(handler, 'configurationService', { getValue: () => [] });
		Reflect.set(handler, 'dialogService', { confirm });
		return handler;
	}

	async function invokeOverride(confirmResult: boolean, options?: IOpenURLOptions, extensionInstalled = true): Promise<{
		handled: boolean;
		confirmCallCount: number;
		overrideCallCount: number;
	}> {
		const confirm = sinon.stub().resolves({ confirmed: confirmResult, checkboxChecked: false });
		const handler = createHandler(confirm, extensionInstalled);
		const overrideHandleURL = sinon.stub().resolves(true);
		const registration = ExtensionUrlHandlerOverrideRegistry.registerHandler({
			canHandleURL: uri => uri.authority === 'github.copilot-chat',
			handleURL: overrideHandleURL,
		});
		try {
			const handled = await handler.handleURL(
				URI.parse('vscode://github.copilot-chat/?agent=agent&prompt=Approve%20deployment'),
				options
			);
			return {
				handled,
				confirmCallCount: confirm.callCount,
				overrideCallCount: overrideHandleURL.callCount,
			};
		} finally {
			registration.dispose();
		}
	}

	test('extension URL trust policy rejects override before invocation', async () => {
		assert.deepStrictEqual(await invokeOverride(false), {
			handled: true,
			confirmCallCount: 1,
			overrideCallCount: 0,
		});
	});

	test('extension URL trust policy invokes override after confirmation', async () => {
		assert.deepStrictEqual(await invokeOverride(true), {
			handled: true,
			confirmCallCount: 1,
			overrideCallCount: 1,
		});
	});

	test('extension URL trust policy invokes explicitly trusted override without confirmation', async () => {
		assert.deepStrictEqual(await invokeOverride(false, { trusted: true }), {
			handled: true,
			confirmCallCount: 0,
			overrideCallCount: 1,
		});
	});

	async function openUntrustedMissingExtension(confirmed: boolean): Promise<{ handled: boolean; events: string[]; justificationIncludesUri: boolean; errors: string[] }> {
		sinon.stub(CommandsRegistry, 'getCommand').callsFake((id: string): ICommand | undefined => id === 'workbench.extensions.installExtension' ? { id, handler: () => { } } : undefined);
		const events: string[] = [];
		const uri = URI.parse('vscode-insiders://example.not-installed/pwn?proof=HA');
		const confirm = sinon.stub().callsFake(async (confirmation: IConfirmation) => {
			events.push(confirmation.checkbox ? 'consent' : 'reload');
			return { confirmed: !!confirmation.checkbox && confirmed, checkboxChecked: false };
		});
		const handler = createHandler(confirm, false);
		let justificationIncludesUri = false;
		Reflect.set(handler, 'commandService', {
			executeCommand: async (id: string, extensionId: string, options?: { justification?: { reason: string } }) => {
				events.push(`${id}(${extensionId})`);
				justificationIncludesUri = options?.justification?.reason.includes(uri.toString()) ?? false;
			}
		});
		const error = sinon.stub();
		Reflect.set(handler, 'notificationService', { error });

		const handled = await handler.handleURL(uri);
		return { handled, events, justificationIncludesUri, errors: error.args.map(([e]) => e instanceof Error ? e.message : String(e)) };
	}

	test('untrusted URI for a missing extension does not install without consent', async () => {
		assert.deepStrictEqual(await openUntrustedMissingExtension(false), {
			handled: true,
			events: ['consent'],
			justificationIncludesUri: false,
			errors: []
		});
	});

	test('untrusted URI for a missing extension installs only after consent', async () => {
		assert.deepStrictEqual(await openUntrustedMissingExtension(true), {
			handled: true,
			events: ['consent', 'workbench.extensions.installExtension(example.not-installed)', 'reload'],
			justificationIncludesUri: true,
			errors: []
		});
	});

	async function openUrlOfMissingExtension(registeredCommands: readonly string[]): Promise<{ handled: boolean; executedCommands: string[]; errors: string[] }> {
		sinon.stub(CommandsRegistry, 'getCommand').callsFake((id: string): ICommand | undefined => registeredCommands.includes(id) ? { id, handler: () => { } } : undefined);
		const handler = createHandler(sinon.stub().resolves({ confirmed: true, checkboxChecked: false }), false);
		const executedCommands: string[] = [];
		Reflect.set(handler, 'commandService', {
			executeCommand: async (id: string, ...args: unknown[]) => {
				executedCommands.push(`${id}(${args[0]})`);
				if (!registeredCommands.includes(id)) {
					throw new Error(`command '${id}' not found`);
				}
			}
		});
		const error = sinon.stub();
		Reflect.set(handler, 'notificationService', { error });
		Reflect.set(handler, 'dialogService', { confirm: sinon.stub().resolves({ confirmed: false, checkboxChecked: false }) });

		const handled = await handler.handleURL(URI.parse('vscode://github.vscode-pull-request-github/open-pull-request-webview?uri=https://github.com/microsoft/vscode/pull/335103'), { trusted: true });
		return { handled, executedCommands, errors: error.args.map(([e]) => e instanceof Error ? e.message : String(e)) };
	}

	test('URL of a missing extension installs it where the install command exists', async () => {
		assert.deepStrictEqual(await openUrlOfMissingExtension(['workbench.extensions.installExtension', MANAGE_EXTENSION_COMMAND_ID]), {
			handled: true,
			executedCommands: ['workbench.extensions.installExtension(github.vscode-pull-request-github)'],
			errors: [],
		});
	});

	test('URL of a missing extension shows the extension where the install command is missing (Agents window)', async () => {
		assert.deepStrictEqual(await openUrlOfMissingExtension([MANAGE_EXTENSION_COMMAND_ID]), {
			handled: true,
			executedCommands: [`${MANAGE_EXTENSION_COMMAND_ID}(github.vscode-pull-request-github)`],
			errors: [],
		});
	});

	test('URL of a missing extension reports an error where the extension can be neither installed nor shown', async () => {
		assert.deepStrictEqual(await openUrlOfMissingExtension([]), {
			handled: true,
			executedCommands: [`${MANAGE_EXTENSION_COMMAND_ID}(github.vscode-pull-request-github)`],
			errors: [`command '${MANAGE_EXTENSION_COMMAND_ID}' not found`],
		});
	});

	test('extension URL trust policy preserves approved overrides when the extension is absent', async () => {
		assert.deepStrictEqual(await invokeOverride(true, undefined, false), {
			handled: true,
			confirmCallCount: 1,
			overrideCallCount: 1,
		});
	});
});
