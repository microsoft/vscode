/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFile } from 'fs/promises';
import { isEqual } from '../../../base/common/extpath.js';
import { basename, dirname, join, resolve } from '../../../base/common/path.js';
import { isLinux } from '../../../base/common/platform.js';
import { parse as parseYaml, YamlNode, YamlParseError } from '../../../base/common/yaml.js';
import { discoverComposeFiles } from './devContainerSandbox.js';

export const composeProjectLabel = 'com.docker.compose.project';
export const composeServiceLabel = 'com.docker.compose.service';

/**
 * Computes a Dev Container's Compose project name like @devcontainers/cli, which runs with the workspace folder as its
 * current folder. The CLI reuses the container with the project and service labels, even one without the id labels.
 * @param readConfig Returns the output of `docker compose config` for the Compose files and env file.
 */
export async function getDevContainerComposeProjectName(workspaceFolder: string, configPath: string, dockerComposeFile: string | readonly string[], environment: NodeJS.ProcessEnv, readConfig: (files: readonly string[], envFile: string | undefined) => Promise<string>): Promise<string> {
	const environmentName = toComposeProjectName(environment.COMPOSE_PROJECT_NAME ?? '');
	if (environmentName) {
		return environmentName;
	}
	const envFile = join(workspaceFolder, '.env');
	const env = await readOptionalFile(envFile);
	const envFileName = toComposeProjectName(/^COMPOSE_PROJECT_NAME=(.+)$/m.exec(env ?? '')?.[1].trim() ?? '');
	if (envFileName) {
		return envFileName;
	}
	const implicitFiles = Array.isArray(dockerComposeFile) && !dockerComposeFile.length;
	const files = implicitFiles ? await discoverComposeFiles(workspaceFolder, environment) : (typeof dockerComposeFile === 'string' ? [dockerComposeFile] : dockerComposeFile).map(file => resolve(dirname(configPath), file));
	const name = getComposeName(await readConfig(files, implicitFiles && env !== undefined ? envFile : undefined));
	// 'devcontainer' may be Compose's default name from the folder of the first Compose file instead of a configured one.
	if (name && (name !== 'devcontainer' || await hasComposeName(files))) {
		return toComposeProjectName(name);
	}
	const workingFolder = dirname(files[0]);
	return toComposeProjectName(isEqual(workingFolder, join(workspaceFolder, '.devcontainer'), !isLinux) ? `${basename(workspaceFolder)}_devcontainer` : basename(workingFolder));
}

function toComposeProjectName(name: string): string {
	return name.toLowerCase().replace(/[^-_a-z0-9]/g, '');
}

/** Reads the top-level name of a Compose file or configuration. */
function getComposeName(source: string): string | undefined {
	// Avoids parsing the whole document when it has a top-level `name:` line, since the parser lacks, e.g., anchors and
	// tags. Includes the indented lines that continue it, e.g., of a block scalar.
	const line = /^name:[^\r\n]*(?:\r?\n(?:[ \t][^\r\n]*)?)*/m.exec(source)?.[0];
	const errors: YamlParseError[] = [];
	const node = parseYaml(line ?? source, errors);
	if (line === undefined && errors.length) {
		// Like the CLI, ignore documents it cannot parse.
		return undefined;
	}
	const value = node?.type === 'map' ? node.properties.find(property => property.key.value === 'name')?.value : undefined;
	return value?.type === 'scalar' && value.value ? value.value : undefined;
}

/**
 * Whether the node has a local tag, e.g., Compose's `!reset` and `!override`, which js-yaml rejects. The parser reads a
 * tag as the start of a plain scalar, which cannot start with `!` otherwise, and still returns the nodes it parsed when
 * it reports errors, e.g., for anchors.
 */
function hasLocalYamlTag(node: YamlNode | undefined): boolean {
	switch (node?.type) {
		case 'scalar': return node.format === 'none' && /^!\w/.test(node.value);
		case 'map': return node.properties.some(property => hasLocalYamlTag(property.key) || hasLocalYamlTag(property.value));
		case 'sequence': return node.items.some(hasLocalYamlTag);
		default: return false;
	}
}

async function hasComposeName(files: readonly string[]): Promise<boolean> {
	for (const file of files) {
		let source: string;
		try {
			source = await readFile(file, 'utf8');
		} catch {
			// Like the CLI, ignore files it cannot read.
			continue;
		}
		// The CLI ignores files that js-yaml fails to parse, e.g., with local tags.
		if (!hasLocalYamlTag(parseYaml(source)) && getComposeName(source)) {
			return true;
		}
	}
	return false;
}

async function readOptionalFile(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, 'utf8');
	} catch (error) {
		if (['ENOENT', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
			return undefined;
		}
		throw error;
	}
}
