/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { before, test } from 'node:test';
import { ContainerClient } from '@azure/storage-blob';
import { load } from 'js-yaml';
import { createStagingBlob } from '../../azure-pipelines/common/publish.ts';

type YamlObject = { [key: string]: YamlNode };
type YamlNode = string | number | boolean | null | YamlNode[] | YamlObject;

const parameter = 'VSCODE_PRIVILEGED_CONNECTIONS';
const publishingConditions = `eq(parameters.${parameter}, true), eq(parameters.VSCODE_PUBLISH, true)`;
const cdnTemplates = [
	'common/agent-sdk-produce.yml',
	'common/dictation-runtime-produce.yml',
	'linux/steps/product-build-linux-compile.yml',
	'product-quality-checks.yml',
	'web/product-build-web.yml',
];
const files = new Map<string, YamlNode>();

before(async () => {
	const root = new URL('../../azure-pipelines/', import.meta.url);
	for (const file of (await readdir(root, { recursive: true })).map(file => file.replaceAll('\\', '/')).filter(file => file.endsWith('.yml')).sort()) {
		files.set(file, load(await readFile(new URL(file, root), 'utf8')) as YamlNode);
	}
});

function visit(node: YamlNode, callback: (node: YamlObject, conditions: string[]) => void, conditions: string[] = []): void {
	if (Array.isArray(node)) {
		node.forEach(child => visit(child, callback, conditions));
	} else if (node && typeof node === 'object') {
		callback(node, conditions);
		for (const [key, child] of Object.entries(node)) {
			visit(child, callback, key.startsWith('${{ if ') ? [...conditions, key] : conditions);
		}
	}
}

function templatePath(file: string, node: YamlObject): string | undefined {
	const reference = typeof node.template === 'string' ? /^(?<path>.+)@self$/.exec(node.template)?.groups?.path : undefined;
	return reference?.startsWith('build/azure-pipelines/') ? reference.slice('build/azure-pipelines/'.length) : reference && posix.join(posix.dirname(file), reference);
}

test('artifact waiters authenticate the background process, not the local attach client', () => {
	const launches: string[] = [];
	const attachments: string[] = [];
	for (const [file, document] of files) {
		visit(document, step => {
			const command = step.script ?? step.pwsh ?? step.powershell;
			if (typeof command !== 'string' || !command.includes('deemon ') || !command.includes('waitForArtifacts.ts')) {
				return;
			}
			const attach = command.includes('--attach');
			const token = (step.env as YamlObject | undefined)?.SYSTEM_ACCESSTOKEN;
			assert.equal(token, attach ? undefined : '$(System.AccessToken)', `${file}: ${step.displayName}`);
			const commands = attach ? attachments : launches;
			commands.push(`${file}: ${command.split(' -- ')[1]}`);
		});
	}
	assert.ok(launches.length > 0);
	assert.deepStrictEqual(attachments, launches);
});

test('build installs, native packaging and runtime downloads only receive the required feed credentials', () => {
	const violations: string[] = [];
	for (const [file, document] of files) {
		visit(document, step => {
			const command = step.script ?? step.pwsh ?? step.powershell;
			if (typeof command !== 'string') {
				return;
			}
			const install = step.workingDirectory === 'build' && command.includes('pnpm install');
			const playwright = command.includes('playwright-install');
			const packaging = /gulp "?vscode-(?:reh-|symbols-|(?:win32|linux|darwin)-.*-min-ci)/.test(command);
			const env = step.env as YamlObject | undefined;
			if ((install || playwright || packaging || command.includes('pnpm run electron ')) && env?.GITHUB_TOKEN) {
				violations.push(`${file}: ${step.displayName} receives GITHUB_TOKEN`);
			}
			if ((install || playwright || step.displayName === 'Build server (web)') && env?.AZURE_DEVOPS_EXT_PAT) {
				violations.push(`${file}: ${step.displayName} always receives AZURE_DEVOPS_EXT_PAT`);
			}
		});
	}
	assert.deepStrictEqual(violations, []);
});

