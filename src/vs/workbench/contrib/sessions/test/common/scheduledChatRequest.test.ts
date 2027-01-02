/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { decodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { toAttachmentSourceUriMeta } from '../../../../../platform/agentHost/common/meta/agentSnapshotAttachmentMeta.js';
import { MessageAttachmentKind } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { toPasteVariableEntry } from '../../../chat/common/attachments/chatVariableEntries.js';
import { captureScheduledChatRequest, parseScheduledChatTime } from '../../common/scheduledChatRequest.js';

suite('Scheduled chat request', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('captures selections and image bytes while retaining normal file reference semantics and mention ranges', async () => {
		const uri = URI.file('/workspace/a.ts');
		const reads: string[] = [];
		const message = await captureScheduledChatRequest({
			inputText: 'Review #a',
			attachments: [
				{ kind: 'file', id: 'selection', name: 'selection', value: { uri, range: new Range(2, 1, 3, 1) } },
				{ kind: 'file', id: 'file', name: 'a.ts', value: uri, range: { start: 7, endExclusive: 9 } },
				{ kind: 'image', id: 'image', name: 'screenshot', value: new Uint8Array([1, 2, 3]), mimeType: 'image/png' },
			],
		}, async (resource, range) => {
			reads.push(`${resource.path}:${range?.startLineNumber}`);
			return 'captured selection';
		}, async () => { throw new Error('Unexpected image file read'); });
		assert.deepStrictEqual({
			text: message.text,
			reads,
			attachments: message.attachments?.map(attachment => ({
				type: attachment.type,
				content: attachment.type === MessageAttachmentKind.EmbeddedResource ? [...decodeBase64(attachment.data).buffer] : attachment.type === MessageAttachmentKind.Resource ? attachment.uri : undefined,
				range: attachment.range,
			})),
		}, {
			text: 'Review #a',
			reads: ['/workspace/a.ts:2'],
			attachments: [
				{ type: MessageAttachmentKind.EmbeddedResource, content: [...VSBuffer.fromString('captured selection').buffer], range: undefined },
				{ type: MessageAttachmentKind.Resource, content: uri.toString(), range: { start: { line: 0, character: 7 }, end: { line: 0, character: 9 } } },
				{ type: MessageAttachmentKind.EmbeddedResource, content: [1, 2, 3], range: undefined },
			],
		});
	});

	test('captures dirty files and untitled buffers instead of retaining unresolvable or stale references', async () => {
		const dirty = URI.file('/workspace/dirty.ts');
		const untitled = URI.parse('untitled:Untitled-1');
		const diskImage = URI.file('/home/u/Desktop/shot.png');
		const selectionRange = new Range(1, 1, 2, 1);
		const message = await captureScheduledChatRequest({
			inputText: 'review',
			attachments: [
				{ kind: 'file', id: '0', name: dirty.path, value: dirty },
				{ kind: 'file', id: '1', name: untitled.path, value: untitled },
				{ kind: 'file', id: '2', name: 'dirty selection', value: { uri: dirty, range: selectionRange } },
				{ kind: 'file', id: '3', name: 'untitled selection', value: { uri: untitled, range: selectionRange } },
				{ kind: 'image', id: '4', name: 'shot.png', value: new Uint8Array([0x89, 0x50, 0x4E, 0x47]), mimeType: 'image/png', references: [{ reference: diskImage, kind: 'reference' }] },
				{ kind: 'image', id: '5', name: 'Pasted Image', value: new Uint8Array([0x89, 0x50, 0x4E, 0x47]), mimeType: 'image/png', isPasted: true, references: [{ reference: diskImage, kind: 'reference' }] },
			],
		}, async (uri, range) => range ? (uri.toString() === dirty.toString() ? 'dirty selection text' : 'untitled selection text') : (uri.toString() === dirty.toString() ? 'unsaved changes' : 'new buffer'), async () => { throw new Error('Unexpected disk read'); }, uri => uri.toString() === dirty.toString());
		assert.deepStrictEqual(
			message.attachments?.map(attachment => ({
				content: attachment.type === MessageAttachmentKind.EmbeddedResource && attachment.contentType === 'text/plain' ? decodeBase64(attachment.data).toString() : attachment.displayKind,
				_meta: attachment._meta,
			})),
			[
				{ content: 'unsaved changes', _meta: toAttachmentSourceUriMeta(dirty) },
				{ content: 'new buffer', _meta: undefined },
				{ content: 'dirty selection text', _meta: toAttachmentSourceUriMeta(dirty) },
				{ content: 'untitled selection text', _meta: undefined },
				{ content: 'image', _meta: toAttachmentSourceUriMeta(diskImage) },
				{ content: 'image', _meta: undefined },
			],
		);
	});

	test('retains both source paths when scheduling a comparison', async () => {
		const original = URI.file('/workspace/left.txt');
		const modified = URI.file('/workspace/right.txt');
		const paste = toPasteVariableEntry('comparison', 'patch', { language: 'diff' });
		const message = await captureScheduledChatRequest({
			inputText: 'review',
			attachments: [{ ...paste, diff: { title: paste.name, sourceUris: [original, modified] } }],
		}, async () => '', async () => VSBuffer.alloc(0));
		assert.deepStrictEqual(message.attachments?.[0]._meta, { ...paste._meta, ...toAttachmentSourceUriMeta(original, modified) });
	});

	test('refuses remote and unsupported context rather than silently dropping attachments', async () => {
		const readSelection = async () => '';
		const readFile = async () => VSBuffer.alloc(0);
		await assert.rejects(() => captureScheduledChatRequest({
			inputText: 'review', attachments: [{ kind: 'file', id: 'remote', name: 'remote.ts', value: URI.parse('vscode-remote://host/path') }],
		}, readSelection, readFile), /attachments on this device/);
		await assert.rejects(() => captureScheduledChatRequest({
			inputText: 'review', attachments: [{ kind: 'tool', id: 'tool', name: 'tool', value: undefined }],
		}, readSelection, readFile), /cannot be saved for later/);
	});

	test('parses local calendar values without rolling invalid dates or accepting ambiguous text', () => {
		const valid = parseScheduledChatTime('2030-07-14 09:30');
		assert.deepStrictEqual({
			valid: valid && [valid.getFullYear(), valid.getMonth() + 1, valid.getDate(), valid.getHours(), valid.getMinutes()],
			invalid: ['2030-02-30 09:30', '2030-13-01 09:30', '2030-01-01 24:00', 'tomorrow', '2030-01-01T09:30Z'].map(parseScheduledChatTime),
		}, { valid: [2030, 7, 14, 9, 30], invalid: [undefined, undefined, undefined, undefined, undefined] });
	});
});
