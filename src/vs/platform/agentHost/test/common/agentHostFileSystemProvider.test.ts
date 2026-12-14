/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, raceTimeout, timeout } from '../../../../base/common/async.js';
import { decodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event, setGlobalLeakWarningThreshold } from '../../../../base/common/event.js';
import { constObservable, type IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { FileChangesEvent, FileChangeType, FilePermission, FileSystemProviderErrorCode, FileType, IFileChange, type IFileWriteOptions, toFileSystemProviderErrorCode } from '../../../files/common/files.js';
import { AgentHostClientFileSystemProvider } from '../../common/agentHostClientFileSystemProvider.js';
import { AgentHostFileSystemProvider, agentHostRemotePath, agentHostUri, type IRemoteFilesystemConnection, type IRemoteWatchHandle } from '../../common/agentHostFileSystemProvider.js';
import { toAgentClientUri } from '../../common/agentClientUri.js';
import { AgentHostClientConnectionKind } from '../../common/agentHostTelemetry.js';
import type { IAgentConnection } from '../../common/agentService.js';
import { remoteAgentHostSessionTypeId } from '../../common/agentHostSessionType.js';
import { AGENT_HOST_LABEL_FORMATTER, AGENT_HOST_SCHEME, agentHostAuthority, agentHostAuthorityPrefixPattern, createAgentHostResourceUriMapper, createEditorRemoteAgentHostResourceUriMapper, fromAgentHostUri, identityAgentHostResourceUriMapper, isAgentHostContentRefUri, toAgentHostContentUri, toAgentHostUri } from '../../common/agentHostUri.js';
import { ContentEncoding, PathStyle, ResourceType, type CreateResourceWatchParams, type InitializeResult, type ResourceCopyParams, type ResourceListResult, type ResourceMkdirParams, type ResourceReadResult, type ResourceRequestParams, type ResourceRequestResult, type ResourceResolveParams, type ResourceResolveResult, type ResourceWriteParams } from '../../common/state/protocol/commands.js';
import { AhpErrorCodes } from '../../common/state/protocol/errors.js';
import { ProtocolError } from '../../common/state/sessionProtocol.js';
import { buildMcpResourceUri } from '../../common/mcpResourceUri.js';
import { ROOT_STATE_URI } from '../../common/state/sessionState.js';
import { DEFAULT_MAX_REASSEMBLY_BYTES } from '../../common/webPubSub/chunking.js';

suite('AgentHostFileSystemProvider - URI helpers', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('agentHostUri builds correct URI', () => {
		const uri = agentHostUri('localhost', '/home/user/project');
		assert.strictEqual(uri.scheme, AGENT_HOST_SCHEME);
		assert.strictEqual(uri.authority, 'localhost');
		// path encodes file scheme: /file//home/user/project
		assert.ok(uri.path.includes('/home/user/project'));
	});

	test('agentHostRemotePath extracts the original path', () => {
		const uri = agentHostUri('host', '/some/path');
		assert.strictEqual(agentHostRemotePath(uri), '/some/path');
	});

	test('agentHostRemotePath round-trips with agentHostUri', () => {
		const original = '/home/user/project';
		const uri = agentHostUri('host', original);
		assert.strictEqual(agentHostRemotePath(uri), original);
	});
});

suite('AgentHostAuthority - encoding', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('lowercase alphanumeric address is returned as-is', () => {
		assert.strictEqual(agentHostAuthority('localhost'), 'localhost');
	});

	test('normal host:port address uses human-readable encoding', () => {
		assert.strictEqual(agentHostAuthority('localhost:8081'), 'localhost__8081');
		assert.strictEqual(agentHostAuthority('192.168.1.1:8080'), '192.168.1.1__8080');
		assert.strictEqual(agentHostAuthority('my-host:9090'), 'my-host__9090');
		assert.strictEqual(agentHostAuthority('host.name:80'), 'host.name__80');
	});

	test('address with uppercase or underscore falls through to hex', () => {
		assert.strictEqual(agentHostAuthority('LOCALHOST'), 'hex-4c4f43414c484f5354');
		const authority = agentHostAuthority('host_name:8080');
		assert.ok(authority.startsWith('hex-'), `expected hex for underscore address, got: ${authority}`);
	});

	test('address with exotic characters is hex-encoded', () => {
		assert.ok(agentHostAuthority('user@host:8080').startsWith('hex-'));
		assert.ok(agentHostAuthority('host with spaces').startsWith('hex-'));
		assert.ok(agentHostAuthority('http://myhost:3000').startsWith('hex-'));
	});

	test('ws:// prefix is normalized so authority matches bare address', () => {
		assert.strictEqual(agentHostAuthority('ws://127.0.0.1:8080'), agentHostAuthority('127.0.0.1:8080'));
		assert.strictEqual(agentHostAuthority('ws://localhost:9090'), agentHostAuthority('localhost:9090'));
	});

	test('remote local address does not collide with the ambient authority', () => {
		const authority = agentHostAuthority('local');
		const wrapped = toAgentHostUri(URI.file('/remote/file.txt'), authority);

		assert.deepStrictEqual({
			authority,
			normalizedAuthority: agentHostAuthority('ws://local'),
			similarAddressAuthority: agentHostAuthority('remote_local'),
			wrappedScheme: wrapped.scheme,
			wrappedAuthority: wrapped.authority,
		}, {
			authority: 'remote_local',
			normalizedAuthority: 'remote_local',
			similarAddressAuthority: 'hex-72656d6f74655f6c6f63616c',
			wrappedScheme: AGENT_HOST_SCHEME,
			wrappedAuthority: 'remote_local',
		});
	});

	test('different addresses produce different authorities', () => {
		const cases = ['localhost:8080', 'localhost:8081', '192.168.1.1:8080', 'host-name:80', 'host.name:80', 'host_name:80', 'user@host:8080', '_', 'hex-5f', 'HEX-5f'];
		const results = cases.map(agentHostAuthority);
		const unique = new Set(results);
		assert.strictEqual(unique.size, cases.length, 'all authorities must be unique');
	});

	test('authority is valid in a URI authority position', () => {
		const addresses = ['localhost', 'LOCALHOST', 'localhost:8081', 'user@host:8080', 'host with spaces', 'wss://example.com/Path', '192.168.1.1:9090'];
		for (const address of addresses) {
			const authority = agentHostAuthority(address);
			const uri = URI.from({ scheme: AGENT_HOST_SCHEME, authority, path: '/test' });
			assert.strictEqual(URI.parse(uri.toString()).authority, authority, `authority for '${address}' must round-trip through URI serialization`);
		}
	});

	test('authority is valid in a URI scheme position', () => {
		const addresses = ['localhost', 'LOCALHOST', 'localhost:8081', 'user@host:8080', 'host with spaces', 'wss://example.com/Path'];
		for (const address of addresses) {
			const authority = agentHostAuthority(address);
			const scheme = remoteAgentHostSessionTypeId(authority, 'copilot');
			const uri = URI.from({ scheme, path: '/test' });
			assert.strictEqual(URI.parse(uri.toString()).scheme, scheme, `scheme for '${address}' must round-trip through URI serialization`);
		}
	});

	test('prefix pattern matches the authorities of exactly the addresses with that prefix', () => {
		const pattern = new RegExp(`^${agentHostAuthorityPrefixPattern('tunnel:')}`);
		const addresses = ['tunnel:abc', 'tunnel:ABC', 'tunnel:a_b', 'tunnel', 'tunnelx:abc', 'tunnel_abc', 'TUNNEL:abc', 'cloudsandbox:abc', 'my-host:8080'];
		assert.deepStrictEqual(addresses.filter(address => pattern.test(agentHostAuthority(address))), ['tunnel:abc', 'tunnel:ABC', 'tunnel:a_b']);
	});
});

