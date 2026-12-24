/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IOverlayWebview, IWebviewService } from '../../../webview/browser/webview.js';
import { WebviewEditorInputSerializer } from '../../browser/webviewEditorInputSerializer.js';
import { IWebviewWorkbenchService, WebviewEditorService } from '../../browser/webviewWorkbenchService.js';

suite('WebviewEditorInputSerializer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a revived webview keeps its resource, so that it is the same editor after the window reloads, and one serialized without it gets a new one', () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IThemeService, new TestThemeService());
		instantiationService.stub(IEditorGroupsService, new class extends mock<IEditorGroupsService>() {
			override registerContextKeyProvider() { return Disposable.None; }
		});
		instantiationService.stub(IEditorService, new class extends mock<IEditorService>() {
			override readonly onDidActiveEditorChange = Event.None;
		});
		instantiationService.stub(IWebviewService, new class extends mock<IWebviewService>() {
			override readonly onDidChangeActiveWebview = Event.None;
			override createWebviewOverlay() {
				return new class extends mock<IOverlayWebview>() {
					override readonly options = {};
					override readonly contentOptions = {};
					override state: string | undefined;
					override dispose() { }
				};
			}
		});
		const service = disposables.add(instantiationService.createInstance(WebviewEditorService));
		instantiationService.stub(IWebviewWorkbenchService, service);
		const serializer = new WebviewEditorInputSerializer(service);

		const input = disposables.add(service.openRevivedWebview({
			webviewInitInfo: { providedViewType: 'test', title: 'Test', options: {}, contentOptions: {}, extension: undefined },
			viewType: 'test',
			title: 'Test',
			iconPath: undefined,
			state: undefined,
			group: undefined,
		}));
		const serialized = serializer.serialize(input)!;
		const revived = disposables.add(serializer.deserialize(instantiationService, serialized));
		const { resourceId: _resourceId, ...withoutResourceId } = JSON.parse(serialized);
		const revivedFromOlderState = disposables.add(serializer.deserialize(instantiationService, JSON.stringify(withoutResourceId)));

		assert.deepStrictEqual({
			sameResource: revived.resource.toString() === input.resource.toString(),
			newResourceFromOlderState: revivedFromOlderState.resource.toString() !== input.resource.toString(),
		}, { sameResource: true, newResourceFromOlderState: true });
	});
});
