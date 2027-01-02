/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { DeferredPromise, installFakeRunWhenIdle, timeout } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { observableValue, waitForState } from '../../../../../../base/common/observable.js';
import { isWeb, isWindows } from '../../../../../../base/common/platform.js';
import { basename, joinPath } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AGENT_PLUGIN_SCHEMA } from '../../../../../../platform/agentPlugins/common/agentPluginParser.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { FileOperationError, FileOperationResult, IFileService, IFileSystemWatcher } from '../../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { GitHubService } from '../../../../../../platform/github/common/githubService.js';
import { RequestFetch } from '../../../../../../platform/github/common/types.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IMeteredConnectionService } from '../../../../../../platform/meteredConnection/common/meteredConnection.js';
import { TestMeteredConnectionService } from '../../../../../../platform/meteredConnection/test/common/testMeteredConnectionService.js';
import { COPILOT_STRICT_MARKETPLACES_KEY, IManagedSettingsService, ManagedSettingsData, NullManagedSettingsService } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { IStorageService, InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkspaceTrustManagementService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkbenchGitHubService } from '../../../../../services/github/common/githubService.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { TestContextService, TestUserDataProfileService } from '../../../../../test/common/workbenchTestServices.js';
import { AutoUpdateConfigurationValue, IExtensionsWorkbenchService } from '../../../../extensions/common/extensions.js';
import { ChatAIDisabledSettingId, ChatConfiguration } from '../../../common/constants.js';
import { ContributionEnablementState } from '../../../common/enablement.js';
import { AgentPluginEnablementService } from '../../../common/plugins/agentPluginEnablement.js';
import { IAgentPluginRepositoryService } from '../../../common/plugins/agentPluginRepositoryService.js';
import { IAgentPluginEnablementService } from '../../../common/plugins/agentPluginService.js';
import { MarketplaceAgentPluginDiscovery } from '../../../common/plugins/agentPluginServiceImpl.js';
import { getPluginCacheUri, normalizeMarketplaceSource, parseMarketplaceObjectEntry, validatePluginCacheUri } from '../../../common/plugins/marketplaceReference.js';
import { IPluginInstallService } from '../../../common/plugins/pluginInstallService.js';
import { IMarketplacePlugin, IMarketplaceReference, IPluginSourceDescriptor, MarketplaceReferenceKind, MarketplaceType, PluginMarketplaceService, PluginSourceKind, extraKnownMarketplacesToConfigDict, getGitHubRepositoryUri, getMarketplacePluginRepositoryUri, parseMarketplaceReference, parseMarketplaceReferences, parsePluginSource, readConfiguredMarketplaces } from '../../../common/plugins/pluginMarketplaceService.js';
import { StrictKnownMarketplaces } from '../../../common/plugins/strictKnownMarketplaces.js';
import { IWorkspacePluginSettingsService } from '../../../common/plugins/workspacePluginSettingsService.js';

class TestManagedSettingsService extends Disposable implements IManagedSettingsService {
	declare readonly _serviceBrand: undefined;
	private readonly emitter = this._register(new Emitter<void>());
	readonly onDidChangeManagedSettings = this.emitter.event;

	constructor(private allowlist?: StrictKnownMarketplaces) {
		super();
	}

	getManagedSettings(): ManagedSettingsData {
		return this.allowlist === undefined ? {} : { [COPILOT_STRICT_MARKETPLACES_KEY]: JSON.stringify(this.allowlist) };
	}

	getManagedSettingValue(key: string) {
		return this.getManagedSettings()[key];
	}

	setAllowlist(allowlist: StrictKnownMarketplaces | undefined): void {
		this.allowlist = allowlist;
		this.emitter.fire();
	}
}

const unmeteredConnectionService: IMeteredConnectionService = {
	_serviceBrand: undefined,
	isConnectionMetered: false,
	onDidChangeIsConnectionMetered: Event.None,
};

function stubMarketplaceServices(instantiationService: TestInstantiationService, service: IMeteredConnectionService = unmeteredConnectionService): void {
	instantiationService.stub(IMeteredConnectionService, service);
	instantiationService.stub(IAgentPluginEnablementService, { copyEnablement: () => { } });
	instantiationService.stub(IManagedSettingsService, new NullManagedSettingsService());
}

async function setAIDisabled(configurationService: TestConfigurationService, disabled: boolean): Promise<void> {
	await configurationService.setUserConfiguration(ChatAIDisabledSettingId, disabled);
	configurationService.onDidChangeConfigurationEmitter.fire({
		source: ConfigurationTarget.USER,
		affectedKeys: new Set([ChatAIDisabledSettingId]),
		change: { keys: [ChatAIDisabledSettingId], overrides: [] },
		affectsConfiguration: key => key === ChatAIDisabledSettingId,
	});
}

function stubGitHubService(instantiationService: TestInstantiationService, store: Pick<DisposableStore, 'add'>, fetch: RequestFetch): GitHubService {
	const service = store.add(new GitHubService({ fetch }, new NullLogService(), NullTelemetryService));
	instantiationService.stub(IWorkbenchGitHubService, {
		acquireAnonymousApiClient: async cancellationToken => {
			CancellationToken.throwIfCanceled(cancellationToken);
			return service.acquireAnonymousClient();
		},
	});
	return service;
}

