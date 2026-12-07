/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { test } from 'node:test';
import { load } from 'js-yaml';

type YamlObject = { [key: string]: YamlNode };
type YamlNode = string | number | boolean | null | YamlNode[] | YamlObject;

const parameter = 'VSCODE_PRIVILEGED_CONNECTIONS';

test('only builds of main and release/* branches get the privileged service connections', async () => {
	const root = new URL('../../azure-pipelines/', import.meta.url);
	const files = new Map<string, YamlNode>();
	for (const file of (await readdir(root, { recursive: true })).map(file => file.replaceAll('\\', '/')).filter(file => file.endsWith('.yml')).sort()) {
		files.set(file, load(await readFile(new URL(file, root), 'utf8')) as YamlNode);
	}
	const visit = (node: YamlNode, callback: (node: YamlObject) => void): void => {
		if (Array.isArray(node)) {
			node.forEach(child => visit(child, callback));
		} else if (node && typeof node === 'object') {
			callback(node);
			Object.values(node).forEach(child => visit(child, callback));
		}
	};

	// A template that declares the parameter without a default fails every caller that doesn't pass it at queue time.
	const violations: string[] = [];
	const declaring = new Set<string>();
	const variables = new Map<string, YamlNode>();
	for (const [file, document] of files) {
		const declaration = (document as { parameters?: YamlObject[] } | null)?.parameters?.find(declaration => declaration.name === parameter);
		if (declaration) {
			declaring.add(file);
			if (declaration.default !== undefined) {
				violations.push(`${file}: default ${declaration.default}`);
			}
		}
		visit(document, node => {
			if (node.name === parameter && node.value !== undefined) {
				if (variables.has(file)) {
					violations.push(`${file}: defines ${parameter} more than once`);
				}
				variables.set(file, node.value);
			}
		});
	}

	for (const [file, document] of files) {
		visit(document, node => {
			const reference = typeof node.template === 'string' ? /^(?<path>.+)@self$/.exec(node.template)?.groups?.path : undefined;
			const template = reference?.startsWith('build/azure-pipelines/') ? reference.slice('build/azure-pipelines/'.length) : reference && posix.join(posix.dirname(file), reference);
			if (!template || !declaring.has(template)) {
				return;
			}
			const value = (node.parameters as YamlObject | null | undefined)?.[parameter];
			if (value !== false
				&& !(value === `\${{ parameters.${parameter} }}` && declaring.has(file))
				&& !(value === `\${{ variables.${parameter} }}` && variables.has(file))) {
				violations.push(`${file} -> ${template}: ${value === undefined ? 'missing' : value}`);
			}
		});
	}

	// These templates can't drop their only job when the switch is off, because the stage would be empty, so every stage
	// running one must require the switch itself, directly or through a variable defined in the same file.
	const stageGated = ['darwin/product-build-darwin-universal.yml', 'win32/sdl-scan-win32.yml'];
	for (const [file, document] of files) {
		const definitions = new Map<string, string>();
		visit(document, node => {
			if (typeof node.name === 'string' && typeof node.value === 'string') {
				definitions.set(node.name, node.value);
			}
		});
		const requiresSwitch = (condition: string) => condition.includes(parameter)
			|| [...condition.matchAll(/variables(?:\['(?<bracket>\w+)'\]|\.(?<dot>\w+))/g)].some(match => definitions.get(match.groups?.bracket ?? match.groups?.dot ?? '')?.includes(parameter));
		const checkStages = (node: YamlNode, conditions: string[]): void => {
			if (Array.isArray(node)) {
				node.forEach(child => checkStages(child, conditions));
			} else if (node && typeof node === 'object') {
				if (typeof node.stage === 'string') {
					const jobs = JSON.stringify(node.jobs ?? []);
					for (const template of stageGated.filter(template => jobs.includes(`${template}@self`))) {
						if (!conditions.some(requiresSwitch)) {
							violations.push(`${file}: stage ${node.stage} runs ${template} without ${parameter}`);
						}
					}
					return;
				}
				for (const [key, value] of Object.entries(node)) {
					const condition = /^\$\{\{ if (?<condition>.+) \}\}$/.exec(key)?.groups?.condition;
					checkStages(value, condition ? [...conditions, condition] : conditions);
				}
			}
		};
		checkStages(document, []);
	}

	const branches = '${{ or(eq(variables[\'Build.SourceBranch\'], \'refs/heads/main\'), startsWith(variables[\'Build.SourceBranch\'], \'refs/heads/release/\')) }}';
	assert.deepStrictEqual({ violations, variables: Object.fromEntries(variables) }, {
		violations: [],
		variables: {
			'product-build-TSA.yml': branches,
			'product-build.yml': branches,
		},
	});
});

test('the Windows package step gets the job access token only when it signs', async () => {
	const document = load(await readFile(new URL('../../azure-pipelines/win32/steps/product-build-win32-package.yml', import.meta.url), 'utf8')) as { steps: YamlObject[] };
	const step = document.steps.find(step => String(step.powershell).includes('win32/package.ts'));

	// Unsigned packaging imports e() from publish.ts, so importing it mustn't need the token
	const env = { ...process.env };
	delete env.SYSTEM_ACCESSTOKEN;
	const publish = new URL('../../azure-pipelines/common/publish.ts', import.meta.url).href;
	const output = execFileSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(publish)}); console.log('imported');`], { encoding: 'utf8', env });

	assert.deepStrictEqual({ env: step?.env, output: output.trim() }, {
		env: {
			BUILT_CLIENT: 'true',
			BUILT_SERVER: 'true',
			BUILT_WEB: 'true',
			CodeSigningFolderPath: '$(Agent.BuildDirectory)/VSCode-win32-$(VSCODE_ARCH),$(Agent.BuildDirectory)/vscode-server-win32-$(VSCODE_ARCH),$(Agent.BuildDirectory)/vscode-server-win32-$(VSCODE_ARCH)-web',
			[`\${{ if eq(parameters.${parameter}, true) }}`]: {
				SYSTEM_ACCESSTOKEN: '$(System.AccessToken)',
				VSCODE_SIGN: 'true',
			},
		},
		output: 'imported',
	});
});

test('Linux packaging only exposes credentials to steps that use them', async () => {
	const document = load(await readFile(new URL('../../azure-pipelines/linux/steps/product-build-linux-package.yml', import.meta.url), 'utf8')) as { steps: YamlObject[] };
	const archive = document.steps.find(step => step.displayName === 'Archive client');
	assert.ok(archive);

	const registryConditions: string[][] = [];
	const visit = (node: YamlNode, conditions: string[]): void => {
		if (Array.isArray(node)) {
			node.forEach(child => visit(child, conditions));
		} else if (node && typeof node === 'object') {
			if (node.task === 'Docker@1') {
				registryConditions.push(conditions);
			}
			for (const [key, value] of Object.entries(node)) {
				visit(value, key.startsWith('${{ if ') ? [...conditions, key] : conditions);
			}
		}
	};
	visit(document.steps, []);

	assert.deepStrictEqual({ archiveEnv: archive.env, registryConditions }, {
		archiveEnv: undefined,
		registryConditions: [[
			'${{ if eq(parameters.VSCODE_ARCH, \'x64\') }}',
			'${{ if eq(parameters.VSCODE_BUILD_LINUX_SNAP, true) }}',
		]],
	});
});
