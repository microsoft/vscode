/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../../../workbench/contrib/unwrapped/browser/unwrappedShared.contribution.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchPhase, registerWorkbenchContribution2 } from '../../../../workbench/common/contributions.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { registerSessionsListNavigationItem } from '../../../../workbench/contrib/sessions/browser/views/sessionsListNavigation.js';
import { SessionsCategories } from '../../../../workbench/contrib/sessions/common/categories.js';
import { UnwrappedHost } from '../../../../workbench/contrib/unwrapped/browser/unwrappedHost.js';
import { UNWRAPPED_VIEW_ID } from '../../../../workbench/contrib/unwrapped/browser/unwrappedView.js';
import { UnwrappedEnabled } from '../../../../workbench/contrib/unwrapped/common/unwrappedConfiguration.js';

const sessionsUnwrappedEnabled = ContextKeyExpr.and(ChatContextKeys.enabled, UnwrappedEnabled)!;

class UnwrappedContribution extends Disposable {
	static readonly ID = 'sessions.contrib.unwrapped';

	constructor(
		@ICustomViewService customViewService: ICustomViewService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		const viewRegistration = this._register(new MutableDisposable<IDisposable>());
		const updateRegistration = () => {
			if (contextKeyService.contextMatchesRules(sessionsUnwrappedEnabled)) {
				viewRegistration.value ??= customViewService.registerCustomView({ id: UNWRAPPED_VIEW_ID, ctor: new SyncDescriptor(UnwrappedHost) });
			} else {
				if (customViewService.activeCustomView.get()?.id === UNWRAPPED_VIEW_ID) {
					customViewService.hideCustomView();
				}
				viewRegistration.clear();
			}
		};
		this._register(registerSessionsListNavigationItem({
			id: 'unwrapped', viewId: UNWRAPPED_VIEW_ID,
			label: localize('unwrapped.sidebar', "VS Code Unwrapped"),
			icon: Codicon.gift,
			when: sessionsUnwrappedEnabled,
		}));
		const contextKeys = new Set(sessionsUnwrappedEnabled.keys());
		this._register(contextKeyService.onDidChangeContext(event => {
			if (event.affectsSome(contextKeys)) {
				updateRegistration();
			}
		}));
		updateRegistration();
	}
}

registerWorkbenchContribution2(UnwrappedContribution.ID, UnwrappedContribution, WorkbenchPhase.BlockRestore);

registerAction2(class ShowUnwrappedAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.unwrapped.open',
			title: localize2('unwrapped.open', "Open VS Code Unwrapped"),
			category: SessionsCategories.Sessions,
			precondition: sessionsUnwrappedEnabled,
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): void {
		if (accessor.get(IContextKeyService).contextMatchesRules(sessionsUnwrappedEnabled)) {
			accessor.get(ICustomViewService).showCustomView(UNWRAPPED_VIEW_ID);
		}
	}
});
