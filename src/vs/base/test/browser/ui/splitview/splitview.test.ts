/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { getWindow } from '../../../../browser/dom.js';
import { Orientation, Sash, SashState } from '../../../../browser/ui/sash/sash.js';
import { IView, LayoutPriority, Sizing, SplitView } from '../../../../browser/ui/splitview/splitview.js';
import { Color } from '../../../../common/color.js';
import { Emitter } from '../../../../common/event.js';
import { toDisposable } from '../../../../common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

class TestView implements IView<number> {

	private readonly _onDidChange = new Emitter<number | undefined>();
	readonly onDidChange = this._onDidChange.event;

	get minimumSize(): number { return this._minimumSize; }
	set minimumSize(size: number) { this._minimumSize = size; this._onDidChange.fire(undefined); }

	get maximumSize(): number { return this._maximumSize; }
	set maximumSize(size: number) { this._maximumSize = size; this._onDidChange.fire(undefined); }

	private _element: HTMLElement = document.createElement('div');
	get element(): HTMLElement { this._onDidGetElement.fire(); return this._element; }

	private readonly _onDidGetElement = new Emitter<void>();
	readonly onDidGetElement = this._onDidGetElement.event;

	private _size = 0;
	get size(): number { return this._size; }
	private _orthogonalSize: number | undefined = 0;
	get orthogonalSize(): number | undefined { return this._orthogonalSize; }
	private readonly _onDidLayout = new Emitter<{ size: number; orthogonalSize: number | undefined }>();
	readonly onDidLayout = this._onDidLayout.event;

	private readonly _onDidFocus = new Emitter<void>();
	readonly onDidFocus = this._onDidFocus.event;

	private readonly _onDidSetVisible = new Emitter<boolean>();
	readonly onDidSetVisible = this._onDidSetVisible.event;

	lockedSize: number | undefined = undefined;
	get sizeLock() {
		return this.lockedSize === undefined ? undefined : { min: this.lockedSize, max: this.lockedSize };
	}

	constructor(
		private _minimumSize: number,
		private _maximumSize: number,
		readonly priority: LayoutPriority = LayoutPriority.Normal
	) {
		assert(_minimumSize <= _maximumSize, 'splitview view minimum size must be <= maximum size');
	}

	/** Change both size constraints at once, as a view with a fixed width does when that width changes. */
	setSizeConstraints(minimumSize: number, maximumSize: number): void {
		this._minimumSize = minimumSize;
		this._maximumSize = maximumSize;
		this._onDidChange.fire(undefined);
	}

	setVisible(visible: boolean): void {
		this._onDidSetVisible.fire(visible);
	}

	layout(size: number, _offset: number, orthogonalSize: number | undefined): void {
		this._size = size;
		this._orthogonalSize = orthogonalSize;
		this._onDidLayout.fire({ size, orthogonalSize });
	}

	focus(): void {
		this._onDidFocus.fire();
	}

	dispose(): void {
		this._onDidChange.dispose();
		this._onDidGetElement.dispose();
		this._onDidLayout.dispose();
		this._onDidFocus.dispose();
		this._onDidSetVisible.dispose();
	}
}

class PathIndependentTestView extends TestView {
	readonly pathIndependentLayout = true;
}

function getSashes(splitview: SplitView): Sash[] {
	return splitview.sashItems.map((i: any) => i.sash) as Sash[];
}

