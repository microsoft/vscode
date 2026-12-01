/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AppleErrorTranslator, translateAppleErrors, type IAppleContainerCli, type ICommandResult, type IPassthroughOptions } from '../../../node/containerWrapper/appleContainerCli.js';
import { IContainerWrapperHost, runContainerWrapper } from '../../../node/containerWrapper/containerWrapper.js';
import type { IAppleContainer, IAppleVolume } from '../../../node/containerWrapper/dockerModel.js';
import { GoTemplate } from '../../../node/containerWrapper/goTemplate.js';
import { getDefaultResources, toAppleBuildCommand, toAppleExecCommand, toAppleRunCommand } from '../../../node/containerWrapper/translateArgs.js';

const resources = { memoryBytes: 64 * 2 ** 30, cpus: 10, architecture: 'arm64' };

function container(id: string, state: 'running' | 'stopped', labels: Record<string, string>, startedDate?: string): IAppleContainer {
	return {
		id,
		configuration: {
			id,
			creationDate: '2026-11-30T09:30:02Z',
			image: { reference: 'docker.io/library/alpine:latest', descriptor: { digest: 'sha256:f59a' } },
			initProcess: { executable: '/bin/sh', arguments: ['-c', 'sleep 600'], environment: ['FOO=bar'], workingDirectory: '/', user: { raw: { userString: '1000:1000' } } },
			labels,
			mounts: [
				{ source: '/Users/me/project', destination: '/workspaces/project', options: [], type: { virtiofs: {} } },
				{ source: '/volumes/vscode/volume.img', destination: '/vscode', options: [], type: { volume: { name: 'vscode' } } },
			],
			publishedPorts: [{ containerPort: 80, hostPort: 18080, hostAddress: '127.0.0.1', proto: 'tcp', count: 1 }],
		},
		status: { state, startedDate, networks: state === 'running' ? [{ network: 'default', ipv4Address: '192.168.64.17/24' }] : [] },
	};
}

class TestHost implements IContainerWrapperHost {
	readonly resources = resources;
	stdout = '';
	stderr = '';
	readonly calls: string[] = [];
	readonly passthroughs: { args: readonly string[]; options: IPassthroughOptions }[] = [];
	/** The containers of consecutive `container list` calls; the last one repeats. */
	containers: IAppleContainer[][] = [[]];
	volumes: IAppleVolume[] = [];
	/** How many of the next `container list` calls fail. */
	listFailures = 0;
	private _delays = 0;

	readonly cli: IAppleContainerCli = {
		run: async (args): Promise<ICommandResult> => {
			this.calls.push(args.join(' '));
			if (args[0] === '--version') {
				return { stdout: 'container CLI version 1.7.1 (build: release, commit: a15b460)\n', stderr: '', code: 0 };
			}
			if (args[0] === 'list' && this.listFailures > 0) {
				this.listFailures--;
				return { stdout: '', stderr: 'Error: XPC connection error\n', code: 1 };
			}
			if (args[0] === 'list') {
				const containers = this.containers.length > 1 ? this.containers.shift()! : this.containers[0];
				return { stdout: JSON.stringify(containers), stderr: '', code: 0 };
			}
			if (args[0] === 'volume' && args[1] === 'list') {
				return { stdout: JSON.stringify(this.volumes), stderr: '', code: 0 };
			}
			if (args[0] === 'volume' && args[1] === 'create' && this.volumes.some(volume => volume.configuration.name === args[args.length - 1])) {
				return { stdout: '', stderr: `Error: volume '${args[args.length - 1]}' already exists\n`, code: 1 };
			}
			if (args[0] === 'image' && args[1] === 'inspect') {
				return { stdout: '', stderr: translateAppleErrors(`Error: image not found: ${args[2]}`), code: 1 };
			}
			return { stdout: '', stderr: '', code: 0 };
		},
		passthrough: async (args, options) => {
			this.passthroughs.push({ args, options });
			return 0;
		},
	};

	writeStdout(text: string) { this.stdout += text; }
	writeStderr(text: string) { this.stderr += text; }
	now() { return Date.parse('2026-11-30T09:40:02Z'); }
	async delay() {
		if (++this._delays > 2) {
			throw new Error('stop polling');
		}
	}
}

