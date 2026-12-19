/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../../../../base/common/codicons.js';
import { IStringDictionary } from '../../../../../../../../base/common/collections.js';
import { ThemeIcon } from '../../../../../../../../base/common/themables.js';
import { URI } from '../../../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../../base/test/common/utils.js';
import { IModelConfigurationAccess, getModelConfigDescription, getModelConfigProperty, getModelConfigSummary, isExtendedContext, MODEL_CONFIG_GROUP_CONTEXT } from '../../../../../browser/widget/input/modelPicker/modelPickerModelConfig.js';
import { getModelBadge } from '../../../../../browser/widget/input/modelPicker/modelPickerBadges.js';
import { compareModelNames, latestOfEachLine, parseModelLine } from '../../../../../browser/widget/input/modelPicker/modelPickerLineage.js';
import { buildSpeedVariants, collapseSpeedVariants } from '../../../../../browser/widget/input/modelPicker/modelPickerVariants.js';
import { buildModelPickerDestinations, buildModelPickerSections, hasPromotedModels, IModelPickerProviderPlaceholder } from '../../../../../browser/widget/input/modelPicker/modelPickerTabs.js';
import { getProviderGroupKey } from '../../../../../browser/widget/input/modelPicker/modelPickerItemPrimitives.js';
import { ILanguageModelChatMetadata, ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService, IModelControlEntry, LanguageModelProviderIcon } from '../../../../../common/languageModels.js';

interface IFixtureModelOptions {
	readonly vendor?: string;
	readonly isBYOK?: boolean;
	readonly byokModelIdentifier?: string;
	readonly modelGroupId?: string;
}

function createModel(id: string, name: string, options: IFixtureModelOptions = {}): ILanguageModelChatMetadataAndIdentifier {
	const vendor = options.vendor ?? 'copilot';
	return {
		identifier: `${vendor}/${id}`,
		metadata: {
			id,
			name,
			vendor,
			version: '1.0',
			family: id,
			isBYOK: options.isBYOK,
			byokModelIdentifier: options.byokModelIdentifier,
			modelGroup: options.modelGroupId ? { id: options.modelGroupId } : undefined,
			maxInputTokens: 128000,
			maxOutputTokens: 4096,
			isDefaultForLocation: {},
		} as ILanguageModelChatMetadata,
	};
}

function createConfigurableModel(): ILanguageModelChatMetadataAndIdentifier {
	const model = createModel('gpt-5-5', 'GPT-5.5');
	return {
		...model,
		metadata: {
			...model.metadata,
			configurationSchema: {
				properties: {
					reasoningEffort: {
						type: 'string',
						group: 'navigation',
						enum: ['low', 'medium', 'xhigh'],
						enumItemLabels: ['Low', 'Medium', 'Extra high'],
						default: 'medium',
					},
					contextSize: {
						type: 'number',
						group: 'tokens',
						enum: [264000, 1000000],
						enumItemLabels: ['264K', '1M'],
						default: 264000,
					},
				},
			},
		},
	};
}

function createLanguageModelsService(): ILanguageModelsService {
	return {
		getVendors: () => [
			{ vendor: 'copilot', displayName: 'GitHub Copilot', isDefault: true },
			{ vendor: 'ollama', displayName: 'Ollama', isDefault: false },
			{ vendor: 'openai', displayName: 'OpenAI', isDefault: false },
		],
		getLanguageModelGroups: () => [],
	} as unknown as ILanguageModelsService;
}

function createConfigurationAccess(values: IStringDictionary<unknown> = {}): IModelConfigurationAccess {
	return {
		getModelConfiguration: () => values,
		setModelConfiguration: async () => { },
		getModelConfigurationActions: () => [],
	};
}

