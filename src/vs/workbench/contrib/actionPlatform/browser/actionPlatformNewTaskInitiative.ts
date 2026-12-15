/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { InitiativeChoice, ILaneOrderChoice } from '../common/actionPlatformNewTaskInitiative.js';
import { LANE_DEPENDENCY_STAGES, LaneDependencyStage } from '../common/actionPlatformTasks.js';
import { IActionPlatformInitiativesService } from './actionPlatformInitiativesService.js';
import { stageLabel } from './actionPlatformMissionControlParts.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';

export interface IInitiativeSelection {
	choice: InitiativeChoice;
	id: string;
	name: string;
}

export interface INewTaskLane {
	readonly key: string;
	readonly name: string;
}

const CHOICES: readonly InitiativeChoice[] = ['standalone', 'existing', 'new'];

function choiceLabel(choice: InitiativeChoice): string {
	switch (choice) {
		case 'standalone': return localize('actionPlatform.newTask.initiative.standalone', "Standalone");
		case 'existing': return localize('actionPlatform.newTask.initiative.existing', "Existing initiative");
		case 'new': return localize('actionPlatform.newTask.initiative.new', "New initiative");
	}
}

function header(parent: HTMLElement, id: string, title: string, hint: string): void {
	const row = append(parent, $('.ap-nt-section-head'));
	const label = append(row, $('.ap-nt-label'));

	label.id = id;
	label.textContent = title;
	append(row, $('span.ap-nt-hint')).textContent = hint;
}

/**
 * Belongs to section of the New Task page: standalone, an existing initiative or a new one, with what the task inherits.
 */
export class NewTaskInitiativeSelector extends Disposable {

	readonly element: HTMLElement;

	private readonly buttons = new Map<InitiativeChoice, HTMLButtonElement>();
	private readonly host: HTMLElement;
	private readonly error: HTMLElement;
	private readonly hostStore = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		parent: HTMLElement,
		private readonly selection: IInitiativeSelection,
		private readonly initiatives: IActionPlatformInitiativesService,
		private readonly tasks: IActionPlatformTasksService,
		private readonly didChange: () => void,
	) {
		super();

		this.element = append(parent, $('.ap-nt-field.ap-nt-initiative'));
		header(this.element, 'ap-nt-initiative-label', localize('actionPlatform.newTask.initiative', "Belongs to"), localize('actionPlatform.newTask.initiativeHint', "Group this task with others that share the same goal"));

		const segmented = append(this.element, $('.ap-nt-segmented'));

		segmented.setAttribute('role', 'radiogroup');
		segmented.setAttribute('aria-labelledby', 'ap-nt-initiative-label');

		for (const choice of CHOICES) {
			const segment = append(segmented, $<HTMLButtonElement>('button.ap-nt-segment'));

			segment.type = 'button';
			segment.setAttribute('role', 'radio');
			segment.textContent = choiceLabel(choice);
			this.buttons.set(choice, segment);
			this._register(addDisposableListener(segment, EventType.CLICK, () => this.choose(choice)));
		}

		this.host = append(this.element, $('.ap-nt-initiative-body'));
		this.error = append(this.element, $('.ap-nt-field-error'));
		this.error.setAttribute('role', 'alert');
		this.update();
	}

	setError(text: string | undefined): void {
		this.error.textContent = text ?? '';
	}

	private choose(choice: InitiativeChoice): void {
		this.selection.choice = choice;
		this.setError(undefined);
		this.update();
		this.didChange();
	}

	private update(): void {
		for (const [choice, segment] of this.buttons) {
			const selected = choice === this.selection.choice;

			segment.classList.toggle('selected', selected);
			segment.setAttribute('aria-checked', String(selected));
		}

		const store = new DisposableStore();

		this.hostStore.value = store;
		clearNode(this.host);

		if (this.selection.choice === 'existing') {
			this.renderExisting(store);
		} else if (this.selection.choice === 'new') {
			this.renderNew(store);
		}
	}

	private renderNew(store: DisposableStore): void {
		const input = append(this.host, $<HTMLInputElement>('input.ap-nt-input'));

		input.placeholder = localize('actionPlatform.newTask.initiativeName', "Name of the new initiative");
		input.setAttribute('aria-label', input.placeholder);
		input.value = this.selection.name;
		store.add(addDisposableListener(input, EventType.INPUT, () => {
			this.selection.name = input.value;
			this.setError(undefined);
		}));
	}

	private renderExisting(store: DisposableStore): void {
		const select = append(this.host, $<HTMLSelectElement>('select.ap-nt-input'));
		const list = this.initiatives.list();

		select.setAttribute('aria-label', localize('actionPlatform.newTask.initiativePick', "Initiative"));
		select.add(new Option(list.length ? localize('actionPlatform.newTask.initiativeChoose', "Choose an initiative...") : localize('actionPlatform.newTask.initiativeNone', "No initiatives yet"), ''));

		for (const initiative of list) {
			select.add(new Option(initiative.name, initiative.id));
		}

		select.value = list.some(initiative => initiative.id === this.selection.id) ? this.selection.id : '';

		const card = append(this.host, $('.ap-nt-inherited'));
		const showCard = () => {
			this.renderInherited(card);
			card.hidden = !this.initiatives.get(this.selection.id);
		};

		showCard();
		store.add(addDisposableListener(select, EventType.CHANGE, () => {
			this.selection.id = select.value;
			this.setError(undefined);
			showCard();
			this.didChange();
		}));
	}

	private renderInherited(card: HTMLElement): void {
		clearNode(card);

		const initiative = this.initiatives.get(this.selection.id);

		if (!initiative) {
			return;
		}

		const siblings = this.tasks.tasks.filter(task => task.initiativeId === initiative.id && !task.archived).length;
		const head = append(card, $('.ap-nt-inherited-head'));

		append(head, $('span.ap-nt-inherited-title')).textContent = localize('actionPlatform.newTask.inherited', "Inherited from the initiative");
		append(head, $('span.ap-nt-inherited-auto')).textContent = localize('actionPlatform.newTask.inheritedAuto', "auto");
		append(card, $('.ap-nt-hint')).textContent = localize('actionPlatform.newTask.inheritedSummary', "{0} context notes · {1} sibling tasks (read-only) · branch prefix {2}", initiative.contextNotes.length, siblings, initiative.branchPrefix ? `${initiative.branchPrefix}/` : '-');

		const chips = append(card, $('.ap-nt-chips'));

		for (const label of [...initiative.contextNotes.map(note => note.title), ...initiative.contextFiles.map(file => file.path)]) {
			append(chips, $('span.ap-nt-chip')).textContent = label;
		}
	}
}

