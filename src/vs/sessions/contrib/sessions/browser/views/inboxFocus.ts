/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/inboxFocus.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { derived, IObservable, IReader } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IEditorOptions, IModalEditorOptions, IModalEditorOptionsProvider } from '../../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../../workbench/browser/parts/editor/editorPane.js';
import { EditorInputCapabilities, IEditorOpenContext } from '../../../../../workbench/common/editor.js';
import { EditorInput } from '../../../../../workbench/common/editor/editorInput.js';
import { SessionsList } from '../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { IInboxFocusControl, SessionsView } from '../../../../../workbench/contrib/sessions/browser/views/sessionsView.js';
import { SESSIONS_FOCUS_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { IEditorGroup } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService, MODAL_GROUP } from '../../../../../workbench/services/editor/common/editorService.js';
import { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionFocusService } from '../sessionFocus.js';
import { FocusManager } from './focusManager.js';

export class AgentsInboxFocusView extends SessionsView {
	protected override observeInboxFocus(container: HTMLElement, list: SessionsList, available: IObservable<boolean>): IObservable<IInboxFocusControl | undefined> {
		return observeSessionFocus(this.configurationService, available, () => this.instantiationService.createInstance(InboxFocusControl, container, list));
	}
}

export function observeSessionFocus(configuration: IConfigurationService, available: IObservable<boolean>, create: () => IInboxFocusControl): IObservable<IInboxFocusControl | undefined> {
	const enabled = observableConfigValue(SESSIONS_FOCUS_ENABLED_SETTING, false, configuration);
	return derived(reader => available.read(reader) && enabled.read(reader) ? reader.store.add(create()) : undefined);
}

const manageFocusTitle = localize('focus.manage', "Manage Focus");

export class InboxFocusControl extends Disposable implements IInboxFocusControl {
	constructor(
		container: HTMLElement,
		list: SessionsList,
		@ISessionFocusService private readonly model: ISessionFocusService,
		@IEditorService editors: IEditorService,
		@INotificationService notifications: INotificationService,
	) {
		super();
		const host = DOM.append(container, DOM.$('.session-focus'));
		this._register(toDisposable(() => host.remove()));
		const button = this._register(new Button(host, { ...defaultButtonStyles, secondary: true }));
		button.label = manageFocusTitle;
		button.element.setAttribute('aria-haspopup', 'dialog');
		const input = this._register(new MutableDisposable<FocusEditorInput>());
		this._register(button.onDidClick(() => {
			if (!input.value || input.value.isDisposed()) {
				const scope = list.appliesScopeBarPick() ? list.filters.inboxScope.workspace : undefined;
				input.value = new FocusEditorInput(scope && scope !== 'none' && scope.workspaceRow ? scope.resource : undefined);
			}
			void editors.openEditor(input.value, { pinned: true }, MODAL_GROUP).catch(error => notifications.error(error));
		}));
	}

	reason(session: ISession, reader?: IReader): string | undefined {
		return this.model.reason(session, reader);
	}

	priority(session: ISession, reader?: IReader): number | undefined {
		return this.model.priority(session, reader);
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
