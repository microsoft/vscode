/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../common/async.js';
import { toDisposable } from '../../../../common/lifecycle.js';
import { DEFAULT_PANE_HEADER_SIZE, Pane, PaneView, setGlobalPaneHeaderSize } from '../../../../browser/ui/splitview/paneview.js';
import { runWithFakedTimers } from '../../../common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

class TestPane extends Pane {

	lastLayout: { height: number; width: number } | undefined;

	constructor(expanded = true) {
		super({ title: 'Test', minimumBodySize: 10, maximumBodySize: 100, expanded });
		this.render();
	}

	protected renderHeader(container: HTMLElement): void { }
	protected renderBody(container: HTMLElement): void { }

	protected layoutBody(height: number, width: number): void {
		this.lastLayout = { height, width };
	}
}

suite('Paneview', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => setGlobalPaneHeaderSize(DEFAULT_PANE_HEADER_SIZE));

	test('uses the global pane header size', () => {
		const pane = store.add(new TestPane());
		pane.orthogonalSize = 200;

		const defaultSizes = { minimumSize: pane.minimumSize, maximumSize: pane.maximumSize };
		pane.layout(50);
		const defaultLayout = pane.lastLayout;

		setGlobalPaneHeaderSize(28);

		const overrideSizes = { minimumSize: pane.minimumSize, maximumSize: pane.maximumSize };
		pane.layout(50);

		assert.deepStrictEqual({
			defaultSizes,
			defaultLayout,
			overrideSizes,
			overrideLayout: pane.lastLayout,
		}, {
			defaultSizes: { minimumSize: 32, maximumSize: 122 },
			defaultLayout: { height: 28, width: 200 },
			overrideSizes: { minimumSize: 38, maximumSize: 128 },
			overrideLayout: { height: 22, width: 200 },
		});
	});

	test('reclamps a collapsed pane when the global header size changes', () => {
		const paneView = store.add(new PaneView(document.createElement('div')));
		const pane = store.add(new TestPane(false));
		paneView.addPane(pane, pane.minimumSize);
		paneView.layout(100, 200);
		const defaultSize = paneView.getPaneSize(pane);

		setGlobalPaneHeaderSize(28);
		paneView.layout(100, 200);
		const overrideSize = paneView.getPaneSize(pane);

		setGlobalPaneHeaderSize(DEFAULT_PANE_HEADER_SIZE);
		paneView.layout(100, 200);

		assert.deepStrictEqual({ defaultSize, overrideSize, restoredSize: paneView.getPaneSize(pane) }, {
			defaultSize: 22,
			overrideSize: 28,
			restoredSize: 22,
		});
	});

	test('reveals a pane once its expansion animation ends', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const paneView = store.add(new PaneView(document.createElement('div')));
		const panes = [store.add(new TestPane(true)), store.add(new TestPane(false)), store.add(new TestPane(false))];
		for (const pane of panes) {
			paneView.addPane(pane, pane.minimumSize);
		}
		paneView.layout(70, 200);

		let scrollTop = 0;
		store.add(paneView.onDidScroll(e => scrollTop = e.scrollTop));
		panes[2].setExpanded(true);
		const scrollTopWhileAnimating = scrollTop;
		await timeout(200);

		assert.deepStrictEqual({ scrollTopWhileAnimating, scrollTop, sizes: panes.map(pane => paneView.getPaneSize(pane)) }, {
			scrollTopWhileAnimating: 0,
			scrollTop: 16,
			sizes: [32, 22, 32],
		});
	}));

	test('does not reveal an expanding pane once focus moves to another pane', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const container = document.createElement('div');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		const paneView = store.add(new PaneView(container));
		const panes = [store.add(new TestPane(true)), store.add(new TestPane(false)), store.add(new TestPane(false))];
		for (const pane of panes) {
			paneView.addPane(pane, pane.minimumSize);
		}
		paneView.layout(50, 200);

		let scrollTop = 0;
		store.add(paneView.onDidScroll(e => scrollTop = e.scrollTop));
		const headers = panes.map(pane => pane.element.querySelector<HTMLElement>('.pane-header')!);
		headers[1].focus({ preventScroll: true });
		panes[1].setExpanded(true);
		headers[0].focus({ preventScroll: true });
		await timeout(200);

		assert.deepStrictEqual({ scrollTop, focusedFirstHeader: document.activeElement === headers[0] }, {
			scrollTop: 0,
			focusedFirstHeader: true,
		});
	}));
});
