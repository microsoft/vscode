/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { retry } from '../../../../base/common/async.js';
import { join } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { LogLevel } from '../../common/log.js';
import { LoggerService } from '../../node/loggerService.js';

suite('Native logger retention', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let logsHome: string;
	let loggerService: LoggerService;

	setup(async () => {
		logsHome = await fs.mkdtemp(join(tmpdir(), 'vscode-log-retention-'));
		loggerService = store.add(new LoggerService(LogLevel.Info, URI.file(logsHome)));
	});

	teardown(async () => {
		loggerService.dispose();
		await fs.rm(logsHome, { recursive: true, force: true });
	});

	async function waitForSize(file: string, expectedSize: number): Promise<void> {
		await retry(async () => {
			assert.strictEqual((await fs.stat(join(logsHome, file))).size, expectedSize);
		}, 10, 1000);
	}

	test('keeps six backups with a size override', async () => {
		const logger = loggerService.createLogger('bounded', { donotUseFormatters: true, maxFileSize: 2048 });
		for (let i = 0; i < 16; i++) {
			logger.info(String(i).padStart(4, '0') + 'x'.repeat(1020));
		}
		logger.flush();
		await waitForSize('bounded.log', 2048);
		assert.deepStrictEqual(
			await Promise.all((await fs.readdir(logsHome)).sort().map(async name => ({
				name,
				firstRecord: (await fs.readFile(join(logsHome, name), 'utf8')).slice(0, 4),
			}))),
			[
				{ name: 'bounded.1.log', firstRecord: '0012' },
				{ name: 'bounded.2.log', firstRecord: '0010' },
				{ name: 'bounded.3.log', firstRecord: '0008' },
				{ name: 'bounded.4.log', firstRecord: '0006' },
				{ name: 'bounded.5.log', firstRecord: '0004' },
				{ name: 'bounded.6.log', firstRecord: '0002' },
				{ name: 'bounded.log', firstRecord: '0014' },
			],
		);
	}).timeout(30000);

	test('rejects invalid size overrides before creating a native logger', () => {
		for (const maxFileSize of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
			assert.throws(() => loggerService.createLogger('invalid', { maxFileSize }), RangeError);
		}
	});
});
