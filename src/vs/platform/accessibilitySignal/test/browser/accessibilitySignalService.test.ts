/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestAccessibilityService } from '../../../accessibility/test/common/testAccessibilityService.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { AccessibilitySignal, AccessibilitySignalService, Sound } from '../../browser/accessibilitySignalService.js';

suite('AccessibilitySignalService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	class TestSignalService extends AccessibilitySignalService {
		readonly played: string[] = [];

		constructor(configuration: TestConfigurationService) {
			super(configuration, new TestAccessibilityService(), NullTelemetryService);
		}

		override async playSound(sound: Sound): Promise<void> {
			this.played.push(sound.fileName);
		}
	}

	test('repeated chat responses play the same sound', async () => {
		const configuration = new TestConfigurationService({
			'accessibility.signals.chatResponseReceived': { sound: 'on', announcement: 'off' }
		});
		const service = store.add(new TestSignalService(configuration));

		await service.playSignal(AccessibilitySignal.chatResponseReceived);
		await service.playSignal(AccessibilitySignal.chatResponseReceived);

		assert.deepStrictEqual(service.played, ['responseReceived.mp3', 'responseReceived.mp3']);
	});

	test('plays shared sounds once and skips disabled sounds', async () => {
		const configuration = new TestConfigurationService({
			'accessibility.signals.lineHasError': { sound: 'on', announcement: 'off' },
			'accessibility.signals.terminalCommandFailed': { sound: 'on', announcement: 'off' },
			'accessibility.signals.lineHasWarning': { sound: 'on', announcement: 'off' },
			'accessibility.signals.taskFailed': { sound: 'off', announcement: 'off' }
		});
		const service = store.add(new TestSignalService(configuration));

		await service.playSignals([
			AccessibilitySignal.errorOnLine,
			AccessibilitySignal.terminalCommandFailed,
			AccessibilitySignal.warningOnLine,
			AccessibilitySignal.taskFailed
		]);

		assert.deepStrictEqual(service.played, ['error.mp3', 'warning.mp3']);
	});

	test('plays overlapping instances without restarting the cached sound', async () => {
		const cachedAudio = document.createElement('audio');
		let paused = false;
		sinon.stub(cachedAudio, 'paused').get(() => paused);
		const play = sinon.stub(cachedAudio, 'play').resolves();
		class TestParallelSignalService extends AccessibilitySignalService {
			readonly created: string[] = [];

			protected override async playAudio(url: string): Promise<HTMLAudioElement> {
				this.created.push(url);
				return cachedAudio;
			}
		}
		const service = store.add(new TestParallelSignalService(new TestConfigurationService(), new TestAccessibilityService(), NullTelemetryService));

		await service.playSound(Sound.responseReceived);
		await service.playSound(Sound.responseReceived, true);
		paused = true;
		await service.playSound(Sound.responseReceived, true);

		assert.deepStrictEqual({ created: service.created.length, cachedPlayCalls: play.callCount }, { created: 2, cachedPlayCalls: 1 });
	});
});
