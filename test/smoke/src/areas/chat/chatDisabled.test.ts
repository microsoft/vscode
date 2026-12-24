/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { Application, ApplicationOptions, Logger } from '../../../../automation';
import { installAllHandlers, preseedChatExtensionEnablement } from '../../utils';

export function setup(logger: Logger) {
	describe('Chat Disabled at Startup', () => {

		// Simulate a profile where Chat was already enabled before the setting changed on disk.
		installAllHandlers(logger, disableAIFeaturesBeforeStart, app => preseedChatExtensionEnablement(app.userDataPath));

		it('preserves the AI opt-out and does not start the agent host', async function () {
			const app = this.app as Application;

			// Startup work that could start the agent host (plugin and MCP discovery, prewarm)
			// runs on timers and after the extension host is ready. Give it time to happen.
			await app.workbench.quickaccess.getVisibleCommandNames('chat');
			await new Promise(resolve => setTimeout(resolve, 10_000));

			assert.ok(app.userDataPath);
			const settings = JSON.parse(fs.readFileSync(path.join(app.userDataPath, 'User', 'settings.json'), 'utf8'));
			const mainLog = fs.readFileSync(path.join(app.logsPath, 'main.log'), 'utf8');
			assert.deepStrictEqual({
				aiDisabled: settings['chat.disableAIFeatures'],
				startedByMain: mainLog.includes('agent host started'),
				agentHostLog: fs.existsSync(path.join(app.logsPath, 'agenthost.log')),
			}, {
				aiDisabled: true,
				startedByMain: false,
				agentHostLog: false,
			});
		});
	});

	describe('Chat Disabled', () => {

		// Shared before/after handling
		installAllHandlers(logger);

		it('can disable AI features', async function () {
			const app = this.app as Application;

			await app.workbench.settingsEditor.addUserSetting('chat.disableAIFeatures', 'true');

			// await for setting to apply in the UI
			await app.code.waitForElements('.noauxiliarybar', true, elements => elements.length === 1);

			// assert that AI related commands are not present
			let expectedFound = false;
			const unexpectedFound: Set<string> = new Set();
			for (const term of ['chat', 'agent', 'copilot', 'mcp']) {
				const commands = await app.workbench.quickaccess.getVisibleCommandNames(term);
				for (const command of commands) {
					if (command === 'Chat: Use AI Features with Copilot for free...') {
						expectedFound = true;
						continue;
					}

					if (command.includes('Chat') || command.includes('Agent') || command.includes('Copilot') || command.includes('MCP')) {
						unexpectedFound.add(command);
					}
				}
			}

			if (!expectedFound) {
				throw new Error(`Expected AI related command not found`);
			}

			if (unexpectedFound.size > 0) {
				throw new Error(`Unexpected AI related commands found after having disabled AI features: ${JSON.stringify(Array.from(unexpectedFound), undefined, 0)}`);
			}
		});
	});
}

function disableAIFeaturesBeforeStart(options: ApplicationOptions): ApplicationOptions {
	assert.ok(options.userDataDir);
	const settingsPath = path.join(options.userDataDir, 'User', 'settings.json');
	fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
	fs.writeFileSync(settingsPath, JSON.stringify({ 'chat.disableAIFeatures': true }));
	return options;
}
