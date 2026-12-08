/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { stub } from 'sinon';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AGENT_HOST_SCHEME } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IDialogService, IPrompt } from '../../../../../platform/dialogs/common/dialogs.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IRemoteAgentService } from '../../../../services/remote/common/remoteAgentService.js';
import { IBannerService } from '../../../../services/banner/browser/bannerService.js';
import { IStatusbarService } from '../../../../services/statusbar/browser/statusbar.js';
import { isSingleFolderWorkspaceIdentifier, Workspace, WorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService, IWorkspaceTrustRequestService, ResourceTrustRequestOptions, WorkspaceTrustUriResponse } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { TestContextService, TestWorkspaceTrustManagementService } from '../../../../test/common/workbenchTestServices.js';
import { WorkspaceTrustRequestHandler, WorkspaceTrustUXHandler } from '../../browser/workspace.contribution.js';

suite('WorkspaceTrustRequestHandler', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** Shows the prompt for a resources trust request, choosing each of its buttons in turn. */
	async function showResourcesTrustPrompt(options: ResourceTrustRequestOptions): Promise<{ message: string; buttons: string[]; details: string[]; classes: (string[] | undefined)[]; responses: WorkspaceTrustUriResponse[] }> {
		const resourcesTrustRequest = disposables.add(new Emitter<ResourceTrustRequestOptions>());
		const shown = new DeferredPromise<{ message: string; buttons: string[]; details: string[]; classes: (string[] | undefined)[]; responses: WorkspaceTrustUriResponse[] }>();
		const responses: WorkspaceTrustUriResponse[] = [];

		const trustRequestService = new class extends mock<IWorkspaceTrustRequestService>() {
			override readonly onDidInitiateOpenFilesTrustRequest = Event.None;
			override readonly onDidInitiateResourcesTrustRequest = resourcesTrustRequest.event;
			override readonly onDidInitiateWorkspaceTrustRequest = Event.None;
			override async completeResourcesTrustRequest(_uri: URI, response: WorkspaceTrustUriResponse) { responses.push(response); }
		};
		const dialogService = new class extends mock<IDialogService>() {
			override async prompt<T>(prompt: IPrompt<T>) {
				const markdownDetails = prompt.custom && typeof prompt.custom === 'object' ? prompt.custom.markdownDetails ?? [] : [];
				// Choose each button so the test sees the response it completes the request with
				for (const button of prompt.buttons ?? []) {
					await button.run({ checkboxChecked: undefined });
				}
				if (prompt.cancelButton && typeof prompt.cancelButton === 'object') {
					await prompt.cancelButton.run({ checkboxChecked: undefined });
				}
				shown.complete({
					message: prompt.message,
					buttons: (prompt.buttons ?? []).map(button => button.label),
					details: markdownDetails.map(detail => detail.markdown.value),
					classes: [prompt.custom && typeof prompt.custom === 'object' ? prompt.custom.classes : undefined, ...markdownDetails.map(detail => detail.classes)],
					responses,
				});
				return { result: undefined };
			}
		};
		const labelService = new class extends mock<ILabelService>() {
			override getUriLabel(uri: URI) { return uri.path; }
		};
		const environmentService = new class extends mock<IWorkbenchEnvironmentService>() {
			override readonly isSessionsWindow = true;
		};
		const productService = new class extends mock<IProductService>() {
			override readonly nameLong = 'Code - OSS';
		};

		disposables.add(new WorkspaceTrustRequestHandler(dialogService, new class extends mock<ICommandService>() { }, labelService, new TestContextService(), disposables.add(new TestWorkspaceTrustManagementService()), trustRequestService, environmentService, productService));
		resourcesTrustRequest.fire(options);

		return shown.p;
	}

	async function getResourcesTrustPrompt(options: ResourceTrustRequestOptions): Promise<{ message: string; buttons: string[]; details: string[] }> {
		const { message, buttons, details } = await showResourcesTrustPrompt(options);
		return { message, buttons, details };
	}

	async function getResourcesTrustDetails(options: ResourceTrustRequestOptions): Promise<string[]> {
		return (await getResourcesTrustPrompt(options)).details;
	}

	test('asks a remote agent session decision first and names the environment, folder, and saved scope', async () => {
		const prompt = await showResourcesTrustPrompt({
			uri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'box', path: '/work/project' }),
			message: 'Message.',
			remoteHostLabel: 'Dev\n\n  Box',
		});

		assert.deepStrictEqual(prompt, {
			message: 'Trust this folder for this agent session?',
			buttons: ['&&Trust Folder & Continue'],
			details: [
				'Only continue if you trust the authors. The agent can read, modify, and run commands in this folder.',
				'$(remote) Dev Box',
				'Trust applies to this folder:',
				'- $(folder) /work/project',
				'Trust is saved in Code - OSS on this computer. It doesn\'t change trust settings on the remote environment.',
				'[Learn more about Workspace Trust](https://aka.ms/vscode-workspace-trust)',
			],
			classes: [['workspace-trust-request'], ['workspace-trust-instruction'], ['workspace-trust-environment'], ['workspace-trust-scope'], ['workspace-trust-resources'], ['workspace-trust-saved'], ['workspace-trust-learn-more']],
			responses: [WorkspaceTrustUriResponse.Open, WorkspaceTrustUriResponse.Cancel],
		});
	});

	test('names an unknown remote environment and lists several remote folders as text', async () => {
		const folder = (path: string) => URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'box', path });
		const prompt = await getResourcesTrustPrompt({
			uri: folder('/work/[alpha]'),
			uris: [folder('/work/[alpha]'), folder('/work/$(zap)')],
			message: 'Message.',
		});

		assert.deepStrictEqual({ message: prompt.message, details: prompt.details.slice(1, 4) }, {
			message: 'Trust these folders for this agent session?',
			details: [
				'$(remote) Unknown remote environment',
				'Trust applies to all 2 folders:',
				'- $(folder) /work/\\[alpha\\]\n- $(folder) /work/\\\\$\\(zap\\)',
			],
		});
	});

	test('keeps the local trust note for a local folder', async () => {
		const details = await getResourcesTrustDetails({
			uri: URI.file('/work/project'),
			message: 'Message.',
		});

		assert.deepStrictEqual(details.slice(2), [
			'`/work/project`',
			'Trusting this folder will also mark it as trusted in Code - OSS.',
		]);
	});
	test('asks for several folders in one prompt that lists them all', async () => {
		const prompt = await getResourcesTrustPrompt({
			uri: URI.file('/work/alpha'),
			uris: [URI.file('/work/alpha'), URI.file('/work/beta')],
			message: 'Message.',
		});

		assert.deepStrictEqual({ ...prompt, details: prompt.details.filter((_, index) => index !== 1) }, {
			message: 'Do you trust the authors of the files in these folders?',
			buttons: ['&&Trust Folders & Continue'],
			details: [
				'Message.',
				'`/work/alpha`',
				'`/work/beta`',
				'Trusting these folders will also mark them as trusted in Code - OSS.',
			],
		});
	});

	test('lists the folders, even one named like a workspace file, and says the workspace when only its file is left', async () => {
		const workspaceFile = URI.file('/work/ab.code-workspace');
		const withFolders = await getResourcesTrustPrompt({
			uri: URI.file('/work/alpha'),
			uris: [URI.file('/work/alpha'), URI.file('/work/archive.code-workspace')],
			workspaceFile,
			message: 'One.',
			pluralMessage: 'Several.',
		});
		const fileOnly = await getResourcesTrustPrompt({ uri: workspaceFile, uris: [], workspaceFile, message: 'One.', pluralMessage: 'Several.' });
		assert.deepStrictEqual([withFolders, fileOnly], [{
			message: 'Do you trust the authors of the files in these folders?',
			buttons: ['&&Trust Folders & Continue'],
			details: [
				'Several.',
				withFolders.details[1],
				'`/work/alpha`',
				'`/work/archive.code-workspace`',
				'Trusting these folders will also mark them as trusted in Code - OSS.',
			],
		}, {
			message: 'Do you trust the authors of the files in this workspace?',
			buttons: ['&&Trust Workspace & Continue'],
			details: [
				'You are trying to open an untrusted workspace. Do you trust the authors of this content?',
				fileOnly.details[1],
				'`/work/ab.code-workspace`',
				'Trusting this workspace will also mark it as trusted in Code - OSS.',
			],
		}]);
	});

	test('says the message for the number of folders it lists', async () => {
		const messages = { message: 'One.', pluralMessage: 'Several.' };
		const one = await getResourcesTrustPrompt({ uri: URI.file('/work/alpha'), uris: [URI.file('/work/alpha')], ...messages });
		const several = await getResourcesTrustPrompt({ uri: URI.file('/work/alpha'), uris: [URI.file('/work/alpha'), URI.file('/work/beta')], ...messages });
		assert.deepStrictEqual([one, several].map(prompt => ({ message: prompt.message, detail: prompt.details[0], button: prompt.buttons[0] })), [
			{ message: 'Do you trust the authors of the files in this folder?', detail: 'One.', button: '&&Trust Folder & Continue' },
			{ message: 'Do you trust the authors of the files in these folders?', detail: 'Several.', button: '&&Trust Folders & Continue' },
		]);
	});

	test('the startup trust prompt names the folder it will trust while at an alternate location', async () => {
		const primary = URI.file('/safe/project');
		const alternate = URI.file('/external/checkouts/feature');
		const workspace = new Workspace('id', [new WorkspaceFolder({ uri: alternate, name: 'feature', index: 0 })], false, null, () => false, undefined, primary);
		const checkboxes: (string | undefined)[] = [];
		const labelled: string[] = [];
		const prompted = new DeferredPromise<void>();
		const startup = disposables.add(new Emitter<void>());
		const trust = new class extends mock<IWorkspaceTrustManagementService>() {
			override readonly workspaceTrustInitialized = Promise.resolve();
			override readonly workspaceResolved = Promise.resolve();
			override readonly onDidChangeTrust = Event.None;
			override isWorkspaceTrusted() { return false; }
			override canSetParentFolderTrust() { return true; }
		};
		const request = new class extends mock<IWorkspaceTrustRequestService>() {
			override readonly onDidInitiateWorkspaceTrustRequestOnStartup = startup.event;
			override readonly onDidInitiateOpenFilesTrustRequest = Event.None;
			override readonly onDidInitiateResourcesTrustRequest = Event.None;
			override readonly onDidInitiateWorkspaceTrustRequest = Event.None;
		};
		const dialogService = new class extends mock<IDialogService>() {
			override async prompt<T>(prompt: IPrompt<T>) {
				checkboxes.push(prompt.checkbox?.label);
				prompted.complete();
				return { result: undefined };
			}
		};
		const labelService = new class extends mock<ILabelService>() {
			override getWorkspaceLabel(workspace: Parameters<ILabelService['getWorkspaceLabel']>[0]) {
				const uri = URI.isUri(workspace) ? workspace : isSingleFolderWorkspaceIdentifier(workspace) ? workspace.uri : undefined;
				labelled.push(uri?.path ?? '');
				return uri?.path ?? '';
			}
			override getUriLabel(uri: URI) { return uri.path; }
		};

		disposables.add(new WorkspaceTrustUXHandler(
			dialogService,
			new TestContextService(workspace),
			new class extends mock<IWorkspaceTrustEnablementService>() { override isWorkspaceTrustEnabled() { return true; } },
			trust,
			new class extends mock<IConfigurationService>() { },
			new class extends mock<IStatusbarService>() { override addEntry() { return { dispose() { }, update() { } }; } },
			new class extends mock<IStorageService>() { override store() { } },
			request,
			new class extends mock<IBannerService>() { override show() { } override hide() { } },
			labelService,
			new class extends mock<IHostService>() { override readonly hasFocus = false; override readonly onDidChangeFocus = Event.None; },
			new class extends mock<IProductService>() { override readonly nameShort = 'Code'; },
			new class extends mock<IRemoteAgentService>() { },
			new class extends mock<IWorkbenchEnvironmentService>() { override readonly workspaceStorageHome = URI.file('/storage'); },
			new class extends mock<IFileService>() { override async exists() { return false; } }
		));
		await new Promise<void>(resolve => setTimeout(resolve, 0));
		// The startup prompt warns when the product has no AI-generated workspace trust contents
		const consoleWarn = stub(console, 'warn');
		let warnings: unknown[][] = [];
		try {
			startup.fire();
			await prompted.p;
		} finally {
			warnings = consoleWarn.args;
			consoleWarn.restore();
		}

		assert.deepStrictEqual({ checkboxes, labelled, warnings }, {
			checkboxes: ['Trust the authors of all files in the parent folder \'checkouts\''],
			labelled: ['/external/checkouts/feature'],
			warnings: [['AI generated workspace trust dialog contents not available.']]
		});
	});
});
