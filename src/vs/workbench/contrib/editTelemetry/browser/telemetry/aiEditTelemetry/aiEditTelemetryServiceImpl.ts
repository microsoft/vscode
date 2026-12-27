/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { EditSuggestionId } from '../../../../../../editor/common/textModelEditSource.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { escapeModelIdForTelemetry, ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { DataChannelForwardingTelemetryService, forwardToChannelIf, isCopilotLikeExtension } from '../../../../../../platform/dataChannel/browser/forwardingTelemetryService.js';
import { IAiEditTelemetryService, IDocumentAuthorship, IEditTelemetryCodeAcceptedData, IEditTelemetryCodeRejectedData, IEditTelemetryCodeSuggestedData } from './aiEditTelemetryService.js';
import { IRandomService } from '../../randomService.js';

export class AiEditTelemetryServiceImpl extends Disposable implements IAiEditTelemetryService {
	declare readonly _serviceBrand: undefined;

	private readonly _telemetryService: ITelemetryService;

	private readonly _onDidReportDocumentAuthorship = this._register(new Emitter<IDocumentAuthorship>());
	readonly onDidReportDocumentAuthorship = this._onDidReportDocumentAuthorship.event;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IRandomService private readonly _randomService: IRandomService,
	) {
		super();
		this._telemetryService = this.instantiationService.createInstance(DataChannelForwardingTelemetryService);
	}

	reportDocumentAuthorship(authorship: IDocumentAuthorship): void {
		this._onDidReportDocumentAuthorship.fire(authorship);
	}

	public createSuggestionId(data: Omit<IEditTelemetryCodeSuggestedData, 'suggestionId'>): EditSuggestionId {
		const suggestionId = EditSuggestionId.newId(ns => this._randomService.generatePrefixedUuid(ns));
		this._telemetryService.publicLog2<{
			eventId: string | undefined;
			suggestionId: string | undefined;

			presentation: 'codeBlock' | 'highlightedEdit' | 'inlineCompletion' | 'nextEditSuggestion' | undefined;
			feature: 'sideBarChat' | 'inlineChat' | 'inlineSuggestion' | string | undefined;

			sourceExtensionId: string | undefined;
			sourceExtensionVersion: string | undefined;
			sourceProviderId: string | undefined;

			languageId: string | undefined;
			editCharsInserted: number | undefined;
			editCharsDeleted: number | undefined;
			editLinesInserted: number | undefined;
			editLinesDeleted: number | undefined;

			modeId: 'ask' | 'edit' | 'agent' | 'custom' | 'applyCodeBlock' | undefined;
			modelId: string | undefined;
			applyCodeBlockSuggestionId: string | undefined;
			sourceRequestId: string | undefined;
			isAgentHostSession: boolean | undefined;
			provider: string | undefined;
		}, {
			owner: 'hediet';
			comment: 'Reports when code from AI is suggested to the user. @sentToGitHub';

			eventId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Unique identifier for this event.' };
			suggestionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Unique identifier for this suggestion. Not always set.' };

			presentation: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'How the code suggestion is presented to the user. See #IEditTelemetryBaseData.presentation for possible values.' };
			feature: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The feature the code suggestion came from. See #IEditTelemetryBaseData.feature for possible values.' };

			sourceExtensionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The extension that provided the code suggestion, if any.' };
			sourceExtensionVersion: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The version of the extension that provided the code suggestion, if any.' };
			sourceProviderId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The provider ID of the source that provided the code suggestion, if any.' };

			languageId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The programming language of the code suggestion.' };
			editCharsInserted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of characters inserted in the edit.' };
			editCharsDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of characters deleted in the edit.' };
			editLinesInserted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of lines inserted in the edit.' };
			editLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of lines deleted in the edit.' };

			modeId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The mode. See #IEditTelemetryBaseData.modeId for possible values.' };
			modelId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The AI model used to generate the suggestion.' };
			applyCodeBlockSuggestionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'If this suggestion is for applying a suggested code block, this is the id of the suggested code block.' };
			sourceRequestId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The chat request ID that produced the suggestion, for correlating suggestions with specific requests.' };
			isAgentHostSession: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the edit was generated by an Agent Host-backed chat session.' };
			provider: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Identifies the agent implementation that produced the suggestion, such as copilotcli, claude, or codex.' };
		}>('editTelemetry.codeSuggested', {
			eventId: this._randomService.generatePrefixedUuid('evt'),
			suggestionId: suggestionId as unknown as string,
			presentation: data.presentation,
			feature: data.feature,

			sourceExtensionId: data.source?.extensionId,
			sourceExtensionVersion: data.source?.extensionVersion,
			sourceProviderId: data.source?.providerId,

			languageId: data.languageId,
			editCharsInserted: data.editDeltaInfo?.charsAdded,
			editCharsDeleted: data.editDeltaInfo?.charsRemoved,
			editLinesInserted: data.editDeltaInfo?.linesAdded,
			editLinesDeleted: data.editDeltaInfo?.linesRemoved,

			modeId: data.modeId,
			modelId: escapeModelIdForTelemetry(data.modelId),
			applyCodeBlockSuggestionId: data.applyCodeBlockSuggestionId as unknown as string,
			sourceRequestId: data.sourceRequestId,
			isAgentHostSession: data.isAgentHostSession,
			provider: data.provider || (data.isAgentHostSession ? 'unknown' : undefined),

			...forwardToChannelIf(isCopilotLikeExtension(data.source?.extensionId)),
		});

		return suggestionId;
	}

	public handleCodeAccepted(data: IEditTelemetryCodeAcceptedData): void {
		this._telemetryService.publicLog2<{
			eventId: string | undefined;
			suggestionId: string | undefined;

			presentation: 'codeBlock' | 'highlightedEdit' | 'inlineCompletion' | 'nextEditSuggestion' | undefined;
			feature: 'sideBarChat' | 'inlineChat' | 'inlineSuggestion' | string | undefined;

			sourceExtensionId: string | undefined;
			sourceExtensionVersion: string | undefined;
			sourceProviderId: string | undefined;


			languageId: string | undefined;
			editCharsInserted: number | undefined;
			editCharsDeleted: number | undefined;
			editLinesInserted: number | undefined;
			editLinesDeleted: number | undefined;

			modeId: 'ask' | 'edit' | 'agent' | 'custom' | 'applyCodeBlock' | undefined;
			modelId: string | undefined;
			applyCodeBlockSuggestionId: string | undefined;
			sourceRequestId: string | undefined;
			isAgentHostSession: boolean | undefined;

			chatSessionId: string | undefined;
			agentSessionId: string | undefined;
			provider: string | undefined;
			acceptanceMethod:
			| 'insertAtCursor'
			| 'insertInNewFile'
			| 'copyManual'
			| 'copyButton'
			| 'applyCodeBlock'
			| 'accept';
		}, {
			owner: 'hediet';
			comment: 'Reports when code from AI is accepted by the user. @sentToGitHub';

			eventId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Unique identifier for this event.' };
			suggestionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Unique identifier for this suggestion. Not always set.' };

			presentation: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'How the code suggestion is presented to the user. See #IEditTelemetryBaseData.presentation for possible values.' };
			feature: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The feature the code suggestion came from. See #IEditTelemetryBaseData.feature for possible values.' };

			sourceExtensionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The extension that provided the code suggestion, if any.' };
			sourceExtensionVersion: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The version of the extension that provided the code suggestion, if any.' };
			sourceProviderId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The provider ID of the source that provided the code suggestion, if any.' };

			languageId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The programming language of the code suggestion.' };
			editCharsInserted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of characters inserted in the edit.' };
			editCharsDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of characters deleted in the edit.' };
			editLinesInserted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of lines inserted in the edit.' };
			editLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of lines deleted in the edit.' };

			modeId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The mode. See #IEditTelemetryBaseData.modeId for possible values.' };
			modelId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The AI model used to generate the suggestion.' };

			applyCodeBlockSuggestionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'If this suggestion is for applying a suggested code block, this is the id of the suggested code block.' };
			sourceRequestId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The chat request ID that produced the edit, for correlating accepts/rejects with specific requests.' };
			isAgentHostSession: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the edit was generated by an Agent Host-backed chat session.' };
			chatSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The canonical workbench chat identifier for code-block or review actions, matching interactiveSessionProviderInvoked.chatSessionId.' };
			agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The owning Agent Host session identifier, when the chat has a resolved backend session.' };
			provider: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Identifies the agent implementation that produced the suggestion, such as copilotcli, claude, or codex.' };
			acceptanceMethod: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'How the user accepted the code suggestion. See #IEditTelemetryCodeAcceptedData.acceptanceMethod for possible values.' };
		}>('editTelemetry.codeAccepted', {
			eventId: this._randomService.generatePrefixedUuid('evt'),
			suggestionId: data.suggestionId as unknown as string,
			presentation: data.presentation,
			feature: data.feature,

			sourceExtensionId: data.source?.extensionId,
			sourceExtensionVersion: data.source?.extensionVersion,
			sourceProviderId: data.source?.providerId,

			languageId: data.languageId,
			editCharsInserted: data.editDeltaInfo?.charsAdded,
			editCharsDeleted: data.editDeltaInfo?.charsRemoved,
			editLinesInserted: data.editDeltaInfo?.linesAdded,
			editLinesDeleted: data.editDeltaInfo?.linesRemoved,

			modeId: data.modeId,
			modelId: escapeModelIdForTelemetry(data.modelId),
			applyCodeBlockSuggestionId: data.applyCodeBlockSuggestionId as unknown as string,
			sourceRequestId: data.sourceRequestId,
			isAgentHostSession: data.isAgentHostSession,
			chatSessionId: data.chatSessionId,
			agentSessionId: data.agentSessionId,
			provider: data.provider || (data.isAgentHostSession ? 'unknown' : undefined),
			acceptanceMethod: data.acceptanceMethod,

			...forwardToChannelIf(isCopilotLikeExtension(data.source?.extensionId)),
		});
	}

	public handleCodeRejected(data: IEditTelemetryCodeRejectedData): void {
		this._telemetryService.publicLog2<{
			eventId: string | undefined;
			suggestionId: string | undefined;

			presentation: 'codeBlock' | 'highlightedEdit' | 'inlineCompletion' | 'nextEditSuggestion' | undefined;
			feature: 'sideBarChat' | 'inlineChat' | 'inlineSuggestion' | string | undefined;

			sourceExtensionId: string | undefined;
			sourceExtensionVersion: string | undefined;
			sourceProviderId: string | undefined;

			languageId: string | undefined;
			editCharsInserted: number | undefined;
			editCharsDeleted: number | undefined;
			editLinesInserted: number | undefined;
			editLinesDeleted: number | undefined;

			modeId: 'ask' | 'edit' | 'agent' | 'custom' | 'applyCodeBlock' | undefined;
			modelId: string | undefined;
			applyCodeBlockSuggestionId: string | undefined;
			sourceRequestId: string | undefined;
			isAgentHostSession: boolean | undefined;

			rejectionMethod: 'reject';
			chatSessionId: string | undefined;
			agentSessionId: string | undefined;
		}, {
			owner: 'hediet';
			comment: 'Reports when code from AI is rejected by the user. @sentToGitHub';

			eventId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Unique identifier for this event.' };
			suggestionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Unique identifier for this suggestion. Not always set.' };

			presentation: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'How the code suggestion is presented to the user. See #IEditTelemetryBaseData.presentation for possible values.' };
			feature: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The feature the code suggestion came from. See #IEditTelemetryBaseData.feature for possible values.' };

			sourceExtensionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The extension that provided the code suggestion, if any.' };
			sourceExtensionVersion: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The version of the extension that provided the code suggestion, if any.' };
			sourceProviderId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The provider ID of the source that provided the code suggestion, if any.' };

			languageId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The programming language of the code suggestion.' };
			editCharsInserted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of characters inserted in the edit.' };
			editCharsDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of characters deleted in the edit.' };
			editLinesInserted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of lines inserted in the edit.' };
			editLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of lines deleted in the edit.' };

			modeId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The mode. See #IEditTelemetryBaseData.modeId for possible values.' };
			modelId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The AI model used to generate the suggestion.' };

			applyCodeBlockSuggestionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'If this suggestion is for applying a suggested code block, this is the id of the suggested code block.' };
			sourceRequestId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The chat request ID that produced the edit, for correlating accepts/rejects with specific requests.' };
			isAgentHostSession: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the edit was generated by an Agent Host-backed chat session.' };
			rejectionMethod: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'How the user rejected the code suggestion. See #IEditTelemetryCodeRejectedData.rejectionMethod for possible values.' };
			chatSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The canonical workbench chat identifier for the review action, matching interactiveSessionProviderInvoked.chatSessionId.' };
			agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The owning Agent Host session identifier, when the chat has a resolved backend session.' };
		}>('editTelemetry.codeRejected', {
			eventId: this._randomService.generatePrefixedUuid('evt'),
			suggestionId: data.suggestionId as unknown as string,
			presentation: data.presentation,
			feature: data.feature,

			sourceExtensionId: data.source?.extensionId,
			sourceExtensionVersion: data.source?.extensionVersion,
			sourceProviderId: data.source?.providerId,

			languageId: data.languageId,
			editCharsInserted: data.editDeltaInfo?.charsAdded,
			editCharsDeleted: data.editDeltaInfo?.charsRemoved,
			editLinesInserted: data.editDeltaInfo?.linesAdded,
			editLinesDeleted: data.editDeltaInfo?.linesRemoved,

			modeId: data.modeId,
			modelId: escapeModelIdForTelemetry(data.modelId),
			applyCodeBlockSuggestionId: data.applyCodeBlockSuggestionId as unknown as string,
			sourceRequestId: data.sourceRequestId,
			isAgentHostSession: data.isAgentHostSession,
			rejectionMethod: data.rejectionMethod,
			chatSessionId: data.chatSessionId,
			agentSessionId: data.agentSessionId,

			...forwardToChannelIf(isCopilotLikeExtension(data.source?.extensionId)),
		});
	}
}
