/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/imageCarousel.css';
import '../common/imageCarouselConfiguration.js';
import { localize, localize2 } from '../../../../nls.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorExtensions, IEditorFactoryRegistry, IEditorSerializer } from '../../../common/editor.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ImageCarouselEditor, ImageCarouselMarkingUpContext } from './imageCarouselEditor.js';
import { ImageCarouselEditorInput } from './imageCarouselEditorInput.js';
import { OPEN_IMAGE_CAROUSEL_COMMAND_ID, toImageCarouselCollectionArgs } from './imageCarouselCommand.js';
import { ICarouselImage, IImageCarouselCollection } from './imageCarouselTypes.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { ExplorerFolderContext } from '../../files/common/files.js';
import { IExplorerService } from '../../files/browser/files.js';
import { ResourceContextKey } from '../../../common/contextkeys.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { getMediaMime } from '../../../../base/common/mime.js';
import { URI } from '../../../../base/common/uri.js';
import { basename, dirname, extname } from '../../../../base/common/resources.js';
import { ResourceSet } from '../../../../base/common/map.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';

// --- Editor Pane Registration ---

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(
		ImageCarouselEditor,
		ImageCarouselEditor.ID,
		localize('imageCarouselEditor', "Images Preview")
	),
	[
		new SyncDescriptor(ImageCarouselEditorInput)
	]
);

// --- Serializer ---

class ImageCarouselEditorInputSerializer implements IEditorSerializer {
	canSerialize(): boolean {
		return false;
	}

	serialize(): string | undefined {
		return undefined;
	}

	deserialize(): ImageCarouselEditorInput | undefined {
		return undefined;
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory)
	.registerEditorSerializer(ImageCarouselEditorInput.ID, ImageCarouselEditorInputSerializer);

// --- Actions ---

class OpenImageInCarouselAction extends Action2 {
	constructor() {
		super({
			id: OPEN_IMAGE_CAROUSEL_COMMAND_ID,
			title: localize2('openImageInCarousel', "Open in Images Preview"),
			f1: false
		});
	}

	async run(accessor: ServicesAccessor, args?: unknown): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const collectionArgs = toImageCarouselCollectionArgs(args);
		if (!collectionArgs) {
			return;
		}

		const input = new ImageCarouselEditorInput(collectionArgs.collection, collectionArgs.startIndex);
		await editorService.openEditor(input, { pinned: true });
	}
}

registerAction2(OpenImageInCarouselAction);

/**
 * Cancels the markup of an image on Escape, like the markup's own Escape. This command keeps the modal editor's Escape
 * from closing the Images Preview instead, so that the user sees the image again.
 */
class CancelImageMarkUpAction extends Action2 {
	constructor() {
		super({
			// Not a `workbench.` command, which modal editors would block.
			id: 'imageCarousel.cancelMarkUp',
			title: localize2('imageCarousel.cancelMarkUp', "Cancel Marking Up Image"),
			precondition: ImageCarouselMarkingUpContext,
			keybinding: {
				primary: KeyCode.Escape,
				// Above every Escape keybinding of `workbench.action.closeModalEditor`.
				weight: KeybindingWeight.WorkbenchContrib + 20,
				when: ImageCarouselMarkingUpContext,
			},
		});
	}

	run(accessor: ServicesAccessor): void {
		for (const editorPane of accessor.get(IEditorService).visibleEditorPanes) {
			if (editorPane instanceof ImageCarouselEditor && editorPane.isMarkingUp) {
				editorPane.cancelMarkUp();
			}
		}
	}
}

registerAction2(CancelImageMarkUpAction);

// --- Explorer Context Menu Integration ---

/** Supported media (image + video) extensions for the carousel explorer context menu. */
const MEDIA_EXTENSION_REGEX = /^\.(png|jpg|jpeg|jpe|gif|webp|svg|bmp|ico|mp4|webm|mov)$/i;

function isMediaResource(uri: URI): boolean {
	return MEDIA_EXTENSION_REGEX.test(extname(uri));
}

async function collectImageFilesFromFolder(fileService: IFileService, folderUri: URI): Promise<URI[]> {
	const stat = await fileService.resolve(folderUri);
	const imageUris: URI[] = [];
	if (stat.children) {
		for (const child of stat.children) {
			if (child.isFile && isMediaResource(child.resource)) {
				imageUris.push(child.resource);
			}
		}
	}
	imageUris.sort((a, b) => basename(a).localeCompare(basename(b)));
	return imageUris;
}

