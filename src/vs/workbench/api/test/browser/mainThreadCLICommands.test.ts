/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IOpenEmptyWindowOptions } from '../../../../platform/window/common/window.js';
import '../../browser/mainThreadCLICommands.js';

suite('Remote CLI window open command', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('does not forward the Agents mode scope or session to an empty window', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const calls: { command: string; args: unknown[] }[] = [];
		instantiationService.stub(ICommandService, {
			executeCommand: async (command: string, ...args: unknown[]) => { calls.push({ command, args }); return undefined; },
		});
		const options: IOpenEmptyWindowOptions = { forceReuseWindow: true, agentsModeScope: URI.file('/workspace'), agentsModeSession: { session: URI.parse('copilotcli:/s1') } };
		await instantiationService.invokeFunction(CommandsRegistry.getCommand('_remoteCLI.windowOpen')!.handler, [], options);
		assert.deepStrictEqual(calls, [{ command: '_files.newWindow', args: [{ forceReuseWindow: true, agentsModeScope: undefined, agentsModeSession: undefined }] }]);
	});
});
