/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { softAssertNever } from '../../../../../base/common/assert.js';
import { isMarkdownString } from '../../../../../base/common/htmlContent.js';
import { equals as objectsEqual } from '../../../../../base/common/objects.js';
import { isEqual as _urisEqual } from '../../../../../base/common/resources.js';
import { hasKey } from '../../../../../base/common/types.js';
import { URI, UriComponents } from '../../../../../base/common/uri.js';
import { IChatRequestVariableEntry } from '../attachments/chatVariableEntries.js';
import { serializeChatRequestOrigin } from '../chatRequestOrigin.js';
import { IChatMarkdownContent, IChatMcpAuthenticationRequired, IChatMcpServersStartingSlow, IChatVoiceProgressPart, ResponseModelState } from '../chatService/chatService.js';
import { ModifiedFileEntryState } from '../editing/chatEditingService.js';
import { IParsedChatRequest } from '../requestParser/chatParserTypes.js';
import { IChatAgentEditedFileEvent, IChatDataSerializerLog, IChatModel, IChatPendingRequest, IChatProgressResponseContent, IChatRequestModel, IChatRequestVariableData, ISerializableChatData, ISerializableChatModelInputState, ISerializableChatRequestData, ISerializablePendingRequestData, SerializedChatResponsePart, serializeSendOptions } from './chatModel.js';
import * as Adapt from './objectMutationLog.js';

/**
 * ChatModel has lots of properties and lots of ways those properties can mutate.
 * The naive way to store the ChatModel is serializing it to JSON and calling it
 * a day. However, chats can get very, very long, and thus doing so is slow.
 *
 * In this file, we define a `storageSchema` that adapters from the `IChatModel`
 * into the serializable format. This schema tells us what properties in the chat
 * model correspond to the serialized properties, *and how they change*. For
 * example, `Adapt.constant(...)` defines a property that will never be checked
 * for changes after it's written, and `Adapt.primitive(...)` defines a property
 * that will be checked for changes using strict equality each time we store it.
 *
 * We can then use this to generate a log of mutations that we can append to
 * cheaply without rewriting and reserializing the entire request each time.
 */

const toJson = <T>(obj: T): T extends { toJSON?(): infer R } ? R : T => {
	const cast = obj as { toJSON?: () => T };
	// eslint-disable-next-line local/code-no-any-casts, @typescript-eslint/no-explicit-any
	return (cast && typeof cast.toJSON === 'function' ? cast.toJSON() : obj) as any;
};

type PersistedResponsePart = Exclude<IChatProgressResponseContent, IChatMcpAuthenticationRequired | IChatMcpServersStartingSlow | IChatVoiceProgressPart>;

const responsePartSchema = Adapt.v<PersistedResponsePart, SerializedChatResponsePart>(
	(obj): SerializedChatResponsePart => obj.kind === 'markdownContent' ? obj.content : toJson(obj),
	(a, b) => {
		if (isMarkdownString(a) && isMarkdownString(b)) {
			return a.value === b.value;
		}

		if (hasKey(a, { kind: true }) && hasKey(b, { kind: true })) {
			if (a.kind !== b.kind) {
				return false;
			}

			switch (a.kind) {
				case 'markdownContent':
					return a.content === (b as IChatMarkdownContent).content;

				// Dynamic types that can change after initial push need deep equality
				// Note: these are the *serialized* kind names (e.g. toolInvocationSerialized not toolInvocation)
				case 'toolInvocationSerialized':
				case 'elicitationSerialized':
				case 'progressTaskSerialized':
				case 'textEditGroup':
				case 'notebookEditGroup':
				case 'multiDiffData':
				case 'mcpServersStarting':
				case 'thinking':
				case 'planReview':
				// Flips from routing to routed once the router answers.
				case 'autoModeResolution':
					return objectsEqual(a, b);

				// Static types that won't change after being pushed can use strict equality.
				case 'clearToPreviousToolInvocation':
				case 'codeblockUri':
				case 'command':
				case 'confirmation':
				case 'extensions':
				case 'hook':
				case 'inlineReference':
				case 'markdownVuln':
				case 'progressMessage':
				case 'systemNotification':
				case 'pullRequest':
				case 'questionCarousel':
				case 'undoStop':
				case 'warning':
				case 'info':
				case 'treeData':
				case 'workspaceEdit':
				case 'externalEdit':
				case 'disabledClaudeHooks':
					return a.kind === b.kind;

				default: {
					// Hello developer! You are probably here because you added a new chat response type.
					// This logic controls when we'll update chat parts stored on disk as part of the session.
					// If it's a 'static' type that is not expected to change, add it to the 'return true'
					// block above. However it's a type that is going to change, add it to the 'objectsEqual'
					// block or make something more tailored.
					softAssertNever(a);

					return objectsEqual(a, b);
				}
			}
		}

		return false;
	}
);

