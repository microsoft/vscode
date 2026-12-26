/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { VSBuffer, bufferToStream } from '../../../../base/common/buffer.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IFileService } from '../../../files/common/files.js';
import { NullLogService } from '../../../log/common/log.js';
import { IRequestContext, IRequestOptions } from '../../../../base/parts/request/common/request.js';
import { IRequestService } from '../../../request/common/request.js';
import { IGalleryMcpServer, IMcpServerInput, McpGalleryResolveStatus } from '../../common/mcpManagement.js';
import { IMcpGalleryManifest, IMcpGalleryManifestService, McpGalleryManifestStatus, McpGalleryResourceType } from '../../common/mcpGalleryManifest.js';
import { McpGalleryInvalidCursorError, McpGalleryService, UnsupportedMcpGalleryPackageError } from '../../common/mcpGalleryService.js';
import { CustomizationMarketplaceService } from '../../../customizationMarketplace/common/customizationMarketplaceService.js';
import { McpGalleryMarketplaceProvider } from '../../../customizationMarketplace/common/mcpGalleryMarketplaceProvider.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { IProductService } from '../../../product/common/productService.js';

const SERVERS_URL = 'https://registry.test/servers';
const NAMED_TEMPLATE = 'https://registry.test/servers/{name}';
const DIRECT_MANIFEST: IMcpGalleryManifest = { version: 'v0.1', url: SERVERS_URL, resources: [] };

function serverUrl(name: string): string {
	return `https://registry.test/servers/${name}`;
}

function versionedServerUrl(name: string, version: string): string {
	return `${SERVERS_URL}/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}`;
}

function serverDocumentData(name: string, registryTypes: readonly string[], remotes?: readonly { type: string; url: string; variables?: Record<string, IMcpServerInput> }[]) {
	return {
		server: {
			$schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
			name,
			description: 'Test server',
			version: '1.0.0',
			packages: registryTypes.map(registryType => ({
				identifier: 'test-package',
				registryType,
				transport: { type: 'stdio' }
			})),
			remotes
		},
		_meta: {
			'io.modelcontextprotocol.registry/official': {
				status: 'active',
				isLatest: true,
				publishedAt: '2026-01-01T00:00:00.000Z'
			}
		}
	};
}

function serverDocument(registryType?: string): string {
	return JSON.stringify(serverDocumentData('io.github.owner/server', registryType ? [registryType] : []));
}

function modernServerDocumentData(name: string, registryTypes: readonly string[]) {
	return {
		$schema: 'https://static.modelcontextprotocol.io/schemas/2025-07-09/server.schema.json',
		name,
		description: 'Test server',
		version: '1.0.0',
		created_at: '2026-01-01T00:00:00.000Z',
		updated_at: '2026-01-01T00:00:00.000Z',
		packages: registryTypes.map(registryType => ({
			registry_name: registryType,
			registry_type: registryType,
			name: 'test-package',
			identifier: 'test-package',
			version: '1.0.0',
			transport: { type: 'stdio' }
		})),
		_meta: {
			'io.modelcontextprotocol.registry/official': {
				id: name,
				is_latest: true,
				published_at: '2026-01-01T00:00:00.000Z',
				updated_at: '2026-01-01T00:00:00.000Z'
			}
		}
	};
}

class TestMcpGalleryService extends McpGalleryService {
	readonly responses = new Map<string, IGalleryMcpServer | 'notfound' | 'error'>();

	override async getMcpServer(url: string): Promise<IGalleryMcpServer | undefined> {
		const response = this.responses.get(url);
		if (response === 'error') {
			throw new Error(`Request failed for ${url}`);
		}
		if (response === undefined || response === 'notfound') {
			return undefined;
		}
		return response;
	}
}

class StatusRequestService implements IRequestService {
	readonly _serviceBrand: undefined;
	readonly onDidCompleteRequest = Event.None;
	readonly requests: IRequestOptions[] = [];

	constructor(
		private readonly statusCode: number | ((options: IRequestOptions) => number),
		private readonly body: string | ((options: IRequestOptions) => string) = '',
		private readonly headers: IRequestContext['res']['headers'] = {},
	) { }

