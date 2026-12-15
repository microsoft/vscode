/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformTasks.css';
import './media/actionPlatformTaskList.css';
import './media/actionPlatformInitiatives.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventType, getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { EditorExtensions, EditorInputCapabilities, IEditorFactoryRegistry, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IInitiative, initiativeCounts, initiativeLaneRows, initiativeProgress, laneViewState, slugifyBranchPrefix } from '../common/actionPlatformInitiatives.js';
import { dependencyStageLabel, ITask } from '../common/actionPlatformTasks.js';
import { laneViewLabel, renderLaneState, renderProgressBar, renderStageSegments } from './actionPlatformInitiativeParts.js';
import { IActionPlatformInitiativesService } from './actionPlatformInitiativesService.js';
import { button } from './actionPlatformMissionControlParts.js';
import { ActionPlatformTaskCommands } from './actionPlatformTasksEditor.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces } from './actionPlatformWorkspaces.js';

const initiativeIcon = registerIcon('action-platform-initiative-icon', Codicon.layers, localize('actionPlatform.initiativeIcon', "Icon of the Action Platform Initiative page."));

interface IComposer {
	kind: 'note' | 'file';
	noteId?: string;
	title: string;
	body: string;
	appKey: string;
	path: string;
}

/**
 * Input of the page of one initiative.
 */
export class ActionPlatformInitiativeInput extends EditorInput {

	static readonly ID = 'workbench.input.actionPlatformInitiative';

	readonly resource = undefined;

	constructor(readonly initiativeId: string, private name = '') {
		super();
	}

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Readonly;
	}

	override get typeId(): string {
		return ActionPlatformInitiativeInput.ID;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || (other instanceof ActionPlatformInitiativeInput && other.initiativeId === this.initiativeId);
	}

	override getName(): string {
		return localize('actionPlatform.initiative.tabName', "Initiative · {0}", this.name || this.initiativeId);
	}

	override getIcon(): ThemeIcon {
		return initiativeIcon;
	}

	setName(name: string): void {
		if (name !== this.name) {
			this.name = name;
			this._onDidChangeLabel.fire();
		}
	}
}

export class ActionPlatformInitiativeEditor extends EditorPane {

	static readonly ID = 'workbench.editor.actionPlatformInitiative';

	private root: HTMLElement | undefined;
	private initiativeId: string | undefined;
	private editing = false;
	private lanesCollapsed = false;
	private composer: IComposer | undefined;
	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly renderScheduler = this._register(new RunOnceScheduler(() => this.render(), 100));

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IActionPlatformTasksService private readonly tasksService: IActionPlatformTasksService,
		@IActionPlatformInitiativesService private readonly initiatives: IActionPlatformInitiativesService,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@ICommandService private readonly commandService: ICommandService,
		@IOpenerService private readonly openerService: IOpenerService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super(ActionPlatformInitiativeEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.action-platform-tasks.ap-ini'));
		this._register(this.initiatives.onDidChange(() => this.renderScheduler.schedule()));
		this._register(this.tasksService.onDidChangeTasks(() => this.renderScheduler.schedule()));
	}

	override async setInput(input: ActionPlatformInitiativeInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);

		if (this.initiativeId !== input.initiativeId) {
			this.initiativeId = input.initiativeId;
			this.editing = false;
			this.composer = undefined;
		}

