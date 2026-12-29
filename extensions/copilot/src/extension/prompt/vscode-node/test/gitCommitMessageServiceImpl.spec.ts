/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, describe, expect, test } from 'vitest';
import { mock } from '../../../../util/common/test/simpleMock';
import { Emitter, Event } from '../../../../util/vs/base/common/event';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { URI } from '../../../../util/vs/base/common/uri';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { IGitDiffService } from '../../../../platform/git/common/gitDiffService';
import { IGitExtensionService } from '../../../../platform/git/common/gitExtensionService';
import { API, Repository } from '../../../../platform/git/vscode/git';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry';
import { GitCommitMessageServiceImpl } from '../gitCommitMessageServiceImpl';

describe('GitCommitMessageServiceImpl', () => {
	const store = new DisposableStore();

	afterEach(() => store.clear());

	test('stops listening to the commits of a closed repository', () => {
		const onDidOpenRepository = store.add(new Emitter<Repository>());
		const onDidCloseRepository = store.add(new Emitter<Repository>());
		const onDidCommit = store.add(new Emitter<void>());
		const gitApi = new class extends mock<API>() {
			override readonly onDidOpenRepository = onDidOpenRepository.event;
			override readonly onDidCloseRepository = onDidCloseRepository.event;
			override readonly repositories = [];
		};
		store.add(new GitCommitMessageServiceImpl(
			new class extends mock<IGitExtensionService>() {
				override readonly onDidChange = Event.None;
				override getExtensionApi() { return gitApi; }
			},
			new class extends mock<IInstantiationService>() { },
			new class extends mock<ITelemetryService>() { },
			new class extends mock<IGitDiffService>() { },
		));
		// Like in the Git extension, each event has its own object for the same repository.
		const createRepository = () => new class extends mock<Repository>() {
			override readonly rootUri = URI.file('/repository');
			override readonly onDidCommit = onDidCommit.event;
		};

		onDidOpenRepository.fire(createRepository());
		const whileOpen = onDidCommit.hasListeners();
		onDidCloseRepository.fire(createRepository());

		expect({ whileOpen, afterClose: onDidCommit.hasListeners() }).toEqual({ whileOpen: true, afterClose: false });
	});
});
