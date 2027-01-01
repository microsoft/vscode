/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The seam between shared chat code and the renderer of work presentations.
 *
 * Like native components, this module is part of every bundle that renders chat, so it only holds the
 * contract and the registration point. The part, its media and its styles are contributed by the
 * entries that render them.
 */

import { IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ChatAIDisabledSettingId } from '../../../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { WorkPresentationSettingId } from '../../../../../../platform/agentHost/common/workPresentationConfiguration.js';
import { getClosedCodeFenceInfo } from '../../../common/widget/codeFence.js';
import { WORK_PRESENTATION_LANGUAGE_ID } from '../../../../../../platform/agentHost/common/workPresentation.js';
import { EditorPool } from './chatContentCodePools.js';
import { IChatContentPartRenderContext } from './chatContentParts.js';
import { IChatNativeComponentsPart } from './chatNativeComponents.js';
import { ICodeBlockData } from './codeBlockPart.js';

/** A presentation block of a response, which shows either the presentation or its source. */
export type IChatWorkPresentationPart = IChatNativeComponentsPart;

export interface IChatWorkPresentationRenderer {
	createPart(instantiationService: IInstantiationService, data: ICodeBlockData, context: IChatContentPartRenderContext, editorPool: EditorPool, onDidChangeHeight: () => void): IChatWorkPresentationPart;
	/** Returns the text alternative of a block that renders as a presentation, or `undefined` for one that shows its source. */
	describe(source: string): string | undefined;
}

let registeredRenderer: IChatWorkPresentationRenderer | undefined;

/** Contributes the renderer. Entries that do not register one show these blocks as source. */
export function registerChatWorkPresentationRenderer(renderer: IChatWorkPresentationRenderer): IDisposable {
	registeredRenderer = renderer;
	return toDisposable(() => {
		if (registeredRenderer === renderer) {
			registeredRenderer = undefined;
		}
	});
}

/** Returns the renderer when presentations are available and enabled. A chat surface must also opt in with its `renderNativeComponents` option. */
export function getChatWorkPresentationRenderer(configurationService: IConfigurationService): IChatWorkPresentationRenderer | undefined {
	const isEnabled = configurationService.getValue<boolean>(WorkPresentationSettingId) === true
		&& configurationService.getValue<boolean>(ChatAIDisabledSettingId) !== true;
	return isEnabled ? registeredRenderer : undefined;
}

/** Whether a code block is a presentation block whose closing fence has arrived. */
export function isWorkPresentationCodeBlock(languageId: string, raw: string | undefined): boolean {
	return languageId.toLowerCase() === WORK_PRESENTATION_LANGUAGE_ID && getClosedCodeFenceInfo(raw) !== undefined;
}
