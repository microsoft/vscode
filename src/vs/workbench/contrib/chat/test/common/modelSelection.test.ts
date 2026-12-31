/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { TestConfigurationService, TestExperimentConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IConfigurationValue } from '../../../../../platform/configuration/common/configuration.js';
import { COPILOT_MODEL_DEFAULT_MODE_KEY, COPILOT_TOP_LEVEL_MODEL_KEY, ManagedSettingsData } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { ChatConfiguration } from '../../common/constants.js';
import { ILanguageModelChatMetadataAndIdentifier } from '../../common/languageModels.js';
import { getConfiguredModelDisplayName, getDefaultModelManagedDefaultDescription, getDefaultModelPolicyDescription, getDefaultModelPreference, getVisibleLanguageModelsForTarget, ModelSelectionReason, resolveConfiguredModel, resolveInitialModelSelection, resolveModelIdentifier, resolveModelIdentifierFromCatalog, resolveModelIdentifierFromLanguageModels } from '../../common/modelSelection.js';

function model(identifier: string, metadataId = identifier, family = identifier, version = '1.0'): ILanguageModelChatMetadataAndIdentifier {
	return {
		identifier,
		metadata: {
			extension: new ExtensionIdentifier('test.extension'),
			id: metadataId,
			name: identifier,
			vendor: 'test',
			version,
			family,
			maxInputTokens: 1,
			maxOutputTokens: 1,
			isDefaultForLocation: {},
		},
	};
}

const first = model('target:first', 'first', 'first');
const second = model('target:second', 'second', 'second');

