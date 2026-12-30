/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ResourceMap } from '../../../../../base/common/map.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { IConfigurationOverrides } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { disableWordBasedSuggestions } from '../../browser/scmInput.js';

class ResourceConfigurationService extends TestConfigurationService {
	readonly values = new ResourceMap<unknown>();

	override getValue<T>(_key?: string | IConfigurationOverrides, overrides?: IConfigurationOverrides): T | undefined {
		return (this.values.get(overrides!.resource!) ?? 'matchingDocuments') as T;
	}

	override async updateValue(_key: string, value: unknown, overrides?: unknown): Promise<void> {
		const resource = (overrides as IConfigurationOverrides).resource!;
		if (value === undefined) {
			this.values.delete(resource);
		} else {
			this.values.set(resource, value);
		}
	}
}

suite('SCM input word based suggestions', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('are off until the text model of the source control is disposed', () => {
		const configurationService = new ResourceConfigurationService();
		const first = store.add(createTextModel('', 'scminput', undefined, URI.parse('vscode-scm:git/scm0/input')));
		const second = store.add(createTextModel('', 'scminput', undefined, URI.parse('vscode-scm:git/scm1/input')));

		// Several inputs can show the same text model
		disableWordBasedSuggestions(first, configurationService);
		disableWordBasedSuggestions(first, configurationService);
		disableWordBasedSuggestions(second, configurationService);
		const before = [...configurationService.values];
		first.dispose();
		const after = [...configurationService.values];

		assert.deepStrictEqual({
			before: before.map(([resource, value]) => [resource.toString(), value]),
			after: after.map(([resource, value]) => [resource.toString(), value]),
		}, {
			before: [[first.uri.toString(), 'off'], [second.uri.toString(), 'off']],
			after: [[second.uri.toString(), 'off']],
		});
	});
});