suite('PluginMarketplaceService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const [name, value] of [
		['GitHub URL', 'https://github.com/microsoft/vscode/../../example/unapproved.git'],
		['GitHub URL with ref', 'https://github.com/microsoft/vscode/../../example/unapproved.git#marketplace'],
		['encoded parent', 'https://github.com/microsoft/vscode/%2e%2e/%2E%2E/example/unapproved.git'],
		['mixed encoded parent', 'https://github.com/microsoft/vscode/.%2e/%2e./example/unapproved.git'],
		['encoded separator', 'https://github.com/microsoft/vscode/..%2f..%2fexample/unapproved.git'],
		['encoded backslash', 'https://github.com/microsoft/vscode/..%5c..%5cexample/unapproved.git'],
		['backslash', String.raw`https://github.com/microsoft/vscode/..\..\example/unapproved.git`],
		['current directory', 'https://example.com/team/./repo.git'],
		['encoded current directory', 'https://example.com/team/%2e/repo.git'],
		['cache escape', 'http://example.com/a/../../../../outside'],
		['dot after removing git suffix', 'https://example.com/team/..git'],
		['parent after removing git suffix', 'https://example.com/team/...git'],
		['SSH URL', 'ssh://git@example.com/team/../../outside.git'],
		['SCP URL', 'git@example.com:team/../../outside.git'],
		['SCP git suffix', 'git@example.com:team/...git'],
		['shorthand owner', '../repo'],
		['shorthand repository', 'owner/..'],
		['shorthand current owner', './repo'],
		['shorthand current repository', 'owner/.'],
	]) {
		test(`rejects marketplace traversal: ${name}`, () => {
			assert.deepStrictEqual({
				invalid: parseMarketplaceReference(value),
				allowed: parseMarketplaceReference('https://github.com/microsoft/vscode.git#marketplace')?.cloneUrl,
			}, {
				invalid: undefined,
				allowed: 'https://github.com/microsoft/vscode.git',
			});
		});
	}

	for (const path of ['/cache/agentPlugins/', '/cache/agentPlugins/host/../']) {
		test(`rejects an equivalent plugin cache root: ${path}`, () => {
			assert.throws(() => validatePluginCacheUri(URI.file('/cache/agentPlugins'), URI.file(path)), /Invalid plugin cache path/);
		});
	}

	test('plugin cache validation discards a revived filesystem path', () => {
		const expected = URI.file('/cache/agentPlugins/github.com/microsoft/vscode');
		const stored = { ...expected.toJSON(), fsPath: URI.file('/outside').fsPath, _sep: isWindows ? 1 : undefined };
		const directory = validatePluginCacheUri(URI.file('/cache/agentPlugins'), URI.revive(stored));
		assert.deepStrictEqual({ path: directory.path, fsPath: directory.fsPath }, { path: expected.path, fsPath: expected.fsPath });
	});

	(isWindows ? test : test.skip)('plugin cache validation respects Windows path casing', () => {
		const root = URI.file(String.raw`C:\cache\agentPlugins`);
		assert.doesNotThrow(() => validatePluginCacheUri(root, URI.file(String.raw`c:\CACHE\agentPlugins\github.com\owner\repo`)));
		assert.throws(() => validatePluginCacheUri(root, URI.file('c:\\CACHE\\agentPlugins\\')), /Invalid plugin cache path/);
	});

	for (const segment of ['.. ', 'repo.', 'NUL', 'data:stream', 'file\u0001']) {
		(isWindows ? test : test.skip)(`rejects Windows-invalid plugin cache component ${JSON.stringify(segment)}`, () => {
			const root = URI.file('/cache/agentPlugins');
			const segments = ['host', segment, 'repo'];
			assert.throws(() => getPluginCacheUri(root, segments), /Invalid plugin cache path/);
			assert.throws(() => validatePluginCacheUri(root, joinPath(root, ...segments)), /Invalid plugin cache path/);
			const virtualRoot = root.with({ scheme: Schemas.inMemory });
			assert.strictEqual(getPluginCacheUri(virtualRoot, segments).path, `${virtualRoot.path}/host/${segment}/repo`);
		});
	}

	for (const value of [
		'https://example.com/a/%2e%2e%20/repo.git',
		'https://example.com/a/repo..git',
		'owner/NUL',
		'git@example.com:a/repo..git',
	]) {
		(isWindows && !isWeb ? test : test.skip)(`rejects Windows-invalid marketplace cache path ${value}`, () => {
			assert.deepStrictEqual({
				invalid: parseMarketplaceReference(value),
				allowed: parseMarketplaceReference('owner/repo')?.cloneUrl,
			}, { invalid: undefined, allowed: 'https://github.com/owner/repo.git' });
		});
	}

	for (const [kind, source] of [
		['shorthand', 'owner/repo'],
		['host-only URL', 'https://example.com'],
		['GitHub URL', 'https://github.com/owner/repo.git'],
		['Git URL', 'https://example.com/owner/repo.git'],
		['SSH URL', 'ssh://git@example.com/owner/repo.git'],
	]) {
		(isWindows && !isWeb ? test : test.skip)(`validates Windows marketplace ref cache segments for ${kind}`, () => {
			const invalidRefs = ['branch.', 'r'.repeat(252), 'r'.repeat(256), `${'r'.repeat(249)}/`];
			const allowedRefs = ['release/v1', 'r'.repeat(251), `${'r'.repeat(248)}/`];
			assert.deepStrictEqual({
				invalid: invalidRefs.map(ref => parseMarketplaceReference(`${source}#${ref}`)?.ref),
				allowed: allowedRefs.map(ref => {
					const parsed = parseMarketplaceReference(`${source}#${ref}`);
					return parsed && basename(getPluginCacheUri(URI.file('/cache/agentPlugins'), parsed.cacheSegments));
				}),
			}, {
				invalid: invalidRefs.map(() => undefined),
				allowed: allowedRefs.map(ref => `ref_${encodeURIComponent(ref)}`),
			});
		});
	}

	async function assertWorkspaceMarketplaceCannotReplaceAllowed(allowed: string, workspaceUrl: string): Promise<void> {
		const workspaceReference = parseMarketplaceObjectEntry({
			name: 'workspace-tools',
			source: { source: 'git', url: workspaceUrl },
		});
		const clones: string[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService({
			[ChatConfiguration.PluginMarketplaces]: [allowed],
			[ChatConfiguration.PluginsEnabled]: true,
		}));
		instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') });
		instantiationService.stub(IFileService, {
			readFile: async (resource: URI) => {
				const value = VSBuffer.fromString('{"plugins":[]}');
				return { resource, name: basename(resource), value, size: value.byteLength, mtime: 0, ctime: 0, etag: '', readonly: false, locked: false, executable: false };
			},
			createWatcher: () => ({ onDidChange: Event.None, dispose: () => { } }),
		});
		instantiationService.stub(IAgentPluginRepositoryService, {
			agentPluginsHome: URI.file('/agent-plugins'),
			ensureRepository: async (reference: IMarketplaceReference) => {
				clones.push(reference.cloneUrl);
				return URI.file('/cache/marketplace');
			},
		});
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IWorkbenchGitHubService, {
			acquireAnonymousApiClient: async () => { throw new Error('Unexpected GitHub request'); },
		});
		instantiationService.stub(IStorageService, store.add(new InMemoryStorageService()));
		instantiationService.stub(IWorkspacePluginSettingsService, {
			extraMarketplaces: observableValue('test.extraMarketplaces', workspaceReference ? [{ name: 'workspace-tools', reference: workspaceReference }] : []),
			enabledPlugins: observableValue('test.enabledPlugins', new Map()),
		});
		instantiationService.stub(IWorkspaceTrustManagementService, {
			isWorkspaceTrusted: () => true,
			onDidChangeTrust: Event.None,
		});
		instantiationService.stub(IExtensionsWorkbenchService, { getAutoUpdateValue: () => 'off' });
		stubMarketplaceServices(instantiationService);
		instantiationService.stub(IManagedSettingsService, store.add(new TestManagedSettingsService([{ source: 'git', url: allowed }])));

		const service = store.add(instantiationService.createInstance(PluginMarketplaceService));
		await service.fetchMarketplacePlugins(CancellationToken.None);
		assert.deepStrictEqual({
			clones,
			workspaceTrusted: workspaceReference ? service.isMarketplaceTrusted(workspaceReference) : false,
		}, { clones: [allowed], workspaceTrusted: false });
	}

	test('workspace marketplace traversal cannot replace an allowed clone target', async () => {
		await assertWorkspaceMarketplaceCannotReplaceAllowed(
			'https://github.com/microsoft/vscode.git',
			'https://github.com/microsoft/vscode/../../example/unapproved.git',
		);
	});

	for (const prefix of ['https://example.com/', 'ssh://git@example.com/', 'git@example.com:']) {
		test(`workspace marketplace case variant cannot replace an allowed clone target for ${prefix}`, async () => {
			await assertWorkspaceMarketplaceCannotReplaceAllowed(`${prefix}Team/Catalog.git`, `${prefix}team/catalog.git`);
		});
	}

	test('parses GitHub shorthand marketplace', () => {
		const parsed = parseMarketplaceReference('microsoft/vscode');
		assert.ok(parsed);
		if (!parsed) {
			return;
		}
		assert.strictEqual(parsed.kind, MarketplaceReferenceKind.GitHubShorthand);
		assert.strictEqual(parsed.cloneUrl, 'https://github.com/microsoft/vscode.git');
		assert.strictEqual(parsed.canonicalId, 'github:microsoft/vscode');
		assert.strictEqual(parsed.displayLabel, 'microsoft/vscode');
		assert.deepStrictEqual(parsed.cacheSegments, ['github.com', 'microsoft', 'vscode']);
		assert.strictEqual(parsed.githubRepo, 'microsoft/vscode');
	});

	test('parses GitHub shorthand marketplace with ref suffix', () => {
		const parsed = parseMarketplaceReference('microsoft/vscode#marketplace');
		assert.ok(parsed);
		if (!parsed) {
			return;
		}
		assert.strictEqual(parsed.kind, MarketplaceReferenceKind.GitHubShorthand);
		assert.strictEqual(parsed.cloneUrl, 'https://github.com/microsoft/vscode.git');
		assert.strictEqual(parsed.canonicalId, 'github:microsoft/vscode#marketplace');
		assert.strictEqual(parsed.displayLabel, 'microsoft/vscode#marketplace');
		assert.deepStrictEqual(parsed.cacheSegments, ['github.com', 'microsoft', 'vscode', 'ref_marketplace']);
		assert.strictEqual(parsed.ref, 'marketplace');
		assert.strictEqual(parsed.githubRepo, 'microsoft/vscode');
	});

	test('parses direct HTTPS and SSH marketplaces ending in .git', () => {
		const https = parseMarketplaceReference('https://example.com/org/repo.git');
		assert.ok(https);
		if (!https) {
			return;
		}
		assert.strictEqual(https.kind, MarketplaceReferenceKind.GitUri);
		assert.strictEqual(https.displayLabel, 'https://example.com/org/repo.git');
		assert.deepStrictEqual(https.cacheSegments, ['example.com', 'org', 'repo']);

		const ssh = parseMarketplaceReference('ssh://git@example.com/org/repo.git');
		assert.ok(ssh);
		if (!ssh) {
			return;
		}
		assert.strictEqual(ssh.kind, MarketplaceReferenceKind.GitUri);
		assert.deepStrictEqual(ssh.cacheSegments, ['git@example.com', 'org', 'repo']);
	});

	test('parses scp-like git URI marketplaces', () => {
		const parsed = parseMarketplaceReference('git@example.com:org/repo.git');
		assert.ok(parsed);
		if (!parsed) {
			return;
		}
		assert.strictEqual(parsed.kind, MarketplaceReferenceKind.GitUri);
		assert.strictEqual(parsed.cloneUrl, 'git@example.com:org/repo.git');
		assert.strictEqual(parsed.canonicalId, 'git:example.com/org/repo.git');
		assert.deepStrictEqual(parsed.cacheSegments, ['example.com', 'org', 'repo']);
		assert.strictEqual(parsed.githubRepo, undefined);
	});

	test('parses git URI marketplaces with ref suffix', () => {
		const https = parseMarketplaceReference('https://example.com/org/repo.git#marketplace');
		assert.ok(https);
		assert.strictEqual(https?.cloneUrl, 'https://example.com/org/repo.git');
		assert.strictEqual(https?.canonicalId, 'git:example.com/org/repo.git#marketplace');
		assert.deepStrictEqual(https?.cacheSegments, ['example.com', 'org', 'repo', 'ref_marketplace']);
		assert.strictEqual(https?.ref, 'marketplace');

		const scp = parseMarketplaceReference('git@example.com:org/repo.git#marketplace');
		assert.ok(scp);
		assert.strictEqual(scp?.cloneUrl, 'git@example.com:org/repo.git');
		assert.strictEqual(scp?.canonicalId, 'git:example.com/org/repo.git#marketplace');
		assert.deepStrictEqual(scp?.cacheSegments, ['example.com', 'org', 'repo', 'ref_marketplace']);
		assert.strictEqual(scp?.ref, 'marketplace');
	});

	test('populates githubRepo for GitHub HTTPS URLs', () => {
		const withGit = parseMarketplaceReference('https://github.com/owner/repo.git');
		assert.ok(withGit);
		assert.strictEqual(withGit?.githubRepo, 'owner/repo');

		const withoutGit = parseMarketplaceReference('https://github.com/owner/repo');
		assert.ok(withoutGit);
		assert.strictEqual(withoutGit?.githubRepo, 'owner/repo');
	});

	test('populates githubRepo for GitHub SCP-style URLs', () => {
		const parsed = parseMarketplaceReference('git@github.com:owner/repo.git');
		assert.ok(parsed);
		assert.strictEqual(parsed?.githubRepo, 'owner/repo');
	});

	test('does not populate githubRepo for non-GitHub URLs', () => {
		const https = parseMarketplaceReference('https://example.com/org/repo.git');
		assert.ok(https);
		assert.strictEqual(https?.githubRepo, undefined);

		const scp = parseMarketplaceReference('git@gitlab.com:org/repo.git');
		assert.ok(scp);
		assert.strictEqual(scp?.githubRepo, undefined);
	});

	test('parses local file marketplace references', () => {
		const parsed = parseMarketplaceReference('file:///tmp/marketplace-repo');
		assert.ok(parsed);
		if (!parsed) {
			return;
		}
		assert.strictEqual(parsed.kind, MarketplaceReferenceKind.LocalFileUri);
		assert.strictEqual(parsed.localRepositoryUri?.scheme, 'file');
		assert.strictEqual(parsed.cloneUrl, 'file:///tmp/marketplace-repo');
		assert.deepStrictEqual(parsed.cacheSegments, []);
	});

	test('issue #347836: normalizes Windows and POSIX local marketplace paths on every OS', () => {
		const sources = [
			' C:\\work\\my-marketplace ',
			'c:/work/my-marketplace',
			'\\\\server\\share\\my-marketplace',
			'/tmp/my-marketplace',
			'file:///tmp/my-marketplace',
			'owner/repo',
			'https://example.com/org/repo.git',
			'C:relative',
		];
		assert.deepStrictEqual(sources.map(normalizeMarketplaceSource), [
			'file:///c%3A/work/my-marketplace',
			'file:///c%3A/work/my-marketplace',
			'file://server/share/my-marketplace',
			'file:///tmp/my-marketplace',
			'file:///tmp/my-marketplace',
			'owner/repo',
			'https://example.com/org/repo.git',
			'C:relative',
		]);
		assert.ok(sources.slice(0, 5).every(source => parseMarketplaceReference(normalizeMarketplaceSource(source))?.kind === MarketplaceReferenceKind.LocalFileUri));
	});

	test('accepts HTTPS and SSH marketplace entries without .git suffix', () => {
		const https = parseMarketplaceReference('https://example.com/org/repo');
		assert.ok(https);
		assert.strictEqual(https?.kind, MarketplaceReferenceKind.GitUri);
		assert.strictEqual(https?.canonicalId, 'git:example.com/org/repo.git');
		assert.deepStrictEqual(https?.cacheSegments, ['example.com', 'org', 'repo']);

		const ssh = parseMarketplaceReference('ssh://git@example.com/org/repo');
		assert.ok(ssh);
		assert.strictEqual(ssh?.kind, MarketplaceReferenceKind.GitUri);
		assert.strictEqual(ssh?.canonicalId, 'git:git@example.com/org/repo.git');

		// SCP-style (git@host:path) still requires .git because the colon-path syntax is
		// unambiguous only for traditional git SSH URLs where .git is conventional.
		assert.strictEqual(parseMarketplaceReference('git@example.com:org/repo'), undefined);
	});

	test('accepts host-only HTTPS marketplace endpoints (per ADR-002 git.url is any string)', () => {
		const parsed = parseMarketplaceReference('https://plugins.internal.example.com');
		assert.ok(parsed);
		assert.strictEqual(parsed?.kind, MarketplaceReferenceKind.GitUri);
		assert.strictEqual(parsed?.cloneUrl, 'https://plugins.internal.example.com/');
		assert.strictEqual(parsed?.canonicalId, 'git:plugins.internal.example.com/');
		assert.deepStrictEqual(parsed?.cacheSegments, ['plugins.internal.example.com']);
		assert.strictEqual(parsed?.githubRepo, undefined);

		// Trailing slash collapses to the host-only form.
		const withSlash = parseMarketplaceReference('https://plugins.internal.example.com/');
		assert.strictEqual(withSlash?.canonicalId, 'git:plugins.internal.example.com/');
	});

	test('readConfiguredMarketplaces converts policy dict to named marketplace entries', () => {
		const configService = new TestConfigurationService({
			[ChatConfiguration.ExtraMarketplaces]: {
				'acme-internal': '{"source":"https://plugins.internal.acme.com","autoUpdate":true}',
				'acme-public': '{"source":"https://copilot-plugins.acme.io","autoUpdate":false}',
				'vscode-team-kit': 'microsoft/vscode-team-kit',
				'invalid': null,
			},
		});
		const { extraValues, effectiveValues } = readConfiguredMarketplaces(configService as unknown as IConfigurationService);
		const refs = parseMarketplaceReferences(extraValues);
		assert.strictEqual(refs.length, 3);
		assert.deepStrictEqual(refs.map(r => r.displayLabel), ['acme-internal', 'acme-public', 'vscode-team-kit']);
		assert.strictEqual(refs[0].kind, MarketplaceReferenceKind.GitUri);
		assert.strictEqual(refs[2].kind, MarketplaceReferenceKind.GitHubShorthand);
		assert.deepStrictEqual(refs.map(r => r.autoUpdate), [true, false, undefined]);
		// Effective values union user + extra
		assert.strictEqual(effectiveValues.length, extraValues.length);
	});

	test('extraKnownMarketplacesToConfigDict: returns undefined for empty/missing input', () => {
		assert.strictEqual(extraKnownMarketplacesToConfigDict(undefined), undefined);
		assert.strictEqual(extraKnownMarketplacesToConfigDict([]), undefined);
	});

	test('extraKnownMarketplacesToConfigDict: github source becomes owner/repo shorthand', () => {
		const dict = extraKnownMarketplacesToConfigDict([
			{ name: 'vscode-team-kit', source: { source: 'github', repo: 'microsoft/vscode-team-kit' } },
		]);
		assert.deepStrictEqual(dict, { 'vscode-team-kit': 'microsoft/vscode-team-kit' });
	});

	test('extraKnownMarketplacesToConfigDict: preserves explicit autoUpdate values', () => {
		const dict = extraKnownMarketplacesToConfigDict([
			{ name: 'always', autoUpdate: true, source: { source: 'github', repo: 'microsoft/always' } },
			{ name: 'never', autoUpdate: false, source: { source: 'github', repo: 'microsoft/never' } },
			{ name: 'default', source: { source: 'github', repo: 'microsoft/default' } },
		]);
		assert.deepStrictEqual(dict, {
			always: '{"source":"microsoft/always","autoUpdate":true}',
			never: '{"source":"microsoft/never","autoUpdate":false}',
			default: 'microsoft/default',
		});
	});

	test('managed autoUpdate survives a duplicate user marketplace reference', () => {
		const configService = new TestConfigurationService({
			[ChatConfiguration.PluginMarketplaces]: ['microsoft/plugins'],
			[ChatConfiguration.ExtraMarketplaces]: {
				managed: '{"source":"microsoft/plugins","autoUpdate":true}',
			},
		});
		const refs = parseMarketplaceReferences(readConfiguredMarketplaces(configService as unknown as IConfigurationService).effectiveValues);
		assert.strictEqual(refs.length, 1);
		assert.strictEqual(refs[0].autoUpdate, true);
	});

	test('a user marketplace case variant does not shadow a managed Git marketplace', () => {
		const configService = new TestConfigurationService({
			[ChatConfiguration.PluginMarketplaces]: ['https://example.com/team/catalog.git'],
			[ChatConfiguration.ExtraMarketplaces]: {
				managed: '{"source":"https://example.com/Team/Catalog.git","autoUpdate":true}',
			},
		});
		const refs = parseMarketplaceReferences(readConfiguredMarketplaces(configService).effectiveValues);
		assert.deepStrictEqual(refs.map(reference => ({
			url: reference.cloneUrl,
			autoUpdate: reference.autoUpdate,
		})), [
			{ url: 'https://example.com/team/catalog.git', autoUpdate: undefined },
			{ url: 'https://example.com/Team/Catalog.git', autoUpdate: true },
		]);
	});

	test('extraKnownMarketplacesToConfigDict: github source with ref appends #ref', () => {
		const dict = extraKnownMarketplacesToConfigDict([
			{ name: 'team-kit-beta', source: { source: 'github', repo: 'microsoft/vscode-team-kit', ref: 'beta' } },
		]);
		assert.deepStrictEqual(dict, { 'team-kit-beta': 'microsoft/vscode-team-kit#beta' });
	});

	test('extraKnownMarketplacesToConfigDict: git source becomes raw URL (with optional #ref)', () => {
		const dict = extraKnownMarketplacesToConfigDict([
			{ name: 'acme-internal', source: { source: 'git', url: 'https://plugins.internal.acme.com' } },
			{ name: 'acme-tagged', source: { source: 'git', url: 'https://git.acme.com/plugins.git', ref: 'v1' } },
		]);
		assert.deepStrictEqual(dict, {
			'acme-internal': 'https://plugins.internal.acme.com',
			'acme-tagged': 'https://git.acme.com/plugins.git#v1',
		});
	});

	test('extraKnownMarketplacesToConfigDict: end-to-end policy → config dict → readConfiguredMarketplaces → parseMarketplaceReferences', () => {
		// Simulates the full ChatExtraMarketplaces policy delivery pipeline:
		//  1. managed_settings response is adapted into IExtraKnownMarketplaceEntry[]
		//  2. extraKnownMarketplacesToConfigDict converts to the dict shape the
		//     `chat.plugins.extraMarketplaces` setting stores
		//  3. The policy framework serializes/deserializes that as JSON
		//  4. readConfiguredMarketplaces reverses it back to nested entry shape
		//  5. parseMarketplaceReferences resolves marketplace references that
		//     preserve `displayLabel = name` (required for `plugin@<name>` keys)
		const policyEntries = [
			{ name: 'acme-internal', source: { source: 'git' as const, url: 'https://plugins.internal.acme.com' } },
			{ name: 'acme-public', source: { source: 'git' as const, url: 'https://copilot-plugins.acme.io' } },
			{ name: 'vscode-team-kit', source: { source: 'github' as const, repo: 'microsoft/vscode-team-kit' } },
		];

		const dict = extraKnownMarketplacesToConfigDict(policyEntries);
		assert.ok(dict);

		// JSON round-trip mirrors what AccountPolicyService / PolicyConfiguration do.
		const roundTripped = JSON.parse(JSON.stringify(dict));

		const configService = new TestConfigurationService({
			[ChatConfiguration.ExtraMarketplaces]: roundTripped,
		});
		const { extraValues } = readConfiguredMarketplaces(configService as unknown as IConfigurationService);
		const refs = parseMarketplaceReferences(extraValues);

		assert.strictEqual(refs.length, 3, 'all three policy entries are surfaced as marketplace references');
		assert.deepStrictEqual(
			refs.map(r => r.displayLabel),
			['acme-internal', 'acme-public', 'vscode-team-kit'],
			'displayLabel must equal the policy `name` so enabledPlugins["plugin@<name>"] keys resolve',
		);
		assert.strictEqual(refs[0].kind, MarketplaceReferenceKind.GitUri);
		assert.strictEqual(refs[1].kind, MarketplaceReferenceKind.GitUri);
		assert.strictEqual(refs[2].kind, MarketplaceReferenceKind.GitHubShorthand);
	});

	test('parses Azure DevOps HTTPS clone URLs without .git suffix', () => {
		const parsed = parseMarketplaceReference('https://dev.azure.com/org/project/_git/repo');
		assert.ok(parsed);
		assert.strictEqual(parsed?.kind, MarketplaceReferenceKind.GitUri);
		assert.strictEqual(parsed?.cloneUrl, 'https://dev.azure.com/org/project/_git/repo');
		assert.strictEqual(parsed?.canonicalId, 'git:dev.azure.com/org/project/_git/repo.git');
		assert.deepStrictEqual(parsed?.cacheSegments, ['dev.azure.com', 'org', 'project', '_git', 'repo']);
	});

	test('deduplicates Azure DevOps URLs with and without .git suffix', () => {
		const parsed = parseMarketplaceReferences([
			'https://dev.azure.com/org/project/_git/repo',
			'https://dev.azure.com/org/project/_git/repo.git',
		]);
		assert.strictEqual(parsed.length, 1);
		assert.strictEqual(parsed[0].canonicalId, 'git:dev.azure.com/org/project/_git/repo.git');
	});

	test('github.com URI form and GitHub shorthand form share the same canonicalId (policy trust comparisons must match)', () => {
		// Regression: under strictMarketplaces, isMarketplaceTrusted compares
		// canonicalId. A plugin discovered from `https://github.com/microsoft/vscode-team-kit.git`
		// was being blocked even though `microsoft/vscode-team-kit` was in the
		// trusted list, because the URI parser produced a `git:` canonicalId
		// while the shorthand parser produced a `github:` one.
		const shorthand = parseMarketplaceReference('microsoft/vscode-team-kit');
		const httpsWithGit = parseMarketplaceReference('https://github.com/microsoft/vscode-team-kit.git');
		const httpsWithoutGit = parseMarketplaceReference('https://github.com/microsoft/vscode-team-kit');
		const scp = parseMarketplaceReference('git@github.com:microsoft/vscode-team-kit.git');
		assert.ok(shorthand);
		assert.ok(httpsWithGit);
		assert.ok(httpsWithoutGit);
		assert.ok(scp);
		assert.strictEqual(httpsWithGit!.canonicalId, shorthand!.canonicalId);
		assert.strictEqual(httpsWithoutGit!.canonicalId, shorthand!.canonicalId);
		assert.strictEqual(scp!.canonicalId, shorthand!.canonicalId);

		// All four forms should collapse to a single entry when deduplicated.
		const deduped = parseMarketplaceReferences([
			'microsoft/vscode-team-kit',
			'https://github.com/microsoft/vscode-team-kit.git',
			'https://github.com/microsoft/vscode-team-kit',
			'git@github.com:microsoft/vscode-team-kit.git',
		]);
		assert.strictEqual(deduped.length, 1);
	});

	test('parses HTTPS URI with trailing slash after .git', () => {
		const parsed = parseMarketplaceReference('https://example.com/org/repo.git/');
		assert.ok(parsed);
		if (!parsed) {
			return;
		}
		assert.strictEqual(parsed.kind, MarketplaceReferenceKind.GitUri);
		assert.strictEqual(parsed.canonicalId, 'git:example.com/org/repo.git');
		assert.deepStrictEqual(parsed.cacheSegments, ['example.com', 'org', 'repo']);
	});

	test('deduplicates github.com URI, SSH, and shorthand to the same canonical id', () => {
		// All three forms refer to the same marketplace, so policy trust
		// comparisons (which match by canonicalId) must collapse them.
		const parsed = parseMarketplaceReferences([
			'microsoft/vscode',
			'https://github.com/microsoft/vscode.git',
			'git@github.com:microsoft/vscode.git',
		]);

		assert.strictEqual(parsed.length, 1);
		assert.strictEqual(parsed[0].canonicalId, 'github:microsoft/vscode');
	});

	test('parseMarketplaceReferences ignores invalid entries (null, numbers, malformed objects)', () => {
		const parsed = parseMarketplaceReferences([null, 42, {}, 'microsoft/vscode']);
		assert.strictEqual(parsed.length, 1);
		assert.strictEqual(parsed[0].canonicalId, 'github:microsoft/vscode');
	});

	test('parseMarketplaceReferences accepts policy-shape objects and uses name as displayLabel', () => {
		const parsed = parseMarketplaceReferences([
			{ name: 'vscode-team-kit', source: { source: 'github', repo: 'microsoft/vscode-team-kit' } },
			{ name: 'acme-public', source: { source: 'git', url: 'https://copilot-plugins.acme.io', ref: 'main' } },
		]);
		assert.strictEqual(parsed.length, 2);
		assert.strictEqual(parsed[0].displayLabel, 'vscode-team-kit');
		assert.strictEqual(parsed[0].canonicalId, 'github:microsoft/vscode-team-kit');
		assert.strictEqual(parsed[1].displayLabel, 'acme-public');
		assert.strictEqual(parsed[1].ref, 'main');
	});

	test('treats different marketplace refs as distinct references', () => {
		const parsed = parseMarketplaceReferences([
			'microsoft/vscode#main',
			'microsoft/vscode#marketplace',
			'https://github.com/microsoft/vscode.git#marketplace',
		]);

		// `https://github.com/...#marketplace` collapses with the shorthand
		// (same canonical id), so we expect 2 distinct refs not 3.
		assert.deepStrictEqual(parsed.map(r => r.canonicalId), [
			'github:microsoft/vscode#main',
			'github:microsoft/vscode#marketplace',
		]);
	});
});

