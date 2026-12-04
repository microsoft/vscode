/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/agentFeedbackEditorCommentButton.css';
import { $, addDisposableListener, addStandardDisposableListener, append, EventType, isHTMLElement } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { decodeKeybinding } from '../../../../base/common/keybindings.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { OS } from '../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ICodeEditor, IOverlayWidget, IOverlayWidgetPosition } from '../../../../editor/browser/editorBrowser.js';
import { Range } from '../../../../editor/common/core/range.js';
import { Selection, SelectionDirection } from '../../../../editor/common/core/selection.js';
import { IEditorContribution } from '../../../../editor/common/editorCommon.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { CommentController } from '../../../../workbench/contrib/comments/browser/commentsController.js';
import { AGENTS_WINDOW_EDITOR_COMMENTS_SETTING } from '../../../../workbench/contrib/comments/common/commentsConfiguration.js';
import { IAgentFeedbackService } from '../../../../workbench/contrib/sessions/browser/agentFeedback.js';
import { agentFeedbackEnabledForEditor } from './agentFeedbackEditorInputContribution.js';
import { getAddFeedbackLabel, getSelectionOverlayWidgetPosition } from './agentFeedbackEditorUtils.js';

const addCommentKeybinding = KeyMod.CtrlCmd | KeyCode.KeyI;

/**
 * The button at the selection in an editor that starts a comment on the selection in the editor's comment widget.
 */
class AgentFeedbackCommentButtonWidget extends Disposable implements IOverlayWidget {

	private static readonly _ID = 'agentFeedback.commentButtonWidget';

	readonly allowEditorOverflow = false;

	private readonly _domNode: HTMLElement;
	private readonly _button: HTMLButtonElement;
	private readonly _label: HTMLElement;
	private _position: IOverlayWidgetPosition | null = null;

	private readonly _onDidClick = this._register(new Emitter<void>());
	readonly onDidClick: Event<void> = this._onDidClick.event;

	constructor(
		private readonly _editor: ICodeEditor,
		private readonly _keybinding: { readonly label: string; readonly ariaLabel: string } | undefined,
	) {
		super();
		this._domNode = $('.agent-feedback-comment-button-widget');
		this._domNode.style.display = 'none';
		this._button = append(this._domNode, $<HTMLButtonElement>('button.agent-feedback-comment-button', { type: 'button' }));
		append(this._button, $(`span${ThemeIcon.asCSSSelector(Codicon.comment)}`, { 'aria-hidden': 'true' }));
		this._label = append(this._button, $('span'));
		if (_keybinding) {
			append(this._button, $('span.agent-feedback-comment-button-keybinding', { 'aria-hidden': 'true' }, _keybinding.label));
		}

		// Keep the focus, and so the selection, in the editor until the comment widget takes it.
		this._register(addDisposableListener(this._button, EventType.MOUSE_DOWN, e => e.preventDefault()));
		this._register(addDisposableListener(this._button, EventType.CLICK, () => this._onDidClick.fire()));
	}

	getId(): string {
		return AgentFeedbackCommentButtonWidget._ID;
	}

	getDomNode(): HTMLElement {
		return this._domNode;
	}

	getPosition(): IOverlayWidgetPosition | null {
		return this._position;
	}

	setPosition(position: IOverlayWidgetPosition | null): void {
		this._position = position;
		this._editor.layoutOverlayWidget(this);
	}

	setLabel(label: string): void {
		this._label.textContent = label;
		this._button.setAttribute('aria-label', this._keybinding
			? localize('agentFeedback.commentButton.ariaLabel', "{0} ({1})", label, this._keybinding.ariaLabel)
			: label);
	}

	show(): void {
		this._domNode.style.display = '';
	}

	hide(): void {
		this._domNode.style.display = 'none';
	}
}

/**
 * Offers to comment on the selection in an editor when agent feedback is written with the editor's comment widgets
 * ({@link AGENTS_WINDOW_EDITOR_COMMENTS_SETTING}), which otherwise only start a comment from the gutter.
 */
export class AgentFeedbackEditorCommentButtonContribution extends Disposable implements IEditorContribution {

	static readonly ID = 'agentFeedback.editorCommentButtonContribution';

	private _widget: AgentFeedbackCommentButtonWidget | undefined;
	/** The selection that the button is shown for. */
	private _selection: Selection | undefined;
	/** The selection that a comment was started on or that the button was dismissed for, which doesn't show the button again. */
	private _dismissedSelection: Selection | undefined;
	private _mouseDown = false;
	private readonly _visibleDisposables = this._register(new DisposableStore());

