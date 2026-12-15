/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { suite, test } from 'node:test';
import { RuleTester } from 'oxlint/plugins-dev';
import { resolve } from 'path';
import { getRepositoryFileRules } from '../../build/lib/oxlintConfig.ts';
import rule from '../code-no-unrestricted-fake-timers.ts';

RuleTester.describe = suite;
RuleTester.it = test;

const explicit = [{ messageId: 'explicit' }];
const animationFrame = [{ messageId: 'animationFrame' }];

const cases = {
	valid: [
		`sinon.createSandbox();`,
		`sinon.createSandbox({});`,
		`sinon.createSandbox({ useFakeTimers: false });`,
		`const disabled = false; sinon.createSandbox({ useFakeTimers: disabled });`,
		`sinon.createSandbox({ useFakeTimers: { toFake: ['Date'] } });`,
		`const timers = { toFake: ['setTimeout', 'clearTimeout'] }; const options = { useFakeTimers: timers }; sinon.createSandbox(options);`,
		`sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });`,
		`sinon.useFakeTimers({ now: 1000, 'toFake': ['Date'] });`,
		`const sandbox = sinon.createSandbox(); sandbox.useFakeTimers({ ['toFake']: ['setInterval', 'clearInterval'] });`,
		`import { useFakeTimers as install } from 'sinon'; install({ toFake: ['Date'] });`,
		`import { useFakeTimers as install } from 'sinon'; function f(install) { install(); }`,
		`import { install } from './other.js'; install();`,
		`sinon.stub(); runWithFakedTimers({ useFakeTimers: true }, async () => {});`,
		`const other = { useFakeTimers() {} }; other.useFakeTimers();`,
		`function useFakeTimers() {} useFakeTimers();`,
		`function f(sinon) { sinon.useFakeTimers(); }`,
		`const toFake = ['Date']; const options = { toFake }; sinon.useFakeTimers(options);`,
		`const timers = ['setTimeout', 'clearTimeout']; sinon.useFakeTimers({ toFake: [...timers, 'Date'] });`,
		`const defaults = { toFake: ['requestAnimationFrame'] }; sinon.useFakeTimers({ ...defaults, toFake: ['Date'] });`,
		`sinon.useFakeTimers({ ...unknownOptions, toFake: ['Date'] });`,
		`const options = { now: 1 }; sinon.useFakeTimers({ toFake: ['Date'], ...options });`,
		`const key = 'toFake'; const name = 'Date'; sinon.useFakeTimers({ [key]: [name] });`,
		`const install = sinon.useFakeTimers; install({ toFake: ['Date'] });`,
		`const { useFakeTimers: install } = sinon; install({ toFake: ['Date'] });`,
		`const timers = ['Date'] as const; const options = { toFake: timers } satisfies object; sinon.useFakeTimers(options);`,
		`const { timers: toFake } = { timers: ['Date'] }; sinon.useFakeTimers({ toFake });`,
	],
	invalid: [
		{ code: `sinon.createSandbox({ useFakeTimers: true });`, errors: explicit },
		{ code: `sinon.createSandbox({ useFakeTimers: {} });`, errors: explicit },
		{ code: `sinon.createSandbox({ useFakeTimers: { toFake: [] } });`, errors: explicit },
		{ code: `sinon.createSandbox({ useFakeTimers: { toFake: ['requestAnimationFrame'] } });`, errors: animationFrame },
		{ code: `import { createSandbox as create } from 'sinon'; create({ useFakeTimers: true });`, errors: explicit },
		{ code: `const timers = { toFake: ['cancelAnimationFrame'] }; sinon.createSandbox({ useFakeTimers: timers });`, errors: animationFrame },
		{ code: `sinon.createSandbox({ ...options });`, errors: explicit },
		{ code: `sinon.useFakeTimers();`, errors: explicit },
		{ code: `sinon.useFakeTimers(1000);`, errors: explicit },
		{ code: `sinon.useFakeTimers(undefined);`, errors: explicit },
		{ code: `sinon.useFakeTimers({ now: 1000 });`, errors: explicit },
		{ code: `sinon.useFakeTimers({});`, errors: explicit },
		{ code: `sinon.useFakeTimers({ toFake: [] });`, errors: explicit },
		{ code: `sinon.useFakeTimers(options);`, errors: explicit },
		{ code: `sinon.useFakeTimers({ toFake: timers });`, errors: explicit },
		{ code: `sinon.useFakeTimers({ toFake: ['Date', ...timers] });`, errors: explicit },
		{ code: `sinon.useFakeTimers({ toFake: [timer] });`, errors: explicit },
		{ code: `sinon.useFakeTimers({ toFake: ['Date'], ...options });`, errors: explicit },
		{ code: `sinon.useFakeTimers({ toFake: ['Date'], [key]: value });`, errors: explicit },
		{ code: `sinon.useFakeTimers({ toFake: ['Date'], toFake: [] });`, errors: explicit },
		{ code: `sinon.useFakeTimers({ get toFake() { return ['Date']; } });`, errors: explicit },
		{ code: `sinon.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame'] });`, errors: animationFrame },
		{ code: `sinon.useFakeTimers({ toFake: ['cancelAnimationFrame'] });`, errors: animationFrame },
		{ code: `sinon.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });`, errors: animationFrame },
		{ code: `import * as timers from 'sinon'; timers.useFakeTimers();`, errors: explicit },
		{ code: `import timers from 'sinon'; timers['useFakeTimers']();`, errors: explicit },
		{ code: `import { useFakeTimers } from 'sinon'; useFakeTimers();`, errors: explicit },
		{ code: `import { useFakeTimers as install } from 'sinon'; install();`, errors: explicit },
		{ code: `const sandbox = sinon.createSandbox(); sandbox.useFakeTimers({ toFake: ['requestAnimationFrame'] });`, errors: animationFrame },
		{ code: `let sandbox; setup(() => { sandbox = sinon.createSandbox(); }); test('x', () => sandbox.useFakeTimers());`, errors: explicit },
		{ code: `const timers = ['cancelAnimationFrame']; const options = { toFake: [...timers] }; sinon.useFakeTimers(options);`, errors: animationFrame },
		{ code: `const options = { toFake: ['Date'] }; sinon.useFakeTimers({ ...options, ...unknownOptions });`, errors: explicit },
		{ code: `const options = { toFake: ['Date'] }; const overrides = { toFake: ['requestAnimationFrame'] }; sinon.useFakeTimers({ ...options, ...overrides });`, errors: animationFrame },
		{ code: `let timers = ['Date']; sinon.useFakeTimers({ toFake: timers });`, errors: explicit },
		{ code: `const a = b; const b = a; sinon.useFakeTimers(a);`, errors: explicit },
		{ code: `const a = { ...a }; sinon.useFakeTimers(a);`, errors: explicit },
		{ code: `const install = sinon.useFakeTimers; install();`, errors: explicit },
		{ code: `const { useFakeTimers: install } = sinon; install();`, errors: explicit },
		{ code: `const timers = ['Date']; timers.push('requestAnimationFrame'); sinon.useFakeTimers({ toFake: timers });`, errors: explicit },
		{ code: `const options = { toFake: ['Date'] }; options.toFake = []; sinon.useFakeTimers(options);`, errors: explicit },
		{ code: `const method = 'useFakeTimers'; sinon[method]();`, errors: explicit },
		{ code: `const { options } = { toFake: ['Date'], options: unknown }; sinon.useFakeTimers(options);`, errors: explicit },
		{ code: `const [options] = [{ toFake: ['Date'] }]; sinon.useFakeTimers(options);`, errors: explicit },
		{ code: `const { options } = options; sinon.useFakeTimers(options);`, errors: explicit },
	],
};

const imports = `import * as sinon from 'sinon';\n`;
const filename = resolve(import.meta.dirname, 'example.test.ts');
new RuleTester({ languageOptions: { sourceType: 'module' } }).run('code-no-unrestricted-fake-timers', rule, {
	valid: cases.valid.map(code => ({ filename, code: imports + code })),
	invalid: cases.invalid.map(entry => ({ ...entry, filename, code: imports + entry.code })),
});

test('fake timer guard is enabled for browser-capable tests, not node-only tests', async () => {
	const paths = [
		'src/vs/base/test/browser/example.test.ts',
		'src/vs/workbench/contrib/chat/test/common/example.test.ts',
		'src/vs/workbench/contrib/codeEditor/test/electron-browser/example.test.ts',
		'src/vs/base/test/node/example.test.ts',
		'src/vs/base/browser/example.ts',
	];
	const rules = await Promise.all(paths.map(async path => (await getRepositoryFileRules(path))?.['local/code-no-unrestricted-fake-timers']?.[0]));
	assert.deepStrictEqual(rules, ['error', 'error', 'error', undefined, undefined]);
});
