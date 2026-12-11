/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AppleErrorTranslator, translateAppleErrors, type IAppleContainerCli, type ICommandResult, type IPassthroughOptions } from '../../../node/containerWrapper/appleContainerCli.js';
import { IContainerWrapperHost, runContainerWrapper } from '../../../node/containerWrapper/containerWrapper.js';
import type { DevContainersCliUnsentKey } from '../../../node/containerWrapper/devContainersCli.js';
import type { DockerCommand, DockerJoinedOption, DockerOptionName, DockerOptionValue, DockerUsageKey } from '../../../node/containerWrapper/dockerCLITypes.js';
import type { IAppleContainer, IAppleImage, IAppleVolume } from '../../../node/containerWrapper/dockerModel.js';
import { GoTemplate } from '../../../node/containerWrapper/goTemplate.js';
import { getDefaultResources, toAppleBuildCommand, toAppleExecCommand, toAppleRunCommand } from '../../../node/containerWrapper/translateArgs.js';

const resources = { memoryBytes: 64 * 2 ** 30, cpus: 10, architecture: 'arm64' };

const image: IAppleImage = {
	id: 'f59a',
	configuration: { name: 'docker.io/library/alpine:latest', descriptor: { digest: 'sha256:f59a' } },
	variants: [{ platform: { architecture: 'arm64', os: 'linux', variant: 'v8' }, config: { architecture: 'arm64', os: 'linux', config: { User: '', Env: ['PATH=/bin'], Cmd: ['/bin/sh'] } } }],
};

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

/** Samples of a command's options: `true` for a flag, otherwise values, which must include the option's fixed values. */
type OptionSamples<Command extends DockerCommand> = {
	readonly [Name in DockerOptionName<Command>]: [DockerOptionValue<Command, Name>] extends [never] ? true : readonly DockerOptionValue<Command, Name>[];
};

/** Samples of every command and option of the Dev Containers CLI's Docker invocations, with the arguments after the options. */
type DevContainersCliSamples = {
	readonly [Command in DockerCommand]: { readonly args: readonly string[]; readonly options: OptionSamples<Command> };
};

/** The `command`, `command option` and `command option value` keys of samples, like `DockerUsageKey`. */
type SampledKeys<Samples extends DevContainersCliSamples> = {
	[Command in DockerCommand]: Command | {
		[Name in keyof Samples[Command]['options'] & string]: `${Command} ${Name}` | `${Command} ${Name} ${Samples[Command]['options'][Name] extends readonly (infer Value extends string)[] ? Value : never}`;
	}[keyof Samples[Command]['options'] & string];
}[DockerCommand];

/**
 * A sample of everything that the Dev Containers CLI passes to the Docker CLI, as its types document it: every command,
 * option and fixed option value. Not compiling when the CLI starts to use more, this tells which samples to add.
 */
