/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { suite, test } from 'node:test';
import { load } from 'js-yaml';

interface SanityJob {
	parameters: {
		name: string;
		args?: string;
		'${{ if eq(parameters.VSCODE_BUILD_LINUX_SNAP, false) }}'?: { args: string };
		'${{ if eq(parameters.VSCODE_BUILD_LINUX, false) }}'?: { args: string };
	};
}

interface ConditionalStage {
	[condition: string]: { stage: string; jobs: Record<string, SanityJob[]>[] }[] | string;
}

suite('Product sanity test selection', () => {
	test('native Linux selects the available Linux and Snap artifacts', () => {
		const condition = '${{ if or(eq(parameters.VSCODE_BUILD_LINUX, true), eq(parameters.VSCODE_BUILD_LINUX_SNAP, true)) }}';
		const names = [
			'cli-linux-x64',
			'desktop-linux-x64',
			'desktop-linux-deb-x64',
			'desktop-linux-rpm-x64',
			'desktop-linux-snap-x64',
			'server-linux-x64',
			'server-web-linux-x64',
		];
		for (const file of ['product-build.yml', 'product-build-template.yml']) {
			const pipeline = load(readFileSync(path.resolve(import.meta.dirname, '../../azure-pipelines', file), 'utf8')) as {
				stages?: ConditionalStage[];
				extends?: { parameters: { stages: ConditionalStage[] } };
			};
			const nativeJobs = (pipeline.stages ?? pipeline.extends!.parameters.stages)
				.flatMap(entry => Object.values(entry).flatMap(value => Array.isArray(value) ? value : []))
				.filter(stage => stage.stage === 'SanityTests')
				.flatMap(stage => stage.jobs)
				.flatMap(jobs => jobs[condition] ?? []);
			const nativeLinux = nativeJobs
				.find(job => job.parameters.name === 'ubuntu_native_x64');
			assert.ok(nativeLinux, `${file}: native Linux sanity must run for Linux or Snap builds`);

			const selected = [
				{ linuxBuilt: false, snapBuilt: false },
				{ linuxBuilt: true, snapBuilt: false },
				{ linuxBuilt: false, snapBuilt: true },
				{ linuxBuilt: true, snapBuilt: true },
			].map(({ linuxBuilt, snapBuilt }) => {
				if (!linuxBuilt && !snapBuilt) {
					return { linuxBuilt, snapBuilt, tests: [] };
				}
				const args = !snapBuilt
					? nativeLinux.parameters['${{ if eq(parameters.VSCODE_BUILD_LINUX_SNAP, false) }}']?.args
					: !linuxBuilt
						? nativeLinux.parameters['${{ if eq(parameters.VSCODE_BUILD_LINUX, false) }}']?.args
						: nativeLinux.parameters.args;
				if (!linuxBuilt || !snapBuilt) {
					assert.ok(args, `${file}: missing conditional sanity arguments`);
				}
				const match = args?.match(/^--grep "(?<pattern>[^"]+)"$/);
				assert.ok(!args || match, `Unexpected sanity arguments: ${args}`);
				const grep = new RegExp(match?.groups?.pattern ?? '');
				return { linuxBuilt, snapBuilt, tests: names.filter(name => grep.test(name)) };
			});
			assert.deepStrictEqual(selected, [
				{ linuxBuilt: false, snapBuilt: false, tests: [] },
				{ linuxBuilt: true, snapBuilt: false, tests: names.filter(name => name !== 'desktop-linux-snap-x64') },
				{ linuxBuilt: false, snapBuilt: true, tests: ['desktop-linux-snap-x64'] },
				{ linuxBuilt: true, snapBuilt: true, tests: names },
			], file);
		}
	});
});
