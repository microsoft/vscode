/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/binaryFileEditor.css';
import { $, addDisposableListener, EventType } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { HoverStyle } from '../../../../../base/browser/ui/hover/hover.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { cancelOnDispose, CancellationToken } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { PagedModel } from '../../../../../base/common/paging.js';
import { language } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { SortBy, SortOrder } from '../../../../../platform/extensionManagement/common/extensionManagement.js';
import { IExtensionRecommendationNotificationService } from '../../../../../platform/extensionRecommendations/common/extensionRecommendations.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { Link } from '../../../../../platform/opener/browser/link.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { BaseBinaryResourceEditor } from '../../../../browser/parts/editor/binaryEditor.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { FileEditorInput } from './fileEditorInput.js';
import { BINARY_FILE_EDITOR_ID, BINARY_TEXT_FILE_MODE } from '../../common/files.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { globMatchesResource, IEditorResolverService, ResolvedStatus, ResolvedEditor } from '../../../../services/editor/common/editorResolverService.js';
import { OpenWithEditorPicker } from '../../../../services/editor/browser/openWithEditorPicker.js';
import { isEditorInputWithOptions } from '../../../../common/editor.js';
import { DiffEditorInput } from '../../../../common/editor/diffEditorInput.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { getExtensionRatingStars, verifiedPublisherIcon } from '../../../../services/extensionManagement/common/extensionsIcons.js';
import { IExtensionIgnoredRecommendationsService } from '../../../../services/extensionRecommendations/common/extensionRecommendations.js';
import { ExtensionState, IExtension, IExtensionsWorkbenchService } from '../../../extensions/common/extensions.js';

/**
 * An implementation of editor for binary files that cannot be displayed.
 */
export class BinaryFileEditor extends BaseBinaryResourceEditor {

