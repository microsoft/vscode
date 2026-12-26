/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { getByokModelSourceId } from '../../../../../../platform/agentHost/common/byokModelSource.js';
import { ModelSourceAuthRequiredReason, ModelSourceStatus } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { createModelRouterModelMeta } from '../../../../../../platform/agentHost/common/modelRouter.js';
import { agentHostConnectionKinds } from '../../../../../../platform/agentHost/test/common/testAgentHostResourceUriMappers.js';
import { PolicyState, SessionModelInfo, MODEL_IS_HIDDEN_META_KEY } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { withAgentModelAutoTierPromotionsMeta, withAgentModelAutoTiersMeta, withAgentModelFusionMeta, withAgentModelRouterRoutesMeta, withAgentModelRouterSwitchingMeta, type IAgentModelAutoTierPromotion, type IAgentModelRouterRoute } from '../../../../../../platform/agentHost/common/meta/agentModelMeta.js';
import { createLocalModelRowMeta } from '../../../../../../platform/agentHost/common/meta/localModelStatus.js';
import { withModelHiddenMeta, withModelResponsesCapabilityMeta } from '../../../../../../platform/agentHost/common/meta/agentModelResponsesMeta.js';
import { withAgentManagedModelDefaults, withAgentModelConfigurationDefaults } from '../../../../../../platform/agentHost/common/meta/agentModelConfigurationMeta.js';
import { ILanguageModelChatMetadata, ILanguageModelsService } from '../../../common/languageModels.js';
import { MODEL_GATEWAY_VENDOR } from '../../../common/modelGateway.js';
import { languageModelSourcePresentationRegistry } from '../../../common/languageModelSourcePresentation.js';
import { hasVisibleByokModelsTargetingSessionType } from '../../../browser/agentSessions/sessionTypeAvailability.js';
import { AgentHostLanguageModelProvider } from '../../../browser/agentSessions/agentHost/agentHostLanguageModelProvider.js';
import { AgentHostModelRouterStatusService, getModelRouterModelSourceId } from '../../../browser/agentSessions/agentHost/agentHostModelRouterStatusService.js';

