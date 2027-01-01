/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { getMessageTitleText, getPromptTitleText } from '../../common/promptTitle.js';
import { MessageAttachmentKind, type MessageAttachment } from '../../common/state/sessionState.js';

suite('Prompt title', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('leaves out the attachments that a prompt starts with', () => {
		const names = ['Pasted Image', 'Pasted Image 2', 'a[1].png', 'app.ts'];
		assert.deepStrictEqual([
			'#attachment:Pasted Image Fix this',
			'[Pasted Image](file:///tmp/Pasted%20Image.png) Fix this',
			'#attachment:Pasted Image 2 #attachment:Pasted Image [a\\[1\\].png](file:///a%5B1%5D.png) Fix this',
			'#attachment:Pasted Image\n\nFix this\nand that',
			'#app.ts Fix this',
			'#file:app.ts Fix this',
			'[app.ts](file:///src/(old)/app.ts) [app.ts](file:///src/\\)/app.ts) Fix this',
		].map(prompt => getPromptTitleText(prompt, names)), [
			'Fix this',
			'Fix this',
			'Fix this',
			'Fix this\nand that',
			'Fix this',
			'Fix this',
			'Fix this',
		]);
	});

	test('reads attachments as their names when the prompt needs them', () => {
		const names = ['Pasted Image', 'a[1].png', 'app.ts'];
		assert.deepStrictEqual([
			'#attachment:Pasted Image',
			'[Pasted Image](file:///tmp/Pasted%20Image.png) [app.ts](file:///app.ts)',
			'Compare [app.ts](file:///app.ts#L1-L3) with [a\\[1\\].png](file:///a.png)',
			'#app.ts, explain it',
			'Compare [app.ts](file:///src/(old)/app.ts) with [app.ts](file:///src/(new)/app.ts)',
		].map(prompt => getPromptTitleText(prompt, names)), [
			'Pasted Image',
			'Pasted Image app.ts',
			'Compare app.ts with a[1].png',
			'app.ts, explain it',
			'Compare app.ts with app.ts',
		]);
	});

	test('keeps text that mentions no attachment', () => {
		const prompts = [
			'#attachment:other.ts Fix this',
			'[docs](https://example.com) Fix this',
			'#app.tsx Fix this',
			'#app.ts-other Fix this',
			'#app.ts\u00e9 Fix this',
			'[app.ts](file:///src/(old/app.ts Fix this',
			'/create-pr for app.ts',
			'https://github.com/microsoft/vscode/issues/1 Fix this',
		];
		assert.deepStrictEqual(prompts.map(prompt => getPromptTitleText(prompt, ['app.ts', 'create-pr'])), prompts);
	});

	test('leaves out attachments that were picked with @, and sessions and chats', () => {
		const names = ['@app.ts', '@file:index.ts', '@types', 'session:Fix login', 'Add tests'];
		assert.deepStrictEqual([
			'@app.ts Fix this',
			'[app.ts](file:///app.ts) Fix this',
			'@file:index.ts [@types](file:///@types) Fix this',
			'#session:Fix login #chat:Add tests Fix this',
			'Compare [app.ts](file:///app.ts) with #session:Fix login',
			'@other.ts Fix this',
		].map(prompt => getPromptTitleText(prompt, names)), [
			'Fix this',
			'Fix this',
			'Fix this',
			'Fix this',
			'Compare app.ts with Fix login',
			'@other.ts Fix this',
		]);
	});

	test('takes the text at the range of an attachment for it, and no other text', () => {
		const screenshot = (line: number, character: number): MessageAttachment => ({ type: MessageAttachmentKind.Resource, label: 'Screenshot', uri: 'file:///host/Screenshot.png', displayKind: 'image', range: { start: { line, character }, end: { line, character: character + 'Screenshot'.length } } });
		assert.deepStrictEqual([
			getMessageTitleText('Screenshot shows a bug Screenshot', [screenshot(0, 23)]),
			getMessageTitleText('Screenshot Screenshot shows a bug', [screenshot(0, 0)]),
			getMessageTitleText('Screenshot\r\nScreenshot Screenshot shows a bug', [screenshot(1, 0), screenshot(0, 0)]),
			getMessageTitleText('Screenshot', [screenshot(0, 0)]),
		], [
			'Screenshot shows a bug Screenshot',
			'Screenshot shows a bug',
			'Screenshot shows a bug',
			'Screenshot',
		]);
	});

	test('leaves out attachments of a message that have no location to link to', () => {
		const rangeOf = (text: string): MessageAttachment['range'] => ({ start: { line: 0, character: 0 }, end: { line: 0, character: text.length } });
		const screenshot: MessageAttachment = { type: MessageAttachmentKind.Resource, label: 'Screenshot', uri: 'file:///host/Screenshot.png', displayKind: 'image' };
		const paste: MessageAttachment = { type: MessageAttachmentKind.Resource, label: 'Pasted text #1', uri: 'file:///host/1.txt', range: rangeOf('Pasted text #1') };
		const element: MessageAttachment = { type: MessageAttachmentKind.Simple, label: 'button', displayKind: 'element', modelRepresentation: 'URL: http://localhost\nElement: button.primary\nHTML' };
		const session: MessageAttachment = { type: MessageAttachmentKind.Resource, label: 'Fix login trajectory', uri: 'file:///host/events.jsonl', range: rangeOf('#session:Fix login') };
		const file: MessageAttachment = { type: MessageAttachmentKind.Resource, label: 'app.ts', uri: 'file:///app.ts', displayKind: 'document' };
		const skill: MessageAttachment = { type: MessageAttachmentKind.Resource, label: '/create-pr', uri: 'file:///SKILL.md', displayKind: 'skill', range: rangeOf('/create-pr') };
		assert.deepStrictEqual([
			getMessageTitleText('Screenshot Fix this', [screenshot]),
			getMessageTitleText('Screenshot Screenshot shows a bug', [screenshot]),
			getMessageTitleText('[Screenshot](file:///s.png) Screenshot shows a bug', [screenshot]),
			getMessageTitleText('Screenshot', [screenshot]),
			getMessageTitleText('Screenshots are broken', [screenshot]),
			getMessageTitleText('Pasted text #1 Screenshot Fix this', [screenshot, paste]),
			getMessageTitleText('button.primary button is too small', [element]),
			getMessageTitleText('#session:Fix login Continue this', [session]),
			getMessageTitleText('app.ts is broken', [file]),
			getMessageTitleText('/create-pr for this', [skill]),
		], [
			'Fix this',
			'Screenshot shows a bug',
			'Screenshot shows a bug',
			'Screenshot',
			'Screenshots are broken',
			'Fix this',
			'button is too small',
			'Continue this',
			'app.ts is broken',
			'/create-pr for this',
		]);
	});
});
