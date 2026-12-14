/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { localize } from '../../../../nls.js';
import { durationBetween, eventTone, formatDuration, IActionPlatformMarkdown, statusTone, Tone } from '../common/actionPlatformApp.js';
import { IActionPlatformScopeSummary, scopeName } from '../common/actionPlatformDelivery.js';
import { AppTab, AppUi, badge, ILoadable, IPollResult, renderLoadState, sectionLabel, stamp, when } from './actionPlatformAppParts.js';

interface IDeploymentSummary extends IActionPlatformScopeSummary {
	readonly id: string;
	readonly started_at?: string | null;
}

interface IDeploymentRow {
	readonly id: string;
	readonly actor?: string | null;
	readonly error?: string | null;
}

interface IDeploymentList {
	readonly summary?: readonly IDeploymentSummary[];
	readonly deployments?: readonly IDeploymentRow[];
	readonly error?: string | null;
}

interface IDeploymentStep {
	readonly id: string;
	readonly position: number;
	readonly kind: string;
	readonly params?: { readonly name?: unknown };
	readonly status: string;
	readonly started_at?: string | null;
	readonly finished_at?: string | null;
}

interface IDeploymentEvent {
	readonly id: string;
	readonly kind: string;
	readonly title: string;
	readonly detail?: string | null;
	readonly actor?: string | null;
	readonly at: string;
}

interface IDeploymentDetail {
	readonly steps: readonly IDeploymentStep[];
	readonly events: readonly IDeploymentEvent[];
}

export class AppDeploymentsTab extends AppTab {

	readonly id = 'deployments';

	private list: ILoadable<IDeploymentList> = { loading: false };
	private selected: string | undefined;
	private detail: ILoadable<IDeploymentDetail> = { loading: false };
	private prompt: string | undefined;
	private copied = false;

	label(): string {
		return localize('actionPlatform.app.tabDeployments', "Deployments");
	}

	private get scopes(): IDeploymentSummary[] {
		return [...this.list.data?.summary ?? []].sort((a, b) => scopeName(a).localeCompare(scopeName(b)));
	}

	private get current(): IDeploymentSummary | undefined {
		return this.scopes.find(scope => scope.id === this.selected);
	}

	async refresh(): Promise<IPollResult> {
		const result = await this.load(() => this.host.request<IDeploymentList>('deployments?limit=50'), this.list, next => this.list = next);

		if (!this.current && this.scopes.length) {
			this.selected = this.scopes[0].id;
			this.detail = { loading: false };
		}

		const current = this.current;
		const detail = current ? await this.loadDetail(current) : undefined;
		const running = this.scopes.some(scope => statusTone(scope.status) === Tone.Info);

		return { running, changed: result.changed || !!detail?.changed, failed: result.failed || !!detail?.failed };
	}

	private loadDetail(scope: IDeploymentSummary): Promise<IPollResult> {
		const id = scope.id;
		const base = `deployments/${encodeURIComponent(id)}`;

		return this.load(async () => {
			const [steps, events] = await Promise.all([
				this.host.request<IDeploymentStep[]>(`${base}/steps`),
				this.host.request<IDeploymentEvent[]>(`${base}/events`),
			]);

			return { steps, events };
		}, this.detail, next => {
			if (this.selected === id) {
				this.detail = next;
			}
		});
	}

	private select(scope: IDeploymentSummary): void {
		if (this.selected === scope.id) {
			return;
		}

		this.selected = scope.id;
		this.detail = { loading: false };
		this.prompt = undefined;
		this.copied = false;
		this.host.render();
		this.loadDetail(scope);
	}

	render(container: HTMLElement, ui: AppUi): void {
		const card = append(container, $('.ap-app-card'));

		if (!renderLoadState(card, this.list, ui, 'deployments:retry', () => this.refresh())) {
			return;
		}

		const error = this.list.error ?? this.list.data?.error;

		if (error) {
			append(card, $('.ap-app-inline-error')).textContent = error;
		}

		const scopes = this.scopes;

		if (!scopes.length) {
			append(card, $('.ap-app-state')).textContent = localize('actionPlatform.app.noDeployments', "This app has no deployments yet.");

			return;
		}

		const actors = new Map((this.list.data?.deployments ?? []).map(row => [row.id, row.actor]));
		const scroller = append(card, $('.ap-app-table-scroll'));
		const table = append(scroller, $('table.ap-app-table'));
		const head = append(append(table, $('thead')), $('tr'));

		for (const heading of [
			localize('actionPlatform.app.colScope', "Scope"),
			localize('actionPlatform.app.colVersion', "Current version"),
			localize('actionPlatform.app.colStatus', "Status"),
			localize('actionPlatform.app.colActor', "Actor"),
			localize('actionPlatform.app.colTime', "Time"),
		]) {
			append(head, $('th')).textContent = heading;
		}

		const body = append(table, $('tbody'));

		for (const scope of scopes) {
			const selected = scope.id === this.selected;
			const row = append(body, $(`tr${selected ? '.selected' : ''}`));
			const name = scopeName(scope);
			const pick = ui.button(append(row, $('td.ap-app-cell-pick')), '.ap-app-row-pick.ap-app-strong', `deployment:${scope.id}`, name, () => this.select(scope));

			pick.setAttribute('aria-label', localize('actionPlatform.app.selectDeployment', "Select {0} deployment", name));
			pick.setAttribute('aria-pressed', String(selected));
			append(row, $('td.ap-app-mono')).textContent = scope.version;
			badge(append(row, $('td')), statusTone(scope.status), scope.stale ? localize('actionPlatform.app.stale', "{0} (stale)", scope.status) : scope.status);
			append(row, $('td.ap-app-muted')).textContent = actors.get(scope.id) ?? '—';
			append(row, $('td.ap-app-faint.ap-app-small')).textContent = when(scope.finished_at ?? scope.started_at);
		}

		const current = this.current;

		if (current) {
			this.renderDetail(container, current, ui);
		}
	}

