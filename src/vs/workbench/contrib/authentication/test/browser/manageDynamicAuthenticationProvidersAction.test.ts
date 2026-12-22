/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IPickOptions, IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { DynamicAuthenticationProviderInfo, IDynamicAuthenticationProviderStorageService } from '../../../../services/authentication/common/dynamicAuthenticationProviderStorage.js';
import { RemoveDynamicAuthenticationProvidersAction } from '../../browser/actions/manageDynamicAuthenticationProvidersAction.js';

suite('RemoveDynamicAuthenticationProvidersAction', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const providers: DynamicAuthenticationProviderInfo[] = [
		{
			providerId: 'https://mcp-gateway.example/api/auth https://mcp-gateway.example/mcps/github/pull_requests',
			authorizationServer: 'https://mcp-gateway.example/api/auth',
			clientId: 'https://vscode.dev/oauth/client-metadata.json',
			label: 'mcp-gateway.example',
		},
		{
			providerId: 'https://mcp-gateway.example/api/auth https://mcp-gateway.example/mcps/slack client:my%20client%2F1',
			authorizationServer: 'https://mcp-gateway.example/api/auth',
			clientId: 'https://vscode.dev/oauth/client-metadata.json',
			label: 'mcp-gateway.example',
		},
	];

	async function runWithSelection(selectedIndices: number[]) {
		let pickedItems: { label: string; description: string | undefined; detail: string | undefined }[] = [];
		let matchesOn: { description: boolean | undefined; detail: boolean | undefined } | undefined;
		let confirmMessage: string | undefined;
		const removed: string[] = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IDynamicAuthenticationProviderStorageService, {
			getInteractedProviders: () => providers,
			removeDynamicProvider: async (providerId: string) => { removed.push(providerId); },
		});
		instantiationService.stub(IAuthenticationService, {
			isAuthenticationProviderRegistered: () => false,
		});
		instantiationService.stub(IQuickInputService, {}, 'pick', async (items: IQuickPickItem[], options: IPickOptions<IQuickPickItem>) => {
			matchesOn = { description: options.matchOnDescription, detail: options.matchOnDetail };
			pickedItems = items.map(item => ({ label: item.label, description: item.description, detail: item.detail }));
			return selectedIndices.map(index => items[index]);
		});
		instantiationService.stub(IDialogService, {
			confirm: async confirmation => {
				confirmMessage = confirmation.message;
				return { confirmed: true };
			},
		});
		await instantiationService.invokeFunction(accessor => new RemoveDynamicAuthenticationProvidersAction().run(accessor));
		return { pickedItems, matchesOn, confirmMessage, removed };
	}

	test('distinguishes providers sharing an authorization server in the picker and confirmation', async () => {
		const expectedItems = [
			{
				label: 'mcp-gateway.example',
				description: 'Client ID: https://vscode.dev/oauth/client-metadata.json',
				detail: 'https://mcp-gateway.example/api/auth https://mcp-gateway.example/mcps/github/pull_requests',
			},
			{
				label: 'mcp-gateway.example',
				description: 'Client ID: https://vscode.dev/oauth/client-metadata.json',
				detail: 'https://mcp-gateway.example/api/auth https://mcp-gateway.example/mcps/slack client:my%20client%2F1',
			},
		];

		assert.deepStrictEqual({
			single: await runWithSelection([1]),
			multiple: await runWithSelection([0, 1]),
		}, {
			single: {
				pickedItems: expectedItems,
				matchesOn: { description: true, detail: true },
				confirmMessage: 'Are you sure you want to remove the dynamic authentication provider "mcp-gateway.example (https://mcp-gateway.example/api/auth https://mcp-gateway.example/mcps/slack client:my%20client%2F1)"?',
				removed: ['https://mcp-gateway.example/api/auth https://mcp-gateway.example/mcps/slack client:my%20client%2F1'],
			},
			multiple: {
				pickedItems: expectedItems,
				matchesOn: { description: true, detail: true },
				confirmMessage: 'Are you sure you want to remove 2 dynamic authentication providers: mcp-gateway.example (https://mcp-gateway.example/api/auth https://mcp-gateway.example/mcps/github/pull_requests), mcp-gateway.example (https://mcp-gateway.example/api/auth https://mcp-gateway.example/mcps/slack client:my%20client%2F1)?',
				removed: [
					'https://mcp-gateway.example/api/auth https://mcp-gateway.example/mcps/github/pull_requests',
					'https://mcp-gateway.example/api/auth https://mcp-gateway.example/mcps/slack client:my%20client%2F1',
				],
			},
		});
	});
});