const urisEqual = (a: UriComponents, b: UriComponents): boolean => {
	return _urisEqual(URI.from(a), URI.from(b));
};

const messageSchema = Adapt.object<IParsedChatRequest, IParsedChatRequest>({
	text: Adapt.v(m => m.text),
	parts: Adapt.v(m => m.parts, (a, b) => a.length === b.length && a.every((part, i) => part.text === b[i].text)),
});

const agentEditedFileEventSchema = Adapt.object<IChatAgentEditedFileEvent, IChatAgentEditedFileEvent>({
	uri: Adapt.v(e => e.uri, urisEqual),
	eventKind: Adapt.v(e => e.eventKind),
});

const chatVariableSchema = Adapt.object<IChatRequestVariableData, IChatRequestVariableData>({
	variables: Adapt.t(v => v.variables.map(IChatRequestVariableEntry.toExport), Adapt.array(Adapt.value((a, b) => a.name === b.name))),
});

function isSealed(state: ResponseModelState | undefined): boolean {
	return state === ResponseModelState.Cancelled || state === ResponseModelState.Failed || state === ResponseModelState.Complete;
}

const requestSchema = Adapt.object<IChatRequestModel, ISerializableChatRequestData>({
	// request parts
	requestId: Adapt.t(m => m.id, Adapt.key()),
	timestamp: Adapt.v(m => m.requestTimestamp),
	confirmation: Adapt.v(m => m.confirmation),
	message: Adapt.t(m => m.message, messageSchema),
	shouldBeRemovedOnSend: Adapt.v(m => m.shouldBeRemovedOnSend, objectsEqual),
	agent: Adapt.v(m => m.response?.agent, (a, b) => a?.id === b?.id),
	modelId: Adapt.v(m => m.modelId),
	modelConfiguration: Adapt.v(m => m.modelConfiguration, objectsEqual),
	agentHostMetadata: Adapt.v(m => m.agentHostMetadata, objectsEqual),
	editedFileEvents: Adapt.t(m => m.editedFileEvents, Adapt.array(agentEditedFileEventSchema)),
	variableData: Adapt.t(m => m.variableData, chatVariableSchema),
	isHidden: Adapt.v(() => undefined), // deprecated, always undefined for new data
	hiddenFromTranscript: Adapt.v(m => m.isHiddenFromTranscript),
	requestHiddenFromTranscript: Adapt.v(m => m.isRequestHiddenFromTranscript && !m.isHiddenFromTranscript ? true : undefined),
	isCanceled: Adapt.v(() => undefined), // deprecated, modelState is used instead

	response: Adapt.t(m => m.response?.entireResponse.value.filter((p): p is PersistedResponsePart => p.kind !== 'mcpAuthenticationRequired' && p.kind !== 'mcpServersStartingSlow' && p.kind !== 'voiceProgress'), Adapt.array(responsePartSchema)),
	responseId: Adapt.v(m => m.response?.id),
	responseTimestamp: Adapt.v(m => m.response?.timestamp),
	result: Adapt.v(m => m.response?.result, objectsEqual),
	responseMarkdownInfo: Adapt.v(
		m => m.response?.codeBlockInfos?.map(info => ({ suggestionId: info.suggestionId })),
		objectsEqual,
	),
	followups: Adapt.v(m => m.response?.followups, objectsEqual),
	modelState: Adapt.v(m => m.response?.stateT, objectsEqual),
	vote: Adapt.v(m => m.response?.vote),
	slashCommand: Adapt.t(m => m.response?.slashCommand, Adapt.value((a, b) => a?.name === b?.name)),
	usedContext: Adapt.v(m => m.response?.usedContext, objectsEqual),
	contentReferences: Adapt.v(m => m.response?.contentReferences, objectsEqual),
	codeCitations: Adapt.v(m => m.response?.codeCitations, objectsEqual),
	timeSpentWaiting: Adapt.v(m => m.response?.timestamp), // based on response timestamp
	completionTokens: Adapt.v(m => m.response?.completionTokenCount),
	lastCallCompletionTokens: Adapt.v(m => m.response?.usage && m.response.lastCallCompletionTokensKnown ? m.response.usage.completionTokens : undefined),
	promptTokens: Adapt.v(m => m.response?.usage?.promptTokens),
	outputBuffer: Adapt.v(m => m.response?.usage?.outputBuffer),
	promptTokenDetails: Adapt.v(m => m.response?.usage?.promptTokenDetails, objectsEqual),
	latestModelCall: Adapt.v(m => m.response?.usage?.latestModelCall, objectsEqual),
	contextUsage: Adapt.v(m => m.response?.usage?.contextUsage, objectsEqual),
	copilotCredits: Adapt.v(m => m.response?.usage?.copilotCredits),
	modelTotals: Adapt.v(m => m.response?.usage?.modelTotals, objectsEqual),
	sessionCopilotCredits: Adapt.v(m => m.response?.usage?.sessionCopilotCredits),
	sessionCopilotCreditsStatus: Adapt.v(m => m.response?.usage?.sessionCopilotCreditsStatus),
	elapsedMs: Adapt.v(m => m.response?.elapsedMs ?? (m.response?.completionTimestamp ? Math.max(0, m.response.completionTimestamp - m.response.confirmationAdjustedTimestamp.get()) : undefined)),
	modeInfo: Adapt.v(m => m.modeInfo, objectsEqual),
	isSystemInitiated: Adapt.v(m => m.isSystemInitiated),
	requestSource: Adapt.v(m => m.requestSource),
	artifactRequest: Adapt.v(m => m.artifactRequest, objectsEqual),
	systemInitiatedLabel: Adapt.v(m => m.systemInitiatedLabel),
	terminalExecutionId: Adapt.v(m => m.terminalExecutionId),
	origin: Adapt.v(m => m.origin ? serializeChatRequestOrigin(m.origin) : undefined, objectsEqual),
}, {
	sealed: o => isSealed(o.modelState?.value),
});