/**
 * Order section of the New Task page: each application starts first or after another one reaches a stage.
 */
export class NewTaskOrderSelector extends Disposable {

	readonly element: HTMLElement;

	private lanes: readonly INewTaskLane[] = [];
	private readonly list: HTMLElement;
	private readonly error: HTMLElement;
	private readonly rowsStore = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		parent: HTMLElement,
		private readonly order: Map<string, ILaneOrderChoice>,
		private readonly didChange: () => void,
	) {
		super();

		this.element = append(parent, $('.ap-nt-field.ap-nt-order'));
		header(this.element, 'ap-nt-order-label', localize('actionPlatform.newTask.order', "Order"), localize('actionPlatform.newTask.orderHint', "A lane waits until the one it depends on reaches the chosen stage"));
		this.list = append(this.element, $('.ap-nt-order-list'));
		this.list.setAttribute('role', 'list');
		this.list.setAttribute('aria-labelledby', 'ap-nt-order-label');
		this.error = append(this.element, $('.ap-nt-field-error'));
		this.error.setAttribute('role', 'alert');
		this.element.hidden = true;
	}

	setError(text: string | undefined): void {
		this.error.textContent = text ?? '';
	}

	setLanes(lanes: readonly INewTaskLane[]): void {
		const keys = new Set(lanes.map(lane => lane.key));

		for (const [key, choice] of [...this.order]) {
			if (!keys.has(key) || !keys.has(choice.afterKey)) {
				this.order.delete(key);
			}
		}

		this.lanes = lanes;
		this.element.hidden = lanes.length < 2;
		this.renderRows();
	}

	private renderRows(): void {
		const store = new DisposableStore();

		this.rowsStore.value = store;
		clearNode(this.list);

		for (const lane of this.lanes) {
			const row = append(this.list, $('.ap-nt-order-row'));
			const choice = this.order.get(lane.key);

			row.setAttribute('role', 'listitem');
			append(row, $('span.ap-nt-order-lane')).textContent = lane.name;

			const mode = append(row, $<HTMLSelectElement>('select.ap-nt-select.ap-nt-order-mode'));

			mode.setAttribute('aria-label', localize('actionPlatform.newTask.orderMode', "Order of {0}", lane.name));
			mode.add(new Option(localize('actionPlatform.newTask.orderFirst', "starts first"), 'first'));
			mode.add(new Option(localize('actionPlatform.newTask.orderAfter', "after"), 'after'));
			mode.value = choice ? 'after' : 'first';
			store.add(addDisposableListener(mode, EventType.CHANGE, () => {
				const other = this.lanes.find(candidate => candidate.key !== lane.key);

				if (mode.value === 'after' && other) {
					this.order.set(lane.key, { afterKey: other.key, stage: LANE_DEPENDENCY_STAGES[LANE_DEPENDENCY_STAGES.length - 1] });
				} else {
					this.order.delete(lane.key);
				}

				this.renderRows();
				this.didChange();
			}));

			if (!choice) {
				continue;
			}

			const target = append(row, $<HTMLSelectElement>('select.ap-nt-select'));

			target.setAttribute('aria-label', localize('actionPlatform.newTask.orderTarget', "{0} starts after", lane.name));

			for (const other of this.lanes.filter(candidate => candidate.key !== lane.key)) {
				target.add(new Option(other.name, other.key));
			}

			target.value = choice.afterKey;
			append(row, $('span.ap-nt-hint')).textContent = localize('actionPlatform.newTask.orderReaches', "reaches");

			const stage = append(row, $<HTMLSelectElement>('select.ap-nt-select'));

			stage.setAttribute('aria-label', localize('actionPlatform.newTask.orderStage', "Stage {0} waits for", lane.name));

			for (const value of LANE_DEPENDENCY_STAGES) {
				stage.add(new Option(stageLabel(value), value));
			}

			stage.value = choice.stage;

			const change = () => {
				this.order.set(lane.key, { afterKey: target.value, stage: stage.value as LaneDependencyStage });
				this.didChange();
			};

			store.add(addDisposableListener(target, EventType.CHANGE, change));
			store.add(addDisposableListener(stage, EventType.CHANGE, change));
		}
	}
}
