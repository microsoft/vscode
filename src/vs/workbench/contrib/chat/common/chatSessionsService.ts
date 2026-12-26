/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IStringDictionary } from '../../../../base/common/collections.js';
import { Event } from '../../../../base/common/event.js';
import { IMarkdownString } from '../../../../base/common/htmlContent.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { IObservable, IReader } from '../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { IPosition } from '../../../../editor/common/core/position.js';
import { CLOUD_SANDBOX_TASK_SCHEME, isCopilotAgentHostSessionType, isRemoteAgentHostSessionType, parseAgentHostHarness, parseRemoteAgentHostSessionTypeAuthority } from '../../../../platform/agentHost/common/agentHostSessionType.js';
import type { IAgentModelConfigurationReport } from '../../../../platform/agentHost/common/agentModelConfiguration.js';
import { createDecorator, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, LOCAL_AGENT_HOST_SCHEME_PREFIX } from '../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IChatAgentAttachmentCapabilities, IChatAgentRequest } from './participants/chatAgents.js';
import { IChatRequestVariableEntry } from './attachments/chatVariableEntries.js';
import { IChatSideChatOrigin, IChatSideChatSelection } from './chatSideChatService.js';
import { IChatEditingSession } from './editing/chatEditingService.js';
import { ChatRequestSource, IChatRequestModeInstructions, IChatRequestModel, IChatRequestVariableData, ISerializableChatModelInputState } from './model/chatModel.js';
import { IChatRequestOrigin } from './chatRequestOrigin.js';
import { IChatProgress, IChatResponseErrorDetails, IChatSendRequestOptions, IChatSessionTiming } from './chatService/chatService.js';
import { ChatAgentLocation } from './constants.js';
import { Target } from './promptSyntax/promptTypes.js';
import { localize } from '../../../../nls.js';
import type { ICanvasContext } from '../../canvases/common/canvas.js';
import type { IChatSessionHistoryStatus } from '../../../../platform/chat/common/chatSessionHistory.js';
import { IChatSessionFileChange, IChatSessionFileChange2 } from '../../../common/chatSessionFileChange.js';

export const NEW_SESSION_IN_AGENTS_WINDOW_COMMAND_ID = 'workbench.action.sessions.newChat';

export interface INewSessionInAgentsWindowOptions {
	toSide?: boolean;
	prompt?: string;
	prefillPrompt?: boolean;
	noWorkspace?: boolean;
	/** Local Agent Host provider to use for a workspace-less session instead of inheriting the active target. */
	agentHostProvider?: string;
	/** The language model a workspace-less session starts on, when its agent offers it. The session keeps its own default otherwise. */
	modelId?: string;
}

export const enum ChatSessionsExtensions {
	AsyncActivation = 'workbench.contrib.chatSessions.asyncActivation'
}

export interface IAsyncChatSessionActivationContribution {
	/** Higher priorities activate first. Defaults to 0, with registration order breaking ties. */
	readonly priority?: number;
	matchSessionType(sessionType: string): boolean;
	/** Optional owner lifetime, captured before activation; cancellation also ends provider-registration waits. */
	getActivationToken?(sessionType: string): CancellationToken;
	waitForActivation(accessor: ServicesAccessor, sessionType: string): Promise<boolean>;
}

export interface IAsyncChatSessionActivationRegistry {
	register(contribution: IAsyncChatSessionActivationContribution): IDisposable;
	getActivators(sessionType: string): readonly IAsyncChatSessionActivationContribution[];
}

class AsyncChatSessionActivationRegistry implements IAsyncChatSessionActivationRegistry {
	private readonly _contributions = new Set<IAsyncChatSessionActivationContribution>();

	register(contribution: IAsyncChatSessionActivationContribution): IDisposable {
		this._contributions.add(contribution);
		return {
			dispose: () => this._contributions.delete(contribution)
		};
	}

	getActivators(sessionType: string): readonly IAsyncChatSessionActivationContribution[] {
		return Array.from(this._contributions)
			.filter(contribution => contribution.matchSessionType(sessionType))
			.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
	}
}

Registry.add(ChatSessionsExtensions.AsyncActivation, new AsyncChatSessionActivationRegistry());

export const enum ChatSessionStatus {
	Failed = 0,
	Completed = 1,
	InProgress = 2,
	NeedsInput = 3
}

export interface IChatSessionCommandContribution {
	readonly name: string;
	readonly description: string;
	readonly when?: string;
}

export interface IChatSessionProviderOptionModelMetadata {
	readonly name: string;
	readonly id: string;
	readonly vendor?: string;
	readonly version?: string;
	readonly family?: string;
	readonly tooltip?: string;
	readonly pricing?: string;
	readonly multiplierNumeric?: number;
	readonly inputCost?: number;
	readonly outputCost?: number;
	readonly cacheCost?: number;
	readonly cacheWriteCost?: number;
	readonly longContextInputCost?: number;
	readonly longContextOutputCost?: number;
	readonly longContextCacheCost?: number;
	readonly longContextCacheWriteCost?: number;
	readonly priceCategory?: string;
	readonly promo?: {
		readonly id: string;
		readonly discountPercent: number;
		readonly endsAt?: string;
		readonly message: string;
	};
	readonly maxInputTokens?: number;
	readonly maxOutputTokens?: number;
	readonly maxContextWindowTokens?: number;
	readonly capabilities?: {
		readonly vision?: boolean;
		readonly toolCalling?: boolean;
	};
}

export interface IChatSessionProviderOptionItem {
	readonly id: string;
	readonly name: string;
	readonly description?: string;
	readonly detail?: string;
	readonly locked?: boolean;
	readonly icon?: ThemeIcon;
	readonly default?: boolean;
	readonly slashCommand?: string;
	readonly tooltip?: string;
	readonly modelMetadata?: IChatSessionProviderOptionModelMetadata;
	// [key: string]: any;
}

export interface IChatSessionProviderOptionGroupCommand {
	readonly command: string;
	readonly title: string;
	readonly tooltip?: string;
	readonly arguments?: readonly unknown[];
}

export interface IChatSessionProviderOptionGroup {
	readonly id: string;
	readonly name: string;
	readonly description?: string;
	readonly detail?: string;
	readonly selected?: IChatSessionProviderOptionItem;
	readonly items: readonly IChatSessionProviderOptionItem[];
	/**
	 * A context key expression that controls visibility of this option group picker.
	 * When specified, the picker is only visible when the expression evaluates to true.
	 * The expression can reference other option group values via `chatSessionOption.<groupId>`.
	 * Example: `"chatSessionOption.models == 'gpt-4'"`
	 */
	readonly when?: string;
	readonly icon?: ThemeIcon;
	/**
	 * Custom commands to show in the option group's picker UI.
	 * These will be shown in a separate section at the end of the picker.
	 */
	readonly commands?: readonly IChatSessionProviderOptionGroupCommand[];
	/**
	 * Optional kind hint that controls how the group is presented.
	 * - `'permissions'`: the group's items are surfaced inside the chat permission picker
	 *   instead of being rendered as a standalone picker. At most one group per provider
	 *   may use this kind; if multiple are declared, the first one (in declaration order)
	 *   wins. The group has no UI of its own — it is invisible when the permission
	 *   picker is hidden by its own `when` clauses.
	 */
	readonly kind?: 'permissions';
}