	async request(options: IRequestOptions): Promise<IRequestContext> {
		this.requests.push(options);
		return {
			res: { statusCode: typeof this.statusCode === 'number' ? this.statusCode : this.statusCode(options), headers: this.headers },
			stream: bufferToStream(VSBuffer.fromString(typeof this.body === 'string' ? this.body : this.body(options))),
		};
	}

	async resolveProxy() { return undefined; }
	async lookupAuthorization() { return undefined; }
	async lookupKerberosAuthorization() { return undefined; }
	async loadCertificates() { return []; }
}

function createManifestService(manifest: IMcpGalleryManifest | null): IMcpGalleryManifestService {
	return {
		_serviceBrand: undefined,
		mcpGalleryManifestStatus: manifest ? McpGalleryManifestStatus.Available : McpGalleryManifestStatus.Unavailable,
		onDidChangeMcpGalleryManifestStatus: Event.None,
		onDidChangeMcpGalleryManifest: Event.None,
		getMcpGalleryManifest: async () => manifest,
		getDefaultMcpGalleryManifest: async () => manifest,
	};
}

const manifest: IMcpGalleryManifest = {
	version: 'v0',
	url: 'https://registry.test',
	resources: [
		{ id: SERVERS_URL, type: McpGalleryResourceType.McpServersQueryService },
		{ id: NAMED_TEMPLATE, type: McpGalleryResourceType.McpServerNamedResourceUri }
	]
};

