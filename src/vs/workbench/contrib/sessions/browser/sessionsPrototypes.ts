/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { localize } from '../../../../nls.js';
import { Registry } from '../../../../platform/registry/common/platform.js';

/**
 * Settings of the Sessions list prototypes that explore ways to reduce noise in the list. Each prototype can be turned
 * on and off on its own while the window runs.
 */
export const SESSIONS_PROTOTYPE_TAGS_SETTING = 'sessions.prototype.tagsAndViews.enabled';

export const SessionsPrototypeTagsEnabled = ContextKeyExpr.equals(`config.${SESSIONS_PROTOTYPE_TAGS_SETTING}`, true);

export const SESSIONS_PROTOTYPE_QUIET_LIST_SETTING = 'sessions.prototype.quietList.enabled';
export const SESSIONS_PROTOTYPE_QUIET_LIST_NEEDS_YOU_SETTING = 'sessions.prototype.quietList.needsYouSection';
export const SESSIONS_PROTOTYPE_QUIET_LIST_AFTER_SETTING = 'sessions.prototype.quietList.quietAfterHours';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'sessionsPrototypes',
	title: localize('sessionsPrototypes', "Sessions List Prototypes"),
	type: 'object',
	properties: {
		[SESSIONS_PROTOTYPE_TAGS_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('sessionsPrototype.tags', "Prototype: tag sessions and give them a priority, and switch the Sessions list between saved views that filter on them, such as `priority:<=p1 #agent-host`."),
		},
		[SESSIONS_PROTOTYPE_QUIET_LIST_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('sessionsPrototype.quietList', "Prototype: instead of capping each section to its most recent sessions, fold the quiet ones at its end: finished, read and untouched for `#{0}#` hours. Sessions that need you, are pinned or have priority P0 or P1 never fold, and a folded session comes back on new activity.", SESSIONS_PROTOTYPE_QUIET_LIST_AFTER_SETTING),
		},
		[SESSIONS_PROTOTYPE_QUIET_LIST_NEEDS_YOU_SETTING]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('sessionsPrototype.quietList.needsYou', "Prototype: with `#{0}#`, list the sessions that need you (a question, a failure or an unread result) in a Needs You section above every grouping and view, each with its reason.", SESSIONS_PROTOTYPE_QUIET_LIST_SETTING),
		},
		[SESSIONS_PROTOTYPE_QUIET_LIST_AFTER_SETTING]: {
			type: 'number',
			default: 24,
			minimum: 0,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('sessionsPrototype.quietList.after', "Prototype: how many hours a finished, read session stays in view before `#{0}#` folds it.", SESSIONS_PROTOTYPE_QUIET_LIST_SETTING),
		},
	},
});
