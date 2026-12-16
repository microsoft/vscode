/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap } from '../../../base/common/lifecycle.js';
import { URI, UriComponents } from '../../../base/common/uri.js';
import { IRange } from '../../../editor/common/core/range.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { CommentThreadsView } from '../../contrib/comments/browser/commentThreadsView.js';
import { extHostNamedCustomer, IExtHostContext } from '../../services/extensions/common/extHostCustomers.js';
import { ExtHostCommentThreadsViewShape, ExtHostContext, MainContext, MainThreadCommentThreadsViewShape } from '../common/extHost.protocol.js';

@extHostNamedCustomer(MainContext.MainThreadCommentThreadsView)
export class MainThreadCommentThreadsView extends Disposable implements MainThreadCommentThreadsViewShape {

	private readonly _proxy: ExtHostCommentThreadsViewShape;
	private readonly _views = this._register(new DisposableMap<number, CommentThreadsView>());

	constructor(
		extHostContext: IExtHostContext,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super();
		this._proxy = extHostContext.getProxy(ExtHostContext.ExtHostCommentThreadsView);
	}

	async $createCommentThreadsView(handle: number, uri: UriComponents): Promise<void> {
		const view = this._instantiationService.createInstance(CommentThreadsView, URI.revive(uri));
		this._views.set(handle, view);
		view.onDidChange(() => this._proxy.$acceptCommentThreads(handle, view.snapshot));
		view.onDidRevealThread(id => this._proxy.$revealCommentThread(handle, id));
		this._proxy.$acceptCommentThreads(handle, view.snapshot);
	}

	async $createCommentThread(handle: number, range: IRange, text: string): Promise<void> {
		await this._views.get(handle)?.createThread(range, text);
	}

	async $runCommentThreadAction(handle: number, actionId: string, text: string | undefined): Promise<void> {
		await this._views.get(handle)?.runAction(actionId, text);
	}

	async $disposeCommentThreadsView(handle: number): Promise<void> {
		this._views.deleteAndDispose(handle);
	}
}
