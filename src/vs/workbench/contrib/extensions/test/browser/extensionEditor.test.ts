/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, Dimension } from '../../../../../base/browser/dom.js';
import { IMouseWheelEvent } from '../../../../../base/browser/mouseEvent.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IMarkdownString, MarkdownString } from '../../../../../base/common/htmlContent.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenuService, MenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { IExtensionGalleryManifestService } from '../../../../../platform/extensionManagement/common/extensionGalleryManifest.js';
import { IAllowedExtensionsService } from '../../../../../platform/extensionManagement/common/extensionManagement.js';
import { IExtensionManifest } from '../../../../../platform/extensions/common/extensions.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { TestColorTheme, TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { PANEL_SECTION_BORDER } from '../../../../common/theme.js';
import { IAuthenticationUsageService } from '../../../../services/authentication/browser/authenticationUsageService.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { Extensions as ExtensionFeaturesExtensions, IExtensionFeatureMarkdownAndTableRenderer, IExtensionFeaturesManagementService, IExtensionFeaturesRegistry, IExtensionFeatureTableRenderer, IRenderedData, ITableData } from '../../../../services/extensionManagement/common/extensionFeatures.js';
import { IExtensionManagementServerService, IWorkbenchExtensionEnablementService, IWorkbenchExtensionManagementService } from '../../../../services/extensionManagement/common/extensionManagement.js';
import { IExtensionIgnoredRecommendationsService, IExtensionRecommendationsService } from '../../../../services/extensionRecommendations/common/extensionRecommendations.js';
import { IWorkbenchThemeService } from '../../../../services/themes/common/workbenchThemeService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { IOverlayWebview, IWebviewService } from '../../../webview/browser/webview.js';
import { ExtensionEditor } from '../../browser/extensionEditor.js';
import { ExtensionEditorTab, ExtensionState, IExtension, IExtensionsWorkbenchService } from '../../common/extensions.js';
import { ExtensionsInput } from '../../common/extensionsInput.js';

