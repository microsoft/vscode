/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Dimension } from '../../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { singlePagePager } from '../../../../../base/common/paging.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { IExtensionRecommendationNotificationService } from '../../../../../platform/extensionRecommendations/common/extensionRecommendations.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { BinaryEditorModel } from '../../../../common/editor/binaryEditorModel.js';
import { ExtensionState, IExtension, IExtensionsWorkbenchService } from '../../../../contrib/extensions/common/extensions.js';
import { BinaryFileEditor } from '../../../../contrib/files/browser/editors/binaryFileEditor.js';
import { IWorkbenchAssignmentService } from '../../../../services/assignment/common/assignmentService.js';
import { NullWorkbenchAssignmentService } from '../../../../services/assignment/test/common/nullAssignmentService.js';
import { IEditorResolverService } from '../../../../services/editor/common/editorResolverService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IExtensionManagementServerService } from '../../../../services/extensionManagement/common/extensionManagement.js';
import { IExtensionIgnoredRecommendationsService } from '../../../../services/extensionRecommendations/common/extensionRecommendations.js';
import { TestFileService } from '../../../common/workbenchTestServices.js';
import { TestEditorGroupView, TestEditorInput } from '../../workbenchTestServices.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineFlow, defineThemedFixtureGroup, FlowNode, waitForFixtureDomCondition } from '../fixtureUtils.js';

const logo = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" rx="7" fill="#147857"/><path fill="white" d="M7 8h22v20H7z"/><path stroke="#147857" stroke-width="2" d="M7 14h22M7 21h22M15 14v14"/></svg>')}`;

type ViewerState = 'warning' | 'search' | 'recommended' | 'minimal' | 'installing' | 'installed' | 'uninstalling';

async function renderBinaryEditor({ container, disposableStore, theme }: ComponentFixtureContext, state: ViewerState, width = 500): Promise<void> {
	const height = 320;
	container.style.width = `${width}px`;
	container.style.height = `${height}px`;
	container.style.backgroundColor = 'var(--vscode-editor-background)';

	const onChange = disposableStore.add(new Emitter<IExtension | undefined>());
	let extensionState = ExtensionState.Uninstalled;
	const viewer = upcastPartial<IExtension>({
		identifier: { id: 'example.workbook' },
		displayName: 'Workbook Viewer',
		publisherDisplayName: 'Example Tools',
		installCount: 123456,
		...(state !== 'minimal' && {
			iconUrl: logo,
			publisherDomain: { verified: true, link: 'https://example.com' },
			rating: 4.5, ratingCount: 20
		}),
		get state() { return extensionState; },
		getManifest: async () => ({
			name: 'workbook', publisher: 'example', version: '1.0.0', engines: { vscode: '*' },
			contributes: { customEditors: [{ viewType: 'example.workbook.editor', priority: 'default', selector: [{ filenamePattern: '*.xlsx' }] }] }
		})
	});
	const setState = (next: ExtensionState) => {
		extensionState = next;
		onChange.fire(viewer);
	};
	const services = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: reg => {
			reg.definePartialInstance(IProductService, {
				binaryFileViewerRecommendations: state === 'search' ? {} : { xlsx: state === 'warning' ? 'none' : viewer.identifier.id }
			});
			reg.define(IWorkbenchAssignmentService, NullWorkbenchAssignmentService);
			reg.definePartialInstance(IExtensionManagementServerService, { remoteExtensionManagementServer: null });
			reg.definePartialInstance(IExtensionRecommendationNotificationService, { hasToIgnoreRecommendationNotifications: () => false, ignoredRecommendations: [] });
			reg.definePartialInstance(IExtensionIgnoredRecommendationsService, { ignoredRecommendations: [], onDidChangeIgnoredRecommendations: Event.None });
			reg.definePartialInstance(IExtensionsWorkbenchService, {
				queryGallery: async () => singlePagePager([viewer]),
				getExtensions: async () => [viewer],
				canInstall: async () => true,
				onChange: onChange.event,
				install: async () => {
					setState(ExtensionState.Installed);
					return viewer;
				},
				open: async () => { },
				openSearch: async () => { }
			});
			reg.definePartialInstance(IEditorService, {});
			reg.definePartialInstance(IEditorResolverService, { getEditors: () => [] });
		}
	});

	const resource = URI.file('/Budget.xlsx');
	const group = new TestEditorGroupView(1);
	const input = group.activeEditor = disposableStore.add(new TestEditorInput(resource, 'test.file'));
	input.resolve = async () => disposableStore.add(new BinaryEditorModel(resource, input.getName(), disposableStore.add(new TestFileService())));
	const editor = disposableStore.add(services.createInstance(BinaryFileEditor, group));
	editor.create(container);
	editor.layout(new Dimension(width, height));
	editor.setVisible(true);
	await editor.setInput(input, {}, {}, CancellationToken.None);
	if (state === 'warning') {
		return;
	}
	await waitForFixtureDomCondition(container, () => !!container.querySelector('.viewer-extension .monaco-button'), disposableStore);
	if (state === 'search' || state === 'minimal') {
		return;
	}
	await container.querySelector('img')!.decode();
	if (state === 'installing') {
		setState(ExtensionState.Installing);
	} else if (state === 'installed') {
		setState(ExtensionState.Installed);
	} else if (state === 'uninstalling') {
		setState(ExtensionState.Uninstalling);
	}
}

