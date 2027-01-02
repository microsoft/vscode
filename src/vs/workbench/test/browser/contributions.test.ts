/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { DeferredPromise, IDLE_FALLBACK_BUDGET_MS, IdleDeadline, installFakeRunWhenIdle } from '../../../base/common/async.js';
import { Disposable, DisposableStore } from '../../../base/common/lifecycle.js';
import { isCI } from '../../../base/common/platform.js';
import { URI } from '../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { SyncDescriptor } from '../../../platform/instantiation/common/descriptors.js';
import { ServiceCollection } from '../../../platform/instantiation/common/serviceCollection.js';
import { EditorPart } from '../../browser/parts/editor/editorPart.js';
import { WorkbenchPhase, WorkbenchContributionsRegistry } from '../../common/contributions.js';
import { EditorService } from '../../services/editor/browser/editorService.js';
import { IEditorGroupsService } from '../../services/editor/common/editorGroupsService.js';
import { IEditorService, SIDE_GROUP } from '../../services/editor/common/editorService.js';
import { LifecyclePhase } from '../../services/lifecycle/common/lifecycle.js';
import { ITestInstantiationService, TestFileEditorInput, TestServiceAccessor, TestForceRevealFileEditorInput, createEditorPart, registerTestEditor, workbenchInstantiationService } from './workbenchTestServices.js';