suite('toAgentHostUri / fromAgentHostUri', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('round-trips a file URI', () => {
		const original = URI.file('/home/user/project/file.ts');
		const wrapped = toAgentHostUri(original, 'my-server');
		assert.strictEqual(wrapped.scheme, AGENT_HOST_SCHEME);
		assert.strictEqual(wrapped.authority, 'my-server');

		const unwrapped = fromAgentHostUri(wrapped);
		assert.strictEqual(unwrapped.scheme, 'file');
		assert.strictEqual(unwrapped.path, original.path);
	});

	test('round-trips an opaque URI', () => {
		const original = URI.parse('mcp-top-level:copilotcli:session-1:github');
		const wrapped = toAgentHostUri(original, 'remote-host');
		assert.deepStrictEqual({
			scheme: wrapped.scheme,
			path: wrapped.path,
			roundTrip: fromAgentHostUri(wrapped).toString(),
		}, {
			scheme: AGENT_HOST_SCHEME,
			path: '/copilotcli:session-1:github',
			roundTrip: original.toString(),
		});
	});

	test('round-trips a URI with authority', () => {
		const original = URI.from({ scheme: 'agenthost-content', authority: 'session1', path: '/snap/before' });
		const wrapped = toAgentHostUri(original, 'remote-host');
		const unwrapped = fromAgentHostUri(wrapped);
		assert.strictEqual(unwrapped.scheme, 'agenthost-content');
		assert.strictEqual(unwrapped.authority, 'session1');
		assert.strictEqual(unwrapped.path, '/snap/before');
	});

	test('round-trips query and fragment for synthetic content URIs', () => {
		const original = URI.from({
			scheme: 'git-blob',
			path: '/src/app.ts',
			query: JSON.stringify({ sessionUri: 'copilot:/abc', sha: 'cafe1234' }),
			fragment: 'L1',
		});

		const wrapped = toAgentHostUri(original, 'remote-host');
		const unwrapped = fromAgentHostUri(wrapped);

		assert.deepStrictEqual({
			wrappedPath: wrapped.path,
			wrappedFragment: wrapped.fragment,
			unwrapped: unwrapped.toString(),
		}, {
			wrappedPath: original.path,
			wrappedFragment: original.fragment,
			unwrapped: original.toString(),
		});
	});

	test('local authority preserves directly resolvable filesystem URIs', () => {
		const file = URI.file('/workspace/test.ts');
		const remote = URI.from({ scheme: 'vscode-remote', authority: 'wsl+ubuntu', path: '/workspace/test.ts' });

		assert.deepStrictEqual({
			localFile: toAgentHostUri(file, 'local').toString(),
			localRemote: toAgentHostUri(remote, 'local').toString(),
			remoteRemote: toAgentHostUri(remote, 'remote-host').scheme,
		}, {
			localFile: file.toString(),
			localRemote: remote.toString(),
			remoteRemote: AGENT_HOST_SCHEME,
		});
	});

	test('a content ref is marked as one and still round-trips', () => {
		const original = URI.parse('ahp-session:/ab456a26/changeset/turncontent/2011679d');

		const asContent = toAgentHostContentUri(original, 'remote-host');
		const asFile = toAgentHostUri(original, 'remote-host');

		assert.deepStrictEqual({
			contentMarked: isAgentHostContentRefUri(asContent),
			fileMarked: isAgentHostContentRefUri(asFile),
			plainUriMarked: isAgentHostContentRefUri(original),
			roundTripped: fromAgentHostUri(asContent).toString(),
		}, {
			contentMarked: true,
			fileMarked: false,
			plainUriMarked: false,
			roundTripped: original.toString(),
		});
	});

	test('a content ref that is directly resolvable on the local connection stays unwrapped', () => {
		const file = URI.file('/workspace/test.ts');
		const remote = URI.from({ scheme: 'vscode-remote', authority: 'wsl+ubuntu', path: '/workspace/test.ts' });
		const displayFile = URI.file('/repo/test.ts');

		assert.deepStrictEqual({
			file: toAgentHostContentUri(file, 'local').toString(),
			remote: toAgentHostContentUri(remote, 'local').toString(),
			fileWithLabel: toAgentHostContentUri(file, 'local', displayFile).toString(),
			remoteWithLabel: toAgentHostContentUri(remote, 'local', displayFile).toString(),
		}, {
			file: file.toString(),
			remote: remote.toString(),
			fileWithLabel: file.toString(),
			remoteWithLabel: remote.toString(),
		});
	});

	test('content refs display file paths and preserve their original addresses after serialization', () => {
		const content = URI.parse('opaque-content://store/7f3a?revision=1#L2');
		const files = [
			URI.parse('file:///repo/src/index.html'),
			URI.parse('file:///repo/docs/index.html'),
			URI.parse('file:///C:/repo/file%20name.ts'),
		];
		const wrapped = files.map(file => toAgentHostContentUri(content, 'remote-host', file));

		assert.deepStrictEqual({
			paths: wrapped.map(uri => uri.path),
			unique: new Set(wrapped.map(uri => uri.toString())).size,
			restored: wrapped.map(uri => {
				const restored = URI.parse(uri.toString());
				return {
					contentRef: isAgentHostContentRefUri(restored),
					content: fromAgentHostUri(restored).toString(),
				};
			}),
		}, {
			paths: ['/repo/src/index.html', '/repo/docs/index.html', '/C:/repo/file name.ts'],
			unique: 3,
			restored: files.map(() => ({ contentRef: true, content: content.toString() })),
		});
	});

	test('file display paths preserve pathless content addresses', () => {
		const content = URI.parse('opaque-content://store?revision=1');
		const wrapped = toAgentHostContentUri(content, 'remote-host', URI.file('/repo/index.html'));

		assert.deepStrictEqual({
			path: wrapped.path,
			content: fromAgentHostUri(URI.parse(wrapped.toString())).toString(),
		}, {
			path: '/repo/index.html',
			content: content.toString(),
		});
	});

	test('preserves full file identities for snapshots with the same display path', () => {
		const content = URI.parse('opaque-content://store/7f3a?revision=1#L2');
		const file = URI.parse('file://first/repo/index.html?ref=main#L1');
		const files = [
			file,
			file.with({ scheme: 'other-file' }),
			file.with({ authority: 'second' }),
			file.with({ query: 'ref=feature' }),
			file.with({ fragment: 'L2' }),
		];
		const restored = files.map(file => URI.parse(toAgentHostContentUri(content, 'remote-host', file).toString()));

		assert.deepStrictEqual({
			paths: restored.map(uri => uri.path),
			unique: new Set(restored.map(uri => uri.toString())).size,
			content: restored.map(uri => fromAgentHostUri(uri).toString()),
		}, {
			paths: files.map(() => '/repo/index.html'),
			unique: files.length,
			content: files.map(() => content.toString()),
		});
	});

	test('content refs with matching file paths retain local routing and content read-back', () => {
		const file = URI.file('/repo/index.html');
		const content = URI.parse('opaque-content:/repo/index.html');
		const legacy = toAgentHostContentUri(content, 'remote-host');
		const wrapped = toAgentHostContentUri(content, 'remote-host', file);

		assert.deepStrictEqual({
			local: toAgentHostContentUri(file, 'local', file).toString(),
			path: wrapped.path,
			legacyContent: fromAgentHostUri(legacy).toString(),
			content: fromAgentHostUri(wrapped).toString(),
			distinct: legacy.toString() !== wrapped.toString(),
		}, {
			local: file.toString(),
			path: file.path,
			legacyContent: content.toString(),
			content: content.toString(),
			distinct: true,
		});
	});

	test('resource URI mappers translate remote resources and preserve local resources', () => {
		const original = URI.file('/remote/file.txt');
		const remote = createAgentHostResourceUriMapper('remote-host');
		const mapped = remote.fromAgentHost(original);
		const otherHost = toAgentHostUri(original, 'other-host');

		assert.deepStrictEqual({
			mapped: mapped.toString(),
			unmapped: remote.toAgentHost(mapped).toString(),
			otherHost: remote.toAgentHost(otherHost).toString(),
			localFrom: identityAgentHostResourceUriMapper.fromAgentHost(original).toString(),
			localTo: identityAgentHostResourceUriMapper.toAgentHost(original).toString(),
		}, {
			mapped: toAgentHostUri(original, 'remote-host').toString(),
			unmapped: original.toString(),
			otherHost: otherHost.toString(),
			localFrom: original.toString(),
			localTo: original.toString(),
		});
	});

	test('editor-remote resource URI mapper preserves workspace identities', () => {
		const mapper = createEditorRemoteAgentHostResourceUriMapper('wsl+Ubuntu', 'editor-remote');
		const remote = URI.parse('vscode-remote://wsl+Ubuntu/workspace?query=value#fragment');
		const file = URI.parse('file:///workspace?query=value#fragment');
		const otherRemote = URI.parse('vscode-remote://wsl+other/workspace');
		const content = URI.parse('agenthost-content:/session/output?query=value#fragment');
		const wrapped = toAgentHostUri(file, 'editor-remote');
		const otherHost = toAgentHostUri(file, 'other-host');

		assert.deepStrictEqual({
			toHost: mapper.toAgentHost(remote).toString(),
			filePassthrough: mapper.toAgentHost(file).toString(),
			mixedCase: mapper.toAgentHost(remote.with({ authority: 'WSL+uBUNTU' })).toString(),
			otherAuthority: mapper.toAgentHost(otherRemote).toString(),
			unwrapped: mapper.toAgentHost(wrapped).toString(),
			otherHostWrapped: mapper.toAgentHost(otherHost).toString(),
			toClient: mapper.fromAgentHost(file).toString(),
			remotePassthrough: mapper.fromAgentHost(remote).toString(),
			otherRemotePassthrough: mapper.fromAgentHost(otherRemote).toString(),
			content: mapper.fromAgentHost(content).toString(),
			remoteRoundTrip: mapper.fromAgentHost(mapper.toAgentHost(remote)).toString(),
			hostRoundTrip: mapper.toAgentHost(mapper.fromAgentHost(file)).toString(),
		}, {
			toHost: file.toString(),
			filePassthrough: file.toString(),
			mixedCase: file.toString(),
			otherAuthority: otherRemote.toString(),
			unwrapped: file.toString(),
			otherHostWrapped: otherHost.toString(),
			toClient: remote.toString(),
			remotePassthrough: remote.toString(),
			otherRemotePassthrough: otherRemote.toString(),
			content: toAgentHostUri(content, 'editor-remote').toString(),
			remoteRoundTrip: remote.toString(),
			hostRoundTrip: file.toString(),
		});
	});

	test('agentHostUri for root path produces valid encoded URI', () => {
		const authority = agentHostAuthority('localhost:8089');
		const uri = agentHostUri(authority, '/');
		assert.strictEqual(uri.scheme, AGENT_HOST_SCHEME);
		assert.strictEqual(uri.authority, authority);
		// The decoded path should be root
		assert.strictEqual(fromAgentHostUri(uri).path, '/');
	});

	test('fromAgentHostUri falls back to a file URI when metadata is missing', () => {
		const uri = URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'host', path: '/file' });
		const result = fromAgentHostUri(uri);
		// Should not throw - falls back to a file URI using the path verbatim
		assert.strictEqual(result.scheme, 'file');
		assert.strictEqual(result.path, '/file');
	});
});

