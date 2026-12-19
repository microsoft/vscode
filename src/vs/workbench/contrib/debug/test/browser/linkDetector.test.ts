/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { isHTMLAnchorElement } from '../../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ITunnelService } from '../../../../../platform/tunnel/common/tunnel.js';
import { WorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { IFileService, IFileStatWithMetadata } from '../../../../../platform/files/common/files.js';
import { IResourceEditorInput } from '../../../../../platform/editor/common/editor.js';
import { timeout } from '../../../../../base/common/async.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { DebugLinkHoverBehavior, fileLinkToUri, LinkDetector } from '../../browser/linkDetector.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { IHighlight } from '../../../../../base/browser/ui/highlightedlabel/highlightedLabel.js';

suite('Debug - Link Detector', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let linkDetector: LinkDetector;

	/**
	 * Instantiate a {@link LinkDetector} for use by the functions being tested.
	 */
	setup(() => {
		const instantiationService: TestInstantiationService = <TestInstantiationService>workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(ITunnelService, { canTunnel: () => false });
		linkDetector = instantiationService.createInstance(LinkDetector);
	});

	/**
	 * Assert that a given Element is an anchor element.
	 *
	 * @param element The Element to verify.
	 */
	function assertElementIsLink(element: Element) {
		assert(isHTMLAnchorElement(element));
	}

	test('noLinks', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = 'I am a string';
		const expectedOutput = '<span>I am a string</span>';
		const output = linkDetector.linkify(input, hoverBehavior);

		assert.strictEqual(0, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual(expectedOutput, output.outerHTML);
		hoverBehavior.store.dispose();
	});

	test('trailingNewline', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = 'I am a string\n';
		const expectedOutput = '<span>I am a string\n</span>';
		const output = linkDetector.linkify(input, hoverBehavior);

		assert.strictEqual(0, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual(expectedOutput, output.outerHTML);
		hoverBehavior.store.dispose();
	});

	test('trailingNewlineSplit', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = 'I am a string\n';
		const expectedOutput = '<span>I am a string\n</span>';
		const output = linkDetector.linkify(input, hoverBehavior, true);

		assert.strictEqual(0, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual(expectedOutput, output.outerHTML);
		hoverBehavior.store.dispose();
	});

	test('singleLineLink', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = isWindows ? 'C:\\foo\\bar.js:12:34' : '/Users/foo/bar.js:12:34';
		const expectedOutput = isWindows ? '<span><a tabindex="0">C:\\foo\\bar.js:12:34<\/a><\/span>' : '<span><a tabindex="0">/Users/foo/bar.js:12:34<\/a><\/span>';
		const output = linkDetector.linkify(input, hoverBehavior);

		assert.strictEqual(1, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual('A', output.firstElementChild!.tagName);
		assert.strictEqual(expectedOutput, output.outerHTML);
		assertElementIsLink(output.firstElementChild!);
		assert.strictEqual(isWindows ? 'C:\\foo\\bar.js:12:34' : '/Users/foo/bar.js:12:34', output.firstElementChild!.textContent);
		hoverBehavior.store.dispose();
	});

	test('allows links with @ (#282635)', () => {
		if (!isWindows) {
			const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
			const input = '(/home/alexey_korepov/projects/dt2/playwright/node_modules/.pnpm/playwright-core@1.57.0/node_modules/playwright-core/lib/client/errors.js:56:16)';
			const expectedOutput = '<span>(<a tabindex="0">/home/alexey_korepov/projects/dt2/playwright/node_modules/.pnpm/playwright-core@1.57.0/node_modules/playwright-core/lib/client/errors.js:56:16</a>)</span>';
			const output = linkDetector.linkify(input, hoverBehavior);

			assert.strictEqual(expectedOutput, output.outerHTML);
			assert.strictEqual(1, output.children.length);
			hoverBehavior.store.dispose();
		}
	});

	test('relativeLink', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = '\./foo/bar.js';
		const expectedOutput = '<span>\./foo/bar.js</span>';
		const output = linkDetector.linkify(input, hoverBehavior);

		assert.strictEqual(0, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual(expectedOutput, output.outerHTML);
		hoverBehavior.store.dispose();
	});

	test('relativeLinkWithWorkspace', async () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = '\./foo/bar.js';
		const output = linkDetector.linkify(input, hoverBehavior, false, new WorkspaceFolder({ uri: URI.file('/path/to/workspace'), name: 'ws', index: 0 }));
		assert.strictEqual('SPAN', output.tagName);
		assert.ok(output.outerHTML.indexOf('link') >= 0);
		hoverBehavior.store.dispose();
	});

	test('singleLineLinkAndText', function () {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = isWindows ? 'The link: C:/foo/bar.js:12:34' : 'The link: /Users/foo/bar.js:12:34';
		const expectedOutput = /^<span>The link: <a tabindex="0">.*\/foo\/bar.js:12:34<\/a><\/span>$/;
		const output = linkDetector.linkify(input, hoverBehavior);

		assert.strictEqual(1, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual('A', output.children[0].tagName);
		assert(expectedOutput.test(output.outerHTML));
		assertElementIsLink(output.children[0]);
		assert.strictEqual(isWindows ? 'C:/foo/bar.js:12:34' : '/Users/foo/bar.js:12:34', output.children[0].textContent);
		hoverBehavior.store.dispose();
	});

	test('singleLineMultipleLinks', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = isWindows ? 'Here is a link C:/foo/bar.js:12:34 and here is another D:/boo/far.js:56:78' :
			'Here is a link /Users/foo/bar.js:12:34 and here is another /Users/boo/far.js:56:78';
		const expectedOutput = /^<span>Here is a link <a tabindex="0">.*\/foo\/bar.js:12:34<\/a> and here is another <a tabindex="0">.*\/boo\/far.js:56:78<\/a><\/span>$/;
		const output = linkDetector.linkify(input, hoverBehavior);

		assert.strictEqual(2, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual('A', output.children[0].tagName);
		assert.strictEqual('A', output.children[1].tagName);
		assert(expectedOutput.test(output.outerHTML));
		assertElementIsLink(output.children[0]);
		assertElementIsLink(output.children[1]);
		assert.strictEqual(isWindows ? 'C:/foo/bar.js:12:34' : '/Users/foo/bar.js:12:34', output.children[0].textContent);
		assert.strictEqual(isWindows ? 'D:/boo/far.js:56:78' : '/Users/boo/far.js:56:78', output.children[1].textContent);
		hoverBehavior.store.dispose();
	});

	test('multilineNoLinks', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = 'Line one\nLine two\nLine three';
		const expectedOutput = /^<span><span>Line one\n<\/span><span>Line two\n<\/span><span>Line three<\/span><\/span>$/;
		const output = linkDetector.linkify(input, hoverBehavior, true);

		assert.strictEqual(3, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual('SPAN', output.children[0].tagName);
		assert.strictEqual('SPAN', output.children[1].tagName);
		assert.strictEqual('SPAN', output.children[2].tagName);
		assert(expectedOutput.test(output.outerHTML));
		hoverBehavior.store.dispose();
	});

	test('multilineTrailingNewline', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = 'I am a string\nAnd I am another\n';
		const expectedOutput = '<span><span>I am a string\n<\/span><span>And I am another\n<\/span><\/span>';
		const output = linkDetector.linkify(input, hoverBehavior, true);

		assert.strictEqual(2, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual('SPAN', output.children[0].tagName);
		assert.strictEqual('SPAN', output.children[1].tagName);
		assert.strictEqual(expectedOutput, output.outerHTML);
		hoverBehavior.store.dispose();
	});

	test('multilineWithLinks', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = isWindows ? 'I have a link for you\nHere it is: C:/foo/bar.js:12:34\nCool, huh?' :
			'I have a link for you\nHere it is: /Users/foo/bar.js:12:34\nCool, huh?';
		const expectedOutput = /^<span><span>I have a link for you\n<\/span><span>Here it is: <a tabindex="0">.*\/foo\/bar.js:12:34<\/a>\n<\/span><span>Cool, huh\?<\/span><\/span>$/;
		const output = linkDetector.linkify(input, hoverBehavior, true);

		assert.strictEqual(3, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual('SPAN', output.children[0].tagName);
		assert.strictEqual('SPAN', output.children[1].tagName);
		assert.strictEqual('SPAN', output.children[2].tagName);
		assert.strictEqual('A', output.children[1].children[0].tagName);
		assert(expectedOutput.test(output.outerHTML));
		assertElementIsLink(output.children[1].children[0]);
		assert.strictEqual(isWindows ? 'C:/foo/bar.js:12:34' : '/Users/foo/bar.js:12:34', output.children[1].children[0].textContent);
		hoverBehavior.store.dispose();
	});

	test('highlightNoLinks', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = 'I am a string';
		const highlights: IHighlight[] = [{ start: 2, end: 5 }];
		const expectedOutput = '<span>I <span class="highlight">am </span>a string</span>';
		const output = linkDetector.linkify(input, hoverBehavior, false, undefined, false, highlights);

		assert.strictEqual(1, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual(expectedOutput, output.outerHTML);
		hoverBehavior.store.dispose();
	});

	test('highlightWithLink', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = isWindows ? 'C:\\foo\\bar.js:12:34' : '/Users/foo/bar.js:12:34';
		const highlights: IHighlight[] = [{ start: 0, end: 5 }];
		const expectedOutput = isWindows ? '<span><a tabindex="0"><span class="highlight">C:\\fo</span>o\\bar.js:12:34</a></span>' : '<span><a tabindex="0"><span class="highlight">/User</span>s/foo/bar.js:12:34</a></span>';
		const output = linkDetector.linkify(input, hoverBehavior, false, undefined, false, highlights);

		assert.strictEqual(1, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual('A', output.firstElementChild!.tagName);
		assert.strictEqual(expectedOutput, output.outerHTML);
		assertElementIsLink(output.firstElementChild!);
		hoverBehavior.store.dispose();
	});

	test('highlightOverlappingLinkStart', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = isWindows ? 'C:\\foo\\bar.js:12:34' : '/Users/foo/bar.js:12:34';
		const highlights: IHighlight[] = [{ start: 0, end: 10 }];
		const expectedOutput = isWindows ? '<span><a tabindex="0"><span class="highlight">C:\\foo\\bar</span>.js:12:34</a></span>' : '<span><a tabindex="0"><span class="highlight">/Users/foo</span>/bar.js:12:34</a></span>';
		const output = linkDetector.linkify(input, hoverBehavior, false, undefined, false, highlights);

		assert.strictEqual(1, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual('A', output.firstElementChild!.tagName);
		assert.strictEqual(expectedOutput, output.outerHTML);
		assertElementIsLink(output.firstElementChild!);
		hoverBehavior.store.dispose();
	});

	test('highlightOverlappingLinkEnd', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = isWindows ? 'C:\\foo\\bar.js:12:34' : '/Users/foo/bar.js:12:34';
		const highlights: IHighlight[] = [{ start: 10, end: 20 }];
		const expectedOutput = isWindows ? '<span><a tabindex="0">C:\\foo\\bar<span class="highlight">.js:12:34</span></a></span>' : '<span><a tabindex="0">/Users/foo<span class="highlight">/bar.js:12</span>:34</a></span>';
		const output = linkDetector.linkify(input, hoverBehavior, false, undefined, false, highlights);

		assert.strictEqual(1, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual('A', output.firstElementChild!.tagName);
		assert.strictEqual(expectedOutput, output.outerHTML);
		assertElementIsLink(output.firstElementChild!);
		hoverBehavior.store.dispose();
	});

	test('highlightOverlappingLinkStartAndEnd', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = isWindows ? 'C:\\foo\\bar.js:12:34' : '/Users/foo/bar.js:12:34';
		const highlights: IHighlight[] = [{ start: 5, end: 15 }];
		const expectedOutput = isWindows ? '<span><a tabindex="0">C:\\fo<span class="highlight">o\\bar.js:1</span>2:34</a></span>' : '<span><a tabindex="0">/User<span class="highlight">s/foo/bar.</span>js:12:34</a></span>';
		const output = linkDetector.linkify(input, hoverBehavior, false, undefined, false, highlights);

		assert.strictEqual(1, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual('A', output.firstElementChild!.tagName);
		assert.strictEqual(expectedOutput, output.outerHTML);
		assertElementIsLink(output.firstElementChild!);
		hoverBehavior.store.dispose();
	});

	test('csharpStackTraceFormatWithLine', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = isWindows ? 'C:\\foo\\bar.cs:line 6' : '/Users/foo/bar.cs:line 6';
		const expectedOutput = isWindows ? '<span><a tabindex="0">C:\\foo\\bar.cs:line 6<\/a><\/span>' : '<span><a tabindex="0">/Users/foo/bar.cs:line 6<\/a><\/span>';
		const output = linkDetector.linkify(input, hoverBehavior);

		assert.strictEqual(1, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual('A', output.firstElementChild!.tagName);
		assert.strictEqual(expectedOutput, output.outerHTML);
		assertElementIsLink(output.firstElementChild!);
		assert.strictEqual(isWindows ? 'C:\\foo\\bar.cs:line 6' : '/Users/foo/bar.cs:line 6', output.firstElementChild!.textContent);
		hoverBehavior.store.dispose();
	});

	test('csharpStackTraceFormatWithLineAndColumn', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = isWindows ? 'C:\\foo\\bar.cs:line 6:10' : '/Users/foo/bar.cs:line 6:10';
		const expectedOutput = isWindows ? '<span><a tabindex="0">C:\\foo\\bar.cs:line 6:10<\/a><\/span>' : '<span><a tabindex="0">/Users/foo/bar.cs:line 6:10<\/a><\/span>';
		const output = linkDetector.linkify(input, hoverBehavior);

		assert.strictEqual(1, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual('A', output.firstElementChild!.tagName);
		assert.strictEqual(expectedOutput, output.outerHTML);
		assertElementIsLink(output.firstElementChild!);
		assert.strictEqual(isWindows ? 'C:\\foo\\bar.cs:line 6:10' : '/Users/foo/bar.cs:line 6:10', output.firstElementChild!.textContent);
		hoverBehavior.store.dispose();
	});

	test('mixedStackTraceFormats', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = isWindows ? 'C:\\foo\\bar.js:12:34 and C:\\baz\\qux.cs:line 6' :
			'/Users/foo/bar.js:12:34 and /Users/baz/qux.cs:line 6';
		// Use flexible path separator matching for cross-platform compatibility
		const expectedOutput = isWindows ?
			/^<span><a tabindex="0">.*\\foo\\bar\.js:12:34<\/a> and <a tabindex="0">.*\\baz\\qux\.cs:line 6<\/a><\/span>$/ :
			/^<span><a tabindex="0">.*\/foo\/bar\.js:12:34<\/a> and <a tabindex="0">.*\/baz\/qux\.cs:line 6<\/a><\/span>$/;
		const output = linkDetector.linkify(input, hoverBehavior);

		assert.strictEqual(2, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assert.strictEqual('A', output.children[0].tagName);
		assert.strictEqual('A', output.children[1].tagName);
		assert(expectedOutput.test(output.outerHTML));
		assertElementIsLink(output.children[0]);
		assertElementIsLink(output.children[1]);
		assert.strictEqual(isWindows ? 'C:\\foo\\bar.js:12:34' : '/Users/foo/bar.js:12:34', output.children[0].textContent);
		assert.strictEqual(isWindows ? 'C:\\baz\\qux.cs:line 6' : '/Users/baz/qux.cs:line 6', output.children[1].textContent);
		hoverBehavior.store.dispose();
	});

	test('fileUriWithLineAndColumn', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = isWindows ? 'file:///c:/foo/bar.js:12:34' : 'file:///Users/foo/bar.js:12:34';
		const output = linkDetector.linkify(input, hoverBehavior);

		assert.strictEqual(1, output.children.length);
		assert.strictEqual('SPAN', output.tagName);
		assertElementIsLink(output.firstElementChild!);
		// the whole URI, including the `:line:column` suffix, is part of the link
		assert.strictEqual(input, output.firstElementChild!.textContent);
		hoverBehavior.store.dispose();
	});

	test('fileUriWithoutLineAndColumn', () => {
		const hoverBehavior = { type: DebugLinkHoverBehavior.None, store: new DisposableStore() };
		const input = isWindows ? 'file:///c:/foo/bar.js' : 'file:///Users/foo/bar.js';
		const output = linkDetector.linkify(input, hoverBehavior);

		assert.strictEqual(1, output.children.length);
		assertElementIsLink(output.firstElementChild!);
		assert.strictEqual(input, output.firstElementChild!.textContent);
		hoverBehavior.store.dispose();
	});
});

