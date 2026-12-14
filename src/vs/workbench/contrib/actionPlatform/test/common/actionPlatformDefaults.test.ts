/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { gitSupportsWorktrees, ICliDetection, parseCliVersion, parseGitVersion } from '../../../../../platform/actionPlatformRequest/common/actionPlatformAgentProcess.js';
import { ActionPlatformTaskSettings, isOwnedSetting, RECOMMENDED_SETTINGS, resetToRecommended, resolveDefaults, setupChecks } from '../../common/actionPlatformDefaults.js';

const read = (overrides: Partial<Record<ActionPlatformTaskSettings, unknown>> = {}) => (key: ActionPlatformTaskSettings) => Object.prototype.hasOwnProperty.call(overrides, key) ? overrides[key] : RECOMMENDED_SETTINGS[key];
const cli = (id: ICliDetection['id'], installed: boolean): ICliDetection => ({ id, installed, version: installed ? '1.0.0' : undefined });

suite('ActionPlatform defaults', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('provider resolution with no CLI, one CLI and all CLIs', () => {
		assert.deepStrictEqual([
			resolveDefaults(read(), []).provider,
			resolveDefaults(read(), [cli('claude', false), cli('gemini', true)]).provider,
			resolveDefaults(read(), [cli('copilot', true), cli('codex', true), cli('claude', true), cli('gemini', true)]).provider,
			resolveDefaults(read({ [ActionPlatformTaskSettings.DefaultProvider]: 'codex' }), [cli('claude', true), cli('codex', true)]).provider,
			resolveDefaults(read({ [ActionPlatformTaskSettings.DefaultProvider]: 'codex' }), [cli('claude', true), cli('codex', false)]).provider,
		], [undefined, 'gemini', 'claude', 'codex', 'claude']);
	});

	test('values are clamped and models filtered', () => {
		const defaults = resolveDefaults(read({
			[ActionPlatformTaskSettings.MaxParallel]: 99,
			[ActionPlatformTaskSettings.MaxRetries]: -1,
			[ActionPlatformTaskSettings.Models]: { claude: 'sonnet', other: 'x', codex: 3 },
			[ActionPlatformTaskSettings.PermissionPolicy]: 'bogus',
		}), []);

		assert.deepStrictEqual([defaults.maxParallel, defaults.maxRetries, defaults.models, defaults.permissionPolicy, defaults.baseBranch], [16, 0, { claude: 'sonnet' }, 'recommended', 'develop']);
	});

	test('autonomous turns on permissions, quality, review and deploy', () => {
		const pick = (defaults: ReturnType<typeof resolveDefaults>) => [defaults.permissionPolicy, defaults.qualityChecks, defaults.autoReview, defaults.autoDeploy];

		assert.deepStrictEqual([
			pick(resolveDefaults(read({ [ActionPlatformTaskSettings.AutoReview]: false, [ActionPlatformTaskSettings.QualityChecks]: false }), [])),
			pick(resolveDefaults(read({ [ActionPlatformTaskSettings.Autonomous]: true, [ActionPlatformTaskSettings.AutoReview]: false, [ActionPlatformTaskSettings.QualityChecks]: false }), [])),
		], [
			['recommended', false, false, false],
			['allowAll', true, true, true],
		]);
	});

	test('reset only touches agents and tasks keys', () => {
		const keys = resetToRecommended().map(([key]) => key);

		assert.ok(keys.every(isOwnedSetting));
		assert.deepStrictEqual([keys.includes(ActionPlatformTaskSettings.BaseBranch), keys.includes(ActionPlatformTaskSettings.AppRefreshInterval), keys.includes(ActionPlatformTaskSettings.OutputRetentionDays)], [true, false, false]);
	});

	test('git and CLI version parsing', () => {
		assert.deepStrictEqual([
			parseGitVersion('git version 2.39.3 (Apple Git-146)'),
			parseGitVersion('nope'),
			gitSupportsWorktrees('git version 2.17.0'),
			gitSupportsWorktrees('git version 2.16.9'),
			gitSupportsWorktrees(undefined),
			parseCliVersion('2.0.14 (Claude Code)'),
			parseCliVersion('codex-cli 0.46.0'),
		], [[2, 39, 3], undefined, true, false, false, '2.0.14', '0.46.0']);
	});

	test('setup checks', () => {
		const texts = new Proxy({}, { get: (_target, name) => (...args: unknown[]) => `${String(name)}(${args.join('|')})` }) as Parameters<typeof setupChecks>[1];

		assert.deepStrictEqual(setupChecks({ signedIn: true, scopes: ['read'], root: '/r', clonedApps: 0, tools: { clis: [cli('claude', true)], git: 'git version 2.40.0' } }, texts).map(check => `${check.id}:${check.status}`), [
			'signedIn:warn', 'workspace:warn', 'agents:pass', 'mcp:warn', 'git:pass'
		]);
	});
});
