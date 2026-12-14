/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFileSync } from 'child_process';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from '../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { IFileWriteOperations, invalidFileWriteArguments, nodeFileWriteOperations, readFileWriteArguments, validateFileWriteArguments, writeFileElevated } from '../../node/cliFileWrite.js';
import { isWindows } from '../../../base/common/platform.js';

suite('cliFileWrite', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let dir: string;

	setup(() => {
		dir = mkdtempSync(join(tmpdir(), 'vscode-cli-file-write-'));
	});

	teardown(() => {
		for (const entry of readdirSync(dir)) {
			try {
				chmodSync(join(dir, entry), 0o666);
			} catch {
				// ignore files that disappeared or cannot be changed
			}
		}
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});

	function createFile(name: string, contents: string): string {
		const path = join(dir, name);
		writeFileSync(path, contents);
		return path;
	}

	function createArgsFile(name: string, contents: unknown): string {
		const path = join(dir, name);
		writeFileSync(path, typeof contents === 'string' ? contents : JSON.stringify(contents));
		return path;
	}

	function assertInvalidArguments(fn: () => unknown): void {
		assert.throws(fn, error => (error as Error).message === invalidFileWriteArguments);
	}

	function isHidden(path: string): boolean {
		const output = execFileSync('attrib', [path], { encoding: 'utf8' });
		const index = output.toLowerCase().indexOf(path.toLowerCase());
		const attributes = index >= 0 ? output.slice(0, index) : output;
		return attributes.split(/\s+/).includes('H');
	}

	function tryCreateSymlink(target: string, path: string): boolean {
		try {
			symlinkSync(target, path);
			return true;
		} catch {
			return false;
		}
	}

	suite('readFileWriteArguments', () => {

		test('reads source and target from the arguments file', () => {
			const source = createFile('source.txt', 'new contents');
			const target = createFile('target.txt', 'old contents');
			const argsFile = createArgsFile('args.json', { source, target });

			assert.deepStrictEqual(readFileWriteArguments(argsFile), { source, target });
		});

		test('rejects a missing arguments file path', () => {
			assertInvalidArguments(() => readFileWriteArguments(undefined));
		});

		test('rejects a relative arguments file path', () => {
			const argsFile = createArgsFile('args.json', { source: 'a', target: 'b' });

			assertInvalidArguments(() => readFileWriteArguments(argsFile.slice(dir.length + 1)));
		});

		test('rejects a missing arguments file', () => {
			assertInvalidArguments(() => readFileWriteArguments(join(dir, 'missing.json')));
		});

		test('rejects a directory as arguments file', () => {
			assertInvalidArguments(() => readFileWriteArguments(dir));
		});

		test('rejects malformed JSON', () => {
			const argsFile = createArgsFile('args.json', '{ not json');

			assertInvalidArguments(() => readFileWriteArguments(argsFile));
		});

		test('rejects a symbolic link as arguments file', function () {
			const real = createArgsFile('real.json', { source: 'a', target: 'b' });
			const link = join(dir, 'args-link.json');
			if (!tryCreateSymlink(real, link)) {
				this.skip();
				return;
			}

			assertInvalidArguments(() => readFileWriteArguments(link));
		});

		test('rejects a JSON array', () => {
			const argsFile = createArgsFile('args.json', []);
			const { source, target } = readFileWriteArguments(argsFile);

			assertInvalidArguments(() => validateFileWriteArguments(source, target));
		});
	});

	suite('validateFileWriteArguments', () => {

		test('accepts an existing source and target file', () => {
			const source = createFile('source.txt', 'new contents');
			const target = createFile('target.txt', 'old contents');

			assert.deepStrictEqual(validateFileWriteArguments(source, target), { source, target });
		});

		test('rejects missing source and target', () => {
			assertInvalidArguments(() => validateFileWriteArguments(undefined, undefined));
		});

		test('rejects non-string source and target', () => {
			assertInvalidArguments(() => validateFileWriteArguments(1, 2));
		});

		test('rejects identical source and target', () => {
			const file = createFile('file.txt', 'contents');

			assertInvalidArguments(() => validateFileWriteArguments(file, file));
		});

		test('rejects a relative source', () => {
			const target = createFile('target.txt', 'old contents');

			assertInvalidArguments(() => validateFileWriteArguments('source.txt', target));
		});

		test('rejects a relative target', () => {
			const source = createFile('source.txt', 'new contents');

			assertInvalidArguments(() => validateFileWriteArguments(source, 'target.txt'));
		});

		test('rejects a missing source', () => {
			const target = createFile('target.txt', 'old contents');

			assertInvalidArguments(() => validateFileWriteArguments(join(dir, 'missing.txt'), target));
		});

		test('rejects a missing target', () => {
			const source = createFile('source.txt', 'new contents');

			assertInvalidArguments(() => validateFileWriteArguments(source, join(dir, 'missing.txt')));
		});

		test('rejects a directory as source', () => {
			const target = createFile('target.txt', 'old contents');

			assertInvalidArguments(() => validateFileWriteArguments(dir, target));
		});

		test('rejects a directory as target', () => {
			const source = createFile('source.txt', 'new contents');

			assertInvalidArguments(() => validateFileWriteArguments(source, dir));
		});

		test('rejects a symbolic link as source', function () {
			const real = createFile('real.txt', 'new contents');
			const link = join(dir, 'source-link.txt');
			if (!tryCreateSymlink(real, link)) {
				this.skip();
				return;
			}

			assertInvalidArguments(() => validateFileWriteArguments(link, createFile('target.txt', 'old contents')));
		});

		test('rejects a symbolic link as target', function () {
			const real = createFile('real.txt', 'old contents');
			const link = join(dir, 'target-link.txt');
			if (!tryCreateSymlink(real, link)) {
				this.skip();
				return;
			}

			assertInvalidArguments(() => validateFileWriteArguments(createFile('source.txt', 'new contents'), link));
		});
	});

	suite('writeFileElevated', () => {

		test('writes the source contents to the target', () => {
			const source = createFile('source.txt', 'new contents');
			const target = createFile('target.txt', 'old contents');

			writeFileElevated({ source, target });

			assert.strictEqual(readFileSync(target, 'utf8'), 'new contents');
		});

		test('restores the original mode when the target is unlocked', () => {
			const source = createFile('source.txt', 'new contents');
			const target = createFile('target.txt', 'old contents');
			chmodSync(target, 0o444);
			const originalMode = statSync(target).mode;

			writeFileElevated({ source, target }, { unlock: true });

			assert.strictEqual(readFileSync(target, 'utf8'), 'new contents');
			assert.strictEqual(statSync(target).mode, originalMode);
			chmodSync(target, 0o666);
		});

		test('fails to write to a read-only target without unlock', () => {
			const source = createFile('source.txt', 'new contents');
			const target = createFile('target.txt', 'old contents');
			chmodSync(target, 0o444);

			assert.throws(() => writeFileElevated({ source, target }));
			assert.strictEqual(readFileSync(target, 'utf8'), 'old contents');
			chmodSync(target, 0o666);
		});

		test('restores the original mode when writing fails', () => {
			const chmodCalls: number[] = [];
			const readOnlyMode = 0o444;
			const ops: IFileWriteOperations = {
				...nodeFileWriteOperations,
				chmod: (path, mode) => {
					if (path === 'target.txt') {
						chmodCalls.push(mode);
					}
				},
				copyFile: () => { },
				readFile: () => Buffer.from('new contents'),
				stat: () => ({ mode: readOnlyMode, isFile: () => true, isSymbolicLink: () => false }),
				truncate: () => { },
				writeFile: () => { throw new Error('simulated write failure'); },
			};

			assert.throws(() => writeFileElevated({ source: 'source.txt', target: 'target.txt' }, { unlock: true }, ops), /simulated write failure/);
			assert.deepStrictEqual(chmodCalls, [readOnlyMode | 0o200, readOnlyMode]);
		});

		test('does not change the mode when the target is writable', () => {
			const chmodCalls: number[] = [];
			const ops: IFileWriteOperations = {
				...nodeFileWriteOperations,
				chmod: (path, mode) => {
					if (path === 'target.txt') {
						chmodCalls.push(mode);
					}
				},
				copyFile: () => { },
				readFile: () => Buffer.from('new contents'),
				stat: () => ({ mode: 0o644, isFile: () => true, isSymbolicLink: () => false }),
				truncate: () => { },
				writeFile: () => { },
			};

			writeFileElevated({ source: 'source.txt', target: 'target.txt' }, { unlock: true }, ops);

			assert.deepStrictEqual(chmodCalls, []);
		});

		test('reports a failure to restore the original mode', () => {
			let chmodCalls = 0;
			const ops: IFileWriteOperations = {
				...nodeFileWriteOperations,
				chmod: (path, mode) => {
					if (path === 'target.txt' && ++chmodCalls === 2) {
						throw new Error('simulated restore failure');
					}
				},
				copyFile: () => { },
				readFile: () => Buffer.from('new contents'),
				stat: () => ({ mode: 0o444, isFile: () => true, isSymbolicLink: () => false }),
				truncate: () => { },
				writeFile: () => { },
			};

			assert.throws(() => writeFileElevated({ source: 'source.txt', target: 'target.txt' }, { unlock: true }, ops), /simulated restore failure/);
		});

		test('reports both a write failure and a failure to restore the original mode', () => {
			let chmodCalls = 0;
			const ops: IFileWriteOperations = {
				...nodeFileWriteOperations,
				chmod: (path, mode) => {
					if (path === 'target.txt' && ++chmodCalls === 2) {
						throw new Error('simulated restore failure');
					}
				},
				copyFile: () => { },
				readFile: () => Buffer.from('new contents'),
				stat: () => ({ mode: 0o444, isFile: () => true, isSymbolicLink: () => false }),
				truncate: () => { },
				writeFile: () => { throw new Error('simulated write failure'); },
			};

			assert.throws(() => writeFileElevated({ source: 'source.txt', target: 'target.txt' }, { unlock: true }, ops), /simulated write failure.*simulated restore failure/);
		});

		// The two following tests exercise the Windows write strategy (backup
		// + in-place write + rollback), which keeps hidden attributes (#931) and
		// alternate data streams (#6363) intact.

		test('preserves the target contents when the write fails on Windows', () => {
			const source = createFile('source.txt', 'new contents');
			const target = createFile('target.txt', 'old contents');
			let writeCall = 0;
			const ops: IFileWriteOperations = {
				...nodeFileWriteOperations,
				writeFile: (path, data, options) => {
					writeCall++;
					if (writeCall === 1) {
						throw new Error('simulated write failure');
					}
					writeFileSync(path, data, options);
				},
			};

			assert.throws(() => writeFileElevated({ source, target }, {}, ops), /simulated write failure/);
			assert.strictEqual(readFileSync(target, 'utf8'), 'old contents');
		});

		// The write-on-Windows strategy runs on every platform in this suite
		// (isWindows is only false for the non-Windows write path in the
		// implementation); the hidden attribute and ADS tests require Windows.

		(isWindows ? test : test.skip)('backs up to the temp directory rather than the target directory on Windows', () => {
			const source = createFile('source.txt', 'new contents');
			const target = createFile('target.txt', 'old contents');
			let backupPath: string | undefined;
			const ops: IFileWriteOperations = {
				...nodeFileWriteOperations,
				copyFile: (src, dest) => {
					backupPath = dest;
					copyFileSync(src, dest);
				},
			};

			writeFileElevated({ source, target }, {}, ops);

			// No backup file is created next to the target, so saving does not
			// require create-file permission in the target's directory.
			assert.deepStrictEqual(readdirSync(dir).sort(), ['source.txt', 'target.txt']);
			// The backup is created in the system temp directory.
			assert.ok(backupPath);
			assert.strictEqual(dirname(backupPath).toLowerCase(), tmpdir().toLowerCase());
		});

		(isWindows ? test : test.skip)('retains the backup and reports its location when both the write and restoration fail on Windows', () => {
			const source = createFile('source.txt', 'new contents');
			const target = createFile('target.txt', 'old contents');
			let writeCall = 0;
			let backupPath: string | undefined;
			const ops: IFileWriteOperations = {
				...nodeFileWriteOperations,
				copyFile: (src, dest) => {
					backupPath = dest;
					copyFileSync(src, dest);
				},
				writeFile: (path, data, options) => {
					writeCall++;
					if (writeCall === 1) {
						throw new Error('simulated write failure');
					}
					if (writeCall === 2) {
						throw new Error('simulated restore failure');
					}
					writeFileSync(path, data, options);
				},
			};

			try {
				assert.throws(
					() => writeFileElevated({ source, target }, {}, ops),
					error => {
						const message = (error as Error).message;
						return message.includes('simulated write failure')
							&& message.includes('simulated restore failure')
							&& backupPath !== undefined
							&& message.includes(backupPath);
					}
				);
				// The backup must be retained so that the original contents stay recoverable.
				assert.ok(backupPath);
				assert.strictEqual(readFileSync(backupPath, 'utf8'), 'old contents');
			} finally {
				if (backupPath && existsSync(backupPath)) {
					unlinkSync(backupPath);
				}
			}
		});

		(isWindows ? test : test.skip)('falls back to an in-memory backup when the temp backup cannot be created on Windows', () => {
			const source = createFile('source.txt', 'new contents');
			const target = createFile('target.txt', 'old contents');
			let writeCall = 0;
			const ops: IFileWriteOperations = {
				...nodeFileWriteOperations,
				copyFile: () => { throw new Error('simulated backup failure'); },
				writeFile: (path, data, options) => {
					writeCall++;
					if (writeCall === 1) {
						throw new Error('simulated write failure');
					}
					writeFileSync(path, data, options);
				},
			};

			assert.throws(() => writeFileElevated({ source, target }, {}, ops), /simulated write failure/);
			assert.strictEqual(readFileSync(target, 'utf8'), 'old contents');
		});

		(isWindows ? test : test.skip)('preserves the hidden attribute when writing on Windows', () => {
			const source = createFile('source.txt', 'new contents');
			const target = createFile('target.txt', 'old contents');
			execFileSync('attrib', ['+H', target]);

			writeFileElevated({ source, target });

			assert.strictEqual(readFileSync(target, 'utf8'), 'new contents');
			assert.ok(isHidden(target));
			execFileSync('attrib', ['-H', target]);
		});

		(isWindows ? test : test.skip)('preserves alternate data streams when writing on Windows', () => {
			const source = createFile('source.txt', 'new contents');
			const target = createFile('target.txt', 'old contents');
			writeFileSync(`${target}:stream`, 'stream contents');

			writeFileElevated({ source, target });

			assert.strictEqual(readFileSync(target, 'utf8'), 'new contents');
			assert.strictEqual(readFileSync(`${target}:stream`, 'utf8'), 'stream contents');
		});
	});
});
