/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { createInMemoryFileService } from '../../../../../platform/files/test/common/inMemoryFileService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { isResourceEditorInput } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ICopilotHomeService } from '../../../../services/environment/common/copilotHomeService.js';
import '../../browser/sessionInboxPrioritiesActions.js';
import { EDIT_INBOX_PRIORITIES_COMMAND_ID, getInboxPrioritiesFile, ISessionInboxDecisionsService, parseInboxFocusAreas } from '../../common/sessionInboxDecisions.js';

suite('Inbox priorities actions', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('creates commented examples without overwriting existing priorities', async () => {
		const fileService = createInMemoryFileService(store);
		const home = URI.from({ scheme: Schemas.inMemory, path: '/copilot' });
		const file = getInboxPrioritiesFile(home);
		const opened: string[] = [];
		let dismissals = 0;
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(ICopilotHomeService, upcastPartial<ICopilotHomeService>({ home }));
		instantiationService.stub(ISessionInboxDecisionsService, upcastPartial<ISessionInboxDecisionsService>({ dismissPrioritiesHint: () => { dismissals++; } }));
		instantiationService.stub(IEditorService, upcastPartial<IEditorService>({
			openEditor: async editor => {
				assert.ok(isResourceEditorInput(editor));
				opened.push(editor.resource.path);
				return undefined;
			},
		}));
		const editPriorities = () => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(EDIT_INBOX_PRIORITIES_COMMAND_ID)!.handler(accessor));

		await editPriorities();
		const starter = (await fileService.readFile(file)).value.toString();
		const existing = '## My own priority\nMy description';
		await fileService.writeFile(file, VSBuffer.fromString(existing));
		await editPriorities();

		assert.deepStrictEqual({
			instructions: starter.includes('copy and adapt these priorities outside this comment'),
			activePriorities: parseInboxFocusAreas(starter),
			examples: parseInboxFocusAreas(starter.replace('<!--', '').replace('-->', '')),
			existing: (await fileService.readFile(file)).value.toString(),
			opened,
			dismissals,
		}, {
			instructions: true,
			activePriorities: [],
			examples: [
				{ name: 'Prepare the next release', description: 'Resolve release blockers, validate builds, and finish release notes.' },
				{ name: 'Fix sign-in issues', description: 'Investigate authentication errors, expired sessions, and blocked sign-ins.' },
			],
			existing,
			opened: ['/copilot/inbox.md', '/copilot/inbox.md'],
			dismissals: 2,
		});
	});
});