export interface IChatSessionsExtensionPoint {
	readonly type: string;
	readonly name: string;
	readonly displayName: string;
	readonly description: string;
	/** Groups session-list filters without changing this type's resource or content routing. */
	readonly sessionListGroup?: string;
	/** Hides this type from the Editor harness picker and automatic new-chat selection without affecting existing sessions. */
	// TODO: @osortega remove this hack once we have a final UI/UX for cloud sandboxes
	readonly hideFromSessionTypePicker?: boolean;
	readonly when?: string;
	readonly icon?: string | { light: string; dark: string };
	readonly order?: number;
	readonly alternativeIds?: string[];
	readonly welcomeTitle?: string;
	readonly welcomeMessage?: string;
	readonly welcomeTips?: string;
	readonly inputPlaceholder?: string;
	readonly capabilities?: IChatAgentAttachmentCapabilities;
	readonly commands?: IChatSessionCommandContribution[];
	/**
	 * Chat surfaces where this session type's agent can be selected.
	 * Defaults to the primary Chat surface.
	 */
	readonly locations?: ChatAgentLocation[];
	readonly canDelegate?: boolean;
	readonly isReadOnly?: boolean;
	/**
	 * When set, the chat session will show a filtered mode picker with custom agents
	 * that have a matching `target` property. This enables contributed chat sessions
	 * to reuse the standard agent/mode dropdown with filtered custom agents.
	 * Custom agents without a `target` property are also shown in all filtered lists
	 */
	readonly customAgentTarget?: Target;
	readonly requiresCustomModels?: boolean;
	/** Resolves the model pool for a catalog conversation without acquiring its runtime. Undefined keeps the pool unavailable. */
	readonly modelSessionType?: (resource: URI, reader?: IReader) => string | undefined;
	/**
	 * Whether this session type supports the synthetic "Auto" model fallback.
	 * Defaults to true. When false and no models are available, the picker
	 * shows a "No models available" state instead of "Auto".
	 *
	 * This is distinct from {@link requiresCustomModels}, which only controls
	 * whether the picker is filtered to the session's own model pool — a
	 * session can own a custom pool yet still support Auto (e.g. the Copilot
	 * CLI agent host).
	 */
	readonly supportsAutoModel?: boolean;
	/**
	 * Logical Agent Host provider ID for Agent Host-backed chat sessions.
	 * For example, both local `agent-host-copilotcli` and remote
	 * `remote-{authority}-copilotcli` sessions use `copilotcli`.
	 */
	readonly agentHostProviderId?: string;
	/**
	 * Whether this type needs a GitHub Copilot account and so is unusable until the user signs in. Set by
	 * Copilot-backed types (Copilot CLI / agent host, cloud agent) where BYOK isn't supported. Defaults to false, so
	 * third-party types that don't depend on Copilot stay usable while signed out.
	 *
	 * May be a function for programmatically-registered types (e.g. agent host) that derive the requirement
	 * dynamically — for instance from the agent's currently-advertised protected resources, re-evaluated whenever
	 * {@link IChatSessionAvailabilityNotifier.notifyChanged} fires. Declaratively-contributed extensions can only
	 * supply a static boolean (parsed from JSON).
	 */
	readonly requiresCopilotSignIn?: boolean | (() => boolean);
	/**
	 * Fires when a functional {@link requiresCopilotSignIn} would return a
	 * different value (e.g. an agent-host agent flipped between proxy and native).
	 * The sessions service re-fires {@link IChatSessionsService.onDidChangeAvailability}
	 * in response. Only meaningful for programmatically-registered contributions —
	 * declaratively-contributed extensions supply a static boolean and omit this.
	 */
	readonly onDidChangeRequiresCopilotSignIn?: Event<void>;
	/** Signals changes to dynamic creation availability without withdrawing the session type or its open drafts. */
	readonly onDidChangeAvailability?: Event<void>;
	/**
	 * Whether this session type can delegate to another session.
	 * Defaults to true.
	 */
	readonly supportsDelegation?: boolean;
	/**
	 * Decides whether to automatically attach instruction files to chat requests
	 * for this session type. Defaults to false when not specified.
	 */
	readonly autoAttachReferences?: boolean;
}

export interface IChatSessionItem {
	readonly resource: URI;
	readonly label: string;
	/**
	 * Child chats to present under this session. The parent remains openable as
	 * the session's routing or default chat.
	 */
	readonly children?: readonly IChatSessionItem[];
	readonly iconPath?: ThemeIcon;
	readonly badge?: string | IMarkdownString;
	readonly description?: string | IMarkdownString;
	readonly status?: ChatSessionStatus;
	readonly tooltip?: string | IMarkdownString;
	readonly timing: IChatSessionTiming;
	readonly changes?: {
		readonly files: number;
		readonly insertions: number;
		readonly deletions: number;
	} | readonly IChatSessionFileChange[] | readonly IChatSessionFileChange2[];
	readonly archived?: boolean;
	/** Whether a child chat supports archiving independently of its parent. */
	readonly canArchive?: boolean;
	/**
	 * Authoritative read state, set by controllers that own it (see
	 * {@link IChatSessionItemController.setChatSessionItemRead}). Otherwise
	 * `undefined`, and the workbench falls back to its own read tracking.
	 */
	readonly isRead?: boolean;
	readonly metadata?: IChatSessionItemMetadata;
	/**
	 * Resource identifier the item was previously known by. When set, host-stored
	 * per-resource state (archive, pin, read) recorded under that URI is adopted
	 * forward onto {@link resource} on first state read, and the legacy entry is
	 * removed. Cross-scheme migration requires the controller's explicit previous-resource mapping.
	 */
	readonly legacyResource?: URI;
}

export interface IChatSessionItemMetadata {
	//#region Changes metadata (for sessions window)
	readonly repositoryPath?: string;
	readonly workingDirectoryPath?: string;
	readonly firstCheckpointRef?: string;
	readonly lastCheckpointRef?: string;
	readonly worktreePath?: string;
	readonly uncommittedChanges?: number;
	readonly baseRefOid?: string;
	readonly headRefOid?: string;
	readonly branchName?: string;
	readonly branch?: string;
	readonly baseBranchName?: string;
	readonly baseBranch?: string;
	readonly baseBranchProtected?: boolean;
	readonly hasGitHubRemote?: boolean;
	readonly upstreamBranchName?: string;
	readonly incomingChanges?: number;
	readonly outgoingChanges?: number;
	//#endregion

	readonly [key: string]: unknown;
}