suite('Model picker destinations', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const service = createLanguageModelsService();
	const auto = createModel('auto', 'Auto');
	const gpt = createModel('gpt-5-5', 'GPT-5.5');
	const claude = createModel('claude-sonnet-5', 'Claude Sonnet 5');
	const gemini = createModel('gemini-3-1-pro', 'Gemini 3.1 Pro');
	const llama = createModel('llama-3', 'Llama 3', { vendor: 'ollama', isBYOK: true });
	const mistral = createModel('mistral', 'Mistral Large', { vendor: 'openai', isBYOK: true });

	const summarize = (models: readonly ILanguageModelChatMetadataAndIdentifier[], placeholders: readonly IModelPickerProviderPlaceholder[] = []) =>
		buildModelPickerDestinations(models, service, placeholders)
			.map(destination => ({ id: destination.id, label: destination.label, models: destination.models.map(model => model.metadata.name) }));

	/** The destination id a provider gets, keyed by identity rather than by display name. */
	const providerId = (vendor: string, label: string) => `provider:${getProviderGroupKey(vendor, label)}`;

	test('an empty catalog retains the built-in destination only when requested, even without a default vendor', () => {
		const noDefault = upcastPartial<ILanguageModelsService>({
			getVendors: () => [],
			getLanguageModelGroups: () => [],
		});
		assert.deepStrictEqual(
			[service, noDefault].map(service => [
				buildModelPickerDestinations([], service),
				buildModelPickerDestinations([], service, [], undefined, true),
			]),
			[service, noDefault].map(() => [
				[],
				[{ id: 'builtIn', label: 'GitHub Copilot', icon: ThemeIcon.fromId('chat-model-provider-copilot'), models: [], placeholders: [] }],
			]),
		);
	});

	test('a differently named default provider keeps its label, declared icon and first position', () => {
		const defaultService = upcastPartial<ILanguageModelsService>({
			getVendors: () => [
				{ vendor: 'default-provider', displayName: 'Zeta Models', isDefault: true, icon: Codicon.vm },
				{ vendor: 'ollama', displayName: 'Alpha Models', isDefault: false },
			].map(provider => ({ ...provider, configuration: undefined, managementCommand: undefined, when: undefined })),
			getLanguageModelGroups: () => [],
		});
		const defaultModel = createModel('default', 'Default Model', { vendor: 'default-provider' });
		const placeholder: IModelPickerProviderPlaceholder = { vendor: 'default-provider', label: 'Sign-in label', message: 'Sign in.' };
		assert.deepStrictEqual(
			buildModelPickerDestinations([llama, defaultModel], defaultService, [placeholder]),
			[
				{ id: 'builtIn', label: 'Zeta Models', icon: Codicon.vm, models: [defaultModel], placeholders: [placeholder] },
				{ id: providerId('ollama', 'Alpha Models'), label: 'Alpha Models', icon: ThemeIcon.fromId('chat-model-provider-generic'), models: [llama], placeholders: [] },
			],
		);
	});

	test('fallback icons match the built-in label and vendor but only the added-provider label', () => {
		const unbranded = createModel('unbranded', 'Unbranded Model', { vendor: 'openai' });
		const icons = [true, false].map(isDefault => {
			const service = upcastPartial<ILanguageModelsService>({
				getVendors: () => [{ vendor: 'openai', displayName: 'Neutral Provider', isDefault, configuration: undefined, managementCommand: undefined, when: undefined }],
				getLanguageModelGroups: () => [],
			});
			return buildModelPickerDestinations([unbranded], service)[0].icon;
		});
		assert.deepStrictEqual(icons, [
			ThemeIcon.fromId('chat-model-provider-openai'),
			ThemeIcon.fromId('chat-model-provider-generic'),
		]);
	});

	test('models and placeholders keep their order and actions while a later declared icon fills an absent icon', () => {
		const mixedService = upcastPartial<ILanguageModelsService>({
			getVendors: () => [
				...service.getVendors(),
				{ vendor: 'without-icon', displayName: 'Shared Provider', isDefault: false },
				{ vendor: 'with-icon', displayName: 'Shared Provider', isDefault: false, icon: Codicon.vm },
			].map(provider => ({ ...provider, configuration: undefined, managementCommand: undefined, when: undefined })),
			getLanguageModelGroups: () => [],
		});
		const first = createModel('first', 'First', { vendor: 'relay', modelGroupId: 'without-icon' });
		const second = createModel('second', 'Second', { vendor: 'relay', modelGroupId: 'with-icon' });
		const actions: string[] = [];
		const placeholders: IModelPickerProviderPlaceholder[] = [
			{ vendor: 'relay', label: 'Shared Provider', icon: Codicon.lock, message: 'First reason.', action: { label: 'First action', run: () => actions.push('first') } },
			{ vendor: 'copilot', label: 'GitHub Copilot', message: 'Built-in reason.' },
			{ vendor: 'relay', label: 'Shared Provider', message: 'Second reason.', action: { label: 'Second action', run: () => actions.push('second') } },
		];
		const destinations = buildModelPickerDestinations([first, gpt, second, claude], mixedService, placeholders);
		for (const destination of destinations) {
			for (const placeholder of destination.placeholders) {
				placeholder.action?.run();
			}
		}
		assert.deepStrictEqual(
			{
				destinations,
				modelIdentity: destinations.flatMap(destination => destination.models).map((model, index) => model === [gpt, claude, first, second][index]),
				placeholderIdentity: destinations.flatMap(destination => destination.placeholders).map((placeholder, index) => placeholder === [placeholders[1], placeholders[0], placeholders[2]][index]),
				withoutDeclaredIcon: buildModelPickerDestinations([first], mixedService, placeholders.filter(placeholder => placeholder.vendor === 'relay'))[0].icon,
				actions,
			},
			{
				destinations: [
					{ id: 'builtIn', label: 'GitHub Copilot', icon: ThemeIcon.fromId('chat-model-provider-copilot'), models: [gpt, claude], placeholders: [placeholders[1]] },
					{ id: providerId('relay', 'Shared Provider'), label: 'Shared Provider', icon: Codicon.vm, models: [first, second], placeholders: [placeholders[0], placeholders[2]] },
				],
				modelIdentity: [true, true, true, true],
				placeholderIdentity: [true, true, true],
				withoutDeclaredIcon: ThemeIcon.fromId('chat-model-provider-generic'),
				actions: ['first', 'second'],
			},
		);
	});

	test('relayed models retain their original configured-group ownership', () => {
		const original = createModel('configured', 'Configured Model', { vendor: 'openai', isBYOK: true });
		const relayed = createModel('relayed', 'Relayed Model', {
			vendor: 'relay',
			isBYOK: true,
			byokModelIdentifier: original.identifier,
			modelGroupId: 'openai',
		});
		const configuredService = upcastPartial<ILanguageModelsService>({
			getVendors: () => [
				{ vendor: 'copilot', displayName: 'GitHub Copilot', isDefault: true },
				{ vendor: 'openai', displayName: 'OpenAI', isDefault: false, icon: Codicon.vm },
			].map(provider => ({ ...provider, configuration: undefined, managementCommand: undefined, when: undefined })),
			getLanguageModelGroups: vendor => vendor === 'openai'
				? [{ group: { vendor, name: 'My Configured Group' }, modelIdentifiers: [original.identifier] }]
				: [],
		});
		assert.deepStrictEqual(
			buildModelPickerDestinations([relayed, original], configuredService),
			[{ id: providerId('openai', 'My Configured Group'), label: 'My Configured Group', icon: Codicon.vm, models: [relayed, original], placeholders: [] }],
		);
	});

	test('the built-in destination stays distinct from an added group with the same vendor and label', () => {
		const grouped = createModel('grouped', 'Grouped Model', { modelGroupId: 'other-provider' });
		const service = upcastPartial<ILanguageModelsService>({
			getVendors: () => [
				{ vendor: 'copilot', displayName: 'GitHub Copilot', isDefault: true },
				{ vendor: 'other-provider', displayName: 'GitHub Copilot', isDefault: false },
			].map(provider => ({ ...provider, configuration: undefined, managementCommand: undefined, when: undefined })),
			getLanguageModelGroups: () => [],
		});
		assert.deepStrictEqual(
			buildModelPickerDestinations([grouped, gpt], service).map(({ id, models }) => ({ id, models })),
			[
				{ id: 'builtIn', models: [gpt] },
				{ id: providerId('copilot', 'GitHub Copilot'), models: [grouped] },
			],
		);
	});

	test('a host that relays the built-in provider keeps its models built in', () => {
		// An agent host registers a vendor of its own and republishes the built-in
		// provider's catalogue under it, so neither the vendor nor the BYOK flags say
		// where a model actually came from. Only the provider group does.
		const relayed = createModel('gpt-5-5', 'GPT-5.5', {
			vendor: 'agent-host-copilotcli',
			isBYOK: true,
			byokModelIdentifier: 'copilot/gpt-5-5',
			modelGroupId: 'copilot',
		});
		const relayedNative = createModel('cli-model', 'CLI Model', {
			vendor: 'agent-host-copilotcli',
			isBYOK: true,
			modelGroupId: 'copilotcli',
		});
		const relayedByok = createModel('llama-3', 'Llama 3', {
			vendor: 'agent-host-copilotcli',
			isBYOK: true,
			modelGroupId: 'ollama',
		});
		assert.deepStrictEqual(
			summarize([relayed, relayedNative, relayedByok]),
			[
				{ id: 'builtIn', label: 'GitHub Copilot', models: ['GPT-5.5', 'CLI Model'] },
				// The relayed model carries the host's vendor, so that is the identity it
				// is keyed by; only the group supplies the name the user reads.
				{ id: providerId('agent-host-copilotcli', 'Ollama'), label: 'Ollama', models: ['Llama 3'] },
			],
		);
	});

	test('a provider that declares an icon shows it, and the rest are recognised by name', () => {
		const image = { light: URI.file('/openrouter-light.svg'), dark: URI.file('/openrouter-dark.svg') };
		const serviceWithIcons = {
			getVendors: () => [
				{ vendor: 'copilot', displayName: 'GitHub Copilot', isDefault: true },
				{ vendor: 'openrouter', displayName: 'OpenRouter', isDefault: false, icon: image },
				{ vendor: 'ollama', displayName: 'Ollama', isDefault: false, icon: Codicon.vm },
				{ vendor: 'openai', displayName: 'OpenAI', isDefault: false },
			],
			getLanguageModelGroups: () => [],
		} as unknown as ILanguageModelsService;
		const routed = createModel('nova-micro', 'Nova Micro', { vendor: 'openrouter', isBYOK: true });
		// An agent host relays the provider under its own vendor, naming it only by its group.
		const relayed = createModel('nova-pro', 'Nova Pro', { vendor: 'agent-host-copilotcli', isBYOK: true, modelGroupId: 'openrouter' });
		const signingIn: IModelPickerProviderPlaceholder = { vendor: 'ollama', label: 'Ollama', message: 'Start Ollama to use its models.' };
		const describeIcon = (icon: LanguageModelProviderIcon) => ThemeIcon.isThemeIcon(icon) ? icon.id : { light: icon.light.path, dark: icon.dark.path };

		assert.deepStrictEqual(
			buildModelPickerDestinations([gpt, routed, relayed, mistral], serviceWithIcons, [signingIn])
				.map(destination => ({ label: destination.label, icon: describeIcon(destination.icon) })),
			[
				{ label: 'GitHub Copilot', icon: 'chat-model-provider-copilot' },
				{ label: 'Ollama', icon: 'vm' },
				{ label: 'OpenAI', icon: 'chat-model-provider-openai' },
				{ label: 'OpenRouter', icon: { light: '/openrouter-light.svg', dark: '/openrouter-dark.svg' } },
				{ label: 'OpenRouter', icon: { light: '/openrouter-light.svg', dark: '/openrouter-dark.svg' } },
			],
		);
	});

	test('a plan that grants only Auto still opens on the built-in destination', () => {
		// Auto has its own row rather than a place in the list, so without this the
		// picker would have no destination at all and open on nothing.
		assert.deepStrictEqual(
			summarize([auto]),
			[{ id: 'builtIn', label: 'GitHub Copilot', models: [] }],
		);
	});

	test('a model with its own row, such as HydraFusion, is left out of every destination', () => {
		const hydraFusion = createModel('hydrafusion', 'HydraFusion', { vendor: 'agent-host-copilotcli', isBYOK: true, modelGroupId: 'copilotcli' });
		const hasOwnRow = (model: ILanguageModelChatMetadataAndIdentifier) => model === auto || model === hydraFusion;
		const summarizeWithOwnRows = (models: readonly ILanguageModelChatMetadataAndIdentifier[]) =>
			buildModelPickerDestinations(models, service, [], hasOwnRow).map(destination => ({ id: destination.id, models: destination.models.map(model => model.metadata.name) }));
		assert.deepStrictEqual(
			[summarizeWithOwnRows([hydraFusion]), summarizeWithOwnRows([auto, hydraFusion, gpt]), summarize([auto, hydraFusion, gpt])],
			[
				[{ id: 'builtIn', models: [] }],
				[{ id: 'builtIn', models: ['GPT-5.5'] }],
				// Without its own row, e.g. when this build is too old for it, it stays listed.
				[{ id: 'builtIn', label: 'GitHub Copilot', models: ['HydraFusion', 'GPT-5.5'] }],
			],
		);
	});

	test('models from only the built-in provider yield a single destination', () => {
		assert.deepStrictEqual(
			summarize([auto, gpt, claude]),
			[{ id: 'builtIn', label: 'GitHub Copilot', models: ['GPT-5.5', 'Claude Sonnet 5'] }],
		);
	});

	test('a provider the user added gets its own destination', () => {
		assert.deepStrictEqual(
			summarize([gpt, llama]),
			[
				{ id: 'builtIn', label: 'GitHub Copilot', models: ['GPT-5.5'] },
				{ id: providerId('ollama', 'Ollama'), label: 'Ollama', models: ['Llama 3'] },
			],
		);
	});

	test('every provider the user added gets a destination, in name order', () => {
		assert.deepStrictEqual(
			summarize([gpt, mistral, llama]),
			[
				{ id: 'builtIn', label: 'GitHub Copilot', models: ['GPT-5.5'] },
				{ id: providerId('ollama', 'Ollama'), label: 'Ollama', models: ['Llama 3'] },
				{ id: providerId('openai', 'OpenAI'), label: 'OpenAI', models: ['Mistral Large'] },
			],
		);
	});

	test('two providers sharing a display name each keep their own tab', () => {
		// Nothing stops two providers from presenting the same name, and merging them
		// would file one provider's models under the other.
		const sameName = createModel('local-1', 'Local One', { vendor: 'ollama', isBYOK: true });
		const alsoSameName = createModel('local-2', 'Local Two', { vendor: 'openai', isBYOK: true });
		const service = {
			getVendors: () => [
				{ vendor: 'copilot', displayName: 'GitHub Copilot', isDefault: true },
				{ vendor: 'ollama', displayName: 'Local Models', isDefault: false },
				{ vendor: 'openai', displayName: 'Local Models', isDefault: false },
			],
			getLanguageModelGroups: () => [],
		} as unknown as ILanguageModelsService;

		assert.deepStrictEqual(
			[[sameName, alsoSameName], [alsoSameName, sameName]].map(models =>
				buildModelPickerDestinations(models, service)
					.map(destination => ({ id: destination.id, label: destination.label, models: destination.models.map(model => model.metadata.name) }))),
			[0, 1].map(() => [
				{ id: providerId('ollama', 'Local Models'), label: 'Local Models', models: ['Local One'] },
				{ id: providerId('openai', 'Local Models'), label: 'Local Models', models: ['Local Two'] },
			]),
		);
	});

	test('a provider waiting on sign-in gets its own destination with no models', () => {
		assert.deepStrictEqual(
			summarize([gpt], [{ vendor: 'ollama', label: 'Ollama', message: 'Sign in to see available models.' }]),
			[
				{ id: 'builtIn', label: 'GitHub Copilot', models: ['GPT-5.5'] },
				{ id: providerId('ollama', 'Ollama'), label: 'Ollama', models: [] },
			],
		);
	});

	test('the built-in provider waiting on sign-in still gets its destination', () => {
		assert.deepStrictEqual(
			summarize([], [{ vendor: 'copilot', label: 'GitHub Copilot', message: 'Sign in to see available models.' }]),
			[{ id: 'builtIn', label: 'GitHub Copilot', models: [] }],
		);
	});

	test('sections place each model once, with the selected model in the shortlist', () => {
		const controlModels: IStringDictionary<IModelControlEntry> = {
			'gemini-3-1-pro': { label: 'Gemini 3.1 Pro', featured: true, exists: true },
		};
		const sections = buildModelPickerSections({
			models: [gpt, claude, gemini],
			selectedModelId: 'copilot/gpt-5-5',
			pinnedModelIds: ['copilot/claude-sonnet-5'],
			controlModels,
			showSuggested: true,
		});
		assert.deepStrictEqual(
			{
				pinned: sections.pinned.map(model => model.metadata.name),
				suggested: sections.suggested.map(model => model.metadata.name),
				other: sections.other,
			},
			{
				pinned: ['Claude Sonnet 5'],
				// The selected model rides along with the curated ones, so it is never folded away.
				suggested: ['Gemini 3.1 Pro', 'GPT-5.5'],
				other: [],
			},
		);
	});

	test('a model superseded within its line falls through to the rest', () => {
		const sections = buildModelPickerSections({
			models: [createModel('example-5.5', 'Example 5.5'), createModel('example-5.6', 'Example 5.6'), claude],
			selectedModelId: undefined,
			pinnedModelIds: [],
			controlModels: {},
			showSuggested: true,
		});
		assert.deepStrictEqual(
			{
				suggested: sections.suggested.map(model => model.metadata.name),
				other: sections.other.map(model => model.metadata.name),
				promoted: hasPromotedModels(sections),
			},
			{ suggested: ['Claude Sonnet 5', 'Example 5.6'], other: ['Example 5.5'], promoted: true },
		);
	});

	test('model names stay alphabetical with numeric versions descending', () => {
		const names = [
			'GPT-5.6 Sol', 'Claude Sonnet 5', 'GPT-6 Sol', 'Claude Opus 4.9',
			'GPT-6.1 Sol Mini', 'GPT-5.10 Sol', 'Auto', 'Claude Opus 4.10', 'GPT-6.1 Sol',
			'GPT-6.1.2 Sol',
		];
		assert.deepStrictEqual(names.sort(compareModelNames), [
			'Auto', 'Claude Opus 4.10', 'Claude Opus 4.9', 'Claude Sonnet 5',
			'GPT-6.1.2 Sol', 'GPT-6.1 Sol', 'GPT-6.1 Sol Mini', 'GPT-6 Sol', 'GPT-5.10 Sol', 'GPT-5.6 Sol',
		]);
	});

	test('every model section puts newer versions first', () => {
		const models = [
			createModel('gpt-5.6-sol', 'GPT-5.6 Sol'),
			createModel('gpt-6-sol', 'GPT-6 Sol'),
			createModel('gpt-6.1-sol', 'GPT-6.1 Sol'),
		];
		const sections = buildModelPickerSections({
			models,
			selectedModelId: models[1].identifier,
			organizationDefaultModelId: models[0].identifier,
			pinnedModelIds: [],
			controlModels: {},
			showSuggested: true,
		});
		const pinned = buildModelPickerSections({
			models,
			selectedModelId: undefined,
			pinnedModelIds: models.map(model => model.identifier),
			controlModels: {},
			showSuggested: false,
		});
		const other = buildModelPickerSections({
			models,
			selectedModelId: undefined,
			pinnedModelIds: [],
			controlModels: {},
			showSuggested: false,
		});
		const unavailable = buildModelPickerSections({
			models: [],
			selectedModelId: undefined,
			pinnedModelIds: [],
			controlModels: Object.fromEntries(models.map(model => [model.metadata.id, { label: model.metadata.name, featured: true, exists: false }])),
			showSuggested: true,
			showUnavailable: true,
		});
		assert.deepStrictEqual([
			sections.suggested.map(model => model.metadata.name),
			pinned.pinned.map(model => model.metadata.name),
			other.other.map(model => model.metadata.name),
			unavailable.unavailable.map(model => model.entry.label),
		], Array.from({ length: 4 }, () => ['GPT-6.1 Sol', 'GPT-6 Sol', 'GPT-5.6 Sol']));
	});

	test('a retiring model is folded away and sinks below the models that are staying', () => {
		// "Alpha" leads alphabetically, is the newest of its line and is on offer, so only
		// the retirement can fold it away and move it last.
		const base = createModel('alpha', 'Alpha');
		const alpha = { ...base, metadata: { ...base.metadata, promo: { id: 'p', discountPercent: 25, message: 'Save now.' }, warningText: { model_pending_deprecation: 'Retiring soon.' } } };
		const sections = (selectedModelId: string | undefined) => buildModelPickerSections({
			models: [alpha, claude, gemini],
			selectedModelId,
			pinnedModelIds: [],
			controlModels: { 'gemini-3-1-pro': { label: 'Gemini 3.1 Pro', exists: true, demoted: true } },
			showSuggested: true,
		});
		const names = (models: readonly ILanguageModelChatMetadataAndIdentifier[]) => models.map(model => model.metadata.name);
		assert.deepStrictEqual(
			{
				suggested: names(sections(undefined).suggested),
				other: names(sections(undefined).other),
				// The model in use is never folded away, even when it is retiring.
				selectedSuggested: names(sections(alpha.identifier).suggested),
			},
			{ suggested: ['Claude Sonnet 5'], other: ['Gemini 3.1 Pro', 'Alpha'], selectedSuggested: ['Alpha', 'Claude Sonnet 5'] },
		);
	});

	test('each brand lists its models from most to least expensive', () => {
		const priced = (id: string, name: string, cost: Partial<ILanguageModelChatMetadata>) => {
			const model = createModel(id, name);
			return { ...model, metadata: { ...model.metadata, ...cost } };
		};
		const sonnetFast = priced('claude-sonnet-5.5-fast', 'Claude Sonnet 5.5 (fast mode)', { inputCost: 30, outputCost: 150 });
		const sections = buildModelPickerSections({
			models: [
				priced('claude-haiku-5.5', 'Claude Haiku 5.5', { inputCost: 1, outputCost: 5 }),
				priced('claude-opus-5.5', 'Claude Opus 5.5', { inputCost: 5, outputCost: 25 }),
				priced('claude-sonnet-5.5', 'Claude Sonnet 5.5', { inputCost: 3, outputCost: 15 }),
				sonnetFast,
				// Not every Gemini model has token prices, so the multiplier ranks them all.
				priced('gemini-4-carbon', 'Gemini 4 Carbon', { multiplierNumeric: 3, inputCost: 1, outputCost: 2 }),
				priced('gemini-4-hydrogen', 'Gemini 4 Hydrogen', { multiplierNumeric: 1 }),
				priced('gemini-4-neon', 'Gemini 4 Neon', { multiplierNumeric: 6 }),
				priced('gpt-6-luna', 'GPT-6 Luna', { priceCategory: 'low' }),
				priced('gpt-6.1-terra', 'GPT-6.1 Terra', { priceCategory: 'medium' }),
				priced('gpt-6.2-astra', 'GPT-6.2 Astra', { priceCategory: 'very_high' }),
				priced('gpt-6.2-sol', 'GPT-6.2 Sol', { priceCategory: 'high' }),
				// With no cost known, a brand keeps name order.
				createModel('mai-code-2-flash', 'MAI Code 2 Flash'),
				createModel('mai-code-2', 'MAI Code 2'),
			],
			// The faster twin costs more, but its row ranks by the standard twin so it stays put.
			selectedModelId: sonnetFast.identifier,
			pinnedModelIds: [],
			controlModels: {},
			showSuggested: false,
		});
		assert.deepStrictEqual(sections.other.map(model => model.metadata.name), [
			'Claude Opus 5.5', 'Claude Sonnet 5.5 (fast mode)', 'Claude Haiku 5.5',
			'Gemini 4 Neon', 'Gemini 4 Carbon', 'Gemini 4 Hydrogen',
			'GPT-6.2 Astra', 'GPT-6.2 Sol', 'GPT-6.1 Terra', 'GPT-6 Luna',
			'MAI Code 2', 'MAI Code 2 Flash',
		]);
	});

	test('models rank by the cost the account is shown, and versioned brands stay newest first', () => {
		const priced = (id: string, name: string, cost: Partial<ILanguageModelChatMetadata>) => {
			const model = createModel(id, name);
			return { ...model, metadata: { ...model.metadata, ...cost } };
		};
		// The multiplier and token prices disagree, so only the billing mode decides.
		const models = [
			priced('example-wide', 'Example Wide', { multiplierNumeric: 1, inputCost: 50, outputCost: 50 }),
			priced('example-deep', 'Example Deep', { multiplierNumeric: 3, inputCost: 1, outputCost: 1 }),
			// Each name is a brand of its own, still ordered newest first.
			createModel('o3', 'o3'),
			createModel('o4', 'o4'),
		];
		const names = (isUBB: boolean) => buildModelPickerSections({ models, selectedModelId: undefined, pinnedModelIds: [], controlModels: {}, showSuggested: false, isUBB })
			.other.map(model => model.metadata.name);
		assert.deepStrictEqual(
			{ requests: names(false), credits: names(true) },
			{ requests: ['Example Deep', 'Example Wide', 'o4', 'o3'], credits: ['Example Wide', 'Example Deep', 'o4', 'o3'] },
		);
	});

	test('the built-in destination is the only one that recommends models', () => {
		const sections = buildModelPickerSections({
			models: [llama],
			selectedModelId: undefined,
			pinnedModelIds: [],
			controlModels: { 'llama-3': { label: 'Llama 3', featured: true, exists: true } },
			showSuggested: false,
		});
		assert.deepStrictEqual(
			{ suggested: sections.suggested.length, other: sections.other.map(model => model.metadata.name) },
			{ suggested: 0, other: ['Llama 3'] },
		);
	});

	test('a destination with no shortlist puts every model in the list', () => {
		const sections = buildModelPickerSections({
			models: [llama, mistral],
			selectedModelId: 'ollama/llama-3',
			pinnedModelIds: [],
			controlModels: {},
			showSuggested: false,
		});
		assert.deepStrictEqual(
			{
				suggested: sections.suggested.length,
				other: sections.other.map(model => model.metadata.name),
			},
			{ suggested: 0, other: ['Llama 3', 'Mistral Large'] },
		);
	});

	test('a model id splits into the line it belongs to and its version', () => {
		// The id shapes a provider can use: version last, version in the middle, a
		// multi-word line, and no version at all.
		assert.deepStrictEqual(
			['example-5.5', 'example-5.6-sol', 'example-1.1-lite', 'example-opus-5', 'example-prime']
				.map(id => ({ id, ...parseModelLine(id) })),
			[
				{ id: 'example-5.5', line: 'example', version: [5, 5] },
				{ id: 'example-5.6-sol', line: 'example-sol', version: [5, 6] },
				{ id: 'example-1.1-lite', line: 'example-lite', version: [1, 1] },
				{ id: 'example-opus-5', line: 'example-opus', version: [5] },
				// No version token, so it stands as its own line rather than being buried.
				{ id: 'example-prime', line: 'example-prime', version: [] },
			],
		);
	});

	test('the shortlist is the newest of each line, so a launch needs no list edit', () => {
		const line = (id: string, vendor = 'copilot') => createModel(id, id, { vendor });
		const shortlist = (models: readonly ILanguageModelChatMetadataAndIdentifier[]) =>
			latestOfEachLine(models).map(model => model.metadata.id).sort();

		const catalogue = [line('example-5.6-sol'), line('example-opus-4.8'), line('example-opus-5')];
		assert.deepStrictEqual(
			{
				today: shortlist(catalogue),
				// A newer version of a line replaces it; a line of its own joins the shortlist.
				afterLaunch: shortlist([...catalogue, line('example-5.7-sol'), line('example-6-vega')]),
				// `example-5.5` is the `example` line and `example-5.6-sol` is the
				// `example-sol` line, so neither supersedes the other. Replacing a line
				// takes a name, not a rule.
				acrossLines: shortlist([line('example-5.5'), line('example-5.6-sol')]),
				// Two providers can ship the same line name without displacing each other.
				perVendor: shortlist([line('example-5.4-mini'), line('example-5-mini', 'azure')]),
			},
			{
				today: ['example-5.6-sol', 'example-opus-5'],
				afterLaunch: ['example-5.7-sol', 'example-6-vega', 'example-opus-5'],
				acrossLines: ['example-5.5', 'example-5.6-sol'],
				perVendor: ['example-5-mini', 'example-5.4-mini'],
			},
		);
	});

	test('a line replaced by a different line is demoted by name, and promos still lead', () => {
		const sol = createModel('example-5.6-sol', 'Example 5.6 Sol');
		const codex = createModel('example-5.3-codex', 'Example 5.3 Codex');
		const promoCodex = { ...codex, metadata: { ...codex.metadata, promo: { id: 'p', discountPercent: 25, message: 'Save now.' } } };
		const sections = (codexModel: ILanguageModelChatMetadataAndIdentifier) => buildModelPickerSections({
			models: [sol, codexModel],
			selectedModelId: undefined,
			pinnedModelIds: [],
			// Codex is the newest of its own line, so only a name can move it down.
			controlModels: { 'example-5.3-codex': { label: 'Example 5.3 Codex', exists: true, demoted: true } },
			showSuggested: true,
		});
		assert.deepStrictEqual(
			{
				demoted: {
					suggested: sections(codex).suggested.map(model => model.metadata.id),
					other: sections(codex).other.map(model => model.metadata.id),
				},
				// An offer outranks the demotion: it is time-limited and worth seeing.
				withPromo: sections(promoCodex).suggested.map(model => model.metadata.id),
			},
			{
				demoted: { suggested: ['example-5.6-sol'], other: ['example-5.3-codex'] },
				withPromo: ['example-5.3-codex', 'example-5.6-sol'],
			},
		);
	});

	test('demoting every model leaves the list open rather than empty', () => {
		// A demotion is honoured whether or not anything replaced the model, so a config
		// that names them all is possible. The fold has nothing to hide behind then, and
		// the rest is shown instead of the picker opening on nothing.
		const sections = buildModelPickerSections({
			models: [gpt, claude],
			selectedModelId: undefined,
			pinnedModelIds: [],
			controlModels: {
				'gpt-5-5': { label: 'GPT-5.5', exists: true, demoted: true },
				'claude-sonnet-5': { label: 'Claude Sonnet 5', exists: true, demoted: true },
			},
			showSuggested: true,
		});
		assert.deepStrictEqual(
			{
				suggested: sections.suggested.length,
				other: sections.other.map(model => model.metadata.name),
				// False, so the caller leaves the rest expanded instead of folding it away.
				folds: hasPromotedModels(sections),
			},
			{ suggested: 0, other: ['Claude Sonnet 5', 'GPT-5.5'], folds: false },
		);
	});

	test('an early-access build stays out of the shortlist without being named', () => {
		const sections = buildModelPickerSections({
			models: [gpt, createModel('example-3-eap', 'Example 3 EAP'), createModel('example-4-experimental', 'Example 4')],
			selectedModelId: undefined,
			pinnedModelIds: [],
			// No entry for either: the id says enough, so a new one needs no config.
			controlModels: {},
			showSuggested: true,
		});
		assert.deepStrictEqual(
			{
				suggested: sections.suggested.map(model => model.metadata.id),
				// Held back from the shortlist, not hidden: still selectable further down.
				other: sections.other.map(model => model.metadata.id),
			},
			{
				suggested: ['gpt-5-5'],
				other: ['example-4-experimental', 'example-3-eap'],
			},
		);
	});

	test('a demotion names one model, so a newer one in that line surfaces again', () => {
		// Deliberate: a demotion says "not this model", not "not this line". A line that
		// comes back is worth seeing, which is the whole point of failing upward. The
		// cost is that suppressing a variant has to be repeated when it is re-released.
		const shortlist = (models: readonly ILanguageModelChatMetadataAndIdentifier[]) => buildModelPickerSections({
			models,
			selectedModelId: undefined,
			pinnedModelIds: [],
			controlModels: {
				'example-5.5': { label: 'Example 5.5', exists: true, demoted: true },
				'example-1-lite-picker': { label: 'Example 1 Lite', exists: true, demoted: true },
			},
			showSuggested: true,
		}).suggested.map(model => model.metadata.id).sort();

		const retired = createModel('example-5.5', 'Example 5.5');
		const variant = createModel('example-1-lite-picker', 'Example 1 Lite');
		assert.deepStrictEqual(
			{
				demoted: shortlist([retired, variant]),
				// A flagship on the line that was retired, and a re-release of the variant.
				succeeded: shortlist([retired, variant, createModel('example-6', 'Example 6'), createModel('example-2-lite-picker', 'Example 2 Lite')]),
			},
			{ demoted: [], succeeded: ['example-2-lite-picker', 'example-6'] },
		);
	});

	test('a model is paired with the faster twin the provider names by id', () => {
		// The ids and names the provider actually uses for the pair.
		const standard = createModel('example-2.5', 'Example 2.5');
		const fast = createModel('example-2.5-fast', 'Example 2.5 (fast mode)');
		// Ends in the suffix but has no twin, so it is a model in its own right.
		const orphan = createModel('some-model-fast', 'Some Model (fast mode)');
		const variants = buildSpeedVariants([gpt, standard, fast, orphan]);

		assert.deepStrictEqual(
			{
				fromStandard: variants.get(standard.identifier)?.fast?.metadata.id,
				fromFast: variants.get(fast.identifier)?.standard.metadata.id,
				unpaired: [gpt, orphan].map(model => variants.has(model.identifier)),
			},
			{ fromStandard: 'example-2.5-fast', fromFast: 'example-2.5', unpaired: [false, false] },
		);
	});

	test('a pair takes one row, showing whichever twin is in use', () => {
		const standard = createModel('example-2.5', 'Example 2.5');
		const fast = createModel('example-2.5-fast', 'Example 2.5 (fast mode)');
		const models = [gpt, standard, fast];
		const variants = buildSpeedVariants(models);
		const names = (selected: string | undefined) =>
			collapseSpeedVariants(models, variants, selected).map(model => model.metadata.name);

		assert.deepStrictEqual(
			{
				neither: names(undefined),
				standardSelected: names(standard.identifier),
				fastSelected: names(fast.identifier),
			},
			{
				neither: ['GPT-5.5', 'Example 2.5'],
				standardSelected: ['GPT-5.5', 'Example 2.5'],
				// The twin in use is never hidden, however the pair is collapsed.
				fastSelected: ['GPT-5.5', 'Example 2.5 (fast mode)'],
			},
		);
	});

	test('Ultrafast shares a row with Standard and Fast regardless of catalog order', () => {
		const standard = createModel('example', 'Example');
		const fast = createModel('example-fast', 'Example Fast');
		const ultrafast = createModel('example-ultrafast', 'Example Ultrafast');
		const models = [ultrafast, standard, fast];
		const variants = buildSpeedVariants(models);
		const preferred = new Map([[standard.identifier, ultrafast.identifier]]);

		assert.deepStrictEqual(collapseSpeedVariants(models, variants, undefined), [standard]);
		assert.deepStrictEqual(collapseSpeedVariants(models, variants, undefined, preferred), [ultrafast]);
		assert.deepStrictEqual(collapseSpeedVariants(models, variants, fast.identifier, preferred), [fast]);
		const sections = buildModelPickerSections({
			models, selectedModelId: ultrafast.identifier, pinnedModelIds: [fast.identifier, ultrafast.identifier],
			controlModels: {}, showSuggested: true,
		});
		assert.deepStrictEqual(sections.pinned.map(model => model.identifier), [ultrafast.identifier]);
		assert.deepStrictEqual(sections.other, []);

		const remaining = [standard, fast];
		assert.deepStrictEqual(collapseSpeedVariants(remaining, buildSpeedVariants(remaining), undefined, preferred), [standard]);
	});

	test('Ultrafast can be offered without Fast and only groups within a vendor', () => {
		const standard = createModel('example', 'Example');
		const ultrafast = createModel('example-ultrafast', 'Example Ultrafast');
		const orphan = createModel('example-ultrafast', 'Example Ultrafast', { vendor: 'other' });
		const models = [standard, ultrafast, orphan];
		const variants = buildSpeedVariants(models);
		assert.deepStrictEqual(collapseSpeedVariants(models, variants, ultrafast.identifier), [ultrafast, orphan]);
		assert.strictEqual(variants.has(orphan.identifier), false);
	});

	test('a nested speed suffix stays selectable regardless of catalog order', () => {
		const standard = createModel('example', 'Example');
		const ultrafast = createModel('example-ultrafast', 'Example Ultrafast');
		const nested = createModel('example-ultrafast-fast', 'Example Ultrafast Fast');
		for (const models of [[ultrafast, standard, nested], [nested, standard, ultrafast]]) {
			const groups = buildSpeedVariants(models);
			const rows = collapseSpeedVariants(models, groups, ultrafast.identifier);
			assert.deepStrictEqual({
				rows: rows.map(model => model.identifier).sort(),
				standard: groups.get(ultrafast.identifier)?.standard.identifier,
				nestedGrouped: groups.has(nested.identifier),
			}, {
				rows: [ultrafast.identifier, nested.identifier],
				standard: standard.identifier,
				nestedGrouped: false,
			});
		}
	});

	test('a pair remembers its speed without overriding an explicit selection', () => {
		const standard = createModel('example-2.5', 'Example 2.5');
		const fast = createModel('example-2.5-fast', 'Example 2.5 (fast mode)');
		const models = [gpt, standard, fast];
		const variants = buildSpeedVariants(models);
		const preferred = new Map([[standard.identifier, fast.identifier]]);
		const ids = (selected: string | undefined) =>
			collapseSpeedVariants(models, variants, selected, preferred).map(model => model.identifier);

		assert.deepStrictEqual({
			unselected: ids(undefined),
			otherSelected: ids(gpt.identifier),
			standardSelected: ids(standard.identifier),
			fastSelected: ids(fast.identifier),
		}, {
			unselected: [gpt.identifier, fast.identifier],
			otherSelected: [gpt.identifier, fast.identifier],
			standardSelected: [gpt.identifier, standard.identifier],
			fastSelected: [gpt.identifier, fast.identifier],
		});
	});

	test('pins on either speed produce one pinned row for the selected variant', () => {
		const standard = createModel('example-2.5', 'Example 2.5');
		const fast = createModel('example-2.5-fast', 'Example 2.5 (fast mode)');
		const sections = buildModelPickerSections({
			models: [gpt, standard, fast],
			selectedModelId: fast.identifier,
			pinnedModelIds: [standard.identifier, fast.identifier],
			controlModels: {},
			showSuggested: true,
		});

		assert.deepStrictEqual({
			pinned: sections.pinned.map(model => model.identifier),
			suggested: sections.suggested.map(model => model.identifier),
			other: sections.other.map(model => model.identifier),
		}, {
			pinned: [fast.identifier],
			suggested: [gpt.identifier],
			other: [],
		});
	});

	test('collapsing speed variants preserves real availability and update restrictions', () => {
		const standard = createModel('example-2.5', 'Example 2.5');
		const fast = createModel('example-2.5-fast', 'Example 2.5 (fast mode)');
		const inspect = (models: ILanguageModelChatMetadataAndIdentifier[], minVSCodeVersion?: string) => {
			const sections = buildModelPickerSections({
				models,
				selectedModelId: fast.identifier,
				pinnedModelIds: [],
				controlModels: {
					[standard.metadata.id]: { label: standard.metadata.name, featured: true, exists: false },
					[fast.metadata.id]: { label: fast.metadata.name, featured: true, exists: false, minVSCodeVersion },
				},
				showSuggested: true,
				showUnavailable: true,
				currentVSCodeVersion: '1.100.0',
			});
			return {
				selectable: [...sections.pinned, ...sections.suggested, ...sections.other].map(model => model.identifier),
				unavailable: sections.unavailable.map(entry => ({ id: entry.id, needsUpdate: entry.needsUpdate })),
				pairedVariants: sections.speedVariants.size,
			};
		};

		assert.deepStrictEqual({
			bothAvailable: inspect([standard, fast]),
			standardUnavailable: inspect([fast]),
			fastNeedsUpdate: inspect([standard, fast], '99.0.0'),
		}, {
			bothAvailable: { selectable: [fast.identifier], unavailable: [], pairedVariants: 2 },
			standardUnavailable: { selectable: [fast.identifier], unavailable: [{ id: standard.metadata.id, needsUpdate: false }], pairedVariants: 0 },
			fastNeedsUpdate: { selectable: [standard.identifier], unavailable: [{ id: fast.metadata.id, needsUpdate: true }], pairedVariants: 0 },
		});
	});

	test('badges retain notices and provider labels independently of configuration', () => {
		const retiring = { ...gpt, metadata: { ...gpt.metadata, warningText: { model_pending_deprecation: 'Retiring soon.' } } };
		const promo = { ...claude, metadata: { ...claude.metadata, promo: { id: 'p', discountPercent: 25, message: 'Save now.' } } };
		const tuned = createConfigurableModel();
		const badge = (model: ILanguageModelChatMetadataAndIdentifier, providerLabel?: string) =>
			getModelBadge(model, { providerLabel });

		assert.deepStrictEqual(
			{
				retiring: badge(retiring),
				promo: badge(promo),
				configurable: badge(tuned),
				provider: badge(gpt, 'Ollama'),
				plain: badge(gpt),
			},
			{
				retiring: { text: 'Retiring', tone: 'warning' },
				promo: { text: '25% off', tone: 'promo' },
				configurable: undefined,
				provider: { text: 'Ollama', tone: 'neutral' },
				plain: undefined,
			},
		);
	});

	test('curated models the account cannot reach are named so their unlock path shows', () => {
		const controlModels: IStringDictionary<IModelControlEntry> = {
			'gpt-5-5': { label: 'GPT-5.5', featured: true, exists: true },
			'example-opus-5': { label: 'Claude Opus 5', featured: true, exists: false },
			'gpt-6': { label: 'GPT-6', featured: true, exists: false, minVSCodeVersion: '99.0.0' },
			'hidden': { label: 'Not Featured', featured: false, exists: false },
		};
		const sections = buildModelPickerSections({
			models: [gpt],
			selectedModelId: undefined,
			pinnedModelIds: [],
			controlModels,
			showSuggested: true,
			showUnavailable: true,
			currentVSCodeVersion: '1.100.0',
		});
		assert.deepStrictEqual(
			{
				suggested: sections.suggested.map(model => model.metadata.name),
				unavailable: sections.unavailable.map(entry => ({ id: entry.id, needsUpdate: entry.needsUpdate })),
			},
			{
				suggested: ['GPT-5.5'],
				unavailable: [{ id: 'example-opus-5', needsUpdate: false }, { id: 'gpt-6', needsUpdate: true }],
			},
		);
	});

	test('an offer on a model this build is too old to run does not break the shortlist', () => {
		// The promoted model is gated, so it is not among the selectable models. Reaching
		// for it regardless used to put a hole in the shortlist and crash the sort.
		const base = createModel('gpt-6', 'GPT-6');
		const gatedPromo = { ...base, metadata: { ...base.metadata, promo: { id: 'p', discountPercent: 25, message: 'Save now.' } } };
		const sections = buildModelPickerSections({
			models: [gatedPromo, gpt],
			selectedModelId: undefined,
			pinnedModelIds: [],
			controlModels: { 'gpt-6': { label: 'GPT-6', featured: true, exists: true, minVSCodeVersion: '99.0.0' } },
			showSuggested: true,
			showUnavailable: true,
			currentVSCodeVersion: '1.100.0',
		});
		assert.deepStrictEqual(
			{
				suggested: sections.suggested.map(model => model.metadata.name),
				other: sections.other.map(model => model.metadata.name),
				unavailable: sections.unavailable.map(entry => ({ id: entry.id, needsUpdate: entry.needsUpdate })),
			},
			{ suggested: ['GPT-5.5'], other: [], unavailable: [{ id: 'gpt-6', needsUpdate: true }] },
		);
	});

	test('a model this build is too old to run is never offered as selectable', () => {
		const controlModels: IStringDictionary<IModelControlEntry> = {
			'gpt-5-5': { label: 'GPT-5.5', featured: true, exists: true, minVSCodeVersion: '99.0.0' },
		};
		// Favourited and selected both name it, so it would reappear if any section kept it.
		const sections = buildModelPickerSections({
			models: [gpt, claude],
			selectedModelId: 'copilot/gpt-5-5',
			pinnedModelIds: ['copilot/gpt-5-5'],
			controlModels: { ...controlModels, 'claude-sonnet-5': { label: 'Claude Sonnet 5', exists: true, demoted: true } },
			showSuggested: true,
			showUnavailable: true,
			currentVSCodeVersion: '1.100.0',
		});
		assert.deepStrictEqual(
			{
				pinned: sections.pinned.map(model => model.metadata.name),
				suggested: sections.suggested.map(model => model.metadata.name),
				other: sections.other.map(model => model.metadata.name),
				unavailable: sections.unavailable.map(entry => ({ id: entry.id, needsUpdate: entry.needsUpdate })),
			},
			{
				pinned: [],
				suggested: [],
				other: ['Claude Sonnet 5'],
				unavailable: [{ id: 'gpt-5-5', needsUpdate: true }],
			},
		);
	});

	test('surfaces that cannot act on locked models do not advertise them', () => {
		const sections = buildModelPickerSections({
			models: [gpt],
			selectedModelId: undefined,
			pinnedModelIds: [],
			controlModels: { 'example-opus-5': { label: 'Claude Opus 5', featured: true, exists: false } },
			showSuggested: true,
		});
		assert.deepStrictEqual(sections.unavailable, []);
	});

	test('context is extended only at the largest configured window', () => {
		const model = createConfigurableModel();
		const read = (values: IStringDictionary<unknown>) => {
			const property = getModelConfigProperty(model, createConfigurationAccess(values), MODEL_CONFIG_GROUP_CONTEXT)!;
			return isExtendedContext(property);
		};
		assert.deepStrictEqual(
			{ default: read({}), standard: read({ contextSize: 264000 }), extended: read({ contextSize: 1000000 }) },
			{ default: false, standard: false, extended: true },
		);
	});

	test('the configuration summary includes effective defaults and fixed context', () => {
		const model = createConfigurableModel();
		assert.deepStrictEqual(
			{
				defaults: getModelConfigSummary(model, createConfigurationAccess()),
				explicitDefaults: getModelConfigSummary(model, createConfigurationAccess({ reasoningEffort: 'medium', contextSize: 264000 })),
				bothChanged: getModelConfigSummary(model, createConfigurationAccess({ reasoningEffort: 'xhigh', contextSize: 1000000 })),
				oneChanged: getModelConfigSummary(model, createConfigurationAccess({ contextSize: 1000000 })),
				noSchema: getModelConfigSummary(gpt, createConfigurationAccess()),
			},
			{ defaults: 'Medium · 264K', explicitDefaults: 'Medium · 264K', bothChanged: 'Extra high · 1M', oneChanged: 'Medium · 1M', noSchema: '132K' },
		);
	});

	test('summaries use scoped defaults without changing provider metadata', () => {
		const model = createConfigurableModel();
		const schema = model.metadata.configurationSchema!;
		const access: IModelConfigurationAccess = {
			...createConfigurationAccess(),
			getModelConfigurationSchema: () => ({
				properties: {
					...schema.properties,
					reasoningEffort: { ...schema.properties!.reasoningEffort, default: 'xhigh' },
				},
			}),
		};
		assert.deepStrictEqual({
			summary: getModelConfigSummary(model, access),
			description: getModelConfigDescription(model, access),
			providerDefault: schema.properties?.reasoningEffort.default,
		}, {
			summary: 'Extra high · 264K',
			description: 'Effort Level: Extra high, Context: 264K',
			providerDefault: 'medium',
		});

	});

	test('read-only option descriptions identify the managed value for screen readers', () => {
		const model = createConfigurableModel();
		const schema = model.metadata.configurationSchema!;
		const access: IModelConfigurationAccess = {
			...createConfigurationAccess(),
			getModelConfigurationSchema: () => ({
				properties: {
					...schema.properties,
					reasoningEffort: { ...schema.properties!.reasoningEffort, default: 'xhigh', readOnly: true },
				},
			}),
		};
		assert.deepStrictEqual({
			summary: getModelConfigSummary(model, access),
			description: getModelConfigDescription(model, access),
		}, {
			summary: 'Extra high · 264K',
			description: 'Effort Level: Extra high, managed by the agent host, Context: 264K',
		});
	});

	test('unknown settings and routing models never invent effective values', () => {
		const model = createConfigurableModel();
		const properties = model.metadata.configurationSchema!.properties!;
		const unresolved = {
			...model,
			metadata: {
				...model.metadata,
				configurationSchema: {
					properties: {
						reasoningEffort: { ...properties.reasoningEffort, default: undefined },
						contextSize: { ...properties.contextSize, default: undefined },
					}
				},
			},
		};
		assert.deepStrictEqual({
			unresolved: getModelConfigSummary(unresolved, createConfigurationAccess()),
			stale: getModelConfigSummary(model, createConfigurationAccess({ reasoningEffort: 'removed', contextSize: NaN })),
			auto: getModelConfigSummary(createModel('auto', 'Auto'), createConfigurationAccess()),
			hydra: getModelConfigSummary(createModel('hydrafusion', 'HydraFusion', { modelGroupId: 'copilotcli' }), createConfigurationAccess()),
			missing: getModelConfigSummary(undefined, createConfigurationAccess()),
		}, { unresolved: 'Model default', stale: undefined, auto: undefined, hydra: undefined, missing: undefined });
	});

	test('effort-only and context-only models summarize the available settings', () => {
		const model = createConfigurableModel();
		const properties = model.metadata.configurationSchema!.properties!;
		const summarize = (keys: string[]) => getModelConfigSummary({
			...model,
			metadata: { ...model.metadata, configurationSchema: { properties: Object.fromEntries(keys.map(key => [key, properties[key]])) } },
		}, createConfigurationAccess());
		assert.deepStrictEqual({
			effort: summarize(['reasoningEffort']),
			context: summarize(['contextSize']),
		}, { effort: 'Medium · 132K', context: '264K' });
	});
});
