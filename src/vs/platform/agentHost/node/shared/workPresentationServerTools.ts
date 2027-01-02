/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import type { IAgentServerToolDefinition } from '../../common/agentServerTools.js';
import { WorkPresentationServerToolName } from '../../common/serverToolNames.js';
import { getAllWorkPresentationMedia, getWorkPresentationMediaMimeType, isLocalMediaPath, parseWorkPresentation, toWorkPresentationMediaUri, workPresentationInputSchema } from '../../common/workPresentation.js';
import type { IServerToolDisplay, IServerToolGroup } from './agentServerToolHost.js';

/** The runtime dependencies of the `present_work` tool. */
export interface IWorkPresentationToolAccessor {
	/** Whether `chat.workPresentation.enabled` is on. */
	isEnabled(): boolean;
	/** Whether a local file exists on the host, so the agent can fix a wrong path before the user sees a broken visual. */
	exists(resource: URI): Promise<boolean>;
}

export const PRESENTED_WORK_RESULT = 'Presented your work to the user. End your turn now: the user will choose one of the actions, which sends you its prompt, or reply in chat.';

const presentWorkDescription = [
	'Present finished work to the user as a short visual summary they can review and act on: the problem, what changed, before and after recordings or screenshots, diagrams, metrics, open items for the user to decide, and buttons for the next step.',
	'Use it as the last step of a task the user has to review before it continues, such as an issue fix, a feature, a performance change, or variants to choose from.',
	'Do not use it for answers to questions, progress updates, or trivial edits.',
	'Media are local files you created, referenced by absolute path; they are only shown to the user. Choosing an action sends its `prompt` to you as the user\'s next message.',
	'Call it once, at the end of your turn, and then stop. If a media file does not exist, the call fails; fix the path and call it again.',
].join(' ');

export const workPresentationServerToolDefinitions: readonly IAgentServerToolDefinition[] = [{
	name: WorkPresentationServerToolName.PresentWork,
	title: 'Present Work',
	description: presentWorkDescription,
	inputSchema: workPresentationInputSchema,
	topLevelChatOnly: true,
}];

export function createWorkPresentationServerToolGroup(accessor?: IWorkPresentationToolAccessor): IServerToolGroup {
	const isEnabled = () => accessor?.isEnabled() === true;
	return {
		definitions: workPresentationServerToolDefinitions,
		isEnabled,
		isEnabledForSession: isEnabled,
		getDisplay(toolName, args): IServerToolDisplay | undefined {
			if (toolName !== WorkPresentationServerToolName.PresentWork) {
				return undefined;
			}
			const title = (args as { title?: unknown } | undefined)?.title;
			const suffix = typeof title === 'string' && title ? `: ${title}` : '';
			return { displayName: 'Present Work', invocationMessage: `Presenting work${suffix}`, pastTenseMessage: `Presented work${suffix}` };
		},
		async execute(_stateManager, _context, toolName, rawArgs): Promise<string> {
			if (toolName !== WorkPresentationServerToolName.PresentWork) {
				throw new Error(`Unknown work presentation tool: ${toolName}`);
			}
			if (!accessor) {
				throw new Error(`${toolName} is unavailable in this host.`);
			}
			const { presentation, error } = parseWorkPresentation(JSON.stringify(rawArgs ?? {}));
			if (!presentation || getAllWorkPresentationMedia(presentation).some(media => media.checks)) {
				throw new Error(`Invalid ${toolName} input: ${error ?? 'only an app test reports checks.'}`);
			}
			const files = getAllWorkPresentationMedia(presentation).flatMap(media => media.path ? [{ type: media.type, path: media.path }] : []);
			const notLocal = files.filter(file => !isLocalMediaPath(file.path)).map(file => file.path);
			if (notLocal.length) {
				throw new Error(`Invalid ${toolName} input: media paths must be absolute local paths or file URIs: ${notLocal.join(', ')}.`);
			}
			const unsupported = files.filter(file => (file.type === 'image' || file.type === 'video') && !getWorkPresentationMediaMimeType(file.type, toWorkPresentationMediaUri(file.path))).map(file => file.path);
			if (unsupported.length) {
				throw new Error(`Invalid ${toolName} input: these media files have an unsupported format: ${unsupported.join(', ')}. Images must be PNG, JPEG, GIF, WebP or SVG, and videos MP4 or WebM. Convert them, then call ${toolName} again.`);
			}
			const paths = files.map(file => file.path);
			const missing = (await Promise.all(paths.map(async path => await accessor.exists(toWorkPresentationMediaUri(path)) ? undefined : path))).filter(path => path !== undefined);
			if (missing.length) {
				throw new Error(`Invalid ${toolName} input: these media files do not exist: ${missing.join(', ')}. Create them or fix the paths, then call ${toolName} again.`);
			}
			return PRESENTED_WORK_RESULT;
		},
	};
}