const devContainersCliSamples = {
	'-v': { args: [], options: {} },
	'version': { args: [], options: { '--format': ['{{.Server.Version}}'] } },
	'info': { args: [], options: { '-f': ['{{.Runtimes.nvidia}}', '{{.Host.Security.SELinuxEnabled}}'] } },
	'buildx version': { args: [], options: {} },
	'build': {
		args: ['/Users/me/project/.devcontainer'],
		options: {
			'-f': ['Dockerfile'], '-t': ['vsc-project'], '--target': ['dev_containers_target_stage'], '--platform': ['linux/arm64'], '--build-arg': ['A=1'],
			'--cache-from': ['vsc-project'], '--label': ['a=1'], '--no-cache': true, '--pull': true,
		},
	},
	'buildx build': {
		args: ['/Users/me/project/.devcontainer'],
		options: {
			'-f': ['Dockerfile'], '-t': ['vsc-project'], '--target': ['dev_containers_target_stage'], '--platform': ['linux/arm64'], '--build-arg': ['A=1'],
			'--cache-from': ['vsc-project'], '--label': ['a=1'], '--no-cache': true, '--pull': true, '--build-context': ['dev_containers_feature_content_source=/tmp/features'],
			'--security-opt': ['label=disable'], '--output': ['type=image'], '--cache-to': ['type=inline'], '--load': true, '--push': true,
		},
	},
	'run': {
		args: ['alpine', 'true'],
		options: {
			'--sig-proxy': ['false'], '-a': ['STDOUT', 'STDERR'], '-p': ['127.0.0.1:3000:3000'], '--mount': ['type=bind,source=/Users/me/project,target=/workspaces/project'],
			'-v': ['/Users/me/project:/workspaces/project'], '-l': ['devcontainer.local_folder=/Users/me/project'], '-e': ['A=1'], '-u': ['vscode'], '--userns': ['keep-id'],
			'--gpus': ['all'], '--init': true, '--privileged': true, '--cap-add': ['SYS_PTRACE'], '--security-opt': ['seccomp=unconfined'], '--entrypoint': ['/bin/sh'],
		},
	},
	'exec': { args: ['project', 'true'], options: { '-i': true, '-t': true, '-u': ['vscode'], '-e': ['A=1'], '-w': ['/workspaces/project'] } },
	'inspect': { args: ['project'], options: { '--type': ['container', 'image'] } },
	'ps': { args: [], options: { '-q': true, '-a': true, '--filter': ['label=devcontainer.local_folder=/Users/me/project'], '--format': ['{{.ID}}'] } },
	'events': { args: [], options: { '--format': ['{{json .}}', 'json'], '--filter': ['container=project', 'event=start', 'event=destroy'] } },
	'start': { args: ['project'], options: {} },
	'stop': { args: ['project'], options: { '-t': ['0'] } },
	'rm': { args: ['project'], options: { '-f': true } },
	'tag': { args: ['alpine', 'alpine:copy'], options: {} },
	'pull': { args: ['alpine'], options: {} },
} as const satisfies DevContainersCliSamples;

/** What the Dev Containers CLI never sends to the wrapper, see `devContainersCliConditions`. */
const unsentKeys: ReadonlySet<string> = new Set(Object.keys({
	'info -f {{.Host.Security.SELinuxEnabled}}': true, 'buildx build': true, 'buildx build --security-opt': true, 'run -v': true, 'run --userns': true, 'run --gpus': true,
	'events --format json': true, 'ps --format': true,
} satisfies Record<DevContainersCliUnsentKey, true>));

/** Options that the Dev Containers CLI passes as `name=value`, as `command option` keys. */
const joinedOptions: ReadonlySet<string> = new Set(Object.keys({ 'run --sig-proxy': true, 'run --userns': true } satisfies Record<DockerJoinedOption, true>));