const inputStateSchema = Adapt.object<ISerializableChatModelInputState, ISerializableChatModelInputState>({
	attachments: Adapt.v(i => i.attachments.map(IChatRequestVariableEntry.toExport), objectsEqual),
	mode: Adapt.v(i => i.mode, (a, b) => a.id === b.id),
	selectedModel: Adapt.v(i => i.selectedModel, (a, b) => a?.identifier === b?.identifier && objectsEqual(a?.modelConfiguration, b?.modelConfiguration)),
	inputText: Adapt.v(i => i.inputText),
	selections: Adapt.v(i => i.selections, objectsEqual),
	permissionLevel: Adapt.v(i => i.permissionLevel),
	contrib: Adapt.v(i => i.contrib, objectsEqual),
});

const pendingRequestSchema = Adapt.object<IChatPendingRequest, ISerializablePendingRequestData>({
	id: Adapt.t(p => p.request.id, Adapt.key()),
	request: Adapt.t(p => p.request, requestSchema),
	kind: Adapt.v(p => p.kind),
	sendOptions: Adapt.v(p => serializeSendOptions(p.sendOptions), objectsEqual),
});

type SessionHeader = Omit<ISerializableChatData, 'requests'>;

const sessionFields: Adapt.Schema<IChatModel, SessionHeader> = {
	version: Adapt.v(() => 3),
	creationDate: Adapt.v(m => m.timestamp),
	customTitle: Adapt.v(m => m.hasCustomTitle ? m.title : undefined),
	initialLocation: Adapt.v(m => m.initialLocation),
	inputState: Adapt.t(m => m.inputModel.toJSON(), inputStateSchema),
	responderUsername: Adapt.v(m => m.responderUsername),
	sessionId: Adapt.v(m => m.sessionId),
	hasPendingEdits: Adapt.v(m => m.editingSession?.entries.get().some(e => e.state.get() === ModifiedFileEntryState.Modified)),
	repoData: Adapt.v(m => m.repoData, objectsEqual),
	pendingRequests: Adapt.t(m => m.getPendingRequests(), Adapt.array(pendingRequestSchema)),
	workingDirectory: Adapt.v(m => m.workingDirectory?.toString()),
	sessionCostInfo: Adapt.v(m => m.sessionCostInfo, objectsEqual),
};