suite('AGENT_HOST_LABEL_FORMATTER', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('label is the original path verbatim for file URIs', () => {
		const authority = agentHostAuthority('localhost:8089');
		const originalPath = '/Users/roblou/code/vscode';
		const encodedUri = agentHostUri(authority, originalPath);

		assert.strictEqual(AGENT_HOST_LABEL_FORMATTER.formatting.label, '${path}');
		assert.strictEqual(encodedUri.path, originalPath);
	});

	test('label is the original path verbatim for URIs with authority', () => {
		const originalUri = URI.from({ scheme: 'agenthost-content', authority: 'myhost', path: '/snap/before' });
		const encodedUri = toAgentHostUri(originalUri, 'remote-host');

		assert.strictEqual(encodedUri.path, '/snap/before');
	});

	test('label is the original path verbatim for git-blob URIs', () => {
		const originalUri = URI.from({
			scheme: 'git-blob',
			path: '/src/app.ts',
			query: JSON.stringify({ sessionUri: 'copilot:/abc', sha: 'cafe1234' }),
		});
		const encodedUri = toAgentHostUri(originalUri, 'remote-host');

		assert.strictEqual(encodedUri.path, '/src/app.ts');
	});
});

suite('AgentHostFileSystemProvider - authority registrations', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	class NamedConnection implements IRemoteFilesystemConnection {
		readonly listCalls: URI[] = [];
		readonly readCalls: URI[] = [];

		constructor(private readonly name: string) { }

		async resourceList(uri: URI): Promise<ResourceListResult> {
			this.listCalls.push(uri);
			return { entries: [{ name: `${this.name}.txt`, type: 'file' }] };
		}

		async resourceRead(uri: URI): Promise<ResourceReadResult> {
			this.readCalls.push(uri);
			return { data: this.name, encoding: ContentEncoding.Utf8 };
		}
		async resourceWrite(): Promise<{}> { return {}; }
		async resourceCopy(): Promise<{}> { return {}; }
		async resourceDelete(): Promise<{}> { return {}; }
		async resourceMove(): Promise<{}> { return {}; }
		async resourceResolve(params: ResourceResolveParams): Promise<ResourceResolveResult> {
			const uri = typeof params.uri === 'string' ? URI.parse(params.uri) : URI.revive(params.uri)!;
			return { uri: uri.toString(), type: ResourceType.File };
		}
		async resourceMkdir(): Promise<{}> { return {}; }
	}

	test('resolves an Agent Host URI when its authority differs from the registration only by case', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const connection = new NamedConnection('host');
		disposables.add(provider.registerAuthority('host', connection));
		const resource = agentHostUri('host', '/workspace/file').with({ authority: 'HOST' });

		const contents = VSBuffer.wrap(await provider.readFile(resource)).toString();

		assert.deepStrictEqual({ contents, reads: connection.readCalls.map(uri => uri.toString()) }, {
			contents: 'host',
			reads: [URI.file('/workspace/file').toString()],
		});
	});

	test('keeps case-sensitive Agent Host client identifiers distinct', async () => {
		const provider = disposables.add(new AgentHostClientFileSystemProvider());
		const lowerConnection = new NamedConnection('lower');
		const upperConnection = new NamedConnection('upper');
		disposables.add(provider.registerAuthority('client', lowerConnection));
		disposables.add(provider.registerAuthority('CLIENT', upperConnection));

		const lowerContents = VSBuffer.wrap(await provider.readFile(toAgentClientUri(URI.file('/workspace/file'), 'client'))).toString();
		const upperContents = VSBuffer.wrap(await provider.readFile(toAgentClientUri(URI.file('/workspace/file'), 'CLIENT'))).toString();

		assert.deepStrictEqual({ lowerContents, upperContents }, { lowerContents: 'lower', upperContents: 'upper' });
	});

	test('disposing a stale registration does not remove a newer registration for the same authority', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const first = new NamedConnection('first');
		const second = new NamedConnection('second');
		const firstRegistration = disposables.add(provider.registerAuthority('client', first));
		disposables.add(provider.registerAuthority('client', second));

		firstRegistration.dispose();
		const entries = await provider.readdir(agentHostUri('client', '/workspace'));

		assert.deepStrictEqual({ entries, firstCalls: first.listCalls, secondCalls: second.listCalls.map(uri => uri.toString()) }, {
			entries: [['second.txt', FileType.File]],
			firstCalls: [],
			secondCalls: [URI.file('/workspace').toString()],
		});
	});

	test('disposing the newest registration falls back to the previous one without entering grace', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const first = new NamedConnection('first');
		const second = new NamedConnection('second');
		disposables.add(provider.registerAuthority('client', first));
		const secondRegistration = provider.registerAuthority('client', second);

		secondRegistration.dispose();
		const entries = await provider.readdir(agentHostUri('client', '/workspace'));

		assert.deepStrictEqual({ entries, firstCalls: first.listCalls.map(uri => uri.toString()), secondCalls: second.listCalls }, {
			entries: [['first.txt', FileType.File]],
			firstCalls: [URI.file('/workspace').toString()],
			secondCalls: [],
		});
	});

	test('operation issued during reconnect window waits for the replacement registration', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider(50));
		const first = new NamedConnection('first');
		const second = new NamedConnection('second');

		// Register, then dispose — we're now inside the grace window.
		const firstRegistration = provider.registerAuthority('client', first);
		firstRegistration.dispose();

		// Issue an operation while no connection is bound. It should
		// queue, waiting for a re-registration.
		const pending = provider.readdir(agentHostUri('client', '/workspace'));

		// Reconnect within the grace window.
		disposables.add(provider.registerAuthority('client', second));

		const entries = await pending;
		assert.deepStrictEqual({ entries, firstCalls: first.listCalls, secondCalls: second.listCalls.map(uri => uri.toString()) }, {
			entries: [['second.txt', FileType.File]],
			firstCalls: [],
			secondCalls: [URI.file('/workspace').toString()],
		});
	});

	test('in-flight resource read retries through a replacement connection', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const first = new NamedConnection('first');
		const second = new NamedConnection('second');
		const firstRead = new DeferredPromise<ResourceReadResult>();
		const firstReadStarted = new DeferredPromise<void>();
		first.resourceRead = uri => {
			first.readCalls.push(uri);
			firstReadStarted.complete();
			return firstRead.p;
		};
		disposables.add(provider.registerAuthority('client', first));

		const pending = provider.readFile(agentHostUri('client', '/workspace/file.txt'));
		await firstReadStarted.p;
		disposables.add(provider.registerAuthority('client', second));

		const content = await pending;
		assert.deepStrictEqual({ content: VSBuffer.wrap(content).toString(), firstCalls: first.readCalls.map(uri => uri.toString()), secondCalls: second.readCalls.map(uri => uri.toString()) }, {
			content: 'second',
			firstCalls: [URI.file('/workspace/file.txt').toString()],
			secondCalls: [URI.file('/workspace/file.txt').toString()],
		});
	});

	test('concurrent reads retry through a replacement connection with leak monitoring enabled', async () => {
		disposables.add(setGlobalLeakWarningThreshold(20));
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const first = new NamedConnection('first');
		const second = new NamedConnection('second');
		const firstRead = new DeferredPromise<ResourceReadResult>();
		const readsStarted = new DeferredPromise<void>();
		first.resourceRead = uri => {
			first.readCalls.push(uri);
			if (first.readCalls.length === 3) {
				readsStarted.complete();
			}
			return firstRead.p;
		};
		disposables.add(provider.registerAuthority('client', first));

		const pending = [1, 2, 3].map(index => provider.readFile(agentHostUri('client', `/workspace/file${index}.txt`)));
		await readsStarted.p;
		disposables.add(provider.registerAuthority('client', second));

		try {
			const contents = await raceTimeout(Promise.all(pending), 1000);
			assert.deepStrictEqual(contents?.map(content => VSBuffer.wrap(content).toString()), ['second', 'second', 'second']);
		} finally {
			firstRead.complete({ data: 'first', encoding: ContentEncoding.Utf8 });
			await Promise.allSettled(pending);
		}
	});

	test('concurrent stats above the leak threshold do not report a listener leak', async () => {
		// The test runner fails any test that reports an unexpected error, such as a ListenerLeakError.
		disposables.add(setGlobalLeakWarningThreshold(5));
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const connection = new NamedConnection('connection');
		const burstSize = 30;
		const resolve = new DeferredPromise<void>();
		const allResolvesStarted = new DeferredPromise<void>();
		let resolveCalls = 0;
		connection.resourceResolve = async params => {
			if (++resolveCalls === burstSize) {
				allResolvesStarted.complete();
			}
			await resolve.p;
			return { uri: params.uri.toString(), type: ResourceType.File };
		};
		disposables.add(provider.registerAuthority('client', connection));

		const pending = Array.from({ length: burstSize }, (_, index) => provider.stat(agentHostUri('client', `/workspace/file${index}.txt`)));
		await allResolvesStarted.p;
		resolve.complete();
		const stats = await Promise.all(pending);

		assert.deepStrictEqual(stats.map(stat => stat.type), Array(burstSize).fill(FileType.File));
	});

	test('in-flight read rejection retries after its connection is replaced', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const first = new NamedConnection('first');
		const second = new NamedConnection('second');
		const firstList = new DeferredPromise<ResourceListResult>();
		const firstListStarted = new DeferredPromise<void>();
		first.resourceList = uri => {
			first.listCalls.push(uri);
			firstListStarted.complete();
			return firstList.p;
		};
		const firstRegistration = provider.registerAuthority('client', first);

		const pending = provider.readdir(agentHostUri('client', '/workspace'));
		await firstListStarted.p;
		firstList.error(new Error('Client disconnected'));
		firstRegistration.dispose();
		disposables.add(provider.registerAuthority('client', second));

		const entries = await pending;
		assert.deepStrictEqual({ entries, firstCalls: first.listCalls.map(uri => uri.toString()), secondCalls: second.listCalls.map(uri => uri.toString()) }, {
			entries: [['second.txt', FileType.File]],
			firstCalls: [URI.file('/workspace').toString()],
			secondCalls: [URI.file('/workspace').toString()],
		});
	});

	test('operation issued in the grace window rejects with Unavailable when no reconnect arrives', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider(20));
		const first = new NamedConnection('first');

		const firstRegistration = provider.registerAuthority('client', first);
		firstRegistration.dispose();

		const pending = provider.readdir(agentHostUri('client', '/workspace'));

		let caught: unknown;
		try {
			await pending;
		} catch (err) {
			caught = err;
		}
		assert.ok(caught instanceof Error, 'expected an error');
		assert.strictEqual(toFileSystemProviderErrorCode(caught as Error), FileSystemProviderErrorCode.Unavailable);
	});

	test('operation rejects immediately when no authority was ever registered', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider(50));

		let caught: unknown;
		try {
			await provider.readdir(agentHostUri('never', '/workspace'));
		} catch (err) {
			caught = err;
		}
		assert.ok(caught instanceof Error, 'expected an error');
		assert.strictEqual(toFileSystemProviderErrorCode(caught as Error), FileSystemProviderErrorCode.Unavailable);
	});

	test('read operations preserve Unavailable when no authority is registered', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const resource = agentHostUri('client', '/workspace/file.txt');
		const results = await Promise.allSettled([
			provider.stat(resource),
			provider.realpath(resource),
			provider.readFile(resource),
		]);

		assert.deepStrictEqual(results.map(result => result.status === 'rejected' ? toFileSystemProviderErrorCode(result.reason) : undefined), [
			FileSystemProviderErrorCode.Unavailable,
			FileSystemProviderErrorCode.Unavailable,
			FileSystemProviderErrorCode.Unavailable,
		]);
	});

	test('operations on a reserved authority wait for the first registration', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider(20));
		const connection = new NamedConnection('connection');
		disposables.add(provider.reserveAuthority('client', 10_000));
		// Ending one of two reservations does not stop the wait.
		provider.reserveAuthority('client', 10_000).dispose();

		const pendingList = provider.readdir(agentHostUri('client', '/workspace'));
		const pendingRead = provider.readFile(agentHostUri('client', '/workspace/file.txt'));
		const pendingWrite = provider.writeFile(agentHostUri('client', '/workspace/out.txt'), VSBuffer.fromString('x').buffer, { create: true, overwrite: true, unlock: false, atomic: false });
		// Longer than the grace window: a reservation is not a grace window.
		await timeout(40);
		disposables.add(provider.registerAuthority('client', connection));

		const [entries, content] = await Promise.all([pendingList, pendingRead, pendingWrite]);
		assert.deepStrictEqual({ entries, content: VSBuffer.wrap(content).toString() }, {
			entries: [['connection.txt', FileType.File]],
			content: 'connection',
		});
	});

	test('a reservation that times out or is disposed without a registration fails waiting operations with Unavailable', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider());
		disposables.add(provider.reserveAuthority('timed-out', 10));
		const disposed = provider.reserveAuthority('disposed', 10_000);

		const results = await Promise.allSettled([
			provider.readdir(agentHostUri('timed-out', '/workspace')),
			(async () => {
				const pending = provider.stat(agentHostUri('disposed', '/workspace/file.txt'));
				disposed.dispose();
				return pending;
			})(),
		]);

		assert.deepStrictEqual(results.map(result => result.status === 'rejected' ? toFileSystemProviderErrorCode(result.reason) : result.status), [
			FileSystemProviderErrorCode.Unavailable,
			FileSystemProviderErrorCode.Unavailable,
		]);
	});

	test('a fulfilled reservation does not shorten the grace window of a later disconnect', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider(10_000));
		const first = new NamedConnection('first');
		const second = new NamedConnection('second');
		const reservation = provider.reserveAuthority('client', 10_000);
		const firstRegistration = provider.registerAuthority('client', first);

		firstRegistration.dispose();
		const pending = provider.readdir(agentHostUri('client', '/workspace'));
		reservation.dispose();
		await timeout(0);
		disposables.add(provider.registerAuthority('client', second));

		assert.deepStrictEqual(await pending, [['second.txt', FileType.File]]);
	});

	test('disposing the provider rejects an in-flight resource read', async () => {
		const provider = new AgentHostFileSystemProvider();
		const connection = new NamedConnection('connection');
		const readStarted = new DeferredPromise<void>();
		connection.resourceRead = uri => {
			connection.readCalls.push(uri);
			readStarted.complete();
			return new DeferredPromise<ResourceReadResult>().p;
		};
		const registration = provider.registerAuthority('client', connection);

		const pending = provider.readFile(agentHostUri('client', '/workspace/file.txt'));
		await readStarted.p;
		provider.dispose();
		registration.dispose();

		await assert.rejects(pending, error => error instanceof Error && toFileSystemProviderErrorCode(error) === FileSystemProviderErrorCode.Unavailable);
	});
});