function fixture(state: ViewerState, width?: number) {
	return defineComponentFixture({
		render: context => renderBinaryEditor(context, state, width),
		additionalThemes: state === 'search' && !width ? ['darkHighContrast', 'lightHighContrast'] : [],
		virtualTime: { enabled: false },
		deferPaint: true
	});
}

function destination(title: string, text: string): FlowNode {
	return {
		title,
		render: container => {
			container.style.padding = '16px';
			container.style.fontSize = '16px';
			container.textContent = text;
		}
	};
}

const states = {
	WarningOnly: fixture('warning'),
	SearchExtensions: fixture('search'),
	SearchExtensionsNarrow: fixture('search', 240),
	Recommended: fixture('recommended'),
	WithoutLogoOrReviews: fixture('minimal'),
	Installing: fixture('installing'),
	Installed: fixture('installed'),
	Uninstalling: fixture('uninstalling')
};

export default defineThemedFixtureGroup({ path: 'editor/' }, {
	...states,
	Flow: defineFlow({
		description: 'The binary file warning appears immediately. The per-format treatment takes precedence over the product recommendation.',
		scale: 0.8,
		nodes: {
			warning: {
				title: 'Cannot display the file',
				note: 'Open Anyway is always available. Stop here for unknown formats, opt-outs, "none", a failed lookup or no eligible viewer.',
				fixture: states.WarningOnly
			},
			search: {
				title: 'No recommendation configured',
				note: 'At least one installable, non-deprecated viewer matches the format. No minimum install count.',
				fixture: states.SearchExtensions
			},
			recommended: {
				title: 'Recommended viewer',
				note: 'Use the treatment first, then the product default. Never substitute another viewer.',
				fixture: states.Recommended
			},
			installing: { title: 'Installing', note: 'Use the standard trust and installation prompts.', fixture: states.Installing },
			retry: { title: 'Ready to retry', note: 'Return to the recommendation after cancellation or failed recovery.', fixture: states.Recommended },
			installed: {
				title: 'Installed',
				note: 'Open automatically after installation, or select Open after an external install. Stay here if the editor is unavailable.',
				fixture: states.Installed
			},
			uninstalling: { title: 'Uninstalling', note: 'Re-enable Install and Open when removal finishes.', fixture: states.Uninstalling },
			picker: destination('Open With', 'Choose an editor or cancel to return.'),
			results: destination('Extensions view', 'Search for ext:xlsx'),
			details: destination('Extension details', 'Inspect Workbook Viewer.'),
			viewer: destination('File opened', 'Show the workbook in the viewer.')
		},
		columns: [['warning'], ['picker', 'search', 'recommended'], ['results', 'details', 'installing'], ['retry', 'installed'], ['viewer', 'uninstalling']],
		edges: [
			{ from: 'warning', to: 'picker', label: 'Open Anyway' },
			{ from: 'warning', to: 'search', label: 'Viewer found' },
			{ from: 'warning', to: 'recommended', label: 'Eligible pick' },
			{ from: 'search', to: 'results', label: 'Search Extensions' },
			{ from: 'recommended', to: 'results', label: 'Find More' },
			{ from: 'recommended', to: 'details', label: 'Select name' },
			{ from: 'recommended', to: 'installing', label: 'Install and Open' },
			{ from: 'installing', to: 'retry', label: 'Cancel or fail' },
			{ from: 'installing', to: 'installed', label: 'Success' },
			{ from: 'installed', to: 'viewer', label: 'Open' },
			{ from: 'installed', to: 'uninstalling', label: 'Uninstall' }
		]
	})
});