suite('Debug - Link Detector - fileLinkToUri', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const nativeSep = isWindows ? '\\' : '/';

	test('keeps the file scheme for a plain file URI', () => {
		const input = URI.parse(isWindows ? 'file:///c:/foo/bar.js' : 'file:///Users/foo/bar.js');
		const actual = fileLinkToUri(input, nativeSep);

		assert.strictEqual(actual.scheme, Schemas.file);
		assert.strictEqual(actual.path, isWindows ? '/c:/foo/bar.js' : '/Users/foo/bar.js');
	});

	test('does not read the drive letter as a scheme (#334283)', () => {
		// `URI.parse` on the file system path `c:/foo/bar.js` yields scheme `c`
		// and drops the drive letter, which left the link unopenable. This holds
		// on every host OS, so the case is not guarded by `isWindows`.
		const input = URI.parse('file:///c:/foo/bar.js');
		const actual = fileLinkToUri(input, nativeSep);

		assert.strictEqual(actual.scheme, Schemas.file);
		assert.notStrictEqual(actual.scheme, 'c');
		assert.strictEqual(actual.path, '/c:/foo/bar.js');
	});

	test('round-trips a URI that already had its line and column stripped', () => {
		const withSuffix = URI.parse(isWindows ? 'file:///c:/foo/bar.js:12:34' : 'file:///Users/foo/bar.js:12:34');
		const stripped = withSuffix.with({ path: withSuffix.path.replace(/:\d+:\d+$/, '') });
		const actual = fileLinkToUri(stripped, nativeSep);

		assert.strictEqual(actual.scheme, Schemas.file);
		assert.strictEqual(actual.path, isWindows ? '/c:/foo/bar.js' : '/Users/foo/bar.js');
	});

	test('normalizes separators when the remote uses posix paths', () => {
		const input = URI.parse(isWindows ? 'file:///c:/foo/../foo/bar.js' : 'file:///Users/foo/../foo/bar.js');
		const actual = fileLinkToUri(input, '/');

		assert.strictEqual(actual.scheme, Schemas.file);
		assert.strictEqual(actual.path, isWindows ? '/c:/foo/bar.js' : '/Users/foo/bar.js');
	});
});

