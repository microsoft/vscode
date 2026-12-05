/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ActiveChatSessionHost, ChatDraftOutcome, IChatDraftRequest, IChatDraftRequestService, IChatDraftResolution } from '../../common/sessionObserver/chatSessionObserver.js';

interface IDraftDispatch {
	readonly draft: IChatDraftRequest;
	abandoned?: IChatDraftResolution;
}

/**
 * Drafts (Next Action Prediction): a third pending kind beside Steering and Queued.
 * Drafts live here, per session, outside the model's pending queue: they are never drained,
 * never sent to an agent host's server-side queue, and not persisted across reloads.
 */
export class ChatDraftRequestService extends Disposable implements IChatDraftRequestService {
	declare readonly _serviceBrand: undefined;

	private readonly byId = new Map<string, IChatDraftRequest>();
	private readonly editing = new ResourceMap<{ draft: IChatDraftRequest; inputUri: URI }>();
	private readonly states = new Map<string, 'shown' | 'hidden'>();
	private readonly dispatching = new Map<string, IDraftDispatch>();

	private readonly _onDidChangeDrafts = this._register(new Emitter<URI>());
	readonly onDidChangeDrafts = this._onDidChangeDrafts.event;
	private readonly _onDidChangeDraftState = this._register(new Emitter<{ draft: IChatDraftRequest; state: 'shown' | 'hidden' | 'editing'; host: ActiveChatSessionHost }>());
	readonly onDidChangeDraftState = this._onDidChangeDraftState.event;
	private readonly _onDidResolveDraft = this._register(new Emitter<IChatDraftResolution>());
	readonly onDidResolveDraft = this._onDidResolveDraft.event;

	setDraft(draft: IChatDraftRequest): void {
		// One draft per session per owner: a new one replaces the owner's previous one there.
		for (const d of [...this.byId.values()]) {
			if (d.owner === draft.owner && d.session.toString() === draft.session.toString() && d.id !== draft.id) {
				this.resolveDraft(d.id, 'expired', { reason: 'superseded' });
			}
		}
		this.byId.set(draft.id, draft);
		this._onDidChangeDrafts.fire(draft.session);
	}

	updateDraft(id: string, patch: Partial<Pick<IChatDraftRequest, 'text' | 'label' | 'detail' | 'warning'>>): void {
		const d = this.byId.get(id);
		if (d) {
			this.byId.set(id, { ...d, ...patch });
			this._onDidChangeDrafts.fire(d.session);
		}
	}

	resolveDraft(id: string, outcome: ChatDraftOutcome, details: { finalText?: string; edited?: boolean; reason?: string; requestId?: string } = {}): void {
		const attempt = this.dispatching.get(id);
		const accepted = outcome === 'sent' || outcome === 'queued' || outcome === 'steered';
		const d = (accepted ? attempt?.draft : undefined) ?? this.byId.get(id) ?? [...this.editing.values()].find(x => x.draft.id === id)?.draft;
		if (!d) {
			return;
		}
		this.byId.delete(id);
		this.states.delete(id);
		if (this.editingDraft(d.session)?.id === id) {
			this.editing.delete(d.session);
		}
		const resolution = { draft: d, outcome, ...details, edited: !!details.edited };
		if (attempt && !accepted) {
			// Remove it from the composer now, but let a send already handed to the service settle.
			attempt.abandoned = resolution;
		} else {
			this.dispatching.delete(id);
		}
		this._onDidChangeDrafts.fire(d.session);
		if (!attempt || accepted) {
			this._onDidResolveDraft.fire(resolution);
		}
	}

	getDrafts(session: URI): readonly IChatDraftRequest[] {
		const key = session.toString();
		return [...this.byId.values()].filter(d => d.session.toString() === key);
	}

	getDraft(id: string): IChatDraftRequest | undefined {
		return this.byId.get(id);
	}

	beginDispatch(draft: IChatDraftRequest): IDisposable | undefined {
		if (this.dispatching.has(draft.id) || (this.getDraft(draft.id) !== draft && this.editingDraft(draft.session) !== draft)) {
			return undefined;
		}
		const attempt: IDraftDispatch = { draft };
		this.dispatching.set(draft.id, attempt);
		return toDisposable(() => {
			if (this.dispatching.get(draft.id) === attempt) {
				this.dispatching.delete(draft.id);
				if (attempt.abandoned) {
					this._onDidResolveDraft.fire(attempt.abandoned);
				}
			}
		});
	}

	dispatchingDraft(id: string): IChatDraftRequest | undefined {
		return this.dispatching.get(id)?.draft;
	}

	reportDraftState(id: string, state: 'shown' | 'hidden', host: ActiveChatSessionHost): void {
		const d = this.byId.get(id);
		if (!d || this.states.get(id) === state) {
			return;
		}
		this.states.set(id, state);
		this._onDidChangeDraftState.fire({ draft: d, state, host });
	}

	takeForEditing(id: string, host: ActiveChatSessionHost, inputUri: URI): IChatDraftRequest | undefined {
		const draft = this.byId.get(id);
		if (!draft || this.dispatching.has(id) || this.editing.has(draft.session)) {
			return undefined;
		}
		this.byId.delete(id);
		this.editing.set(draft.session, { draft, inputUri });
		this._onDidChangeDrafts.fire(draft.session);
		this._onDidChangeDraftState.fire({ draft, state: 'editing', host });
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