suite('PluginMarketplaceService - GitHub marketplace refs', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const commit = 'a'.repeat(40);
	const definitions = [
		{ path: 'marketplace.json', type: MarketplaceType.OpenPlugin },
		{ path: '.plugin/marketplace.json', type: MarketplaceType.OpenPlugin },
		{ path: '.github/plugin/marketplace.json', type: MarketplaceType.Copilot },
		{ path: '.claude-plugin/marketplace.json', type: MarketplaceType.Claude },
	];

	teardown(() => sinon.restore());

	function createService(fetch: RequestFetch, marketplaces = ['microsoft/vscode'], storageService = store.add(new InMemoryStorageService())) {
		const repoDir = URI.file('/cache/marketplace');
		const files = new Map<string, string>();
		const ensureRepository = sinon.stub().resolves(repoDir);
		const instantiationService = store.add(new TestInstantiationService());
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.PluginMarketplaces]: marketplaces,
			[ChatConfiguration.PluginsEnabled]: true,
		});
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') });
		const fileService = {
			readFile: async (resource: URI) => {
				const text = files.get(resource.path);
				if (text === undefined) {
					throw new FileOperationError('File not found', FileOperationResult.FILE_NOT_FOUND);
				}
				const value = VSBuffer.fromString(text);
				return { resource, name: basename(resource), value, size: value.byteLength, mtime: 0, ctime: 0, etag: '', readonly: false, locked: false, executable: false };
			},
			createWatcher: () => ({ onDidChange: Event.None, dispose: () => { } }),
		};
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(IAgentPluginRepositoryService, {
			agentPluginsHome: URI.file('/agent-plugins'),
			ensureRepository,
		});
		instantiationService.stub(ILogService, new NullLogService());
		const gitHubService = stubGitHubService(instantiationService, store, fetch);
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(IWorkspacePluginSettingsService, {
			extraMarketplaces: observableValue('test.extraMarketplaces', []),
			enabledPlugins: observableValue('test.enabledPlugins', new Map()),
		});
		instantiationService.stub(IWorkspaceTrustManagementService, {
			isWorkspaceTrusted: () => true,
			onDidChangeTrust: Event.None,
		});
		instantiationService.stub(IExtensionsWorkbenchService, { getAutoUpdateValue: () => 'off' });
		stubMarketplaceServices(instantiationService);
		const service = store.add(instantiationService.createInstance(PluginMarketplaceService));
		return { service, configurationService, gitHubService, storageService, ensureRepository, fileService, files, repoDir };
	}

	test('resolves each configured ref once and combines the first matching pinned definitions', async () => {
		const catalogs = definitions.map((definition, index) => ({
			...definition,
			repo: `owner/catalog${index}`,
			ref: index % 2 ? 'release/marketplace' : undefined,
		}));
		const requests: Request[] = [];
		const { service, ensureRepository } = createService(async (input, init) => {
			const request = new Request(input, init);
			requests.push(request);
			const catalog = catalogs.find(catalog => request.url.includes(`/${catalog.repo}/`))!;
			if (request.url.includes('/commits/')) {
				return new Response(commit);
			}
			const definitionIndex = definitions.findIndex(definition => request.url.endsWith(`/${commit}/${definition.path}`));
			if (definitionIndex < catalogs.indexOf(catalog)) {
				return new Response('', { status: 404 });
			}
			return new Response(JSON.stringify({ plugins: [{ name: catalog.repo, source: './plugin' }] }));
		}, catalogs.map(catalog => `${catalog.repo}${catalog.ref ? `#${catalog.ref}` : ''}`));
		const errors: string[] = [];
		const plugins = await service.fetchMarketplacePlugins(CancellationToken.None, undefined, {
			onMarketplaceError: (_reference, error) => errors.push(String(error)),
		});
		assert.deepStrictEqual({
			plugins: plugins.map(plugin => [plugin.name, plugin.marketplaceType]),
			requests: catalogs.map(catalog => requests.filter(request => request.url.includes(`/${catalog.repo}/`)).map(request => request.url)),
			anonymous: requests.every(request => request.headers.get('authorization') === null && request.credentials === 'omit' && request.referrerPolicy === 'no-referrer'),
			clones: ensureRepository.callCount,
			errors,
		}, {
			plugins: catalogs.map(catalog => [catalog.repo, catalog.type]),
			requests: catalogs.map((catalog, index) => [
				`https://api.github.com/repos/${catalog.repo}/commits/${encodeURIComponent(catalog.ref ?? 'main')}`,
				...definitions.slice(0, index + 1).map(definition => `https://raw.githubusercontent.com/${catalog.repo}/${commit}/${definition.path}`),
			]),
			anonymous: true,
			clones: 0,
			errors: [],
		});
	});

	test('reuses persisted catalogs but resolves again after refresh and cache expiry', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['Date'] });
		let revision = 0;
		const requests: Request[] = [];
		const fetch: RequestFetch = async (input, init) => {
			const request = new Request(input, init);
			requests.push(request);
			return request.url.includes('/commits/')
				? new Response(String(++revision).repeat(40), { headers: { ETag: `"ref${revision}"` } })
				: new Response(JSON.stringify({ plugins: [{ name: `plugin${revision}` }] }));
		};
		const first = createService(fetch);
		store.add(first.gitHubService.acquireAnonymousClient());
		const results = [await first.service.fetchMarketplacePlugins(CancellationToken.None)];
		results.push(await first.service.fetchMarketplacePlugins(CancellationToken.None));
		const restored = createService(fetch, undefined, first.storageService);
		results.push(await restored.service.fetchMarketplacePlugins(CancellationToken.None));
		results.push(await first.service.fetchMarketplacePlugins(CancellationToken.None, undefined, { refresh: true }));
		clock.tick(8 * 60 * 60 * 1000);
		results.push(await first.service.fetchMarketplacePlugins(CancellationToken.None));
		assert.deepStrictEqual({
			plugins: results.map(plugins => plugins.map(plugin => plugin.name)),
			revisions: revision,
			rawPaths: requests.filter(request => request.url.startsWith('https://raw.')).map(request => new URL(request.url).pathname),
			refValidators: requests.filter(request => request.url.includes('/commits/')).map(request => request.headers.get('if-none-match')),
		}, {
			plugins: [['plugin1'], ['plugin1'], ['plugin1'], ['plugin2'], ['plugin3']],
			revisions: 3,
			rawPaths: [1, 2, 3].map(revision => `/microsoft/vscode/${String(revision).repeat(40)}/marketplace.json`),
			refValidators: [null, null, '"ref1"'],
		});
	});

	for (const priority of [undefined, 'background'] as const) {
		test(`forwards ${priority ?? 'default'} priority for both ref resolution and definitions on refresh`, async () => {
			const { service, gitHubService } = createService(async input =>
				new Response(String(input).includes('/commits/') ? commit : '{"plugins":[{"name":"plugin"}]}'));
			const client = store.add(gitHubService.acquireAnonymousClient());
			sinon.stub(gitHubService, 'acquireAnonymousClient').returns(client);
			const resolveRef = sinon.spy(client.content, 'resolveRef');
			const getRawFile = sinon.spy(client.content, 'getRawFile');

			const plugins = await service.fetchMarketplacePlugins(CancellationToken.None, undefined, { refresh: true, priority });

			assert.deepStrictEqual({
				plugins: plugins.map(plugin => plugin.name),
				ref: resolveRef.args.map(([, , , options]) => ({ priority: options?.priority, noCache: options?.noCache })),
				definitions: getRawFile.args.map(([, , path, , options]) => ({ path, priority: options?.priority })),
			}, {
				plugins: ['plugin'],
				ref: [{ priority, noCache: true }],
				definitions: [{ path: 'marketplace.json', priority }],
			});
		});
	}

	for (const phase of ['ref', 'definition']) {
		test(`reports ${phase} HTTP failures without cloning`, () => runWithFakedTimers({}, async () => {
			const { service, ensureRepository } = createService(async input =>
				phase === 'definition' && String(input).includes('/commits/')
					? new Response(commit)
					: new Response('', { status: 500 }));
			const errors: string[] = [];
			const plugins = await service.fetchMarketplacePlugins(CancellationToken.None, undefined, {
				onMarketplaceError: (_reference, error) => errors.push(error instanceof Error ? error.message : String(error)),
			});
			assert.deepStrictEqual({ plugins, clones: ensureRepository.callCount, errors }, {
				plugins: [],
				clones: 0,
				errors: ['Unable to read marketplace \'microsoft/vscode\' (HTTP 500).'],
			});
		}));

		test(`cancels ${phase} reads and releases the client without cloning`, async () => {
			const started = new DeferredPromise<CancellationToken>();
			const response = new DeferredPromise<Response>();
			const { service, gitHubService, ensureRepository } = createService(async (input, init, fetchToken) => {
				if (phase === 'definition' && String(input).includes('/commits/')) {
					return new Response(commit);
				}
				const cancellationToken = fetchToken;
				assert.ok(cancellationToken);
				void started.complete(cancellationToken);
				return response.p;
			});
			const acquisitions = sinon.spy(gitHubService, 'acquireAnonymousClient');
			const cts = store.add(new CancellationTokenSource());
			const errors: unknown[] = [];
			const pending = service.fetchMarketplacePlugins(cts.token, undefined, {
				onMarketplaceError: (_reference, error) => errors.push(error),
			});
			const cancellationToken = await started.p;
			const dispose = sinon.spy(acquisitions.firstCall.returnValue, 'dispose');
			cts.cancel();
			await response.complete(new Response(phase === 'ref' ? commit : '{"plugins":[]}'));
			assert.deepStrictEqual({
				plugins: await pending,
				aborted: cancellationToken.isCancellationRequested,
				disposals: dispose.callCount,
				clones: ensureRepository.callCount,
				errors,
			}, { plugins: [], aborted: true, disposals: 1, clones: 0, errors: [] });
		});
	}

	test('disabling AI during a marketplace fetch cancels the request before clone fallback', async () => {
		const started = new DeferredPromise<CancellationToken>();
		const response = new DeferredPromise<Response>();
		const { service, configurationService, ensureRepository } = createService(async (input, _init, token) => {
			if (String(input).includes('/microsoft/vscode/')) {
				return new Response(String(input).includes('/commits/') ? commit : '{"plugins":[{"name":"cached"}]}');
			}
			assert.ok(token);
			void started.complete(token);
			return response.p;
		}, ['microsoft/vscode', 'microsoft/other']);
		await service.fetchMarketplacePlugins(CancellationToken.None, new Set([parseMarketplaceReference('microsoft/vscode')!.canonicalId]));
		const pending = service.fetchMarketplacePlugins(CancellationToken.None);
		const token = await started.p;
		await setAIDisabled(configurationService, true);
		await setAIDisabled(configurationService, false);
		await response.complete(new Response('', { status: 404 }));
		assert.deepStrictEqual({
			results: await pending,
			aborted: token.isCancellationRequested,
			clones: ensureRepository.callCount,
			previousResults: service.lastFetchedPlugins.get().map(plugin => plugin.name),
		}, { results: [], aborted: true, clones: 0, previousResults: ['cached'] });
	});

	test('falls back to cloning a private repository and invalidates its public catalog on refresh', async () => {
		let privateRepo = false;
		const { service, ensureRepository, files, repoDir } = createService(async input => privateRepo
			? new Response('', { status: 404 })
			: new Response(String(input).includes('/commits/') ? commit : '{"plugins":[{"name":"public"}]}'));
		files.set(joinPath(repoDir, 'marketplace.json').path, '{"plugins":[{"name":"private"}]}');
		const errors: unknown[] = [];
		const options = { onMarketplaceError: (_reference: IMarketplaceReference, error: unknown) => errors.push(error) };
		const results = [await service.fetchMarketplacePlugins(CancellationToken.None, undefined, options)];
		privateRepo = true;
		results.push(await service.fetchMarketplacePlugins(CancellationToken.None, undefined, { ...options, refresh: true }));
		results.push(await service.fetchMarketplacePlugins(CancellationToken.None, undefined, options));
		assert.deepStrictEqual({
			plugins: results.map(plugins => plugins.map(plugin => plugin.name)),
			cloneRefresh: ensureRepository.args.map(([, options]) => options.refreshIfOlderThanMs),
			errors,
		}, {
			plugins: [['public'], ['private'], ['private']],
			cloneRefresh: [0, 8 * 60 * 60 * 1000],
			errors: [],
		});
	});

	test('reports an unreadable cloned marketplace rather than a successful empty catalog', async () => {
		const { service, fileService } = createService(async input => new Response(String(input).includes('/commits/') ? commit : '', {
			status: String(input).includes('/commits/') ? 200 : 404,
		}));
		sinon.stub(fileService, 'readFile').rejects(new Error('Permission denied'));
		const errors: string[] = [];
		const plugins = await service.fetchMarketplacePlugins(CancellationToken.None, undefined, {
			onMarketplaceError: (_reference, error) => errors.push(error instanceof Error ? error.message : String(error)),
		});
		assert.deepStrictEqual({ plugins, errors }, { plugins: [], errors: ['Permission denied'] });
	});

	test('a cancelled fetch does not clear the last fetched plugins', async () => {
		const { service, gitHubService, ensureRepository } = createService(async input =>
			new Response(String(input).includes('/commits/') ? commit : '{"plugins":[{"name":"cached"}]}'));
		await service.fetchMarketplacePlugins(CancellationToken.None);
		const seeded = service.lastFetchedPlugins.get();
		const acquisitions = sinon.spy(gitHubService, 'acquireAnonymousClient');
		const cts = store.add(new CancellationTokenSource());
		cts.cancel();
		await service.fetchMarketplacePlugins(cts.token, undefined, { refresh: true });
		assert.deepStrictEqual({
			plugins: service.lastFetchedPlugins.get(),
			acquisitions: acquisitions.callCount,
			clones: ensureRepository.callCount,
		}, { plugins: seeded, acquisitions: 0, clones: 0 });
	});

	for (const size of [1024 * 1024, 1024 * 1024 + 1]) {
		test(`handles a ${size}-byte definition without a lower-priority or clone fallback`, async () => {
			const json = '{"plugins":[{"name":"large"}]}';
			const text = json + ' '.repeat(size - json.length);
			const paths: string[] = [];
			const { service, ensureRepository } = createService(async input => {
				if (String(input).includes('/commits/')) {
					return new Response(commit);
				}
				paths.push(new URL(String(input)).pathname);
				return new Response(text);
			});
			const errors: string[] = [];
			const plugins = await service.fetchMarketplacePlugins(CancellationToken.None, undefined, {
				onMarketplaceError: (_reference, error) => errors.push(error instanceof Error ? error.message : String(error)),
			});
			assert.deepStrictEqual({ plugins: plugins.map(plugin => plugin.name), paths, clones: ensureRepository.callCount, errors }, {
				plugins: size === 1024 * 1024 ? ['large'] : [],
				paths: [`/microsoft/vscode/${commit}/marketplace.json`],
				clones: 0,
				errors: size === 1024 * 1024 ? [] : ['Unable to read marketplace \'microsoft/vscode\': the GitHub response exceeds the size limit.'],
			});
		});
	}
});

