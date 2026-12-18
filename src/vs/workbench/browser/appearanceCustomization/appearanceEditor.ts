/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../base/browser/dom.js';
import { DomScrollableElement } from '../../../base/browser/ui/scrollbar/scrollableElement.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { Emitter } from '../../../base/common/event.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { ScrollbarVisibility } from '../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { localize } from '../../../nls.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IEditorOptions, IModalEditorOptions, IModalEditorOptionsProvider } from '../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { EditorInputCapabilities, IEditorOpenContext } from '../../common/editor.js';
import { EditorInput } from '../../common/editor/editorInput.js';
import { IEditorGroup } from '../../services/editor/common/editorGroupsService.js';
import { EditorPane } from '../parts/editor/editorPane.js';
import { AppearanceEditorWidget, IAppearanceEditorState } from './appearanceEditorWidget.js';
import { AppearanceCustomizationControl, IAppearanceCustomizationOptions } from './appearanceCustomizationModel.js';
import { accessibilityHelpCommandId, appearanceCustomizationVerbositySettingKey } from './appearanceCustomization.js';

export interface IAppearanceEditorInputOptions {
	readonly title: string;
	readonly namePlaceholder: string;
	readonly nameAriaLabel: string;
	readonly defaultIcon: ThemeIcon;
	readonly appearance: IAppearanceCustomizationOptions;
	readonly save: (state: IAppearanceEditorState, nameChanged: boolean) => Promise<void>;
}

export class AppearanceEditorInput extends EditorInput implements IModalEditorOptionsProvider {
	static readonly ID = 'workbench.input.appearanceEditor';
	readonly resource = undefined;

	constructor(readonly options: IAppearanceEditorInputOptions) {
		super();
	}

	override get typeId(): string { return AppearanceEditorInput.ID; }
	override get capabilities(): EditorInputCapabilities { return super.capabilities | EditorInputCapabilities.RequiresModal; }
	override getName(): string { return this.options.title; }
	getModalEditorOptions(): IModalEditorOptions {
		return { alwaysModal: true, canMoveToEditorArea: false, canMaximize: false, compactHeader: true, fitToContent: true, closeOnClickOutside: false };
	}
}

interface IAppearanceEditorView {
	readonly widget: AppearanceEditorWidget;
	readonly body: HTMLElement;
	readonly content: HTMLElement;
	readonly footer: HTMLElement;
	readonly scrollable: DomScrollableElement;
	readonly disposables: DisposableStore;
	readonly restoreDraft: () => void;
	pending?: Promise<void>;
	saved: boolean;
}

