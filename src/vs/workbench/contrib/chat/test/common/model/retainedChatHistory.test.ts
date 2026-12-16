/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { joinPath } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IEnvironmentService } from '../../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { IUserDataProfilesService, toUserDataProfile } from '../../../../../../platform/userDataProfile/common/userDataProfile.js';
import { ISerializableChatData } from '../../../common/model/chatModel.js';
import { decodeChatSessionData, readRetainedChatHistory } from '../../../common/model/retainedChatHistory.js';

suite('Retained chat history', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const workspaceStorageHome = URI.file('/workspaceStorage');
	const profile = toUserDataProfile('default', 'Default', URI.file('/user'), URI.file('/cache'));
	const environment = new class extends mock<IEnvironmentService>() { override workspaceStorageHome = workspaceStorageHome; };
	const profiles = new class extends mock<IUserDataProfilesService>() { override profiles = [profile]; };
	const session = (sessionId: string): ISerializableChatData => ({
		version: 3, sessionId, creationDate: 1, customTitle: undefined, requests: [], responderUsername: '', initialLocation: undefined,
	});
	const fileService = () => {
		const service = store.add(new FileService(store.add(new NullLogService())));
		store.add(service.registerProvider('file', store.add(new InMemoryFileSystemProvider())));
		return service;
	};

	test('reads JSON and operation logs through the same normalization', () => {
		const data = session('s');
		assert.deepStrictEqual([
			decodeChatSessionData(VSBuffer.fromString(JSON.stringify(data)), false).value,
			decodeChatSessionData(VSBuffer.fromString(JSON.stringify({ kind: 0, v: data }) + '\n'), true).value,
		], [JSON.parse(JSON.stringify(data)), JSON.parse(JSON.stringify(data))]);
	});

	test('scans workspaces and empty-window profiles, prefers JSONL, and reports corrupt records', async () => {
		const service = fileService();
		const first = joinPath(workspaceStorageHome, 'first', 'chatSessions');
		const second = joinPath(workspaceStorageHome, 'second', 'chatSessions');
		await service.writeFile(joinPath(first, 's.json'), VSBuffer.fromString('invalid old copy'));
		await service.writeFile(joinPath(first, 's.jsonl'), VSBuffer.fromString(JSON.stringify({ kind: 0, v: session('s') }) + '\n'));
		await service.writeFile(joinPath(second, 'broken.json'), VSBuffer.fromString('invalid'));
		await service.writeFile(joinPath(profile.globalStorageHome, 'emptyWindowChatSessions', 'e.json'), VSBuffer.fromString(JSON.stringify(session('e'))));
		const found: string[] = [];
		let errors = 0;
		for await (const data of readRetainedChatHistory(service, environment, profiles, CancellationToken.None, () => errors++)) {
			found.push(data.sessionId);
		}
		assert.deepStrictEqual({ found: found.sort(), errors }, { found: ['e', 's'], errors: 1 });
	});

	test('cancels without treating cancellation as an unreadable source', async () => {
		const service = fileService();
		const cancellation = store.add(new CancellationTokenSource());
		cancellation.cancel();
		const errors: unknown[] = [];
		await assert.rejects(async () => {
			for await (const _session of readRetainedChatHistory(service, environment, profiles, cancellation.token, error => errors.push(error))) { /* consume */ }
		}, /Canceled/);
		assert.deepStrictEqual(errors, []);
	});
});
