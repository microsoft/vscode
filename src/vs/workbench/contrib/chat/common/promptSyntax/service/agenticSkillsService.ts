/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Event } from '../../../../../../base/common/event.js';
import { ResourceSet } from '../../../../../../base/common/map.js';
import { URI } from '../../../../../../base/common/uri.js';
import { createDecorator } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IBuiltinPromptPath } from './promptsService.js';

export const IAgenticSkillsService = createDecorator<IAgenticSkillsService>('agenticSkillsService');

/** The folders of the built-in skills in `vs/workbench/contrib/chat/skills`. Listed here because a browser window reads the app over HTTP, which cannot list a folder. */
export const BUILTIN_SKILL_NAMES: readonly string[] = [
	'act-on-feedback',
	'automate',
	'code-review',
	'commit',
	'create-draft-pr',
	'create-pr',
	'dev-container-handoff',
	'fix-ci',
	'generate-chat-background',
	'generate-run-commands',
	'html-preview',
	'merge',
	'present-work',
	'sync',
	'sync-upstream',
	'update-pr',
	'update-skills',
	'vscode-ui',
];

/**
 * Owns the built-in skills that ship with the app (for example `/create-pr` and `/merge`),
 * together with the user's decision to disable them.
 *
 * Agent hosts consume it in every window, and the Local harness where {@link offeredToLocalHarness}. The skills are in
 * `vs/workbench/contrib/chat/skills`. The Agents window and editor windows register the service that offers those that
 * work in the window; chat itself, which cannot depend on the sessions code that decides it, registers
 * {@link NullAgenticSkillsService}.
 */
export interface IAgenticSkillsService {
	readonly _serviceBrand: undefined;

	/**
	 * Fires when the available built-in skills or their disabled state change.
	 */
	readonly onDidChange: Event<void>;

	/**
	 * Whether the Local harness offers the built-in skills too, rather than only agent hosts. It does not in editor windows:
	 * its chats have neither the tools that some of the skills need, nor a skill tool that finds built-in skills.
	 */
	readonly offeredToLocalHarness: boolean;

	/**
	 * Returns the built-in skills that are currently available, including disabled ones.
	 */
	getSkills(token: CancellationToken): Promise<readonly IBuiltinPromptPath[]>;

	/**
	 * Whether the URI belongs to a built-in skill, whether or not that skill is currently available.
	 */
	isBuiltinSkill(uri: URI): boolean;

	/**
	 * Returns the built-in skills that the user disabled.
	 */
	getDisabledSkills(): ResourceSet;

	/**
	 * Replaces the set of disabled built-in skills.
	 */
	setDisabledSkills(uris: ResourceSet): void;
}

export class NullAgenticSkillsService implements IAgenticSkillsService {
	declare readonly _serviceBrand: undefined;
	readonly onDidChange = Event.None;
	readonly offeredToLocalHarness = false;
	async getSkills(_token: CancellationToken): Promise<readonly IBuiltinPromptPath[]> { return []; }
	isBuiltinSkill(_uri: URI): boolean { return false; }
	getDisabledSkills(): ResourceSet { return new ResourceSet(); }
	setDisabledSkills(_uris: ResourceSet): void { }
}