export class AppearanceEditor extends EditorPane {
	static readonly ID = 'workbench.editor.appearanceEditor';
	private readonly _onDidChangePreferredContentSize = this._register(new Emitter<void>());
	readonly onDidChangePreferredContentSize = this._onDidChangePreferredContentSize.event;
	private container: HTMLElement | undefined;
	private current: IAppearanceEditorView | undefined;
	private dimension: DOM.Dimension | undefined;
	private preferredSize: { width: number; height: number } | undefined;
	private initialControl: AppearanceCustomizationControl | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@INotificationService private readonly notificationService: INotificationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
	) {
		super(AppearanceEditor.ID, group, telemetryService, themeService, storageService);
	}

	get preferredContentSize(): { readonly width: number; readonly height: number } | undefined { return this.preferredSize; }

	protected override createEditor(parent: HTMLElement): void {
		this.container = DOM.append(parent, DOM.$('.appearance-editor'));
	}

	override async setInput(input: AppearanceEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested || !this.container) {
			return;
		}
		this.release();
		DOM.clearNode(this.container);
		const disposables = new DisposableStore();
		const body = DOM.$('.appearance-editor-body');
		const content = DOM.$('.appearance-editor-content', undefined, body);
		const scrollable = disposables.add(new DomScrollableElement(content, { horizontal: ScrollbarVisibility.Hidden, vertical: ScrollbarVisibility.Auto }));
		disposables.add(DOM.addDisposableListener(content, DOM.EventType.SCROLL, () => scrollable.setScrollPosition({ scrollTop: content.scrollTop })));
		DOM.append(this.container, scrollable.getDomNode());
		const footer = DOM.append(this.container, DOM.$('.appearance-editor-actions'));
		const initial: IAppearanceEditorState = {
			name: input.options.appearance.name?.value ?? '',
			...input.options.appearance.appearance,
			submitting: false,
			canSubmit: true,
		};
		let state = initial;
		let nameChanged = false;
		let updating = false;
		const render = () => {
			updating = true;
			widget.update(state);
			updating = false;
		};
		const change = (patch: Partial<IAppearanceEditorState>) => {
			state = { ...state, ...patch };
			render();
		};
		const save = async () => {
			const view = this.current;
			if (!view || view.widget !== widget || state.submitting) {
				return;
			}
			change({ submitting: true });
			const operation = (async () => {
				try {
					await input.options.save(state, nameChanged);
					view.saved = true;
					if (this.current === view) {
						await this.group.closeEditor(input);
					}
				} catch (error) {
					this.notificationService.error(error);
					if (this.current === view) {
						change({ submitting: false });
						widget.focusSubmit();
					}
				}
			})();
			view.pending = operation;
			await operation;
		};
		const helpKeybinding = this.configurationService.getValue<boolean>(appearanceCustomizationVerbositySettingKey) ? this.keybindingService.lookupKeybinding(accessibilityHelpCommandId)?.getAriaLabel() : undefined;
		const widget = disposables.add(this.instantiationService.createInstance(AppearanceEditorWidget, body, footer, {
			namePlaceholder: input.options.namePlaceholder,
			nameAriaLabel: helpKeybinding ? localize('appearanceEditor.nameAriaWithHelp', "{0}, use {1} for accessibility help", input.options.nameAriaLabel, helpKeybinding) : input.options.nameAriaLabel,
			defaultIcon: input.options.defaultIcon,
			submitLabel: localize('appearanceEditor.save', "Save"),
			keyboardScope: this.container,
			formAccessibility: true,
			// The same avatar and title as the Workspace editor, with the choices open
			titleStyle: true,
			appearance: {
				...input.options.appearance,
				apply: patch => change(patch),
				reset: () => change({ icon: undefined, color: undefined }),
				resetProperty: property => change({ [property]: undefined }),
			},
			onNameChange: name => {
				if (!updating) {
					nameChanged = true;
					change({ name });
				}
			},
			onSubmit: () => void save(),
			onCancel: () => void this.group.closeEditor(input),
			onDidChangeHeight: () => {
				scrollable.scanDomNode();
				this.measure();
			},
		}));
		render();
		this.current = { widget, body, content, footer, scrollable, disposables, saved: false, restoreDraft: () => { state = initial; render(); } };
		this.initialControl = input.options.appearance.initialControl;
		if (this.dimension) {
			this.layout(this.dimension);
		}
		this.measure();
	}

	private measure(): void {
		if (!this.current) {
			return;
		}
		const { widget, body, footer } = this.current;
		const size = { width: widget.preferredWidth, height: Math.ceil(body.getBoundingClientRect().height + footer.getBoundingClientRect().height) };
		if (size.height && (size.width !== this.preferredSize?.width || size.height !== this.preferredSize.height)) {
			this.preferredSize = size;
			this._onDidChangePreferredContentSize.fire();
		}
	}

	override layout(dimension: DOM.Dimension): void {
		this.dimension = dimension;
		if (this.current) {
			const { content, footer, scrollable, widget } = this.current;
			content.style.maxHeight = `${Math.max(0, dimension.height - footer.getBoundingClientRect().height)}px`;
			widget.layout();
			scrollable.scanDomNode();
		}
		this.measure();
	}

	override focus(): void {
		super.focus();
		if (this.initialControl === 'name') {
			this.current?.widget.focus();
		} else {
			// Without a request for the name, the editor opens on the look, its task, which leaves the name showing as the title
			this.current?.widget.focusAppearance(this.initialControl ?? 'color');
		}
		this.initialControl = undefined;
	}

	override clearInput(): void {
		this.release();
		this.preferredSize = undefined;
		super.clearInput();
	}

	private release(): void {
		const view = this.current;
		this.current = undefined;
		if (view) {
			const dispose = () => {
				if (!view.saved) {
					view.restoreDraft();
				}
				view.disposables.dispose();
			};
			if (view.pending) {
				void view.pending.finally(dispose);
			} else {
				dispose();
			}
		}
	}

	override dispose(): void {
		this.release();
		super.dispose();
	}
}