suite('Container wrapper', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	async function run(host: TestHost, ...args: string[]) {
		const code = await runContainerWrapper(args, host);
		const result = { code, stdout: host.stdout, stderr: host.stderr };
		host.stdout = host.stderr = '';
		return result;
	}

	function errorOf(fn: () => unknown): string {
		try {
			return JSON.stringify(fn());
		} catch (error) {
			return String(error);
		}
	}

	test('evaluates the Go templates of Docker\'s --format', () => {
		const labels: Record<string, string> = { 'devcontainer.local_folder': '/project' };
		const summary = { State: 'running', Label: (key: unknown) => labels[String(key)] ?? '', Config: { Labels: { a: '1' } } };
		assert.deepStrictEqual({
			folderContainers: new GoTemplate('[{{json (.Label "devcontainer.local_folder")}},{{json (.Label "devcontainer.config_file")}},{{json .State}}]').execute(summary),
			missingIndex: new GoTemplate('{{index .Config.Labels "missing"}}').execute(summary),
			missingField: new GoTemplate('{{.Config.Image}}').execute(summary),
			pipe: new GoTemplate('{{- .State | upper -}} !').execute(summary),
			unsupported: errorOf(() => new GoTemplate('{{range .Mounts}}{{.Name}}{{end}}')),
		}, {
			folderContainers: '["/project","","running"]',
			missingIndex: '',
			missingField: '<no value>',
			pipe: 'RUNNING!',
			unsupported: 'Error: \'range\' is not supported',
		});
	});

	test('converts the Dev Containers CLI\'s docker run, exec and build to Apple\'s CLI', () => {
		assert.deepStrictEqual({
			run: toAppleRunCommand('run', [
				'--sig-proxy=false', '-a', 'STDOUT', '-a', 'STDERR', '-p', '127.0.0.1:3000:3000',
				'--mount', 'type=bind,source=/Users/me/project,target=/workspaces/project,consistency=cached',
				'--mount', 'type=volume,src=vscode,dst=/vscode', '-v', '/tmp:/host-tmp:cached,ro',
				// The Dev Containers CLI quotes paths with commas like CSV.
				'--mount', 'type=bind,"source=/Users/me/a,b","target=/workspaces/a,b",consistency=cached,readonly',
				'-l', 'devcontainer.local_folder=/Users/me/project', '-e', 'FOO=bar', '-u', 'root', '--cpus', '1.5',
				'--security-opt', 'seccomp=unconfined', '--privileged', '--network=host', '--entrypoint', '/bin/sh',
				'vsc-project-uid', '-c', 'echo Container started', '-',
			], resources),
			create: toAppleRunCommand('create', ['-d', '--rm=false', '-m', '4g', '--network', 'none', 'alpine'], resources),
			exec: toAppleExecCommand(['-i', '-t', '-u', 'vscode', '-e', 'A=1', '-w', '/workspaces', '--privileged', 'id', 'sh', '-c', 'echo -e']),
			build: toAppleBuildCommand(['-f', 'Dockerfile', '-t', 'vsc-project', '--target', 'dev_containers_target_stage', '--build-arg', 'A=1', '--load', '--cache-from', 'x', '.']),
			buildContext: errorOf(() => toAppleBuildCommand(['--build-context', 'a=/b', '.'])),
			defaultMemory: [4, 16, 24, 64].map(gibibytes => getDefaultResources({ memoryBytes: gibibytes * 2 ** 30, cpus: 8 }).memory),
		}, {
			run: {
				args: ['run', '--publish', '127.0.0.1:3000:3000', '--mount', 'type=bind,source=/Users/me/project,target=/workspaces/project', '--mount', 'type=volume,src=vscode,dst=/vscode',
					'--volume', '/tmp:/host-tmp:ro', '--volume', '/Users/me/a,b:/workspaces/a,b:ro', '--label', 'devcontainer.local_folder=/Users/me/project', '--env', 'FOO=bar', '--user', 'root', '--cpus', '2', '--cap-add', 'ALL',
					'--entrypoint', '/bin/sh', '--memory', '8G', '--progress', 'none', 'vsc-project-uid', '-c', 'echo Container started', '-'],
				ignored: ['--security-opt', '--privileged (added all capabilities instead)', '--network host'],
				detach: false,
				interactive: false,
				sigProxy: false,
			},
			create: { args: ['create', '--memory', '4g', '--network', 'none', '--cpus', '10', 'alpine'], ignored: [], detach: true, interactive: false, sigProxy: true },
			exec: { args: ['exec', '--interactive', '--tty', '--user', 'vscode', '--env', 'A=1', '--workdir', '/workspaces', 'id', 'sh', '-c', 'echo -e'], ignored: ['--privileged'], interactive: true },
			build: { args: ['build', '--file', 'Dockerfile', '--tag', 'vsc-project', '--target', 'dev_containers_target_stage', '--build-arg', 'A=1', '--progress', 'plain', '.'], ignored: ['--cache-from'] },
			buildContext: 'Error: --build-context is not supported by Apple container.',
			defaultMemory: ['2G', '4G', '6G', '8G'],
		});
	});

	test('answers the Dev Containers CLI\'s and the launcher\'s queries in Docker\'s shapes', async () => {
		const host = new TestHost();
		const labels = { 'devcontainer.local_folder': '/Users/me/project', 'devcontainer.config_file': '/Users/me/project/.devcontainer/devcontainer.json' };
		host.containers = [[container('project', 'running', labels, '2026-11-30T09:30:02Z'), container('other', 'stopped', {}, '2026-11-30T09:30:02Z')]];
		host.volumes = [{ configuration: { name: 'vscode-state-1', labels: { 'vscode.dev-container-state.id': '1' }, source: '/volumes/state.img' } }];
		const inspected = JSON.parse((await run(host, 'inspect', '--type', 'container', 'project')).stdout)[0];
		assert.deepStrictEqual({
			version: await run(host, '-v'),
			buildx: await run(host, 'buildx', 'version'),
			psQuiet: await run(host, 'ps', '-q', '-a', '--filter', 'label=devcontainer.local_folder=/Users/me/project'),
			psRunning: await run(host, 'ps', '--format', '{{.ID}} {{.State}} {{.Status}}'),
			folderContainers: await run(host, 'container', 'ls', '--all', '--filter', 'label=devcontainer.local_folder', '--format', '[{{json (.Label "devcontainer.local_folder")}},{{json .State}}]'),
			inspected: {
				State: inspected.State.Status, Name: inspected.Name, Image: inspected.Config.Image, User: inspected.Config.User, Labels: inspected.Config.Labels,
				Mounts: inspected.Mounts.map((mount: { Type: string; Name?: string; Destination: string }) => [mount.Type, mount.Name, mount.Destination]),
				Ports: inspected.NetworkSettings.Ports,
			},
			metadata: await run(host, 'inspect', '--format', '{{index .Config.Labels "devcontainer.metadata"}}', 'project'),
			missing: await run(host, 'inspect', '--type', 'container', 'missing'),
			missingImage: await run(host, 'inspect', '--type', 'image', 'missing'),
			volumes: await run(host, 'volume', 'ls', '--quiet', '--filter', 'label=vscode.dev-container-state.id=1'),
			volumeLabels: await run(host, 'volume', 'inspect', '--format', '{{json .Labels}}', 'vscode-state-1'),
			// Like Docker's, creating an existing volume returns it, so concurrent creators can check its labels.
			existingVolume: await run(host, 'volume', 'create', '--label', 'vscode.dev-container-state.id=2', 'vscode-state-1'),
		}, {
			version: { code: 0, stdout: 'VS Code Container Wrapper version 0.1.0, Apple container version 1.7.1\n', stderr: '' },
			buildx: { code: 1, stdout: '', stderr: 'docker buildx is not supported by the VS Code Container Wrapper.\n' },
			psQuiet: { code: 0, stdout: 'project\n', stderr: '' },
			psRunning: { code: 0, stdout: 'project running Up 10 minutes\n', stderr: '' },
			folderContainers: { code: 0, stdout: '["/Users/me/project","running"]\n', stderr: '' },
			inspected: {
				State: 'running', Name: '/project', Image: 'alpine:latest', User: '1000:1000', Labels: labels,
				Mounts: [['bind', undefined, '/workspaces/project'], ['volume', 'vscode', '/vscode']],
				Ports: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '18080' }] },
			},
			metadata: { code: 0, stdout: '\n', stderr: '' },
			missing: { code: 1, stdout: '[]\n', stderr: 'Error: No such container: missing\n' },
			missingImage: { code: 1, stdout: '[]\n', stderr: 'Error: No such image: missing\n' },
			volumes: { code: 0, stdout: 'vscode-state-1\n', stderr: '' },
			volumeLabels: { code: 0, stdout: '{"vscode.dev-container-state.id":"1"}\n', stderr: '' },
			existingVolume: { code: 0, stdout: 'vscode-state-1\n', stderr: '' },
		});
	});

	test('runs and execs with the wrapper\'s standard input and output, detached containers without', async () => {
		const host = new TestHost();
		await run(host, 'run', '--sig-proxy=false', '-a', 'STDOUT', 'alpine', 'true');
		await run(host, 'exec', '-i', 'project', 'cat');
		const detached = await run(host, 'run', '-d', '--name', 'x', '--memory', '1g', '--cpus', '1', 'alpine');
		assert.deepStrictEqual({
			passthroughs: host.passthroughs.map(p => ({ args: p.args.join(' '), ...p.options })),
			detached: { ...detached, call: host.calls[host.calls.length - 1] },
		}, {
			passthroughs: [
				{ args: 'run --memory 8G --cpus 10 --progress none alpine true', stdin: false, signals: 'detach' },
				{ args: 'exec --interactive project cat', stdin: true, signals: 'forward' },
			],
			detached: { code: 0, stdout: '', stderr: '', call: 'run --detach --name x --memory 1g --cpus 1 --progress none alpine' },
		});
	});

	test('reports container events by polling, as the Dev Containers CLI waits for a container\'s start event', async () => {
		const host = new TestHost();
		host.containers = [[], [container('project', 'running', { 'devcontainer.local_folder': '/Users/me/project' }, '2026-11-30T09:30:02Z')], [container('other', 'running', {}, '2026-11-30T09:30:02Z')]];
		await assert.rejects(runContainerWrapper(['events', '--format', '{{json .}}', '--filter', 'event=start'], host), /stop polling/);
		const events = host.stdout.trim().split('\n').map(line => JSON.parse(line));
		assert.deepStrictEqual(events.map(event => [event.status, event.id, event.Actor.Attributes['devcontainer.local_folder']]), [
			['start', 'project', '/Users/me/project'],
			['start', 'other', undefined],
		]);
	});

	test('reports the start of a container that started while events subscribed, but not earlier starts, also after the first list failed', async () => {
		const host = new TestHost();
		host.listFailures = 1;
		host.containers = [[container('earlier', 'running', {}, '2026-11-30T09:30:02Z'), container('project', 'running', {}, '2026-11-30T09:40:02Z')]];
		await assert.rejects(runContainerWrapper(['events', '--format', '{{.Action}} {{.Actor.ID}}', '--filter', 'event=start'], host), /stop polling/);
		assert.deepStrictEqual(host.stdout, 'start project\n');
	});

	test('translates Apple\'s errors to Docker\'s, passing other partial output through right away', () => {
		const translator = new AppleErrorTranslator();
		const marked = new AppleErrorTranslator();
		assert.deepStrictEqual({
			errors: translateAppleErrors('Error: container not found: x\nError: get failed: container y not found\nError: notFound: "container with ID z not found"\nError: volume not found: v\nError: failed to bootstrap container (cause: "The storage device attachment is invalid.")').split('\n'),
			// The Dev Containers CLI's shell server waits for markers that it writes without a line break.
			streamed: [translator.write('\u0004'), translator.write('Err'), translator.write('or: container not found: z\nout'), translator.write('Error: image'), translator.end()],
			// The shell server's marker after a command's partial line ends its output.
			beforeMarker: [marked.write('Error: test'), marked.write('\u2404')],
		}, {
			errors: [
				'Error response from daemon: No such container: x',
				'Error response from daemon: No such container: y',
				'Error response from daemon: No such container: z',
				'Error response from daemon: get v: no such volume',
				'Error: failed to bootstrap container (cause: "The storage device attachment is invalid.")',
				'Apple container cannot mount a volume that another running container mounts.',
			],
			streamed: ['\u0004', '', 'Error response from daemon: No such container: z\nout', '', 'Error: image'],
			beforeMarker: ['', 'Error: test\u2404'],
		});
	});
});