export type IChatSessionHistoryItem = {
	id?: string;
	type: 'request';
	prompt: string;
	participant: string;
	metadata?: Record<string, unknown>;
	command?: string;
	variableData?: IChatRequestVariableData;
	modelId?: string;
	modelConfiguration?: IStringDictionary<unknown>;
	timestamp?: number;
	modeInstructions?: IChatRequestModeInstructions;
	isSystemInitiated?: boolean;
	/** The feature that submitted this request on the user's behalf. */
	requestSource?: ChatRequestSource;
	artifactRequest?: IChatRequestModel['artifactRequest'];
	isHidden?: boolean;
	isRequestHidden?: boolean;
	systemInitiatedLabel?: string;
	isTerminalRequest?: boolean;
	origin?: IChatRequestOrigin;
} | {
	type: 'response';
	parts: IChatProgress[];
	participant: string;
	details?: string;
	elapsedMs?: number;
	completedAt?: number;
	/** Whether the response was cancelled rather than completed. */
	isCanceled?: boolean;
	/**
	 * Error details for a failed response. Rendered as a proper chat error
	 * (including the quota-exceeded upgrade affordance), mirroring the live
	 * agent result's `errorDetails`.
	 */
	errorDetails?: IChatResponseErrorDetails;
};

export type IChatSessionRequestHistoryItem = Extract<IChatSessionHistoryItem, { type: 'request' }>;

/** Excludes model and usage decoration when comparing recorded and live transcript content. */
export function getChatSessionHistoryContent(history: readonly IChatSessionHistoryItem[]): readonly IChatSessionHistoryItem[] {
	return history.map(item => item.type === 'request' ? { ...item, modelId: undefined } : {
		...item,
		details: undefined,
		parts: item.parts.filter(part => part.kind !== 'usage' && part.kind !== 'autoModeResolution'),
	});
}

export interface IChatSessionServerRequest {
	readonly metadata?: Record<string, unknown>;
	/**
	 * Identifier of the backing provider turn.
	 */
	readonly id: string;
	readonly prompt: string;
	readonly variableData?: IChatRequestVariableData;
	readonly modelId?: string;
	readonly modelConfiguration?: IStringDictionary<unknown>;
	readonly timestamp?: number;
	readonly isSystemInitiated?: boolean;
	/** The feature that submitted this request on the user's behalf. */
	readonly requestSource?: ChatRequestSource;
	readonly artifactRequest?: IChatRequestModel['artifactRequest'];
	readonly isHidden?: boolean;
	readonly isRequestHidden?: boolean;
	readonly systemInitiatedLabel?: string;
	readonly isTerminalRequest?: boolean;
	/** Reopen the existing request with this id instead of adding another request. */
	readonly resume?: boolean;
	/** An earlier request that the provider removed and this request replaces; it is removed when this request is added. */
	readonly replacesRequestId?: string;
	readonly origin?: IChatRequestOrigin;
}

/**
 * Whether `text` runs as a terminal command for the given command `prefix`
 * (e.g. `!`) — it starts with the prefix and has a non-empty command after it.
 * Mirrors the agent host's bang parser, where a lone `!` (or `!` followed only
 * by whitespace) is forwarded to the agent rather than executed.
 */
export function isTerminalCommandPrompt(text: string, prefix: string | undefined): boolean {
	return !!prefix && text.startsWith(prefix) && text.slice(prefix.length).trim().length > 0;
}

/**
 * A set of well-known session types
 */
export namespace SessionType {
	export const CopilotCLI = 'copilotcli';
	export const CopilotCloud = 'copilot-cloud-agent';
	/** Core-owned conversations for existing GitHub automation tasks opened from History. */
	export const CloudAutomationRun = 'cloud-automation-run';
	/** Cloud sessions created in a new sandbox; replaces {@link CopilotCloud} in the picker while registered. */
	export const CloudSandbox = 'cloud-sandbox';
	export const Local = 'local';
	export const Codex = 'openai-codex';
	export const Growth = 'copilot-growth';
	export const AgentHostCopilot = 'agent-host-copilotcli';
	export const AgentHostClaude = 'agent-host-claude';
	export const AgentHostCodex = 'agent-host-codex';
}

/**
 * Returns whether the given session type is a local agent host target.
 */
export function isLocalAgentHostTarget(target: string): boolean {
	return target === SessionType.AgentHostCopilot ||
		target.startsWith(LOCAL_AGENT_HOST_SCHEME_PREFIX);
}

/**
 * Returns whether the given session type is a remote agent host target.
 *
 * Note: The `remote-` prefix convention is established by
 * `RemoteAgentHostContribution` which generates session types as
 * `remote-{sanitizedAddress}-{provider}`. If future remote providers that
 * are NOT agent hosts need a different prefix, this function must be updated.
 */
export function isRemoteAgentHostTarget(target: string): boolean {
	return isRemoteAgentHostSessionType(target);
}

/**
 * Returns whether the given session type is an agent host target.
 * Matches the local agent host (`agent-host-*`) and remote agent hosts (`remote-*`).
 */
export function isAgentHostTarget(target: string): boolean {
	return target === CLOUD_SANDBOX_TASK_SCHEME || isLocalAgentHostTarget(target) || isRemoteAgentHostTarget(target);
}

export function isAgentHostSessionResource(resource: URI): boolean {
	return isAgentHostTarget(resource.scheme);
}

/**
 * The connection authority of the agent host that runs a Copilot agent-host session on another machine: a remote
 * agent host, or the window's own agent host in a remote editor window. `undefined` for a session that runs on this
 * machine or isn't a Copilot agent-host session, and for a cloud sandbox task, which connects through a relay.
 */
export function getRemoteCopilotAgentHostAuthority(sessionType: string | undefined, remoteAuthority: string | undefined): string | undefined {
	if (!sessionType || sessionType === CLOUD_SANDBOX_TASK_SCHEME || !isCopilotAgentHostSessionType(sessionType)) {
		return undefined;
	}
	if (isRemoteAgentHostSessionType(sessionType)) {
		const provider = parseAgentHostHarness(sessionType);
		return provider && parseRemoteAgentHostSessionTypeAuthority(sessionType, provider);
	}
	return remoteAuthority ? AMBIENT_AGENT_HOST_AUTHORITY : undefined;
}

/**
 * Returns why models cannot be added for the given chat session type (harness), or `undefined` when they can.
 * Added models are extension-provided BYOK models, which a remotely running Copilot agent host reaches only when it
 * calls their endpoints directly. `canServe` says whether the agent host with a connection authority would do so.
 */
export function getAddModelsUnavailableReason(sessionType: string | undefined, remoteAuthority: string | undefined, canServe: (authority: string) => boolean): string | undefined {
	// A cloud sandbox task connects through a relay, which is never given keys.
	if (sessionType !== CLOUD_SANDBOX_TASK_SCHEME) {
		const authority = getRemoteCopilotAgentHostAuthority(sessionType, remoteAuthority);
		if (authority === undefined || canServe(authority)) {
			return undefined;
		}
	}
	return localize('chat.addModels.remoteCopilotUnsupported', "BYOK models aren't supported in remote Copilot sessions");
}

/** Returns the registered agent implementation handling the session. */
export function getAgentHostProviderForTelemetry(sessionType: string | undefined, chatSessionsService: IChatSessionsService): string | undefined {
	if (!sessionType) {
		return 'unknown';
	}
	const provider = chatSessionsService.getChatSessionContribution(sessionType)?.agentHostProviderId;
	return provider !== undefined ? provider || 'unknown' : (isAgentHostTarget(sessionType) ? 'unknown' : undefined);
}

/**
 * The session type used for local agent chat sessions.
 */
export const localChatSessionType = SessionType.Local;