suite('Debug - Link Detector - remote', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const localFile = URI.file(isWindows ? 'C:\\foo\\bar.js' : '/foo/bar.js');
	const remoteFile = localFile.with({ scheme: Schemas.vscodeRemote, authority: 'test+test' });

	/**
	 * Ctrl+clicks each link in a remote window where only xisting files can be
	 * stat'ed, and returns the resources that got opened.
	 */
	async function openLinks(inputs: string[], existing: URI[]): Promise<string[]> {
		const instantiationService = <TestInstantiationService>workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(ITunnelService, { canTunnel: () => false });
		instantiationService.stub(IWorkbenchEnvironmentService, { remoteAuthority: 'test+test' });
		instantiationService.stub(IFileService, {
			stat: async (resource: URI) => existing.some(e => e.toString() === resource.toString()) ? { isDirectory: false } as IFileStatWithMetadata : Promise.reject(new Error('not found'))
		});
		const opened: string[] = [];
		instantiationService.stub(IEditorService, 'openEditor', async (editor: IResourceEditorInput) => { opened.push(editor.resource.toString()); return undefined; });
		const linkDetector = instantiationService.createInstance(LinkDetector);

		const store = disposables.add(new DisposableStore());
		for (const input of inputs) {
			const output = linkDetector.linkify(input, { type: DebugLinkHoverBehavior.None, store });
			await timeout(0);
			output.firstElementChild!.dispatchEvent(new MouseEvent('click', { ctrlKey: true, metaKey: true }));
			await timeout(0);
		}
		return opened;
	}

	test('prefers the remote file and falls back to the local one (#111143)', async () => {
		const inputs = [localFile.fsPath, localFile.toString()];
		assert.deepStrictEqual({
			remoteExists: await openLinks(inputs, [remoteFile, localFile]),
			onlyLocalExists: await openLinks(inputs, [localFile]),
		}, {
			remoteExists: [remoteFile.toString(), remoteFile.toString()],
			onlyLocalExists: [localFile.toString(), localFile.toString()],
		});
	});

	test('preserves explicit file authorities', async () => {
		if (!isWindows) {
			return;
		}

		const uncFile = URI.parse('file://fileserver/share/foo.js');
		const remoteUncFile = uncFile.with({ scheme: Schemas.vscodeRemote, authority: 'test+test' });
		assert.deepStrictEqual(
			await openLinks([uncFile.toString()], [remoteUncFile, uncFile]),
			[uncFile.toString()]
		);
	});
});