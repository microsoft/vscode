/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { localize } from '../../../../nls.js';
import { Registry } from '../../../../platform/registry/common/platform.js';

/**
 * Settings of the Sessions list prototypes that explore ways to reduce noise in the list. Each prototype can be turned
 * on and off on its own while the window runs.
 */
export const SESSIONS_PROTOTYPE_TAGS_SETTING = 'sessions.prototype.tagsAndViews.enabled';

export const SessionsPrototypeTagsEnabled = ContextKeyExpr.equals(`config.${SESSIONS_PROTOTYPE_TAGS_SETTING}`, true);

/** Where the saved views of the tags prototype are switched: a picker in the Sessions header, or a row of tabs. */
export const SESSIONS_PROTOTYPE_TAGS_SWITCHER_SETTING = 'sessions.prototype.tagsAndViews.switcher';

/** Whether a session of the context menu has tags or a priority that an agent suggested and the user has not confirmed. */
export const SessionItemHasSuggestedTagsContext = new RawContextKey<boolean>('sessionItemHasSuggestedTags', false);

export const SESSIONS_PROTOTYPE_QUIET_LIST_SETTING = 'sessions.prototype.quietList.enabled';
export const SESSIONS_PROTOTYPE_QUIET_LIST_NEEDS_YOU_SETTING = 'sessions.prototype.quietList.needsYouSection';
export const SESSIONS_PROTOTYPE_QUIET_LIST_AFTER_SETTING = 'sessions.prototype.quietList.quietAfterHours';

export const SESSIONS_PROTOTYPE_AUTO_DONE_SETTING = 'sessions.prototype.autoDone.enabled';
export const SESSIONS_PROTOTYPE_AUTO_DONE_IDLE_DAYS_SETTING = 'sessions.prototype.autoDone.idleDays';
export const SESSIONS_PROTOTYPE_AUTO_DONE_MOCK_ONLY_SETTING = 'sessions.prototype.autoDone.mockSessionsOnly';

export const SessionsPrototypeAutoDoneEnabled = ContextKeyExpr.equals(`config.${SESSIONS_PROTOTYPE_AUTO_DONE_SETTING}`, true);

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
		[SESSIONS_PROTOTYPE_TAGS_SWITCHER_SETTING]: {
			type: 'string',
			enum: ['header', 'tabs'],
			enumDescriptions: [
				localize('sessionsPrototype.tags.switcher.header', "The Sessions header names the view and switches it, adding no row."),
				localize('sessionsPrototype.tags.switcher.tabs', "A row of tabs above the list shows every view."),
			],
			default: 'header',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('sessionsPrototype.tags.switcher', "Prototype: where `#{0}#` switches saved views.", SESSIONS_PROTOTYPE_TAGS_SETTING),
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
		[SESSIONS_PROTOTYPE_AUTO_DONE_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('sessionsPrototype.autoDone', "Prototype: move finished sessions to Done on their own, when the window opens, when you return after a while away, or with **Move Finished Sessions to Done**. A session is done when its pull request merged or closed, when you read a quick chat a day ago, or when you read it `#{0}#` days ago and it has no changes; its agent can declare its own condition instead. Sessions that need you, work, or have an open pull request never move, and inactivity never moves a pinned or P0 to P1 session. A receipt lets you review and undo each run.", SESSIONS_PROTOTYPE_AUTO_DONE_IDLE_DAYS_SETTING),
		},
		[SESSIONS_PROTOTYPE_AUTO_DONE_IDLE_DAYS_SETTING]: {
			type: 'number',
			default: 3,
			minimum: 1,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('sessionsPrototype.autoDone.idleDays', "Prototype: how many days after you read a finished session without changes `#{0}#` moves it to Done.", SESSIONS_PROTOTYPE_AUTO_DONE_SETTING),
		},
		[SESSIONS_PROTOTYPE_AUTO_DONE_MOCK_ONLY_SETTING]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('sessionsPrototype.autoDone.mockOnly', "Prototype: whether `#{0}#` only moves the sessions of the mock sessions catalog, so trying it never archives real work.", SESSIONS_PROTOTYPE_AUTO_DONE_SETTING),
		},
	},
});