	constructor(
		private readonly _editor: ICodeEditor,
		@IAgentFeedbackService private readonly _agentFeedbackService: IAgentFeedbackService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IKeybindingService private readonly _keybindingService: IKeybindingService,
	) {
		super();

		this._register(this._editor.onDidChangeCursorSelection(() => this._update()));
		this._register(this._editor.onDidFocusEditorText(() => this._update()));
		this._register(this._editor.onDidBlurEditorWidget(() => this._hide()));
		this._register(this._editor.onDidChangeModel(() => {
			this._dismissedSelection = undefined;
			this._hide();
		}));
		this._register(this._editor.onMouseDown(e => {
			if (this._isWidgetTarget(e.event.target)) {
				return;
			}
			// The button shows once the selection is made.
			this._mouseDown = true;
			this._hide();
		}));
		this._register(this._editor.onMouseUp(e => {
			this._mouseDown = false;
			if (!this._isWidgetTarget(e.event.target)) {
				this._update();
			}
		}));
		this._register(Event.any(this._editor.onDidScrollChange, this._editor.onDidLayoutChange)(() => this._layout()));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AGENTS_WINDOW_EDITOR_COMMENTS_SETTING)) {
				this._update();
			}
		}));
		this._register(this._agentFeedbackService.onDidChangeFeedbackScope(() => this._update()));
		// The commenting ranges are computed after the editor's model or the comments change, such as after a selection
		// that is restored when the editor opens.
		const commentController = CommentController.get(this._editor);
		if (commentController) {
			this._register(commentController.onDidUpdateCommentingRanges(() => this._update()));
		}
	}

	private _update(): void {
		if (this._mouseDown) {
			return;
		}

		const selection = this._editor.getSelection();
		if (!selection || selection.isEmpty()) {
			this._dismissedSelection = undefined;
			this._hide();
			return;
		}
		if (!this._editor.hasTextFocus() || this._dismissedSelection?.equalsSelection(selection) || !this._canComment(selection)) {
			this._hide();
			return;
		}

		this._dismissedSelection = undefined;
		this._show(selection);
	}

	private _canComment(selection: Selection): boolean {
		const model = this._editor.getModel();
		return !!model
			&& this._configurationService.getValue<boolean>(AGENTS_WINDOW_EDITOR_COMMENTS_SETTING) === true
			&& this._contextKeyService.contextMatchesRules(agentFeedbackEnabledForEditor)
			&& !!this._agentFeedbackService.getFeedbackSessionResource(model.uri)
			&& !!CommentController.get(this._editor)?.getCommentingOwners(Range.lift(selection)).length;
	}

	private _show(selection: Selection): void {
		const model = this._editor.getModel();
		if (!model) {
			return;
		}

		const widget = this._ensureWidget();
		widget.setLabel(getAddFeedbackLabel(this._agentFeedbackService, model.uri));
		if (!this._selection) {
			widget.show();
			this._registerKeyListener();
		}
		this._selection = selection;
		this._layout();
	}

	private _hide(): void {
		if (!this._selection) {
			return;
		}
		this._selection = undefined;
		this._visibleDisposables.clear();
		this._widget?.hide();
		this._widget?.setPosition(null);
	}

	private _layout(): void {
		if (!this._widget || !this._selection) {
			return;
		}
		const preferBelow = this._selection.getDirection() === SelectionDirection.LTR;
		const anchorPosition = preferBelow ? this._selection.getEndPosition() : this._selection.getStartPosition();
		const domNode = this._widget.getDomNode();
		this._widget.setPosition(getSelectionOverlayWidgetPosition(this._editor, anchorPosition, preferBelow, domNode.offsetWidth || 120, domNode.offsetHeight || 26));
	}

	private _ensureWidget(): AgentFeedbackCommentButtonWidget {
		if (!this._widget) {
			const keybinding = decodeKeybinding(addCommentKeybinding, OS);
			const [resolvedKeybinding] = keybinding ? this._keybindingService.resolveKeybinding(keybinding) : [];
			const label = resolvedKeybinding?.getLabel();
			const ariaLabel = resolvedKeybinding?.getAriaLabel();
			this._widget = this._register(new AgentFeedbackCommentButtonWidget(this._editor, label && ariaLabel ? { label, ariaLabel } : undefined));
			this._register(this._widget.onDidClick(() => this._addComment()));
			this._editor.addOverlayWidget(this._widget);
		}
		return this._widget;
	}

	private _registerKeyListener(): void {
		const editorDomNode = this._editor.getDomNode();
		if (!editorDomNode) {
			return;
		}
		this._visibleDisposables.add(addStandardDisposableListener(editorDomNode, EventType.KEY_DOWN, e => {
			const isButtonFocused = this._isWidgetTarget(e.target);
			if (e.equals(KeyCode.Escape) && (isButtonFocused || this._editor.hasTextFocus())) {
				this._dismissedSelection = this._selection;
				this._hide();
				if (isButtonFocused) {
					// The editor only handles Escape when its text is focused.
					e.preventDefault();
					e.stopPropagation();
					this._editor.focus();
				}
			} else if (e.equals(addCommentKeybinding) && this._editor.hasTextFocus() && !this._keybindingService.inChordMode) {
				// In a chord, such as the one for Show or Focus Hover, the key is the chord's.
				e.preventDefault();
				e.stopPropagation();
				this._addComment();
			}
		}));
	}

	private _addComment(): void {
		const selection = this._selection;
		const controller = CommentController.get(this._editor);
		if (!selection || !controller) {
			return;
		}
		this._dismissedSelection = selection;
		this._hide();
		// Unlike the gutter, the button starts a new comment even where the selection ends on a line with a comment.
		void controller.addCommentAtLine(Range.lift(selection), undefined);
	}

	private _isWidgetTarget(target: EventTarget | null): boolean {
		return !!this._widget && isHTMLElement(target) && this._widget.getDomNode().contains(target);
	}

	override dispose(): void {
		if (this._widget) {
			this._editor.removeOverlayWidget(this._widget);
		}
		super.dispose();
	}
}
