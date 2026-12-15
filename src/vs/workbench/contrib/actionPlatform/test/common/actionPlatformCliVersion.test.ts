/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	cliFeaturesEnabled,
	cliInstallSteps,
	compareSemver,
	ICliCandidates,
	parseSemver,
	resolveCliSource,
	satisfiesRange,
	Semver,
	venvCliPath,
} from '../../../../../platform/actionPlatformRequest/common/actionPlatformCliVersion.js';
import product from '../../../../../platform/product/common/product.js';

suite('ActionPlatform CLI version', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const pin = { pinned: '0.87.1', range: '>=0.87.0 <0.88.0' };

	test('parses and compares versions', () => {
		const order = ['0.87.0-rc.1', '0.87.0', 'v0.87.1', '0.88', '1.0.0'].map(value => parseSemver(value) as Semver);

		assert.deepStrictEqual({
			parsed: [parseSemver('0.87.1'), parseSemver('0.87'), parseSemver('nope'), parseSemver(undefined)],
			sorted: order.every((value, index) => index === 0 || compareSemver(order[index - 1], value) < 0),
		}, {
			parsed: [[0, 87, 1, ''], [0, 87, 0, ''], undefined, undefined],
			sorted: true,
		});
	});

	test('checks a range', () => {
		const versions = ['0.86.9', '0.87.0', '0.87.5', '0.88.0', '0.88.0-rc.1', 'garbage'];

		assert.deepStrictEqual(versions.map(version => satisfiesRange(version, pin.range)), [false, true, true, false, false, false]);
		assert.deepStrictEqual([satisfiesRange('1.0.0', ''), satisfiesRange('1.0.0', '=1.0.0'), satisfiesRange('1.0.0', '>x')], [false, true, false]);
	});

	test('resolves the CLI source in order', () => {
		const resolve = (candidates: Partial<ICliCandidates>) => {
			const resolution = resolveCliSource({ pin, install: 'idle', ...candidates });

			return [resolution.source, resolution.reason, resolution.degraded, resolution.path, cliFeaturesEnabled(resolution)];
		};

		assert.deepStrictEqual([
			resolve({ pinned: { path: '/p', version: '0.87.1' }, onPath: { path: '/u', version: '0.87.0' } }),
			resolve({ pinned: { path: '/p', version: '0.87.0' }, onPath: { path: '/u', version: '0.87.4' } }),
			resolve({ onPath: { path: '/u', version: '0.90.0' } }),
			resolve({ onPath: { path: '/u' } }),
			resolve({ pin: undefined, onPath: { path: '/u', version: '0.10.0' } }),
			resolve({ install: 'installing' }),
		], [
			['pinned', 'pinned', false, '/p', true],
			['path', 'inRange', false, '/u', true],
			['path', 'outOfRange', true, '/u', false],
			['path', 'unknownVersion', true, '/u', false],
			['path', 'noPin', false, '/u', true],
			['none', 'missing', true, undefined, false],
		]);
	});

	test('builds the install steps for uv and python', () => {
		assert.deepStrictEqual({
			uv: cliInstallSteps({ uv: 'uv', python: 'python3' }, '/v', '/v/bin/python', '0.87.1'),
			python: cliInstallSteps({ python: 'python3' }, '/v', '/v/bin/python', '0.87.1'),
			none: cliInstallSteps({}, '/v', '/v/bin/python', '0.87.1'),
			paths: [venvCliPath(false), venvCliPath(true)],
		}, {
			uv: [['uv', 'venv', '--quiet', '/v'], ['uv', 'pip', 'install', '--quiet', '--python', '/v/bin/python', 'action-platform==0.87.1']],
			python: [['python3', '-m', 'venv', '/v'], ['/v/bin/python', '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', 'action-platform==0.87.1']],
			none: undefined,
			paths: [['bin', 'action-platform'], ['Scripts', 'action-platform.exe']],
		});
	});

	test('product.json pins a version inside its own range', () => {
		const configured = product.actionPlatformCli;

		assert.ok(configured);
		assert.strictEqual(satisfiesRange(configured.pinned, configured.range), true);
	});
});
