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
import { ConfigurationTarget } from '../../../../../../platform/configuration/common/configuration.js';
import { TestExperimentConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { IEditorGroup } from '../../../../../services/editor/common/editorGroupsService.js';
import { testWorkspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';
import { TestContextService, TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IWebviewElement, IWebviewService, WebviewMessageReceivedEvent } from '../../../../webview/browser/webview.js';
import { ICopilotConnector, ICopilotConnectorsService } from '../../../browser/aiCustomization/copilotConnectorsService.js';
import { LevelUpEditor } from '../../../browser/levelUp/levelUpEditor.js';
import { LevelUpEditorInput } from '../../../browser/levelUp/levelUpEditorInput.js';
import { getLevelUpOpenSource } from '../../../browser/levelUp/levelUpTelemetry.js';

/** Records the Level Up events, and the experiment triggers in `triggers`. */
class LevelUpTelemetryService extends TestExperimentTriggerTelemetryService {
	readonly events: [string, unknown][] = [];

	override publicLog2(eventName?: string, data?: object): void {
		super.publicLog2(eventName, data);
		if (eventName?.startsWith('levelUp')) {
			this.events.push([eventName, data]);
		}
	}
}

suite('Level Up editor', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/**
	 * @param options.grouping The grouping that an experiment assigns.
	 * @param options.userGrouping The grouping that the user set.
	 * @param options.computerUse The window's local Agent Host: whether the Computer Use setting is on, and what the host
	 * publishes about Computer Use.
	 */
	async function createEditor(width: number, options: { connectors?: boolean; workspaceFiles?: Record<string, string>; connectorLogos?: Record<string, string>; connected?: readonly string[]; grouping?: string; userGrouping?: string; computerUse?: { enabled?: boolean; availability?: string } } = {}) {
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

		const userSettings: Record<string, unknown> = options.userGrouping ? { 'chat.levelUp.grouping': options.userGrouping } : {};
		const configuration = new TestExperimentConfigurationService({
			chat: { checkpoints: { enabled: true }, agent: { enabled: false }, customizations: { copilotConnectors: { enabled: !!options.connectors } } },
			workbench: { browser: { enableChatTools: true } },
			...(options.grouping ? { 'chat.levelUp.grouping': options.grouping } : {}),
			...(options.computerUse?.enabled ? { 'chat.agentHost.computerUse.enabled': true } : {}),
		}, userSettings);
		/** Removes the grouping that the user set, so the one that the experiment assigns applies. */
		const removeUserGrouping = async () => {
			delete userSettings['chat.levelUp.grouping'];
			await configuration.setUserConfiguration('chat.levelUp.grouping', options.grouping);
			configuration.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: key => key === 'chat.levelUp.grouping', affectedKeys: new Set(['chat.levelUp.grouping']), change: { keys: ['chat.levelUp.grouping'], overrides: [] }, source: ConfigurationTarget.USER });
		};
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

		const contextKeyService = store.add(new ContextKeyService(configuration));
		if (options.computerUse) {
			contextKeyService.createKey('agentHostEnabled', true);
			contextKeyService.createKey('remoteName', '');
		}
		const computerUseAvailability = contextKeyService.createKey('chatComputerUseAvailability', options.computerUse?.availability ?? '');
		const editor = store.add(new LevelUpEditor(
			new class extends mock<IEditorGroup>() { override windowId = mainWindow.vscodeWindowId; }(),
			telemetryService,
			new TestThemeService(),
			store.add(new TestStorageService()),
			webviewService,
			commandService,
			contextKeyService,
			configuration,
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
			groups: [...parent.querySelectorAll('.level-up-section')].map(section => {
				const toggle = section.querySelector('.level-up-section-toggle');
				return {
					group: section.querySelector('.level-up-section-label')?.textContent,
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
		return { parent, commands, illustrations, telemetry: telemetryService.events, triggers: telemetryService.triggers, click, snapshot, connectConnector, whenRendered, postFromWebview, computerUseAvailability, removeUserGrouping };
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
				groups: [
					{ group: 'Beginner', topics: ['Checkpoints (selected)', 'Queue and Steer', 'Chat Editors'] },
					{ group: 'Intermediate', topics: ['Instructions', 'Skills', ...browser] },
				],
				title: 'Undo agent changes with checkpoints',
				actions: [],
			},
			commands: [['workbench.action.chat.open', { mode: 'agent', query: 'Create an instruction file that ensures that ', isPartialQuery: true }]],
			after: {
				groups: [
					{ group: 'Beginner', topics: ['Checkpoints', 'Queue and Steer', 'Chat Editors'] },
					{ group: 'Intermediate', topics: ['Instructions (selected)', 'Skills', ...browser] },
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
		const expanded = () => snapshot().groups.map(group => `${group.group}: ${group.expanded}`);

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

	test('groups the topics as an experiment assigns, and goes through them in that order, after the trigger in every arm', async () => {
		// The integrated browser is only on desktop
		// The integrated browser and Computer Use are only on desktop
		const browser = isWeb ? [] : ['Browser'];
		const computerUse = isWeb ? [] : ['Computer Use'];
		const automate = [...browser, ...computerUse];
		const grouped = async (options: { grouping?: string; userGrouping?: string }) => {
			const { parent, triggers, click, snapshot } = await createEditor(1000, { ...options, computerUse: {} });
			click('.level-up-topic-button', 'Chat Editors');
			const marker = (element: Element | null) => {
				const pips = [...element?.querySelectorAll('.level-up-pip') ?? []].map(pip => pip.classList.contains('reached') ? '●' : '○').join('');
				return pips || [...element?.querySelector('.level-up-group-icon')?.classList ?? []].find(name => name.startsWith('codicon-'));
			};
			return {
				subtitle: parent.querySelector('.level-up-nav-subtitle')?.textContent,
				groups: snapshot().groups.map(({ group, topics }) => `${group}: ${topics.join(', ')}`),
				eyebrow: `${marker(parent.querySelector('.level-up-eyebrow'))} ${parent.querySelector('.level-up-eyebrow')?.textContent}`,
				footer: [...parent.querySelectorAll('.level-up-footer .monaco-button')].map(button => button.textContent),
				triggers,
			};
		};

		assert.deepStrictEqual({
			level: await grouped({}),
			goal: await grouped({ grouping: 'goal' }),
			stage: await grouped({ grouping: 'stage' }),
			// The experiment can't change what users see who chose a grouping themselves
			userGoal: (await grouped({ grouping: 'stage', userGrouping: 'goal' })).triggers,
		}, {
			level: {
				subtitle: 'Techniques for working with agents, from beginner to advanced.',
				groups: ['Beginner: Checkpoints, Queue and Steer, Chat Editors (selected)', `Intermediate: ${['Instructions', 'Skills', ...browser].join(', ')}`, ...computerUse.map(topic => `Advanced: ${topic}`)],
				eyebrow: '●○○ Beginner',
				footer: ['Previous: Queue and Steer', 'Next: Instructions'],
				triggers: ['config.chat.levelUp.grouping'],
			},
			goal: {
				subtitle: 'Techniques for working with agents, by what they help you do.',
				groups: ['Stay in Control: Checkpoints, Queue and Steer', 'Customize Your Agent: Instructions, Skills', 'Work in Parallel: Chat Editors (selected)', ...(automate.length ? [`Automate Your Work: ${automate.join(', ')}`] : [])],
				eyebrow: 'codicon-split-horizontal Work in Parallel',
				footer: ['Previous: Skills', ...automate.slice(0, 1).map(topic => `Next: ${topic}`)],
				triggers: ['config.chat.levelUp.grouping'],
			},
			stage: {
				subtitle: 'Techniques for working with agents, from quick wins to working at scale.',
				groups: [`Quick Wins: ${['Checkpoints', 'Queue and Steer', 'Chat Editors (selected)', ...browser].join(', ')}`, 'Make It Yours: Instructions, Skills', ...computerUse.map(topic => `Scale Up: ${topic}`)],
				eyebrow: '●○○ Quick Wins',
				footer: ['Previous: Queue and Steer', `Next: ${browser[0] ?? 'Instructions'}`],
				triggers: ['config.chat.levelUp.grouping'],
			},
			userGoal: [],
		});
	});

	// Computer Use needs a local Agent Host, which the web doesn't have
	(isWeb ? test.skip : test)('offers to enable Computer Use only when the organization allows it, then to turn it on, and keeps the animation when the buttons change', async () => {
		/** The buttons of the Computer Use topic, or `hidden` when it doesn't show. */
		const buttons = async (computerUse?: { enabled?: boolean; availability?: string }) => {
			const { click, snapshot } = await createEditor(1000, { computerUse });
			if (!snapshot().groups.some(group => group.topics.includes('Computer Use'))) {
				return 'hidden';
			}
			click('.level-up-topic-button', 'Computer Use');
			return snapshot().actions;
		};
		const disabled = await createEditor(1000, { computerUse: { availability: 'disabled' } });
		disabled.click('.level-up-topic-button', 'Computer Use');
		disabled.click('.level-up-actions .monaco-button');
		const turningOn = await createEditor(1000, { computerUse: { enabled: true, availability: 'off' } });
		turningOn.click('.level-up-topic-button', 'Computer Use');
		turningOn.click('.level-up-actions .monaco-button');
		const animations = turningOn.illustrations.length;
		turningOn.computerUseAvailability.set('on');

		assert.deepStrictEqual({
			noLocalAgentHost: await buttons(),
			disabled: await buttons({ availability: 'disabled' }),
			// Without the host's word that the organization allows it, the topic doesn't offer to enable it
			disabledPolicyUnknown: await buttons({}),
			disabledAndBlocked: await buttons({ availability: 'blocked' }),
			downloading: await buttons({ enabled: true, availability: 'notInstalled' }),
			off: await buttons({ enabled: true, availability: 'off' }),
			on: await buttons({ enabled: true, availability: 'on' }),
			blocked: await buttons({ enabled: true, availability: 'blocked' }),
			enable: disabled.commands,
			turnOn: { commands: turningOn.commands, then: turningOn.snapshot().actions, animationRestarted: turningOn.illustrations.length !== animations },
		}, {
			noLocalAgentHost: 'hidden',
			disabled: ['Enable Computer Use'],
			disabledPolicyUnknown: [],
			disabledAndBlocked: 'hidden',
			downloading: [],
			off: ['Turn On Computer Use'],
			on: [],
			blocked: 'hidden',
			enable: [['workbench.action.chat.enableComputerUse']],
			turnOn: { commands: [['workbench.action.chat.turnOnComputerUse']], then: [], animationRestarted: false },
		});
	});

	test('logs the experiment trigger when removing the user\'s grouping shows the assigned one', async () => {
		const { triggers, snapshot, removeUserGrouping } = await createEditor(1000, { grouping: 'stage', userGrouping: 'goal' });
		const before = { triggers: [...triggers], firstGroup: snapshot().groups[0]?.group };
		await removeUserGrouping();

		assert.deepStrictEqual({ before, after: { triggers, firstGroup: snapshot().groups[0]?.group } }, {
			before: { triggers: [], firstGroup: 'Stay in Control' },
			after: { triggers: ['config.chat.levelUp.grouping'], firstGroup: 'Quick Wins' },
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
