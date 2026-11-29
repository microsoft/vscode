/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IOpenWindowOptions } from '../../../../platform/window/common/window.js';
import '../../browser/mainThreadCLICommands.js';

suite('Remote CLI window open command', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const toOpen of [[], [{ folderUri: URI.file('/workspace') }]]) {
		test(`does not forward the Agents mode opt-in for ${toOpen.length ? 'folders' : 'empty windows'}`, async () => {
			const instantiationService = store.add(new TestInstantiationService());
			const calls: { command: string; args: unknown[] }[] = [];
			instantiationService.stub(ICommandService, {
				executeCommand: async (command: string, ...args: unknown[]) => { calls.push({ command, args }); return undefined; },
			});
			const options: IOpenWindowOptions = { forceNewWindow: true, startInAgentsMode: true };
			await instantiationService.invokeFunction(CommandsRegistry.getCommand('_remoteCLI.windowOpen')!.handler, toOpen, options);
			const forwarded = { forceNewWindow: true, startInAgentsMode: undefined };
			assert.deepStrictEqual(calls, [{
				command: toOpen.length ? '_files.windowOpen' : '_files.newWindow',
				args: toOpen.length ? [toOpen, forwarded] : [forwarded],
			}]);
		});
	}
});
