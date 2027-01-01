/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, EventType } from '../../../../../base/browser/dom.js';
import { IMouseWheelEvent, StandardWheelEvent } from '../../../../../base/browser/mouseEvent.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, IObservable, observableValue } from '../../../../../base/common/observable.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IChatWidget } from '../chat.js';
import { IChatWidgetContrib, ChatWidget } from '../widget/chatWidget.js';
import { ChatAgentLocation, ChatConfiguration } from '../../common/constants.js';
import { MIN_RAIL_PROMPTS, PromptTimelineRailStyle, PROMPT_TIMELINE_CONTRIB_ID, PROMPT_TIMELINE_DISPLAY_SETTING, PROMPT_TIMELINE_STICKY_SCROLL_SETTING } from '../../common/promptTimeline.js';
import { PromptTimelineModel } from './promptTimelineModel.js';
import { PromptTimelineGutterRail } from './promptTimelineGutterRail.js';
import { IPromptTimelineRail } from './promptTimelineRail.js';
import { PromptTimelineRulerRail } from './promptTimelineRulerRail.js';
import { PromptTimelineStickyHeader } from './promptTimelineStickyHeader.js';

/** Normalized wheel distance (device-independent units, ~1 per notch) accumulated within {@link WHEEL_WINDOW_MS} to count as a hard/fast scroll. */
const HARD_WHEEL_DISTANCE = 20;
/** Rolling window for the wheel-velocity accumulator; a pause longer than this resets it. */
const WHEEL_WINDOW_MS = 120;
/**
 * How much wider than usual the left padding of queued and steering messages is beside the gutter rail, which makes
 * room for their drag handle. Must match the `.pending-request` padding in promptTimeline.css.
 */
const GUTTER_PENDING_REQUEST_EXTRA_PADDING = 12;

/**
 * Whether a widget can host the timeline at all: it needs a full chat transcript pinned under the top
 * of the widget. Widgets that render their input on top (quick chat, the new-session composer) have no
 * transcript there.
 */
function supportsPromptTimeline(widget: IChatWidget): boolean {
	return widget.location === ChatAgentLocation.Chat && !widget.rendersInputOnTop;
}

export function observePromptTimelineHostWidth(
	widget: Pick<ChatWidget, 'onDidLayout'>,
	host: HTMLElement,
	rail: Pick<IPromptTimelineRail, 'setHostWidth'>,
): IDisposable {
	rail.setHostWidth(host.clientWidth);
	return widget.onDidLayout(({ width }) => rail.setHostWidth(width));
}

/**
 * Whether the sticky prompt header is mounted for a widget. Shared with the accessibility help so it
 * only describes the header on widgets that actually get one.
 */
export function isStickyPromptHeaderShown(widget: IChatWidget, configurationService: IConfigurationService): boolean {
	return supportsPromptTimeline(widget)
		&& configurationService.getValue<boolean>(PROMPT_TIMELINE_STICKY_SCROLL_SETTING) === true
		&& configurationService.getValue<boolean>(ChatConfiguration.ExperimentalStickyScrollEnabled) === false;
}

/**
 * Which rail a widget shows, from `sessions.chatTimeline.display`. Outside the Agents window any
 * enabled style shows the gutter: the ruler's content reservation is built for the Agents window's
 * centered session view.
 */
export function getPromptTimelineRailStyle(widget: IChatWidget, configurationService: IConfigurationService, isSessionsWindow: boolean): PromptTimelineRailStyle {
	if (!supportsPromptTimeline(widget)) {
		return 'off';
	}
	const style = configurationService.getValue<PromptTimelineRailStyle>(PROMPT_TIMELINE_DISPLAY_SETTING);
	if (isSessionsWindow) {
		return style;
	}
	return style === 'ruler' || style === 'gutter' ? 'gutter' : 'off';
}

/**
 * Per-widget contribution that overlays the prompt timeline on the chat transcript. It shows the sticky
 * header (`chat.stickyScroll.enabled`, both windows) and/or the rail (see {@link getPromptTimelineRailStyle}),
 * and is torn down and re-created when a relevant setting changes.
 */
export class PromptTimelineWidgetContrib extends Disposable implements IChatWidgetContrib {

	static readonly ID = PROMPT_TIMELINE_CONTRIB_ID;
	readonly id = PromptTimelineWidgetContrib.ID;

