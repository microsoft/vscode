/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { suite, test } from 'node:test';
import { load } from 'js-yaml';
import { detectChanges } from '../../../.github/actions/detect-changes/detect.ts';

const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
const coreTestOutputs = ['unit-tests', 'browser-integration', 'product-tests'];

/** The outputs of the changes that only Compile & Hygiene reads. */
const onlyCompileAndHygiene = {
	'cli': 'false',
	'dependencies': 'false',
	'copilot-shim': 'false',
	'copilot': 'false',
	'unit-tests': 'false',
	'browser-integration': 'false',
	'product-tests': 'false',
	'component-fixtures': 'false',
	'monaco-editor': 'false',
	'telemetry': 'false',
};

interface IWorkflowJob {
	readonly name?: string;
	readonly needs?: string | readonly string[];
	readonly if?: string;
	readonly uses?: string;
	readonly 'runs-on'?: string | readonly string[];
	readonly with?: Record<string, unknown>;
	readonly env?: Record<string, unknown>;
	readonly outputs?: Record<string, string>;
	readonly steps?: readonly { readonly id?: string; readonly name?: string; readonly 'continue-on-error'?: boolean; readonly env?: Record<string, string> }[];
}

/** A job of a reusable test workflow, and the job of pr.yml that calls the workflow. */
interface ITestJob {
	readonly caller: IWorkflowJob;
	readonly job: IWorkflowJob;
}

/** Matches the reusable workflows that the test jobs of pr.yml call. */
const testWorkflow = /^\.\/\.github\/workflows\/(?<file>pr-(linux|darwin|win32)-test\.yml|pr-linux-cli-test\.yml)$/;

/**
 * Returns the jobs of the reusable test workflows that pr.yml calls, by the names of their checks, such as
 * "Windows / Electron-Unit (electron)".
 */
function testJobs(): Map<string, ITestJob> {
	const result = new Map<string, ITestJob>();
	for (const caller of Object.values(loadWorkflow().jobs)) {
		const workflow = testWorkflow.exec(caller.uses ?? '')?.groups?.file;
		for (const job of workflow ? Object.values(loadWorkflow(workflow).jobs) : []) {
			result.set(`${caller.name} / ${job.name}`, { caller, job });
		}
	}
	return result;
}

/** Returns a value of a job of a reusable workflow, or, when it is an input of the workflow, the value that the calling job passes. */
function resolveInput({ caller }: ITestJob, value: unknown): unknown {
	const input = /^\$\{\{ inputs\.(?<input>\w+) \}\}$/.exec(String(value))?.groups?.input;
	return input === undefined ? value : caller.with?.[input];
}

/**
 * Returns the change detection output that a test job reads to skip when the changes cannot affect it: the calling job
 * passes the condition to the input that the `if:` of the job reads.
 */
function skipOutput(test: ITestJob): string | undefined {
	const condition = resolveInput(test, test.job.if);
	return typeof condition === 'string' ? /needs\.changes\.outputs\.(?<output>[\w-]+) == 'true'/.exec(condition)?.groups?.output : undefined;
}

async function detect(files: readonly { filename: string; previous_filename?: string; status?: string; patch?: string }[], expectedCount = files.length, failure?: Error, mergeGroup?: { readonly base_ref: string; readonly head_sha: string }) {
	const outputs: Record<string, string> = {};
	await detectChanges({
		paginate: async (_method, parameters) => {
			assert.ok(!mergeGroup, 'a merge group lists the files of a comparison');
			assert.equal(parameters.per_page, 100);
			if (failure) {
				throw failure;
			}
			return files;
		},
		rest: {
			pulls: { listFiles: {} },
			repos: {
				compareCommitsWithBasehead: async parameters => {
					assert.equal(parameters.basehead, `main...${mergeGroup?.head_sha}`);
					if (failure) {
						throw failure;
					}
					return { data: { files } };
				},
			},
		},
	}, {
		repo: { owner: 'microsoft', repo: 'vscode' },
		issue: { number: 1 },
		payload: mergeGroup ? { merge_group: mergeGroup } : { pull_request: { changed_files: expectedCount } },
	}, {
		info: () => { },
		warning: () => { },
		setOutput: (name, value) => outputs[name] = value,
	});
	return outputs;
}

async function detectCoreTests(...filenames: string[]): Promise<string[]> {
	const outputs = await detect(filenames.map(filename => ({ filename })));
	return coreTestOutputs.map(output => outputs[output]);
}

