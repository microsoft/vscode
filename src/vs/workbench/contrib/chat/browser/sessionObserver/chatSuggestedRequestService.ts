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
	private readonly editing = new ResourceMap<{ draft: IChatSuggestedRequest; inputUri: URI }>();
	private readonly shown = new Set<string>();

	private readonly _onDidChangeSuggestedRequests = this._register(new Emitter<URI>());
	readonly onDidChangeSuggestedRequests = this._onDidChangeSuggestedRequests.event;
	private readonly _onDidChangeSuggestedRequestState = this._register(new Emitter<{ draft: IChatSuggestedRequest; state: 'shown' | 'editing' }>());
	readonly onDidChangeSuggestedRequestState = this._onDidChangeSuggestedRequestState.event;
	private readonly _onDidResolveSuggestedRequest = this._register(new Emitter<IChatSuggestedRequestResolution>());
	readonly onDidResolveSuggestedRequest = this._onDidResolveSuggestedRequest.event;

	setSuggestedRequest(draft: IChatSuggestedRequest): void {
		for (const d of [...this.byId.values()]) {
			if (isEqual(d.session, draft.session) && d.id !== draft.id) {
				this.resolveSuggestedRequest(d.id, 'expired', { reason: 'superseded' });
			}
		}
		this.byId.set(draft.id, draft);
		this._onDidChangeSuggestedRequests.fire(draft.session);
	}

	resolveSuggestedRequest(id: string, outcome: ChatSuggestedRequestOutcome, details: { reason?: string } = {}): void {
		const d = this.byId.get(id) ?? [...this.editing.values()].find(x => x.draft.id === id)?.draft;
		if (!d) {
			return;
		}
		this.byId.delete(id);
		this.shown.delete(id);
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

	takeForEditing(id: string, inputUri: URI): IChatSuggestedRequest | undefined {
		const draft = this.byId.get(id);
		if (!draft || this.editing.has(draft.session)) {
			return undefined;
		}
		this.byId.delete(id);
		this.editing.set(draft.session, { draft, inputUri });
		this._onDidChangeSuggestedRequests.fire(draft.session);
		this._onDidChangeSuggestedRequestState.fire({ draft, state: 'editing' });
		return draft;
	}

	editingSuggestedRequest(session: URI, inputUri?: URI): IChatSuggestedRequest | undefined {
		const editing = this.editing.get(session);
		return !inputUri || isEqual(editing?.inputUri, inputUri) ? editing?.draft : undefined;
	}

	releaseInput(inputUri: URI): void {
		for (const editing of this.editing.values()) {
			if (isEqual(editing.inputUri, inputUri)) {
				this.resolveSuggestedRequest(editing.draft.id, 'expired', { reason: 'inputDisposed' });
			}
		}
	}
}
