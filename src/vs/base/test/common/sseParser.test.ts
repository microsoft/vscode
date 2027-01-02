/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ISSEEvent, SSEParser, SSEParserLimitError } from '../../common/sseParser.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from './utils.js';

// Helper function to convert string to Uint8Array for testing
function toUint8Array(str: string): Uint8Array {
	return new TextEncoder().encode(str);
}

suite('SSEParser', () => {
	let receivedEvents: ISSEEvent[];
	let parser: SSEParser;

	ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => {
		receivedEvents = [];
		parser = new SSEParser((event) => receivedEvents.push(event));
	});
	test('handles basic events', () => {
		parser.feed(toUint8Array('data: hello world\n\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].type, 'message');
		assert.strictEqual(receivedEvents[0].data, 'hello world');
	});
	test('handles events with multiple data fields', () => {
		parser.feed(toUint8Array('data: first line\ndata: second line\n\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].data, 'first line\nsecond line');
	});
	test('handles events with explicit event type', () => {
		parser.feed(toUint8Array('event: custom\ndata: hello world\n\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].type, 'custom');
		assert.strictEqual(receivedEvents[0].data, 'hello world');
	});
	test('handles events with explicit event type (CRLF)', () => {
		parser.feed(toUint8Array('event: custom\r\ndata: hello world\r\n\r\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].type, 'custom');
		assert.strictEqual(receivedEvents[0].data, 'hello world');
	});
	test('stream processing chunks', () => {
		for (const lf of ['\n', '\r\n', '\r']) {
			const message = toUint8Array(`event: custom${lf}data: hello world${lf}${lf}event: custom2${lf}data: hello world2${lf}${lf}`);
			for (let chunkSize = 1; chunkSize < 5; chunkSize++) {
				receivedEvents.length = 0;

				for (let i = 0; i < message.length; i += chunkSize) {
					const chunk = message.slice(i, i + chunkSize);
					parser.feed(chunk);
				}

				assert.deepStrictEqual(receivedEvents, [
					{ type: 'custom', data: 'hello world' },
					{ type: 'custom2', data: 'hello world2' }
				], `Failed for chunk size ${chunkSize} and line ending ${JSON.stringify(lf)}`);
			}
		}
	});
	test('handles events with ID', () => {
		parser.feed(toUint8Array('event: custom\ndata: hello\nid: 123\n\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].type, 'custom');
		assert.strictEqual(receivedEvents[0].data, 'hello');
		assert.strictEqual(receivedEvents[0].id, '123');
		assert.strictEqual(parser.getLastEventId(), '123');
	});

	test('ignores comments', () => {
		parser.feed(toUint8Array('event: custom\n:this is a comment\ndata: hello\n\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].data, 'hello');
	});

	test('handles retry field', () => {
		parser.feed(toUint8Array('retry: 5000\ndata: hello\n\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].data, 'hello');
		assert.strictEqual(receivedEvents[0].retry, 5000);
		assert.strictEqual(parser.getReconnectionTime(), 5000);
	});
	test('handles invalid retry field', () => {
		parser.feed(toUint8Array('retry: invalid\ndata: hello\n\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].data, 'hello');
		assert.strictEqual(receivedEvents[0].retry, undefined);
		assert.strictEqual(parser.getReconnectionTime(), undefined);
	});

	test('ignores fields with NULL character in ID', () => {
		parser.feed(toUint8Array('id: 12\0 3\ndata: hello\n\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].id, undefined);
		assert.strictEqual(parser.getLastEventId(), undefined);
	});

	test('handles fields with no value', () => {
		parser.feed(toUint8Array('data\nid\n\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].data, '');
		assert.strictEqual(receivedEvents[0].id, '');
	});
	test('handles fields with space after colon', () => {
		parser.feed(toUint8Array('data: hello\nevent: custom\nid: 123\n\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].data, 'hello');
		assert.strictEqual(receivedEvents[0].type, 'custom');
		assert.strictEqual(receivedEvents[0].id, '123');
	});

	test('handles different line endings (LF)', () => {
		parser.feed(toUint8Array('data: hello\n\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].data, 'hello');
	});

	test('handles different line endings (CR)', () => {
		parser.feed(toUint8Array('data: hello\r\r'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].data, 'hello');
	});

	test('handles different line endings (CRLF)', () => {
		parser.feed(toUint8Array('data: hello\r\n\r\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].data, 'hello');
	});
	test('handles empty data with blank line', () => {
		parser.feed(toUint8Array('data:\n\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].data, '');
	});

	test('ignores events with no data after blank line', () => {
		parser.feed(toUint8Array('event: custom\n\n'));

		assert.strictEqual(receivedEvents.length, 0);
	});

	test('handles a long line split into many small chunks', () => {
		const data = 'x'.repeat(4096);
		const message = toUint8Array('data: ' + data + '\n\n');
		for (let i = 0; i < message.length; i++) {
			parser.feed(message.subarray(i, i + 1));
		}
		assert.deepStrictEqual(receivedEvents, [{ type: 'message', data }]);
	});

	test('supports chunked data', () => {
		parser.feed(toUint8Array('event: cus'));
		parser.feed(toUint8Array('tom\nda'));
		parser.feed(toUint8Array('ta: hello\n'));
		parser.feed(toUint8Array('\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].type, 'custom');
		assert.strictEqual(receivedEvents[0].data, 'hello');
	});

	test('strips only a stream-leading byte order mark', () => {
		for (const leadingBOM of ['', '\uFEFF']) {
			for (const eol of ['\n', '\r\n', '\r']) {
				const message = toUint8Array(
					`${leadingBOM}data: first${eol}\uFEFFdata: ignored${eol}data: last${eol}${eol}` +
					`\uFEFFdata: ignored too${eol}${eol}data: \uFEFFkept${eol}${eol}`
				);
				for (const chunkSize of [1, 2, 3, message.length]) {
					const events: ISSEEvent[] = [];
					const parser = new SSEParser(event => events.push(event));
					for (let offset = 0; offset < message.length; offset += chunkSize) {
						parser.feed(message.subarray(offset, offset + chunkSize));
					}
					assert.deepStrictEqual(events, [
						{ type: 'message', data: 'first\nlast' },
						{ type: 'message', data: '\uFEFFkept' }
					]);
				}
			}
		}
	});

	test('replaces incomplete UTF-8 before a line ending', () => {
		parser.feed(toUint8Array('data: '));
		parser.feed(new Uint8Array([0xE2]));
		parser.feed(toUint8Array('\ndata: next\n\n'));
		assert.deepStrictEqual(receivedEvents, [{ type: 'message', data: '\uFFFD\nnext' }]);
	});

	test('supports spec example', () => {
		// Example from the spec
		parser.feed(toUint8Array(':This is a comment\ndata: first event\nid: 1\n\n'));
		parser.feed(toUint8Array('data:second event\nid\n\n'));
		parser.feed(toUint8Array('data:  third event\n\n'));

		assert.strictEqual(receivedEvents.length, 3);
		assert.strictEqual(receivedEvents[0].data, 'first event');
		assert.strictEqual(receivedEvents[0].id, '1');
		assert.strictEqual(receivedEvents[1].data, 'second event');
		assert.strictEqual(receivedEvents[1].id, '');
		assert.strictEqual(receivedEvents[2].data, ' third event');
	});

	test('event limit bounds an incomplete line without a separate line limit', () => {
		const parser = new SSEParser(() => undefined, { maxEventBytes: 8 });
		parser.feed(toUint8Array('data: '));
		assert.throws(() => parser.feed(toUint8Array('123')), SSEParserLimitError);
	});

	test('rejects an event above the configured byte limit', () => {
		const events: ISSEEvent[] = [];
		const parser = new SSEParser(event => events.push(event), { maxEventBytes: 12 });

		parser.feed(toUint8Array('data: 1\n'));
		assert.throws(() => parser.feed(toUint8Array('data: 2\n')), /SSE event exceeds the configured size limit/);

		parser.feed(toUint8Array('data: x\n\n'));
		assert.deepStrictEqual(events, [{ type: 'message', data: 'x' }]);
	});

	test('counts a CRLF split across chunks against the configured event limit', () => {
		const events: ISSEEvent[] = [];
		const acceptedParser = new SSEParser(event => events.push(event), { maxEventBytes: 18 });
		for (const chunk of ['data: 1\r', '\n', 'data: 2\r', '\n', '\r', '\n']) {
			acceptedParser.feed(toUint8Array(chunk));
		}
		assert.deepStrictEqual(events, [{ type: 'message', data: '1\n2' }]);

		const rejectedParser = new SSEParser(() => undefined, { maxEventBytes: 17 });
		for (const chunk of ['data: 1\r', '\n', 'data: 2\r']) {
			rejectedParser.feed(toUint8Array(chunk));
		}
		assert.throws(() => rejectedParser.feed(toUint8Array('\n')), /SSE event exceeds the configured size limit/);
	});

	test('does not impose limits on callers that do not opt in', () => {
		const data = 'x'.repeat(1024 * 1024 + 1);
		parser.feed(toUint8Array(`data: ${data}\n\n`));
		assert.deepStrictEqual(receivedEvents, [{ type: 'message', data }]);
	});

	test('allows a large line below the configured event limit', () => {
		const data = 'x'.repeat(1024 * 1024 + 1);
		const events: ISSEEvent[] = [];
		const parser = new SSEParser(event => events.push(event), { maxEventBytes: 2 * 1024 * 1024 });
		parser.feed(toUint8Array(`data: ${data}\n\n`));
		assert.deepStrictEqual(events, [{ type: 'message', data }]);
	});

	test('rejects invalid configured event limits', () => {
		assert.throws(() => new SSEParser(() => undefined, { maxEventBytes: Number.NaN }), /limits must be non-negative safe integers/);
	});

	test('resets correctly', () => {
		parser.feed(toUint8Array('data: hello\n'));
		parser.reset();
		parser.feed(toUint8Array('data: world\n\n'));

		assert.strictEqual(receivedEvents.length, 1);
		assert.strictEqual(receivedEvents[0].data, 'world');
	});
});
