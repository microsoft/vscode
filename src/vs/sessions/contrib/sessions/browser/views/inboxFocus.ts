/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/inboxFocus.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { Button, ButtonWithIcon } from '../../../../../base/browser/ui/button/button.js';
import { createInstantHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { Action, toAction } from '../../../../../base/common/actions.js';
import { CancellationToken, cancelOnDispose } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, observableFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IEditorOptions, IModalEditorOptions, IModalEditorOptionsProvider } from '../../../../../platform/editor/common/editor.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../../workbench/browser/parts/editor/editorPane.js';
import { EditorInputCapabilities, IEditorOpenContext } from '../../../../../workbench/common/editor.js';
import { EditorInput } from '../../../../../workbench/common/editor/editorInput.js';
import { SessionsList } from '../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { IInboxFocusSection } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { IInboxFocusControl, SessionsView } from '../../../../../workbench/contrib/sessions/browser/views/sessionsView.js';
import { SESSIONS_FOCUS_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { IEditorGroup } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService, MODAL_GROUP } from '../../../../../workbench/services/editor/common/editorService.js';
import { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { IFocusDefinition, ISessionFocus, ISessionFocusService } from '../sessionFocus.js';
import { FocusManager, FocusPickers } from './focusManager.js';

export const ShowManageInboxFocus = new RawContextKey<boolean>('sessionsInbox.showManageFocus', false);

export class AgentsInboxFocusView extends SessionsView {
	private control?: IObservable<InboxFocusControl | undefined>;

	protected override observeInboxFocus(container: HTMLElement, list: SessionsList, available: IObservable<boolean>): IObservable<IInboxFocusControl | undefined> {
		const control = this.control = observeSessionFocus(this.configurationService, available, () => this.instantiationService.createInstance(InboxFocusControl, container, list));
		const key = ShowManageInboxFocus.bindTo(this.scopedContextKeyService);
		this._register(autorun(reader => key.set(control.read(reader)?.showManager.read(reader) ?? false)));
		return control;
	}

	manageFocus(): void { this.control?.get()?.openManager(); }
}

export function observeSessionFocus<T extends IInboxFocusControl>(configuration: IConfigurationService, available: IObservable<boolean>, create: () => T): IObservable<T | undefined> {
	const enabled = observableConfigValue(SESSIONS_FOCUS_ENABLED_SETTING, false, configuration);
	return derived(reader => available.read(reader) && enabled.read(reader) ? reader.store.add(create()) : undefined);
}

const manageFocusTitle = localize('focus.manage', "Manage Focus");
const dismissedKey = 'sessions.focus.placeholderDismissed';
const placeholder = localize('focus.placeholder', "Set a focus…");

export class InboxFocusControl extends Disposable implements IInboxFocusControl {
	private readonly manager = this._register(new MutableDisposable<FocusEditorInput>());
	private readonly editor = this._register(new MutableDisposable<FocusTitleEditor>());
	private readonly headers = new Set<{ id: string; label: HTMLElement; edit: () => void }>();
	private readonly hoverDelegate = this._register(createInstantHoverDelegate());
	readonly showManager: IObservable<boolean>;

	constructor(
		container: HTMLElement,
		private readonly list: SessionsList,
		@ISessionFocusService private readonly model: ISessionFocusService,
		@IEditorService private readonly editors: IEditorService,
		@INotificationService private readonly notifications: INotificationService,
		@IStorageService private readonly storage: IStorageService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@IHoverService private readonly hovers: IHoverService,
	) {
		super();
		const dismissed = observableFromEvent(this, storage.onDidChangeValue(StorageScope.PROFILE, dismissedKey, this._store), () => storage.getBoolean(dismissedKey, StorageScope.PROFILE, false));
		this.showManager = derived(this, reader => this.model.focuses.read(reader).length > 0 || dismissed.read(reader));
		this._register(autorun(reader => {
			if (!this.showManager.read(reader)) {
				this.renderPlaceholder(container, reader.store);
			}
		}));
	}

	private preferredWorkspace(): string | undefined {
		const scope = this.list.appliesScopeBarPick() ? this.list.filters.inboxScope.workspace : undefined;
		return scope && scope !== 'none' && scope.workspaceRow ? scope.resource : undefined;
	}

	openManager(): void {
		if (!this.manager.value || this.manager.value.isDisposed()) {
			this.manager.value = new FocusEditorInput(this.preferredWorkspace());
		}
		this.run(this.editors.openEditor(this.manager.value, { pinned: true }, MODAL_GROUP));
	}

	private async run(task: Promise<unknown>): Promise<void> {
		try {
			await task;
		} catch (error) {
			if (!isCancellationError(error)) {
				this.notifications.error(error);
			}
		}
	}

	private renderPlaceholder(container: HTMLElement, store: DisposableStore): void {
		const host = DOM.append(container, DOM.$('.session-focus-placeholder'));
		store.add(toDisposable(() => host.remove()));
		const row = DOM.append(host, DOM.$('.session-focus-prompt-row'));
		const prompt = store.add(new Button(row, { ariaLabel: placeholder, supportIcons: true }));
		prompt.label = `$(target) ${placeholder}`;
		const close = store.add(new ActionBar(row, { hoverDelegate: this.hoverDelegate }));
		close.push(toAction({
			id: 'focus.dismissPlaceholder', label: localize('focus.dismissPlaceholder', "Dismiss Focus Prompt"), class: ThemeIcon.asClassName(Codicon.close), run: () => {
				this.storage.store(dismissedKey, true, StorageScope.PROFILE, StorageTarget.USER);
				this.list.focus();
			}
		}), { icon: true, label: false });
		const composing = store.add(new MutableDisposable<DisposableStore>());
		store.add(prompt.onDidClick(() => {
			row.hidden = true;
			const formStore = composing.value = new DisposableStore();
			this.renderComposer(host, formStore, () => {
				composing.clear();
				row.hidden = false;
				prompt.focus();
			});
		}));
	}

	private renderComposer(host: HTMLElement, store: DisposableStore, cancel: () => void): void {
		const form = DOM.append(host, DOM.$('.session-focus-composer'));
		store.add(toDisposable(() => form.remove()));
		const token = cancelOnDispose(store);
		const pickers = store.add(this.instantiation.createInstance(FocusPickers));
		let reference: IFocusDefinition['reference'];
		let saving = false;
		const scope = observableValue<string | undefined>('focusDraftWorkspace', this.preferredWorkspace());
		const submit = async () => {
			const text = input.value.trim();
			if (saving || !text || token.isCancellationRequested) {
				return;
			}
			saving = true;
			setFocus.enabled = false;
			try {
				const workspace = pickers.scopes.get().find(item => item.workspace === scope.get())?.workspace;
				await this.model.add({ text, workspace, reference });
				if (!this._store.isDisposed) {
					this.list.focus();
				}
			} finally {
				saving = false;
				if (!token.isCancellationRequested) {
					setFocus.enabled = !!input.value.trim();
				}
			}
		};
		const setFocus = store.add(new Action('focus.set', localize('focus.set', "Set Focus"), ThemeIcon.asClassName(Codicon.check), false, () => this.run(submit())));
		const input = store.add(new InputBox(form, undefined, {
			inputBoxStyles: defaultInputBoxStyles, ariaLabel: placeholder, placeholder, tooltip: '',
			actions: [setFocus, toAction({ id: 'focus.closeComposer', label: localize('focus.closeComposer', "Close Focus Input"), class: ThemeIcon.asClassName(Codicon.close), run: cancel })],
		}));
		input.paddingRight = input.actionsWidth;
		store.add(input.onDidChange(value => { setFocus.enabled = !saving && !!value.trim(); }));
		store.add(DOM.addDisposableListener(form, DOM.EventType.KEY_DOWN, event => {
			if (event.key === 'Escape' || (event.target === input.inputElement && event.key === 'Enter' && !event.isComposing)) {
				DOM.EventHelper.stop(event, true);
				if (event.key === 'Escape') {
					cancel();
				} else {
					void this.run(submit());
				}
			}
		}, true));
		const choices = DOM.append(form, DOM.$('.session-focus-choices'));
		const source = store.add(new ButtonWithIcon(choices, { small: true, hoverDelegate: this.hoverDelegate }));
		source.label = localize('focus.useGitHub', "Use Issue or PR…");
		source.icon = Codicon.chevronDownCompact;
		source.element.setAttribute('aria-haspopup', 'menu');
		const placement = { anchor: form, anchorPosition: 'overlay' } as const;
		const fromReference = async (kind: 'issue' | 'pr') => {
			const selection = await pickers.pickReference(kind, placement, token);
			if (selection && !token.isCancellationRequested) {
				input.value = selection.text;
				reference = selection.reference;
				input.focus();
			}
		};
		store.add(source.onDidClick(() => this.contextMenus.showContextMenu({
			getAnchor: () => source.element,
			getActions: () => [
				toAction({ id: 'focus.fromIssue', label: localize('focus.fromIssue', "Use a GitHub Issue"), run: () => this.run(fromReference('issue')) }),
				toAction({ id: 'focus.fromPullRequest', label: localize('focus.fromPullRequest', "Use a GitHub Pull Request"), run: () => this.run(fromReference('pr')) }),
			],
		})));
		const workspace = store.add(new ButtonWithIcon(choices, { small: true, title: true, hoverDelegate: this.hoverDelegate }));
		workspace.icon = Codicon.chevronDownCompact;
		workspace.element.setAttribute('aria-haspopup', 'listbox');
		store.add(autorun(reader => {
			const scopes = pickers.scopes.read(reader);
			const selected = scope.read(reader);
			workspace.label = (scopes.find(item => item.workspace === selected) ?? scopes[0]).label;
			workspace.enabled = scopes.length > 1;
		}));
		const chooseWorkspace = async () => {
			const selected = await pickers.pickWorkspace(scope.get(), placement, token);
			if (selected && !token.isCancellationRequested) {
				scope.set(selected.workspace, undefined);
				input.focus();
			}
		};
		store.add(workspace.onDidClick(() => this.run(chooseWorkspace())));
		input.focus();
	}

	sections(reader: IReader): readonly IInboxFocusSection[] {
		return this.model.focuses.read(reader).map(focus => ({
			id: focus.id, label: focus.text,
			render: (label, toolbar) => this.renderHeader(focus, label, toolbar),
			showContextMenu: anchor => {
				const target = DOM.isHTMLElement(anchor) ? anchor : anchor.target;
				const edit = () => {
					const headers = [...this.headers].filter(header => header.id === focus.id);
					const header = headers.find(header => target.closest('.monaco-list-row')?.contains(header.label)) ?? headers[0];
					header?.edit();
				};
				this.contextMenus.showContextMenu({ getAnchor: () => anchor, getActions: () => this.headerActions(focus, edit) });
			},
		}));
	}

	private headerActions(focus: ISessionFocus, edit: () => void) {
		const editAction = toAction({
			id: 'focus.edit', label: localize('focus.edit', "Edit Focus"),
			tooltip: localize('focus.editTitle', "Edit {0}", focus.text), class: ThemeIcon.asClassName(Codicon.edit), run: edit,
		});
		const clear = toAction({
			id: 'focus.clear', label: localize('focus.clear', "Clear Focus"), tooltip: localize('focus.clearTitle', "Clear {0}", focus.text),
			class: ThemeIcon.asClassName(Codicon.close), run: () => {
				this.list.focus();
				return this.run(this.model.remove(focus.id));
			},
		});
		return [editAction, clear];
	}

	private renderHeader(focus: ISessionFocus, label: HTMLElement, toolbar: HTMLElement): IDisposable {
		const store = new DisposableStore();
		const sticky = !!label.closest('.monaco-tree-sticky-row');
		const edit = () => {
			if (this.editor.value?.label !== label) {
				this.editor.value = new FocusTitleEditor(focus.id, sticky, focus.text, value => this.model.rename(focus.id, value), () => {
					this.editor.clear();
					this.list.focus();
				}, error => this.notifications.error(error));
				this.editor.value.attach(label, true);
			}
		};
		const header = { id: focus.id, label, edit };
		this.headers.add(header);
		label.classList.add('session-focus-title');
		toolbar.classList.add('session-focus-header-tools');
		const bar = store.add(new ActionBar(toolbar, { hoverDelegate: this.hoverDelegate, allowContextMenu: true }));
		bar.push(this.headerActions(focus, edit), { icon: true, label: false });
		store.add(this.hovers.setupDelayedHoverAtMouse(label, { content: focus.text }, { groupId: 'sessions-list' }));
		for (const element of [label, toolbar]) {
			for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick'] as const) {
				store.add(DOM.addDisposableListener(element, type, e => {
					e.stopPropagation();
					if (element === label && type === 'click') { edit(); }
				}));
			}
		}
		if (this.editor.value?.id === focus.id && this.editor.value.sticky === sticky && !this.editor.value.label) {
			this.editor.value.attach(label, false);
		}
		store.add(toDisposable(() => {
			this.headers.delete(header);
			label.classList.remove('session-focus-title');
			if (this.editor.value?.label === label) {
				this.editor.value.detach();
			}
		}));
		return store;
	}

	reason(session: ISession, reader?: IReader): string | undefined {
		return this.model.reason(session, reader);
	}

	priority(session: ISession, reader?: IReader): number | undefined {
		return this.model.priority(session, reader);
	}
}