test('GitHub workflows keep the job token out of build-only and script-free installs, Playwright downloads and telemetry extraction', async () => {
	const root = new URL('../../../.github/workflows/', import.meta.url);
	const violations = new Set<string>();
	for (const file of await readdir(root)) {
		if (!/\.ya?ml$/.test(file)) {
			continue;
		}
		const workflow = load(await readFile(new URL(file, root), 'utf8')) as YamlNode;
		visit(workflow, step => {
			const env = step.env as YamlObject | undefined;
			if (typeof step.run !== 'string' || !env?.GITHUB_TOKEN) {
				return;
			}
			const install = step.run.includes('pnpm install') && (step['working-directory'] === 'build'
				// pnpm itself never reads the token, only the install scripts of the packages do
				|| step.run.includes('--ignore-scripts'));
			if (install || step.run.includes('playwright-install') || env.DOWNLOAD_SCRIPT === 'playwright-install' || step.run.includes('extract-telemetry.ts')) {
				violations.add(`${file}: ${step.name}`);
			}
		});
	}
	assert.deepStrictEqual([...violations], []);
});

test('the CLI and Copilot shim download their sysroot with the GitHub token but run Cargo without it', () => {
	const downloads: YamlNode[] = [];
	for (const [file, document] of files) {
		visit(document, step => {
			const command = step.script ?? step.bash ?? step.pwsh ?? step.powershell;
			const cargo = typeof command === 'string' && command.includes('cargo ');
			const compileEnv = step.VSCODE_CLI_ENV ?? step.COPILOT_SHIM_ENV ?? (cargo ? step.env : undefined);
			if (compileEnv) {
				// Include conditional mappings and the environment forwarded by the caller.
				visit(compileEnv, env => assert.equal(env.GITHUB_TOKEN, undefined, `${file}: Cargo receives GITHUB_TOKEN`));
			}
			if (file === 'cli/cli-compile.yml' && typeof command === 'string' && command.includes('getVSCodeSysroot')) {
				downloads.push((step.env as YamlObject).GITHUB_TOKEN);
			}
		});
	}
	assert.deepStrictEqual(downloads, ['$(github-token-code-oss)']);
});

test('only the artifact publisher receives staging storage access, not scheduled or manual releases', () => {
	const consumers: Record<string, YamlNode> = {};
	for (const [file, document] of files) {
		visit(document, step => {
			const env = step.env as YamlObject | undefined;
			if (env?.PUBLISH_AUTH_TOKENS || env?.COSMOSDB_ACCESS_TOKEN) {
				consumers[`${file}: ${step.displayName}`] = env.PUBLISH_AUTH_TOKENS ?? env.COSMOSDB_ACCESS_TOKEN;
			}
		});
	}
	assert.deepStrictEqual(consumers, {
		'product-publish.yml: Process artifacts': '$(PUBLISH_AUTH_TOKENS)',
		'product-publish.yml: Release build': '$(COSMOSDB_ACCESS_TOKEN)',
		'product-release.yml: Release build': '$(COSMOSDB_ACCESS_TOKEN)',
	});
});

test('ESRP gets read access only to the blob staged for each release', () => {
	const container = new ContainerClient('https://example.blob.core.windows.net/staging');
	const key = {
		signedObjectId: 'object',
		signedTenantId: 'tenant',
		signedStartsOn: new Date('2026-01-01T00:00:00Z'),
		signedExpiresOn: new Date('2026-01-01T04:00:00Z'),
		signedService: 'b',
		signedVersion: '2023-11-03',
		value: Buffer.alloc(32).toString('base64'),
	};
	const { client, readUrl } = createStagingBlob(container, key);
	const url = new URL(readUrl);
	const other = new URL(createStagingBlob(container, key).readUrl);
	assert.deepStrictEqual({
		blob: url.origin + url.pathname,
		resource: url.searchParams.get('sr'),
		permissions: url.searchParams.get('sp'),
		startsOn: url.searchParams.get('st'),
		expiresOn: url.searchParams.get('se'),
	}, {
		blob: client.url,
		resource: 'b',
		permissions: 'r',
		startsOn: '2026-01-01T00:00:00Z',
		expiresOn: '2026-01-01T04:00:00Z',
	});
	assert.notEqual(url.searchParams.get('sig'), other.searchParams.get('sig'));
});

