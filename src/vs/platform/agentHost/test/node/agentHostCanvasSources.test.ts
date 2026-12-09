/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import type { IAgentCanvasInfo } from '../../common/agent.js';
import { buildCanvasUri } from '../../common/canvasUri.js';
import { buildDefaultChatUri, SessionStatus, type SessionSummary } from '../../common/state/sessionState.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { AgentHostCanvasCloseReason, AgentHostCanvasSources, type AgentHostCanvasSourceOpenResult, type IAgentHostCanvasChat, type IAgentHostCanvasAction, type IAgentHostCanvasActionResult, type IAgentHostCanvasSource, type IAgentHostCanvasSourceCloseRequest, type IAgentHostCanvasSourceEnsureRequest, type IAgentHostCanvasSourceInvokeRequest, type IAgentHostCanvasSourceOpenRequest } from '../../node/agentHostCanvasSources.js';

class FakeCanvasSource implements IAgentHostCanvasSource {
	private readonly _onDidChangeCanvases = new Emitter<void>();
	readonly onDidChangeCanvases = this._onDidChangeCanvases.event;
	readonly opened: IAgentHostCanvasSourceOpenRequest[] = [];
	readonly closed: Pick<IAgentHostCanvasSourceCloseRequest, 'instanceId' | 'reason'>[] = [];
	readonly invoked: IAgentHostCanvasSourceInvokeRequest[] = [];
	readonly ensured: string[] = [];
	canvases: readonly IAgentCanvasInfo[] = [{ canvasId: 'preview', extensionId: 'pkg', extensionSource: 'unknown', displayName: 'Preview', description: 'A preview', actionCount: 0 }];
	openResult: () => Promise<AgentHostCanvasSourceOpenResult> = async () => ({ kind: 'opened', content: { uri: 'http://127.0.0.1:1/preview', title: 'Preview' } });

	constructor(readonly id: string) { }

	async listCanvases(_chat: IAgentHostCanvasChat, _token: CancellationToken): Promise<readonly IAgentCanvasInfo[]> {
		return this.canvases;
	}

	async openCanvas(request: IAgentHostCanvasSourceOpenRequest, _token: CancellationToken): Promise<AgentHostCanvasSourceOpenResult> {
		this.opened.push(request);
		return this.openResult();
	}

	async closeCanvas(request: IAgentHostCanvasSourceCloseRequest): Promise<void> {
		this.closed.push({ instanceId: request.instanceId, reason: request.reason });
	}

	async ensureCanvas(request: IAgentHostCanvasSourceEnsureRequest): Promise<void> {
		this.ensured.push(request.instanceId);
	}

	async listActions(): Promise<readonly IAgentHostCanvasAction[]> {
		return [{ name: 'refresh', description: 'Refreshes.', inputSchema: { type: 'object' } }];
	}

	async invokeAction(request: IAgentHostCanvasSourceInvokeRequest): Promise<IAgentHostCanvasActionResult> {
		this.invoked.push(request);
		return { text: `ran ${request.action}`, isError: false };
	}

	fireChange(): void {
		this._onDidChangeCanvases.fire();
	}

	dispose(): void {
		this._onDidChangeCanvases.dispose();
	}
}

