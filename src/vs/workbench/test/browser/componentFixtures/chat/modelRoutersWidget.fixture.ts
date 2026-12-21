/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { IAgentModelRouterRoute } from '../../../../../platform/agentHost/common/meta/agentModelMeta.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IListService, ListService } from '../../../../../platform/list/browser/listService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IChatWidgetService } from '../../../../contrib/chat/browser/chat.js';
import { ModelRoutersWidget } from '../../../../contrib/chat/browser/chatManagement/modelRoutersWidget.js';
import { SessionType } from '../../../../contrib/chat/common/chatSessionsService.js';
import { ILanguageModelChatMetadata, ILanguageModelsService } from '../../../../contrib/chat/common/languageModels.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices, waitForFixtureDomCondition } from '../fixtureUtils.js';

const routersFolder = URI.file('/home/user/.agents/model-routers');

function model(id: string, name: string, overrides: Partial<ILanguageModelChatMetadata> = {}): ILanguageModelChatMetadata {
	return {
		extension: new ExtensionIdentifier('fixture.agent-host'),
		id, name, vendor: SessionType.AgentHostCopilot, version: '1', family: id,
		maxInputTokens: 0, maxOutputTokens: 0,
		isDefaultForLocation: {},
		targetChatSessionType: SessionType.AgentHostCopilot,
		...overrides,
	};
}

/** A router as the Copilot agent lists it among its models, with the file the page opens it from. */
interface IFixtureRouter {
	readonly file: string;
	readonly name: string;
	readonly description: string;
	readonly routes: readonly IAgentModelRouterRoute[];
	readonly switching?: boolean;
	readonly warning?: string;
}

const dailyDriver: IFixtureRouter = {
	file: 'daily-driver',
	name: 'Daily Driver',
	description: 'Opus for features, bugs and reviews; Sonnet for writing; Haiku for approvals and quick answers.',
	routes: [
		{ name: 'build', model: 'Claude Opus 5.5', effort: 'high', when: 'Building a feature or fixing a bug, including finding the cause first. Explaining or understanding something that has to be read before it can be answered, such as an issue, a pull request, a screenshot or logs.' },
		{ name: 'review', model: 'Claude Opus 5.5', effort: 'high', contextTokens: 1_000_000, when: 'A thorough review of a pull request, branch, commit or diff that looks for bugs, regressions and risky changes.' },
		{ name: 'write', model: 'Claude Sonnet 5.5', effort: 'medium', when: 'Writing or rewording prose, such as an issue, a pull request description, a reply to a comment or release notes.' },
		{ name: 'quick', model: 'Claude Haiku 5.5', when: 'A quick sign-off or a short answer that needs nothing read first.' },
	],
};

const teamDemo: IFixtureRouter = {
	file: 'team-demo',
	name: 'Team Demo',
	description: 'Plans on Opus, builds on Sonnet.',
	routes: [
		{ model: 'Claude Opus 5.5', when: 'Planning work before it is built.' },
		{ model: 'Claude Sonnet 5.5', when: 'Building what was planned.' },
	],
	switching: true,
};

const broken: IFixtureRouter = {
	file: 'reviews',
	name: 'reviews',
	description: 'A second opinion from another provider.',
	routes: [],
	warning: 'reviews.model-router.yaml has errors: Add `version: 1`.',
};

/** More routers than the page lists before it offers to search them. */
const many: readonly IFixtureRouter[] = [dailyDriver, teamDemo, broken, { file: 'writing', name: 'Writing', description: 'Sonnet for docs and release notes.', routes: [{ model: 'Claude Sonnet 5.5', when: 'Any writing.' }] }];

function routerModel(router: IFixtureRouter): ILanguageModelChatMetadata {
	return model(`model-router:${router.file}`, router.name, {
		tooltip: router.description,
		detailsResource: URI.joinPath(routersFolder, `${router.file}.model-router.yaml`),
		modelRouterRoutes: router.routes,
		...(router.routes.length > 1 ? { modelRouterSwitching: router.switching ? 'auto' : 'first-turn' } : {}),
		...(router.warning ? { warningText: { modelRouter: router.warning }, statusIcon: Codicon.warning } : {}),
	});
}

