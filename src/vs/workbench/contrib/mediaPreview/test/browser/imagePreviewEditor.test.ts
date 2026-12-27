/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { TestClipboardService } from '../../../../../platform/clipboard/test/common/testClipboardService.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService, TestExperimentConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileChangesEvent, FileChangeType, IFileContent, IFileService, IFileStatWithMetadata } from '../../../../../platform/files/common/files.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { TestEditorGroupView, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { TestFileService } from '../../../../test/common/workbenchTestServices.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { IWebWorkerService } from '../../../../../platform/webWorker/browser/webWorkerService.js';
import { IMAGE_PREVIEW_ZOOM_TOOLBAR_SETTING } from '../../common/mediaPreview.js';
import { ImagePreviewEditor } from '../../browser/imagePreviewEditor.js';
import { ImagePreviewEditorInput } from '../../browser/imagePreviewEditorInput.js';

interface ImagePreviewEditorTestAccessor {
	_reloadImage(input: ImagePreviewEditorInput, initialViewState: undefined): Promise<void>;
}

function createPng(width: number, height: number): VSBuffer {
	const canvas = $<HTMLCanvasElement>('canvas');
	canvas.width = width;
	canvas.height = height;
	canvas.getContext('2d')!.fillRect(0, 0, width, height);
	const base64 = canvas.toDataURL('image/png').split(',')[1];
	return VSBuffer.wrap(Uint8Array.from(atob(base64), c => c.charCodeAt(0)));
}

/**
 * Resolves once the editor shows an image with the given width.
 */
function whenImageWidth(editor: ImagePreviewEditor, width: number, disposables: DisposableStore): Promise<void> {
	return Event.toPromise(Event.filter(editor.onDidChangeImageInfo, () => editor.imageViewer?.naturalSize?.width === width), disposables);
}

suite('Media Preview - ImagePreviewEditor', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a pending reload does not replace a newer image', async () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IClipboardService, new TestClipboardService());
		instantiationService.stub(IWebWorkerService, new class extends mock<IWebWorkerService>() { }());

		const imageA = URI.file('/images/a.png');
		const imageB = URI.file('/images/b.png');
		const contents = new ResourceMap<VSBuffer>([[imageA, createPng(40, 20)], [imageB, createPng(10, 10)]]);
		let pendingRead: DeferredPromise<IFileContent> | undefined;
		const fileService = instantiationService.get(IFileService);
		fileService.readFile = async resource => {
			if (pendingRead) {
				const read = pendingRead;
				pendingRead = undefined;
				return read.p;
			}
			const value = contents.get(resource)!;
			return { resource, value, size: value.byteLength } as IFileContent;
		};

		const container = $('div');
		container.style.width = '400px';
		container.style.height = '400px';
		mainWindow.document.body.appendChild(container);
		disposables.add({ dispose: () => container.remove() });

		const editor = disposables.add(instantiationService.createInstance(ImagePreviewEditor, new TestEditorGroupView(1)));
		editor.create(container);
		const inputA = disposables.add(instantiationService.createInstance(ImagePreviewEditorInput, imageA, undefined));
		const inputB = disposables.add(instantiationService.createInstance(ImagePreviewEditorInput, imageB, undefined));

		await editor.setInput(inputA, undefined, {}, CancellationToken.None);

		// Start reloading image A, then switch to image B before the reload's read completes
		pendingRead = new DeferredPromise<IFileContent>();
		const staleRead = pendingRead;
		const reload = (editor as unknown as ImagePreviewEditorTestAccessor)._reloadImage(inputA, undefined);
		await editor.setInput(inputB, undefined, {}, CancellationToken.None);
		const imageAContent = contents.get(imageA)!;
		await staleRead.complete({ resource: imageA, value: imageAContent, size: imageAContent.byteLength } as IFileContent);
		await reload;

		assert.deepStrictEqual({
			input: editor.input?.resource?.toString(),
			naturalSize: editor.imageViewer?.naturalSize,
			fileSize: editor.fileSize,
		}, {
			input: imageB.toString(),
			naturalSize: { width: 10, height: 10 },
			fileSize: contents.get(imageB)!.byteLength,
		});
	});

	test('reloads an image that changes while it is loading', async () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IClipboardService, new TestClipboardService());
		instantiationService.stub(IWebWorkerService, new class extends mock<IWebWorkerService>() { }());

		const image = URI.file('/images/generated.png');
		const versions = [createPng(40, 20), createPng(10, 10)];
		const initialRead = new DeferredPromise<IFileContent>();
		const initialReadStarted = new DeferredPromise<void>();
		let reads = 0;
		const onDidChange = disposables.add(new Emitter<FileChangesEvent>());
		const fileService = instantiationService.get(IFileService);
		fileService.createWatcher = () => ({ onDidChange: onDidChange.event, dispose: () => { } });
		fileService.readFile = async resource => {
			if (reads++ === 0) {
				initialReadStarted.complete();
				return initialRead.p;
			}
			return { resource, value: versions[1], size: versions[1].byteLength } as IFileContent;
		};

		const container = $('div');
		mainWindow.document.body.appendChild(container);
		disposables.add({ dispose: () => container.remove() });

		const editor = disposables.add(instantiationService.createInstance(ImagePreviewEditor, new TestEditorGroupView(1)));
		editor.create(container);
		const input = disposables.add(instantiationService.createInstance(ImagePreviewEditorInput, image, undefined));

		const reloaded = whenImageWidth(editor, 10, disposables);

		// The file changes after the initial read started but before it completed
		const setInput = editor.setInput(input, undefined, {}, CancellationToken.None);
		await initialReadStarted.p;
		onDidChange.fire(new FileChangesEvent([{ resource: image, type: FileChangeType.UPDATED }], false));
		await initialRead.complete({ resource: image, value: versions[0], size: versions[0].byteLength } as IFileContent);
		await setInput;
		await reloaded;

		assert.deepStrictEqual({ reads, naturalSize: editor.imageViewer?.naturalSize }, { reads: 2, naturalSize: { width: 10, height: 10 } });
	});

	test('reloads an image on changes that are not reported to its watcher', async () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IClipboardService, new TestClipboardService());
		instantiationService.stub(IWebWorkerService, new class extends mock<IWebWorkerService>() { }());

		// Extension file systems report changes to `IFileService.onDidFilesChange` only
		const image = URI.from({ scheme: 'extension-fs', path: '/images/generated.png' });
		const versions = [createPng(40, 20), createPng(10, 10)];
		let reads = 0;
		const fileService = instantiationService.get(IFileService) as TestFileService;
		fileService.readFile = async resource => {
			const value = versions[Math.min(reads++, 1)];
			return { resource, value, size: value.byteLength } as IFileContent;
		};

		const container = $('div');
		mainWindow.document.body.appendChild(container);
		disposables.add({ dispose: () => container.remove() });

		const editor = disposables.add(instantiationService.createInstance(ImagePreviewEditor, new TestEditorGroupView(1)));
		editor.create(container);
		const input = disposables.add(instantiationService.createInstance(ImagePreviewEditorInput, image, undefined));
		await editor.setInput(input, undefined, {}, CancellationToken.None);

		const reloaded = whenImageWidth(editor, 10, disposables);
		fileService.fireFileChanges(new FileChangesEvent([{ resource: image, type: FileChangeType.UPDATED }], false));
		await reloaded;

		assert.deepStrictEqual({ reads, naturalSize: editor.imageViewer?.naturalSize }, { reads: 2, naturalSize: { width: 10, height: 10 } });
	});

	test('copies the displayed image even if the file changed since', async () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const clipboardService = new TestClipboardService();
		instantiationService.stub(IClipboardService, clipboardService);
		instantiationService.stub(IWebWorkerService, new class extends mock<IWebWorkerService>() { }());

		const image = URI.file('/images/generated.png');
		const displayed = createPng(40, 20);
		let current = displayed;
		const fileService = instantiationService.get(IFileService);
		fileService.readFile = async resource => ({ resource, value: current, size: current.byteLength } as IFileContent);

		const container = $('div');
		mainWindow.document.body.appendChild(container);
		disposables.add({ dispose: () => container.remove() });

		const editor = disposables.add(instantiationService.createInstance(ImagePreviewEditor, new TestEditorGroupView(1)));
		editor.create(container);
		const input = disposables.add(instantiationService.createInstance(ImagePreviewEditorInput, image, undefined));
		await editor.setInput(input, undefined, {}, CancellationToken.None);

		// The file changes, but the preview hasn't reloaded yet
		current = createPng(10, 10);
		await editor.imageViewer?.copyImage();

		const written = clipboardService.writtenImage;
		assert.strictEqual(!!written && VSBuffer.wrap(written).equals(displayed), true);
	});

	test('the zoom toolbar shows when enabled and zooms in and back to fit', async () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IClipboardService, new TestClipboardService());
		instantiationService.stub(IWebWorkerService, new class extends mock<IWebWorkerService>() { }());
		const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;

		const image = URI.file('/images/small.png');
		const content = createPng(40, 20);
		const fileService = instantiationService.get(IFileService);
		fileService.readFile = async resource => ({ resource, value: content, size: content.byteLength } as IFileContent);

		const container = $('div');
		container.style.width = '400px';
		container.style.height = '400px';
		mainWindow.document.body.appendChild(container);
		disposables.add({ dispose: () => container.remove() });

		const editor = disposables.add(instantiationService.createInstance(ImagePreviewEditor, new TestEditorGroupView(1)));
		editor.create(container);
		const input = disposables.add(instantiationService.createInstance(ImagePreviewEditorInput, image, undefined));
		await editor.setInput(input, undefined, {}, CancellationToken.None);

		const shownByDefault = !!container.querySelector('.image-zoom-toolbar');
		await configurationService.setUserConfiguration(IMAGE_PREVIEW_ZOOM_TOOLBAR_SETTING, true);
		configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(key: string) { return key === IMAGE_PREVIEW_ZOOM_TOOLBAR_SETTING; }
		}());

		const toolbar = container.querySelector<HTMLElement>('.image-zoom-toolbar')!;
		const getState = () => ({
			scale: editor.imageViewer?.scale,
			buttons: [...toolbar.querySelectorAll('.action-label')].map(button => button.getAttribute('aria-label')),
			canZoomToFit: !toolbar.querySelector('.codicon-screen-normal')?.classList.contains('disabled'),
		});

		const fitted = getState();
		toolbar.querySelector<HTMLElement>('.codicon-zoom-in')!.click();
		const zoomedIn = getState();
		toolbar.querySelector<HTMLElement>('.codicon-screen-normal')!.click();

		assert.deepStrictEqual({ shownByDefault, fitted, zoomedIn, fittedAgain: getState() }, {
			shownByDefault: false,
			fitted: {
				scale: 'fit',
				buttons: ['Zoom Out', 'Image Zoom: Whole Image, Select Zoom Level', 'Zoom In', 'Zoom to Fit'],
				canZoomToFit: false,
			},
			zoomedIn: {
				scale: 1.5,
				buttons: ['Zoom Out', 'Image Zoom: 150%, Select Zoom Level', 'Zoom In', 'Zoom to Fit'],
				canZoomToFit: true,
			},
			fittedAgain: {
				scale: 'fit',
				buttons: ['Zoom Out', 'Image Zoom: Whole Image, Select Zoom Level', 'Zoom In', 'Zoom to Fit'],
				canZoomToFit: false,
			},
		});
	});

	test('keeps keyboard focus in the preview when the image or the zoom toolbar can no longer be shown', async () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IClipboardService, new TestClipboardService());
		instantiationService.stub(IWebWorkerService, new class extends mock<IWebWorkerService>() { }());
		const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		await configurationService.setUserConfiguration(IMAGE_PREVIEW_ZOOM_TOOLBAR_SETTING, true);

		const image = URI.file('/images/generated.png');
		const valid = createPng(40, 20);
		const broken = VSBuffer.fromString('not an image');
		let current = valid;
		const fileService = instantiationService.get(IFileService);
		fileService.readFile = async resource => ({ resource, value: current, size: current.byteLength } as IFileContent);

		const container = $('div');
		const outside = $<HTMLInputElement>('input');
		mainWindow.document.body.append(container, outside);
		disposables.add({ dispose: () => { container.remove(); outside.remove(); } });

		const editor = disposables.add(instantiationService.createInstance(ImagePreviewEditor, new TestEditorGroupView(1)));
		editor.create(container);
		const input = disposables.add(instantiationService.createInstance(ImagePreviewEditorInput, image, undefined));
		await editor.setInput(input, undefined, {}, CancellationToken.None);

		const reload = (content: VSBuffer) => {
			current = content;
			return (editor as unknown as ImagePreviewEditorTestAccessor)._reloadImage(input, undefined);
		};
		const getFocused = () => {
			const focused = mainWindow.document.activeElement;
			return focused === outside ? 'outside' : focused === editor.imageViewer?.element ? 'image' : focused?.textContent;
		};
		const focusZoomIn = () => {
			const zoomIn = container.querySelector<HTMLElement>('.image-zoom-toolbar .codicon-zoom-in')!;
			zoomIn.tabIndex = 0;
			zoomIn.focus();
			return zoomIn;
		};

		outside.focus();
		await reload(broken);
		const focusedOutside = getFocused();

		// Zoomed in, so that failing to decode also resets the zoom, which hides the toolbar first
		await reload(valid);
		focusZoomIn().click();
		await reload(broken);
		const focusedInZoomedToolbar = getFocused();

		await reload(valid);
		focusZoomIn();
		await configurationService.setUserConfiguration(IMAGE_PREVIEW_ZOOM_TOOLBAR_SETTING, false);
		configurationService.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(key: string) { return key === IMAGE_PREVIEW_ZOOM_TOOLBAR_SETTING; }
		}());

		assert.deepStrictEqual({ focusedOutside, focusedInZoomedToolbar, focusedInRemovedToolbar: getFocused() }, {
			focusedOutside: 'outside',
			focusedInZoomedToolbar: 'Open in Text Editor',
			focusedInRemovedToolbar: 'image',
		});
	});

	test('logs the zoom toolbar experiment trigger once an image shows, unless the user configured the toolbar', async () => {
		const showImage = async (configurationService: TestConfigurationService) => {
			const disposables = store.add(new DisposableStore());
			const instantiationService = workbenchInstantiationService(undefined, disposables);
			instantiationService.stub(IClipboardService, new TestClipboardService());
			instantiationService.stub(IWebWorkerService, new class extends mock<IWebWorkerService>() { }());
			instantiationService.stub(IConfigurationService, configurationService);
			const telemetryService = new TestExperimentTriggerTelemetryService();
			instantiationService.stub(ITelemetryService, telemetryService);

			const image = URI.file('/images/small.png');
			const content = createPng(40, 20);
			const fileService = instantiationService.get(IFileService);
			fileService.readFile = async resource => ({ resource, value: content, size: content.byteLength } as IFileContent);

			const container = $('div');
			mainWindow.document.body.appendChild(container);
			disposables.add({ dispose: () => container.remove() });

			const editor = disposables.add(instantiationService.createInstance(ImagePreviewEditor, new TestEditorGroupView(1)));
			editor.create(container);
			const triggersBeforeImage = [...telemetryService.triggers];
			const input = disposables.add(instantiationService.createInstance(ImagePreviewEditorInput, image, undefined));
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			return { beforeImage: triggersBeforeImage, afterImage: telemetryService.triggers };
		};

		const treatmentName = `config.${IMAGE_PREVIEW_ZOOM_TOOLBAR_SETTING}`;
		assert.deepStrictEqual({
			control: await showImage(new TestExperimentConfigurationService({ [IMAGE_PREVIEW_ZOOM_TOOLBAR_SETTING]: false })),
			treatment: await showImage(new TestExperimentConfigurationService({ [IMAGE_PREVIEW_ZOOM_TOOLBAR_SETTING]: true })),
			configured: await showImage(new TestExperimentConfigurationService({}, { [IMAGE_PREVIEW_ZOOM_TOOLBAR_SETTING]: true })),
		}, {
			control: { beforeImage: [], afterImage: [treatmentName] },
			treatment: { beforeImage: [], afterImage: [treatmentName] },
			configured: { beforeImage: [], afterImage: [] },
		});
	});

	test('shows Git LFS pointers as a message within the editor', async () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IClipboardService, new TestClipboardService());
		instantiationService.stub(IWebWorkerService, new class extends mock<IWebWorkerService>() { }());

		const image = URI.from({ scheme: Schemas.git, path: '/images/stored-in-lfs.png' });
		const pointer = VSBuffer.fromString('version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345\n');
		const fileService = instantiationService.get(IFileService);
		fileService.stat = async resource => ({ resource, size: pointer.byteLength } as IFileStatWithMetadata);
		fileService.readFile = async resource => ({ resource, value: pointer, size: pointer.byteLength } as IFileContent);

		const container = $('div');
		mainWindow.document.body.appendChild(container);
		disposables.add({ dispose: () => container.remove() });

		const editor = disposables.add(instantiationService.createInstance(ImagePreviewEditor, new TestEditorGroupView(1)));
		editor.create(container);
		const input = disposables.add(instantiationService.createInstance(ImagePreviewEditorInput, image, undefined));
		await editor.setInput(input, undefined, {}, CancellationToken.None);

		assert.deepStrictEqual({
			hasImage: editor.imageViewer?.hasImage,
			showsMessage: container.querySelector('.image-preview-editor')?.classList.contains('has-message'),
			message: container.querySelector('.image-preview-message .editor-placeholder-label-container')?.textContent,
		}, {
			hasImage: false,
			showsMessage: true,
			message: 'The image is stored with Git LFS and is not available for preview.',
		});
	});
});
