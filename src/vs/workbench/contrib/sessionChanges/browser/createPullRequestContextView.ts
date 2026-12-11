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

/** The chat and branches a form's content was written for. Content is never restored for another chat or branch. */
export interface ICreatePullRequestFormContext {
	readonly chat: string | undefined;
	readonly branchName: string | undefined;
	readonly baseBranchName: string | undefined;
}

/** A form's content together with the chat and branches it was written for. */
export interface ICreatePullRequestFormSnapshot extends ICreatePullRequestFormContext {
	readonly content: ICreatePullRequestFormContent;
}

function getFormContext(options: Pick<ICreatePullRequestWidgetOptions, 'chat' | 'branchName' | 'baseBranchName'> | undefined): ICreatePullRequestFormContext {
	return { chat: options?.chat?.toString(), branchName: options?.branchName, baseBranchName: options?.baseBranchName };
}

function isSameFormContext(a: ICreatePullRequestFormContext, b: ICreatePullRequestFormContext): boolean {
	return a.chat === b.chat && a.branchName === b.branchName && a.baseBranchName === b.baseBranchName;
}

export interface ICreatePullRequestContextViewOptions extends Pick<ICreatePullRequestWidgetOptions, 'chat' | 'branchName' | 'baseBranchName' | 'artifactIntegrations' | 'initialDraft' | 'sendToChat'> {
	readonly onHide?: () => void;
	readonly onRestoreFocus?: () => void;
	/**
	 * Content to open the form with, such as that of a form opened again after signing in. The form does not open when
	 * it was written for another chat or branch than those of these options.
	 */
	readonly restore?: ICreatePullRequestFormSnapshot;
	/**
	 * Opens the form again with its content, where its button is rendered now. Used when signing in from the form, or
	 * from the notification of a creation that needed it, succeeds after the owner of this view was disposed, such as
	 * when signing in renders the button again.
	 */
	readonly reopen?: (snapshot: ICreatePullRequestFormSnapshot) => void;
}

/**
 * The way a window's title bar opens the Create PR form of a session's pull request operation, which outlives the
 * title bar's buttons: a form whose button is rendered again opens again from the button that replaced it.
 */
export class CreatePullRequestFormOpeners {
	private readonly openers = new WeakMap<ISessionPullRequestCreation, { readonly container: HTMLElement; readonly open: (snapshot: ICreatePullRequestFormSnapshot) => void }[]>();

	/** Registers how the button rendered in `container` opens the form for `creation`. */
	register(creation: ISessionPullRequestCreation, container: HTMLElement, open: (snapshot: ICreatePullRequestFormSnapshot) => void): IDisposable {
		let entries = this.openers.get(creation);
		if (!entries) {
			entries = [];
			this.openers.set(creation, entries);
		}
		const entry = { container, open };
		entries.push(entry);
		const registered = entries;
		return toDisposable(() => {
			const index = registered.indexOf(entry);
			if (index >= 0) {
				registered.splice(index, 1);
			}
		});
	}

	/** Opens the form for `creation` from the latest button that shows its operation in the window with `windowId`, if any. */
	open(creation: ISessionPullRequestCreation, windowId: number, snapshot: ICreatePullRequestFormSnapshot): void {
		// A button is rendered before it is added to its window, so its window is only known once it is shown.
		const entries = this.openers.get(creation) ?? [];
		for (let index = entries.length - 1; index >= 0; index--) {
			const { container, open } = entries[index];
			if (container.isConnected && dom.getWindowId(dom.getWindow(container)) === windowId) {
				open(snapshot);
				return;
			}
		}
	}
}

export class CreatePullRequestContextView extends Disposable {
	private readonly view = this._register(new MutableDisposable());
	private readonly formContextView: ContextViewHandler;
	private readonly preferences: CreatePullRequestPreferences;
	private readonly savedContent = new WeakMap<ISessionPullRequestCreation, ICreatePullRequestFormSnapshot>();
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
		const context = getFormContext(options);
		if (options?.restore && !isSameFormContext(options.restore, context)) {
			// The chat or branch changed since the content was written, so it is neither offered nor opened unasked.
			return;
		}
		this.close();
		const saved = this.savedContent.get(creation);
		// Content generated from one chat's conversation is not restored for another chat.
		const initialContent = options?.restore?.content ?? (saved && isSameFormContext(saved, context) ? saved.content : undefined);
		this.savedContent.delete(creation);
		const previouslyFocused = dom.getActiveElement();
		let widget: CreatePullRequestWidget;
		let active = true;
		let restoreFocus = true;
		let preserveContent = true;
		let submittedContent: ICreatePullRequestFormContent | undefined;
		let contentToReopen: ICreatePullRequestFormContent | undefined;
		const reopen = (content: ICreatePullRequestFormContent) => options?.reopen?.({ ...context, content });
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
						this.savedContent.set(creation, { ...context, content: submittedContent });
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
					onDetachedError: error => {
						const submitted = submittedContent;
						this.reportDetachedError(error, submitted ? () => reopen(submitted) : undefined);
					},
					onDetachedSignIn: () => {
						if (contentToReopen) {
							reopen(contentToReopen);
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
					this.savedContent.set(creation, { ...context, content: widget.getFormContent() });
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

	/**
	 * Reports a failure after the form closed. One that signing in resolves offers to sign in, and the form then opens
	 * again with what was submitted, even when signing in rendered its button again.
	 */
	private reportDetachedError(error: Error, reopenSubmitted: (() => void) | undefined): void {
		if (!(error instanceof SessionPullRequestSignInRequiredError)) {
			this.notificationService.error(error);
			return;
		}
		this.notificationService.prompt(Severity.Error, error.message, [{
			label: localize('createPR.signIn', "Sign In"),
			run: () => error.signIn().then(() => reopenSubmitted?.(), signInError => {
				if (!isCancellationError(signInError)) {
					this.notificationService.error(signInError);
				}
			}),
		}]);
	}
}
