/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { ensureRemoteAgentHostCliInstalled, getRemoteAgentHostCliInstallStep, type RemoteAgentHostCliInstallStep } from '../../node/remoteAgentHostCliInstaller.js';
import { ISshExec } from '../../node/sshRemoteAgentHostHelpers.js';

suite('Remote Agent Host CLI installer cache', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const commit = 'a'.repeat(40);
	const cliBin = `~/.vscode-server-insiders/code-insiders-${commit}`;

	function fixture(cacheError?: Error, exists = false, pinned = true, shared = true) {
		const commands: string[] = [];
		const messages: string[] = [];
		const exec: ISshExec = async command => {
			commands.push(command);
			if (command.startsWith('test -x ')) {
				return { code: exists ? 0 : 1, stdout: '', stderr: '' };
			}
			if (command.includes('flock 9') && cacheError) {
				throw cacheError;
			}
			return { code: 0, stdout: '', stderr: '' };
		};
		return {
			commands,
			messages,
			run: () => ensureRemoteAgentHostCliInstalled(exec, { os: 'linux', arch: 'arm64' }, {
				serverDataFolderName: '.vscode-server-insiders',
				quality: 'insider',
				commit: pinned ? commit : undefined,
				cliCacheDir: shared ? '/vscode/vscode-server-insiders/cli/bin/linux-arm64' : undefined,
				reportCacheStatus: message => messages.push(message),
				reportInstalling: () => { },
				logService: store.add(new NullLogService()),
			}),
		};
	}

	test('installs a private copy from the cache instead of using the private downloader', async () => {
		const test = fixture();
		const result = await test.run();
		assert.deepStrictEqual({
			result,
			cacheAttempts: test.commands.filter(command => command.includes('flock 9')).length,
			privateDownloads: test.commands.filter(command => command.includes('curl -fsSL') && !command.includes('flock 9')).length,
			reportedCache: test.messages.some(message => message.startsWith('Installed private CLI copy')),
			validated: test.commands.includes(`${cliBin} --version`),
		}, { result: { cliBin, installed: true }, cacheAttempts: 1, privateDownloads: 0, reportedCache: true, validated: true });
	});

	test('reports cache failure and falls back to the existing private installer', async () => {
		const test = fixture(new Error('flock is unavailable'));
		await test.run();
		assert.deepStrictEqual({
			privateDownloads: test.commands.filter(command => command.includes('curl -fsSL') && !command.includes('flock 9')).length,
			messages: test.messages,
		}, { privateDownloads: 1, messages: ['Shared CLI cache unavailable; downloading a private copy: flock is unavailable'] });
	});

	test('does not fall back or continue downloading after cancellation', async () => {
		const test = fixture(new CancellationError());
		await assert.rejects(test.run(), CancellationError);
		assert.deepStrictEqual({
			lastCommandWasCache: test.commands.at(-1)?.includes('flock 9'),
			messages: test.messages,
		}, { lastCommandWasCache: true, messages: [] });
	});

	test('preserves private reuse, unpinned updates, and installations without a shared cache', async () => {
		const existing = fixture(undefined, true);
		const unpinned = fixture(undefined, false, false);
		const privateOnly = fixture(undefined, false, true, false);
		await Promise.all([existing.run(), unpinned.run(), privateOnly.run()]);
		assert.deepStrictEqual({
			cacheCommands: [...existing.commands, ...unpinned.commands, ...privateOnly.commands].filter(command => command.includes('flock 9')),
			existingDownloads: existing.commands.filter(command => command.includes('curl')),
			unpinnedUpdates: unpinned.commands.some(command => command.includes('code-insiders update')),
			privateDownloads: privateOnly.commands.filter(command => command.includes('curl')).length,
		}, { cacheCommands: [], existingDownloads: [], unpinnedUpdates: true, privateDownloads: 1 });
	});
});

