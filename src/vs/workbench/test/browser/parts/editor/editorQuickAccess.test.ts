/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ActiveGroupEditorsByMostRecentlyUsedQuickAccess, AllEditorsByAppearanceQuickAccess, AllEditorsByMostRecentlyUsedQuickAccess } from '../../../../browser/parts/editor/editorQuickAccess.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { TestEditorGroupsService, TestEditorGroupView, TestFileEditorInput, workbenchInstantiationService } from '../../workbenchTestServices.js';

suite('Editor quick access', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const providers = [
		class extends ActiveGroupEditorsByMostRecentlyUsedQuickAccess { getPicks(filter: string) { return this._getPicks(filter); } },
		class extends AllEditorsByAppearanceQuickAccess { getPicks(filter: string) { return this._getPicks(filter); } },
		class extends AllEditorsByMostRecentlyUsedQuickAccess { getPicks(filter: string) { return this._getPicks(filter); } },
	];

	for (const provider of providers) {
		test(`does not render icon syntax in editor names (${provider.PREFIX.trim()})`, () => {
			const editor = disposables.add(new class extends TestFileEditorInput {
				override getName() { return '$(document).js'; }
			}(URI.file('/repo/$(document).js'), 'testEditor'));
			const group = new class extends TestEditorGroupView {
				override getEditors() { return [editor]; }
			}(1);

			const instantiationService = workbenchInstantiationService(undefined, disposables);
			instantiationService.stub(IEditorGroupsService, new class extends TestEditorGroupsService {
				override get activeGroup() { return group; }
			}([group]));
			instantiationService.stub(IEditorService, 'getEditors', [{ editor, groupId: group.id }]);

			const quickAccess = disposables.add(instantiationService.createInstance(provider));
			const picks = quickAccess.getPicks('document').map(pick => pick.type === 'separator' ? pick.label : { label: pick.label, supportIcons: pick.supportIcons });

			assert.deepStrictEqual(picks, [{ label: '$(document).js', supportIcons: false }]);
		});
	}
});
