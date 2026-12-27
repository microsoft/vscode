/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { FileService } from '../../../files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../log/common/log.js';
import { UserModelRouterSource, type IModelRouterFile, type IModelRouterSource } from '../../common/modelRouterFiles.js';
import { CopilotModelRouterCatalog, describeSkippedModelRoutes, findModelRouter, modelRouterFileModelId, RegisteredModelRouterSource } from '../../node/copilot/copilotModelRouterCatalog.js';

const router = (description: string) => `version: 1\ndescription: ${description}\nroutes:\n  - model: a\n    when: A.\n  - model: b\n    when: B.\n`;

suite('CopilotModelRouterCatalog', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let store: DisposableStore;
	let fileService: FileService;
	const home = URI.file('/home');
	const agentsFolder = joinPath(home, '.agents', 'model-routers');
	const copilotFolder = joinPath(home, '.copilot', 'model-routers');

	setup(() => {
		store = disposables.add(new DisposableStore());
		fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
	});

	const write = (folder: URI, name: string, content: string) => fileService.writeFile(joinPath(folder, name), VSBuffer.fromString(content));

	test('reads ~/.agents before ~/.copilot, one file per name, and keeps invalid files with their errors', async () => {
		await write(agentsFolder, 'daily.model-router.yaml', router('From agents.'));
		await write(copilotFolder, 'daily.model-router.yml', router('From copilot.'));
		await write(copilotFolder, 'broken.model-router.yaml', 'version: 2\n');
		await write(copilotFolder, 'notes.yaml', router('Not a router file.'));
		const source = store.add(new UserModelRouterSource([agentsFolder, copilotFolder], home, fileService, new NullLogService()));
		const files = await source.read(CancellationToken.None);
		assert.deepStrictEqual(files.map(file => [file.name, file.router?.description, file.diagnostics.length > 0, file.content]), [
			['daily', 'From agents.', false, router('From agents.')],
			['broken', undefined, true, 'version: 2\n'],
		]);
	});

	test('publishes only the newest scan, and finds routers by model id', async () => {
		const onDidChange = store.add(new Emitter<void>());
		let reads = 0;
		const releases: (() => void)[] = [];
		const file = (name: string): IModelRouterFile => ({ uri: URI.file(`/${name}`), scope: 'user', name, router: undefined, diagnostics: [] });
		const source: IModelRouterSource = {
			scope: 'user',
			onDidChange: onDidChange.event,
			read: () => {
				const name = `scan-${++reads}`;
				return new Promise(resolve => releases.push(() => resolve([file(name)])));
			},
			dispose: () => { },
		};
		const catalog = store.add(new CopilotModelRouterCatalog([source], new NullLogService()));
		const settled = catalog.whenSettled();
		// Start a second scan while the first is still running, then finish them out of order.
		onDidChange.fire();
		await new Promise(resolve => setTimeout(resolve, 250));
		releases[1]();
		releases[0]();
		const snapshot = await settled;
		assert.deepStrictEqual({ settled: snapshot?.files.map(f => f.name), published: catalog.snapshot?.files.map(f => f.name) }, { settled: ['scan-2'], published: ['scan-2'] });
		assert.strictEqual(findModelRouter(snapshot, URI.file('/chat'), 'model-router:scan-2')?.name, 'scan-2');
		assert.strictEqual(findModelRouter(snapshot, URI.file('/chat'), 'claude-opus-5'), undefined);
	});

	test('offers no routers once it is disposed, even from a scan that was still running', async () => {
		let release!: () => void;
		const source: IModelRouterSource = {
			scope: 'user',
			onDidChange: Event.None,
			read: () => new Promise(resolve => release = () => resolve([{ uri: URI.file('/team'), scope: 'user', name: 'team', router: undefined, diagnostics: [] }])),
			dispose: () => { },
		};
		const catalog = store.add(new CopilotModelRouterCatalog([source], new NullLogService()));
		const settled = catalog.whenSettled();
		// Routers are turned off while the scan is still reading.
		catalog.dispose();
		release();
		assert.deepStrictEqual({ settled: await settled, later: await catalog.whenSettled() }, { settled: undefined, later: undefined });
	});

	test('routers that clients registered keep their own model ids beside a same-named router in the host\'s folders', async () => {
		await write(agentsFolder, 'daily.model-router.yaml', router('On the host.'));
		const registration = (id: string, description: string) => ({ id, format: 'code.visualstudio.com/model-router@1', definition: { fileName: 'daily.model-router.yaml', content: router(description) } });
		const registered = new RegisteredModelRouterSource([registration('laptop/daily', 'From the laptop.'), registration('desktop/daily', 'From the desktop.')], new NullLogService());
		const catalog = store.add(new CopilotModelRouterCatalog([new UserModelRouterSource([agentsFolder], home, fileService, new NullLogService()), registered], new NullLogService()));
		const list = async () => ((await catalog.whenSettled())?.files ?? []).map(file => [modelRouterFileModelId(file), file.router?.description]);
		const all = await list();
		const desktopId = modelRouterFileModelId({ name: 'daily', modelSourceId: 'desktop/daily' });
		// The laptop's router leaves: the desktop's keeps its id, and the laptop's id finds nothing.
		registered.set([registration('desktop/daily', 'From the desktop.')]);
		const afterLaptopLeft = await list();
		const snapshot = catalog.snapshot;
		assert.deepStrictEqual({
			all: all.map(([, description]) => description),
			distinctIds: new Set(all.map(([id]) => id)).size,
			hostId: all[0][0],
			afterLaptopLeft,
			found: [findModelRouter(snapshot, URI.file('/chat'), desktopId)?.router?.description, findModelRouter(snapshot, URI.file('/chat'), all[1][0]!)?.router?.description],
		}, {
			all: ['On the host.', 'From the laptop.', 'From the desktop.'],
			distinctIds: 3,
			hostId: 'model-router:daily',
			afterLaptopLeft: [['model-router:daily', 'On the host.'], [desktopId, 'From the desktop.']],
			found: ['From the desktop.', undefined],
		});
	});

	test('notices a router folder created after it started', async () => {
		await fileService.createFolder(home);
		const catalog = store.add(new CopilotModelRouterCatalog([store.add(new UserModelRouterSource([agentsFolder], home, fileService, new NullLogService()))], new NullLogService()));
		assert.deepStrictEqual((await catalog.whenSettled())?.files, []);
		const changed = Event.toPromise(catalog.onDidChange);
		await write(agentsFolder, 'daily.model-router.yaml', router('New.'));
		await changed;
		assert.deepStrictEqual(catalog.snapshot?.files.map(f => f.name), ['daily']);
	});

	test('says which routes are left out, after what is wrong with the models they name', () => {
		assert.deepStrictEqual({
			none: describeSkippedModelRoutes([]),
			routes: describeSkippedModelRoutes([
				{
					route: { models: ['claude', 'lab', 'acme/haiku', 'max'] }, index: 1, reason: 'unavailable', unusable: [
						{ kind: 'ambiguousFamily', reference: 'claude', candidates: ['claude-opus', 'claude-sonnet'] },
						{ kind: 'experimental', reference: 'lab', candidates: ['acme-lab-1'] },
						{ kind: 'ambiguousModel', reference: 'acme/haiku', candidates: ['acme/Work/haiku', 'acme/Home/haiku'] },
						{ kind: 'disabledByPolicy', model: 'Acme Max' },
					],
				},
				{ route: { name: 'quick', models: ['b'] }, index: 2, reason: 'sharedKey', key: 'quick' },
			]),
		}, {
			none: undefined,
			routes: [
				'Route 2: `claude` matches more than one model family; use one of `claude-opus`, `claude-sonnet`.',
				'Route 2: `lab` matches only experimental models, which a family never picks; use the id of one, such as `acme-lab-1`.',
				'Route 2: `acme/haiku` matches more than one model; use one of `acme/Work/haiku`, `acme/Home/haiku`.',
				'Route 2: Acme Max is disabled by policy.',
				'Route 2 (claude, lab, acme/haiku, max) is skipped: none of its models are available on this account.',
				'Route `quick` is skipped: `quick` is the name of one route and the model of another.',
			].join(' '),
		});
	});
});
