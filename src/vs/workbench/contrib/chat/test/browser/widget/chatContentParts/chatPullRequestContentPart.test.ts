/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../../../base/common/uri.js';
import { mock } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IOpenerService } from '../../../../../../../platform/opener/common/opener.js';
import { IChatContentPartRenderContext } from '../../../../browser/widget/chatContentParts/chatContentParts.js';
import { ChatPullRequestContentPart } from '../../../../browser/widget/chatContentParts/chatPullRequestContentPart.js';
import { IChatPullRequestContent } from '../../../../common/chatService/chatService.js';
import { IChatResponseViewModel } from '../../../../common/model/chatViewModel.js';

suite('ChatPullRequestContentPart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function clickTitle(isStale: boolean, uri: IChatPullRequestContent['uri']) {
		const executed: unknown[][] = [];
		const opened: string[] = [];
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<R>(id: string, ...args: unknown[]): Promise<R | undefined> {
				executed.push([id, ...args]);
				return undefined;
			}
		}());
		instantiation.stub(IOpenerService, new class extends mock<IOpenerService>() {
			override async open(resource: Parameters<IOpenerService['open']>[0], options?: Parameters<IOpenerService['open']>[1]): Promise<boolean> {
				opened.push(`${resource.toString()} ${JSON.stringify(options)}`);
				return true;
			}
		}());
		const element = new class extends mock<IChatResponseViewModel>() {
			override readonly isStale = isStale;
			override setVote() { }
		}();
		const context = new class extends mock<IChatContentPartRenderContext>() {
			override readonly element = element;
		}();
		const content: IChatPullRequestContent = {
			kind: 'pullRequest',
			uri,
			command: { id: 'workbench.action.terminal.newWithProfile', title: 'Open', arguments: [{ config: { executable: '/bin/sh' } }] },
			title: 'Title',
			description: '',
			author: 'Author',
			linkTag: '',
		};
		const part = store.add(instantiation.createInstance(ChatPullRequestContentPart, content, context));
		part.domNode.querySelector<HTMLAnchorElement>('a.title')!.click();
		return { executed, opened };
	}

	test('runs the command for live responses but never for restored history', () => {
		assert.deepStrictEqual({
			live: clickTitle(false, undefined),
			staleWebLink: clickTitle(true, URI.parse('https://github.com/microsoft/vscode/pull/1')),
			staleCommandLink: clickTitle(true, URI.parse('command:workbench.action.terminal.newWithProfile')),
			// Imported JSON can carry URI-shaped data that was never revived into a URI.
			staleUnrevivedLink: clickTitle(true, JSON.parse('{"scheme":"https","authority":"github.com","path":"/microsoft/vscode/pull/1","query":"","fragment":""}')),
		}, {
			live: { executed: [['workbench.action.terminal.newWithProfile', { config: { executable: '/bin/sh' } }]], opened: [] },
			staleWebLink: { executed: [], opened: ['https://github.com/microsoft/vscode/pull/1 {"allowCommands":false}'] },
			staleCommandLink: { executed: [], opened: [] },
			staleUnrevivedLink: { executed: [], opened: [] },
		});
	});
});