suite('Splitview', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let container: HTMLElement;

	setup(() => {
		container = document.createElement('div');
		container.style.position = 'absolute';
		container.style.width = `${200}px`;
		container.style.height = `${200}px`;
	});

	test('empty splitview has empty DOM', () => {
		store.add(new SplitView(container));
		assert.strictEqual(container.firstElementChild!.firstElementChild!.childElementCount, 0, 'split view should be empty');
	});

	test('has views and sashes as children', () => {
		const view1 = store.add(new TestView(20, 20));
		const view2 = store.add(new TestView(20, 20));
		const view3 = store.add(new TestView(20, 20));
		const splitview = store.add(new SplitView(container));

		splitview.addView(view1, 20);
		splitview.addView(view2, 20);
		splitview.addView(view3, 20);

		let viewQuery = container.querySelectorAll('.monaco-split-view2 > .monaco-scrollable-element > .split-view-container > .split-view-view');
		assert.strictEqual(viewQuery.length, 3, 'split view should have 3 views');

		let sashQuery = container.querySelectorAll('.monaco-split-view2 > .sash-container > .monaco-sash');
		assert.strictEqual(sashQuery.length, 2, 'split view should have 2 sashes');

		splitview.removeView(2);

		viewQuery = container.querySelectorAll('.monaco-split-view2 > .monaco-scrollable-element > .split-view-container > .split-view-view');
		assert.strictEqual(viewQuery.length, 2, 'split view should have 2 views');

		sashQuery = container.querySelectorAll('.monaco-split-view2 > .sash-container > .monaco-sash');
		assert.strictEqual(sashQuery.length, 1, 'split view should have 1 sash');

		splitview.removeView(0);

		viewQuery = container.querySelectorAll('.monaco-split-view2 > .monaco-scrollable-element > .split-view-container > .split-view-view');
		assert.strictEqual(viewQuery.length, 1, 'split view should have 1 view');

		sashQuery = container.querySelectorAll('.monaco-split-view2 > .sash-container > .monaco-sash');
		assert.strictEqual(sashQuery.length, 0, 'split view should have no sashes');

		splitview.removeView(0);

		viewQuery = container.querySelectorAll('.monaco-split-view2 > .monaco-scrollable-element > .split-view-container > .split-view-view');
		assert.strictEqual(viewQuery.length, 0, 'split view should have no views');

		sashQuery = container.querySelectorAll('.monaco-split-view2 > .sash-container > .monaco-sash');
		assert.strictEqual(sashQuery.length, 0, 'split view should have no sashes');
	});

	for (const orientation of [Orientation.HORIZONTAL, Orientation.VERTICAL]) {
		test(`separators only appear between visible views (${orientation === Orientation.HORIZONTAL ? 'horizontal' : 'vertical'})`, () => {
			document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));
			const splitview = store.add(new SplitView(container, { orientation, styles: { separatorBorder: Color.red } }));
			splitview.layout(200);
			for (let i = 0; i < 3; i++) {
				splitview.addView(store.add(new TestView(20, Number.POSITIVE_INFINITY)), 60);
			}

			const readSeparators = () => Array.from(container.querySelectorAll('.split-view-view'), view => {
				const style = getWindow(container).getComputedStyle(view, '::before');
				return style.content === 'none' ? null : orientation === Orientation.HORIZONTAL ? style.width : style.height;
			});
			const initial = readSeparators();
			splitview.setViewVisible(0, false);
			const firstHidden = readSeparators();
			splitview.setViewVisible(1, false);
			const lastMaximized = readSeparators();
			splitview.setViewVisible(0, true);
			const middleHidden = readSeparators();
			splitview.setViewVisible(1, true);

			assert.deepStrictEqual({ initial, firstHidden, lastMaximized, middleHidden, restored: readSeparators() }, {
				initial: [null, '1px', '1px'],
				firstHidden: [null, null, '1px'],
				lastMaximized: [null, null, null],
				middleHidden: [null, null, '1px'],
				restored: [null, '1px', '1px']
			});
		});
	}

	test('calls view methods on addView and removeView', () => {
		const view = store.add(new TestView(20, 20));
		const splitview = store.add(new SplitView(container));

		let didLayout = false;
		store.add(view.onDidLayout(() => didLayout = true));
		store.add(view.onDidGetElement(() => undefined));

		splitview.addView(view, 20);

		assert.strictEqual(view.size, 20, 'view has right size');
		assert(didLayout, 'layout is called');
		assert(didLayout, 'render is called');
	});

	test('stretches view to viewport', () => {
		const view = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container));
		splitview.layout(200);

		splitview.addView(view, 20);
		assert.strictEqual(view.size, 200, 'view is stretched');

		splitview.layout(200);
		assert.strictEqual(view.size, 200, 'view stayed the same');

		splitview.layout(100);
		assert.strictEqual(view.size, 100, 'view is collapsed');

		splitview.layout(20);
		assert.strictEqual(view.size, 20, 'view is collapsed');

		splitview.layout(10);
		assert.strictEqual(view.size, 20, 'view is clamped');

		splitview.layout(200);
		assert.strictEqual(view.size, 200, 'view is stretched');
	});

	test('can resize views', () => {
		const view1 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view2 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view3 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container));
		splitview.layout(200);

		splitview.addView(view1, 20);
		splitview.addView(view2, 20);
		splitview.addView(view3, 20);

		assert.strictEqual(view1.size, 160, 'view1 is stretched');
		assert.strictEqual(view2.size, 20, 'view2 size is 20');
		assert.strictEqual(view3.size, 20, 'view3 size is 20');

		splitview.resizeView(1, 40);

		assert.strictEqual(view1.size, 140, 'view1 is collapsed');
		assert.strictEqual(view2.size, 40, 'view2 is stretched');
		assert.strictEqual(view3.size, 20, 'view3 stays the same');

		splitview.resizeView(0, 70);

		assert.strictEqual(view1.size, 70, 'view1 is collapsed');
		assert.strictEqual(view2.size, 40, 'view2 stays the same');
		assert.strictEqual(view3.size, 90, 'view3 is stretched');

		splitview.resizeView(2, 40);

		assert.strictEqual(view1.size, 70, 'view1 stays the same');
		assert.strictEqual(view2.size, 90, 'view2 is collapsed');
		assert.strictEqual(view3.size, 40, 'view3 is stretched');
	});

	test('reacts to view changes', () => {
		const view1 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view2 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view3 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container));
		splitview.layout(200);

		splitview.addView(view1, 20);
		splitview.addView(view2, 20);
		splitview.addView(view3, 20);

		assert.strictEqual(view1.size, 160, 'view1 is stretched');
		assert.strictEqual(view2.size, 20, 'view2 size is 20');
		assert.strictEqual(view3.size, 20, 'view3 size is 20');

		view1.maximumSize = 20;

		assert.strictEqual(view1.size, 20, 'view1 is collapsed');
		assert.strictEqual(view2.size, 20, 'view2 stays the same');
		assert.strictEqual(view3.size, 160, 'view3 is stretched');

		view3.maximumSize = 40;

		assert.strictEqual(view1.size, 20, 'view1 stays the same');
		assert.strictEqual(view2.size, 140, 'view2 is stretched');
		assert.strictEqual(view3.size, 40, 'view3 is collapsed');

		view2.maximumSize = 200;

		assert.strictEqual(view1.size, 20, 'view1 stays the same');
		assert.strictEqual(view2.size, 140, 'view2 stays the same');
		assert.strictEqual(view3.size, 40, 'view3 stays the same');

		view3.maximumSize = Number.POSITIVE_INFINITY;
		view3.minimumSize = 100;

		assert.strictEqual(view1.size, 20, 'view1 is collapsed');
		assert.strictEqual(view2.size, 80, 'view2 is collapsed');
		assert.strictEqual(view3.size, 100, 'view3 is stretched');
	});

	test('sashes are properly enabled/disabled', () => {
		const view1 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view2 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view3 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container));
		splitview.layout(200);

		splitview.addView(view1, Sizing.Distribute);
		splitview.addView(view2, Sizing.Distribute);
		splitview.addView(view3, Sizing.Distribute);

		const sashes = getSashes(splitview);
		assert.strictEqual(sashes.length, 2, 'there are two sashes');
		assert.strictEqual(sashes[0].state, SashState.Enabled, 'first sash is enabled');
		assert.strictEqual(sashes[1].state, SashState.Enabled, 'second sash is enabled');

		splitview.layout(60);
		assert.strictEqual(sashes[0].state, SashState.Disabled, 'first sash is disabled');
		assert.strictEqual(sashes[1].state, SashState.Disabled, 'second sash is disabled');

		splitview.layout(20);
		assert.strictEqual(sashes[0].state, SashState.Disabled, 'first sash is disabled');
		assert.strictEqual(sashes[1].state, SashState.Disabled, 'second sash is disabled');

		splitview.layout(200);
		assert.strictEqual(sashes[0].state, SashState.Enabled, 'first sash is enabled');
		assert.strictEqual(sashes[1].state, SashState.Enabled, 'second sash is enabled');

		view1.maximumSize = 20;
		assert.strictEqual(sashes[0].state, SashState.Disabled, 'first sash is disabled');
		assert.strictEqual(sashes[1].state, SashState.Enabled, 'second sash is enabled');

		view2.maximumSize = 20;
		assert.strictEqual(sashes[0].state, SashState.Disabled, 'first sash is disabled');
		assert.strictEqual(sashes[1].state, SashState.Disabled, 'second sash is disabled');

		view1.maximumSize = 300;
		assert.strictEqual(sashes[0].state, SashState.AtMinimum, 'first sash is enabled');
		assert.strictEqual(sashes[1].state, SashState.AtMinimum, 'second sash is enabled');

		view2.maximumSize = 200;
		assert.strictEqual(sashes[0].state, SashState.AtMinimum, 'first sash is enabled');
		assert.strictEqual(sashes[1].state, SashState.AtMinimum, 'second sash is enabled');

		splitview.resizeView(0, 40);
		assert.strictEqual(sashes[0].state, SashState.Enabled, 'first sash is enabled');
		assert.strictEqual(sashes[1].state, SashState.Enabled, 'second sash is enabled');
	});

	test('issue #35497', () => {
		const view1 = store.add(new TestView(160, Number.POSITIVE_INFINITY));
		const view2 = store.add(new TestView(66, 66));

		const splitview = store.add(new SplitView(container));
		splitview.layout(986);

		splitview.addView(view1, 142, 0);
		assert.strictEqual(view1.size, 986, 'first view is stretched');

		store.add(view2.onDidGetElement(() => {
			assert.throws(() => splitview.resizeView(1, 922));
			assert.throws(() => splitview.resizeView(1, 922));
		}));

		splitview.addView(view2, 66, 0);
		assert.strictEqual(view2.size, 66, 'second view is fixed');
		assert.strictEqual(view1.size, 986 - 66, 'first view is collapsed');

		const viewContainers = container.querySelectorAll('.split-view-view');
		assert.strictEqual(viewContainers.length, 2, 'there are two view containers');
		assert.strictEqual((viewContainers.item(0) as HTMLElement).style.height, '66px', 'second view container is 66px');
		assert.strictEqual<string>((viewContainers.item(1) as HTMLElement).style.height, `${986 - 66}px`, 'first view container is 66px');
	});

	test('automatic size distribution', () => {
		const view1 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view2 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view3 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container));
		splitview.layout(200);

		splitview.addView(view1, Sizing.Distribute);
		assert.strictEqual(view1.size, 200);

		splitview.addView(view2, 50);
		assert.deepStrictEqual([view1.size, view2.size], [150, 50]);

		splitview.addView(view3, Sizing.Distribute);
		assert.deepStrictEqual([view1.size, view2.size, view3.size], [66, 66, 68]);

		splitview.removeView(1, Sizing.Distribute);
		assert.deepStrictEqual([view1.size, view3.size], [100, 100]);
	});

	for (const orientation of [Orientation.HORIZONTAL, Orientation.VERTICAL]) {
		for (const sizing of [Sizing.Distribute, Sizing.Auto(0)]) {
			test(`${sizing.type} sizing only lays out final sizes when adding and removing views (${orientation})`, () => {
				const views = [0, 1, 2].map(() => store.add(new PathIndependentTestView(220, Number.POSITIVE_INFINITY)));
				const splitview = store.add(new SplitView(container, { orientation }));
				const layouts: number[][] = [[], [], []];
				views.forEach((view, index) => store.add(view.onDidLayout(event => layouts[index].push(event.size))));
				const takeLayouts = () => layouts.map(calls => calls.splice(0));
				splitview.layout(1200);
				splitview.addView(views[0], 1200);
				takeLayouts();

				splitview.addView(views[1], sizing);
				const addedSecond = takeLayouts();
				splitview.addView(views[2], sizing);
				const addedThird = takeLayouts();
				splitview.removeView(2, sizing);
				const removedThird = takeLayouts();
				splitview.layout(600);

				assert.deepStrictEqual({ addedSecond, addedThird, removedThird, resized: takeLayouts() }, {
					addedSecond: [[600], [600], []],
					addedThird: [[400], [400], [400]],
					removedThird: [[600], [600], []],
					resized: [[300], [300], []],
				});
			});
		}
	}

	test('distribution retains the intermediate layout unless every view is path independent', () => {
		const first = store.add(new PathIndependentTestView(220, Number.POSITIVE_INFINITY));
		const second = store.add(new TestView(220, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container));
		splitview.layout(1200);
		splitview.addView(first, 1200);
		const layouts: number[][] = [[], []];
		[first, second].forEach((view, index) => store.add(view.onDidLayout(event => layouts[index].push(event.size))));

		splitview.addView(second, Sizing.Distribute);

		assert.deepStrictEqual(layouts, [[980, 600], [220, 600]]);
	});

	test('distributed additions preserve fixed, capped, hidden and prioritized sizes', () => {
		const fixed = store.add(new PathIndependentTestView(100, 100));
		const capped = store.add(new PathIndependentTestView(100, 200));
		const flexible = store.add(new PathIndependentTestView(100, Number.POSITIVE_INFINITY, LayoutPriority.High));
		const hidden = store.add(new PathIndependentTestView(100, Number.POSITIVE_INFINITY));
		const added = store.add(new PathIndependentTestView(100, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container));
		splitview.layout(1000);
		splitview.addView(fixed, 100);
		splitview.addView(capped, 200);
		splitview.addView(flexible, 700);
		splitview.addView(hidden, Sizing.Invisible(250));
		const layouts: number[][] = [[], [], [], [], []];
		[fixed, capped, flexible, hidden, added].forEach((view, index) => store.add(view.onDidLayout(event => layouts[index].push(event.size))));

		splitview.addView(added, Sizing.Distribute);

		assert.deepStrictEqual({
			layouts,
			sizes: [0, 1, 2, 3, 4].map(index => splitview.getViewSize(index)),
			hiddenVisible: splitview.isViewVisible(3),
			hiddenCachedSize: splitview.getViewCachedVisibleSize(3),
			contentSize: splitview.contentSize,
		}, {
			layouts: [[100], [200], [400], [0], [300]],
			sizes: [100, 200, 400, 0, 300],
			hiddenVisible: false,
			hiddenCachedSize: 250,
			contentSize: 1000,
		});
	});

	test('skipLayout defers a distributed addition without notifying views', () => {
		const first = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const second = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container));
		splitview.layout(200);
		splitview.addView(first, 200);
		const calls: number[] = [];
		store.add(first.onDidLayout(event => calls.push(event.size)));
		store.add(second.onDidLayout(event => calls.push(event.size)));

		splitview.addView(second, Sizing.Distribute, 1, true);
		const deferredCalls = [...calls];
		splitview.layout(200);

		assert.deepStrictEqual({ deferredCalls, calls, contentSize: splitview.contentSize }, {
			deferredCalls: [],
			calls: [180, 20],
			contentSize: 200,
		});
	});

	test('add views before layout', () => {
		const view1 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view2 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view3 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container));

		splitview.addView(view1, 100);
		splitview.addView(view2, 75);
		splitview.addView(view3, 25);

		splitview.layout(200);
		assert.deepStrictEqual([view1.size, view2.size, view3.size], [67, 67, 66]);
	});

	test('split sizing', () => {
		const view1 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view2 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view3 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container));
		splitview.layout(200);

		splitview.addView(view1, Sizing.Distribute);
		assert.strictEqual(view1.size, 200);

		splitview.addView(view2, Sizing.Split(0));
		assert.deepStrictEqual([view1.size, view2.size], [100, 100]);

		splitview.addView(view3, Sizing.Split(1));
		assert.deepStrictEqual([view1.size, view2.size, view3.size], [100, 50, 50]);
	});

	test('split sizing 2', () => {
		const view1 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view2 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view3 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container));
		splitview.layout(200);

		splitview.addView(view1, Sizing.Distribute);
		assert.strictEqual(view1.size, 200);

		splitview.addView(view2, Sizing.Split(0));
		assert.deepStrictEqual([view1.size, view2.size], [100, 100]);

		splitview.addView(view3, Sizing.Split(0));
		assert.deepStrictEqual([view1.size, view2.size, view3.size], [50, 100, 50]);
	});

	test('proportional layout', () => {
		const view1 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view2 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container));
		splitview.layout(200);

		splitview.addView(view1, Sizing.Distribute);
		splitview.addView(view2, Sizing.Distribute);
		assert.deepStrictEqual([view1.size, view2.size], [100, 100]);

		splitview.layout(100);
		assert.deepStrictEqual([view1.size, view2.size], [50, 50]);
	});

	test('proportional layout keeps a view that keeps its size within its bounds, such as one restored at a size out of them', () => {
		class FixedView extends TestView {
			readonly proportionalLayout = false;
		}
		const fixed = store.add(new FixedView(30, 30));
		const view1 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view2 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container, { descriptor: { size: 300, views: [{ view: fixed, size: 100 }, { view: view1, size: 100 }, { view: view2, size: 100 }] } }));

		splitview.layout(300);
		const sizes = [fixed.size, view1.size, view2.size];
		splitview.layout(600);

		assert.deepStrictEqual({ sizes, grown: [fixed.size, view1.size, view2.size] }, { sizes: [30, 135, 135], grown: [30, 285, 285] });
	});

	test('disable proportional layout', () => {
		const view1 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view2 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container, { proportionalLayout: false }));
		splitview.layout(200);

		splitview.addView(view1, Sizing.Distribute);
		splitview.addView(view2, Sizing.Distribute);
		assert.deepStrictEqual([view1.size, view2.size], [100, 100]);

		splitview.layout(100);
		assert.deepStrictEqual([view1.size, view2.size], [80, 20]);
	});

	test('high layout priority', () => {
		const view1 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view2 = store.add(new TestView(20, Number.POSITIVE_INFINITY, LayoutPriority.High));
		const view3 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const splitview = store.add(new SplitView(container, { proportionalLayout: false }));
		splitview.layout(200);

		splitview.addView(view1, Sizing.Distribute);
		splitview.addView(view2, Sizing.Distribute);
		splitview.addView(view3, Sizing.Distribute);
		assert.deepStrictEqual([view1.size, view2.size, view3.size], [66, 68, 66]);

		splitview.layout(180);
		assert.deepStrictEqual([view1.size, view2.size, view3.size], [66, 48, 66]);

		splitview.layout(124);
		assert.deepStrictEqual([view1.size, view2.size, view3.size], [66, 20, 38]);

		splitview.layout(60);
		assert.deepStrictEqual([view1.size, view2.size, view3.size], [20, 20, 20]);

		splitview.layout(200);
		assert.deepStrictEqual([view1.size, view2.size, view3.size], [20, 160, 20]);
	});

	test('low layout priority', () => {
		const view1 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view2 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view3 = store.add(new TestView(20, Number.POSITIVE_INFINITY, LayoutPriority.Low));
		const splitview = store.add(new SplitView(container, { proportionalLayout: false }));
		splitview.layout(200);

		splitview.addView(view1, Sizing.Distribute);
		splitview.addView(view2, Sizing.Distribute);
		splitview.addView(view3, Sizing.Distribute);
		assert.deepStrictEqual([view1.size, view2.size, view3.size], [66, 68, 66]);

		splitview.layout(180);
		assert.deepStrictEqual([view1.size, view2.size, view3.size], [66, 48, 66]);

		splitview.layout(132);
		assert.deepStrictEqual([view1.size, view2.size, view3.size], [46, 20, 66]);

		splitview.layout(60);
		assert.deepStrictEqual([view1.size, view2.size, view3.size], [20, 20, 20]);

		splitview.layout(200);
		assert.deepStrictEqual([view1.size, view2.size, view3.size], [20, 160, 20]);
	});

	test('view changing its size constraints while a sibling is toggled does not squeeze that sibling (#334167)', () => {

		// Mirrors the workbench with the side bar on the right: the activity bar reports its new fixed width from within the visibility change of the side bar
		const editor = store.add(new TestView(20, Number.POSITIVE_INFINITY, LayoutPriority.High));
		const sideBar = store.add(new TestView(20, Number.POSITIVE_INFINITY, LayoutPriority.Low));
		const activityBar = store.add(new TestView(10, 10));
		const splitview = store.add(new SplitView(container, { proportionalLayout: false }));
		splitview.layout(200);

		splitview.addView(editor, 120);
		splitview.addView(sideBar, 70);
		splitview.addView(activityBar, 10);

		// `addView` distributes in index order too, so restore the side bar to a known starting point
		splitview.resizeView(1, 70);
		assert.deepStrictEqual([editor.size, sideBar.size, activityBar.size], [120, 70, 10]);

		store.add(sideBar.onDidSetVisible(visible => activityBar.setSizeConstraints(visible ? 10 : 12, visible ? 10 : 12)));

		splitview.setViewVisible(1, false);
		assert.deepStrictEqual([editor.size, sideBar.size, activityBar.size], [188, 0, 12]);

		splitview.setViewVisible(1, true);
		assert.deepStrictEqual([editor.size, sideBar.size, activityBar.size], [120, 70, 10]);
	});

	test('context propagates to views', () => {
		const view1 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view2 = store.add(new TestView(20, Number.POSITIVE_INFINITY));
		const view3 = store.add(new TestView(20, Number.POSITIVE_INFINITY, LayoutPriority.Low));
		const splitview = store.add(new SplitView<number>(container, { proportionalLayout: false }));
		splitview.layout(200);

		splitview.addView(view1, Sizing.Distribute);
		splitview.addView(view2, Sizing.Distribute);
		splitview.addView(view3, Sizing.Distribute);

		splitview.layout(200, 100);
		assert.deepStrictEqual([view1.orthogonalSize, view2.orthogonalSize, view3.orthogonalSize], [100, 100, 100]);
	});

	suite('locked size', () => {

		/** Mirrors the middle row of the workbench: activity bar, primary side bar, editor area, secondary side bar. */
		function createWorkbenchRow(
			initialSizes = [10, 70, 80, 40],
			locks?: { readonly sideBar?: number; readonly editor?: number },
			sideBarMaximum = Number.POSITIVE_INFINITY,
			auxiliaryBarMaximum = Number.POSITIVE_INFINITY
		) {
			const activityBar = store.add(new TestView(10, 10));
			const sideBar = store.add(new TestView(20, sideBarMaximum, LayoutPriority.Low));
			const editor = store.add(new TestView(50, Number.POSITIVE_INFINITY, LayoutPriority.High));
			const auxiliaryBar = store.add(new TestView(20, auxiliaryBarMaximum, LayoutPriority.Low));
			sideBar.lockedSize = locks?.sideBar;
			editor.lockedSize = locks?.editor;
			const width = initialSizes.reduce((sum, size) => sum + size, 0);
			const splitview = store.add(new SplitView(container, {
				proportionalLayout: false,
				descriptor: {
					size: width,
					views: [activityBar, sideBar, editor, auxiliaryBar].map((view, i) => ({ view, size: initialSizes[i] }))
				}
			}));
			splitview.layout(width);

			const sizes = () => [activityBar.size, sideBar.size, editor.size, auxiliaryBar.size];

			return { splitview, sideBar, editor, auxiliaryBar, sizes };
		}

		test('a locked descriptor respects minimum sizes on first layout at the saved width', () => {
			const { sizes } = createWorkbenchRow([10, 70, 10, 40], { sideBar: 70 });
			assert.deepStrictEqual(sizes(), [10, 50, 50, 20]);
		});

		test('a locked descriptor gives excess width to unlocked views up to their maximums', () => {
			const { sizes } = createWorkbenchRow([10, 20, 150, 20], { editor: 80 }, 40, 60);
			assert.deepStrictEqual(sizes(), [10, 40, 90, 60]);
		});

		test('a view with a low priority loses the size squeezed from it when there is no locked size', () => {
			const { splitview, sizes } = createWorkbenchRow();

			splitview.layout(120);
			assert.deepStrictEqual(sizes(), [10, 20, 50, 40]);

			splitview.layout(200);
			assert.deepStrictEqual(sizes(), [10, 20, 130, 40], 'growing only grows the view with a high priority');
		});

		test('a locked view shrinks only after unlocked views and reclaims its locked size on restore', () => {
			const { splitview, sideBar, sizes } = createWorkbenchRow();
			sideBar.lockedSize = 70;

			// Unlocked editor (80 -> 50) and unlocked auxiliaryBar (40 -> 20) shrink before locked sideBar (70 -> 40)
			splitview.layout(120);
			assert.deepStrictEqual(sizes(), [10, 40, 50, 20]);

			// Growing restores locked sideBar (40 -> 70) first, then gives remainder to unlocked high-priority editor
			splitview.layout(200);
			assert.deepStrictEqual(sizes(), [10, 70, 100, 20]);
		});

		test('a locked view only takes back up to its locked size and does not grow beyond it', () => {
			const { splitview, sideBar, sizes } = createWorkbenchRow();
			sideBar.lockedSize = 70;

			splitview.layout(120);
			splitview.layout(140);
			assert.deepStrictEqual(sizes(), [10, 60, 50, 20]);

			splitview.layout(250);
			assert.deepStrictEqual(sizes(), [10, 70, 150, 20], 'a locked view does not grow beyond its locked size');
		});

		test('locking a high-priority center view protects it on both shrink and grow', () => {
			const { splitview, editor, sizes } = createWorkbenchRow();
			editor.lockedSize = 80;

			// Shrinking takes from unlocked sideBar and auxiliaryBar before touching locked editor
			splitview.layout(150);
			assert.deepStrictEqual(sizes(), [10, 20, 80, 40]);

			// Further shrinking squeezes remaining unlocked auxiliaryBar (40 -> 20) then locked editor (80 -> 50)
			splitview.layout(100);
			assert.deepStrictEqual(sizes(), [10, 20, 50, 20]);

			// Growing restores locked editor (50 -> 80) first, then gives remaining growth to unlocked views
			splitview.layout(200);
			assert.strictEqual(editor.size, 80);
			assert.strictEqual(sizes().reduce((a, b) => a + b, 0), 200);
		});

		test('locking both side bars restores the exact original layout after shrink and restore', () => {
			const { splitview, sideBar, auxiliaryBar, sizes } = createWorkbenchRow();
			sideBar.lockedSize = 70;
			auxiliaryBar.lockedSize = 40;

			splitview.layout(100);
			assert.deepStrictEqual(sizes(), [10, 20, 50, 20]);

			splitview.layout(160);
			assert.deepStrictEqual(sizes(), [10, 70, 50, 30], 'the views take back the space in their order');

			splitview.layout(200);
			assert.deepStrictEqual(sizes(), [10, 70, 80, 40]);
		});

		test('locking all flexible views sheds excess when shrinking back from an oversized layout', () => {
			const { splitview, sideBar, editor, auxiliaryBar, sizes } = createWorkbenchRow();
			sideBar.lockedSize = 70;
			editor.lockedSize = 80;
			auxiliaryBar.lockedSize = 40;

			// Growing past sum of locked sizes gives overflow to high-priority editor
			splitview.layout(250);
			assert.deepStrictEqual(sizes(), [10, 70, 130, 40]);

			// Shrinking back sheds editor's excess above locked target before touching side bars
			splitview.layout(200);
			assert.deepStrictEqual(sizes(), [10, 70, 80, 40]);

			// Shrinking below sum of locked sizes squeezes and restoring brings back exact targets
			splitview.layout(100);
			assert.deepStrictEqual(sizes(), [10, 20, 50, 20]);

			splitview.layout(200);
			assert.deepStrictEqual(sizes(), [10, 70, 80, 40]);
		});

		test('a locked size is kept within the size constraints of the view', () => {
			const { splitview, sideBar, sizes } = createWorkbenchRow();
			sideBar.lockedSize = 70;
			sideBar.maximumSize = 60;

			splitview.layout(200);
			assert.deepStrictEqual(sizes(), [10, 60, 90, 40]);
		});

		test('a hidden locked view stays hidden and re-opens at its locked size even if hidden while squeezed', () => {
			const { splitview, sideBar, sizes } = createWorkbenchRow();
			sideBar.lockedSize = 70;

			// Squeeze, hide while squeezed, restore container, then show again
			splitview.layout(100);
			assert.strictEqual(sideBar.size, 20);

			splitview.setViewVisible(1, false);
			splitview.layout(200);
			assert.strictEqual(splitview.isViewVisible(1), false);

			splitview.setViewVisible(1, true);
			assert.strictEqual(sideBar.size, 70);
			assert.strictEqual(sizes().reduce((a, b) => a + b, 0), 200);
		});

		test('hiding a sibling while a locked view is squeezed immediately restores the locked view', () => {
			const { splitview, sideBar, sizes } = createWorkbenchRow();
			sideBar.lockedSize = 70;

			splitview.layout(120);
			assert.deepStrictEqual(sizes(), [10, 40, 50, 20]);

			splitview.setViewVisible(3, false);
			assert.deepStrictEqual(sizes(), [10, 60, 50, 0]);
		});

		test('unlocking a view stops it from taking its size back', () => {
			const { splitview, sideBar, sizes } = createWorkbenchRow();
			sideBar.lockedSize = 70;

			splitview.layout(100);
			assert.strictEqual(sideBar.size, 20);
			sideBar.lockedSize = undefined;

			splitview.layout(200);
			assert.deepStrictEqual(sizes(), [10, 20, 150, 20]);
		});
	});
});
