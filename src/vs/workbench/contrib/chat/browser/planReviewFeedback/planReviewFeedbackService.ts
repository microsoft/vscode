/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableMap, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IRange } from '../../../../../editor/common/core/range.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IChatPlanApprovalAction } from '../../common/chatService/chatService.js';
import { ChatPlanReviewFeedback, IChatPlanReviewFeedbackItem } from '../../common/model/chatProgressTypes/chatPlanReviewData.js';

export type IPlanReviewFeedbackItem = IChatPlanReviewFeedbackItem;

export interface IPlanReviewFeedbackRegistration {
	readonly sessionResource: URI;
	readonly actions: readonly IChatPlanApprovalAction[];
	readonly hasOverallFeedback: () => boolean;
	readonly submitFeedback: () => Promise<boolean>;
	readonly submitAction: (action: IChatPlanApprovalAction) => Promise<void>;
	readonly reject: () => Promise<void>;
	/**
	 * The comments on the plan, as the review's model part keeps them: shared by every widget that shows the review, and kept
	 * as the widget that registered it lets go of it, such as as another widget docks the review. Else the registration's own.
	 */
	readonly feedback?: ChatPlanReviewFeedback;
}

/**
 * Feedback that another feature keeps for the session of a plan review, such as the agent feedback of the Agents window.
 * While it is registered, it takes the new comments on the plans under review, and the feedback of a plan includes the
 * feedback of the source that is ready to be submitted.
 */
export interface IPlanReviewRelatedFeedbackSource {
	readonly onDidChangeFeedback: Event<void>;
	/** Takes the new comments on the plan of an active review until the returned disposable is disposed. */
	takeComments(planUri: URI, sessionResource: URI): IDisposable;
	/** The ids of all feedback of the session, including feedback that is not ready to be submitted. */
	getFeedbackIds(sessionResource: URI): readonly string[];
	/** The feedback of the session that is ready to be submitted. */
	getFeedback(sessionResource: URI): readonly IPlanReviewFeedbackItem[];
	removeFeedback(sessionResource: URI, feedbackId: string): void;
	/** Reveals a feedback item in the editors that show it. */
	revealFeedback(sessionResource: URI, item: IPlanReviewFeedbackItem): void;
}

export interface IPlanReviewFeedbackRevealEvent {
	readonly resource: URI;
	readonly feedbackId: string;
}

export const IPlanReviewFeedbackService = createDecorator<IPlanReviewFeedbackService>('planReviewFeedbackService');

export interface IPlanReviewFeedbackService {
	readonly _serviceBrand: undefined;

	readonly onDidChangeFeedback: Event<URI>;
	readonly onDidChangeNavigation: Event<URI>;
	readonly onDidChangeRegistrations: Event<void>;
	/** Fires when navigation moves to a comment, so that editors that show it can reveal it. */
	readonly onDidRevealFeedback: Event<IPlanReviewFeedbackRevealEvent>;

	registerPlanReview(planUri: URI, registration: IPlanReviewFeedbackRegistration): IDisposable;
	registerRelatedFeedbackSource(source: IPlanReviewRelatedFeedbackSource): IDisposable;
	isActivePlanReview(uri: URI): boolean;
	getPlanReview(uri: URI): IPlanReviewFeedbackRegistration | undefined;
	/** Whether the plan review takes new comments on the plan itself, rather than a related feedback source. */
	acceptsComments(planUri: URI): boolean;
	notifyFeedbackChanged(planUri: URI): void;
	addFeedback(planUri: URI, line: number, column: number, text: string): string;
	addFeedbackForRange(planUri: URI, range: IRange, text: string): string;
	removeFeedback(planUri: URI, feedbackId: string): void;
	updateFeedback(planUri: URI, feedbackId: string, newText: string): void;
	/** The comments on the plan that the plan review keeps itself, without those of a related feedback source. */
	getOwnFeedback(planUri: URI): readonly IPlanReviewFeedbackItem[];
	/** All feedback that submitting the review includes: the plan review's own and the related feedback. */
	getFeedback(planUri: URI): readonly IPlanReviewFeedbackItem[];
	clearFeedback(planUri: URI): void;
	getNextFeedback(planUri: URI, next: boolean): IPlanReviewFeedbackItem | undefined;
	getNavigationBearing(planUri: URI): { activeIdx: number; totalCount: number };
	setNavigationAnchor(planUri: URI, itemId: string | undefined): void;
	submitAllFeedback(planUri: URI): Promise<boolean>;
	submitPlanAction(planUri: URI, action: IChatPlanApprovalAction): Promise<void>;
	rejectPlan(planUri: URI): Promise<void>;
}

interface IPlanReviewRegistration {
	readonly review: IPlanReviewFeedbackRegistration;
	readonly feedback: ChatPlanReviewFeedback;
}

export class PlanReviewFeedbackService extends Disposable implements IPlanReviewFeedbackService {

	declare readonly _serviceBrand: undefined;

