/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { DecorationsService } from '../../browser/decorationsService.js';
import { IDecorationsProvider, IDecorationData } from '../../common/decorations.js';
import { URI } from '../../../../../base/common/uri.js';
import { Event, Emitter } from '../../../../../base/common/event.js';
import * as resources from '../../../../../base/common/resources.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import * as DOM from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';

suite('DecorationsService', function () {

	let service: DecorationsService;

	setup(function () {
		service = new DecorationsService(
			new class extends mock<IUriIdentityService>() {
				override extUri = resources.extUri;
			},
			new TestThemeService()
		);
	});

	teardown(function () {
		sinon.restore();
		service.dispose();
	});

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('Clears cached entries for resources that no longer exist', () => {
		const resource = URI.parse('vscode-terminal:/test/1');
		const otherResource = URI.parse('vscode-terminal:/test/2');
		let calls = 0;
		store.add(service.registerDecorationsProvider({
			label: 'Test',
			onDidChange: Event.None,
			provideDecorations: () => {
				calls++;
				return undefined;
			}
		}));
		service.getDecoration(resource, false);
		service.getDecoration(otherResource, false);
		service.clearCachedDecorations(resource);
		service.clearCachedDecorations(resource);
		service.getDecoration(otherResource, false);
		const cache = Reflect.get(service, '_data') as { get(uri: URI): object | undefined };
		assert.deepStrictEqual({ cached: cache.get(resource), otherCached: !!cache.get(otherResource), calls }, {
			cached: undefined, otherCached: true, calls: 2
		});
	});

	test('Cancels cleared requests and ignores their late results', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
		try {
			const resource = URI.parse('vscode-terminal:/test/1');
			const pending = new DeferredPromise<IDecorationData>();
			let cancelled = false;
			let changes = 0;
			store.add(service.onDidChangeDecorations(() => changes++));
			store.add(service.registerDecorationsProvider({
				label: 'Test',
				onDidChange: Event.None,
				provideDecorations: (_uri, token) => {
					store.add(token.onCancellationRequested(() => cancelled = true));
					return pending.p;
				}
			}));
			changes = 0;
			service.getDecoration(resource, false);
			service.clearCachedDecorations(resource);
			await clock.runAllAsync();
			assert.strictEqual(changes, 1);
			await pending.complete({ tooltip: 'stale' });
			await clock.runAllAsync();
			const cache = Reflect.get(service, '_data') as { get(uri: URI): object | undefined };
			assert.deepStrictEqual({ cancelled, cached: cache.get(resource), changes }, { cancelled: true, cached: undefined, changes: 1 });
		} finally {
			clock.restore();
		}
	});

	test('Notifies parents when cleared decorations no longer bubble', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
		try {
			const resource = URI.parse('test:/parent/child');
			const parent = URI.parse('test:/parent');
			store.add(service.registerDecorationsProvider({
				label: 'Test',
				onDidChange: Event.None,
				provideDecorations: uri => uri.toString() === resource.toString() ? { letter: 'M', bubble: true } : undefined
			}));
			service.getDecoration(resource, false)?.dispose();
			await clock.runAllAsync();
			const changed = Event.toPromise(service.onDidChangeDecorations);
			service.clearCachedDecorations(resource);
			await clock.runAllAsync();
			assert.deepStrictEqual({ affectsParent: (await changed).affectsResource(parent), decoration: service.getDecoration(parent, true) }, {
				affectsParent: true, decoration: undefined
			});
		} finally {
			clock.restore();
		}
	});


	test('Async provider, async/evented result', function () {

		return runWithFakedTimers({}, async function () {

			const uri = URI.parse('foo:bar');
			let callCounter = 0;

			const reg = service.registerDecorationsProvider(new class implements IDecorationsProvider {
				readonly label: string = 'Test';
				readonly onDidChange: Event<readonly URI[]> = Event.None;
				provideDecorations(uri: URI) {
					callCounter += 1;
					return new Promise<IDecorationData>(resolve => {
						setTimeout(() => resolve({
							color: 'someBlue',
							tooltip: 'T',
							strikethrough: true
						}));
					});
				}
			});

			// trigger -> async
			assert.strictEqual(service.getDecoration(uri, false), undefined);
			assert.strictEqual(callCounter, 1);

			// event when result is computed
			const e = await Event.toPromise(service.onDidChangeDecorations);
			assert.strictEqual(e.affectsResource(uri), true);
			// sync result
			assert.deepStrictEqual(service.getDecoration(uri, false)!.tooltip, 'T');
			assert.deepStrictEqual(service.getDecoration(uri, false)!.strikethrough, true);
			assert.strictEqual(callCounter, 1);

			reg.dispose();
		});
	});

	test('Sync provider, sync result', function () {

		const uri = URI.parse('foo:bar');
		let callCounter = 0;

		const reg = service.registerDecorationsProvider(new class implements IDecorationsProvider {
			readonly label: string = 'Test';
			readonly onDidChange: Event<readonly URI[]> = Event.None;
			provideDecorations(uri: URI) {
				callCounter += 1;
				return { color: 'someBlue', tooltip: 'Z' };
			}
		});

		// trigger -> sync
		assert.deepStrictEqual(service.getDecoration(uri, false)!.tooltip, 'Z');
		assert.deepStrictEqual(service.getDecoration(uri, false)!.strikethrough, false);
		assert.strictEqual(callCounter, 1);

		reg.dispose();
	});

	test('Classifies text, icon, and bubbled badges', function () {
		const textUri = URI.parse('file:///text.txt');
		const iconUri = URI.parse('file:///icon.txt');
		const parentUri = URI.parse('file:///folder/');
		const childUri = URI.parse('file:///folder/child.txt');
		const decorationData = new Map<string, IDecorationData>([
			[textUri.toString(), { letter: 'M' }],
			[iconUri.toString(), { letter: Codicon.lockSmall }],
			[childUri.toString(), { letter: 'M', bubble: true }],
		]);
		const registration = service.registerDecorationsProvider({
			label: 'Badge types',
			onDidChange: Event.None,
			provideDecorations: resource => decorationData.get(resource.toString()),
		});
		const problems = service.registerDecorationsProvider({
			label: 'Problems',
			onDidChange: Event.None,
			provideDecorations: resource => resource.toString() === textUri.toString() ? { letter: '2', weight: 10 } : undefined,
		});

		const textDecoration = service.getDecoration(textUri, false)!;
		const iconDecoration = service.getDecoration(iconUri, false)!;
		service.getDecoration(childUri, false)?.dispose();
		const bubbleDecoration = service.getDecoration(parentUri, true)!;

		assert.deepStrictEqual(
			[textDecoration, iconDecoration, bubbleDecoration].map(({ isTextBadge, badgeText }) => ({ isTextBadge, badgeText })),
			[{ isTextBadge: true, badgeText: '2, M' }, { isTextBadge: false, badgeText: undefined }, { isTextBadge: false, badgeText: undefined }]
		);

		textDecoration.dispose();
		iconDecoration.dispose();
		bubbleDecoration.dispose();
		registration.dispose();
		problems.dispose();
	});

	test('Falls back to lower-weight decoration color when a theme color is undefined', function () {

		const uri = URI.parse('foo:/folder/file');
		const parentUri = URI.parse('foo:/folder/');
		const highPriority = service.registerDecorationsProvider({
			label: 'High priority',
			onDidChange: Event.None,
			provideDecorations: resource => resource.toString() === uri.toString() ? { color: 'highPriorityColor', weight: 10, letter: 'H', bubble: true } : undefined
		});
		const lowPriority = service.registerDecorationsProvider({
			label: 'Low priority',
			onDidChange: Event.None,
			provideDecorations: resource => resource.toString() === uri.toString() ? { color: 'lowPriorityColor', weight: 5, letter: 'L', bubble: true } : undefined
		});

		const decoration = service.getDecoration(uri, false)!;
		const bubbleDecoration = service.getDecoration(parentUri, true)!;
		for (const [className, pseudoElement] of [
			[decoration.labelClassName, undefined],
			[decoration.badgeClassName, '::after'],
			[bubbleDecoration.badgeClassName, '::after']
		] as const) {
			const element = document.createElement('div');
			element.className = className;
			element.style.setProperty('--vscode-lowPriorityColor', '#ff0000');
			document.body.appendChild(element);

			assert.strictEqual(DOM.getWindow(element).getComputedStyle(element, pseudoElement).color, 'rgb(255, 0, 0)');
			element.remove();
		}

		decoration.dispose();
		bubbleDecoration.dispose();
		highPriority.dispose();
		lowPriority.dispose();
	});

	test('Clear decorations on provider dispose', async function () {
		return runWithFakedTimers({}, async function () {

			const uri = URI.parse('foo:bar');
			let callCounter = 0;

			const reg = service.registerDecorationsProvider(new class implements IDecorationsProvider {
				readonly label: string = 'Test';
				readonly onDidChange: Event<readonly URI[]> = Event.None;
				provideDecorations(uri: URI) {
					callCounter += 1;
					return { color: 'someBlue', tooltip: 'J' };
				}
			});

			// trigger -> sync
			assert.deepStrictEqual(service.getDecoration(uri, false)!.tooltip, 'J');
			assert.strictEqual(callCounter, 1);

			// un-register -> ensure good event
			let didSeeEvent = false;
			const p = new Promise<void>(resolve => {
				const l = service.onDidChangeDecorations(e => {
					assert.strictEqual(e.affectsResource(uri), true);
					assert.deepStrictEqual(service.getDecoration(uri, false), undefined);
					assert.strictEqual(callCounter, 1);
					didSeeEvent = true;
					l.dispose();
					resolve();
				});
			});
			reg.dispose(); // will clear all data
			await p;
			assert.strictEqual(didSeeEvent, true);

		});
	});

	test('No default bubbling', function () {

		let reg = service.registerDecorationsProvider({
			label: 'Test',
			onDidChange: Event.None,
			provideDecorations(uri: URI) {
				return uri.path.match(/\.txt/)
					? { tooltip: '.txt', weight: 17 }
					: undefined;
			}
		});

		const childUri = URI.parse('file:///some/path/some/file.txt');

		let deco = service.getDecoration(childUri, false)!;
		assert.strictEqual(deco.tooltip, '.txt');

		deco = service.getDecoration(childUri.with({ path: 'some/path/' }), true)!;
		assert.strictEqual(deco, undefined);
		reg.dispose();

		// bubble
		reg = service.registerDecorationsProvider({
			label: 'Test',
			onDidChange: Event.None,
			provideDecorations(uri: URI) {
				return uri.path.match(/\.txt/)
					? { tooltip: '.txt.bubble', weight: 71, bubble: true }
					: undefined;
			}
		});

		deco = service.getDecoration(childUri, false)!;
		assert.strictEqual(deco.tooltip, '.txt.bubble');

		deco = service.getDecoration(childUri.with({ path: 'some/path/' }), true)!;
		assert.strictEqual(typeof deco.tooltip, 'string');
		reg.dispose();
	});

	test('Decorations not showing up for second root folder #48502', async function () {

		let cancelCount = 0;
		let callCount = 0;

		const provider = new class implements IDecorationsProvider {

			_onDidChange = new Emitter<URI[]>();
			readonly onDidChange: Event<readonly URI[]> = this._onDidChange.event;

			label: string = 'foo';

			provideDecorations(uri: URI, token: CancellationToken): Promise<IDecorationData> {

				store.add(token.onCancellationRequested(() => {
					cancelCount += 1;
				}));

				return new Promise(resolve => {
					callCount += 1;
					setTimeout(() => {
						resolve({ letter: 'foo' });
					}, 10);
				});
			}
		};

		const reg = service.registerDecorationsProvider(provider);

		const uri = URI.parse('foo://bar');
		const d1 = service.getDecoration(uri, false);

		provider._onDidChange.fire([uri]);
		const d2 = service.getDecoration(uri, false);

		assert.strictEqual(cancelCount, 1);
		assert.strictEqual(callCount, 2);

		d1?.dispose();
		d2?.dispose();
		reg.dispose();
	});

	test('Decorations not bubbling... #48745', function () {

		const reg = service.registerDecorationsProvider({
			label: 'Test',
			onDidChange: Event.None,
			provideDecorations(uri: URI) {
				if (uri.path.match(/hello$/)) {
					return { tooltip: 'FOO', weight: 17, bubble: true };
				} else {
					return new Promise<IDecorationData>(_resolve => { });
				}
			}
		});

		const data1 = service.getDecoration(URI.parse('a:b/'), true);
		assert.ok(!data1);

		const data2 = service.getDecoration(URI.parse('a:b/c.hello'), false)!;
		assert.ok(data2.tooltip);

		const data3 = service.getDecoration(URI.parse('a:b/'), true);
		assert.ok(data3);


		reg.dispose();
	});

	test('Folder decorations don\'t go away when file with problems is deleted #61919 (part1)', function () {

		const emitter = new Emitter<URI[]>();
		let gone = false;
		const reg = service.registerDecorationsProvider({
			label: 'Test',
			onDidChange: emitter.event,
			provideDecorations(uri: URI) {
				if (!gone && uri.path.match(/file.ts$/)) {
					return { tooltip: 'FOO', weight: 17, bubble: true };
				}
				return undefined;
			}
		});

		const uri = URI.parse('foo:/folder/file.ts');
		const uri2 = URI.parse('foo:/folder/');
		let data = service.getDecoration(uri, true)!;
		assert.strictEqual(data.tooltip, 'FOO');

		data = service.getDecoration(uri2, true)!;
		assert.ok(data.tooltip); // emphazied items...

		gone = true;
		emitter.fire([uri]);

		data = service.getDecoration(uri, true)!;
		assert.strictEqual(data, undefined);

		data = service.getDecoration(uri2, true)!;
		assert.strictEqual(data, undefined);

		reg.dispose();
	});

	test('Folder decorations don\'t go away when file with problems is deleted #61919 (part2)', function () {

		return runWithFakedTimers({}, async function () {

			const emitter = new Emitter<URI[]>();
			let gone = false;
			const reg = service.registerDecorationsProvider({
				label: 'Test',
				onDidChange: emitter.event,
				provideDecorations(uri: URI) {
					if (!gone && uri.path.match(/file.ts$/)) {
						return { tooltip: 'FOO', weight: 17, bubble: true };
					}
					return undefined;
				}
			});

			const uri = URI.parse('foo:/folder/file.ts');
			const uri2 = URI.parse('foo:/folder/');
			let data = service.getDecoration(uri, true)!;
			assert.strictEqual(data.tooltip, 'FOO');

			data = service.getDecoration(uri2, true)!;
			assert.ok(data.tooltip); // emphazied items...

			return new Promise<void>((resolve, reject) => {
				const l = service.onDidChangeDecorations(e => {
					l.dispose();
					try {
						assert.ok(e.affectsResource(uri));
						assert.ok(e.affectsResource(uri2));
						resolve();
						reg.dispose();
					} catch (err) {
						reject(err);
						reg.dispose();
					}
				});
				gone = true;
				emitter.fire([uri]);
			});
		});
	});

	test('FileDecorationProvider intermittently fails #133210', async function () {

		const invokeOrder: string[] = [];

		store.add(service.registerDecorationsProvider(new class {
			label = 'Provider-1';
			onDidChange = Event.None;
			provideDecorations() {
				invokeOrder.push(this.label);
				return undefined;
			}
		}));

		store.add(service.registerDecorationsProvider(new class {
			label = 'Provider-2';
			onDidChange = Event.None;
			provideDecorations() {
				invokeOrder.push(this.label);
				return undefined;
			}
		}));

		service.getDecoration(URI.parse('test://me/path'), false);

		assert.deepStrictEqual(invokeOrder, ['Provider-2', 'Provider-1']);
	});
});
