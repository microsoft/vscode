/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual } from 'assert';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TerminalCapability } from '../../../../../platform/terminal/common/capabilities/capabilities.js';
import { CwdDetectionCapability } from '../../../../../platform/terminal/common/capabilities/cwdDetectionCapability.js';
import { TerminalCapabilityStore } from '../../../../../platform/terminal/common/capabilities/terminalCapabilityStore.js';
import { ITerminalEditorService, ITerminalInstance } from '../../browser/terminal.js';
import { TerminalEditorInput } from '../../browser/terminalEditorInput.js';
import { TerminalInputSerializer } from '../../browser/terminalEditorSerializer.js';

suite('Workbench - TerminalInputSerializer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function serializeCwd(cwdUpdates: [cwd: string, isTrusted: boolean][], os = OperatingSystem.Linux): string {
		const cwdDetection = store.add(new CwdDetectionCapability());
		for (const [cwd, isTrusted] of cwdUpdates) {
			cwdDetection.updateCwd(cwd, isTrusted);
		}
		const capabilities = store.add(new TerminalCapabilityStore());
		capabilities.add(TerminalCapability.CwdDetection, cwdDetection);
		const instance = upcastPartial<ITerminalInstance>({
			persistentProcessId: 1,
			os,
			shouldPersist: true,
			initialCwd: '/initial',
			shellLaunchConfig: {},
			capabilities,
		});
		const serializer = new TerminalInputSerializer(upcastPartial<ITerminalEditorService>({}));
		return JSON.parse(serializer.serialize(upcastPartial<TerminalEditorInput>({ terminalInstance: instance }))!).cwd;
	}

	test('saves only a cwd the shell reported with its nonce', () => {
		deepStrictEqual({
			none: serializeCwd([]),
			trusted: serializeCwd([['/trusted', true]]),
			spoofed: serializeCwd([['/trusted', true], ['/spoofed', false]]),
			windowsOsc7: serializeCwd([['C:\\x', true], ['/C:/x', false]], OperatingSystem.Windows),
		}, {
			none: '/initial',
			trusted: '/trusted',
			spoofed: '/initial',
			windowsOsc7: 'C:/x',
		});
	});
});
