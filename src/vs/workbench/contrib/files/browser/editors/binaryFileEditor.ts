/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/binaryFileEditor.css';
import { $, addDisposableListener, EventType } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { HoverStyle } from '../../../../../base/browser/ui/hover/hover.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import { cancelOnDispose, CancellationToken, CancellationTokenPool } from '../../../../../base/common/cancellation.js';
import { isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../../base/common/map.js';
import { language } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { EXTENSION_IDENTIFIER_REGEX, SortBy, SortOrder } from '../../../../../platform/extensionManagement/common/extensionManagement.js';
import { areSameExtensions } from '../../../../../platform/extensionManagement/common/extensionManagementUtil.js';
import { IExtensionRecommendationNotificationService } from '../../../../../platform/extensionRecommendations/common/extensionRecommendations.js';
import { TargetPlatform } from '../../../../../platform/extensions/common/extensions.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { Link } from '../../../../../platform/opener/browser/link.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { logExperimentTrigger } from '../../../../../platform/telemetry/common/experimentTrigger.js';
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
import { IWorkbenchAssignmentService } from '../../../../services/assignment/common/assignmentService.js';
import { registerExperimentTreatments } from '../../../../services/assignment/common/experimentTreatments.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { EnablementState, IExtensionManagementServerService } from '../../../../services/extensionManagement/common/extensionManagement.js';
import { getExtensionRatingStars, verifiedPublisherIcon } from '../../../../services/extensionManagement/common/extensionsIcons.js';
import { IExtensionIgnoredRecommendationsService } from '../../../../services/extensionRecommendations/common/extensionRecommendations.js';
import { ExtensionState, IExtension, IExtensionsWorkbenchService } from '../../../extensions/common/extensions.js';

interface IFileViewer {
	readonly extension: IExtension;
	readonly viewType: string;
}

interface IViewerQuery {
	readonly candidates: Promise<IExtension[]>;
	readonly expires: number;
	pool?: CancellationTokenPool;
}

function getViewerRating(extension: IExtension): number {
	const { rating, ratingCount } = extension;
	return ratingCount && rating !== undefined && rating > 0 && rating <= 5 ? rating : 0;
}

/**
 * An implementation of editor for binary files that cannot be displayed.
 */
export class BinaryFileEditor extends BaseBinaryResourceEditor {

	static readonly ID = BINARY_FILE_EDITOR_ID;

	private static readonly viewerQueries = new WeakCachedFunction((_: IExtensionsWorkbenchService) => new LRUCache<string, IViewerQuery>(5));
	private pendingViewerLookup: (() => void) | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IEditorResolverService private readonly editorResolverService: IEditorResolverService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IExtensionsWorkbenchService private readonly extensionsWorkbenchService: IExtensionsWorkbenchService,
		@IExtensionManagementServerService private readonly extensionServers: IExtensionManagementServerService,
		@IExtensionRecommendationNotificationService private readonly recommendationService: IExtensionRecommendationNotificationService,
		@IExtensionIgnoredRecommendationsService private readonly ignoredRecommendationsService: IExtensionIgnoredRecommendationsService,
		@IEditorService private readonly editorService: IEditorService,
		@IHoverService private readonly hoverService: IHoverService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
		@IProductService private readonly productService: IProductService,
		@IWorkbenchAssignmentService private readonly assignmentService: IWorkbenchAssignmentService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService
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

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (visible && this.pendingViewerLookup) {
			const lookup = this.pendingViewerLookup;
			this.pendingViewerLookup = undefined;
			lookup();
		}
	}

	protected override providePrimaryActionContent(input: EditorInput, disposables: DisposableStore, setContent: (content: HTMLElement | undefined) => void): void {
		if (!this.isVisible()) {
			this.pendingViewerLookup = () => this.providePrimaryActionContent(input, disposables, setContent);
			disposables.add(toDisposable(() => this.pendingViewerLookup = undefined));
			return;
		}

		const suffix = this.getBinaryFileExtension(input);
		if (!input.resource || !suffix || this.group.activeEditor !== input || this.recommendationService.hasToIgnoreRecommendationNotifications()) {
			return;
		}

		const key = suffix.slice(1);
		const treatment = `binaryFileViewerRecommendations.${key}`;
		const treatmentStore = disposables.add(new DisposableStore());
		// Validate here so an invalid override suppresses the widget instead of falling back to a different viewer.
		disposables.add(registerExperimentTreatments([treatment], BinaryFileEditor.ID, ([value]) => {
			logExperimentTrigger(this.telemetryService, treatment);
			setContent(undefined);
			treatmentStore.clear();
			const recommendation = value === undefined ? this.productService.binaryFileViewerRecommendations?.[key] : value;
			if (recommendation === 'none') {
				return;
			}
			if (recommendation !== undefined && (typeof recommendation !== 'string' || !EXTENSION_IDENTIFIER_REGEX.test(recommendation))) {
				this.logService.warn(`Invalid binary file viewer recommendation for ${suffix}`);
				return;
			}

			const current = treatmentStore.add(new MutableDisposable<DisposableStore>());
			const refresh = () => {
				setContent(undefined);
				const store = current.value = new DisposableStore();
				this.getViewerContent(input, suffix, recommendation, store, refresh).then(content => {
					if (content && !store.isDisposed) {
						setContent(content);
					}
				}, onUnexpectedError);
			};
			treatmentStore.add(this.ignoredRecommendationsService.onDidChangeIgnoredRecommendations(refresh));
			treatmentStore.add(this.configurationService.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration('extensions.ignoreRecommendations') || e.affectsConfiguration('extensions.showRecommendationsOnlyOnDemand')) {
					refresh();
				}
			}));
			refresh();
		}, this.assignmentService, this.logService, () => true, undefined, { userLocalOverrideOnly: true }));
	}

	private async getViewerContent(input: EditorInput, suffix: string, extensionId: string | undefined, disposables: DisposableStore, refresh: () => void): Promise<HTMLElement | undefined> {
		if (!input.resource || this.group.activeEditor !== input || this.recommendationService.hasToIgnoreRecommendationNotifications()) {
			return undefined;
		}
		const query = `ext:${suffix.slice(1)}`;
		const token = cancelOnDispose(disposables);
		let viewer;
		try {
			viewer = await this.findViewer(input.resource, query, extensionId, token);
			const remote = this.extensionServers.remoteExtensionManagementServer;
			if (!viewer && remote && !token.isCancellationRequested) {
				const [remotePlatform, localPlatform] = await Promise.all([
					remote.extensionManagementService.getTargetPlatform(),
					this.extensionServers.localExtensionManagementServer?.extensionManagementService.getTargetPlatform()
				]);
				if (remotePlatform !== localPlatform && !token.isCancellationRequested) {
					viewer = await this.findViewer(input.resource, query, extensionId, token, remotePlatform);
				}
			}
		} catch (error) {
			if (!isCancellationError(error)) {
				this.logService.warn('Could not look up a binary file viewer', error);
			}
			return undefined;
		}
		if (!viewer || token.isCancellationRequested || this.group.activeEditor !== input || this.recommendationService.hasToIgnoreRecommendationNotifications()) {
			return undefined;
		}

		const openSearch = () => this.extensionsWorkbenchService.openSearch(query).catch(error => this.notificationService.error(error));
		const container = $('.binary-editor-recommendation');
		const row = container.appendChild($('.viewer-extension'));
		const { extension, viewType } = viewer;
		if (!extensionId) {
			row.appendChild($('.viewer-details', undefined, localize('viewerSearchDescription', "Find a viewer for {0} files.", suffix)));
			const search = disposables.add(new Button(row, defaultButtonStyles));
			search.label = localize('viewerSearch', "Search Extensions");
			search.setAriaLabel(localize('viewerSearchLabel', "Search Extensions for {0} Files", suffix));
			disposables.add(search.onDidClick(openSearch));
			disposables.add(this.extensionsWorkbenchService.onChange(changed => {
				if ((!changed || areSameExtensions(changed.identifier, extension.identifier)) && extension.state === ExtensionState.Installed) {
					refresh();
				}
			}));
			return container;
		}

		container.setAttribute('role', 'group');
		container.setAttribute('aria-label', localize('viewer', "Recommended extension for {0} files", suffix));
		const iconUrl = extension.iconUrl || extension.iconUrlFallback;
		if (iconUrl) {
			const icon = row.appendChild($<HTMLImageElement>('img', { alt: '' }));
			disposables.add(addDisposableListener(icon, EventType.ERROR, () => {
				const { iconUrlFallback } = extension;
				if (iconUrlFallback && icon.getAttribute('src') !== iconUrlFallback) {
					icon.src = iconUrlFallback;
				} else {
					icon.remove();
				}
			}));
			icon.src = iconUrl;
		}
		const details = row.appendChild($('.viewer-details'));
		const showExtension = () => this.extensionsWorkbenchService.open(extension).catch(error => this.notificationService.error(error));
		disposables.add(this.instantiationService.createInstance(Link, details, {
			label: extension.displayName, href: extension.url ?? ''
		}, { opener: showExtension }));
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
		const rating = getViewerRating(extension);
		if (rating) {
			const label = localize('viewerRating', "Average rating: {0} out of 5", rating.toLocaleString(language, { maximumFractionDigits: 1 }));
			const stars = stats.appendChild($('span.extension-ratings', { role: 'img', 'aria-label': label }));
			for (const icon of getExtensionRatingStars(rating)) {
				stars.appendChild(renderIcon(icon));
			}
			disposables.add(this.hoverService.setupDelayedHover(stars, { content: label, style: HoverStyle.Pointer }, { groupId: BinaryFileEditor.ID }));
		}
		if (extension.installCount !== undefined) {
			stats.appendChild($('span', undefined, localize('viewerInstalls', "{0} installs", extension.installCount.toLocaleString(language))));
		}

		const install = disposables.add(new Button(row, defaultButtonStyles));
		const setInstallLabel = (label: string, ariaLabel = label) => {
			install.label = label;
			install.setAriaLabel(ariaLabel);
		};
		let installing = false;
		const updateInstall = () => {
			const state = extension.state;
			install.enabled = !installing && (state === ExtensionState.Installed || state === ExtensionState.Uninstalled);
			if (installing || state === ExtensionState.Installing) {
				setInstallLabel(localize('installing', "Installing..."));
			} else if (state === ExtensionState.Installed) {
				setInstallLabel(localize('open', "Open"), localize('openViewer', "Open File with {0}", extension.displayName));
			} else {
				setInstallLabel(localize('installAndOpen', "Install and Open"), localize('installViewer', "Install {0} and Open File", extension.displayName));
			}
		};
		updateInstall();
		disposables.add(this.extensionsWorkbenchService.onChange(changed => {
			if (!changed || areSameExtensions(changed.identifier, extension.identifier)) {
				updateInstall();
			}
		}));
		disposables.add(install.onDidClick(async () => {
			let installed = extension;
			if (extension.state === ExtensionState.Uninstalled) {
				installing = true;
				updateInstall();
				const options = { enable: true };
				try {
					installed = await this.extensionsWorkbenchService.install(extension, options);
				} catch (error) {
					if (isCancellationError(error)) {
						return;
					}
					await this.extensionsWorkbenchService.promptInstallFailure(extension, options, error);
					const retried = this.extensionsWorkbenchService.local.find(local => local.state === ExtensionState.Installed && areSameExtensions(local.identifier, extension.identifier));
					if (!retried) {
						return;
					}
					installed = retried;
				} finally {
					installing = false;
					if (!token.isCancellationRequested) {
						updateInstall();
					}
				}
			}
			if (token.isCancellationRequested || this.group.activeEditor !== input || !input.resource) {
				return;
			}
			if (this.editorResolverService.getEditors(input.resource).some(editor => editor.id === viewType)) {
				const options = { override: viewType, pinned: this.group.isPinned(input) };
				await this.editorService.replaceEditors([{ editor: input, replacement: { resource: input.resource, options } }], this.group)
					.catch(error => this.notificationService.error(error));
			} else if (installed.enablementState === EnablementState.DisabledByTrustRequirement) {
				this.notificationService.info(localize('viewerRestricted', "{0} is disabled in Restricted Mode.", extension.displayName));
			} else {
				this.notificationService.info(installed.runtimeState?.reason ?? localize('viewerUnavailable', "{0} is installed but its editor is not available for this file.", extension.displayName));
			}
		}));

		disposables.add(this.instantiationService.createInstance(Link, container, {
			label: localize('findMoreViewers', "Find More Extensions for {0} Files", suffix), href: ''
		}, { opener: openSearch }));
		return container;
	}

	private async getViewerCandidates(query: string, extensionId: string | undefined, token: CancellationToken, targetPlatform?: TargetPlatform): Promise<IExtension[]> {
		// Share gallery results (including their manifest caches) across groups, not the match for a particular file.
		const cache = BinaryFileEditor.viewerQueries.get(this.extensionsWorkbenchService);
		const key = `${targetPlatform ?? 'client'}:${extensionId ?? query}`;
		const cached = cache.get(key);
		if (cached && cached.expires > Date.now() && !cached.pool?.token.isCancellationRequested) {
			cached.pool?.add(token);
			return cached.candidates;
		}

		const pool = new CancellationTokenPool();
		pool.add(token);
		const candidates = extensionId
			? this.extensionsWorkbenchService.getExtensions([{ id: extensionId }], { source: 'binaryFileEditor', compatible: true, targetPlatform }, pool.token)
			: this.queryViewerCandidates(query, pool.token, targetPlatform);
		const entry: IViewerQuery = { pool, candidates, expires: Date.now() + 5 * 60_000 };
		cache.set(key, entry);
		try {
			const result = await candidates;
			CancellationToken.throwIfCanceled(pool.token);
			return result;
		} catch (error) {
			if (cache.peek(key) === entry) {
				cache.delete(key);
			}
			throw error;
		} finally {
			entry.pool = undefined;
			pool.dispose();
		}
	}

	private async queryViewerCandidates(query: string, token: CancellationToken, targetPlatform?: TargetPlatform): Promise<IExtension[]> {
		const limit = 25;
		const results = await this.extensionsWorkbenchService.queryGallery({
			text: query, source: 'binaryFileEditor', compatible: true, targetPlatform, sortBy: SortBy.InstallCount, sortOrder: SortOrder.Descending, pageSize: limit
		}, token);
		const candidates = results.firstPage.slice(0, limit);
		for (let page = 1; page * results.pageSize < Math.min(limit, results.total) && !token.isCancellationRequested; page++) {
			const next = await results.getPage(page, token);
			candidates.push(...next.slice(0, limit - page * results.pageSize));
		}
		return candidates;
	}

	private async findViewer(resource: URI, query: string, extensionId: string | undefined, token: CancellationToken, targetPlatform?: TargetPlatform): Promise<IFileViewer | undefined> {
		const candidates = await this.getViewerCandidates(query, extensionId, token, targetPlatform);
		// A search result must match the format, not just the name or directory (e.g. Budget.*).
		const otherFormat = resource.with({ path: `${resource.path.slice(0, resource.path.lastIndexOf('.'))}.other` });
		const ignored = new Set([...this.ignoredRecommendationsService.ignoredRecommendations, ...this.recommendationService.ignoredRecommendations]);
		for (const extension of candidates) {
			if (token.isCancellationRequested) {
				break;
			}
			if (extensionId && !areSameExtensions(extension.identifier, { id: extensionId })) {
				continue;
			}
			if (extension.state !== ExtensionState.Uninstalled || extension.deprecationInfo || extension.gallery?.deprecationInfo || ignored.has(extension.identifier.id.toLowerCase())) {
				continue;
			}

			try {
				const manifest = await extension.getManifest(token).catch(error => {
					// A shared manifest request may have been cancelled by another editor.
					if (isCancellationError(error) && !token.isCancellationRequested) {
						return extension.getManifest(token);
					}
					throw error;
				});
				const editor = manifest?.contributes?.customEditors?.find(editor => {
					if (editor.when && !this.contextKeyService.contextMatchesRules(ContextKeyExpr.deserialize(editor.when))) {
						return false;
					}
					return editor.viewType && editor.selector?.some(({ filenamePattern }) =>
						filenamePattern && globMatchesResource(filenamePattern, resource) && (extensionId || !globMatchesResource(filenamePattern, otherFormat))
					);
				});
				if (editor && !token.isCancellationRequested && await this.extensionsWorkbenchService.canInstall(extension) === true &&
					extension.state === ExtensionState.Uninstalled && !this.recommendationService.ignoredRecommendations.includes(extension.identifier.id.toLowerCase())) {
					return { extension, viewType: editor.viewType };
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
