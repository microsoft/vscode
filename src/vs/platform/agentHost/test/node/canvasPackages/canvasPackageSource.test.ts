/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { createInMemoryFileService } from '../../../../files/test/common/inMemoryFileService.js';
import { NullLogService } from '../../../../log/common/log.js';
import { AgentHostCanvasPackageDirectoriesConfigKey, AgentHostCanvasesEnabledConfigKey } from '../../../common/agentHostSchema.js';
import { buildCanvasUri } from '../../../common/canvasUri.js';
import { buildDefaultChatUri, SessionStatus } from '../../../common/state/sessionState.js';
import { AgentConfigurationService } from '../../../node/agentConfigurationService.js';
import { AgentHostCanvasSources } from '../../../node/agentHostCanvasSources.js';
import { AgentHostStateManager } from '../../../node/agentHostStateManager.js';
import type { ICanvasActionResult, ICanvasOpenResult } from '../../../node/canvasPackages/canvasPackageServerClient.js';
import { CanvasPackageSource, MAX_ACTION_RESULT_CHARS, type ICanvasPackageClient } from '../../../node/canvasPackages/canvasPackageSource.js';

let defaultOpenResult: () => Promise<ICanvasOpenResult>;

class FakeClient implements ICanvasPackageClient {
	private readonly _onDidLoseInstances = new Emitter<readonly string[]>();
	readonly onDidLoseInstances = this._onDidLoseInstances.event;
	readonly calls: string[] = [];
	disposed = false;
	openResult: () => Promise<ICanvasOpenResult> = defaultOpenResult;
	actionResult: ICanvasActionResult = { content: [{ type: 'text', text: '{"ok":true}' }], isError: false };

	constructor(readonly id: string) { }

	async open(instanceId: string, input: Readonly<Record<string, unknown>> | undefined, workspaceFolder: string | undefined): Promise<ICanvasOpenResult> {
		this.calls.push(`open ${instanceId} ${JSON.stringify(input)} ${workspaceFolder}`);
		return this.openResult();
	}

	async close(instanceId: string): Promise<void> {
		this.calls.push(`close ${instanceId}`);
	}

	async listActions() {
		this.calls.push('listActions');
		return [{ name: 'set_deck', description: 'Replaces the deck.', inputSchema: { type: 'object', properties: { instanceId: { type: 'string' }, deck: { type: 'object' } }, required: ['instanceId', 'deck'] } }];
	}

	async callAction(name: string, instanceId: string, input: Readonly<Record<string, unknown>> | undefined): Promise<ICanvasActionResult> {
		this.calls.push(`call ${name} ${instanceId} ${JSON.stringify(input)}`);
		return this.actionResult;
	}

	loseInstances(instanceIds: readonly string[]): void {
		this._onDidLoseInstances.fire(instanceIds);
	}

	dispose(): void {
		this.disposed = true;
		this._onDidLoseInstances.dispose();
	}
}

