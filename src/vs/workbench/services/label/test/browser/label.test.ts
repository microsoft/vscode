/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as resources from '../../../../../base/common/resources.js';
import assert from 'assert';
import { TestEnvironmentService, TestLifecycleService, TestPathService, TestRemoteAgentService } from '../../../../test/browser/workbenchTestServices.js';
import { URI } from '../../../../../base/common/uri.js';
import { LabelService } from '../../common/labelService.js';
import { TestContextService, TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { WorkbenchMode, Workspace as BaseWorkspace, WorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { TestWorkspace, Workspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { Memento } from '../../../../common/memento.js';
import { ResourceLabelFormatter, Verbosity } from '../../../../../platform/label/common/label.js';
import { sep } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';

const uriIdentityService = {
	_serviceBrand: undefined,
	extUri: resources.extUri,
	asCanonicalUri: (uri: URI) => uri,
} satisfies IUriIdentityService;

suite('URI Label', () => {
	let labelService: LabelService;
	let storageService: TestStorageService;

	setup(() => {
		storageService = new TestStorageService();
		labelService = new LabelService(TestEnvironmentService, new TestContextService(), new TestPathService(URI.file('/foobar')), new TestRemoteAgentService(), storageService, new TestLifecycleService(), uriIdentityService);
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	test('custom scheme', function () {
		labelService.registerFormatter({
			scheme: 'vscode',
			formatting: {
				label: 'LABEL/${path}/${authority}/END',
				separator: '/',
				tildify: true,
				normalizeDriveLetter: true
			}
		});

		const uri1 = URI.parse('vscode://microsoft.com/1/2/3/4/5');
		assert.strictEqual(labelService.getUriLabel(uri1, { relative: false }), 'LABEL//1/2/3/4/5/microsoft.com/END');
		assert.strictEqual(labelService.getUriBasenameLabel(uri1), 'END');
	});

	test('file scheme', function () {
		labelService.registerFormatter({
			scheme: 'file',
			formatting: {
				label: '${path}',
				separator: sep,
				tildify: !isWindows,
				normalizeDriveLetter: isWindows
			}
		});

		const uri1 = TestWorkspace.folders[0].uri.with({ path: TestWorkspace.folders[0].uri.path.concat('/a/b/c/d') });
		assert.strictEqual(labelService.getUriLabel(uri1, { relative: true }), isWindows ? 'a\\b\\c\\d' : 'a/b/c/d');
		assert.strictEqual(labelService.getUriLabel(uri1, { relative: false }), isWindows ? 'C:\\testWorkspace\\a\\b\\c\\d' : '/testWorkspace/a/b/c/d');
		assert.strictEqual(labelService.getUriBasenameLabel(uri1), 'd');

		const uri2 = URI.file('c:\\1/2/3');
		assert.strictEqual(labelService.getUriLabel(uri2, { relative: false }), isWindows ? 'C:\\1\\2\\3' : '/c:\\1/2/3');
		assert.strictEqual(labelService.getUriBasenameLabel(uri2), '3');
	});

	test('separator', function () {
		labelService.registerFormatter({
			scheme: 'vscode',
			formatting: {
				label: 'LABEL\\${path}\\${authority}\\END',
				separator: '\\',
				tildify: true,
				normalizeDriveLetter: true
			}
		});

		const uri1 = URI.parse('vscode://microsoft.com/1/2/3/4/5');
		assert.strictEqual(labelService.getUriLabel(uri1, { relative: false }), 'LABEL\\\\1\\2\\3\\4\\5\\microsoft.com\\END');
		assert.strictEqual(labelService.getUriBasenameLabel(uri1), 'END');
	});

	test('returns the most specific registered resource label home', () => {
		const outer = URI.file('/home/test/.agent');
		const inner = URI.file('/home/test/.agent/sessions/session-id');
		const outerRegistration = labelService.registerFormatter({ scheme: outer.scheme, home: outer.path, formatting: { label: 'Agent', separator: '/' } });
		const innerRegistration = labelService.registerFormatter({ scheme: inner.scheme, home: inner.path, formatting: { label: 'Session', separator: '/' } });

		const resource = URI.file('/home/test/.agent/sessions/session-id/file.md');
		assert.deepStrictEqual({
			home: labelService.getUriHome(resource)?.toString(),
			label: labelService.getUriLabel(resource),
		}, {
			home: inner.toString(),
			label: 'Session/file.md',
		});

		innerRegistration.dispose();
		assert.deepStrictEqual({
			home: labelService.getUriHome(resource)?.toString(),
			label: labelService.getUriLabel(resource),
		}, {
			home: outer.toString(),
			label: 'Agent/sessions/session-id/file.md',
		});
		outerRegistration.dispose();
	});

	test('ignores resource label homes for a different authority', () => {
		const mismatchedRegistration = labelService.registerFormatter({
			scheme: 'test',
			authority: 'other',
			home: '/sessions/session-id',
			formatting: { label: 'Session', separator: '/' },
		});

		assert.strictEqual(labelService.getUriHome(URI.parse('test://current/sessions/session-id/file.md')), undefined);

		mismatchedRegistration.dispose();
	});

	test('preserves resource label home authority and priority precedence', () => {
		const resource = URI.parse('test://current/sessions/session-id/file.md');
		const withoutAuthority = labelService.registerFormatter({
			scheme: 'test',
			home: '/sessions/session-id',
			formatting: { label: 'No Authority', separator: '/' },
		});
		const globAuthority = labelService.registerFormatter({
			scheme: 'test',
			authority: 'cur*',
			home: '/sessions/session-id',
			formatting: { label: 'Glob Authority', separator: '/' },
		});
		const exactAuthority = labelService.registerFormatter({
			scheme: 'test',
			authority: 'current',
			home: '/sessions/session-id',
			formatting: { label: 'Exact Authority', separator: '/' },
		});
		const priorityExactAuthority = labelService.registerFormatter({
			scheme: 'test',
			authority: 'CURRENT',
			home: '/sessions/session-id',
			priority: true,
			formatting: { label: 'Priority Exact Authority', separator: '/' },
		});

		assert.strictEqual(labelService.getUriLabel(resource), 'Priority Exact Authority/file.md');
		priorityExactAuthority.dispose();
		assert.strictEqual(labelService.getUriLabel(resource), 'Exact Authority/file.md');
		exactAuthority.dispose();
		assert.strictEqual(labelService.getUriLabel(resource), 'Glob Authority/file.md');
		globAuthority.dispose();
		assert.strictEqual(labelService.getUriLabel(resource), 'No Authority/file.md');
		withoutAuthority.dispose();
	});

	test('resource label home paths are case-sensitive', () => {
		const registration = labelService.registerFormatter({
			scheme: 'test',
			authority: 'current',
			home: '/Sessions/session-id',
			formatting: { label: 'Session', separator: '/' },
		});

		assert.deepStrictEqual({
			matching: labelService.getUriLabel(URI.parse('test://current/Sessions/session-id/file.md')),
			differentCase: labelService.getUriLabel(URI.parse('test://current/sessions/session-id/file.md')),
		}, {
			matching: 'Session/file.md',
			differentCase: `${sep}sessions${sep}session-id${sep}file.md`,
		});

		registration.dispose();
	});

	test('resource label home paths use URI identity casing', () => {
		const store = new DisposableStore();
		const caseInsensitiveLabelService = store.add(new LabelService(
			TestEnvironmentService,
			new TestContextService(),
			new TestPathService(),
			new TestRemoteAgentService(),
			store.add(new TestStorageService()),
			store.add(new TestLifecycleService()),
			{ _serviceBrand: undefined, extUri: resources.extUriIgnorePathCase, asCanonicalUri: uri => uri }
		));
		const home = URI.from({ scheme: Schemas.file, path: '/c:/Users/test/.copilot/session-state/session-id' });
		store.add(caseInsensitiveLabelService.registerFormatter({
			scheme: home.scheme,
			home: home.path,
			formatting: { label: 'Session', separator: '/' },
		}));
		const resource = URI.from({ scheme: Schemas.file, path: '/C:/Users/Test/.copilot/session-state/session-id/files/result.html' });

		assert.deepStrictEqual({
			home: caseInsensitiveLabelService.getUriHome(resource)?.toString(),
			label: caseInsensitiveLabelService.getUriLabel(resource),
		}, {
			home: home.toString(),
			label: 'Session/files/result.html',
		});

		store.dispose();
	});

	test('URI home templates use URI identity casing', () => {
		const store = new DisposableStore();
		const caseInsensitiveLabelService = store.add(new LabelService(
			TestEnvironmentService,
			new TestContextService(),
			new TestPathService(),
			new TestRemoteAgentService(),
			store.add(new TestStorageService()),
			store.add(new TestLifecycleService()),
			{ _serviceBrand: undefined, extUri: resources.extUriIgnorePathCase, asCanonicalUri: uri => uri }
		));
		store.add(caseInsensitiveLabelService.registerFormatter({
			home: URI.from({ scheme: Schemas.file, path: '/c:/Users/test/.copilot/session-state/${sessionId}' }),
			onDidChangeFormatting: Event.None,
			formatting: () => ({ label: 'Session', separator: '/' }),
		}));
		const resource = URI.from({ scheme: Schemas.file, path: '/C:/Users/Test/.copilot/session-state/session-id/files/result.html' });

		assert.deepStrictEqual({
			home: caseInsensitiveLabelService.getUriHome(resource)?.toString(),
			label: caseInsensitiveLabelService.getUriLabel(resource),
		}, {
			home: URI.from({ scheme: Schemas.file, path: '/C:/Users/Test/.copilot/session-state/session-id' }).toString(),
			label: 'Session/files/result.html',
		});

		store.dispose();
	});

	test('URI home templates read URI identity casing at lookup time', () => {
		let ignorePathCasing = false;
		const store = new DisposableStore();
		const dynamicLabelService = store.add(new LabelService(
			TestEnvironmentService,
			new TestContextService(),
			new TestPathService(),
			new TestRemoteAgentService(),
			store.add(new TestStorageService()),
			store.add(new TestLifecycleService()),
			{ _serviceBrand: undefined, extUri: new resources.ExtUri(() => ignorePathCasing), asCanonicalUri: uri => uri }
		));
		store.add(dynamicLabelService.registerFormatter({
			home: URI.parse('test:/sessions/K/${sessionId}'),
			onDidChangeFormatting: Event.None,
			formatting: () => ({ label: 'Session', separator: '/' }),
		}));
		const resource = URI.parse('test:/sessions/K/session-id/file.md');

		assert.strictEqual(dynamicLabelService.getUriHome(resource), undefined);
		ignorePathCasing = true;
		assert.strictEqual(dynamicLabelService.getUriHome(resource)?.path, '/sessions/K/session-id');

		store.dispose();
	});

	test('resolves URI home templates to concrete formatting', () => {
		let resolverCalls = 0;
		const staticRegistration = labelService.registerFormatter({
			scheme: 'test',
			authority: 'current',
			home: '/sessions/session-id',
			formatting: { label: 'Static Session', separator: '/' },
		});
		const registration = labelService.registerFormatter({
			home: URI.from({ scheme: 'test', authority: 'current', path: '/sessions/${sessionId}' }),
			onDidChangeFormatting: Event.None,
			formatting: context => {
				resolverCalls++;
				const sessionId = context.parameters.get('sessionId');
				return sessionId === 'session-id' ? { label: 'Session ${path}', separator: '/' } : undefined;
			},
		});
		const resource = URI.parse('test://current/sessions/session-id/files/result.md');

		assert.deepStrictEqual({
			home: labelService.getUriHome(resource)?.toString(),
			label: labelService.getUriLabel(resource),
			unrelated: labelService.getUriLabel(URI.parse('test://current/unrelated/file.md')),
			resolverCalls,
		}, {
			home: 'test://current/sessions/session-id',
			label: 'Session ${path}/files/result.md',
			unrelated: `${sep}unrelated${sep}file.md`,
			resolverCalls: 2,
		});
		registration.dispose();
		assert.strictEqual(labelService.getUriLabel(resource), 'Static Session/files/result.md');
		staticRegistration.dispose();
	});

	test('URI home templates without an authority match any authority', () => {
		const registration = labelService.registerFormatter({
			home: URI.from({ scheme: 'test', path: '/sessions/${sessionId}' }),
			onDidChangeFormatting: Event.None,
			formatting: context => ({ label: context.parameters.get('sessionId') ?? '', separator: '/' }),
		});

		assert.strictEqual(labelService.getUriLabel(URI.parse('test://remote/sessions/session-id/file.md')), 'session-id/file.md');

		registration.dispose();
	});

	test('URI home formatters support authority roots', () => {
		const registration = labelService.registerFormatter({
			home: URI.from({ scheme: 'test', authority: 'current' }),
			onDidChangeFormatting: Event.None,
			formatting: () => ({ label: 'Root', separator: '/' }),
		});
		const resource = URI.parse('test://current/file.md');

		assert.deepStrictEqual({
			home: labelService.getUriHome(resource)?.toString(),
			label: labelService.getUriLabel(resource),
		}, {
			home: 'test://current',
			label: 'Root/file.md',
		});

		registration.dispose();
	});

	test('URI home templates do not capture dot path segments', () => {
		let resolverCalls = 0;
		const registration = labelService.registerFormatter({
			home: URI.parse('test://current/sessions/${sessionId}'),
			onDidChangeFormatting: Event.None,
			formatting: () => {
				resolverCalls++;
				return { label: 'Session', separator: '/' };
			},
		});

		const current = URI.parse('test://current/sessions/./file.md');
		const parent = URI.parse('test://current/sessions/../file.md');
		assert.deepStrictEqual({
			currentHome: labelService.getUriHome(current),
			current: labelService.getUriLabel(current),
			parentHome: labelService.getUriHome(parent),
			parent: labelService.getUriLabel(parent),
			dotPrefixed: labelService.getUriLabel(URI.parse('test://current/sessions/.session/file.md')),
			resolverCalls,
		}, {
			currentHome: undefined,
			current: `${sep}sessions${sep}file.md`,
			parentHome: undefined,
			parent: `${sep}file.md`,
			dotPrefixed: 'Session/file.md',
			resolverCalls: 1,
		});

		registration.dispose();
	});

	test('URI home templates resolve all parameters', () => {
		const registration = labelService.registerFormatter({
			home: URI.parse('test://current/orgs/${org}/sessions/${sessionId}'),
			onDidChangeFormatting: Event.None,
			formatting: context => ({
				label: `${context.parameters.get('org')}/${context.parameters.get('sessionId')}`,
				separator: '/',
			}),
		});
		const resource = URI.parse('test://current/orgs/acme/sessions/session-id/file.md');

		assert.deepStrictEqual({
			home: labelService.getUriHome(resource)?.path,
			label: labelService.getUriLabel(resource),
		}, {
			home: '/orgs/acme/sessions/session-id',
			label: 'acme/session-id/file.md',
		});

		registration.dispose();
	});

	test('URI home templates support trailing separators', () => {
		const registration = labelService.registerFormatter({
			home: URI.parse('test://current/sessions/${sessionId}/'),
			onDidChangeFormatting: Event.None,
			formatting: () => ({ label: 'Session', separator: '/' }),
		});

		assert.deepStrictEqual({
			exact: labelService.getUriLabel(URI.parse('test://current/sessions/session-id')),
			descendant: labelService.getUriLabel(URI.parse('test://current/sessions/session-id/file.md')),
		}, {
			exact: 'Session',
			descendant: 'Session/file.md',
		});

		registration.dispose();
	});

	test('equally specific URI home templates use registration order', () => {
		const formatter = {
			home: URI.parse('test://current/sessions/${sessionId}'),
			onDidChangeFormatting: Event.None,
			formatting: () => ({ label: 'First', separator: '/' as const }),
		};
		const first = labelService.registerFormatter(formatter);
		const second = labelService.registerFormatter({
			...formatter,
			formatting: () => ({ label: 'Second', separator: '/' }),
		});
		const resource = URI.parse('test://current/sessions/session-id/file.md');

		assert.strictEqual(labelService.getUriLabel(resource), 'First/file.md');
		first.dispose();
		assert.strictEqual(labelService.getUriLabel(resource), 'Second/file.md');

		second.dispose();
	});

	test('one URI home template formats all known sessions without resolving unrelated resources', () => {
		let formatterChanges = 0;
		let resolverCalls = 0;
		const listener = labelService.onDidChangeFormatters(() => formatterChanges++);
		const onDidChange = new Emitter<void>();
		const labels = new Map(Array.from({ length: 100 }, (_, index) => [`session-${index}`, `Session ${index}`]));
		const registration = labelService.registerFormatter({
			home: URI.parse('test://current/sessions/${sessionId}'),
			onDidChangeFormatting: onDidChange.event,
			formatting: context => {
				resolverCalls++;
				const label = labels.get(context.parameters.get('sessionId') ?? '');
				return label === undefined ? undefined : { label, separator: '/' };
			},
		});

		assert.deepStrictEqual({
			formatterChanges,
			home: labelService.getUriHome(URI.parse('test://current/sessions/session-42/file.md'))?.toString(),
			label: labelService.getUriLabel(URI.parse('test://current/sessions/session-42/file.md')),
			unrelated: labelService.getUriLabel(URI.parse('test://current/unrelated/file.md')),
			resolverCalls,
		}, {
			formatterChanges: 1,
			home: 'test://current/sessions/session-42',
			label: 'Session 42/file.md',
			unrelated: `${sep}unrelated${sep}file.md`,
			resolverCalls: 2,
		});

		labels.set('session-42', 'Renamed Session');
		onDidChange.fire();
		assert.deepStrictEqual({
			formatterChanges,
			label: labelService.getUriLabel(URI.parse('test://current/sessions/session-42/file.md')),
		}, {
			formatterChanges: 2,
			label: 'Renamed Session/file.md',
		});

		registration.dispose();
		onDidChange.fire();
		assert.strictEqual(formatterChanges, 3);
		onDidChange.dispose();
		listener.dispose();
	});

	test('resource label homes take precedence over ordinary formatter changes', () => {
		const resource = URI.file('/home/test/.agent/sessions/session-id/file.md');
		const first = labelService.registerFormatter({
			scheme: 'file',
			formatting: { label: 'FIRST${path}', separator: '/' },
		});
		const home = labelService.registerFormatter({
			home: URI.file('/home/test/.agent/sessions/${sessionId}'),
			onDidChangeFormatting: Event.None,
			formatting: () => ({ label: 'Session', separator: '/' }),
		});

		assert.strictEqual(labelService.getUriLabel(resource), 'Session/file.md');

		first.dispose();
		const second = labelService.registerFormatter({
			scheme: 'file',
			formatting: { label: 'SECOND${path}', separator: '/' },
		});
		assert.strictEqual(labelService.getUriLabel(resource), 'Session/file.md');

		home.dispose();
		second.dispose();
	});

	test('noPrefix skips resource label homes', () => {
		const resource = URI.file('/home/test/.agent/sessions/session-id/file.md');
		const home = labelService.registerFormatter({
			home: URI.file('/home/test/.agent/sessions/${sessionId}'),
			onDidChangeFormatting: Event.None,
			formatting: () => ({ label: 'Agent/Session', separator: '/' }),
		});

		assert.strictEqual(labelService.getUriLabel(resource, { noPrefix: true }), resource.fsPath);

		home.dispose();
	});

	test('keeps equivalent resource label home registrations until all are disposed', () => {
		const root = URI.file('/home/test/.agent/sessions/session-id');
		const formatter = { scheme: root.scheme, home: root.path, formatting: { label: 'Session', separator: '/' as const } };
		const first = labelService.registerFormatter(formatter);
		const second = labelService.registerFormatter({ ...formatter });

		first.dispose();
		assert.strictEqual(labelService.getUriLabel(labelService.getUriHome(URI.file('/home/test/.agent/sessions/session-id/file.md'))!), 'Session');

		second.dispose();
		assert.strictEqual(labelService.getUriHome(URI.file('/home/test/.agent/sessions/session-id/file.md')), undefined);
	});

	test('custom authority', function () {
		labelService.registerFormatter({
			scheme: 'vscode',
			authority: 'micro*',
			formatting: {
				label: 'LABEL/${path}/${authority}/END',
				separator: '/'
			}
		});

		const uri1 = URI.parse('vscode://microsoft.com/1/2/3/4/5');
		assert.strictEqual(labelService.getUriLabel(uri1, { relative: false }), 'LABEL//1/2/3/4/5/microsoft.com/END');
		assert.strictEqual(labelService.getUriBasenameLabel(uri1), 'END');
	});

	test('mulitple authority', function () {
		labelService.registerFormatter({
			scheme: 'vscode',
			authority: 'not_matching_but_long',
			formatting: {
				label: 'first',
				separator: '/'
			}
		});
		labelService.registerFormatter({
			scheme: 'vscode',
			authority: 'microsof*',
			formatting: {
				label: 'second',
				separator: '/'
			}
		});
		labelService.registerFormatter({
			scheme: 'vscode',
			authority: 'mi*',
			formatting: {
				label: 'third',
				separator: '/'
			}
		});

		// Make sure the most specific authority is picked
		const uri1 = URI.parse('vscode://microsoft.com/1/2/3/4/5');
		assert.strictEqual(labelService.getUriLabel(uri1, { relative: false }), 'second');
		assert.strictEqual(labelService.getUriBasenameLabel(uri1), 'second');
	});

	test('custom query', function () {
		labelService.registerFormatter({
			scheme: 'vscode',
			formatting: {
				label: 'LABEL${query.prefix}: ${query.path}/END',
				separator: '/',
				tildify: true,
				normalizeDriveLetter: true
			}
		});

		const uri1 = URI.parse(`vscode://microsoft.com/1/2/3/4/5?${encodeURIComponent(JSON.stringify({ prefix: 'prefix', path: 'path' }))}`);
		assert.strictEqual(labelService.getUriLabel(uri1, { relative: false }), 'LABELprefix: path/END');
	});

	test('custom query without value', function () {
		labelService.registerFormatter({
			scheme: 'vscode',
			formatting: {
				label: 'LABEL${query.prefix}: ${query.path}/END',
				separator: '/',
				tildify: true,
				normalizeDriveLetter: true
			}
		});

		const uri1 = URI.parse(`vscode://microsoft.com/1/2/3/4/5?${encodeURIComponent(JSON.stringify({ path: 'path' }))}`);
		assert.strictEqual(labelService.getUriLabel(uri1, { relative: false }), 'LABEL: path/END');
	});

	test('custom query without query json', function () {
		labelService.registerFormatter({
			scheme: 'vscode',
			formatting: {
				label: 'LABEL${query.prefix}: ${query.path}/END',
				separator: '/',
				tildify: true,
				normalizeDriveLetter: true
			}
		});

		const uri1 = URI.parse('vscode://microsoft.com/1/2/3/4/5?path=foo');
		assert.strictEqual(labelService.getUriLabel(uri1, { relative: false }), 'LABEL: /END');
	});

	test('custom query without query', function () {
		labelService.registerFormatter({
			scheme: 'vscode',
			formatting: {
				label: 'LABEL${query.prefix}: ${query.path}/END',
				separator: '/',
				tildify: true,
				normalizeDriveLetter: true
			}
		});

		const uri1 = URI.parse('vscode://microsoft.com/1/2/3/4/5');
		assert.strictEqual(labelService.getUriLabel(uri1, { relative: false }), 'LABEL: /END');
	});


	test('label caching', () => {
		const m = new Memento('cachedResourceLabelFormatters2', storageService).getMemento(StorageScope.PROFILE, StorageTarget.MACHINE);
		const makeFormatter = (scheme: string): ResourceLabelFormatter => ({ formatting: { label: `\${path} (${scheme})`, separator: '/' }, scheme });
		assert.deepStrictEqual(m, {});

		// registers a new formatter:
		labelService.registerCachedFormatter(makeFormatter('a'));
		assert.deepStrictEqual(m, { formatters: [makeFormatter('a')] });

		// registers a 2nd formatter:
		labelService.registerCachedFormatter(makeFormatter('b'));
		assert.deepStrictEqual(m, { formatters: [makeFormatter('b'), makeFormatter('a')] });

		// promotes a formatter on re-register:
		labelService.registerCachedFormatter(makeFormatter('a'));
		assert.deepStrictEqual(m, { formatters: [makeFormatter('a'), makeFormatter('b')] });

		// no-ops if already in first place:
		labelService.registerCachedFormatter(makeFormatter('a'));
		assert.deepStrictEqual(m, { formatters: [makeFormatter('a'), makeFormatter('b')] });

		// limits the cache:
		for (let i = 0; i < 100; i++) {
			labelService.registerCachedFormatter(makeFormatter(`i${i}`));
		}
		const expected: ResourceLabelFormatter[] = [];
		for (let i = 50; i < 100; i++) {
			expected.unshift(makeFormatter(`i${i}`));
		}
		assert.deepStrictEqual(m, { formatters: expected });

		delete (m as { formatters: unknown }).formatters;
	});
});


suite('multi-root workspace', () => {
	let labelService: LabelService;
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => {
		const sources = URI.file('folder1/src');
		const tests = URI.file('folder1/test');
		const other = URI.file('folder2');

		labelService = disposables.add(new LabelService(
			TestEnvironmentService,
			new TestContextService(
				new Workspace('test-workspace', [
					new WorkspaceFolder({ uri: sources, index: 0, name: 'Sources' }),
					new WorkspaceFolder({ uri: tests, index: 1, name: 'Tests' }),
					new WorkspaceFolder({ uri: other, index: 2, name: resources.basename(other) }),
				])),
			new TestPathService(),
			new TestRemoteAgentService(),
			disposables.add(new TestStorageService()),
			disposables.add(new TestLifecycleService()),
			uriIdentityService
		));
	});

	test('labels of files in multiroot workspaces are the foldername followed by offset from the folder', () => {
		labelService.registerFormatter({
			scheme: 'file',
			formatting: {
				label: '${authority}${path}',
				separator: '/',
				tildify: false,
				normalizeDriveLetter: false,
				authorityPrefix: '//',
				workspaceSuffix: ''
			}
		});

		const tests = {
			'folder1/src/file': 'Sources • file',
			'folder1/src/folder/file': 'Sources • folder/file',
			'folder1/src': 'Sources',
			'folder1/other': '/folder1/other',
			'folder2/other': 'folder2 • other',
		};

		Object.entries(tests).forEach(([path, label]) => {
			const generated = labelService.getUriLabel(URI.file(path), { relative: true });
			assert.strictEqual(generated, label);
		});
	});

	test('labels with context after path', () => {
		labelService.registerFormatter({
			scheme: 'file',
			formatting: {
				label: '${path} (${scheme})',
				separator: '/',
			}
		});

		const tests = {
			'folder1/src/file': 'Sources • file (file)',
			'folder1/src/folder/file': 'Sources • folder/file (file)',
			'folder1/src': 'Sources',
			'folder1/other': '/folder1/other (file)',
			'folder2/other': 'folder2 • other (file)',
		};

		Object.entries(tests).forEach(([path, label]) => {
			const generated = labelService.getUriLabel(URI.file(path), { relative: true });
			assert.strictEqual(generated, label, path);
		});
	});

	test('stripPathStartingSeparator', () => {
		labelService.registerFormatter({
			scheme: 'file',
			formatting: {
				label: '${path}',
				separator: '/',
				stripPathStartingSeparator: true
			}
		});

		const tests = {
			'folder1/src/file': 'Sources • file',
			'other/blah': 'other/blah',
		};

		Object.entries(tests).forEach(([path, label]) => {
			const generated = labelService.getUriLabel(URI.file(path), { relative: true });
			assert.strictEqual(generated, label, path);
		});
	});

	test('stripPathSegments strips leading path segments', () => {
		labelService.registerFormatter({
			scheme: 'vscode-agent-host',
			formatting: {
				label: '${path}',
				separator: '/',
				stripPathSegments: 2
			}
		});

		const uri = URI.from({ scheme: 'vscode-agent-host', authority: 'my-server', path: '/file//home/user/project/file.ts' });
		const generated = labelService.getUriLabel(uri, { relative: false });
		assert.strictEqual(generated, '/home/user/project/file.ts');
	});

	test('stripPathSegments combined with stripPathStartingSeparator', () => {
		labelService.registerFormatter({
			scheme: 'vscode-agent-host',
			formatting: {
				label: '${path}',
				separator: '/',
				stripPathSegments: 2,
				stripPathStartingSeparator: true
			}
		});

		const uri = URI.from({ scheme: 'vscode-agent-host', authority: 'my-server', path: '/file//home/user/file.ts' });
		const generated = labelService.getUriLabel(uri, { relative: false });
		assert.strictEqual(generated, 'home/user/file.ts');
	});

	test('stripPathSegments with fewer segments than requested', () => {
		labelService.registerFormatter({
			scheme: 'test-strip',
			formatting: {
				label: '${path}',
				separator: '/',
				stripPathSegments: 5
			}
		});

		const uri = URI.from({ scheme: 'test-strip', path: '/a/b' });
		const generated = labelService.getUriLabel(uri, { relative: false });
		// Should strip as many as possible without crashing
		assert.strictEqual(generated, '/b');
	});

	test('relative label without formatter', () => {
		const rootFolder = URI.parse('myscheme://myauthority/');

		labelService = disposables.add(new LabelService(
			TestEnvironmentService,
			new TestContextService(
				new Workspace('test-workspace', [
					new WorkspaceFolder({ uri: rootFolder, index: 0, name: 'FSProotFolder' }),
				])),
			new TestPathService(undefined, rootFolder.scheme),
			new TestRemoteAgentService(),
			disposables.add(new TestStorageService()),
			disposables.add(new TestLifecycleService()),
			uriIdentityService
		));

		const generated = labelService.getUriLabel(URI.parse('myscheme://myauthority/some/folder/test.txt'), { relative: true });
		if (isWindows) {
			assert.strictEqual(generated, 'some\\folder\\test.txt');
		} else {
			assert.strictEqual(generated, 'some/folder/test.txt');
		}
	});

});

suite('workspace at FSP root', () => {
	let labelService: LabelService;

	setup(() => {
		const rootFolder = URI.parse('myscheme://myauthority/');

		labelService = new LabelService(
			TestEnvironmentService,
			new TestContextService(
				new Workspace('test-workspace', [
					new WorkspaceFolder({ uri: rootFolder, index: 0, name: 'FSProotFolder' }),
				])),
			new TestPathService(),
			new TestRemoteAgentService(),
			new TestStorageService(),
			new TestLifecycleService(),
			uriIdentityService
		);
		labelService.registerFormatter({
			scheme: 'myscheme',
			formatting: {
				label: '${scheme}://${authority}${path}',
				separator: '/',
				tildify: false,
				normalizeDriveLetter: false,
				workspaceSuffix: '',
				authorityPrefix: '',
				stripPathStartingSeparator: false
			}
		});
	});

	test('non-relative label', () => {

		const tests = {
			'myscheme://myauthority/myFile1.txt': 'myscheme://myauthority/myFile1.txt',
			'myscheme://myauthority/folder/myFile2.txt': 'myscheme://myauthority/folder/myFile2.txt',
		};

		Object.entries(tests).forEach(([uriString, label]) => {
			const generated = labelService.getUriLabel(URI.parse(uriString), { relative: false });
			assert.strictEqual(generated, label);
		});
	});

	test('relative label', () => {

		const tests = {
			'myscheme://myauthority/myFile1.txt': 'myFile1.txt',
			'myscheme://myauthority/folder/myFile2.txt': 'folder/myFile2.txt',
		};

		Object.entries(tests).forEach(([uriString, label]) => {
			const generated = labelService.getUriLabel(URI.parse(uriString), { relative: true });
			assert.strictEqual(generated, label);
		});
	});

	test('relative label with explicit path separator', () => {
		let generated = labelService.getUriLabel(URI.parse('myscheme://myauthority/some/folder/test.txt'), { relative: true, separator: '/' });
		assert.strictEqual(generated, 'some/folder/test.txt');

		generated = labelService.getUriLabel(URI.parse('myscheme://myauthority/some/folder/test.txt'), { relative: true, separator: '\\' });
		assert.strictEqual(generated, 'some\\folder\\test.txt');
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});

/**
 * A context service in Agents mode: the Agents window's, or an editor window's in Agents mode.
 */
class AgentsModeContextService extends TestContextService {
	override getWorkbenchMode(): WorkbenchMode {
		return WorkbenchMode.Agents;
	}
}

suite('workspace label decorator', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const folder = URI.file('/work/repo');
	const alternate = URI.file('/work/repo-alt');
	let labelService: LabelService;

	setup(() => {
		labelService = disposables.add(new LabelService(
			TestEnvironmentService,
			new TestContextService(),
			new TestPathService(),
			new TestRemoteAgentService(),
			disposables.add(new TestStorageService()),
			disposables.add(new TestLifecycleService()),
			uriIdentityService
		));
	});

	function register(locations: Map<string, string>, onDidChange: Emitter<URI>) {
		disposables.add(labelService.registerWorkspaceLabelDecorator({
			onDidChange: onDidChange.event,
			getFolderLocationLabel: uri => locations.get(uri.toString())
		}));
	}

	test('labels are unchanged without a decorator or when the folder is at its own location, and decorated on opt in', () => {
		const locations = new Map<string, string>();
		const onDidChange = disposables.add(new Emitter<URI>());
		const plain = labelService.getWorkspaceLabel(folder);
		register(locations, onDidChange);
		const atOwnLocation = [labelService.getWorkspaceLabel(folder), labelService.getWorkspaceLabel(folder, { withLocation: true })];

		locations.set(alternate.toString(), 'wt');

		assert.deepStrictEqual(
			{
				plain,
				atOwnLocation,
				optedOut: labelService.getWorkspaceLabel(alternate),
				optedIn: labelService.getWorkspaceLabel(alternate, { withLocation: true }),
				identifier: labelService.getWorkspaceLabel({ id: 'id', uri: alternate }, { withLocation: true }),
				location: labelService.getFolderLocationLabel(alternate)
			},
			{
				plain: 'repo',
				atOwnLocation: ['repo', 'repo'],
				optedOut: 'repo-alt',
				optedIn: 'repo-alt (wt)',
				identifier: 'repo-alt (wt)',
				location: 'wt'
			});
	});

	test('workspace labels of single folder, multi-root and empty workspaces are identical with a decorator that has no location, at every verbosity', () => {
		const workspaces = {
			folderUri: folder,
			folderWorkspace: new Workspace('id', [new WorkspaceFolder({ uri: folder, index: 0, name: 'repo' })]),
			multiRoot: new Workspace('id', [new WorkspaceFolder({ uri: folder, index: 0, name: 'repo' }), new WorkspaceFolder({ uri: alternate, index: 1, name: 'alt' })], URI.file('/work/my.code-workspace')),
			empty: new Workspace('id', []),
		};
		const verbosities = [undefined, Verbosity.SHORT, Verbosity.MEDIUM, Verbosity.LONG];
		const render = (withLocation: boolean | undefined) => Object.values(workspaces).map(workspace => verbosities.map(verbose => labelService.getWorkspaceLabel(workspace, { verbose, withLocation })));

		const withoutDecorator = [render(undefined), render(true)];
		register(new Map(), disposables.add(new Emitter<URI>()));
		const withDecorator = [render(undefined), render(true)];

		assert.deepStrictEqual(withDecorator, withoutDecorator);
	});

	test('the Agents window\'s workspace is labeled by its name, or like a folder window with exactly one folder; an editor window in Agents mode is labeled as any window', () => {
		const workspaceFile = TestEnvironmentService.agentSessionsWorkspace;
		const named = new BaseWorkspace('id', [], false, workspaceFile, () => false, 'Agents Window');
		const namedWithFolder = new BaseWorkspace('id', [new WorkspaceFolder({ uri: folder, index: 0, name: 'repo' })], false, workspaceFile, () => false, 'Agents Window');
		const namedWithFolders = new BaseWorkspace('id', [new WorkspaceFolder({ uri: folder, index: 0, name: 'repo' }), new WorkspaceFolder({ uri: alternate, index: 1, name: 'alt' })], false, workspaceFile, () => false, 'Agents Window');
		const verbosities = [undefined, Verbosity.SHORT, Verbosity.MEDIUM, Verbosity.LONG];
		const agentsModeLabelService = disposables.add(new LabelService(
			TestEnvironmentService,
			new AgentsModeContextService(),
			new TestPathService(),
			new TestRemoteAgentService(),
			disposables.add(new TestStorageService()),
			disposables.add(new TestLifecycleService()),
			uriIdentityService
		));

		assert.deepStrictEqual({
			named: verbosities.map(verbose => agentsModeLabelService.getWorkspaceLabel(named, { verbose })),
			namedWithFolder: agentsModeLabelService.getWorkspaceLabel(namedWithFolder),
			namedWithFolders: agentsModeLabelService.getWorkspaceLabel(namedWithFolders),
			unnamed: agentsModeLabelService.getWorkspaceLabel(new BaseWorkspace('id', [], false, workspaceFile, () => false)),
			editorModeWithFolder: labelService.getWorkspaceLabel(namedWithFolder),
			agentsModeFolderAtWorktree: agentsModeLabelService.getWorkspaceLabel(new BaseWorkspace('id', [new WorkspaceFolder({ uri: alternate, index: 0, name: 'repo' })], false, null, () => false, undefined, folder)),
			agentsModeWorkspaceFile: agentsModeLabelService.getWorkspaceLabel(new BaseWorkspace('id', [new WorkspaceFolder({ uri: folder, index: 0, name: 'repo' }), new WorkspaceFolder({ uri: alternate, index: 1, name: 'alt' })], false, URI.file('/work/my.code-workspace'), () => false)),
		}, {
			named: ['Agents Window', 'Agents Window', 'Agents Window', 'Agents Window'],
			namedWithFolder: 'repo',
			namedWithFolders: 'Agents Window',
			unnamed: '',
			editorModeWithFolder: 'agent-sessions (Workspace)',
			// An editor window in Agents mode shows a real workspace: a folder at a worktree is labeled by its own folder
			agentsModeFolderAtWorktree: 'repo',
			agentsModeWorkspaceFile: 'my (Workspace)',
		});
	});

	test('the Agents workspace labels its single folder by the folder\'s mounted name, keeping the suffix, verbosity and location', () => {
		const workspaceFile = TestEnvironmentService.agentSessionsWorkspace;
		const agentsModeLabelService = disposables.add(new LabelService(
			TestEnvironmentService,
			new AgentsModeContextService(),
			new TestPathService(),
			new TestRemoteAgentService(),
			disposables.add(new TestStorageService()),
			disposables.add(new TestLifecycleService()),
			uriIdentityService
		));
		agentsModeLabelService.registerFormatter({ scheme: 'vscode-remote', formatting: { label: '${path}', separator: '/', workspaceSuffix: 'SSH: host' } });
		const worktree = URI.file('/work/isolate-the-workspace');
		disposables.add(agentsModeLabelService.registerWorkspaceLabelDecorator({ onDidChange: Event.None, getFolderLocationLabel: uri => uri.toString() === worktree.toString() ? 'wt' : undefined }));
		const labels = (uri: URI, name: string) => {
			const workspace = new BaseWorkspace('id', [new WorkspaceFolder({ uri, index: 0, name })], false, workspaceFile, () => false, 'Agents Window');
			return {
				rootName: agentsModeLabelService.getWorkspaceLabel(workspace),
				rootNameShort: agentsModeLabelService.getWorkspaceLabel(workspace, { verbose: Verbosity.SHORT }),
				long: agentsModeLabelService.getWorkspaceLabel(workspace, { verbose: Verbosity.LONG }),
				withLocation: agentsModeLabelService.getWorkspaceLabel(workspace, { withLocation: true }),
			};
		};

		assert.deepStrictEqual({
			// A worktree is mounted with its repository's name
			worktree: labels(worktree, 'agent-host-protocol'),
			// A plain folder is mounted with its directory's name, even when its project is called otherwise
			plainFolder: labels(URI.file('/work/vscode2'), 'vscode2'),
			remoteFolder: labels(URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+host', path: '/work/repo' }), 'repo'),
		}, {
			worktree: { rootName: 'agent-host-protocol', rootNameShort: 'agent-host-protocol', long: agentsModeLabelService.getUriLabel(worktree), withLocation: 'agent-host-protocol (wt)' },
			plainFolder: { rootName: 'vscode2', rootNameShort: 'vscode2', long: agentsModeLabelService.getUriLabel(URI.file('/work/vscode2')), withLocation: 'vscode2' },
			remoteFolder: { rootName: 'repo [SSH: host]', rootNameShort: 'repo', long: '/work/repo [SSH: host]', withLocation: 'repo [SSH: host]' },
		});
	});

	test('a decorator change fires the formatters change event', () => {
		const onDidChange = disposables.add(new Emitter<URI>());
		register(new Map(), onDidChange);
		const schemes: string[] = [];
		disposables.add(labelService.onDidChangeFormatters(e => schemes.push(e.scheme)));

		onDidChange.fire(alternate);

		assert.deepStrictEqual(schemes, ['file']);
	});
});
