/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getErrorMessage } from '../../../../base/common/errors.js';
import type { IAgentCanvasInfo } from '../../common/agent.js';
import type { IAgentServerToolDefinition } from '../../common/agentServerTools.js';
import { CanvasServerToolName } from '../../common/serverToolNames.js';
import type { IServerToolDisplay, IServerToolGroup } from './agentServerToolHost.js';

/** An action of a canvas, as the model sees it. */
export interface ICanvasActionInfo {
	readonly name: string;
	readonly description: string;
	/** JSON schema of the `input` of `invoke_canvas_action` for this action. */
	readonly inputSchema: Readonly<Record<string, unknown>>;
}

/** Host services the canvas tools need. */
export interface ICanvasServerToolAccessor {
	/** Whether canvases are enabled and the host has canvas sources to serve them. */
	isEnabled(): boolean;
	/**
	 * Whether the provider of `session` has its own canvas tools, in which case the host offers none. The Copilot runtime
	 * registers `list_canvas_capabilities`, `open_canvas` and `invoke_canvas_action` itself, so a second set would collide with them.
	 */
	providesNativeCanvasTools(session: string): boolean;
	/** The canvases the host's sources declare for `chat`. Extension ids are host-qualified. */
	listCanvases(session: string, chat: string): Promise<readonly IAgentCanvasInfo[]>;
	/** The actions a canvas offers. May start the runtime that serves it, and rejects when that fails. */
	listActions(session: string, chat: string, extensionId: string, canvasId: string): Promise<readonly ICanvasActionInfo[]>;
	/** The canvases of `chat` that the host's sources have open. */
	getOpenCanvases(chat: string): readonly { readonly extensionId: string; readonly canvasId: string; readonly instanceId: string }[];
	/** Opens a canvas of `chat`, or focuses it when it is already open, and returns the id of its instance. Throws when it cannot open. */
	openCanvas(session: string, chat: string, extensionId: string, canvasId: string, input: Readonly<Record<string, unknown>> | undefined): Promise<{ readonly instanceId: string }>;
	/** Invokes an action of an open canvas of `session`. Throws when the canvas is unknown to the session or the action cannot run; a failure the action reports is a result with `isError`. */
	invokeAction(session: string, instanceId: string, action: string, input: Readonly<Record<string, unknown>> | undefined): Promise<{ readonly text: string; readonly isError: boolean }>;
}

const canvasServerToolDefinitions: readonly IAgentServerToolDefinition[] = [
	{
		name: CanvasServerToolName.ListCanvasCapabilities,
		title: 'List Canvas Capabilities',
		description: 'List the canvases that can be opened in this chat, and the canvases that are already open. A canvas is an interactive panel that the user sees beside this chat, for example a slide deck or a preview, which you can change through its actions while the user watches. For each canvas this returns what it does, the input it accepts when it opens, and its actions, each with a description and a JSON schema for its input. Call this before `open_canvas` or `invoke_canvas_action`: it is the only source of the `extensionId`, `canvasId` and action names to use, and of the `instanceId` of canvases that are open. A canvas whose actions could not be listed has an `actionsError` instead. Never changes anything.',
		inputSchema: { type: 'object', properties: {} },
		annotations: { readOnlyHint: true },
		topLevelChatOnly: true,
	},
	{
		name: CanvasServerToolName.OpenCanvas,
		title: 'Open Canvas',
		description: 'Open a canvas, an interactive panel that the user sees beside this chat, or bring it forward when it is already open. Use when the user asks for a canvas or when showing a result in one serves them better than describing it. Call `list_canvas_capabilities` first and pass the `extensionId` and `canvasId` it returns; do not guess them. `input` is the canvas\'s own input and follows the `inputSchema` that `list_canvas_capabilities` reports for it; it only applies when the canvas opens and is ignored when it is already open. The result contains the `instanceId` of the open canvas, which `invoke_canvas_action` needs.',
		inputSchema: {
			type: 'object',
			properties: {
				extensionId: { type: 'string', description: 'The `extensionId` of the canvas, as returned by `list_canvas_capabilities`.' },
				canvasId: { type: 'string', description: 'The `canvasId` of the canvas, as returned by `list_canvas_capabilities`.' },
				input: { type: 'object', description: 'Input for the canvas, following its `inputSchema`. Omit it when the canvas needs none.' },
			},
			required: ['extensionId', 'canvasId'],
		},
		annotations: { readOnlyHint: false },
		topLevelChatOnly: true,
	},
	{
		name: CanvasServerToolName.InvokeCanvasAction,
		title: 'Invoke Canvas Action',
		description: 'Run an action of a canvas that is open in this chat. Actions are how you read and change what the user sees in the canvas: the user watches the canvas update as an action runs. Call `list_canvas_capabilities` first and use only the `instanceId` of an open canvas and the action names and input schemas it lists. Returns the action\'s result as text. An action that fails returns an error with its message.',
		inputSchema: {
			type: 'object',
			properties: {
				instanceId: { type: 'string', description: 'The `instanceId` of the open canvas, from `open_canvas` or from the `open` list of `list_canvas_capabilities`.' },
				action: { type: 'string', description: 'The name of the action, as listed for the canvas by `list_canvas_capabilities`.' },
				input: { type: 'object', description: 'Input for the action, following its `inputSchema`. Omit it when the action needs none.' },
			},
			required: ['instanceId', 'action'],
		},
		annotations: { readOnlyHint: false },
		topLevelChatOnly: true,
	},
];

