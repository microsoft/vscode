/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../../../workbench/contrib/wrapped/browser/wrappedShared.contribution.js';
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
import { WRAPPED_VIEW_ID, WrappedView } from '../../../../workbench/contrib/wrapped/browser/wrappedView.js';
import { WrappedEnabled } from '../../../../workbench/contrib/wrapped/common/wrappedConfiguration.js';

const sessionsWrappedEnabled = ContextKeyExpr.and(ChatContextKeys.enabled, WrappedEnabled)!;

class WrappedContribution extends Disposable {
	static readonly ID = 'sessions.contrib.wrapped';

	constructor(
		@ICustomViewService customViewService: ICustomViewService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		const viewRegistration = this._register(new MutableDisposable<IDisposable>());
		const updateRegistration = () => {
			if (contextKeyService.contextMatchesRules(sessionsWrappedEnabled)) {
				viewRegistration.value ??= customViewService.registerCustomView({ id: WRAPPED_VIEW_ID, ctor: new SyncDescriptor(WrappedView) });
			} else {
				if (customViewService.activeCustomView.get()?.id === WRAPPED_VIEW_ID) {
					customViewService.hideCustomView();
				}
				viewRegistration.clear();
			}
		};
		this._register(registerSessionsListNavigationItem({
			id: 'wrapped', viewId: WRAPPED_VIEW_ID,
			label: localize('wrapped.sidebar', "VS Code Wrapped"),
			icon: Codicon.gift,
			when: sessionsWrappedEnabled,
		}));
		const contextKeys = new Set(sessionsWrappedEnabled.keys());
		this._register(contextKeyService.onDidChangeContext(event => {
			if (event.affectsSome(contextKeys)) {
				updateRegistration();
			}
		}));
		updateRegistration();
	}
}

registerWorkbenchContribution2(WrappedContribution.ID, WrappedContribution, WorkbenchPhase.BlockRestore);

registerAction2(class ShowWrappedAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.wrapped.open',
			title: localize2('wrapped.open', "Open VS Code Wrapped"),
			category: SessionsCategories.Sessions,
			precondition: sessionsWrappedEnabled,
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): void {
		if (accessor.get(IContextKeyService).contextMatchesRules(sessionsWrappedEnabled)) {
			accessor.get(ICustomViewService).showCustomView(WRAPPED_VIEW_ID);
		}
	}
});