function createImageEntries(uris: URI[]): ICarouselImage[] {
	return uris.map(uri => ({
		id: generateUuid(),
		name: basename(uri),
		mimeType: getMediaMime(uri.path) ?? 'image/png',
		uri,
	}));
}

class OpenImagesInCarouselFromExplorerAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.openImagesInCarousel',
			title: localize2('openImagesInCarousel', "Open in Images Preview"),
			f1: false,
			menu: [{
				id: MenuId.ExplorerContext,
				group: 'navigation',
				order: 25,
				when: ContextKeyExpr.and(
					ContextKeyExpr.has('config.imageCarousel.explorerContextMenu.enabled'),
					ContextKeyExpr.or(
						ExplorerFolderContext,
						ContextKeyExpr.regex(ResourceContextKey.Extension.key, MEDIA_EXTENSION_REGEX),
					),
				),
			}],
		});
	}

	async run(accessor: ServicesAccessor, resource?: URI, selectionArg?: unknown): Promise<void> {
		const explorerService = accessor.get(IExplorerService);
		const fileService = accessor.get(IFileService);
		const editorService = accessor.get(IEditorService);
		const notificationService = accessor.get(INotificationService);
		const contextService = accessor.get(IWorkspaceContextService);

		const explicitResources = Array.isArray(selectionArg) && selectionArg.length > 0 && selectionArg.every(URI.isUri)
			? selectionArg
			: URI.isUri(resource) ? [resource] : undefined;
		const targetResources = explicitResources && explorerService.hasViewFocus?.() === false
			? explicitResources
			: undefined;

		let imageUris: URI[] = [];
		let startUri: URI | undefined;

		try {
			let targets: { resource: URI; isDirectory: boolean }[] | undefined;
			if (targetResources) {
				targets = await Promise.all(targetResources.map(async targetResource => {
					const stat = await fileService.stat(targetResource);
					return { resource: stat.resource, isDirectory: stat.isDirectory };
				}));
			} else {
				const context = explorerService.getContext(true);
				if (context.length === 0) {
					// Empty-space right-click: the explorer passes the workspace root
					// as the resource argument. Fall back to the first workspace folder
					// when no resource is available.
					let folderUri: URI | undefined;
					if (URI.isUri(resource)) {
						folderUri = resource;
					} else {
						const folders = contextService.getWorkspace().folders;
						if (folders.length > 0) {
							folderUri = folders[0].uri;
						}
					}

					if (folderUri) {
						imageUris = await collectImageFilesFromFolder(fileService, folderUri);
					}
				} else {
					targets = context.map(item => ({ resource: item.resource, isDirectory: item.isDirectory }));
				}
			}

			if (targets) {
				const hasSingleImageFile = targets.length === 1 && !targets[0].isDirectory && isMediaResource(targets[0].resource);

				if (hasSingleImageFile) {
					// Single image: show all sibling images in the same folder with
					// the selected image focused
					startUri = targets[0].resource;
					const parentUri = dirname(targets[0].resource);
					imageUris = await collectImageFilesFromFolder(fileService, parentUri);
				} else {
					// Multiple items or a folder: collect images from selection,
					// deduplicating in case a folder and its children are both selected
					const seen = new ResourceSet();
					for (const item of targets) {
						if (item.isDirectory) {
							const folderImages = await collectImageFilesFromFolder(fileService, item.resource);
							for (const uri of folderImages) {
								if (!seen.has(uri)) {
									seen.add(uri);
									imageUris.push(uri);
								}
							}
						} else if (isMediaResource(item.resource)) {
							if (!seen.has(item.resource)) {
								seen.add(item.resource);
								imageUris.push(item.resource);
								if (!startUri) {
									startUri = item.resource;
								}
							}
						}
					}
				}
			}
		} catch {
			notificationService.error(localize('folderReadError', "Could not read folder contents."));
			return;
		}

		if (imageUris.length === 0) {
			notificationService.info(localize('noImagesFound', "No images found in this folder."));
			return;
		}

		const images = createImageEntries(imageUris);

		let startIndex = 0;
		if (startUri) {
			const idx = images.findIndex(img => img.uri?.toString() === startUri!.toString());
			if (idx >= 0) {
				startIndex = idx;
			}
		}

		const collection: IImageCarouselCollection = {
			id: generateUuid(),
			title: localize('imageCarousel.explorerTitle', "Images Preview"),
			sections: [{
				title: '',
				images,
			}],
		};

		const input = new ImageCarouselEditorInput(collection, startIndex);
		await editorService.openEditor(input, { pinned: true });
	}
}

registerAction2(OpenImagesInCarouselFromExplorerAction);