test('only builds of main and release/* branches get the privileged service connections', () => {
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
			const template = templatePath(file, node);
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

test('product builds pass the publish decision through every template leading to a CDN upload', () => {
	function checkTemplate(file: string): boolean {
		let needsPublish = cdnTemplates.includes(file);
		visit(files.get(file)!, node => {
			const template = templatePath(file, node);
			const parameters = node.parameters as YamlObject | undefined;
			// CI jobs reuse the compile templates without producing the assets that need the CDN.
			if (!template || !files.has(template) || parameters?.VSCODE_BUILD_PRODUCT_ASSETS === false || !checkTemplate(template)) {
				return;
			}
			const expected = file === 'product-build.yml' ? '${{ variables.VSCODE_PUBLISH }}' : '${{ parameters.VSCODE_PUBLISH }}';
			assert.equal(parameters?.VSCODE_PUBLISH, expected, `${file} -> ${template}`);
			needsPublish = true;
		});
		return needsPublish;
	}
	assert.ok(checkTemplate('product-build.yml'));
	assert.ok(checkTemplate('product-build-template.yml'));
});

test('non-publishing builds omit the CDN service connections and upload tokens', () => {
	const connections: string[] = [];
	const tokens: string[] = [];
	for (const file of cdnTemplates) {
		visit(files.get(file)!, (node, conditions) => {
			if (node.template === '../../copilot/upload-sourcemaps-steps.yml@self') {
				assert.ok(conditions.includes(`\${{ if and(eq(parameters.VSCODE_ARCH, 'x64'), ne(parameters.VSCODE_CIBUILD, true), ${publishingConditions}) }}`), file);
				connections.push(file);
			} else if (node.task === 'AzureCLI@2') {
				assert.ok(conditions.includes(`\${{ if and(${publishingConditions}) }}`), file);
				const inputs = node.inputs as YamlObject;
				assert.equal(inputs.azureSubscription, 'vscode', file);
				assert.equal(inputs.addSpnToEnvironment, true, file);
				assert.equal(node.condition, 'and(succeeded(), eq(lower(variables[\'VSCODE_PUBLISH\']), \'true\'))', file);
				connections.push(file);
			} else if (node.AZURE_ID_TOKEN) {
				assert.ok(conditions.includes(`\${{ if and(${publishingConditions}) }}`), file);
				assert.equal(node.AZURE_ID_TOKEN, '$(AZURE_ID_TOKEN)', file);
				tokens.push(file);
			}
		});
	}
	assert.deepStrictEqual(connections, cdnTemplates);
	// Each producer has a Windows and a Unix invocation.
	assert.deepStrictEqual(tokens, ['common/agent-sdk-produce.yml', 'common/agent-sdk-produce.yml', 'common/dictation-runtime-produce.yml', 'common/dictation-runtime-produce.yml']);
});

test('web and mobile jobs only retain checkout credentials for release branch publishing', () => {
	const document = files.get('web/product-build-web.yml') as { jobs: { steps: YamlObject[] }[] };
	const steps = document.jobs[0].steps;
	const release = 'startsWith(variables[\'Build.SourceBranch\'], \'refs/heads/release/\')';
	const checkout = steps.find(step => step.template === '../common/checkout.yml@self');
	const distro = steps.find(step => step.template === '../distro/download-distro.yml@self');
	const check = steps.flatMap(step => (step[`\${{ if and(${publishingConditions}) }}`] as YamlObject[] | undefined) ?? [])
		.find(step => step.template === '../common/check-distro-commit.yml@self');

	assert.deepStrictEqual({
		persistCredentials: (checkout?.parameters as YamlObject | undefined)?.persistCredentials,
		captureBranchHead: (distro?.parameters as YamlObject | undefined)?.captureBranchHead,
		clearCheckoutCredentials: (check?.parameters as YamlObject | undefined)?.clearCheckoutCredentials,
	}, {
		persistCredentials: `\${{ and(${publishingConditions}, ${release}) }}`,
		captureBranchHead: `\${{ and(${publishingConditions}) }}`,
		clearCheckoutCredentials: `\${{ ${release} }}`,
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
