/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, IDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, IObservable } from '../../../../../base/common/observable.js';
import { ICustomViewDescriptor, ICustomViewOpenRequest, ICustomViewService } from '../customView.js';
import { IPinnedCanvas, IPinnedCanvasService } from '../pinnedCanvases.js';
import { IAquariumService, IMountedToggleHandle } from '../aquarium.js';
import { ICodeReviewService, IPRReviewCommentTarget, IPRReviewState, PRReviewStateKind } from '../codeReviewService.js';
import { ISideChatPlacementService } from '../sideChatPlacement.js';

/**
 * The custom views of an editor window: it shows none, so the sessions list offers none of the
 * entries that open one, such as Automations.
 */
export class EditorWindowCustomViewService implements ICustomViewService {

	declare readonly _serviceBrand: undefined;

	readonly activeCustomView: IObservable<ICustomViewDescriptor | undefined> = constObservable(undefined);
	readonly activeCustomViewOpen: IObservable<ICustomViewOpenRequest | undefined> = constObservable(undefined);
	readonly desiredCustomViewId = undefined;

	registerCustomView(): IDisposable {
		return Disposable.None;
	}

	showCustomView(): void { }

	hideCustomView(): void { }
}

/** The pinned canvases of an editor window: it has none, so the sessions list shows none. */
/** An editor window has no side pane: side chats show where they did before. */
export class EditorWindowSideChatPlacementService implements ISideChatPlacementService {

	declare readonly _serviceBrand: undefined;

	readonly inSidePane: IObservable<boolean> = constObservable(false);
}

export class EditorWindowPinnedCanvasService implements IPinnedCanvasService {

	declare readonly _serviceBrand: undefined;

	readonly enabled: IObservable<boolean> = constObservable(false);
	readonly entries: IObservable<readonly IPinnedCanvas[]> = constObservable([]);
	readonly selected: IObservable<IPinnedCanvas | undefined> = constObservable(undefined);

	getEntry(): IPinnedCanvas | undefined { return undefined; }
	isPinned(): boolean { return false; }
	isShown(): boolean { return false; }
	getTrackedCanvas(): undefined { return undefined; }
	pin(): boolean { return false; }
	unpin(): void { }
	async show(): Promise<void> { }
	reconnect(): void { }
	async goToChat(): Promise<void> { }
	async closeCanvas(): Promise<void> { }
}

/** The aquarium of an editor window: it has none, as only the Agents window shows it. */
export class EditorWindowAquariumService implements IAquariumService {

	declare readonly _serviceBrand: undefined;

	readonly actionVisible: IObservable<boolean> = constObservable(false);

	mountToggle(): IMountedToggleHandle {
		return { setHostVisible: () => { }, dispose: () => { } };
	}

	toggleActionVisibility(): boolean {
		return false;
	}

	simulateStreak(): void { }
}

/** The pull request reviews of agent sessions in an editor window: it loads none, as only the Agents window does. */
export class EditorWindowCodeReviewService implements ICodeReviewService {

	declare readonly _serviceBrand: undefined;

	private readonly _none: IObservable<IPRReviewState> = constObservable({ kind: PRReviewStateKind.None });

	getPRReviewState(): IObservable<IPRReviewState> {
		return this._none;
	}

	getPRReviewCommentPullRequests(): readonly [] {
		return [];
	}

	async getPRReviewCommentTargets(): Promise<readonly IPRReviewCommentTarget[]> {
		return [];
	}

	peekPRReviewCommentTargets(): readonly [] {
		return [];
	}

	prefetchPRReviewCommentTargets(): void { }

	createPRReviewComment(): Promise<void> {
		return Promise.reject(new Error('Pull request reviews are not available in this window'));
	}

	async resolvePRReviewThread(): Promise<void> { }
	markPRReviewCommentConverted(): void { }
	dismissPRReviewComment(): void { }
}
