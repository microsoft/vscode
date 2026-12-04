/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { Radio } from '../../../../base/browser/ui/radio/radio.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorOpenContext } from '../../../../workbench/common/editor.js';
import { SearchEditor } from '../../../../workbench/contrib/searchEditor/browser/searchEditor.js';
import { SearchEditorInput } from '../../../../workbench/contrib/searchEditor/browser/searchEditorInput.js';
import { IChatEntitlementService } from '../../../../workbench/services/chat/common/chatEntitlementService.js';
import { ChatSearchWidget } from './chatSearchWidget.js';
import './media/sessionsSearchEditor.css';

class SessionsSearchScope extends Disposable {
	readonly element = dom.$('.sessions-search-editor');
	private readonly header = dom.append(this.element, dom.$('.sessions-search-scope'));
	readonly files = dom.append(this.element, dom.$('.sessions-search-files'));
	private readonly radio = this._register(new Radio({
		ariaLabel: localize('searchScope.label', "Search in"),
		className: 'segmented',
		items: [{ text: localize('searchScope.files', "Files"), isActive: true }, { text: localize('searchScope.chats', "Chats") }],
	}));
	private readonly chat = this._register(new MutableDisposable<ChatSearchWidget>());

	get chats(): ChatSearchWidget | undefined { return this.chat.value; }

	constructor(
		private readonly relayout: () => void,
		focusFiles: () => void,
		@IInstantiationService instantiationService: IInstantiationService,
		@IChatEntitlementService entitlement: IChatEntitlementService,
	) {
		super();
		this.header.appendChild(this.radio.domNode);
		this._register(this.radio.onDidSelect(index => {
			if (index === 0 || this.header.hidden) {
				this.showFiles();
			} else if (!this.chats) {
				this.chat.value = instantiationService.createInstance(ChatSearchWidget);
				this.files.hidden = true;
				this.element.appendChild(this.chat.value.element);
				this.relayout();
			}
		}));
		this._register(autorun(reader => {
			const { hidden, disabled, disabledInWorkspace } = entitlement.sentimentObs.read(reader);
			const hide = !!(hidden || disabled || disabledInWorkspace);
			const restoreFocus = hide && (dom.isAncestorOfActiveElement(this.header) || !!this.chats && dom.isAncestorOfActiveElement(this.chats.element));
			if (hide) {
				this.showFiles();
			}
			this.header.hidden = hide;
			this.relayout();
			if (restoreFocus) {
				focusFiles();
			}
		}));
	}

	showFiles(): void {
		if (this.chats) {
			this.chats.element.remove();
			this.chat.clear();
			this.files.hidden = false;
			this.radio.setActiveItem(0);
			this.relayout();
		}
	}

	layout(dimension: dom.Dimension): dom.Dimension {
		dom.size(this.element, dimension.width, dimension.height);
		this.chats?.layout();
		return new dom.Dimension(dimension.width, this.files.clientHeight);
	}
}

/** The Files scope is the regular Search Editor, including its input, model, keybindings and view state. */
export class SessionsSearchEditor extends SearchEditor {
	private scope!: SessionsSearchScope;
	private availableSize?: dom.Dimension;
	private lastInput?: SearchEditorInput;
	private readonly inputLifetime = this._register(new MutableDisposable<IDisposable>());

	protected override createEditor(parent: HTMLElement): void {
		this.scope = this._register(this.instantiationService.createInstance(SessionsSearchScope, () => {
			if (this.availableSize) {
				this.layout(this.availableSize);
			}
		}, () => super.focusSearchInput()));
		parent.appendChild(this.scope.element);
		super.createEditor(this.scope.files);
	}

	override layout(dimension: dom.Dimension): void {
		this.availableSize = dimension;
		const size = this.scope.layout(dimension);
		if (!this.scope.chats) {
			super.layout(size);
		}
	}

	override focus(): void {
		if (this.scope?.chats) {
			this.scope.chats.focus();
		} else {
			super.focus();
		}
	}

	override focusSearchInput(): void {
		if (this.scope.chats) {
			this.scope.chats.focus();
		} else {
			super.focusSearchInput();
		}
	}

	runSearch(): Promise<void> {
		return this.scope.chats ? this.scope.chats.run() : this.triggerSearch({ resetCursor: false });
	}

	override setQuery(query: string): void {
		this.scope.showFiles();
		super.setQuery(query);
	}

	override selectQuery(): void {
		this.scope.showFiles();
		super.selectQuery();
	}

	override async setInput(input: SearchEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		if (input !== this.lastInput) {
			this.scope.showFiles();
			this.lastInput = input;
			this.inputLifetime.value = input.onWillDispose(() => {
				this.scope.showFiles();
				this.lastInput = undefined;
			});
		}
		await super.setInput(input, options, context, token);
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (!visible) {
			this.scope?.chats?.suspend();
		}
	}
}
