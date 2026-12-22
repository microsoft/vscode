/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Extensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { ChatDefaultModelNames } from '../../browser/chatDefaultModelNames.js';
import { ILanguageModelChatMetadata, ILanguageModelsService } from '../../common/languageModels.js';

function metadata(id: string, name: string): ILanguageModelChatMetadata {
	return {
		extension: new ExtensionIdentifier('test.extension'),
		id, name, vendor: 'copilot', version: '1.0', family: id,
		maxInputTokens: 1, maxOutputTokens: 1, isDefaultForLocation: {},
	};
}

suite('ChatDefaultModelNames', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('names configured values by the published models and refreshes Settings only when a name can change', () => {
		const changed = store.add(new Emitter<string>());
		let models = new Map<string, ILanguageModelChatMetadata>();
		const languageModelsService = upcastPartial<ILanguageModelsService>({
			onDidChangeLanguageModels: changed.event,
			getLanguageModelIds: () => [...models.keys()],
			lookupLanguageModel: identifier => models.get(identifier),
		});
		let refreshes = 0;
		store.add(Registry.as<IConfigurationRegistry>(Extensions.Configuration).onDidSchemaChange(() => refreshes++));
		const names = store.add(new ChatDefaultModelNames(languageModelsService));
		const read = () => ({ name: ChatDefaultModelNames.nameModel('auto'), refreshes });
		const unpublished = read();
		models = new Map([['copilot/auto', metadata('auto', 'Copilot Fusion')]]);
		changed.fire('copilot');
		const published = read();
		models = new Map(models);
		changed.fire('copilot');
		const republished = read();
		models = new Map([['copilot/auto', metadata('auto', 'Auto')]]);
		changed.fire('copilot');
		const renamed = read();
		names.dispose();
		assert.deepStrictEqual({ unpublished, published, republished, renamed, disposed: ChatDefaultModelNames.nameModel('auto') }, {
			unpublished: { name: undefined, refreshes: 0 },
			published: { name: 'Copilot Fusion', refreshes: 1 },
			republished: { name: 'Copilot Fusion', refreshes: 1 },
			renamed: { name: 'Auto', refreshes: 2 },
			disposed: undefined,
		});
	});
});