suite('PluginMarketplaceService - Agent Plugin direct install probes', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class ProbeFileService {
		readonly files = new Map<string, string>();

		async exists(resource: URI): Promise<boolean> {
			return this.files.has(resource.toString());
		}

		async readFile(resource: URI): Promise<{ value: VSBuffer }> {
			const value = this.files.get(resource.toString());
			if (value === undefined) {
				throw new Error(`Missing file: ${resource.toString()}`);
			}
			return { value: VSBuffer.fromString(value) };
		}

		createWatcher(): IFileSystemWatcher {
			return { onDidChange: Event.None, dispose: () => { } };
		}
	}

	function createService(fileService: ProbeFileService): PluginMarketplaceService {
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService({
			[ChatConfiguration.PluginMarketplaces]: [],
			[ChatConfiguration.PluginsEnabled]: true,
		}));
		instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') } as Partial<IEnvironmentService> as IEnvironmentService);
		instantiationService.stub(IFileService, fileService as unknown as IFileService);
		instantiationService.stub(IAgentPluginRepositoryService, { agentPluginsHome: URI.file('/agent-plugins') } as unknown as IAgentPluginRepositoryService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IWorkbenchGitHubService, {});
		instantiationService.stub(IStorageService, store.add(new InMemoryStorageService()));
		instantiationService.stub(IWorkspacePluginSettingsService, {
			extraMarketplaces: observableValue('test.extraMarketplaces', []),
			enabledPlugins: observableValue('test.enabledPlugins', new Map()),
		} as Partial<IWorkspacePluginSettingsService> as IWorkspacePluginSettingsService);
		instantiationService.stub(IWorkspaceTrustManagementService, {
			isWorkspaceTrusted: () => true,
			onDidChangeTrust: Event.None,
		} as Partial<IWorkspaceTrustManagementService> as IWorkspaceTrustManagementService);
		instantiationService.stub(IExtensionsWorkbenchService, {
			getAutoUpdateValue: () => 'off',
		} as Partial<IExtensionsWorkbenchService> as IExtensionsWorkbenchService);
		stubMarketplaceServices(instantiationService);
		return store.add(instantiationService.createInstance(PluginMarketplaceService));
	}

	function seedCompatibleManifest(fileService: ProbeFileService, repoDir: URI): void {
		fileService.files.set(joinPath(repoDir, 'plugin.json').toString(), JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA.replace('/1.0.0/', '/1.0.1/'),
			name: 'compatible-plugin',
		}));
	}

	test('skips invalid Git entries without hiding valid marketplace plugins', async () => {
		const fileService = new ProbeFileService();
		const repoDir = URI.file('/repos/catalog');
		fileService.files.set(joinPath(repoDir, 'marketplace.json').toString(), JSON.stringify({
			name: 'catalog-sdk-name',
			plugins: [
				{ name: 'invalid-github', source: { source: 'github', repo: 'owner/..' } },
				{ name: 'invalid-url', source: { source: 'url', url: 'https://example.com/a/../b.git' } },
				{ name: 'valid', source: { source: 'github', repo: 'owner/plugin' } },
			],
		}));
		const service = createService(fileService);
		const plugins = await service.readPluginsFromDirectory(repoDir, parseMarketplaceReference('owner/catalog')!);
		assert.deepStrictEqual(plugins.map(plugin => ({ name: plugin.name, marketplaceName: plugin.marketplaceName })), [
			{ name: 'valid', marketplaceName: 'catalog-sdk-name' },
		]);
	});

	test('retains archive entries so installation can report the unsupported source', async () => {
		const fileService = new ProbeFileService();
		const repoDir = URI.file('/repos/catalog');
		fileService.files.set(joinPath(repoDir, 'marketplace.json').toString(), JSON.stringify({
			name: 'catalog',
			plugins: [
				{ name: 'archive-plugin', source: { source: 'archive', url: 'https://example.com/plugin.zip', sha256: 'a'.repeat(64) } },
				{ name: 'git-plugin', source: { source: 'github', repo: 'owner/plugin' } },
			],
		}));
		const service = createService(fileService);

		const plugins = await service.readPluginsFromDirectory(repoDir, parseMarketplaceReference('owner/catalog')!);

		assert.deepStrictEqual(plugins.map(plugin => ({
			name: plugin.name,
			sourceDescriptor: plugin.sourceDescriptor,
			readmeUri: plugin.readmeUri?.toString(),
		})), [
			{ name: 'archive-plugin', sourceDescriptor: { kind: PluginSourceKind.Archive }, readmeUri: undefined },
			{ name: 'git-plugin', sourceDescriptor: { kind: PluginSourceKind.GitHub, repo: 'owner/plugin', ref: undefined, sha: undefined, path: undefined }, readmeUri: 'https://github.com/owner/plugin/blob/main/README.md' },
		]);
	});

	test('reads a Git direct-source manifest with a compatible schema revision', async () => {
		const fileService = new ProbeFileService();
		const repoDir = URI.file('/repos/compatible');
		seedCompatibleManifest(fileService, repoDir);
		const service = createService(fileService);

		const result = await service.readSinglePluginManifest(repoDir, parseMarketplaceReference('owner/compatible')!);

		assert.strictEqual(result?.name, 'compatible-plugin');
	});

	for (const [source, descriptor] of [
		['owner/compatible#feature/beta', { kind: PluginSourceKind.GitHub, repo: 'owner/compatible', ref: 'feature/beta' }],
		['https://example.com/compatible.git#release/v1', { kind: PluginSourceKind.GitUrl, url: 'https://example.com/compatible.git', ref: 'release/v1' }],
	] as const) {
		test(`retains the revision in a standalone plugin descriptor: ${source}`, async () => {
			const fileService = new ProbeFileService();
			const repoDir = URI.file('/repos/compatible');
			seedCompatibleManifest(fileService, repoDir);
			const service = createService(fileService);
			const plugin = await service.readSinglePluginManifest(repoDir, parseMarketplaceReference(source)!);
			assert.deepStrictEqual(plugin?.sourceDescriptor, descriptor);
		});
	}

	test('recognizes a local directory with a compatible schema revision', async () => {
		const fileService = new ProbeFileService();
		const repoDir = URI.file('/plugins/compatible');
		seedCompatibleManifest(fileService, repoDir);
		const service = createService(fileService);

		const result = await service.isPluginDirectory(repoDir);

		assert.strictEqual(result, true);
	});
});

suite('PluginMarketplaceService - getMarketplacePluginMetadata', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const marketplaceRef = parseMarketplaceReference('microsoft/plugins')!;

	function createService(autoUpdate: AutoUpdateConfigurationValue = 'on', extraMarketplaces: Record<string, unknown> = {}): PluginMarketplaceService {
		const instantiationService = store.add(new TestInstantiationService());

		instantiationService.stub(IConfigurationService, new TestConfigurationService({
			[ChatConfiguration.PluginMarketplaces]: ['microsoft/plugins'],
			[ChatConfiguration.ExtraMarketplaces]: extraMarketplaces,
			[ChatConfiguration.PluginsEnabled]: true,
		}));
		instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') } as Partial<IEnvironmentService> as IEnvironmentService);
		instantiationService.stub(IFileService, {} as unknown as IFileService);
		instantiationService.stub(IAgentPluginRepositoryService, { agentPluginsHome: URI.file('/agent-plugins') } as unknown as IAgentPluginRepositoryService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IWorkbenchGitHubService, {});
		instantiationService.stub(IStorageService, store.add(new InMemoryStorageService()));
		instantiationService.stub(IWorkspacePluginSettingsService, {
			extraMarketplaces: observableValue('test.extraMarketplaces', []),
			enabledPlugins: observableValue('test.enabledPlugins', new Map()),
		} as Partial<IWorkspacePluginSettingsService> as IWorkspacePluginSettingsService);
		instantiationService.stub(IWorkspaceTrustManagementService, {
			isWorkspaceTrusted: () => true,
			onDidChangeTrust: Event.None,
		} as Partial<IWorkspaceTrustManagementService> as IWorkspaceTrustManagementService);
		instantiationService.stub(IExtensionsWorkbenchService, {
			getAutoUpdateValue: () => autoUpdate,
		} as Partial<IExtensionsWorkbenchService> as IExtensionsWorkbenchService);
		stubMarketplaceServices(instantiationService);

		return store.add(instantiationService.createInstance(PluginMarketplaceService));
	}

	test('returns metadata for an installed plugin', () => {
		const service = createService();
		const pluginUri = URI.file('/cache/agentPlugins/my-plugin');
		const plugin = {
			name: 'my-plugin',
			description: 'A test plugin',
			version: '2.0.0',
			source: 'plugins/my-plugin',
			sourceDescriptor: { kind: PluginSourceKind.RelativePath, path: 'plugins/my-plugin' } as const,
			marketplace: marketplaceRef.displayLabel,
			marketplaceReference: marketplaceRef,
			marketplaceType: MarketplaceType.Copilot,
		};

		service.addInstalledPlugin(pluginUri, plugin);
		const result = service.getMarketplacePluginMetadata(pluginUri);

		assert.deepStrictEqual(result, plugin);
	});

	test('returns undefined for a URI that is not installed', () => {
		const service = createService();
		const result = service.getMarketplacePluginMetadata(URI.file('/some/other/path'));
		assert.strictEqual(result, undefined);
	});

	test('returns undefined when no plugins are installed', () => {
		const service = createService();
		const result = service.getMarketplacePluginMetadata(URI.file('/any/path'));
		assert.strictEqual(result, undefined);
	});

	test('managed marketplace autoUpdate overrides the global setting by canonical identity', () => {
		const service = createService('off', {
			always: '{"source":"microsoft/always","autoUpdate":true}',
			never: '{"source":"microsoft/never","autoUpdate":false}',
			inherited: 'microsoft/inherited',
		});

		assert.deepStrictEqual({
			always: service.isMarketplaceAutoUpdateEnabled(parseMarketplaceReference('https://github.com/microsoft/always.git')!),
			never: service.isMarketplaceAutoUpdateEnabled(parseMarketplaceReference('microsoft/never')!),
			inherited: service.isMarketplaceAutoUpdateEnabled(parseMarketplaceReference('microsoft/inherited')!),
			unmanaged: service.isMarketplaceAutoUpdateEnabled(parseMarketplaceReference('microsoft/unmanaged')!),
		}, {
			always: true,
			never: false,
			inherited: false,
			unmanaged: false,
		});
	});
});

