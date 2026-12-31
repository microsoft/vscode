/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdirSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../../base/common/path.js';
import * as semver from '../../../../../../base/common/semver/semver.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import product from '../../../../../product/common/product.js';
import { customizationId, CustomizationType, ROOT_STATE_URI, type ClientPluginCustomization, type Customization, type DirectoryCustomization, type PluginCustomization, type SessionState } from '../../../../common/state/sessionState.js';
import { ActionType, type SessionCustomizationsChangedAction } from '../../../../common/state/sessionActions.js';
import type { SubscribeResult } from '../../../../common/state/protocol/commands.js';
import { PROTOCOL_VERSION } from '../../../../common/state/protocol/version/registry.js';
import { AgentHostWorkspaceTrustConfigKey } from '../../../../common/agentHostSchema.js';
import { createRealSession, driveTurnToCompletion, initTestGitRepo, resolveGitHubToken } from '../harness/agentHostE2ETestHarness.js';
import { defaultChatChannel, getActionEnvelope, isActionNotification } from '../../serverIntegrationTestHelpers.js';
import { providerHostOnlyTest, type IAgentHostE2ETestContext } from './e2eTestContext.js';
import { createTestDirectory } from '../harness/testDirectories.js';

export function defineCustomizationDiscoveryTests(context: IAgentHostE2ETestContext): void {
	const { config, createdSessions, tempDirs } = context;

	// See "Copilot occasionally leaves out an instruction file on Windows" in KNOWN_ISSUES.md.
	const runtimeVersion = product.copilotVersions?.runtime;
	const readsEveryInstruction = config.provider !== 'copilotcli' || !context.isWindows || !runtimeVersion || !semver.lt(runtimeVersion, '1.0.128-2');

	function customizationDiscoveryTest(title: string, run: Mocha.AsyncFunc, enabled = config.supportsCustomizationDiscoveryE2E === true): void {
		if (context.tier !== 'parity') {
			return;
		}
		(enabled ? test : test.skip)(title, function () {
			this.timeout(180_000);
			return run.call(this);
		});
	}

	function createWorkspace(prefix: string): string {
		const workspace = createTestDirectory(join(tmpdir(), `ahp-customizations-${prefix}-`));
		tempDirs.push(workspace);
		mkdirSync(join(workspace, '.git'), { recursive: true });
		return workspace;
	}

	let rootConfigClientSeq = 20_000;

	/** Trusts `workspace` in the agent host, as VS Code does for a trusted folder, so sessions run its repository hooks. */
	async function trustWorkspace(workspace: string): Promise<void> {
		await context.client.call<SubscribeResult>('subscribe', { channel: ROOT_STATE_URI });
		const clientSeq = rootConfigClientSeq++;
		const applied = context.client.waitForNotification(notification =>
			isActionNotification(notification, ActionType.RootConfigChanged)
			&& getActionEnvelope(notification).channel === ROOT_STATE_URI
			&& getActionEnvelope(notification).origin?.clientSeq === clientSeq,
			30_000,
		);
		context.client.dispatch({
			channel: ROOT_STATE_URI,
			clientSeq,
			action: { type: ActionType.RootConfigChanged, config: { [AgentHostWorkspaceTrustConfigKey]: { enabled: true, trustedUris: [URI.file(workspace).toString()] } } },
		});
		await applied;
	}

	async function createDiscoverySession(prefix: string, workspace: string, customizations?: readonly ClientPluginCustomization[]): Promise<string> {
		const sessionUri = await createRealSession(context.client, config, `customizations-${prefix}`, createdSessions, URI.file(workspace), () => trustWorkspace(workspace));
		if (customizations) {
			context.client.dispatch({
				channel: sessionUri,
				clientSeq: 1,
				action: {
					type: ActionType.SessionActiveClientSet,
					activeClient: { clientId: `customizations-${prefix}`, tools: [], customizations: [...customizations] },
				},
			});
			await context.client.waitForNotification(n =>
				isActionNotification(n, 'session/activeClientSet') && getActionEnvelope(n).channel === sessionUri,
				30_000,
			);
		}
		await driveTurnToCompletion(context.client, sessionUri, `turn-${prefix}`, 'Reply exactly "READY".', customizations ? 2 : 1);
		return sessionUri;
	}

	async function sessionCustomizations(sessionUri: string): Promise<readonly Customization[]> {
		const read = async (): Promise<readonly Customization[]> => {
			const result = await context.client.call<SubscribeResult>('subscribe', { channel: sessionUri });
			return (result.snapshot!.state as SessionState).customizations ?? [];
		};
		let customizations = await read();
		if (customizations.length === 0) {
			await context.client.waitForNotification(n =>
				isActionNotification(n, 'session/customizationsChanged')
				&& getActionEnvelope(n).channel === sessionUri
				&& (getActionEnvelope(n).action as SessionCustomizationsChangedAction).customizations.length > 0,
				60_000,
			);
			customizations = await read();
		}
		return customizations;
	}

	function directoryChildren(customizations: readonly Customization[], directory: string): readonly string[] {
		const found = customizations.find((customization): customization is DirectoryCustomization =>
			customization.type === CustomizationType.Directory && customization.uri === URI.file(directory).toString());
		return (found?.children ?? []).map(child => child.uri).sort();
	}

	function writeWorkspaceCustomizations(workspace: string): readonly { readonly type: CustomizationType; readonly path: string }[] {
		const agent = join(workspace, '.github', 'agents', 'hello.agent.md');
		mkdirSync(join(workspace, '.github', 'agents'), { recursive: true });
		writeFileSync(agent, '---\nname: Hello Agent\ndescription: Handles hello requests\n---\nYou are a test agent.');
		if (config.provider === 'codex') {
			return [{ type: CustomizationType.Agent, path: agent }];
		}
		const skill = join(workspace, '.github', 'skills', 'hello-skill', 'SKILL.md');
		const instruction = join(workspace, '.github', 'instructions', 'policy.instructions.md');
		const hook = join(workspace, '.github', 'hooks', 'pre-tool.json');
		for (const directory of [join(workspace, '.github', 'instructions'), join(workspace, '.github', 'skills', 'hello-skill'), join(workspace, '.github', 'hooks')]) {
			mkdirSync(directory, { recursive: true });
		}
		writeFileSync(instruction, '---\napplyTo:\n  - "**/*"\n---\nPrefer short answers.');
		writeFileSync(skill, '---\nname: hello-skill\ndescription: Says hello\n---\nReturn a greeting.');
		writeFileSync(hook, JSON.stringify({
			version: 1, hooks: { preToolUse: [{ type: 'command', bash: 'exit 0', powershell: 'exit 0' }] },
		}));
		return [
			{ type: CustomizationType.Agent, path: agent },
			{ type: CustomizationType.Rule, path: instruction },
			{ type: CustomizationType.Skill, path: skill },
			{ type: CustomizationType.Hook, path: hook },
		];
	}

	function discoveredFixtureFiles(customizations: readonly Customization[], files: readonly { readonly type: CustomizationType; readonly path: string }[]): readonly { readonly type: CustomizationType; readonly uri: string }[] {
		const expectedUris = new Set(files.map(file => URI.file(file.path).toString()));
		return customizations
			.filter((customization): customization is DirectoryCustomization => customization.type === CustomizationType.Directory)
			.flatMap(customization => customization.children ?? [])
			.filter(child => expectedUris.has(child.uri))
			.map(child => ({ type: child.type, uri: child.uri }))
			.sort((a, b) => a.uri.localeCompare(b.uri));
	}

	const supportedCustomizations = config.provider === 'copilotcli'
		? 'workspace agents instructions skills and hooks'
		: 'provider-supported workspace customizations';
	customizationDiscoveryTest(`customization discovery: discover finds ${supportedCustomizations}`, async function () {
		const workspace = createWorkspace('all');
		if (config.provider === 'copilotcli') {
			initTestGitRepo(workspace);
		}
		const files = writeWorkspaceCustomizations(workspace);
		const sessionUri = await createDiscoverySession('all', workspace);
		const customizations = await sessionCustomizations(sessionUri);

		assert.deepStrictEqual(discoveredFixtureFiles(customizations, files), files
			.map(file => ({ type: file.type, uri: URI.file(file.path).toString() }))
			.sort((a, b) => a.uri.localeCompare(b.uri)));
		if (config.provider === 'copilotcli') {
			const hooks = customizations.flatMap(item => item.type === CustomizationType.Directory ? item.children ?? [] : [])
				.filter(child => child.type === CustomizationType.Hook);
			assert.deepStrictEqual(hooks.map(hook => ({ name: hook.name, enabled: hook.enabled, scheme: URI.parse(hook.uri).scheme })), [
				{ name: 'preToolUse', enabled: true, scheme: 'file' },
			], JSON.stringify(customizations.filter(item => item.type === CustomizationType.Directory && item.contents === CustomizationType.Hook)));
		}
	}, config.supportsCustomizationDiscoveryE2E === true && readsEveryInstruction);

	if (config.provider === 'copilotcli') {
		providerHostOnlyTest(context, 'customization discovery: nested workspace resolves repository instruction paths', async function () {
			const repository = createWorkspace('parent-instructions');
			initTestGitRepo(repository);
			const workspace = join(repository, 'extensions');
			const parentDirectory = join(repository, '.github', 'instructions');
			const localDirectory = join(workspace, '.github', 'instructions');
			mkdirSync(parentDirectory, { recursive: true });
			mkdirSync(localDirectory, { recursive: true });
			const parent = join(parentDirectory, 'parent.instructions.md');
			const local = join(localDirectory, 'local.instructions.md');
			writeFileSync(parent, '---\napplyTo: "**"\n---\nParent instruction.');
			writeFileSync(local, '---\napplyTo: "**"\n---\nLocal instruction.');

			const sessionUri = await createRealSession(context.client, config, 'customizations-parent-instructions', createdSessions, URI.file(workspace));
			const ruleUris = (customizations: readonly Customization[]) => customizations
				.filter((customization): customization is DirectoryCustomization => customization.type === CustomizationType.Directory)
				.flatMap(customization => customization.children ?? [])
				.filter(child => child.type === CustomizationType.Rule && (child.uri.endsWith('/parent.instructions.md') || child.uri.endsWith('/local.instructions.md')))
				.map(child => child.uri)
				.sort();
			let customizations = await sessionCustomizations(sessionUri);
			if (ruleUris(customizations).length < 2) {
				const notification = await context.client.waitForNotification(n =>
					isActionNotification(n, ActionType.SessionCustomizationsChanged)
					&& getActionEnvelope(n).channel === sessionUri
					&& ruleUris((getActionEnvelope(n).action as SessionCustomizationsChangedAction).customizations).length >= 2,
					60_000,
				);
				customizations = (getActionEnvelope(notification).action as SessionCustomizationsChangedAction).customizations;
			}
			assert.deepStrictEqual(ruleUris(customizations), [URI.file(parent).toString(), URI.file(local).toString()].sort());
		}, readsEveryInstruction);

		customizationDiscoveryTest('customization discovery: agents instructions and skills from multiple roots reach the model', async function () {
			const workspace = createWorkspace('multiple-roots');
			const roots = ['primary', 'secondary'].map(name => ({ name, path: join(workspace, name) }));
			const files = roots.flatMap(root => {
				const agent = join(root.path, '.github', 'agents', `${root.name}.agent.md`);
				const instruction = join(root.path, '.github', 'instructions', 'policy.instructions.md');
				const skillDirectory = join(root.path, '.github', 'skills', `${root.name}-skill`);
				for (const directory of [join(root.path, '.git'), join(root.path, '.github', 'agents'), join(root.path, '.github', 'instructions'), skillDirectory]) {
					mkdirSync(directory, { recursive: true });
				}
				writeFileSync(agent, `---\nname: ${root.name}-agent\ndescription: MULTIROOT_${root.name}_AGENT\n---\nYou are a test agent.`);
				writeFileSync(instruction, `---\napplyTo: "**"\n---\nMULTIROOT_${root.name}_INSTRUCTION`);
				writeFileSync(join(skillDirectory, 'SKILL.md'), `---\nname: ${root.name}-skill\ndescription: MULTIROOT_${root.name}_SKILL\n---\nReturn a greeting.`);
				return [
					{ type: CustomizationType.Agent, path: agent },
					{ type: CustomizationType.Rule, path: instruction },
					{ type: CustomizationType.Skill, path: join(skillDirectory, 'SKILL.md') },
				];
			});

			context.client.setWorkingDirectory(workspace);
			await context.client.call('initialize', { channel: ROOT_STATE_URI, protocolVersions: [PROTOCOL_VERSION], clientId: 'customizations-multiple-roots' }, 30_000);
			await context.client.call('authenticate', { channel: ROOT_STATE_URI, resource: 'https://api.github.com', token: config.githubToken ?? resolveGitHubToken() }, 30_000);
			const sessionUri = URI.from({ scheme: config.scheme, path: `/${generateUuid()}` }).toString();
			await context.client.call('createSession', {
				channel: sessionUri,
				provider: config.provider,
				workingDirectories: roots.map(root => URI.file(root.path).toString()),
				config: { isolation: 'folder', ...config.sessionConfig },
			}, 30_000);
			createdSessions.push(sessionUri);
			await context.client.call<SubscribeResult>('subscribe', { channel: sessionUri });
			await context.client.call<SubscribeResult>('subscribe', { channel: defaultChatChannel(sessionUri) });

			await driveTurnToCompletion(context.client, sessionUri, 'turn-multiple-roots', 'Reply exactly "READY". Do not call any tools.', 1);
			const customizations = await sessionCustomizations(sessionUri);
			assert.deepStrictEqual(discoveredFixtureFiles(customizations, files), files
				.map(file => ({ type: file.type, uri: URI.file(file.path).toString() }))
				.sort((a, b) => a.uri.localeCompare(b.uri)));

			const body = context.observedModelRequestBodies[0];
			assert.ok(body, 'The real runtime must send a model request');
			const request: {
				system: string | { type: string; text: string }[];
				tools: { name: string; description: string }[];
			} = JSON.parse(body);
			const systemPrompt = typeof request.system === 'string'
				? request.system
				: request.system.filter(block => block.type === 'text').map(block => block.text).join('\n');
			const taskTool = request.tools.find(tool => tool.name === 'task');
			assert.ok(taskTool, 'The model must receive the task tool with the available agents');
			const systemMarkers = roots.flatMap(root => ['INSTRUCTION', 'SKILL'].map(type => `MULTIROOT_${root.name}_${type}`));
			const agentMarkers = roots.map(root => `MULTIROOT_${root.name}_AGENT`);
			assert.deepStrictEqual(
				{
					systemPrompt: systemMarkers.map(marker => ({ marker, occurrences: systemPrompt.split(marker).length - 1 })),
					agents: agentMarkers.map(marker => ({ marker, available: taskTool.description.includes(marker) })),
				},
				{
					systemPrompt: systemMarkers.map(marker => ({ marker, occurrences: 1 })),
					agents: agentMarkers.map(marker => ({ marker, available: true })),
				},
				'Each root\'s instructions and skill description must appear once in the system prompt, and its agent must be available in the task tool',
			);
		}, config.supportsCustomizationDiscoveryE2E === true && readsEveryInstruction);
	}

	const fixedInstructionTitle = config.provider === 'copilotcli'
		? 'customization discovery: discover groups fixed agent instruction files at the workspace root'
		: 'customization discovery: discover groups provider-supported fixed instruction files at the workspace root';
	customizationDiscoveryTest(fixedInstructionTitle, async function () {
		const workspace = createWorkspace('agent-instructions');
		const files = config.provider === 'codex'
			? [join(workspace, 'AGENTS.md')]
			: [
				join(workspace, 'AGENTS.md'),
				join(workspace, 'CLAUDE.md'),
				join(workspace, '.github', 'copilot-instructions.md'),
			];
		mkdirSync(join(workspace, '.github'), { recursive: true });
		for (const file of files) {
			writeFileSync(file, `Instructions from ${file}`);
		}

		const sessionUri = await createDiscoverySession('agent-instructions', workspace);
		const customizations = await sessionCustomizations(sessionUri);

		assert.deepStrictEqual(directoryChildren(customizations, workspace), files.map(file => URI.file(file).toString()).sort());
	}, config.supportsFixedInstructionDiscoveryE2E === true && readsEveryInstruction);

	customizationDiscoveryTest('customization discovery: configured plugin exposes its agent rule and skill children', async function () {
		const workspace = createWorkspace('plugin');
		const plugin = join(workspace, 'plugin');
		mkdirSync(join(plugin, '.plugin'), { recursive: true });
		mkdirSync(join(plugin, 'agents'), { recursive: true });
		mkdirSync(join(plugin, 'rules'), { recursive: true });
		mkdirSync(join(plugin, 'skills', 'plugin-skill'), { recursive: true });
		writeFileSync(join(plugin, '.plugin', 'plugin.json'), JSON.stringify({ name: 'E2E Plugin' }));
		writeFileSync(join(plugin, 'agents', 'plugin.agent.md'), '---\nname: Plugin Agent\ndescription: Plugin agent\n---\nAct.');
		writeFileSync(join(plugin, 'rules', 'plugin.instructions.md'), '---\nname: Plugin Rule\napplyTo:\n  - "**/*"\n---\nRule.');
		writeFileSync(join(plugin, 'skills', 'plugin-skill', 'SKILL.md'), '---\nname: plugin-skill\ndescription: Plugin skill\n---\nSkill.');
		const pluginUri = URI.file(plugin).toString();
		const clientCustomization: ClientPluginCustomization = {
			type: CustomizationType.Plugin,
			id: customizationId(pluginUri),
			uri: pluginUri,
			name: 'E2E Plugin',
			nonce: '1',
		};

		const sessionUri = await createDiscoverySession('plugin', workspace, [clientCustomization]);
		await context.client.waitForNotification(n => {
			if (!isActionNotification(n, 'session/customizationUpdated') || getActionEnvelope(n).channel !== sessionUri) {
				return false;
			}
			return (getActionEnvelope(n).action as { customization?: { uri?: string } }).customization?.uri === pluginUri;
		}, 60_000);
		const customizations = await sessionCustomizations(sessionUri);
		const loaded = customizations.find((customization): customization is PluginCustomization =>
			customization.type === CustomizationType.Plugin && customization.uri === pluginUri);

		assert.deepStrictEqual(
			(loaded?.children ?? []).map(child => ({ type: child.type, name: child.name })).sort((a, b) => a.name.localeCompare(b.name)),
			[
				{ type: CustomizationType.Agent, name: 'Plugin Agent' },
				{ type: CustomizationType.Rule, name: 'Plugin Rule' },
				{ type: CustomizationType.Skill, name: 'plugin-skill' },
			].sort((a, b) => a.name.localeCompare(b.name)),
		);
	}, config.supportsPluginCustomizationDiscoveryE2E === true);

	customizationDiscoveryTest('customization discovery: filesystem watcher publishes a newly added agent', async function () {
		const workspace = createWorkspace('watch-agent');
		const agentsDirectory = join(workspace, '.github', 'agents');
		const initial = join(agentsDirectory, 'initial.agent.md');
		const added = join(agentsDirectory, 'added.agent.md');
		mkdirSync(agentsDirectory, { recursive: true });
		writeFileSync(initial, '---\nname: Initial Agent\ndescription: Initial\n---\nInitial.');
		const sessionUri = await createDiscoverySession('watch-agent', workspace);
		await sessionCustomizations(sessionUri);
		context.client.clearReceived();

		writeFileSync(added, '---\nname: Added Agent\ndescription: Added\n---\nAdded.');
		await context.client.waitForNotification(n => {
			if (!isActionNotification(n, 'session/customizationsChanged') || getActionEnvelope(n).channel !== sessionUri) {
				return false;
			}
			const action = getActionEnvelope(n).action as SessionCustomizationsChangedAction;
			return action.customizations.some(customization =>
				customization.type === CustomizationType.Directory
				&& customization.uri === URI.file(agentsDirectory).toString()
				&& customization.children?.some(child => child.uri === URI.file(added).toString()));
		}, 60_000);

		assert.deepStrictEqual(directoryChildren(await sessionCustomizations(sessionUri), agentsDirectory), [
			URI.file(added).toString(),
			URI.file(initial).toString(),
		].sort());
	}, config.supportsWorkspaceAgentWatchE2E === true);

	customizationDiscoveryTest('customization discovery: filesystem watcher removes a deleted agent', async function () {
		const workspace = createWorkspace('watch-agent-delete');
		const agentsDirectory = join(workspace, '.github', 'agents');
		const retained = join(agentsDirectory, 'retained.agent.md');
		const removed = join(agentsDirectory, 'removed.agent.md');
		mkdirSync(agentsDirectory, { recursive: true });
		writeFileSync(retained, '---\nname: Retained Agent\ndescription: Retained\n---\nRetained.');
		writeFileSync(removed, '---\nname: Removed Agent\ndescription: Removed\n---\nRemoved.');
		const sessionUri = await createDiscoverySession('watch-agent-delete', workspace);
		await sessionCustomizations(sessionUri);
		context.client.clearReceived();

		unlinkSync(removed);
		await context.client.waitForNotification(n => {
			if (!isActionNotification(n, 'session/customizationsChanged') || getActionEnvelope(n).channel !== sessionUri) {
				return false;
			}
			const action = getActionEnvelope(n).action as SessionCustomizationsChangedAction;
			const directory = action.customizations.find((customization): customization is DirectoryCustomization =>
				customization.type === CustomizationType.Directory && customization.uri === URI.file(agentsDirectory).toString());
			return directory !== undefined
				&& !!directory.children?.some(child => child.uri === URI.file(retained).toString())
				&& !directory.children?.some(child => child.uri === URI.file(removed).toString());
		}, 60_000);

		assert.deepStrictEqual(directoryChildren(await sessionCustomizations(sessionUri), agentsDirectory), [URI.file(retained).toString()]);
	}, config.supportsWorkspaceAgentWatchE2E === true);

	customizationDiscoveryTest('customization discovery: filesystem watcher updates an edited agent', async function () {
		const workspace = createWorkspace('watch-agent-update');
		const agentsDirectory = join(workspace, '.github', 'agents');
		const agentFile = join(agentsDirectory, 'editable.agent.md');
		mkdirSync(agentsDirectory, { recursive: true });
		writeFileSync(agentFile, '---\nname: Before Agent\ndescription: Before\n---\nBefore.');
		const sessionUri = await createDiscoverySession('watch-agent-update', workspace);
		await sessionCustomizations(sessionUri);
		context.client.clearReceived();

		writeFileSync(agentFile, '---\nname: After Agent\ndescription: After\n---\nAfter.');
		await context.client.waitForNotification(n => {
			if (!isActionNotification(n, 'session/customizationsChanged') || getActionEnvelope(n).channel !== sessionUri) {
				return false;
			}
			const action = getActionEnvelope(n).action as SessionCustomizationsChangedAction;
			const directory = action.customizations.find((customization): customization is DirectoryCustomization =>
				customization.type === CustomizationType.Directory && customization.uri === URI.file(agentsDirectory).toString());
			return directory?.children?.some(child => child.uri === URI.file(agentFile).toString() && child.name === 'After Agent') ?? false;
		}, 60_000);

		const customizations = await sessionCustomizations(sessionUri);
		const directory = customizations.find((customization): customization is DirectoryCustomization =>
			customization.type === CustomizationType.Directory && customization.uri === URI.file(agentsDirectory).toString());
		assert.deepStrictEqual(directory?.children?.map(child => ({ uri: child.uri, name: child.name })), [{
			uri: URI.file(agentFile).toString(),
			name: 'After Agent',
		}]);
	}, config.supportsWorkspaceAgentWatchE2E === true);

	customizationDiscoveryTest('customization discovery: a session refreshed after an instruction is added sends it to the model', async function () {
		const workspace = createWorkspace('watch-instructions');
		const instructionsDirectory = join(workspace, '.github', 'instructions');
		const agentsDirectory = join(workspace, '.github', 'agents');
		const existingInstruction = join(instructionsDirectory, 'existing.instructions.md');
		const addedInstruction = join(instructionsDirectory, 'added.instructions.md');
		mkdirSync(instructionsDirectory, { recursive: true });
		mkdirSync(agentsDirectory, { recursive: true });
		writeFileSync(existingInstruction, '---\napplyTo: "**"\n---\nEXISTING_INSTRUCTION_MARKER');
		writeFileSync(join(agentsDirectory, 'existing.agent.md'), '---\nname: existing-agent\ndescription: Existing agent\n---\nYou are a test agent.');
		const sessionUri = await createDiscoverySession('watch-instructions', workspace);
		assert.deepStrictEqual(directoryChildren(await sessionCustomizations(sessionUri), instructionsDirectory), [URI.file(existingInstruction).toString()]);
		context.client.clearReceived();

		// The added agent makes the agent host refresh the SDK session before the next turn.
		// The refresh resumes the session in the same runtime process, which builds its system
		// prompt from the process-wide instruction cache, so the added instruction only reaches
		// the model when the agent host cleared that cache after the watcher fired. On Windows
		// the resumed session's working directory differs in drive-letter case, which misses the
		// cache, so only Linux and macOS fail without the clear.
		const addedAgent = join(agentsDirectory, 'added.agent.md');
		writeFileSync(addedInstruction, '---\napplyTo: "**"\n---\nADDED_INSTRUCTION_MARKER');
		writeFileSync(addedAgent, '---\nname: added-agent\ndescription: Added agent\n---\nYou are a test agent.');
		const expectedInstructions = [URI.file(addedInstruction).toString(), URI.file(existingInstruction).toString()];
		await context.client.waitForNotification(n => {
			if (!isActionNotification(n, 'session/customizationsChanged') || getActionEnvelope(n).channel !== sessionUri) {
				return false;
			}
			const action = getActionEnvelope(n).action as SessionCustomizationsChangedAction;
			return JSON.stringify(directoryChildren(action.customizations, instructionsDirectory)) === JSON.stringify(expectedInstructions)
				&& directoryChildren(action.customizations, agentsDirectory).includes(URI.file(addedAgent).toString());
		}, 60_000);

		const requestCount = context.observedModelRequestBodies.length;
		await driveTurnToCompletion(context.client, sessionUri, 'turn-watch-instructions-refreshed', 'Reply exactly "DONE". Do not call any tools.', 2);
		const body = context.observedModelRequestBodies[requestCount];
		assert.ok(body, 'The refreshed session must send a model request');
		const request: { system: string | { type: string; text: string }[] } = JSON.parse(body);
		const systemPrompt = typeof request.system === 'string'
			? request.system
			: request.system.filter(block => block.type === 'text').map(block => block.text).join('\n');
		const markers = ['EXISTING_INSTRUCTION_MARKER', 'ADDED_INSTRUCTION_MARKER'];
		assert.deepStrictEqual(
			markers.map(marker => ({ marker, occurrences: systemPrompt.split(marker).length - 1 })),
			markers.map(marker => ({ marker, occurrences: 1 })),
			'The refreshed session\'s system prompt must contain the existing and the added instruction once',
		);
	}, config.supportsWorkspaceInstructionWatchE2E === true && readsEveryInstruction);
}
