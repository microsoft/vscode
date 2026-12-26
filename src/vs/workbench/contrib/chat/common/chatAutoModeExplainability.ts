/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { safeIntl } from '../../../../base/common/date.js';
import { formatTokenCount } from '../../../../base/common/numbers.js';
import { localize } from '../../../../nls.js';
import { getReasoningEffortLabel } from '../../../../platform/agentHost/common/reasoningEffort.js';
import { IChatAutoModeResolutionPart } from './chatService/chatService.js';

/**
 * Experiment treatment that hides Auto's routing explainability: the routing row
 * disappears and the response footer reports "Auto" rather than the model the
 * router picked. The Copilot extension reads the same treatment for local
 * sessions, so one assignment moves both harnesses together.
 */
export const HIDE_AUTO_EXPLAINABILITY_TREATMENT = 'copilotchat.hideAutoExplainability';

const routingReasonSegmenter = safeIntl.Segmenter(undefined, { granularity: 'sentence' });

/**
 * The row label. Once the router has picked a model, its explanation is
 * preferred because it already names the model.
 */
export function autoModeRoutingTitle(part: IChatAutoModeResolutionPart): string {
	if (part.router) {
		if (!part.resolved) {
			return localize('modelRouter.routing', "{0} picking a model", part.router);
		}
		if (part.kept && part.effortChangedFrom) {
			return modelRouterEffortChangedTitle(part.router, part.effortChangedFrom.effort, part.effort);
		}
		// A chat saved while named routes were written as playbooks stored the name as `playbook`.
		const legacyName = (part as { readonly playbook?: unknown }).playbook;
		const routeName = part.routeName ?? (typeof legacyName === 'string' ? legacyName : undefined);
		const title = routeName
			? modelRouterNamedRouteTitle(part.router, routeName, part.resolved.name, part)
			: part.switchedFrom
				? localize('modelRouter.switched', "{0} switched from {1} to {2}", part.router, part.switchedFrom, part.resolved.name)
				: part.kept
					? localize('modelRouter.kept', "{0} stayed on {1}", part.router, part.resolved.name)
					: part.defaulted
						? localize('modelRouter.defaulted', "{0} used {1}, its fallback route", part.router, part.resolved.name)
						: localize('modelRouter.routed', "{0} picked {1}", part.router, part.resolved.name);
		const withEffort = part.effort
			? localize('modelRouter.withEffort', "{0} \u00b7 {1} effort", title, getReasoningEffortLabel(part.effort))
			: title;
		return part.contextSize
			? localize({ key: 'modelRouter.withContextSize', comment: ['{0} is a sentence about the model a router picked, {1} is a context window size such as 1M or 200K'] }, "{0} \u00b7 {1}", withEffort, formatTokenCount(part.contextSize))
			: withEffort;
	}
	if (!part.resolved) {
		return localize('autoMode.routing', "Auto routing task");
	}
	const reason = part.resolved.reason;
	if (reason !== undefined) {
		return /[^.!?]\.$/.test(reason) && [...routingReasonSegmenter.value.segment(reason)].length === 1
			? reason.slice(0, -1)
			: reason;
	}
	return part.fusion
		? localize('autoMode.fusionRoutedTo', "Copilot Fusion routed task to {0}", part.resolved.name)
		: localize('autoMode.routedTo', "Auto routed task to {0}", part.resolved.name);
}

/** The routing line for a chat that stayed on its model at another effort. A turn without an effort ran on the model's default. */
function modelRouterEffortChangedTitle(router: string, from: string | undefined, to: string | undefined): string {
	if (from && to) {
		return localize('modelRouter.effortChanged', "{0} changed effort from {1} to {2}", router, getReasoningEffortLabel(from), getReasoningEffortLabel(to));
	}
	return to
		? localize('modelRouter.effortChangedFromDefault', "{0} changed effort from the model's default to {1}", router, getReasoningEffortLabel(to))
		: localize('modelRouter.effortChangedToDefault', "{0} changed effort from {1} to the model's default", router, getReasoningEffortLabel(from ?? ''));
}

/** The routing line for a route that has a name: it names the route as well as the model it runs on. */
function modelRouterNamedRouteTitle(router: string, route: string, model: string, part: Pick<IChatAutoModeResolutionPart, 'switchedFrom' | 'kept' | 'defaulted'>): string {
	// A chat that moves to the router gets one routing line, so it has to name the route too.
	if (part.switchedFrom) {
		// Two named routes can run on the same model.
		return part.switchedFrom === model
			? localize('modelRouter.namedRouteMoved', "{0} moved to its {1} route on {2}", router, route, model)
			: localize('modelRouter.namedRouteSwitched', "{0} switched from {1} to its {2} route on {3}", router, part.switchedFrom, route, model);
	}
	if (part.kept) {
		return localize('modelRouter.namedRouteKept', "{0} stayed on its {1} route on {2}", router, route, model);
	}
	return part.defaulted
		? localize('modelRouter.namedRouteDefaulted', "{0} used its fallback route, {1}, on {2}", router, route, model)
		: localize('modelRouter.namedRouteRouted', "{0} picked its {1} route on {2}", router, route, model);
}

/** Why a host-side router made its pick, for the routing line's hover. Auto explains itself in its title. */
export function autoModeRoutingHover(part: IChatAutoModeResolutionPart): string | undefined {
	if (!part.router || !part.resolved) {
		return undefined;
	}
	return part.kept
		? localize('modelRouter.hover.kept', "The chat stays on its route while a message carries on with its earlier work.")
		: part.defaulted
			? localize('modelRouter.hover.defaulted', "No route clearly fit this request, or routing was unavailable.")
			: part.preference
				? localize('modelRouter.hover.route', "Route: {0}", part.preference)
				: undefined;
}
