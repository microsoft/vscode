/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getErrorMessage } from '../../../../../base/common/errors.js';
import { URI } from '../../../../../base/common/uri.js';
import { detectPluginFormat, getPluginManifestComponent, parsePlugin, readMarkdownComponents, readPluginManifest, resolvePluginComponentDirs } from '../../../../../platform/agentPlugins/common/pluginParsers.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { AUTOMATION_BLUEPRINT_FILE_SUFFIX, parseAutomationBlueprint } from '../automations/automationBlueprint.js';
import { ICustomizationPluginContent, ICustomizationPluginContents, toCustomizationPluginContent } from '../customizationHarness/customizationPluginOperations.js';

/**
 * Reads what the plugin in the folder `pluginUri` contains, for harnesses whose plugin content the client can read
 * and for marketplace plugins whose source the client has fetched. Rejects when the plugin can't be parsed.
 */
export async function readPluginContents(pluginUri: URI, fileService: IFileService, userHome: URI, logService: Pick<ILogService, 'warn'>): Promise<ICustomizationPluginContents> {
	const [parsed, automations] = await Promise.all([
		parsePlugin(pluginUri, fileService, undefined, userHome, pluginUri),
		readPluginAutomations(pluginUri, fileService, logService),
	]);
	return {
		agents: parsed.agents.map(toCustomizationPluginContent),
		skills: parsed.skills.map(toCustomizationPluginContent),
		commands: (parsed.prompts ?? []).map(prompt => ({ name: prompt.name, uri: URI.parse(prompt.uri) })),
		instructions: parsed.instructions.map(toCustomizationPluginContent),
		hooks: parsed.hooks.map(hook => ({ name: hook.originalId, uri: hook.uri, commandCount: hook.commands.length })),
		mcpServers: parsed.mcpServers.map(server => ({ name: server.name, uri: server.uri })),
		automations,
	};
}

async function readPluginAutomations(pluginUri: URI, fileService: IFileService, logService: Pick<ILogService, 'warn'>): Promise<ICustomizationPluginContent[]> {
	const format = await detectPluginFormat(pluginUri, fileService);
	const manifest = await readPluginManifest(pluginUri, format, fileService);
	const dirs = resolvePluginComponentDirs(pluginUri, format, 'automations', 'automations', getPluginManifestComponent(format, 'automations', manifest), pluginUri);
	const resources = await readMarkdownComponents(dirs, fileService, { containmentRoot: pluginUri });
	const automations: ICustomizationPluginContent[] = [];
	for (const resource of resources) {
		if (!resource.uri.path.toLowerCase().endsWith(AUTOMATION_BLUEPRINT_FILE_SUFFIX)) {
			continue;
		}
		try {
			const content = await fileService.readFile(resource.uri);
			const blueprint = parseAutomationBlueprint(content.value.toString());
			automations.push(toCustomizationPluginContent({ name: blueprint.name, description: blueprint.description, uri: resource.uri }));
		} catch (error) {
			logService.warn(`[PluginContents] Failed to read the automation '${resource.uri.toString()}': ${getErrorMessage(error)}`);
		}
	}
	return automations;
}
