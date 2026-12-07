/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../base/browser/dom.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { NullTelemetryServiceShape } from '../../../platform/telemetry/common/telemetryUtils.js';
import { AppearanceCustomizationModel, IAppearanceCustomizationSummary } from '../../browser/appearanceCustomization/appearanceCustomizationModel.js';
import { logAppearanceCustomizationClosed } from '../../browser/appearanceCustomization/appearanceCustomizationTelemetry.js';

suite('Appearance customization telemetry', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const summary: IAppearanceCustomizationSummary = {
		hadChanges: true,
		changedParts: ['color', 'name', 'icon'],
		iconKind: 'emoji',
		colorKind: 'ansi',
		durationMs: 1200,
		interactionCount: 6,
		pointerInteractionCount: 3,
		keyboardInteractionCount: 1,
		usedIconFilter: true,
		usedCustomColor: true,
		layout: 'combined',
	};

	test('a changed close emits only the specified safe fields with canonical changed parts', () => {
		const events: { name: string | undefined; data: object | undefined }[] = [];
		const telemetry = new class extends NullTelemetryServiceShape {
			override publicLog2(name?: string, data?: object): void { events.push({ name, data }); }
		};
		logAppearanceCustomizationClosed(telemetry, 'agentsGroup', 'keyboardContext', summary);
		assert.deepStrictEqual(events, [
			{
				name: 'appearanceCustomizationApplied',
				data: {
					surface: 'agentsGroup', entryPoint: 'keyboardContext', layout: 'combined', durationMs: 1200,
					changedParts: 'name+icon+color', iconKind: 'emoji', colorKind: 'ansi',
					interactionCount: 6, usedIconFilter: true, usedCustomColor: true, isNewGroup: false,
				},
			},
			{
				name: 'appearanceCustomizationDismissed',
				data: { surface: 'agentsGroup', entryPoint: 'keyboardContext', layout: 'combined', durationMs: 1200, hadChanges: true },
			},
		]);
	});

	test('a reverted close emits only one dismissed event even after interactions and repeated close', () => {
		const events: { name: string | undefined; data: object | undefined }[] = [];
		const telemetry = new class extends NullTelemetryServiceShape {
			override publicLog2(name?: string, data?: object): void { events.push({ name, data }); }
		};
		const target = $('div');
		const model = new AppearanceCustomizationModel({
			anchor: target, focusTarget: target, targetLabel: 'Build', name: { value: 'Build', state: 'editable', emptyValue: '' },
			appearance: { icon: undefined, color: undefined },
			capabilities: { name: true, emoji: false, customColor: false }, palette: [],
			apply: () => { }, reset: () => { },
			onClose: value => logAppearanceCustomizationClosed(telemetry, 'terminalPanel', 'command', { ...value, durationMs: 1200 }),
		});
		model.interact(undefined);
		model.apply({ name: 'Temporary' });
		model.apply({ name: 'Build' });
		model.close();
		model.close();
		assert.deepStrictEqual(events, [{
			name: 'appearanceCustomizationDismissed',
			data: { surface: 'terminalPanel', entryPoint: 'command', layout: 'separate', durationMs: 1200, hadChanges: false },
		}]);
	});
});
