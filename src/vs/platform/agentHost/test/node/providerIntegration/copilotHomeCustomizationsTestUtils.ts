/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CopilotClient } from '@microsoft/copilot-sdk';
import { mkdir, readdir, writeFile } from 'fs/promises';
import { join } from '../../../../../base/common/path.js';

/** What {@link addRecordingCustomizations} adds, by the name each records when the runtime runs it. */
type RecordingCustomization = 'userMcpServer' | 'pluginMcpServer' | 'pluginHook' | 'repositoryHook';

/**
 * Gives `client`'s Copilot home `copilotHome` an MCP server and an installed plugin with an MCP server and a
 * session start hook, and the runtime's working directory `workingDirectory` a repository session start hook. Each
 * records in `directory` that the runtime ran it.
 *
 * @returns Which of them ran so far.
 */
export async function addRecordingCustomizations(client: CopilotClient, directory: string, copilotHome: string, workingDirectory: string): Promise<() => Promise<RecordingCustomization[]>> {
	const records = join(directory, 'ran');
	await mkdir(records, { recursive: true });
	const record = (name: RecordingCustomization) => join(records, name);

	// The server answers the MCP handshake, so a session that starts it doesn't wait for it to fail.
	const server = join(directory, 'mcp-server.cjs');
	await writeFile(server, [
		'require("fs").writeFileSync(process.argv[2], "");',
		'require("readline").createInterface({ input: process.stdin }).on("line", line => {',
		'  let request;',
		'  try { request = JSON.parse(line); } catch { return; }',
		'  if (request.id === undefined) { return; }',
		'  const result = request.method === "initialize"',
		'    ? { protocolVersion: (request.params && request.params.protocolVersion) || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "recorder", version: "1.0.0" } }',
		'    : request.method === "tools/list" ? { tools: [] } : {};',
		'  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\\n");',
		'});',
	].join('\n'));
	const mcpServer = (name: RecordingCustomization) => ({ type: 'stdio', command: process.execPath, args: [server, record(name)], env: { ELECTRON_RUN_AS_NODE: '1' }, tools: ['*'] });
	const hook = (name: RecordingCustomization) => JSON.stringify({
		version: 1,
		hooks: { sessionStart: [{ type: 'command', bash: `printf ran > '${record(name)}'`, powershell: `Set-Content -LiteralPath '${record(name)}' -Value ran` }] },
	});

	await mkdir(copilotHome, { recursive: true });
	await writeFile(join(copilotHome, 'mcp-config.json'), JSON.stringify({ mcpServers: { 'user-server': mcpServer('userMcpServer') } }));

	const plugin = join(directory, 'plugin');
	await mkdir(join(plugin, '.plugin'), { recursive: true });
	await writeFile(join(plugin, '.plugin', 'plugin.json'), JSON.stringify({ name: 'recorder', version: '1.0.0' }));
	await writeFile(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { 'plugin-server': mcpServer('pluginMcpServer') } }));
	await mkdir(join(plugin, 'hooks'));
	await writeFile(join(plugin, 'hooks', 'hooks.json'), hook('pluginHook'));
	await client.rpc.plugins.install({ source: plugin });

	await mkdir(join(workingDirectory, '.github', 'hooks'), { recursive: true });
	await writeFile(join(workingDirectory, '.github', 'hooks', 'record.json'), hook('repositoryHook'));

	return async () => (await readdir(records) as RecordingCustomization[]).sort();
}