suite('McpGalleryService - marketplace pages', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('uses the gallery cursor and bounded page size without replaying the search text', async () => {
		const requests = new StatusRequestService(200, JSON.stringify({
			servers: [serverDocumentData('io.github.owner/server', ['npm'])],
			metadata: { count: 1, total: 2, nextCursor: 'opaque+/=' },
		}));
		const service = disposables.add(new McpGalleryService(requests, {} as IFileService, new NullLogService(), createManifestService(manifest)));
		const first = await service.queryPage({ text: 'server', pageSize: 2 }, CancellationToken.None);
		const next = await service.queryPage({ text: 'server', cursor: first.nextCursor, pageSize: 2 }, CancellationToken.None);
		assert.deepStrictEqual({
			urls: requests.requests.map(request => request.url),
			first: { names: first.items.map(item => item.name), total: first.total, cursor: first.nextCursor },
			next: { names: next.items.map(item => item.name), cursor: next.nextCursor },
		}, {
			urls: [`${SERVERS_URL}?limit=2&version=latest&search=server`, `${SERVERS_URL}?limit=2&version=latest&cursor=opaque%2B%2F%3D`],
			first: { names: ['io.github.owner/server'], total: 2, cursor: 'opaque+/=' },
			next: { names: ['io.github.owner/server'], cursor: 'opaque+/=' },
		});
	});

	for (const total of [undefined, 491]) {
		test(`preserves 100-item registry pages with ${total === undefined ? 'unknown' : 'explicit'} totals`, async () => {
			const requests = new StatusRequestService(200, options => JSON.stringify({
				servers: Array.from({ length: 100 }, (_, index) => serverDocumentData(`io.github.owner/server-${options.url?.includes('cursor=') ? index + 100 : index}`, ['npm'])),
				metadata: { count: 100, total, nextCursor: options.url?.includes('cursor=') ? undefined : 'next-page' },
			}));
			const manifests = createManifestService(manifest);
			const gallery = disposables.add(new McpGalleryService(requests, {} as IFileService, new NullLogService(), manifests));
			const provider = new McpGalleryMarketplaceProvider('default', gallery, manifests, new TestConfigurationService(), {} as IProductService);
			const platform = new CustomizationMarketplaceService([provider]);
			const workbench = new CustomizationMarketplaceService([{
				id: 'platform.mcpGallery',
				query: async (options, token) => {
					const page = await platform.query({ ...options, sourceIds: ['mcpGallery'], cursor: options.cursor ? { token: options.cursor } : undefined }, token);
					return { ...page, nextCursor: page.nextCursor?.token };
				},
			}]);
			const page = await workbench.query({ sourceIds: ['platform.mcpGallery'], pageSize: 100 }, CancellationToken.None);
			const next = await workbench.query({ sourceIds: ['platform.mcpGallery'], pageSize: 100, cursor: page.nextCursor }, CancellationToken.None);
			assert.deepStrictEqual({
				requests: requests.requests.map(request => request.url),
				items: page.items.length,
				total: page.total,
				hasNextCursor: !!page.nextCursor,
				sourceErrors: page.sourceErrors,
				next: { items: next.items.length, total: next.total, cursor: next.nextCursor },
			}, {
				requests: [`${SERVERS_URL}?limit=100&version=latest`, `${SERVERS_URL}?limit=100&version=latest&cursor=next-page`],
				items: 100,
				total,
				hasNextCursor: true,
				sourceErrors: undefined,
				next: { items: 100, total, cursor: undefined },
			});
		});
	}

	for (const version of ['v0', 'v0.1']) {
		for (const total of [undefined, 2]) {
			test(`uses only explicit catalog totals for ${version} pages (${total ?? 'unknown'})`, async () => {
				const requests = new StatusRequestService(200, JSON.stringify({
					servers: [serverDocumentData('io.github.owner/server', ['npm'])],
					metadata: { count: 1, total },
				}));
				const service = disposables.add(new McpGalleryService(requests, {} as IFileService, new NullLogService(), createManifestService({ ...manifest, version })));
				const page = await service.queryPage({ pageSize: 2 }, CancellationToken.None);
				assert.deepStrictEqual({ items: page.items.length, total: page.total }, { items: 1, total });
			});
		}
	}

	for (const total of [-1, 0, 1.5, '2', Number.MAX_SAFE_INTEGER + 1]) {
		test(`does not report an invalid registry total (${total})`, async () => {
			const requests = new StatusRequestService(200, JSON.stringify({
				servers: [serverDocumentData('io.github.owner/server', ['npm'])],
				metadata: { count: 1, total },
			}));
			const service = disposables.add(new McpGalleryService(requests, {} as IFileService, new NullLogService(), createManifestService(manifest)));
			const page = await service.queryPage({ pageSize: 2 }, CancellationToken.None);
			assert.strictEqual(page.total, undefined);
		});
	}

	test('pins marketplace pages to the supplied custom registry while legacy queries use the active manifest', async () => {
		const requests = new StatusRequestService(200, JSON.stringify({ servers: [], metadata: { count: 0 } }));
		const productManifest = {
			...manifest, url: 'https://api.mcp.github.com',
			resources: [{ id: 'https://api.mcp.github.com/v0.1/servers', type: McpGalleryResourceType.McpServersQueryService }],
		};
		const service = disposables.add(new McpGalleryService(requests, {} as IFileService, new NullLogService(), createManifestService(productManifest)));
		await service.queryPage({ pageSize: 2 }, CancellationToken.None, manifest);
		await service.queryPage({ pageSize: 2 }, CancellationToken.None);
		assert.deepStrictEqual(requests.requests.map(request => request.url), [
			`${SERVERS_URL}?limit=2&version=latest`,
			'https://api.mcp.github.com/v0.1/servers?limit=2&version=latest',
		]);
	});

	test('reports registry failures to the marketplace without changing the legacy query fallback', async () => {
		const requests = new StatusRequestService(503);
		const service = disposables.add(new McpGalleryService(requests, {} as IFileService, new NullLogService(), createManifestService(manifest)));
		await assert.rejects(service.queryPage({ pageSize: 30 }, CancellationToken.None), /HTTP 503/);
		const legacy = await service.query(undefined, CancellationToken.None);
		assert.deepStrictEqual(legacy.firstPage, { items: [], hasMore: false });
	});

	test('classifies a registry-issued invalid continuation cursor', async () => {
		const requests = new StatusRequestService(400, 'Invalid cursor parameter');
		const service = disposables.add(new McpGalleryService(requests, {} as IFileService, new NullLogService(), createManifestService(manifest)));

		await assert.rejects(
			service.queryPage({ pageSize: 30, cursor: 'registry-cursor' }, CancellationToken.None),
			error => error instanceof McpGalleryInvalidCursorError,
		);
	});

	test('reports rate limits with a bounded retry delay and suppresses requests during the cooldown', async () => {
		const requests = new StatusRequestService(429, '', { 'retry-after': '7200' });
		const service = disposables.add(new McpGalleryService(requests, {} as IFileService, new NullLogService(), createManifestService(manifest)));

		await assert.rejects(service.queryPage({ pageSize: 30 }, CancellationToken.None), /Try again in 3600 seconds/);
		await assert.rejects(service.queryPage({ pageSize: 30 }, CancellationToken.None), /Try again in 3600 seconds/);

		assert.strictEqual(requests.requests.length, 1);
	});

	test('scopes rate-limit cooldowns to the gallery query endpoint', async () => {
		const otherServersUrl = 'https://other-registry.test/servers';
		const requestedUrls: string[] = [];
		const requests = new class extends mock<IRequestService>() {
			override async request(options: IRequestOptions): Promise<IRequestContext> {
				requestedUrls.push(options.url ?? '');
				const rateLimited = options.url?.startsWith(SERVERS_URL);
				return {
					res: { statusCode: rateLimited ? 429 : 200, headers: rateLimited ? { 'retry-after': '60' } : {} },
					stream: bufferToStream(VSBuffer.fromString(rateLimited ? '' : JSON.stringify({
						servers: [serverDocumentData('io.github.owner/server', ['npm'])],
						metadata: { count: 1 },
					}))),
				};
			}
		}();
		const service = disposables.add(new McpGalleryService(requests, {} as IFileService, new NullLogService(), createManifestService(manifest)));
		const otherManifest: IMcpGalleryManifest = {
			...manifest,
			resources: [{ id: otherServersUrl, type: McpGalleryResourceType.McpServersQueryService }],
		};

		await assert.rejects(service.queryPage({ pageSize: 30 }, CancellationToken.None), /Try again in 60 seconds/);
		const healthy = await service.queryPage({ pageSize: 30 }, CancellationToken.None, otherManifest);
		await assert.rejects(service.queryPage({ pageSize: 30 }, CancellationToken.None), /Try again in 60 seconds/);

		assert.deepStrictEqual({
			requestedUrls,
			healthy: healthy.items.map(item => item.name),
		}, {
			requestedUrls: [
				`${SERVERS_URL}?limit=30&version=latest`,
				`${otherServersUrl}?limit=30&version=latest`,
			],
			healthy: ['io.github.owner/server'],
		});
	});

	test('keeps a live cooldown after an overlapping request succeeds', async () => {
		const responses: DeferredPromise<IRequestContext>[] = [];
		const requests = new class extends mock<IRequestService>() {
			override request(): Promise<IRequestContext> {
				const response = new DeferredPromise<IRequestContext>();
				responses.push(response);
				return response.p;
			}
		}();
		const service = disposables.add(new McpGalleryService(requests, {} as IFileService, new NullLogService(), createManifestService(manifest)));
		const rateLimited = service.queryPage({ pageSize: 30 }, CancellationToken.None, manifest);
		const successful = service.queryPage({ pageSize: 30 }, CancellationToken.None, manifest);
		await responses[0].complete({
			res: { statusCode: 429, headers: { 'retry-after': '60' } },
			stream: bufferToStream(VSBuffer.fromString('')),
		});
		await assert.rejects(rateLimited, /Try again in 60 seconds/);
		await responses[1].complete({
			res: { statusCode: 200, headers: {} },
			stream: bufferToStream(VSBuffer.fromString(JSON.stringify({
				servers: [serverDocumentData('io.github.owner/server', ['npm'])],
				metadata: { count: 1 },
			}))),
		});
		await successful;
		await assert.rejects(service.queryPage({ pageSize: 30 }, CancellationToken.None, manifest), /Try again in 60 seconds/);

		assert.strictEqual(responses.length, 2);
	});

	test('does not invent a zero total when older registry responses omit count', async () => {
		const requests = new StatusRequestService(200, JSON.stringify({
			servers: [serverDocumentData('io.github.owner/server', ['npm'])], metadata: {},
		}));
		const service = disposables.add(new McpGalleryService(requests, {} as IFileService, new NullLogService(), createManifestService(manifest)));
		const page = await service.queryPage({ pageSize: 2 }, CancellationToken.None);
		assert.deepStrictEqual({ names: page.items.map(item => item.name), total: page.total }, {
			names: ['io.github.owner/server'], total: undefined,
		});
	});
});