suite('AgentHostCanvasSources', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const sessionUri = URI.from({ scheme: 'claude', path: '/canvas-session' }).toString();
	const chatUri = buildDefaultChatUri(sessionUri);
	const owner = { session: URI.parse(sessionUri), chat: URI.parse(chatUri) };
	let manager: AgentHostStateManager;
	let sources: AgentHostCanvasSources;
	let source: FakeCanvasSource;

	function createSummary(): SessionSummary & { readonly defaultChat: string } {
		return {
			resource: sessionUri,
			defaultChat: chatUri,
			provider: 'claude',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			project: { uri: 'file:///test-project', displayName: 'Test Project' },
		};
	}

	function request(resource: string, extensionId = 'host:packages:pkg') {
		return { session: URI.parse(sessionUri), chat: URI.parse(chatUri), resource, extensionId, canvasId: 'preview' };
	}

	function registerSource(candidate: FakeCanvasSource = source) {
		const registration = sources.registerSource(candidate);
		disposables.add(registration);
		return registration;
	}

	setup(() => {
		manager = disposables.add(new AgentHostStateManager(new NullLogService()));
		manager.createSession(createSummary());
		sources = disposables.add(new AgentHostCanvasSources(manager, new NullLogService()));
		source = new FakeCanvasSource('packages');
		disposables.add({ dispose: () => source.dispose() });
	});

	test('lists the declarations of every source under host-qualified extension ids and skips a failing source', async () => {
		const failing = new FakeCanvasSource('failing');
		failing.listCanvases = async () => { throw new Error('boom'); };
		registerSource();
		registerSource(failing);
		const listed = await sources.listCanvases({ session: URI.parse(sessionUri), chat: URI.parse(chatUri) });
		assert.deepStrictEqual(listed.map(canvas => [canvas.extensionId, canvas.canvasId]), [['host:packages:pkg', 'preview']]);
	});

	test('a source id must be unique and cannot contain the id separator', () => {
		registerSource();
		assert.deepStrictEqual([
			() => sources.registerSource(new FakeCanvasSource('packages')),
			() => sources.registerSource(new FakeCanvasSource('a:b')),
			() => sources.registerSource(new FakeCanvasSource('')),
		].map(register => { try { register(); return undefined; } catch (error) { return (error as Error).message; } }), [
			`Canvas source already registered: 'packages'`,
			`Invalid canvas source id: 'a:b'`,
			`Invalid canvas source id: ''`,
		]);
	});

	test('opening publishes the canvas through the state manager and closing releases it at the source', async () => {
		registerSource();
		const resource = buildCanvasUri(URI.parse(chatUri), 'one').toString();
		const result = await sources.openCanvas(request(resource));
		const instanceId = source.opened[0].instanceId;
		const published = { state: manager.getCanvas(resource)?.state, membership: manager.getChatState(chatUri)?.canvases, open: sources.getOpenCanvases(chatUri) };
		const again = await sources.openCanvas(request(resource));
		await sources.closeCanvas(resource, owner);
		assert.deepStrictEqual({ result, again, opened: source.opened.length, published, closed: source.closed, after: [manager.getChatState(chatUri)?.canvases, sources.hasCanvas(resource, owner)] }, {
			result: { kind: 'opened' },
			again: { kind: 'opened' },
			opened: 1,
			published: {
				state: { instanceId, extensionId: 'host:packages:pkg', canvasId: 'preview', title: 'Preview', uri: 'http://127.0.0.1:1/preview', url: 'http://127.0.0.1:1/preview' },
				membership: [{ resource }],
				open: [{ resource, chat: chatUri, extensionId: 'host:packages:pkg', canvasId: 'preview', instanceId }],
			},
			closed: [{ instanceId, reason: AgentHostCanvasCloseReason.Disposed }],
			after: [undefined, false],
		});
	});

	test('only the chat and session that opened a canvas can see or close it', async () => {
		registerSource();
		const resource = buildCanvasUri(URI.parse(chatUri), 'owned').toString();
		await sources.openCanvas(request(resource));
		const otherChat = { session: owner.session, chat: URI.parse('claude:/canvas-session/chat/other') };
		const otherSession = { session: URI.parse('claude:/other-session'), chat: owner.chat };
		const known = [owner, otherChat, otherSession].map(candidate => sources.hasCanvas(resource, candidate));
		await sources.closeCanvas(resource, otherChat);
		await sources.closeCanvas(resource, otherSession);
		const stillOpen = [sources.hasCanvas(resource, owner), source.closed.length];
		await sources.closeCanvas(resource, owner);
		assert.deepStrictEqual({ known, stillOpen, closed: source.closed.length }, { known: [true, false, false], stillOpen: [true, 0], closed: 1 });
	});

	test('a canvas that cannot be published is released at the source and a later open starts again', async () => {
		registerSource();
		const resource = buildCanvasUri(URI.parse(chatUri), 'unpublishable').toString();
		const publish = manager.setHostCanvas.bind(manager);
		manager.setHostCanvas = () => { throw new Error('channel is bound to another chat'); };
		const error = await sources.openCanvas(request(resource)).then(() => 'opened', (e: Error) => e.message);
		const afterFailure = [sources.hasCanvas(resource, owner), source.closed.map(closed => closed.reason)];
		manager.setHostCanvas = publish;
		const retry = await sources.openCanvas(request(resource));
		assert.deepStrictEqual({ error, afterFailure, retry, opened: source.opened.length }, {
			error: 'channel is bound to another chat',
			afterFailure: [false, [AgentHostCanvasCloseReason.Disposed]],
			retry: { kind: 'opened' },
			opened: 2,
		});
	});

	test('opening a canvas that is already open lets its source restore it', async () => {
		registerSource();
		const resource = buildCanvasUri(URI.parse(chatUri), 'again').toString();
		await sources.openCanvas(request(resource));
		const again = await sources.openCanvas(request(resource));
		assert.deepStrictEqual({ again, ensured: source.ensured, opened: source.opened.length }, { again: { kind: 'opened' }, ensured: [source.opened[0].instanceId], opened: 1 });
	});

	test('an update from the source changes what the canvas shows until it closes', async () => {
		registerSource();
		const resource = buildCanvasUri(URI.parse(chatUri), 'update').toString();
		await sources.openCanvas(request(resource));
		const [{ update }] = source.opened;
		update({ status: 'ready', uri: undefined });
		const updated = manager.getCanvas(resource)?.state;
		await sources.closeCanvas(resource, owner);
		update({ title: 'Too late' });
		assert.deepStrictEqual({ updated, afterClose: manager.getCanvas(resource) }, {
			updated: { instanceId: source.opened[0].instanceId, extensionId: 'host:packages:pkg', canvasId: 'preview', title: 'Preview', status: 'ready' },
			afterClose: undefined,
		});
	});

	test('a failed open leaves nothing behind, whether the source threw or declined', async () => {
		registerSource();
		const declined = buildCanvasUri(URI.parse(chatUri), 'declined').toString();
		const thrown = buildCanvasUri(URI.parse(chatUri), 'thrown').toString();
		source.openResult = async () => ({ kind: 'failed', failure: 'startFailed' });
		const declinedResult = await sources.openCanvas(request(declined));
		source.openResult = async () => { throw new Error('boom'); };
		const thrownError = await sources.openCanvas(request(thrown)).catch(error => (error as Error).message);
		assert.deepStrictEqual({ declinedResult, thrownError, open: [sources.hasCanvas(declined, owner), sources.hasCanvas(thrown, owner)], closed: source.closed }, {
			declinedResult: { kind: 'failed', failure: 'startFailed' },
			thrownError: 'boom',
			open: [false, false],
			closed: [],
		});
	});

	test('ending the chat or the source closes its canvases', async () => {
		const registration = registerSource();
		const chatCanvas = buildCanvasUri(URI.parse(chatUri), 'chat').toString();
		await sources.openCanvas(request(chatCanvas));
		manager.removeSession(sessionUri);
		const afterChat = [...source.closed];
		manager.createSession(createSummary());
		const sourceCanvas = buildCanvasUri(URI.parse(chatUri), 'source').toString();
		await sources.openCanvas(request(sourceCanvas));
		registration.dispose();
		await Promise.resolve();
		assert.deepStrictEqual({
			afterChat: afterChat.map(closed => closed.reason),
			all: source.closed.map(closed => closed.reason),
			state: [manager.getCanvas(sourceCanvas), sources.hasSources.get()],
		}, {
			afterChat: [AgentHostCanvasCloseReason.ChatDisposed],
			all: [AgentHostCanvasCloseReason.ChatDisposed, AgentHostCanvasCloseReason.SourceUnregistered],
			state: [undefined, false],
		});
	});

	test('a canvas closed while its source is still opening it is released as soon as the source returns', async () => {
		registerSource();
		const gate = new DeferredPromise<void>();
		source.openResult = async () => {
			await gate.p;
			return { kind: 'opened', content: { uri: 'http://127.0.0.1:1/late' } };
		};
		const resource = buildCanvasUri(URI.parse(chatUri), 'late').toString();
		const opening = sources.openCanvas(request(resource));
		await sources.closeCanvas(resource, owner);
		gate.complete();
		const result = await opening;
		assert.deepStrictEqual({ result, closed: source.closed.map(closed => closed.reason), state: manager.getCanvas(resource) }, {
			result: { kind: 'failed', failure: 'dismissed' },
			closed: [AgentHostCanvasCloseReason.Disposed],
			state: undefined,
		});
	});

	test('input reaches the source, and actions are listed and invoked only within the session that opened the canvas', async () => {
		registerSource();
		const resource = buildCanvasUri(URI.parse(chatUri), 'actions').toString();
		await sources.openCanvas({ ...request(resource), input: { deck: 'a.json' } });
		const [{ instanceId, input }] = source.opened;
		const chat = { session: URI.parse(sessionUri), chat: URI.parse(chatUri) };
		const actions = await sources.listActions(chat, 'host:packages:pkg', 'preview');
		const invoked = await sources.invokeAction({ session: chat.session, instanceId, action: 'refresh', input: { force: true } });
		const otherSession = await sources.invokeAction({ session: URI.parse('claude:/other'), instanceId, action: 'refresh' }).catch(error => (error as Error).message);
		await sources.closeCanvas(resource, owner);
		const afterClose = await sources.invokeAction({ session: chat.session, instanceId, action: 'refresh' }).catch(error => (error as Error).message);
		assert.deepStrictEqual({ input, actions, invoked, otherSession, afterClose, calls: source.invoked.map(call => [call.extensionId, call.canvasId, call.instanceId, call.action, call.input]) }, {
			input: { deck: 'a.json' },
			actions: [{ name: 'refresh', description: 'Refreshes.', inputSchema: { type: 'object' } }],
			invoked: { text: 'ran refresh', isError: false },
			otherSession: `No open canvas has the instanceId "${instanceId}" in this session. Call list_canvas_capabilities to see the open canvases.`,
			afterClose: `No open canvas has the instanceId "${instanceId}" in this session. Call list_canvas_capabilities to see the open canvases.`,
			calls: [['pkg', 'preview', instanceId, 'refresh', { force: true }]],
		});
	});

	test('closing the canvases of one extension leaves those of other extensions open', async () => {
		registerSource();
		const removed = buildCanvasUri(URI.parse(chatUri), 'removed').toString();
		const kept = buildCanvasUri(URI.parse(chatUri), 'kept').toString();
		await sources.openCanvas(request(removed));
		await sources.openCanvas(request(kept, 'host:packages:other'));
		await sources.closeExtensionCanvases('packages', 'pkg');
		assert.deepStrictEqual({ open: sources.getOpenCanvases(chatUri).map(canvas => canvas.resource), closed: source.closed.map(closed => closed.reason) }, {
			open: [kept],
			closed: [AgentHostCanvasCloseReason.ExtensionRemoved],
		});
	});

	test('changes in sources and their declarations are announced', () => {
		const changes: string[] = [];
		disposables.add(sources.onDidChangeCanvases(() => changes.push('changed')));
		const registration = registerSource();
		source.fireChange();
		registration.dispose();
		assert.deepStrictEqual(changes, ['changed', 'changed', 'changed']);
	});
});