suite('AgentHostFileSystemProvider - synthetic content schemes', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/**
	 * Stub connection that records the URIs it's asked about and returns
	 * canned data, so we can assert on the URIs the provider passes through.
	 */
	class StubConnection implements IRemoteFilesystemConnection {
		readonly readCalls: URI[] = [];
		readonly readEncodings: (ContentEncoding | undefined)[] = [];
		readonly listCalls: URI[] = [];
		readonly resolveCalls: ResourceResolveParams[] = [];
		readResult: ResourceReadResult = { data: 'stub-content', encoding: ContentEncoding.Utf8, contentType: 'text/plain' };

		async resourceRead(uri: URI, encoding?: ContentEncoding): Promise<ResourceReadResult> {
			this.readCalls.push(uri);
			this.readEncodings.push(encoding);
			return this.readResult;
		}
		async resourceList(uri: URI): Promise<ResourceListResult> {
			this.listCalls.push(uri);
			return { entries: [] };
		}
		async resourceWrite(): Promise<{}> { return {}; }
		async resourceCopy(): Promise<{}> { return {}; }
		async resourceDelete(): Promise<{}> { return {}; }
		async resourceMove(): Promise<{}> { return {}; }
		async resourceResolve(params: ResourceResolveParams): Promise<ResourceResolveResult> {
			this.resolveCalls.push(params);
			const uri = typeof params.uri === 'string' ? URI.parse(params.uri) : URI.revive(params.uri)!;
			return { uri: uri.toString(), type: ResourceType.File };
		}
		async resourceMkdir(): Promise<{}> { return {}; }
	}

	function setup() {
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const connection = new StubConnection();
		disposables.add(provider.registerAuthority('local', connection));
		return { provider, connection };
	}

	// Regression: AHPFileSystemProvider.stat() used to fall through to
	// _listDirectory(parent) for any URI whose decoded scheme wasn't
	// session-db, which fails with "Directory not found" for synthetic
	// content URIs that have no real parent directory. The diff editor
	// stats every URI before reading it, so this broke "open diff of a
	// modified file" entirely. The fix is the scheme allowlist in stat().

	for (const authority of ['local', 'remote']) {
		for (const content of [
			URI.parse(buildMcpResourceUri('opaque-mcp-channel:skills', 'skill://server/friendly/SKILL.md', 'Friendly')),
			URI.parse('agent-builtin-skill:/troubleshoot/SKILL.md'),
			URI.parse('agent-builtin:/skill/troubleshoot'),
		]) {
			test(`opens skill content read-only without filesystem resolution (${authority}, ${content.scheme})`, async () => {
				const provider = disposables.add(new AgentHostFileSystemProvider());
				const connection = new StubConnection();
				disposables.add(provider.registerAuthority(authority, connection));
				const wrapped = toAgentHostUri(content, authority);

				const stat = await provider.stat(wrapped);
				const path = await provider.realpath(wrapped);
				const bytes = await provider.readFile(wrapped);

				assert.deepStrictEqual({
					type: stat.type, readonly: stat.permissions === FilePermission.Readonly, path,
					content: VSBuffer.wrap(bytes).toString(), resources: connection.readCalls.map(uri => uri.toString()),
					resolved: connection.resolveCalls, listed: connection.listCalls,
				}, {
					type: FileType.File, readonly: true, path: content.path, content: 'stub-content',
					resources: [content.toString()], resolved: [], listed: [],
				});
			});
		}
	}

	test('stat returns File for git-blob: URIs without listing the parent', async () => {
		const { provider, connection } = setup();
		const inner = URI.from({ scheme: 'git-blob', authority: 'sess1', path: '/sha/encoded/file.ts' });
		const wrapped = toAgentHostUri(inner, 'local');

		const stat = await provider.stat(wrapped);

		assert.strictEqual(stat.type, FileType.File);
		assert.deepStrictEqual(connection.listCalls, [], 'stat must not list a synthetic parent directory');
	});

	test('stat returns File for session-db: URIs (parity with git-blob)', async () => {
		const { provider, connection } = setup();
		const inner = URI.from({ scheme: 'session-db', authority: 'sess1', path: '/snap/some-blob' });
		const wrapped = toAgentHostUri(inner, 'local');

		const stat = await provider.stat(wrapped);

		assert.strictEqual(stat.type, FileType.File);
		assert.deepStrictEqual(connection.listCalls, []);
	});

	test('stat uses resourceResolve for ordinary file: URIs', async () => {
		// Use a non-local authority so the URI actually goes through the
		// agent-host wrapping (toAgentHostUri short-circuits 'local'
		// + file:// to return the URI unchanged).
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const connection = new StubConnection();
		disposables.add(provider.registerAuthority('remote', connection));
		const wrapped = agentHostUri('remote', '/some/file.ts');

		await provider.stat(wrapped);
		assert.strictEqual(connection.resolveCalls.length, 1);
		assert.strictEqual(connection.listCalls.length, 0);
	});

	// Regression: the diff editor stats before reading, and a content ref is not
	// a filesystem entry, so the stat failed and the read never ran.
	test('stat treats a marked content ref as a read-only file whatever its scheme', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const connection = new StubConnection();
		disposables.add(provider.registerAuthority('remote', connection));
		const inner = URI.parse('ahp-session:/ab456a26/changeset/turncontent/2011679d');
		const wrapped = toAgentHostContentUri(inner, 'remote');

		const stat = await provider.stat(wrapped);

		assert.deepStrictEqual({
			type: stat.type,
			readonly: stat.permissions === FilePermission.Readonly,
			resolved: connection.resolveCalls.length,
			listed: connection.listCalls.length,
		}, {
			type: FileType.File,
			readonly: true,
			resolved: 0,
			listed: 0,
		});
	});

	test('realpath returns a marked content ref unchanged without resolving it', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const connection = new StubConnection();
		disposables.add(provider.registerAuthority('remote', connection));
		const inner = URI.parse('ahp-session:/ab456a26/changeset/turncontent/2011679d');
		const wrapped = toAgentHostContentUri(inner, 'remote');

		const path = await provider.realpath(wrapped);

		assert.deepStrictEqual({ path, resolved: connection.resolveCalls.length }, {
			path: wrapped.path,
			resolved: 0,
		});
	});

	// A content ref whose original URI carries no path wraps to `/`, which is
	// also how the provider addresses its own synthetic root.
	test('stat reports a pathless content ref as a file, not the provider root', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const connection = new StubConnection();
		disposables.add(provider.registerAuthority('remote', connection));
		const wrapped = toAgentHostContentUri(URI.parse('agenthost-content://session'), 'remote');

		const stat = await provider.stat(wrapped);

		assert.deepStrictEqual({ wrappedPath: wrapped.path, type: stat.type }, {
			wrappedPath: '/',
			type: FileType.File,
		});
	});

	test('readFile still asks the host for the content ref it declined to stat', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const connection = new StubConnection();
		disposables.add(provider.registerAuthority('remote', connection));
		const inner = URI.parse('ahp-session:/ab456a26/changeset/turncontent/2011679d');

		const bytes = await provider.readFile(toAgentHostContentUri(inner, 'remote'));

		assert.deepStrictEqual({
			content: VSBuffer.wrap(bytes).toString(),
			resources: connection.readCalls.map(u => u.toString()),
		}, {
			content: 'stub-content',
			resources: [inner.toString()],
		});
	});

	for (const authority of ['remote', 'local']) {
		test(`reads the original content address when a ${authority} snapshot displays a different file path`, async () => {
			const provider = disposables.add(new AgentHostFileSystemProvider());
			const connection = new StubConnection();
			disposables.add(provider.registerAuthority(authority, connection));
			const content = URI.parse('opaque-content://store/7f3a?revision=1#L2');
			const wrapped = toAgentHostContentUri(content, authority, URI.file('/repo/index.html'));

			const stat = await provider.stat(wrapped);
			const path = await provider.realpath(wrapped);
			const bytes = await provider.readFile(wrapped);

			assert.deepStrictEqual({
				path,
				readonly: stat.permissions === FilePermission.Readonly,
				content: VSBuffer.wrap(bytes).toString(),
				resources: connection.readCalls.map(uri => uri.toString()),
				resolved: connection.resolveCalls.length,
				listed: connection.listCalls.length,
			}, {
				path: '/repo/index.html',
				readonly: true,
				content: 'stub-content',
				resources: [content.toString()],
				resolved: 0,
				listed: 0,
			});
		});
	}

	test('readFile passes the decoded synthetic URI through to the connection', async () => {
		const { provider, connection } = setup();
		const inner = URI.from({ scheme: 'git-blob', authority: 'sess1', path: '/sha/encoded/file.ts' });
		const wrapped = toAgentHostUri(inner, 'local');

		const bytes = await provider.readFile(wrapped);

		assert.strictEqual(VSBuffer.wrap(bytes).toString(), 'stub-content');
		assert.deepStrictEqual({
			resources: connection.readCalls.map(u => u.toString()),
			encodings: connection.readEncodings,
		}, {
			resources: [inner.toString()],
			encodings: [ContentEncoding.Base64],
		});
	});

	test('readFile decodes binary Base64 content', async () => {
		const { provider, connection } = setup();
		disposables.add(provider.registerAuthority('remote', connection));
		connection.readResult = { data: 'UEsAAf8=', encoding: ContentEncoding.Base64, contentType: 'application/zip' };

		const bytes = await provider.readFile(agentHostUri('remote', '/tmp/logs.zip'));

		assert.deepStrictEqual([...bytes], [80, 75, 0, 1, 255]);
	});

	test('full stat-then-read round-trip mirrors the diff editor flow', async () => {
		// This is the exact sequence the workbench's TextFileEditorModel
		// goes through when DiffEditorInput.createModel resolves: stat
		// the URI, then read the file. Pre-fix this combo failed at the
		// stat step before readFile was even called.
		const { provider } = setup();
		const inner = URI.from({ scheme: 'git-blob', authority: 'sess1', path: '/sha/encoded/file.ts' });
		const wrapped = toAgentHostUri(inner, 'local');

		const stat = await provider.stat(wrapped);
		assert.strictEqual(stat.type, FileType.File);
		const bytes = await provider.readFile(wrapped);
		assert.strictEqual(VSBuffer.wrap(bytes).toString(), 'stub-content');
	});
});

