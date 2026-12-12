/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Dialog } from '../../../../../base/browser/ui/dialog/dialog.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { AGENT_HOST_SCHEME } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IDialogService, IPrompt } from '../../../../../platform/dialogs/common/dialogs.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IWorkspaceTrustRequestService, ResourceTrustRequestOptions } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { defaultButtonStyles, defaultCheckboxStyles, defaultDialogStyles, defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { TestContextService, TestWorkspaceTrustManagementService } from '../../../../test/common/workbenchTestServices.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, waitForFixtureDomCondition } from '../../../../test/browser/componentFixtures/fixtureUtils.js';
import { WorkspaceTrustRequestHandler } from '../../browser/workspace.contribution.js';

export default defineThemedFixtureGroup({ path: 'workspace/resourcesTrustDialog/' }, {
	SeveralFolders: defineComponentFixture({
		render: ctx => renderResourcesTrustDialog(ctx, { uri: URI.file('/work/alpha'), uris: [URI.file('/work/alpha'), URI.file('/work/beta')], message: 'An agent session will be able to read files, run commands, and make changes in these folders.' }),
	}),
	OneFolder: defineComponentFixture({
		render: ctx => renderResourcesTrustDialog(ctx, { uri: URI.file('/work/alpha'), message: 'An agent session will be able to read files, run commands, and make changes in this folder.' }),
	}),
	RemoteOneFolder: defineComponentFixture({
		render: ctx => renderResourcesTrustDialog(ctx, { uri: remoteFolder('/home/dev/project'), message: 'Message.', remoteHostLabel: 'Dev Box' }),
	}),
	// A long environment name and more folders than fit, so the list scrolls
	RemoteManyFolders: defineComponentFixture({
		render: ctx => {
			const uris = Array.from({ length: 12 }, (_, index) => remoteFolder(`/home/dev/workspaces/contoso-platform/services/${index === 1 ? 'a-very-long-folder-name-that-demonstrates-how-a-full-path-wraps-inside-the-trust-dialog' : `service-${index + 1}`}`));
			return renderResourcesTrustDialog(ctx, { uri: uris[0], uris, message: 'Message.', remoteHostLabel: 'contoso-engineering-westus3-gpu-devbox-0042 (Ubuntu 24.04)' });
		},
	}),
	// The folders are trusted already and the saved workspace file they are in is all that is left
	WorkspaceFileOnly: defineComponentFixture({
		render: ctx => renderResourcesTrustDialog(ctx, { uri: URI.file('/work/ab.code-workspace'), uris: [], workspaceFile: URI.file('/work/ab.code-workspace'), message: 'An agent session will be able to read files, run commands, and make changes in this folder.' }),
	}),
});

function remoteFolder(path: string): URI {
	return URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'devbox', path });
}

async function renderResourcesTrustDialog(ctx: ComponentFixtureContext, options: ResourceTrustRequestOptions): Promise<void> {
	ctx.container.style.width = '720px';
	ctx.container.style.height = '480px';
	ctx.container.style.position = 'relative';
	// The dialog's modal block is fixed: it covers, and centers the dialog in, the fixture rather than the page
	ctx.container.style.transform = 'translateZ(0)';

	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: reg => {
			reg.define(IMarkdownRendererService, MarkdownRendererService);
			// The remote trust dialog opens in the fixture rather than the page
			reg.defineInstance(ILayoutService, new class extends mock<ILayoutService>() { override readonly activeContainer = ctx.container; });
			reg.defineInstance(IHostService, new class extends mock<IHostService>() { override async setWindowDimmed() { } });
		},
	});
	const markdownRenderer = instantiationService.get(IMarkdownRendererService);
	// The dialog of the prompt the trust request handler asks, with its details rendered as the workbench renders them
	const dialogService = new class extends mock<IDialogService>() {
		override async prompt<T>(prompt: IPrompt<T>) {
			const custom = typeof prompt.custom === 'object' ? prompt.custom : undefined;
			const dialog = ctx.disposableStore.add(new Dialog(ctx.container, prompt.message, [...(prompt.buttons ?? []).map(button => button.label), 'Cancel'], {
				type: 'info',
				icon: custom?.icon,
				renderBody: parent => custom?.markdownDetails?.forEach(detail => parent.appendChild(ctx.disposableStore.add(markdownRenderer.render(detail.markdown)).element)),
				buttonStyles: defaultButtonStyles,
				checkboxStyles: defaultCheckboxStyles,
				inputBoxStyles: defaultInputBoxStyles,
				dialogStyles: defaultDialogStyles,
			}));
			await dialog.show();
			return { result: undefined };
		}
	};
	const resourcesTrustRequest = ctx.disposableStore.add(new Emitter<ResourceTrustRequestOptions>());
	const trustRequestService = new class extends mock<IWorkspaceTrustRequestService>() {
		override readonly onDidInitiateOpenFilesTrustRequest = Event.None;
		override readonly onDidInitiateResourcesTrustRequest = resourcesTrustRequest.event;
		override readonly onDidInitiateWorkspaceTrustRequest = Event.None;
		override async completeResourcesTrustRequest() { }
	};
	ctx.disposableStore.add(new WorkspaceTrustRequestHandler(
		dialogService,
		new class extends mock<ICommandService>() { },
		new class extends mock<ILabelService>() { override getUriLabel(uri: URI) { return uri.path; } },
		new TestContextService(),
		ctx.disposableStore.add(new TestWorkspaceTrustManagementService()),
		trustRequestService,
		new class extends mock<IWorkbenchEnvironmentService>() { override readonly isSessionsWindow = true; },
		new class extends mock<IProductService>() { override readonly nameLong = 'Code - OSS'; },
		instantiationService,
	));

	resourcesTrustRequest.fire(options);
	await waitForFixtureDomCondition(ctx.container, () => !!ctx.container.querySelector('.monaco-dialog-box .dialog-buttons .monaco-button'), ctx.disposableStore);
}
