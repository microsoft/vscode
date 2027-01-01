/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommand } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IsWebContext } from '../../../../../platform/contextkey/common/contextkeys.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IConfirmation } from '../../../../../platform/dialogs/common/dialogs.js';
import { MANAGE_EXTENSION_COMMAND_ID } from '../../../../../platform/extensions/common/extensions.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IOpenURLOptions, IURLHandler } from '../../../../../platform/url/common/url.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { ExtensionUrlHandlerOverrideRegistry, IExtensionContributedURLHandler, IExtensionUrlHandler } from '../../browser/extensionUrlHandler.js';

suite('ExtensionUrlHandler', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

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

	test('web users can revoke remembered extension URI authorization', async () => {
		const commandId = 'workbench.extensions.action.manageAuthorizedExtensionURIs';
		const storage = store.add(new TestStorageService());
		const storageKey = 'extensionUrlHandler.confirmedExtensions';
		storage.store(storageKey, JSON.stringify(['example.extension']), StorageScope.PROFILE, StorageTarget.MACHINE);
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IStorageService, storage);
		const pick = sinon.stub().resolves([]);
		instantiation.stub(IQuickInputService, { pick });

		const configuration = new TestConfigurationService();
		store.add(configuration.onDidChangeConfigurationEmitter);
		const context = store.add(new ContextKeyService(configuration));
		IsWebContext.bindTo(context).set(true);
		const paletteItem = MenuRegistry.getMenuItems(MenuId.CommandPalette).filter(isIMenuItem).find(item => item.command.id === commandId);
		const visibleOnWeb = !!paletteItem && context.contextMatchesRules(paletteItem.when);
		const command = CommandsRegistry.getCommand(commandId);
		assert.ok(command);
		await instantiation.invokeFunction(command.handler);

		assert.deepStrictEqual({
			visibleOnWeb,
			picked: pick.firstCall.args[0].map((item: { label: string; picked: boolean }) => ({ label: item.label, picked: item.picked })),
			saved: storage.get(storageKey, StorageScope.PROFILE)
		}, {
			visibleOnWeb: true,
			picked: [{ label: 'example.extension', picked: true }],
			saved: '[]'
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