		await Promise.all([this.initiatives.ready, this.tasksService.ready]);
		this.render();
	}

	override clearInput(): void {
		this.renderStore.clear();
		this.initiativeId = undefined;
		super.clearInput();
	}

	override layout(dimension: Dimension): void {
		if (this.root) {
			this.root.style.height = `${dimension.height}px`;
		}
	}

	private isTyping(): boolean {
		const active = getActiveElement();

		return !!this.root && isHTMLElement(active) && this.root.contains(active) && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.tagName === 'SELECT');
	}

	private async run(action: () => Promise<unknown>): Promise<void> {
		try {
			await action();
		} catch (err) {
			this.notificationService.error(toErrorMessage(err));
		}
	}

	private render(): void {
		const root = this.root;

		if (!root) {
			return;
		}

		if (this.isTyping()) {
			this.renderScheduler.schedule(1000);

			return;
		}

		const store = new DisposableStore();
		const initiative = this.initiativeId ? this.initiatives.get(this.initiativeId) : undefined;

		this.renderStore.value = store;
		clearNode(root);

		if (!initiative) {
			append(root, $('.ap-t-empty')).textContent = localize('actionPlatform.initiative.missing', "Initiative {0} was not found.", this.initiativeId ?? '');

			return;
		}

		if (this.input instanceof ActionPlatformInitiativeInput) {
			this.input.setName(initiative.name);
		}

		const scroll = append(root, $('.ap-ini-scroll'));
		const content = append(scroll, $('.ap-ini-content'));
		const tasks = this.tasksService.tasks.filter(task => task.initiativeId === initiative.id);

		content.setAttribute('role', 'region');
		content.setAttribute('aria-label', initiative.name);
		this.renderHeader(content, initiative, tasks.filter(task => !task.archived).length, store);
		this.renderStats(content, tasks);
		this.renderLanes(content, tasks, store);
		this.renderContext(content, initiative, store);
	}

	private renderHeader(content: HTMLElement, initiative: IInitiative, taskCount: number, store: DisposableStore): void {
		const header = append(content, $('.ap-ini-header'));
		const titles = append(header, $('.ap-ini-titles'));
		const actions = append(header, $('.ap-ini-actions'));

		if (this.editing) {
			this.renderEditForm(titles, actions, initiative, store);

			return;
		}

		const title = append(titles, $('.ap-ini-title'));

		append(title, $('span.ap-ini-diamond.large'));
		append(title, $('h1')).textContent = initiative.name;
		append(titles, $('.ap-ini-description')).textContent = initiative.description || localize('actionPlatform.initiative.defaultDescription', "One feature across several applications. Tasks share the same context and ship in order.");

		const facts = append(titles, $('.ap-ini-facts'));

		append(facts, $('span')).textContent = taskCount === 1 ? localize('actionPlatform.initiative.oneTask', "1 task") : localize('actionPlatform.initiative.tasks', "{0} tasks", taskCount);

		if (initiative.branchPrefix) {
			append(facts, $('span')).textContent = localize('actionPlatform.initiative.prefix', "Branch prefix {0}", `${initiative.branchPrefix}/`);
		}

		button(actions, '.ap-ini-btn', localize('actionPlatform.initiative.addTask', "Add Task"), store, () => this.commandService.executeCommand(ActionPlatformTaskCommands.NewTask, { initiativeId: initiative.id }));
		button(actions, '.ap-ini-btn', localize('actionPlatform.initiative.edit', "Edit Initiative"), store, () => {
			this.editing = true;
			this.render();
		});
	}

	private renderEditForm(titles: HTMLElement, actions: HTMLElement, initiative: IInitiative, store: DisposableStore): void {
		const name = this.field(titles, localize('actionPlatform.initiative.name', "Name"), 'input', 'ap-ini-name') as HTMLInputElement;
		const description = this.field(titles, localize('actionPlatform.initiative.descriptionLabel', "Description"), 'textarea', 'ap-ini-desc') as HTMLTextAreaElement;
		const prefix = this.field(titles, localize('actionPlatform.initiative.branchPrefix', "Branch prefix"), 'input', 'ap-ini-prefix') as HTMLInputElement;
		const error = append(titles, $('.ap-ini-error'));

		name.value = initiative.name;
		description.value = initiative.description;
		prefix.value = initiative.branchPrefix ?? '';
		error.setAttribute('role', 'alert');

		button(actions, '.ap-ini-btn.primary', localize('actionPlatform.initiative.save', "Save"), store, async () => {
			if (!name.value.trim()) {
				error.textContent = localize('actionPlatform.initiative.nameRequired', "Name the initiative first.");
				name.focus();

				return;
			}

			await this.run(() => this.initiatives.update(initiative.id, current => ({ ...current, name: name.value.trim(), description: description.value.trim(), branchPrefix: slugifyBranchPrefix(prefix.value) || undefined })));
			this.editing = false;
			this.render();
		});

		button(actions, '.ap-ini-btn', localize('actionPlatform.initiative.cancel', "Cancel"), store, () => {
			this.editing = false;
			this.render();
		});
		name.focus();
	}

	private field(parent: HTMLElement, label: string, tag: 'input' | 'textarea', id: string): HTMLElement {
		const wrapper = append(parent, $('.ap-ini-field'));
		const text = append(wrapper, $('label.ap-ini-label'));
		const control = append(wrapper, $(`${tag}.ap-ini-input`));

		control.id = id;
		text.textContent = label;
		text.setAttribute('for', id);

		return control;
	}

	private renderStats(content: HTMLElement, tasks: readonly ITask[]): void {
		const counts = initiativeCounts(tasks);
		const progress = initiativeProgress(tasks);
		const cards: [string, string, string][] = [
			[`${progress}%`, localize('actionPlatform.initiative.progress', "overall progress"), 'ok'],
			[String(counts.apps), localize('actionPlatform.initiative.applications', "applications"), ''],
			[String(counts.merged), localize('actionPlatform.initiative.mergedCount', "merged"), 'ok'],
			[String(counts.running), localize('actionPlatform.initiative.runningCount', "running"), 'warn'],
			[String(counts.blocked), localize('actionPlatform.initiative.blockedCount', "blocked"), ''],
		];
		const row = append(content, $('.ap-ini-stats'));

		for (const [value, label, tone] of cards) {
			const card = append(row, $('.ap-ini-stat'));

			append(card, $(`.ap-ini-stat-value${tone ? `.${tone}` : ''}`)).textContent = value;
			append(card, $('.ap-ini-stat-label')).textContent = label;
		}

		renderProgressBar(append(content, $('.ap-ini-overall')), progress);
	}

	private renderLanes(content: HTMLElement, tasks: readonly ITask[], store: DisposableStore): void {
		const section = this.section(content, localize('actionPlatform.initiative.byApplication', "Tasks by application"), this.lanesCollapsed ? localize('actionPlatform.initiative.expandAll', "Expand All") : localize('actionPlatform.initiative.collapseAll', "Collapse All"), store, () => {
			this.lanesCollapsed = !this.lanesCollapsed;
			this.render();
		});
		const rows = initiativeLaneRows(tasks);

		if (!rows.length) {
			append(section, $('.ap-ini-empty')).textContent = localize('actionPlatform.initiative.noTasks', "No tasks yet. Add a task to start this initiative.");

			return;
		}

		if (this.lanesCollapsed) {
			return;
		}

		const table = append(section, $('.ap-ini-box.ap-ini-lanes'));

		table.setAttribute('role', 'list');

		for (const { task, lane, after } of rows) {
			const item = append(table, $('.ap-ini-lane'));
			const state = laneViewState(lane);

			item.setAttribute('role', 'listitem');
			renderLaneState(item, state);

			const repo = append(item, $('.ap-ini-lane-repo'));
			const main = append(item, $('.ap-ini-lane-main'));

			append(repo, $('.ap-ini-lane-name')).textContent = lane.appName;

			if (after) {
				const line = append(repo, $('.ap-ini-lane-after'));

				append(line, $('span')).textContent = '↳ ';
				append(line, $('span')).textContent = localize('actionPlatform.initiative.after', "after");
				append(line, $('span.ap-ini-link-text')).textContent = ` ${after.name} `;
				append(line, $('span')).textContent = dependencyStageLabel(after.stage);
			}

			const title = button(main, '.ap-ini-lane-title', task.title, store, () => this.commandService.executeCommand(ActionPlatformTaskCommands.Open, task.id));

			title.title = `${task.id} ${task.title}`;
			renderStageSegments(main, lane);

			const pr = append(item, $('.ap-ini-lane-pr'));

			if (lane.pullRequest) {
				const url = lane.pullRequest.url;

				button(pr, '.ap-ini-link', `#${lane.pullRequest.number}`, store, () => this.openerService.open(URI.parse(url)));
			}

			append(item, $(`.ap-ini-lane-status.${state}`)).textContent = laneViewLabel(lane);
		}
	}

	private renderContext(content: HTMLElement, initiative: IInitiative, store: DisposableStore): void {
		const section = this.section(content, localize('actionPlatform.initiative.sharedContext', "Shared context"), localize('actionPlatform.initiative.addContext', "Add Context..."), store, () => {
			this.composer = { kind: 'note', title: '', body: '', appKey: this.workspaces.apps()[0]?.key ?? '', path: '' };
			this.render();
		});
		const box = append(section, $('.ap-ini-box.ap-ini-context'));

		if (this.composer) {
			this.renderComposer(box, initiative, this.composer, store);
		}

		for (const note of initiative.contextNotes) {
			const row = append(box, $('.ap-ini-context-row'));

			append(row, $(`span${ThemeIcon.asCSSSelector(Codicon.note)}`));
			append(row, $('span.ap-ini-context-title')).textContent = note.title;
			append(row, $('span.ap-ini-context-kind')).textContent = localize('actionPlatform.initiative.noteKind', "context note · shared");
			this.rowButton(row, Codicon.edit, localize('actionPlatform.initiative.editNote', "Edit Note"), store, () => {
				this.composer = { kind: 'note', noteId: note.id, title: note.title, body: note.body, appKey: '', path: '' };
				this.render();
			});
			this.rowButton(row, Codicon.trash, localize('actionPlatform.initiative.removeNote', "Remove Note"), store, () => this.run(() => this.initiatives.update(initiative.id, current => ({ ...current, contextNotes: current.contextNotes.filter(entry => entry.id !== note.id) }))));
		}

		for (const file of initiative.contextFiles) {
			const appName = this.workspaces.apps().find(app => app.key === file.appKey)?.app.name ?? file.appKey;
			const row = append(box, $('.ap-ini-context-row'));

			append(row, $(`span${ThemeIcon.asCSSSelector(Codicon.file)}`));
			append(row, $('span.ap-ini-context-title')).textContent = `${appName} / ${file.path}`;
			append(row, $('span.ap-ini-context-kind')).textContent = localize('actionPlatform.initiative.fileKind', "file · {0}", appName);
			this.rowButton(row, Codicon.trash, localize('actionPlatform.initiative.removeFile', "Remove File"), store, () => this.run(() => this.initiatives.update(initiative.id, current => ({ ...current, contextFiles: current.contextFiles.filter(entry => entry !== file) }))));
		}

		if (!initiative.contextNotes.length && !initiative.contextFiles.length && !this.composer) {
			append(box, $('.ap-ini-empty')).textContent = localize('actionPlatform.initiative.noContext', "No shared context yet.");
		}

		append(section, $('.ap-ini-hint')).textContent = localize('actionPlatform.initiative.contextHint', "Every task and agent in this initiative reads these notes before starting.");
	}

	private rowButton(row: HTMLElement, icon: ThemeIcon, label: string, store: DisposableStore, run: () => unknown): void {
		const element = button(row, `.ap-ini-icon-button${ThemeIcon.asCSSSelector(icon)}`, '', store, run);

		element.setAttribute('aria-label', label);
		element.title = label;
	}

	private renderComposer(box: HTMLElement, initiative: IInitiative, composer: IComposer, store: DisposableStore): void {
		const form = append(box, $('.ap-ini-composer'));
		const kind = append(form, $('select.ap-ini-input')) as HTMLSelectElement;
		const noteFields = append(form, $('.ap-ini-composer-fields'));
		const fileFields = append(form, $('.ap-ini-composer-fields'));
		const title = append(noteFields, $('input.ap-ini-input')) as HTMLInputElement;
		const body = append(noteFields, $('textarea.ap-ini-input')) as HTMLTextAreaElement;
		const app = append(fileFields, $('select.ap-ini-input')) as HTMLSelectElement;
		const path = append(fileFields, $('input.ap-ini-input')) as HTMLInputElement;
		const error = append(form, $('.ap-ini-error'));
		const actions = append(form, $('.ap-ini-actions'));
		const sync = () => {
			noteFields.hidden = composer.kind !== 'note';
			fileFields.hidden = composer.kind !== 'file';
			kind.value = composer.kind;
		};

		kind.setAttribute('aria-label', localize('actionPlatform.initiative.contextKind', "Kind of context"));
		kind.disabled = !!composer.noteId;

		for (const [value, label] of [['note', localize('actionPlatform.initiative.kindNote', "Note")], ['file', localize('actionPlatform.initiative.kindFile', "File to read first")]]) {
			kind.add(new Option(label, value));
		}

		for (const entry of this.workspaces.apps()) {
			app.add(new Option(`${entry.project.name} / ${entry.app.name}`, entry.key));
		}

		title.placeholder = localize('actionPlatform.initiative.noteTitle', "Note title");
		title.setAttribute('aria-label', title.placeholder);
		body.placeholder = localize('actionPlatform.initiative.noteBody', "What every agent should know");
		body.setAttribute('aria-label', body.placeholder);
		app.setAttribute('aria-label', localize('actionPlatform.initiative.fileApp', "Application"));
		path.placeholder = localize('actionPlatform.initiative.filePath', "docs/fiscal.md");
		path.setAttribute('aria-label', localize('actionPlatform.initiative.filePathLabel', "File path"));
		error.setAttribute('role', 'alert');
		title.value = composer.title;
		body.value = composer.body;
		app.value = composer.appKey;
		path.value = composer.path;
		sync();
		store.add(addDisposableListener(kind, EventType.CHANGE, () => {
			composer.kind = kind.value === 'file' ? 'file' : 'note';
			sync();
		}));
		store.add(addDisposableListener(title, EventType.INPUT, () => composer.title = title.value));
		store.add(addDisposableListener(body, EventType.INPUT, () => composer.body = body.value));
		store.add(addDisposableListener(app, EventType.CHANGE, () => composer.appKey = app.value));
		store.add(addDisposableListener(path, EventType.INPUT, () => composer.path = path.value));

		button(actions, '.ap-ini-btn.primary', composer.noteId ? localize('actionPlatform.initiative.saveNote', "Save Note") : localize('actionPlatform.initiative.addEntry', "Add"), store, async () => {
			const entryTitle = composer.title.trim();
			const entryPath = composer.path.trim();

			if (composer.kind === 'note' && !entryTitle) {
				error.textContent = localize('actionPlatform.initiative.noteTitleRequired', "Give the note a title.");
				title.focus();

				return;
			}

			if (composer.kind === 'file' && (!entryPath || !composer.appKey)) {
				error.textContent = localize('actionPlatform.initiative.filePathRequired', "Pick an application and a file path.");
				path.focus();

				return;
			}

			await this.run(() => this.initiatives.update(initiative.id, current => composer.kind === 'file'
				? { ...current, contextFiles: [...current.contextFiles, { appKey: composer.appKey, path: entryPath }] }
				: { ...current, contextNotes: composer.noteId ? current.contextNotes.map(note => note.id === composer.noteId ? { ...note, title: entryTitle, body: composer.body.trim() } : note) : [...current.contextNotes, { id: generateUuid(), title: entryTitle, body: composer.body.trim() }] }));
			this.composer = undefined;
			this.render();
		});
		button(actions, '.ap-ini-btn', localize('actionPlatform.initiative.cancelEntry', "Cancel"), store, () => {
			this.composer = undefined;
			this.render();
		});
	}

	private section(content: HTMLElement, title: string, linkLabel: string, store: DisposableStore, run: () => unknown): HTMLElement {
		const section = append(content, $('.ap-ini-section'));
		const head = append(section, $('.ap-ini-section-head'));

		append(head, $('h2')).textContent = title;
		append(head, $('span.ap-ini-spacer'));
		button(head, '.ap-ini-link', linkLabel, store, run);

		return section;
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(ActionPlatformInitiativeEditor, ActionPlatformInitiativeEditor.ID, localize('actionPlatform.initiativeEditor', "Action Platform Initiative")),
	[new SyncDescriptor(ActionPlatformInitiativeInput)]
);

class ActionPlatformInitiativeInputSerializer implements IEditorSerializer {

	canSerialize(): boolean {
		return true;
	}

	serialize(input: ActionPlatformInitiativeInput): string {
		return input.initiativeId;
	}

	deserialize(_instantiationService: unknown, value: string): ActionPlatformInitiativeInput {
		return new ActionPlatformInitiativeInput(value);
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ActionPlatformInitiativeInput.ID, ActionPlatformInitiativeInputSerializer);

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformTaskCommands.OpenInitiative, title: localize2('actionPlatform.openInitiative', "Open Initiative"), category: localize2('actionPlatform.category', "Action Platform"), f1: false });
	}

	async run(accessor: ServicesAccessor, id: string): Promise<void> {
		const initiative = accessor.get(IActionPlatformInitiativesService).get(id);

		if (initiative) {
			await accessor.get(IEditorService).openEditor(new ActionPlatformInitiativeInput(initiative.id, initiative.name), { pinned: true });
		}
	}
});
