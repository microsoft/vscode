/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { DeferredPromise } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationService } from '../../../configuration/common/configuration.js';
import { Extensions, IConfigurationRegistry } from '../../../configuration/common/configurationRegistry.js';
import { ConfigurationService } from '../../../configuration/common/configurationService.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { createInMemoryFileService } from '../../../files/test/common/inMemoryFileService.js';
import { ContextKeyService, setContext } from '../../browser/contextKeyService.js';
import { ContextKeyExpr, ContextKeyValue, IContextKeyService } from '../../common/contextkey.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { NullLogService } from '../../../log/common/log.js';
import { NullPolicyService } from '../../../policy/common/policy.js';
import { Registry } from '../../../registry/common/platform.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';

suite('ContextKeyService', () => {
	const testDisposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('default changes report only effective changes to cached settings and their nested values', () => {
		const settings = { options: { enabled: false, list: ['a'] }, other: { enabled: true } };
		const configuration = new TestConfigurationService(settings);
		const context = testDisposables.add(new ContextKeyService(configuration));
		const keys = ['config.options.enabled', 'config.options', 'config.options.list', 'config.other'];
		const read = (key: string) => context.getContextKeyValue<ContextKeyValue>(key);
		keys.forEach(read);
		const changes: Record<string, ContextKeyValue>[] = [];
		testDisposables.add(context.onDidChangeContext(e => {
			const changed = keys.filter(key => e.affectsSome(new Set([key])));
			changes.push(Object.fromEntries(changed.map(key => [key, read(key)])));
		}));
		const fire = (key: string) => configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
			source: ConfigurationTarget.DEFAULT, affectedKeys: new Set([key])
		}));

		settings.other = { enabled: true };
		fire('unrelated');
		fire('options.enabled');
		settings.options = { enabled: true, list: ['a'] };
		fire('options');
		settings.options = { enabled: true, list: ['b'] };
		fire('options.list');

		assert.deepStrictEqual(changes, [
			{ 'config.options.enabled': true, 'config.options': { enabled: true, list: ['a'] } },
			{ 'config.options': { enabled: true, list: ['b'] }, 'config.options.list': '["b"]' }
		]);
	});

	test('registering and removing settings updates cached missing values but not user overrides', async () => {
		const files = createInMemoryFileService(testDisposables, Schemas.file);
		const settings = URI.file('/settings.json');
		await files.writeFile(settings, VSBuffer.fromString('{ "contextTest.overridden": true }'));
		const configuration = testDisposables.add(new ConfigurationService(settings, files, new NullPolicyService(), new NullLogService()));
		await configuration.initialize();
		const context = testDisposables.add(new ContextKeyService(configuration));
		const values: [boolean | undefined, boolean][] = [];
		const read = () => context.getContextKeyValue<boolean>('config.contextTest.enabled');
		const overridden = new Set(['config.contextTest.overridden']);
		assert.deepStrictEqual([read(), context.getContextKeyValue('config.contextTest.overridden')], [undefined, true]);
		testDisposables.add(context.onDidChangeContext(e => {
			if (e.affectsSome(new Set(['config.contextTest.enabled']))) {
				values.push([read(), e.affectsSome(overridden)]);
			}
		}));
		const registry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
		const node = registry.registerConfiguration({
			properties: {
				'contextTest.enabled': { type: 'boolean', default: false },
				'contextTest.overridden': { type: 'boolean', default: false },
				'contextTest.transient': { type: 'boolean', default: true }
			}
		});
		context.getContextKeyValue('config.contextTest.transient');
		registry.deregisterConfigurations([node]);
		assert.deepStrictEqual(values, [[false, false], [undefined, false]]);
		assert.ok(!Object.hasOwn(context.getContextValuesContainer(context.contextId).collectAllValues(), 'config.contextTest.transient'));
	});

	test('updateParent', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const parent1 = testDisposables.add(root.createScoped(document.createElement('div')));
		const parent2 = testDisposables.add(root.createScoped(document.createElement('div')));

		const child = testDisposables.add(parent1.createScoped(document.createElement('div')));
		parent1.createKey('testA', 1);
		parent1.createKey('testB', 2);
		parent1.createKey('testD', 0);

		parent2.createKey('testA', 3);
		parent2.createKey('testC', 4);
		parent2.createKey('testD', 0);

		let complete: () => void;
		let reject: (err: Error) => void;
		const p = new Promise<void>((_complete, _reject) => {
			complete = _complete;
			reject = _reject;
		});
		testDisposables.add(child.onDidChangeContext(e => {
			try {
				assert.ok(e.affectsSome(new Set(['testA'])), 'testA changed');
				assert.ok(e.affectsSome(new Set(['testB'])), 'testB changed');
				assert.ok(e.affectsSome(new Set(['testC'])), 'testC changed');
				assert.ok(!e.affectsSome(new Set(['testD'])), 'testD did not change');

				assert.strictEqual(child.getContextKeyValue('testA'), 3);
				assert.strictEqual(child.getContextKeyValue('testB'), undefined);
				assert.strictEqual(child.getContextKeyValue('testC'), 4);
				assert.strictEqual(child.getContextKeyValue('testD'), 0);
			} catch (err) {
				reject(err);
				return;
			}

			complete();
		}));

		child.updateParent(parent2);

		return p;
	});

	test('updateParent to same service', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const parent1 = testDisposables.add(root.createScoped(document.createElement('div')));

		const child = testDisposables.add(parent1.createScoped(document.createElement('div')));
		parent1.createKey('testA', 1);
		parent1.createKey('testB', 2);
		parent1.createKey('testD', 0);

		let eventFired = false;
		testDisposables.add(child.onDidChangeContext(e => {
			eventFired = true;
		}));

		child.updateParent(parent1);

		assert.strictEqual(eventFired, false);
	});

	test('updateParent reports exactly the keys whose value changed', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService({ editor: { fontSize: 12 } })));
		root.getContextKeyValue('config.editor.fontSize');
		root.createKey('rootOnly', 1);
		root.createKey('shadowed', 'root');

		const a = testDisposables.add(root.createScoped(document.createElement('div')));
		a.createKey('shared', 'a');
		a.createKey('shadowed', 'a');
		a.createKey('onlyOld', 1);
		a.createKey('same', { value: 5 });

		const b = testDisposables.add(a.createScoped(document.createElement('div')));
		b.createKey('inB', true);
		b.createKey('ownedByChild', 'b');

		const c = testDisposables.add(root.createScoped(document.createElement('div')));
		c.createKey('shared', 'c');
		c.createKey('same', { value: 5 });
		c.createKey('onlyNew', 'c');

		const child = testDisposables.add(b.createScoped(document.createElement('div')));
		child.createKey('ownedByChild', 'child');

		const allKeys = ['config.editor.fontSize', 'rootOnly', 'shadowed', 'shared', 'onlyOld', 'same', 'inB', 'ownedByChild', 'onlyNew'];
		const affectedKeys: string[][] = [];
		testDisposables.add(child.onDidChangeContext(e => affectedKeys.push(allKeys.filter(key => e.affectsSome(new Set([key]))))));

		child.updateParent(c);
		child.updateParent(b);

		assert.deepStrictEqual(affectedKeys, [
			['shadowed', 'shared', 'onlyOld', 'inB', 'onlyNew'],
			['shadowed', 'shared', 'onlyOld', 'inB', 'onlyNew'],
		]);
	});

	test('updateParent does not collect the values of the ancestors that the old and new parent share', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const parent1 = testDisposables.add(root.createScoped(document.createElement('div')));
		const parent2 = testDisposables.add(root.createScoped(document.createElement('div')));
		const child = testDisposables.add(parent1.createScoped(document.createElement('div')));
		parent1.createKey('testA', 1);
		parent2.createKey('testA', 2);

		const collectAllValues = sinon.spy(root.getContextValuesContainer(root.contextId), 'collectAllValues');
		try {
			child.updateParent(parent2);
			assert.strictEqual(collectAllValues.callCount, 0);
		} finally {
			collectAllValues.restore();
		}
	});

	test('issue #147732: URIs as context values', () => {
		const configurationService: IConfigurationService = new TestConfigurationService();
		const contextKeyService: IContextKeyService = testDisposables.add(new ContextKeyService(configurationService));
		const instantiationService = testDisposables.add(new TestInstantiationService(new ServiceCollection(
			[IConfigurationService, configurationService],
			[IContextKeyService, contextKeyService],
			[ITelemetryService, new class extends mock<ITelemetryService>() {
				override async publicLog2() {
					//
				}
			}]
		)));

		const uri = URI.parse('test://abc');
		contextKeyService.createKey<string>('notebookCellResource', undefined).set(uri.toString());
		instantiationService.invokeFunction(setContext, 'jupyter.runByLineCells', JSON.parse(JSON.stringify([uri])));

		const expr = ContextKeyExpr.in('notebookCellResource', 'jupyter.runByLineCells');
		assert.deepStrictEqual(contextKeyService.contextMatchesRules(expr), true);
	});

	test('suppress update event from parent when one key is overridden by child', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const child = testDisposables.add(root.createScoped(document.createElement('div')));

		root.createKey('testA', 1);
		child.createKey('testA', 4);

		let fired = false;
		const event = testDisposables.add(child.onDidChangeContext(e => fired = true));
		root.setContext('testA', 10);
		assert.strictEqual(fired, false, 'Should not fire event when overridden key is updated in parent');
		event.dispose();
	});

	test('suppress update event from parent when all keys are overridden by child', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const child = testDisposables.add(root.createScoped(document.createElement('div')));

		root.createKey('testA', 1);
		root.createKey('testB', 2);
		root.createKey('testC', 3);

		child.createKey('testA', 4);
		child.createKey('testB', 5);
		child.createKey('testD', 6);

		let fired = false;
		const event = testDisposables.add(child.onDidChangeContext(e => fired = true));
		root.bufferChangeEvents(() => {
			root.setContext('testA', 10);
			root.setContext('testB', 20);
			root.setContext('testD', 30);
		});

		assert.strictEqual(fired, false, 'Should not fire event when overridden key is updated in parent');
		event.dispose();
	});

	test('pass through update event from parent when one key is not overridden by child', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const child = testDisposables.add(root.createScoped(document.createElement('div')));

		root.createKey('testA', 1);
		root.createKey('testB', 2);
		root.createKey('testC', 3);

		child.createKey('testA', 4);
		child.createKey('testB', 5);
		child.createKey('testD', 6);

		const def = new DeferredPromise();
		testDisposables.add(child.onDidChangeContext(e => {
			try {
				assert.ok(e.affectsSome(new Set(['testA'])), 'testA changed');
				assert.ok(e.affectsSome(new Set(['testB'])), 'testB changed');
				assert.ok(e.affectsSome(new Set(['testC'])), 'testC changed');
			} catch (err) {
				def.error(err);
				return;
			}

			def.complete(undefined);
		}));

		root.bufferChangeEvents(() => {
			root.setContext('testA', 10);
			root.setContext('testB', 20);
			root.setContext('testC', 30);
		});

		return def.p;
	});

	test('setting identical array values should not fire change event', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const key = root.createKey<string[]>('testArray', ['a', 'b', 'c']);

		let eventFired = false;
		testDisposables.add(root.onDidChangeContext(e => {
			eventFired = true;
		}));

		// Set the same array content (different reference)
		key.set(['a', 'b', 'c']);

		assert.strictEqual(eventFired, false, 'Should not fire event when setting identical array');
	});

	test('setting different array values should fire change event', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const key = root.createKey<string[]>('testArray', ['a', 'b', 'c']);

		let eventFired = false;
		testDisposables.add(root.onDidChangeContext(e => {
			eventFired = true;
		}));

		// Set a different array
		key.set(['a', 'b', 'd']);

		assert.strictEqual(eventFired, true, 'Should fire event when setting different array');
	});

	test('setting identical complex object should not fire change event', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const initialValue = { foo: 'bar', count: 42 };
		const key = root.createKey<Record<string, string | number>>('testObject', initialValue);

		let eventFired = false;
		testDisposables.add(root.onDidChangeContext(e => {
			eventFired = true;
		}));

		// Set the same object content (different reference)
		key.set({ foo: 'bar', count: 42 });

		assert.strictEqual(eventFired, false, 'Should not fire event when setting identical object');
	});

	test('setting different complex object should fire change event', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const initialValue = { foo: 'bar', count: 42 };
		const key = root.createKey<Record<string, string | number>>('testObject', initialValue);

		let eventFired = false;
		testDisposables.add(root.onDidChangeContext(e => {
			eventFired = true;
		}));

		// Set a different object
		key.set({ foo: 'bar', count: 43 });

		assert.strictEqual(eventFired, true, 'Should fire event when setting different object');
	});

	test('setting empty arrays should not fire change event when identical', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const key = root.createKey<string[]>('testArray', []);

		let eventFired = false;
		testDisposables.add(root.onDidChangeContext(e => {
			eventFired = true;
		}));

		// Set another empty array
		key.set([]);

		assert.strictEqual(eventFired, false, 'Should not fire event when setting identical empty array');
	});

	test('setting nested arrays should handle deep equality', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const initialValue = ['a:b', 'c:d'];
		const key = root.createKey<string[]>('testComplexArray', initialValue);

		let eventFired = false;
		testDisposables.add(root.onDidChangeContext(e => {
			eventFired = true;
		}));

		// Set the same array content with colon-separated values
		key.set(['a:b', 'c:d']);

		assert.strictEqual(eventFired, false, 'Should not fire event when setting identical array with complex values');
	});

	test('setting same primitive values should not fire change event', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const key = root.createKey('testString', 'hello');

		let eventFired = false;
		testDisposables.add(root.onDidChangeContext(e => {
			eventFired = true;
		}));

		// Set the same string value
		key.set('hello');

		assert.strictEqual(eventFired, false, 'Should not fire event when setting identical string');
	});

	test('setting different primitive values should fire change event', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const key = root.createKey<number>('testNumber', 42);

		let eventFired = false;
		testDisposables.add(root.onDidChangeContext(e => {
			eventFired = true;
		}));

		// Set a different number value
		key.set(43);

		assert.strictEqual(eventFired, true, 'Should fire event when setting different number');
	});

	test('disposeContext forwards through disposed scoped service', () => {
		const root = testDisposables.add(new ContextKeyService(new TestConfigurationService()));
		const scoped = root.createScoped(document.createElement('div'));
		const child = scoped.createScoped(document.createElement('div'));

		// Set a value on the child so we can observe it
		child.createKey('testKey', 'value');
		assert.strictEqual(child.getContextKeyValue('testKey'), 'value');

		// Dispose the intermediate scoped service first
		scoped.dispose();

		// Now dispose the child — this should still forward to root
		// and clean up the child's context entry. Before the fix,
		// ScopedContextKeyService.disposeContext bailed out when
		// _isDisposed was true, leaking Context objects.
		child.dispose();

		// The child's context should no longer be accessible through root
		assert.strictEqual(root.getContextKeyValue('testKey'), undefined,
			'Child context should be cleaned up even when parent scoped service was disposed first');
	});
});