class TestHost implements IContainerWrapperHost {
	readonly resources = resources;
	stdout = '';
	stderr = '';
	readonly calls: string[] = [];
	readonly passthroughs: { args: readonly string[]; options: IPassthroughOptions }[] = [];
	/** The containers of consecutive `container list` calls; the last one repeats. */
	containers: IAppleContainer[][] = [[]];
	volumes: IAppleVolume[] = [];
	images: IAppleImage[] = [];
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
				const found = this.images.filter(image => image.configuration.name === `docker.io/library/${args[2]}:latest`);
				return found.length ? { stdout: JSON.stringify(found), stderr: '', code: 0 } : { stdout: '', stderr: translateAppleErrors(`Error: image not found: ${args[2]}`), code: 1 };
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
			create: toAppleRunCommand('create', ['-d', '--rm=false', '-m', '4g', '--network', 'none', '--tmpfs', '/scratch:ro,noexec,size=64m', 'alpine'], resources),
			exec: toAppleExecCommand(['-i', '-t', '-u', 'vscode', '-e', 'A=1', '-w', '/workspaces', '--privileged', 'id', 'sh', '-c', 'echo -e']),
			build: toAppleBuildCommand(['-f', 'Dockerfile', '-t', 'vsc-project', '--target', 'dev_containers_target_stage', '--build-arg', 'A=1', '--load', '--cache-from', 'x', '.']),
			buildContext: errorOf(() => toAppleBuildCommand(['--build-context', 'a=/b', '.'])),
			// Restrictions that Apple's CLI can't apply fail rather than letting the container or build run without them.
			restrictions: [
				errorOf(() => toAppleRunCommand('run', ['--security-opt', 'seccomp=/profile.json', 'alpine'], resources)),
				errorOf(() => toAppleRunCommand('create', ['--security-opt', 'no-new-privileges', 'alpine'], resources)),
				errorOf(() => toAppleRunCommand('run', ['--security-opt', 'seccomp=unconfined:profile.json', 'alpine'], resources)),
				errorOf(() => toAppleRunCommand('run', ['--runtime', 'runsc', 'alpine'], resources)),
				errorOf(() => toAppleBuildCommand(['--network', 'none', '.'])),
				errorOf(() => toAppleBuildCommand(['--security-opt', 'apparmor=strict', '.'])),
				errorOf(() => toAppleBuildCommand(['--security-opt', 'seccomp:unconfined=profile.json', '.'])),
			],
			// Relaxing Docker's defaults or choosing them is left out.
			relaxations: {
				run: toAppleRunCommand('run', ['--security-opt', 'label=disable', '--runtime', 'runc', 'alpine'], resources).ignored,
				build: toAppleBuildCommand(['--network', 'host', '--network=default', '--security-opt', 'seccomp=unconfined', '.']).ignored,
			},
			// Apple's mounts have no subfolders of volumes, so the whole volume would be mounted.
			volumeSubpath: errorOf(() => toAppleRunCommand('run', ['--mount', 'type=volume,source=shared,target=/workspaces,volume-subpath=project', 'alpine'], resources)),
			// Like Docker's CLI, the last occurrence of a boolean option decides it.
			lastFlags: {
				run: toAppleRunCommand('run', ['--rm', '--rm=false', '--privileged', '--privileged=false', '-d', '--detach=false', '--init=false', '--init', 'alpine'], resources),
				exec: toAppleExecCommand(['-t', '--tty=false', 'project', 'sh']),
				build: toAppleBuildCommand(['--no-cache', '--no-cache=false', '.']),
			},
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
			create: { args: ['create', '--memory', '4g', '--network', 'none', '--tmpfs', '/scratch:ro,noexec,size=64m', '--cpus', '10', 'alpine'], ignored: [], detach: true, interactive: false, sigProxy: true },
			exec: { args: ['exec', '--interactive', '--tty', '--user', 'vscode', '--env', 'A=1', '--workdir', '/workspaces', 'id', 'sh', '-c', 'echo -e'], ignored: ['--privileged'], interactive: true },
			build: { args: ['build', '--file', 'Dockerfile', '--tag', 'vsc-project', '--target', 'dev_containers_target_stage', '--build-arg', 'A=1', '--progress', 'plain', '.'], ignored: ['--cache-from'] },
			buildContext: 'Error: --build-context is not supported by Apple container.',
			restrictions: [
				'Error: --security-opt seccomp=/profile.json is not supported by Apple container.',
				'Error: --security-opt no-new-privileges is not supported by Apple container.',
				'Error: --security-opt seccomp=unconfined:profile.json is not supported by Apple container.',
				'Error: --runtime runsc is not supported by Apple container.',
				'Error: --network none is not supported by Apple container\'s builder.',
				'Error: --security-opt apparmor=strict is not supported by Apple container\'s builder.',
				'Error: --security-opt seccomp:unconfined=profile.json is not supported by Apple container\'s builder.',
			],
			relaxations: { run: ['--security-opt'], build: ['--network', '--security-opt'] },
			volumeSubpath: 'Error: --mount volume-subpath is not supported by Apple container.',
			lastFlags: {
				run: { args: ['run', '--init', '--memory', '8G', '--cpus', '10', '--progress', 'none', 'alpine'], ignored: [], detach: false, interactive: false, sigProxy: true },
				exec: { args: ['exec', 'project', 'sh'], ignored: [], interactive: false },
				build: { args: ['build', '--progress', 'plain', '.'], ignored: [] },
			},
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