suite('AgentHostFileSystemProvider - permission errors and requestResourceAccess', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/**
	 * Stub connection whose individual operations can be configured to throw.
	 * Records every `resourceRequest` call so tests can assert URI translation
	 * and the read/write flags forwarded to the receiver.
	 */
	class ConfigurableConnection implements IRemoteFilesystemConnection {
		readError: unknown | undefined;
		writeError: unknown | undefined;
		listError: unknown | undefined;
		deleteError: unknown | undefined;
		moveError: unknown | undefined;
		copyError: unknown | undefined;
		resolveError: unknown | undefined;
		mkdirError: unknown | undefined;
		requestError: unknown | undefined;
		readonly requestCalls: ResourceRequestParams[] = [];
		hasResourceRequest = true;

		async resourceRead(): Promise<ResourceReadResult> {
			if (this.readError) { throw this.readError; }
			return { data: '', encoding: ContentEncoding.Utf8 };
		}
		async resourceList(): Promise<ResourceListResult> {
			if (this.listError) { throw this.listError; }
			return { entries: [] };
		}
		async resourceWrite(): Promise<{}> {
			if (this.writeError) { throw this.writeError; }
			return {};
		}
		async resourceCopy(): Promise<{}> {
			if (this.copyError) { throw this.copyError; }
			return {};
		}
		async resourceDelete(): Promise<{}> {
			if (this.deleteError) { throw this.deleteError; }
			return {};
		}
		async resourceMove(): Promise<{}> {
			if (this.moveError) { throw this.moveError; }
			return {};
		}
		async resourceResolve(params: ResourceResolveParams): Promise<ResourceResolveResult> {
			if (this.resolveError) { throw this.resolveError; }
			const uri = typeof params.uri === 'string' ? URI.parse(params.uri) : URI.revive(params.uri)!;
			return { uri: uri.toString(), type: ResourceType.File };
		}
		async resourceMkdir(): Promise<{}> {
			if (this.mkdirError) { throw this.mkdirError; }
			return {};
		}
		// Defined as a property so we can `delete` it to simulate a connection
		// without resourceRequest support (e.g. older protocol clients).
		resourceRequest? = async (params: ResourceRequestParams): Promise<ResourceRequestResult> => {
			this.requestCalls.push(params);
			if (this.requestError) { throw this.requestError; }
			return {};
		};
	}

	function setup(opts: { withResourceRequest?: boolean } = {}) {
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const connection = new ConfigurableConnection();
		if (opts.withResourceRequest === false) {
			connection.hasResourceRequest = false;
			delete connection.resourceRequest;
		}
		// Use a non-`local` authority so file URIs actually go through the
		// AHP wrapping; toAgentHostUri short-circuits 'local'+file:// to
		// return the URI unchanged, which would bypass the provider entirely.
		disposables.add(provider.registerAuthority('remote', connection));
		return { provider, connection };
	}

	function permissionDenied(uri: string): ProtocolError {
		return new ProtocolError(AhpErrorCodes.PermissionDenied, 'denied', { request: { uri, read: true } });
	}

	test('readFile maps PermissionDenied to NoPermissions (not FileNotFound)', async () => {
		const { provider, connection } = setup();
		const wrapped = agentHostUri('remote', '/secret');
		connection.readError = permissionDenied(wrapped.toString());

		try {
			await provider.readFile(wrapped);
			assert.fail('expected readFile to reject');
		} catch (err) {
			assert.strictEqual(
				toFileSystemProviderErrorCode(err instanceof Error ? err : undefined),
				FileSystemProviderErrorCode.NoPermissions,
			);
		}
	});

	test('readFile still maps generic errors to FileNotFound', async () => {
		const { provider, connection } = setup();
		const wrapped = agentHostUri('remote', '/missing');
		connection.readError = new Error('boom');

		try {
			await provider.readFile(wrapped);
			assert.fail('expected readFile to reject');
		} catch (err) {
			assert.strictEqual(
				toFileSystemProviderErrorCode(err instanceof Error ? err : undefined),
				FileSystemProviderErrorCode.FileNotFound,
			);
		}
	});

	test('authentication failures remain Unavailable across filesystem operations', async () => {
		const { provider, connection } = setup();
		const wrapped = agentHostUri('remote', '/protected');
		const error = new ProtocolError(AhpErrorCodes.AuthRequired, 'Relay identity authentication is required');
		connection.readError = error;
		connection.listError = error;
		connection.resolveError = error;
		connection.writeError = error;
		connection.deleteError = error;
		connection.moveError = error;
		connection.copyError = error;
		connection.mkdirError = error;
		connection.requestError = error;
		const operations = [
			() => provider.stat(wrapped),
			() => provider.realpath(wrapped),
			() => provider.readFile(wrapped),
			() => provider.readdir(wrapped),
			() => provider.writeFile(wrapped, new Uint8Array(), { create: true, overwrite: true, unlock: false, atomic: false }),
			() => provider.delete(wrapped, { recursive: false, useTrash: false, atomic: false }),
			() => provider.rename(wrapped, agentHostUri('remote', '/dst'), { overwrite: true }),
			() => provider.copy(wrapped, agentHostUri('remote', '/dst'), { overwrite: true }),
			() => provider.mkdir(wrapped),
			() => provider.requestResourceAccess(wrapped, { read: true }),
		];
		for (const operation of operations) {
			await assert.rejects(operation(), err => err instanceof Error
				&& err.message === error.message
				&& toFileSystemProviderErrorCode(err) === FileSystemProviderErrorCode.Unavailable);
		}
	});

	test('writeFile / delete / rename / readdir all surface NoPermissions on PermissionDenied', async () => {
		const { provider, connection } = setup();
		const wrapped = agentHostUri('remote', '/no-write');
		const denied = permissionDenied(wrapped.toString());
		connection.writeError = denied;
		connection.deleteError = denied;
		connection.moveError = denied;
		connection.listError = denied;

		const codes: (FileSystemProviderErrorCode | undefined)[] = [];
		const collect = async (op: () => Promise<unknown>) => {
			try {
				await op();
			} catch (err) {
				codes.push(toFileSystemProviderErrorCode(err instanceof Error ? err : undefined));
			}
		};
		await collect(() => provider.writeFile(wrapped, new Uint8Array(), { create: true, overwrite: true, unlock: false, atomic: false }));
		await collect(() => provider.delete(wrapped, { recursive: false, useTrash: false, atomic: false }));
		await collect(() => provider.rename(wrapped, agentHostUri('remote', '/dst'), { overwrite: true }));
		await collect(() => provider.readdir(wrapped));

		assert.deepStrictEqual(codes, [
			FileSystemProviderErrorCode.NoPermissions,
			FileSystemProviderErrorCode.NoPermissions,
			FileSystemProviderErrorCode.NoPermissions,
			FileSystemProviderErrorCode.NoPermissions,
		]);
	});

	test('requestResourceAccess forwards the decoded URI and access flags', async () => {
		const { provider, connection } = setup();
		const wrapped = agentHostUri('remote', '/etc/foo');

		await provider.requestResourceAccess(wrapped, { read: true, write: true });

		assert.deepStrictEqual(connection.requestCalls, [
			{ channel: ROOT_STATE_URI, uri: URI.file('/etc/foo').toString(), read: true, write: true },
		]);
	});

	test('requestResourceAccess throws Unavailable when the connection has no resourceRequest', async () => {
		const { provider } = setup({ withResourceRequest: false });
		const wrapped = agentHostUri('remote', '/etc/foo');

		try {
			await provider.requestResourceAccess(wrapped, { read: true });
			assert.fail('expected requestResourceAccess to reject');
		} catch (err) {
			assert.strictEqual(
				toFileSystemProviderErrorCode(err instanceof Error ? err : undefined),
				FileSystemProviderErrorCode.Unavailable,
			);
		}
	});

	test('requestResourceAccess maps PermissionDenied to NoPermissions', async () => {
		const { provider, connection } = setup();
		const wrapped = agentHostUri('remote', '/etc/foo');
		connection.requestError = permissionDenied(wrapped.toString());

		try {
			await provider.requestResourceAccess(wrapped, { read: true });
			assert.fail('expected requestResourceAccess to reject');
		} catch (err) {
			assert.strictEqual(
				toFileSystemProviderErrorCode(err instanceof Error ? err : undefined),
				FileSystemProviderErrorCode.NoPermissions,
			);
		}
	});
});