function readString(rawArgs: unknown, name: string): string {
	const value = typeof rawArgs === 'object' && rawArgs !== null ? (rawArgs as Record<string, unknown>)[name] : undefined;
	if (typeof value !== 'string' || !value) {
		throw new Error(`\`${name}\` is required and must be a non-empty string.`);
	}
	return value;
}

function readInput(rawArgs: unknown): Readonly<Record<string, unknown>> | undefined {
	const value = typeof rawArgs === 'object' && rawArgs !== null ? (rawArgs as Record<string, unknown>).input : undefined;
	if (value === undefined || value === null) {
		return undefined;
	}
	if (typeof value !== 'object' || Array.isArray(value)) {
		throw new Error('`input` must be an object.');
	}
	return value as Record<string, unknown>;
}

/** The server tools that let a model discover, open and act on the canvases the host serves, offered only where the provider has no such tools of its own. */
export function createCanvasServerToolGroup(accessor?: ICanvasServerToolAccessor): IServerToolGroup {
	const isEnabled = () => accessor?.isEnabled() === true;
	return {
		definitions: canvasServerToolDefinitions,
		isEnabled,
		isEnabledForSession: (_toolName, session) => isEnabled() && accessor?.providesNativeCanvasTools(session) === false,
		getDisplay(toolName, args): IServerToolDisplay | undefined {
			switch (toolName) {
				case CanvasServerToolName.ListCanvasCapabilities:
					return { displayName: 'List Canvas Capabilities', invocationMessage: 'List canvas capabilities', pastTenseMessage: 'Listed canvas capabilities' };
				case CanvasServerToolName.OpenCanvas: {
					const canvasId = typeof args === 'object' && args !== null ? (args as Record<string, unknown>).canvasId : undefined;
					const suffix = typeof canvasId === 'string' && canvasId ? ` "${canvasId}"` : '';
					return { displayName: 'Open Canvas', invocationMessage: `Open canvas${suffix}`, pastTenseMessage: `Opened canvas${suffix}` };
				}
				case CanvasServerToolName.InvokeCanvasAction: {
					const action = typeof args === 'object' && args !== null ? (args as Record<string, unknown>).action : undefined;
					const suffix = typeof action === 'string' && action ? ` "${action}"` : '';
					return { displayName: 'Invoke Canvas Action', invocationMessage: `Invoke canvas action${suffix}`, pastTenseMessage: `Invoked canvas action${suffix}` };
				}
				default:
					return undefined;
			}
		},
		async execute(_stateManager, context, toolName, rawArgs): Promise<string> {
			if (!accessor) {
				throw new Error(`${toolName} is unavailable in this host.`);
			}
			switch (toolName) {
				case CanvasServerToolName.ListCanvasCapabilities: {
					const canvases = await accessor.listCanvases(context.sessionUri, context.chatUri);
					const described = await Promise.all(canvases.map(async canvas => {
						let actions: { readonly actions: readonly ICanvasActionInfo[] } | { readonly actionsError: string };
						try {
							actions = { actions: await accessor.listActions(context.sessionUri, context.chatUri, canvas.extensionId, canvas.canvasId) };
						} catch (error) {
							actions = { actionsError: `The actions of this canvas could not be listed: ${getErrorMessage(error)}` };
						}
						return {
							extensionId: canvas.extensionId,
							canvasId: canvas.canvasId,
							name: canvas.displayName,
							description: canvas.description,
							...(canvas.inputSchema !== undefined ? { inputSchema: canvas.inputSchema } : {}),
							...actions,
						};
					}));
					return JSON.stringify({ canvases: described, open: accessor.getOpenCanvases(context.chatUri) }, undefined, 2);
				}
				case CanvasServerToolName.OpenCanvas: {
					const extensionId = readString(rawArgs, 'extensionId');
					const canvasId = readString(rawArgs, 'canvasId');
					const { instanceId } = await accessor.openCanvas(context.sessionUri, context.chatUri, extensionId, canvasId, readInput(rawArgs));
					return `Opened canvas "${canvasId}" from "${extensionId}". Its instanceId is "${instanceId}". The user now sees it beside the chat. Use \`invoke_canvas_action\` with this instanceId to read or change it.`;
				}
				case CanvasServerToolName.InvokeCanvasAction: {
					const result = await accessor.invokeAction(context.sessionUri, readString(rawArgs, 'instanceId'), readString(rawArgs, 'action'), readInput(rawArgs));
					if (result.isError) {
						throw new Error(result.text || 'The action failed.');
					}
					return result.text;
				}
				default:
					throw new Error(`Unknown canvas tool: ${toolName}`);
			}
		},
	};
}
