/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { GlobalScreenCaptureImmediateAction, GlobalScreenCaptureMode } from '../../../../platform/native/common/globalScreenCapture.js';
import { AppWindowScreenshotService, IAppWindowScreenshotService } from './appWindowScreenshot.js';
import { GlobalScreenCaptureService, IGlobalScreenCaptureService } from './globalScreenCaptureService.js';

registerSingleton(IAppWindowScreenshotService, AppWindowScreenshotService, InstantiationType.Delayed);
registerSingleton(IGlobalScreenCaptureService, GlobalScreenCaptureService, InstantiationType.Delayed);

export interface IGlobalScreenCaptureCommandArgs {
	readonly mode?: GlobalScreenCaptureMode;
	readonly immediateAction?: GlobalScreenCaptureImmediateAction;
	readonly hideTriggerWindow?: boolean;
	readonly attachToChatIfOpen?: boolean;
}

function parseCommandArgs(raw: unknown): IGlobalScreenCaptureCommandArgs {
	if (!raw || typeof raw !== 'object') {
		return {};
	}
	const obj = raw as Record<string, unknown>;
	const mode: GlobalScreenCaptureMode | undefined = obj.mode === 'quick' || obj.mode === 'frame' ? obj.mode : undefined;
	const immediateAction: GlobalScreenCaptureImmediateAction | undefined = obj.immediateAction === 'screenshot' || obj.immediateAction === 'video' ? obj.immediateAction : undefined;
	const hideTriggerWindow = typeof obj.hideTriggerWindow === 'boolean' ? obj.hideTriggerWindow : undefined;
	const attachToChatIfOpen = typeof obj.attachToChatIfOpen === 'boolean' ? obj.attachToChatIfOpen : undefined;
	return { mode, immediateAction, hideTriggerWindow, attachToChatIfOpen };
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.globalScreenCapture',
			title: localize2('globalScreenCapture.takeScreenshot', "Take Screenshot"),
			category: localize2('globalScreenCapture.category', "Capture"),
			f1: true,
			metadata: {
				description: localize2('globalScreenCapture.description', "Capture a screenshot or video of any region or window on screen."),
				args: [{
					name: 'options',
					description: 'Optional capture options: { mode?: "frame" | "quick", immediateAction?: "screenshot" | "video", hideTriggerWindow?: boolean, attachToChatIfOpen?: boolean }',
					isOptional: true,
					schema: {
						type: 'object',
						properties: {
							mode: { type: 'string', enum: ['frame', 'quick'] },
							immediateAction: { type: 'string', enum: ['screenshot', 'video'] },
							hideTriggerWindow: { type: 'boolean' },
							attachToChatIfOpen: { type: 'boolean' },
						}
					}
				}]
			}
		});
	}

	async run(accessor: ServicesAccessor, rawArgs?: unknown): Promise<void> {
		const captureService = accessor.get(IGlobalScreenCaptureService);
		const args = parseCommandArgs(rawArgs);
		await captureService.captureAndDeliver(args);
	}
});
