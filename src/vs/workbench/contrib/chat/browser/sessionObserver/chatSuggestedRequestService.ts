/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ChatSuggestedRequestOutcome, IChatSuggestedRequest, IChatSuggestedRequestService, IChatSuggestedRequestResolution } from '../../common/sessionObserver/chatSessionObserver.js';

export class ChatSuggestedRequestService extends Disposable implements IChatSuggestedRequestService {
	declare readonly _serviceBrand: undefined;

	private readonly byId = new Map<string, IChatSuggestedRequest>();
	private readonly editing = new ResourceMap<IChatSuggestedRequest>();
	private readonly shown = new Set<string>();
	/** The ids resolved here, which no saved input brings back. */
	private readonly resolved = new Set<string>();

	private readonly _onDidChangeSuggestedRequests = this._register(new Emitter<URI>());
	readonly onDidChangeSuggestedRequests = this._onDidChangeSuggestedRequests.event;
	private readonly _onDidChangeSuggestedRequestState = this._register(new Emitter<{ draft: IChatSuggestedRequest; state: 'shown' | 'editing' }>());
	readonly onDidChangeSuggestedRequestState = this._onDidChangeSuggestedRequestState.event;
	private readonly _onDidResolveSuggestedRequest = this._register(new Emitter<IChatSuggestedRequestResolution>());
	readonly onDidResolveSuggestedRequest = this._onDidResolveSuggestedRequest.event;
	private readonly _onDidEndTakes = this._register(new Emitter<URI>());
	readonly onDidEndTakes = this._onDidEndTakes.event;

	setSuggestedRequest(draft: IChatSuggestedRequest): void {
		if (this.editing.get(draft.session)?.id === draft.id) {
			return;
		}
		for (const d of [...this.byId.values()]) {
			if (isEqual(d.session, draft.session) && d.id !== draft.id) {
				this.resolveSuggestedRequest(d.id, 'expired', { reason: 'superseded' });
			}
		}
		this.byId.set(draft.id, draft);
		this._onDidChangeSuggestedRequests.fire(draft.session);
	}

	resolveSuggestedRequest(id: string, outcome: ChatSuggestedRequestOutcome, details: { reason?: string } = {}): void {
		const d = this.byId.get(id) ?? [...this.editing.values()].find(x => x.id === id);
		if (!d) {
			return;
		}
		this.byId.delete(id);
		this.shown.delete(id);
		this.resolved.add(id);
		if (this.resolved.size > 64) {
			this.resolved.delete(this.resolved.values().next().value!);
		}
		if (this.editingSuggestedRequest(d.session)?.id === id) {
			this.editing.delete(d.session);
		}
		this._onDidChangeSuggestedRequests.fire(d.session);
		this._onDidResolveSuggestedRequest.fire({ draft: d, outcome, ...details });
	}

	getSuggestedRequests(session: URI): readonly IChatSuggestedRequest[] {
		return [...this.byId.values()].filter(d => isEqual(d.session, session));
	}

	getSuggestedRequest(id: string): IChatSuggestedRequest | undefined {
		return this.byId.get(id);
	}

	reportSuggestedRequestShown(id: string): void {
		const d = this.byId.get(id);
		if (!d || this.shown.has(id)) {
			return;
		}
		this.shown.add(id);
		this._onDidChangeSuggestedRequestState.fire({ draft: d, state: 'shown' });
	}

	takeForEditing(id: string): IChatSuggestedRequest | undefined {
		const draft = this.byId.get(id);
		if (!draft) {
			return undefined;
		}
		const held = this.editing.get(draft.session);
		if (held) {
			this.resolveSuggestedRequest(held.id, 'expired', { reason: 'superseded' });
		}
		this.byId.delete(id);
		this.editing.set(draft.session, draft);
		this._onDidChangeSuggestedRequests.fire(draft.session);
		this._onDidChangeSuggestedRequestState.fire({ draft, state: 'editing' });
		return draft;
	}

	editingSuggestedRequest(session: URI): IChatSuggestedRequest | undefined {
		return this.editing.get(session);
	}

	editingSuggestedRequests(): readonly IChatSuggestedRequest[] {
		return [...this.editing.values()];
	}

	restoreEditing(draft: IChatSuggestedRequest): void {
		if (!this.editing.has(draft.session) && !this.byId.has(draft.id) && !this.resolved.has(draft.id)) {
			this.editing.set(draft.session, draft);
			this._onDidChangeSuggestedRequests.fire(draft.session);
		}
	}

	endTakes(session: URI): void {
		const held = this.editing.get(session);
		if (held) {
			this.resolveSuggestedRequest(held.id, 'expired', { reason: 'sentElsewhere' });
		}
		this._onDidEndTakes.fire(session);
	}
}
