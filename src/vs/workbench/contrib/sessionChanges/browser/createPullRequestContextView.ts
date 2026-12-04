/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { StandardMouseEvent } from '../../../../base/browser/mouseEvent.js';
import { AnchorAlignment, AnchorPosition } from '../../../../base/common/layout.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { ContextViewHandler } from '../../../../platform/contextview/browser/contextViewService.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ISessionPullRequestCreation, ISessionPullRequestOptions, SessionPullRequestSignInRequiredError } from '../../sessions/common/pullRequestCreation.js';
import { CreatePullRequestFocusedContext } from '../../sessions/common/changes.js';
import { CreatePullRequestPreferences } from '../../sessions/common/createPullRequestPreferences.js';
import { CreatePullRequestWidget, ICreatePullRequestFormContent, ICreatePullRequestWidgetOptions } from './createPullRequestWidget.js';

export interface ICreatePullRequestContextViewOptions extends Pick<ICreatePullRequestWidgetOptions, 'chat' | 'branchName' | 'baseBranchName' | 'artifactIntegrations' | 'initialDraft' | 'initialContent' | 'sendToChat'> {
	readonly onHide?: () => void;
	readonly onRestoreFocus?: () => void;
	/**
	 * Opens the form again with its content, where its button is rendered now. Used when the owner of this view is
	 * disposed while the form is signing in, such as when signing in renders the button again: the form opens again
	 * once signing in succeeds.
	 */
	readonly reopen?: (content: ICreatePullRequestFormContent) => void;
}

/**
 * The way a window's title bar opens the Create PR form of a session's pull request operation, which outlives the
 * title bar's buttons: a form whose button is rendered again opens again from the button that replaced it.
 */
export class CreatePullRequestFormOpeners {
	private readonly openers = new WeakMap<ISessionPullRequestCreation, Map<number, (content: ICreatePullRequestFormContent) => void>>();

	/** Registers how the window with `windowId` opens the form for `creation`, replacing an earlier registration. */
	register(creation: ISessionPullRequestCreation, windowId: number, open: (content: ICreatePullRequestFormContent) => void): IDisposable {
		let byWindow = this.openers.get(creation);
		if (!byWindow) {
			byWindow = new Map();
			this.openers.set(creation, byWindow);
		}
		byWindow.set(windowId, open);
		const registered = byWindow;
		return toDisposable(() => {
			if (registered.get(windowId) === open) {
				registered.delete(windowId);
			}
		});
	}

	/** Opens the form for `creation` in the window with `windowId`, if that window shows its operation. */
	open(creation: ISessionPullRequestCreation, windowId: number, content: ICreatePullRequestFormContent): void {
		this.openers.get(creation)?.get(windowId)?.(content);
	}
}

export class CreatePullRequestContextView extends Disposable {
	private readonly view = this._register(new MutableDisposable());
	private readonly formContextView: ContextViewHandler;
	private readonly preferences: CreatePullRequestPreferences;
	private readonly savedContent = new WeakMap<ISessionPullRequestCreation, {
		readonly chat: string | undefined;
		readonly branchName: string | undefined;
		readonly baseBranchName: string | undefined;
		readonly content: ICreatePullRequestFormContent;
	}>();
	private disposing = false;

	constructor(
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILayoutService layoutService: ILayoutService,
		@IHoverService private readonly hoverService: IHoverService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IStorageService storageService: IStorageService,
		@ILogService logService: ILogService,
	) {
		super();
		// Keep the form alive when Accessibility Help uses the shared context view.
		this.formContextView = this._register(new ContextViewHandler(layoutService));
		this.preferences = new CreatePullRequestPreferences(storageService, logService);
	}

