/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { IReadinessRow, ITimelineEntry, ITimelineSource, latestReleaseTag, paginate, readinessChecks, releaseTimeline, TimelineKind, Tone } from '../common/actionPlatformApp.js';
import { IActionPlatformRelease } from '../common/actionPlatformDelivery.js';
import { AppTab, AppUi, badge, ILoadable, IPollResult, renderLoadState, sectionLabel, stamp } from './actionPlatformAppParts.js';

interface IReleaseRow extends IActionPlatformRelease {
	readonly author?: string | null;
}

interface IReleaseList {
	readonly items: readonly IReleaseRow[];
}

interface IReleaseDetail {
	readonly readiness: readonly IReadinessRow[];
	readonly timeline?: ITimelineSource;
}

function day(value: string | null | undefined): string {
	return value ? value.slice(0, 10) : '—';
}

function timelineText(entry: ITimelineEntry): string {
	switch (entry.kind) {
		case TimelineKind.Released: return localize('actionPlatform.app.tlReleased', "Release {0} published", entry.subject);
		case TimelineKind.PullRequest: return localize('actionPlatform.app.tlPullRequest', "Pull request {0} {1}", entry.subject, entry.status);
		case TimelineKind.CiRun: return localize('actionPlatform.app.tlCiRun', "Pipeline run {0}: {1}", entry.subject, entry.status);
		case TimelineKind.Deployment: return localize('actionPlatform.app.tlDeployment', "Deployment to {0}: {1}", entry.subject, entry.status);
	}
}

const RELEASES_PER_PAGE = 12;

export class AppReleasesTab extends AppTab {

	readonly id = 'releases';

	private list: ILoadable<IReleaseList> = { loading: false };
	private selected: string | undefined;
	private page = 0;
	private detail: ILoadable<IReleaseDetail> = { loading: false };

	label(): string {
		return localize('actionPlatform.app.tabReleases', "Releases");
	}

	private get releases(): readonly IReleaseRow[] {
		return this.list.data?.items ?? [];
	}

	private get current(): IReleaseRow | undefined {
		return this.releases.find(release => release.tag === this.selected);
	}

	async refresh(): Promise<IPollResult> {
		const result = await this.load(() => this.host.request<IReleaseList>('releases?per=20'), this.list, next => this.list = next);

		if (!this.current && this.releases.length) {
			this.selected = latestReleaseTag(this.releases) ?? this.releases[0].tag;
			this.detail = { loading: false };
		}

		const current = this.current;
		const detail = current ? await this.loadDetail(current) : undefined;

		return { running: false, changed: result.changed || !!detail?.changed, failed: result.failed || !!detail?.failed };
	}

	private loadDetail(release: IReleaseRow): Promise<IPollResult> {
		const tag = release.tag;
		const base = `releases/${encodeURIComponent(tag)}`;

		return this.load(async () => {
			const [readiness, timeline] = await Promise.all([
				this.host.request<IReadinessRow[]>(`${base}/readiness`).catch(() => []),
				this.host.request<ITimelineSource>(`${base}/timeline`).catch(() => undefined),
			]);

			return { readiness, timeline };
		}, this.detail, next => {
			if (this.selected === tag) {
				this.detail = next;
			}
		});
	}

	private select(release: IReleaseRow): void {
		if (this.selected === release.tag) {
			return;
		}

		this.selected = release.tag;
		this.detail = { loading: false };
		this.host.render();
		this.loadDetail(release);
	}

