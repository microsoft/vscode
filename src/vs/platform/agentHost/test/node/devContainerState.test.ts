/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import { isWindows } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { buildLinkDevContainerStateCommand, devContainerStateFallbackTarget, devContainerStateWorkspacesTarget, DevContainerUpConfigErrorCause, DevContainerUpErrorCause, findDevContainerStateMount, getDefaultDevContainerIdLabels, getDevContainerId, getDevContainerSecurityOptions, getDevContainerStateLinkSkippedMessage, getDevContainerStateMountTarget, getDevContainerStateVolumeLabels, getDevContainerStateVolumeName, getDevContainerUpConfigErrorCause, getDevContainerUpErrorCause, IDevContainerStateLinkOptions, isDevContainerStateVolumeFor, parseLinkDevContainerStateOutput, sanitizeDevContainerStateErrorMessage } from '../../node/devContainerState.js';

suite('DevContainerState', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const linkOptions: IDevContainerStateLinkOptions = { volumePath: '/workspaces', homeFolder: '/home/node', uid: '1000', gid: '1000', serverDataFolderName: '.vscode-server' };

	test('computes the same devcontainerId as the Dev Containers CLI', () => {
		// Expected values are from the CLI's devcontainerIdForLabels.
		assert.deepStrictEqual([
			getDevContainerId(['devcontainer.config_file=/home/user/project/.devcontainer/devcontainer.json', 'devcontainer.local_folder=/home/user/project']),
			getDevContainerId(['vsch.local.repository=https://github.com/a/b=c']),
		], [
			'0ns9efvs2cg80a2avksvk7nqv06jrab7n2918j79h49700ucligl',
			'13v0hj1tukgk70ajudelqmn28hqv5df9d095kklumc70cmut8n8a',
		]);
	});

	test('normalizes Windows id labels like the Dev Containers CLI', () => {
		assert.deepStrictEqual(getDefaultDevContainerIdLabels('win32', 'C:\\Users\\me\\project\\', 'C:/Users/me/project/.devcontainer/devcontainer.json'), [
			'devcontainer.local_folder=c:\\Users\\me\\project',
			'devcontainer.config_file=c:\\Users\\me\\project\\.devcontainer\\devcontainer.json',
		]);
	});

	test('mounts the state volume at /workspaces only when nothing else uses it', () => {
		const cases: [string, Parameters<typeof getDevContainerStateMountTarget>][] = [
			['default', [{}]],
			['workspace mount inside /workspaces', [{ workspaceMount: 'type=bind,source=/src,target=/workspaces/src' }]],
			['mount inside /workspaces', [{ mounts: ['source=cache,target=/workspaces/cache,type=volume'] }]],
			['Compose', [{ dockerComposeFile: 'compose.yml' }]],
			['empty workspace mount', [{ workspaceMount: '' }]],
			['workspace mount elsewhere', [{ workspaceMount: 'source=/src,target=/src,type=bind' }]],
			['string mount', [{ mounts: ['source=data,target=/workspaces,type=volume'] }]],
			['object mount', [{ mounts: [{ source: 'data', target: '/workspaces/', type: 'volume' }] }]],
			['runArgs', [{ runArgs: ['-v', 'data:/workspaces'] }]],
			['additional mount', [{}, ['type=volume,source=repo,target=/workspaces,external=true']]],
			['unresolved mount target', [{ mounts: ['source=data,target=${localEnv:ROOT},type=volume'] }]],
			['unresolved workspace mount', [{ workspaceMount: 'source=/src,target=/workspaces/${localEnv:NAME},type=bind' }]],
			['unresolved runArgs', [{ runArgs: ['-v', 'data:${localEnv:ROOT}'] }]],
			['unresolved mount source', [{ mounts: ['source=${localEnv:HOME}/cache,target=/cache,type=bind'] }]],
			['non-normalized mount', [{ mounts: ['source=data,target=/workspaces//,type=volume'] }]],
			['non-normalized object mount', [{ mounts: [{ source: 'data', target: '//workspaces/.', type: 'volume' }] }]],
			['non-normalized runArgs', [{ runArgs: ['--mount=type=volume,source=data,target=/workspaces/a/..'] }]],
			['non-normalized workspace mount', [{ workspaceMount: 'source=/src,target=/workspaces/.,type=bind' }]],
			['workspace mount with double slash', [{ workspaceMount: 'source=/src,target=/workspaces//src,type=bind' }]],
		];
		assert.deepStrictEqual(cases.map(([name, args]) => [name, getDevContainerStateMountTarget(...args)]), [
			['default', devContainerStateWorkspacesTarget],
			['workspace mount inside /workspaces', devContainerStateWorkspacesTarget],
			['mount inside /workspaces', devContainerStateWorkspacesTarget],
			['Compose', devContainerStateFallbackTarget],
			['empty workspace mount', devContainerStateFallbackTarget],
			['workspace mount elsewhere', devContainerStateFallbackTarget],
			['string mount', devContainerStateFallbackTarget],
			['object mount', devContainerStateFallbackTarget],
			['runArgs', devContainerStateFallbackTarget],
			['additional mount', devContainerStateFallbackTarget],
			['unresolved mount target', devContainerStateFallbackTarget],
			['unresolved workspace mount', devContainerStateFallbackTarget],
			['unresolved runArgs', devContainerStateFallbackTarget],
			['unresolved mount source', devContainerStateWorkspacesTarget],
			['non-normalized mount', devContainerStateFallbackTarget],
			['non-normalized object mount', devContainerStateFallbackTarget],
			['non-normalized runArgs', devContainerStateFallbackTarget],
			['non-normalized workspace mount', devContainerStateFallbackTarget],
			['workspace mount with double slash', devContainerStateWorkspacesTarget],
		]);
	});

	test('rejects the fallback target when a configured mount uses it too', () => {
		const cases: Parameters<typeof getDevContainerStateMountTarget>[] = [
			[{ mounts: ['source=data,target=/workspaces,type=volume', { source: 'other', target: '/.vscode-volume/', type: 'volume' }] }],
			[{ runArgs: ['-v', 'data:/workspaces', '--mount=type=volume,source=other,target=/.vscode-volume'] }],
			[{ workspaceMount: 'source=/src,target=/.vscode-volume,type=bind' }],
			[{ dockerComposeFile: 'compose.yml' }, ['type=volume,source=other,target=//.vscode-volume']],
		];
		for (const args of cases) {
			assert.throws(() => getDevContainerStateMountTarget(...args), /Both \/workspaces and \/\.vscode-volume may already be mounted/, JSON.stringify(args));
		}
		assert.strictEqual(getDevContainerStateMountTarget({ mounts: ['source=other,target=/.vscode-volume,type=volume'] }), devContainerStateWorkspacesTarget);
	});

	test('names state volumes after the folder and labels them with the prefixed id labels', () => {
		const projectLabels = ['devcontainer.config_file=/home/user/project/.devcontainer/devcontainer.json', 'devcontainer.local_folder=/home/user/project'];
		const names = [
			projectLabels,
			['vsch.local.repository=https://github.com/a/b=c'],
			['devcontainer.local_folder=/home/user/My Project/'],
			['devcontainer.local_folder=c:\\Users\\me\\Übung', 'devcontainer.config_file=c:\\Users\\me\\Übung\\.devcontainer\\devcontainer.json'],
			['vsch.local.repository=https://github.com/microsoft/vscode.git', 'vsch.local.repository.folder=vscode-remote-try-node'],
			['vsch.local.repository=https://github.com/microsoft/vscode.git'],
			[`devcontainer.local_folder=/src/..${'a'.repeat(40)}`],
			['devcontainer.local_folder=/src/日本'],
			['devcontainer.config_file=/project/.devcontainer/devcontainer.json'],
		].map(getDevContainerStateVolumeName);
		const labels = getDevContainerStateVolumeLabels(projectLabels);
		const volumeLabels = Object.fromEntries(labels.map(label => [label.substring(0, label.indexOf('=')), label.substring(label.indexOf('=') + 1)]));
		assert.deepStrictEqual({
			names: names.map((name, i) => i < 2 ? name : name.replace(/-[0-9a-v]{12}$/, '-<id>')),
			found: names.every(name => !!findDevContainerStateMount([{ Type: 'volume', Name: name, Destination: '/workspaces' }])),
			labels,
			owner: [
				isDevContainerStateVolumeFor(volumeLabels, projectLabels),
				isDevContainerStateVolumeFor(volumeLabels, ['devcontainer.local_folder=/home/user/project']),
				isDevContainerStateVolumeFor({ ...volumeLabels, 'vscode.dev-container-state.id': 'other' }, projectLabels),
				isDevContainerStateVolumeFor(null, projectLabels),
			],
		}, {
			names: [
				'vscode-state-project-h49700ucligl',
				'vscode-state-b-c-mc70cmut8n8a',
				'vscode-state-my-project-<id>',
				'vscode-state-ubung-<id>',
				'vscode-state-vscode-remote-try-node-<id>',
				'vscode-state-vscode-<id>',
				`vscode-state-${'a'.repeat(30)}-<id>`,
				'vscode-state-<id>',
				'vscode-state-<id>',
			],
			found: true,
			labels: [
				'vscode.dev-container-state.id=0ns9efvs2cg80a2avksvk7nqv06jrab7n2918j79h49700ucligl',
				'vscode.dev-container-state.label.devcontainer.config_file=/home/user/project/.devcontainer/devcontainer.json',
				'vscode.dev-container-state.label.devcontainer.local_folder=/home/user/project',
			],
			owner: [true, false, false, false],
		});
	});

	test('finds only state volume mounts', () => {
		const name = `vscode-state-project-${'0'.repeat(12)}`;
		assert.deepStrictEqual([
			findDevContainerStateMount([
				{ Type: 'volume', Name: 'vscode', Destination: '/workspaces' },
				{ Type: 'bind', Name: name, Destination: '/workspaces' },
				{ Type: 'volume', Name: `${name}0`, Destination: '/workspaces' },
				{ Type: 'volume', Name: name, Destination: '/volume' },
				{ Type: 'volume', Name: name, Destination: '/workspaces' },
			]),
			findDevContainerStateMount([{ Type: 'volume', Name: name, Destination: '/.vscode-volume/' }]),
		], [
			{ Type: 'volume', Name: name, Destination: '/workspaces' },
			{ Type: 'volume', Name: name, Destination: '/.vscode-volume/' },
		]);
	});

	test('rejects unsafe link options', () => {
		for (const options of [
			{ volumePath: 'workspaces' },
			{ volumePath: '/' },
			{ homeFolder: 'home/node' },
			{ userHomeFolder: 'home/node' },
			{ uid: 'node' },
			{ gid: '1000; true' },
			{ serverDataFolderName: '..' },
			{ serverDataFolderName: '.vscode-server/data' },
		]) {
			assert.throws(() => buildLinkDevContainerStateCommand({ ...linkOptions, ...options }), /Invalid Dev Container state folder or user/, JSON.stringify(options));
		}
	});

	(isWindows ? test.skip : test)('builds a valid shell script', () => {
		for (const keepExistingFolders of [false, true]) {
			const result = spawnSync('/bin/sh', ['-n', '-c', buildLinkDevContainerStateCommand({ ...linkOptions, homeFolder: '/home/o\'brien', keepExistingFolders })], { encoding: 'utf8' });
			assert.deepStrictEqual({ status: result.status, stderr: result.stderr }, { status: 0, stderr: '' });
		}
	});

	test('parses link progress for telemetry', () => {
		const output = ['volume', 'stateFolder', 'statePath', 'stateLink', 'home', 'mountinfo', 'folders'].map(step => `vscode-state:step:${step}`).concat([
			'vscode-state:folder:restored',
			'vscode-state:folder:moved',
			'vscode-state:folder:moved',
			'vscode-state:folder:created',
			'vscode-state:folder:existing',
			'vscode-state:folder:other',
			'vscode-state:skip:symlink',
			'vscode-state:skip:mounted',
			'vscode-state:skip:mounted',
			'vscode-state:skip:running',
			'vscode-state:skip:untrusted',
			'vscode-state:skip:/home/node',
			'vscode-state:step:/home/node',
			'unrelated output',
		]).join('\r\n');
		assert.deepStrictEqual([
			parseLinkDevContainerStateOutput(output),
			parseLinkDevContainerStateOutput('vscode-state:step:volume\nvscode-state:step:home\nvscode-state:noHome\n'),
			parseLinkDevContainerStateOutput(''),
		], [
			{ step: 'folders', homeFound: true, restoredFolders: 1, movedFolders: 2, createdFolders: 1, existingFolders: 1, skippedFolders: 6, skipReasons: 'mounted,running,symlink,unknown,untrusted' },
			{ step: 'home', homeFound: false, restoredFolders: 0, movedFolders: 0, createdFolders: 0, existingFolders: 0, skippedFolders: 0, skipReasons: '' },
			{ step: undefined, homeFound: true, restoredFolders: 0, movedFolders: 0, createdFolders: 0, existingFolders: 0, skippedFolders: 0, skipReasons: '' },
		]);
	});

	test('parses skipped links, capabilities and the state folder owner only as fixed values', () => {
		const folders = { restoredFolders: 0, movedFolders: 0, createdFolders: 0, existingFolders: 0, skippedFolders: 0, skipReasons: '' };
		assert.deepStrictEqual([
			parseLinkDevContainerStateOutput('vscode-state:step:capabilities\nvscode-state:uid:root\nvscode-state:capEff:00000000a80425f2\nvscode-state:missing:CAP_CHOWN\nvscode-state:missing:CAP_FOWNER\nvscode-state:skipped:missingCapabilities\n'),
			parseLinkDevContainerStateOutput('vscode-state:uid:other\nvscode-state:capEff:0\nvscode-state:stateOwner:user\nvscode-state:volumeOwner:root\nvscode-state:step:stateFolder\n'),
			parseLinkDevContainerStateOutput('vscode-state:uid:/home/node\nvscode-state:capEff:/home\nvscode-state:missing:/etc\nvscode-state:stateOwner:node\nvscode-state:volumeOwner:/workspaces\nvscode-state:skipped:/home/node\n'),
		], [
			{ step: 'capabilities', homeFound: true, skipped: 'missingCapabilities', missingCapabilities: ['CAP_CHOWN', 'CAP_FOWNER'], scriptUser: 'root', capChown: false, capDacOverride: true, capDacReadSearch: false, capFowner: false, ...folders },
			{ step: 'stateFolder', homeFound: true, scriptUser: 'other', capChown: false, capDacOverride: false, capDacReadSearch: false, capFowner: false, stateOwner: 'user', volumeOwner: 'root', ...folders },
			{ step: undefined, homeFound: true, ...folders },
		]);
		assert.strictEqual(getDevContainerStateLinkSkippedMessage(parseLinkDevContainerStateOutput('vscode-state:missing:CAP_CHOWN\nvscode-state:skipped:missingCapabilities\n')), 'root lacks capabilities it needs for the container user\'s folders (CAP_CHOWN), e.g., because of cap_drop');
		assert.strictEqual(getDevContainerStateLinkSkippedMessage(parseLinkDevContainerStateOutput('vscode-state:step:home\nvscode-state:missing:CAP_DAC_OVERRIDE\nvscode-state:missing:CAP_DAC_READ_SEARCH\nvscode-state:skipped:missingCapabilities\n')), 'root lacks capabilities it needs to enter the home folder (CAP_DAC_OVERRIDE or CAP_DAC_READ_SEARCH), e.g., because of cap_drop');
		assert.strictEqual(getDevContainerStateLinkSkippedMessage(parseLinkDevContainerStateOutput('vscode-state:step:folders\nvscode-state:missing:CAP_FOWNER\nvscode-state:skipped:missingCapabilities\n')), 'root lacks capabilities it needs to copy the container user\'s folders to the volume (CAP_FOWNER), e.g., because of cap_drop');
		assert.strictEqual(getDevContainerStateLinkSkippedMessage(parseLinkDevContainerStateOutput('vscode-state:step:stateFolder\nvscode-state:skipped:untrustedState\n')), 'another user can change the state folder or the volume\'s root folder');
		assert.deepStrictEqual(parseLinkDevContainerStateOutput('vscode-state:step:volume\nvscode-state:skipped:readOnlyVolume\n'), { step: 'volume', homeFound: true, skipped: 'readOnlyVolume', ...folders });
		assert.strictEqual(getDevContainerStateLinkSkippedMessage(parseLinkDevContainerStateOutput('vscode-state:step:volume\nvscode-state:skipped:readOnlyVolume\n')), 'the volume is read-only');
		assert.strictEqual(getDevContainerStateLinkSkippedMessage(parseLinkDevContainerStateOutput('vscode-state:step:stateFolder\nvscode-state:stateOwner:user\nvscode-state:skipped:stateNotRootOwned\n')), 'the volume\'s .vscode-state folder, or the container user\'s folder in it, is not owned by root, e.g., after a lifecycle command ran `chown -R` on the volume. To keep its state, give it and its contents back to root if you trust them, or remove it to start fresh');
	});

	test('reads security settings from docker inspect as fixed values', () => {
		assert.deepStrictEqual([
			getDevContainerSecurityOptions({ CapDrop: null, Privileged: false, UsernsMode: '', ReadonlyRootfs: false, Runtime: 'runc' }),
			getDevContainerSecurityOptions({ CapDrop: ['NET_RAW', 'cap_chown'], Privileged: true, UsernsMode: 'host', ReadonlyRootfs: true, Runtime: 'io.containerd.runsc.v1' }),
			getDevContainerSecurityOptions({ CapDrop: ['ALL'], Runtime: 'sysbox-runc' }),
			getDevContainerSecurityOptions({ CapDrop: ['NET_RAW'], Runtime: 'oci' }),
			getDevContainerSecurityOptions({ Runtime: '/opt/custom/runtime' }),
			getDevContainerSecurityOptions(null),
		], [
			{ capDropChown: false, privileged: false, usernsMode: false, readonlyRootfs: false, runtime: 'runc' },
			{ capDropChown: true, privileged: true, usernsMode: true, readonlyRootfs: true, runtime: 'gvisor' },
			{ capDropChown: true, runtime: 'sysbox' },
			{ capDropChown: false, runtime: 'oci' },
			{ runtime: 'other' },
			{},
		]);
	});

	test('removes command lines, CLI logs, ids and the container user from error messages', () => {
		const stateVolume = `vscode-state-my-project-${'v'.repeat(12)}`;
		const containerId = 'a'.repeat(64);
		assert.deepStrictEqual([
			sanitizeDevContainerStateErrorMessage([
				`Command in container failed: set -eu\nhome='/home/node'\nvolume=${stateVolume}`,
				`Persisting ~/.copilot in /workspaces/.vscode-state/.copilot\nmkdir: cannot create directory '/home/node/.cache': Permission denied\nunable to find user node: no matching entries in passwd file\nnodes and Node.js`,
				'Cannot link user state (exit 1): Not persisting ~/.config: it is already mounted',
			], { homeFolder: '/home/node/', user: 'node' }),
			sanitizeDevContainerStateErrorMessage([
				undefined,
				`[12 ms] Start: Run: docker run -e API_SECRET=1 ${containerId}\n\x1b[31mError: Command failed: /usr/bin/docker volume create --label a=b ${stateVolume}\x1b[0m\n  Error response from daemon: container ${containerId.substring(0, 12)} not found in ${stateVolume}  \n\n`,
			]),
			sanitizeDevContainerStateErrorMessage(['Cannot read the Dev Container user (exit 1): unable to find user root in /root/.profile'], { homeFolder: '/root', user: 'root' }),
			sanitizeDevContainerStateErrorMessage(['', '[1 ms] Start: Run: docker ps']),
			sanitizeDevContainerStateErrorMessage(['Command failed: test customer-secret-value = expected', 'Command failed: C:\\docker\\docker.exe exec abc', 'Command failed: docker secret-value']),
		], [
			`Command in container failed: set <args>\nmkdir: cannot create directory '~/.cache': Permission denied\nunable to find user <user>: no matching entries in passwd file\nnodes and Node.js\nCannot link user state (exit 1):`,
			`Error: Command failed: docker volume <args>\nError response from daemon: container <id> not found in vscode-state-<name>`,
			'Cannot read the Dev Container user (exit 1): unable to find user root in ~/.profile',
			undefined,
			'Command failed: test <args>\nCommand failed: docker.exe exec <args>\nCommand failed: docker <args>',
		]);
	});

	test('removes values from error messages that the telemetry service does not redact', () => {
		const sanitize = (message: string) => sanitizeDevContainerStateErrorMessage([message]);
		assert.deepStrictEqual({
			commandPathWithSpace: sanitize('Command failed: C:\\Users\\John Doe\\bin\\docker.exe run --sig-proxy=false alpine'),
			userCommand: sanitize('Command failed: /home/jdoe/bin/acme-init.sh --region eu'),
			configPath: sanitize('Dev container config (C:\\Users\\jdoe\\Acme Merger Plan (2)\\.devcontainer\\devcontainer.json) not found.'),
			configPathWithCode: sanitize('Dev container config (/workspaces/Acme Plan/.devcontainer/devcontainer.json) not found. (ENOENT)'),
			twoPaths: sanitize('Mounting (/home/jdoe/Acme Plan) at (/workspaces/Acme Plan) failed.'),
			nestedParentheses: sanitize('Dev container config (/workspaces/Acme Plan (Review (2))/.devcontainer/devcontainer.json) not found.'),
			unmatchedClosing: sanitize('Dev container config (/workspaces/Acme) Merger Plan/.devcontainer/devcontainer.json) not found. (ENOENT)'),
			unmatchedOpening: sanitize('Dev container config (/workspaces/Acme (Merger Plan/.devcontainer/devcontainer.json) not found. (ENOENT)'),
			reversedParentheses: sanitize('Dev container config (/workspaces/Acme) Merger (Plan/.devcontainer/devcontainer.json) not found. (ENOENT)'),
			reversedParenthesesLastFolder: sanitize('Workspace folder (/workspaces/Acme) Merger (Plan) not found.'),
			reversedParenthesesUppercaseLastFolder: sanitize('Workspace folder (/workspaces/Acme) Merger (PLAN) not found.'),
			hostName: sanitize('getaddrinfo ENOTFOUND registry.acme-corp.internal'),
			address: sanitize('connect ECONNREFUSED 10.1.2.3:443'),
			dockerHost: sanitize('dial tcp 10.1.2.3:2376: connect: connection refused'),
		}, {
			commandPathWithSpace: 'Command failed: <command> <args>',
			userCommand: 'Command failed: <command> <args>',
			configPath: 'Dev container config (<path>) not found.',
			configPathWithCode: 'Dev container config (<path>) not found. (ENOENT)',
			twoPaths: 'Mounting (<path>) at (<path>) failed.',
			nestedParentheses: 'Dev container config (<path>) not found.',
			unmatchedClosing: 'Dev container config (<path>) not found. (ENOENT)',
			unmatchedOpening: 'Dev container config (<path>)',
			reversedParentheses: 'Dev container config (<path>) not found. (ENOENT)',
			reversedParenthesesLastFolder: 'Workspace folder (<path>) not found.',
			reversedParenthesesUppercaseLastFolder: 'Workspace folder (<path>) not found.',
			hostName: 'getaddrinfo ENOTFOUND <address>',
			address: 'connect ECONNREFUSED <address>',
			dockerHost: 'dial tcp <address>: connect: connection refused',
		});
	});

	test('keeps the start and end of long error messages', () => {
		const message = sanitizeDevContainerStateErrorMessage([`start ${'x'.repeat(2000)} end`]);
		assert.deepStrictEqual({ length: message?.length, start: message?.startsWith('start x'), end: message?.endsWith('x end'), elided: message?.includes('\n…\n') }, { length: 1000, start: true, end: true, elided: true });
	});

	test('classifies devcontainer up error causes the failed command does not identify', () => {
		const setup = 'An error occurred setting up the container.';
		const build = { description: 'An error occurred building the image.', message: 'Command failed: docker buildx build .' };
		const compose = { description: 'An error occurred starting Docker Compose up.', message: 'Command failed: docker compose up -d' };
		const run = { description: setup, message: 'Command failed: docker run image' };
		const cases: [Parameters<typeof getDevContainerUpErrorCause>, DevContainerUpErrorCause][] = [
			[[{ description: setup, message: 'Command failed: docker run -a STDOUT --mount type=volume,src=s,dst=/workspaces image' }, '[2 ms] docker: Error response from daemon: Duplicate mount point: /workspaces.'], 'duplicateMount'],
			[[undefined, '\x1b[31mCannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\x1b[0m'], 'daemon'],
			[[undefined, 'request returned 500 Internal Server Error for API route and version http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.47/containers/json, check if the server supports the requested API version'], 'daemon'],
			[[{ description: 'The postStartCommand in the devcontainer.json failed.' }, 'Error response from daemon: invalid mount config'], 'lifecycle'],
			[[{ description: '`setup` of initializeCommand from devcontainer.json failed.' }], 'lifecycle'],
			[[{ description: 'Dev container config (/home/me/project/.devcontainer/devcontainer.json) not found.' }], 'config'],
			[[{ description: setup, message: 'Failed to download package for ghcr.io/devcontainers/features/node' }], 'feature'],
			[[{ description: 'An error occurred building the image.', message: 'Command failed: docker buildx build --load -f /tmp/Dockerfile-with-features .' }, '#9 12.34 ERROR: Feature "Node.js (via nvm), yarn and pnpm" (ghcr.io/devcontainers/features/node) failed to install! Look at the documentation at https://github.com/devcontainers/features/tree/main/src/node for help troubleshooting this error.'], 'feature'],
			[[run, 'Error response from daemon: invalid mount config for type "volume": invalid mount path'], 'volume'],
			[[run, 'Error response from daemon: invalid mount config for type "bind": bind source path does not exist: /home/me/.ssh'], 'mount'],
			[[build, '#5 ERROR: failed to copy: write /var/lib/docker/tmp/layer: no space left on device'], 'disk'],
			[[build, 'ERROR: failed to solve: process "/bin/sh -c npm ci" did not complete successfully: exit code: 137'], 'memory'],
			// The credential helper fails before the registry is contacted.
			[[build, 'ERROR: failed to solve: mcr.microsoft.com/devcontainers/base:ubuntu: failed to resolve source metadata for mcr.microsoft.com/devcontainers/base:ubuntu: error getting credentials - err: exec: "docker-credential-desktop.exe": executable file not found in $PATH, out: ``'], 'credentials'],
			[[build, 'ERROR: failed to solve: node:20: failed to resolve source metadata for docker.io/library/node:20: failed to authorize: failed to fetch anonymous token: Get "https://auth.docker.io/token": dial tcp: lookup auth.docker.io: no such host'], 'network'],
			[[run, 'Unable to find image \'acme/app:latest\' locally\ndocker: Error response from daemon: pull access denied for acme/app, repository does not exist or may require \'docker login\': denied: requested access to the resource is denied.'], 'registry'],
			[[run, 'docker: Error response from daemon: Head "https://ghcr.io/v2/acme/app/manifests/latest": unauthorized.'], 'registry'],
			[[run, 'docker: Error response from daemon: failed to create task for container: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: exec: "/bin/sh": exec format error: unknown.'], 'platform'],
			[[build, 'ERROR: failed to solve: acme/app:latest: failed to resolve source metadata for docker.io/acme/app:latest: no match for platform in manifest: not found'], 'platform'],
			[[run, 'docker: Error response from daemon: no matching manifest for linux/arm64/v8 in the manifest list entries.'], 'platform'],
			[[run, 'docker: Error response from daemon: image with reference acme/app:latest was found but its platform (linux/amd64) does not match the specified platform (linux/arm64).'], 'platform'],
			[[run, 'docker: Error response from daemon: failed to create task for container: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: error during container init: error running hook #0: error running hook: exit status 1, stdout: , stderr: Auto-detected mode as \'legacy\'\nnvidia-container-cli: initialization error: WSL environment detected but no adapters were found: unknown.'], 'gpu'],
			[[compose, 'Error response from daemon: driver failed programming external connectivity on endpoint app-1: Bind for 0.0.0.0:3000 failed: port is already allocated'], 'port'],
			[[run, 'docker: Error response from daemon: Conflict. The container name "/app" is already in use by container "0123456789ab". You have to remove (or rename) that container to be able to reuse that name.'], 'nameConflict'],
			[[run, 'docker: Error response from daemon: failed to create task for container: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: unable to apply cgroup configuration: unknown.'], 'runtime'],
			[[{ description: 'The expected container does not exist.' }], 'noContainer'],
			[[build, 'ERROR: failed to solve: process "/bin/sh -c exit 1" did not complete successfully: exit code: 1'], 'build'],
			[[compose, 'service "app" exited with code 1'], 'compose'],
			[[run, 'docker: Error response from daemon: unknown error.'], 'other'],
			[[undefined, 'Error: unexpected end of parent stream'], 'noResult'],
			// Command lines and their start and stop logs are not classified.
			[[{ description: setup, message: 'Command failed: docker create --mount type=volume,src=no such volume,dst=/data image' }, '[3 ms] Start: Run: docker run -l "Duplicate mount point" image\n[4 ms] Stop (1 ms): Run: docker run -l "Duplicate mount point" image'], 'other'],
			[[build, 'Running Dev Containers CLI:   up --workspace-folder /home/me/invalid mount/project\nERROR: failed to solve: process "/bin/sh -c exit 1" did not complete successfully: exit code: 1'], 'build'],
			// Errors that aren't fatal are not classified.
			[[build, '[5 ms] Error fetching image details: getaddrinfo ENOTFOUND registry.example.com\n[6 ms] [httpOci] Failed to query for \'ghcr.io\' credential from \'docker-credential-desktop\': Error: error getting credentials\nERROR: failed to solve: process "/bin/sh -c exit 1" did not complete successfully: exit code: 1'], 'build'],
		];
		assert.deepStrictEqual(cases.map(([args]) => getDevContainerUpErrorCause(...args)), cases.map(([, cause]) => cause));
	});

	test('classifies devcontainer up configuration errors', () => {
		const cases: [Parameters<typeof getDevContainerUpConfigErrorCause>[0], DevContainerUpConfigErrorCause | undefined][] = [
			[{ description: 'Dev container config (/home/me/project/.devcontainer/devcontainer.json) not found.' }, 'configNotFound'],
			[{ description: 'Dev container config (/home/me/project/.devcontainer/devcontainer.json) is missing one of "image", "dockerFile" or "dockerComposeFile" properties.' }, 'configInvalid'],
			[{ description: 'Dev container config (/home/me/project/.devcontainer/devcontainer.json) must contain a JSON object literal.' }, 'configInvalid'],
			[{ description: 'No dev container config and no workspace found.' }, 'noConfig'],
			[{ description: 'A Dev Container using Docker Compose requires a workspace folder.' }, 'composeNoWorkspace'],
			[{ description: 'Dockerfile (/home/me/project/.devcontainer/Dockerfile) not found.' }, 'dockerfileNotFound'],
			[{ description: 'Service \'app\' configured in devcontainer.json not found in Docker Compose configuration.' }, 'serviceNotFound'],
			[{ description: 'An error occurred retrieving the Docker Compose configuration.', message: 'Command failed: docker compose -f /home/me/project/docker-compose.yml config' }, 'composeConfig'],
			[{ description: 'No image information specified in devcontainer.json.' }, 'noImage'],
			[{ description: '--platform or --push require BuildKit enabled.' }, 'buildKit'],
			[{ description: 'Failed to read/parse secrets' }, 'secrets'],
			[{ message: '\'${localEnv:}\' in devcontainer.json can not be resolved because no environment variable name is given.' }, 'envVarName'],
			// Lifecycle errors take precedence.
			[{ description: 'The postCreateCommand in the devcontainer.json failed.', message: 'Dockerfile (/home/me/project/Dockerfile) not found.' }, undefined],
			[{ description: 'An error occurred building the image.' }, undefined],
			[undefined, undefined],
		];
		assert.deepStrictEqual(cases.map(([result]) => getDevContainerUpConfigErrorCause(result)), cases.map(([, cause]) => cause));
		assert.deepStrictEqual(cases.map(([result]) => getDevContainerUpErrorCause(result) === 'config'), cases.map(([, cause]) => !!cause));
	});
});