	test('escapes container label values with an \'=\', which Apple\'s run and create reject, and reads them back unescaped', async () => {
		const metadata = '[{"postCreateCommand":"a=b && echo %3D"}]';
		const apple = toAppleRunCommand('create', [
			'-l', `devcontainer.metadata=${metadata}`, '-l', 'devcontainer.local_folder=/Users/me/project', '-l', 'trailing=x=', '-l', 'repeated=a=b', '-l', 'repeated=100%25', 'alpine',
		], resources);
		// Apple's CLI stores what follows the first '=' as the value, and the last value of a repeated label.
		const labels = Object.fromEntries(apple.args.flatMap((arg, i) => apple.args[i - 1] === '--label' ? [[arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]] : []));
		const host = new TestHost();
		// Containers that the wrapper didn't create keep their labels.
		const otherLabels = { 'devcontainer.metadata': '[{"postCreateCommand":"a%3Db"}]' };
		host.containers = [[container('project', 'running', labels), container('other', 'running', otherLabels)]];
		assert.deepStrictEqual({
			labels,
			ps: await run(host, 'ps', '-q', '--filter', `label=devcontainer.metadata=${metadata}`),
			inspected: JSON.parse((await run(host, 'inspect', '--format', '{{json .Config.Labels}}', 'project')).stdout),
			other: JSON.parse((await run(host, 'inspect', '--format', '{{json .Config.Labels}}', 'other')).stdout),
		}, {
			labels: {
				'devcontainer.metadata': '[{"postCreateCommand":"a%3Db && echo %253D"}]',
				'devcontainer.local_folder': '/Users/me/project',
				'trailing': 'x%3D',
				'repeated': '100%25',
				'vscode.container-wrapper.escaped-labels': '["devcontainer.metadata","trailing"]',
			},
			ps: { code: 0, stdout: 'project\n', stderr: '' },
			inspected: { 'devcontainer.metadata': metadata, 'devcontainer.local_folder': '/Users/me/project', 'trailing': 'x=', 'repeated': '100%25' },
			other: otherLabels,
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

	test('handles every command, option and fixed option value that the Dev Containers CLI passes to Docker', async () => {
		// Fails to compile, naming them, when the samples leave out a command, option or fixed value that the Dev Containers CLI passes.
		type Unsampled = Exclude<DockerUsageKey, SampledKeys<typeof devContainersCliSamples>>;
		const allSampled: [Unsampled] extends [never] ? true : Unsampled = true;
		// The invocations that the wrapper does not run as Docker would, apart from options that it rejects with their command,
		// and what the Dev Containers CLI never sends to the wrapper.
		const outcomes: Record<string, string> = {};
		for (const [command, { args, options }] of Object.entries(devContainersCliSamples)) {
			// Each command without options, and with each option value on its own, so that one rejected option hides no other.
			const samples: { readonly keys: readonly string[]; readonly argv: readonly string[] }[] = [{ keys: [command], argv: [] }];
			for (const [name, values] of Object.entries<true | readonly string[]>(options)) {
				const key = `${command} ${name}`;
				samples.push(...values === true ? [{ keys: [command, key], argv: [name] }] : values.map(value => ({
					keys: [command, key, `${key} ${value}`],
					argv: joinedOptions.has(key) ? [`${name}=${value}`] : [name, value],
				})));
			}
			let commandOutcome: string | undefined;
			for (const sample of samples) {
				if (sample.keys.some(key => unsentKeys.has(key))) {
					continue;
				}
				const argv = [...command.split(' '), ...sample.argv, ...args];
				const host = new TestHost();
				host.containers = [[container('project', 'running', {}, '2026-11-30T09:30:02Z')]];
				host.images = [{ ...image, configuration: { name: 'docker.io/library/project:latest' } }];
				let outcome: string;
				try {
					const code = await runContainerWrapper(argv, host);
					const stderr = host.stderr.trim().replaceAll('VS Code Container Wrapper: ', '');
					outcome = code === 0 ? stderr || 'ok' : `exit ${code}: ${stderr}`;
				} catch (error) {
					// `events` polls until the test host stops it.
					outcome = error instanceof Error && error.message === 'stop polling' ? 'ok' : String(error);
				}
				commandOutcome ??= outcome;
				if (outcome !== 'ok' && (!sample.argv.length || outcome !== commandOutcome)) {
					outcomes[argv.join(' ')] = outcome;
				}
			}
		}
		assert.deepStrictEqual({ allSampled, outcomes }, {
			allSampled: true,
			outcomes: {
				// The Dev Containers CLI then builds without BuildKit.
				'buildx version': 'exit 1: docker buildx is not supported by the VS Code Container Wrapper.',
				'build --cache-from vsc-project /Users/me/project/.devcontainer': 'Ignoring --cache-from, which Apple container does not support.',
				'run --privileged alpine true': 'Ignoring --privileged (added all capabilities instead), which Apple container does not support.',
				'run --security-opt seccomp=unconfined alpine true': 'Ignoring --security-opt, which Apple container does not support.',
			},
		});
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
