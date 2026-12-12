/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Dimension, getWindow } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ITextResourceConfigurationService } from '../../../../editor/common/services/textResourceConfiguration.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { FileService } from '../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { IWebWorkerService } from '../../../../platform/webWorker/browser/webWorkerService.js';
import { IMAGE_PREVIEW_ZOOM_TOOLBAR_SETTING } from '../../../contrib/mediaPreview/common/mediaPreview.js';
import { ImagePreviewEditor } from '../../../contrib/mediaPreview/browser/imagePreviewEditor.js';
import { ImagePreviewEditorInput } from '../../../contrib/mediaPreview/browser/imagePreviewEditorInput.js';
import { IImageViewerViewState } from '../../../contrib/mediaPreview/browser/imageViewer.js';
import { ICustomEditorLabelService } from '../../../services/editor/common/customEditorLabelService.js';
import { IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IFilesConfigurationService } from '../../../services/filesConfiguration/common/filesConfigurationService.js';
import { TestTextResourceConfigurationService } from '../workbenchTestServices.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices, waitForFixtureCondition } from './fixtureUtils.js';

const EDITOR_WIDTH = 600;
const EDITOR_HEIGHT = 400;

/**
 * A landscape that is larger than the editor, so that it is scaled down to fit.
 */
function createLandscapePng(): VSBuffer {
	const canvas = mainWindow.document.createElement('canvas');
	canvas.width = 1200;
	canvas.height = 800;
	const ctx = canvas.getContext('2d')!;

	const sky = ctx.createLinearGradient(0, 0, 0, canvas.height);
	sky.addColorStop(0, 'rgb(70, 130, 200)');
	sky.addColorStop(1, 'rgb(190, 220, 245)');
	ctx.fillStyle = sky;
	ctx.fillRect(0, 0, canvas.width, canvas.height);

	ctx.fillStyle = 'rgb(250, 200, 60)';
	ctx.beginPath();
	ctx.arc(900, 220, 110, 0, 2 * Math.PI);
	ctx.fill();

	ctx.fillStyle = 'rgb(60, 140, 80)';
	ctx.beginPath();
	ctx.moveTo(0, 800);
	ctx.lineTo(350, 380);
	ctx.lineTo(700, 800);
	ctx.fill();

	ctx.fillStyle = 'rgb(40, 110, 60)';
	ctx.beginPath();
	ctx.moveTo(450, 800);
	ctx.lineTo(850, 450);
	ctx.lineTo(1200, 800);
	ctx.fill();

	const base64 = canvas.toDataURL('image/png').split(',')[1];
	return VSBuffer.wrap(Uint8Array.from(atob(base64), c => c.charCodeAt(0)));
}

interface IImagePreviewFixtureOptions {
	/**
	 * How the zoom toolbar is revealed: by the pointer over the preview, or by keyboard focus on
	 * its Zoom In button.
	 */
	readonly toolbar: 'hovered' | 'focused';
	readonly viewState?: IImageViewerViewState;
}

async function renderImagePreview(context: ComponentFixtureContext, options: IImagePreviewFixtureOptions): Promise<void> {
	const { container, disposableStore, theme } = context;
	container.style.width = `${EDITOR_WIDTH}px`;
	container.style.height = `${EDITOR_HEIGHT}px`;

	const fileService = disposableStore.add(new FileService(new NullLogService()));
	disposableStore.add(fileService.registerProvider(Schemas.file, disposableStore.add(new InMemoryFileSystemProvider())));
	const resource = URI.file('/images/landscape.png');
	await fileService.writeFile(resource, createLandscapePng());

	const instantiationService = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: registration => {
			registerWorkbenchServices(registration);
			registration.defineInstance(IFileService, fileService);
			registration.defineInstance(ITextResourceConfigurationService, new TestTextResourceConfigurationService(new TestConfigurationService()));
			registration.definePartialInstance(IFilesConfigurationService, { onDidChangeReadonly: Event.None });
			registration.definePartialInstance(ICustomEditorLabelService, { onDidChange: Event.None, getName: () => undefined });
			registration.defineInstance(IEditorService, new class extends mock<IEditorService>() { }());
			registration.defineInstance(IEditorGroupsService, new class extends mock<IEditorGroupsService>() { }());
			registration.defineInstance(IFileDialogService, new class extends mock<IFileDialogService>() { }());
			registration.defineInstance(IWebWorkerService, new class extends mock<IWebWorkerService>() { }());
		},
	});

	const group = new class extends mock<IEditorGroup>() {
		override windowId = mainWindow.vscodeWindowId;
	}();
	await (instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(IMAGE_PREVIEW_ZOOM_TOOLBAR_SETTING, true);
	const editor = disposableStore.add(instantiationService.createInstance(ImagePreviewEditor, group));
	editor.create(container);
	editor.layout(new Dimension(EDITOR_WIDTH, EDITOR_HEIGHT));

	// Stands in for the pointer over the preview, which headless screenshots can't produce
	const preview = container.querySelector<HTMLElement>('.image-preview-editor')!;
	preview.classList.toggle('hovered', options.toolbar === 'hovered');

	const input = disposableStore.add(instantiationService.createInstance(ImagePreviewEditorInput, resource, undefined));
	await editor.setInput(input, { viewState: options.viewState }, {}, CancellationToken.None);
	if (!editor.imageViewer?.hasImage) {
		throw new Error('The image preview fixture failed to load its image');
	}
	await preview.querySelector('img')!.decode();

	const toolbar = preview.querySelector<HTMLElement>('.image-zoom-toolbar')!;
	if (options.toolbar === 'focused') {
		context.focus(toolbar.querySelector<HTMLElement>('.codicon-zoom-in')!);
	}
	// Without forced focus, the focused fixture shows the toolbar only once it is hovered or focused
	if (options.toolbar === 'hovered' || context.overrideFocus) {
		await waitForFixtureCondition(() => getWindow(toolbar).getComputedStyle(toolbar).opacity === '1', 'The image zoom toolbar did not show');
	}
}

export default defineThemedFixtureGroup({ path: 'mediaPreview/' }, {
	ImagePreviewWholeImage: defineComponentFixture({
		deferPaint: true,
		virtualTime: { enabled: false },
		render: ctx => renderImagePreview(ctx, { toolbar: 'hovered' }),
	}),
	ImagePreviewZoomedIn: defineComponentFixture({
		deferPaint: true,
		virtualTime: { enabled: false },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: ctx => renderImagePreview(ctx, { toolbar: 'hovered', viewState: { scale: 1.5, scrollLeft: 1000, scrollTop: 100 } }),
	}),
	ImagePreviewToolbarFocused: defineComponentFixture({
		deferPaint: true,
		virtualTime: { enabled: false },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: ctx => renderImagePreview(ctx, { toolbar: 'focused', viewState: { scale: 0.5, scrollLeft: 0, scrollTop: 0 } }),
	}),
});
