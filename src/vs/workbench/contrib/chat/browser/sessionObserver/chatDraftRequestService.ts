/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ChatDraftOutcome, IChatDraftRequest, IChatDraftRequestService, IChatDraftResolution } from '../../common/sessionObserver/chatSessionObserver.js';

export class ChatDraftRequestService extends Disposable implements IChatDraftRequestService {
	declare readonly _serviceBrand: undefined;

	private readonly byId = new Map<string, IChatDraftRequest>();
	private readonly editing = new ResourceMap<{ draft: IChatDraftRequest; inputUri: URI }>();
	private readonly shown = new Set<string>();

	private readonly _onDidChangeDrafts = this._register(new Emitter<URI>());
	readonly onDidChangeDrafts = this._onDidChangeDrafts.event;
	private readonly _onDidChangeDraftState = this._register(new Emitter<{ draft: IChatDraftRequest; state: 'shown' | 'editing' }>());
	readonly onDidChangeDraftState = this._onDidChangeDraftState.event;
	private readonly _onDidResolveDraft = this._register(new Emitter<IChatDraftResolution>());
	readonly onDidResolveDraft = this._onDidResolveDraft.event;

	setDraft(draft: IChatDraftRequest): void {
		for (const d of [...this.byId.values()]) {
			if (isEqual(d.session, draft.session) && d.id !== draft.id) {
				this.resolveDraft(d.id, 'expired', { reason: 'superseded' });
			}
		}
		this.byId.set(draft.id, draft);
		this._onDidChangeDrafts.fire(draft.session);
	}

	resolveDraft(id: string, outcome: ChatDraftOutcome, details: { reason?: string } = {}): void {
		const d = this.byId.get(id) ?? [...this.editing.values()].find(x => x.draft.id === id)?.draft;
		if (!d) {
			return;
		}
		this.byId.delete(id);
		this.shown.delete(id);
		if (this.editingDraft(d.session)?.id === id) {
			this.editing.delete(d.session);
		}
		this._onDidChangeDrafts.fire(d.session);
		this._onDidResolveDraft.fire({ draft: d, outcome, ...details });
	}

	getDrafts(session: URI): readonly IChatDraftRequest[] {
		return [...this.byId.values()].filter(d => isEqual(d.session, session));
	}

	getDraft(id: string): IChatDraftRequest | undefined {
		return this.byId.get(id);
	}

	reportDraftShown(id: string): void {
		const d = this.byId.get(id);
		if (!d || this.shown.has(id)) {
			return;
		}
		this.shown.add(id);
		this._onDidChangeDraftState.fire({ draft: d, state: 'shown' });
	}

	takeForEditing(id: string, inputUri: URI): IChatDraftRequest | undefined {
		const draft = this.byId.get(id);
		if (!draft || this.editing.has(draft.session)) {
			return undefined;
		}
		this.byId.delete(id);
		this.editing.set(draft.session, { draft, inputUri });
		this._onDidChangeDrafts.fire(draft.session);
		this._onDidChangeDraftState.fire({ draft, state: 'editing' });
		return draft;
	}

	editingDraft(session: URI, inputUri?: URI): IChatDraftRequest | undefined {
		const editing = this.editing.get(session);
		return !inputUri || isEqual(editing?.inputUri, inputUri) ? editing?.draft : undefined;
	}

	releaseInput(inputUri: URI): void {
		for (const editing of this.editing.values()) {
			if (isEqual(editing.inputUri, inputUri)) {
				this.resolveDraft(editing.draft.id, 'expired', { reason: 'inputDisposed' });
			}
		}
	}
}