suite('ExtensionEditor', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const manifest: IExtensionManifest = { name: 'extension', publisher: 'pub', version: '1.0.0', engines: { vscode: '*' } };

	/**
	 * Creates an editor, with what its actions and widgets use to show extensions that aren't installed, which shows the
	 * actions that `getMenuActions` returns for the context menu of extensions in its Manage action, which learns from
	 * `extensionUsesAuth` whether extensions use authentication, and which shows READMEs and changelogs with
	 * `webviewService`.
	 */
	function createEditor(getMenuActions: () => [string, MenuItemAction[]][] = () => [], extensionUsesAuth: () => Promise<boolean> = async () => false, webviewService?: IWebviewService) {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		if (webviewService) {
			instantiationService.stub(IWebviewService, webviewService);
		}
		instantiationService.stub(IExtensionsWorkbenchService, new class extends mock<IExtensionsWorkbenchService>() {
			override readonly onChange = Event.None;
			override readonly local = [];
			override canSetLanguage() { return false; }
			override async canInstall() { return true as const; }
			override isAutoUpdateEnabledFor() { return false; }
			override getAutoUpdateValue() { return 'off' as const; }
		});
		instantiationService.stub(IExtensionRecommendationsService, new class extends mock<IExtensionRecommendationsService>() {
			override readonly onDidChangeRecommendations = Event.None;
			override getAllRecommendationsWithReason() { return {}; }
		});
		instantiationService.stub(IExtensionIgnoredRecommendationsService, new class extends mock<IExtensionIgnoredRecommendationsService>() {
			override readonly globalIgnoredRecommendations = [];
		});
		instantiationService.stub(IExtensionGalleryManifestService, new class extends mock<IExtensionGalleryManifestService>() {
			override async getExtensionGalleryManifest() { return null; }
		});
		instantiationService.stub(IExtensionManagementServerService, new class extends mock<IExtensionManagementServerService>() {
			override readonly localExtensionManagementServer = null;
			override readonly remoteExtensionManagementServer = null;
			override readonly webExtensionManagementServer = null;
		});
		instantiationService.stub(IWorkbenchExtensionManagementService, new class extends mock<IWorkbenchExtensionManagementService>() { });
		instantiationService.stub(IWorkbenchExtensionEnablementService, new class extends mock<IWorkbenchExtensionEnablementService>() {
			override isEnabledEnablementState() { return false; }
		});
		instantiationService.stub(IAllowedExtensionsService, new class extends mock<IAllowedExtensionsService>() {
			override readonly onDidChangeAllowedExtensionsConfigValue = Event.None;
			override isAllowed() { return true as const; }
		});
		instantiationService.stub(IExtensionFeaturesManagementService, new class extends mock<IExtensionFeaturesManagementService>() {
			override readonly onDidChangeAccessData = Event.None;
			override readonly onDidChangeEnablement = Event.None;
			override isEnabled() { return true; }
			override getAccessData() { return undefined; }
		});
		instantiationService.stub(IAuthenticationUsageService, new class extends mock<IAuthenticationUsageService>() {
			override extensionUsesAuth() { return extensionUsesAuth(); }
		});
		// The Features tab styles the border between its list of features and the feature that it shows.
		instantiationService.stub(IThemeService, new TestThemeService(new TestColorTheme({ [PANEL_SECTION_BORDER]: '#808080' })));
		instantiationService.stub(IWorkbenchThemeService, 'getColorThemes', async () => []);
		instantiationService.stub(IWorkbenchThemeService, 'getFileIconThemes', async () => []);
		instantiationService.stub(IWorkbenchThemeService, 'getProductIconThemes', async () => []);
		instantiationService.stub(IMenuService, 'getMenuActions', getMenuActions);
		const container = mainWindow.document.body.appendChild($('div'));
		disposables.add(toDisposable(() => container.remove()));
		const editor = disposables.add(instantiationService.createInstance(ExtensionEditor, new class extends mock<IEditorGroup>() {
			override readonly windowId = mainWindow.vscodeWindowId;
		}()));
		editor.create(container);
		return { editor, container };
	}

	/**
	 * An extension that isn't installed, which records in `readmes` that the editor requested its README, as it does once it
	 * shows its details, and which has `readme` as its README, if any. The editor shows a Changelog tab for extensions that
	 * have a changelog, and their description in its header.
	 */
	function anExtension(id: string, displayName: string, manifest: Promise<IExtensionManifest>, changelog: boolean, readmes: string[] = [], description = '', readme?: string): IExtension {
		return new class extends mock<IExtension>() {
			override readonly identifier = { id };
			override readonly displayName = displayName;
			override readonly description = description;
			override readonly state = ExtensionState.Uninstalled;
			override readonly dependencies: string[] = [];
			override readonly categories: string[] = [];
			override readonly telemetryData = {};
			override getManifest() { return manifest; }
			override getReadme() {
				readmes.push(id);
				return readme === undefined ? Promise.reject(new Error('No README')) : Promise.resolve(readme);
			}
			override hasChangelog() { return changelog; }
		}();
	}

	test('shows the extension that it shows last, and stops showing extensions once cleared, when the manifest of an extension that it showed before arrives later', async () => {
		const { editor, container } = createEditor();

		// The extensions whose READMEs the editor requested.
		const readmes: string[] = [];
		const show = (extension: IExtension) => editor.setInput(disposables.add(new ExtensionsInput(extension)), { preserveFocus: true }, {}, CancellationToken.None);
		const shown = () => ({
			name: container.querySelector('.extension-editor .header .name')?.textContent,
			tabs: [...container.querySelectorAll('.extension-editor .navbar .action-label')].map(tab => tab.textContent),
			readmes: readmes.splice(0),
		});

		const slowManifest = new DeferredPromise<IExtensionManifest>();
		const showingSlow = show(anExtension('pub.slow', 'Slow', slowManifest.p, true, readmes));
		// While the editor waits for the manifest.
		await timeout(0);
		await show(anExtension('pub.fast', 'Fast', Promise.resolve(manifest), false, readmes));
		await slowManifest.complete(manifest);
		await showingSlow;
		const superseded = shown();

		const clearedManifest = new DeferredPromise<IExtensionManifest>();
		const showingCleared = show(anExtension('pub.cleared', 'Cleared', clearedManifest.p, true, readmes));
		await timeout(0);
		editor.clearInput();
		await clearedManifest.complete(manifest);
		await showingCleared;
		const cleared = { readmes: readmes.splice(0) };

		assert.deepStrictEqual({ superseded, cleared }, {
			superseded: { name: 'Fast', tabs: ['Details', 'Features'], readmes: ['pub.fast'] },
			cleared: { readmes: [] },
		});
	});

	test('shows the Features tab without the additional details when the editor is too narrow for both, like the extension pages of the Agents window', async () => {
		const { editor, container } = createEditor();

		const showsAdditionalDetails = async (width: number, tab: ExtensionEditorTab) => {
			container.style.width = `${width}px`;
			container.style.height = '600px';
			editor.layout(new Dimension(width, 600));
			const extension = anExtension(`pub.${tab}${width}`, 'Extension', Promise.resolve(manifest), false);
			await editor.setInput(disposables.add(new ExtensionsInput(extension)), { tab, preserveFocus: true }, {}, CancellationToken.None);
			return container.querySelector<HTMLElement>('.extension-editor .details > .additional-details-container')!.offsetWidth > 0;
		};

		assert.deepStrictEqual({
			// As wide as the extension pages of the Agents window can be.
			narrowFeatures: await showsAdditionalDetails(840, ExtensionEditorTab.Features),
			narrowDetails: await showsAdditionalDetails(840, ExtensionEditorTab.Readme),
			wideFeatures: await showsAdditionalDetails(1400, ExtensionEditorTab.Features),
		}, {
			narrowFeatures: false,
			narrowDetails: true,
			wideFeatures: true,
		});
	});

	test('wraps the long words of the tables of the Features tab when they would hide columns, like in the extension pages of the Agents window, and lays them out naturally otherwise', async () => {
		const { editor, container } = createEditor();
		// Identifiers, URLs and globs are long words that tables can't wrap without wrapping words anywhere.
		const id = `pub.${'setting'.repeat(12)}`;
		disposables.add(Registry.as<IExtensionFeaturesRegistry>(ExtensionFeaturesExtensions.ExtensionFeaturesRegistry).registerExtensionFeature({
			id: 'test.longWords',
			label: 'Long Words',
			access: { canToggle: false },
			renderer: new SyncDescriptor(class implements IExtensionFeatureTableRenderer {
				readonly type = 'table';
				shouldRender(manifest: IExtensionManifest) { return manifest.name === 'long-words'; }
				render(): IRenderedData<ITableData> {
					return {
						data: {
							headers: ['ID', 'Description', 'Default'],
							rows: [[
								new MarkdownString().appendMarkdown(`\`${id}\``),
								new MarkdownString('Where the extension sends its requests.'),
								new MarkdownString().appendMarkdown(`\`https://${'resource'.repeat(9)}.example.com\``),
							]]
						},
						dispose() { }
					};
				}
				dispose() { }
			}),
		}));

		const showTable = async (width: number) => {
			container.style.width = `${width}px`;
			container.style.height = '600px';
			editor.layout(new Dimension(width, 600));
			const extension = anExtension(`pub.longWords${width}`, 'Extension', Promise.resolve({ ...manifest, name: 'long-words' }), false);
			await editor.setInput(disposables.add(new ExtensionsInput(extension)), { tab: ExtensionEditorTab.Features, preserveFocus: true }, {}, CancellationToken.None);
			const feature = container.querySelector('.extension-editor .feature-view-container .feature-body')!.getBoundingClientRect();
			const headers = [...container.querySelectorAll('.extension-editor .feature-content table th')];
			return {
				hidesColumns: headers.some(header => Math.round(header.getBoundingClientRect().right) > Math.round(feature.right)),
				wrapsLongWords: [...container.querySelectorAll('.extension-editor .feature-content table td code')].some(code => code.getClientRects().length > 1),
			};
		};

		assert.deepStrictEqual({
			// As wide as the extension pages of the Agents window can be.
			narrow: await showTable(840),
			// Wide enough for the table in the fonts of every test runner, including the larger fonts that tables get in
			// the quirks mode page of the browser test runner and the wider fonts of Linux.
			wide: await showTable(3000),
		}, {
			narrow: { hidesColumns: false, wrapsLongWords: true },
			wide: { hidesColumns: false, wrapsLongWords: false },
		});
	});

	test('fits the tables of features that show markdown and tables to the width of the Features tab, also once they change', async () => {
		const { editor, container } = createEditor();
		const onDidChange = disposables.add(new Emitter<Array<IMarkdownString | ITableData>>());
		const table = (id: string): ITableData => ({
			headers: ['ID', 'Default'],
			rows: [[new MarkdownString().appendMarkdown(`\`${id}\``), new MarkdownString().appendMarkdown(`\`https://${'resource'.repeat(9)}.example.com\``)]],
		});
		disposables.add(Registry.as<IExtensionFeaturesRegistry>(ExtensionFeaturesExtensions.ExtensionFeaturesRegistry).registerExtensionFeature({
			id: 'test.markdownAndTable',
			label: 'Markdown And Table',
			access: { canToggle: false },
			renderer: new SyncDescriptor(class implements IExtensionFeatureMarkdownAndTableRenderer {
				readonly type = 'markdown+table';
				shouldRender(manifest: IExtensionManifest) { return manifest.name === 'markdown-and-table'; }
				render(): IRenderedData<Array<IMarkdownString | ITableData>> {
					return { data: [new MarkdownString('Settings of the extension.'), table(`pub.${'setting'.repeat(12)}`)], onDidChange: onDidChange.event, dispose() { } };
				}
				dispose() { }
			}),
		}));
		// As wide as the extension pages of the Agents window can be.
		const width = 840;
		container.style.width = `${width}px`;
		container.style.height = '600px';
		editor.layout(new Dimension(width, 600));
		const extension = anExtension('pub.markdownAndTable', 'Extension', Promise.resolve({ ...manifest, name: 'markdown-and-table' }), false);
		await editor.setInput(disposables.add(new ExtensionsInput(extension)), { tab: ExtensionEditorTab.Features, preserveFocus: true }, {}, CancellationToken.None);
		const shown = () => {
			const feature = container.querySelector('.extension-editor .feature-view-container .feature-body')!.getBoundingClientRect();
			return {
				tables: container.querySelectorAll('.extension-editor .feature-content table').length,
				hidesColumns: [...container.querySelectorAll('.extension-editor .feature-content table th')].some(header => Math.round(header.getBoundingClientRect().right) > Math.round(feature.right)),
			};
		};

		const initially = shown();
		onDidChange.fire([table(`pub.${'changed'.repeat(12)}`)]);

		assert.deepStrictEqual({ initially, changed: shown() }, {
			initially: { tables: 1, hidesColumns: false },
			changed: { tables: 1, hidesColumns: false },
		});
	});

	test('shows the whole labels of the list of features of the Features tab next to the feature that it shows, in editors as narrow as the extension pages of the Agents window', async () => {
		const { editor, container } = createEditor();
		disposables.add(Registry.as<IExtensionFeaturesRegistry>(ExtensionFeaturesExtensions.ExtensionFeaturesRegistry).registerExtensionFeature({
			id: 'test.longLabel',
			label: 'A Feature With A Label Long Enough To Be Cut Off By Default',
			access: { canToggle: false },
			renderer: new SyncDescriptor(class implements IExtensionFeatureTableRenderer {
				readonly type = 'table';
				shouldRender(manifest: IExtensionManifest) { return manifest.name === 'long-label'; }
				render(): IRenderedData<ITableData> {
					return { data: { headers: ['ID'], rows: [['id']] }, dispose() { } };
				}
				dispose() { }
			}),
		}));
		const width = 840;
		container.style.width = `${width}px`;
		container.style.height = '600px';
		editor.layout(new Dimension(width, 600));
		const extension = anExtension('pub.longLabel', 'Extension', Promise.resolve({ ...manifest, name: 'long-label' }), false);
		await editor.setInput(disposables.add(new ExtensionsInput(extension)), { tab: ExtensionEditorTab.Features, preserveFocus: true }, {}, CancellationToken.None);

		const row = container.querySelector('.extension-editor .features-list-wrapper .monaco-list-row')!;
		const label = mainWindow.document.createRange();
		label.selectNodeContents(row.querySelector('.extension-feature-label')!);
		const content = container.querySelector('.extension-editor .details > .content-container')!.getBoundingClientRect();
		const featureView = container.querySelector('.extension-editor .feature-view-container')!.getBoundingClientRect();
		assert.deepStrictEqual({
			// Rows cut off what doesn't fit in them.
			cutsOffLabel: Math.round(label.getBoundingClientRect().right) > Math.round(row.getBoundingClientRect().right),
			hidesFeature: Math.round(featureView.right) > Math.round(content.right),
		}, {
			cutsOffLabel: false,
			hidesFeature: false,
		});
	});

	test('scrolls when its header takes more than half of it, such as when narrow editors wrap the description, and scrolling down, even over the content of a tab, scrolls the header out of view first to show the tabs in the whole editor, while leaving horizontal scrolling to the content', async () => {
		const { editor, container } = createEditor();
		const description = 'Describes at length what the extension does and how it does it. '.repeat(10);
		const wheel = (target: Element, deltaX: number, deltaY: number) => {
			const event = new WheelEvent('wheel', { deltaX, deltaY, bubbles: true, cancelable: true });
			// Chromium gives synthetic legacy deltas the wrong sign; keep both representations consistent.
			Object.defineProperty(event, 'wheelDeltaX', { value: -deltaX });
			Object.defineProperty(event, 'wheelDeltaY', { value: -deltaY });
			target.dispatchEvent(event);
			return event;
		};

		const showExtension = async (width: number) => {
			container.style.width = `${width}px`;
			container.style.height = '600px';
			editor.layout(new Dimension(width, 600));
			const extension = anExtension(`pub.long${width}`, 'Extension', Promise.resolve(manifest), false, [], description);
			await editor.setInput(disposables.add(new ExtensionsInput(extension)), { preserveFocus: true }, {}, CancellationToken.None);
			const page = container.querySelector<HTMLElement>('.extension-editor')!;
			const content = page.querySelector('.content-container')!;
			// Like a horizontal swipe on a trackpad, which moves slightly down too.
			const horizontal = wheel(content, 10000, 1);
			const leavesHorizontalScrolling = !horizontal.defaultPrevented && page.scrollTop === 0;
			wheel(content, 0, 10000);
			const pageBounds = page.getBoundingClientRect();
			const tabs = page.querySelector('.body')!.getBoundingClientRect();
			return {
				leavesHorizontalScrolling,
				scrolls: page.scrollTop > 0,
				showsTabsInWholePage: Math.round(tabs.top) === Math.round(pageBounds.top) && Math.round(tabs.height) === Math.round(pageBounds.height),
			};
		};

		assert.deepStrictEqual({
			narrow: await showExtension(400),
			wide: await showExtension(1400),
		}, {
			narrow: { leavesHorizontalScrolling: true, scrolls: true, showsTabsInWholePage: true },
			wide: { leavesHorizontalScrolling: true, scrolls: false, showsTabsInWholePage: false },
		});
	});

	test('leaves scrolling down over the webview of a README to the README, rather than also scrolling its header out of view, as it can\'t keep the README from scrolling', async () => {
		const showsReadme = new DeferredPromise<void>();
		const onDidWheel = disposables.add(new Emitter<IMouseWheelEvent>());
		const { editor, container } = createEditor(undefined, undefined, new class extends mock<IWebviewService>() {
			override createWebviewOverlay(): IOverlayWebview {
				return upcastPartial<IOverlayWebview>({
					container: $('div'),
					initialScrollProgress: 0,
					claim: () => { },
					setAnchorElement: () => { },
					setHtml: () => showsReadme.complete(),
					onDidFocus: Event.None,
					onDidScroll: Event.None,
					onDidClickLink: Event.None,
					onDidWheel: onDidWheel.event,
					dispose: () => { },
				});
			}
		});
		// Narrow enough that the header takes more than half of the editor, which then scrolls.
		container.style.width = '400px';
		container.style.height = '600px';
		editor.layout(new Dimension(400, 600));
		const extension = anExtension('pub.readme', 'Extension', Promise.resolve(manifest), false, [], 'Describes at length what the extension does and how it does it. '.repeat(10), '# Readme\n\nWhat the extension does.');
		await editor.setInput(disposables.add(new ExtensionsInput(extension)), { preserveFocus: true }, {}, CancellationToken.None);
		await showsReadme.p;
		const page = container.querySelector<HTMLElement>('.extension-editor')!;

		onDidWheel.fire(upcastPartial<IMouseWheelEvent>({ type: 'wheel', deltaMode: 0, deltaX: 0, deltaY: 10000 }));

		assert.deepStrictEqual({ scrolls: page.scrollHeight > page.clientHeight, scrollTop: page.scrollTop }, { scrolls: true, scrollTop: 0 });
	});

	test('hides its Manage action while the context menu of extensions has no actions for the extension that it shows, such as in windows that register none', async () => {
		let menuActions: [string, MenuItemAction[]][] = [];
		const { editor, container } = createEditor(() => menuActions);
		const manifest: IExtensionManifest = { name: 'extension', publisher: 'pub', version: '1.0.0', engines: { vscode: '*' } };
		const anExtension = (id: string) => new class extends mock<IExtension>() {
			override readonly identifier = { id };
			override readonly displayName = id;
			override readonly description = '';
			override readonly state = ExtensionState.Uninstalled;
			override readonly dependencies: string[] = [];
			override readonly categories: string[] = [];
			override readonly telemetryData = {};
			override async getManifest() { return manifest; }
			override getReadme() { return Promise.reject(new Error('No README')); }
			override hasChangelog() { return false; }
		}();
		const showsManageAction = async (extension: IExtension) => {
			await editor.setInput(disposables.add(new ExtensionsInput(extension)), { preserveFocus: true }, {}, CancellationToken.None);
			// The action looks up its actions once the editor shows the extension.
			await timeout(0);
			const manage = container.querySelector('.extension-editor .action-label.manage');
			return !!manage && !manage.classList.contains('hide');
		};

		const withoutActions = await showsManageAction(anExtension('pub.without'));
		menuActions = [['1_copy', [new class extends mock<MenuItemAction>() { }()]]];
		const withActions = await showsManageAction(anExtension('pub.with'));

		assert.deepStrictEqual({ withoutActions, withActions }, { withoutActions: false, withActions: true });
	});

	test('stops looking up the actions of its Manage action once disposed while it waits to learn whether the extension uses authentication', async () => {
		let disposed = false;
		let lookupsAfterDisposal = 0;
		const usesAuth = new DeferredPromise<boolean>();
		const { editor } = createEditor(() => {
			if (disposed) {
				lookupsAfterDisposal++;
			}
			return [];
		}, () => usesAuth.p);
		await editor.setInput(disposables.add(new ExtensionsInput(anExtension('pub.disposed', 'Disposed', Promise.resolve(manifest), false))), { preserveFocus: true }, {}, CancellationToken.None);
		// The action looks up its actions once the editor shows the extension.
		await timeout(0);

		editor.dispose();
		disposed = true;
		await usesAuth.complete(false);
		await timeout(0);

		assert.strictEqual(lookupsAfterDisposal, 0);
	});
});