suite('McpGalleryService - resolveMcpServersFromGallery', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(manifest: IMcpGalleryManifest | null): TestMcpGalleryService {
		const store = disposables.add(new DisposableStore());
		return store.add(new TestMcpGalleryService(
			{} as IRequestService,
			{} as IFileService,
			new NullLogService(),
			createManifestService(manifest),
		));
	}

	test('distinguishes found, not-found and transient failures', async () => {
		const service = createService(manifest);
		const found = { name: 'io.github.owner/found' } as IGalleryMcpServer;
		service.responses.set(serverUrl('io.github.owner/found'), found);
		service.responses.set(serverUrl('io.github.owner/missing'), 'notfound');
		service.responses.set(serverUrl('io.github.owner/flaky'), 'error');

		const resolved = await service.resolveMcpServersFromGallery([
			{ name: 'io.github.owner/found' },
			{ name: 'io.github.owner/missing' },
			{ name: 'io.github.owner/flaky' },
		]);

		assert.deepStrictEqual([...resolved.entries()].map(([name, result]) => [name, result.status]), [
			['io.github.owner/found', McpGalleryResolveStatus.Found],
			['io.github.owner/missing', McpGalleryResolveStatus.NotFound],
			['io.github.owner/flaky', McpGalleryResolveStatus.Failed],
		]);
	});

	test('reports failure (undetermined) when the registry manifest is unavailable', async () => {
		const service = createService(null);

		const resolved = await service.resolveMcpServersFromGallery([{ name: 'io.github.owner/found' }]);

		assert.deepStrictEqual([...resolved.entries()].map(([name, result]) => [name, result.status]), [
			['io.github.owner/found', McpGalleryResolveStatus.Failed],
		]);
	});

	test('reports failure (undetermined) when the manifest has no server lookup endpoint', async () => {
		const service = createService({ version: 'v0', url: 'https://registry.test', resources: [] });

		const resolved = await service.resolveMcpServersFromGallery([{ name: 'io.github.owner/found' }]);

		assert.deepStrictEqual([...resolved.entries()].map(([name, result]) => [name, result.status]), [
			['io.github.owner/found', McpGalleryResolveStatus.Failed],
		]);
	});

	test('reports failure (undetermined) when a lookup returns a different server name', async () => {
		const service = createService(manifest);
		service.responses.set(serverUrl('io.github.owner/requested'), { name: 'io.github.owner/unrelated' } as IGalleryMcpServer);

		const resolved = await service.resolveMcpServersFromGallery([{ name: 'io.github.owner/requested' }]);

		assert.deepStrictEqual([...resolved.entries()].map(([name, result]) => [name, result.status]), [
			['io.github.owner/requested', McpGalleryResolveStatus.Failed],
		]);
	});

	test('getMcpServersFromGallery only returns matched servers', async () => {
		const service = createService(manifest);
		const found = { name: 'io.github.owner/found' } as IGalleryMcpServer;
		service.responses.set(serverUrl('io.github.owner/found'), found);
		service.responses.set(serverUrl('io.github.owner/missing'), 'notfound');
		service.responses.set(serverUrl('io.github.owner/flaky'), 'error');

		const servers = await service.getMcpServersFromGallery([
			{ name: 'io.github.owner/found' },
			{ name: 'io.github.owner/missing' },
			{ name: 'io.github.owner/flaky' },
		]);

		assert.deepStrictEqual(servers, [found]);
	});
});