/**
 * Provider-neutral intent for the first user message in a forked session.
 *
 * The session provider translates this into its own transport message only
 * after it has performed its normal client-side message preparation.
 */
export interface IChatSessionInitialMessage {
	readonly text: string;
	/**
	 * The original input offset at which {@link text} starts. Providers use it
	 * solely to rebase attachment text-reference ranges after a command prefix
	 * has been removed; it never changes resource-selection coordinates.
	 */
	readonly textOffset?: number;
	/**
	 * Context captured from the source composer before navigation or reset.
	 * Model and agent selection deliberately do not live here: providers inherit
	 * those from the source conversation's actual turns.
	 */
	readonly requestOptions?: Pick<IChatSendRequestOptions, 'attachedContext' | 'resolvedVariables'>;
}

/**
 * Returns the composer variables that belong to an initial fork message.
 * Text references are rebased after the fork command prefix is removed; resource
 * selections have no text coordinate and are retained.
 */
export function getChatSessionInitialMessageVariables(intent: IChatSessionInitialMessage): IChatRequestVariableEntry[] {
	const entries = [...(intent.requestOptions?.attachedContext ?? []), ...(intent.requestOptions?.resolvedVariables ?? [])];
	const seenEntryIds = new Set<string>();
	const variables = entries.filter(entry => {
		if (seenEntryIds.has(entry.id)) {
			return false;
		}
		seenEntryIds.add(entry.id);
		return true;
	});
	const offset = intent.textOffset ?? 0;
	if (offset === 0) {
		return variables;
	}
	return variables.map(variable => {
		const range = variable.range;
		// A reference wholly in the removed command prefix has no equivalent
		// position in the prompt. Keep its resource/selection attachment, but
		// omit the textual reference rather than emitting invalid offsets.
		if (!range || range.start < offset || range.endExclusive > offset + intent.text.length) {
			return range ? { ...variable, range: undefined } : variable;
		}
		return {
			...variable,
			range: {
				start: range.start - offset,
				endExclusive: range.endExclusive - offset,
			},
		};
	});
}

export interface IChatSessionForkOptions {
	readonly title?: string;
	readonly initialMessage?: IChatSessionInitialMessage;
	/**
	 * Exact last source turn to include, overriding the request-item's exclusive boundary.
	 * An active request resolves to the last completed turn; other explicit selections must be preserved.
	 */
	readonly sourceRequestId?: string;
}

/**
 * A fork with an unknown outcome and a client-selected target to inspect.
 * The initial message must never be retried automatically.
 */
export class ChatSessionForkError extends Error {
	constructor(
		readonly target: URI,
		override readonly cause: unknown,
	) {
		super(cause instanceof Error ? cause.message : String(cause));
		this.name = 'ChatSessionForkError';
	}
}

export interface IChatSession extends IDisposable {
	readonly onWillDispose: Event<void>;

	readonly sessionResource: URI;

	readonly title?: string;

	readonly history: readonly IChatSessionHistoryItem[];
	/** Requests one older page, if available. The resulting history is published through onDidChangeHistory. */
	readonly loadOlderHistory?: () => Promise<void>;
	/** The opaque cursor for the next older page, or undefined when no page is available. */
	readonly olderHistoryCursor?: IObservable<string | undefined>;
	/** The displayed history is known to be incomplete but the missing messages cannot currently be read. */
	readonly olderHistoryUnavailable?: IObservable<boolean>;
	/** Initial history loading failed; any rendered error or partial history is not an authoritative snapshot. */
	readonly historyLoadError?: {
		readonly message: string;
		/** A missing root session may be initialized only after recorded history confirms it has no conversation. */
		readonly canInitializeSession?: boolean;
	};
	/**
	 * Updated persisted transcript; applying it must preserve the draft and locally running requests.
	 * Unchanged turns must not resurrect locally removed requests.
	 */
	readonly onDidChangeHistory?: Event<readonly IChatSessionHistoryItem[]>;
	/** Updates model and usage decoration in place for otherwise unchanged turns with stable request IDs. */
	readonly preserveHistoryItemIdentity?: boolean;
	/** Once this provider reports a request ID in history, a later omission removes it, even for requests started locally. */
	readonly ownsHistoryRequestIds?: boolean;

	readonly options?: ReadonlyChatSessionOptionsMap;

	readonly progressObs?: IObservable<IChatProgress[]>;
	readonly isCompleteObs?: IObservable<boolean>;
	/** Active shells across all turns, or undefined when the provider does not report them. */
	readonly backgroundShellCount?: IObservable<number | undefined>;
	readonly isReadOnly?: IObservable<boolean>;
	/** Temporarily prevents sending while keeping the draft visible and editable. */
	readonly isInputBlocked?: IObservable<boolean>;
	readonly historyStatus?: IObservable<IChatSessionHistoryStatus | undefined>;
	readonly modelConfigurationState?: IObservable<IAgentModelConfigurationReport | undefined>;
	readonly canvasContext?: IObservable<ICanvasContext | undefined>;
	/** Persisted source metadata for a side chat, including live source title updates. */
	readonly sideChatOrigin?: IObservable<IChatSideChatOrigin | undefined>;
	/** Recheck a temporary input restriction without sending a message. */
	readonly retryInput?: () => Promise<void>;
	readonly interruptActiveResponseCallback?: () => Promise<boolean>;
	/** Claims this client's tools before an approved background request is queued directly on the host. */
	prepareForClientTools?: (token: CancellationToken) => Promise<void>;

	/**
	 * Event fired when the server initiates a new request (e.g. from a consumed
	 * queued message). The consumer should create a new request+response pair in
	 * the model and prepare to receive progress via {@link progressObs}.
	 */
	readonly onDidStartServerRequest?: Event<IChatSessionServerRequest>;

	/** Draft state supplied by the provider when the workbench opens this session. */
	readonly transferredState?: IChatSessionDraftState & {
		/**
		 * The language model the transferred draft selects. Set even when
		 * {@link inputState} has no `selectedModel` because the model's metadata
		 * is not available yet (cold restore), so the restore can wait for that
		 * model instead of falling back to the request history's.
		 */
		readonly selectedModelId?: string;
		/**
		 * The configuration (e.g. thinking effort) that the transferred draft
		 * gives {@link selectedModelId}, kept for the same cold restore.
		 */
		readonly selectedModelConfiguration?: IStringDictionary<unknown>;
	};

	requestHandler?: (
		request: IChatAgentRequest,
		progress: (progress: IChatProgress[]) => void,
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		history: any[], // TODO: Nail down types
		token: CancellationToken
	) => Promise<void>;

	/**
	 * Forks the session from the given request point.
	 * @param request The request history item to fork from, or undefined to fork from the end.
	 * @param token Cancellation token.
	 * @param options Optional fork options.
	 * @returns The forked session item. The promise is rejected if forking fails.
	 */
	forkSession?: (request: IChatSessionRequestHistoryItem | undefined, token: CancellationToken, options?: IChatSessionForkOptions) => Promise<IChatSessionItem>;
	/** Creates a side chat with source context by default; set `includeSourceContext` to false for a fresh chat. */
	createSideChat?: (turnId: string, token: CancellationToken, selection?: IChatSideChatSelection, includeSourceContext?: boolean) => Promise<IChatSessionItem>;
	/**
	 * Renames the session.
	 * @param title The new title for the session.
	 * @param token Cancellation token.
	 * @returns A promise that resolves once the rename has been dispatched. The promise is rejected if renaming fails.
	 */
	renameSession?: (title: string, token: CancellationToken) => Promise<void>;
}

