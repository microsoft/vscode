/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Barrier } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { basename, getComparisonKey } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileService, IFileStatWithMetadata } from '../../../../../platform/files/common/files.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { StringEdit } from '../../../../../editor/common/core/edits/stringEdit.js';
import { OffsetRange } from '../../../../../editor/common/core/ranges/offsetRange.js';
import { computeStringDiff } from '../../../../../editor/common/services/editorWebWorker.js';
import { IEditorWorkerService } from '../../../../../editor/common/services/editorWorker.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { BrowserViewSharingState, IBrowserViewWorkbenchService, IBrowserViewModel } from '../../../browserView/common/browserView.js';
import { BrowserEditorInput } from '../../../browserView/common/browserEditorInput.js';
import { BrowserViewUri } from '../../../../../platform/browserView/common/browserViewUri.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { ISharedWebContentExtractorService } from '../../../../../platform/webContentExtractor/common/webContentExtractor.js';
import { ChatAttachmentModel } from '../../browser/attachments/chatAttachmentModel.js';
import { ChatAttachmentResolveService, IChatAttachmentResolveService } from '../../browser/attachments/chatAttachmentResolveService.js';
import { createFileStat } from '../../../../test/common/workbenchTestServices.js';
import { getImageAttachmentLimit, IChatRequestVariableEntry, restorePasteVariableEntryFromAttachment } from '../../common/attachments/chatVariableEntries.js';
import { IAgentNetworkFilterService } from '../../../../../platform/networkFilter/common/networkFilterService.js';
import { BrowserViewStorageScope } from '../../../../../platform/browserView/common/browserView.js';

