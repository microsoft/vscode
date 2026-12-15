/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Dimension } from '../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { timeout } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { isWeb } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { NullTelemetryServiceShape } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { IEditorGroup } from '../../../../../services/editor/common/editorGroupsService.js';
import { testWorkspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';
import { TestContextService, TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IWebviewElement, IWebviewService, WebviewMessageReceivedEvent } from '../../../../webview/browser/webview.js';
import { ICopilotConnector, ICopilotConnectorsService } from '../../../browser/aiCustomization/copilotConnectorsService.js';
import { LevelUpEditor } from '../../../browser/levelUp/levelUpEditor.js';
import { LevelUpEditorInput } from '../../../browser/levelUp/levelUpEditorInput.js';
import { getLevelUpOpenSource } from '../../../browser/levelUp/levelUpTelemetry.js';

/** Records the Level Up events. */
class LevelUpTelemetryService extends NullTelemetryServiceShape {
	readonly events: [string, unknown][] = [];

	override publicLog2(eventName?: string, data?: object): void {
		if (eventName?.startsWith('levelUp')) {
			this.events.push([eventName, data]);
		}
	}
}

suite('Level Up editor', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function createEditor(width: number, options: { connectors?: boolean; workspaceFiles?: Record<string, string>; connectorLogos?: Record<string, string>; connected?: readonly string[] } = {}) {
		const parent = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(parent);
		store.add(toDisposable(() => parent.remove()));

		const workspaceFolder = URI.from({ scheme: Schemas.inMemory, path: '/project' });
		const fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.inMemory, store.add(new InMemoryFileSystemProvider())));
		await fileService.createFolder(workspaceFolder);
		for (const [file, content] of Object.entries(options.workspaceFiles ?? {})) {
			await fileService.writeFile(URI.joinPath(workspaceFolder, file), VSBuffer.fromString(content));
		}

		const configuration = new TestConfigurationService({
			chat: { checkpoints: { enabled: true }, agent: { enabled: false }, customizations: { copilotConnectors: { enabled: !!options.connectors } } },
			workbench: { browser: { enableChatTools: true } },
		});
		const commands: unknown[][] = [];
		const illustrations: string[] = [];
		const telemetryService = new LevelUpTelemetryService();
		const onDidReceiveMessage = store.add(new Emitter<WebviewMessageReceivedEvent>());
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IHoverService, new class extends mock<IHoverService>() { }());
		instantiationService.stub(IOpenerService, new class extends mock<IOpenerService>() { }());
		const webviewService = new class extends mock<IWebviewService>() {
			override createWebviewElement(): IWebviewElement {
				return new class extends mock<IWebviewElement>() {
					override readonly onDidWheel = Event.None;
					override readonly onMessage = onDidReceiveMessage.event;
					override mountTo() { }
					override reinitializeAfterDismount() { }
					override setHtml(html: string) { illustrations.push(html); }
					override dispose() { }
				}();
			}
		}();
		const logos = options.connectorLogos ?? {};
		const connected = new Set(options.connected);
		const catalog = () => [...new Set([...Object.keys(logos), ...connected])].map(name => ({
			name,
			icon: logos[name] ? URI.parse(logos[name]) : undefined,
			connectionStatus: connected.has(name) ? 'connected' : 'not_connected',
		}) as Partial<ICopilotConnector> as ICopilotConnector);
		const onDidChangeConnectors = store.add(new Emitter<void>());
		let catalogLoaded = false;
		const copilotConnectorsService = new class extends mock<ICopilotConnectorsService>() {
			override readonly onDidChange = onDidChangeConnectors.event;
			override get connectors() { return catalogLoaded ? catalog() : []; }
			override async getConnectors() {
				if (!catalogLoaded) {
					catalogLoaded = true;
					onDidChangeConnectors.fire();
				}
				return catalog();
			}
		}();
		/** Connects a connector, as when the user connects it from the catalog. */
		const connectConnector = (name: string) => {
			connected.add(name);
			onDidChangeConnectors.fire();
		};
		const commandService = new class extends mock<ICommandService>() {
			override async executeCommand<R>(id: string, ...args: unknown[]): Promise<R> {
				commands.push([id, ...args]);
				return undefined as R;
			}
		}();

		const editor = store.add(new LevelUpEditor(
			new class extends mock<IEditorGroup>() { override windowId = mainWindow.vscodeWindowId; }(),
			telemetryService,
			new TestThemeService(),
			store.add(new TestStorageService()),
			webviewService,
			commandService,
			store.add(new ContextKeyService(configuration)),
			instantiationService,
			fileService,
			new TestContextService(testWorkspace(workspaceFolder)),
			copilotConnectorsService,
		));
		editor.create(parent);
		editor.layout(new Dimension(width, 700));
		await editor.setInput(store.add(LevelUpEditorInput.getOrCreate()), undefined, {}, CancellationToken.None);

		const click = (selector: string, text?: string) => [...parent.querySelectorAll<HTMLElement>(selector)].find(element => text === undefined || element.textContent === text)!.click();
		const snapshot = () => ({
			levels: [...parent.querySelectorAll('.level-up-section')].map(section => {
				const toggle = section.querySelector('.level-up-section-toggle');
				return {
					level: section.querySelector('.level-up-section-label')?.textContent,
					...(toggle ? { expanded: toggle.getAttribute('aria-expanded') === 'true' && section.classList.contains('expanded') } : {}),
					topics: [...section.querySelectorAll('.level-up-topic-button')].map(button => button.textContent + (button.getAttribute('aria-current') ? ' (selected)' : '')),
				};
			}),
			title: parent.querySelector('.level-up-title')?.textContent,
			actions: [...parent.querySelectorAll('.level-up-actions .monaco-button, .level-up-actions .monaco-link')].map(action => action.textContent),
		});
		/** Resolves once the editor shows what the condition checks, which can take until the workspace and the catalog are read. */
		const whenRendered = (condition: () => boolean) => new Promise<void>(resolve => {
			if (condition()) {
				return resolve();
			}
			const observer = new MutationObserver(() => {
				if (condition()) {
					observer.disconnect();
					resolve();
				}
			});
			observer.observe(parent, { childList: true, subtree: true, characterData: true });
		});
		/** Posts a message from the webview of the animation, as its script does. */
		const postFromWebview = (message: unknown) => onDidReceiveMessage.fire({ message });
		return { parent, commands, illustrations, telemetry: telemetryService.events, click, snapshot, connectConnector, whenRendered, postFromWebview };
	}

	test('lists the topics that apply by level, and runs the actions of the selected topic', async () => {
		const { commands, illustrations, click, snapshot } = await createEditor(1000);
		// The integrated browser is only on desktop
		const browser = isWeb ? [] : ['Browser'];

		const before = snapshot();
		click('.level-up-topic-button', 'Instructions');
		click('.level-up-actions .monaco-button');

		assert.deepStrictEqual({ before, commands, after: snapshot(), illustrations: illustrations.map(html => /aria-label="([^"]*)"/.exec(html)?.[1].replace(/&quot;/g, '"')) }, {
			before: {
				levels: [
					{ level: 'Beginner', topics: ['Checkpoints (selected)', 'Queue and Steer', 'Chat Editors'] },
					{ level: 'Intermediate', topics: ['Instructions', 'Skills', ...browser] },
				],
				title: 'Undo agent changes with checkpoints',
				actions: [],
			},
			commands: [['workbench.action.chat.open', { mode: 'agent', query: 'Create an instruction file that ensures that ', isPartialQuery: true }]],
			after: {
				levels: [
					{ level: 'Beginner', topics: ['Checkpoints', 'Queue and Steer', 'Chat Editors'] },
					{ level: 'Intermediate', topics: ['Instructions (selected)', 'Skills', ...browser] },
				],
				title: 'Teach the agent your project\'s rules',
				actions: ['Create Instructions', 'Show my instructions'],
			},
			illustrations: [
				'An agent edits a file twice. Restoring the checkpoint before the second request undoes its edits and removes it from the chat. A new prompt is sent instead, and the new request makes different edits.',
				'The agent answers a question with a very long explanation. The user adds the instruction "Keep responses short and simple". The agent uses the instruction for the next question, and answers in two lines.',
			],
		});
	});

	test('when narrow, shows the topics of one level at a time', async () => {
		const { click, snapshot } = await createEditor(600);
		const expanded = () => snapshot().levels.map(level => `${level.level}: ${level.expanded}`);

		const initially = expanded();
		click('.level-up-section-toggle', 'Intermediate');
		const afterOpeningIntermediate = expanded();
		click('.level-up-section-toggle', 'Beginner');
		click('.level-up-topic-button', 'Chat Editors');
		click('.level-up-next');

		assert.deepStrictEqual({ initially, afterOpeningIntermediate, afterNext: expanded(), title: snapshot().title }, {
			initially: ['Beginner: true', 'Intermediate: false'],
			afterOpeningIntermediate: ['Beginner: false', 'Intermediate: true'],
			afterNext: ['Beginner: false', 'Intermediate: true'],
			title: 'Teach the agent your project\'s rules',
		});
	});

	test('suggests the connector of a service that the workspace uses first', async () => {
		const { parent, commands, telemetry, click, snapshot, whenRendered } = await createEditor(1000, {
			connectors: true,
			workspaceFiles: { 'wrangler.toml': '' },
			// Slack has no logo in this catalog
			connectorLogos: { githubcopilotcloudflaremcp: 'https://example.com/cloudflare.png', workiqmcp: 'https://example.com/workiq.png' },
		});
		click('.level-up-topic-button', 'Connectors');
		await whenRendered(() => snapshot().actions[0] === 'Connect Cloudflare');
		await timeout(0);
		click('.level-up-actions .monaco-button');

		assert.deepStrictEqual({
			steps: [...parent.querySelectorAll('.level-up-steps li strong')].map(term => term.textContent),
			tip: parent.querySelector('.level-up-tip')?.textContent,
			actions: snapshot().actions,
			logos: [...parent.querySelectorAll('.level-up-actions .monaco-button')].map(button => {
				const icon = button.querySelector<HTMLElement>('.level-up-action-icon');
				return icon?.hidden ? 'none' : icon?.querySelector('img')?.getAttribute('src');
			}),
			commands,
			actionRuns: telemetry.filter(([eventName]) => eventName === 'levelUpActionRun'),
		}, {
			steps: ['Cloudflare', 'Work IQ', 'Slack'],
			tip: 'Your workspace has wrangler.toml, so Cloudflare is a good connector to start with.',
			actions: ['Connect Cloudflare', 'Connect Work IQ', 'Connect Slack', 'Browse all connectors'],
			logos: ['https://example.com/cloudflare.png', 'https://example.com/workiq.png', 'none'],
			commands: [['aiCustomization.openMarketplace', { section: 'mcpServers', connectorName: 'githubcopilotcloudflaremcp', connectorDisplayName: 'Cloudflare', connect: true }]],
			actionRuns: [['levelUpActionRun', { topicId: 'connectors', actionId: 'connect', kind: 'button', isPrimary: true, connector: 'githubcopilotcloudflaremcp', suggestedForWorkspace: true }]],
		});
	});

	test('does not suggest connectors that are connected, and suggests others when one gets connected', async () => {
		const { parent, illustrations, click, snapshot, connectConnector, whenRendered } = await createEditor(1000, {
			connectors: true,
			workspaceFiles: { 'wrangler.toml': '', 'package.json': JSON.stringify({ dependencies: { '@sentry/node': '^9.0.0' } }) },
			connected: ['githubcopilotcloudflaremcp', 'workiqmcp'],
		});
		click('.level-up-topic-button', 'Connectors');
		await whenRendered(() => snapshot().actions[0] === 'Connect Sentry');
		const connectors = () => ({
			steps: [...parent.querySelectorAll('.level-up-steps li strong')].map(term => term.textContent),
			tip: parent.querySelector('.level-up-tip')?.textContent,
			actions: snapshot().actions,
		});
		const before = connectors();
		const illustrationCount = illustrations.length;

		[...parent.querySelectorAll<HTMLElement>('.level-up-actions .monaco-button')][1].focus();
		connectConnector('githubcopilotslackmcp');

		assert.deepStrictEqual({ before, after: connectors(), focused: mainWindow.document.activeElement?.textContent, animationRestarted: illustrations.length !== illustrationCount }, {
			before: {
				steps: ['Sentry', 'Slack', 'Atlassian Rovo'],
				tip: 'Your workspace uses @sentry/node, so Sentry is a good connector to start with.',
				actions: ['Connect Sentry', 'Connect Slack', 'Connect Atlassian Rovo', 'Browse all connectors'],
			},
			after: {
				steps: ['Sentry', 'Atlassian Rovo', 'Notion'],
				tip: 'Your workspace uses @sentry/node, so Sentry is a good connector to start with.',
				actions: ['Connect Sentry', 'Connect Atlassian Rovo', 'Connect Notion', 'Browse all connectors'],
			},
			focused: 'Connect Atlassian Rovo',
			animationRestarted: false,
		});
	});

	test('logs how topics are reached and which buttons, links and animation controls are used', async () => {
		const { telemetry, click, postFromWebview } = await createEditor(1000);

		click('.level-up-topic-button', 'Instructions');
		click('.level-up-actions .monaco-button', 'Create Instructions');
		click('.level-up-actions .monaco-link', 'Show my instructions');
		postFromWebview({ type: 'levelUpAnimation', action: 'pause', input: 'button' });
		postFromWebview({ type: 'levelUpAnimation', action: 'finish', input: 'none' });
		// Only messages with known values are logged
		postFromWebview({ type: 'levelUpAnimation', action: '/Users/me/project', input: 'button' });
		postFromWebview({ type: 'other', action: 'pause', input: 'button' });
		click('.level-up-next');
		click('.level-up-footer .monaco-button', 'Previous: Instructions');

		assert.deepStrictEqual(telemetry, [
			['levelUpTopicViewed', { topicId: 'checkpoints', level: 'beginner', navigation: 'open' }],
			['levelUpTopicViewed', { topicId: 'instructions', level: 'intermediate', navigation: 'list' }],
			['levelUpActionRun', { topicId: 'instructions', actionId: 'createInstructions', kind: 'button', isPrimary: true }],
			['levelUpActionRun', { topicId: 'instructions', actionId: 'showInstructions', kind: 'link', isPrimary: false }],
			['levelUpAnimation', { topicId: 'instructions', action: 'pause', input: 'button' }],
			['levelUpAnimation', { topicId: 'instructions', action: 'finish', input: 'none' }],
			['levelUpTopicViewed', { topicId: 'skills', level: 'intermediate', navigation: 'next' }],
			['levelUpTopicViewed', { topicId: 'instructions', level: 'intermediate', navigation: 'previous' }],
		]);
	});

	test('moving to the previous or next topic moves focus to its title, because the button that had it goes away', async () => {
		const { click } = await createEditor(1000);
		const focused = () => {
			const element = mainWindow.document.activeElement;
			return element?.tagName === 'H1' ? `H1: ${element.textContent}` : element?.tagName;
		};

		click('.level-up-topic-button', 'Instructions');
		click('.level-up-next');
		const afterNext = focused();
		click('.level-up-footer .monaco-button', 'Previous: Instructions');

		assert.deepStrictEqual({ afterNext, afterPrevious: focused() }, {
			afterNext: 'H1: Turn repeated requests into skills',
			afterPrevious: 'H1: Teach the agent your project\'s rules',
		});
	});

	test('logs only the known sources of the command that opens it, because any caller can pass anything', () => {
		assert.deepStrictEqual(
			[{ source: 'statusDashboard' }, { source: 'walkthrough' }, { source: '/Users/me/project' }, 'statusDashboard', undefined].map(getLevelUpOpenSource),
			['statusDashboard', 'walkthrough', 'other', 'other', 'other'],
		);
	});
});
