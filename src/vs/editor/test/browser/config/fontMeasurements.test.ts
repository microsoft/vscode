/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { getWindowId, registerWindow } from '../../../../base/browser/dom.js';
import { ensureCodeWindow, mainWindow } from '../../../../base/browser/window.js';
import { timeout } from '../../../../base/common/async.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CharWidthRequest } from '../../../browser/config/charWidthReader.js';
import { applyFontInfo } from '../../../browser/config/domFontInfo.js';
import { FontMeasurementsImpl, ISerializedFontInfo } from '../../../browser/config/fontMeasurements.js';
import { EditorFontLigatures } from '../../../common/config/editorOptions.js';
import { FontInfo, SERIALIZED_FONT_INFO_VERSION } from '../../../common/config/fontInfo.js';

suite('FontMeasurements', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => {
		sinon.restore();
	});

	const restoredFontInfo: ISerializedFontInfo = {
		version: SERIALIZED_FONT_INFO_VERSION,
		pixelRatio: 1,
		fontFamily: 'monospace',
		fontWeight: 'normal',
		fontSize: 14,
		fontFeatureSettings: '"liga" off, "calt" off',
		fontVariationSettings: 'normal',
		lineHeight: 19,
		letterSpacing: 0,
		isMonospace: true,
		typicalHalfwidthCharacterWidth: 8,
		typicalFullwidthCharacterWidth: 14,
		canUseHalfwidthRightwardsArrow: true,
		spaceWidth: 8,
		middotWidth: 8,
		wsmiddotWidth: 14,
		maxDigitWidth: 8,
	};

	function createAuxiliaryWindow() {
		const iframe = document.createElement('iframe');
		document.body.appendChild(iframe);
		store.add(toDisposable(() => iframe.remove()));
		const auxiliaryWindow = iframe.contentWindow!;
		ensureCodeWindow(auxiliaryWindow, 999);
		const registration = store.add(registerWindow(auxiliaryWindow));
		return { auxiliaryWindow, registration };
	}

	function hasCache(fontMeasurements: FontMeasurementsImpl, targetWindow: Window): boolean {
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Inspect cache presence without allocating a cache through the public API.
		return fontMeasurements['_cache'].has(getWindowId(targetWindow));
	}

	function assertLigatureClassification(probe: string, widthDifference: number, isMonospace: boolean): void {
		const measuredLigatures: string[] = [];
		sinon.stub(CharWidthRequest.prototype, 'fulfill').callsFake(function (this: CharWidthRequest) {
			this.width = 8 * this.chr.length + (this.chr === probe ? widthDifference : 0);
			if (this.chr.length > 1) {
				measuredLigatures.push(this.chr);
			}
		});
		const fontMeasurements = store.add(new FontMeasurementsImpl());
		const options = new FontInfo({ ...restoredFontInfo, fontFeatureSettings: EditorFontLigatures.ON }, false);
		const fontInfo = fontMeasurements.readFontInfo(mainWindow, options);

		assert.deepStrictEqual({
			isMonospace: fontInfo.isMonospace,
			measuredLigatures,
		}, {
			isMonospace,
			measuredLigatures: ['fi', '<=', '=>', '==='],
		});
	}

	test('classifies width-preserving fi ligatures as monospace', () => {
		assertLigatureClassification('fi', 0, true);
	});

	test('classifies fi ligatures narrower just inside the tolerance as monospace', () => {
		assertLigatureClassification('fi', -0.004, true);
	});

	test('classifies fi ligatures wider just inside the tolerance as monospace', () => {
		assertLigatureClassification('fi', 0.004, true);
	});

	test('classifies fi ligatures narrower just outside the tolerance as non-monospace', () => {
		assertLigatureClassification('fi', -0.006, false);
	});

	test('classifies fi ligatures wider just outside the tolerance as non-monospace', () => {
		assertLigatureClassification('fi', 0.006, false);
	});

	test('classifies width-preserving <= ligatures as monospace', () => {
		assertLigatureClassification('<=', 0, true);
	});

	test('classifies <= ligatures narrower just inside the tolerance as monospace', () => {
		assertLigatureClassification('<=', -0.004, true);
	});

	test('classifies <= ligatures wider just inside the tolerance as monospace', () => {
		assertLigatureClassification('<=', 0.004, true);
	});

	test('classifies <= ligatures narrower just outside the tolerance as non-monospace', () => {
		assertLigatureClassification('<=', -0.006, false);
	});

	test('classifies <= ligatures wider just outside the tolerance as non-monospace', () => {
		assertLigatureClassification('<=', 0.006, false);
	});

	test('classifies width-preserving => ligatures as monospace', () => {
		assertLigatureClassification('=>', 0, true);
	});

	test('classifies => ligatures narrower just inside the tolerance as monospace', () => {
		assertLigatureClassification('=>', -0.004, true);
	});

	test('classifies => ligatures wider just inside the tolerance as monospace', () => {
		assertLigatureClassification('=>', 0.004, true);
	});

	test('classifies => ligatures narrower just outside the tolerance as non-monospace', () => {
		assertLigatureClassification('=>', -0.006, false);
	});

	test('classifies => ligatures wider just outside the tolerance as non-monospace', () => {
		assertLigatureClassification('=>', 0.006, false);
	});

	test('classifies width-preserving === ligatures as monospace', () => {
		assertLigatureClassification('===', 0, true);
	});

	test('classifies === ligatures narrower just inside the tolerance as monospace', () => {
		assertLigatureClassification('===', -0.004, true);
	});

	test('classifies === ligatures wider just inside the tolerance as monospace', () => {
		assertLigatureClassification('===', 0.004, true);
	});

	test('classifies === ligatures narrower just outside the tolerance as non-monospace', () => {
		assertLigatureClassification('===', -0.006, false);
	});

	test('classifies === ligatures wider just outside the tolerance as non-monospace', () => {
		assertLigatureClassification('===', 0.006, false);
	});

	test('measures the fullwidth character width with a CJK ideograph', () => {
		sinon.stub(CharWidthRequest.prototype, 'fulfill').callsFake(function (this: CharWidthRequest) {
			// U+FF4D (fullwidth m) stands in for a glyph that falls back to another font.
			this.width = this.chr === '一' ? 16 : this.chr === 'ｍ' ? 12 : 8 * this.chr.length;
		});
		const fontMeasurements = store.add(new FontMeasurementsImpl());
		const fontInfo = fontMeasurements.readFontInfo(mainWindow, new FontInfo(restoredFontInfo, false));

		assert.strictEqual(fontInfo.typicalFullwidthCharacterWidth, 16);
	});

	test('measures fullwidth characters without wrapping at high editor zoom', () => {
		const fontMeasurements = store.add(new FontMeasurementsImpl());
		const options = new FontInfo({ ...restoredFontInfo, fontSize: 300, lineHeight: 400 }, false);
		const reference = document.createElement('span');
		applyFontInfo(reference, options);
		reference.textContent = '\u4e00';
		document.body.appendChild(reference);
		store.add(toDisposable(() => reference.remove()));

		const measured = fontMeasurements.readFontInfo(mainWindow, options);
		assert.ok(Math.abs(measured.typicalFullwidthCharacterWidth - reference.offsetWidth) < 1);
	});

	test('releases readings for unregistered windows without invalidating the main window', () => {
		const fontMeasurements = store.add(new FontMeasurementsImpl());
		const { auxiliaryWindow, registration } = createAuxiliaryWindow();
		const options = new FontInfo(restoredFontInfo, false);
		const mainFont = fontMeasurements.readFontInfo(mainWindow, options);
		const auxiliaryFont = fontMeasurements.readFontInfo(auxiliaryWindow, options);
		assert.strictEqual(auxiliaryFont.isTrusted, true);

		registration.dispose();

		assert.deepStrictEqual({
			closedCache: hasCache(fontMeasurements, auxiliaryWindow),
			live: fontMeasurements.serializeFontInfo(mainWindow),
			liveCachePreserved: fontMeasurements.readFontInfo(mainWindow, options) === mainFont,
		}, {
			closedCache: false,
			live: [mainFont],
			liveCachePreserved: true,
		});
	});

	test('does not emit a delayed font change for an unregistered window', () => {
		const fontMeasurements = store.add(new FontMeasurementsImpl());
		const { auxiliaryWindow, registration } = createAuxiliaryWindow();
		const timerOptions = { global: auxiliaryWindow, toFake: ['setTimeout', 'clearTimeout'] };
		const clock = sinon.useFakeTimers(timerOptions);
		let changes = 0;
		store.add(fontMeasurements.onDidChange(() => changes++));
		fontMeasurements.restoreFontInfo(auxiliaryWindow, [restoredFontInfo]);

		registration.dispose();
		clock.tick(5000);

		assert.deepStrictEqual({ changes, cached: hasCache(fontMeasurements, auxiliaryWindow) }, {
			changes: 0,
			cached: false,
		});
	});

	test('allows closed-window font measurements to be garbage collected', async function () {
		if (typeof globalThis.gc !== 'function') {
			this.skip(); // Run the Electron suite with --js-flags=--expose-gc.
		}
		const fontMeasurements = store.add(new FontMeasurementsImpl());
		const { auxiliaryWindow, registration } = createAuxiliaryWindow();
		const reading = new WeakRef(fontMeasurements.readFontInfo(auxiliaryWindow, new FontInfo(restoredFontInfo, false)));
		registration.dispose();

		await timeout(0);
		await globalThis.gc!({ type: 'major', execution: 'async' });

		assert.strictEqual(reading.deref(), undefined, 'The closed window font reading is still retained');
	});

	test('preserves restored untrusted font information through eviction', () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const fontMeasurements = store.add(new FontMeasurementsImpl());
		const initiallySerialized = fontMeasurements.serializeFontInfo(mainWindow);
		let changeCount = 0;
		store.add(fontMeasurements.onDidChange(() => changeCount++));

		fontMeasurements.restoreFontInfo(mainWindow, [restoredFontInfo]);
		const isTrusted = fontMeasurements.readFontInfo(mainWindow, new FontInfo(restoredFontInfo, false)).isTrusted;
		const serializedBeforeEviction = fontMeasurements.serializeFontInfo(mainWindow);

		clock.tick(5000);

		const serializedAfterEviction = fontMeasurements.serializeFontInfo(mainWindow);
		const changeCountAfterEviction = changeCount;

		fontMeasurements.clearAllFontInfos();

		assert.deepStrictEqual({
			initiallySerialized,
			isTrusted,
			serializedBeforeEviction,
			serializedAfterEviction,
			changeCountAfterEviction,
			serializedAfterClear: fontMeasurements.serializeFontInfo(mainWindow),
		}, {
			initiallySerialized: [],
			isTrusted: false,
			serializedBeforeEviction: undefined,
			serializedAfterEviction: undefined,
			changeCountAfterEviction: 1,
			serializedAfterClear: [],
		});
	});

	test('serializes empty current-session failed font measurements', () => {
		const fontMeasurements = store.add(new FontMeasurementsImpl());
		const fontInfo = fontMeasurements.readFontInfo(mainWindow, new FontInfo({ ...restoredFontInfo, fontSize: 0 }, false));

		assert.deepStrictEqual({
			isTrusted: fontInfo.isTrusted,
			serialized: fontMeasurements.serializeFontInfo(mainWindow),
		}, {
			isTrusted: false,
			serialized: [],
		});
	});
});
