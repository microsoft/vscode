/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ICodeSearchAuthenticationService } from '../../../../platform/remoteCodeSearch/node/codeSearchRepoAuth';
import { TestLogService } from '../../../../platform/testing/common/testLogService';
import { CodeSearchRemoteIndexState, ExternalIngestEnablement, RepoEntry } from '../../../../platform/workspaceChunkSearch/node/codeSearch/codeSearchChunkSearch';
import { CodeSearchRepoStatus } from '../../../../platform/workspaceChunkSearch/node/codeSearch/codeSearchRepo';
import { IWorkspaceChunkSearchService, WorkspaceIndexState } from '../../../../platform/workspaceChunkSearch/node/workspaceChunkSearchService';
import { mock } from '../../../../util/common/test/simpleMock';
import { Event } from '../../../../util/vs/base/common/event';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { URI } from '../../../../util/vs/base/common/uri';
import { ChatStatusWorkspaceIndexingStatus } from '../workspaceIndexingStatus';

const statusItem = vi.hoisted(() => ({ description: '', detail: '', show() { }, hide() { }, dispose() { } }));

vi.mock('vscode', async importOriginal => ({
	...await importOriginal<typeof import('vscode')>(),
	ChatHookType: undefined,
	ChatRequest: undefined,
	LanguageModelToolInformation: undefined,
	Extension: undefined,
	ChatMcpToolInvocationData: undefined,
	commands: { registerCommand: () => ({ dispose() { } }) },
	window: { createChatStatusItem: () => statusItem },
}));

describe('ChatStatusWorkspaceIndexingStatus', () => {
	let store: DisposableStore;

	beforeEach(() => {
		store = new DisposableStore();
	});

	afterEach(() => {
		store.dispose();
	});

	async function getStatus(statuses: readonly CodeSearchRepoStatus[], state?: Partial<CodeSearchRemoteIndexState>) {
		const repos = statuses.map((status, i): RepoEntry => ({ info: { rootUri: URI.file(`/repo${i}`) }, remoteInfo: undefined, status }));
		const searchService = new class extends mock<IWorkspaceChunkSearchService>() {
			override readonly onDidChangeIndexState = Event.None;
			override async getIndexState(): Promise<WorkspaceIndexState> {
				return { remoteIndexState: { status: 'loaded', repos, externalIngestEnablement: ExternalIngestEnablement.Enabled, ...state } };
			}
		}();
		store.add(new ChatStatusWorkspaceIndexingStatus(searchService, new class extends mock<ICodeSearchAuthenticationService>() { }(), new TestLogService()));
		await vi.waitFor(() => expect(statusItem.description).not.toContain('Checking...'));
		return { description: statusItem.description, detail: statusItem.detail };
	}

	it('keeps the indexed repo count when checking other repos fails', async () => {
		const { Ready, CouldNotCheckIndexStatus } = CodeSearchRepoStatus;

		expect([
			await getStatus([Ready, CouldNotCheckIndexStatus]),
			await getStatus([Ready, Ready, CouldNotCheckIndexStatus, CouldNotCheckIndexStatus]),
			await getStatus([CouldNotCheckIndexStatus]),
		]).toEqual([
			{ description: '$(warning) 1 repo with index', detail: 'Could not check 1 additional repo.' },
			{ description: '$(warning) 2 repos with indexes', detail: 'Could not check 2 additional repos.' },
			{ description: '$(error) Not available', detail: '' },
		]);
	});

	it('keeps the indexed repo count when offering to enable external ingest', async () => {
		const { Ready, NotAuthorized } = CodeSearchRepoStatus;
		const state = { externalIngestEnablement: ExternalIngestEnablement.DisabledBySetting, hasPromptedForExternalIngest: false };

		expect([
			await getStatus([Ready, NotAuthorized], state),
			await getStatus([NotAuthorized], state),
		]).toEqual([
			{ description: '$(warning) 1 repo with index', detail: expect.stringContaining('Enable external ingest?') },
			{ description: '$(warning) Disabled', detail: expect.stringContaining('Enable external ingest?') },
		]);
	});
});