suite('ModelSelection', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('explains an organization default by the model it selects, without mentioning a saved preference', () => {
		const nameModel = (value: string) => value === 'auto' ? 'Copilot Fusion' : undefined;
		assert.deepStrictEqual({
			unnamed: getDefaultModelPolicyDescription(' opus '),
			named: getDefaultModelPolicyDescription('auto', nameModel),
			unpublished: getDefaultModelPolicyDescription('opus', nameModel),
		}, {
			unnamed: 'Your organization sets "opus" as the default for new conversations. You can choose another model for each conversation.',
			named: 'Your organization sets "Copilot Fusion" as the default for new conversations. You can choose another model for each conversation.',
			unpublished: 'Your organization sets "opus" as the default for new conversations. You can choose another model for each conversation.',
		});
	});

	test('names a configured value by the model it selects in each harness, presenting Auto as Copilot Fusion', () => {
		const named = (base: ILanguageModelChatMetadataAndIdentifier, name: string, metadata: Partial<ILanguageModelChatMetadataAndIdentifier['metadata']> = {}): ILanguageModelChatMetadataAndIdentifier => {
			return { ...base, metadata: { ...base.metadata, name, ...metadata } };
		};
		const models = [
			named(model('general:auto', 'auto'), 'Auto'),
			named(model('host:auto', 'auto'), 'Copilot Fusion', { targetChatSessionType: 'host', autoModelFusion: true }),
			named(model('general:opus-4.5', 'claude-opus-4.5', 'opus', '4.5'), 'Claude Opus 4.5'),
			named(model('general:opus-4.6', 'claude-opus-4.6', 'opus', '4.6'), 'Claude Opus 4.6'),
			named(model('host:opus-4.6', 'claude-opus-4.6', 'opus', '4.6'), 'Claude Opus 4.6 (host)', { targetChatSessionType: 'host' }),
			named(model('host:sol', 'gpt-sol'), 'GPT Sol', { targetChatSessionType: 'host' }),
		];
		assert.deepStrictEqual(['auto', 'OPUS', 'claude-opus-4.5', 'gpt-sol', 'missing'].map(value => getConfiguredModelDisplayName(value, models)), [
			'Copilot Fusion', 'Claude Opus 4.6', 'Claude Opus 4.5', 'GPT Sol', undefined,
		]);
	});

	test('filters model targets and respects host-specific and underlying BYOK visibility', () => {
		const target = 'remote-host-copilot';
		const models = [
			{ id: 'visible', target },
			{ id: 'hidden', target },
			{ id: 'byok-visible', target, byokModelIdentifier: 'openrouter/visible' },
			{ id: 'byok-hidden-copy', target, byokModelIdentifier: 'openrouter/hidden-copy' },
			{ id: 'byok-hidden-source', target, byokModelIdentifier: 'openrouter/hidden-source' },
			{ id: 'other-target', target: 'remote-other-copilot' },
		].map(({ id, target, byokModelIdentifier }) => {
			const entry = model(`${target}:${id}`, id);
			return { ...entry, metadata: { ...entry.metadata, targetChatSessionType: target, byokModelIdentifier } };
		});
		const hidden = new Set([`${target}:hidden`, `${target}:byok-hidden-copy`, 'openrouter/hidden-source']);
		const languageModelsService = { isModelHidden: (identifier: string) => hidden.has(identifier) };
		const visible = getVisibleLanguageModelsForTarget(models, target, languageModelsService).map(model => model.metadata.id);
		hidden.clear();
		const unhidden = getVisibleLanguageModelsForTarget(models, target, languageModelsService).map(model => model.metadata.id);

		assert.deepStrictEqual({ visible, unhidden }, {
			visible: ['visible', 'byok-visible'],
			unhidden: ['visible', 'hidden', 'byok-visible', 'byok-hidden-copy', 'byok-hidden-source'],
		});
	});

	test('resolves identifier availability states', () => {
		assert.deepStrictEqual([
			resolveModelIdentifier([first], undefined, false),
			resolveModelIdentifier([first], first.identifier, false),
			resolveModelIdentifier([], first.identifier, false),
			resolveModelIdentifier([], first.identifier, true),
		], [
			{ kind: 'notRequested' },
			{ kind: 'available', model: first },
			{ kind: 'pending', identifier: first.identifier },
			{ kind: 'unavailable', identifier: first.identifier },
		]);
	});

	test('uses shared vendor readiness for empty and live catalogs', () => {
		const resolvedVendors = new Set(['copilot', 'ollama']);
		const liveVendors = new Set<string>();
		const vendorResolution = {
			hasLiveModels: (vendor: string) => liveVendors.has(vendor),
			hasResolved: (vendor: string) => resolvedVendors.has(vendor),
		};
		const emptyCopilot = resolveModelIdentifierFromCatalog([], 'copilot/remembered', vendorResolution);
		const emptyByok = resolveModelIdentifierFromCatalog([], 'ollama/remembered', vendorResolution);
		liveVendors.add('copilot');
		const liveCopilot = resolveModelIdentifierFromCatalog([], 'copilot/remembered', vendorResolution);

		assert.deepStrictEqual({ emptyCopilot, emptyByok, liveCopilot }, {
			emptyCopilot: { kind: 'pending', identifier: 'copilot/remembered' },
			emptyByok: { kind: 'unavailable', identifier: 'ollama/remembered' },
			liveCopilot: { kind: 'unavailable', identifier: 'copilot/remembered' },
		});
	});

	test('treats a resolved-but-empty agent-host vendor as still loading (pending)', () => {
		// Agent-host vendors publish their models asynchronously after the agent host connects, so —
		// like Copilot — an empty resolution during startup is transient (pending), not conclusive.
		// This is the root fix for the "restored agent-host session shows Auto" bug: without it the
		// absent model resolves as `unavailable`, and the restore gives up instead of waiting.
		const resolvedVendors = new Set(['agent-host-copilotcli', 'remote-abc-copilotcli']);
		const liveVendors = new Set<string>();
		const vendorResolution = {
			hasLiveModels: (vendor: string) => liveVendors.has(vendor),
			hasResolved: (vendor: string) => resolvedVendors.has(vendor),
		};
		const localDesired = 'agent-host-copilotcli:gpt-5.6-sol';
		const remoteDesired = 'remote-abc-copilotcli:gpt-5.6-sol';
		const emptyLocal = resolveModelIdentifierFromCatalog([], localDesired, vendorResolution);
		const emptyRemote = resolveModelIdentifierFromCatalog([], remoteDesired, vendorResolution);
		// Once the agent-host pool has published models (but not this one) the absence is conclusive.
		liveVendors.add('agent-host-copilotcli');
		const loadedWithout = resolveModelIdentifierFromCatalog([], localDesired, vendorResolution);

		assert.deepStrictEqual({ emptyLocal, emptyRemote, loadedWithout }, {
			emptyLocal: { kind: 'pending', identifier: localDesired },
			emptyRemote: { kind: 'pending', identifier: remoteDesired },
			loadedWithout: { kind: 'unavailable', identifier: localDesired },
		});
	});

	test('treats an agent-host pool of only bridged BYOK models as still loading (pending)', () => {
		// The agent host mirrors the workbench's BYOK models into its pool as soon as the bridge is
		// up, but its own catalog only arrives once it has connected and authenticated. That first
		// wave must not make the vendor look live, or a restored session's model resolves as
		// `unavailable` and the restore falls back to an arbitrary bridged model.
		const sessionType = 'agent-host-copilotcli';
		const hostModel = (identifier: string, byokModelIdentifier?: string): ILanguageModelChatMetadataAndIdentifier => {
			const base = model(identifier);
			return { ...base, metadata: { ...base.metadata, vendor: sessionType, byokModelIdentifier } };
		};
		const desired = hostModel('agent-host-copilotcli:gpt-5.6-sol');
		const bridged = hostModel('agent-host-copilotcli:openrouter/ai21/jamba-large-1.7', 'openrouter/OpenRouter/ai21/jamba-large-1.7');
		const languageModelsService = { hasResolvedVendor: () => true };
		const resolve = (allModels: ILanguageModelChatMetadataAndIdentifier[]) =>
			resolveModelIdentifierFromLanguageModels(allModels, desired.identifier, languageModelsService, allModels);

		assert.deepStrictEqual({
			bridgedOnly: resolve([bridged]),
			ownModelsPublished: resolve([bridged, desired]),
			ownModelsPublishedWithout: resolve([bridged, hostModel('agent-host-copilotcli:auto')]),
		}, {
			bridgedOnly: { kind: 'pending', identifier: desired.identifier },
			ownModelsPublished: { kind: 'available', model: desired },
			ownModelsPublishedWithout: { kind: 'unavailable', identifier: desired.identifier },
		});
	});

	test('shares configured, desired, pending, then fallback precedence', () => {
		assert.deepStrictEqual([
			resolveInitialModelSelection({ configuredModel: second, desiredModelResolution: { kind: 'available', model: first }, desiredReason: ModelSelectionReason.Remembered, fallbackModel: first, fallbackReason: ModelSelectionReason.FirstAvailable }),
			resolveInitialModelSelection({ configuredModel: undefined, desiredModelResolution: { kind: 'available', model: second }, desiredReason: ModelSelectionReason.Remembered, fallbackModel: first, fallbackReason: ModelSelectionReason.FirstAvailable }),
			resolveInitialModelSelection({ configuredModel: undefined, desiredModelResolution: { kind: 'pending', identifier: second.identifier }, desiredReason: ModelSelectionReason.Remembered, fallbackModel: first, fallbackReason: ModelSelectionReason.FirstAvailable }),
			resolveInitialModelSelection({ configuredModel: undefined, desiredModelResolution: { kind: 'unavailable', identifier: second.identifier }, desiredReason: ModelSelectionReason.Remembered, fallbackModel: first, fallbackReason: ModelSelectionReason.FirstAvailable }),
		], [
			{ kind: 'apply', model: second, reason: ModelSelectionReason.ConfiguredDefault },
			{ kind: 'apply', model: second, reason: ModelSelectionReason.Remembered },
			{ kind: 'pending', selection: { reference: second.identifier } },
			{ kind: 'apply', model: first, reason: ModelSelectionReason.FirstAvailable },
		]);
	});

	test('resolves configured model ids, families, and auto', () => {
		const auto = model('target:auto', 'auto');
		const opus45 = model('target:opus-4.5', 'claude-opus-4.5', 'opus', '4.5');
		const opus46 = model('target:opus-4.6', 'claude-opus-4.6', 'opus', '4.6');
		const opus410 = model('target:opus-4.10', 'claude-opus-4.10', 'opus', '4.10');
		const opusAlias = model('target:opus', 'opus', 'opus');

		assert.deepStrictEqual([
			resolveConfiguredModel(undefined, [auto]),
			resolveConfiguredModel('auto', [opus45, auto])?.identifier,
			resolveConfiguredModel('CLAUDE-OPUS-4.6', [opus45, opus46])?.identifier,
			resolveConfiguredModel('opus', [opus45, opus46, opus410])?.identifier,
			resolveConfiguredModel('opus', [opus410, opusAlias])?.identifier,
			resolveConfiguredModel('missing', [opus45]),
		], [
			undefined,
			auto.identifier,
			opus46.identifier,
			opus410.identifier,
			opusAlias.identifier,
			undefined,
		]);
	});

	test('lets a saved user default outrank the organization model unless it is enforced', () => {
		const organization = { [COPILOT_TOP_LEVEL_MODEL_KEY]: 'org' };
		const soft = { ...organization, [COPILOT_MODEL_DEFAULT_MODE_KEY]: 'soft' };
		const lastUsed = { ...organization, [COPILOT_MODEL_DEFAULT_MODE_KEY]: 'last-used' };
		const preference = (managedSettings: ManagedSettingsData, assigned: Record<string, unknown>, user: Record<string, unknown> = {}) =>
			getDefaultModelPreference(new TestExperimentConfigurationService(assigned, user), managedSettings);
		assert.deepStrictEqual({
			softWithSaved: preference(soft, {}, { [ChatConfiguration.DefaultModel]: ' personal ' }),
			// Only user settings hold a personal default, not an experiment-assigned one.
			softWithAssigned: preference(soft, { [ChatConfiguration.DefaultModel]: 'auto' }),
			lastUsedWithSaved: preference(lastUsed, {}, { [ChatConfiguration.DefaultModel]: 'personal' }),
			lastUsedWithAssigned: preference(lastUsed, { [ChatConfiguration.DefaultModel]: 'auto' }),
			// Settings files are not validated, so a value of another type is unset rather than read.
			softWithInvalidSaved: preference(soft, {}, { [ChatConfiguration.DefaultModel]: false }),
			invalidWithoutOrganization: preference({}, {}, { [ChatConfiguration.DefaultModel]: 42 }),
			// The mode alone changes nothing.
			lastUsedWithoutOrganization: preference({ [COPILOT_MODEL_DEFAULT_MODE_KEY]: 'last-used' }, {}, { [ChatConfiguration.DefaultModel]: 'personal' }),
			// Stands in for the policy-forced organization model.
			enforced: preference(organization, { [ChatConfiguration.DefaultModel]: 'org' }),
			// A system policy locks the setting whatever the managed mode says.
			systemPolicy: getDefaultModelPreference(new class extends TestConfigurationService {
				override inspect<T>(key: string): IConfigurationValue<T> {
					return { ...super.inspect<T>(key), policyValue: super.getValue<T>(key) };
				}
			}({ [ChatConfiguration.DefaultModel]: 'system' }), lastUsed),
		}, {
			softWithSaved: { personal: 'personal', configured: 'org', organizationFallback: undefined },
			softWithAssigned: { personal: undefined, configured: 'org', organizationFallback: undefined },
			lastUsedWithSaved: { personal: 'personal', configured: undefined, organizationFallback: 'org' },
			lastUsedWithAssigned: { personal: undefined, configured: undefined, organizationFallback: 'org' },
			softWithInvalidSaved: { personal: undefined, configured: 'org', organizationFallback: undefined },
			invalidWithoutOrganization: { personal: undefined, configured: undefined, organizationFallback: undefined },
			lastUsedWithoutOrganization: { personal: undefined, configured: 'personal', organizationFallback: undefined },
			enforced: { personal: undefined, configured: 'org', organizationFallback: undefined },
			systemPolicy: { personal: undefined, configured: 'system', organizationFallback: undefined },
		});
	});

	test('describes an organization default for Settings only when the user can override it', () => {
		const describe = (mode?: string) => getDefaultModelManagedDefaultDescription({ [COPILOT_TOP_LEVEL_MODEL_KEY]: 'opus', ...(mode ? { [COPILOT_MODEL_DEFAULT_MODE_KEY]: mode } : {}) });
		assert.deepStrictEqual({
			enforced: describe(),
			soft: describe('soft'),
			lastUsed: describe('last-used'),
			named: getDefaultModelManagedDefaultDescription({ [COPILOT_TOP_LEVEL_MODEL_KEY]: 'opus', [COPILOT_MODEL_DEFAULT_MODE_KEY]: 'soft' }, value => value === 'opus' ? 'Claude Opus 5.5' : undefined),
			withoutOrganization: getDefaultModelManagedDefaultDescription({ [COPILOT_MODEL_DEFAULT_MODE_KEY]: 'soft' }),
		}, {
			enforced: undefined,
			soft: 'Your organization sets "opus" as the default for new chats. If you set a model here, new chats start on it instead.',
			lastUsed: 'Your organization sets "opus" as the default for new chats. If you set a model here, new chats start on it instead. Otherwise, they start on the model you last chose, if you have one.',
			named: 'Your organization sets "Claude Opus 5.5" as the default for new chats. If you set a model here, new chats start on it instead.',
			withoutOrganization: undefined,
		});
	});
});