function loadWorkflow(file = 'pr.yml'): { readonly jobs: Record<string, IWorkflowJob> } {
	return load(readFileSync(path.join(repositoryRoot, '.github/workflows', file), 'utf8')) as { readonly jobs: Record<string, IWorkflowJob> };
}

/** Names of the built-in extensions whose files the core tests import or read by repository path. */
function extensionsReadByCoreTests(): Map<string, string> {
	const extensionsRoot = path.join(repositoryRoot, 'extensions');
	const reference = /(?:from\s+['"](?<relative>(?:\.\.\/)+)|['"`])extensions\/(?<name>[a-z0-9-]+)\/(?<rest>[^'"`\s]+)/g;
	// git grep narrows thousands of test files down to the few that mention an extension path.
	const candidates = execFileSync('git', ['grep', '-l', '-E', 'extensions/[a-z0-9-]+/', '--', 'src/**/test/**', 'test/unit/**'], { cwd: repositoryRoot, encoding: 'utf8' })
		.split('\n')
		.filter(file => /\.(ts|js|mjs)$/.test(file));
	const result = new Map<string, string>();
	for (const candidate of candidates) {
		const file = path.join(repositoryRoot, candidate);
		for (const match of readFileSync(file, 'utf8').matchAll(reference)) {
			const { relative, name, rest } = match.groups!;
			const extensionPath = relative !== undefined
				? path.resolve(path.dirname(file), `${relative}extensions/${name}`)
				: path.join(extensionsRoot, name);
			// Skips imports such as `../../extensions/common/...` that resolve into the core sources.
			if (extensionPath !== path.join(extensionsRoot, name) || !existsSync(extensionPath)) {
				continue;
			}
			// Template literals name a file only at runtime.
			if (rest.includes('${') || existsSync(path.join(extensionPath, rest))) {
				result.set(name, candidate);
			}
		}
	}
	return result;
}

suite('Detect Changes', () => {
	test('core test jobs run unless every change is one they cannot read', async () => {
		const cases: [string, string[]][] = [
			['src/vs/base/common/async.ts', ['true', 'true', 'true']],
			['src/vs/workbench/contrib/chat/README.md', ['true', 'true', 'true']],
			['test/smoke/README.md', ['true', 'true', 'true']],
			['README.md', ['false', 'false', 'false']],
			['.github/skills/unit-tests/SKILL.md', ['false', 'false', 'false']],
			['cli/src/commands/tunnels.rs', ['false', 'false', 'false']],
			['copilot_shim/src/main.rs', ['false', 'false', 'false']],
			['extensions/copilot/src/extension/extension.ts', ['false', 'false', 'true']],
			['extensions/git/src/repository.ts', ['false', 'true', 'true']],
			['extensions/markdown-language-features/test-workspace/a.md', ['false', 'true', 'true']],
			['extensions/theme-defaults/themes/dark_modern.json', ['true', 'true', 'true']],
			['extensions/typescript-basics/syntaxes/TypeScript.tmLanguage.json', ['true', 'true', 'true']],
			['extensions/package.json', ['true', 'true', 'true']],
			['.github/workflows/pr.yml', ['true', 'true', 'true']],
			['.github/workflows/pr-linux-test.yml', ['true', 'true', 'true']],
			['.github/actions/detect-changes/detect.ts', ['true', 'true', 'true']],
			['build/gulpfile.ts', ['true', 'true', 'true']],
			['build/azure-pipelines/product-build.yml', ['false', 'false', 'false']],
			['build/azure-pipelines/win32/steps/product-build-win32-test.yml', ['false', 'false', 'false']],
			['build/azure-pipelines/linux/setup-env.sh', ['true', 'true', 'true']],
			['build/azure-pipelines/common/computeBuiltInDepsCacheKey.ts', ['true', 'true', 'true']],
			['.vscode/settings.json', ['false', 'false', 'false']],
			['.vscode/extensions/vscode-selfhost-test-provider/src/extension.ts', ['false', 'false', 'false']],
			['.vscode/extensions/vscode-pr-pinger/package.json', ['false', 'false', 'false']],
			['extensions/vscode-api-tests/testWorkspace/.vscode/settings.json', ['false', 'true', 'true']],
			['eslint.config.js', ['false', 'false', 'false']],
			['.eslint-plugin-local/code-no-any-casts.ts', ['false', 'false', 'false']],
			['test/sanity/src/cli.test.ts', ['false', 'false', 'false']],
			['.github/rulesets/main-merge-queue.json', ['false', 'false', 'false']],
			['test/smoke/src/main.ts', ['true', 'true', 'true']],
			['package.json', ['true', 'true', 'true']],
		];
		const results: [string, string[]][] = [];
		for (const [filename] of cases) {
			results.push([filename, await detectCoreTests(filename)]);
		}
		assert.deepStrictEqual(results, cases);
	});

	test('every changed path must be one the tests cannot read', async () => {
		assert.deepStrictEqual([
			await detectCoreTests('extensions/copilot/package.json', 'README.md', 'cli/Cargo.toml'),
			await detectCoreTests('extensions/copilot/package.json', 'extensions/git/package.json'),
			await detectCoreTests('extensions/copilot/package.json', 'src/vs/base/common/async.ts'),
			await detectCoreTests('build/azure-pipelines/product-build.yml', 'README.md'),
			await detectCoreTests('build/azure-pipelines/product-build.yml', 'build/azure-pipelines/win32/exec.ps1'),
		], [
			['false', 'false', 'true'],
			['false', 'true', 'true'],
			['true', 'true', 'true'],
			['false', 'false', 'false'],
			['true', 'true', 'true'],
		]);
	});

	test('a change to the Azure Pipelines definitions runs only Compile & Hygiene, whose build script tests read them', async () => {
		const outputs = await detect([
			{ filename: 'build/azure-pipelines/product-build.yml' },
			{ filename: 'build/azure-pipelines/darwin/steps/product-build-darwin-test.yml' },
		]);
		const { jobs } = loadWorkflow();
		assert.deepStrictEqual({
			outputs,
			// The jobs that the outputs do not skip. The calling jobs of the test workflows always run, while the jobs
			// of the workflows skip (see the test of the "<OS> / <job>" checks below).
			unskippableJobs: Object.entries(jobs)
				.filter(([, job]) => !testWorkflow.test(job.uses ?? '') && !/needs\.changes\.outputs\.[\w-]+ == 'true'/.test(job.if ?? ''))
				.map(([id]) => id),
		}, {
			outputs: {
				'cli': 'false',
				'dependencies': 'false',
				'copilot-shim': 'false',
				'copilot': 'false',
				'unit-tests': 'false',
				'browser-integration': 'false',
				'product-tests': 'false',
				'component-fixtures': 'false',
				'monaco-editor': 'false',
				'telemetry': 'false',
			},
			// Cancel Run only runs when Compile & Hygiene fails.
			unskippableJobs: ['changes', 'compile', 'cancel-run', 'pr-gate'],
		});
	});

	test('a change to the workspace configuration, the ESLint configuration or the sanity tests runs only Compile & Hygiene, and the Copilot checks lint with the ESLint configuration', async () => {
		assert.deepStrictEqual({
			workspaceConfiguration: await detect([
				{ filename: '.vscode/settings.json' },
				{ filename: '.vscode/launch.json' },
				{ filename: '.vscode/tasks.json' },
				{ filename: '.vscode/extensions/vscode-selfhost-test-provider/src/extension.ts' },
				{ filename: '.vscode/extensions/vscode-pr-pinger/package.json' },
			]),
			eslintConfiguration: await detect([
				{ filename: 'eslint.config.js' },
				{ filename: '.eslint-ignore' },
				{ filename: '.eslint-allowed-javascript-files' },
				{ filename: '.eslint-allowed-bracket-notation-files' },
				{ filename: '.eslint-plugin-local/code-no-any-casts.ts' },
			]),
			sanityTests: await detect([
				{ filename: 'test/sanity/src/cli.test.ts' },
				{ filename: 'test/sanity/package.json' },
			]),
		}, {
			workspaceConfiguration: onlyCompileAndHygiene,
			eslintConfiguration: { ...onlyCompileAndHygiene, 'copilot': 'true' },
			sanityTests: onlyCompileAndHygiene,
		});
	});

	test('a change that only updates the distro commit in package.json runs only Compile & Hygiene', async () => {
		// The line of package.json that `npm run update-distro` rewrites, so that the test fails when its format changes.
		const distroLine = readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8').split('\n').find(line => line.includes('"distro"'));
		const packageJsonChange = (...changedLines: string[]) => ({
			filename: 'package.json',
			status: 'modified',
			patch: ['@@ -1,7 +1,7 @@', ' {', '   "name": "code-oss-dev",', ...changedLines, '   "author": {'].join('\n'),
		});
		const distroUpdate = packageJsonChange(`-${distroLine}`, `+  "distro": "${'0'.repeat(40)}",`);
		const everyCheck = { ...onlyCompileAndHygiene, 'cli': 'true', 'dependencies': 'true', 'copilot': 'true', 'unit-tests': 'true', 'browser-integration': 'true', 'product-tests': 'true', 'component-fixtures': 'true', 'monaco-editor': 'true', 'telemetry': 'true' };
		assert.deepStrictEqual({
			distroUpdate: await detect([distroUpdate]),
			withAzurePipelinesDefinition: await detect([distroUpdate, { filename: 'build/azure-pipelines/product-build.yml' }]),
			withSources: await detect([distroUpdate, { filename: 'src/vs/base/common/async.ts' }]),
			withOtherField: await detect([packageJsonChange(`-${distroLine}`, '-  "version": "1.0.0",', `+  "distro": "${'0'.repeat(40)}",`, '+  "version": "1.1.0",')]),
			// GitHub omits the patch of large diffs.
			withoutPatch: await detect([{ filename: 'package.json', status: 'modified' }]),
		}, {
			distroUpdate: onlyCompileAndHygiene,
			withAzurePipelinesDefinition: onlyCompileAndHygiene,
			withSources: { ...everyCheck, 'cli': 'false', 'dependencies': 'false', 'copilot': 'false' },
			withOtherField: everyCheck,
			withoutPatch: everyCheck,
		});
	});

	test('Dependency Release Age runs for changes to a lockfile, the pnpm configuration or the root package.json', async () => {
		const dependencies = async (...filenames: string[]) => (await detect(filenames.map(filename => ({ filename })))).dependencies;
		assert.deepStrictEqual(await Promise.all([
			dependencies('pnpm-lock.yaml'),
			dependencies('remote/pnpm-lock.yaml'),
			dependencies('build/agent-sdk/agents/claude/package-lock.json'),
			dependencies('cli/Cargo.lock'),
			dependencies('build/pnpm-workspace.yaml'),
			dependencies('remote/.pnpmfile.mjs'),
			dependencies('build/.npmrc'),
			dependencies('cli/.cargo/config.toml'),
			dependencies('package.json'),
			dependencies('extensions/git/package.json'),
			dependencies('src/vs/base/common/async.ts'),
		]), ['true', 'true', 'true', 'true', 'true', 'true', 'true', 'true', 'true', 'false', 'false']);
	});

	test('both sides of a rename participate in selection', async () => {
		const outputs = await detect([{ filename: 'docs/async.md', previous_filename: 'src/vs/base/common/async.ts' }]);
		assert.deepStrictEqual(coreTestOutputs.map(output => outputs[output]), ['true', 'true', 'true']);
	});

	test('failed, incomplete and empty changed-file lookups run the core tests', async () => {
		const [failed, incomplete, empty] = await Promise.all([
			detect([], 0, new Error('lookup unavailable')),
			detect([], 1),
			detect([]),
		]);
		for (const outputs of [failed, incomplete]) {
			assert.ok(Object.values(outputs).every(value => value === 'true'), JSON.stringify(outputs));
		}
		assert.deepStrictEqual(coreTestOutputs.map(output => empty[output]), ['true', 'true', 'true']);
	});

	test('in the merge queue, the checks compare the merge group with where it forks from the base branch, and all run when GitHub lists only part of its files', async () => {
		const mergeGroup = { base_ref: 'refs/heads/main', head_sha: 'h'.repeat(40) };
		const [documentation, sources, truncated] = await Promise.all([
			detect([{ filename: 'README.md' }], undefined, undefined, mergeGroup),
			detect([{ filename: 'src/vs/base/common/async.ts' }], undefined, undefined, mergeGroup),
			// GitHub lists at most 300 files of a comparison.
			detect(Array.from({ length: 300 }, (_, i) => ({ filename: `docs/${i}.md` })), undefined, undefined, mergeGroup),
		]);
		assert.deepStrictEqual({
			documentation: coreTestOutputs.map(output => documentation[output]),
			sources: coreTestOutputs.map(output => sources[output]),
			truncated: Object.values(truncated).every(value => value === 'true'),
		}, {
			documentation: ['false', 'false', 'false'],
			sources: ['true', 'true', 'true'],
			truncated: true,
		});
	});

	test('component fixtures skip documentation but retain test inputs and run when changes are uncertain', async () => {
		const cases: [string[], string][] = [
			[['README.md', '.github/skills/unit-tests/SKILL.md'], 'false'],
			[['cli/README.md', '.vscode/settings.json', 'eslint.config.js'], 'false'],
			[['src/vs/workbench/contrib/chat/README.md'], 'true'],
			[['test/componentFixtures/blocks-ci-screenshots.md'], 'true'],
			[['extensions/markdown-language-features/test-workspace/a.md'], 'true'],
			[['README.md', 'src/vs/base/browser/ui/button/button.ts'], 'true'],
			[['src/vs/workbench/test/browser/componentFixtures/button.fixture.ts'], 'true'],
			[['extensions/theme-defaults/themes/dark_modern.json'], 'true'],
			[['build/rspack/rspack.serve-out.config.mts'], 'true'],
			[['test/componentFixtures/playwright/pnpm-lock.yaml'], 'true'],
			[['pnpm-lock.yaml'], 'true'],
			[['.github/workflows/component-fixtures.yml'], 'true'],
			[['.github/actions/detect-changes/detect.ts'], 'true'],
			[['new-file-type.xyz'], 'true'],
		];
		const results: [string[], string][] = [];
		for (const [filenames] of cases) {
			results.push([filenames, (await detect(filenames.map(filename => ({ filename }))))['component-fixtures']]);
		}
		const mergeGroup = { base_ref: 'refs/heads/main', head_sha: 'h'.repeat(40) };
		assert.deepStrictEqual({
			results,
			renamedInput: (await detect([{ filename: 'docs/input.md', previous_filename: 'test/componentFixtures/input.md' }]))['component-fixtures'],
			renamedDocumentation: (await detect([{ filename: 'test/componentFixtures/input.md', previous_filename: 'docs/input.md' }]))['component-fixtures'],
			failed: (await detect([], 0, new Error('lookup unavailable')))['component-fixtures'],
			incomplete: (await detect([{ filename: 'README.md' }], 2))['component-fixtures'],
			empty: (await detect([]))['component-fixtures'],
			mergeGroupDocumentation: (await detect([{ filename: 'README.md' }], undefined, undefined, mergeGroup))['component-fixtures'],
			truncatedMergeGroup: (await detect(Array.from({ length: 300 }, (_, i) => ({ filename: `docs/${i}.md` })), undefined, undefined, mergeGroup))['component-fixtures'],
		}, {
			results: cases,
			renamedInput: 'true',
			renamedDocumentation: 'true',
			failed: 'true',
			incomplete: 'true',
			empty: 'true',
			mergeGroupDocumentation: 'false',
			truncatedMergeGroup: 'true',
		});
	});

	test('the unit tests run for every built-in extension whose files the core tests read', async () => {
		const extensions = extensionsReadByCoreTests();
		assert.ok(extensions.has('theme-defaults'), 'the scan should find the component fixture themes');
		const skipped: string[] = [];
		for (const [name, reader] of extensions) {
			const [unitTests] = await detectCoreTests(`extensions/${name}/package.json`);
			if (unitTests !== 'true') {
				skipped.push(`extensions/${name}/ (read by ${reader})`);
			}
		}
		assert.deepStrictEqual(skipped, [], 'add these extensions to extensionsReadByUnitTests in .github/actions/detect-changes/detect.ts');
	});

	test('the action and the workflow pass on every output the detector sets', async () => {
		const outputs = Object.keys(await detect([{ filename: 'README.md' }])).sort();
		const action = load(readFileSync(path.join(repositoryRoot, '.github/actions/detect-changes/action.yml'), 'utf8')) as { readonly outputs: Record<string, unknown> };
		assert.deepStrictEqual(Object.keys(action.outputs).sort(), outputs);
		// The changes job also passes on the outputs of the Agent Host E2E change detection.
		const agentHostOutputs = ['agent-host-e2e', 'agent-host-test-profile', 'agent-host-test-profile-reason'];
		// And whether the pull request changes ripple, and whether ripple failed, for the Ripple job, and whether
		// the test jobs have planned files to run: unit tests (for the Browser ones, browser tests), node.js
		// integration tests and Agent Host E2E suites.
		const rippleOutputs = ['ripple-changed', 'ripple-failed', 'selected-unit-tests', 'selected-browser-unit-tests', 'selected-node-integration-tests', 'selected-agent-host-e2e'];
		// And the commit that a merge group forks from, for Compile & Hygiene.
		assert.deepStrictEqual(Object.keys(loadWorkflow().jobs.changes.outputs ?? {}).sort(), [...outputs, ...agentHostOutputs, ...rippleOutputs, 'merge-group-base'].sort());
	});

	test('the Ripple check runs for the pull requests that change ripple, and the planning never fails Detect Changes', () => {
		const { jobs } = loadWorkflow();
		assert.deepStrictEqual({
			outputs: [jobs.changes.outputs?.['ripple-changed'], jobs.changes.outputs?.['ripple-failed']],
			ripple: { name: jobs.ripple?.name, needs: jobs.ripple?.needs, if: jobs.ripple?.if },
			failingSteps: (jobs.changes.steps ?? []).filter(step => /ripple|plan/i.test(step.name ?? '') && step['continue-on-error'] !== true && step.id !== 'ripple').map(step => step.name),
		}, {
			outputs: ['${{ steps.ripple.outputs.changed }}', '${{ steps.ripple.outputs.failed }}'],
			ripple: { name: 'Ripple', needs: 'changes', if: `\${{ !cancelled() && needs.changes.outputs.ripple-changed == 'true' }}` },
			failingSteps: [],
		});
	});

	test('the test jobs run only the planned files, and skip when the plan of a working ripple selects none', () => {
		const { jobs } = loadWorkflow();
		const tests = testJobs();
		const skippedBy = (output: string) => [...tests].filter(([, test]) => skipOutput(test) === output).map(([check]) => check).sort();
		assert.deepStrictEqual({
			outputs: ['selected-unit-tests', 'selected-browser-unit-tests', 'selected-node-integration-tests', 'selected-agent-host-e2e'].map(output => jobs.changes.outputs?.[output]),
			skippableUnitTests: skippedBy('selected-unit-tests'),
			skippableBrowserUnitTests: skippedBy('selected-browser-unit-tests'),
			skippableNodeIntegrationTests: skippedBy('selected-node-integration-tests'),
			skippableAgentHostE2E: skippedBy('selected-agent-host-e2e'),
			planned: [...tests].filter(([, test]) => test.job.env?.TEST_SELECTION === 'true').map(([check]) => check).sort(),
		}, {
			outputs: [
				`\${{ steps.detect.outputs.unit-tests == 'true' && steps.ripple.outputs.selects-nothing != 'true' }}`,
				`\${{ steps.detect.outputs.unit-tests == 'true' && steps.ripple.outputs.selects-nothing != 'true' && steps.ripple.outputs.selects-no-browser-tests != 'true' }}`,
				`\${{ steps.detect.outputs.product-tests == 'true' && steps.ripple.outputs.selects-no-node-integration-tests != 'true' }}`,
				`\${{ steps.detect-agent-host-e2e.outputs.affected == 'true' && steps.ripple.outputs.selects-no-agent-host-e2e != 'true' }}`,
			],
			skippableUnitTests: ['Linux / Electron-Unit (electron)', 'Linux / Electron-Unit (node)', 'Windows / Electron-Unit (electron)', 'Windows / Electron-Unit (node)'].sort(),
			skippableBrowserUnitTests: ['Linux / Browser-Unit', 'Linux / Browser-Unit (WebKit)', 'Windows / Browser-Unit'].sort(),
			skippableNodeIntegrationTests: ['Linux / Electron (node.js)', 'Windows / Electron (node.js)'],
			skippableAgentHostE2E: ['Linux / Agent-Host-E2E', 'Windows / Agent-Host-E2E (shard 1/3)', 'Windows / Agent-Host-E2E (shard 2/3)', 'Windows / Agent-Host-E2E (shard 3/3)'],
			planned: [
				'Linux / Electron-Unit (electron)', 'Linux / Electron-Unit (node)', 'Linux / Browser-Unit', 'Linux / Browser-Unit (WebKit)', 'Linux / Electron (node.js)',
				'Linux / Agent-Host-E2E',
				'Windows / Electron-Unit (electron)', 'Windows / Electron-Unit (node)', 'Windows / Browser-Unit', 'Windows / Electron (node.js)',
				'Windows / Agent-Host-E2E (shard 1/3)', 'Windows / Agent-Host-E2E (shard 2/3)', 'Windows / Agent-Host-E2E (shard 3/3)',
			].sort(),
		});
	});

	test('the folders that Check ripple treats as not browser tests are the ones the browser runner excludes', () => {
		const runner = readFileSync(path.join(repositoryRoot, 'test/unit/browser/index.js'), 'utf8');
		const excludeGlob = /const excludeGlob = '(?<glob>[^']+)';/.exec(runner)?.groups!.glob;
		const folders = /^\*\*\/\{(?<folders>[^{}]+)\}\/\*\*\/\*\.test\.js$/.exec(excludeGlob ?? '')?.groups!.folders;
		assert.ok(folders, `unexpected excludeGlob in test/unit/browser/index.js: ${excludeGlob}`);
		const checkRipple = loadWorkflow().jobs.changes.steps?.find(step => step.id === 'ripple');
		assert.deepStrictEqual(checkRipple?.env?.BROWSER_EXCLUDED_FOLDERS, folders.split(',').join('|'));
	});

	test('the test jobs report "<OS> / <job>" checks, which skip only when the changes cannot affect them', () => {
		const { jobs } = loadWorkflow();
		const tests = testJobs();
		const declaredOutputs = Object.keys(jobs.changes.outputs ?? {});
		// The calling jobs always run, and the jobs of their reusable workflows skip (see the test jobs in pr.yml).
		const callsOn = (name: string) => ({ name, needs: 'changes', if: '${{ !cancelled() }}' });
		const skipsWhenUnaffected = (output: string) => `\${{ needs.changes.result != 'success' || needs.changes.outputs.${output} == 'true' }}`;
		// Pull requests to main skip them, as the merge queue runs them.
		const queueSkipsWhenUnaffected = (output: string) => `\${{ (github.event_name == 'merge_group' || github.base_ref != 'main') && (needs.changes.result != 'success' || needs.changes.outputs.${output} == 'true') }}`;
		assert.deepStrictEqual({
			callers: Object.fromEntries(Object.entries(jobs).filter(([, job]) => testWorkflow.test(job.uses ?? '')).map(([id, job]) => [id, { name: job.name, needs: job.needs, if: job.if }])),
			checks: Object.fromEntries([...tests].map(([check, test]) => [check, resolveInput(test, test.job.if)])),
			undeclaredOutputs: [...tests.values()].map(skipOutput).filter(output => !output || !declaredOutputs.includes(output)),
		}, {
			callers: {
				'linux-rust-tests': callsOn('Linux'),
				'linux-tests': callsOn('Linux'),
				'windows-tests': callsOn('Windows'),
			},
			checks: {
				'Linux / CLI': skipsWhenUnaffected('cli'),
				'Linux / Copilot Shim': skipsWhenUnaffected('copilot-shim'),
				'Linux / Electron-Unit (electron)': skipsWhenUnaffected('selected-unit-tests'),
				'Linux / Electron-Unit (node)': skipsWhenUnaffected('selected-unit-tests'),
				'Linux / Electron (node.js)': skipsWhenUnaffected('selected-node-integration-tests'),
				'Linux / Electron (extension host)': skipsWhenUnaffected('product-tests'),
				'Linux / Agent-Host-E2E': skipsWhenUnaffected('selected-agent-host-e2e'),
				'Linux / Electron-Smoke (shard 1/3)': skipsWhenUnaffected('product-tests'),
				'Linux / Electron-Smoke (shard 2/3)': skipsWhenUnaffected('product-tests'),
				'Linux / Electron-Smoke (shard 3/3)': skipsWhenUnaffected('product-tests'),
				'Linux / Browser-Unit': skipsWhenUnaffected('selected-browser-unit-tests'),
				// Only the merge queue runs it
				'Linux / Browser-Unit (WebKit)': `\${{ github.event_name == 'merge_group' && (needs.changes.result != 'success' || needs.changes.outputs.selected-browser-unit-tests == 'true') }}`,
				'Linux / Browser': skipsWhenUnaffected('browser-integration'),
				'Linux / Remote (integration)': skipsWhenUnaffected('product-tests'),
				'Linux / Remote (smoke)': skipsWhenUnaffected('product-tests'),
				// Pull requests to main run only the Windows unit tests.
				'Windows / Electron-Unit (electron)': skipsWhenUnaffected('selected-unit-tests'),
				'Windows / Electron-Unit (node)': skipsWhenUnaffected('selected-unit-tests'),
				'Windows / Electron (node.js)': queueSkipsWhenUnaffected('selected-node-integration-tests'),
				'Windows / Electron (extension host)': queueSkipsWhenUnaffected('product-tests'),
				'Windows / Agent-Host-E2E (shard 1/3)': queueSkipsWhenUnaffected('selected-agent-host-e2e'),
				'Windows / Agent-Host-E2E (shard 2/3)': queueSkipsWhenUnaffected('selected-agent-host-e2e'),
				'Windows / Agent-Host-E2E (shard 3/3)': queueSkipsWhenUnaffected('selected-agent-host-e2e'),
				'Windows / Electron-Smoke (shard 1/3)': queueSkipsWhenUnaffected('product-tests'),
				'Windows / Electron-Smoke (shard 2/3)': queueSkipsWhenUnaffected('product-tests'),
				'Windows / Electron-Smoke (shard 3/3)': queueSkipsWhenUnaffected('product-tests'),
				'Windows / Electron-Smoke (WSL)': queueSkipsWhenUnaffected('product-tests'),
				'Windows / Browser-Unit': skipsWhenUnaffected('selected-browser-unit-tests'),
				'Windows / Browser (integration)': queueSkipsWhenUnaffected('browser-integration'),
				'Windows / Browser (smoke)': queueSkipsWhenUnaffected('browser-integration'),
				'Windows / Remote (integration)': queueSkipsWhenUnaffected('product-tests'),
				'Windows / Remote (smoke, shard 1/2)': queueSkipsWhenUnaffected('product-tests'),
				'Windows / Remote (smoke, shard 2/2)': queueSkipsWhenUnaffected('product-tests'),
			},
			undeclaredOutputs: [],
		});
	});

	test('a job that the changes can skip has a name without expressions', () => {
		// GitHub neither expands the matrix of a skipped job nor evaluates the expressions in its name, so a skipped
		// "chat-lib - Test (${{ matrix.os }})" job would report under that name.
		const alwaysRun = ['${{ !cancelled() }}', '${{ always() }}'];
		const workflows = ['pr.yml', 'pr-linux-test.yml', 'pr-darwin-test.yml', 'pr-win32-test.yml', 'pr-linux-cli-test.yml'];
		assert.deepStrictEqual(workflows.flatMap(workflow => Object.entries(loadWorkflow(workflow).jobs)
			.filter(([, job]) => job.if !== undefined && !alwaysRun.includes(job.if) && job.name?.includes('${{'))
			.map(([id, job]) => `${workflow}: ${id}: ${job.name}`)), []);
	});

	test('compile, Monaco Editor and telemetry run after Detect Changes and appear first in the job group', () => {
		const { jobs } = loadWorkflow();
		const skipsWhenUnaffected = (output: string) => `\${{ !cancelled() && (needs.changes.result != 'success' || needs.changes.outputs.${output} == 'true') }}`;
		assert.deepStrictEqual(Object.entries(jobs).slice(0, 4).map(([id, job]) => ({
			id,
			name: job.name,
			needs: job.needs,
			if: job.if,
			uses: job.uses,
		})), [
			{ id: 'changes', name: 'Detect Changes', needs: undefined, if: undefined, uses: undefined },
			{ id: 'compile', name: 'Compile & Hygiene', needs: 'changes', if: '${{ !cancelled() }}', uses: undefined },
			{ id: 'monaco-editor', name: 'Monaco Editor', needs: 'changes', if: skipsWhenUnaffected('monaco-editor'), uses: undefined },
			{ id: 'telemetry', name: 'Telemetry', needs: 'changes', if: skipsWhenUnaffected('telemetry'), uses: undefined },
		]);
	});

	test('pull requests to main skip the Windows jobs other than the unit tests, which the merge queue runs, and the merge queue and pull requests to release branches run on dedicated runners', () => {
		const { jobs } = loadWorkflow();
		const runner = (os: string) => `\${{ (github.event_name == 'merge_group' || startsWith(github.base_ref, 'release/')) && 'vscode-large-runners-${os}-8-core-merge-queue' || 'vscode-large-runners-${os}-8-core' }}`;
		const runsOn = [
			...Object.values(jobs).map(job => job['runs-on']),
			...[...testJobs().values()].map(test => resolveInput(test, test.job['runs-on'])),
			...Object.values(loadWorkflow('component-fixtures.yml').jobs).map(job => job['runs-on']),
		].filter(value => value !== undefined);
		assert.deepStrictEqual({
			// Pull requests to release branches, which have no merge queue, run them. The Windows test jobs other than
			// the unit tests skip through their inputs (see the test of the "<OS> / <job>" checks above).
			skippedByPullRequestsToMain: Object.entries(jobs).filter(([, job]) => job.if?.includes(`(github.event_name == 'merge_group' || github.base_ref != 'main')`)).map(([id]) => id),
			// Windows / Electron-Smoke (WSL) runs on its 1ES pool.
			runners: [...new Set(runsOn.filter(value => typeof value === 'string'))].sort(),
		}, {
			skippedByPullRequestsToMain: ['copilot-windows-tests', 'chat-lib-windows-tests'],
			runners: [runner('ubuntu'), runner('windows')].sort(),
		});
	});

	test('PR Gate reports the result of every other job of the workflow', () => {
		const { jobs } = loadWorkflow();
		const gate = jobs['pr-gate'];
		const otherJobs = Object.keys(jobs).filter(id => id !== 'pr-gate');
		assert.deepStrictEqual({
			name: gate.name,
			if: gate.if,
			needs: [gate.needs ?? []].flat().sort(),
		}, {
			name: 'PR Gate',
			if: '${{ always() }}',
			needs: otherJobs.sort(),
		});
	});
});
