/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfig, IDebugSession } from '../../common/debug.js';
import { formatPII, getEffectiveConfigForPlatform, getEffectivePresentationForConfig, getExactExpressionStartAndEnd, getVisibleAndSorted, isSessionAttach, stopSessionsAndWaitForEnd } from '../../common/debugUtils.js';

function platformSection(os: OperatingSystem, value: NonNullable<IConfig['windows']>): Pick<IConfig, 'windows' | 'osx' | 'linux'> {
	switch (os) {
		case OperatingSystem.Windows:
			return { windows: value };
		case OperatingSystem.Macintosh:
			return { osx: value };
		case OperatingSystem.Linux:
			return { linux: value };
	}
}

suite('Debug - Utils', () => {
	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	test('formatPII', () => {
		assert.strictEqual(formatPII('Foo Bar', false, {}), 'Foo Bar');
		assert.strictEqual(formatPII('Foo {key} Bar', false, {}), 'Foo {key} Bar');
		assert.strictEqual(formatPII('Foo {key} Bar', false, { 'key': 'yes' }), 'Foo yes Bar');
		assert.strictEqual(formatPII('Foo {_0} Bar {_0}', true, { '_0': 'yes' }), 'Foo yes Bar yes');
		assert.strictEqual(formatPII('Foo {0} Bar {1}{2}', false, { '0': 'yes' }), 'Foo yes Bar {1}{2}');
		assert.strictEqual(formatPII('Foo {0} Bar {1}{2}', false, { '0': 'yes', '1': 'undefined' }), 'Foo yes Bar undefined{2}');
		assert.strictEqual(formatPII('Foo {_key0} Bar {key1}{key2}', true, { '_key0': 'yes', 'key1': '5', 'key2': 'false' }), 'Foo yes Bar {key1}{key2}');
		assert.strictEqual(formatPII('Foo {_key0} Bar {key1}{key2}', false, { '_key0': 'yes', 'key1': '5', 'key2': 'false' }), 'Foo yes Bar 5false');
		assert.strictEqual(formatPII('Unable to display threads:"{e}"', false, { 'e': 'detached from process' }), 'Unable to display threads:"detached from process"');
	});

	test('getExactExpressionStartAndEnd', () => {
		assert.deepStrictEqual(getExactExpressionStartAndEnd('foo', 1, 2), { start: 1, end: 3 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('!foo', 2, 3), { start: 2, end: 4 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('foo', 1, 3), { start: 1, end: 3 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('foo', 1, 4), { start: 1, end: 3 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('this.name = "John"', 1, 10), { start: 1, end: 9 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('this.name = "John"', 6, 10), { start: 1, end: 9 });
		// Hovers over "address" should pick up this->address
		assert.deepStrictEqual(getExactExpressionStartAndEnd('this->address = "Main street"', 6, 10), { start: 1, end: 13 });
		// Hovers over "name" should pick up a.b.c.d.name
		assert.deepStrictEqual(getExactExpressionStartAndEnd('var t = a.b.c.d.name', 16, 20), { start: 9, end: 20 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('MyClass::StaticProp', 10, 20), { start: 1, end: 19 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('largeNumber = myVar?.prop', 21, 25), { start: 15, end: 25 });

		// For example in expression 'a.b.c.d', hover was under 'b', 'a.b' should be the exact range
		assert.deepStrictEqual(getExactExpressionStartAndEnd('var t = a.b.c.d.name', 11, 12), { start: 9, end: 11 });

		assert.deepStrictEqual(getExactExpressionStartAndEnd('var t = a.b;c.d.name', 16, 20), { start: 13, end: 20 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('var t = a.b.c-d.name', 16, 20), { start: 15, end: 20 });

		assert.deepStrictEqual(getExactExpressionStartAndEnd('var aøñéå文 = a.b.c-d.name', 5, 5), { start: 5, end: 10 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('aøñéå文.aøñéå文.aøñéå文', 9, 9), { start: 1, end: 13 });

		// Spread syntax should extract just the identifier
		assert.deepStrictEqual(getExactExpressionStartAndEnd('[...bar]', 5, 7), { start: 5, end: 7 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('...variable', 5, 5), { start: 4, end: 11 });

		// Member access on a parenthesized group includes the group
		assert.deepStrictEqual(getExactExpressionStartAndEnd('var x = (a).length', 13, 18), { start: 9, end: 18 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('((a)).b', 7, 7), { start: 1, end: 7 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('if ((a).b) {', 9, 9), { start: 5, end: 9 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('(a)?.b', 6, 6), { start: 1, end: 6 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('(a).b.c', 5, 5), { start: 1, end: 5 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('(a).isupper()', 5, 11), { start: 1, end: 11 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('(a).length', 2, 2), { start: 2, end: 2 });
		// ...but not calls, which could have side effects, or unbalanced parentheses
		assert.deepStrictEqual(getExactExpressionStartAndEnd('foo(a).b', 8, 8), { start: 7, end: 8 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('(foo()).b', 9, 9), { start: 8, end: 9 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('(a = other).b', 13, 13), { start: 12, end: 13 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('(a++).b', 7, 7), { start: 6, end: 7 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('fn?.(a).b', 9, 9), { start: 8, end: 9 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('$(a).b', 6, 6), { start: 5, end: 6 });
		assert.deepStrictEqual(getExactExpressionStartAndEnd('a)).b', 5, 5), { start: 4, end: 5 });
	});

	test('getEffectivePresentationForConfig - platform override', () => {
		// No platform override: returns base presentation
		const config1: IConfig = { type: 'node', request: 'launch', name: 'a', presentation: { hidden: false } };
		assert.deepStrictEqual(getEffectivePresentationForConfig(config1, OperatingSystem.Macintosh), { hidden: false });

		// Platform-specific presentation overrides base hidden value
		const config2: IConfig = {
			type: 'node', request: 'launch', name: 'b',
			presentation: { hidden: false },
			...platformSection(OperatingSystem.Windows, { presentation: { hidden: true } })
		};
		assert.deepStrictEqual(getEffectivePresentationForConfig(config2, OperatingSystem.Windows), { hidden: true });

		// Non-matching platform override does not affect result
		const config3: IConfig = {
			type: 'node', request: 'launch', name: 'c',
			presentation: { hidden: false },
			...platformSection(OperatingSystem.Windows, { presentation: { hidden: true } })
		};
		assert.deepStrictEqual(getEffectivePresentationForConfig(config3, OperatingSystem.Linux), { hidden: false });

		// No base presentation, platform-specific sets hidden
		const config4: IConfig = {
			type: 'node', request: 'launch', name: 'd',
			...platformSection(OperatingSystem.Macintosh, { presentation: { hidden: true } })
		};
		assert.deepStrictEqual(getEffectivePresentationForConfig(config4, OperatingSystem.Macintosh), { hidden: true });

		// Platform-specific merges with base (group and order preserved)
		const config5: IConfig = {
			type: 'node', request: 'launch', name: 'e',
			presentation: { group: 'myGroup', order: 2 },
			...platformSection(OperatingSystem.Linux, { presentation: { hidden: true } })
		};
		assert.deepStrictEqual(getEffectivePresentationForConfig(config5, OperatingSystem.Linux), { group: 'myGroup', order: 2, hidden: true });

		// Platform-specific config overrides other launch attributes while preserving nested sections
		const config6: IConfig = {
			type: 'node', request: 'launch', name: 'f',
			preLaunchTask: 'base-task',
			presentation: { group: 'base' },
			...platformSection(OperatingSystem.Windows, { preLaunchTask: 'windows-task', presentation: { hidden: true } })
		};
		assert.deepStrictEqual(getEffectiveConfigForPlatform(config6, OperatingSystem.Windows), {
			...config6,
			preLaunchTask: 'windows-task',
			presentation: { group: 'base', hidden: true }
		});
	});

	test('config presentation', () => {
		const configs: IConfig[] = [];
		configs.push({
			type: 'node',
			request: 'launch',
			name: 'p'
		});
		configs.push({
			type: 'node',
			request: 'launch',
			name: 'a'
		});
		configs.push({
			type: 'node',
			request: 'launch',
			name: 'b',
			presentation: {
				hidden: false
			}
		});
		configs.push({
			type: 'node',
			request: 'launch',
			name: 'c',
			presentation: {
				hidden: true
			}
		});
		configs.push({
			type: 'node',
			request: 'launch',
			name: 'd',
			presentation: {
				group: '2_group',
				order: 5
			}
		});
		configs.push({
			type: 'node',
			request: 'launch',
			name: 'e',
			presentation: {
				group: '2_group',
				order: 52
			}
		});
		configs.push({
			type: 'node',
			request: 'launch',
			name: 'f',
			presentation: {
				group: '1_group',
				order: 500
			}
		});
		configs.push({
			type: 'node',
			request: 'launch',
			name: 'g',
			presentation: {
				group: '5_group',
				order: 500
			}
		});
		configs.push({
			type: 'node',
			request: 'launch',
			name: 'h',
			presentation: {
				order: 700
			}
		});
		configs.push({
			type: 'node',
			request: 'launch',
			name: 'i',
			presentation: {
				order: 1000
			}
		});

		const sorted = getVisibleAndSorted(configs);
		assert.strictEqual(sorted.length, 9);
		assert.strictEqual(sorted[0].name, 'f');
		assert.strictEqual(sorted[1].name, 'd');
		assert.strictEqual(sorted[2].name, 'e');
		assert.strictEqual(sorted[3].name, 'g');
		assert.strictEqual(sorted[4].name, 'h');
		assert.strictEqual(sorted[5].name, 'i');
		assert.strictEqual(sorted[6].name, 'b');
		assert.strictEqual(sorted[7].name, 'p');
		assert.strictEqual(sorted[8].name, 'a');

	});

	test('isSessionAttach', () => {
		const attach = { configuration: { type: 'node', request: 'attach' } } as IDebugSession;
		const inStopAllCompound = { ...attach, compoundRoot: {} } as IDebugSession;
		const childOfStopAllCompound = { ...attach, parentSession: inStopAllCompound } as IDebugSession;
		assert.deepStrictEqual([attach, inStopAllCompound, childOfStopAllCompound].map(isSessionAttach), [true, false, false]);
	});

	suite('stopSessionsAndWaitForEnd', () => {
		function setup() {
			const session = {} as IDebugSession;
			const onDidEndSession = ds.add(new Emitter<{ readonly session: IDebugSession; readonly restart: boolean }>());
			const log: string[] = [];
			const ended = new Set<IDebugSession>();
			return { session, onDidEndSession, log, ended, hasEnded: (s: IDebugSession) => ended.has(s) };
		}

		test('waits for the session to end after stopping it', async () => {
			const { session, onDidEndSession, log, hasEnded } = setup();
			const done = stopSessionsAndWaitForEnd([session], async () => { log.push('stopped'); }, onDidEndSession.event, hasEnded).then(() => log.push('done'));
			await Promise.resolve();
			await Promise.resolve();
			onDidEndSession.fire({ session: {} as IDebugSession, restart: false });
			onDidEndSession.fire({ session, restart: true });
			await Promise.resolve();
			assert.deepStrictEqual(log, ['stopped']);
			onDidEndSession.fire({ session, restart: false });
			await done;
			assert.deepStrictEqual(log, ['stopped', 'done']);
		});

		test('does not wait for a session that ended already, before or while stopping it', async () => {
			const before = setup();
			before.ended.add(before.session);
			await stopSessionsAndWaitForEnd([before.session], async () => { before.log.push('stopped'); }, before.onDidEndSession.event, before.hasEnded);

			const during = setup();
			await stopSessionsAndWaitForEnd([during.session], async () => { during.ended.add(during.session); }, during.onDidEndSession.event, during.hasEnded);

			assert.deepStrictEqual({ before: before.log, during: during.log }, { before: [], during: [] });
		});

		test('rejects when stopping a session fails', async () => {
			const { session, onDidEndSession, hasEnded } = setup();
			await assert.rejects(() => stopSessionsAndWaitForEnd([session], async () => { throw new Error('cannot stop'); }, onDidEndSession.event, hasEnded), /cannot stop/);
		});
	});
});
