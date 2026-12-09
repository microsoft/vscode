/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { DomScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { ScrollbarVisibility } from '../../../../base/common/scrollable.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { EditorInputCapabilities, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { WrappedView } from './wrappedView.js';

export const wrappedIcon = registerIcon('wrapped-view-icon', Codicon.gift, localize('wrappedViewIcon', "Icon of VS Code Wrapped."));

/**
 * The single editor that hosts VS Code Wrapped in an editor window.
 */
export class WrappedEditorInput extends EditorInput {

	static readonly ID = 'workbench.editor.wrapped';

	private static _instance: WrappedEditorInput | undefined;
	static get instance(): WrappedEditorInput {
		if (!WrappedEditorInput._instance || WrappedEditorInput._instance.isDisposed()) {
			WrappedEditorInput._instance = new WrappedEditorInput();
		}
		return WrappedEditorInput._instance;
	}

	readonly resource = URI.from({ scheme: 'vscode-wrapped', path: 'default' });

	override get typeId(): string { return WrappedEditorInput.ID; }

	override get editorId(): string | undefined { return WrappedEditorInput.ID; }

	override get capabilities(): EditorInputCapabilities { return EditorInputCapabilities.Readonly | EditorInputCapabilities.Singleton; }

	override getName(): string {
		return localize('wrapped.editorName', "VS Code Wrapped");
	}

	override getIcon(): ThemeIcon {
		return wrappedIcon;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || other instanceof WrappedEditorInput;
	}
}

export class WrappedEditor extends EditorPane {

	static readonly ID = WrappedEditorInput.ID;

	private view: WrappedView | undefined;
	private scrollable: DomScrollableElement | undefined;
	private content: HTMLElement | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super(WrappedEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		const scrollContent = DOM.$('.wrapped-editor-scroll');
		const content = this.content = DOM.append(scrollContent, DOM.$('.wrapped-editor-content'));
		const scrollable = this.scrollable = this._register(new DomScrollableElement(scrollContent, {
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Auto,
			useShadows: false,
		}));
		this._register(DOM.addDisposableListener(scrollContent, DOM.EventType.SCROLL, () => scrollable.setScrollPosition({ scrollTop: scrollContent.scrollTop })));
		const body = scrollable.getDomNode();
		body.classList.add('wrapped-editor');
		parent.appendChild(body);

		const view = this.view = this._register(this.instantiationService.createInstance(WrappedView));
		view.render(content);

		// The recap grows and shrinks as it loads, so keep the scrollbar in sync with it.
		const observer = this._register(new DOM.DisposableResizeObserver('wrappedEditor', () => scrollable.scanDomNode(), DOM.getWindow(parent)));
		observer.observe(content);
	}

	override focus(): void {
		super.focus();
		this.view?.focus();
	}

	restart(): void {
		this.view?.restart();
		this.scrollable?.setScrollPosition({ scrollTop: 0 });
		this.focus();
	}

	override layout(dimension: DOM.Dimension): void {
		if (!this.view || !this.content || !this.scrollable) {
			return;
		}
		const width = Math.min(dimension.width, this.view.maxWidth);
		this.content.style.width = `${width}px`;
		this.view.layout(width, dimension.height);
		this.scrollable.scanDomNode();
	}
}