	/** Holds the model and every surface's wiring while at least one surface is enabled. */
	private readonly _enablement = this._register(new DisposableStore());

	private readonly _gutterHandle = observableValue<HTMLElement | undefined>(this, undefined);
	/**
	 * The resting handle of the rail while it sits in the transcript's left gutter, for overlays beside the transcript
	 * to keep clear of. It is hidden while the transcript has too few prompts or too little width for it.
	 */
	readonly gutterHandle: IObservable<HTMLElement | undefined> = this._gutterHandle;

	constructor(
		private readonly widget: IChatWidget,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
	) {
		super();

		if (!supportsPromptTimeline(widget)) {
			return;
		}

		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(PROMPT_TIMELINE_DISPLAY_SETTING)
				|| e.affectsConfiguration(PROMPT_TIMELINE_STICKY_SCROLL_SETTING)
				|| e.affectsConfiguration(ChatConfiguration.ExperimentalStickyScrollEnabled)) {
				this._update();
			}
		}));
		this._update();
	}

	/** (Re)builds the timeline to match the current settings, or tears it down if no surface is enabled. */
	private _update(): void {
		this._enablement.clear();
		const railStyle = getPromptTimelineRailStyle(this.widget, this.configurationService, this.environmentService.isSessionsWindow);
		const stickyEnabled = isStickyPromptHeaderShown(this.widget, this.configurationService);
		if (railStyle !== 'off' || stickyEnabled) {
			this._createFeature(railStyle, stickyEnabled);
		}
		(this.widget as ChatWidget).setPendingRequestExtraHorizontalPadding(railStyle === 'gutter' ? GUTTER_PENDING_REQUEST_EXTRA_PADDING : 0);
	}

	/**
	 * Builds the model shared by both surfaces, mounts the host anchor, then creates whichever surfaces
	 * are enabled: the rail beside the transcript and/or the sticky header at the top. Each is
	 * independently toggleable, so header-only and rail-only configurations both work.
	 */
	private _createFeature(railStyle: PromptTimelineRailStyle, stickyEnabled: boolean): void {
		// CONTRIBS always constructs contribs with the concrete widget.
		const concreteWidget = this.widget as ChatWidget;
		const model = this._enablement.add(this.instantiationService.createInstance(PromptTimelineModel, concreteWidget));

		// The host class provides the positioning context and layout variables both surfaces anchor to.
		const host = this.widget.domNode;
		host.classList.add('prompt-timeline-host');
		this._enablement.add(toDisposable(() => host.classList.remove('prompt-timeline-host', 'prompt-timeline-with-rail', 'prompt-timeline-with-gutter', 'prompt-timeline-with-gutter-handle')));

		if (railStyle !== 'off') {
			this._createRail(model, host, railStyle);
		}
		if (stickyEnabled) {
			this._createStickyHeader(model);
		}
	}

	private _createRail(model: PromptTimelineModel, host: HTMLElement, railStyle: PromptTimelineRailStyle): void {
		const rail = this._enablement.add(
			railStyle === 'gutter' ? new PromptTimelineGutterRail() : new PromptTimelineRulerRail()
		);
		this._enablement.add(observePromptTimelineHostWidth(this.widget as ChatWidget, host, rail));
		// The ruler reserves room beside the transcript's right scrollbar. The gutter rail lives in the
		// left gutter, which the Agents window's centered rows already leave room for; elsewhere the host
		// is marked so the transcript widens that gutter. The drag handle of queued messages makes room
		// for the rail in every window.
		if (railStyle === 'ruler') {
			host.classList.add('prompt-timeline-with-rail');
		} else {
			host.classList.add('prompt-timeline-with-gutter-handle');
			if (!this.environmentService.isSessionsWindow) {
				host.classList.add('prompt-timeline-with-gutter');
			}
		}
		host.appendChild(rail.domNode);
		this._enablement.add(toDisposable(() => rail.domNode.remove()));
		if (rail instanceof PromptTimelineGutterRail) {
			this._gutterHandle.set(rail.handle, undefined);
			this._enablement.add(toDisposable(() => this._gutterHandle.set(undefined, undefined)));
		}

		this._enablement.add(rail.onDidSelect(requestId => model.reveal(requestId)));

		// Keep the rail above the input part so it only spans the transcript.
		const inputPart = this.widget.inputPart;
		this._enablement.add(autorun(reader => {
			rail.domNode.style.setProperty('--prompt-timeline-bottom', `${inputPart.height.read(reader)}px`);
		}));

		// The gutter rail lists every prompt as its own entry (unbucketed/uncapped) and highlights the
		// exact prompt scrolled to the top; the ruler uses the recency-bucketed, capped ticks and their
		// representative active id.
		const ticksObs = railStyle === 'gutter' ? model.promptTicks : model.ticks;
		const activeObs = railStyle === 'gutter' ? model.activePromptId : model.activeRequestId;

		this._enablement.add(autorun(reader => {
			const ticks = ticksObs.read(reader);
			const loadOlder = rail instanceof PromptTimelineGutterRail ? model.olderHistoryLoader.read(reader) : undefined;
			if (rail instanceof PromptTimelineGutterRail) {
				rail.setOlderHistoryLoader(loadOlder);
			}
			// Toggle visibility before rendering so the rail's fit measurement in
			// setTicks runs against the displayed (non-zero height) element.
			rail.domNode.classList.toggle('hidden', ticks.length < MIN_RAIL_PROMPTS && !loadOlder);
			rail.setTicks(ticks);
		}));

		this._enablement.add(autorun(reader => {
			rail.setActive(activeObs.read(reader));
		}));

		if (rail instanceof PromptTimelineRulerRail) {
			rail.setFilesProvider(tick => model.getRequestFiles(tick));
			this._enablement.add(rail.onDidReview(tick => { void model.reviewChanges(tick); }));
			this._enablement.add(rail.onDidReviewFile(e => { void model.reviewChanges(e.tick, e.file); }));
			this._enablement.add(this._registerHardWheelDetector(rail));
			this._enablement.add(autorun(reader => {
				model.onDidChangeScrollLayout.read(reader);
				rail.setScrollLayout(model.getScrollLayout());
			}));
		}

		rail.setHostWidth(host.clientWidth);
	}

	/**
	 * Mounts the flat sticky header that pins the current prompt to the top of the transcript. It shows
	 * only once that prompt's row has scrolled above the viewport (via {@link PromptTimelineModel.activePinned}).
	 * Activating the label jumps straight to the prompt it names (scrolling it to the top of the transcript).
	 */
	private _createStickyHeader(model: PromptTimelineModel): void {
		const sticky = this._enablement.add(this.instantiationService.createInstance(PromptTimelineStickyHeader, this.widget.domNode));
		this._enablement.add(sticky.onDidActivate(() => model.revealActivePrompt()));
		this._enablement.add(autorun(reader => {
			// Drive the header from the unbucketed active prompt so the label and N/M position match
			// the real prompt list (the rail's ticks are bucketed/capped and would misreport long chats).
			const active = model.activePrompt.read(reader);
			const pinned = model.activePinned.read(reader);
			if (active && pinned) {
				sticky.update(active.text, active.index, active.total);
			}
			sticky.setVisible(!!active && pinned);
		}));
	}

	/**
	 * Detects a deliberate hard/fast scroll from wheel velocity and tells the rail (it only blooms if a
	 * real scroll movement follows, so flicking against a scroll limit never opens it). Deltas are
	 * normalized via {@link StandardWheelEvent} so line-mode devices are not stuck below the threshold,
	 * and the listener is on the capture phase so it is seen before the transcript's ScrollableElement
	 * consumes the wheel mid-content.
	 */
	private _registerHardWheelDetector(rail: PromptTimelineRulerRail): IDisposable {
		let wheelAcc = 0;
		let wheelWindowStart = 0;
		return addDisposableListener(this.widget.domNode, EventType.MOUSE_WHEEL, (e: IMouseWheelEvent) => {
			const now = Date.now();
			if (now - wheelWindowStart > WHEEL_WINDOW_MS) {
				wheelAcc = 0;
				wheelWindowStart = now;
			}
			wheelAcc += Math.abs(new StandardWheelEvent(e).deltaY);
			if (wheelAcc >= HARD_WHEEL_DISTANCE) {
				wheelAcc = 0;
				rail.notifyHardWheel();
			}
		}, { capture: true, passive: true });
	}
}