export interface IChatSessionDraftState {
	readonly editingSession: IChatEditingSession | undefined;
	readonly inputState: ISerializableChatModelInputState | undefined;
}

export interface IChatSessionContentProvider {
	/** Each returned session is independently disposable and must be released by its caller. */
	provideChatSessionContent(sessionResource: URI, token: CancellationToken): Promise<IChatSession>;

	/** Updates provider-owned metadata for a session. */
	updateChatSessionMetadata?(sessionResource: URI, metadata: Record<string, unknown>): void;

	/** Resolves a parsed response Markdown URI in its owning session, including file image paths, before sanitization. */
	resolveChatResponseUri?(sessionResource: URI, href: string, kind: 'link' | 'image'): string;

	/**
	 * Optional. Compute completion items for an input being composed in this
	 * session. Returning `undefined` lets the workbench fall back to its
	 * default in-process completion providers.
	 */
	provideChatInputCompletions?(sessionResource: URI, params: IChatInputCompletionsParams, token: CancellationToken): Promise<IChatInputCompletionsResult | undefined>;

	/** Optional. Asks for a suggestion for the session's input now: whether one is on offer once the request settled. */
	requestInputSuggestion?(sessionResource: URI): Promise<boolean | undefined>;

	/**
	 * Optional. Trigger characters that, when typed in the chat input,
	 * SHOULD cause the workbench to issue a `provideChatInputCompletions`
	 * request. Used to register a Monaco completion provider scoped to
	 * sessions handled by this content provider.
	 */
	provideChatInputCompletionTriggerCharacters?(): Promise<readonly string[]>;
	/** Fires when the provider's announced completion trigger characters change. */
	readonly onDidChangeChatInputCompletionTriggerCharacters?: Event<void>;
}

/**
 * Inputs for {@link IChatSessionContentProvider.provideChatInputCompletions}
 * and {@link IChatSessionsService.provideChatInputCompletions}.
 */
export interface IChatInputCompletionsParams {
	/**
	 * The complete text of the input being completed (e.g. the user message
	 * the user is currently composing).
	 */
	readonly text: string;
	/**
	 * The character offset within {@link text} at which the completion is
	 * requested, measured in UTF-16 code units. MUST satisfy
	 * `0 <= offset <= text.length`.
	 */
	readonly offset: number;
}

/**
 * A neutral completion-item shape returned by
 * {@link IChatSessionContentProvider.provideChatInputCompletions}. The
 * workbench-side completion glue maps these into Monaco completion items
 * and the corresponding chat-input attachment.
 */
export interface IChatInputCompletionItem {
	/** Text inserted into the input when this item is accepted. */
	readonly insertText: string;
	/**
	 * Optional display label shown in the completion picker. When omitted, the
	 * workbench displays {@link insertText}. Set this when the inserted text
	 * differs from the label — e.g. an action item that inserts nothing
	 * (`insertText: ''`) but should still be shown to the user.
	 */
	readonly label?: string;
	/**
	 * Half-open range `[start, end)` in the *current* input text that
	 * {@link insertText} replaces. Positions use 1-based `lineNumber` and
	 * `column` to match Monaco. When omitted, the workbench replaces the
	 * word at the cursor.
	 */
	readonly start?: IPosition;
	readonly end?: IPosition;
	/** Attachment associated with the item. */
	readonly attachment: IChatInputCompletionTextAttachment | IChatInputCompletionResourceAttachment | IChatInputCompletionCommandAttachment | IChatInputCompletionSkillAttachment | IChatInputCompletionChatAttachment;
}

/**
 * Plain text associated with a completion item.
 */
export interface IChatInputCompletionTextAttachment {
	readonly kind: 'text';
}

/**
 * Resource attachment associated with a completion item. The workbench
 * adds it to the input's variable model when the item is accepted.
 */
export interface IChatInputCompletionResourceAttachment {
	readonly kind: 'resource';
	readonly uri: URI;
	readonly displayName?: string;
	readonly isDirectory?: boolean;
	/**
	 * Implementation-defined metadata that MUST be preserved by the
	 * workbench when the accepted completion is sent back as part of a
	 * user message attachment.
	 */
	readonly _meta?: Record<string, unknown>;
}

/**
 * Command attachment associated with a completion item.
 */
export interface IChatInputCompletionCommandAttachment {
	readonly kind: 'command';
	readonly command: string;
	readonly isSkill?: true;
	readonly description: string;
	readonly retriggerSuggestions?: true;
	readonly submitOnAccept?: true;
	/**
	 * Implementation-defined metadata that MUST be preserved by the
	 * workbench when the accepted completion is sent back as part of a
	 * user message attachment.
	 */
	readonly _meta?: Record<string, unknown>;
}

/**
 * Skill attachment associated with a completion item. The workbench
 * adds it to the input's variable model when the item is accepted.
 */
export interface IChatInputCompletionSkillAttachment {
	readonly kind: 'skill';
	readonly uri: URI;
	readonly displayName?: string;
	readonly description?: string;
	/**
	 * Implementation-defined metadata that MUST be preserved by the
	 * workbench when the accepted completion is sent back as part of a
	 * user message attachment.
	 */
	readonly _meta?: Record<string, unknown>;
}

/**
 * Chat attachment associated with a completion item. References another chat's
 * transcript through a fixed completed turn. The workbench adds it to the
 * input's variable model when the item is accepted so it round-trips back to
 * the provider as a chat attachment on the outgoing user message.
 */
export interface IChatInputCompletionChatAttachment {
	readonly kind: 'chat';
	/**
	 * The opaque **backend** chat URI of the referenced chat — the exact value
	 * carried on `MessageChatAttachment.resource`. The workbench stores it
	 * verbatim on the accepted reference entry (`value`) and round-trips it back
	 * on send; it never parses or constructs it.
	 */
	readonly uri: URI;
	/**
	 * The last completed turn included in the referenced transcript, when the
	 * reference is pinned to a specific turn. Omitted for references that resolve
	 * to the referenced chat's latest completed turn at accept time (e.g. a
	 * reference produced by dragging a chat into the input).
	 */
	readonly endTurn?: string;
	/** The chat title, used as the display label. */
	readonly title: string;
	/** Display label shown in the completion picker; defaults to {@link title}. */
	readonly displayName?: string;
	/**
	 * Implementation-defined metadata that MUST be preserved by the
	 * workbench when the accepted completion is sent back as part of a
	 * user message attachment.
	 */
	readonly _meta?: Record<string, unknown>;
}

/**
 * Result of {@link IChatSessionContentProvider.provideChatInputCompletions}.
 */
export interface IChatInputCompletionsResult {
	readonly items: readonly IChatInputCompletionItem[];
}

export interface IChatNewSessionRequest {
	readonly prompt: string;
	readonly command?: string;

