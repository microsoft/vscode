/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../../../../base/common/codicons.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../../base/test/common/utils.js';
import { getCompactModelPickerIcon, getModelPickerIcon, getModelProviderIcon, getModelProviderLogo } from '../../../../../browser/widget/input/modelPicker/modelProviderIcons.js';
import { ILanguageModelChatMetadata, ILanguageModelChatMetadataAndIdentifier } from '../../../../../common/languageModels.js';

function createModel(id: string, name: string, vendor = 'copilot', metadata?: Partial<ILanguageModelChatMetadata>): ILanguageModelChatMetadataAndIdentifier {
	return {
		identifier: `${vendor}-${id}`,
		metadata: {
			id,
			name,
			vendor,
			version: id,
			family: vendor,
			maxInputTokens: 128000,
			maxOutputTokens: 4096,
			isDefaultForLocation: {},
			...metadata,
		} as ILanguageModelChatMetadata,
	};
}

suite('ModelProviderIcons', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('uses provider-specific icons', () => {
		assert.deepStrictEqual([
			getModelProviderIcon(createModel('gpt-5.6-terra', 'GPT-5.6 Terra')).id,
			getModelProviderIcon(createModel('claude-sonnet-5', 'Claude Sonnet 5')).id,
			getModelProviderIcon(createModel('gemini-3.1-pro', 'Gemini 3.1 Pro')).id,
			getModelProviderIcon(createModel('kimi-k2.5', 'Kimi K2.5')).id,
			getModelProviderIcon(createModel('grok-4.5', 'Grok 4.5')).id,
			getModelProviderIcon(createModel('grok-code-fast-1', 'Grok Code Fast 1', 'agent-host-copilot')).id,
			getModelProviderIcon(createModel('grok-4', 'Grok 4', 'xai', { isBYOK: true })).id,
			getModelProviderIcon(createModel('mai-ds-r1', 'MAI-DS-R1')).id,
			getModelProviderIcon(createModel('deepseek-v4-pro', 'DeepSeek V4 Pro')).id,
			getModelProviderIcon(createModel('auto', 'Auto')).id,
			getModelProviderIcon(createModel('auto', 'Auto', 'anthropic')).id,
			getModelProviderIcon(createModel('hydrafusion', 'HydraFusion', 'agent-host-copilot', { modelGroup: { id: 'copilotcli' } })).id,
			getModelProviderIcon(createModel('custom', 'Custom Model', 'third-party')).id,
			getModelProviderIcon(createModel('claude-sonnet-5', 'Claude Sonnet 5', 'anthropic', { isBYOK: true })).id,
			getModelProviderIcon(createModel('gemini-3.1-pro', 'Gemini 3.1 Pro', 'google', { isBYOK: true })).id,
			getModelProviderIcon(createModel('auto', 'Auto', 'openai', { isBYOK: true })).id,
		], [
			'chat-model-provider-openai',
			'chat-model-provider-claude',
			'chat-model-provider-gemini',
			'chat-model-provider-kimi',
			'chat-model-provider-xai',
			'chat-model-provider-xai',
			'chat-model-provider-xai',
			'chat-model-provider-microsoft',
			'chat-model-provider-generic',
			'chat-model-provider-copilot',
			'chat-model-provider-copilot',
			'chat-model-provider-copilot',
			'chat-model-provider-generic',
			'chat-model-provider-generic',
			'chat-model-provider-generic',
			'chat-model-provider-generic',
		]);
	});

	test('resolves the provider logo of a model reported by name', () => {
		const registered = createModel('claude-fable-5.2', 'Fable 5.2', 'agent-host-copilotcli');
		const byok = createModel('claude-sonnet-5', 'Claude Sonnet 5', 'anthropic', { isBYOK: true });
		// A remote host whose name holds a provider's name. An agent host registers a model with its id as the family.
		const onNamedHost = createModel('gpt-5.4', 'GPT-5.4', 'remote-claude-dev-copilotcli', { family: 'gpt-5.4', targetChatSessionType: 'remote-claude-dev-copilotcli' });

		assert.deepStrictEqual([
			getModelProviderLogo('Fable 5.2', registered.identifier, registered.metadata)?.id,
			getModelProviderLogo('Claude Sonnet 5', byok.identifier, byok.metadata)?.id,
			getModelProviderLogo('Fable 5.2', 'agent-host-copilotcli:claude-fable-5.2', undefined)?.id,
			getModelProviderLogo('MAI-DS-R1', undefined, undefined)?.id,
			getModelProviderLogo('DeepSeek V4 Pro', 'agent-host-copilotcli:deepseek-v4-pro', undefined)?.id,
			getModelProviderLogo('Copilot Fusion', 'agent-host-copilotcli:fusion', undefined)?.id,
			getModelProviderLogo('GPT-5.4', onNamedHost.identifier, onNamedHost.metadata)?.id,
			getModelProviderLogo('GPT-5.4', 'remote-claude-dev-copilotcli:gpt-5.4', undefined)?.id,
		], [
			'chat-model-provider-claude',
			undefined,
			'chat-model-provider-claude',
			'chat-model-provider-microsoft',
			undefined,
			'chat-model-provider-copilot',
			'chat-model-provider-openai',
			'chat-model-provider-openai',
		]);
	});

	test('status icon wins, warning and info text keep the provider icon', () => {
		const model = createModel('gpt-5.6-terra', 'GPT-5.6 Terra');
		const modelWithStatusIcon = { ...model, metadata: { ...model.metadata, statusIcon: Codicon.info } };
		const modelWithWarningText = { ...model, metadata: { ...model.metadata, warningText: { degradation: 'Degraded' } } };
		const modelWithInfoText = { ...model, metadata: { ...model.metadata, infoText: { model_relocated: 'Now served from a new region.' } } };

		assert.deepStrictEqual([
			getModelPickerIcon(modelWithStatusIcon).id,
			getModelPickerIcon(modelWithWarningText).id,
			getModelPickerIcon(modelWithInfoText).id,
		], [
			Codicon.info.id,
			getModelProviderIcon(model).id,
			getModelProviderIcon(model).id,
		]);
	});

	test('uses compact variants in the picker trigger', () => {
		const genericModel = createModel('custom', 'Custom Model', 'third-party');
		const modelWithWarning = createModel('custom', 'Custom Model', 'third-party', { statusIcon: Codicon.warning });
		const modelWithInfo = createModel('custom', 'Custom Model', 'third-party', { statusIcon: Codicon.info });

		assert.deepStrictEqual([
			getCompactModelPickerIcon(genericModel).id,
			getCompactModelPickerIcon(modelWithWarning).id,
			getCompactModelPickerIcon(modelWithInfo).id,
		], [
			'chat-model-provider-generic-compact',
			Codicon.warningCompact.id,
			Codicon.info.id,
		]);
	});

	test('a model router uses the router icon, whatever its name, unless it has a status icon', () => {
		const router = createModel('model-router:claude', 'Claude Router', 'agent-host-copilot', { modelRouterRoutes: [{ model: 'opus' }] });
		const routerWithWarning = createModel('model-router:broken', 'Broken', 'agent-host-copilot', { modelRouterRoutes: [], statusIcon: Codicon.warning });

		assert.deepStrictEqual([
			getModelProviderIcon(router).id,
			getCompactModelPickerIcon(router).id,
			getCompactModelPickerIcon(routerWithWarning).id,
		], [
			'chat-model-router',
			'chat-model-router',
			Codicon.warningCompact.id,
		]);
	});
});