	/** The registrations of each plan; the last one is active. */
	private readonly _registrations = new ResourceMap<IPlanReviewRegistration[]>();
	private _relatedFeedbackSource: IPlanReviewRelatedFeedbackSource | undefined;
	/** The plans whose comments the related feedback source takes. */
	private readonly _relatedFeedbackScopes = this._register(new DisposableMap<string>());

	private readonly _onDidChangeFeedback = this._register(new Emitter<URI>());
	readonly onDidChangeFeedback: Event<URI> = this._onDidChangeFeedback.event;

	private readonly _onDidChangeNavigation = this._register(new Emitter<URI>());
	readonly onDidChangeNavigation: Event<URI> = this._onDidChangeNavigation.event;

	private readonly _onDidChangeRegistrations = this._register(new Emitter<void>());
	readonly onDidChangeRegistrations: Event<void> = this._onDidChangeRegistrations.event;

	private readonly _onDidRevealFeedback = this._register(new Emitter<IPlanReviewFeedbackRevealEvent>());
	readonly onDidRevealFeedback: Event<IPlanReviewFeedbackRevealEvent> = this._onDidRevealFeedback.event;

	registerPlanReview(planUri: URI, review: IPlanReviewFeedbackRegistration): IDisposable {
		const registrations = this._registrations.get(planUri) ?? [];
		const registration: IPlanReviewRegistration = { review, feedback: review.feedback ?? new ChatPlanReviewFeedback() };
		registrations.push(registration);
		this._registrations.set(planUri, registrations);
		// The related feedback that the session has as the review starts is not the review's: once it has its own, the
		// feedback includes it.
		if (registration.feedback.items.length === 0) {
			for (const id of this._relatedFeedbackSource?.getFeedbackIds(review.sessionResource) ?? []) {
				registration.feedback.existingCommentIds.add(id);
			}
		}
		this._updateRelatedFeedbackScope(planUri);
		this._onDidChangeRegistrations.fire();
		return toDisposable(() => {
			const index = registrations.indexOf(registration);
			if (index === -1) {
				return;
			}
			const wasActive = index === registrations.length - 1;
			registrations.splice(index, 1);
			if (registrations.length === 0) {
				this._registrations.delete(planUri);
			}
			if (wasActive) {
				this._updateRelatedFeedbackScope(planUri);
			}
			this._onDidChangeRegistrations.fire();
		});
	}

	registerRelatedFeedbackSource(source: IPlanReviewRelatedFeedbackSource): IDisposable {
		if (this._relatedFeedbackSource) {
			throw new Error('A related feedback source is already registered');
		}
		this._relatedFeedbackSource = source;
		const listener = source.onDidChangeFeedback(() => {
			for (const planUri of this._registrations.keys()) {
				this._onDidChangeFeedback.fire(planUri);
			}
		});
		this._updateAllRelatedFeedbackScopes();
		return toDisposable(() => {
			if (this._relatedFeedbackSource === source) {
				listener.dispose();
				this._relatedFeedbackSource = undefined;
				this._updateAllRelatedFeedbackScopes();
			}
		});
	}

	isActivePlanReview(uri: URI): boolean {
		return this._getRegistration(uri) !== undefined;
	}

	getPlanReview(uri: URI): IPlanReviewFeedbackRegistration | undefined {
		return this._getRegistration(uri)?.review;
	}

	acceptsComments(planUri: URI): boolean {
		return this.isActivePlanReview(planUri) && !this._relatedFeedbackSource;
	}

	notifyFeedbackChanged(planUri: URI): void {
		if (this.isActivePlanReview(planUri)) {
			this._onDidChangeFeedback.fire(planUri);
		}
	}

	addFeedback(planUri: URI, line: number, column: number, text: string): string {
		return this.addFeedbackForRange(planUri, {
			startLineNumber: line,
			startColumn: column,
			endLineNumber: line,
			endColumn: column,
		}, text);
	}

	addFeedbackForRange(planUri: URI, range: IRange, text: string): string {
		const registration = this._getRegistration(planUri);
		if (!registration) {
			return '';
		}

		const id = generateUuid();
		registration.feedback.items.push({
			id,
			resource: planUri,
			range,
			line: range.startLineNumber,
			column: range.startColumn,
			text,
		});
		registration.feedback.items.sort((a, b) => a.line - b.line || a.column - b.column);
		this._onDidChangeFeedback.fire(planUri);
		return id;
	}

	removeFeedback(planUri: URI, feedbackId: string): void {
		const registration = this._getRegistration(planUri);
		if (!registration) {
			return;
		}

		const idx = registration.feedback.items.findIndex(item => item.id === feedbackId);
		if (idx >= 0) {
			registration.feedback.items.splice(idx, 1);
			this._onDidChangeFeedback.fire(planUri);
			return;
		}
		if (this._getRelatedFeedback(registration).some(item => item.id === feedbackId)) {
			this._relatedFeedbackSource?.removeFeedback(registration.review.sessionResource, feedbackId);
		}
	}

