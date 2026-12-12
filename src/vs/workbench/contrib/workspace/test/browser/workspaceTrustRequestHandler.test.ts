/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { stub } from 'sinon';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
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
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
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
import { IRemoteResourcesTrustDialogContent, renderRemoteResourcesTrustBody } from '../../browser/remoteResourcesTrustDialog.js';

suite('WorkspaceTrustRequestHandler', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function getResourcesTrustPrompt(options: ResourceTrustRequestOptions): Promise<{ message: string; buttons: string[]; details: string[] }> {
		const shown = new DeferredPromise<{ message: string; buttons: string[]; details: string[] }>();
		const dialogService = new class extends mock<IDialogService>() {
			override async prompt<T>(prompt: IPrompt<T>) {
				shown.complete({
					message: prompt.message,
					buttons: (prompt.buttons ?? []).map(button => button.label),
					details: (prompt.custom && typeof prompt.custom === 'object' ? prompt.custom.markdownDetails ?? [] : []).map(detail => detail.markdown.value),
				});
				return { result: undefined };
			}
		};

		fireResourcesTrustRequest(options, { dialogService });

		return shown.p;
	}

	/** Asks to trust remote resources, choosing whether to trust them, and returns the dialog's content and the request's response. */
	async function getRemoteResourcesTrustDialog(options: ResourceTrustRequestOptions, trusted: boolean): Promise<{ content: IRemoteResourcesTrustDialogContent; response: WorkspaceTrustUriResponse }> {
		const completed = new DeferredPromise<{ content: IRemoteResourcesTrustDialogContent; response: WorkspaceTrustUriResponse }>();
		let content: IRemoteResourcesTrustDialogContent | undefined;
		const instantiationService = new class extends mock<IInstantiationService>() {
			override createInstance = ((_ctor: unknown, dialogContent: IRemoteResourcesTrustDialogContent) => {
				content = dialogContent;
				return { show: async () => trusted, dispose: () => { } };
			}) as IInstantiationService['createInstance'];
		};
		fireResourcesTrustRequest(options, {
			instantiationService,
			completeResourcesTrustRequest: async (uri, response) => {
				assert.strictEqual(uri.toString(), options.uri.toString());
				completed.complete({ content: content!, response });
			}
		});
		return completed.p;
	}

	function fireResourcesTrustRequest(options: ResourceTrustRequestOptions | readonly ResourceTrustRequestOptions[], overrides: { dialogService?: IDialogService; instantiationService?: IInstantiationService; completeResourcesTrustRequest?: IWorkspaceTrustRequestService['completeResourcesTrustRequest'] }): WorkspaceTrustRequestHandler {
		const resourcesTrustRequest = disposables.add(new Emitter<ResourceTrustRequestOptions>());
		const trustRequestService = new class extends mock<IWorkspaceTrustRequestService>() {
			override readonly onDidInitiateOpenFilesTrustRequest = Event.None;
			override readonly onDidInitiateResourcesTrustRequest = resourcesTrustRequest.event;
			override readonly onDidInitiateWorkspaceTrustRequest = Event.None;
			override completeResourcesTrustRequest = overrides.completeResourcesTrustRequest ?? (async () => { });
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

		const handler = disposables.add(new WorkspaceTrustRequestHandler(overrides.dialogService ?? new class extends mock<IDialogService>() { }, new class extends mock<ICommandService>() { }, labelService, new TestContextService(), disposables.add(new TestWorkspaceTrustManagementService()), trustRequestService, environmentService, productService, overrides.instantiationService ?? new class extends mock<IInstantiationService>() { }));
		for (const request of Array.isArray(options) ? options : [options]) {
			resourcesTrustRequest.fire(request);
		}
		return handler;
	}

	async function getResourcesTrustDetails(options: ResourceTrustRequestOptions): Promise<string[]> {
		return (await getResourcesTrustPrompt(options)).details;
	}

	test('asks a remote agent session decision first and names the environment, folder, and saved scope', async () => {
		const { content, response } = await getRemoteResourcesTrustDialog({
			uri: URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'box', path: '/work/project' }),
			message: 'Message.',
			remoteHostLabel: 'Dev\n\n  Box',
		}, true);

		assert.deepStrictEqual({ content, response }, {
			content: {
				message: 'Trust this folder for this agent session?',
				trustLabel: '&&Trust Folder & Continue',
				instruction: 'Only continue if you trust the authors. The agent can read, modify, and run commands in this folder.',
				environment: 'Dev Box',
				scope: 'Trust applies to this folder:',
				resourceIcon: Codicon.folder,
				resources: ['/work/project'],
				saved: 'Trust is saved in Code - OSS on this computer. It doesn\'t change trust settings on the remote environment.',
			},
			response: WorkspaceTrustUriResponse.Open,
		});
	});

	test('names an unknown remote environment, lists several remote folders, and cancels', async () => {
		const folder = (path: string) => URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'box', path });
		const { content, response } = await getRemoteResourcesTrustDialog({
			uri: folder('/work/alpha'),
			uris: [folder('/work/alpha'), folder('/work/beta')],
			message: 'Message.',
		}, false);

		assert.deepStrictEqual({ message: content.message, environment: content.environment, scope: content.scope, resources: content.resources, response }, {
			message: 'Trust these folders for this agent session?',
			environment: 'Unknown remote environment',
			scope: 'Trust applies to all 2 folders:',
			resources: ['/work/alpha', '/work/beta'],
			response: WorkspaceTrustUriResponse.Cancel,
		});
	});

	test('asks a second remote request after the first is answered instead of replacing it', async () => {
		const folder = (path: string) => URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'box', path });
		const answers = [new DeferredPromise<boolean>(), new DeferredPromise<boolean>()];
		const events: string[] = [];
		const completed = new DeferredPromise<void>();
		const instantiationService = new class extends mock<IInstantiationService>() {
			override createInstance = ((_ctor: unknown, content: IRemoteResourcesTrustDialogContent) => {
				const answer = answers[events.filter(event => event.startsWith('show')).length];
				events.push(`show ${content.resources[0]}`);
				return { show: () => answer.p, dispose: () => events.push(`dispose ${content.resources[0]}`) };
			}) as IInstantiationService['createInstance'];
		};
		fireResourcesTrustRequest([
			{ uri: folder('/work/alpha'), message: 'Message.' },
			{ uri: folder('/work/beta'), message: 'Message.' },
		], {
			instantiationService,
			completeResourcesTrustRequest: async (uri, response) => {
				events.push(`complete ${uri.path} ${response === WorkspaceTrustUriResponse.Open ? 'open' : 'cancel'}`);
				if (uri.path === '/work/beta') {
					completed.complete();
				}
			}
		});

		await new Promise<void>(resolve => setTimeout(resolve, 0));
		const beforeAnswer = [...events];
		answers[0].complete(true);
		await new Promise<void>(resolve => setTimeout(resolve, 0));
		answers[1].complete(false);
		await completed.p;

		assert.deepStrictEqual({ beforeAnswer, events }, {
			beforeAnswer: ['show /work/alpha'],
			events: ['show /work/alpha', 'dispose /work/alpha', 'complete /work/alpha open', 'show /work/beta', 'dispose /work/beta', 'complete /work/beta cancel'],
		});
	});

	test('cancels queued remote requests when the handler is disposed', async () => {
		const folder = (path: string) => URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'box', path });
		const answer = new DeferredPromise<boolean>();
		const events: string[] = [];
		const completed = new DeferredPromise<void>();
		const instantiationService = new class extends mock<IInstantiationService>() {
			override createInstance = ((_ctor: unknown, content: IRemoteResourcesTrustDialogContent) => {
				events.push(`show ${content.resources[0]}`);
				return { show: () => answer.p, dispose: () => { } };
			}) as IInstantiationService['createInstance'];
		};
		const handler = fireResourcesTrustRequest([
			{ uri: folder('/work/alpha'), message: 'Message.' },
			{ uri: folder('/work/beta'), message: 'Message.' },
		], {
			instantiationService,
			completeResourcesTrustRequest: async (uri, response) => {
				events.push(`complete ${uri.path} ${response === WorkspaceTrustUriResponse.Open ? 'open' : 'cancel'}`);
				if (uri.path === '/work/beta') {
					completed.complete();
				}
			}
		});

		await new Promise<void>(resolve => setTimeout(resolve, 0));
		handler.dispose();
		answer.complete(false);
		await completed.p;

		assert.deepStrictEqual(events, ['show /work/alpha', 'complete /work/alpha cancel', 'complete /work/beta cancel']);
	});

	test('scrolls the resource list with Up, Down, Page Up, and Page Down', () => {
		const container = mainWindow.document.body.appendChild(document.createElement('div'));
		const body = renderRemoteResourcesTrustBody(container, {
			message: 'Message',
			trustLabel: 'Trust',
			instruction: 'Instruction',
			environment: 'Box',
			scope: 'Scope',
			resourceIcon: Codicon.folder,
			resources: Array.from({ length: 10 }, (_, index) => `/work/${index}`),
			saved: 'Saved',
		}, new class extends mock<IOpenerService>() { });
		try {
			const list = container.querySelector('ul')!;
			list.style.height = '60px';
			list.style.overflow = 'hidden';
			for (const item of list.querySelectorAll('li')) {
				(item as HTMLElement).style.display = 'block';
				(item as HTMLElement).style.height = '20px';
			}
			const press = (keyCode: number, key: string) => ({ handled: body.scrollByKeyboard(new StandardKeyboardEvent(new KeyboardEvent('keydown', { keyCode, key }))), scrollTop: list.scrollTop });
			assert.deepStrictEqual([
				press(40, 'ArrowDown'),
				press(34, 'PageDown'),
				press(33, 'PageUp'),
				press(38, 'ArrowUp'),
				press(13, 'Enter'),
			], [
				{ handled: true, scrollTop: 20 },
				{ handled: true, scrollTop: 60 },
				{ handled: true, scrollTop: 20 },
				{ handled: true, scrollTop: 0 },
				{ handled: false, scrollTop: 0 },
			]);
		} finally {
			body.dispose();
			container.remove();
		}
	});

	test('keeps keyboard scrolling within the viewport when a resource is taller than the list', () => {
		const container = mainWindow.document.body.appendChild(document.createElement('div'));
		const body = renderRemoteResourcesTrustBody(container, {
			message: 'Message',
			trustLabel: 'Trust',
			instruction: 'Instruction',
			environment: 'Box',
			scope: 'Scope',
			resourceIcon: Codicon.folder,
			resources: ['/work/a-path-that-wraps-to-many-lines', '/work/next'],
			saved: 'Saved',
		}, new class extends mock<IOpenerService>() { });
		try {
			const list = container.querySelector('ul')!;
			list.style.height = '60px';
			list.style.overflow = 'hidden';
			for (const item of list.querySelectorAll('li')) {
				(item as HTMLElement).style.display = 'block';
				(item as HTMLElement).style.height = '100px';
			}
			const press = (keyCode: number, key: string) => ({ handled: body.scrollByKeyboard(new StandardKeyboardEvent(new KeyboardEvent('keydown', { keyCode, key }))), scrollTop: list.scrollTop });
			assert.deepStrictEqual([
				press(40, 'ArrowDown'),
				press(34, 'PageDown'),
			], [
				{ handled: true, scrollTop: 30 },
				{ handled: true, scrollTop: 60 },
			]);
		} finally {
			body.dispose();
			container.remove();
		}
	});

	test('keeps each resource icon beside its path when a long path wraps', () => {
		const container = mainWindow.document.body.appendChild(document.createElement('div'));
		container.classList.add('dialog-message-body');
		container.style.width = '240px';
		const body = renderRemoteResourcesTrustBody(container, {
			message: 'Message',
			trustLabel: 'Trust',
			instruction: 'Instruction',
			environment: 'Box',
			scope: 'Scope',
			resourceIcon: Codicon.folder,
			resources: ['/home/dev/workspaces/contoso-platform/services/a-very-long-folder-name-that-wraps-inside-the-trust-dialog'],
			saved: 'Saved',
		}, new class extends mock<IOpenerService>() { });
		try {
			const [icon, path] = container.querySelectorAll<HTMLElement>('.workspace-trust-resources li > span');
			// Unit tests don't register codicon glyphs, so give the icon its rendered size
			icon.style.width = '16px';
			const iconRect = icon.getBoundingClientRect();
			const range = document.createRange();
			range.selectNodeContents(path);
			// Each wrapped line of the path text has its own line box
			const lines = [...range.getClientRects()];
			assert.deepStrictEqual({
				iconKeepsItsWidth: iconRect.width === 16,
				pathWraps: lines.length > 1,
				pathStartsAfterIcon: lines.every(line => line.left >= iconRect.right),
				wrappedLinesAlign: lines.every(line => line.left === lines[0].left),
			}, {
				iconKeepsItsWidth: true,
				pathWraps: true,
				pathStartsAfterIcon: true,
				wrappedLinesAlign: true,
			});
		} finally {
			body.dispose();
			container.remove();
		}
	});

	test('opens the documentation link without asking to trust its domain', () => {
		const container = document.createElement('div');
		const opened: unknown[] = [];
		const body = renderRemoteResourcesTrustBody(container, {
			message: 'Message',
			trustLabel: 'Trust',
			instruction: 'Instruction',
			environment: 'Box',
			scope: 'Scope',
			resourceIcon: Codicon.folder,
			resources: ['/work/alpha'],
			saved: 'Saved',
		}, new class extends mock<IOpenerService>() {
			override async open(target: URI | string, options?: unknown) {
				opened.push({ target: target.toString(), options });
				return true;
			}
		});

		container.querySelector<HTMLAnchorElement>('.workspace-trust-learn-more a')!.click();

		assert.deepStrictEqual(opened, [{ target: 'https://aka.ms/vscode-workspace-trust', options: { skipValidation: true } }]);
		body.dispose();
	});

	test('renders remote resources as plain text in a list named by its scope', () => {
		const container = document.createElement('div');
		const body = renderRemoteResourcesTrustBody(container, {
			message: 'Message',
			trustLabel: 'Trust',
			instruction: 'Instruction',
			environment: '$(zap) **Box**',
			scope: 'Trust applies to all 2 folders:',
			resourceIcon: Codicon.folder,
			resources: ['/work/[alpha]', '/work/<beta>'],
			saved: 'Saved',
		}, new class extends mock<IOpenerService>() { });

		const list = container.querySelector('ul')!;
		assert.deepStrictEqual({
			environment: container.querySelector('.workspace-trust-environment')!.textContent,
			listLabel: container.querySelector(`#${list.getAttribute('aria-labelledby')}`)?.textContent,
			resources: [...list.querySelectorAll('li')].map(item => item.textContent),
			decorativeIcons: [...container.querySelectorAll('.codicon')].every(icon => icon.getAttribute('aria-hidden') === 'true'),
			scrollable: !!list.closest('.monaco-scrollable-element'),
		}, {
			environment: '$(zap) **Box**',
			listLabel: 'Trust applies to all 2 folders:',
			resources: ['/work/[alpha]', '/work/<beta>'],
			decorativeIcons: true,
			scrollable: true,
		});
		body.dispose();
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