suite('PluginMarketplaceService - installed plugins lifecycle', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const marketplaceRef = parseMarketplaceReference('microsoft/plugins')!;

	function makePlugin(name: string, source: string, reference = marketplaceRef): IMarketplacePlugin {
		return {
			name,
			description: `${name} description`,
			version: '1.0.0',
			source,
			sourceDescriptor: { kind: PluginSourceKind.RelativePath, path: source } as const,
			marketplace: reference.displayLabel,
			marketplaceReference: reference,
			marketplaceType: MarketplaceType.Copilot,
		};
	}

	function createService(options?: {
		configurationService?: TestConfigurationService;
		fileService?: IFileService;
		meteredConnectionService?: IMeteredConnectionService;
		pluginRepositoryService?: Partial<IAgentPluginRepositoryService>;
		managedSettingsService?: IManagedSettingsService;
		storageService?: IStorageService;
	}): PluginMarketplaceService {
		const instantiationService = store.add(new TestInstantiationService());

		instantiationService.stub(IConfigurationService, options?.configurationService ?? new TestConfigurationService({
			[ChatConfiguration.PluginMarketplaces]: ['microsoft/plugins'],
			[ChatConfiguration.PluginsEnabled]: true,
		}));
		instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') } as Partial<IEnvironmentService> as IEnvironmentService);
		instantiationService.stub(IFileService, options?.fileService ?? {});
		instantiationService.stub(IAgentPluginRepositoryService, {
			agentPluginsHome: URI.file('/agent-plugins'),
			...options?.pluginRepositoryService,
		} as IAgentPluginRepositoryService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IWorkbenchGitHubService, {});
		instantiationService.stub(IStorageService, options?.storageService ?? store.add(new InMemoryStorageService()));
		instantiationService.stub(IWorkspacePluginSettingsService, {
			extraMarketplaces: observableValue('test.extraMarketplaces', []),
			enabledPlugins: observableValue('test.enabledPlugins', new Map()),
		} as Partial<IWorkspacePluginSettingsService> as IWorkspacePluginSettingsService);
		instantiationService.stub(IWorkspaceTrustManagementService, {
			isWorkspaceTrusted: () => true,
			onDidChangeTrust: Event.None,
		} as Partial<IWorkspaceTrustManagementService> as IWorkspaceTrustManagementService);
		instantiationService.stub(IExtensionsWorkbenchService, {
			getAutoUpdateValue: () => 'on',
		} as Partial<IExtensionsWorkbenchService> as IExtensionsWorkbenchService);
		stubMarketplaceServices(instantiationService, options?.meteredConnectionService);
		if (options?.managedSettingsService) {
			instantiationService.stub(IManagedSettingsService, options.managedSettingsService);
		}

		return store.add(instantiationService.createInstance(PluginMarketplaceService));
	}

	test('installedPlugins observable is empty with no plugins', () => {
		const service = createService();
		assert.deepStrictEqual(service.installedPlugins.get(), []);
	});

	test('legacy Git trust does not authorize either case variant and fresh trust survives restart', () => {
		const storageService = store.add(new InMemoryStorageService());
		const upper = parseMarketplaceReference('https://example.com/Team/Catalog.git')!;
		const lower = parseMarketplaceReference('https://example.com/team/catalog.git')!;
		const github = parseMarketplaceReference('Microsoft/VSCode')!;
		storageService.store('chat.plugins.trustedMarketplaces.v1', JSON.stringify([lower.canonicalId, github.canonicalId]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const service = createService({ storageService });
		const before = [upper, lower, github].map(reference => service.isMarketplaceTrusted(reference));
		service.trustMarketplace(upper);
		const restarted = createService({ storageService });
		assert.deepStrictEqual({
			before,
			after: [upper, lower, github].map(reference => restarted.isMarketplaceTrusted(reference)),
		}, { before: [false, false, true], after: [true, false, true] });
	});

	for (const staleValue of [[], [{ source: 'github', repo: 'other/catalog' }]]) {
		test(`ignores stale user marketplace restrictions ${JSON.stringify(staleValue)}`, () => {
			const configurationService = new TestConfigurationService({
				[ChatConfiguration.PluginsEnabled]: true,
				[ChatConfiguration.PluginMarketplaces]: ['user/catalog'],
				[ChatConfiguration.ExtraMarketplaces]: { managed: 'enterprise/catalog' },
				'chat.plugins.strictMarketplaces': staleValue,
			});
			const managedSettingsService = store.add(new TestManagedSettingsService());
			const service = createService({ configurationService, managedSettingsService });
			const managed = parseMarketplaceReference('enterprise/catalog')!;
			service.trustMarketplace(managed);
			const snapshot = () => ({
				active: service.isStrictMarketplacePolicyActive(),
				references: service.getMarketplaceReferences().map(reference => reference.canonicalId),
				managedTrusted: service.isMarketplaceTrusted(managed),
			});
			const unrestricted = snapshot();
			managedSettingsService.setAllowlist([{ source: 'github', repo: 'user/catalog' }]);
			const restricted = snapshot();
			managedSettingsService.setAllowlist([{ source: 'github', repo: 'enterprise/catalog' }]);
			const managedOnly = snapshot();
			managedSettingsService.setAllowlist([]);
			const lockdown = snapshot();
			managedSettingsService.setAllowlist(undefined);
			assert.deepStrictEqual({ unrestricted, restricted, managedOnly, lockdown, restored: snapshot() }, {
				unrestricted: { active: false, references: ['github:user/catalog', 'github:enterprise/catalog'], managedTrusted: true },
				restricted: { active: true, references: ['github:user/catalog'], managedTrusted: false },
				managedOnly: { active: true, references: ['github:enterprise/catalog'], managedTrusted: true },
				lockdown: { active: true, references: [], managedTrusted: false },
				restored: unrestricted,
			});
		});
	}

	test('queries selected marketplaces with stable opaque pagination and errors', async () => {
		const service = createService();
		const first = makePlugin('first', 'first');
		const second = { ...makePlugin('second', 'second'), marketplaceType: MarketplaceType.Claude };
		let calls = 0;
		const fetch = sinon.stub(service, 'fetchMarketplacePlugins').callsFake(async (_token, _marketplaceIds, options) => {
			calls++;
			options?.onMarketplaceError?.(marketplaceRef, new Error('Unavailable'));
			return [first, second];
		});
		const query = {
			text: 'description',
			pageSize: 1,
			marketplaceIds: new Set([marketplaceRef.canonicalId]),
			marketplaceTypes: new Set([MarketplaceType.Copilot, MarketplaceType.Claude]),
		};
		const firstPage = await service.queryMarketplacePlugins(query, CancellationToken.None);
		const secondPage = await service.queryMarketplacePlugins({ ...query, cursor: firstPage.nextCursor }, CancellationToken.None);
		assert.deepStrictEqual({
			pages: [firstPage, secondPage].map(page => ({
				items: page.items.map(plugin => plugin.name),
				total: page.total,
				hasMore: !!page.nextCursor,
				errors: page.errors,
			})),
			calls,
			opaqueCursor: firstPage.nextCursor !== undefined && !Number.isSafeInteger(Number(firstPage.nextCursor)),
			requestedIds: [...fetch.firstCall.args[1]!],
		}, {
			pages: [
				{ items: ['first'], total: undefined, hasMore: true, errors: [{ marketplace: 'microsoft/plugins', message: 'Unavailable' }] },
				{ items: ['second'], total: undefined, hasMore: false, errors: [{ marketplace: 'microsoft/plugins', message: 'Unavailable' }] },
			],
			calls: 1,
			opaqueCursor: true,
			requestedIds: [marketplaceRef.canonicalId],
		});
	});

	test('invalidates query continuations when configured marketplaces change', async () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.PluginMarketplaces]: ['microsoft/plugins'],
			[ChatConfiguration.PluginsEnabled]: true,
		});
		const service = createService({ configurationService });
		sinon.stub(service, 'fetchMarketplacePlugins').resolves([makePlugin('first', 'first'), makePlugin('second', 'second')]);
		const query = {
			pageSize: 1,
			marketplaceIds: new Set([marketplaceRef.canonicalId]),
			marketplaceTypes: new Set([MarketplaceType.Copilot]),
		};
		const page = await service.queryMarketplacePlugins(query, CancellationToken.None);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([ChatConfiguration.PluginMarketplaces]),
			change: { keys: [ChatConfiguration.PluginMarketplaces], overrides: [] },
			affectsConfiguration: key => key === ChatConfiguration.PluginMarketplaces,
		} satisfies IConfigurationChangeEvent);
		await assert.rejects(service.queryMarketplacePlugins({ ...query, cursor: page.nextCursor }, CancellationToken.None), /invalid/);
	});

	test('query text treats dashes and spaces as equivalent separators', async () => {
		const service = createService();
		sinon.stub(service, 'fetchMarketplacePlugins').resolves([makePlugin('handy-commands', 'handy-commands'), makePlugin('other', 'other')]);
		const results: Record<string, string[]> = {};
		for (const text of ['handy commands', 'handy-commands', 'HANDY_commands', 'commands handy']) {
			const page = await service.queryMarketplacePlugins({
				text,
				pageSize: 10,
				marketplaceIds: new Set([marketplaceRef.canonicalId]),
				marketplaceTypes: new Set([MarketplaceType.Copilot]),
			}, CancellationToken.None);
			results[text] = page.items.map(plugin => plugin.name);
		}
		assert.deepStrictEqual(results, {
			'handy commands': ['handy-commands'],
			'handy-commands': ['handy-commands'],
			'HANDY_commands': ['handy-commands'],
			'commands handy': [],
		});
	});

	test('filters unsupported marketplace types before paging and totals', async () => {
		const service = createService();
		sinon.stub(service, 'fetchMarketplacePlugins').resolves([
			{ ...makePlugin('unsupported', 'unsupported'), marketplaceType: 'cursor' as MarketplaceType },
			makePlugin('supported', 'supported'),
		]);
		const page = await service.queryMarketplacePlugins({
			pageSize: 1,
			marketplaceIds: new Set([marketplaceRef.canonicalId]),
			marketplaceTypes: new Set([MarketplaceType.Copilot, MarketplaceType.OpenPlugin]),
		}, CancellationToken.None);
		assert.deepStrictEqual({
			items: page.items.map(plugin => plugin.name),
			total: page.total,
			nextCursor: page.nextCursor,
		}, {
			items: ['supported'],
			total: 1,
			nextCursor: undefined,
		});
	});

	test('addInstalledPlugin makes plugin appear in installedPlugins', () => {
		const service = createService();
		const uri = URI.file('/agent-plugins/github.com/microsoft/plugins/my-plugin');
		const plugin = makePlugin('my-plugin', 'my-plugin');

		service.addInstalledPlugin(uri, plugin);

		const installed = service.installedPlugins.get();
		assert.strictEqual(installed.length, 1);
		assert.strictEqual(installed[0].plugin.name, 'my-plugin');
	});

	test('does not fetch plugin marketplaces or check for updates until AI features are enabled', async () => {
		let runIdle: ((idle: IdleDeadline) => void) | undefined;
		store.add(installFakeRunWhenIdle((_target, runner) => {
			runIdle = runner;
			return Disposable.None;
		}));
		const configurationService = new TestConfigurationService({
			[ChatAIDisabledSettingId]: true,
			[ChatConfiguration.PluginsEnabled]: true,
			[ChatConfiguration.PluginMarketplaces]: ['https://example.com/team/plugins.git'],
		});
		const ensureRepository = sinon.stub().resolves(URI.file('/cache/plugins'));
		const fetchRepository = sinon.stub().resolves(false);
		const service = createService({ configurationService, pluginRepositoryService: { ensureRepository, fetchRepository } });
		service.addInstalledPlugin(URI.file('/agent-plugins/my-plugin'), makePlugin('my-plugin', 'my-plugin'));
		assert.ok(runIdle);
		runIdle({ didTimeout: false, timeRemaining: () => 50 });
		await service.fetchMarketplacePlugins(CancellationToken.None);
		await timeout(0);
		const checksWhileDisabled = fetchRepository.callCount;

		await setAIDisabled(configurationService, false);
		await timeout(0);
		assert.deepStrictEqual({ clonesWhileDisabled: ensureRepository.callCount, checksWhileDisabled, checksAfterEnable: fetchRepository.callCount }, {
			clonesWhileDisabled: 0, checksWhileDisabled: 0, checksAfterEnable: 1,
		});
	});

	test('retries the update check when installed plugins finish loading after AI is re-enabled', async () => {
		let runIdle: ((idle: IdleDeadline) => void) | undefined;
		store.add(installFakeRunWhenIdle((_target, runner) => {
			runIdle = runner;
			return Disposable.None;
		}));
		const metadata = new DeferredPromise<void>();
		const fileService = store.add(new class extends FileService {
			override async readFile(resource: URI) {
				if (basename(resource) === 'marketplace.json') {
					await metadata.p;
				}
				return super.readFile(resource);
			}
		}(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const home = URI.file('/agent-plugins');
		const repo = joinPath(home, 'repo');
		const marketplace = 'https://example.com/team/plugins.git';
		await fileService.writeFile(joinPath(home, 'installed.json'), VSBuffer.fromString(JSON.stringify({
			version: 1,
			installed: [{ pluginUri: joinPath(repo, 'demo').toString(), relativePath: 'repo/demo', marketplace, name: 'demo' }],
		})));
		await fileService.writeFile(joinPath(repo, 'marketplace.json'), VSBuffer.fromString(JSON.stringify({
			plugins: [{ name: 'demo', source: './demo' }],
		})));
		const configurationService = new TestConfigurationService({ [ChatAIDisabledSettingId]: true, [ChatConfiguration.PluginsEnabled]: true });
		const fetchRepository = sinon.stub().resolves(false);
		const service = createService({ configurationService, fileService, pluginRepositoryService: { getRepositoryUri: () => repo, fetchRepository } });
		assert.ok(runIdle);
		runIdle({ didTimeout: false, timeRemaining: () => 50 });
		await setAIDisabled(configurationService, false);
		await timeout(0);
		const checksBeforeHydration = fetchRepository.callCount;

		metadata.complete();
		await waitForState(service.installedPlugins, plugins => plugins.length === 1);
		await timeout(0);
		assert.deepStrictEqual({ checksBeforeHydration, checksAfterHydration: fetchRepository.callCount }, {
			checksBeforeHydration: 0, checksAfterHydration: 1,
		});
	});

	test('periodic update checking pauses while metered and resumes when unmetered', async () => {
		let runIdle: ((idle: IdleDeadline) => void) | undefined;
		store.add(installFakeRunWhenIdle((_target, runner) => {
			runIdle = runner;
			return Disposable.None;
		}));
		const meteredConnectionService = store.add(new TestMeteredConnectionService(true));
		let fetchCount = 0;
		const service = createService({
			meteredConnectionService,
			pluginRepositoryService: {
				fetchRepository: async () => {
					fetchCount++;
					return false;
				},
			},
		});
		service.addInstalledPlugin(
			URI.file('/agent-plugins/github.com/microsoft/plugins/my-plugin'),
			makePlugin('my-plugin', 'my-plugin'),
		);

		assert.ok(runIdle);
		runIdle({ didTimeout: false, timeRemaining: () => 50 });
		await timeout(0);
		assert.strictEqual(fetchCount, 0);

		meteredConnectionService.setIsConnectionMetered(false);
		await timeout(0);
		await timeout(0);
		assert.strictEqual(fetchCount, 1);
	});

	test('defers an overdue check until queued updates are acknowledged', async () => {
		const updateCheckInterval = 24 * 60 * 60 * 1000;
		const clock = sinon.useFakeTimers({ now: updateCheckInterval + 1, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		store.add(toDisposable(() => clock.restore()));
		let runIdle: ((idle: IdleDeadline) => void) | undefined;
		store.add(installFakeRunWhenIdle((_target, runner) => {
			runIdle = runner;
			return Disposable.None;
		}));
		const meteredConnectionService = store.add(new TestMeteredConnectionService(false));
		let fetchCount = 0;
		const service = createService({
			meteredConnectionService,
			pluginRepositoryService: {
				fetchRepository: async () => ++fetchCount === 1,
			},
		});
		service.addInstalledPlugin(
			URI.file('/agent-plugins/github.com/microsoft/plugins/my-plugin'),
			makePlugin('my-plugin', 'my-plugin'),
		);

		assert.ok(runIdle);
		runIdle({ didTimeout: false, timeRemaining: () => 50 });
		await clock.tickAsync(0);
		assert.deepStrictEqual({
			fetchCount,
			marketplacesWithUpdates: [...service.marketplacesWithUpdates.get()],
		}, {
			fetchCount: 1,
			marketplacesWithUpdates: [marketplaceRef.canonicalId],
		});

		meteredConnectionService.setIsConnectionMetered(true);
		await clock.tickAsync(updateCheckInterval);
		meteredConnectionService.setIsConnectionMetered(false);
		await clock.tickAsync(0);
		assert.strictEqual(fetchCount, 1);

		service.clearUpdatesAvailable(new Set([marketplaceRef.canonicalId]));
		await clock.tickAsync(0);
		assert.strictEqual(fetchCount, 2);
	});

	test('unmetering before startup idle does not start an update check', async () => {
		let runIdle: ((idle: IdleDeadline) => void) | undefined;
		store.add(installFakeRunWhenIdle((_target, runner) => {
			runIdle = runner;
			return Disposable.None;
		}));
		const meteredConnectionService = store.add(new TestMeteredConnectionService(true));
		let fetchCount = 0;
		const service = createService({
			meteredConnectionService,
			pluginRepositoryService: {
				fetchRepository: async () => {
					fetchCount++;
					return false;
				},
			},
		});
		service.addInstalledPlugin(
			URI.file('/agent-plugins/github.com/microsoft/plugins/my-plugin'),
			makePlugin('my-plugin', 'my-plugin'),
		);

		meteredConnectionService.setIsConnectionMetered(false);
		await timeout(0);
		await timeout(0);
		assert.strictEqual(fetchCount, 0);

		assert.ok(runIdle);
		runIdle({ didTimeout: false, timeRemaining: () => 50 });
		await timeout(0);
		await timeout(0);
		assert.strictEqual(fetchCount, 1);
	});

	test('cancelling a scheduled update check does not cause an unhandled rejection', async () => {
		let runIdle: ((idle: IdleDeadline) => void) | undefined;
		store.add(installFakeRunWhenIdle((_target, runner) => {
			runIdle = runner;
			return Disposable.None;
		}));
		const meteredConnectionService = store.add(new TestMeteredConnectionService(false));
		createService({ meteredConnectionService });
		const unhandledRejections: unknown[] = [];
		const onUnhandledRejection = (reason: unknown) => unhandledRejections.push(reason);
		const onBrowserUnhandledRejection = (event: PromiseRejectionEvent) => onUnhandledRejection(event.reason);
		if (isWeb) {
			globalThis.addEventListener('unhandledrejection', onBrowserUnhandledRejection);
		} else {
			process.on('unhandledRejection', onUnhandledRejection);
		}

		try {
			assert.ok(runIdle);
			runIdle({ didTimeout: false, timeRemaining: () => 50 });
			meteredConnectionService.setIsConnectionMetered(true);
			await timeout(0);

			assert.deepStrictEqual(unhandledRejections, []);
		} finally {
			if (isWeb) {
				globalThis.removeEventListener('unhandledrejection', onBrowserUnhandledRejection);
			} else {
				process.off('unhandledRejection', onUnhandledRejection);
			}
		}
	});

	test('unmetering while a check is in flight does not start a concurrent check', async () => {
		let runIdle: ((idle: IdleDeadline) => void) | undefined;
		store.add(installFakeRunWhenIdle((_target, runner) => {
			runIdle = runner;
			return Disposable.None;
		}));
		const meteredConnectionService = store.add(new TestMeteredConnectionService(false));
		const firstFetch = new DeferredPromise<boolean>();
		let activeFetches = 0;
		let maxActiveFetches = 0;
		let fetchCount = 0;
		const service = createService({
			meteredConnectionService,
			pluginRepositoryService: {
				fetchRepository: async () => {
					fetchCount++;
					activeFetches++;
					maxActiveFetches = Math.max(maxActiveFetches, activeFetches);
					try {
						return fetchCount === 1 ? await firstFetch.p : false;
					} finally {
						activeFetches--;
					}
				},
			},
		});
		service.addInstalledPlugin(
			URI.file('/agent-plugins/github.com/microsoft/plugins/my-plugin'),
			makePlugin('my-plugin', 'my-plugin'),
		);

		assert.ok(runIdle);
		runIdle({ didTimeout: false, timeRemaining: () => 50 });
		await timeout(0);
		meteredConnectionService.setIsConnectionMetered(true);
		meteredConnectionService.setIsConnectionMetered(false);
		await timeout(0);

		assert.deepStrictEqual({ fetchCount, maxActiveFetches }, { fetchCount: 1, maxActiveFetches: 1 });

		firstFetch.complete(false);
		await timeout(0);
		await timeout(0);

		assert.deepStrictEqual({ fetchCount, maxActiveFetches }, { fetchCount: 1, maxActiveFetches: 1 });
	});

	test('managed allowlist changes during a check queue one rerun without overlapping fetches', async () => {
		let runIdle: ((idle: IdleDeadline) => void) | undefined;
		store.add(installFakeRunWhenIdle((_target, runner) => {
			runIdle = runner;
			return Disposable.None;
		}));
		const skippedRef = parseMarketplaceReference('microsoft/skipped')!;
		const deferredRef = parseMarketplaceReference('microsoft/deferred')!;
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.PluginMarketplaces]: [skippedRef.canonicalId, deferredRef.canonicalId],
			[ChatConfiguration.PluginsEnabled]: true,
		});
		const managedSettingsService = store.add(new TestManagedSettingsService([{ source: 'github', repo: 'microsoft/deferred' }]));
		const firstFetch = new DeferredPromise<boolean>();
		const thirdFetch = new DeferredPromise<void>();
		const fetched: string[] = [];
		let activeFetches = 0;
		let maxActiveFetches = 0;
		const service = createService({
			configurationService,
			managedSettingsService,
			pluginRepositoryService: {
				fetchRepository: async reference => {
					fetched.push(reference.canonicalId);
					activeFetches++;
					maxActiveFetches = Math.max(maxActiveFetches, activeFetches);
					if (fetched.length === 3) {
						thirdFetch.complete();
					}
					try {
						return fetched.length === 1 ? await firstFetch.p : false;
					} finally {
						activeFetches--;
					}
				},
			},
		});
		service.addInstalledPlugin(
			URI.file('/agent-plugins/github.com/microsoft/skipped/plugin'),
			makePlugin('skipped', 'plugin', skippedRef),
		);
		service.addInstalledPlugin(
			URI.file('/agent-plugins/github.com/microsoft/deferred/plugin'),
			makePlugin('deferred', 'plugin', deferredRef),
		);

		assert.ok(runIdle);
		runIdle({ didTimeout: false, timeRemaining: () => 50 });
		await timeout(0);
		assert.deepStrictEqual(fetched, [deferredRef.canonicalId]);

		managedSettingsService.setAllowlist([
			{ source: 'github', repo: 'microsoft/skipped' },
			{ source: 'github', repo: 'microsoft/deferred' },
		]);
		await timeout(0);
		assert.deepStrictEqual({ fetched, maxActiveFetches }, { fetched: [deferredRef.canonicalId], maxActiveFetches: 1 });

		firstFetch.complete(false);
		// The queued rerun fetches the newly allowed marketplace, then the deferred one again.
		await thirdFetch.p;

		assert.deepStrictEqual({
			fetched,
			maxActiveFetches,
		}, {
			fetched: [deferredRef.canonicalId, skippedRef.canonicalId, deferredRef.canonicalId],
			maxActiveFetches: 1,
		});
	});

	test('removeInstalledPlugin removes plugin from installedPlugins and metadata', () => {
		const service = createService();
		const uri = URI.file('/agent-plugins/github.com/microsoft/plugins/my-plugin');
		const plugin = makePlugin('my-plugin', 'my-plugin');

		service.addInstalledPlugin(uri, plugin);
		assert.strictEqual(service.installedPlugins.get().length, 1);

		const removed = service.removeInstalledPlugin(uri);
		const missing = service.removeInstalledPlugin(uri);
		assert.deepStrictEqual({
			removed,
			missing,
			installed: service.installedPlugins.get().length,
			metadata: service.getMarketplacePluginMetadata(uri),
		}, {
			removed: true,
			missing: false,
			installed: 0,
			metadata: undefined,
		});
	});

	test('addInstalledPlugin updates metadata for existing entry', () => {
		const service = createService();
		const uri = URI.file('/agent-plugins/github.com/microsoft/plugins/my-plugin');
		const v1 = makePlugin('my-plugin', 'my-plugin');
		const v2 = { ...v1, version: '2.0.0', description: 'updated' };

		service.addInstalledPlugin(uri, v1);
		service.addInstalledPlugin(uri, v2);

		const installed = service.installedPlugins.get();
		assert.strictEqual(installed.length, 1);
		assert.strictEqual(installed[0].plugin.version, '2.0.0');
		assert.strictEqual(installed[0].plugin.description, 'updated');
	});

	test('getMarketplacePluginMetadata finds metadata for child URI', () => {
		const service = createService();
		const uri = URI.file('/agent-plugins/github.com/microsoft/plugins');
		const plugin = makePlugin('my-plugin', 'my-plugin');

		service.addInstalledPlugin(uri, plugin);

		const childUri = URI.file('/agent-plugins/github.com/microsoft/plugins/subdir/file.ts');
		const result = service.getMarketplacePluginMetadata(childUri);
		assert.strictEqual(result?.name, 'my-plugin');
	});

	test('multiple plugins can be installed independently', () => {
		const service = createService();
		const uri1 = URI.file('/agent-plugins/github.com/microsoft/plugins/plugin-a');
		const uri2 = URI.file('/agent-plugins/github.com/microsoft/plugins/plugin-b');
		const pluginA = makePlugin('plugin-a', 'plugin-a');
		const pluginB = makePlugin('plugin-b', 'plugin-b');

		service.addInstalledPlugin(uri1, pluginA);
		service.addInstalledPlugin(uri2, pluginB);

		assert.strictEqual(service.installedPlugins.get().length, 2);

		service.removeInstalledPlugin(uri1);
		const remaining = service.installedPlugins.get();
		assert.strictEqual(remaining.length, 1);
		assert.strictEqual(remaining[0].plugin.name, 'plugin-b');
	});
});

