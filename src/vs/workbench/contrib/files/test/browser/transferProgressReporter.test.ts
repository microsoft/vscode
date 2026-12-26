/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ByteSize } from '../../../../../platform/files/common/files.js';
import { IProgressStep } from '../../../../../platform/progress/common/progress.js';
import { downloadProgressMessages, importProgressMessages, uploadProgressMessages } from '../../browser/fileImportExport.js';
import { ITransferProgressMessages, TransferProgressReporter } from '../../browser/transferProgressReporter.js';

suite('Files - TransferProgressReporter', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const messages: ITransferProgressMessages = {
		manySmallFiles: (filesTransferred, filesTotal, rate) => `${filesTransferred} of ${filesTotal} files (${rate}/s)`,
		largeFile: (name, bytesTransferred, size, rate) => `${name} (${bytesTransferred} of ${size}, ${rate}/s)`
	};

	function createReporter(filesTotal: number, totalBytes?: number, withMessages: ITransferProgressMessages = messages) {
		const steps: IProgressStep[] = [];
		let time = 0;

		const reporter = store.add(new TransferProgressReporter(filesTotal, totalBytes, withMessages, { report: step => steps.push(step) }, { now: () => time }));

		return { reporter, steps, setTime: (t: number) => time = t };
	}

	test('single small file reports the file name', () => {
		const { reporter, steps } = createReporter(1);

		reporter.startFile();
		reporter.report('file.txt', 100, 0, 0);
		reporter.flush();

		assert.deepStrictEqual(steps, [{ message: 'file.txt' }]);
	});

	test('many small files report file counts and rate', () => {
		const { reporter, steps, setTime } = createReporter(3);

		reporter.startFile();
		setTime(1000);
		reporter.report('a.txt', 100, 100, 100);
		reporter.flush();

		reporter.startFile();
		setTime(2000);
		reporter.report('b.txt', 100, 100, 100);
		reporter.flush();

		assert.deepStrictEqual(steps, [
			{ message: '1 of 3 files (100B/s)' },
			{ message: '2 of 3 files (100B/s)' }
		]);
	});

	test('large file reports byte progress and rate', () => {
		const { reporter, steps, setTime } = createReporter(1);

		reporter.startFile();
		setTime(1000);
		reporter.report('big.bin', 2 * ByteSize.MB, ByteSize.MB, ByteSize.MB);
		reporter.flush();

		assert.deepStrictEqual(steps, [{ message: 'big.bin (1.00MB of 2.00MB, 1.00MB/s)' }]);
	});

	test('every large file reports its own byte progress', () => {
		const { reporter, steps, setTime } = createReporter(2);

		reporter.startFile();
		setTime(1000);
		reporter.report('big1.bin', 2 * ByteSize.MB, 2 * ByteSize.MB, 2 * ByteSize.MB);
		reporter.flush();

		reporter.startFile();
		setTime(2000);
		reporter.report('big2.bin', 2 * ByteSize.MB, ByteSize.MB, ByteSize.MB);
		reporter.flush();

		assert.deepStrictEqual(steps, [
			{ message: 'big1.bin (2.00MB of 2.00MB, 2.00MB/s)' },
			{ message: 'big2.bin (1.00MB of 2.00MB, 1.50MB/s)' }
		]);
	});

	test('reports are throttled to the most recent one', () => {
		const { reporter, steps, setTime } = createReporter(1);

		reporter.startFile();
		setTime(1000);
		reporter.report('big.bin', 2 * ByteSize.MB, ByteSize.MB, ByteSize.MB);
		setTime(2000);
		reporter.report('big.bin', 2 * ByteSize.MB, 2 * ByteSize.MB, ByteSize.MB);
		reporter.flush();

		assert.deepStrictEqual(steps, [{ message: 'big.bin (2.00MB of 2.00MB, 1.00MB/s)' }]);
	});

	test('files added during the transfer are reflected in the counts', () => {
		const { reporter, steps, setTime } = createReporter(1);

		reporter.addFiles(2);

		reporter.startFile();
		setTime(1000);
		reporter.report('a.txt', 100, 100, 100);
		reporter.flush();

		assert.deepStrictEqual(steps, [{ message: '1 of 3 files (100B/s)' }]);
	});

	test('rate is measured from the first transfer activity, not from creation', () => {
		const { reporter, steps, setTime } = createReporter(1);

		setTime(9000); // reporter idles while e.g. a save dialog is open
		reporter.startFile();
		setTime(10000);
		reporter.report('big.bin', 10 * ByteSize.MB, 10 * ByteSize.MB, 10 * ByteSize.MB);
		reporter.flush();

		assert.deepStrictEqual(steps, [{ message: 'big.bin (10.00MB of 10.00MB, 10.00MB/s)' }]);
	});

	test('a zero byte report starts the rate clock before the first chunk', () => {
		const { reporter, steps, setTime } = createReporter(1);

		setTime(1000);
		reporter.report('big.bin', 10 * ByteSize.MB, 0, 0); // transfer announced, no bytes yet
		setTime(2000);
		reporter.report('big.bin', 10 * ByteSize.MB, 10 * ByteSize.MB, 10 * ByteSize.MB);
		reporter.flush();

		// one second of transfer counted from the zero report, not from the first chunk
		assert.deepStrictEqual(steps, [{ message: 'big.bin (10.00MB of 10.00MB, 10.00MB/s)' }]);
	});

	test('percentage stays below 100 until the transfer completes', () => {
		const { reporter, steps, setTime } = createReporter(2, 1000);

		reporter.startFile();
		setTime(1000);
		reporter.report('a.txt', 500, 500, 500);
		reporter.flush();

		reporter.startFile();
		setTime(2000);
		reporter.report('b.txt', 500, 250, 250);
		reporter.flush();

		reporter.report('b.txt', 500, 500, 250);
		reporter.flush();

		reporter.complete();

		assert.deepStrictEqual(steps, [
			{ message: '1 of 2 files (500B/s)', increment: 50, total: 100 },
			{ message: '2 of 2 files (375B/s)', increment: 25, total: 100 },
			{ message: '2 of 2 files (500B/s)', increment: 24, total: 100 }, // capped at 99 while in flight
			{ message: '2 of 2 files (500B/s)', increment: 1, total: 100 } // terminal 100 only via complete()
		]);
	});

	test('a fast successful transfer still reports terminal progress', () => {
		const { reporter, steps } = createReporter(1, 100);

		reporter.startFile();
		reporter.report('a.txt', 100, 100, 100);
		reporter.complete(); // completes before the report interval elapsed

		assert.deepStrictEqual(steps, [{ message: 'a.txt', increment: 100, total: 100 }]);
	});

	test('reports no increments when the total number of bytes is unknown', () => {
		const { reporter, steps, setTime } = createReporter(1);

		reporter.startFile();
		setTime(1000);
		reporter.report('a.txt', 100, 100, 100);
		reporter.flush();

		assert.deepStrictEqual(steps, [{ message: 'a.txt' }]);
	});

	test('completed files advance the percentage but never the rate', () => {
		const { reporter, steps, setTime } = createReporter(2, 2000);

		reporter.startFile();
		setTime(1000);
		reporter.report('a.txt', 1000, 1000, 1000);
		reporter.flush();

		reporter.completeFiles(1, 1000); // e.g. a provider-native copy settled
		reporter.flush();

		reporter.complete();

		assert.deepStrictEqual(steps, [
			{ message: '1 of 2 files (1000B/s)', increment: 50, total: 100 },
			{ message: '2 of 2 files (1000B/s)', increment: 49, total: 100 }, // credited bytes left the rate unchanged
			{ message: '2 of 2 files (1000B/s)', increment: 1, total: 100 }
		]);
	});

	test('declined files are removed from the planned totals', () => {
		const { reporter, steps, setTime } = createReporter(2, 2000);

		reporter.removePlanned(1, 1000);

		reporter.startFile();
		setTime(1000);
		reporter.report('a.txt', 1000, 1000, 1000);
		reporter.flush();

		reporter.complete();

		assert.deepStrictEqual(steps, [
			{ message: 'a.txt', increment: 99, total: 100 },
			{ increment: 1, total: 100 }
		]);
	});

	test('declining a file of unknown size makes progress indeterminate', () => {
		const { reporter, steps, setTime } = createReporter(2, 2000);

		reporter.removePlanned(1, undefined);

		reporter.startFile();
		setTime(1000);
		reporter.report('a.txt', 1000, 1000, 1000);
		reporter.flush();

		reporter.complete();

		assert.deepStrictEqual(steps, [
			{ message: 'a.txt' }, // no increments: the remaining total is unknown
			{}
		]);
	});

	test('production messages distinguish small from large files at the 1 MiB boundary', () => {
		const { reporter, steps, setTime } = createReporter(2, undefined, uploadProgressMessages);

		reporter.startFile();
		setTime(1000);
		reporter.report('a.bin', ByteSize.MB, ByteSize.MB, ByteSize.MB); // exactly 1 MiB: large
		reporter.flush();

		reporter.startFile();
		setTime(2000);
		reporter.report('b.bin', ByteSize.MB - 1, ByteSize.MB - 1, ByteSize.MB - 1); // one byte less: small
		reporter.flush();

		assert.deepStrictEqual(steps, [
			{ message: 'a.bin (1.00MB of 1.00MB, 1.00MB/s)' },
			{ message: '2 of 2 files (1024.00KB/s)' }
		]);
	});

	test('production download and import messages format counts and byte progress', () => {
		for (const productionMessages of [downloadProgressMessages, importProgressMessages]) {
			const { reporter, steps, setTime } = createReporter(2, undefined, productionMessages);

			reporter.startFile();
			setTime(1000);
			reporter.report('small.txt', 100, 100, 100);
			reporter.flush();

			reporter.startFile();
			setTime(2000);
			reporter.report('big.bin', 2 * ByteSize.MB, ByteSize.MB, ByteSize.MB);
			reporter.flush();

			assert.deepStrictEqual(steps, [
				{ message: '1 of 2 files (100B/s)' },
				{ message: 'big.bin (1.00MB of 2.00MB, 512.05KB/s)' }
			]);
		}
	});
});
