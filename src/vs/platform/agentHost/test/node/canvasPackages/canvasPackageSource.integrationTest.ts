/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Integration test for {@link CanvasPackageSource} against a real canvas package: the package directory named by the
 * environment variable `VSCODE_TEST_CANVAS_PACKAGE_ROOT` (a folder with a `canvas.json` for a package whose id is
 * `presentation`), served through discovery, a real server process, the host's canvas sources and its state manager.
 * Skipped when the variable is unset or the directory does not exist. Run via `scripts/test-integration.sh`.
 */

import assert from 'assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'fs';
import { tmpdir } from 'os';
import { Schemas } from '../../../../../base/common/network.js';
import { join } from '../../../../../base/common/path.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../files/common/fileService.js';
import { DiskFileSystemProvider } from '../../../../files/node/diskFileSystemProvider.js';
import { NullLogService } from '../../../../log/common/log.js';
import { AgentHostCanvasPackageDirectoriesConfigKey, AgentHostCanvasesEnabledConfigKey } from '../../../common/agentHostSchema.js';
import { buildCanvasUri } from '../../../common/canvasUri.js';
import { buildDefaultChatUri, SessionStatus } from '../../../common/state/sessionState.js';
import { AgentConfigurationService } from '../../../node/agentConfigurationService.js';
import { AgentHostCanvasSources } from '../../../node/agentHostCanvasSources.js';
import { AgentHostStateManager } from '../../../node/agentHostStateManager.js';
import { CanvasPackageServerClient } from '../../../node/canvasPackages/canvasPackageServerClient.js';
import { CanvasPackageSource } from '../../../node/canvasPackages/canvasPackageSource.js';

const packageRoot = process.env.VSCODE_TEST_CANVAS_PACKAGE_ROOT;

(packageRoot && existsSync(join(packageRoot, 'canvas.json')) ? suite : suite.skip)('CanvasPackageSource (real package)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let temporary: string;

	setup(() => {
		temporary = realpathSync(mkdtempSync(join(tmpdir(), 'canvas-package-source-')));
	});

	teardown(() => rmSync(temporary, { recursive: true, force: true }));

	test('discovers the package, opens it for a workspace, serves its page and runs its actions', async () => {
		const logService = new NullLogService();
		const workspace = join(temporary, 'workspace');
		const roots = join(temporary, 'roots');
		mkdirSync(workspace);
		mkdirSync(roots);
		symlinkSync(packageRoot!, join(roots, 'presentation'), 'dir');

		const sessionUri = URI.from({ scheme: 'claude', path: '/real-package' }).toString();
		const chatUri = buildDefaultChatUri(sessionUri);
		const manager = store.add(new AgentHostStateManager(logService));
		manager.createSession({
			resource: sessionUri,
			defaultChat: chatUri,
			provider: 'claude',
			title: 'Real package',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			project: { uri: URI.file(workspace).toString(), displayName: 'Workspace' },
			workingDirectories: [URI.file(workspace).toString()],
		});
		const configuration = store.add(new AgentConfigurationService(manager, logService));
		const sources = store.add(new AgentHostCanvasSources(manager, logService));
		const fileService = store.add(new FileService(logService));
		store.add(fileService.registerProvider(Schemas.file, store.add(new DiskFileSystemProvider(logService))));
		const source = store.add(new CanvasPackageSource(canvasPackage => new CanvasPackageServerClient(canvasPackage, undefined, logService), fileService, configuration, sources, logService));

		configuration.updateRootConfig({ [AgentHostCanvasesEnabledConfigKey]: true, [AgentHostCanvasPackageDirectoriesConfigKey]: [roots] });
		await source.whenIdle();
		const chat = { session: URI.parse(sessionUri), chat: URI.parse(chatUri) };
		const listed = (await sources.listCanvases(chat)).map(canvas => canvas.extensionId);

		const resource = buildCanvasUri(chat.chat, 'real').toString();
		assert.deepStrictEqual(await sources.openCanvas({ ...chat, resource, extensionId: 'host:packages:presentation', canvasId: 'presentation' }), { kind: 'opened' });
		const [{ instanceId }] = sources.getOpenCanvases(chatUri);
		const page = await fetch(manager.getCanvas(resource)!.state.uri!);
		const actions = (await sources.listActions(chat, 'host:packages:presentation', 'presentation')).map(action => action.name);
		const invoke = (action: string, input?: Record<string, unknown>) => sources.invokeAction({ session: chat.session, instanceId, action, input });
		const set = await invoke('set_deck', { title: 'Integration', slides: [{ elements: [{ type: 'heading', text: 'Hello', level: 1 }] }] });
		const got = await invoke('get_deck');
		const deck = JSON.parse(got.text) as { deck?: { title?: string }; title?: string };
		const pageUrl = manager.getCanvas(resource)!.state.uri!;
		await sources.closeCanvas(resource, chat);
		source.dispose();
		// The server, and with it the port of the page, must be gone once the source is disposed.
		let portClosed = false;
		for (let attempt = 0; attempt < 50 && !portClosed; attempt++) {
			portClosed = await fetch(pageUrl).then(() => false, () => true);
			if (!portClosed) {
				await new Promise<void>(resolve => setTimeout(resolve, 100));
			}
		}

		assert.deepStrictEqual({
			listed,
			pageStatus: page.status,
			actions: ['set_deck', 'get_deck', 'show_slide'].map(name => actions.includes(name)),
			setFailed: set.isError,
			title: deck.deck?.title ?? deck.title,
			deckFile: existsSync(join(workspace, 'presentation.deck.json')) ? (JSON.parse(readFileSync(join(workspace, 'presentation.deck.json'), 'utf8')) as { title: string }).title : undefined,
			open: sources.getOpenCanvases(chatUri).length,
			portClosed,
		}, {
			listed: ['host:packages:presentation'],
			pageStatus: 200,
			actions: [true, true, true],
			setFailed: false,
			title: 'Integration',
			deckFile: 'Integration',
			open: 0,
			portClosed: true,
		});
	});
});
