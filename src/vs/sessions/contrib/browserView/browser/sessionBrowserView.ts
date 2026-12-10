/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { isEqual } from '../../../../base/common/resources.js';
import { getAgentHostSessionResource } from '../../../../platform/agentHost/common/agentHostSessionIdentity.js';
import { IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import { IBrowserViewWorkbenchService } from '../../../../workbench/contrib/browserView/common/browserView.js';
import { BrowserEditorInput } from '../../../../workbench/contrib/browserView/common/browserEditorInput.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { GroupIdentifier } from '../../../../workbench/common/editor.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { getFocusedSessionChatSource, getMainWindowHost, IFocusedSessionHostService, ISessionHostService } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { ISession } from '../../../../workbench/services/sessions/common/session.js';
import { IObservable, runOnChange } from '../../../../base/common/observable.js';

export class SessionBrowserViewController extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionBrowserViewController';

	/**
	 * Tracks browser view inputs with their owning session. The
	 * DisposableMap cleans up lifecycle listeners on deletion/disposal.
	 */
	private readonly _trackedInputs = this._register(new DisposableMap<string, { session: ISession; dispose: () => void }>());
	private readonly _mainWindowSession: IObservable<ISession | undefined>;

	constructor(
		@ISessionsManagementService private readonly _sessionManagementService: ISessionsManagementService,
		@ISessionHostService private readonly _sessionHostService: ISessionHostService,
		@IFocusedSessionHostService private readonly _focusedSessionHostService: IFocusedSessionHostService,
		@IBrowserViewWorkbenchService private readonly _browserViewService: IBrowserViewWorkbenchService,
		@IEditorService private readonly _editorService: IEditorService,
		@IEditorGroupsService private readonly _editorGroupsService: IEditorGroupsService,
	) {
		super();
		this._mainWindowSession = getMainWindowHost(this._sessionHostService).session;

		// Catch editors opened via normal user/tool actions.
		this._register(this._editorService.onWillOpenEditor(e => {
			if (e.editor instanceof BrowserEditorInput) {
				this._attachLifecycle(e.editor, e.groupId);
			}
		}));

		// Catch editors restored from a working set swap — onWillOpenEditor
		// does not fire for deserialized editors, but onDidAddGroup fires
		// after the group (with its editors) has been created.
		this._register(this._editorGroupsService.onDidAddGroup(group => {
			for (const editor of group.editors) {
				if (editor instanceof BrowserEditorInput) {
					this._attachLifecycle(editor, group);
				}
			}
		}));

		// Restrict the window's contextual browser views to those owned by the
		// active session (or those with no known owning session).
		const onDidChangeActiveSession = this._register(new Emitter<void>());
		this._register(runOnChange(getFocusedSessionChatSource(this._focusedSessionHostService).session, () => onDidChangeActiveSession.fire()));
		this._register(this._browserViewService.registerContextualFilter({
			include: (input, context) => {
				const tracked = this._trackedInputs.get(input.id);
				const ownerId = input.model?.owner.type === 'agent' ? input.model.owner.sessionId : tracked?.session.resource.toString();
				if (!ownerId) {
					return true; // no owning session known
				}
				const owningSession = resolveBrowserOwnerSession(this._sessionManagementService, ownerId)?.session ?? tracked?.session;
				if (!owningSession) {
					return true; // owning chat/session no longer known; don't hide it
				}
				const activeSession = context.activeSessionId ? resolveBrowserOwnerSession(this._sessionManagementService, context.activeSessionId)?.session : this._focusedSessionHostService.focusedHost.read(undefined).session.read(undefined);
				return activeSession?.sessionId === owningSession.sessionId;
			},
			onDidChange: onDidChangeActiveSession.event,
		}));

		// Only open a browser tab automatically when its owning session is the active session.
		this._register(this._browserViewService.registerOpenHandler({
			shouldOpenEditor: (_input, owner) => {
				if (owner.type !== 'agent') {
					return true; // no owning session known; open in the active session
				}
				const owningSession = resolveBrowserOwnerSession(this._sessionManagementService, owner.sessionId)?.session;
				const activeSession = this._mainWindowSession.get();
				return !!owningSession && owningSession.sessionId === activeSession?.sessionId;
			},
		}));

		// Force-destroy browser views when sessions are removed.
		this._register(this._sessionManagementService.onDidChangeSessions(e => {
			if (e.removed.length === 0 || this._trackedInputs.size === 0) {
				return;
			}

			const removedSessionIds = new Set(e.removed.map(s => s.resource.toString()));
			const known = this._browserViewService.getKnownBrowserViews();
			for (const [id, { session }] of this._trackedInputs) {
				if (removedSessionIds.has(session.resource.toString())) {
					const existingInput = known.get(id);
					if (existingInput instanceof BrowserEditorInput) {
						existingInput.dispose(true);
					}
				}
			}
		}));
	}

	private _attachLifecycle(input: BrowserEditorInput, group: IEditorGroup | GroupIdentifier): void {
		if (this._trackedInputs.has(input.id)) {
			return;
		}

		const owner = input.model?.owner;
		const host = this._sessionHostService.getHostOfGroup(group);
		const session = owner?.type === 'agent'
			? resolveBrowserOwnerSession(this._sessionManagementService, owner.sessionId)?.session
			: host?.session.get();
		if (!session) {
			return; // no session, no lifecycle management needed
		}

		const store = new DisposableStore();
		this._trackedInputs.set(input.id, { session, dispose: () => store.dispose() });

		// When the owning session is archived, force-dispose the browser view.
		store.add(runOnChange(session.isArchived, (isArchived) => {
			if (isArchived) {
				input.dispose(true);
			}
		}));

		store.add(input.onBeforeDispose(e => {
			const activeSession = host?.session.get();

			// If the input is being disposed, but we are not currently in the owning session,
			// assume a session swap is happening and do not actually dispose the browser yet.
			if (session.sessionId !== activeSession?.sessionId) {
				e.veto();
			}
		}));

		store.add(input.onWillDispose(() => {
			store.dispose();
			this._trackedInputs.deleteAndDispose(input.id);
		}));
	}
}

/**
 * Resolves a browser view owner id (the *chat* resource string the browser
 * tools stamp onto `IBrowserViewOwner.sessionId`) to that resource and the
 * `ISession` that owns it. A session's browsers can be opened from any of its
 * chats (main, peer, or subagent), so this looks up the owning session across
 * all chats rather than comparing against the session's own resource directly.
 */
export function resolveBrowserOwnerSession(sessionsManagementService: ISessionsManagementService, ownerId: string): { readonly resource: URI; readonly session: ISession | undefined } | undefined {
	let resource: URI;
	try {
		resource = URI.parse(ownerId);
	} catch {
		return undefined;
	}
	const resolve = (chat: URI) => sessionsManagementService.getSessionForChatResource(chat)?.session ?? sessionsManagementService.getSession(chat);
	// A subagent's chat is not one of its session's chats, but it belongs to that session.
	const sessionResource = getAgentHostSessionResource(resource);
	return { resource, session: resolve(resource) ?? (isEqual(sessionResource, resource) ? undefined : resolve(sessionResource)) };
}