suite('ChatAttachmentResolveService', () => {
	const testDisposables = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;
	let service: ChatAttachmentResolveService;

	/**
	 * Map from directory URI string to children, simulating a file tree.
	 * Populated per-test to control the mock directory structure.
	 */
	let directoryTree: Map<string, { resource: URI; isFile: boolean; isDirectory: boolean; isSymbolicLink?: boolean }[]>;

	/**
	 * Set of file URI strings that should be treated as valid images
	 * by the mocked resolveImageEditorAttachContext.
	 */
	let imageFileUris: Set<string>;
	let knownBrowserViews: Map<string, BrowserEditorInput>;
	let fileStatCalls: number;

	setup(() => {
		instantiationService = testDisposables.add(new TestInstantiationService());
		directoryTree = new Map();
		imageFileUris = new Set();
		knownBrowserViews = new Map();
		fileStatCalls = 0;

		// Stub IFileService with resolve() that uses the directoryTree map
		instantiationService.stub(IFileService, {
			stat: async (resource: URI): Promise<IFileStatWithMetadata> => {
				fileStatCalls++;
				return createFileStat(resource, false, true, false);
			},
			resolve: async (resource: URI): Promise<IFileStatWithMetadata> => {
				const children = directoryTree.get(resource.toString());
				if (children !== undefined) {
					return createFileStat(resource, false, false, true, false, children);
				}
				// Treat as a file
				return createFileStat(resource, false, true, false);
			}
		});

		instantiationService.stub(IEditorService, { editors: [] });
		instantiationService.stub(IWorkbenchEnvironmentService, {});
		instantiationService.stub(IPathService, { defaultUriScheme: Schemas.file, fileURI: async path => URI.file(path) });
		instantiationService.stub(IModelService, { getModel: () => null });
		instantiationService.stub(ITextFileService, {
			read: async resource => ({ ...createFileStat(resource), encoding: 'utf8', value: 'start\nold\nend\n' })
		});
		instantiationService.stub(IEditorWorkerService, { computeStringEditFromDiff: computeStringDiff });
		instantiationService.stub(ILabelService, { getUriLabel: resource => basename(resource) });
		instantiationService.stub(ITextModelService, {});
		instantiationService.stub(IExtensionService, {});
		instantiationService.stub(IDialogService, {});
		instantiationService.stub(IBrowserViewWorkbenchService, { getKnownBrowserViews: () => knownBrowserViews });
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(IThemeService, new TestThemeService());
		instantiationService.stub(IAgentNetworkFilterService, { isEnabled: () => false });
		instantiationService.stub(ILogService, new NullLogService());

		service = instantiationService.createInstance(ChatAttachmentResolveService);

		// Override resolveImageEditorAttachContext to avoid DOM dependencies (canvas, Image, etc.)
		// and return a predictable image entry for files in the imageFileUris set.
		service.resolveImageEditorAttachContext = async (resource: URI): Promise<IChatRequestVariableEntry | undefined> => {
			if (imageFileUris.has(resource.toString())) {
				return {
					id: resource.toString(),
					name: resource.path.split('/').pop()!,
					value: new Uint8Array([1, 2, 3]),
					kind: 'image',
				};
			}
			return undefined;
		};
	});

	test('attaches a Git diff as a reviewable patch including unsaved edits, not a file reference', async () => {
		const resource = URI.file('/workspace/forecast.ts');
		const original = { resource: resource.with({ scheme: Schemas.git, query: JSON.stringify({ path: resource.fsPath, ref: 'HEAD' }) }) };
		const entry = await service.resolveDiffEditorAttachContext({
			label: 'forecast.ts (Working Tree)',
			original,
			modified: { resource, contents: 'start\nunsaved\nend\n' },
		});
		assert.ok(entry?.kind === 'paste');
		const restored = restorePasteVariableEntryFromAttachment({ label: entry.name, modelRepresentation: entry.code, _meta: entry._meta });
		const patch = '--- forecast.ts\n+++ forecast.ts\n@@ -1,3 +1,3 @@\n start\n-old\n+unsaved\n end\n';
		assert.deepStrictEqual({
			name: entry.name, editor: entry.diff?.editor, sources: entry.diff?.sourceUris, value: entry.value, code: entry.code,
			restored: [restored?.name, restored?.fileName, restored?.language, restored?.code],
		}, {
			name: 'forecast.ts (Working Tree)', sources: [resource], value: patch, code: patch,
			editor: { label: 'forecast.ts (Working Tree)', description: undefined, original, modified: { resource } },
			restored: ['forecast.ts (Working Tree)', 'forecast.ts.diff', 'diff', patch],
		});
	});

	test('uses the backing files of Git revisions for path checks but reopens the original editor URIs', async () => {
		const before = URI.file('/workspace/before.ts');
		const after = URI.file('/workspace/after.ts');
		const original = { resource: before.with({ scheme: Schemas.git, path: `${before.path}.git`, query: JSON.stringify({ path: before.fsPath, ref: '' }) }) };
		const modified = { resource: after.with({ scheme: Schemas.git, query: JSON.stringify({ path: after.fsPath, ref: 'HEAD' }) }) };
		const entry = await service.resolveDiffEditorAttachContext({ original, modified: { ...modified, contents: 'new\n' } });
		assert.ok(entry?.kind === 'paste');
		assert.deepStrictEqual([entry.diff?.sourceUris.map(uri => getComparisonKey(uri)), entry.fileName, entry.diff?.editor?.original, entry.diff?.editor?.modified], [
			[getComparisonKey(before), getComparisonKey(after)], 'before.ts-to-after.ts.diff', original, modified,
		]);
	});

	test('an ordinary comparison names both sides and snapshots the direction of changes', async () => {
		const original = { resource: URI.file('/workspace/metric.ts'), contents: 'degrees C\n' };
		const modified = { resource: URI.file('/workspace/imperial.ts'), contents: 'degrees F\n' };
		const entry = await service.resolveDiffEditorAttachContext({ original, modified });
		assert.ok(entry?.kind === 'paste');
		assert.deepStrictEqual([entry.name, entry.fileName, entry.diff?.sourceUris, entry.value], [
			'metric.ts ↔ imperial.ts',
			'metric.ts-to-imperial.ts.diff',
			[original.resource, modified.resource],
			'--- metric.ts\n+++ imperial.ts\n@@ -1,1 +1,1 @@\n-degrees C\n+degrees F\n',
		]);
	});

	test('keeps a complete replacement from a timed-out diff if the patch fits', async () => {
		instantiationService.stub(IEditorWorkerService, 'computeStringEditFromDiff', async (original: string, modified: string) => StringEdit.replace(OffsetRange.ofLength(original.length), modified));
		const compare = (length: number) => service.resolveDiffEditorAttachContext({
			original: { resource: URI.file('/left'), contents: 'a'.repeat(length) + '\n' },
			modified: { resource: URI.file('/right'), contents: 'b'.repeat(length) + '\n' },
		});
		assert.deepStrictEqual([(await compare(3))?.value, await compare(512 * 1024)], [
			'--- left\n+++ right\n@@ -1,1 +1,1 @@\n-aaa\n+bbb\n', undefined,
		]);
	});

	test('a foreign untitled URI is not resolved against this window', async () => {
		const entry = await service.resolveDiffEditorAttachContext({
			original: { resource: URI.file('/workspace/left.txt'), contents: 'left' },
			modified: { resource: URI.parse('untitled:Untitled-1') },
		});
		assert.strictEqual(entry, undefined);
	});

	test('keeps the diff extension when the combined names exceed the filesystem byte limit', async () => {
		const stem = 'ä'.repeat(65);
		const entry = await service.resolveDiffEditorAttachContext({
			original: { resource: URI.file(`/${stem}-a.ts`), contents: '' },
			modified: { resource: URI.file(`/${stem}-b.ts`), contents: 'new' },
		});
		assert.ok(entry?.kind === 'paste');
		assert.strictEqual(entry.fileName, 'comparison.diff');
	});

	test('identical comparisons fall back to files instead of a header-only patch', async () => {
		const compare = (before: string, after: string) => service.resolveDiffEditorAttachContext({
			original: { resource: URI.file('/left'), contents: before },
			modified: { resource: URI.file('/right'), contents: after },
		});
		assert.deepStrictEqual(await Promise.all([compare('', ''), compare('same\r\n', 'same\n')]), [undefined, undefined]);
	});

	test('empty and unterminated sides are distinct from blank lines in the attached patch', async () => {
		const diff = async (before: string, after: string) => {
			const entry = await service.resolveDiffEditorAttachContext({
				original: { resource: undefined, contents: before, label: 'left' },
				modified: { resource: undefined, contents: after, label: 'right' },
			});
			return entry?.value;
		};

		assert.deepStrictEqual(await Promise.all([diff('', 'line\n'), diff('line', 'line\n'), diff('line\n', '')]), [
			'--- left\n+++ right\n@@ -0,0 +1,1 @@\n+line\n',
			'--- left\n+++ right\n@@ -1,1 +1,1 @@\n-line\n\\ No newline at end of file\n+line\n',
			'--- left\n+++ right\n@@ -1,1 +0,0 @@\n-line\n',
		]);
	});

	test('resolves associated browser editor inputs through the live browser', async () => {
		const browserId = 'browser-id';
		const associatedResource = URI.file('/workspace/index.html');
		const browserEditor = testDisposables.add(instantiationService.createInstance(BrowserEditorInput, {
			id: browserId,
			associatedResource
		}, async () => {
			throw new Error('Unexpected browser editor resolution.');
		}));
		knownBrowserViews.set(browserId, browserEditor);
		let resolvedBrowserId: string | undefined;
		service.resolveBrowserViewAttachContext = async id => {
			resolvedBrowserId = id;
			return undefined;
		};

		await service.resolveEditorAttachContext({
			resource: associatedResource,
			options: { override: BrowserEditorInput.EDITOR_ID }
		});

		assert.deepStrictEqual({
			resolvedBrowserId,
			fileStatCalls
		}, {
			resolvedBrowserId: browserId,
			fileStatCalls: 0
		});
	});

	test('does not treat an unknown transferred browser editor as a file', async () => {
		const result = await service.resolveEditorAttachContext({
			resource: URI.file('/workspace/index.html'),
			options: { override: BrowserEditorInput.EDITOR_ID }
		});

		assert.deepStrictEqual({
			result,
			fileStatCalls
		}, {
			result: undefined,
			fileStatCalls: 0
		});
	});

	test('counts image filenames recursively without reading images or following symbolic links', async () => {
		const root = URI.file('/test/count');
		const sub = URI.file('/test/count/sub');
		directoryTree.set(root.toString(), [
			{ resource: URI.file('/test/count/a.PNG'), isFile: true, isDirectory: false },
			{ resource: URI.file('/test/count/readme.txt'), isFile: true, isDirectory: false },
			{ resource: URI.file('/test/count/link.jpg'), isFile: true, isDirectory: false, isSymbolicLink: true },
			{ resource: URI.file('/test/count/link'), isFile: false, isDirectory: true, isSymbolicLink: true },
			{ resource: sub, isFile: false, isDirectory: true },
		]);
		directoryTree.set(sub.toString(), [
			{ resource: URI.file('/test/count/sub/b.webp'), isFile: true, isDirectory: false },
		]);
		service.resolveImageEditorAttachContext = () => { throw new Error('Image should not be loaded'); };

		assert.deepStrictEqual({ count: await service.countDirectoryImages(root), fileStatCalls }, { count: 2, fileStatCalls: 0 });
	});

	test('stops counting once the largest model image limit is exceeded', async () => {
		const root = URI.file('/test/many');
		const unvisited = URI.file('/test/many/unvisited');
		directoryTree.set(root.toString(), [
			{ resource: unvisited, isFile: false, isDirectory: true },
			...Array.from({ length: 4641 }, (_, index) => ({ resource: URI.file(`/test/many/${index}.png`), isFile: true, isDirectory: false })),
		]);
		let resolveCalls = 0;
		instantiationService.stub(IFileService, {
			resolve: async (resource: URI) => {
				resolveCalls++;
				if (resource.toString() !== root.toString()) {
					throw new Error('Unexpected directory traversal');
				}
				return createFileStat(resource, false, false, true, false, directoryTree.get(resource.toString()));
			}
		});
		service = instantiationService.createInstance(ChatAttachmentResolveService);
		service.resolveImageEditorAttachContext = () => { throw new Error('Image should not be loaded'); };

		assert.deepStrictEqual({ count: await service.countDirectoryImages(root), resolveCalls }, { count: 21, resolveCalls: 1 });
	});

	test('preserves warning thresholds for Gemini and Claude', async () => {
		const results = [];
		for (const imageCount of [10, 11, 20, 21, 100]) {
			const root = URI.file(`/test/threshold-${imageCount}`);
			directoryTree.set(root.toString(), Array.from({ length: imageCount }, (_, index) => ({
				resource: URI.file(`${root.path}/${index}.png`), isFile: true, isDirectory: false,
			})));
			const count = await service.countDirectoryImages(root);
			results.push({
				count,
				geminiWarning: count > getImageAttachmentLimit({ family: 'gemini' })!,
				claudeWarning: count > getImageAttachmentLimit({ family: 'claude' })!,
			});
		}
		assert.deepStrictEqual(results, [
			{ count: 10, geminiWarning: false, claudeWarning: false },
			{ count: 11, geminiWarning: true, claudeWarning: false },
			{ count: 20, geminiWarning: true, claudeWarning: false },
			{ count: 21, geminiWarning: true, claudeWarning: true },
			{ count: 21, geminiWarning: true, claudeWarning: true },
		]);
	});

	test('reuses an in-flight count when a draft restores the same directory repeatedly', async () => {
		const root = URI.parse('test:/draft');
		const barrier = new Barrier();
		let resolveCalls = 0;
		instantiationService.stub(IFileService, {
			resolve: async (resource: URI) => {
				resolveCalls++;
				await barrier.wait();
				return createFileStat(resource, false, false, true, false, [
					{ resource: URI.parse('test:/draft/a.png'), isFile: true },
				]);
			}
		});
		service = instantiationService.createInstance(ChatAttachmentResolveService);
		instantiationService.stub(IChatAttachmentResolveService, service);
		instantiationService.stub(ISharedWebContentExtractorService, {});
		const model = testDisposables.add(instantiationService.createInstance(ChatAttachmentModel));
		const attachment: IChatRequestVariableEntry = { kind: 'directory', id: 'session-folder:test:/draft', name: 'draft', value: root };
		model.addContext(attachment);
		model.clearAndSetContext(attachment);
		model.clearAndSetContext(attachment);
		const changed = Event.toPromise(model.onDidChange);

		barrier.open();
		await changed;
		assert.deepStrictEqual({ resolveCalls, attachments: model.attachments }, {
			resolveCalls: 1,
			attachments: [{ ...attachment, imageCount: 1 }],
		});
	});

	test('does not overwrite a newer count when a scan completes', async () => {
		const root = URI.parse('test:/draft');
		const barrier = new Barrier();
		instantiationService.stub(IFileService, {
			resolve: async (resource: URI) => {
				await barrier.wait();
				return createFileStat(resource, false, false, true, false, []);
			}
		});
		service = instantiationService.createInstance(ChatAttachmentResolveService);
		instantiationService.stub(IChatAttachmentResolveService, service);
		instantiationService.stub(ISharedWebContentExtractorService, {});
		const model = testDisposables.add(instantiationService.createInstance(ChatAttachmentModel));
		const attachment: IChatRequestVariableEntry = { kind: 'directory', id: 'draft', name: 'draft', value: root };
		model.addContext(attachment);
		const pending = service.countDirectoryImages(root);
		model.updateContext([], [{ ...attachment, imageCount: 3 }]);

		barrier.open();
		await pending;
		assert.deepStrictEqual(model.attachments, [{ ...attachment, imageCount: 3 }]);
	});

	test('retries a directory count after a failed scan', async () => {
		const root = URI.file('/test/retry');
		let resolveCalls = 0;
		instantiationService.stub(IFileService, {
			resolve: async (resource: URI) => {
				if (++resolveCalls === 1) {
					throw new Error('Permission denied');
				}
				return createFileStat(resource, false, false, true, false, []);
			}
		});
		service = instantiationService.createInstance(ChatAttachmentResolveService);

		await assert.rejects(service.countDirectoryImages(root), /Permission denied/);
		assert.deepStrictEqual({ count: await service.countDirectoryImages(root), resolveCalls }, { count: 0, resolveCalls: 2 });
	});

	test('continues counting after a descendant directory cannot be resolved', async () => {
		const root = URI.file('/test/root');
		const missing = URI.file('/test/root/missing');
		const sibling = URI.file('/test/root/sibling');
		const warnings: string[] = [];
		instantiationService.stub(ILogService, new class extends NullLogService {
			override warn(message: string): void { warnings.push(message); }
		}());
		instantiationService.stub(IFileService, {
			resolve: async (resource: URI) => {
				if (resource.path === missing.path) {
					throw new Error('Directory not found');
				}
				const children = resource.path === root.path
					? [
						{ resource: sibling, isDirectory: true },
						{ resource: missing, isDirectory: true },
						...Array.from({ length: 11 }, (_, index) => ({ resource: URI.file(`/test/root/${index}.png`), isFile: true })),
					]
					: [{ resource: URI.file('/test/root/sibling/other.jpg'), isFile: true }];
				return createFileStat(resource, false, false, true, false, children);
			}
		});
		service = instantiationService.createInstance(ChatAttachmentResolveService);

		assert.deepStrictEqual({ count: await service.countDirectoryImages(root), warnings }, {
			count: 12,
			warnings: ['[ChatAttachmentResolveService] Failed to count images in directory'],
		});
	});

	test('returns empty array for empty directory', async () => {
		const dirUri = URI.file('/test/empty-dir');
		directoryTree.set(dirUri.toString(), []);

		const result = await service.resolveDirectoryImages(dirUri);
		assert.deepStrictEqual(result, []);
	});

	test('returns image entries for image files in directory', async () => {
		const dirUri = URI.file('/test/images-dir');
		const pngUri = URI.file('/test/images-dir/photo.png');
		const jpgUri = URI.file('/test/images-dir/photo.jpg');
		const txtUri = URI.file('/test/images-dir/readme.txt');

		directoryTree.set(dirUri.toString(), [
			{ resource: pngUri, isFile: true, isDirectory: false },
			{ resource: jpgUri, isFile: true, isDirectory: false },
			{ resource: txtUri, isFile: true, isDirectory: false },
		]);
		imageFileUris.add(pngUri.toString());
		imageFileUris.add(jpgUri.toString());

		const result = await service.resolveDirectoryImages(dirUri);
		assert.strictEqual(result.length, 2);
		assert.ok(result.every(e => e.kind === 'image'));
		const names = result.map(e => e.name).sort();
		assert.deepStrictEqual(names, ['photo.jpg', 'photo.png']);
	});

	test('ignores non-image files', async () => {
		const dirUri = URI.file('/test/text-dir');
		const txtUri = URI.file('/test/text-dir/file.txt');
		const tsUri = URI.file('/test/text-dir/index.ts');

		directoryTree.set(dirUri.toString(), [
			{ resource: txtUri, isFile: true, isDirectory: false },
			{ resource: tsUri, isFile: true, isDirectory: false },
		]);

		const result = await service.resolveDirectoryImages(dirUri);
		assert.deepStrictEqual(result, []);
	});

	test('recursively discovers images in subdirectories', async () => {
		const rootUri = URI.file('/test/root');
		const subDirUri = URI.file('/test/root/subdir');
		const deepDirUri = URI.file('/test/root/subdir/deep');

		const rootPng = URI.file('/test/root/logo.png');
		const subPng = URI.file('/test/root/subdir/banner.webp');
		const deepJpg = URI.file('/test/root/subdir/deep/photo.jpeg');
		const deepTxt = URI.file('/test/root/subdir/deep/notes.txt');

		directoryTree.set(rootUri.toString(), [
			{ resource: rootPng, isFile: true, isDirectory: false },
			{ resource: subDirUri, isFile: false, isDirectory: true },
		]);
		directoryTree.set(subDirUri.toString(), [
			{ resource: subPng, isFile: true, isDirectory: false },
			{ resource: deepDirUri, isFile: false, isDirectory: true },
		]);
		directoryTree.set(deepDirUri.toString(), [
			{ resource: deepJpg, isFile: true, isDirectory: false },
			{ resource: deepTxt, isFile: true, isDirectory: false },
		]);

		imageFileUris.add(rootPng.toString());
		imageFileUris.add(subPng.toString());
		imageFileUris.add(deepJpg.toString());

		const result = await service.resolveDirectoryImages(rootUri);
		assert.strictEqual(result.length, 3);
		assert.ok(result.every(e => e.kind === 'image'));
		const names = result.map(e => e.name).sort();
		assert.deepStrictEqual(names, ['banner.webp', 'logo.png', 'photo.jpeg']);
	});

	test('handles unreadable directory gracefully', async () => {
		const dirUri = URI.file('/test/unreadable');
		// Override resolve to throw for this URI
		instantiationService.stub(IFileService, {
			resolve: async (resource: URI): Promise<IFileStatWithMetadata> => {
				if (resource.toString() === dirUri.toString()) {
					throw new Error('Permission denied');
				}
				return createFileStat(resource, false, true, false);
			}
		});
		// Re-create service with the new stub
		service = instantiationService.createInstance(ChatAttachmentResolveService);
		service.resolveImageEditorAttachContext = async (resource: URI): Promise<IChatRequestVariableEntry | undefined> => {
			if (imageFileUris.has(resource.toString())) {
				return {
					id: resource.toString(),
					name: resource.path.split('/').pop()!,
					value: new Uint8Array([1, 2, 3]),
					kind: 'image',
				};
			}
			return undefined;
		};

		const result = await service.resolveDirectoryImages(dirUri);
		assert.deepStrictEqual(result, []);
	});

	test('handles mixed directory with images and non-images', async () => {
		const dirUri = URI.file('/test/mixed');
		const gifUri = URI.file('/test/mixed/animation.gif');
		const jsUri = URI.file('/test/mixed/script.js');
		const bmpUri = URI.file('/test/mixed/icon.bmp');

		directoryTree.set(dirUri.toString(), [
			{ resource: gifUri, isFile: true, isDirectory: false },
			{ resource: jsUri, isFile: true, isDirectory: false },
			{ resource: bmpUri, isFile: true, isDirectory: false },
		]);
		imageFileUris.add(gifUri.toString());
		imageFileUris.add(bmpUri.toString());
		// bmp is NOT in CHAT_ATTACHABLE_IMAGE_MIME_TYPES (only png, jpg, jpeg, gif, webp)
		// so it should be skipped by the regex even though it would resolve successfully

		const result = await service.resolveDirectoryImages(dirUri);
		assert.strictEqual(result.length, 1);
		assert.strictEqual(result[0].name, 'animation.gif');
	});
});

