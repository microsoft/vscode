/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ModelRouterContextSize } from '../../../../../../platform/agentHost/common/modelRouter.js';
import { createModelRouterModelConfiguration, IModelRouterRouteSettings, ModelRouterRouteConfiguration, ModelRouterUnsetEffort } from '../../../browser/chatManagement/modelRouterRouteConfiguration.js';
import { ILanguageModelChatMetadataAndIdentifier } from '../../../common/languageModels.js';

suite('ModelRouterRouteConfiguration', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	// A model whose default context window is its larger one.
	const model: ILanguageModelChatMetadataAndIdentifier = {
		identifier: 'opus',
		metadata: {
			extension: new ExtensionIdentifier('test.agent-host'),
			id: 'claude-opus', name: 'Opus', vendor: 'agent-host-copilotcli', version: '1', family: 'claude-opus',
			maxInputTokens: 0, maxOutputTokens: 0, isDefaultForLocation: {},
			configurationSchema: { properties: { thinkingLevel: { enum: ['low', 'high'], default: 'high' }, contextSize: { enum: [1_000_000, 200_000], default: 1_000_000 } } },
		},
	};

	/** What the card shows for a route, and what the route sets after each choice the card writes. */
	function choose(unsetEffort: ModelRouterUnsetEffort, routerContextSize: ModelRouterContextSize | undefined, choices: Record<string, unknown>[]) {
		const route: IModelRouterRouteSettings = { effort: undefined, contextSize: undefined };
		const configuration = createModelRouterModelConfiguration(model, route, unsetEffort, routerContextSize);
		const properties = configuration.schema.properties!;
		const written = [];
		for (const values of choices) {
			configuration.write(values);
			written.push({ ...route, shown: configuration.read() });
		}
		return { defaults: { effort: properties.thinkingLevel.default, context: properties.contextSize.default }, contexts: properties.contextSize.enum, written };
	}

	test('a route sets nothing for what it runs at without a setting of its own', () => {
		assert.deepStrictEqual({
			modelDefault: choose(undefined, undefined, [{ thinkingLevel: 'low' }, { thinkingLevel: 'high' }, { contextSize: 200_000 }, { contextSize: 1_000_000 }]),
			fixed: choose('low', 'default', [{ thinkingLevel: 'high' }, { thinkingLevel: 'low' }, { contextSize: 1_000_000 }, { contextSize: 200_000 }]),
		}, {
			// The model runs at its own default effort, and on its larger window unless the route chooses the smaller.
			modelDefault: {
				defaults: { effort: 'high', context: 1_000_000 },
				contexts: [200_000, 1_000_000],
				written: [
					{ effort: 'low', contextSize: undefined, shown: { thinkingLevel: 'low' } },
					{ effort: undefined, contextSize: undefined, shown: {} },
					{ effort: undefined, contextSize: 'default', shown: { contextSize: 200_000 } },
					{ effort: undefined, contextSize: undefined, shown: {} },
				],
			},
			// The router fixes the effort and the smaller window, so choosing either leaves the route without its own.
			fixed: {
				defaults: { effort: 'low', context: 200_000 },
				contexts: [200_000, 1_000_000],
				written: [
					{ effort: 'high', contextSize: undefined, shown: { thinkingLevel: 'high' } },
					{ effort: undefined, contextSize: undefined, shown: {} },
					{ effort: undefined, contextSize: 'long', shown: { contextSize: 1_000_000 } },
					{ effort: undefined, contextSize: undefined, shown: {} },
				],
			},
		});
	});

	test('the level and size a route runs at without its own say that they are the default', () => {
		const described = { ...model, metadata: { ...model.metadata, configurationSchema: { properties: { ...model.metadata.configurationSchema!.properties, thinkingLevel: { enum: ['low', 'high'], enumDescriptions: ['Fast', 'Thorough'], default: 'high' } } } } };
		const descriptions = (unsetEffort: ModelRouterUnsetEffort, routerContextSize: ModelRouterContextSize | undefined) => {
			const { thinkingLevel, contextSize } = createModelRouterModelConfiguration(described, { effort: undefined, contextSize: undefined }, unsetEffort, routerContextSize).schema.properties!;
			return { effort: thinkingLevel.enumDescriptions, context: contextSize.enumDescriptions };
		};
		assert.deepStrictEqual({ model: descriptions(undefined, undefined), router: descriptions('low', 'default'), onlyRoute: descriptions('onlyRoute', undefined), picked: descriptions('auto', undefined) }, {
			model: { effort: ['Fast', 'Thorough (default when the route sets none)'], context: ['', 'Default when the route sets none'] },
			router: { effort: ['Fast (default when the route sets none)', 'Thorough'], context: ['Default when the route sets none', ''] },
			onlyRoute: { effort: ['What the model runs at by itself, while the router has no other route to pick from', 'Fast', 'Thorough'], context: ['', 'Default when the route sets none'] },
			picked: { effort: ['The router picks the effort for each chat', 'Fast', 'Thorough'], context: ['', 'Default when the route sets none'] },
		});
	});

	test('a route keeps the model\'s default effort apart from the one the router picks', () => {
		const { defaults, written } = choose('auto', undefined, [{ thinkingLevel: 'low' }, { thinkingLevel: 'high' }, { thinkingLevel: 'unset' }]);
		const { schema } = createModelRouterModelConfiguration(model, { effort: undefined, contextSize: undefined }, 'auto', undefined);
		assert.deepStrictEqual({ default: defaults.effort, offered: schema.properties!.thinkingLevel.enumItemLabels, written: written.map(({ effort, shown }) => ({ effort, shown })) }, {
			default: 'unset',
			offered: ['Default', 'Low', 'High'],
			written: [
				{ effort: 'low', shown: { thinkingLevel: 'low' } },
				// The model's default, which the router could otherwise pick another level in place of.
				{ effort: 'high', shown: { thinkingLevel: 'high' } },
				{ effort: undefined, shown: {} },
			],
		});
	});

	test('a route with other models to fall back to tells its first model\'s defaults from setting nothing, and can go back to that', () => {
		const chosen = (unsetEffort: ModelRouterUnsetEffort, routerContextSize: ModelRouterContextSize | undefined) => {
			const route: IModelRouterRouteSettings = { effort: 'low', contextSize: 'default' };
			const { schema, write } = createModelRouterModelConfiguration(model, route, unsetEffort, routerContextSize, route, true);
			const { thinkingLevel, contextSize } = schema.properties!;
			write({ thinkingLevel: 'high', contextSize: 1_000_000 });
			const modelDefaults = { ...route };
			write({ thinkingLevel: thinkingLevel.default, contextSize: contextSize.default });
			return { offered: [thinkingLevel.enumItemLabels, contextSize.enumItemLabels], modelDefaults, reset: route };
		};
		assert.deepStrictEqual({ own: chosen(undefined, undefined), router: chosen('high', 'long') }, {
			own: {
				offered: [['Default', 'Low', 'High'], ['Default', '200K', '1M']],
				modelDefaults: { effort: 'high', contextSize: 'long' },
				reset: { effort: undefined, contextSize: undefined },
			},
			// What the router sets holds for the other models too.
			router: {
				offered: [['Low', 'High'], ['200K', '1M']],
				modelDefaults: { effort: undefined, contextSize: undefined },
				reset: { effort: undefined, contextSize: undefined },
			},
		});
	});

	test('configuring a model the route is not on puts the route on it', async () => {
		const haiku: ILanguageModelChatMetadataAndIdentifier = { identifier: 'haiku', metadata: { ...model.metadata, id: 'claude-haiku', name: 'Haiku', configurationSchema: undefined } };
		const route: IModelRouterRouteSettings = { effort: undefined, contextSize: 'long' };
		let current = haiku;
		const configuration = store.add(new ModelRouterRouteConfiguration(route, {
			getModel: () => current,
			findModel: identifier => [model, haiku].find(candidate => candidate.identifier === identifier),
			setModel: next => {
				current = next;
				route.effort = undefined;
				route.contextSize = undefined;
			},
			getUnsetEffort: () => undefined,
			routerContextSize: undefined,
			hasOtherModels: () => current === haiku,
		}));
		const changed: (readonly string[])[] = [];
		store.add(configuration.onDidChange(identifiers => changed.push(identifiers)));
		const before = configuration.getModelConfiguration('opus');
		const contexts = configuration.getModelConfigurationSchema('opus')?.properties?.contextSize.enum;
		await configuration.setModelConfiguration('opus', { thinkingLevel: 'low' });
		assert.deepStrictEqual({ before, contexts, model: current.identifier, route, opus: configuration.getModelConfiguration('opus'), changed }, {
			// A model the route is not on shows none of the route's settings.
			before: undefined,
			// Nor the choices for the models it falls back to, which it no longer has once it is put on this one.
			contexts: [200_000, 1_000_000],
			model: 'opus',
			route: { effort: 'low', contextSize: undefined },
			opus: { thinkingLevel: 'low' },
			changed: [['opus']],
		});
	});
});
