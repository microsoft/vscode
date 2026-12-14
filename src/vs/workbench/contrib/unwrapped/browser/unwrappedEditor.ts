/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { DomScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ScrollbarVisibility } from '../../../../base/common/scrollable.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { EditorInputCapabilities, IEditorOpenContext, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { affectsUnwrappedEnabled, isUnwrappedEnabled } from '../common/unwrappedConfiguration.js';
import { UnwrappedView } from './unwrappedView.js';

export const unwrappedIcon = registerIcon('unwrapped-view-icon', Codicon.gift, localize('unwrappedViewIcon', "Icon of VS Code Reflections."));

/**
 * The single editor that hosts VS Code Reflections in an editor window.
 */
export class UnwrappedEditorInput extends EditorInput {

	static readonly ID = 'workbench.editor.unwrapped';

	private static _instance: UnwrappedEditorInput | undefined;
	static get instance(): UnwrappedEditorInput {
		if (!UnwrappedEditorInput._instance || UnwrappedEditorInput._instance.isDisposed()) {
			UnwrappedEditorInput._instance = new UnwrappedEditorInput();
		}
		return UnwrappedEditorInput._instance;
	}

	readonly resource = URI.from({ scheme: 'vscode-unwrapped', path: 'default' });

	override get typeId(): string { return UnwrappedEditorInput.ID; }

	override get editorId(): string | undefined { return UnwrappedEditorInput.ID; }

	override get capabilities(): EditorInputCapabilities { return EditorInputCapabilities.Readonly | EditorInputCapabilities.Singleton; }

	override getName(): string {
		return localize('unwrapped.editorName', "VS Code Reflections");
	}

	override getIcon(): ThemeIcon {
		return unwrappedIcon;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || other instanceof UnwrappedEditorInput;
	}
}

export class UnwrappedEditor extends EditorPane {

	static readonly ID = UnwrappedEditorInput.ID;

	private readonly view = this._register(new MutableDisposable<UnwrappedView>());
	private scrollable: DomScrollableElement | undefined;
	private content: HTMLElement | undefined;
	private dimension: DOM.Dimension | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super(UnwrappedEditor.ID, group, telemetryService, themeService, storageService);
		this._register(this.configurationService.onDidChangeConfiguration(event => {
			if (affectsUnwrappedEnabled(event) && !isUnwrappedEnabled(this.configurationService)) {
				this.view.clear();
				if (this.content) {
					DOM.clearNode(this.content);
				}
			}
		}));
	}

	protected override createEditor(parent: HTMLElement): void {
		const scrollContent = DOM.$('.unwrapped-editor-scroll');
		this.content = DOM.append(scrollContent, DOM.$('.unwrapped-editor-content'));
		const scrollable = this.scrollable = this._register(new DomScrollableElement(scrollContent, {
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Auto,
			useShadows: false,
		}));
		this._register(DOM.addDisposableListener(scrollContent, DOM.EventType.SCROLL, () => scrollable.setScrollPosition({ scrollTop: scrollContent.scrollTop })));
		const body = scrollable.getDomNode();
		body.classList.add('unwrapped-editor');
		parent.appendChild(body);

		// The recap grows and shrinks as it loads, so keep the scrollbar in sync with it.
		const observer = this._register(new DOM.DisposableResizeObserver('unwrappedEditor', () => scrollable.scanDomNode(), DOM.getWindow(parent)));
		observer.observe(this.content);
	}

	override async setInput(input: EditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (!token.isCancellationRequested && this.content && !this.view.value && isUnwrappedEnabled(this.configurationService)) {
			const view = this.view.value = this.instantiationService.createInstance(UnwrappedView);
			view.render(this.content);
			if (this.dimension) {
				this.layout(this.dimension);
			}
		}
	}

	override focus(): void {
		super.focus();
		this.view.value?.focus();
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		this.view.value?.setVisible(visible);
	}

	restart(): void {
		this.view.value?.restart();
		this.scrollable?.setScrollPosition({ scrollTop: 0 });
		this.focus();
	}

	override layout(dimension: DOM.Dimension): void {
		this.dimension = dimension;
		const view = this.view.value;
		if (!view || !this.content || !this.scrollable) {
			return;
		}
		const width = Math.min(dimension.width, view.maxWidth);
		this.content.style.width = `${width}px`;
		view.layout(width, dimension.height);
		this.scrollable.scanDomNode();
	}
}