suite('AgentHostFileSystemProvider - resolve / mkdir / copy / watch', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	class FullConnection implements IRemoteFilesystemConnection {
		readonly resolveCalls: ResourceResolveParams[] = [];
		readonly mkdirCalls: ResourceMkdirParams[] = [];
		readonly copyCalls: ResourceCopyParams[] = [];
		readonly writeCalls: ResourceWriteParams[] = [];
		readonly watchCalls: CreateResourceWatchParams[] = [];
		clientConnectionKind?: AgentHostClientConnectionKind;
		onDidReconnect?: Event<void>;
		initializeResult?: IObservable<InitializeResult | undefined>;
		rootState?: IAgentConnection['rootState'];
		nextWatchHandle: { onDidChange: Event<readonly IFileChange[]>; dispose(): void } | undefined;
		watchError: unknown | undefined;
		nextResolveResult: ResourceResolveResult = { uri: '', type: ResourceType.File, size: 42, mtime: '2026-01-15T12:34:56.789Z', etag: 'etag-1' };

		async resourceRead(): Promise<ResourceReadResult> { return { data: '', encoding: ContentEncoding.Utf8 }; }
		async resourceList(): Promise<ResourceListResult> { return { entries: [] }; }
		async resourceWrite(params: ResourceWriteParams): Promise<{}> {
			this.writeCalls.push(params);
			return {};
		}
		async resourceDelete(): Promise<{}> { return {}; }
		async resourceMove(): Promise<{}> { return {}; }
		async resourceCopy(params: ResourceCopyParams): Promise<{}> {
			this.copyCalls.push(params);
			return {};
		}
		async resourceResolve(params: ResourceResolveParams): Promise<ResourceResolveResult> {
			this.resolveCalls.push(params);
			return { ...this.nextResolveResult, uri: typeof params.uri === 'string' ? params.uri : URI.revive(params.uri).toString() };
		}
		async resourceMkdir(params: ResourceMkdirParams): Promise<{}> {
			this.mkdirCalls.push(params);
			return {};
		}
		async watchResource(params: CreateResourceWatchParams): Promise<{ onDidChange: Event<readonly IFileChange[]>; dispose(): void }> {
			this.watchCalls.push(params);
			if (this.watchError) {
				throw this.watchError;
			}
			if (!this.nextWatchHandle) {
				throw new Error('test forgot to set nextWatchHandle');
			}
			return this.nextWatchHandle;
		}
	}

	function setup() {
		const provider = disposables.add(new AgentHostFileSystemProvider());
		const connection = new FullConnection();
		disposables.add(provider.registerAuthority('remote', connection));
		return { provider, connection };
	}

	test('stat uses resourceResolve when available and maps size/mtime/type', async () => {
		const { provider, connection } = setup();
		connection.nextResolveResult = { uri: '', type: ResourceType.Directory, size: 0, mtime: '2026-01-15T00:00:00.000Z' };
		const wrapped = agentHostUri('remote', '/some/dir');

		const stat = await provider.stat(wrapped);

		assert.strictEqual(stat.type, FileType.Directory);
		assert.strictEqual(stat.mtime, Date.parse('2026-01-15T00:00:00.000Z'));
		assert.strictEqual(connection.resolveCalls.length, 1, 'resourceResolve was called');
	});

	test('stat does not mark resolved files readonly so they remain editable', async () => {
		const { provider, connection } = setup();
		connection.nextResolveResult = { uri: '', type: ResourceType.File, size: 10, mtime: '2026-01-15T00:00:00.000Z' };
		const wrapped = agentHostUri('remote', '/some/file.ts');

		const stat = await provider.stat(wrapped);

		assert.strictEqual(stat.permissions ?? 0, 0, 'resolved files must not carry the Readonly permission');
	});

	test('realpath re-encodes the connection canonical URI back into provider space', async () => {
		const { provider, connection } = setup();
		// Simulate a symlink: the resolve reports a canonical target that
		// differs from the requested path.
		connection.resourceResolve = async (params: ResourceResolveParams): Promise<ResourceResolveResult> => {
			connection.resolveCalls.push(params);
			return { uri: 'file:///real/target.ts', type: ResourceType.File };
		};
		const wrapped = agentHostUri('remote', '/link/source.ts');

		const real = await provider.realpath(wrapped);

		assert.strictEqual(real, agentHostUri('remote', '/real/target.ts').path);
		assert.strictEqual(connection.resolveCalls.length, 1);
	});

	test('mkdir delegates to resourceMkdir', async () => {
		const { provider, connection } = setup();
		const wrapped = agentHostUri('remote', '/new/dir');

		await provider.mkdir(wrapped);

		assert.strictEqual(connection.mkdirCalls.length, 1);
		assert.strictEqual(connection.mkdirCalls[0].uri, fromAgentHostUri(wrapped).toString());
	});

	test('writeFile sends text as UTF-8 and other bytes as Base64, so every byte survives', async () => {
		const { provider, connection } = setup();
		const options: IFileWriteOptions = { create: true, overwrite: true, unlock: false, atomic: false };
		const textFile = agentHostUri('remote', '/notes.txt');
		const binaryFile = agentHostUri('remote', '/images/logo.png');
		// A byte order mark and non-ASCII text; a PNG signature followed by bytes that are not valid UTF-8.
		const text = [...VSBuffer.fromString('\uFEFFcafé 🎉\n').buffer];
		const binary = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0xFF, 0xC3, 0x00];

		await provider.writeFile(textFile, new Uint8Array(text), options);
		await provider.writeFile(binaryFile, new Uint8Array(binary), options);

		// Decode the way the host does (fileSystemResources.ts) to see the bytes it would store.
		assert.deepStrictEqual(connection.writeCalls.map(call => ({
			uri: call.uri,
			encoding: call.encoding,
			bytes: [...(call.encoding === ContentEncoding.Base64 ? decodeBase64(call.data) : VSBuffer.fromString(call.data)).buffer],
		})), [
			{ uri: fromAgentHostUri(textFile).toString(), encoding: ContentEncoding.Utf8, bytes: text },
			{ uri: fromAgentHostUri(binaryFile).toString(), encoding: ContentEncoding.Base64, bytes: binary },
		]);
	});

	test('relay writes encode control-heavy UTF-8 as Base64 before it exceeds the message limit', async () => {
		const { provider, connection } = setup();
		connection.clientConnectionKind = AgentHostClientConnectionKind.MissionControl;
		const content = new Uint8Array(6 * 1024 * 1024).fill(1);

		await provider.writeFile(agentHostUri('remote', '/control-heavy.txt'), content, { create: true, overwrite: true, unlock: false, atomic: false });

		const write = connection.writeCalls[0];
		const decoded = decodeBase64(write.data).buffer;
		assert.deepStrictEqual({
			encoding: write.encoding,
			byteLength: decoded.byteLength,
			allBytesPreserved: decoded.every(byte => byte === 1),
		}, {
			encoding: ContentEncoding.Base64,
			byteLength: content.byteLength,
			allBytesPreserved: true,
		});
	});

	test('relay writes allow UTF-8 payloads within the serialized message limit', async () => {
		const { provider, connection } = setup();
		connection.clientConnectionKind = AgentHostClientConnectionKind.MissionControl;
		const content = new Uint8Array(DEFAULT_MAX_REASSEMBLY_BYTES - 1536).fill(0x61);

		await provider.writeFile(agentHostUri('remote', '/near-limit.txt'), content, { create: true, overwrite: true, unlock: false, atomic: false });

		assert.deepStrictEqual({
			encoding: connection.writeCalls[0].encoding,
			dataLength: connection.writeCalls[0].data.length,
		}, {
			encoding: ContentEncoding.Utf8,
			dataLength: content.byteLength,
		});
	});

	test('copy delegates to resourceCopy with overwrite mapped to !failIfExists', async () => {
		const { provider, connection } = setup();
		const from = agentHostUri('remote', '/a');
		const to = agentHostUri('remote', '/b');

		await provider.copy(from, to, { overwrite: false });

		assert.strictEqual(connection.copyCalls.length, 1);
		assert.strictEqual(connection.copyCalls[0].source, fromAgentHostUri(from).toString());
		assert.strictEqual(connection.copyCalls[0].destination, fromAgentHostUri(to).toString());
		assert.strictEqual(connection.copyCalls[0].failIfExists, true);
	});

	test('watch starts watchResource, forwards changes to onDidChangeFile, dispose tears down handle', async () => {
		const { provider, connection } = setup();
		const onDidChange = new Emitter<readonly IFileChange[]>();
		let handleDisposed = false;
		connection.nextWatchHandle = {
			onDidChange: onDidChange.event,
			dispose: () => { handleDisposed = true; onDidChange.dispose(); },
		};
		const wrapped = agentHostUri('remote', '/watched');

		const received: IFileChange[][] = [];
		const sub = provider.onDidChangeFile(c => received.push([...c]));

		const watchDisposable = provider.watch(wrapped, { recursive: true, excludes: ['**/node_modules/**'] });

		// Wait one microtask tick so the async watchResource resolves.
		await new Promise<void>(resolve => queueMicrotask(resolve));

		assert.strictEqual(connection.watchCalls.length, 1);
		assert.strictEqual(connection.watchCalls[0].recursive, true);
		assert.deepStrictEqual(connection.watchCalls[0].excludes, { items: ['**/node_modules/**'] });

		// When watchResource reports changes from the underlying filesystem,
		// they come back with file:// URIs. The provider re-encodes them with
		// the agent host authority.
		const incomingChange: IFileChange = { resource: URI.parse('file:///watched/a.txt'), type: FileChangeType.UPDATED };
		const expectedChange: IFileChange = { resource: toAgentHostUri(URI.parse('file:///watched/a.txt'), 'remote'), type: FileChangeType.UPDATED };
		onDidChange.fire([incomingChange]);

		assert.deepStrictEqual(received, [[expectedChange]]);

		watchDisposable.dispose();
		assert.strictEqual(handleDisposed, true, 'underlying handle should be disposed when wrapper is disposed');
		sub.dispose();
	});

	async function fireChangeAfterWatch(pathStyle: PathStyle, watchedUri: string, changedUri: string, platform?: string): Promise<{ watched: URI; received: IFileChange[][] }> {
		const { provider, connection } = setup();
		connection.initializeResult = constObservable({ environment: { pathStyle } } as InitializeResult);
		if (platform) {
			connection.rootState = { value: { agents: [], activeSessions: 0, _meta: { 'vscode.agentHost.resources': { platform } } } } as unknown as IAgentConnection['rootState'];
		}
		const onDidChange = new Emitter<readonly IFileChange[]>();
		connection.nextWatchHandle = { onDidChange: onDidChange.event, dispose: () => onDidChange.dispose() };
		const watched = toAgentHostUri(URI.parse(watchedUri), 'remote');

		const received: IFileChange[][] = [];
		const sub = provider.onDidChangeFile(c => received.push([...c]));
		const watchDisposable = provider.watch(watched, { recursive: false, excludes: [] });
		await new Promise<void>(resolve => queueMicrotask(resolve));

		onDidChange.fire([{ resource: URI.parse(changedUri), type: FileChangeType.UPDATED }]);
		watchDisposable.dispose();
		sub.dispose();
		return { watched, received };
	}

	test('watch on a Windows host matches changes that only differ by case', async () => {
		const { watched, received } = await fireChangeAfterWatch(PathStyle.Windows, 'file:///C:/Users/Test/simple-test.html', URI.file('/c:/users/test/simple-test.html').toString());

		assert.deepStrictEqual(received, [[{ resource: watched, type: FileChangeType.UPDATED }]]);
		assert.strictEqual(new FileChangesEvent(received[0], false).contains(watched, FileChangeType.UPDATED), true);
	});

	test('watch on a posix host keeps paths that only differ by case distinct', async () => {
		const { watched, received } = await fireChangeAfterWatch(PathStyle.Posix, 'file:///C:/Users/test/a.html', 'file:///c:/Users/test/a.html');

		assert.deepStrictEqual(received.map(e => e.map(c => c.resource.toString())), [[toAgentHostUri(URI.parse('file:///c:/Users/test/a.html'), 'remote').toString()]]);
		assert.strictEqual(new FileChangesEvent(received[0], false).contains(watched, FileChangeType.UPDATED), false);
	});

	test('watch re-casing follows the path style even when the advertised platform conflicts', async () => {
		const windowsStyleOnLinux = await fireChangeAfterWatch(PathStyle.Windows, 'file:///C:/Users/Test/a.html', 'file:///c:/Users/Test/a.html', 'linux');
		const posixStyleOnMac = await fireChangeAfterWatch(PathStyle.Posix, 'file:///C:/Users/Test/a.html', 'file:///c:/Users/Test/a.html', 'macos');

		assert.deepStrictEqual(
			[windowsStyleOnLinux, posixStyleOnMac].map(r => new FileChangesEvent(r.received[0], false).contains(r.watched, FileChangeType.UPDATED)),
			[true, false]);
	});

	test('watch attached before the handshake matches changes that only differ by case once the host is known', async () => {
		const { provider, connection } = setup();
		const onDidChange = new Emitter<readonly IFileChange[]>();
		connection.nextWatchHandle = { onDidChange: onDidChange.event, dispose: () => onDidChange.dispose() };
		const watched = toAgentHostUri(URI.parse('file:///C:/Users/Test/simple-test.html'), 'remote');

		const received: IFileChange[][] = [];
		const sub = provider.onDidChangeFile(c => received.push([...c]));
		const watchDisposable = provider.watch(watched, { recursive: false, excludes: [] });
		await new Promise<void>(resolve => queueMicrotask(resolve));

		connection.initializeResult = constObservable({ environment: { pathStyle: PathStyle.Windows } } as InitializeResult);
		onDidChange.fire([{ resource: URI.parse('file:///c%3A/Users/Test/simple-test.html'), type: FileChangeType.UPDATED }]);
		watchDisposable.dispose();
		sub.dispose();

		assert.deepStrictEqual(received, [[{ resource: watched, type: FileChangeType.UPDATED }]]);
	});

	test('watch tags forwarded changes with the correlation ID of the watcher', async () => {
		const { provider, connection } = setup();
		const onDidChange = new Emitter<readonly IFileChange[]>();
		connection.nextWatchHandle = {
			onDidChange: onDidChange.event,
			dispose: () => onDidChange.dispose(),
		};
		const received: IFileChange[][] = [];
		const sub = provider.onDidChangeFile(c => received.push([...c]));
		const watchDisposable = provider.watch(agentHostUri('remote', '/watched'), { recursive: false, excludes: [], correlationId: 7 });

		await new Promise<void>(resolve => queueMicrotask(resolve));
		onDidChange.fire([{ resource: URI.parse('file:///watched/a.txt'), type: FileChangeType.UPDATED }]);

		assert.deepStrictEqual(received, [[{ resource: toAgentHostUri(URI.parse('file:///watched/a.txt'), 'remote'), type: FileChangeType.UPDATED, cId: 7 }]]);
		watchDisposable.dispose();
		sub.dispose();
	});

	test('watch forwards includes patterns to watchResource', async () => {
		const { provider, connection } = setup();
		const onDidChange = new Emitter<readonly IFileChange[]>();
		connection.nextWatchHandle = {
			onDidChange: onDidChange.event,
			dispose: () => onDidChange.dispose(),
		};
		const wrapped = agentHostUri('remote', '/watched');

		const watchDisposable = provider.watch(wrapped, {
			recursive: false,
			excludes: [],
			includes: ['**/*.ts', { base: '/watched', pattern: '**/*.md' }],
		});

		await new Promise<void>(resolve => queueMicrotask(resolve));
		assert.deepStrictEqual(connection.watchCalls[0].includes, { items: ['**/*.ts', '**/*.md'] });

		watchDisposable.dispose();
	});

	test('watch setup failures are surfaced on onDidWatchError', async () => {
		const { provider, connection } = setup();
		connection.watchError = new Error('watch setup failed');
		const wrapped = agentHostUri('remote', '/watched');

		const errors: string[] = [];
		const sub = provider.onDidWatchError(message => errors.push(message));

		const watchDisposable = provider.watch(wrapped, { recursive: false, excludes: [] });
		// Yield until the watch's async chain (acquire connection →
		// watchResource → error propagation) settles.
		await timeout(0);

		assert.deepStrictEqual(errors, ['watch setup failed']);

		watchDisposable.dispose();
		sub.dispose();
	});

	test('watch disposed before async setup completes still tears down the handle', async () => {
		const { provider, connection } = setup();
		const onDidChange = new Emitter<readonly IFileChange[]>();
		let handleDisposed = false;
		let handleCreated = false;
		connection.nextWatchHandle = {
			onDidChange: onDidChange.event,
			dispose: () => { handleDisposed = true; onDidChange.dispose(); },
		};
		// Defer the watchResource resolution so we can dispose between
		// `watch()` returning and the handle being assigned.
		const originalWatchResource = connection.watchResource.bind(connection);
		connection.watchResource = async params => {
			handleCreated = true;
			await timeout(0);
			return originalWatchResource(params);
		};
		const wrapped = agentHostUri('remote', '/watched');

		const watchDisposable = provider.watch(wrapped, { recursive: false, excludes: [] });
		// Yield until watchResource has begun (so a handle is in flight),
		// then dispose before it resolves.
		await timeout(0);
		assert.strictEqual(handleCreated, true);
		watchDisposable.dispose();

		await timeout(0);
		await timeout(0);
		assert.strictEqual(handleDisposed, true);
	});

	test('watch reattaches to the next connection registered for the authority after disconnect', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider(20));
		const first = new FullConnection();
		const firstChanges = new Emitter<readonly IFileChange[]>();
		let firstHandleDisposed = false;
		first.nextWatchHandle = {
			onDidChange: firstChanges.event,
			dispose: () => { firstHandleDisposed = true; firstChanges.dispose(); },
		};
		const firstReg = provider.registerAuthority('remote', first);

		const wrapped = agentHostUri('remote', '/watched');
		const received: IFileChange[][] = [];
		disposables.add(provider.onDidChangeFile(c => received.push([...c])));
		disposables.add(provider.watch(wrapped, { recursive: false, excludes: [] }));

		await timeout(0);
		await timeout(0);
		firstChanges.fire([{ resource: URI.file('/watched/a.txt'), type: FileChangeType.UPDATED }]);

		// Disconnect: a re-registration arrives within the grace window.
		// The watcher must dispose the old handle and attach to the new
		// connection without the caller doing anything.
		firstReg.dispose();
		const second = new FullConnection();
		const secondChanges = new Emitter<readonly IFileChange[]>();
		let secondHandleDisposed = false;
		second.nextWatchHandle = {
			onDidChange: secondChanges.event,
			dispose: () => { secondHandleDisposed = true; secondChanges.dispose(); },
		};
		disposables.add(provider.registerAuthority('remote', second));

		await timeout(0);
		await timeout(0);
		secondChanges.fire([{ resource: URI.file('/watched/b.txt'), type: FileChangeType.ADDED }]);

		assert.deepStrictEqual({
			firstWatchCalls: first.watchCalls.length,
			secondWatchCalls: second.watchCalls.length,
			firstHandleDisposed,
			secondHandleDisposed,
			received: received.map(batch => batch.map(c => [c.resource.toString(), c.type])),
		}, {
			firstWatchCalls: 1,
			secondWatchCalls: 1,
			firstHandleDisposed: true,
			secondHandleDisposed: false,
			received: [
				[[agentHostUri('remote', '/watched/a.txt').toString(), FileChangeType.UPDATED]],
				[[agentHostUri('remote', '/watched/b.txt').toString(), FileChangeType.ADDED]],
			],
		});
	});

	test('watch discards a late setup result from before the same connection recovered', async () => {
		const { provider, connection } = setup();
		const reconnect = disposables.add(new Emitter<void>());
		connection.onDidReconnect = reconnect.event;
		const oldChanges = disposables.add(new Emitter<readonly IFileChange[]>());
		const newChanges = disposables.add(new Emitter<readonly IFileChange[]>());
		const setupResult = new DeferredPromise<IRemoteWatchHandle>();
		let oldDisposed = 0;
		let newDisposed = 0;
		connection.watchResource = async params => {
			connection.watchCalls.push(params);
			return connection.watchCalls.length === 1 ? setupResult.p : {
				onDidChange: newChanges.event,
				dispose: () => { newDisposed++; },
			};
		};
		const received: string[] = [];
		disposables.add(provider.onDidChangeFile(changes => received.push(...changes.map(change => change.resource.toString()))));
		const watch = disposables.add(provider.watch(agentHostUri('remote', '/watched'), { recursive: false, excludes: [] }));
		reconnect.fire();
		setupResult.complete({ onDidChange: oldChanges.event, dispose: () => { oldDisposed++; } });
		await timeout(0);
		await timeout(0);
		oldChanges.fire([{ resource: URI.file('/watched/stale.txt'), type: FileChangeType.UPDATED }]);
		newChanges.fire([{ resource: URI.file('/watched/current.txt'), type: FileChangeType.UPDATED }]);
		watch.dispose();
		reconnect.fire();
		await timeout(0);

		assert.deepStrictEqual({
			calls: connection.watchCalls.length,
			oldDisposed,
			newDisposed,
			received,
		}, {
			calls: 2,
			oldDisposed: 1,
			newDisposed: 1,
			received: [agentHostUri('remote', '/watched/current.txt').toString()],
		});
	});

	test('watch reports a failed recovery and retries on a later reconnect', async () => {
		const { provider, connection } = setup();
		const reconnect = disposables.add(new Emitter<void>());
		connection.onDidReconnect = reconnect.event;
		let firstDisposed = 0;
		connection.nextWatchHandle = { onDidChange: Event.None, dispose: () => { firstDisposed++; } };
		const errors: string[] = [];
		disposables.add(provider.onDidWatchError(error => errors.push(error)));
		const watch = disposables.add(provider.watch(agentHostUri('remote', '/watched'), { recursive: false, excludes: [] }));
		await timeout(0);
		connection.watchError = new Error('Watch unavailable');
		reconnect.fire();
		await timeout(0);

		connection.watchError = undefined;
		let recoveredDisposed = 0;
		connection.nextWatchHandle = { onDidChange: Event.None, dispose: () => { recoveredDisposed++; } };
		reconnect.fire();
		await timeout(0);
		watch.dispose();

		assert.deepStrictEqual({
			calls: connection.watchCalls.length,
			firstDisposed,
			recoveredDisposed,
			errors,
		}, {
			calls: 3,
			firstDisposed: 1,
			recoveredDisposed: 1,
			errors: ['Watch unavailable'],
		});
	});

	test('watch ignores reconnects from an authority connection that was replaced', async () => {
		const { provider, connection } = setup();
		const oldReconnect = disposables.add(new Emitter<void>());
		connection.onDidReconnect = oldReconnect.event;
		connection.nextWatchHandle = { onDidChange: Event.None, dispose: () => { } };
		disposables.add(provider.watch(agentHostUri('remote', '/watched'), { recursive: false, excludes: [] }));
		await timeout(0);

		const replacement = new FullConnection();
		const newReconnect = disposables.add(new Emitter<void>());
		replacement.onDidReconnect = newReconnect.event;
		replacement.nextWatchHandle = { onDidChange: Event.None, dispose: () => { } };
		disposables.add(provider.registerAuthority('remote', replacement));
		await timeout(0);
		oldReconnect.fire();
		await timeout(0);
		newReconnect.fire();
		await timeout(0);

		assert.deepStrictEqual({
			oldCalls: connection.watchCalls.length,
			newCalls: replacement.watchCalls.length,
		}, {
			oldCalls: 1,
			newCalls: 2,
		});
	});

	test('watch attaches to a freshly-registered authority that did not exist when watch() was called', async () => {
		const provider = disposables.add(new AgentHostFileSystemProvider(20));
		const wrapped = agentHostUri('never-registered', '/path');

		const received: IFileChange[][] = [];
		disposables.add(provider.onDidChangeFile(c => received.push([...c])));
		disposables.add(provider.watch(wrapped, { recursive: false, excludes: [] }));

		// No authority registered yet — nothing to attach to. Wait long
		// enough that the grace timer (if any were running) would expire.
		await new Promise(r => setTimeout(r, 40));

		const connection = new FullConnection();
		const changes = new Emitter<readonly IFileChange[]>();
		connection.nextWatchHandle = {
			onDidChange: changes.event,
			dispose: () => changes.dispose(),
		};
		disposables.add(provider.registerAuthority('never-registered', connection));

		await timeout(0);
		await timeout(0);
		changes.fire([{ resource: URI.file('/path/late.txt'), type: FileChangeType.ADDED }]);

		assert.strictEqual(connection.watchCalls.length, 1, 'watch attached after late registration');
		assert.strictEqual(received.length, 1);
		assert.strictEqual(received[0][0].resource.toString(), agentHostUri('never-registered', '/path/late.txt').toString());
	});
});
