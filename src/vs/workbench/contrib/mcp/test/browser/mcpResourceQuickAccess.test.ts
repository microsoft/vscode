/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileService, IFileStatWithMetadata } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IChatAttachmentResolveService } from '../../../chat/browser/attachments/chatAttachmentResolveService.js';
import { McpResourcePickHelper } from '../../browser/mcpResourceQuickAccess.js';
import { McpIcons } from '../../common/mcpIcons.js';
import { IMcpResource, IMcpServer, IMcpService, isMcpResourceTemplate, McpResourceURI } from '../../common/mcpTypes.js';

suite('MCP Resource Quick Access', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('navigating into a directory lists children with URIs the server understands', async () => {
		const server = upcastPartial<IMcpServer>({ definition: { id: 'test-server', label: 'Test Server' } });
		const directory: IMcpResource = {
			uri: McpResourceURI.fromServer(server.definition, 'file://prompts/'),
			mcpUri: 'file://prompts/',
			name: 'System Prompts',
			title: undefined,
			description: undefined,
			mimeType: undefined,
			sizeInBytes: undefined,
			icons: McpIcons.fromParsed(undefined),
		};
		const fileService = new class extends mock<IFileService>() {
			override async resolve(resource: URI): Promise<IFileStatWithMetadata> {
				return upcastPartial<IFileStatWithMetadata>({
					resource,
					children: [
						upcastPartial<IFileStatWithMetadata>({ resource: URI.joinPath(resource, 'prompt-1.md'), name: 'prompt-1.md', isDirectory: false }),
						upcastPartial<IFileStatWithMetadata>({ resource: URI.joinPath(resource, 'subdir'), name: 'subdir', isDirectory: true }),
					],
				});
			}
		};
		const helper = store.add(new McpResourcePickHelper(
			upcastPartial<IMcpService>({ servers: observableValue<readonly IMcpServer[]>('servers', []) }),
			fileService,
			upcastPartial<IQuickInputService>({}),
			upcastPartial<INotificationService>({}),
			upcastPartial<IChatAttachmentResolveService>({}),
		));

		assert.strictEqual(await helper.navigate(directory, server), true);

		const children = helper.getPicks(CancellationToken.None).get().picks.get(server) ?? [];
		assert.deepStrictEqual(children.map(child => isMcpResourceTemplate(child) ? undefined : {
			name: child.name,
			mcpUri: child.mcpUri,
			mimeType: child.mimeType,
			requested: McpResourceURI.toServer(child.uri).resourceURL.toString(),
		}), [
			{ name: 'prompt-1.md', mcpUri: 'file://prompts/prompt-1.md', mimeType: undefined, requested: 'file://prompts/prompt-1.md' },
			{ name: 'subdir', mcpUri: 'file://prompts/subdir', mimeType: 'inode/directory', requested: 'file://prompts/subdir' },
		]);
	});
});