suite('ChatAttachmentResolveService - resolveBrowserViewAttachContext', () => {
	const testDisposables = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;
	let service: ChatAttachmentResolveService;
	let browserViews: Map<string, Partial<BrowserEditorInput>>;

	setup(() => {
		instantiationService = testDisposables.add(new TestInstantiationService());
		browserViews = new Map();

		instantiationService.stub(IFileService, {
			resolve: async (resource: URI) => createFileStat(resource, false, true, false),
		});
		instantiationService.stub(IEditorService, {});
		instantiationService.stub(ITextModelService, {});
		instantiationService.stub(IExtensionService, {});
		instantiationService.stub(IDialogService, {});
		instantiationService.stub(IBrowserViewWorkbenchService, {
			getKnownBrowserViews: () => browserViews as Map<string, BrowserEditorInput>,
		});
		instantiationService.stub(IAgentNetworkFilterService, { isEnabled: () => true });
		instantiationService.stub(ILogService, new NullLogService());

		service = instantiationService.createInstance(ChatAttachmentResolveService);
	});

	function makeMockEditor(id: string, opts: { sharingState: BrowserViewSharingState; storageScope?: BrowserViewStorageScope; shareResult?: IBrowserViewModel | false }): Partial<BrowserEditorInput> {
		const resource = BrowserViewUri.forId(id);
		const model: Partial<IBrowserViewModel> = {
			id,
			sharingState: opts.sharingState,
			storageScope: opts.storageScope ?? BrowserViewStorageScope.Agent,
		};
		model.setSharedWithAgent = async () => opts.shareResult === false ? undefined : opts.shareResult ?? model as IBrowserViewModel;
		return {
			id,
			resource,
			model: model as IBrowserViewModel,
			getName: () => `Page ${id}`,
			getTitle: () => `Title ${id}`,
			resolve: async () => model as IBrowserViewModel,
		};
	}

	test('returns undefined for unknown browser id', async () => {
		const result = await service.resolveBrowserViewAttachContext('nonexistent');
		assert.strictEqual(result, undefined);
	});

	test('returns entry when already shared', async () => {
		const editor = makeMockEditor('b1', { sharingState: BrowserViewSharingState.Shared });
		browserViews.set('b1', editor);

		const result = await service.resolveBrowserViewAttachContext('b1');
		assert.ok(result);
		assert.strictEqual(result.kind, 'browserView');
		assert.strictEqual(result.browserId, 'b1');
		assert.strictEqual(result.name, 'Page b1');
	});

	test('prompts for sharing when NotShared and user accepts', async () => {
		const editor = makeMockEditor('b2', { sharingState: BrowserViewSharingState.Available });
		browserViews.set('b2', editor);

		const result = await service.resolveBrowserViewAttachContext('b2');
		assert.ok(result);
		assert.strictEqual(result.kind, 'browserView');
		assert.strictEqual(result.browserId, 'b2');
	});

	test('returns undefined when NotShared and user denies', async () => {
		const editor = makeMockEditor('b3', { sharingState: BrowserViewSharingState.Available, shareResult: false });
		browserViews.set('b3', editor);

		const result = await service.resolveBrowserViewAttachContext('b3');
		assert.strictEqual(result, undefined);
	});

	test('attaches the shareable copy returned by the model', async () => {
		const sharedEditor = makeMockEditor('shared-copy', { sharingState: BrowserViewSharingState.Shared });
		const editor = makeMockEditor('original', { sharingState: BrowserViewSharingState.Available, shareResult: sharedEditor.model });
		browserViews.set('original', editor);
		browserViews.set('shared-copy', sharedEditor);

		const result = await service.resolveBrowserViewAttachContext('original');

		assert.deepStrictEqual({
			id: result?.id,
			browserId: result?.browserId,
			name: result?.name,
		}, {
			id: BrowserViewUri.forId('shared-copy').toString(),
			browserId: 'shared-copy',
			name: 'Page shared-copy',
		});
	});

	test('returns undefined when restricted by network policy', async () => {
		const editor = makeMockEditor('restricted', { sharingState: BrowserViewSharingState.BlockedByNetworkPolicy });
		browserViews.set('restricted', editor);

		const result = await service.resolveBrowserViewAttachContext('restricted');
		assert.strictEqual(result, undefined);
	});

	test('resolves model if not yet resolved', async () => {
		const resource = BrowserViewUri.forId('b4');
		const model: Partial<IBrowserViewModel> = {
			id: 'b4',
			sharingState: BrowserViewSharingState.Shared,
			storageScope: BrowserViewStorageScope.Agent,
		};
		let resolved = false;
		const editor: Partial<BrowserEditorInput> = {
			id: 'b4',
			resource,
			model: undefined, // model not yet resolved
			getName: () => 'Unresolved Page',
			getTitle: () => 'Unresolved Title',
			resolve: async () => {
				resolved = true;
				(editor as Partial<BrowserEditorInput>).model = model as IBrowserViewModel;
				return model as IBrowserViewModel;
			},
		};
		browserViews.set('b4', editor);

		const result = await service.resolveBrowserViewAttachContext('b4');
		assert.ok(resolved, 'resolve() should have been called');
		assert.ok(result);
		assert.strictEqual(result.kind, 'browserView');
	});
});
