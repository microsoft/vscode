/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { IEditorContribution, IEditorDecorationsCollection } from '../../../../../editor/common/editorCommon.js';
import { overviewRulerInfo } from '../../../../../editor/common/core/editorColorRegistry.js';
import { OverviewRulerLane } from '../../../../../editor/common/model.js';
import { themeColorFromId } from '../../../../../platform/theme/common/themeService.js';
import { registerColor } from '../../../../../platform/theme/common/colorRegistry.js';
import { localize } from '../../../../../nls.js';
import { URI } from '../../../../../base/common/uri.js';
import { IAgentFeedbackService } from '../agentFeedback.js';
import { AgentFeedbackState } from '../agentFeedbackModel.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { AGENTS_WINDOW_EDITOR_COMMENTS_SETTING } from '../../../comments/common/commentsConfiguration.js';

const overviewRulerAgentFeedbackForeground = registerColor(
	'editorOverviewRuler.agentFeedbackForeground',
	overviewRulerInfo,
	localize('editorOverviewRuler.agentFeedbackForeground', 'Editor overview ruler decoration color for agent feedback. This color should be opaque.')
);

export class AgentFeedbackOverviewRulerContribution extends Disposable implements IEditorContribution {

	static readonly ID = 'agentFeedback.overviewRulerContribution';

	private readonly _decorations: IEditorDecorationsCollection;
	private _renderedSessionResource: URI | undefined;

	constructor(
		private readonly _editor: ICodeEditor,
		@IAgentFeedbackService private readonly _agentFeedbackService: IAgentFeedbackService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
	) {
		super();

		this._decorations = this._editor.createDecorationsCollection();

		this._store.add(this._agentFeedbackService.onDidChangeFeedback(e => this._updateDecorations(e.sessionResource)));
		this._store.add(this._agentFeedbackService.onDidChangeFeedbackVisibility(session => this._updateDecorations(session)));
		this._store.add(this._agentFeedbackService.onDidChangeFeedbackScope(() => this._updateDecorations()));
		this._store.add(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AGENTS_WINDOW_EDITOR_COMMENTS_SETTING)) {
				this._updateDecorations();
			}
		}));
		this._store.add(this._editor.onDidChangeModel(() => this._updateDecorations()));

		this._updateDecorations();
	}

	private _updateDecorations(changedSession?: URI): void {
		const model = this._editor.getModel();
		const sessionResource = model && !this._configurationService.getValue<boolean>(AGENTS_WINDOW_EDITOR_COMMENTS_SETTING)
			? this._agentFeedbackService.getFeedbackSessionResource(model.uri)
			: undefined;

		// A file can move without a scope change, so either the rendered or the new owner can trigger the refresh.
		if (changedSession && !isEqual(changedSession, this._renderedSessionResource) && !isEqual(changedSession, sessionResource)) {
			return;
		}

		this._renderedSessionResource = sessionResource;
		if (!model || !sessionResource) {
			this._decorations.clear();
			return;
		}

		const feedbackItems = this._agentFeedbackService.getFeedback(sessionResource);
		const visibleResolvedFeedbackIds = this._agentFeedbackService.getVisibleResolvedFeedbackIds(sessionResource);

		this._decorations.set(
			feedbackItems
				.filter(item => isEqual(item.resourceUri, model.uri) && (item.state !== AgentFeedbackState.Resolved || visibleResolvedFeedbackIds.has(item.id)))
				.map(item => ({
					range: item.range,
					options: {
						description: 'agent-feedback-overview-ruler',
						overviewRuler: {
							color: themeColorFromId(overviewRulerAgentFeedbackForeground),
							position: OverviewRulerLane.Center,
						}
					}
				}))
		);
	}

	override dispose(): void {
		this._decorations.clear();
		super.dispose();
	}
}