const headerSchema = Adapt.object<IChatModel, SessionHeader>(sessionFields);
export const storageSchema = Adapt.object<IChatModel, ISerializableChatData>({
	...sessionFields,
	requests: Adapt.t(m => m.getRequests(), Adapt.array(requestSchema, (item, previous) =>
		item.id === previous.requestId && isSealed(previous.modelState?.value) && isSealed(item.response?.stateT.value))),
});

function requestBaseline(request: ISerializableChatRequestData): ISerializableChatRequestData {
	if (!isSealed(request.modelState?.value)) {
		return request;
	}

	// Only the key and terminal state participate in future diffs.
	return {
		requestId: request.requestId,
		modelState: request.modelState,
		message: '',
		variableData: { variables: [] },
		response: undefined,
	};
}

// Keep batches well below the V8 string limit and small enough to replay with Array.push(...values).
const maxBatchChars = 4 * 1024 * 1024;
const maxBatchRequests = 4096;

export class ChatSessionOperationLog extends Adapt.ObjectMutationLog<IChatModel, ISerializableChatData> implements IChatDataSerializerLog {
	constructor() {
		super(storageSchema, 1024);
	}

	protected override getDiffBaseline(value: ISerializableChatData): ISerializableChatData {
		return { ...value, requests: value.requests.map(requestBaseline) };
	}

	protected override createSnapshot(current: IChatModel): Adapt.ISnapshot<ISerializableChatData> {
		return this._snapshotRequests(headerSchema.extract(current), current.getRequests(), request => requestSchema.extract(request));
	}

	protected override serializeSnapshot(value: ISerializableChatData): Adapt.ISnapshot<ISerializableChatData> {
		return this._snapshotRequests(value, value.requests, request => request);
	}

	private _snapshotRequests<T>(header: SessionHeader, requests: readonly T[], extract: (request: T) => ISerializableChatRequestData): Adapt.ISnapshot<ISerializableChatData> {
		const extractAt = (i: number) => {
			try {
				return extract(requests[i]);
			} catch (e) {
				Adapt.rethrowWithPathSegment(e, `requests[${i}]`);
			}
		};

		// Serialize each turn before extracting the next, so completed payloads can be collected.
		const snapshot = super.serializeSnapshot({ ...header, requests: requests.length ? [extractAt(0)] : [] });
		const batch: string[] = [];
		let chars = 0;
		const flush = () => {
			snapshot.entries.push(Adapt.serializeArrayPush('requests', batch));
			batch.length = 0;
			chars = 0;
		};

		for (let i = 1; i < requests.length; i++) {
			const request = extractAt(i);
			const json = Adapt.stringifyEntryWithFallback(request);
			if (batch.length && (chars + json.length > maxBatchChars || batch.length >= maxBatchRequests)) {
				flush();
			}
			snapshot.baseline.requests.push(requestBaseline(request));
			batch.push(json);
			chars += json.length;
		}
		if (batch.length) {
			flush();
		}
		return snapshot;
	}
}