suite('PluginMarketplaceService - hydration after restart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const CACHE_ROOT = URI.file('/agent-plugins');

	class TestFileService {
		readonly files = new Map<string, string>();
		readonly folders = new Set<string>();
		private readonly _onDidWriteFile = new Emitter<void>();

		async exists(resource: URI): Promise<boolean> {
			const key = resource.toString();
			return this.files.has(key) || this.folders.has(key);
		}

		async readFile(resource: URI): Promise<{ value: VSBuffer }> {
			const key = resource.toString();
			const value = this.files.get(key);
			if (value === undefined) {
				throw new Error(`Missing file: ${key}`);
			}
			return { value: VSBuffer.fromString(value) };
		}

		async writeFile(resource: URI, content: VSBuffer): Promise<unknown> {
			this.files.set(resource.toString(), content.toString());
			this._onDidWriteFile.fire();
			return {};
		}

		async createFolder(resource: URI): Promise<unknown> {
			this.folders.add(resource.toString());
			return {};
		}

		createWatcher(): IFileSystemWatcher {
			return { onDidChange: Event.None, dispose: () => { } };
		}

		setFile(resource: URI, content: string): void {
			this.files.set(resource.toString(), content);
		}

		/** Resolves once the content of `resource` satisfies `predicate`, checking it again after each write. */
		async whenFile(resource: URI, predicate: (content: string | undefined) => boolean): Promise<void> {
			const matches = () => predicate(this.files.get(resource.toString()));
			if (!matches()) {
				await Event.toPromise(Event.filter(this._onDidWriteFile.event, matches));
			}
		}
	}

	function createPluginRepositoryStub(cacheRoot: URI = CACHE_ROOT): IAgentPluginRepositoryService {
		const getRepositoryUri = (marketplace: IMarketplaceReference) => URI.joinPath(cacheRoot, ...marketplace.cacheSegments);
		const getPluginSourceInstallUri = (descriptor: IPluginSourceDescriptor) => {
			if (descriptor.kind === PluginSourceKind.GitHub) {
				const [owner, repo] = descriptor.repo.split('/');
				const base = URI.joinPath(cacheRoot, 'github.com', owner, repo);
				return descriptor.path ? URI.joinPath(base, descriptor.path) : base;
			}
			if (descriptor.kind === PluginSourceKind.RelativePath) {
				// Tests using this stub only exercise non-relative descriptors via this entry point.
				throw new Error('RelativePath should not reach getPluginSourceInstallUri in hydration tests');
			}
			throw new Error(`Unhandled source kind in test stub: ${descriptor.kind}`);
		};
		return {
			agentPluginsHome: cacheRoot,
			getRepositoryUri,
			getPluginInstallUri: (plugin: IMarketplacePlugin) => {
				if (plugin.sourceDescriptor.kind !== PluginSourceKind.RelativePath) {
					return getPluginSourceInstallUri(plugin.sourceDescriptor);
				}
				const repoDir = getRepositoryUri(plugin.marketplaceReference);
				return plugin.source ? URI.joinPath(repoDir, plugin.source) : repoDir;
			},
			getPluginSourceInstallUri,
		} as unknown as IAgentPluginRepositoryService;
	}

	function makeAzurePlugin(marketplaceReference: IMarketplaceReference): IMarketplacePlugin {
		return {
			name: 'azure',
			description: 'Microsoft Azure MCP Server and skills',
			version: '1.0.0',
			source: '',
			sourceDescriptor: { kind: PluginSourceKind.GitHub, repo: 'microsoft/azure-skills', path: '.github/plugins/azure-skills' },
			marketplace: marketplaceReference.displayLabel,
			marketplaceReference,
			marketplaceType: MarketplaceType.Copilot,
		};
	}

	function storeMarketplaceCache(storageService: InMemoryStorageService, marketplaceReference: IMarketplaceReference, plugin: IMarketplacePlugin, key = 'chat.plugins.marketplaces.githubCache.v2'): void {
		storageService.store(key, JSON.stringify({
			[marketplaceReference.canonicalId]: {
				plugins: [plugin],
				expiresAt: Date.now() + 60_000,
				referenceRawValue: marketplaceReference.rawValue,
			},
		}), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	function createPersistedService(fileService: TestFileService | IFileService, storageService: IStorageService, cacheRoot: URI = CACHE_ROOT): PluginMarketplaceService {
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService({
			[ChatConfiguration.PluginMarketplaces]: ['github/awesome-copilot#marketplace'],
			[ChatConfiguration.PluginsEnabled]: true,
		}));
		instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') });
		instantiationService.stub(IFileService, fileService as unknown as IFileService);
		instantiationService.stub(IAgentPluginRepositoryService, createPluginRepositoryStub(cacheRoot));
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IWorkbenchGitHubService, {});
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(IWorkspacePluginSettingsService, {
			extraMarketplaces: observableValue('test.extraMarketplaces', []),
			enabledPlugins: observableValue('test.enabledPlugins', new Map()),
		});
		instantiationService.stub(IWorkspaceTrustManagementService, {
			isWorkspaceTrusted: () => true,
			onDidChangeTrust: Event.None,
		});
		instantiationService.stub(IExtensionsWorkbenchService, { getAutoUpdateValue: () => 'on' });
		stubMarketplaceServices(instantiationService);
		instantiationService.stub(IAgentPluginEnablementService, store.add(new AgentPluginEnablementService(storageService, new TestUserDataProfileService())));
		return store.add(instantiationService.createInstance(PluginMarketplaceService));
	}

	test('refreshes marketplace catalogs cached before source validation', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const reference = parseMarketplaceReference('owner/catalog')!;
		storeMarketplaceCache(storageService, reference, {
			...makeAzurePlugin(reference),
			name: 'unsafe',
			sourceDescriptor: { kind: PluginSourceKind.GitHub, repo: 'owner/..' },
		}, 'chat.plugins.marketplaces.githubCache.v1');
		let requests = 0;
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService({
			[ChatConfiguration.PluginMarketplaces]: [reference.rawValue],
			[ChatConfiguration.PluginsEnabled]: true,
		}));
		instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') });
		instantiationService.stub(IFileService, new TestFileService() as unknown as IFileService);
		instantiationService.stub(IAgentPluginRepositoryService, createPluginRepositoryStub());
		instantiationService.stub(ILogService, new NullLogService());
		stubGitHubService(instantiationService, store, async input => {
			if (String(input).includes('/commits/')) {
				return new Response('a'.repeat(40));
			}
			requests++;
			return new Response(JSON.stringify({
				plugins: [
					{ name: 'unsafe', source: { source: 'github', repo: 'owner/..' } },
					{ name: 'safe', source: { source: 'github', repo: 'owner/plugin' } },
				],
			}));
		});
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(IWorkspacePluginSettingsService, {
			extraMarketplaces: observableValue('test.extraMarketplaces', []),
			enabledPlugins: observableValue('test.enabledPlugins', new Map()),
		});
		instantiationService.stub(IWorkspaceTrustManagementService, {
			isWorkspaceTrusted: () => true,
			onDidChangeTrust: Event.None,
		});
		instantiationService.stub(IExtensionsWorkbenchService, { getAutoUpdateValue: () => 'off' });
		stubMarketplaceServices(instantiationService);
		const service = store.add(instantiationService.createInstance(PluginMarketplaceService));
		const plugins = await service.fetchMarketplacePlugins(CancellationToken.None);
		assert.deepStrictEqual({ requests, plugins: plugins.map(plugin => plugin.name) }, { requests: 1, plugins: ['safe'] });
	});

	test('hydrates a github-sourced plugin from installed.json name and marketplace cache after restart', async () => {
		// Simulates: user installs the "azure" plugin from the
		// "github/awesome-copilot#marketplace" marketplace (fetched via HTTP, never
		// cloned). After restart, installed.json contains only the durable
		// identity for that plugin; the full descriptor is recovered from
		// marketplace data cached from the prior fetch.

		const storageService = store.add(new InMemoryStorageService());
		const fileService = new TestFileService();

		const awesomeCopilot = parseMarketplaceReference('github/awesome-copilot#marketplace')!;
		const azurePlugin = makeAzurePlugin(awesomeCopilot);
		storeMarketplaceCache(storageService, awesomeCopilot, azurePlugin);
		const azurePluginUri = URI.joinPath(CACHE_ROOT, 'github.com', 'microsoft', 'azure-skills', '.github', 'plugins', 'azure-skills');

		const installedJson = URI.joinPath(CACHE_ROOT, 'installed.json');
		fileService.setFile(installedJson, JSON.stringify({
			version: 1,
			installed: [{
				pluginUri: azurePluginUri.toString(),
				marketplace: awesomeCopilot.rawValue,
				name: 'azure',
			}],
		}));

		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService({
			[ChatConfiguration.PluginMarketplaces]: ['github/awesome-copilot#marketplace'],
			[ChatConfiguration.PluginsEnabled]: true,
		}));
		instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') } as Partial<IEnvironmentService> as IEnvironmentService);
		instantiationService.stub(IFileService, fileService as unknown as IFileService);
		instantiationService.stub(IAgentPluginRepositoryService, createPluginRepositoryStub());
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IWorkbenchGitHubService, {});
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(IWorkspacePluginSettingsService, {
			extraMarketplaces: observableValue('test.extraMarketplaces', []),
			enabledPlugins: observableValue('test.enabledPlugins', new Map()),
		} as Partial<IWorkspacePluginSettingsService> as IWorkspacePluginSettingsService);
		instantiationService.stub(IWorkspaceTrustManagementService, {
			isWorkspaceTrusted: () => true,
			onDidChangeTrust: Event.None,
		} as Partial<IWorkspaceTrustManagementService> as IWorkspaceTrustManagementService);
		instantiationService.stub(IExtensionsWorkbenchService, {
			getAutoUpdateValue: () => 'on',
		} as Partial<IExtensionsWorkbenchService> as IExtensionsWorkbenchService);
		stubMarketplaceServices(instantiationService);

		const service = store.add(instantiationService.createInstance(PluginMarketplaceService));

		// FileBackedInstalledPluginsStore initialises asynchronously.
		await waitForState(service.installedPlugins, plugins => plugins.length === 1);

		const installed = service.installedPlugins.get();
		assert.strictEqual(installed.length, 1, 'azure plugin should be hydrated from marketplace data');
		assert.strictEqual(installed[0].plugin.name, 'azure');
		assert.strictEqual(installed[0].plugin.sourceDescriptor.kind, PluginSourceKind.GitHub);
		assert.strictEqual(installed[0].plugin.marketplaceReference.canonicalId, awesomeCopilot.canonicalId);
	});

	test('hydrates a single-plugin GitHub repo installed from source after restart', async () => {
		// Simulates: user runs "Install from Source" on a repository that
		// contains a single plugin manifest and no marketplace.json (e.g.
		// microsoft/vscode-corpus). There is no marketplace index to look the
		// plugin up in, so the descriptor must be recovered from the manifest
		// in the recorded install directory.
		//
		// A `#ref` reference is used so the recorded clone directory and the
		// marketplace directory derived from the reference differ: the clone
		// lands in `github.com/microsoft/vscode-corpus` (the source descriptor
		// carries no ref) while the reference derives a `ref_main` suffix.
		// Only reading the manifest from the recorded `pluginUri` finds it.
		const storageService = store.add(new InMemoryStorageService());
		const fileService = new TestFileService();

		const corpus = parseMarketplaceReference('microsoft/vscode-corpus#main')!;
		const pluginUri = URI.joinPath(CACHE_ROOT, 'github.com', 'microsoft', 'vscode-corpus');
		const marketplaceUri = URI.joinPath(CACHE_ROOT, ...corpus.cacheSegments);
		assert.notStrictEqual(marketplaceUri.toString(), pluginUri.toString(), 'test requires the two directories to differ');
		fileService.setFile(URI.joinPath(pluginUri, '.plugin', 'plugin.json'), JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA,
			name: 'vscode-corpus',
			version: '1.0.0',
		}));

		const installedJson = URI.joinPath(CACHE_ROOT, 'installed.json');
		fileService.setFile(installedJson, JSON.stringify({
			version: 1,
			installed: [{
				pluginUri: pluginUri.toString(),
				marketplace: corpus.rawValue,
				name: 'vscode-corpus',
			}],
		}));

		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService({
			[ChatConfiguration.PluginsEnabled]: true,
		}));
		instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') } as Partial<IEnvironmentService> as IEnvironmentService);
		instantiationService.stub(IFileService, fileService as unknown as IFileService);
		instantiationService.stub(IAgentPluginRepositoryService, {
			...createPluginRepositoryStub(),
			ensureRepository: async () => marketplaceUri,
		} as unknown as IAgentPluginRepositoryService);
		instantiationService.stub(ILogService, new NullLogService());
		stubGitHubService(instantiationService, store, async () => new Response('', { status: 404 }));
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(IWorkspacePluginSettingsService, {
			extraMarketplaces: observableValue('test.extraMarketplaces', []),
			enabledPlugins: observableValue('test.enabledPlugins', new Map()),
		} as Partial<IWorkspacePluginSettingsService> as IWorkspacePluginSettingsService);
		instantiationService.stub(IWorkspaceTrustManagementService, {
			isWorkspaceTrusted: () => true,
			onDidChangeTrust: Event.None,
		} as Partial<IWorkspaceTrustManagementService> as IWorkspaceTrustManagementService);
		instantiationService.stub(IExtensionsWorkbenchService, {
			getAutoUpdateValue: () => 'on',
		} as Partial<IExtensionsWorkbenchService> as IExtensionsWorkbenchService);
		stubMarketplaceServices(instantiationService);

		const service = store.add(instantiationService.createInstance(PluginMarketplaceService));
		await waitForState(service.installedPlugins, plugins => plugins.length === 1);

		assert.strictEqual(service.installedPlugins.get().length, 1, 'single-plugin repo should survive a restart');
		assert.strictEqual(service.installedPlugins.get()[0].plugin.name, 'vscode-corpus');
	});

	test('does not hydrate an installed plugin using an archive descriptor', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const fileService = new TestFileService();
		const reference = parseMarketplaceReference('github/awesome-copilot#marketplace')!;
		const plugin = makeAzurePlugin(reference);
		storeMarketplaceCache(storageService, reference, { ...plugin, sourceDescriptor: { kind: PluginSourceKind.Archive } });
		fileService.setFile(URI.joinPath(CACHE_ROOT, 'installed.json'), JSON.stringify({
			version: 1,
			installed: [{
				pluginUri: URI.joinPath(CACHE_ROOT, 'github.com', 'microsoft', 'azure-skills', '.github', 'plugins', 'azure-skills').toString(),
				marketplace: reference.rawValue,
				name: plugin.name,
			}],
		}));

		const service = createPersistedService(fileService, storageService);
		await timeout(100);

		assert.deepStrictEqual(service.installedPlugins.get(), []);
	});

	test('loads installed skills after restart when the sole marketplace entry switches to an archive', async () => {
		const storageService = store.add(new InMemoryStorageService());
		const logService = new NullLogService();
		const fileService = store.add(new FileService(logService));
		store.add(fileService.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const reference = parseMarketplaceReference('github/awesome-copilot#marketplace')!;
		const pluginUri = URI.joinPath(CACHE_ROOT, 'github.com', 'github', 'awesome-copilot');
		await fileService.writeFile(URI.joinPath(pluginUri, 'plugin.json'), VSBuffer.fromString(JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA,
			name: 'demo',
			version: '1.0.0',
		})));
		await fileService.writeFile(URI.joinPath(pluginUri, 'skills', 'demo-skill', 'SKILL.md'), VSBuffer.fromString('---\nname: demo-skill\ndescription: Demo skill\n---\nDemo instructions.'));
		await fileService.writeFile(URI.joinPath(CACHE_ROOT, 'installed.json'), VSBuffer.fromString(JSON.stringify({
			version: 1,
			installed: [{ pluginUri: pluginUri.toString(), marketplace: reference.rawValue, name: 'demo' }],
		})));
		storeMarketplaceCache(storageService, reference, {
			...makeAzurePlugin(reference),
			name: 'demo',
			version: '2.0.0',
			sourceDescriptor: { kind: PluginSourceKind.Archive },
		});

		const marketplace = createPersistedService(fileService, storageService);
		const discovery = store.add(new MarketplaceAgentPluginDiscovery(
			marketplace,
			new class extends mock<IPluginInstallService>() { }(),
			createPluginRepositoryStub(),
			fileService,
			new class extends mock<IPathService>() {
				override userHome(options: { preferLocal: true }): URI;
				override userHome(options?: { preferLocal: boolean }): Promise<URI>;
				override userHome(options?: { preferLocal: boolean }): URI | Promise<URI> {
					const home = URI.file('/home');
					return options?.preferLocal ? home : Promise.resolve(home);
				}
				override async getOperatingSystem(): Promise<undefined> { return undefined; }
			}(),
			logService,
			new TestContextService(),
		));
		discovery.start({
			readEnabled: () => ContributionEnablementState.EnabledProfile,
			readProfileEnabled: () => true,
			setEnabled: () => { },
			remove: () => { },
		});
		const [plugin] = (await waitForState(discovery.plugins, plugins => plugins?.length === 1))!;
		const skills = await waitForState(plugin.skills, skills => skills.length === 1);

		assert.deepStrictEqual({
			uri: plugin.uri.toString(),
			source: plugin.fromMarketplace?.sourceDescriptor,
			version: plugin.fromMarketplace?.version,
			skills: skills.map(skill => skill.name),
		}, {
			uri: pluginUri.toString(),
			source: { kind: PluginSourceKind.GitHub, repo: 'github/awesome-copilot', ref: 'marketplace' },
			version: '1.0.0',
			skills: ['demo-skill'],
		});
	});

	test('does not reclassify a marketplace plugin that the marketplace no longer lists', async () => {
		// A plugin renamed or removed in its marketplace must stay unhydrated.
		// Marketplace plugin directories usually carry a manifest too, so
		// falling back to it would rebuild the entry as a direct source rooted
		// at the marketplace repository and send later updates to the wrong
		// repository and path.
		const storageService = store.add(new InMemoryStorageService());
		const fileService = new TestFileService();

		const awesomeCopilot = parseMarketplaceReference('github/awesome-copilot#marketplace')!;
		storeMarketplaceCache(storageService, awesomeCopilot, makeAzurePlugin(awesomeCopilot));

		const azurePluginUri = URI.joinPath(CACHE_ROOT, 'github.com', 'microsoft', 'azure-skills', '.github', 'plugins', 'azure-skills');
		fileService.setFile(URI.joinPath(azurePluginUri, '.plugin', 'plugin.json'), JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA,
			name: 'azure-renamed',
			version: '1.0.0',
		}));

		const installedJson = URI.joinPath(CACHE_ROOT, 'installed.json');
		fileService.setFile(installedJson, JSON.stringify({
			version: 1,
			installed: [{
				pluginUri: azurePluginUri.toString(),
				marketplace: awesomeCopilot.rawValue,
				name: 'azure-renamed',
			}],
		}));

		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService({
			[ChatConfiguration.PluginMarketplaces]: ['github/awesome-copilot#marketplace'],
			[ChatConfiguration.PluginsEnabled]: true,
		}));
		instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') } as Partial<IEnvironmentService> as IEnvironmentService);
		instantiationService.stub(IFileService, fileService as unknown as IFileService);
		instantiationService.stub(IAgentPluginRepositoryService, createPluginRepositoryStub());
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IWorkbenchGitHubService, {});
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(IWorkspacePluginSettingsService, {
			extraMarketplaces: observableValue('test.extraMarketplaces', []),
			enabledPlugins: observableValue('test.enabledPlugins', new Map()),
		} as Partial<IWorkspacePluginSettingsService> as IWorkspacePluginSettingsService);
		instantiationService.stub(IWorkspaceTrustManagementService, {
			isWorkspaceTrusted: () => true,
			onDidChangeTrust: Event.None,
		} as Partial<IWorkspaceTrustManagementService> as IWorkspaceTrustManagementService);
		instantiationService.stub(IExtensionsWorkbenchService, {
			getAutoUpdateValue: () => 'on',
		} as Partial<IExtensionsWorkbenchService> as IExtensionsWorkbenchService);
		stubMarketplaceServices(instantiationService);

		const service = store.add(instantiationService.createInstance(PluginMarketplaceService));
		await timeout(100);

		assert.deepStrictEqual(service.installedPlugins.get(), []);
	});

	test('persists plugin name and relative path so a plugin survives relocation', async () => {
		// First service writes installed.json, second service (sharing the
		// same file system + storage) reads it back and must reconstruct
		// the plugin from its stored name plus marketplace data.
		const storageService = store.add(new InMemoryStorageService());
		const fileService = new TestFileService();

		const awesomeCopilot = parseMarketplaceReference('github/awesome-copilot#marketplace')!;
		const azurePluginUri = URI.joinPath(CACHE_ROOT, 'github.com', 'microsoft', 'azure-skills', '.github', 'plugins', 'azure-skills');
		const azurePlugin = makeAzurePlugin(awesomeCopilot);
		storeMarketplaceCache(storageService, awesomeCopilot, azurePlugin);

		// First session: install the plugin.
		const first = createPersistedService(fileService, storageService);
		// Wait for FileBackedInstalledPluginsStore to finish initialisation
		// so that subsequent writes are flushed to the file service.
		await timeout(20);
		first.addInstalledPlugin(azurePluginUri, azurePlugin);
		// Wait for the throttled write to land.
		await timeout(200);

		const installedJson = URI.joinPath(CACHE_ROOT, 'installed.json');
		const persisted = JSON.parse(fileService.files.get(installedJson.toString())!);
		assert.strictEqual(persisted.installed.length, 1);
		assert.deepStrictEqual(persisted.installed[0], {
			pluginUri: azurePluginUri.toString(),
			relativePath: 'github.com/microsoft/azure-skills/.github/plugins/azure-skills',
			marketplace: awesomeCopilot.rawValue,
			name: 'azure',
		});

		const relocatedHome = URI.file('/relocated/data/agent-plugins');
		fileService.setFile(URI.joinPath(relocatedHome, 'installed.json'), fileService.files.get(installedJson.toString())!);
		const second = createPersistedService(fileService, storageService, relocatedHome);
		await waitForState(second.installedPlugins, plugins => plugins.length === 1);
		const installed = second.installedPlugins.get();
		assert.strictEqual(installed.length, 1);
		assert.strictEqual(installed[0].plugin.name, 'azure');
		assert.strictEqual(installed[0].plugin.sourceDescriptor.kind, PluginSourceKind.GitHub);
		assert.strictEqual(installed[0].pluginUri.toString(), URI.joinPath(relocatedHome, persisted.installed[0].relativePath).toString());
	});

	for (const state of [ContributionEnablementState.DisabledProfile, ContributionEnablementState.DisabledWorkspace]) {
		for (const hasStableIdentity of [true, false]) {
			test(`preserves target enablement when a stale move commits again (${state}, stable identity: ${hasStableIdentity})`, async () => {
				const profiles = [store.add(new InMemoryStorageService()), store.add(new InMemoryStorageService())];
				const fileService = new TestFileService();
				const marketplace = parseMarketplaceReference('github/awesome-copilot#marketplace')!;
				const plugin = makeAzurePlugin(marketplace);
				const previousUri = URI.joinPath(CACHE_ROOT, 'previous-revision');
				const targetUri = URI.joinPath(CACHE_ROOT, 'target-revision');
				const identity = hasStableIdentity ? URI.file('/original/data/agent-plugins/plugin') : targetUri;
				const installedJson = URI.joinPath(CACHE_ROOT, 'installed.json');
				for (const profile of profiles) {
					storeMarketplaceCache(profile, marketplace, plugin);
					const enablement = store.add(new AgentPluginEnablementService(profile, new TestUserDataProfileService()));
					enablement.setEnabled(identity.toString(), state);
					if (hasStableIdentity) {
						enablement.copyEnablement(identity, targetUri);
					}
				}
				fileService.setFile(installedJson, JSON.stringify({
					version: 1,
					installed: [{
						pluginUri: hasStableIdentity ? previousUri.toString() : targetUri.toString(),
						relativePath: hasStableIdentity ? 'previous-revision' : 'target-revision',
						...(hasStableIdentity ? { enablementUri: identity.toString() } : {}),
						marketplace: marketplace.rawValue,
						name: plugin.name,
					}],
				}));
				const first = createPersistedService(fileService, profiles[0]);
				await waitForState(first.installedPlugins, plugins => plugins.length === 1);
				if (hasStableIdentity) {
					first.addInstalledPlugin(targetUri, plugin, previousUri);
					first.removeInstalledPlugin(previousUri);
				}
				first.addInstalledPlugin(targetUri, plugin, previousUri);
				first.removeInstalledPlugin(previousUri);
				await fileService.whenFile(installedJson, content => !!content?.includes('"enablementUri"') && content.includes(targetUri.toString()));
				first.dispose();

				const second = createPersistedService(fileService, profiles[1]);
				await waitForState(second.installedPlugins, plugins => plugins.length === 1);
				const enablement = store.add(new AgentPluginEnablementService(profiles[1], new TestUserDataProfileService()));
				assert.deepStrictEqual({
					file: JSON.parse(fileService.files.get(installedJson.toString())!),
					state: enablement.readEnabled(targetUri.toString()),
				}, {
					file: {
						version: 1,
						installed: [{
							pluginUri: targetUri.toString(),
							relativePath: 'target-revision',
							enablementUri: identity.toString(),
							marketplace: marketplace.rawValue,
							name: plugin.name,
						}],
					},
					state,
				});
			});
		}

		for (const previouslyRelocated of [false, true]) {
			test(`preserves another profile's enablement when an installation moves (${state}, relocated: ${previouslyRelocated})`, async () => {
				const profiles = [store.add(new InMemoryStorageService()), store.add(new InMemoryStorageService())];
				const fileService = new TestFileService();
				const marketplace = parseMarketplaceReference('github/awesome-copilot#marketplace')!;
				const plugin = makeAzurePlugin(marketplace);
				const previousUri = URI.joinPath(CACHE_ROOT, 'old-revision');
				const intermediateUri = URI.joinPath(CACHE_ROOT, 'intermediate-revision');
				const pluginUri = URI.joinPath(CACHE_ROOT, 'new-revision');
				const identity = previouslyRelocated ? URI.file('/original/data/agent-plugins/old-revision') : previousUri;
				const installedJson = URI.joinPath(CACHE_ROOT, 'installed.json');
				for (const profile of profiles) {
					storeMarketplaceCache(profile, marketplace, plugin);
					store.add(new AgentPluginEnablementService(profile, new TestUserDataProfileService())).setEnabled(identity.toString(), state);
				}
				fileService.setFile(installedJson, JSON.stringify({
					version: 1,
					installed: [{
						pluginUri: previousUri.toString(),
						relativePath: 'old-revision',
						...(previouslyRelocated ? { enablementUri: identity.toString() } : {}),
						marketplace: marketplace.rawValue,
						name: plugin.name,
					}],
				}));
				const first = createPersistedService(fileService, profiles[0]);
				await waitForState(first.installedPlugins, plugins => plugins.length === 1);
				first.addInstalledPlugin(intermediateUri, plugin, previousUri);
				first.removeInstalledPlugin(previousUri);
				first.addInstalledPlugin(pluginUri, plugin, intermediateUri);
				first.removeInstalledPlugin(intermediateUri);
				first.addInstalledPlugin(pluginUri, plugin);
				await fileService.whenFile(installedJson, content => !!content?.includes(pluginUri.toString()));
				first.dispose();

				const second = createPersistedService(fileService, profiles[1]);
				await waitForState(second.installedPlugins, plugins => plugins.length === 1);
				const enablement = store.add(new AgentPluginEnablementService(profiles[1], new TestUserDataProfileService()));
				assert.deepStrictEqual({
					file: JSON.parse(fileService.files.get(installedJson.toString())!),
					installed: second.installedPlugins.get().map(entry => entry.pluginUri.toString()),
					state: enablement.readEnabled(pluginUri.toString()),
				}, {
					file: {
						version: 1,
						installed: [{
							pluginUri: pluginUri.toString(),
							relativePath: 'new-revision',
							enablementUri: identity.toString(),
							marketplace: marketplace.rawValue,
							name: plugin.name,
						}],
					},
					installed: [pluginUri.toString()],
					state,
				});
			});
		}
	}
});