	static readonly ID = BINARY_FILE_EDITOR_ID;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IEditorResolverService private readonly editorResolverService: IEditorResolverService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IExtensionsWorkbenchService private readonly extensionsWorkbenchService: IExtensionsWorkbenchService,
		@IExtensionRecommendationNotificationService private readonly recommendationService: IExtensionRecommendationNotificationService,
		@IExtensionIgnoredRecommendationsService private readonly ignoredRecommendationsService: IExtensionIgnoredRecommendationsService,
		@IEditorService private readonly editorService: IEditorService,
		@IHoverService private readonly hoverService: IHoverService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService
	) {
		super(
			BinaryFileEditor.ID,
			group,
			{
				openInternal: (input, options) => this.openInternal(input, options)
			},
			telemetryService,
			themeService,
			storageService
		);
	}

	protected override async getPrimaryActionContent(input: EditorInput, disposables: DisposableStore): Promise<HTMLElement | undefined> {
		const suffix = this.getBinaryFileExtension(input);
		if (!input.resource || !suffix || this.group.activeEditor !== input || this.recommendationService.hasToIgnoreRecommendationNotifications()) {
			return undefined;
		}

		const query = `ext:${suffix.slice(1)}`;
		const token = cancelOnDispose(disposables);
		let viewer;
		try {
			viewer = await this.findViewer(input.resource, query, token);
		} catch (error) {
			if (!isCancellationError(error)) {
				this.logService.warn('Could not look up a binary file viewer', error);
			}
			return undefined;
		}
		if (!viewer || token.isCancellationRequested) {
			return undefined;
		}

		const { extension, viewType, installCount } = viewer;
		const container = $('.binary-editor-recommendation', { role: 'group', 'aria-label': localize('viewer', "Recommended extension for {0} files", suffix) });
		const row = container.appendChild($('.viewer-extension'));
		if (extension.iconUrl) {
			const icon = row.appendChild($<HTMLImageElement>('img', { alt: '' }));
			disposables.add(addDisposableListener(icon, EventType.ERROR, () => icon.remove()));
			icon.src = extension.iconUrl;
		}
		const details = row.appendChild($('.viewer-details'));
		disposables.add(this.instantiationService.createInstance(Link, details, {
			label: extension.displayName, href: extension.url ?? ''
		}, { opener: () => this.extensionsWorkbenchService.open(extension).catch(error => this.notificationService.error(error)) }));
		const publisher = details.appendChild($('.viewer-publisher'));
		if (extension.publisherDomain?.verified) {
			const verified = publisher.appendChild(renderIcon(verifiedPublisherIcon));
			const label = localize('verifiedPublisher', "Verified Publisher");
			verified.setAttribute('role', 'img');
			verified.setAttribute('aria-label', label);
			disposables.add(this.hoverService.setupDelayedHover(verified, { content: label, style: HoverStyle.Pointer }, { groupId: BinaryFileEditor.ID }));
		}
		publisher.append(extension.publisherDisplayName);

		const stats = details.appendChild($('.viewer-stats'));
		if (extension.ratingCount && extension.rating !== undefined && extension.rating > 0 && extension.rating <= 5) {
			const label = localize('viewerRating', "Average rating: {0} out of 5", extension.rating.toLocaleString(language, { maximumFractionDigits: 1 }));
			const stars = stats.appendChild($('span.extension-ratings', { role: 'img', 'aria-label': label }));
			for (const icon of getExtensionRatingStars(extension.rating)) {
				stars.appendChild(renderIcon(icon));
			}
			disposables.add(this.hoverService.setupDelayedHover(stars, { content: label, style: HoverStyle.Pointer }, { groupId: BinaryFileEditor.ID }));
		}
		stats.appendChild($('span', undefined, localize('viewerInstalls', "{0} installs", installCount.toLocaleString(language))));

		const install = disposables.add(new Button(row, defaultButtonStyles));
		const setInstallLabel = (label: string, ariaLabel = label) => {
			install.label = label;
			install.setAriaLabel(ariaLabel);
		};
		const resetInstall = () => {
			install.enabled = true;
			setInstallLabel(localize('installAndOpen', "Install and Open"), localize('installViewer', "Install {0} and Open File", extension.displayName));
		};
		resetInstall();
		disposables.add(install.onDidClick(async () => {
			install.enabled = false;
			setInstallLabel(localize('installing', "Installing..."));
			try {
				await this.extensionsWorkbenchService.install(extension, { enable: true });
			} catch (error) {
				if (!isCancellationError(error)) {
					this.notificationService.error(error);
				}
				if (!token.isCancellationRequested) {
					resetInstall();
				}
				return;
			}
			if (token.isCancellationRequested || this.group.activeEditor !== input || !input.resource) {
				return;
			}
			setInstallLabel(localize('installed', "Installed"));
			if (this.editorResolverService.getEditors(input.resource).some(editor => editor.id === viewType)) {
				await this.editorService.replaceEditors([{ editor: input, replacement: { resource: input.resource, options: { override: viewType } } }], this.group)
					.catch(error => this.notificationService.error(error));
			} else {
				this.notificationService.info(localize('viewerUnavailable', "{0} is installed but its editor is not available for this file.", extension.displayName));
			}
		}));

		disposables.add(this.instantiationService.createInstance(Link, container, {
			label: localize('findMoreViewers', "Find More Extensions for {0} Files", suffix), href: ''
		}, { opener: () => this.extensionsWorkbenchService.openSearch(query).catch(error => this.notificationService.error(error)) }));
		return container;
	}

	private async findViewer(resource: URI, query: string, token: CancellationToken): Promise<{ extension: IExtension; viewType: string; installCount: number } | undefined> {
		const results = new PagedModel(await this.extensionsWorkbenchService.queryGallery({ text: query, sortBy: SortBy.InstallCount, sortOrder: SortOrder.Descending, pageSize: 10 }, token));
		const ignored = this.ignoredRecommendationsService.ignoredRecommendations;
		for (let i = 0; i < results.length; i++) {
			const extension = await results.resolve(i, token);
			if (!extension || token.isCancellationRequested) {
				break;
			}
			const installCount = extension.installCount;
			if (installCount !== undefined && installCount <= 50_000) {
				break;
			}
			if (!installCount || extension.state !== ExtensionState.Uninstalled || extension.deprecationInfo || ignored.includes(extension.identifier.id.toLowerCase())) {
				continue;
			}

			try {
				const manifest = await extension.getManifest(token);
				const editor = manifest?.contributes?.customEditors?.find(editor => editor.viewType && editor.selector?.some(selector =>
					selector.filenamePattern && selector.filenamePattern !== '*' && selector.filenamePattern !== '**/*' && globMatchesResource(selector.filenamePattern, resource)
				));
				if (editor && !token.isCancellationRequested && await this.extensionsWorkbenchService.canInstall(extension) === true) {
					return { extension, viewType: editor.viewType, installCount };
				}
			} catch (error) {
				if (isCancellationError(error)) {
					throw error;
				}
				this.logService.warn('Could not check a binary file viewer', error);
			}
		}
		return undefined;
	}

	private async openInternal(input: EditorInput, options: IEditorOptions | undefined): Promise<void> {
		if (input instanceof FileEditorInput && this.group.activeEditor) {

			// We operate on the active editor here to support re-opening
			// diff editors where `input` may just be one side of the
			// diff editor.
			// Since `openInternal` can only ever be selected from the
			// active editor of the group, this is a safe assumption.
			// (https://github.com/microsoft/vscode/issues/124222)
			const activeEditor = this.group.activeEditor;
			const untypedActiveEditor = activeEditor?.toUntyped();
			if (!untypedActiveEditor) {
				return; // we need untyped editor support
			}

			// Try to let the user pick an editor
			const pickedOptions = await this.instantiationService.createInstance(OpenWithEditorPicker).pick({
				...untypedActiveEditor,
				options: { ...options }
			});
			if (!pickedOptions) {
				return;
			}

			let resolvedEditor: ResolvedEditor | undefined = await this.editorResolverService.resolveEditor({
				...untypedActiveEditor,
				options: pickedOptions
			}, this.group);

			if (resolvedEditor === ResolvedStatus.NONE) {
				resolvedEditor = undefined;
			} else if (resolvedEditor === ResolvedStatus.ABORT) {
				return;
			}

			// If the result if a file editor, the user indicated to open
			// the binary file as text. As such we adjust the input for that.
			if (isEditorInputWithOptions(resolvedEditor)) {
				for (const editor of resolvedEditor.editor instanceof DiffEditorInput ? [resolvedEditor.editor.original, resolvedEditor.editor.modified] : [resolvedEditor.editor]) {
					if (editor instanceof FileEditorInput) {
						editor.setForceOpenAsText();
						editor.setPreferredLanguageId(BINARY_TEXT_FILE_MODE); // https://github.com/microsoft/vscode/issues/131076
					}
				}
			}

			// Replace the active editor with the picked one
			await this.group.replaceEditors([{
				editor: activeEditor,
				replacement: resolvedEditor?.editor ?? input,
				options: {
					...resolvedEditor?.options ?? options
				}
			}]);
		}
	}

	override getTitle(): string {
		return this.input ? this.input.getName() : localize('binaryFileEditor', "Binary File Viewer");
	}
}
