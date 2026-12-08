/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CancellationError, getErrorMessage } from '../../../../../base/common/errors.js';
import { URI } from '../../../../../base/common/uri.js';
import { detectPluginFormat, getPluginManifestComponent, IParsedHookGroup, IPluginFormatConfig, parsePlugin, readMarkdownComponents, readPluginHooks, readPluginManifest, resolvePluginComponentDirs } from '../../../../../platform/agentPlugins/common/pluginParsers.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { AUTOMATION_BLUEPRINT_FILE_SUFFIX, parseAutomationBlueprint } from '../automations/automationBlueprint.js';
import { ICustomizationPluginContent, ICustomizationPluginContents, ICustomizationPluginHook, toCustomizationPluginContent } from '../customizationHarness/customizationPluginOperations.js';

/**
 * Reads what the plugin in the folder `pluginUri` contains, for harnesses whose plugin content the client can read
 * and for marketplace plugins whose source the client has fetched. Rejects when the plugin can't be parsed.
 */
export async function readPluginContents(pluginUri: URI, fileService: IFileService, userHome: URI, logService: Pick<ILogService, 'warn'>): Promise<ICustomizationPluginContents> {
	const [parsed, automations] = await Promise.all([
		parsePlugin(pluginUri, fileService, undefined, userHome, pluginUri),
		readFormatAndManifest(pluginUri, fileService).then(({ format, manifest }) => readPluginAutomations(pluginUri, format, manifest, fileService, logService, CancellationToken.None)),
	]);
	return {
		agents: parsed.agents.map(toCustomizationPluginContent),
		skills: parsed.skills.map(toCustomizationPluginContent),
		commands: (parsed.prompts ?? []).map(prompt => ({ name: prompt.name, uri: URI.parse(prompt.uri) })),
		instructions: parsed.instructions.map(toCustomizationPluginContent),
		hooks: parsed.hooks.map(toPluginHook),
		mcpServers: parsed.mcpServers.map(server => ({ name: server.name, uri: server.uri })),
		automations,
	};
}

/**
 * Reads only the hooks and automations of the plugin in the folder `pluginUri`. Rejects when the folder can't be read,
 * and with a cancellation error when `token` is cancelled.
 */
export async function readPluginHooksAndAutomations(pluginUri: URI, fileService: IFileService, userHome: URI, logService: Pick<ILogService, 'warn'>, token: CancellationToken): Promise<Pick<ICustomizationPluginContents, 'hooks' | 'automations'>> {
	// The component readers treat files they can't read as absent, so a folder that can't be read, for example on a
	// disconnected remote, would otherwise look like a plugin without hooks and automations.
	await fileService.stat(pluginUri);
	throwIfCancelled(token);
	const { format, manifest } = await readFormatAndManifest(pluginUri, fileService);
	throwIfCancelled(token);
	const [hooks, automations] = await Promise.all([
		readPluginHooks(pluginUri, format, manifest, fileService, undefined, userHome, pluginUri),
		readPluginAutomations(pluginUri, format, manifest, fileService, logService, token),
	]);
	throwIfCancelled(token);
	return { hooks: hooks.map(toPluginHook), automations };
}

function toPluginHook(hook: IParsedHookGroup): ICustomizationPluginHook {
	return { name: hook.originalId, uri: hook.uri, commandCount: hook.commands.length };
}

async function readFormatAndManifest(pluginUri: URI, fileService: IFileService): Promise<{ readonly format: IPluginFormatConfig; readonly manifest: Record<string, unknown> | undefined }> {
	const format = await detectPluginFormat(pluginUri, fileService);
	return { format, manifest: await readPluginManifest(pluginUri, format, fileService) };
}

function throwIfCancelled(token: CancellationToken): void {
	if (token.isCancellationRequested) {
		throw new CancellationError();
	}
}

async function readPluginAutomations(pluginUri: URI, format: IPluginFormatConfig, manifest: Record<string, unknown> | undefined, fileService: IFileService, logService: Pick<ILogService, 'warn'>, token: CancellationToken): Promise<ICustomizationPluginContent[]> {
	const dirs = resolvePluginComponentDirs(pluginUri, format, 'automations', 'automations', getPluginManifestComponent(format, 'automations', manifest), pluginUri);
	const resources = await readMarkdownComponents(dirs, fileService, { containmentRoot: pluginUri });
	const automations: ICustomizationPluginContent[] = [];
	for (const resource of resources) {
		if (!resource.uri.path.toLowerCase().endsWith(AUTOMATION_BLUEPRINT_FILE_SUFFIX)) {
			continue;
		}
		throwIfCancelled(token);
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