	readonly initialSessionOptions?: ReadonlyChatSessionOptionsMap;
	/** VS Code-specific metadata forwarded to Agent Host session creation. */
	readonly _meta?: Record<string, unknown>;
	/**
	 * Marks this session as a throwaway UI surface that must not be retained or listed.
	 */
	readonly isEphemeral?: boolean;

	/**
	 * The chat-input session resource the user was typing into when this
	 * request was issued. Set when the chat infrastructure is rewriting an
	 * untitled session URI to a real one on first send. Controllers can use
	 * this to bridge any pre-creation state they tracked under the old URI
	 * (e.g. provisional agent-host sessions) to the new resource that the
	 * controller returns.
	 */
	readonly untitledResource?: URI;
}

export interface IChatSessionItemsDelta {
	readonly addedOrUpdated?: readonly IChatSessionItem[];
	/** Sessions no longer provided by the controller. Retained content is disposed and pending resolutions are cancelled. */
	readonly removed?: readonly URI[];
}

/** Automatic refreshes may reuse fresh data instead of starting another fetch. */
export type ChatSessionRefreshReason = 'initial' | 'automatic' | 'manual';

export type ChatSessionArchiveDiscoveryState = 'idle' | 'loading' | 'loaded' | 'error';

/** Optional inventory capability, independent of the controllers created for discovered sessions. */
export interface IChatSessionItemArchiveProvider {
	/** Initial discovery state; cached results remain loaded during refreshes. */
	readonly state: IObservable<ChatSessionArchiveDiscoveryState>;
	/** Requests archived discovery while at least one archive-history surface needs it. */
	setRequested(requested: boolean): void;
}

export interface IChatSessionItemArchiveState {
	readonly available: boolean;
	readonly state: ChatSessionArchiveDiscoveryState;
}

export interface IChatSessionItemController {

	readonly onDidChangeChatSessionItems: Event<IChatSessionItemsDelta>;

	get items(): readonly IChatSessionItem[];

	refresh(token: CancellationToken, reason?: ChatSessionRefreshReason): Promise<void>;
	/** Returns a previously owned identity without resolving or connecting its execution. */
	getPreviousSessionResource?(resource: URI): URI | undefined;

	newChatSessionItem?(request: IChatNewSessionRequest, token: CancellationToken): Promise<IChatSessionItem | undefined>;

	/**
	 * Notifies the controller that a locally-created session now exists on its backend.
	 */
	notifySessionMaterialized?(resource: URI): void;

	getNewChatSessionInputState?(sessionResource: URI, token: CancellationToken): Promise<readonly IChatSessionProviderOptionGroup[] | undefined>;

	resolveChatSessionItem?(resource: URI, token: CancellationToken): Promise<IChatSessionItem | undefined>;

	/**
	 * Permanently delete the session identified by `resource`. Implementations should tear down any backend state for
	 * the session. The controller is expected to fire an `onDidChangeChatSessionItems` event with the removed resource
	 * as a result of the deletion.
	 */
	deleteChatSessionItem?(resource: URI, token: CancellationToken): Promise<void>;

	/**
	 * Set the authoritative archived state for the session identified by `resource`.
	 */
	setChatSessionItemArchived?(resource: URI, archived: boolean): void;

	/**
	 * Set the authoritative read state for the session identified by `resource`.
	 * Implementing this declares that the controller, not the workbench, owns read
	 * state — letting it be shared with other clients on the same backend. The
	 * controller reflects the new value back via {@link IChatSessionItem.isRead}.
	 */
	setChatSessionItemRead?(resource: URI, isRead: boolean): void;
}

export interface IChatSessionOptionsChangeEvent {
	readonly sessionResource: URI;
	readonly updates: ReadonlyMap<string, string | IChatSessionProviderOptionItem | undefined>;
}

export type ResolvedChatSessionsExtensionPoint = Omit<IChatSessionsExtensionPoint, 'icon'> & {
	readonly icon: ThemeIcon | URI | undefined;
};

/**
 * Session options as key-value pairs.
 *
 * Keys correspond to option group IDs (e.g., 'models', 'subagents') and values are either the selected option item IDs (string) or full option items (for locked state).
 */
export type ChatSessionOptionsMap = Map<string, string | IChatSessionProviderOptionItem>;

export namespace ChatSessionOptionsMap {
	export function fromRecord(obj: { [key: string]: string | IChatSessionProviderOptionItem }): ChatSessionOptionsMap {
		return new Map(Object.entries(obj));
	}

	export function toRecord(map: ReadonlyChatSessionOptionsMap): Record<string, string | IChatSessionProviderOptionItem> {
		const record: Record<string, string | IChatSessionProviderOptionItem> = Object.create(null);
		const entries = ensureIterable(map);
		for (const [key, value] of entries) {
			record[key] = value;
		}
		return record;
	}

	export function toStrValueArray(map: ReadonlyChatSessionOptionsMap | undefined): Array<{ optionId: string; value: string }> | undefined {
		if (!map) {
			return undefined;
		}
		const entries = ensureIterable(map);
		return Array.from(entries, ([optionId, value]) => ({ optionId, value: typeof value === 'string' ? value : value.id }));
	}

	/**
	 * Ensures the input is iterable. If a plain object is passed (e.g. due to
	 * serialization across process boundaries losing the Map prototype), it is
	 * converted to Map entries on the fly.
	 */
	function ensureIterable(map: ReadonlyChatSessionOptionsMap): Iterable<[string, string | IChatSessionProviderOptionItem]> {
		if (map instanceof Map) {
			return map;
		}
		// Fallback: treat as a plain record (e.g. from JSON deserialization)
		return Object.entries(map as unknown as Record<string, string | IChatSessionProviderOptionItem>);
	}
}

/**
 * Readonly version of {@link ChatSessionOptionsMap}
 */
export type ReadonlyChatSessionOptionsMap = ReadonlyMap<string, string | IChatSessionProviderOptionItem>;

export interface IChatSessionCustomizationItem {
	readonly label: string;
	readonly description?: string;
	readonly uri: URI;
	readonly storageLocation: number;
	readonly icon?: ThemeIcon;
}

export interface IChatSessionCustomizationItemGroup {
	readonly id: string;
	readonly items: IChatSessionCustomizationItem[];
	readonly commands?: readonly { readonly id: string; readonly title: string; readonly arguments?: readonly unknown[] }[];
	readonly itemCommands?: readonly { readonly id: string; readonly title: string; readonly arguments?: readonly unknown[] }[];
}

export interface IChatSessionCustomizationsProvider {
	readonly onDidChangeCustomizations: Event<void>;
	provideCustomizations(token: CancellationToken): Promise<IChatSessionCustomizationItemGroup[] | undefined>;
}

export interface IChatSessionCommitEvent {
	/** The original (untitled) session resource. */
	readonly original: URI;
	/** The committed (real) session resource. */
	readonly committed: URI;
}

export const IChatSessionsService = createDecorator<IChatSessionsService>('chatSessionsService');

