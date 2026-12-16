/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { revive } from '../../../../../base/common/marshalling.js';
import { ResourceSet } from '../../../../../base/common/map.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileOperationResult, IFileService, IFileStat, toFileOperationResult } from '../../../../../platform/files/common/files.js';
import { IUserDataProfilesService } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { ISerializableChatData, ISerializableChatDataIn, ISerializedChatDataReference, normalizeSerializableChatData } from './chatModel.js';
import { ChatSessionOperationLog } from './chatSessionOperationLog.js';

/** Decodes the same retained formats used by ChatSessionStore without installing a live model. */
export function decodeChatSessionData(data: VSBuffer, operationLog: boolean, fallbackSessionId?: string): ISerializedChatDataReference & { value: ISerializableChatData } {
	const serializer = new ChatSessionOperationLog();
	const session: ISerializableChatDataIn = revive(operationLog ? serializer.read(data) : JSON.parse(data.toString()));
	if (!session.sessionId && fallbackSessionId) {
		session.sessionId = fallbackSessionId;
	}
	for (const request of session.requests) {
		if (Array.isArray(request.response)) {
			request.response = request.response.map(response => typeof response === 'string' ? new MarkdownString(response) : response);
		} else if (typeof request.response === 'string') {
			request.response = [new MarkdownString(request.response)];
		}
	}
	return { value: normalizeSerializableChatData(session), serializer };
}

/** Enumerates retained local stores without reading indexes, migrating data, or restoring sessions. */
export async function* readRetainedChatHistory(
	fileService: IFileService,
	environmentService: IEnvironmentService,
	profilesService: IUserDataProfilesService,
	token: CancellationToken,
	onError: (error: unknown) => void,
): AsyncIterable<ISerializableChatData> {
	const children = async (root: URI): Promise<readonly IFileStat[]> => {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		try {
			return (await raceCancellationError(fileService.resolve(root), token)).children ?? [];
		} catch (error) {
			if (isCancellationError(error)) {
				throw error;
			}
			if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
				onError(error);
			}
			return [];
		}
	};
	const roots = new ResourceSet(profilesService.profiles.map(profile => joinPath(profile.globalStorageHome, 'emptyWindowChatSessions')));
	for (const workspace of await children(environmentService.workspaceStorageHome)) {
		if (workspace.isDirectory) {
			roots.add(joinPath(workspace.resource, 'chatSessions'));
		}
	}
	for (const root of roots) {
		const files = await children(root);
		const logs = new Set(files.filter(file => file.name.endsWith('.jsonl')).map(file => file.name.slice(0, -6)));
		for (const file of files) {
			if (file.isDirectory || !/\.(json|jsonl)$/.test(file.name) || file.name === 'index.json' || file.name.endsWith('.json') && logs.has(file.name.slice(0, -5))) {
				continue;
			}
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			try {
				const data = await raceCancellationError(fileService.readFile(file.resource, undefined, token), token);
				const session = decodeChatSessionData(data.value, file.name.endsWith('.jsonl'), file.name.replace(/\.jsonl?$/, '')).value;
				if (token.isCancellationRequested) {
					throw new CancellationError();
				}
				yield session;
			} catch (error) {
				if (token.isCancellationRequested) {
					throw new CancellationError();
				}
				onError(error);
			}
		}
	}
}