	private renderDetail(container: HTMLElement, scope: IDeploymentSummary, ui: AppUi): void {
		const card = append(container, $('.ap-app-card.ap-app-pad.ap-app-stack'));
		const head = append(card, $('.ap-app-row'));
		const failed = statusTone(scope.status) === Tone.Bad;

		append(head, $('span.ap-app-heading')).textContent = scopeName(scope);
		append(head, $('span.ap-app-mono')).textContent = scope.version;
		badge(head, statusTone(scope.status), scope.status);
		append(head, $('span.ap-app-faint.ap-app-small')).textContent = localize('actionPlatform.app.readOnly', "Read-only view");

		if (renderLoadState(card, this.detail, ui, 'deployment:retry', () => this.loadDetail(scope))) {
			const split = append(card, $('.ap-app-split'));
			const steps = append(split, $('.ap-app-grow'));

			sectionLabel(steps, localize('actionPlatform.app.steps', "Steps"));

			if (!this.detail.data.steps.length) {
				append(steps, $('.ap-app-faint.ap-app-small')).textContent = localize('actionPlatform.app.noSteps', "No steps recorded.");
			}

			for (const step of [...this.detail.data.steps].sort((a, b) => a.position - b.position)) {
				const line = append(steps, $('.ap-app-line'));

				append(line, $('span.ap-app-grow')).textContent = typeof step.params?.name === 'string' ? step.params.name : step.kind;
				append(line, $('span.ap-app-faint.ap-app-mono.ap-app-small')).textContent = formatDuration(durationBetween(step.started_at, step.finished_at));
				badge(line, statusTone(step.status), step.status);
			}

			const events = append(split, $('.ap-app-grow'));

			sectionLabel(events, localize('actionPlatform.app.events', "Events"));

			if (!this.detail.data.events.length) {
				append(events, $('.ap-app-faint.ap-app-small')).textContent = localize('actionPlatform.app.noEvents', "No events recorded.");
			}

			for (const event of this.detail.data.events) {
				const line = append(events, $('.ap-app-line'));

				append(line, $(`span.ap-app-event-dot.${eventTone(event.kind)}`));
				append(line, $('span.ap-app-time')).textContent = stamp(event.at);

				const text = append(line, $('span.ap-app-grow'));

				text.textContent = event.detail ? `${event.title}: ${event.detail}` : event.title;
				text.title = event.actor ?? '';
			}
		}

		const bar = append(card, $('.ap-app-row'));

		ui.button(bar, '.ap-app-btn.primary', 'deployment:web', localize('actionPlatform.app.openInPlatform', "Open in Platform"), () => this.host.openWeb('deployments'));

		if (failed) {
			const copy = ui.button(bar, `.ap-app-btn.primary${this.copied ? '.copied' : ''}`, 'deployment:prompt', this.copied ? localize('actionPlatform.app.copied', "Copied") : localize('actionPlatform.app.copyDeployPrompt', "Copy deploy fix prompt"), () => this.copyPrompt(scope));

			copy.setAttribute('aria-live', 'polite');
		}

		if (failed && this.prompt) {
			const preview = append(card, $('div'));

			sectionLabel(preview, localize('actionPlatform.app.promptPreview', "Prompt preview (read-only markdown)"));

			const pre = append(preview, $('pre.ap-app-preview.ap-app-mono'));

			pre.tabIndex = 0;
			pre.setAttribute('aria-label', localize('actionPlatform.app.deployPromptLabel', "Deploy fix prompt preview"));
			pre.textContent = this.prompt;
		}
	}

	private async copyPrompt(scope: IDeploymentSummary): Promise<void> {
		await this.act(async () => {
			const view = await this.host.request<IActionPlatformMarkdown>(`deployments/${encodeURIComponent(scope.id)}/prompt`);

			this.prompt = view.markdown;
			await this.host.copy(view.markdown);
			this.copied = true;
			this.host.render();
			disposableTimeout(() => {
				this.copied = false;
				this.host.render();
			}, 1800, this._store);
		});
	}
}
