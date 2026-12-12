/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { observableValue, waitForState } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileService, IFileStatWithMetadata } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IChatAttachmentResolveService } from '../../../chat/browser/attachments/chatAttachmentResolveService.js';
import { McpResourcePickHelper } from '../../browser/mcpResourceQuickAccess.js';
import { McpIcons } from '../../common/mcpIcons.js';
import { IMcpResource, IMcpServer, IMcpService, isMcpResourceTemplate, McpCapability, McpResourceURI } from '../../common/mcpTypes.js';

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

	test('going back from a nested directory returns to its parent, then to the top level', async () => {
		const server = upcastPartial<IMcpServer>({
			definition: { id: 'test-server', label: 'Test Server' },
			capabilities: observableValue('capabilities', McpCapability.Resources),
			resourceTemplates: async () => [],
			resources: async function* () { yield [directory]; },
		});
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
				const children = resource.path.endsWith('/subdir')
					? [upcastPartial<IFileStatWithMetadata>({ resource: URI.joinPath(resource, 'prompt-3.md'), name: 'prompt-3.md', isDirectory: false })]
					: [
						upcastPartial<IFileStatWithMetadata>({ resource: URI.joinPath(resource, 'prompt-1.md'), name: 'prompt-1.md', isDirectory: false }),
						upcastPartial<IFileStatWithMetadata>({ resource: URI.joinPath(resource, 'subdir'), name: 'subdir', isDirectory: true }),
					];
				return upcastPartial<IFileStatWithMetadata>({ resource, children });
			}
		};
		const helper = store.add(new McpResourcePickHelper(
			upcastPartial<IMcpService>({ servers: observableValue<readonly IMcpServer[]>('servers', [server]) }),
			fileService,
			upcastPartial<IQuickInputService>({}),
			upcastPartial<INotificationService>({}),
			upcastPartial<IChatAttachmentResolveService>({}),
		));
		const picks = helper.getPicks(CancellationToken.None);
		await waitForState(picks, value => !value.isBusy);
		const shownNames = () => (picks.get().picks.get(server) ?? []).map(resource => isMcpResourceTemplate(resource) ? undefined : resource.name);

		const names: (string | undefined)[][] = [shownNames()];
		await helper.navigate(directory, server);
		names.push(shownNames());
		const subdir = (picks.get().picks.get(server) ?? []).find(resource => resource.name === 'subdir')!;
		await helper.navigate(subdir, server);
		names.push(shownNames());
		helper.navigateBack();
		names.push(shownNames());
		helper.navigateBack();
		names.push(shownNames());

		assert.deepStrictEqual(names, [
			['System Prompts'],
			['prompt-1.md', 'subdir'],
			['prompt-3.md'],
			['prompt-1.md', 'subdir'],
			['System Prompts'],
		]);
	});
});
