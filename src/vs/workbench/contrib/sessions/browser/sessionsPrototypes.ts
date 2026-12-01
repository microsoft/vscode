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
	},
});