	show(anchor: HTMLElement, creation: ISessionPullRequestCreation, options?: ICreatePullRequestContextViewOptions, onCreated?: (options: ISessionPullRequestOptions) => void): void {
		this.close();
		const saved = this.savedContent.get(creation);
		// Content generated from one chat's conversation is not restored for another chat.
		const initialContent = options?.initialContent
			?? (saved?.chat === options?.chat?.toString() && saved?.branchName === options?.branchName && saved?.baseBranchName === options?.baseBranchName ? saved?.content : undefined);
		this.savedContent.delete(creation);
		const previouslyFocused = dom.getActiveElement();
		let widget: CreatePullRequestWidget;
		let active = true;
		let restoreFocus = true;
		let preserveContent = true;
		let submittedContent: ICreatePullRequestFormContent | undefined;
		let contentToReopen: ICreatePullRequestFormContent | undefined;
		const view = this.formContextView.showContextView({
			getAnchor: () => anchor,
			anchorAlignment: AnchorAlignment.RIGHT,
			anchorPosition: AnchorPosition.BELOW,
			layer: -1,
			render: container => {
				const store = new DisposableStore();
				widget = store.add(new CreatePullRequestWidget({
					...options,
					creation,
					initialContent,
					preferences: this.preferences.read(),
					onDidChangePreferences: change => this.preferences.update(change),
					onCancel: () => {
						preserveContent = false;
						this.close();
					},
					onDismiss: () => this.close(),
					onWillCreate: () => {
						submittedContent = widget.getFormContent();
						this.savedContent.set(creation, {
							chat: options?.chat?.toString(),
							branchName: options?.branchName,
							baseBranchName: options?.baseBranchName,
							content: submittedContent,
						});
						this.close();
					},
					onCreated: (options, message) => {
						preserveContent = false;
						if (submittedContent && this.savedContent.get(creation)?.content === submittedContent) {
							this.savedContent.delete(creation);
						}
						if (message) {
							this.notificationService.info(message);
						}
						onCreated?.(options);
						if (active) {
							this.close();
						}
					},
					onDetachedError: error => this.reportDetachedError(error),
					onDetachedSignIn: () => {
						if (contentToReopen) {
							options?.reopen?.(contentToReopen);
						}
					},
					onDidSendToChat: () => {
						preserveContent = false;
						if (active) {
							this.close();
						}
					},
					onLayout: () => this.formContextView.layout(),
				}, this.hoverService, this.contextMenuService));
				container.appendChild(widget.domNode);
				store.add(toDisposable(() => widget.domNode.remove()));
				const contextKeyService = store.add(this.contextKeyService.createScoped(widget.domNode));
				CreatePullRequestFocusedContext.bindTo(contextKeyService).set(true);
				widget.layout();
				return store;
			},
			focus: () => widget.focus(),
			layout: () => widget.layout(),
			onDOMEvent: (event: Event | StandardMouseEvent) => {
				if (!(event instanceof StandardMouseEvent) || event.browserEvent.type !== dom.EventType.CLICK) {
					return;
				}
				const path = event.browserEvent.composedPath();
				if (!widget.isSubmitting && !widget.isSigningIn && !path.includes(widget.domNode) && !path.includes(anchor) && !path.includes(this.contextViewService.getContextViewElement())) {
					restoreFocus = false;
					this.close();
				}
			},
			onHide: () => {
				active = false;
				// Only a form its owner closes opens again, and only once a sign-in it started succeeds; one the user closes stays closed.
				if (this.disposing) {
					contentToReopen = widget.getFormContent();
				}
				if (preserveContent && !widget.isSubmitting) {
					this.savedContent.set(creation, {
						chat: options?.chat?.toString(),
						branchName: options?.branchName,
						baseBranchName: options?.baseBranchName,
						content: widget.getFormContent(),
					});
				}
				if (restoreFocus) {
					if (dom.isHTMLElement(previouslyFocused) && previouslyFocused.isConnected) {
						previouslyFocused.focus();
					} else if (options?.onRestoreFocus) {
						options.onRestoreFocus();
					} else {
						anchor.focus();
					}
				}
				options?.onHide?.();
			},
		});
		this.view.value = toDisposable(() => view.close());
	}

	close(): void {
		this.view.clear();
	}

	override dispose(): void {
		this.disposing = true;
		super.dispose();
	}

	/** Reports a failure after the form closed; one that signing in resolves offers to sign in, after which Create PR restores the form's content. */
	private reportDetachedError(error: Error): void {
		if (!(error instanceof SessionPullRequestSignInRequiredError)) {
			this.notificationService.error(error);
			return;
		}
		this.notificationService.prompt(Severity.Error, error.message, [{
			label: localize('createPR.signIn', "Sign In"),
			run: () => error.signIn().catch(signInError => {
				if (!isCancellationError(signInError)) {
					this.notificationService.error(signInError);
				}
			}),
		}]);
	}
}