suite('AgentHostLanguageModelProvider', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function makeModel(id: string, meta?: Record<string, unknown>): SessionModelInfo {
		return { id, provider: 'copilotcli', name: id === 'auto' ? 'Auto' : id, ...(meta && { _meta: meta }) };
	}

	function createProvider(): AgentHostLanguageModelProvider {
		return store.add(new AgentHostLanguageModelProvider('agent-host-copilotcli', 'copilotcli'));
	}

	test('passes host-owned defaults and locks through without assuming model identifiers', async () => {
		const provider = createProvider();
		const model: SessionModelInfo = {
			id: 'opaque-model-id', provider: 'conforming-provider', name: 'Example',
			configSchema: { type: 'object', properties: { reasoningEffort: { type: 'string', title: 'Effort', enum: ['low', 'high'], default: 'high', readOnly: true } } },
			_meta: withAgentManagedModelDefaults(withAgentModelConfigurationDefaults(undefined, ['reasoningEffort']), { model: true, keys: ['reasoningEffort'] }),
		};
		const observations = [];
		for (const meta of [model._meta, undefined, { 'vscode.modelConfiguration.defaults': ['removedOption'] }]) {
			provider.updateModels([{ ...model, _meta: meta }]);
			const [result] = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
			observations.push({
				keys: result.metadata.configurationDefaultKeys,
				default: result.metadata.configurationSchema?.properties?.reasoningEffort.default,
				readOnly: result.metadata.configurationSchema?.properties?.reasoningEffort.readOnly,
				managed: result.metadata.managedModelDefaults,
			});
		}
		assert.deepStrictEqual(observations, [
			{ keys: ['reasoningEffort'], default: 'high', readOnly: true, managed: { model: true, keys: ['reasoningEffort'] } },
			{ keys: undefined, default: 'high', readOnly: true, managed: undefined },
			{ keys: undefined, default: 'high', readOnly: true, managed: undefined },
		]);
	});
	for (const kind of agentHostConnectionKinds) {
		test(`a model router's row carries its file when it has one, its routes and whether it switches, and a host that sends only its file still gets a router row: ${kind.name}`, async () => {
			// The routers this window registers with the host, and their files on this machine.
			const registered = store.add(new AgentHostModelRouterStatusService());
			const provider = store.add(new AgentHostLanguageModelProvider('agent-host-copilotcli', 'copilotcli', undefined, uri => kind.resourceUris.fromAgentHost(uri), registered));
			const file = URI.file('/routers/daily.model-router.yaml');
			const localFile = URI.file('/home/.agents/model-routers/review.model-router.yaml');
			// As it arrives over the wire.
			const wire = (meta: Record<string, unknown> | undefined) => JSON.parse(JSON.stringify(meta));
			const routes: IAgentModelRouterRoute[] = [{ name: 'build', model: 'Claude Opus 5.5', effort: 'high', contextTokens: 1_000_000 }, { model: 'Claude Haiku 5.5' }];
			const row = createModelRouterModelMeta('A router.', file);
			provider.updateModels([
				// A router is one by what its row carries, not by how this host names it.
				makeModel('opaque-router-id', wire(withAgentModelRouterSwitchingMeta(withAgentModelRouterRoutesMeta(row, routes), 'auto'))),
				makeModel('router-from-a-host-that-sends-only-its-file', wire(row)),
				// A router a client registered with the host has no file there.
				makeModel('router-a-client-registered', wire(withAgentModelRouterRoutesMeta(createModelRouterModelMeta('A router.', undefined), routes))),
				// One this window registers has its file on this machine, once the window read it.
				{ ...makeModel('router-this-window-registered', wire(createModelRouterModelMeta('A router.', undefined))), modelSourceId: getModelRouterModelSourceId('copilotcli', 'review') },
				// A way of switching this window does not know is not shown.
				makeModel('router-from-a-newer-host', wire({ ...row, 'vscode.chat.modelRouterSwitching': 'mid-turn' })),
				makeModel('not-a-router'),
			]);
			const read = async () => (await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None)).map(({ metadata }) => [metadata.id, metadata.detailsResource && URI.revive(metadata.detailsResource).toString(), metadata.modelRouterRoutes, metadata.modelRouterSwitching]);
			const beforeItsFileIsRead = (await read()).find(([id]) => id === 'router-this-window-registered');
			let changes = 0;
			store.add(provider.onDidChange(() => changes++));
			registered.setRegistered(new Set(), new Map([['review', localFile]]));
			const clientFile = kind.toClient(file).toString();
			assert.deepStrictEqual({ beforeItsFileIsRead, changes }, { beforeItsFileIsRead: ['router-this-window-registered', undefined, [], undefined], changes: 1 });
			assert.deepStrictEqual(await read(), [
				['opaque-router-id', clientFile, routes, 'auto'],
				['router-from-a-host-that-sends-only-its-file', clientFile, [], undefined],
				['router-a-client-registered', undefined, routes, undefined],
				['router-this-window-registered', localFile.toString(), [], undefined],
				['router-from-a-newer-host', clientFile, [], undefined],
				['not-a-router', undefined, undefined, undefined],
			]);
		});
	}

	test('a model router\'s row carries the icon the user gave the router, by the name the user knows it by', async () => {
		const icons = new Map([['daily', 'rocket'], ['review', 'beaker']]);
		const onDidChangeIcons = store.add(new Emitter<void>());
		const provider = store.add(new AgentHostLanguageModelProvider('agent-host-copilotcli', 'copilotcli', undefined, undefined, undefined, { onDidChange: onDidChangeIcons.event, getIcon: name => icons.get(name) }));
		const row = createModelRouterModelMeta('A router.', undefined);
		provider.updateModels([
			makeModel('model-router:daily', row),
			// A router this window registered with the host is known there by another name.
			{ ...makeModel('model-router:source~0123', row), modelSourceId: getModelRouterModelSourceId('copilotcli', 'review') },
			makeModel('model-router:plain', row),
			makeModel('not-a-router'),
		]);
		let changes = 0;
		store.add(provider.onDidChange(() => changes++));
		const read = async () => (await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None)).map(({ metadata }) => metadata.modelRouterIcon);
		const before = await read();
		icons.set('plain', 'heart');
		onDidChangeIcons.fire();
		assert.deepStrictEqual({ before, after: await read(), changes }, { before: ['rocket', 'beaker', undefined, undefined], after: ['rocket', 'beaker', 'heart', undefined], changes: 1 });
	});

	test('announces the first models, even none, and later only models that changed', () => {
		const provider = createProvider();
		let changes = 0;
		store.add(provider.onDidChange(() => changes++));
		const observations = [];
		for (const models of [[], [], [makeModel('auto')], [makeModel('auto')], [makeModel('auto'), makeModel('gpt-5')]]) {
			provider.updateModels(models);
			observations.push(changes);
		}
		assert.deepStrictEqual(observations, [1, 1, 2, 2, 3]);
	});
	test('offers no model marked hidden via _meta, and treats a malformed marker as absent', async () => {
		const provider = createProvider();
		provider.updateModels([
			makeModel('gpt-5', withModelResponsesCapabilityMeta(undefined)),
			makeModel('gpt-4o-mini', withModelHiddenMeta(withModelResponsesCapabilityMeta(undefined))),
			makeModel('malformed-marker', { [MODEL_IS_HIDDEN_META_KEY]: 'yes' }),
		]);
		const models = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		assert.deepStrictEqual(models.map(model => model.metadata.id), ['gpt-5', 'malformed-marker']);
	});
	test('retains cloud-service models omitted from the host catalog across root updates', async () => {
		const provider = createProvider();
		provider.updateAdditionalModels([
			{ ...makeModel('claude-sonnet-4.6'), configSchema: { type: 'object', properties: { reasoningEffort: { type: 'string', title: 'Effort', enum: ['low', 'high'] } } } },
			makeModel('disabled'),
		]);
		provider.updateModels([makeModel('auto'), { ...makeModel('disabled'), policyState: PolicyState.Disabled }]);
		const first = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		provider.updateModels([makeModel('auto'), makeModel('host-only'), { ...makeModel('disabled'), policyState: PolicyState.Disabled }]);
		const updated = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		provider.updateAdditionalModels([]);
		const cleared = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		assert.deepStrictEqual({
			first: first.map(model => model.metadata.id),
			efforts: first[1].metadata.configurationSchema?.properties?.reasoningEffort.enum,
			updated: updated.map(model => model.metadata.id),
			cleared: cleared.map(model => model.metadata.id),
		}, {
			first: ['auto', 'claude-sonnet-4.6'], efforts: ['low', 'high'],
			updated: ['auto', 'host-only', 'claude-sonnet-4.6'], cleared: ['auto', 'host-only'],
		});
	});

	test('fills matching Copilot billing from the additional catalog without overriding host metadata', async () => {
		const provider = createProvider();
		const schema = { type: 'object' as const, properties: { reasoningEffort: { type: 'string' as const, title: 'Effort', enum: ['low', 'high'], readOnly: true } } };
		provider.updateModels([
			{ ...makeModel('missing-prices'), provider: 'copilot', configSchema: schema },
			{ ...makeModel('host-prices', { inputCost: 0, multiplierNumeric: 2 }), provider: 'copilot' },
			{ ...makeModel('direct', { modelGroupId: 'anthropic' }), provider: 'copilot' },
			{ ...makeModel('other-provider'), provider: 'other' },
			{ ...makeModel('disabled'), provider: 'copilot', policyState: PolicyState.Disabled },
			{ ...makeModel('auto'), provider: 'copilot' },
		]);
		provider.updateAdditionalModels(['missing-prices', 'host-prices', 'direct', 'other-provider', 'disabled', 'auto'].map(id => ({
			...makeModel(id, { inputCost: 5, outputCost: 20, multiplierNumeric: 3 }),
			provider: 'copilot', name: 'Catalog name', maxContextWindow: 1_000_000,
		})));
		const read = async () => (await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None)).map(({ metadata }) => ({
			id: metadata.id, inputCost: metadata.inputCost, outputCost: metadata.outputCost, multiplier: metadata.multiplierNumeric,
		}));
		const enriched = await read();
		const [first] = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		provider.updateAdditionalModels([]);
		const cleared = await read();
		assert.deepStrictEqual({
			enriched, cleared,
			host: { name: first.metadata.name, context: first.metadata.maxContextWindowTokens, efforts: first.metadata.configurationSchema?.properties?.reasoningEffort.enum, readOnly: first.metadata.configurationSchema?.properties?.reasoningEffort.readOnly },
		}, {
			enriched: [
				{ id: 'missing-prices', inputCost: 5, outputCost: 20, multiplier: 3 },
				{ id: 'host-prices', inputCost: 0, outputCost: 20, multiplier: 2 },
				{ id: 'direct', inputCost: undefined, outputCost: undefined, multiplier: undefined },
				{ id: 'other-provider', inputCost: undefined, outputCost: undefined, multiplier: undefined },
				{ id: 'auto', inputCost: undefined, outputCost: undefined, multiplier: undefined },
			],
			cleared: [
				{ id: 'missing-prices', inputCost: undefined, outputCost: undefined, multiplier: undefined },
				{ id: 'host-prices', inputCost: 0, outputCost: undefined, multiplier: 2 },
				{ id: 'direct', inputCost: undefined, outputCost: undefined, multiplier: undefined },
				{ id: 'other-provider', inputCost: undefined, outputCost: undefined, multiplier: undefined },
				{ id: 'auto', inputCost: undefined, outputCost: undefined, multiplier: undefined },
			],
			host: { name: 'missing-prices', context: undefined, efforts: ['low', 'high'], readOnly: true },
		});
	});

	const cloudContextModel: SessionModelInfo = {
		id: 'context-model', provider: 'copilot', name: 'Cloud Model',
		configSchema: {
			type: 'object',
			properties: { contextTier: { type: 'string', title: 'Context Size', enum: ['default', 'long_context'], enumLabels: ['272K', '1M'], default: 'default' } },
		},
	};
	const hostContextModel: SessionModelInfo = {
		...cloudContextModel,
		configSchema: {
			type: 'object', required: ['contextTier'],
			properties: { contextTier: { type: 'string', title: 'Host context', enum: ['default', 'long_context'], enumLabels: ['Default', 'Long context'], enumDescriptions: ['Standard window', 'Extended window'], default: 'long_context', readOnly: true } },
		},
		_meta: withAgentManagedModelDefaults(withAgentModelConfigurationDefaults(undefined, ['contextTier']), { model: true, keys: ['contextTier'] }),
	};

	for (const values of [['long_context', 'default'], ['default']]) {
		test(`maps Cloud context labels by host tier without changing configuration: ${values.join(', ')}`, async () => {
			const provider = createProvider();
			const schema = hostContextModel.configSchema!;
			provider.updateModels([{
				...hostContextModel,
				configSchema: {
					...schema,
					properties: {
						contextTier: {
							...schema.properties.contextTier, enum: values, default: values[0],
							enumLabels: values.map(value => value === 'default' ? 'Default' : 'Long context'),
							enumDescriptions: values.map(value => value === 'default' ? 'Standard window' : 'Extended window'),
						},
					},
				},
			}]);
			const [before] = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
			provider.updateAdditionalModels([cloudContextModel]);
			const [after] = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
			assert.deepStrictEqual(after.metadata, {
				...before.metadata,
				configurationSchema: {
					...before.metadata.configurationSchema,
					properties: { contextTier: { ...before.metadata.configurationSchema?.properties?.contextTier, enumItemLabels: values.map(value => value === 'default' ? '272K' : '1M') } },
				},
			});
		});
	}

	test('keeps host context labels when Cloud catalogue enrichment is incompatible', async () => {
		const hostSchema = hostContextModel.configSchema!;
		const cloudSchema = cloudContextModel.configSchema!;
		const scenarios: { name: string; host: SessionModelInfo; catalog: SessionModelInfo[] }[] = [
			{ name: 'missing catalogue', host: hostContextModel, catalog: [] },
			{ name: 'different model', host: hostContextModel, catalog: [{ ...cloudContextModel, id: 'other-model' }] },
			{ name: 'different provider', host: hostContextModel, catalog: [{ ...cloudContextModel, provider: 'other' }] },
			{ name: 'non-Cloud provider', host: { ...hostContextModel, provider: 'other', _meta: { modelGroupId: 'copilot' } }, catalog: [{ ...cloudContextModel, provider: 'other', _meta: { modelGroupId: 'copilot' } }] },
			{ name: 'direct host billing', host: { ...hostContextModel, _meta: { modelGroupId: 'anthropic' } }, catalog: [cloudContextModel] },
			{ name: 'direct catalogue billing', host: hostContextModel, catalog: [{ ...cloudContextModel, _meta: { modelGroupId: 'anthropic' } }] },
			{ name: 'no named catalogue tiers', host: hostContextModel, catalog: [{ ...cloudContextModel, configSchema: undefined }] },
			{ name: 'incomplete catalogue labels', host: hostContextModel, catalog: [{ ...cloudContextModel, configSchema: { ...cloudSchema, properties: { contextTier: { ...cloudSchema.properties.contextTier, enumLabels: ['272K'] } } } }] },
			{ name: 'incompatible catalogue type', host: hostContextModel, catalog: [{ ...cloudContextModel, configSchema: { ...cloudSchema, properties: { contextTier: { ...cloudSchema.properties.contextTier, type: 'number' } } } }] },
			{ name: 'unknown host tier', host: { ...hostContextModel, configSchema: { ...hostSchema, properties: { contextTier: { ...hostSchema.properties.contextTier, enum: ['default', 'custom'] } } } }, catalog: [cloudContextModel] },
			{ name: 'incompatible host type', host: { ...hostContextModel, configSchema: { ...hostSchema, properties: { contextTier: { ...hostSchema.properties.contextTier, type: 'number', enum: [0, 1] } } } }, catalog: [cloudContextModel] },
			{ name: 'no host tiers', host: { ...hostContextModel, configSchema: undefined }, catalog: [cloudContextModel] },
			{ name: 'numeric host context', host: { ...hostContextModel, configSchema: { type: 'object', properties: { contextSize: { type: 'number', title: 'Context size', enum: [128_000, 256_000], enumLabels: ['128K', '256K'] } } } }, catalog: [cloudContextModel] },
			{ name: 'disabled host model', host: { ...hostContextModel, policyState: PolicyState.Disabled }, catalog: [cloudContextModel] },
		];
		for (const scenario of scenarios) {
			const provider = createProvider();
			provider.updateModels([scenario.host]);
			const [before] = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
			provider.updateAdditionalModels(scenario.catalog);
			const [after] = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
			assert.deepStrictEqual(after, before, scenario.name);
		}
	});

	test('refreshes Cloud numeric labels and restores host labels when the catalogue clears', async () => {
		const provider = createProvider();
		provider.updateModels([hostContextModel]);
		const readLabels = async () => (await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None))[0].metadata.configurationSchema?.properties?.contextTier.enumItemLabels;
		const before = await readLabels();
		provider.updateAdditionalModels([cloudContextModel]);
		const connected = await readLabels();
		const schema = cloudContextModel.configSchema!;
		provider.updateAdditionalModels([{ ...cloudContextModel, configSchema: { ...schema, properties: { contextTier: { ...schema.properties.contextTier, enumLabels: ['300K', '2M'] } } } }]);
		const refreshed = await readLabels();
		provider.updateAdditionalModels([]);
		assert.deepStrictEqual({ before, connected, refreshed, cleared: await readLabels(), hostLabels: hostContextModel.configSchema?.properties.contextTier.enumLabels }, {
			before: ['Default', 'Long context'], connected: ['272K', '1M'], refreshed: ['300K', '2M'], cleared: ['Default', 'Long context'], hostLabels: ['Default', 'Long context'],
		});
	});

	test('groups native autoTier without inventing a default or losing fast', async () => {
		const provider = createProvider();
		provider.updateModels([{
			...makeModel('auto'),
			configSchema: {
				type: 'object', properties: {
					autoTier: { type: 'string', title: 'Auto tier', enum: ['default', 'efficiency', 'balance', 'intelligence', 'fast'] },
					contextTier: { type: 'string', title: 'Context', enum: ['default', 'long_context'] },
				}
			},
		}]);
		const [model] = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		const properties = model.metadata.configurationSchema!.properties!;
		assert.deepStrictEqual({
			tier: { group: properties.autoTier.group, values: properties.autoTier.enum, default: properties.autoTier.default },
			context: properties.contextTier.group,
		}, {
			tier: { group: 'navigation', values: ['default', 'efficiency', 'balance', 'intelligence', 'fast'], default: undefined },
			context: 'tokens',
		});
	});

	test('groups the Auto routing-profile picker where thinking level renders for other models', async () => {
		const provider = createProvider();
		provider.updateModels([
			{
				...makeModel('auto'),
				configSchema: {
					type: 'object',
					properties: { tier: { type: 'string', title: 'Optimize for', enum: ['efficiency', 'balance', 'intelligence'], default: 'balance' } },
				},
			},
			{
				...makeModel('gpt-5'),
				configSchema: {
					type: 'object',
					properties: {
						thinkingLevel: { type: 'string', title: 'Effort Level', enum: ['low', 'high'] },
						contextSize: { type: 'number', title: 'Context Size', enum: [200_000, 1_000_000] },
						somethingElse: { type: 'string', title: 'Something Else' },
					},
				},
			},
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		assert.deepStrictEqual(
			infos.map(info => Object.fromEntries(Object.entries(info.metadata.configurationSchema?.properties ?? {}).map(([key, property]) => [key, property.group]))),
			[
				// The Auto model has no thinking level, so its profile takes that slot.
				{ tier: 'navigation' },
				{ thinkingLevel: 'navigation', contextSize: 'tokens', somethingElse: undefined },
			]
		);
	});

	test('groups the config keys the Copilot agent host names, so a sandbox session can configure its model', async () => {
		const provider = createProvider();
		provider.updateModels([
			{
				...makeModel('claude-sonnet-4.6'),
				configSchema: {
					type: 'object',
					properties: {
						reasoningEffort: { type: 'string', title: 'Reasoning effort', enum: ['low', 'high'] },
						contextTier: { type: 'string', title: 'Context tier', enum: ['default', 'long_context'], enumLabels: ['Default', 'Long context'], default: 'default' },
					},
				},
			},
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		assert.deepStrictEqual(
			Object.fromEntries(Object.entries(infos[0].metadata.configurationSchema?.properties ?? {}).map(([key, property]) => [key, property.group])),
			{ reasoningEffort: 'navigation', contextTier: 'tokens' }
		);
	});

	test('derives reasoning-effort display text only when the host supplied none', async () => {
		const provider = createProvider();
		provider.updateModels([
			{
				...makeModel('claude-sonnet-4.6'),
				configSchema: {
					type: 'object',
					properties: { reasoningEffort: { type: 'string', title: 'Reasoning effort', enum: ['minimal', 'xhigh'] } },
				},
			},
			{
				...makeModel('gpt-5'),
				configSchema: {
					type: 'object',
					properties: { reasoningEffort: { type: 'string', title: 'Reasoning effort', enum: ['minimal'], enumLabels: ['Host Wins'], enumDescriptions: ['Host description'] } },
				},
			},
			{
				// Labels but no descriptions: the producer described its values by omission, so
				// neither half is replaced.
				...makeModel('gemini-3-pro'),
				configSchema: {
					type: 'object',
					properties: { reasoningEffort: { type: 'string', title: 'Reasoning effort', enum: ['minimal'], enumLabels: ['Host Wins'] } },
				},
			},
			{
				// Non-string values cannot be labelled as effort levels, so they are left alone.
				...makeModel('numeric'),
				configSchema: {
					type: 'object',
					properties: { reasoningEffort: { type: 'number', title: 'Reasoning effort', enum: [1, 2] } },
				},
			},
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		assert.deepStrictEqual(
			infos.map(info => {
				const property = info.metadata.configurationSchema?.properties?.reasoningEffort;
				return { id: info.metadata.id, labels: property?.enumItemLabels, descriptions: property?.enumDescriptions, default: property?.default };
			}),
			[
				{
					id: 'claude-sonnet-4.6',
					labels: ['Minimal', 'Extra High'],
					descriptions: ['Minimal reasoning for fastest responses', 'Highest reasoning depth but slowest'],
					// No default is invented: schema defaults are sent, and the host expects the
					// value omitted so the backend can choose.
					default: undefined,
				},
				{ id: 'gpt-5', labels: ['Host Wins'], descriptions: ['Host description'], default: undefined },
				{ id: 'gemini-3-pro', labels: ['Host Wins'], descriptions: undefined, default: undefined },
				{ id: 'numeric', labels: undefined, descriptions: undefined, default: undefined },
			]
		);
	});

	test('renders the auto-mode discount as the Auto model detail, leaving it out of the tooltip', async () => {
		const provider = createProvider();
		provider.updateModels([makeModel('auto', { discountPercent: 10, multiplierNumeric: 0.9 }), makeModel('gpt-5', { multiplierNumeric: 2 })]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		const auto = infos.find(m => m.metadata.id === 'auto');
		const concrete = infos.find(m => m.metadata.id === 'gpt-5');

		assert.strictEqual(auto?.metadata.detail, '10% discount');
		assert.strictEqual(auto?.metadata.autoModelDiscountPercent, 10);
		assert.deepStrictEqual({ autoPricing: auto?.metadata.pricing, autoMultiplier: auto?.metadata.multiplierNumeric, concretePricing: concrete?.metadata.pricing }, {
			autoPricing: undefined, autoMultiplier: undefined, concretePricing: '2x',
		});
		// The picker describes the discount from `autoModelDiscountPercent`, alongside Auto's tiers.
		assert.strictEqual(auto?.metadata.tooltip, ILanguageModelChatMetadata.getAutoModelDescription());

		// Concrete models get neither the discount detail nor the Auto tooltip.
		assert.strictEqual(concrete?.metadata.detail, undefined);
		assert.strictEqual(concrete?.metadata.tooltip, undefined);
		assert.strictEqual(concrete?.metadata.autoModelDiscountPercent, undefined);
	});

	test('presents Auto as Fusion only when its host marks it so', async () => {
		const provider = createProvider();
		provider.updateModels([
			{ ...makeModel('auto', withAgentModelFusionMeta(undefined)), name: 'Copilot Fusion' },
			{ ...makeModel('gpt-5', withAgentModelFusionMeta(undefined)) },
		]);
		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		const fusionOf = async (meta?: Record<string, unknown>) => {
			const host = createProvider();
			host.updateModels([makeModel('auto', meta)]);
			return (await host.provideLanguageModelChatInfo(undefined, CancellationToken.None))[0].metadata.autoModelFusion;
		};
		assert.deepStrictEqual({
			models: infos.map(m => ({ name: m.metadata.name, fusion: m.metadata.autoModelFusion, detail: m.metadata.detail, tooltip: m.metadata.tooltip })),
			plain: await fusionOf(),
			malformed: [await fusionOf({ 'vscode.chat.fusion': true }), await fusionOf({ 'vscode.chat.fusion': 'fusion' })],
		}, {
			models: [
				{ name: 'Copilot Fusion', fusion: true, detail: undefined, tooltip: 'Copilot Fusion selects a single model or orchestrates multiple models to complete your task. [Learn more](https://aka.ms/vscode-copilot-fusion)' },
				{ name: 'gpt-5', fusion: undefined, detail: undefined, tooltip: undefined },
			],
			plain: undefined,
			malformed: [undefined, undefined],
		});
	});

	test('carries the tier Fusion\'s host pins for inline chat, only on Fusion and only when well-formed', async () => {
		const inlineTierOf = async (id: string, meta: Record<string, unknown> | undefined) => {
			const host = createProvider();
			host.updateModels([makeModel(id, meta)]);
			return (await host.provideLanguageModelChatInfo(undefined, CancellationToken.None))[0].metadata.autoModelFusionInlineChatTier;
		};
		assert.deepStrictEqual({
			pinned: await inlineTierOf('auto', withAgentModelFusionMeta(undefined, 'fast')),
			notPinned: await inlineTierOf('auto', withAgentModelFusionMeta(undefined)),
			notAuto: await inlineTierOf('gpt-5', withAgentModelFusionMeta(undefined, 'fast')),
			malformed: await inlineTierOf('auto', { 'vscode.chat.fusion': { inlineChatTier: 1 } }),
		}, { pinned: 'fast', notPinned: undefined, notAuto: undefined, malformed: undefined });
	});

	test('lists the provider\'s unavailable Auto tiers as disabled entries in the provider\'s order', async () => {
		const tierOf = async (model: SessionModelInfo) => {
			const host = createProvider();
			host.updateModels([model]);
			const property = (await host.provideLanguageModelChatInfo(undefined, CancellationToken.None))[0].metadata.configurationSchema?.properties?.tier;
			return { enum: property?.enum, labels: property?.enumItemLabels, descriptions: property?.enumDescriptions, disabled: property?.enumItemDisabled, default: property?.default };
		};
		const configSchema: SessionModelInfo['configSchema'] = {
			type: 'object',
			properties: { tier: { type: 'string', title: 'Optimize for', enum: ['balance', 'hydrafusion'], enumLabels: ['Balance', 'High'], enumDescriptions: ['', 'Fusion'], default: 'balance' } },
		};
		const meta = withAgentModelAutoTiersMeta(undefined, {
			tiers: [
				{ id: 'balance', label: 'Balance', enabled: true },
				{ id: 'premium', label: 'Premium', enabled: false },
				{ id: 'hydrafusion', label: 'High', enabled: true },
				{ id: 'hydrafusion-max', label: 'Max', enabled: false, message: 'This tier requires models that the user does not have access to.' },
			],
		});

		assert.deepStrictEqual({
			withUnavailable: await tierOf({ ...makeModel('auto', meta), configSchema }),
			plain: await tierOf({ ...makeModel('auto'), configSchema }),
			notAuto: await tierOf({ ...makeModel('gpt-5', meta), configSchema }),
			allUnavailable: await tierOf({
				...makeModel('auto', withAgentModelAutoTiersMeta(undefined, { tiers: [{ id: 'balance', label: 'Balance', enabled: false, message: 'Paused' }, { id: 'hydrafusion-max', label: 'Max', enabled: false }] })),
				configSchema: { type: 'object', properties: { tier: { type: 'string', title: 'Optimize for', enum: [] } } },
			}),
		}, {
			withUnavailable: {
				enum: ['balance', 'premium', 'hydrafusion', 'hydrafusion-max'],
				labels: ['Balance', 'Premium', 'High', 'Max'],
				descriptions: ['', '', 'Fusion', 'This tier requires models that the user does not have access to.'],
				disabled: [false, true, false, true],
				default: 'balance',
			},
			plain: { enum: ['balance', 'hydrafusion'], labels: ['Balance', 'High'], descriptions: ['', 'Fusion'], disabled: undefined, default: 'balance' },
			notAuto: { enum: ['balance', 'hydrafusion'], labels: ['Balance', 'High'], descriptions: ['', 'Fusion'], disabled: undefined, default: 'balance' },
			allUnavailable: { enum: ['balance', 'hydrafusion-max'], labels: ['Balance', 'Max'], descriptions: ['Paused', ''], disabled: [true, true], default: undefined },
		});
	});

	test('Fusion\'s discount comes only from the service\'s running tier promotions, never from Auto\'s own discount', async () => {
		const day = 24 * 60 * 60 * 1000;
		const iso = (offset: number) => new Date(Date.now() + offset).toISOString();
		const configSchema: SessionModelInfo['configSchema'] = {
			type: 'object',
			properties: { tier: { type: 'string', title: 'Effort Level', enum: ['balance', 'hydrafusion'], default: 'balance' } },
		};
		const running = { id: 'launch', message: 'Get 30% off', discountPercent: 30, tierIds: ['balance', 'hydrafusion', 'hydrafusion-max'], startsAt: iso(-day), endsAt: iso(day), showBanner: true };
		const presented = async (fusion: boolean, promotions: IAgentModelAutoTierPromotion[]) => {
			const provider = createProvider();
			let meta = withAgentModelAutoTierPromotionsMeta({ discountPercent: 10 }, promotions);
			meta = fusion ? withAgentModelFusionMeta(meta) : meta;
			provider.updateModels([{ ...makeModel('auto', meta), configSchema }]);
			const { metadata } = (await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None))[0];
			return { detail: metadata.detail, discount: metadata.autoModelDiscountPercent, promotions: metadata.autoModelTierPromotions?.map(promotion => promotion.id) };
		};

		assert.deepStrictEqual({
			running: await presented(true, [running]),
			upcoming: await presented(true, [{ ...running, startsAt: iso(day), endsAt: iso(2 * day) }]),
			ended: await presented(true, [{ ...running, startsAt: iso(-2 * day), endsAt: iso(-day) }]),
			oneTier: await presented(true, [{ ...running, tierIds: ['hydrafusion'] }]),
			none: await presented(true, []),
			notFusion: await presented(false, [running]),
		}, {
			running: { detail: '30% discount', discount: undefined, promotions: ['launch'] },
			upcoming: { detail: undefined, discount: undefined, promotions: undefined },
			ended: { detail: undefined, discount: undefined, promotions: undefined },
			oneTier: { detail: undefined, discount: undefined, promotions: ['launch'] },
			none: { detail: undefined, discount: undefined, promotions: undefined },
			notFusion: { detail: '10% discount', discount: 10, promotions: undefined },
		});
	});

	test('shows the Auto tooltip but no detail when there is no positive discount', async () => {
		const provider = createProvider();

		// The realistic cold-open case: the runtime omits billing, so there is no discount to show.
		provider.updateModels([makeModel('auto')]);
		let auto = (await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None)).find(m => m.metadata.id === 'auto');
		assert.strictEqual(auto?.metadata.detail, undefined, 'absent discount → no detail');
		assert.strictEqual(auto?.metadata.autoModelDiscountPercent, undefined);
		assert.ok(auto?.metadata.tooltip && auto.metadata.tooltip.length > 0, 'Auto still has a tooltip');
		assert.ok(!auto?.metadata.tooltip?.includes('discount'), 'no discount → tooltip omits the discount sentence');

		// Guard: a literal 0 must not render a misleading "0% discount".
		provider.updateModels([makeModel('auto', { discountPercent: 0 })]);
		auto = (await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None)).find(m => m.metadata.id === 'auto');
		assert.strictEqual(auto?.metadata.detail, undefined, 'discountPercent 0 → no detail');
		assert.strictEqual(auto?.metadata.autoModelDiscountPercent, undefined);
	});

	test('tags HydraFusion models as research previews and describes their routing', async () => {
		const provider = createProvider();
		provider.updateModels([
			{ ...makeModel('hydrafusion'), name: 'HydraFusion' },
			{ ...makeModel('hydrafusion-max'), name: 'HydraFusion Max' },
			{ ...makeModel('gpt-5') },
			{ ...makeModel('hydrafusion-max'), provider: 'claude', name: 'Other' },
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		assert.deepStrictEqual(infos.map(m => [m.metadata.id, m.metadata.detail, m.metadata.tooltip]), [
			['hydrafusion', 'Research preview', 'HydraFusion routes the first eligible turn and may use multiple models.'],
			['hydrafusion-max', 'Research preview', 'HydraFusion Max routes the first eligible turn and may use multiple models.'],
			['gpt-5', undefined, undefined],
			['hydrafusion-max', undefined, undefined],
		]);
	});

	test('carries picker category, price category, and promo from model metadata', async () => {
		const provider = createProvider();
		provider.updateModels([
			makeModel('claude-sonnet', {
				category: 'powerful',
				priceCategory: 'medium',
				promo: {
					id: 'summer-sale',
					discountPercent: 25,
					endsAt: '2026-08-01T00:00:00Z',
					message: 'Save on Claude Sonnet',
				},
			}),
			// Open-ended, message-only promo: the untyped `_meta` read must keep it
			// rather than drop the promo for the missing `endsAt` / zero discount.
			makeModel('gpt-5', {
				promo: {
					id: 'featured',
					discountPercent: 0,
					message: 'Now available',
				},
			}),
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		assert.deepStrictEqual(infos.map(info => ({
			category: info.metadata.category,
			priceCategory: info.metadata.priceCategory,
			promo: info.metadata.promo,
		})), [
			{
				category: 'powerful',
				priceCategory: 'medium',
				promo: {
					id: 'summer-sale',
					discountPercent: 25,
					endsAt: '2026-08-01T00:00:00Z',
					message: 'Save on Claude Sonnet',
				},
			},
			{
				category: undefined,
				priceCategory: undefined,
				promo: { id: 'featured', discountPercent: 0, message: 'Now available' },
			},
		]);
	});

	test('reads the capability category from the namespaced key the Copilot agent host uses', async () => {
		const provider = createProvider();
		provider.updateModels([
			makeModel('claude-sonnet-4.6', { 'copilot.modelPickerCategory': 'powerful' }),
			// A flat key still wins, so a host publishing both is not overridden.
			makeModel('gpt-5', { category: 'versatile', 'copilot.modelPickerCategory': 'powerful' }),
			makeModel('gemini', { 'copilot.modelPickerCategory': 42 }),
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		assert.deepStrictEqual(
			infos.map(info => ({ id: info.metadata.id, category: info.metadata.category })),
			[
				{ id: 'claude-sonnet-4.6', category: 'powerful' },
				{ id: 'gpt-5', category: 'versatile' },
				{ id: 'gemini', category: undefined },
			]
		);
	});

	/** A catalogue stub standing in for the workbench's CAPI-backed Copilot models. */
	function catalogue(models: readonly { id: string; maxInputTokens?: number; maxOutputTokens?: number; maxContextWindowTokens?: number; multiplierNumeric?: number; category?: string; contextSizes?: number[]; vendor?: string }[]) {
		const onDidChange = store.add(new Emitter<string>());
		const byIdentifier = new Map<string, ILanguageModelChatMetadata>(models.map(model => [
			`catalogue:${model.vendor ?? 'copilot'}:${model.id}`,
			upcastPartial<ILanguageModelChatMetadata>({
				id: model.id,
				name: model.id,
				vendor: model.vendor ?? 'copilot',
				maxInputTokens: model.maxInputTokens,
				maxOutputTokens: model.maxOutputTokens,
				maxContextWindowTokens: model.maxContextWindowTokens,
				multiplierNumeric: model.multiplierNumeric,
				category: model.category,
				...(model.contextSizes ? {
					configurationSchema: { properties: { contextSize: { type: 'number', enum: model.contextSizes } } },
				} : {}),
			}),
		]));
		return {
			fire: (vendor: string = 'copilot') => onDidChange.fire(vendor),
			catalogue: {
				getLanguageModelIds: () => [...byIdentifier.keys()],
				lookupLanguageModel: (identifier: string) => byIdentifier.get(identifier),
				onDidChangeLanguageModels: onDidChange.event,
			},
		};
	}

	test('publishes the host context tiers with the host labels, not catalogue token counts', async () => {
		// The host's tier enum and the catalogue's `contextSize` list are independent catalogues,
		// so pairing them by position mislabels the moment either changes. The host names its own.
		const { catalogue: known } = catalogue([{ id: 'claude-opus-5', contextSizes: [264_000, 1_000_000] }]);
		const provider = store.add(new AgentHostLanguageModelProvider('agent-host-copilot', 'copilot', known));
		provider.updateModels([
			{
				...makeModel('claude-opus-5'),
				provider: 'copilot',
				configSchema: {
					type: 'object',
					properties: { contextTier: { type: 'string', title: 'Context tier', enum: ['default', 'long_context'], enumLabels: ['Default', 'Long context'], default: 'default' } },
				},
			},
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		const tier = infos[0].metadata.configurationSchema?.properties?.contextTier;
		assert.deepStrictEqual(
			{ enum: tier?.enum, labels: tier?.enumItemLabels, group: tier?.group },
			{ enum: ['default', 'long_context'], labels: ['Default', 'Long context'], group: 'tokens' }
		);
	});

	test('keeps a host config property the catalogue cannot enrich', async () => {
		// A host advertises a property because it will honour it, and an unknown model, a staged
		// rollout and an unresolved catalogue are indistinguishable from here.
		const { catalogue: known } = catalogue([{ id: 'known-single-tier', contextSizes: [200_000] }]);
		const provider = store.add(new AgentHostLanguageModelProvider('agent-host-copilot', 'copilot', known));
		const contextTierOnly = {
			type: 'object' as const,
			properties: { contextTier: { type: 'string' as const, title: 'Context tier', enum: ['default', 'long_context'] } },
		};
		provider.updateModels([
			{ ...makeModel('known-single-tier'), provider: 'copilot', configSchema: contextTierOnly },
			{ ...makeModel('unknown-to-catalogue'), provider: 'copilot', configSchema: contextTierOnly },
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		assert.deepStrictEqual(
			infos.map(info => ({ id: info.metadata.id, properties: Object.keys(info.metadata.configurationSchema?.properties ?? {}) })),
			[
				{ id: 'known-single-tier', properties: ['contextTier'] },
				{ id: 'unknown-to-catalogue', properties: ['contextTier'] },
			]
		);
	});

	test('fills token counts and pricing from the catalogue, but never over the host', async () => {
		const { catalogue: known } = catalogue([
			{ id: 'claude-opus-5', maxInputTokens: 264_000, maxOutputTokens: 64_000, maxContextWindowTokens: 300_000, multiplierNumeric: 5, category: 'powerful' },
			{ id: 'host-wins', maxInputTokens: 111, maxContextWindowTokens: 1000, multiplierNumeric: 9, category: 'lightweight' },
			// A model reached over a direct third-party transport must not take Copilot's prices.
			{ id: 'claude-opus-5', vendor: 'anthropic', maxInputTokens: 999, multiplierNumeric: 42 },
		]);
		const provider = store.add(new AgentHostLanguageModelProvider('agent-host-copilot', 'copilot', known));
		provider.updateModels([
			{ ...makeModel('claude-opus-5'), provider: 'copilot' },
			{ ...makeModel('host-wins'), provider: 'copilot', maxPromptTokens: 222, maxContextWindow: 250, _meta: { multiplierNumeric: 1, category: 'versatile' } },
			{ ...makeModel('claude-opus-5'), provider: 'anthropic', _meta: { modelGroupId: 'anthropic' } },
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		assert.deepStrictEqual(
			infos.map(info => ({
				group: info.metadata.modelGroup?.id,
				maxInputTokens: info.metadata.maxInputTokens,
				maxOutputTokens: info.metadata.maxOutputTokens,
				maxContextWindowTokens: info.metadata.maxContextWindowTokens,
				multiplierNumeric: info.metadata.multiplierNumeric,
				category: info.metadata.category,
			})),
			[
				{ group: 'copilot', maxInputTokens: 264_000, maxOutputTokens: 64_000, maxContextWindowTokens: 300_000, multiplierNumeric: 5, category: 'powerful' },
				{ group: 'copilot', maxInputTokens: 222, maxOutputTokens: 0, maxContextWindowTokens: 250, multiplierNumeric: 1, category: 'versatile' },
				{ group: 'anthropic', maxInputTokens: 0, maxOutputTokens: 0, maxContextWindowTokens: undefined, multiplierNumeric: undefined, category: undefined },
			]
		);
	});

	test('republishes on a catalogue change, ignoring changes from other vendors', async () => {
		// The service fires this event for every provider that publishes, including this one. Its
		// own vendor is a session-type id, so scoping to the enriched-from vendor also breaks the
		// loop — while still picking up a later CAPI refresh of prices or windows.
		const { catalogue: known, fire } = catalogue([{ id: 'claude-opus-5', contextSizes: [264_000, 1_000_000] }]);
		const provider = store.add(new AgentHostLanguageModelProvider('agent-host-copilot', 'agent-host-copilot', known));
		let changes = 0;
		store.add(provider.onDidChange(() => changes++));

		fire('agent-host-copilot');
		const afterOwnVendor = changes;
		fire('copilot');
		const afterCatalogue = changes;
		fire('copilot');

		assert.deepStrictEqual(
			{ afterOwnVendor, afterCatalogue, afterSecondCatalogueChange: changes },
			// Every catalogue change republishes: a price refresh that leaves ids and windows
			// untouched still has to reach the picker.
			{ afterOwnVendor: 0, afterCatalogue: 1, afterSecondCatalogueChange: 2 }
		);
	});

	test('derives missing input limits from the host window without overriding explicit limits', async () => {
		const { catalogue: known } = catalogue([
			{ id: 'total-window', maxInputTokens: 200_000, maxOutputTokens: 8_000 },
		]);
		const provider = store.add(new AgentHostLanguageModelProvider('agent-host-copilot', 'agent-host-copilot', known));
		provider.updateModels([
			{ ...makeModel('total-window'), provider: 'copilot', maxContextWindow: 108_000 },
			{ ...makeModel('explicit-limits'), maxContextWindow: 108_000, maxPromptTokens: 50_000, maxOutputTokens: 8_000 },
			{ ...makeModel('zero-input'), maxContextWindow: 108_000, maxPromptTokens: 0, maxOutputTokens: 8_000 },
			{ ...makeModel('zero-window'), maxContextWindow: 0 },
			makeModel('unknown-window'),
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		assert.deepStrictEqual(
			infos.map(info => ({
				id: info.metadata.id,
				maxInputTokens: info.metadata.maxInputTokens,
				maxOutputTokens: info.metadata.maxOutputTokens,
			})),
			[
				{ id: 'total-window', maxInputTokens: 100_000, maxOutputTokens: 8_000 },
				{ id: 'explicit-limits', maxInputTokens: 50_000, maxOutputTokens: 8_000 },
				{ id: 'zero-input', maxInputTokens: 0, maxOutputTokens: 8_000 },
				{ id: 'zero-window', maxInputTokens: 0, maxOutputTokens: 0 },
				{ id: 'unknown-window', maxInputTokens: 0, maxOutputTokens: 0 },
			]
		);
	});

	test('carries model notices and flags row warnings', async () => {
		const provider = createProvider();
		provider.updateModels([makeModel('gpt-5', {
			warningText: { model_degraded: 'GPT-5 is currently degraded.' },
			infoText: { model_relocated: 'GPT-5 now serves from a new region.' },
			rowWarning: 'GPT-5 is currently degraded.',
		})]);

		const metadata = (await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None))[0].metadata;
		assert.deepStrictEqual({
			tooltip: metadata.tooltip,
			statusIcon: metadata.statusIcon?.id,
			warningText: metadata.warningText,
			infoText: metadata.infoText,
		}, {
			tooltip: 'GPT-5 is currently degraded.',
			statusIcon: Codicon.warning.id,
			warningText: { model_degraded: 'GPT-5 is currently degraded.' },
			infoText: { model_relocated: 'GPT-5 now serves from a new region.' },
		});
	});

	test('a model router keeps its description, with its warning beside it', async () => {
		const provider = createProvider();
		provider.updateModels([makeModel('router', { ...createModelRouterModelMeta('A router.', URI.file('/routers/daily.model-router.yaml')), rowWarning: 'Route 2 (gone) is skipped.' })]);

		const metadata = (await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None))[0].metadata;
		assert.deepStrictEqual({ tooltip: metadata.tooltip, statusIcon: metadata.statusIcon?.id, warningText: metadata.warningText }, {
			tooltip: 'A router.',
			statusIcon: Codicon.warning.id,
			warningText: { modelRouter: 'Route 2 (gone) is skipped.' },
		});
	});

	test('derives the picker group from the model-id prefix, not the harness provider', async () => {
		const provider = createProvider();
		// The agent host reports every model under the harness provider (`copilotcli`);
		// the upstream provider lives in the id prefix. Native models have no prefix.
		provider.updateModels([
			{ id: 'claude-haiku-4.5', provider: 'copilotcli', name: 'Claude Haiku 4.5' },
			{ id: 'openai/gpt-5-nano', provider: 'copilotcli', name: 'GPT-5 nano' },
			{ id: 'huggingface/allenai/Olmo-3-7B-Instruct:cheapest', provider: 'copilotcli', name: 'Olmo 3' },
			{ id: 'acme/model', provider: 'copilotcli', name: 'Acme' },
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		const groups = Object.fromEntries(infos.map(m => [m.metadata.id, m.metadata.modelGroup]));

		// The group carries only the vendor id — native (no prefix) → harness `provider`,
		// BYOK-routed → id prefix. The picker resolves the display name from the vendor registry.
		assert.deepStrictEqual(groups, {
			'claude-haiku-4.5': { id: 'copilotcli' },
			'openai/gpt-5-nano': { id: 'openai' },
			'huggingface/allenai/Olmo-3-7B-Instruct:cheapest': { id: 'huggingface' },
			'acme/model': { id: 'acme' },
		});
	});

	test('omits the model group when the provider is empty', async () => {
		const provider = createProvider();
		provider.updateModels([{ id: 'x', provider: '', name: 'X' }]);

		const info = (await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None))[0];
		assert.strictEqual(info.metadata.modelGroup, undefined);
	});

	test('groups on-device direct rows under the harness, not their sentinel provider prefix', async () => {
		const provider = createProvider();
		// The rows are published as `vscode-on-device/<alias>` with `_meta["vscode.localModel"]`.
		provider.updateModels([
			{ id: 'vscode-on-device/MAI-Code-1.1-Flash', provider: 'copilotcli', name: 'Example Flash 1.0', _meta: createLocalModelRowMeta({ familyId: 'mai-code-1.1-flash-local', contentId: 'c1', active: true }) },
			{ id: 'vscode-on-device/Qwen-Coder', provider: 'copilotcli', name: 'Qwen Coder' },
			{ id: 'openai/gpt-5-nano', provider: 'copilotcli', name: 'GPT-5 nano' },
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		assert.deepStrictEqual(Object.fromEntries(infos.map(m => [m.metadata.id, m.metadata.modelGroup])), {
			'vscode-on-device/MAI-Code-1.1-Flash': { id: 'copilotcli' },
			'vscode-on-device/Qwen-Coder': { id: 'copilotcli' },
			'openai/gpt-5-nano': { id: 'openai' },
		});
	});

	test('keeps duplicate Codex model names distinct and provider scoped', async () => {
		const provider = store.add(new AgentHostLanguageModelProvider('agent-host-codex', 'codex'));
		provider.updateModels([
			{ id: '@provider=vscode-proxy:gpt-5.6-sol', provider: 'copilot', name: 'GPT-5.6 Sol' },
			{ id: '@provider=openai:gpt-5.6-sol', provider: 'chatgpt', name: 'GPT-5.6 Sol', _meta: { modelSourceId: 'chatgptSubscription' } },
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		assert.deepStrictEqual(infos.map(info => ({
			identifier: info.identifier,
			name: info.metadata.name,
			group: info.metadata.modelGroup,
		})), [
			{ identifier: 'codex:@provider=vscode-proxy:gpt-5.6-sol', name: 'GPT-5.6 Sol', group: { id: 'copilot' } },
			{ identifier: 'codex:@provider=openai:gpt-5.6-sol', name: 'GPT-5.6 Sol', group: { id: 'chatgpt', sourceId: 'chatgptSubscription' } },
		]);
	});

	test('does not infer a trusted source from provider names', async () => {
		const provider = store.add(new AgentHostLanguageModelProvider('agent-host-codex', 'codex'));
		provider.updateModels([{ id: '@provider=openai:gpt-5.6-sol', provider: 'chatgpt', name: 'GPT-5.6 Sol' }]);

		const info = (await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None))[0];
		assert.deepStrictEqual(info.metadata.modelGroup, { id: 'chatgpt' });
	});

	test('groups Claude models by transport provider: Copilot-routed vs native Anthropic', async () => {
		const provider = store.add(new AgentHostLanguageModelProvider('agent-host-claude', 'claude'));
		// Per-session provider selection: the agent host's merged catalog keeps each
		// model's `provider` as the routing owner (`claude`) and carries the transport
		// (`copilot` for the Copilot-CAPI proxy, `anthropic` for the user's own Anthropic
		// account) in `_meta.modelGroupId`, qualifying the id the same way. The picker
		// buckets by that group token, so the same model offered by both transports
		// yields two distinct rows in two distinct groups — and, unlike Codex, native
		// Claude carries no `chatgptSubscription` source.
		provider.updateModels([
			{ id: '@provider=copilot:claude-opus-4.6', provider: 'claude', name: 'Claude Opus 4.6', _meta: { modelGroupId: 'copilot' } },
			{ id: '@provider=anthropic:claude-opus-4.6', provider: 'claude', name: 'Claude Opus 4.6', _meta: { modelGroupId: 'anthropic' } },
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		assert.deepStrictEqual(infos.map(info => ({
			identifier: info.identifier,
			name: info.metadata.name,
			group: info.metadata.modelGroup,
		})), [
			{ identifier: 'claude:@provider=copilot:claude-opus-4.6', name: 'Claude Opus 4.6', group: { id: 'copilot' } },
			{ identifier: 'claude:@provider=anthropic:claude-opus-4.6', name: 'Claude Opus 4.6', group: { id: 'anthropic' } },
		]);
	});

	test('gateway groups use the source name and show sign-in guidance after rejection', async () => {
		const provider = createProvider();
		const id = getByokModelSourceId('copilotcli', { vendor: MODEL_GATEWAY_VENDOR, group: 'example' });
		const models = [{ ...makeModel('gateway/model'), modelSourceId: id }];
		const source = { id, provider: 'copilotcli', displayName: 'Enterprise' };
		provider.updateModels(models, [{ ...source, state: { kind: ModelSourceStatus.Ready } }]);
		const [ready] = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		const label = languageModelSourcePresentationRegistry.get(ready.metadata.vendor, ready.metadata.modelGroup!.sourceId!)?.label;
		provider.updateModels(models, [{ ...source, state: { kind: ModelSourceStatus.AuthRequired, reason: ModelSourceAuthRequiredReason.Rejected } }]);
		const [rejected] = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		provider.updateModels([]);
		assert.deepStrictEqual([label, ready.metadata.warningText, rejected.metadata.warningText?.gateway, languageModelSourcePresentationRegistry.get(ready.metadata.vendor, id)], [
			'Enterprise', undefined, 'Run Chat: Manage Model Gateways to sign in again.', undefined,
		]);
	});

	test('a visible gateway model needs no extension model alias to satisfy signed-out chat', async () => {
		const provider = createProvider();
		const modelSourceId = getByokModelSourceId('copilotcli', { vendor: MODEL_GATEWAY_VENDOR, group: 'gateway' });
		provider.updateModels([{ ...makeModel('gateway/model'), modelSourceId }]);
		const [model] = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		const visible = (hidden: boolean) => hasVisibleByokModelsTargetingSessionType(upcastPartial<ILanguageModelsService>({
			getLanguageModelIds: () => [model.identifier],
			lookupLanguageModel: id => id === model.identifier ? model.metadata : undefined,
			isModelHidden: () => hidden,
		}), 'agent-host-copilotcli');
		assert.deepStrictEqual([visible(false), visible(true)], [true, false]);
	});

	test('carries the BYOK model identifier from _meta so the Manage Models toggle can be honoured', async () => {
		const provider = createProvider();
		// A grouped BYOK copy: the node agent host carried the original LM service identifier
		// (`<vendor>/<group>/<id>`) via _meta; the provider surfaces it verbatim.
		provider.updateModels([
			makeModel('openrouter/aion-labs/aion-3.0', { byokModelIdentifier: 'openrouter/OpenRouter 2/aion-labs/aion-3.0' }),
			// A groupless BYOK copy and a native model (no _meta) for contrast.
			makeModel('anthropic/claude-sonnet-4', { byokModelIdentifier: 'anthropic/claude-sonnet-4' }),
			makeModel('claude-haiku-4.5'),
		]);

		const infos = await provider.provideLanguageModelChatInfo(undefined, CancellationToken.None);
		const byName = Object.fromEntries(infos.map(m => [m.metadata.id, m.metadata]));

		// The carried identifier is surfaced on the metadata and returned by the accessor.
		assert.deepStrictEqual({
			grouped: {
				byokModelIdentifier: byName['openrouter/aion-labs/aion-3.0'].byokModelIdentifier,
				manageModelsId: ILanguageModelChatMetadata.getAgentHostByokManageModelsIdentifier(byName['openrouter/aion-labs/aion-3.0']),
			},
			groupless: {
				byokModelIdentifier: byName['anthropic/claude-sonnet-4'].byokModelIdentifier,
				manageModelsId: ILanguageModelChatMetadata.getAgentHostByokManageModelsIdentifier(byName['anthropic/claude-sonnet-4']),
			},
			native: {
				byokModelIdentifier: byName['claude-haiku-4.5'].byokModelIdentifier,
				manageModelsId: ILanguageModelChatMetadata.getAgentHostByokManageModelsIdentifier(byName['claude-haiku-4.5']),
			},
		}, {
			grouped: { byokModelIdentifier: 'openrouter/OpenRouter 2/aion-labs/aion-3.0', manageModelsId: 'openrouter/OpenRouter 2/aion-labs/aion-3.0' },
			groupless: { byokModelIdentifier: 'anthropic/claude-sonnet-4', manageModelsId: 'anthropic/claude-sonnet-4' },
			native: { byokModelIdentifier: undefined, manageModelsId: undefined },
		});
	});
});