suite('Contributions', () => {
	const disposables = new DisposableStore();

	let aCreated: boolean;
	let aCreatedPromise: DeferredPromise<void>;

	let bCreated: boolean;
	let bCreatedPromise: DeferredPromise<void>;

	const TEST_EDITOR_ID = 'MyTestEditorForContributions';
	const TEST_EDITOR_INPUT_ID = 'testEditorInputForContributions';

	async function createEditorService(instantiationService: ITestInstantiationService = workbenchInstantiationService(undefined, disposables)): Promise<[EditorPart, EditorService]> {
		const part = await createEditorPart(instantiationService, disposables);
		instantiationService.stub(IEditorGroupsService, part);

		const editorService = disposables.add(instantiationService.createInstance(EditorService, undefined));
		instantiationService.stub(IEditorService, editorService);

		return [part, editorService];
	}

	setup(() => {
		aCreated = false;
		aCreatedPromise = new DeferredPromise<void>();

		bCreated = false;
		bCreatedPromise = new DeferredPromise<void>();

		disposables.add(registerTestEditor(TEST_EDITOR_ID, [new SyncDescriptor(TestFileEditorInput), new SyncDescriptor(TestForceRevealFileEditorInput)], TEST_EDITOR_INPUT_ID));
	});

	teardown(async () => {
		disposables.clear();
	});

	class TestContributionA {
		constructor() {
			aCreated = true;
			aCreatedPromise.complete();
		}
	}
	class TestContributionB {
		constructor() {
			bCreated = true;
			bCreatedPromise.complete();
		}
	}
	class TestContributionError {
		constructor() {
			throw new Error();
		}
	}

	test('getWorkbenchContribution() - with lazy contributions', () => {
		const registry = disposables.add(new WorkbenchContributionsRegistry());

		assert.throws(() => registry.getWorkbenchContribution('a'));

		registry.registerWorkbenchContribution2('a', TestContributionA, { lazy: true });
		assert.throws(() => registry.getWorkbenchContribution('a'));

		registry.registerWorkbenchContribution2('b', TestContributionB, { lazy: true });
		registry.registerWorkbenchContribution2('c', TestContributionError, { lazy: true });

		const instantiationService = workbenchInstantiationService(undefined, disposables);
		registry.start(instantiationService);

		const instanceA = registry.getWorkbenchContribution('a');
		assert.ok(instanceA instanceof TestContributionA);
		assert.ok(aCreated);
		assert.strictEqual(instanceA, registry.getWorkbenchContribution('a'));

		const instanceB = registry.getWorkbenchContribution('b');
		assert.ok(instanceB instanceof TestContributionB);

		assert.throws(() => registry.getWorkbenchContribution('c'));
	});

	test('getWorkbenchContribution() - with non-lazy contributions', async () => {
		const registry = disposables.add(new WorkbenchContributionsRegistry());

		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const accessor = instantiationService.createInstance(TestServiceAccessor);
		accessor.lifecycleService.usePhases = true;
		registry.start(instantiationService);

		assert.throws(() => registry.getWorkbenchContribution('a'));

		registry.registerWorkbenchContribution2('a', TestContributionA, WorkbenchPhase.BlockRestore);

		const instanceA = registry.getWorkbenchContribution('a');
		assert.ok(instanceA instanceof TestContributionA);
		assert.ok(aCreated);

		accessor.lifecycleService.phase = LifecyclePhase.Ready;
		await aCreatedPromise.p;

		assert.strictEqual(instanceA, registry.getWorkbenchContribution('a'));
	});

	test('lifecycle phase instantiation works when phase changes', async () => {
		const registry = disposables.add(new WorkbenchContributionsRegistry());

		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const accessor = instantiationService.createInstance(TestServiceAccessor);
		registry.start(instantiationService);

		registry.registerWorkbenchContribution2('a', TestContributionA, WorkbenchPhase.BlockRestore);
		assert.ok(!aCreated);

		accessor.lifecycleService.phase = LifecyclePhase.Ready;
		await aCreatedPromise.p;
		assert.ok(aCreated);
	});

	test('lifecycle phase instantiation works when phase was already met', async () => {
		const registry = disposables.add(new WorkbenchContributionsRegistry());

		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const accessor = instantiationService.createInstance(TestServiceAccessor);
		accessor.lifecycleService.usePhases = true;
		accessor.lifecycleService.phase = LifecyclePhase.Restored;

		registry.registerWorkbenchContribution2('a', TestContributionA, WorkbenchPhase.BlockRestore);
		registry.start(instantiationService);

		await aCreatedPromise.p;
		assert.ok(aCreated);
	});

	(isCI ? test.skip /* runWhenIdle seems flaky in CI on Windows */ : test)('lifecycle phase instantiation works for late phases', async () => {
		const registry = disposables.add(new WorkbenchContributionsRegistry());

		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const accessor = instantiationService.createInstance(TestServiceAccessor);
		accessor.lifecycleService.usePhases = true;
		registry.start(instantiationService);

		registry.registerWorkbenchContribution2('a', TestContributionA, WorkbenchPhase.AfterRestored);
		registry.registerWorkbenchContribution2('b', TestContributionB, WorkbenchPhase.Eventually);
		assert.ok(!aCreated);
		assert.ok(!bCreated);

		accessor.lifecycleService.phase = LifecyclePhase.Starting;
		accessor.lifecycleService.phase = LifecyclePhase.Ready;
		accessor.lifecycleService.phase = LifecyclePhase.Restored;
		await aCreatedPromise.p;
		assert.ok(aCreated);

		accessor.lifecycleService.phase = LifecyclePhase.Eventually;
		await bCreatedPromise.p;
		assert.ok(bCreated);
	});

	suite('idle instantiation', () => {

		function setupIdleTest(count: number, onCreate?: () => void) {
			const registry = disposables.add(new WorkbenchContributionsRegistry());

			const instantiationService = workbenchInstantiationService(undefined, disposables);
			const accessor = instantiationService.createInstance(TestServiceAccessor);
			accessor.lifecycleService.usePhases = true;
			accessor.lifecycleService.phase = LifecyclePhase.Restored;

			const created: string[] = [];
			for (let i = 0; i < count; i++) {
				const id = `idle${i}`;
				registry.registerWorkbenchContribution2(id, class {
					constructor() {
						created.push(id);
						onCreate?.();
					}
				}, WorkbenchPhase.AfterRestored);
			}

			const runners: ((idle: IdleDeadline) => void)[] = [];
			disposables.add(installFakeRunWhenIdle((_targetWindow, runner) => {
				runners.push(runner);
				return Disposable.None;
			}));

			registry.start(instantiationService);

			return { registry, created, runners };
		}

		test('creates more than one contribution per callback when the idle callback timed out', async () => {
			const clock = sinon.useFakeTimers({ toFake: ['performance'] });
			try {
				const { registry, created, runners } = setupIdleTest(3);
				assert.strictEqual(runners.length, 1);

				runners.shift()!({ didTimeout: true, timeRemaining: () => 0 });

				assert.deepStrictEqual(created, ['idle0', 'idle1', 'idle2']);
				assert.strictEqual(runners.length, 0);
				await registry.whenRestored;
			} finally {
				clock.restore();
			}
		});

		test('reschedules when the budget of a timed out idle callback is used up', async () => {
			// Each contribution takes a bit more than half of the budget, so
			// a timed out callback runs out of budget after two contributions.
			const clock = sinon.useFakeTimers({ toFake: ['performance'] });
			try {
				const step = Math.ceil(IDLE_FALLBACK_BUDGET_MS * 0.6);
				const { registry, created, runners } = setupIdleTest(3, () => clock.tick(step));
				assert.strictEqual(runners.length, 1);

				runners.shift()!({ didTimeout: true, timeRemaining: () => 0 });
				assert.deepStrictEqual(created, ['idle0', 'idle1']);
				assert.strictEqual(runners.length, 1);

				runners.shift()!({ didTimeout: true, timeRemaining: () => 0 });
				assert.deepStrictEqual(created, ['idle0', 'idle1', 'idle2']);
				assert.strictEqual(runners.length, 0);

				await registry.whenRestored;
			} finally {
				clock.restore();
			}
		});

		test('budget of a timed out idle callback does not count wall-clock jumps', async () => {
			// Each contribution moves the wall clock back by a minute, which
			// must not extend the budget of the timed out callback.
			const clock = sinon.useFakeTimers({ toFake: ['Date', 'performance'] });
			try {
				const step = Math.ceil(IDLE_FALLBACK_BUDGET_MS * 0.6);
				const { registry, created, runners } = setupIdleTest(3, () => {
					clock.setSystemTime(Date.now() - 60_000);
					clock.tick(step);
				});
				assert.strictEqual(runners.length, 1);

				runners.shift()!({ didTimeout: true, timeRemaining: () => 0 });
				assert.deepStrictEqual(created, ['idle0', 'idle1']);
				assert.strictEqual(runners.length, 1);

				runners.shift()!({ didTimeout: true, timeRemaining: () => 0 });
				assert.deepStrictEqual(created, ['idle0', 'idle1', 'idle2']);
				await registry.whenRestored;
			} finally {
				clock.restore();
			}
		});

		test('creates one contribution per callback when the idle callback did not time out', async () => {
			const { registry, created, runners } = setupIdleTest(3);

			for (let i = 1; i <= 3; i++) {
				assert.strictEqual(runners.length, 1);
				runners.shift()!({ didTimeout: false, timeRemaining: () => 0 });
				assert.strictEqual(created.length, i);
			}

			await registry.whenRestored;
		});

		test('creates contributions until the idle deadline expires when the idle callback did not time out', async () => {
			// The idle period fits a bit less than two contributions, so the
			// callback reschedules after the second one.
			const clock = sinon.useFakeTimers({ toFake: ['performance'] });
			try {
				const { registry, created, runners } = setupIdleTest(3, () => clock.tick(6));
				const idleDeadline = (ms: number): IdleDeadline => {
					const end = performance.now() + ms;
					return { didTimeout: false, timeRemaining: () => Math.max(0, end - performance.now()) };
				};
				assert.strictEqual(runners.length, 1);

				runners.shift()!(idleDeadline(10));
				assert.deepStrictEqual(created, ['idle0', 'idle1']);
				assert.strictEqual(runners.length, 1);

				runners.shift()!(idleDeadline(10));
				assert.deepStrictEqual(created, ['idle0', 'idle1', 'idle2']);
				assert.strictEqual(runners.length, 0);

				await registry.whenRestored;
			} finally {
				clock.restore();
			}
		});
	});

	test('contribution on editor - editor exists before start', async function () {
		const registry = disposables.add(new WorkbenchContributionsRegistry());

		const instantiationService = workbenchInstantiationService(undefined, disposables);

		const [, editorService] = await createEditorService(instantiationService);

		const input = disposables.add(new TestFileEditorInput(URI.parse('my://resource-basics'), TEST_EDITOR_INPUT_ID));
		await editorService.openEditor(input, { pinned: true });

		registry.registerWorkbenchContribution2('a', TestContributionA, { editorTypeId: TEST_EDITOR_ID });
		registry.start(instantiationService.createChild(new ServiceCollection([IEditorService, editorService])));

		await aCreatedPromise.p;
		assert.ok(aCreated);

		registry.registerWorkbenchContribution2('b', TestContributionB, { editorTypeId: TEST_EDITOR_ID });

		const input2 = disposables.add(new TestFileEditorInput(URI.parse('my://resource-basics2'), TEST_EDITOR_INPUT_ID));
		await editorService.openEditor(input2, { pinned: true }, SIDE_GROUP);

		await bCreatedPromise.p;
		assert.ok(bCreated);
	});

	test('contribution on editor - editor does not exist before start', async function () {
		const registry = disposables.add(new WorkbenchContributionsRegistry());

		const instantiationService = workbenchInstantiationService(undefined, disposables);

		const [, editorService] = await createEditorService(instantiationService);

		const input = disposables.add(new TestFileEditorInput(URI.parse('my://resource-basics'), TEST_EDITOR_INPUT_ID));

		registry.registerWorkbenchContribution2('a', TestContributionA, { editorTypeId: TEST_EDITOR_ID });
		registry.start(instantiationService.createChild(new ServiceCollection([IEditorService, editorService])));

		await editorService.openEditor(input, { pinned: true });

		await aCreatedPromise.p;
		assert.ok(aCreated);
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});
