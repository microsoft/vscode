/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { cliCredentialsFromEnv, cliHome, looksLikeApiToken, parseCliCredentialsFile, parseTokenScope } from '../../common/actionPlatformCli.js';
import { isWindowsScript, windowsScriptCommandLine } from '../../common/actionPlatformAgentProcess.js';
import { isAllowedActionPlatformUrl } from '../../common/actionPlatformRequest.js';

suite('ActionPlatform CLI credentials', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('parses scopes like the CLI', () => {
		assert.deepStrictEqual(
			[parseTokenScope('admin,write'), parseTokenScope('release  read read'), parseTokenScope('')],
			[['read', 'write', 'admin'], ['read', 'release'], ['read']]
		);
		assert.throws(() => parseTokenScope('read,owner'), /Unknown scope: owner/);
	});

	test('names the config directory and keyring entry per profile', () => {
		assert.deepStrictEqual([
			cliHome({}, '/home/dev'),
			cliHome({ AP_PROFILE: 'work' }, '/home/dev'),
			cliHome({ AP_HOME: '/opt/ap/' }, '/home/dev'),
			cliHome({ XDG_CONFIG_HOME: '/home/dev/.config', AP_PROFILE: 'ci' }, '/home/dev'),
			cliHome({ AP_PROFILE: 'plugins' }, '/home/dev'),
			cliHome({ AP_PROFILE: '../x' }, '/home/dev'),
		], [
			'/home/dev/.action-platform',
			'/home/dev/.action-platform/work',
			'/opt/ap/action-platform',
			'/home/dev/.config/action-platform/ci',
			undefined,
			undefined,
		]);
	});

	test('reads credentials.json and the environment', () => {
		const entry = '/home/dev/.action-platform';

		assert.deepStrictEqual([
			parseCliCredentialsFile('{"server":"https://cloud.example.io","scope":"read write","token":"a.b.c"}', entry),
			parseCliCredentialsFile('{"server":"https://cloud.example.io","scope":"read"}', entry),
			parseCliCredentialsFile('{"scope":"read"}', entry),
			parseCliCredentialsFile('not json', entry),
			cliCredentialsFromEnv({ AP_SERVER: 'https://env.example.io', AP_TOKEN: 'x.y.z' }, entry),
			cliCredentialsFromEnv({ AP_SERVER: 'https://env.example.io', AP_TOKEN: 'x.y.z', AP_PROFILE: 'work' }, entry),
		], [
			{ source: 'file', server: 'https://cloud.example.io', scope: 'read write', token: 'a.b.c', entry },
			{ source: 'keyring', server: 'https://cloud.example.io', scope: 'read', entry },
			undefined,
			undefined,
			{ source: 'env', server: 'https://env.example.io', scope: '', token: 'x.y.z', entry },
			undefined,
		]);
	});

	test('checks token shape and allowed urls', () => {
		assert.deepStrictEqual([
			looksLikeApiToken(' a.b.c '),
			looksLikeApiToken('abc'),
			isAllowedActionPlatformUrl('https://cloud.example.io/api'),
			isAllowedActionPlatformUrl('http://localhost:8000/api'),
			isAllowedActionPlatformUrl('http://127.0.0.1/api'),
			isAllowedActionPlatformUrl('http://cloud.example.io/api'),
			isAllowedActionPlatformUrl('file:///etc/passwd'),
		], [true, false, true, true, true, false, false]);
	});
});

suite('ActionPlatform Windows scripts', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('scripts run through cmd.exe with escaped arguments', () => {
		assert.deepStrictEqual([
			isWindowsScript('C:\\nodejs\\npm.cmd'),
			isWindowsScript('C:\\git\\git.exe'),
			windowsScriptCommandLine('C:\\nodejs\\npm.cmd', ['run', 'build']),
			windowsScriptCommandLine('C:\\Program Files\\nodejs\\npm.cmd', ['test', 'a b & calc']),
		], [
			true,
			false,
			'"C:\\nodejs\\npm.cmd ^"run^" ^"build^""',
			'"C:\\Program^ Files\\nodejs\\npm.cmd ^"test^" ^"a^ b^ ^&^ calc^""',
		]);
	});
});