	render(container: HTMLElement, ui: AppUi): void {
		const split = append(container, $('.ap-app-split'));
		const listCard = append(split, $('.ap-app-card'));

		sectionLabel(append(listCard, $('.ap-app-card-head')), localize('actionPlatform.app.releases', "Releases"));

		if (!renderLoadState(listCard, this.list, ui, 'releases:retry', () => this.refresh())) {
			return;
		}

		if (this.list.error) {
			append(listCard, $('.ap-app-inline-error')).textContent = this.list.error;
		}

		if (!this.releases.length) {
			append(listCard, $('.ap-app-state')).textContent = localize('actionPlatform.app.noReleases', "This app has no releases yet.");

			return;
		}

		const latest = latestReleaseTag(this.releases);

		const view = paginate(this.releases, this.page, RELEASES_PER_PAGE);

		this.page = view.page;

		for (const release of view.items) {
			const selected = release.tag === this.selected;
			const item = ui.button(listCard, `.ap-app-item${selected ? '.selected' : ''}`, `release:${release.tag}`, '', () => this.select(release));
			const title = append(item, $('span.ap-app-item-title'));

			item.setAttribute('aria-pressed', String(selected));
			append(title, $('span.ap-app-mono')).textContent = release.tag;

			if (release.tag === latest) {
				badge(title, Tone.Ok, localize('actionPlatform.app.latest', "Latest"));
			}

			if (release.prerelease) {
				badge(title, Tone.Warn, localize('actionPlatform.app.prerelease', "Prerelease"));
			}

			if (release.draft) {
				badge(title, Tone.Muted, localize('actionPlatform.app.draft', "Draft")).classList.add('draft');
			}

			append(item, $('span.ap-app-item-meta')).textContent = [release.version ? `v${release.version.replace(/^v/, '')}` : undefined, day(release.published_at), release.author].filter(Boolean).join(' · ');
		}

		ui.pager(listCard, 'releases', view.page, view.pages, page => {
			this.page = page;
			this.host.render();
		});

		const current = this.current;

		if (current) {
			this.renderDetail(split, current, ui);
		}
	}

	private renderDetail(container: HTMLElement, release: IReleaseRow, ui: AppUi): void {
		const card = append(container, $('.ap-app-card.wide.ap-app-pad.ap-app-stack'));
		const head = append(card, $('.ap-app-row'));

		append(head, $('span.ap-app-heading.ap-app-mono')).textContent = release.tag;
		append(head, $('span.ap-app-muted.ap-app-small')).textContent = [day(release.published_at), release.author].filter(Boolean).join(' · ');

		const notes = append(card, $('div'));

		sectionLabel(notes, localize('actionPlatform.app.releaseNotes', "Release notes"));
		const body = release.body?.trim();

		if (body) {
			ui.markdown(append(notes, $('.ap-app-text')), body);
		} else {
			append(notes, $('.ap-app-text')).textContent = localize('actionPlatform.app.noNotes', "No release notes.");
		}

		if (renderLoadState(card, this.detail, ui, 'release:retry', () => this.loadDetail(release))) {
			const { checks, passed } = readinessChecks(this.detail.data.readiness);
			const readiness = append(card, $('div'));

			if (checks.length) {
				append(head, $('span.ap-app-muted.ap-app-small.ap-app-end')).textContent = localize('actionPlatform.app.checksPassed', "{0} of {1} checks passed", passed, checks.length);
			}

			sectionLabel(readiness, localize('actionPlatform.app.readiness', "Readiness checklist"));

			if (!checks.length) {
				append(readiness, $('.ap-app-faint.ap-app-small')).textContent = localize('actionPlatform.app.noReadiness', "No readiness check has run for this release.");
			}

			for (const check of checks) {
				const line = append(readiness, $('.ap-app-line'));

				badge(line, check.ok ? Tone.Ok : Tone.Bad, check.ok ? localize('actionPlatform.app.ok', "OK") : localize('actionPlatform.app.checkFail', "Fail"));
				append(line, $('span.ap-app-grow')).textContent = `${check.stage}: ${check.detail || check.id}`;

				if (check.severity) {
					append(line, $('span.ap-app-muted.ap-app-small')).textContent = localize('actionPlatform.app.severity', "Severity: {0}", check.severity);
				}

				if (!check.ok && check.fix) {
					append(line, $('.ap-app-fix')).textContent = localize('actionPlatform.app.fix', "Fix: {0}", check.fix);
				}
			}

			const timeline = append(card, $('div'));
			const entries = this.detail.data.timeline ? releaseTimeline(this.detail.data.timeline) : [];

			sectionLabel(timeline, localize('actionPlatform.app.timeline', "Timeline"));

			if (!entries.length) {
				append(timeline, $('.ap-app-faint.ap-app-small')).textContent = localize('actionPlatform.app.noTimeline', "No timeline for this release.");
			}

			for (const entry of entries) {
				const line = append(timeline, $('.ap-app-line'));

				append(line, $(`span.ap-app-event-dot.${entry.tone}`));
				append(line, $('span.ap-app-time')).textContent = stamp(entry.at);
				append(line, $('span.ap-app-grow')).textContent = timelineText(entry);
			}
		}

		const bar = append(card, $('.ap-app-row'));

		ui.button(bar, '.ap-app-btn.primary', 'release:web', localize('actionPlatform.app.openInPlatform', "Open in Platform"), () => this.host.openWeb('releases'));
	}
}