/** The file of a router, as the page reads it to change it. */
function routerFile(router: IFixtureRouter): string {
	const references: Record<string, string> = { 'Claude Opus 5.5': 'claude-opus-5.5', 'Claude Sonnet 5.5': 'claude-sonnet-5.5', 'Claude Haiku 5.5': 'claude-haiku-5.5' };
	return [
		'version: 1',
		`display-name: ${router.name}`,
		`description: ${router.description}`,
		...(router.switching ? ['switching: true'] : []),
		'routes:',
		...router.routes.flatMap(route => [
			...(route.name ? [`  - name: ${route.name}`, `    model: ${references[route.model]}`] : [`  - model: ${references[route.model]}`]),
			...(route.effort ? [`    effort: ${route.effort}`] : []),
			...(route.contextTokens ? ['    context-size: long'] : []),
			`    when: ${route.when}`,
		]),
		'',
	].join('\n');
}

interface IRenderOptions {
	readonly routers?: readonly IFixtureRouter[];
	readonly width?: number;
	readonly height?: number;
	/** The window is on a remote, whose agent's router files this window can't write. */
	readonly remote?: boolean;
	/** Drives the rendered page the way a user would, and resolves once it shows what the fixture is of. */
	readonly interact?: (container: HTMLElement, context: ComponentFixtureContext) => void | Promise<void>;
}

async function renderRouters(context: ComponentFixtureContext, options: IRenderOptions = {}): Promise<void> {
	const { container, disposableStore, theme } = context;
	const width = options.width ?? 760;
	const height = options.height ?? 560;
	container.classList.add('monaco-workbench');
	container.style.width = `${width}px`;
	container.style.height = `${height}px`;
	container.style.overflow = 'hidden';
	container.style.backgroundColor = 'var(--vscode-editor-background)';
	// The frame the editor gives the page.
	const frame = dom.append(container, dom.$('.model-routers-editor'));

	const routers = options.routers ?? [];
	const models = [
		model('claude-opus-5.5', 'Claude Opus 5.5', { configurationSchema: { properties: { thinkingLevel: { enum: ['low', 'medium', 'high'] }, contextSize: { enum: [200_000, 1_000_000] } } } }),
		model('claude-sonnet-5.5', 'Claude Sonnet 5.5', { configurationSchema: { properties: { thinkingLevel: { enum: ['low', 'medium', 'high'] } } } }),
		model('claude-haiku-5.5', 'Claude Haiku 5.5'),
		...routers.map(routerModel),
	];
	const fileService = disposableStore.add(new FileService(new NullLogService()));
	disposableStore.add(fileService.registerProvider(Schemas.file, disposableStore.add(new InMemoryFileSystemProvider())));
	for (const router of routers) {
		await fileService.writeFile(URI.joinPath(routersFolder, `${router.file}.model-router.yaml`), VSBuffer.fromString(router.warning ? `description: ${router.description}\n` : routerFile(router)));
	}

	const instantiationService = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: registration => {
			registerWorkbenchServices(registration);
			registration.define(IContextKeyService, ContextKeyService);
			registration.define(IMenuService, MenuService);
			registration.defineInstance(IConfigurationService, new TestConfigurationService());
			registration.define(IListService, ListService);
			registration.defineInstance(ILayoutService, new class extends mock<ILayoutService>() {
				override readonly mainContainer = container;
				override readonly activeContainer = container;
				override readonly onDidLayoutContainer = Event.None;
				override getContainer(): HTMLElement { return container; }
			}());
			registration.define(IContextViewService, ContextViewService);
			registration.defineInstance(IFileService, fileService);
			registration.defineInstance(ILanguageModelsService, new class extends mock<ILanguageModelsService>() {
				override readonly onDidChangeLanguageModels = Event.None;
				override getLanguageModelIds() { return models.map(candidate => candidate.id); }
				override lookupLanguageModel(id: string) { return models.find(candidate => candidate.id === id); }
			}());
			registration.defineInstance(IPathService, new class extends mock<IPathService>() {
				override userHome(options: { preferLocal: true }): URI;
				override userHome(options?: { preferLocal: boolean }): Promise<URI>;
				override userHome(options?: { preferLocal: boolean }): URI | Promise<URI> {
					const home = URI.file('/home/user');
					return options?.preferLocal ? home : Promise.resolve(home);
				}
			}());
			registration.defineInstance(ITextFileService, new class extends mock<ITextFileService>() {
				override isDirty() { return false; }
			}());
			registration.defineInstance(IWorkbenchEnvironmentService, new class extends mock<IWorkbenchEnvironmentService>() {
				override readonly remoteAuthority = options.remote ? 'ssh-remote+box' : undefined;
				override readonly isSessionsWindow = false;
			}());
			registration.defineInstance(IChatWidgetService, new class extends mock<IChatWidgetService>() { }());
		},
	});

	const widget = disposableStore.add(instantiationService.createInstance(ModelRoutersWidget, { beforeNavigate: async () => true, openFile: async () => { } }));
	frame.appendChild(widget.element);
	widget.layout(height, width);
	await options.interact?.(container, context);
}

