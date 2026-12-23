/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { readableToBuffer, VSBuffer } from '../../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { hasKey } from '../../../../../../base/common/types.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { OffsetRange } from '../../../../../../editor/common/core/ranges/offsetRange.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IExtensionService } from '../../../../../services/extensions/common/extensions.js';
import { TestExtensionService, TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IChatService, ResponseModelState } from '../../../common/chatService/chatService.js';
import { ChatAgentLocation } from '../../../common/constants.js';
import { ChatModel } from '../../../common/model/chatModel.js';
import { ChatPlanReviewData } from '../../../common/model/chatProgressTypes/chatPlanReviewData.js';
import { ChatSessionOperationLog } from '../../../common/model/chatSessionOperationLog.js';
import * as Adapt from '../../../common/model/objectMutationLog.js';
import { equals } from '../../../../../../base/common/objects.js';
import { ChatAgentService, IChatAgentService } from '../../../common/participants/chatAgents.js';
import { ChatRequestTextPart } from '../../../common/requestParser/chatParserTypes.js';
import { MockChatService } from '../chatService/mockChatService.js';

suite('ChatSessionOperationLog', () => {
	const testDisposables = ensureNoDisposablesAreLeakedInTestSuite();

	// Test data types
	interface TestItem {
		id: string;
		value: number;
	}

	interface TestObject {
		name: string;
		count?: number;
		items: TestItem[];
		metadata?: { tags: string[] };
	}

	// Helper to create a simple schema for testing
	function createTestSchema() {
		const itemSchema = Adapt.object<TestItem, TestItem>({
			id: Adapt.t(i => i.id, Adapt.key()),
			value: Adapt.t(i => i.value, Adapt.value()),
		});

		return Adapt.object<TestObject, TestObject>({
			name: Adapt.t(o => o.name, Adapt.value()),
			count: Adapt.t(o => o.count, Adapt.value()),
			items: Adapt.t(o => o.items, Adapt.array(itemSchema)),
			metadata: Adapt.v(o => o.metadata, equals),
		});
	}

	// Helper to simulate file operations
	function simulateFileRoundtrip(adapter: Adapt.ObjectMutationLog<TestObject, TestObject>, initial: TestObject, updates: TestObject[]): TestObject {
		let fileContent = adapter.createInitial(initial);

		for (const update of updates) {
			const result = adapter.write(update);
			if (result.op === 'replace') {
				fileContent = result.data;
			} else {
				fileContent = VSBuffer.concat([fileContent, result.data]);
			}
			adapter.confirmWrite();
		}

		// Create new adapter and read back
		const reader = new Adapt.ObjectMutationLog(createTestSchema());
		return reader.read(fileContent);
	}

	function createChatModel(): ChatModel {
		const store = testDisposables.add(new DisposableStore());
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IStorageService, store.add(new TestStorageService()));
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IExtensionService, new TestExtensionService());
		instantiationService.stub(IContextKeyService, new MockContextKeyService());
		instantiationService.stub(IChatAgentService, store.add(instantiationService.createInstance(ChatAgentService)));
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IChatService, new MockChatService());

		return store.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
	}

	test('persists plan review changes through the operation log', () => {
		const model = createChatModel();
		const text = 'Create a plan';
		const request = model.addRequest({
			text,
			parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, 1, 1, text.length + 1), text)],
		}, { variables: [] }, 0);
		const review = new ChatPlanReviewData('Plan summary', 'Generated summary', [{ label: 'Approve' }], true);
		model.acceptResponseProgress(request, review);

		const writer = new ChatSessionOperationLog();
		const initial = writer.createInitial(model);
		review.isOutdated = true;
		const update = writer.write(model);
		writer.confirmWrite();

		const reader = new ChatSessionOperationLog();
		const restored = reader.read(VSBuffer.concat([initial, update.data]));
		const restoredReview = restored.requests[0].response?.[0];
		if (!restoredReview || !hasKey(restoredReview, { kind: true }) || restoredReview.kind !== 'planReview') {
			assert.fail('Expected a restored plan review');
		}
		assert.strictEqual(restoredReview.isOutdated, true);
	});

	test('persists the latest call\'s output separately from the whole-response total', () => {
		const model = createChatModel();
		const request = model.addRequest({ text: 'two calls', parts: [] }, { variables: [] }, 0);
		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 100, completionTokens: 230 });
		const writer = new ChatSessionOperationLog();
		const initial = writer.createInitial(model);
		model.acceptResponseProgress(request, { kind: 'usage', promptTokens: 330, completionTokens: 20 });
		const update = writer.write(model);
		writer.confirmWrite();

		const restored = new ChatSessionOperationLog().read(VSBuffer.concat([initial, update.data])).requests[0];
		assert.deepStrictEqual({ lastCall: restored.lastCallCompletionTokens, total: restored.completionTokens }, { lastCall: 20, total: 250 });
	});

	test('incremental saves skip completed tool results but still persist the next turn and replay history', () => {
		const model = createChatModel();
		const first = model.addRequest({ text: 'first', parts: [] }, { variables: [] }, 0);
		let reads = 0;
		model.setResponse(first, { metadata: { get output() { reads++; return 'large tool output'; } } });
		first.response!.complete();
		const writer = new ChatSessionOperationLog();
		const initial = writer.write(model).data;
		writer.confirmWrite();
		reads = 0;
		const unchanged = writer.write(model);
		const next = model.addRequest({ text: 'second', parts: [] }, { variables: [] }, 0);
		const append = writer.write(model);
		writer.confirmWrite();
		model.setResponse(next, { metadata: { output: 'final output' } });
		next.response!.complete();
		const completion = writer.write(model);
		writer.confirmWrite();

		const restored = new ChatSessionOperationLog();
		const data = restored.read(VSBuffer.concat([initial, append.data, completion.data]));
		model.setCustomTitle('renamed');
		const rename = restored.write(model);
		assert.deepStrictEqual({
			reads, unchanged: unchanged.data.byteLength, outputs: data.requests.map(r => r.result?.metadata?.output),
			rename: JSON.parse(rename.data.toString())
		}, {
			reads: 0, unchanged: 0, outputs: ['large tool output', 'final output'],
			rename: { kind: 1, k: ['customTitle'], v: 'renamed' }
		});
	});

	test('replacing a request rewrites the full suffix, even when a later sealed key still matches', () => {
		const model = createChatModel();
		for (const text of ['first', 'second']) {
			const request = model.addRequest({ text, parts: [] }, { variables: [] }, 0);
			model.setResponse(request, { metadata: { output: text } });
			request.response!.complete();
		}

		const snapshot = new ChatSessionOperationLog().read(new ChatSessionOperationLog().createInitial(model));
		snapshot.requests[0].requestId = 'replaced';
		const writer = new ChatSessionOperationLog();
		const initial = writer.createInitialFromSerialized(snapshot);
		const replacement = writer.write(model);
		const restored = new ChatSessionOperationLog().read(VSBuffer.concat([initial, replacement.data]));
		assert.deepStrictEqual(restored.requests.map(r => r.result?.metadata?.output), ['first', 'second']);
	});

	test('a reopened request drops old fields even when the first append fails', () => {
		const model = createChatModel();
		model.addRequest({ text: 'retry', parts: [] }, { variables: [] }, 0);
		const snapshot = new ChatSessionOperationLog().read(new ChatSessionOperationLog().createInitial(model));
		snapshot.requests[0].modelState = { value: ResponseModelState.Complete, completedAt: 1 };
		snapshot.requests[0].result = { metadata: { output: 'previous result' } };
		const writer = new ChatSessionOperationLog();
		const initial = writer.createInitialFromSerialized(snapshot);
		writer.write(model); // Not confirmed: the retry must still replace the old result.
		const retry = writer.write(model);
		const restored = new ChatSessionOperationLog().read(VSBuffer.concat([initial, retry.data]));
		assert.deepStrictEqual(restored.requests, new ChatSessionOperationLog().read(new ChatSessionOperationLog().createInitial(model)).requests);
	});

	test('compaction re-extracts the entire sealed history', () => {
		const model = createChatModel();
		const request = model.addRequest({ text: 'remember me', parts: [] }, { variables: [] }, 0);
		model.setResponse(request, { metadata: { output: 'stored result' } });
		request.response!.complete();
		const writer = new ChatSessionOperationLog();
		const initial = writer.createInitial(model);
		const entry = JSON.stringify({ kind: 1, k: ['customTitle'], v: 'updated' }) + '\n';
		writer.read(VSBuffer.concat([initial, VSBuffer.fromString(entry.repeat(1024))]));
		const compacted = writer.write(model);
		assert.deepStrictEqual({ op: compacted.op, data: compacted.data.toString() }, { op: 'replace', data: initial.toString() });
	});

	test('restoring an over-threshold log does not compact it until a change is persisted', () => {
		const model = createChatModel();
		const request = model.addRequest({ text: 'first', parts: [] }, { variables: [] }, 0);
		let reads = 0;
		model.setResponse(request, { metadata: { get output() { reads++; return 'output'; } } });
		request.response!.complete();
		model.setCustomTitle('original');
		const writer = new ChatSessionOperationLog();
		const initial = writer.createInitial(model);
		const update = JSON.stringify({ kind: 1, k: ['customTitle'], v: 'original' }) + '\n';
		writer.read(VSBuffer.concat([initial, VSBuffer.fromString(update.repeat(1024))]));
		reads = 0;
		const idle = writer.write(model);
		const idleReads = reads;
		writer.confirmWrite();

		model.setCustomTitle('changed');
		const failed = writer.write(model);
		const retry = writer.write(model);
		writer.confirmWrite();
		const restored = new ChatSessionOperationLog().read(retry.data);
		assert.deepStrictEqual({
			idleBytes: idle.data.byteLength, idleReads, first: failed.op, retry: retry.op,
			title: restored.customTitle, output: restored.requests[0].result?.metadata?.output,
			nextBytes: writer.write(model).data.byteLength
		}, {
			idleBytes: 0, idleReads: 0, first: 'replace', retry: 'replace',
			title: 'changed', output: 'output', nextBytes: 0
		});
	});

	test('chunked snapshots replay completed results and still track the active turn', () => {
		const model = createChatModel();
		const payload = 'x'.repeat(2 * 1024 * 1024);
		const outputs = ['first', 'second', 'third', 'fourth'].map(label => `${label}\n"🚀"${payload}`);
		for (const output of outputs) {
			const request = model.addRequest({ text: 'test', parts: [] }, { variables: [] }, 0);
			model.setResponse(request, { metadata: { output } });
			request.response!.complete();
		}
		const active = model.addRequest({ text: 'next', parts: [] }, { variables: [] }, 0);
		const writer = new ChatSessionOperationLog();
		const initial = writer.writeForStorage(model);
		assert.ok(!(initial.data instanceof VSBuffer));
		const snapshot = readableToBuffer(initial.data);
		writer.confirmWrite();

		const restored = new ChatSessionOperationLog();
		const data = restored.read(snapshot);
		const migrated = new ChatSessionOperationLog().createInitialFromSerialized(data);
		model.setResponse(active, { metadata: { output: 'finished' } });
		active.response!.complete();
		const update = restored.write(model);
		const replayed = new ChatSessionOperationLog().read(VSBuffer.concat([migrated, update.data]));
		assert.deepStrictEqual({
			op: initial.op, update: update.op,
			preserved: replayed.requests.map((r, i) => r.result?.metadata?.output === (outputs[i] ?? 'finished'))
		}, { op: 'replace', update: 'append', preserved: [true, true, true, true, true] });
	});

	suite('Transform factories', () => {
		test('key uses strict equality by default', () => {
			const transform = Adapt.key<string>();
			assert.strictEqual(transform.equals('a', 'a'), true);
			assert.strictEqual(transform.equals('a', 'b'), false);
		});

		test('key uses custom comparator', () => {
			const transform = Adapt.key<{ id: number }>((a, b) => a.id === b.id);
			assert.strictEqual(transform.equals({ id: 1 }, { id: 1 }), true);
			assert.strictEqual(transform.equals({ id: 1 }, { id: 2 }), false);
		});

		test('primitive uses strict equality', () => {
			const transform = Adapt.value<number, number>();
			assert.strictEqual(transform.equals(1, 1), true);
			assert.strictEqual(transform.equals(1, 2), false);
		});

		test('primitive with custom comparator', () => {
			const transform = Adapt.value<string, string>((a, b) => a.toLowerCase() === b.toLowerCase());
			assert.strictEqual(transform.equals('ABC', 'abc'), true);
			assert.strictEqual(transform.equals('ABC', 'def'), false);
		});

		test('object extracts and compares properties', () => {
			const schema = Adapt.object<{ x: number; y: string }, { x: number; y: string }>({
				x: Adapt.t(o => o.x, Adapt.value()),
				y: Adapt.t(o => o.y, Adapt.value()),
			});

			const extracted = schema.extract({ x: 1, y: 'test' });
			assert.strictEqual(extracted.x, 1);
			assert.strictEqual(extracted.y, 'test');
		});

		test('t composes getter with transform', () => {
			const transform = Adapt.t(
				(obj: { nested: { value: number } }) => obj.nested.value,
				Adapt.value<number, number>()
			);

			assert.strictEqual(transform.extract({ nested: { value: 42 } }), 42);
		});

		test('differentiated uses separate extract and equals functions', () => {
			const transform = Adapt.v<{ type: string; data: number }, string>(
				obj => `${obj.type}:${obj.data}`,
				(a, b) => a.split(':')[0] === b.split(':')[0], // compare only the type prefix
			);

			const extracted = transform.extract({ type: 'test', data: 123 });
			assert.strictEqual(extracted, 'test:123');

			// Same type prefix should be equal
			assert.strictEqual(transform.equals('test:123', 'test:456'), true);
			// Different type prefix should not be equal
			assert.strictEqual(transform.equals('test:123', 'other:123'), false);
		});
	});

	suite('LogAdapter', () => {
		test('createInitial creates valid log entry', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const initial: TestObject = { name: 'test', count: 0, items: [] };
			const buffer = adapter.createInitial(initial);

			const content = buffer.toString();
			const entry = JSON.parse(content.trim());
			assert.strictEqual(entry.kind, 0); // EntryKind.Initial
			assert.deepStrictEqual(entry.v, initial);
		});

		test('read reconstructs initial state', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const initial: TestObject = { name: 'test', count: 5, items: [{ id: 'a', value: 1 }] };
			const buffer = adapter.createInitial(initial);

			const reader = new Adapt.ObjectMutationLog(schema);
			const result = reader.read(buffer);

			assert.deepStrictEqual(result, initial);
		});

		test('write returns empty data when no changes', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const obj: TestObject = { name: 'test', count: 0, items: [] };
			adapter.createInitial(obj);

			const result = adapter.write(obj);
			assert.strictEqual(result.op, 'append');
			assert.strictEqual(result.data.toString(), '');
		});

		test('write detects primitive changes', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const obj: TestObject = { name: 'test', count: 0, items: [] };
			adapter.createInitial(obj);

			const updated = { ...obj, count: 10 };
			const result = adapter.write(updated);

			assert.strictEqual(result.op, 'append');
			const entry = JSON.parse(result.data.toString().trim());
			assert.strictEqual(entry.kind, 1); // EntryKind.Set
			assert.deepStrictEqual(entry.k, ['count']);
			assert.strictEqual(entry.v, 10);
		});

		test('write detects array append', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const obj: TestObject = { name: 'test', count: 0, items: [{ id: 'a', value: 1 }] };
			adapter.createInitial(obj);

			const updated: TestObject = { ...obj, items: [...obj.items, { id: 'b', value: 2 }] };
			const result = adapter.write(updated);

			const entry = JSON.parse(result.data.toString().trim());
			assert.strictEqual(entry.kind, 2); // EntryKind.Push
			assert.deepStrictEqual(entry.k, ['items']);
			assert.deepStrictEqual(entry.v, [{ id: 'b', value: 2 }]);
			assert.strictEqual(entry.i, undefined);
		});

		test('write detects array append nested', () => {
			type Item = { id: string; value: number[] };
			const itemSchema = Adapt.object<Item, Item>({
				id: Adapt.t(i => i.id, Adapt.key()),
				value: Adapt.t(i => i.value, Adapt.array(Adapt.value())),
			});

			type TestObject = { items: Item[] };
			const schema = Adapt.object<TestObject, TestObject>({
				items: Adapt.t(o => o.items, Adapt.array(itemSchema)),
			});

			const adapter = new Adapt.ObjectMutationLog(schema);

			adapter.createInitial({ items: [{ id: 'a', value: [1, 2] }] });


			const result1 = adapter.write({ items: [{ id: 'a', value: [1, 2, 3] }] });
			adapter.confirmWrite();
			assert.deepStrictEqual(
				JSON.parse(result1.data.toString().trim()),
				{ kind: 2, k: ['items', 0, 'value'], v: [3] },
			);

			const result2 = adapter.write({ items: [{ id: 'b', value: [1, 2, 3] }] });
			assert.deepStrictEqual(
				JSON.parse(result2.data.toString().trim()),
				{ kind: 2, k: ['items'], i: 0, v: [{ id: 'b', value: [1, 2, 3] }] },
			);
		});

		test('write detects array truncation', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const obj: TestObject = { name: 'test', count: 0, items: [{ id: 'a', value: 1 }, { id: 'b', value: 2 }] };
			adapter.createInitial(obj);

			const updated: TestObject = { ...obj, items: [obj.items[0]] };
			const result = adapter.write(updated);

			const entry = JSON.parse(result.data.toString().trim());
			assert.strictEqual(entry.kind, 2); // EntryKind.Push
			assert.deepStrictEqual(entry.k, ['items']);
			assert.strictEqual(entry.i, 1);
			assert.strictEqual(entry.v, undefined);
		});

		test('write detects array item modification and recurses into object', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const obj: TestObject = {
				name: 'test',
				count: 0,
				items: [{ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'c', value: 3 }]
			};
			adapter.createInitial(obj);

			// Modify middle item - key 'id' matches, so we recurse to set the 'value' property
			const updated: TestObject = {
				...obj,
				items: [{ id: 'a', value: 1 }, { id: 'b', value: 999 }, { id: 'c', value: 3 }]
			};
			const result = adapter.write(updated);

			const entry = JSON.parse(result.data.toString().trim());
			assert.strictEqual(entry.kind, 1); // EntryKind.Set - setting individual property
			assert.deepStrictEqual(entry.k, ['items', 1, 'value']);
			assert.strictEqual(entry.v, 999);
		});

		test('read applies multiple entries correctly', () => {
			const schema = createTestSchema();
			const initial: TestObject = { name: 'test', count: 0, items: [] };

			// Build log manually
			const entries = [
				{ kind: 0, v: initial },
				{ kind: 1, k: ['count'], v: 5 },
				{ kind: 2, k: ['items'], v: [{ id: 'a', value: 1 }] },
				{ kind: 2, k: ['items'], v: [{ id: 'b', value: 2 }] },
			];
			const logContent = entries.map(e => JSON.stringify(e)).join('\n') + '\n';

			const adapter = new Adapt.ObjectMutationLog(schema);
			const result = adapter.read(VSBuffer.fromString(logContent));

			assert.strictEqual(result.count, 5);
			assert.strictEqual(result.items.length, 2);
			assert.deepStrictEqual(result.items[0], { id: 'a', value: 1 });
			assert.deepStrictEqual(result.items[1], { id: 'b', value: 2 });
		});

		test('roundtrip preserves data through multiple updates', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const initial: TestObject = { name: 'test', count: 0, items: [] };
			const updates: TestObject[] = [
				{ name: 'test', count: 1, items: [] },
				{ name: 'test', count: 1, items: [{ id: 'a', value: 10 }] },
				{ name: 'test', count: 2, items: [{ id: 'a', value: 10 }, { id: 'b', value: 20 }] },
				{ name: 'test', count: 2, items: [{ id: 'a', value: 10 }] }, // Remove item
			];

			const result = simulateFileRoundtrip(adapter, initial, updates);
			assert.deepStrictEqual(result, updates[updates.length - 1]);
		});

		test('compacts log when entry count exceeds threshold', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema, 3); // Compact after 3 entries

			const obj: TestObject = { name: 'test', count: 0, items: [] };
			adapter.createInitial(obj); // Entry 1

			adapter.write({ ...obj, count: 1 }); // Entry 2
			adapter.confirmWrite();
			adapter.write({ ...obj, count: 2 }); // Entry 3
			adapter.confirmWrite();

			const before = adapter.write({ ...obj, count: 3 });
			adapter.confirmWrite();
			assert.strictEqual(before.op, 'append');

			// This should trigger compaction
			const result = adapter.write({ ...obj, count: 4 });
			assert.strictEqual(result.op, 'replace');

			// Verify the compacted log only has initial entry
			const lines = result.data.toString().split('\n').filter(l => l.trim());
			assert.strictEqual(lines.length, 1);
			const entry = JSON.parse(lines[0]);
			assert.strictEqual(entry.kind, 0); // EntryKind.Initial
		});

		test('handles deepCompare property changes', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const obj: TestObject = { name: 'test', count: 0, items: [], metadata: { tags: ['a'] } };
			adapter.createInitial(obj);

			const updated: TestObject = { ...obj, metadata: { tags: ['a', 'b'] } };
			const result = adapter.write(updated);

			const entry = JSON.parse(result.data.toString().trim());
			assert.strictEqual(entry.kind, 1); // EntryKind.Set
			assert.deepStrictEqual(entry.k, ['metadata']);
			assert.deepStrictEqual(entry.v, { tags: ['a', 'b'] });
		});

		test('handles differentiated property changes', () => {
			// Schema with a differentiated transform that extracts a string
			// but uses a custom equals that only checks the prefix
			interface DiffObj {
				data: { type: string; version: number };
			}
			const schema = Adapt.object<DiffObj, { data: string }>({
				data: Adapt.t(
					o => o.data,
					Adapt.v<{ type: string; version: number }, string>(
						obj => `${obj.type}:${obj.version}`,
						(a, b) => a.split(':')[0] === b.split(':')[0], // compare only the type prefix
					)
				),
			});

			const adapter = new Adapt.ObjectMutationLog(schema);

			// Initial state: 'foo:1'
			adapter.createInitial({ data: { type: 'foo', version: 1 } });

			// Change type from 'foo' to 'bar' - should detect change (different prefix)
			const result1 = adapter.write({ data: { type: 'bar', version: 2 } });
			adapter.confirmWrite();
			assert.notStrictEqual(result1.data.toString(), '', 'different type should trigger change');
			const entry1 = JSON.parse(result1.data.toString().trim());
			assert.strictEqual(entry1.kind, 1); // EntryKind.Set
			assert.deepStrictEqual(entry1.k, ['data']);
			assert.strictEqual(entry1.v, 'bar:2');

			// Change version but keep type 'bar' - should NOT detect change (same prefix)
			const result2 = adapter.write({ data: { type: 'bar', version: 3 } });
			assert.strictEqual(result2.data.toString(), '', 'same type prefix should not trigger change');
		});

		test('read throws on empty log file', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			assert.throws(() => adapter.read(VSBuffer.fromString('')), /Empty log file/);
		});

		test('write without prior read creates initial entry', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const obj: TestObject = { name: 'test', count: 5, items: [] };
			const result = adapter.write(obj);

			assert.strictEqual(result.op, 'replace');
			const entry = JSON.parse(result.data.toString().trim());
			assert.strictEqual(entry.kind, 0); // EntryKind.Initial
		});

		test('sealed objects skip non-key field comparison when both are sealed', () => {
			interface SealedItem {
				id: string;
				value: number;
				isSealed: boolean;
			}

			interface SealedTestObject {
				items: SealedItem[];
			}

			const itemSchema = Adapt.object<SealedItem, SealedItem>({
				id: Adapt.t(i => i.id, Adapt.key()),
				value: Adapt.t(i => i.value, Adapt.value()),
				isSealed: Adapt.t(i => i.isSealed, Adapt.value()),
			}, {
				sealed: (obj) => obj.isSealed,
			});

			const schema = Adapt.object<SealedTestObject, SealedTestObject>({
				items: Adapt.t(o => o.items, Adapt.array(itemSchema)),
			});

			const adapter = new Adapt.ObjectMutationLog(schema);

			// Initial state with a sealed item
			adapter.createInitial({ items: [{ id: 'a', value: 1, isSealed: true }] });

			// Change value on sealed item - should NOT be detected because both are sealed
			const result1 = adapter.write({ items: [{ id: 'a', value: 999, isSealed: true }] });
			assert.strictEqual(result1.data.toString(), '', 'sealed item value change should be ignored');
		});

		test('sealed objects still detect key changes', () => {
			interface SealedItem {
				id: string;
				value: number;
				isSealed: boolean;
			}

			interface SealedTestObject {
				items: SealedItem[];
			}

			const itemSchema = Adapt.object<SealedItem, SealedItem>({
				id: Adapt.t(i => i.id, Adapt.key()),
				value: Adapt.t(i => i.value, Adapt.value()),
				isSealed: Adapt.t(i => i.isSealed, Adapt.value()),
			}, {
				sealed: (obj) => obj.isSealed,
			});

			const schema = Adapt.object<SealedTestObject, SealedTestObject>({
				items: Adapt.t(o => o.items, Adapt.array(itemSchema)),
			});

			const adapter = new Adapt.ObjectMutationLog(schema);

			// Initial state with a sealed item
			adapter.createInitial({ items: [{ id: 'a', value: 1, isSealed: true }] });

			// Change key on sealed item - SHOULD be detected (replacement)
			const result = adapter.write({ items: [{ id: 'b', value: 1, isSealed: true }] });
			assert.notStrictEqual(result.data.toString(), '', 'key change should be detected even when sealed');

			const entry = JSON.parse(result.data.toString().trim());
			assert.strictEqual(entry.kind, 2); // EntryKind.Push (array replacement)
		});

		test('sealed objects diff normally when one is not sealed', () => {
			interface SealedItem {
				id: string;
				value: number;
				isSealed: boolean;
			}

			interface SealedTestObject {
				items: SealedItem[];
			}

			const itemSchema = Adapt.object<SealedItem, SealedItem>({
				id: Adapt.t(i => i.id, Adapt.key()),
				value: Adapt.t(i => i.value, Adapt.value()),
				isSealed: Adapt.t(i => i.isSealed, Adapt.value()),
			}, {
				sealed: (obj) => obj.isSealed,
			});

			const schema = Adapt.object<SealedTestObject, SealedTestObject>({
				items: Adapt.t(o => o.items, Adapt.array(itemSchema)),
			});

			const adapter = new Adapt.ObjectMutationLog(schema);

			// Initial state with a non-sealed item
			adapter.createInitial({ items: [{ id: 'a', value: 1, isSealed: false }] });

			// Change value - should be detected since prev is not sealed
			const result1 = adapter.write({ items: [{ id: 'a', value: 999, isSealed: false }] });
			assert.notStrictEqual(result1.data.toString(), '', 'non-sealed item should detect value change');

			const entry = JSON.parse(result1.data.toString().trim());
			assert.strictEqual(entry.kind, 1); // EntryKind.Set
			assert.deepStrictEqual(entry.k, ['items', 0, 'value']);
			assert.strictEqual(entry.v, 999);
		});

		test('sealed transition from unsealed to sealed detects final changes', () => {
			interface SealedItem {
				id: string;
				value: number;
				isSealed: boolean;
			}

			interface SealedTestObject {
				items: SealedItem[];
			}

			const itemSchema = Adapt.object<SealedItem, SealedItem>({
				id: Adapt.t(i => i.id, Adapt.key()),
				value: Adapt.t(i => i.value, Adapt.value()),
				isSealed: Adapt.t(i => i.isSealed, Adapt.value()),
			}, {
				sealed: (obj) => obj.isSealed,
			});

			const schema = Adapt.object<SealedTestObject, SealedTestObject>({
				items: Adapt.t(o => o.items, Adapt.array(itemSchema)),
			});

			const adapter = new Adapt.ObjectMutationLog(schema);

			// Initial state with a non-sealed item
			adapter.createInitial({ items: [{ id: 'a', value: 1, isSealed: false }] });

			// Transition to sealed with value change - should detect changes since prev was not sealed
			const result = adapter.write({ items: [{ id: 'a', value: 999, isSealed: true }] });
			assert.notStrictEqual(result.data.toString(), '', 'transition to sealed should detect value change');

			// Should have two entries - one for value, one for isSealed
			const lines = result.data.toString().trim().split('\n');
			assert.strictEqual(lines.length, 2, 'should have two change entries');
		});

		test('write detects property set to undefined', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const initial: TestObject = { name: 'test', count: 5, items: [], metadata: { tags: ['foo'] } };

			const result = simulateFileRoundtrip(adapter, initial, [
				{ name: 'test', count: 10, items: [], metadata: { tags: ['foo'] } },
				{ name: 'test', count: undefined, items: [], metadata: undefined },
			]);
			assert.deepStrictEqual(result, { name: 'test', count: undefined, items: [], metadata: undefined });

			const result2 = simulateFileRoundtrip(adapter, initial, [
				{ name: 'test', count: 10, items: [], metadata: { tags: ['foo'] } },
				{ name: 'test', count: undefined, items: [], metadata: undefined },
				{ name: 'test', count: 12, items: [], metadata: { tags: ['bar'] } },
			]);
			assert.deepStrictEqual(result2, { name: 'test', count: 12, items: [], metadata: { tags: ['bar'] } });
		});

		test('delete followed by set restores property', () => {
			const schema = createTestSchema();
			const initial: TestObject = { name: 'test', count: 0, items: [], metadata: { tags: ['a'] } };

			// Build log with delete then set
			const entries = [
				{ kind: 0, v: initial },
				{ kind: 3, k: ['metadata'] }, // Delete
				{ kind: 1, k: ['metadata'], v: { tags: ['b', 'c'] } }, // Set to new value
			];
			const logContent = entries.map(e => JSON.stringify(e)).join('\n') + '\n';

			const adapter = new Adapt.ObjectMutationLog(schema);
			const result = adapter.read(VSBuffer.fromString(logContent));

			assert.deepStrictEqual(result.metadata, { tags: ['b', 'c'] });
		});

		test('write without confirmWrite resets to initial on next write', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const obj: TestObject = { name: 'test', count: 0, items: [] };

			// First write (no createInitial) — produces Initial replace
			const result1 = adapter.write(obj);
			assert.strictEqual(result1.op, 'replace');
			// Do NOT confirm — simulates a failed persist

			// Next write should produce a full replace again since state was not committed
			const result2 = adapter.write({ ...obj, count: 2 });
			assert.deepStrictEqual(
				{ op: result2.op, entry: JSON.parse(result2.data.toString().trim()) },
				{ op: 'replace', entry: { kind: 0, v: { name: 'test', count: 2, items: [] } } },
			);
		});

		test('confirmWrite commits state so next write is incremental', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const obj: TestObject = { name: 'test', count: 0, items: [] };
			adapter.createInitial(obj);

			adapter.write({ ...obj, count: 1 });
			adapter.confirmWrite();

			// Next write should be an incremental append
			const result = adapter.write({ ...obj, count: 2 });
			assert.deepStrictEqual(
				{ op: result.op, entry: JSON.parse(result.data.toString().trim()) },
				{ op: 'append', entry: { kind: 1, k: ['count'], v: 2 } },
			);
		});

		test('read throws on log file missing initial entry', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const logContent = JSON.stringify({ kind: 1, k: ['count'], v: 5 }) + '\n';
			assert.throws(() => adapter.read(VSBuffer.fromString(logContent)), /missing an initial entry/);
		});

		test('failed first write followed by successful write produces valid roundtrip', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const initial: TestObject = { name: 'test', count: 0, items: [] };

			// First write "fails" — data not persisted, no confirmWrite
			const r1 = adapter.write(initial);
			assert.strictEqual(r1.op, 'replace');
			// skip confirmWrite — simulates failed persist

			// Second write recovers — produces a full replace again
			const r2 = adapter.write({ ...initial, count: 3 });
			assert.strictEqual(r2.op, 'replace');
			adapter.confirmWrite();
			const fileContent = r2.data;

			// Read back should give the last committed state
			const reader = new Adapt.ObjectMutationLog(createTestSchema());
			const result = reader.read(fileContent);
			assert.strictEqual(result.count, 3);
		});

		test('unconfirmed append after createInitial still diffs against initial', () => {
			const schema = createTestSchema();
			const adapter = new Adapt.ObjectMutationLog(schema);

			const obj: TestObject = { name: 'test', count: 0, items: [] };
			let fileContent = adapter.createInitial(obj);

			// Write but do NOT confirm
			const r1 = adapter.write({ ...obj, count: 1 });
			assert.strictEqual(r1.op, 'append');
			// skip confirmWrite — simulates failed persist, data not appended to file

			// Next write diffs against the createInitial state (count: 0)
			const r2 = adapter.write({ ...obj, count: 2 });
			assert.strictEqual(r2.op, 'append');
			adapter.confirmWrite();
			fileContent = VSBuffer.concat([fileContent, r2.data]);

			const reader = new Adapt.ObjectMutationLog(createTestSchema());
			const result = reader.read(fileContent);
			assert.strictEqual(result.count, 2);
		});
	});

	suite('persistence size safety net', () => {
		test('makeTruncatingReplacer truncates an oversized string', () => {
			const big = 'x'.repeat(2 * 1024 * 1024);
			const obj = { content: big, label: 'ok' };
			const json = JSON.stringify(obj, Adapt.makeTruncatingReplacer(1024 * 1024, 10 * 1024 * 1024));
			const parsed = JSON.parse(json);
			assert.notStrictEqual(parsed.content, big);
			assert.ok(parsed.content.startsWith('[VS Code:'));
			assert.strictEqual(parsed.label, 'ok');
		});

		test('makeTruncatingReplacer respects total budget without overshooting', () => {
			const STRING_CAP = 1024 * 1024;
			const TOTAL_CAP = 1024 * 1024;
			const medium = 'y'.repeat(200 * 1024); // under per-string cap
			const obj: any = {};
			for (let i = 0; i < 20; i++) {
				obj[`k${i}`] = medium;
			}
			const json = JSON.stringify(obj, Adapt.makeTruncatingReplacer(STRING_CAP, TOTAL_CAP));
			const parsed = JSON.parse(json);
			// Sum of preserved strings must not exceed the total budget.
			const preservedChars = Object.values(parsed)
				.filter((v): v is string => typeof v === 'string' && v === medium)
				.reduce((sum, v) => sum + v.length, 0);
			assert.ok(preservedChars <= TOTAL_CAP, `preserved ${preservedChars} chars exceeded budget ${TOTAL_CAP}`);
			// Leading keys intact, later replaced with total-budget marker
			assert.strictEqual(parsed.k0, medium);
			assert.ok(Object.values(parsed).some(v => typeof v === 'string' && (v as string).includes('entry exceeded size budget')));
		});

		test('stringifyEntryWithFallback succeeds with no overhead on small entries', () => {
			const entry = { kind: 0, v: { foo: 'bar', n: 42 } };
			const out = Adapt.stringifyEntryWithFallback(entry);
			assert.strictEqual(out, JSON.stringify(entry));
		});

		test('stringifyEntryWithFallback rethrows non-RangeError', () => {
			const circular: any = {};
			circular.self = circular; // JSON.stringify throws TypeError on circulars
			assert.throws(() => Adapt.stringifyEntryWithFallback(circular), TypeError);
		});

		test('stringifyEntryWithFallback recovers when JSON.stringify throws RangeError', () => {
			// Use toJSON to force a RangeError on the first stringify pass,
			// then succeed on the retry. Avoids needing 500+ MiB of allocations.
			let calls = 0;
			const entry = {
				toJSON() {
					calls++;
					if (calls === 1) {
						throw new RangeError('Invalid string length');
					}
					return { content: 'recovered' };
				},
			};
			const out = Adapt.stringifyEntryWithFallback(entry);
			assert.strictEqual(calls, 2, 'should have been called twice (initial + retry)');
			assert.deepStrictEqual(JSON.parse(out), { content: 'recovered' });
		});

		test('stringifyEntryWithFallback applies truncating replacer on RangeError retry', () => {
			// Same trick, but the recovered payload contains an oversized
			// string that must be truncated by the replacer on the retry.
			const big = 'x'.repeat(2 * 1024 * 1024); // 2 MiB, over the 1 MiB per-string cap
			let calls = 0;
			const entry = {
				toJSON() {
					calls++;
					if (calls === 1) {
						throw new RangeError('Invalid string length');
					}
					return { content: big, label: 'ok' };
				},
			};
			const out = Adapt.stringifyEntryWithFallback(entry);
			const parsed = JSON.parse(out);
			assert.notStrictEqual(parsed.content, big);
			assert.ok(parsed.content.startsWith('[VS Code:'), `unexpected: ${parsed.content.slice(0, 80)}`);
			assert.strictEqual(parsed.label, 'ok');
		});

		test('deepCloneWithFallback returns a structural clone on the common path', () => {
			const original = { a: 1, nested: { b: 'two', list: [1, 2, 3] } };
			const clone = Adapt.deepCloneWithFallback(original);
			assert.deepStrictEqual(clone, original);
			assert.notStrictEqual(clone, original);
			assert.notStrictEqual(clone.nested, original.nested);
		});

		test('deepCloneWithFallback recovers from RangeError during the clone', () => {
			// The value() transform deep-clones extracted objects on every write,
			// *before* any entry is serialized. A single oversized field used to
			// throw RangeError here and lose the whole session (#322364). The clone
			// must instead truncate and succeed.
			const big = 'x'.repeat(2 * 1024 * 1024); // 2 MiB, over the 1 MiB per-string cap
			let calls = 0;
			const value: { huge: string; label: string; toJSON(): { huge: string; label: string } } = {
				huge: big,
				label: 'ok',
				toJSON() {
					calls++;
					if (calls === 1) {
						throw new RangeError('Invalid string length');
					}
					return { huge: big, label: 'ok' };
				},
			};
			const clone = Adapt.deepCloneWithFallback(value);
			assert.strictEqual(calls, 2, 'should have been called twice (initial + retry)');
			assert.strictEqual(clone.label, 'ok');
			assert.notStrictEqual(clone.huge, big);
			assert.ok(clone.huge.startsWith('[VS Code:'), `unexpected: ${clone.huge.slice(0, 80)}`);
		});

		test('value().extract recovers when the deep-clone throws RangeError', () => {
			// End-to-end: an oversized object flowing through a value() transform
			// (as IChatAgentResult.metadata.toolCallResults does) must not throw.
			const big = 'x'.repeat(2 * 1024 * 1024);
			let calls = 0;
			const huge = {
				kept: 'meta',
				toJSON() {
					calls++;
					if (calls === 1) {
						throw new RangeError('Invalid string length');
					}
					return { dump: big, kept: 'meta' };
				},
			};
			const transform = Adapt.value<typeof huge, { dump: string; kept: string }>((a, b) => a.dump === b.dump && a.kept === b.kept);
			const extracted = transform.extract(huge);
			assert.strictEqual(calls, 2);
			assert.strictEqual(extracted.kept, 'meta');
			assert.ok(extracted.dump.startsWith('[VS Code:'));
		});
	});
});