suite('McpGalleryService - getMcpServer HTTP status classification', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function resolveStatusFor(statusCode: number, body: string = ''): Promise<{ status: McpGalleryResolveStatus; requests: number }> {
		const store = disposables.add(new DisposableStore());
		const requestService = new StatusRequestService(statusCode, body);
		const service = store.add(new McpGalleryService(
			requestService,
			{} as IFileService,
			new NullLogService(),
			createManifestService(manifest),
		));
		const resolved = await service.resolveMcpServersFromGallery([{ name: 'io.github.owner/server' }]);
		return { status: resolved.get('io.github.owner/server')!.status, requests: requestService.requests.length };
	}

	test('only a definitive 404 is treated as not-found; every other status is undetermined', async () => {
		const results = await Promise.all([
			resolveStatusFor(404),
			resolveStatusFor(401),
			resolveStatusFor(403),
			resolveStatusFor(429),
			resolveStatusFor(500),
			resolveStatusFor(503),
			resolveStatusFor(204),
			resolveStatusFor(200, 'null'),
		]);

		assert.deepStrictEqual(results, [
			{ status: McpGalleryResolveStatus.NotFound, requests: 1 },
			{ status: McpGalleryResolveStatus.Failed, requests: 1 },
			{ status: McpGalleryResolveStatus.Failed, requests: 1 },
			{ status: McpGalleryResolveStatus.Failed, requests: 1 },
			{ status: McpGalleryResolveStatus.Failed, requests: 1 },
			{ status: McpGalleryResolveStatus.Failed, requests: 1 },
			{ status: McpGalleryResolveStatus.Failed, requests: 1 },
			{ status: McpGalleryResolveStatus.Failed, requests: 1 },
		]);
	});
});

