/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { customizationManagementContractTests } from './customizationManagementProviderContract.js';
import { TestCustomizationManagementProvider } from './testCustomizationManagementProvider.js';

customizationManagementContractTests('Customization management provider contract', (review, targets) => {
	const provider = new TestCustomizationManagementProvider(review);
	for (const { target, servers } of targets) {
		provider.setInventory(target, { kind: 'ready', servers });
	}
	return provider;
});
