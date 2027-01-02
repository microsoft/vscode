/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { Emitter } from '../../../../../../../base/common/event.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationInspectOverrides, IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IInputOptions, IQuickInputHideEvent, IQuickInputService, IQuickTree, IQuickTreeItem, QuickInputHideReason } from '../../../../../../../platform/quickinput/common/quickInput.js';
import { extractUrlPatterns, IUrlApprovalSettings } from '../../../../../../../platform/url/common/urlApprovalPatterns.js';
import { IWorkspaceContextService } from '../../../../../../../platform/workspace/common/workspace.js';
import { IPreferencesService } from '../../../../../../services/preferences/common/preferences.js';
import { TestContextService } from '../../../../../../test/common/workbenchTestServices.js';
import { ToolConfirmKind } from '../../../../common/chatService/chatService.js';
import { ChatConfiguration } from '../../../../common/constants.js';
import { ToolDataSource } from '../../../../common/tools/languageModelToolsService.js';
import { ChatUrlFetchingConfirmationContribution } from '../../../../common/tools/builtinTools/chatUrlFetchingConfirmation.js';

suite('ChatUrlFetchingConfirmationContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	test('toggles request approval for retained URL patterns without overwriting newer approvals', async () => {
		const setting = ChatConfiguration.AutoApprovedUrls;
		const configurationService = new TestConfigurationService({
			[setting]: {
				'first.example': { approveRequest: true, approveResponse: false },
				'second.example': true,
			}
		});
		store.add(configurationService.onDidChangeConfigurationEmitter);
		sinon.stub(configurationService, 'updateValue').callsFake((key, value) => configurationService.setUserConfiguration(key, value));
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IQuickInputService, {});
		instantiationService.stub(IPreferencesService, {});
		const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, () => undefined);
		const [first, second] = contribution.getManageActions();
		await first.onDidChangeChecked!(false);
		await second.onDidChangeChecked!(false);
		const unchecked = configurationService.getValue(setting);
		await configurationService.setUserConfiguration(setting, { 'new.example': { approveResponse: true } });
		await first.onDidChangeChecked!(true);
		const restored = configurationService.getValue(setting);
		await second.onDidTriggerItemButton!(second.buttons![0]);
		const afterDelete = configurationService.getValue(setting);
		await first.onDidTriggerItemButton!(first.buttons![0]);

		assert.deepStrictEqual({ unchecked, restored, afterDelete, approvals: configurationService.getValue(setting) }, {
			unchecked: { 'second.example': { approveRequest: false, approveResponse: true } },
			restored: {
				'new.example': { approveResponse: true },
				'first.example': { approveRequest: true, approveResponse: false },
			},
			afterDelete: restored,
			approvals: { 'new.example': { approveResponse: true } },
		});
	});

	test('overrides default URL patterns instead of copying or deleting them', async () => {
		const setting = ChatConfiguration.AutoApprovedUrls;
		const defaultValue = { 'default.example': true };
		let userValue: Record<string, unknown> = { 'user.example': true };
		const configurationService = new TestConfigurationService();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		sinon.stub(configurationService, 'getValue').callsFake(() => ({ ...defaultValue, ...userValue }));
		sinon.stub(configurationService, 'inspect').callsFake(() => ({ value: { ...defaultValue, ...userValue }, defaultValue, userValue }));
		sinon.stub(configurationService, 'updateValue').callsFake(async (_key, value) => { userValue = value as Record<string, unknown>; });
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IQuickInputService, {});
		instantiationService.stub(IPreferencesService, {});
		const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, () => undefined);
		const defaultItem = () => contribution.getManageActions().find(item => item.label === 'default.example')!;
		const states: [boolean | 'mixed' | undefined, Record<string, unknown>][] = [[defaultItem().checked, userValue]];
		await defaultItem().onDidChangeChecked!(false);
		states.push([defaultItem().checked, userValue]);
		await defaultItem().onDidChangeChecked!(true);
		states.push([defaultItem().checked, userValue]);
		await defaultItem().onDidTriggerItemButton!(defaultItem().buttons![0]);
		states.push([defaultItem().checked, userValue]);

		assert.deepStrictEqual({ setting, states }, {
			setting,
			states: [
				[true, { 'user.example': true }],
				[false, { 'user.example': true, 'default.example': { approveRequest: false, approveResponse: true } }],
				[true, { 'user.example': true }],
				[false, { 'user.example': true, 'default.example': false }],
			],
		});
	});

	for (const target of [ConfigurationTarget.WORKSPACE, ConfigurationTarget.WORKSPACE_FOLDER]) {
		test(`edits URL patterns at configuration target ${target} using its latest value`, async () => {
			const userValue = { 'user.example': true };
			let workspaceValue: Record<string, boolean | IUrlApprovalSettings> = { 'scoped.example': true };
			let workspaceFolderValue: Record<string, boolean | IUrlApprovalSettings> | undefined = target === ConfigurationTarget.WORKSPACE_FOLDER
				? { 'scoped.example': { approveRequest: true, approveResponse: false } }
				: undefined;
			const writes: { target: ConfigurationTarget | undefined; approvals: Record<string, boolean | IUrlApprovalSettings> }[] = [];
			const configurationService = new TestConfigurationService();
			store.add(configurationService.onDidChangeConfigurationEmitter);
			sinon.stub(configurationService, 'updateValue').callsFake(async (_key: string, value: unknown, writeTarget?: unknown) => {
				const approvals = value as Record<string, boolean | IUrlApprovalSettings>;
				writes.push({ target: writeTarget as ConfigurationTarget | undefined, approvals });
				if (writeTarget === ConfigurationTarget.WORKSPACE_FOLDER) {
					workspaceFolderValue = approvals;
				} else if (writeTarget === ConfigurationTarget.WORKSPACE) {
					workspaceValue = approvals;
				}
			});
			sinon.stub(configurationService, 'getValue').callsFake(() => ({ ...userValue, ...workspaceValue, ...workspaceFolderValue }));
			sinon.stub(configurationService, 'inspect').callsFake(() => ({ userValue, workspaceValue, workspaceFolderValue }));
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(IConfigurationService, configurationService);
			instantiationService.stub(IWorkspaceContextService, new TestContextService());
			instantiationService.stub(IQuickInputService, {});
			instantiationService.stub(IPreferencesService, {});
			const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, () => undefined);
			const item = contribution.getManageActions().find(item => item.label === 'scoped.example')!;
			if (workspaceFolderValue) {
				workspaceFolderValue = { ...workspaceFolderValue, 'new.example': true };
			} else {
				workspaceValue = { ...workspaceValue, 'new.example': true };
			}
			await item.onDidChangeChecked!(false);
			const unchecked = contribution.getManageActions().find(item => item.label === 'scoped.example')!.checked;
			await item.onDidTriggerItemButton!(item.buttons![0]);

			assert.deepStrictEqual({ unchecked, writes, userValue }, {
				unchecked: false,
				writes: [
					{
						target, approvals: target === ConfigurationTarget.WORKSPACE
							? { 'scoped.example': { approveRequest: false, approveResponse: true }, 'new.example': true }
							: { 'scoped.example': false, 'new.example': true }
					},
					{ target, approvals: { 'new.example': true } },
				],
				userValue: { 'user.example': true },
			});
		});
	}

	test('writes approvals to user settings when the workspace value is filtered out', async () => {
		let userValue: Record<string, boolean | IUrlApprovalSettings> = { 'user.example': true, 'other.example': true };
		const filteredWorkspaceValue = { 'user.example': false, 'workspace.example': true };
		const writes: { target: unknown; approvals: unknown }[] = [];
		const configurationService = new TestConfigurationService();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		sinon.stub(configurationService, 'getValue').callsFake(() => userValue);
		sinon.stub(configurationService, 'inspect').callsFake((_key: string, overrides?: IConfigurationInspectOverrides) => ({
			value: userValue,
			userValue,
			workspaceValue: overrides?.includeFilteredWorkspaceSettings === false ? undefined : filteredWorkspaceValue,
		}));
		sinon.stub(configurationService, 'updateValue').callsFake(async (_key: string, value: unknown, target?: unknown) => {
			writes.push({ target, approvals: value });
			userValue = value as Record<string, boolean | IUrlApprovalSettings>;
		});
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IQuickInputService, {});
		instantiationService.stub(IPreferencesService, {});
		const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, () => undefined);
		const item = contribution.getManageActions().find(item => item.label === 'user.example')!;
		await item.onDidTriggerItemButton!(item.buttons![0]);
		await contribution.reset();

		assert.deepStrictEqual(writes, [
			{ target: ConfigurationTarget.USER, approvals: { 'other.example': true } },
			{ target: ConfigurationTarget.USER, approvals: {} },
		]);
	});

	test('dismissing the URL approval tree without changes writes nothing', async () => {
		const configurationService = new TestConfigurationService({ [ChatConfiguration.AutoApprovedUrls]: { 'user.example': true } });
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const update = sinon.stub(configurationService, 'updateValue').resolves();
		const onDidHide = store.add(new Emitter<IQuickInputHideEvent>());
		let itemTree: IQuickTreeItem[] = [];
		const quickTree: Partial<IQuickTree<IQuickTreeItem>> = {
			get itemTree() { return itemTree; },
			setItemTree: items => { itemTree = items; },
			onDidAccept: store.add(new Emitter<void>()).event,
			onDidHide: onDidHide.event,
			show: () => { },
			hide: () => { },
			dispose: () => { },
		};
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IQuickInputService, { createQuickTree: <T extends IQuickTreeItem>() => quickTree as IQuickTree<T> });
		instantiationService.stub(IPreferencesService, {});
		const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, () => ['https://unapproved.example/page']);
		const moreOptions = contribution.getPreConfirmActions({ toolId: 'fetch', source: ToolDataSource.Internal, parameters: {} }).at(-1)!;
		const result = moreOptions.select();
		onDidHide.fire({ reason: QuickInputHideReason.Other });

		assert.deepStrictEqual({ approved: await result, writes: update.callCount }, { approved: false, writes: 0 });
	});

	test('restoring a default URL approval in a remote window keeps the remote override', async () => {
		const url = 'https://default.example/page';
		const pattern = extractUrlPatterns(URI.parse(url))[0];
		const override = { [pattern]: { approveRequest: false, approveResponse: true } };
		const configurationService = new TestConfigurationService();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		sinon.stub(configurationService, 'getValue').callsFake(() => override);
		sinon.stub(configurationService, 'inspect').callsFake(() => ({ value: override, defaultValue: { [pattern]: true }, userRemoteValue: override, userLocalValue: override }));
		const writes: { value: unknown; target: unknown }[] = [];
		sinon.stub(configurationService, 'updateValue').callsFake(async (_key: string, value: unknown, target?: unknown) => { writes.push({ value, target }); });
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IQuickInputService, {});
		instantiationService.stub(IPreferencesService, {});
		const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, () => [url]);
		await contribution.getPreConfirmActions({ toolId: 'fetch', source: ToolDataSource.Internal, parameters: {} })[0].select();

		assert.deepStrictEqual(writes, [{ value: { [pattern]: true }, target: ConfigurationTarget.USER_REMOTE }]);
	});

	test('file URL rules cannot be selected as working auto-approvals', async () => {
		const fileUrl = URI.file('/workspace/private.txt').toString();
		const webUrl = 'https://example.test/docs';
		const configurationService = new TestConfigurationService({ [ChatConfiguration.AutoApprovedUrls]: { [fileUrl]: true, [webUrl]: true } });
		store.add(configurationService.onDidChangeConfigurationEmitter);
		let inputOptions: IInputOptions | undefined;
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IQuickInputService, { input: async options => { inputOptions = options; return undefined; } });
		instantiationService.stub(IPreferencesService, {});
		const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, parameters => (parameters as { urls: string[] }).urls);
		const storedFileRule = contribution.getManageActions().find(item => item.label === fileUrl)!;
		await contribution.getManageActions().find(item => item.label === 'Add URL Pattern...')!.onDidOpen!();
		const ref = (url: string) => ({ toolId: 'fetch', source: ToolDataSource.Internal, parameters: { urls: [url] } });

		assert.deepStrictEqual({
			fileRule: {
				checked: storedFileRule.checked,
				pickable: storedFileRule.pickable,
				description: storedFileRule.description,
				ariaLabel: storedFileRule.ariaLabel,
				deleteButton: storedFileRule.buttons?.[0]?.tooltip,
			},
			fileActions: contribution.getPreConfirmActions(ref(fileUrl)).map(action => action.label),
			fileResponseActions: contribution.getPostConfirmActions(ref(fileUrl)).map(action => action.label),
			webActions: contribution.getPreConfirmActions(ref(webUrl)).map(action => action.label),
			validation: await Promise.all([fileUrl, 'FILE:///tmp/plan.md', webUrl].map(value => inputOptions?.validateInput?.(value))),
		}, {
			fileRule: {
				checked: false,
				pickable: false,
				description: 'Non-HTTP(S) URL rules in this setting are ignored',
				ariaLabel: `${fileUrl}. Non-HTTP(S) URL rules in this setting are ignored`,
				deleteButton: 'Delete',
			},
			fileActions: [],
			fileResponseActions: [],
			webActions: ['Allow requests to example.test/docs', 'Allow requests to example.test', 'Allow requests to...'],
			validation: ['Only HTTP(S) URL patterns can be approved by this setting.', 'Only HTTP(S) URL patterns can be approved by this setting.', undefined],
		});
	});

	test('non-web URL rules are unavailable and cannot be added while domain ports stay valid', async () => {
		const remote = 'vscode-remote://fixture.invalid/workspace/notes';
		const userData = 'VSCODE-USERDATA:/notes';
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.AutoApprovedUrls]: {
				[remote]: true,
				[userData]: { approveRequest: true, approveResponse: true },
				'custom:opaque': true,
				'localhost:3000': true,
				'example.test:8443': true,
			},
		});
		store.add(configurationService.onDidChangeConfigurationEmitter);
		let inputOptions: IInputOptions | undefined;
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IQuickInputService, { input: async options => { inputOptions = options; return undefined; } });
		instantiationService.stub(IPreferencesService, {});
		const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, () => undefined);
		const ignored = [remote, userData, 'custom:opaque'].map(pattern => {
			const item = contribution.getManageActions().find(item => item.label === pattern)!;
			return [item.checked, item.pickable, item.description, item.ariaLabel, item.buttons?.[0]?.tooltip];
		});
		const domainPorts = ['localhost:3000', 'example.test:8443'].map(pattern => {
			const item = contribution.getManageActions().find(item => item.label === pattern)!;
			return [item.checked, item.pickable, item.description];
		});
		await contribution.getManageActions().find(item => item.label === 'Add URL Pattern...')!.onDidOpen!();

		assert.deepStrictEqual({
			ignored,
			domainPorts,
			validation: await Promise.all([remote, userData, 'custom:opaque', 'file:80', 'HTTPS://example.test', 'localhost:3000', 'example.test:8443'].map(value => inputOptions?.validateInput?.(value))),
		}, {
			ignored: [remote, userData, 'custom:opaque'].map(pattern => [
				false, false, 'Non-HTTP(S) URL rules in this setting are ignored', `${pattern}. Non-HTTP(S) URL rules in this setting are ignored`, 'Delete'
			]),
			domainPorts: ['localhost:3000', 'example.test:8443'].map(() => [true, undefined, 'Approve all']),
			validation: [
				'Only HTTP(S) URL patterns can be approved by this setting.',
				'Only HTTP(S) URL patterns can be approved by this setting.',
				'Only HTTP(S) URL patterns can be approved by this setting.',
				'Only HTTP(S) URL patterns can be approved by this setting.',
				undefined, undefined, undefined,
			],
		});
	});

	test('case-variant file URLs cannot be pre-approved or offered URL approval actions', () => {
		const fileUrl = 'File://fixture.invalid/notes';
		const configurationService = new TestConfigurationService({ [ChatConfiguration.AutoApprovedUrls]: { [fileUrl]: true } });
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IQuickInputService, {});
		instantiationService.stub(IPreferencesService, {});
		const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, parameters => (parameters as { urls: string[] }).urls);
		const ref = { toolId: 'fetch', source: ToolDataSource.Internal, parameters: { urls: [fileUrl] } };

		assert.deepStrictEqual({
			request: contribution.getPreConfirmAction(ref),
			response: contribution.getPostConfirmAction(ref),
			requestActions: contribution.getPreConfirmActions(ref).map(action => action.label),
			responseActions: contribution.getPostConfirmActions(ref).map(action => action.label),
		}, { request: undefined, response: undefined, requestActions: [], responseActions: [] });
	});

	test('mixed-case web fetches honor wildcard request and response approvals', () => {
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.AutoApprovedUrls]: { '*': { approveRequest: true, approveResponse: false } },
		});
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IQuickInputService, {});
		instantiationService.stub(IPreferencesService, {});
		const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, parameters => (parameters as { urls: string[] }).urls);
		const urls = ['HTTPS://example.test/docs', 'HTTP://other.test/docs'];
		const ref = { toolId: 'fetch', source: ToolDataSource.Internal, parameters: { urls } };

		assert.deepStrictEqual({
			request: contribution.getPreConfirmAction(ref),
			response: contribution.getPostConfirmAction(ref),
		}, {
			request: { type: ToolConfirmKind.Setting, id: ChatConfiguration.AutoApprovedUrls },
			response: undefined,
		});
	});

	test('URL approval actions allow web URLs alongside workspace files, but not outside files', () => {
		const configurationService = new TestConfigurationService({ [ChatConfiguration.AutoApprovedUrls]: {} });
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IQuickInputService, {});
		instantiationService.stub(IPreferencesService, {});
		const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, parameters => (parameters as { urls: string[] }).urls);
		const workingDirectory = URI.file('/workspace');
		const webUrl = 'https://example.test/docs';
		const ref = (file: URI) => ({
			toolId: 'fetch',
			source: ToolDataSource.Internal,
			parameters: { urls: [webUrl, file.toString()] },
			workingDirectory,
		});

		assert.deepStrictEqual({
			workspaceFile: contribution.getPreConfirmActions(ref(URI.file('/workspace/notes.txt'))).map(action => action.label),
			outsideFile: contribution.getPreConfirmActions(ref(URI.file('/outside/notes.txt'))).map(action => action.label),
			outsideFileResponse: contribution.getPostConfirmActions(ref(URI.file('/outside/notes.txt'))).map(action => action.label),
		}, {
			workspaceFile: ['Allow requests to example.test/docs', 'Allow requests to example.test', 'Allow requests to...'],
			outsideFile: [],
			outsideFileResponse: [],
		});
	});

	test('URL approval actions handle an in-workspace file before a web URL', () => {
		const configurationService = new TestConfigurationService({ [ChatConfiguration.AutoApprovedUrls]: {} });
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IQuickInputService, {});
		instantiationService.stub(IPreferencesService, {});
		const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, parameters => (parameters as { urls: string[] }).urls);
		const workingDirectory = URI.file('/workspace');
		const ref = {
			toolId: 'fetch',
			source: ToolDataSource.Internal,
			parameters: { urls: [URI.file('/workspace/notes.txt').toString(), 'https://example.test/docs'] },
			workingDirectory,
		};

		assert.deepStrictEqual({
			request: contribution.getPreConfirmActions(ref).map(action => action.label),
			response: contribution.getPostConfirmActions(ref).map(action => action.label),
		}, {
			request: ['Allow requests to example.test/docs', 'Allow requests to example.test', 'Allow requests to...'],
			response: ['Allow responses from example.test/docs', 'Allow responses from example.test', 'Allow requests to...'],
		});
	});

	test('non-web file resources never receive URL approval actions outside the working directory', () => {
		const webUrl = 'https://example.test/docs';
		const workspaceFile = URI.parse('vscode-remote://fixture.invalid/workspace/notes.txt');
		const outsideFile = URI.parse('vscode-remote://fixture.invalid/outside/notes.txt');
		const fileAlias = URI.parse('vscode-userdata:/outside/notes.txt');
		const configurationService = new TestConfigurationService({
			[ChatConfiguration.AutoApprovedUrls]: { '*': true, [outsideFile.toString()]: true },
		});
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IQuickInputService, {});
		instantiationService.stub(IPreferencesService, {});
		const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, parameters => (parameters as { urls: string[] }).urls);
		const workingDirectory = URI.parse('vscode-remote://fixture.invalid/workspace');
		const ref = (file: URI) => ({
			toolId: 'fetch',
			source: ToolDataSource.Internal,
			parameters: { urls: [file.toString(), webUrl] },
			workingDirectory,
		});
		const workspaceRef = ref(workspaceFile);
		const outsideRef = ref(outsideFile);
		const aliasRef = ref(fileAlias);

		assert.deepStrictEqual({
			workspaceApproval: contribution.getPreConfirmAction(workspaceRef),
			workspaceActions: contribution.getPreConfirmActions(workspaceRef).map(action => action.label),
			outsideApproval: contribution.getPreConfirmAction(outsideRef),
			outsideActions: contribution.getPreConfirmActions(outsideRef).map(action => action.label),
			outsideResponseActions: contribution.getPostConfirmActions(outsideRef).map(action => action.label),
			aliasActions: contribution.getPreConfirmActions(aliasRef).map(action => action.label),
		}, {
			workspaceApproval: { type: ToolConfirmKind.Setting, id: ChatConfiguration.AutoApprovedUrls },
			workspaceActions: ['Allow requests to example.test/docs', 'Allow requests to example.test', 'Allow requests to...'],
			outsideApproval: undefined,
			outsideActions: [],
			outsideResponseActions: [],
			aliasActions: [],
		});
	});

	test('adding an existing default URL pattern preserves response approval', async () => {
		const defaultValue = { 'default.example': true, 'response.example': { approveResponse: true } };
		let userValue: Record<string, boolean | IUrlApprovalSettings> = {};
		const writes: { value: Record<string, boolean | IUrlApprovalSettings>; target: ConfigurationTarget | undefined }[] = [];
		const configurationService = new TestConfigurationService();
		store.add(configurationService.onDidChangeConfigurationEmitter);
		sinon.stub(configurationService, 'updateValue').callsFake(async (_key: string, value: unknown, target?: unknown) => {
			userValue = value as Record<string, boolean | IUrlApprovalSettings>;
			writes.push({ value: userValue, target: target as ConfigurationTarget | undefined });
		});
		sinon.stub(configurationService, 'getValue').callsFake(() => ({ ...defaultValue, ...userValue }));
		sinon.stub(configurationService, 'inspect').callsFake(() => ({ defaultValue, userValue }));
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		const inputs = Object.keys(defaultValue);
		instantiationService.stub(IQuickInputService, { input: async () => inputs.shift() });
		instantiationService.stub(IPreferencesService, {});
		const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, () => undefined);
		const addItem = contribution.getManageActions().find(item => item.label === 'Add URL Pattern...')!;
		await addItem.onDidOpen!();
		await addItem.onDidOpen!();

		assert.deepStrictEqual(writes, [
			{ value: { 'default.example': { approveRequest: true, approveResponse: true } }, target: ConfigurationTarget.USER },
			{ value: { 'default.example': { approveRequest: true, approveResponse: true }, 'response.example': { approveRequest: true, approveResponse: true } }, target: ConfigurationTarget.USER },
		]);
	});

	test('adds request-only URL patterns while preserving existing response approvals', async () => {
		const setting = ChatConfiguration.AutoApprovedUrls;
		const configurationService = new TestConfigurationService({
			[setting]: {
				'existing.example': { approveRequest: false, approveResponse: true },
				'boolean.example': true,
				'blocked.example': false,
				'unrelated.example': { approveRequest: true, approveResponse: false },
			}
		});
		store.add(configurationService.onDidChangeConfigurationEmitter);
		const update = sinon.stub(configurationService, 'updateValue').callsFake((key, value) => configurationService.setUserConfiguration(key, value));
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		const inputs = [' example.com ', 'existing.example', 'boolean.example', 'blocked.example', undefined, '   '];
		let inputOptions: IInputOptions | undefined;
		instantiationService.stub(IQuickInputService, {
			input: async options => {
				inputOptions = options;
				return inputs.shift();
			}
		});
		instantiationService.stub(IPreferencesService, {});
		const contribution = instantiationService.createInstance(ChatUrlFetchingConfirmationContribution, () => undefined);
		const items = contribution.getManageActions();
		const addItem = items.find(item => item.label === 'Add URL Pattern...')!;
		for (let index = 0; index < 6; index++) {
			await addItem.onDidOpen!();
		}

		assert.deepStrictEqual({
			actions: items.slice(-2).map(item => [item.label, item.pickable]),
			approvals: configurationService.inspect(setting).userValue,
			writeCount: update.callCount,
			userSettingsOnly: update.args.every(arguments_ => arguments_.at(-1) === ConfigurationTarget.USER),
			validation: await Promise.all(['', '   ', 'example.com'].map(value => inputOptions?.validateInput?.(value))),
		}, {
			actions: [['Add URL Pattern...', false], ['More Options...', false]],
			approvals: {
				'existing.example': { approveRequest: true, approveResponse: true },
				'boolean.example': { approveRequest: true, approveResponse: true },
				'blocked.example': { approveRequest: true, approveResponse: false },
				'unrelated.example': { approveRequest: true, approveResponse: false },
				'example.com': { approveRequest: true, approveResponse: false },
			},
			writeCount: 4,
			userSettingsOnly: true,
			validation: ['Enter a domain or URL pattern.', 'Enter a domain or URL pattern.', undefined],
		});
	});
});
