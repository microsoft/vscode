/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { MarkerService } from '../../../../../platform/markers/common/markerService.js';
import { IMarkerData, MarkerSeverity } from '../../../../../platform/markers/common/markers.js';
import { DecorationsService } from '../../../../services/decorations/browser/decorationsService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { MarkersFileDecorations } from '../../browser/markersFileDecorations.js';

suite('MarkersFileDecorations', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('reports exact severity counts on files and the highest severity on folders', async () => {
		const markers = store.add(new MarkerService());
		const decorations = store.add(workbenchInstantiationService(undefined, store).createInstance(DecorationsService));
		const configuration = new TestConfigurationService({ 'problems.visibility': true, 'problems.decorations.enabled': true });
		store.add(new MarkersFileDecorations(markers, decorations, configuration));
		const folder = URI.file('/project');
		const first = URI.file('/project/first.ts');
		const second = URI.file('/project/second.ts');
		const marker = (severity: MarkerSeverity): IMarkerData => ({ severity, message: 'test', startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 2 });
		const changed = Event.toPromise(markers.onMarkerChanged);
		markers.changeOne('test', first, [marker(MarkerSeverity.Warning), marker(MarkerSeverity.Info)]);
		const errors = Array.from({ length: 10 }, () => marker(MarkerSeverity.Error));
		markers.changeOne('test', second, [...errors, marker(MarkerSeverity.Warning)]);
		await changed;

		const label = (uri: URI, includeChildren: boolean) => {
			const decoration = decorations.getDecoration(uri, includeChildren);
			return decoration && store.add(decoration).ariaLabel;
		};
		// A collapsed folder must be decorated before any of its children are requested.
		const snapshot = () => [label(folder, true), label(first, false), label(second, false)];
		const toggle = async (key: string, value: boolean) => {
			await configuration.setUserConfiguration(key, value);
			configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: section => section === key }));
			return snapshot();
		};
		const enabled = ['contains errors', '1 warning', '10 errors, 1 warning'];
		const disabled = [undefined, undefined, undefined];
		assert.deepStrictEqual([
			snapshot(),
			await toggle('problems.decorations.enabled', false),
			await toggle('problems.decorations.enabled', true),
			await toggle('problems.visibility', false),
			await toggle('problems.decorations.enabled', false),
			await toggle('problems.decorations.enabled', true),
			await toggle('problems.visibility', true),
		], [enabled, disabled, enabled, disabled, disabled, disabled, enabled]);
	});
});