export interface IChatSessionsService {
	readonly archivedSessionItems: IObservable<IChatSessionItemArchiveState>;
	registerChatSessionItemArchiveProvider(provider: IChatSessionItemArchiveProvider): IDisposable;
	/** Acquire while archived history is expanded or otherwise explicitly requested. */
	acquireArchivedSessionItems(): IDisposable;
	readonly _serviceBrand: undefined;

	// #region Chat session item provider support
	readonly onDidChangeItemsProviders: Event<{ readonly chatSessionType: string }>;
	readonly onDidChangeSessionItems: Event<IChatSessionItemsDelta>;

	/**
	 * Fired when an untitled session is committed (URI swapped to a real resource)
	 * after the first turn completes.
	 */
	readonly onDidCommitSession: Event<IChatSessionCommitEvent>;

	readonly onDidChangeAvailability: Event<void>;
	readonly onDidChangeInProgress: Event<void>;

	getChatSessionContribution(chatSessionType: string): ResolvedChatSessionsExtensionPoint | undefined;
	getAllChatSessionContributions(): ResolvedChatSessionsExtensionPoint[];
	/**
	 * Whether a chat session contribution with the given type (or one of its
	 * alternative ids) has been declared, regardless of whether its `when`
	 * clause currently evaluates to true. Use this to validate that a
	 * participant is declared in package.json without excluding contributions
	 * that are temporarily gated off by their `when` condition.
	 */
	isChatSessionContributionDeclared(chatSessionType: string): boolean;
	/**
	 * Reads a session's history without retaining a contributed session in the
	 * global session cache. Intended for lightweight ranking and previews.
	 */
	getChatSessionHistory(sessionResource: URI, token: CancellationToken): Promise<readonly IChatSessionHistoryItem[]>;

	/**
	 * Programmatically register a chat session contribution (for internal session types
	 * that don't go through the extension point).
	 */
	registerChatSessionContribution(contribution: IChatSessionsExtensionPoint): IDisposable;

	registerChatSessionItemController(chatSessionType: string, controller: IChatSessionItemController): IDisposable;
	getRegisteredChatSessionItemProviders(): readonly string[];
	activateChatSessionItemProvider(chatSessionType: string): Promise<void>;

	/**
	 * Get the list of current chat session items grouped by session type.
	 *
	 * @param providerTypeFilter If specified, only returns items from the given providers. If undefined, returns items from all providers.
	 * @param onError Observes provider errors without interrupting the remaining providers.
	 *
	 * @returns An async iterable that produces the list of session items for each provider. The order is not guaranteed. Some provider may take a long time to resolve.
	 */
	getChatSessionItems(providerTypeFilter: readonly string[] | undefined, token: CancellationToken, onError?: (error: unknown) => void): AsyncIterable<{ readonly chatSessionType: string; readonly items: readonly IChatSessionItem[] }>;

	/**
	 * Refreshes the controllers' session items, optionally filtered by provider type; automatic refreshes may reuse fresh data.
	 * The optional callback observes provider errors without changing failure isolation.
	 */
	refreshChatSessionItems(providerTypeFilter: readonly string[] | undefined, token: CancellationToken, onError?: (error: unknown) => void, reason?: ChatSessionRefreshReason): Promise<void>;

	/** @deprecated Use `getChatSessionItems` */
	getInProgress(): { chatSessionType: string; count: number }[];

	/**
	 * Lazily resolves a chat session item, filling in expensive details like timing, changes, and badge.
	 * Returns the resolved item, or undefined if no resolve handler is available.
	 */
	resolveChatSessionItem(chatSessionType: string, resource: URI, token: CancellationToken): Promise<IChatSessionItem | undefined>;
	/** Explicit controller-owned identity migration, independent of untrusted item metadata. */
	getPreviousChatSessionResource?(resource: URI): URI | undefined;

	/**
	 * Whether the registered item controller owns archived state for the session.
	 */
	canSetChatSessionItemArchived(sessionResource: URI): boolean;

	/**
	 * Sets archived state by delegating to the registered item controller.
	 */
	setChatSessionItemArchived(sessionResource: URI, archived: boolean): void;

	/**
	 * Whether the registered item controller owns read state for the session.
	 */
	canSetChatSessionItemRead(sessionResource: URI): boolean;

	/**
	 * Sets read state by delegating to the registered item controller.
	 */
	setChatSessionItemRead(sessionResource: URI, isRead: boolean): void;

	// #endregion

	// #region Content provider support
	/** Content-provider registrations and completion capability changes, identified by scheme. */
	readonly onDidChangeContentProviderSchemes: Event<{ readonly added: string[]; readonly removed: string[]; readonly changed?: readonly string[] }>;

	getContentProviderSchemes(): string[];

	registerChatSessionContentProvider(scheme: string, provider: IChatSessionContentProvider): IDisposable;
	canResolveChatSession(sessionType: string): Promise<boolean>;
	/** Returns a pending sandbox migration decision only for affected Copilot submissions. */
	confirmLegacySandboxMigration(sessionResource: URI): Promise<boolean> | undefined;
	getOrCreateChatSession(sessionResource: URI, token: CancellationToken): Promise<IChatSession>;
	updateChatSessionMetadata(sessionResource: URI, metadata: Record<string, unknown>): boolean;
	/** Resolves a parsed response Markdown URI through its session content provider. */
	resolveChatResponseUri(sessionResource: URI, href: string, kind: 'link' | 'image'): string;

	/**
	 * Compute completion items for an input being composed in the chat
	 * session identified by `sessionResource`. Delegates to the registered
	 * {@link IChatSessionContentProvider} for the session, if it implements
	 * {@link IChatSessionContentProvider.provideChatInputCompletions}.
	 * Returns `undefined` when no provider is available, in which case the
	 * workbench's default in-process providers should be used.
	 */
	provideChatInputCompletions(sessionResource: URI, params: IChatInputCompletionsParams, token: CancellationToken): Promise<IChatInputCompletionsResult | undefined>;

	/** Asks the session's content provider for a suggestion for its input now. `undefined` when it offers none on request. */
	requestInputSuggestion(sessionResource: URI): Promise<boolean | undefined>;

	/**
	 * Trigger characters announced by the content provider for the given
	 * session type. Used to dynamically register Monaco completion
	 * providers per content-provider scheme. Returns `undefined` when the
	 * scheme has no content provider, or `[]` when the provider does not
	 * announce any trigger characters.
	 */
	getChatInputCompletionTriggerCharacters(sessionType: string): Promise<readonly string[] | undefined>;

	getSessionOptions(sessionResource: URI): ReadonlyChatSessionOptionsMap | undefined;
	getSessionOption(sessionResource: URI, optionId: string): string | IChatSessionProviderOptionItem | undefined;
	setSessionOption(sessionResource: URI, optionId: string, value: string | IChatSessionProviderOptionItem): boolean;
	updateSessionOptions(sessionResource: URI, updates: ReadonlyChatSessionOptionsMap): boolean;

	/**
	 * Fired when options for a chat session change.
	 */
	readonly onDidChangeSessionOptions: Event<IChatSessionOptionsChangeEvent>;

	/**
	 * Get the capabilities for a specific session type
	 */
	getCapabilitiesForSessionType(chatSessionType: string): IChatAgentAttachmentCapabilities | undefined;

