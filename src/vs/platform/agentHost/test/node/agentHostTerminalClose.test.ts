/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { once } from 'events';
import { mkdtempSync, writeFileSync } from 'fs';
import { createServer } from 'net';
import { release, tmpdir } from 'os';
import { timeout } from '../../../../base/common/async.js';
import { join } from '../../../../base/common/path.js';
import { isWindows } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { preventKillByProcessId } from '../../node/agentHostTerminalManager.js';

const CHILD = `
const [, , port, mode] = process.argv;
if (mode === 'handlers') {
	for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
		try { process.on(signal, () => { }); } catch { }
	}
}
require('http').createServer((_, response) => response.end('ok')).listen(0, '127.0.0.1');
const socket = require('net').connect(Number(port), '127.0.0.1', () => socket.write(String(process.pid)));
socket.on('error', () => { });
setInterval(() => { }, 1000);
`;

interface IScenario {
	readonly name: string;
	readonly shell: string;
	readonly args: string[];
	readonly command: (node: string, script: string, port: number) => string;
}

const windowsScenarios: IScenario[] = [
	{ name: 'cmd, server in the foreground', shell: 'cmd.exe', args: [], command: (node, script, port) => `"${node}" "${script}" ${port} plain` },
	{ name: 'cmd, server in the background (start /b)', shell: 'cmd.exe', args: [], command: (node, script, port) => `start /b "" "${node}" "${script}" ${port} plain` },
	{ name: 'cmd, server that ignores every signal', shell: 'cmd.exe', args: [], command: (node, script, port) => `"${node}" "${script}" ${port} handlers` },
	{ name: 'PowerShell, server in the foreground', shell: 'powershell.exe', args: ['-NoLogo', '-NoProfile'], command: (node, script, port) => `& '${node}' '${script}' ${port} plain` },
	{ name: 'PowerShell > cmd > server (like npm scripts)', shell: 'powershell.exe', args: ['-NoLogo', '-NoProfile'], command: (node, script, port) => `cmd /d /c '"${node}" "${script}" ${port} plain'` },
];

const posixScenarios: IScenario[] = [
	{ name: 'sh, server in the foreground', shell: '/bin/sh', args: [], command: (node, script, port) => `'${node}' '${script}' ${port} plain` },
];

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

suite('Experiment: closing a real terminal', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	(process.versions.electron ? test.skip : test)('how long a server that runs in it lives', async function () {
		this.timeout(10 * 60 * 1000);
		const nodePty = await import('node-pty');
		const directory = mkdtempSync(join(tmpdir(), 'terminal-close-'));
		const script = join(directory, 'child.js');
		writeFileSync(script, CHILD);

		const run = async (scenario: IScenario, agentHost: boolean) => {
			const listener = createServer();
			listener.listen(0, '127.0.0.1');
			await once(listener, 'listening');
			const address = listener.address();
			assert.ok(address && typeof address === 'object');
			const connected = once(listener, 'connection');
			const pty = nodePty.spawn(scenario.shell, scenario.args, { cwd: directory, cols: 200, rows: 30 });
			let output = '';
			pty.onData(data => output += data);
			if (agentHost) {
				preventKillByProcessId(pty);
			}
			pty.write(`${scenario.command(process.execPath, script, address.port)}\r`);
			const started = await Promise.race([connected, timeout(60_000)]);
			if (!started) {
				return `server did not start: ${JSON.stringify(output.slice(-300))}`;
			}
			const [connection] = started;
			connection.on('error', () => { });
			const server = Number(String((await once(connection, 'data'))[0]));
			const shell = pty.pid;

			const kill = process.kill;
			const start = Date.now();
			const kills: string[] = [];
			process.kill = (pid, signal) => {
				kills.push(`${pid === server ? 'server' : pid === shell ? 'shell' : `other process`} after ${Date.now() - start} ms`);
				return kill.call(process, pid, signal);
			};
			try {
				const closed = new Promise<number>(resolve => connection.once('close', () => resolve(Date.now() - start)));
				pty.kill();
				const ended = await Promise.race([closed, timeout(20_000)]);
				// The late kill by process ID happens after 5 seconds
				await timeout(Math.max(0, 7000 - (Date.now() - start)));
				process.kill = kill;
				const alive = isAlive(server);
				if (alive) {
					process.kill(server);
				}
				return `server ${ended === undefined ? 'still connected after 20 s' : `ended after ${ended} ms`}, alive: ${alive}, killed by ID: ${kills.join(', ') || 'nothing'}`;
			} finally {
				process.kill = kill;
				connection.destroy();
				listener.close();
			}
		};

		const rows: string[] = [`${process.platform} ${release()}`];
		for (const scenario of isWindows ? windowsScenarios : posixScenarios) {
			for (const agentHost of [false, true]) {
				for (let round = 0; round < 2; round++) {
					rows.push(`${scenario.name} | ${agentHost ? 'with the change' : 'node-pty as is'} | ${await run(scenario, agentHost)}`);
				}
			}
		}
		assert.fail(`RESULTS\n${rows.join('\n')}\nEND OF RESULTS`);
	});
});
