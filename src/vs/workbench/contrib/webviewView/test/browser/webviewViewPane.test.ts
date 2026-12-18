/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService, IScopedContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { AuxiliaryBarFocusContext, PanelFocusContext, SidebarFocusContext } from '../../../../common/contextkeys.js';
import { IViewBadge, IViewDescriptor, IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { IActivityService } from '../../../../services/activity/common/activity.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { TestViewsService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { IOverlayWebview, IWebviewService } from '../../../webview/browser/webview.js';
import { WebviewViewPane } from '../../browser/webviewViewPane.js';
import { IWebviewViewService } from '../../browser/webviewViewService.js';

class TestViewDescriptorService extends mock<IViewDescriptorService>() {
	override readonly onDidChangeLocation = Event.None;

	override getViewLocationById(): ViewContainerLocation {
		return ViewContainerLocation.Sidebar;
	}
}

class TestWebviewViewPane extends WebviewViewPane {
	renderBodyForTest(): void {
		this.renderBody($('div'));
	}

	setBadge(badge: IViewBadge | undefined): void {
		this.updateBadge(badge);
	}
}

suite('WebviewViewPane', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('webview keybindings follow the hosting part without changing editor context', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const context = store.add(instantiationService.createInstance(ContextKeyService));
		instantiationService.stub(IContextKeyService, context);
		const move = store.add(new Emitter<{ views: IViewDescriptor[]; from: ViewContainerLocation; to: ViewContainerLocation }>());
		const view = new class extends mock<IViewDescriptor>() { override readonly id = 'notes'; };
		let location = ViewContainerLocation.Sidebar;
		instantiationService.stub(IViewDescriptorService, new class extends TestViewDescriptorService {
			override readonly onDidChangeLocation = move.event;
			override getViewLocationById() { return location; }
		});
		instantiationService.stub(IActivityService, new class extends mock<IActivityService>() { });
		instantiationService.stub(IViewsService, new TestViewsService());
		const scope = store.add(new MutableDisposable<IScopedContextKeyService>());
		const overlay = new class extends mock<IOverlayWebview>() {
			override readonly container = $('div');
			override readonly onDidUpdateState = Event.None;
			override setAnchorElement() { }
			override claim(owner: object, targetWindow: Window, parent: IContextKeyService | undefined) {
				scope.value = (parent ?? context).createScoped(this.container);
			}
			override release() { scope.clear(); }
			override dispose() { scope.dispose(); }
		};
		instantiationService.stub(IWebviewService, new class extends mock<IWebviewService>() {
			override createWebviewOverlay() { return overlay; }
		});
		instantiationService.stub(IWebviewViewService, new class extends mock<IWebviewViewService>() {
			override readonly onNewResolverRegistered = Event.None;
			override async resolve() { }
		});
		const pane = store.add(instantiationService.createInstance(TestWebviewViewPane, { id: view.id, title: 'Notes' }));
		pane.renderBodyForTest();
		const focused = (target: HTMLElement) => [SidebarFocusContext, AuxiliaryBarFocusContext, PanelFocusContext]
			.filter(key => context.getContext(target).getValue(key.key)).map(key => key.key);
		pane.setVisible(true);
		const states = [focused(overlay.container), focused($('div'))];
		for (const to of [ViewContainerLocation.AuxiliaryBar, ViewContainerLocation.Panel]) {
			const from = location;
			location = to;
			move.fire({ views: [view], from, to });
			states.push(focused(overlay.container));
		}
		pane.setVisible(false);
		states.push(focused(overlay.container));
		pane.setVisible(true);
		states.push(focused(overlay.container));
		pane.dispose();
		states.push(focused(overlay.container));
		assert.deepStrictEqual(states, [['sideBarFocus'], [], ['auxiliaryBarFocus'], ['panelFocus'], [], ['panelFocus'], []]);
	});

	test('clears view activity when badge is removed', () => {
		const activityEvents: string[] = [];
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IViewDescriptorService, new TestViewDescriptorService());
		instantiationService.stub(IActivityService, new class extends mock<IActivityService>() {
			override readonly onDidChangeViewTitleBadge = Event.None;
			override getViewTitleBadge() { return undefined; }
			override showViewActivity(viewId: string) {
				activityEvents.push(`show:${viewId}`);
				return toDisposable(() => activityEvents.push(`dispose:${viewId}`));
			}
		});
		instantiationService.stub(IViewsService, new TestViewsService());
		instantiationService.stub(IWebviewService, new class extends mock<IWebviewService>() { });
		instantiationService.stub(IWebviewViewService, new class extends mock<IWebviewViewService>() {
			override readonly onNewResolverRegistered = Event.None;
		});

		const pane = store.add(instantiationService.createInstance(TestWebviewViewPane, {
			id: 'testWebviewView',
			title: 'Test Webview View',
		}));

		pane.setBadge({ value: 1, tooltip: 'Test badge' });
		pane.setBadge(undefined);

		assert.deepStrictEqual(activityEvents, [
			'show:testWebviewView',
			'dispose:testWebviewView',
		]);
	});
});
