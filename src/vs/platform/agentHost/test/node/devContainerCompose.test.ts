/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { getDevContainerComposeProjectName } from '../../node/devContainerCompose.js';

suite('Dev Container Compose project', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	let workspaceFolder: string;
	let configPath: string;

	setup(async () => {
		workspaceFolder = await mkdtemp(join(tmpdir(), 'vscode-dev-container-compose-test-'));
		configPath = join(workspaceFolder, '.devcontainer', 'devcontainer.json');
		await mkdir(join(workspaceFolder, '.devcontainer'));
	});

	teardown(async () => {
		await rm(workspaceFolder, { recursive: true, force: true });
	});

	test('prefers COMPOSE_PROJECT_NAME from the environment and then the workspace .env', async () => {
		const readConfig = async () => 'name: configured\nservices: {}\n';
		const fromEnvironment = await getDevContainerComposeProjectName(workspaceFolder, configPath, 'compose.yml', { COMPOSE_PROJECT_NAME: 'My.Env-Project_1' }, readConfig);
		await writeFile(join(workspaceFolder, '.env'), 'COMPOSE_PROJECT_NAME= Dot.Env \r\n');
		const fromEnvFile = await getDevContainerComposeProjectName(workspaceFolder, configPath, 'compose.yml', { COMPOSE_PROJECT_NAME: '.' }, readConfig);
		await writeFile(join(workspaceFolder, '.env'), 'OTHER=value\n');
		const fromConfig = await getDevContainerComposeProjectName(workspaceFolder, configPath, 'compose.yml', {}, readConfig);
		assert.deepStrictEqual([fromEnvironment, fromEnvFile, fromConfig], ['myenv-project_1', 'dotenv', 'configured']);
	});

	test('defaults to the folder of the first Compose file unless a Compose file names the project', async () => {
		const reads: [readonly string[], string | undefined][] = [];
		const get = (dockerComposeFile: string | string[], config: string) => getDevContainerComposeProjectName(workspaceFolder, configPath, dockerComposeFile, {}, async (files, envFile) => {
			reads.push([files, envFile]);
			return config;
		});
		const devcontainerFile = join(workspaceFolder, '.devcontainer', 'compose.yml');
		await writeFile(devcontainerFile, 'services:\n  app:\n    image: image\n');
		// Compose names the project after the folder of the first file when no file names it.
		const defaultName = await get(['compose.yml'], 'name: devcontainer\nservices: {}\n');
		await writeFile(join(workspaceFolder, '.devcontainer', 'compose.override.yml'), 'name: devcontainer\n');
		const configuredName = await get(['compose.yml', 'compose.override.yml'], 'name: devcontainer\nservices: {}\n');
		const otherFolder = await get('../Compose.Files/compose.yml', 'services: {}\n');
		await writeFile(join(workspaceFolder, '.env'), 'OTHER=value\n');
		await writeFile(join(workspaceFolder, 'docker-compose.yml'), 'services:\n  app:\n    image: image\n');
		const implicit = await get([], 'services: {}\n');
		const workspaceName = basename(workspaceFolder).toLowerCase();
		assert.deepStrictEqual({ defaultName, configuredName, otherFolder, implicit, reads }, {
			defaultName: `${workspaceName}_devcontainer`,
			configuredName: 'devcontainer',
			otherFolder: 'composefiles',
			implicit: workspaceName,
			reads: [
				[[devcontainerFile], undefined],
				[[devcontainerFile, join(workspaceFolder, '.devcontainer', 'compose.override.yml')], undefined],
				[[join(workspaceFolder, 'Compose.Files', 'compose.yml')], undefined],
				// Like the CLI, only implicit Compose files get the workspace .env.
				[[join(workspaceFolder, 'docker-compose.yml')], join(workspaceFolder, '.env')],
			],
		});
	});

	test('finds a Compose file that names the project with a JSON document, a quoted key or a block scalar', async () => {
		const get = (dockerComposeFile: string) => getDevContainerComposeProjectName(workspaceFolder, configPath, dockerComposeFile, {}, async () => 'name: devcontainer\nservices: {}\n');
		await writeFile(join(workspaceFolder, '.devcontainer', 'compose.json'), '{\n  "name": "devcontainer",\n  "services": { "app": { "image": "image", "name": "other" } }\n}\n');
		await writeFile(join(workspaceFolder, '.devcontainer', 'quoted.yml'), '"name": devcontainer\nservices:\n  app:\n    image: image\n');
		await writeFile(join(workspaceFolder, '.devcontainer', 'folded.yml'), 'name: >-\r\n\r\n  devcontainer\r\nservices:\r\n  app:\r\n    image: image\r\n');
		await writeFile(join(workspaceFolder, '.devcontainer', 'nextLine.yml'), 'name:\n  devcontainer\nservices: {}\n');
		// Like the CLI, ignores files it cannot parse.
		await writeFile(join(workspaceFolder, '.devcontainer', 'invalid.yml'), '"name": devcontainer\nservices: {\n');
		await writeFile(join(workspaceFolder, '.devcontainer', 'tagged.yml'), 'x-common: &common\n  image: image\nname: devcontainer\nservices:\n  app:\n    <<: *common\n    ports: !reset []\n');
		// Not tags.
		await writeFile(join(workspaceFolder, '.devcontainer', 'untagged.yml'), '# Reset example: ports: !reset []\nname: devcontainer\nservices:\n  app:\n    command: ["sh", "-c", "[ ! -f /x ] && echo note: !important"]\n    entrypoint: |\n      ! false\n    labels:\n      note: !!str value\n');
		await writeFile(join(workspaceFolder, '.devcontainer', 'nested.yml'), 'services:\n  app:\n    "name": devcontainer\n');
		const defaultName = `${basename(workspaceFolder).toLowerCase()}_devcontainer`;
		assert.deepStrictEqual({
			json: await get('compose.json'),
			quoted: await get('quoted.yml'),
			folded: await get('folded.yml'),
			nextLine: await get('nextLine.yml'),
			invalid: await get('invalid.yml'),
			tagged: await get('tagged.yml'),
			untagged: await get('untagged.yml'),
			nested: await get('nested.yml'),
		}, {
			json: 'devcontainer',
			quoted: 'devcontainer',
			folded: 'devcontainer',
			nextLine: 'devcontainer',
			invalid: defaultName,
			tagged: defaultName,
			untagged: 'devcontainer',
			nested: defaultName,
		});
	});
});