/** Retain the actual input (including its draft and selection) as the tree recycles a header. */
class FocusTitleEditor extends Disposable {
	label: HTMLElement | undefined;
	private readonly container = DOM.$('span.session-focus-title-editor');
	private readonly input: InputBox;
	private returnFocus = true;
	private previousText = '';

	constructor(readonly id: string, readonly sticky: boolean, text: string, save: (value: string) => Promise<void>, finish: () => void, onError: (error: Error) => void) {
		super();
		this.input = this._register(new InputBox(this.container, undefined, { inputBoxStyles: defaultInputBoxStyles, ariaLabel: localize('focus.titleInput', "Focus title") }));
		this.input.value = text;
		let saving = false;
		this._register(DOM.addDisposableListener(this.input.inputElement, DOM.EventType.KEY_DOWN, async e => {
			e.stopPropagation();
			if (e.key === 'Escape') {
				e.preventDefault();
				finish();
			} else if (e.key === 'Enter' && !e.isComposing) {
				e.preventDefault();
				const value = this.input.value.trim();
				if (value && !saving) {
					saving = true;
					try {
						await save(value);
						if (!this._store.isDisposed) {
							finish();
						}
					} catch (error) {
						onError(error);
					} finally {
						saving = false;
					}
				}
			}
		}));
	}

