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
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { IAgentModelRouterRoute } from '../../../../../platform/agentHost/common/meta/agentModelMeta.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IListService, ListService } from '../../../../../platform/list/browser/listService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IChatWidgetService } from '../../../../contrib/chat/browser/chat.js';
import '../../../../contrib/chat/browser/chatManagement/media/chatManagementEditor.css';
import { IModelRouterIconService } from '../../../../contrib/chat/browser/agentSessions/agentHost/modelRouterIconService.js';
import { ModelRoutersWidget } from '../../../../contrib/chat/browser/chatManagement/modelRoutersWidget.js';
import { SessionType } from '../../../../contrib/chat/common/chatSessionsService.js';
import { ILanguageModelChatMetadata, ILanguageModelsService } from '../../../../contrib/chat/common/languageModels.js';
import { NullLanguageModelsService } from '../../../../contrib/chat/test/common/languageModels.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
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
	readonly icon?: string;
}

const dailyDriver: IFixtureRouter = {
	file: 'daily-driver',
	name: 'Daily Driver',
	icon: 'rocket',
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
		...(router.icon ? { modelRouterIcon: router.icon } : {}),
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
	// The frame the Model Routers editor gives the page.
	const frame = dom.append(container, dom.$('.ai-models-management-editor'));

	const routers = options.routers ?? [];
	const models = [
		model('claude-opus-5.5', 'Claude Opus 5.5', { configurationSchema: { properties: { thinkingLevel: { enum: ['low', 'medium', 'high'], default: 'medium' }, contextSize: { enum: [200_000, 1_000_000] } } } }),
		model('claude-sonnet-5.5', 'Claude Sonnet 5.5', { configurationSchema: { properties: { thinkingLevel: { enum: ['low', 'medium', 'high'], default: 'medium' } } } }),
		model('claude-haiku-5.5', 'Claude Haiku 5.5'),
		model('auto', 'Copilot Fusion', { autoModelFusion: true, configurationSchema: { properties: { tier: { enum: ['balance', 'hydrafusion', 'hydrafusion-max'], enumItemLabels: ['Standard', 'High', 'Max'] } } } }),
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
			registration.define(IListService, ListService);
			registration.defineInstance(IEditorService, new class extends mock<IEditorService>() { }());
			registration.defineInstance(IProductService, upcastPartial<IProductService>({ version: '1.140.0' }));
			registration.defineInstance(ILayoutService, new class extends mock<ILayoutService>() {
				override readonly mainContainer = container;
				override readonly activeContainer = container;
				override readonly onDidLayoutContainer = Event.None;
				override getContainer(): HTMLElement { return container; }
			}());
			registration.define(IContextViewService, ContextViewService);
			registration.defineInstance(IFileService, fileService);
			registration.defineInstance(ILanguageModelsService, new class extends NullLanguageModelsService {
				override readonly onDidChangeLanguageModels = Event.None;
				override getLanguageModelIds() { return models.map(candidate => candidate.id); }
				override lookupLanguageModel(id: string) { return models.find(candidate => candidate.id === id); }
			}());
			registration.defineInstance(IChatEntitlementService, upcastPartial<IChatEntitlementService>({
				entitlement: ChatEntitlement.Pro,
				onDidChangeEntitlement: Event.None,
				quotas: {},
			}));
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
			registration.defineInstance(IQuickInputService, new class extends mock<IQuickInputService>() { }());
			registration.defineInstance(IModelRouterIconService, new class extends mock<IModelRouterIconService>() {
				override readonly onDidChange = Event.None;
				override getIcon(name: string) { return routers.find(router => router.file === name)?.icon; }
			}());
		},
	});

	const widget = disposableStore.add(instantiationService.createInstance(ModelRoutersWidget, { beforeNavigate: async () => true, openFile: async () => { } }));
	frame.appendChild(widget.element);
	widget.layout(height - 15, frame.clientWidth - 24);
	await options.interact?.(container, context);
}

/** Opens the first router to be changed, as Enter on its row does. */
async function openFirstRouter(container: HTMLElement, { disposableStore }: ComponentFixtureContext): Promise<void> {
	container.querySelector<HTMLElement>('.monaco-list-row')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
	await waitForFixtureDomCondition(container, () => !!container.querySelector('.model-router-form'), disposableStore);
}

function clickButton(container: HTMLElement, label: string): void {
	const button = [...container.querySelectorAll<HTMLElement>('.monaco-button')].find(candidate => candidate.textContent?.includes(label));
	if (!button) {
		throw new Error(`No button labelled ${label}`);
	}
	button.click();
}

export default defineThemedFixtureGroup({ path: 'chat/modelRouters/' }, {
	/** With no routers, the ways to start one are the whole page. */
	Empty: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => renderRouters(context, { height: 300 }),
	}),
	/** The ways to start a router stay above the routers, each of which lists its routes. */
	Routers: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => renderRouters(context, { routers: [dailyDriver, teamDemo, broken], height: 640 }),
	}),
	/** A router's row with the keyboard focus, as the tree draws it. */
	RouterFocused: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderRouters(context, {
			routers: [dailyDriver, teamDemo],
			height: 600,
			interact: container => {
				container.querySelector<HTMLElement>('.monaco-list-row')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
				context.focus({ focus: () => container.querySelector<HTMLElement>('.monaco-list')?.focus() });
			},
		}),
	}),
	/** From four routers up, the page offers to search them. */
	ManyRouters: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderRouters(context, { routers: many, height: 640 }),
	}),
	/** A narrow page stacks the ways to start a router. */
	Narrow: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderRouters(context, { routers: [dailyDriver], width: 420, height: 700 }),
	}),
	/** A page too short for the stacked ways to start a router keeps room for routers, and scrolls. Shown scrolled to its routers. */
	Short: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderRouters(context, {
			routers: [dailyDriver], width: 400, height: 300,
			interact: container => {
				const list = container.querySelector<HTMLElement>('.model-routers-list');
				if (list) {
					list.scrollTop = list.scrollHeight;
				}
			},
		}),
	}),
	/** A remote agent's routers are files on its machine, so they are written and changed in a chat. */
	Remote: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderRouters(context, { routers: [dailyDriver], remote: true, height: 520 }),
	}),
	/** A new router, written by hand. */
	NewRouter: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderRouters(context, { height: 760, interact: container => clickButton(container, 'Start Blank') }),
	}),
	/** A router opened to be changed. */
	EditRouter: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderRouters(context, { routers: [dailyDriver, teamDemo], height: 760, interact: openFirstRouter }),
	}),
});