suite('McpGalleryService - getMcpServer validation', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(requestService: IRequestService, galleryManifest: IMcpGalleryManifest = manifest): McpGalleryService {
		const store = disposables.add(new DisposableStore());
		return store.add(new McpGalleryService(
			requestService,
			{} as IFileService,
			new NullLogService(),
			createManifestService(galleryManifest),
		));
	}

	test('rejects URLs outside the configured gallery before requesting them', async () => {
		const requestService = new StatusRequestService(200, serverDocument());
		const service = createService(requestService);

		for (const url of [
			'https://registry.test.example/servers/server',
			'https://registry.test/servers-other/server',
			'https://registry.test/servers%2Foutside/server',
			'https://registry.test/servers/%2e%2e/outside/server',
		]) {
			await assert.rejects(() => service.getMcpServer(url), /outside the configured MCP gallery/);
		}

		assert.deepStrictEqual(requestService.requests, []);
	});

	test('rejects opaque-origin gallery URLs before requesting them', async () => {
		const requestService = new StatusRequestService(200, serverDocument());
		const service = createService(requestService, {
			version: 'v0.1',
			url: 'file:///registry',
			resources: [{ id: 'file:///registry/servers', type: McpGalleryResourceType.McpServersQueryService }]
		});

		for (const url of [
			'file:///registry/servers/server',
			'data:/registry/servers/server',
			'custom:/registry/servers/server',
		]) {
			await assert.rejects(() => service.getMcpServer(url), /outside the configured MCP gallery/);
		}

		assert.deepStrictEqual(requestService.requests, []);
	});

	test('does not retry or follow redirects from an already slash-terminated gallery server URL', async () => {
		const requestService = new StatusRequestService(302, serverDocument());
		const service = createService(requestService);
		const url = `${serverUrl('io.github.owner/server')}/`;

		await assert.rejects(() => service.getMcpServer(url), /302/);

		assert.deepStrictEqual(requestService.requests.map(request => ({
			url: request.url,
			followRedirects: request.followRedirects
		})), [{
			url,
			followRedirects: 0
		}]);
	});

	for (const statusCode of [0, 301, 302, 303, 307, 308]) {
		test(`resolves a slash-terminated gallery server after status ${statusCode}`, async () => {
			const name = 'io.github.owner/server';
			const url = `${versionedServerUrl(name, 'latest')}?source=registry#details`;
			const canonicalUrl = `${versionedServerUrl(name, 'latest')}/?source=registry#details`;
			const requestService = new StatusRequestService(
				options => options.url === canonicalUrl ? 200 : statusCode,
				JSON.stringify(serverDocumentData(name, ['npm'])),
			);
			const service = createService(requestService);

			const server = await service.getMcpServer(url, DIRECT_MANIFEST);

			assert.deepStrictEqual({
				name: server?.name,
				requests: requestService.requests.map(request => ({
					url: request.url, followRedirects: request.followRedirects, timeout: request.timeout,
				})),
			}, {
				name,
				requests: [
					{ url, followRedirects: 0, timeout: 30_000 },
					{ url: canonicalUrl, followRedirects: 0, timeout: 30_000 },
				],
			});
		});
	}

	for (const statusCode of [0, 302, 308]) {
		test(`does not retry again when the slash-terminated URL returns ${statusCode}`, async () => {
			const url = versionedServerUrl('io.github.owner/server', 'latest');
			const requestService = new StatusRequestService(statusCode);
			const service = createService(requestService);

			await assert.rejects(() => service.getMcpServer(url, DIRECT_MANIFEST), new RegExp(`responded with ${statusCode}`));

			assert.deepStrictEqual(requestService.requests.map(request => request.url), [url, `${url}/`]);
		});
	}

	for (const statusCode of [0, 302]) {
		test(`does not treat a missing canonical URL after status ${statusCode} as authoritative absence`, async () => {
			const name = 'io.github.owner/server';
			const url = serverUrl(name);
			const requestService = new StatusRequestService(options => options.url === `${url}/` ? 404 : statusCode);
			const service = createService(requestService);

			const resolved = await service.resolveMcpServersFromGallery([{ name }]);

			assert.deepStrictEqual({
				status: resolved.get(name)?.status,
				requests: requestService.requests.map(request => request.url),
			}, {
				status: McpGalleryResolveStatus.Failed,
				requests: [url, `${url}/`],
			});
		});
	}

	test('only probes the slash-terminated URL, never the redirect location', async () => {
		const url = versionedServerUrl('io.github.owner/server', 'latest');
		const requestService = new StatusRequestService(
			options => options.url === `${url}/` ? 200 : 302,
			serverDocument('npm'),
			{ location: 'https://outside.test/server' },
		);
		const service = createService(requestService);

		const server = await service.getMcpServer(url, DIRECT_MANIFEST);

		assert.deepStrictEqual({
			name: server?.name,
			requests: requestService.requests.map(request => ({ url: request.url, followRedirects: request.followRedirects })),
		}, {
			name: 'io.github.owner/server',
			requests: [{ url, followRedirects: 0 }, { url: `${url}/`, followRedirects: 0 }],
		});
	});

	test('rejects unusable metadata from the slash-terminated URL', async () => {
		const url = versionedServerUrl('io.github.owner/server', 'latest');
		const requestService = new StatusRequestService(
			options => options.url === `${url}/` ? 200 : 0,
			serverDocument(),
		);
		const service = createService(requestService);

		await assert.rejects(() => service.getMcpServer(url, DIRECT_MANIFEST), /Failed to serialize MCP server/);

		assert.deepStrictEqual(requestService.requests.map(request => request.url), [url, `${url}/`]);
	});

	test('rejects unsupported v0.1 package registry types', async () => {
		const data = serverDocumentData('io.github.owner/server', ['other']);
		const document = { ...data, server: { ...data.server, repository: { source: 'github', url: 'https://github.com/owner/server' } } };
		const requestService = new StatusRequestService(200, JSON.stringify(document));
		const service = createService(requestService, { ...manifest, version: 'v0.1' });

		await assert.rejects(() => service.getMcpServer(serverUrl('io.github.owner/server')), error =>
			error instanceof UnsupportedMcpGalleryPackageError && error.repositoryUrl?.toString() === 'https://github.com/owner/server');
	});

	test('filters unsupported packages while preserving supported launch options', async () => {
		const data = serverDocumentData(
			'io.github.owner/server',
			['mcpb', 'npm'],
			[{
				type: 'streamable-http',
				url: 'https://{environment_id}.{region}.example/{prefix}server',
				variables: {
					environment_id: {
						description: 'Environment ID',
						isRequired: true
					},
					region: { value: 'eu' },
					prefix: { value: '' }
				}
			}]
		);
		const requestService = new StatusRequestService(200, JSON.stringify(data));
		const service = createService(requestService, { ...manifest, version: 'v0.1' });

		const server = await service.getMcpServer(serverUrl('io.github.owner/server'));

		assert.deepStrictEqual({
			packageTypes: server?.configuration.packages?.map(serverPackage => serverPackage.registryType),
			remotes: server?.configuration.remotes
		}, {
			packageTypes: ['npm'],
			remotes: [{
				type: 'streamable-http',
				url: 'https://{environment_id}.{region}.example/{prefix}server',
				variables: {
					environment_id: {
						description: 'Environment ID',
						isRequired: true
					},
					region: { value: 'eu' },
					prefix: { value: '' }
				}
			}]
		});
	});

	test('resolves a pinned registry version with the supported package parser', async () => {
		const name = 'io.github.owner/server';
		const requestService = new StatusRequestService(200, JSON.stringify(serverDocumentData(name, ['npm'])));
		const service = createService(requestService);
		const url = versionedServerUrl(name, '1.0.0');
		const server = await service.getMcpServer(url, DIRECT_MANIFEST);
		assert.deepStrictEqual({
			name: server?.name,
			version: server?.version,
			packageTypes: server?.configuration.packages?.map(pkg => pkg.registryType),
			requests: requestService.requests.map(request => ({ url: request.url, followRedirects: request.followRedirects, timeout: request.timeout })),
		}, {
			name, version: '1.0.0', packageTypes: ['npm'],
			requests: [{ url, followRedirects: 0, timeout: 30_000 }],
		});
	});

	test('bounds versioned MCP records without truncating an allowed response', async () => {
		const name = 'io.github.owner/server';
		const url = versionedServerUrl(name, '1.0.0');
		const document = JSON.stringify(serverDocumentData(name, ['npm']));
		const size = 5 * 1024 * 1024;
		const allowed = createService(new StatusRequestService(200, document.padEnd(size, ' ')));
		const oversized = createService(new StatusRequestService(200, document.padEnd(size + 1, ' ')));
		const server = await allowed.getMcpServer(url, DIRECT_MANIFEST);
		await assert.rejects(oversized.getMcpServer(url, DIRECT_MANIFEST), /response is too large/);
		assert.strictEqual(server?.name, name);
	});

	test('skips unusable servers without dropping a v0.1 gallery page', async () => {
		const data = {
			metadata: { count: 2 },
			servers: [
				serverDocumentData('io.github.owner/unsupported', ['mcpb']),
				serverDocumentData('io.github.owner/supported', ['npm'])
			]
		};
		const requestService = new StatusRequestService(200, JSON.stringify(data));
		const service = createService(requestService, { ...manifest, version: 'v0.1' });

		const page = (await service.query()).firstPage;

		assert.deepStrictEqual(page.items.map(server => server.name), ['io.github.owner/supported']);
	});

	test('skips unusable servers without dropping a modern gallery page', async () => {
		const data = {
			metadata: { count: 2 },
			servers: [
				modernServerDocumentData('io.github.owner/unsupported', ['mcpb']),
				modernServerDocumentData('io.github.owner/supported', ['npm'])
			]
		};
		const requestService = new StatusRequestService(200, JSON.stringify(data));
		const service = createService(requestService);

		const page = (await service.query()).firstPage;

		assert.deepStrictEqual(page.items.map(server => server.name), ['io.github.owner/supported']);
	});

	test('skips malformed wrapped entries without misclassifying a modern gallery page', async () => {
		const data = {
			metadata: { count: 2, next_cursor: 'next-page' },
			servers: [
				{ server: {} },
				modernServerDocumentData('io.github.owner/supported', ['npm'])
			]
		};
		const requestService = new StatusRequestService(200, JSON.stringify(data));
		const service = createService(requestService);

		const page = (await service.query()).firstPage;

		assert.deepStrictEqual({
			names: page.items.map(server => server.name),
			hasMore: page.hasMore
		}, {
			names: ['io.github.owner/supported'],
			hasMore: true
		});
	});

	test('accepts a gallery page without optional count metadata', async () => {
		const data = {
			metadata: { next_cursor: 'next-page' },
			servers: [modernServerDocumentData('io.github.owner/supported', ['npm'])]
		};
		const requestService = new StatusRequestService(200, JSON.stringify(data));
		const service = createService(requestService);

		const page = (await service.query()).firstPage;

		assert.deepStrictEqual({
			names: page.items.map(server => server.name),
			hasMore: page.hasMore
		}, {
			names: ['io.github.owner/supported'],
			hasMore: true
		});
	});
});

suite('McpGalleryService - getReadme', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const readmeUrl = 'https://raw.githubusercontent.com/owner/repo/main/README.md';

	async function getReadmeFor(statusCode: number, body: string): Promise<string> {
		const store = disposables.add(new DisposableStore());
		const service = store.add(new McpGalleryService(new StatusRequestService(statusCode, body), {} as IFileService, new NullLogService(), createManifestService(manifest)));
		try {
			return await service.getReadme({ readmeUrl } as IGalleryMcpServer, CancellationToken.None);
		} catch (error) {
			return `error: ${error.message}`;
		}
	}

	test('returns the README only for a successful response', async () => {
		const results = await Promise.all([
			getReadmeFor(200, '# Server'),
			getReadmeFor(404, '404: Not Found'),
			getReadmeFor(429, '429: Too Many Requests'),
			getReadmeFor(500, '500: Internal Server Error'),
			getReadmeFor(204, ''),
		]);

		assert.deepStrictEqual(results, [
			'# Server',
			`error: Failed to fetch README from ${readmeUrl}`,
			`error: Failed to fetch README from ${readmeUrl}`,
			`error: Failed to fetch README from ${readmeUrl}`,
			`error: Failed to fetch README from ${readmeUrl}`,
		]);
	});
});