	updateFeedback(planUri: URI, feedbackId: string, newText: string): void {
		const registration = this._getRegistration(planUri);
		if (!registration) {
			return;
		}

		const idx = registration.feedback.items.findIndex(item => item.id === feedbackId);
		if (idx >= 0) {
			const old = registration.feedback.items[idx];
			registration.feedback.items[idx] = { ...old, text: newText };
			this._onDidChangeFeedback.fire(planUri);
		}
	}

	getOwnFeedback(planUri: URI): readonly IPlanReviewFeedbackItem[] {
		return this._getRegistration(planUri)?.feedback.items ?? [];
	}

	getFeedback(planUri: URI): readonly IPlanReviewFeedbackItem[] {
		const registration = this._getRegistration(planUri);
		if (!registration) {
			return [];
		}
		return [...registration.feedback.items, ...this._getRelatedFeedback(registration)];
	}

	clearFeedback(planUri: URI): void {
		const registration = this._getRegistration(planUri);
		if (!registration) {
			return;
		}
		const relatedFeedback = this._getRelatedFeedback(registration);
		registration.feedback.items.length = 0;
		registration.feedback.navigationAnchor = undefined;
		for (const item of relatedFeedback) {
			this._relatedFeedbackSource?.removeFeedback(registration.review.sessionResource, item.id);
		}
		this._onDidChangeFeedback.fire(planUri);
	}

	getNextFeedback(planUri: URI, next: boolean): IPlanReviewFeedbackItem | undefined {
		const registration = this._getRegistration(planUri);
		const items = this.getFeedback(planUri);
		if (!registration || items.length === 0) {
			return undefined;
		}

		const anchorIdx = registration.feedback.navigationAnchor
			? items.findIndex(item => item.id === registration.feedback.navigationAnchor)
			: -1;

		let targetIdx: number;
		if (anchorIdx === -1) {
			targetIdx = next ? 0 : items.length - 1;
		} else {
			targetIdx = next
				? (anchorIdx + 1) % items.length
				: (anchorIdx - 1 + items.length) % items.length;
		}

		const target = items[targetIdx];
		this.setNavigationAnchor(planUri, target.id);
		if (registration.feedback.items.some(item => item.id === target.id)) {
			this._onDidRevealFeedback.fire({ resource: target.resource, feedbackId: target.id });
		} else {
			this._relatedFeedbackSource?.revealFeedback(registration.review.sessionResource, target);
		}
		return target;
	}

	getNavigationBearing(planUri: URI): { activeIdx: number; totalCount: number } {
		const registration = this._getRegistration(planUri);
		if (!registration) {
			return { activeIdx: -1, totalCount: 0 };
		}

		const items = this.getFeedback(planUri);
		const totalCount = items.length;
		if (!registration.feedback.navigationAnchor) {
			return { activeIdx: -1, totalCount };
		}

		const activeIdx = items.findIndex(item => item.id === registration.feedback.navigationAnchor);
		return { activeIdx, totalCount };
	}

	setNavigationAnchor(planUri: URI, itemId: string | undefined): void {
		const registration = this._getRegistration(planUri);
		if (registration) {
			registration.feedback.navigationAnchor = itemId;
			this._onDidChangeNavigation.fire(planUri);
		}
	}

	async submitAllFeedback(planUri: URI): Promise<boolean> {
		const registration = this._getRegistration(planUri);
		if (!registration || (this.getFeedback(planUri).length === 0 && !registration.review.hasOverallFeedback())) {
			return false;
		}

		return registration.review.submitFeedback();
	}

	submitPlanAction(planUri: URI, action: IChatPlanApprovalAction): Promise<void> {
		return this._getRegistration(planUri)?.review.submitAction(action) ?? Promise.resolve();
	}

	rejectPlan(planUri: URI): Promise<void> {
		return this._getRegistration(planUri)?.review.reject() ?? Promise.resolve();
	}

	private _getRelatedFeedback(registration: IPlanReviewRegistration): readonly IPlanReviewFeedbackItem[] {
		return this._relatedFeedbackSource?.getFeedback(registration.review.sessionResource)
			.filter(item => !registration.feedback.existingCommentIds.has(item.id)) ?? [];
	}

	/** Lets the related feedback source take the comments on the plan while it has an active review. */
	private _updateRelatedFeedbackScope(planUri: URI): void {
		const key = planUri.toString();
		// Released first: a scope for the same session must not end the new one.
		this._relatedFeedbackScopes.deleteAndDispose(key);
		const active = this._getRegistration(planUri);
		if (active && this._relatedFeedbackSource) {
			this._relatedFeedbackScopes.set(key, this._relatedFeedbackSource.takeComments(planUri, active.review.sessionResource));
		}
	}

	private _updateAllRelatedFeedbackScopes(): void {
		this._relatedFeedbackScopes.clearAndDisposeAll();
		for (const planUri of this._registrations.keys()) {
			this._updateRelatedFeedbackScope(planUri);
		}
	}

	private _getRegistration(planUri: URI): IPlanReviewRegistration | undefined {
		return this._registrations.get(planUri)?.at(-1);
	}
}
