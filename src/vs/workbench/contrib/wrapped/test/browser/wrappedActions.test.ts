/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import '../../browser/wrapped.contribution.js';
import { WrappedEditor, WrappedEditorInput } from '../../browser/wrappedEditor.js';

suite('VS Code Wrapped opening', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	test('reuses the editor without opening a redundant sidebar and restarts the recap, whether or not AI is enabled', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const editor = sinon.createStubInstance(WrappedEditor);
		const input = store.add(WrappedEditorInput.instance);
		const calls: string[] = [];
		const openEditor = sinon.stub().callsFake(async () => {
			calls.push('editor');
			return editor;
		});
		instantiationService.stub(IEditorService, { openEditor });
		const openView = sinon.stub().resolves(null);
		instantiationService.stub(IViewsService, { openView });
		instantiationService.stub(IWorkbenchLayoutService, {
			setPartHidden: (hidden, part) => {
				assert.deepStrictEqual([hidden, part], [true, Parts.SIDEBAR_PART]);
				calls.push('hideSidebar');
			},
		});
		editor.restart.callsFake(() => calls.push('restart'));
		await instantiationService.invokeFunction(CommandsRegistry.getCommand('workbench.action.openWrapped')!.handler);

		assert.deepStrictEqual({ calls, editorArgs: openEditor.args, sidebarOpenCalls: openView.callCount },
			{ calls: ['editor', 'hideSidebar', 'restart'], editorArgs: [[input, { pinned: true, revealIfOpened: true }]], sidebarOpenCalls: 0 });
	});
	test('does not change the sidebar if opening the editor is cancelled', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		store.add(WrappedEditorInput.instance);
		instantiationService.stub(IEditorService, { openEditor: async () => undefined });
		const setPartHidden = sinon.stub();
		instantiationService.stub(IWorkbenchLayoutService, { setPartHidden });

		await instantiationService.invokeFunction(CommandsRegistry.getCommand('workbench.action.openWrapped')!.handler);

		assert.strictEqual(setPartHidden.callCount, 0);
	});
});