suite('Remote Agent Host CLI installer private copy', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const commit = 'a'.repeat(40);
	const root = '~/.vscode-server-insiders';
	const tmpdir = `${root}/.cli-install-<id>`;

	/** Installs a private copy, failing the command of `fail` with `error` or exit code 1. */
	async function install(options: { readonly fail?: RemoteAgentHostCliInstallStep; readonly error?: Error; readonly fallback?: { readonly download?: Error; readonly upload?: Error } }) {
		const commands: string[] = [];
		const localDownloads: string[] = [];
		const uploads: { readonly path: string; readonly archive: string }[] = [];
		const exec: ISshExec = async (command, execOptions) => {
			const normalized = command.replace(/\.cli-install-[0-9a-f-]{36}/g, '.cli-install-<id>');
			commands.push(normalized.includes('curl') ? '<download>' : normalized);
			const step = normalized.startsWith('mkdir -p') ? 'prepare' : normalized.includes('curl') ? 'download' : normalized.includes('tar xzf') ? 'extract' : normalized.endsWith(' --version') ? 'verify' : undefined;
			if (step && step === options.fail && options.error) {
				throw options.error;
			}
			const code = normalized.startsWith('test -x ') || step && step === options.fail ? 1 : 0;
			if (code && !execOptions?.ignoreExitCode) {
				throw new Error(`exit ${code}`);
			}
			return { code, stdout: '', stderr: '' };
		};
		const { fallback } = options;
		const outcome = await ensureRemoteAgentHostCliInstalled(exec, { os: 'linux', arch: 'x64' }, {
			serverDataFolderName: '.vscode-server-insiders',
			quality: 'insider',
			commit,
			reportInstalling: () => { },
			logService: store.add(new NullLogService()),
			archiveFallback: fallback && {
				download: async url => {
					localDownloads.push(url);
					if (fallback.download) {
						throw fallback.download;
					}
					return VSBuffer.fromString('archive');
				},
				upload: async (path, archive) => {
					uploads.push({ path: path.replace(/\.cli-install-[0-9a-f-]{36}/g, '.cli-install-<id>'), archive: archive.toString() });
					if (fallback.upload) {
						throw fallback.upload;
					}
				},
			},
		}).then(result => ({ result, error: undefined }), (error: unknown) => ({ result: undefined, error }));
		return { ...outcome, commands, localDownloads, uploads };
	}

	test('installs a download from this computer when downloading on the remote fails', async () => {
		const { result, commands, localDownloads, uploads } = await install({ fail: 'download', fallback: {} });
		assert.deepStrictEqual({ result, commands: commands.slice(0, -1), localDownloads, uploads }, {
			result: { cliBin: `${root}/code-insiders-${commit}`, installed: true },
			commands: [
				`test -x ${root}/code-insiders-${commit}`,
				`mkdir -p ${root} && mkdir -m 700 ${tmpdir}`,
				'<download>',
				`mkdir ${tmpdir}/content && tar xzf ${tmpdir}/archive.tar.gz -C ${tmpdir}/content && mv ${tmpdir}/content/* ${root}/code-insiders-${commit} && chmod +x ${root}/code-insiders-${commit}`,
				`rm -rf ${tmpdir}`,
				`${root}/code-insiders-${commit} --version`,
			],
			localDownloads: [`https://update.code.visualstudio.com/commit:${commit}/cli-linux-x64/insider`],
			uploads: [{ path: `${tmpdir}/archive.tar.gz`, archive: 'archive' }],
		});
	});

	test('reports the step that failed and removes the temporary directory', async () => {
		const failures = await Promise.all([
			install({ fail: 'prepare', fallback: {} }),
			install({ fail: 'download' }),
			install({ fail: 'download', fallback: { download: new Error('offline') } }),
			install({ fail: 'download', fallback: { upload: new Error('exit 1') } }),
			install({ fail: 'extract', fallback: {} }),
			install({ fail: 'verify', fallback: {} }),
		]);
		assert.deepStrictEqual(failures.map(({ error, commands }) => ({
			step: getRemoteAgentHostCliInstallStep(error),
			removed: commands.includes(`rm -rf ${tmpdir}`),
		})), [
			{ step: 'prepare', removed: false },
			{ step: 'download', removed: true },
			{ step: 'localDownload', removed: true },
			{ step: 'upload', removed: true },
			{ step: 'extract', removed: true },
			{ step: 'verify', removed: true },
		]);
	});

	test('does not download on this computer after the remote download is cancelled', async () => {
		const { error, localDownloads } = await install({ fail: 'download', error: new CancellationError(), fallback: {} });
		assert.deepStrictEqual({ cancelled: error instanceof CancellationError, localDownloads }, { cancelled: true, localDownloads: [] });
	});
});