	attach(label: HTMLElement, select: boolean): void {
		this.label = label;
		label.classList.add('editing');
		label.parentElement?.classList.add('session-focus-editing');
		this.previousText = label.textContent ?? '';
		label.replaceChildren(this.container);
		if (this.returnFocus) {
			this.input.focus();
			if (select) {
				this.input.select();
			}
		}
	}

	detach(): void {
		this.returnFocus = DOM.isActiveElement(this.input.inputElement);
		this.container.remove();
		if (this.label) {
			this.label.classList.remove('editing');
			this.label.parentElement?.classList.remove('session-focus-editing');
			this.label.textContent = this.previousText;
		}
		this.label = undefined;
	}

	override dispose(): void {
		this.detach();
		super.dispose();
	}
}

export class FocusEditorInput extends EditorInput implements IModalEditorOptionsProvider {
	static readonly ID = 'sessions.input.focus';
	readonly resource = undefined;

	constructor(readonly preferredWorkspace: string | undefined) { super(); }
	override get typeId(): string { return FocusEditorInput.ID; }
	override getName(): string { return manageFocusTitle; }
	override get capabilities(): EditorInputCapabilities { return super.capabilities | EditorInputCapabilities.RequiresModal | EditorInputCapabilities.Singleton; }
	getModalEditorOptions(): IModalEditorOptions {
		return { alwaysModal: true, compactHeader: true, canMoveToEditorArea: false, canMaximize: false, fitToContent: true };
	}
}

export class FocusEditor extends EditorPane {
	static readonly ID = 'sessions.editor.focus';
	readonly preferredContentSize = { width: 520, height: 300 };
	private container!: HTMLElement;
	private readonly manager = this._register(new MutableDisposable<FocusManager>());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super(FocusEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.container = DOM.append(parent, DOM.$('.session-focus-pane'));
	}

	override async setInput(input: FocusEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (!token.isCancellationRequested) {
			this.manager.value = this.instantiationService.createInstance(FocusManager, this.container, input.preferredWorkspace, async () => { await this.group.closeEditor(input); });
		}
	}

	override clearInput(): void {
		this.manager.clear();
		super.clearInput();
	}

	override focus(): void {
		super.focus();
		this.manager.value?.focus();
	}

	layout(dimension: DOM.Dimension): void {
		DOM.size(this.container, dimension.width, dimension.height);
		this.manager.value?.layout();
	}
}