/** Picks a router's row, which shows the router beside the table. */
function openDetails(container: HTMLElement, name: string): void {
	const row = [...container.querySelectorAll<HTMLElement>('.monaco-list-row')].find(candidate => candidate.textContent?.includes(name));
	if (!row) {
		throw new Error(`No row for ${name}`);
	}
	row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function clickButton(container: HTMLElement, label: string): void {
	const button = [...container.querySelectorAll<HTMLElement>('.monaco-button')].find(candidate => candidate.textContent?.includes(label));
	if (!button) {
		throw new Error(`No button labelled ${label}`);
	}
	button.click();
}

/** Opens a router to be changed, from its details. */
async function editRouter(container: HTMLElement, { disposableStore }: ComponentFixtureContext, name: string): Promise<void> {
	openDetails(container, name);
	clickButton(container.querySelector<HTMLElement>('.model-router-details-actions')!, 'Edit');
	await waitForFixtureDomCondition(container, () => !!container.querySelector('.model-router-form'), disposableStore);
}

export default defineThemedFixtureGroup({ path: 'chat/modelRouters/' }, {
	/** With no routers, the page says how to start one. */
	Empty: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => renderRouters(context, { width: 960, height: 420 }),
	}),
	/** The routers as a table. */
	Routers: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => renderRouters(context, { routers: many, width: 960, height: 520 }),
	}),
	/** A router that is picked shows beside the table, with its routes. */
	Details: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => renderRouters(context, { routers: many, width: 960, height: 640, interact: container => openDetails(container, 'Daily Driver') }),
	}),
	/** A router that can change route says so, and what that means. */
	DetailsRouteSwitching: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderRouters(context, { routers: many, width: 960, height: 520, interact: container => openDetails(container, 'Team Demo') }),
	}),
	/** A router the agent warns about says what is wrong, and offers to put it right. */
	DetailsWarning: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderRouters(context, { routers: many, width: 960, height: 520, interact: container => openDetails(container, 'reviews') }),
	}),
	/** In a narrow page the table and the details stack. */
	Narrow: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderRouters(context, { routers: [dailyDriver, teamDemo], width: 420, height: 700, interact: container => openDetails(container, 'Team Demo') }),
	}),
	/** A remote agent's routers are files on its machine, so they are written and changed in a chat. */
	Remote: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderRouters(context, { routers: [dailyDriver, teamDemo], remote: true, width: 960, height: 520, interact: container => openDetails(container, 'Team Demo') }),
	}),
	/** A new router, written by hand. */
	NewRouter: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderRouters(context, { width: 960, height: 760, interact: container => clickButton(container.querySelector<HTMLElement>('.management-modal-actions')!, 'Create Manually') }),
	}),
	/** A router opened to be changed. */
	EditRouter: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderRouters(context, { routers: [dailyDriver, teamDemo], width: 960, height: 760, interact: (container, fixtureContext) => editRouter(container, fixtureContext, 'Daily Driver') }),
	}),
});
