/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from '../../../base/common/path.js';
import { generateUuid } from '../../../base/common/uuid.js';
import {
	buildTaskGitCommand,
	BUNDLE_LIMIT,
	ITaskGitResult,
	TaskGitRequest,
	IActionPlatformGitCloneRequest,
	IActionPlatformGitPullResult,
	IActionPlatformGitStatus,
	IActionPlatformGitStatusRequest,
	isAbsoluteFolder,
	isAllowedCloneUrl,
	MISSING_GIT_STATUS,
	parsePorcelainStatus,
	pullDecision,
} from '../common/actionPlatformGit.js';

const GIT_TIMEOUT = 10 * 60_000;

function git(args: string[], cwd: string | undefined): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile('git', args, {
			cwd,
			timeout: GIT_TIMEOUT,
			maxBuffer: 4 * 1024 * 1024,
			env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
		}, (error, stdout, stderr) => {
			if (error) {
				reject(new Error((stderr || error.message).trim().split('\n').slice(-3).join('\n')));
			} else {
				resolve(stdout);
			}
		});
	});
}

async function exists(path: string): Promise<boolean> {
	try {
		await fs.stat(path);

		return true;
	} catch {
		return false;
	}
}

export async function gitStatus(request: IActionPlatformGitStatusRequest): Promise<IActionPlatformGitStatus> {
	if (!isAbsoluteFolder(request?.dir)) {
		throw new Error('Folder not allowed');
	}

	if (!await exists(request.dir)) {
		return MISSING_GIT_STATUS;
	}

	if (!await exists(`${request.dir}/.git`)) {
		return { ...MISSING_GIT_STATUS, exists: true };
	}

	if (request.fetch) {
		await git(['fetch', '--quiet', '--prune'], request.dir).catch(() => undefined);
	}

	const output = await git(['status', '--porcelain=v2', '--branch'], request.dir);

	return { exists: true, repository: true, ...parsePorcelainStatus(output) };
}

export async function gitClone(request: IActionPlatformGitCloneRequest): Promise<IActionPlatformGitStatus> {
	if (!isAllowedCloneUrl(request?.url) || !isAbsoluteFolder(request?.dir)) {
		throw new Error('Clone not allowed');
	}

	if (await exists(request.dir)) {
		throw new Error(`${request.dir} already exists`);
	}

	await fs.mkdir(dirname(request.dir), { recursive: true });
	await git(['clone', '--', request.url, request.dir], undefined);

	return gitStatus({ dir: request.dir });
}

export async function gitPull(request: IActionPlatformGitStatusRequest): Promise<IActionPlatformGitPullResult> {
	const status = await gitStatus({ dir: request?.dir, fetch: true });
	const skip = pullDecision(status);

	if (skip) {
		return { outcome: skip, status };
	}

	await git(['merge', '--ff-only', '@{u}'], request.dir);

	return { outcome: 'updated', status: await gitStatus({ dir: request.dir }) };
}

function gitResult(args: readonly string[], cwd: string): Promise<ITaskGitResult> {
	return new Promise(resolve => {
		execFile('git', [...args], {
			cwd,
			timeout: GIT_TIMEOUT,
			maxBuffer: 8 * 1024 * 1024,
			env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
		}, (error, stdout, stderr) => resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr || error?.message || '').trim() }));
	});
}

export async function gitVersion(): Promise<string | undefined> {
	const result = await gitResult(['--version'], tmpdir());

	return result.ok ? result.stdout.trim() : undefined;
}

export async function taskGit(request: TaskGitRequest): Promise<ITaskGitResult> {
	if (request?.op === 'bundle') {
		const file = join(tmpdir(), `action-studio-${generateUuid()}.bundle`);
		const command = buildTaskGitCommand({ ...request, file });

		try {
			const result = await gitResult(command.args, command.cwd);

			if (!result.ok) {
				return result;
			}

			const data = await fs.readFile(file);

			if (data.byteLength > BUNDLE_LIMIT) {
				return { ...result, bundleSize: data.byteLength };
			}

			return { ...result, bundle: data.toString('base64'), bundleSize: data.byteLength };
		} finally {
			await fs.rm(file, { force: true });
		}
	}

	const command = buildTaskGitCommand(request);

	if (request.op === 'worktreeAdd') {
		await fs.mkdir(dirname(request.path), { recursive: true });
	}

	return gitResult(command.args, command.cwd);
}
