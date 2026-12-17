/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ITelemetryService } from '../../../platform/telemetry/common/telemetry';
import { ITestFailure, ITestProvider } from '../../../platform/testing/common/testProvider';
import { mapFindFirst } from '../../../util/vs/base/common/arraysFind';
import { Disposable, DisposableStore } from '../../../util/vs/base/common/lifecycle';
import { IExtensionContribution } from '../../common/contributions';


export class FixTestFailureContribution extends Disposable implements IExtensionContribution {
	constructor(
		@ITestProvider testProvider: ITestProvider,
		@ITelemetryService telemetryService: ITelemetryService,
	) {
		super();
		const store = this._register(new DisposableStore());
		registerTestMessageSparkles(store, telemetryService, testProvider);
	}
}

type FixCommandArgs = { message: vscode.TestMessage; test: vscode.TestItem | vscode.TestResultSnapshot; source?: 'sparkles' | 'testResultsPanel' | 'retry' };

function registerTestMessageSparkles(store: DisposableStore, telemetryService: ITelemetryService, testProvider: ITestProvider) {
	function getLastFailureForItemOrChildren(item: vscode.TestItem): ITestFailure | undefined {
		const failure = testProvider.getLastFailureFor(item);
		return failure || mapFindFirst(item.children, ([, item]) => getLastFailureForItemOrChildren(item));
	}

	store.add(vscode.commands.registerCommand('github.copilot.tests.fixTestFailure.fromInline', (item: vscode.TestItem) => {
		const failure = getLastFailureForItemOrChildren(item);
		if (failure) {
			return openFixChat({
				message: failure.task.messages[0],
				test: failure.snapshot,
				source: 'testResultsPanel',
			});
		}
		return undefined;
	}));

	store.add(vscode.commands.registerCommand('github.copilot.tests.fixTestFailure', openFixChat));

	async function openFixChat(args?: FixCommandArgs) {
		if (!args?.test) {
			return;
		}

		/* __GDPR__
		"intent.fixTestFailure.actioned" : {
			"owner": "connor4312",
			"comment": "Reports when we show a ",
			"source": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Where the action was taken" }
		}
		*/
		telemetryService.sendMSFTTelemetryEvent('intent.fixTestFailure.actioned', {
			source: args.source ?? 'testResultsPanel',
		});

		await vscode.commands.executeCommand('workbench.testing.action.fixTestFailureInChat', {
			testExtId: args.test.id,
			uri: args.test.uri,
			line: args.test.range ? args.test.range.start.line + 1 : undefined,
		});
	}
}