suite('plugin repository provenance', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('normalizes only canonical HTTPS GitHub repositories', () => {
		assert.deepStrictEqual({
			shorthand: getGitHubRepositoryUri('octocat/plugin')?.toString(),
			https: getGitHubRepositoryUri('https://github.com/octocat/plugin.git')?.toString(),
			scpGitHub: getGitHubRepositoryUri('git@github.com:octocat/plugin.git')?.toString(),
			scpGitLab: getGitHubRepositoryUri('git@gitlab.com:octocat/plugin.git')?.toString(),
			malformed: getGitHubRepositoryUri('https ://github.com/octocat/plugin.git')?.toString(),
			query: getGitHubRepositoryUri('https://github.com/octocat/plugin?ref=main')?.toString(),
			extraPath: getGitHubRepositoryUri('https://github.com/octocat/plugin/tree/main')?.toString(),
		}, {
			shorthand: 'https://github.com/octocat/plugin',
			https: 'https://github.com/octocat/plugin',
			scpGitHub: undefined,
			scpGitLab: undefined,
			malformed: undefined,
			query: undefined,
			extraPath: undefined,
		});
	});

	test('uses the marketplace repository only for relative-path sources', () => {
		const marketplaceReference = parseMarketplaceReference('octocat/marketplace')!;
		const repositoryFor = (sourceDescriptor: IPluginSourceDescriptor) => getMarketplacePluginRepositoryUri({
			sourceDescriptor,
			marketplaceReference,
		})?.toString();

		assert.deepStrictEqual({
			relativePath: repositoryFor({ kind: PluginSourceKind.RelativePath, path: 'plugins/example' }),
			gitHub: repositoryFor({ kind: PluginSourceKind.GitHub, repo: 'octocat/plugin' }),
			gitUrl: repositoryFor({ kind: PluginSourceKind.GitUrl, url: 'https://github.com/octocat/monorepo.git' }),
			scpGitUrl: repositoryFor({ kind: PluginSourceKind.GitUrl, url: 'git@github.com:octocat/monorepo.git' }),
			npm: repositoryFor({ kind: PluginSourceKind.Npm, package: '@octocat/plugin' }),
			pip: repositoryFor({ kind: PluginSourceKind.Pip, package: 'octocat-plugin' }),
		}, {
			relativePath: 'https://github.com/octocat/marketplace',
			gitHub: 'https://github.com/octocat/plugin',
			gitUrl: 'https://github.com/octocat/monorepo',
			scpGitUrl: undefined,
			npm: undefined,
			pip: undefined,
		});
	});
});