suite('CanvasPackageSource', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const sessionUri = URI.from({ scheme: 'claude', path: '/package-session' }).toString();
	const chatUri = buildDefaultChatUri(sessionUri);
	const owner = { session: URI.parse(sessionUri), chat: URI.parse(chatUri) };
	let manager: AgentHostStateManager;
	let configuration: AgentConfigurationService;
	let sources: AgentHostCanvasSources;
	let clients: Map<string, FakeClient>;
	let source: CanvasPackageSource;
	let fileService: ReturnType<typeof createInMemoryFileService>;

	function manifest(id: string): string {
		return JSON.stringify({ version: 1, id, displayName: `Package ${id}`, description: `The ${id} canvas.`, server: { command: 'node' } });
	}

	async function addPackage(directory: string, id: string): Promise<void> {
		await fileService.writeFile(URI.file(`${directory}/${id}/canvas.json`), VSBuffer.fromString(manifest(id)));
	}

	async function configure(directories: readonly string[], enabled = true): Promise<void> {
		configuration.updateRootConfig({ [AgentHostCanvasesEnabledConfigKey]: enabled, [AgentHostCanvasPackageDirectoriesConfigKey]: directories });
		await source.whenIdle();
	}

	function openRequest(resource: string, id = 'one') {
		return { session: URI.parse(sessionUri), chat: URI.parse(chatUri), resource, extensionId: `host:packages:${id}`, canvasId: id, input: { deckPath: 'deck.json' } };
	}

	function client(id: string): FakeClient {
		return clients.get(id)!;
	}

	setup(() => {
		manager = disposables.add(new AgentHostStateManager(new NullLogService()));
		manager.createSession({
			resource: sessionUri,
			defaultChat: chatUri,
			provider: 'claude',
			title: 'Test',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			project: { uri: 'file:///work/space', displayName: 'Space' },
			workingDirectories: ['file:///work/space'],
		});
		configuration = disposables.add(new AgentConfigurationService(manager, new NullLogService()));
		sources = disposables.add(new AgentHostCanvasSources(manager, new NullLogService()));
		fileService = createInMemoryFileService(disposables, Schemas.file);
		clients = new Map();
		defaultOpenResult = async () => ({ url: 'http://127.0.0.1:4000/one', title: 'Deck', status: 'ready' });
		source = disposables.add(new CanvasPackageSource(canvasPackage => {
			const created = new FakeClient(canvasPackage.manifest.id);
			clients.set(created.id, created);
			return created;
		}, fileService, configuration, sources, new NullLogService()));
	});

	test('is registered exactly while a valid package is configured and canvases are enabled', async () => {
		await addPackage('/packages', 'one');
		const states = [sources.hasSources.get()];
		await configure(['/packages']);
		states.push(sources.hasSources.get());
		const listed = (await sources.listCanvases({ session: URI.parse(sessionUri), chat: URI.parse(chatUri) })).map(canvas => [canvas.extensionId, canvas.canvasId, canvas.displayName]);
		await configure(['/packages'], false);
		states.push(sources.hasSources.get());
		await configure(['/packages']);
		await configure(['/empty']);
		states.push(sources.hasSources.get());
		assert.deepStrictEqual({ states, listed, started: [...clients.keys()] }, {
			states: [false, true, false, false],
			listed: [['host:packages:one', 'one', 'Package one']],
			started: [],
		});
	});

	test('opens with the chat working directory and input, publishes the page, and closes through the package client', async () => {
		await addPackage('/packages', 'one');
		await configure(['/packages']);
		const resource = buildCanvasUri(URI.parse(chatUri), 'a').toString();
		const result = await sources.openCanvas(openRequest(resource));
		const [{ instanceId }] = sources.getOpenCanvases(chatUri);
		const published = manager.getCanvas(resource)?.state;
		await sources.closeCanvas(resource, owner);
		assert.deepStrictEqual({ result, published, calls: client('one').calls }, {
			result: { kind: 'opened' },
			published: { instanceId, extensionId: 'host:packages:one', canvasId: 'one', extensionName: 'Package one', title: 'Deck', status: 'ready', uri: 'http://127.0.0.1:4000/one', url: 'http://127.0.0.1:4000/one' },
			calls: [`open ${instanceId} {"deckPath":"deck.json"} ${URI.file('/work/space').fsPath}`, `close ${instanceId}`],
		});
	});

	test('a failing open rejects with the server message and leaves no canvas', async () => {
		await addPackage('/packages', 'one');
		await configure(['/packages']);
		defaultOpenResult = async () => { throw new Error('Canvas "one" failed to open: the deck file is corrupt.'); };
		const resource = buildCanvasUri(URI.parse(chatUri), 'bad').toString();
		const error = await sources.openCanvas(openRequest(resource)).then(() => 'opened', (e: Error) => e.message);
		assert.deepStrictEqual({ error, open: sources.getOpenCanvases(chatUri), published: manager.getCanvas(resource) }, {
			error: 'Canvas "one" failed to open: the deck file is corrupt.',
			open: [],
			published: undefined,
		});
	});

	test('a lost server clears the page, and the next action opens the same instance again', async () => {
		await addPackage('/packages', 'one');
		await configure(['/packages']);
		const resource = buildCanvasUri(URI.parse(chatUri), 'lost').toString();
		await sources.openCanvas(openRequest(resource));
		const [{ instanceId }] = sources.getOpenCanvases(chatUri);
		client('one').loseInstances([instanceId]);
		const lost = manager.getCanvas(resource)?.state;
		client('one').openResult = async () => ({ url: 'http://127.0.0.1:4001/two' });
		const result = await sources.invokeAction({ session: URI.parse(sessionUri), instanceId, action: 'set_deck', input: { deck: {} } });
		assert.deepStrictEqual({ lost, result, restored: manager.getCanvas(resource)?.state, calls: client('one').calls.slice(1) }, {
			lost: { instanceId, extensionId: 'host:packages:one', canvasId: 'one', extensionName: 'Package one', title: 'Deck', status: 'Stopped' },
			result: { text: '{"ok":true}', isError: false },
			restored: { instanceId, extensionId: 'host:packages:one', canvasId: 'one', extensionName: 'Package one', uri: 'http://127.0.0.1:4001/two', url: 'http://127.0.0.1:4001/two' },
			calls: [`open ${instanceId} {"deckPath":"deck.json"} ${URI.file('/work/space').fsPath}`, `call set_deck ${instanceId} {"deck":{}}`],
		});
	});

	test('opening a canvas whose server was lost opens it again, and a cancelled caller does not fail the others', async () => {
		await addPackage('/packages', 'one');
		await configure(['/packages']);
		const resource = buildCanvasUri(URI.parse(chatUri), 'reopen').toString();
		await sources.openCanvas(openRequest(resource));
		const [{ instanceId }] = sources.getOpenCanvases(chatUri);
		client('one').loseInstances([instanceId]);
		const gate = new DeferredPromise<ICanvasOpenResult>();
		client('one').openResult = () => gate.p;
		const cancellation = disposables.add(new CancellationTokenSource());
		const first = sources.openCanvas(openRequest(resource)).then(r => r.kind, (e: Error) => e.name);
		const second = source.ensureCanvas({ ...owner, extensionId: 'one', canvasId: 'one', instanceId }, cancellation.token).then(() => 'done', (e: Error) => e.name);
		cancellation.cancel();
		gate.complete({ url: 'http://127.0.0.1:4002/three' });
		assert.deepStrictEqual({ first: await first, second: await second, restored: manager.getCanvas(resource)?.state?.uri, opens: client('one').calls.filter(call => call.startsWith('open')).length }, {
			first: 'opened',
			second: 'Canceled',
			restored: 'http://127.0.0.1:4002/three',
			opens: 2,
		});
	});

	test('cuts an action result that is too long for the model', async () => {
		await addPackage('/packages', 'one');
		await configure(['/packages']);
		await sources.openCanvas(openRequest(buildCanvasUri(URI.parse(chatUri), 'long').toString()));
		const [{ instanceId }] = sources.getOpenCanvases(chatUri);
		client('one').actionResult = { content: [{ type: 'text', text: 'x'.repeat(MAX_ACTION_RESULT_CHARS + 100) }], isError: false };
		const { text } = await sources.invokeAction({ session: URI.parse(sessionUri), instanceId, action: 'get_deck' });
		assert.deepStrictEqual([text.length, text.slice(-13)], [MAX_ACTION_RESULT_CHARS, '… [truncated]']);
	});

	test('lists actions without the instance id and passes an action error through as a result', async () => {
		await addPackage('/packages', 'one');
		await configure(['/packages']);
		const chat = { session: URI.parse(sessionUri), chat: URI.parse(chatUri) };
		const actions = await sources.listActions(chat, 'host:packages:one', 'one');
		const resource = buildCanvasUri(URI.parse(chatUri), 'err').toString();
		await sources.openCanvas(openRequest(resource));
		const [{ instanceId }] = sources.getOpenCanvases(chatUri);
		client('one').actionResult = { content: [{ type: 'text', text: 'Slide not found.' }, { type: 'image' }], isError: true };
		const result = await sources.invokeAction({ session: chat.session, instanceId, action: 'show_slide' });
		assert.deepStrictEqual({ actions, result }, {
			actions: [{ name: 'set_deck', description: 'Replaces the deck.', inputSchema: { type: 'object', properties: { deck: { type: 'object' } }, required: ['deck'] } }],
			result: { text: 'Slide not found.\n[image content omitted]', isError: true },
		});
	});

	test('a package removed from the configuration closes its canvases and stops its server, and others keep running', async () => {
		await addPackage('/packages', 'one');
		await addPackage('/other', 'two');
		await configure(['/packages', '/other']);
		await sources.openCanvas(openRequest(buildCanvasUri(URI.parse(chatUri), 'x').toString(), 'one'));
		await sources.openCanvas(openRequest(buildCanvasUri(URI.parse(chatUri), 'y').toString(), 'two'));
		await configure(['/other']);
		assert.deepStrictEqual({
			open: sources.getOpenCanvases(chatUri).map(canvas => canvas.extensionId),
			disposed: [client('one').disposed, client('two').disposed],
			closedFirst: client('one').calls.filter(call => call.startsWith('close')).length,
			registered: sources.hasSources.get(),
		}, {
			open: ['host:packages:two'],
			disposed: [true, false],
			closedFirst: 1,
			registered: true,
		});
	});

	test('disposing stops every server', async () => {
		await addPackage('/packages', 'one');
		await configure(['/packages']);
		await sources.openCanvas(openRequest(buildCanvasUri(URI.parse(chatUri), 'z').toString()));
		source.dispose();
		assert.deepStrictEqual({ disposed: client('one').disposed, registered: sources.hasSources.get() }, { disposed: true, registered: false });
	});
});
