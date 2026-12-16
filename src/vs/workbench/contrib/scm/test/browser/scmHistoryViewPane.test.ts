/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../platform/hover/test/browser/nullHoverService.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { IViewContainerModel, IViewDescriptor, IViewDescriptorService, IViewPaneContainer, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { SCMHistoryViewPane } from '../../browser/scmHistoryViewPane.js';
import { ISCMHistoryItemRef, ISCMHistoryItemRefsChangeEvent, ISCMHistoryProvider } from '../../common/history.js';
import { HISTORY_VIEW_PANE_ID, ISCMProvider, ISCMRepository, ISCMService, ISCMViewService } from '../../common/scm.js';

class TestViewDescriptorService extends mock<IViewDescriptorService>() {
	override readonly onDidChangeLocation = Event.None;
	override getViewDescriptorById(): IViewDescriptor | null {
		return null;
	}
	override getViewLocationById(): ViewContainerLocation | null {
		return ViewContainerLocation.Sidebar;
	}
	override getViewContainerByViewId(): ViewContainer | null {
		return {
			id: 'workbench.view.scm',
			title: { value: 'Source Control', original: 'Source Control' },
			ctorDescriptor: {} as SyncDescriptor<IViewPaneContainer>
		};
	}
	override getViewContainerModel(): IViewContainerModel {
		return new class extends mock<IViewContainerModel>() {
			override readonly onDidChangeContainerInfo = Event.None;
		}();
	}
	override getDefaultContainerById(): ViewContainer | null {
		return null;
	}
}

suite('SCMHistoryViewPane', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('disposing the view while it waits for the first repository does not leak or refresh', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);

		const historyItemRef = observableValue<ISCMHistoryItemRef | undefined>('historyItemRef', undefined);
		const historyItemRefChanges = observableValue<ISCMHistoryItemRefsChangeEvent>('historyItemRefChanges', { added: [], modified: [], removed: [], silent: false });

		const historyProvider = new class extends mock<ISCMHistoryProvider>() {
			override readonly historyItemRef = historyItemRef;
			override readonly historyItemRemoteRef = constObservable(undefined);
			override readonly historyItemBaseRef = constObservable(undefined);
			override readonly historyItemRefChanges = historyItemRefChanges;
			override async provideHistoryItems() {
				return [];
			}
		}();

		const provider = new class extends mock<ISCMProvider>() {
			override readonly id = 'repository';
			override readonly providerId = 'git';
			override readonly label = 'Git';
			override readonly rootUri = URI.file('/repository');
			override readonly historyProvider = constObservable(historyProvider);
		}();

		const repository = new class extends mock<ISCMRepository>() {
			override readonly id = 'repository';
			override readonly provider = provider;
		}();

		instantiationService.stub(IHoverService, NullHoverService);
		instantiationService.stub(IContextViewService, {});
		instantiationService.stub(IViewDescriptorService, new TestViewDescriptorService());
		instantiationService.stub(ISCMService, new class extends mock<ISCMService>() {
			override readonly repositoryCount = 1;
			override readonly repositories = [repository];
			override readonly onDidAddRepository = disposables.add(new Emitter<ISCMRepository>()).event;
			override readonly onDidRemoveRepository = disposables.add(new Emitter<ISCMRepository>()).event;
		}());
		instantiationService.stub(ISCMViewService, new class extends mock<ISCMViewService>() {
			override readonly activeRepository = constObservable({ repository, pinned: false });
			override readonly repositories = [];
			override readonly graphShowIncomingChangesConfig = constObservable(false);
			override readonly graphShowOutgoingChangesConfig = constObservable(false);
		}());

		const view = instantiationService.createInstance(SCMHistoryViewPane, { id: HISTORY_VIEW_PANE_ID, title: 'Graph' });
		view.render();

		// The view waits for the repository to report its current history item ref
		view.setVisible(true);
		view.dispose();

		// The repository finishes initializing after the view was disposed
		historyItemRef.set({ id: 'refs/heads/main', name: 'main', revision: 'a' }, undefined);
		await timeout(0);

		// A branch change notification must not refresh the disposed view
		historyItemRefChanges.set({ added: [], modified: [{ id: 'refs/heads/main', name: 'main', revision: 'b' }], removed: [], silent: false }, undefined);
		await timeout(0);
	});
});