	/**
	 * Get the customAgentTarget for a specific session type.
	 * When the Target is not `Target.Undefined`, the mode picker should show filtered custom agents matching this target.
	 */
	getCustomAgentTargetForSessionType(chatSessionType: string): Target;

	/**
	 * Returns whether the session type requires custom models. When true, the model picker should show filtered custom models.
	 */
	requiresCustomModelsForSessionType(chatSessionType: string): boolean;

	/**
	 * Returns whether the session type supports the synthetic "Auto" model
	 * fallback. The built-in local chat always supports it; contributed session
	 * types default to `false` unless they set `supportsAutoModel`. When false
	 * and no models are available, the picker shows a "No models available"
	 * state instead of "Auto".
	 */
	supportsAutoModelForSessionType(chatSessionType: string): boolean;

	/**
	 * Whether the session type needs a Copilot account and so is unusable until the user signs in (BYOK isn't
	 * supported). A type's {@link IChatSessionsExtensionPoint.requiresCopilotSignIn} may be a static boolean or a
	 * function evaluated on demand (e.g. agent-host types derive it from the agent's currently-advertised protected
	 * resources); defaults to false so third-party types stay usable while signed out.
	 */
	requiresCopilotSignInForSessionType(chatSessionType: string): boolean;

	/**
	 * Returns whether the session type supports delegation.
	 * Defaults to true when not explicitly set.
	 */
	supportsDelegationForSessionType(chatSessionType: string): boolean;

	/**
	 * Returns whether the loaded session supports forking conversations.
	 */
	sessionSupportsFork(sessionResource: URI): boolean;

	/** Returns whether the loaded session supports side chats. */
	sessionSupportsSideChat(sessionResource: URI): boolean;

	/** Observes a loaded session's origin, including subsequent loading and disposal. */
	observeSideChatOrigin(sessionResource: URI): IObservable<IChatSideChatOrigin | undefined>;

	/** Creates a side chat with source context by default; set `includeSourceContext` to false for a fresh chat. */
	createSideChat(sessionResource: URI, turnId: string, token: CancellationToken, selection?: IChatSideChatSelection, includeSourceContext?: boolean): Promise<IChatSessionItem>;

	/**
	 * Forks a contributed chat session from the given request point.
	 * @param sessionResource The session resource to fork.
	 * @param request The request history item to fork from, or undefined to fork from the end.
	 * @param token Cancellation token.
	 * @param options Optional fork options.
	 * @returns The forked session item, or undefined if forking failed.
	 */
	forkChatSession(sessionResource: URI, request: IChatSessionRequestHistoryItem | undefined, token: CancellationToken, options?: IChatSessionForkOptions): Promise<IChatSessionItem>;

	/**
	 * Returns whether the loaded session supports renaming.
	 */
	sessionSupportsRename(sessionResource: URI): boolean;

	/**
	 * Renames a contributed chat session.
	 * @param sessionResource The session resource to rename.
	 * @param title The new title for the session.
	 * @param token Cancellation token.
	 */
	renameChatSession(sessionResource: URI, title: string, token: CancellationToken): Promise<void>;

	readonly onDidChangeOptionGroups: Event<string>;

	getOptionGroupsForSessionType(chatSessionType: string): IChatSessionProviderOptionGroup[] | undefined;
	setOptionGroupsForSessionType(chatSessionType: string, handle: number, optionGroups?: readonly IChatSessionProviderOptionGroup[]): void;

	/**
	 * Get the default options for new sessions of this type, derived from option groups'
	 * `selected` or `default` items.
	 */
	getNewChatSessionInputState(chatSessionType: string, sessionResource: URI): Promise<readonly IChatSessionProviderOptionGroup[] | undefined>;

	/**
	 * Creates a new chat session item using the controller's newChatSessionItemHandler.
	 * Returns undefined if the controller doesn't have a handler or if no controller is registered.
	 */
	createNewChatSessionItem(chatSessionType: string, request: IChatNewSessionRequest, token: CancellationToken): Promise<IChatSessionItem | undefined>;

	/**
	 * Notifies the registered controller that a locally-created session now exists on its backend.
	 */
	notifySessionMaterialized?(sessionResource: URI): void;

	/**
	 * Permanently deletes a chat session item by delegating to the registered controller's `deleteChatSessionItem`
	 * handler. Throws if the controller does not implement `deleteChatSessionItem`.
	 */
	deleteChatSessionItem(sessionResource: URI, token: CancellationToken): Promise<void>;

	/**
	 * Records the inverse `real → untitled` alias so option lookups for the real
	 * session resolve to the untitled session's entry (e.g. {@link updateSessionOptions}).
	 *
	 * Call this BEFORE the real session loads, and never remove it — the real
	 * session keeps reading its options through this alias even after the untitled
	 * model is disposed. (Only the forward mapping is cleared, via
	 * {@link clearMaterializedSessionResource}.) Publishing the forward mapping is a
	 * separate step; see {@link setMaterializedSessionResource}.
	 */
	registerSessionResourceAlias(untitledResource: URI, realResource: URI): void;

	/**
	 * Records the forward `untitled → real` mapping (read via
	 * {@link getMaterializedSessionResource}) so a late send still addressed to the
	 * untitled resource re-targets the real session. Call this only AFTER the real
	 * session has loaded.
	 *
	 * Kept separate from {@link registerSessionResourceAlias} on purpose: the
	 * inverse alias must exist BEFORE the load (for option lookups), but this
	 * forward mapping must appear only AFTER the real session exists — published
	 * earlier, a failed or still-loading session would be re-targeted before it
	 * exists (a later send would throw "Unknown session").
	 */
	setMaterializedSessionResource(untitledResource: URI, realResource: URI): void;

	/**
	 * Returns the real session resource that `untitledResource` materialized
	 * into (via {@link setMaterializedSessionResource}), or `undefined` if it has
	 * not materialized or the mapping was already cleared.
	 */
	getMaterializedSessionResource(untitledResource: URI): URI | undefined;

	/**
	 * Clears the forward `untitled → real` mapping for `sessionResource` (passed
	 * either the untitled key or the real value), so {@link getMaterializedSessionResource}
	 * stops re-targeting once the session is disposed. Does NOT remove the inverse
	 * alias, which is intentionally permanent (see {@link registerSessionResourceAlias}).
	 */
	clearMaterializedSessionResource(sessionResource: URI): void;

	/**
	 * Fires {@link onDidCommitSession} to notify listeners that an untitled
	 * session has been committed with a real resource URI.
	 */
	fireSessionCommitted(original: URI, committed: URI): void;

	// #region Customizations provider support
	readonly onDidChangeCustomizations: Event<{ readonly chatSessionType: string }>;
	registerCustomizationsProvider(chatSessionType: string, provider: IChatSessionCustomizationsProvider): IDisposable;
	hasCustomizationsProvider(chatSessionType: string): boolean;
	getCustomizations(chatSessionType: string, token: CancellationToken): Promise<IChatSessionCustomizationItemGroup[] | undefined>;
	// #endregion
}

export function isSessionInProgressStatus(state: ChatSessionStatus): boolean {
	return state === ChatSessionStatus.InProgress || state === ChatSessionStatus.NeedsInput;
}
