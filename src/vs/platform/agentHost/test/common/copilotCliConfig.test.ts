/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CopilotCliConfigKey, copilotCliConfigSchema, normalizeBackgroundCompactionThreshold, normalizeCopilotPolicyHelperConfig, normalizeCopilotPolicyHelperFailureMode, normalizeModelFamilyAlias, normalizeSkillCharBudget, resolveModelCapabilityOverrideField, toBackgroundCompactionRatio, type CopilotCliModelCapabilityOverrides } from '../../common/copilotCliConfig.js';
import { reasoningEffortLevels } from '../../common/reasoningEffort.js';

suite('copilotCliConfig', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('M365 rollout is a default-off boolean root setting', () => {
		const property = copilotCliConfigSchema.toProtocol().properties[CopilotCliConfigKey.M365Enabled];
		assert.deepStrictEqual({
			key: CopilotCliConfigKey.M365Enabled,
			type: property.type,
			default: property.default,
			valid: [true, false, 'true', 1, null, undefined].map(value => copilotCliConfigSchema.validate(CopilotCliConfigKey.M365Enabled, value)),
		}, {
			key: 'm365Enabled',
			type: 'boolean',
			default: false,
			valid: [true, true, false, false, false, false],
		});
	});

	test('image watermark is an independent default-off preference', () => {
		const watermark = copilotCliConfigSchema.toProtocol().properties.imageGenerationWatermark;
		assert.deepStrictEqual({
			type: watermark?.type,
			default: watermark?.default,
			title: watermark?.title,
		}, {
			type: 'boolean',
			default: false,
			title: 'Image Watermark',
		});
	});

	test('normalizeModelFamilyAlias accepts plausible model ids and rejects non-ids', () => {
		assert.deepStrictEqual(
			['claude-opus-4.8', 'openai/gpt-5', '', ' padded ', 'has\u0000nul', 'x'.repeat(129)].map(normalizeModelFamilyAlias),
			['claude-opus-4.8', 'openai/gpt-5', undefined, undefined, undefined, undefined]
		);
	});

	test('normalizeSkillCharBudget floors valid values and defaults invalid values', () => {
		assert.deepStrictEqual(
			[15_000.9, 1, 0.5, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, undefined].map(normalizeSkillCharBudget),
			[15_000, 1, 30_000, 30_000, 30_000, 30_000, 30_000, 30_000]
		);
	});

	test('normalizeBackgroundCompactionThreshold keeps ratios and absolute token counts', () => {
		assert.deepStrictEqual(
			[0.3, 0.8, 1, 0, -0.5, 1.5, 60_000, 100, 99, Number.NaN, Number.POSITIVE_INFINITY, '0.8', null, undefined].map(normalizeBackgroundCompactionThreshold),
			[0.3, 0.8, 1, undefined, undefined, undefined, 60_000, 100, undefined, undefined, undefined, undefined, undefined, undefined]
		);
	});

	test('toBackgroundCompactionRatio passes ratios and resolves absolute counts against the window', () => {
		assert.deepStrictEqual(
			[
				toBackgroundCompactionRatio(0.3, 200_000),
				toBackgroundCompactionRatio(1, 200_000),
				toBackgroundCompactionRatio(60_000, 200_000),
				toBackgroundCompactionRatio(200_000, 200_000),
				toBackgroundCompactionRatio(300_000, 200_000),
				toBackgroundCompactionRatio(60_000, undefined),
				toBackgroundCompactionRatio(undefined, 200_000),
			],
			[0.3, 1, 0.3, 1, 1, undefined, undefined]
		);
	});

	test('normalizes policy helper settings and clears absent or malformed values', () => {
		assert.deepStrictEqual([
			{ path: 'C:\\Agency\\policy-helper.exe' },
			{ args: ['--mode', 'copilot'], path: 'C:\\Agency\\policy-helper.exe' },
			undefined,
			null,
			{},
			{ path: '' },
			{ path: '   ' },
			{ path: 42 },
			{ path: 'helper', args: '--invalid' },
			{ path: 'helper', args: [42] },
		].map(normalizeCopilotPolicyHelperConfig), [
			{ path: 'C:\\Agency\\policy-helper.exe', args: [] },
			{ path: 'C:\\Agency\\policy-helper.exe', args: ['--mode', 'copilot'] },
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
		]);
	});

	test('policy helper root schema accepts only objects with a path and string arguments', () => {
		assert.deepStrictEqual([
			null, undefined, {}, [], { path: '' }, { path: 'helper' }, { path: 'helper', args: [] },
			{ path: 'helper', args: ['--mode'] }, { path: 'helper', args: [1] }, { path: 1 },
		].map(value => copilotCliConfigSchema.validate(CopilotCliConfigKey.PolicyHelper, value)), [
			false, false, false, false, true, true, true, true, false, false,
		]);
	});

	test('preserves bounded integer policy helper timeouts without supplying a runtime default', () => {
		assert.deepStrictEqual([
			undefined, 1, 5000, 30_000, 0, -1, 30_001, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '30000', null,
		].map(timeoutMs => normalizeCopilotPolicyHelperConfig({ path: 'helper', timeoutMs })), [
			{ path: 'helper', args: [] },
			{ path: 'helper', args: [], timeoutMs: 1 },
			{ path: 'helper', args: [], timeoutMs: 5000 },
			{ path: 'helper', args: [], timeoutMs: 30_000 },
			undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
		]);
	});

	test('accepts only exact policy helper failure modes and a serializable root reset', () => {
		const values = [undefined, null, '', 'ignore', 'failClosed', 'failclosed', ' failClosed ', true, {}];
		assert.deepStrictEqual({
			normalized: values.map(normalizeCopilotPolicyHelperFailureMode),
			valid: values.map(value => copilotCliConfigSchema.validate(CopilotCliConfigKey.PolicyHelperFailureMode, value)),
		}, {
			normalized: [undefined, undefined, undefined, 'ignore', 'failClosed', undefined, undefined, undefined, undefined],
			valid: [false, false, true, true, true, false, false, false, false],
		});
	});

	test('skill character budget schema defaults to 30000', () => {
		assert.strictEqual(copilotCliConfigSchema.definition[CopilotCliConfigKey.SkillCharBudget].protocol.default, 30_000);
	});

	test('per-model reasoning effort schema uses the canonical effort levels', () => {
		const overrideSchema = copilotCliConfigSchema.definition[CopilotCliConfigKey.ModelCapabilityOverrides].protocol;
		assert.deepStrictEqual(
			overrideSchema.additionalProperties?.properties?.reasoningEffort?.enum,
			[...reasoningEffortLevels]
		);
	});

	test('resolveModelCapabilityOverrideField prefers a usable specific value, then the wildcard', () => {
		const isString = (value: unknown): value is string => typeof value === 'string';
		const overrides: CopilotCliModelCapabilityOverrides = {
			'*': { family: 'gpt-5', reasoningEffort: 'medium', promptOverrideString: 'systemPrompt: wildcard prompt' },
			'preview-model-x': { family: 'claude-opus-4.8', promptOverrideFile: '/prompts/specific.yaml' },
			'bad-model': { family: 42 as never },
		};
		const invalid: unknown[] = [];
		assert.deepStrictEqual(
			[
				// specific wins over the wildcard
				resolveModelCapabilityOverrideField(overrides, 'preview-model-x', 'family', isString),
				// unset specific field falls back to the wildcard
				resolveModelCapabilityOverrideField(overrides, 'preview-model-x', 'reasoningEffort', isString),
				// prompt overrides use the same specific-then-wildcard field resolution
				resolveModelCapabilityOverrideField(overrides, 'preview-model-x', 'promptOverrideString', isString),
				resolveModelCapabilityOverrideField(overrides, 'preview-model-x', 'promptOverrideFile', isString),
				// an invalid specific value falls through instead of masking the wildcard
				resolveModelCapabilityOverrideField(overrides, 'bad-model', 'family', isString, value => invalid.push(value)),
				// no model id (server-side "Auto"): only the wildcard can match
				resolveModelCapabilityOverrideField(overrides, undefined, 'family', isString),
				// no matching entry / no overrides / malformed entries
				resolveModelCapabilityOverrideField({ 'preview-model-x': { family: 'claude-opus-4.8' } }, 'other-model', 'family', isString),
				resolveModelCapabilityOverrideField(undefined, 'preview-model-x', 'family', isString),
				resolveModelCapabilityOverrideField({ 'preview-model-x': 'oops' as never, '*': 42 as never }, 'preview-model-x', 'family', isString),
				invalid,
			],
			['claude-opus-4.8', 'medium', 'systemPrompt: wildcard prompt', '/prompts/specific.yaml', 'gpt-5', 'gpt-5', undefined, undefined, undefined, [42]]
		);
	});

});
