/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileChangesEvent, FileChangeType, IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IChatService } from '../../../chat/common/chatService/chatService.js';
import { ISCMProvider, ISCMRepository, ISCMResource, ISCMResourceGroup, ISCMService } from '../../../scm/common/scm.js';
import { ExternalChangeObserver, TerminalAgentObserver } from '../../browser/aiToolUsageObservers.js';
import { AiTool } from '../../common/aiToolUsage.js';
import { AiToolUsagePeriod } from '../../common/aiToolUsagePeriod.js';

suite('AI Tool Usage - ExternalChangeObserver', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('counts agent bursts once source control lists them, and drops checkouts and pulls', () => runWithFakedTimers({}, async () => {
		const file = URI.file('/work/src/search.ts');
		const readme = URI.file('/work/README.md');
		const pulled = URI.file('/work/src/pulled.ts');
		const onDidFilesChange = store.add(new Emitter<FileChangesEvent>());
		const onDidChangeResources = store.add(new Emitter<void>());
		const onDidChangeFocus = store.add(new Emitter<boolean>());
		let hasFocus = false;
		const workingTree: ISCMResource[] = [];
		const provider = upcastPartial<ISCMProvider>({
			rootUri: URI.file('/work'),
			groups: [upcastPartial<ISCMResourceGroup>({ resources: workingTree })],
			onDidChangeResources: onDidChangeResources.event,
			historyProvider: constObservable(undefined),
		});
		const period = store.add(new AiToolUsagePeriod(() => Date.now(), store.add(new InMemoryStorageService())));
		store.add(new ExternalChangeObserver(
			period,
			upcastPartial<TerminalAgentObserver>({ runningTools: new Set([AiTool.ClaudeCode]) }),
			upcastPartial<IFileService>({ onDidRunOperation: Event.None, onDidFilesChange: onDidFilesChange.event }),
			upcastPartial<IWorkspaceContextService>({ isInsideWorkspace: () => true }),
			upcastPartial<ISCMService>({ repositories: [upcastPartial<ISCMRepository>({ provider })], onDidAddRepository: Event.None, onDidRemoveRepository: Event.None }),
			upcastPartial<IChatService>({ requestInProgressObs: constObservable(false) }),
			upcastPartial<IHostService>({ get hasFocus() { return hasFocus; }, onDidChangeFocus: onDidChangeFocus.event }),
		));
		const bursts: number[] = [];
		const record = async () => bursts.push((await period.read()).externalChangeBursts);
		const change = (resource: URI) => onDidFilesChange.fire(new FileChangesEvent([{ resource, type: FileChangeType.UPDATED }], false));
		const refresh = (...listed: URI[]) => {
			workingTree.splice(0, workingTree.length, ...listed.map(sourceUri => upcastPartial<ISCMResource>({ sourceUri })));
			onDidChangeResources.fire();
		};
		const focus = (focused: boolean) => {
			hasFocus = focused;
			onDidChangeFocus.fire(focused);
		};

		// An agent writes while VS Code is in the background, so git has not refreshed yet.
		change(file);
		await timeout(6000);
		await record();
		// The user focuses VS Code to review and git lists the change.
		focus(true);
		refresh(file);
		await record();
		// A checkout rewrites a file but leaves no change behind once git refreshes.
		change(readme);
		await timeout(1000);
		refresh(file);
		await timeout(6000);
		refresh(file, readme);
		await record();
		// A pull in the background changes a file that stays unchanged for git, so focusing does not list it.
		focus(false);
		change(pulled);
		await timeout(6000);
		focus(true);
		await timeout(16000);
		refresh(file, readme, pulled);
		await record();

		assert.deepStrictEqual({ bursts, evidence: (await period.read()).evidence }, {
			bursts: [0, 1, 1, 1],
			evidence: { [AiTool.ClaudeCode]: { externalChanges: 1 } },
		});
	}));
});