suite('parsePluginSource', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const logContext = {
		pluginName: 'test',
		logService: new NullLogService(),
		logPrefix: '[test]',
	};

	for (const [name, source] of [
		['GitHub parent', { source: 'github', repo: 'owner/..' }],
		['GitHub current directory', { source: 'github', repo: './repo' }],
		['Git URL parent', { source: 'url', url: 'https://example.com/a/../b.git' }],
		['encoded Git URL parent', { source: 'url', url: 'https://example.com/a/%2e%2e/b.git' }],
		['Git URL suffix', { source: 'url', url: 'https://example.com/...git' }],
		['SCP parent', { source: 'url', url: 'git@example.com:a/../../b.git' }],
		['git-subdir parent', { source: 'git-subdir', url: 'https://example.com/a/../b', path: 'plugins/tool' }],
		['backslash parent', { source: 'url', url: String.raw`https://example.com/a\..\b.git` }],
		['encoded backslash parent', { source: 'url', url: 'https://example.com/a%5c..%5cb.git' }],
		['encoded backslash and dots', { source: 'url', url: 'https://example.com/a%5c%2e%2e%5cb.git' }],
		['git-subdir backslash parent', { source: 'git-subdir', url: String.raw`https://example.com/a\..\b`, path: 'plugins/tool' }],
	] as const) {
		test(`skips unsafe Git source with a warning: ${name}`, () => {
			const warnings: (string | Error)[] = [];
			const logService = store.add(new class extends NullLogService {
				override warn(message: string | Error): void { warnings.push(message); }
			}());
			const result = parsePluginSource(source, undefined, { ...logContext, logService });
			assert.deepStrictEqual({ result, warnings: warnings.length }, { result: undefined, warnings: 1 });
		});
	}

	for (const [name, source] of [
		['GitHub reserved name', { source: 'github', repo: 'owner/NUL' }],
		['Git URL trailing dot', { source: 'url', url: 'https://example.com/a/repo..git' }],
		['GitHub revision', { source: 'github', repo: 'owner/repo', ref: 'branch.' }],
		['Git URL revision', { source: 'url', url: 'https://example.com/a/repo.git', ref: 'branch ' }],
	] as const) {
		(isWindows && !isWeb ? test : test.skip)(`skips Windows-invalid Git source with a warning: ${name}`, () => {
			const warnings: (string | Error)[] = [];
			const logService = store.add(new class extends NullLogService {
				override warn(message: string | Error): void { warnings.push(message); }
			}());
			const result = parsePluginSource(source, undefined, { ...logContext, logService });
			assert.deepStrictEqual({ result, warnings: warnings.length }, { result: undefined, warnings: 1 });
		});
	}

	test('parses string source as RelativePath', () => {
		const result = parsePluginSource('./my-plugin', undefined, logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.RelativePath, path: 'my-plugin' });
	});

	test('parses string source with pluginRoot', () => {
		const result = parsePluginSource('sub', 'plugins', logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.RelativePath, path: 'plugins/sub' });
	});

	test('parses undefined source as RelativePath using pluginRoot', () => {
		const result = parsePluginSource(undefined, 'root', logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.RelativePath, path: 'root' });
	});

	test('parses empty string source as RelativePath using pluginRoot', () => {
		const result = parsePluginSource('', 'base', logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.RelativePath, path: 'base' });
	});

	test('returns base dir for empty source without pluginRoot', () => {
		assert.deepStrictEqual(parsePluginSource('', undefined, logContext), { kind: PluginSourceKind.RelativePath, path: '' });
	});

	test('returns base dir for undefined source without pluginRoot', () => {
		assert.deepStrictEqual(parsePluginSource(undefined, undefined, logContext), { kind: PluginSourceKind.RelativePath, path: '' });
	});

	test('parses github object source', () => {
		const result = parsePluginSource({ source: 'github', repo: 'owner/repo' }, undefined, logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.GitHub, repo: 'owner/repo', ref: undefined, sha: undefined, path: undefined });
	});

	test('parses github object source with ref and sha', () => {
		const result = parsePluginSource({ source: 'github', repo: 'owner/repo', ref: 'v2.0.0', sha: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0' }, undefined, logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.GitHub, repo: 'owner/repo', ref: 'v2.0.0', sha: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0', path: undefined });
	});

	test('parses github object source with a SHA-256 sha', () => {
		const sha = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2';
		const result = parsePluginSource({ source: 'github', repo: 'owner/repo', sha }, undefined, logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.GitHub, repo: 'owner/repo', ref: undefined, sha, path: undefined });
	});

	test('parses github object source with path', () => {
		const result = parsePluginSource({ source: 'github', repo: 'owner/repo', path: 'plugins/my-plugin' }, undefined, logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.GitHub, repo: 'owner/repo', ref: undefined, sha: undefined, path: 'plugins/my-plugin' });
	});

	test('returns undefined for github source missing repo', () => {
		assert.strictEqual(parsePluginSource({ source: 'github' }, undefined, logContext), undefined);
	});

	test('returns undefined for github source with invalid repo format', () => {
		assert.strictEqual(parsePluginSource({ source: 'github', repo: 'owner' }, undefined, logContext), undefined);
	});

	test('returns undefined for github source with invalid sha', () => {
		assert.strictEqual(parsePluginSource({ source: 'github', repo: 'owner/repo', sha: 'abc123' }, undefined, logContext), undefined);
	});

	test('returns undefined for github source with non-string path', () => {
		assert.strictEqual(parsePluginSource({ source: 'github', repo: 'owner/repo', path: 42 } as never, undefined, logContext), undefined);
	});

	test('parses url object source', () => {
		const result = parsePluginSource({ source: 'url', url: 'https://gitlab.com/team/plugin.git' }, undefined, logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.GitUrl, url: 'https://gitlab.com/team/plugin.git', ref: undefined, sha: undefined, path: undefined });
	});

	test('returns undefined for url source missing url field', () => {
		assert.strictEqual(parsePluginSource({ source: 'url' }, undefined, logContext), undefined);
	});

	test('returns undefined for url source not ending in .git', () => {
		assert.strictEqual(parsePluginSource({ source: 'url', url: 'https://gitlab.com/team/plugin' }, undefined, logContext), undefined);
	});

	test('parses git-subdir object source', () => {
		const result = parsePluginSource({ source: 'git-subdir', url: 'https://github.com/acme/monorepo.git', path: 'tools/claude-plugin' }, undefined, logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.GitUrl, url: 'https://github.com/acme/monorepo.git', ref: undefined, sha: undefined, path: 'tools/claude-plugin' });
	});

	test('parses git-subdir object source with ref and sha', () => {
		const result = parsePluginSource({ source: 'git-subdir', url: 'https://example.com/repo.git', path: 'plugins/foo', ref: 'v2.0.0', sha: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0' }, undefined, logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.GitUrl, url: 'https://example.com/repo.git', ref: 'v2.0.0', sha: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0', path: 'plugins/foo' });
	});

	test('parses git-subdir source without .git suffix', () => {
		// git-subdir does not require .git suffix (Azure DevOps / AWS CodeCommit compatibility)
		const result = parsePluginSource({ source: 'git-subdir', url: 'https://dev.azure.com/org/project/_git/repo', path: 'plugins/foo' }, undefined, logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.GitUrl, url: 'https://dev.azure.com/org/project/_git/repo', ref: undefined, sha: undefined, path: 'plugins/foo' });
	});

	test('returns undefined for git-subdir source missing url field', () => {
		assert.strictEqual(parsePluginSource({ source: 'git-subdir', path: 'plugins/foo' }, undefined, logContext), undefined);
	});

	test('returns undefined for git-subdir source missing path field', () => {
		assert.strictEqual(parsePluginSource({ source: 'git-subdir', url: 'https://example.com/repo.git' }, undefined, logContext), undefined);
	});

	test('parses npm object source', () => {
		const result = parsePluginSource({ source: 'npm', package: '@acme/claude-plugin' }, undefined, logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.Npm, package: '@acme/claude-plugin', version: undefined, registry: undefined });
	});

	test('parses npm object source with version and registry', () => {
		const result = parsePluginSource({ source: 'npm', package: '@acme/claude-plugin', version: '2.1.0', registry: 'https://npm.example.com' }, undefined, logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.Npm, package: '@acme/claude-plugin', version: '2.1.0', registry: 'https://npm.example.com' });
	});

	test('returns undefined for npm source missing package', () => {
		assert.strictEqual(parsePluginSource({ source: 'npm' }, undefined, logContext), undefined);
	});

	test('returns undefined for npm source with non-string version', () => {
		assert.strictEqual(parsePluginSource({ source: 'npm', package: '@acme/claude-plugin', version: 123 } as never, undefined, logContext), undefined);
	});

	test('parses pip object source', () => {
		const result = parsePluginSource({ source: 'pip', package: 'my-plugin' }, undefined, logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.Pip, package: 'my-plugin', version: undefined, registry: undefined });
	});

	test('parses pip object source with version and registry', () => {
		const result = parsePluginSource({ source: 'pip', package: 'my-plugin', version: '1.0.0', registry: 'https://pypi.example.com' }, undefined, logContext);
		assert.deepStrictEqual(result, { kind: PluginSourceKind.Pip, package: 'my-plugin', version: '1.0.0', registry: 'https://pypi.example.com' });
	});

	test('returns undefined for pip source missing package', () => {
		assert.strictEqual(parsePluginSource({ source: 'pip' }, undefined, logContext), undefined);
	});

	test('returns undefined for pip source with non-string registry', () => {
		assert.strictEqual(parsePluginSource({ source: 'pip', package: 'my-plugin', registry: 42 } as never, undefined, logContext), undefined);
	});

	test('returns undefined for unknown source kind', () => {
		assert.strictEqual(parsePluginSource({ source: 'unknown' }, undefined, logContext), undefined);
	});

	test('returns undefined for object source without source discriminant', () => {
		assert.strictEqual(parsePluginSource({ package: 'test' } as never, undefined, logContext), undefined);
	});
});
