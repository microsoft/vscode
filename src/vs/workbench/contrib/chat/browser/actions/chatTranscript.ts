/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError } from '../../../../../base/common/async.js';
import { cancelOnDispose } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IProgressService, ProgressLocation } from '../../../../../platform/progress/common/progress.js';
import { IChatModel } from '../../common/model/chatModel.js';

/** Takes a copy/export snapshot after the requested history has reached the model. */
export async function readChatTranscript<T>(model: IChatModel, progressService: IProgressService, read: () => T, requestId?: string): Promise<T> {
	const incomplete = () => new Error(localize('chat.transcript.incomplete', "Couldn't load the requested chat history. Nothing was copied or exported."));
	const olderCursor = () => {
		if (requestId === undefined && model.olderHistoryUnavailable?.get()) {
			throw incomplete();
		}
		return requestId === undefined ? model.olderHistoryCursor?.get() : undefined;
	};
	const nextReply = () => {
		const deferred = model.deferredResponseIds?.get();
		if (requestId !== undefined) {
			return deferred?.has(requestId) ? requestId : undefined;
		}
		return deferred?.values().next().value;
	};
	const snapshot = () => {
		if (model.getRequests().some(request => (requestId === undefined || requestId === request.id) && request.response?.isDeferred)) {
			throw incomplete();
		}
		return read();
	};
	if (olderCursor() === undefined && nextReply() === undefined) {
		return snapshot();
	}

	const store = new DisposableStore();
	const token = cancelOnDispose(store);
	store.add(model.onDidDispose(() => store.dispose()));
	try {
		return await progressService.withProgress({
			location: ProgressLocation.Notification,
			title: localize('chat.transcript.loading', "Loading chat history…"),
			delay: 500,
			cancellable: true,
		}, async () => {
			const pages = new Set<string>();
			const replies = new Set<string>();
			while (!token.isCancellationRequested) {
				const cursor = olderCursor();
				if (cursor !== undefined) {
					if (!model.loadOlderHistory || pages.has(cursor)) {
						throw incomplete();
					}
					pages.add(cursor);
					await raceCancellationError(model.loadOlderHistory(), token);
					continue;
				}
				const id = nextReply();
				if (id === undefined) {
					return snapshot();
				}
				if (!model.loadDeferredResponse || replies.has(id)) {
					throw incomplete();
				}
				replies.add(id);
				await raceCancellationError(model.loadDeferredResponse(id), token);
			}
			throw new CancellationError();
		}, () => store.dispose());
	} finally {
		store.dispose();
	}
}
