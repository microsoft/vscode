/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFile } from 'child_process';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { promisify } from 'util';
import { join } from '../../../../base/common/path.js';
import { isWindows } from '../../../../base/common/platform.js';
import { killTree } from '../../../../base/node/processes.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { expandSSHProxyCommand, quoteSSHProxyCommandProgram, SSHProxyCommand } from '../../node/sshProxyCommand.js';
import { shellEscape } from '../../node/sshRemoteAgentHostHelpers.js';

suite('SSH ProxyCommand', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const proxyScript = 'process.stdout.write(\'ready\'); process.stdin.pipe(process.stdout); setInterval(() => {}, 1000)';
	const proxyCommand = isWindows
		? `set "ELECTRON_RUN_AS_NODE=1" && "${process.execPath}" -e "${proxyScript}"`
		: `ELECTRON_RUN_AS_NODE=1 ${shellEscape(process.execPath)} -e ${shellEscape(proxyScript)}`;

	test('expands the original alias separately from the resolved hostname', () => {
		assert.deepStrictEqual([
			expandSSHProxyCommand('"/opt/docker tools/sbx" ssh proxy %n', 'resolved.example', 'sandbox.sbx', 2222, 'user', false),
			expandSSHProxyCommand('proxy %h %p %r %%', 'resolved.example', 'sandbox.sbx', 2222, 'user', false),
			expandSSHProxyCommand('proxy "%h" %p "%r"', 'resolved.example', 'sandbox.sbx', 2222, 'Test User', true),
		], [
			'"/opt/docker tools/sbx" ssh proxy \'sandbox.sbx\'',
			'proxy \'resolved.example\' \'2222\' \'user\' %',
			'proxy "resolved.example" "2222" "Test User"',
		]);
	});

	test('rejects unsupported tokens and unsafe Windows substitutions', () => {
		assert.throws(() => expandSSHProxyCommand('proxy %x', 'host', 'alias', 22, 'user'), /Unsupported SSH ProxyCommand token/);
		assert.throws(() => expandSSHProxyCommand('proxy %', 'host', 'alias', 22, 'user'), /Unsupported SSH ProxyCommand token/);
		assert.throws(() => expandSSHProxyCommand('proxy %h', 'host&command', 'alias', 22, 'user', true), /cannot safely expand/);
	});

	test('quotes a Windows program path with spaces like Windows OpenSSH resolves it', async () => {
		const files = new Set(['C:\\Program Files (x86)\\Tool\\proxy.exe', 'C:\\Program Files\\Tool\\proxy.exe', 'C:\\Program Files\\Tool\\proxy.cmd', 'C:\\Tools\\proxy.cmd', 'Proxy Tools\\proxy.exe', 'My Proxy.exe']);
		const isFile = async (path: string) => files.has(path);
		const commands = [
			'C:\\Program Files (x86)\\Tool\\proxy.exe %h %p',
			'C:\\Program Files\\Tool\\proxy %h',
			'C:\\Program Files\\Tool\\proxy.cmd --port %p %h',
			'C:\\Program Files\\Tool\\proxy.cmd\t%h\t%p',
			'Proxy Tools\\proxy %h %p',
			'C:\\Tools\\proxy.cmd --helper C:\\Program Files\\Tool\\proxy.exe %h',
			'C:\\Missing Tool\\proxy.exe %h',
			'"C:\\Program Files\\Tool\\proxy.exe" %h',
			'cmd /c C:\\Program Files\\Tool\\proxy.cmd %h',
			'My Proxy %h',
		];
		assert.deepStrictEqual([
			...await Promise.all(commands.map(command => quoteSSHProxyCommandProgram(command, true, isFile))),
			await quoteSSHProxyCommandProgram('/opt/proxy tools/proxy %h', false, async () => true),
		], [
			'"C:\\Program Files (x86)\\Tool\\proxy.exe" %h %p',
			'"C:\\Program Files\\Tool\\proxy.exe" %h',
			'"C:\\Program Files\\Tool\\proxy.cmd" --port %p %h',
			'"C:\\Program Files\\Tool\\proxy.cmd"\t%h\t%p',
			'"Proxy Tools\\proxy.exe" %h %p',
			'C:\\Tools\\proxy.cmd --helper C:\\Program Files\\Tool\\proxy.exe %h',
			'C:\\Missing Tool\\proxy.exe %h',
			'"C:\\Program Files\\Tool\\proxy.exe" %h',
			'cmd /c C:\\Program Files\\Tool\\proxy.cmd %h',
			'My Proxy %h',
			'/opt/proxy tools/proxy %h',
		]);
	});

	(isWindows ? test : test.skip)('runs a Windows program whose unquoted path has spaces', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'ssh proxy command-'));
		try {
			const program = join(directory, 'proxy.cmd');
			await writeFile(program, `@set "ELECTRON_RUN_AS_NODE=1" && "${process.execPath}" -e "process.stdout.write(process.argv.slice(1).join(' ')); setInterval(() => {}, 1000)" %*\r\n`);
			const command = expandSSHProxyCommand(await quoteSSHProxyCommandProgram(`${program} %h %p`), 'host', 'alias', 22, 'user');
			const proxy = store.add(new SSHProxyCommand(command, store.add(new NullLogService())));
			const errors: Error[] = [];
			proxy.stream.on('error', error => errors.push(error));
			const data = await new Promise<string>((resolve, reject) => {
				proxy.stream.once('data', (data: Buffer) => resolve(data.toString()));
				proxy.stream.once('error', reject);
			});
			const closed = new Promise<void>(resolve => proxy.stream.once('close', resolve));
			proxy.dispose();
			await closed;
			assert.deepStrictEqual({ data, errors }, { data: 'host 22', errors: [] });
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	(isWindows ? test.skip : test)('preserves substitutions as data in unquoted, single-quoted, and double-quoted shell contexts', async () => {
		const user = 'user \' " $HOME $(printf injected) `printf injected` \\ tail';
		const values: string[] = [];
		for (const placeholder of ['%r', '\'%r\'', '"%r"']) {
			const command = expandSSHProxyCommand(`printf '%%s' ${placeholder}`, 'host', 'alias', 22, user, false);
			const result = await promisify(execFile)('/bin/sh', ['-c', command]);
			values.push(result.stdout);
		}
		assert.deepStrictEqual(values, [user, user, user]);
	});

	test('relays stdio and closes the proxy process on disposal', async () => {
		const proxy = store.add(new SSHProxyCommand(proxyCommand, store.add(new NullLogService())));
		const errors: Error[] = [];
		proxy.stream.on('error', error => errors.push(error));
		const read = () => new Promise<string>(resolve => proxy.stream.once('data', (data: Buffer) => resolve(data.toString())));
		const ready = await read();
		const echoed = read();
		proxy.stream.write('ssh bytes');
		const data = await echoed;
		const closed = new Promise<void>(resolve => proxy.stream.once('close', resolve));
		proxy.dispose();
		await closed;
		assert.deepStrictEqual({ ready, data, errors }, { ready: 'ready', data: 'ssh bytes', errors: [] });
	});

	test('uses forceful process-tree termination only on Windows', async () => {
		const forcefulModes: (boolean | undefined)[] = [];
		const errors: Error[] = [];
		for (const windows of [false, true]) {
			let termination: Promise<void> | undefined;
			const proxy = store.add(new SSHProxyCommand(proxyCommand, store.add(new NullLogService()), windows, (pid, forceful, log) => {
				forcefulModes.push(forceful);
				termination = killTree(pid, isWindows, log);
				return termination;
			}));
			proxy.stream.on('error', error => errors.push(error));
			await new Promise<void>(resolve => proxy.stream.once('data', () => resolve()));
			const closed = new Promise<void>(resolve => proxy.stream.once('close', resolve));
			proxy.dispose();
			assert.ok(termination, 'Expected disposal to terminate the proxy process tree');
			await Promise.all([closed, termination]);
		}
		assert.deepStrictEqual({ forcefulModes, errors }, { forcefulModes: [false, true], errors: [] });
	});

	test('forwards process-tree termination diagnostics to the log service', async () => {
		const messages: string[] = [];
		const terminationLogService = store.add(new NullLogService());
		const logService = store.add(new class extends NullLogService {
			override debug(message: string): void {
				messages.push(message);
			}
		});
		let termination: Promise<void> | undefined;
		const proxy = store.add(new SSHProxyCommand(proxyCommand, logService, isWindows, (pid, forceful, log) => {
			log('termination diagnostic');
			termination = killTree(pid, forceful, message => terminationLogService.debug(message));
			return termination;
		}));
		await new Promise<void>(resolve => proxy.stream.once('data', () => resolve()));
		const closed = new Promise<void>(resolve => proxy.stream.once('close', resolve));
		proxy.dispose();
		await Promise.all([closed, termination]);
		assert.deepStrictEqual(messages, ['[SSHRemoteAgentHost] termination diagnostic']);
	});

	(isWindows ? test.skip : test)('reports proxy failures with stderr', async () => {
		const proxy = store.add(new SSHProxyCommand('printf "proxy failed" >&2; exit 42', store.add(new NullLogService())));
		const error = await new Promise<Error>(resolve => proxy.stream.once('error', resolve));
		assert.match(error.message, /SSH ProxyCommand exited \(42\): proxy failed/);
	});
});
