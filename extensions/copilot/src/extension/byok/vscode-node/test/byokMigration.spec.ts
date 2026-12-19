/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigurationTarget } from 'vscode';
import { BlockedExtensionService, IBlockedExtensionService } from '../../../../platform/chat/common/blockedExtensionService';
import { AzureAuthMode, Config, ConfigKey, IConfigurationService, InspectConfigResult } from '../../../../platform/configuration/common/configurationService';
import { ConfigurationServiceImpl } from '../../../../platform/configuration/vscode/configurationServiceImpl';
import { IVSCodeExtensionContext } from '../../../../platform/extContext/common/extensionContext';
import { mock } from '../../../../util/common/test/simpleMock';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { SyncDescriptor } from '../../../../util/vs/platform/instantiation/common/descriptors';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { createExtensionUnitTestingServices } from '../../../test/node/services';
import { AzureBYOKModelProvider } from '../azureProvider';
import { IBYOKStorageService } from '../byokStorageService';
import { CustomOAIBYOKModelProvider } from '../customOAIProvider';
import { OllamaLMProvider } from '../ollamaProvider';

const { inspect, get, update, executeCommand } = vi.hoisted(() => ({
	inspect: vi.fn(),
	get: vi.fn(),
	update: vi.fn().mockResolvedValue(undefined),
	executeCommand: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('vscode', async importOriginal => ({
	...await importOriginal<typeof import('vscode')>(),
	ChatHookType: undefined,
	ChatRequest: undefined,
	LanguageModelToolInformation: undefined,
	Extension: undefined,
	ChatMcpToolInvocationData: undefined,
	LanguageModelChatApiType: undefined,
	ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
	commands: { executeCommand },
	workspace: {
		getConfiguration: () => ({ inspect, get, update }),
		onDidChangeConfiguration: () => ({ dispose() { } }),
	},
}));

class TestAzureProvider extends AzureBYOKModelProvider {
	dispose(): void { this._lmWrapper.dispose(); }
}

class TestCustomOAIProvider extends CustomOAIBYOKModelProvider {
	dispose(): void { this._lmWrapper.dispose(); }
}

class TestOllamaProvider extends OllamaLMProvider {
	dispose(): void { this._lmWrapper.dispose(); }
}

describe('Legacy BYOK migration', () => {
	const disposables = new DisposableStore();

	afterEach(() => {
		disposables.clear();
		vi.clearAllMocks();
	});

	function configure<T>(key: Config<T>, scoped: InspectConfigResult<T>): void {
		inspect.mockImplementation((id: string) => id === key.id ? { key: id, ...scoped } : undefined);
		get.mockImplementation((id: string) => id === key.id ? scoped.workspaceFolderValue ?? scoped.workspaceValue ?? scoped.globalValue ?? scoped.defaultValue : undefined);
	}

	function instantiate(vendor: 'azure' | 'customoai' | 'ollama', apiKey?: string) {
		const services = disposables.add(createExtensionUnitTestingServices());
		services.define(IConfigurationService, new SyncDescriptor(ConfigurationServiceImpl));
		services.define(IBlockedExtensionService, new SyncDescriptor(BlockedExtensionService));
		const accessor = disposables.add(services.createTestingAccessor());
		const instantiation = accessor.get(IInstantiationService);
		const migrationMarker = vi.spyOn(accessor.get(IVSCodeExtensionContext).globalState, 'update');
		const getAPIKey = vi.fn<IBYOKStorageService['getAPIKey']>().mockResolvedValue(apiKey);
		const storage = new class extends mock<IBYOKStorageService>() {
			override getAPIKey = getAPIKey;
		}();

		switch (vendor) {
			case 'azure':
				disposables.add(instantiation.createInstance(TestAzureProvider, storage));
				break;
			case 'customoai':
				disposables.add(instantiation.createInstance(TestCustomOAIProvider, storage));
				break;
			case 'ollama':
				disposables.add(instantiation.createInstance(TestOllamaProvider, storage));
				break;
		}
		return { getAPIKey, migrationMarker };
	}

	const userUrl = 'https://user.example.invalid';
	const folderUrl = 'https://folder.example.invalid';
	const models = (url: string) => ({
		model: { name: 'Model', url, toolCalling: false, vision: false, maxInputTokens: 8192, maxOutputTokens: 2048 },
	});
	const providers = [
		{ vendor: 'azure', setting: ConfigKey.Deprecated.AzureModels },
		{ vendor: 'customoai', setting: ConfigKey.Deprecated.CustomOAIModels },
	] as const;

	describe.each(providers)('$vendor', ({ vendor, setting }) => {
		it.each(['workspaceValue', 'workspaceFolderValue', 'defaultValue'] as const)('skips a model supplied only by %s', async scope => {
			configure(setting, { [scope]: models(folderUrl) });
			const { getAPIKey, migrationMarker } = instantiate(vendor);
			await Promise.resolve();

			expect({ keyLookups: getAPIKey.mock.calls, migrations: executeCommand.mock.calls, markers: migrationMarker.mock.calls }).toEqual({
				keyLookups: [],
				migrations: [],
				markers: [],
			});
		});

		it('migrates the user model and marks migration complete', async () => {
			configure(setting, { globalValue: models(userUrl), workspaceFolderValue: models(folderUrl) });
			const { migrationMarker } = instantiate(vendor, 'test-key');
			await vi.waitFor(() => expect(migrationMarker).toHaveBeenCalledWith(expect.any(String), true));

			expect(executeCommand.mock.calls).toEqual([[
				'lm.migrateLanguageModelsProviderGroup',
				expect.objectContaining({
					vendor,
					models: [expect.objectContaining({ id: 'model', url: userUrl })],
					apiKey: 'test-key',
				}),
			]]);
		});
	});

	it('clears the legacy Azure authentication mode only from user settings', async () => {
		const key = ConfigKey.Deprecated.AzureAuthType;
		configure(key, { globalValue: AzureAuthMode.ApiKey, workspaceValue: AzureAuthMode.EntraId });
		instantiate('azure');
		await vi.waitFor(() => expect(update.mock.calls).toEqual([[key.id, undefined, ConfigurationTarget.Global]]));
	});

	it('does not migrate or clear a folder-only Ollama endpoint', async () => {
		configure(ConfigKey.Deprecated.OllamaEndpoint, { workspaceFolderValue: folderUrl });
		instantiate('ollama');
		await Promise.resolve();

		expect({ migrations: executeCommand.mock.calls, updates: update.mock.calls }).toEqual({ migrations: [], updates: [] });
	});

	it('migrates the user Ollama endpoint and clears it only from user settings', async () => {
		const key = ConfigKey.Deprecated.OllamaEndpoint;
		configure(key, { globalValue: userUrl, workspaceFolderValue: folderUrl });
		instantiate('ollama');
		await vi.waitFor(() => expect(update.mock.calls).toEqual([[key.id, undefined, ConfigurationTarget.Global]]));

		expect(executeCommand.mock.calls).toEqual([[
			'lm.migrateLanguageModelsProviderGroup',
			{ vendor: 'ollama', name: 'Ollama', url: userUrl },
		]]);
	});
});
