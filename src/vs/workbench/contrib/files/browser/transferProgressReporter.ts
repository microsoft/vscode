/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceWorker } from '../../../../base/common/async.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { ByteSize } from '../../../../platform/files/common/files.js';
import { IProgress, IProgressStep } from '../../../../platform/progress/common/progress.js';

export interface ITransferProgressMessages {

	/**
	 * Message for when multiple files are being transferred.
	 */
	manySmallFiles(filesTransferred: number, filesTotal: number, rate: string): string;

	/**
	 * Message for when a large file is being transferred.
	 */
	largeFile(name: string, bytesTransferred: string, size: string, rate: string): string;
}

export interface ITransferProgressReporterOptions {

	/**
	 * Testing only: the clock to measure the transfer rate with.
	 */
	readonly now?: () => number;
}

/**
 * Helper to report progress for file transfers (upload, download, import) in a
 * unified way: the number of files transferred, byte progress for large files
 * and the average transfer rate. When the total number of bytes to transfer is
 * known, overall progress is additionally reported as percentage increments.
 *
 * Reports are throttled to update at most once per second. Percentages stay
 * below `100` until `complete()` signals that the overall operation succeeded:
 * transferred bytes alone do not prove that the transfer committed.
 */
export class TransferProgressReporter implements IDisposable {

	private static readonly REPORT_INTERVAL = 1000;

	private readonly progressScheduler: RunOnceWorker<IProgressStep>;

	private readonly now: () => number;

	// The clock starts lazily with the first streamed transfer activity so
	// that time spent in dialogs between creating the reporter and the first
	// transferred byte does not lower the reported transfer rate
	private startTime: number | undefined = undefined;

	private filesTotal: number;
	private filesTransferred = 0;

	// Bytes that were observed streaming (drive the rate and the percentage)
	private streamedBytes = 0;

	// Bytes credited from operations that completed without streamed
	// observation, e.g. provider-native copies (drive the percentage only,
	// never the rate)
	private creditedBytes = 0;

	private percent = 0;
	private lastReportedPercent = 0;

	constructor(
		filesTotal: number,
		private totalBytes: number | undefined,
		private readonly messages: ITransferProgressMessages,
		progress: IProgress<IProgressStep>,
		options?: ITransferProgressReporterOptions
	) {
		this.filesTotal = filesTotal;
		this.now = options?.now ?? (() => Date.now());

		this.progressScheduler = new RunOnceWorker<IProgressStep>(steps => {
			const step = steps[steps.length - 1];

			// Steps without a message (e.g. the terminal step of a fast
			// transfer) inherit the most recent pending message so that
			// it is not dropped by the throttling
			if (step.message === undefined) {
				for (let i = steps.length - 2; i >= 0; i--) {
					const message = steps[i].message;
					if (message !== undefined) {
						step.message = message;
						break;
					}
				}
			}

			if (typeof this.totalBytes === 'number' && this.totalBytes > 0) {
				step.increment = this.percent - this.lastReportedPercent;
				step.total = 100;

				this.lastReportedPercent = this.percent;
			}

			progress.report(step);
		}, TransferProgressReporter.REPORT_INTERVAL);
	}

	/**
	 * Adds to the total number of files being transferred. Used when
	 * the contents of folders are only discovered during the transfer.
	 */
	addFiles(count: number): void {
		this.filesTotal += count;
	}

	/**
	 * Removes files that were planned but will not be transferred after all,
	 * for example when the user declines to overwrite an existing file. When
	 * the size of the removed files is unknown but an overall byte total was
	 * declared, the reporter falls back to indeterminate progress rather than
	 * finishing against a stale total.
	 */
	removePlanned(files: number, bytes: number | undefined): void {
		this.filesTotal = Math.max(0, this.filesTotal - files);

		if (typeof this.totalBytes === 'number') {
			if (typeof bytes === 'number') {
				this.totalBytes = Math.max(0, this.totalBytes - bytes);
			} else {
				this.totalBytes = undefined; // unknown size: totals are no longer reliable
			}
		}
	}

	/**
	 * Signals that the transfer of another file has started.
	 */
	startFile(): void {
		this.startTime ??= this.now();
		this.filesTransferred++;
	}

	/**
	 * Credits files and bytes of an operation that completed successfully
	 * without observable byte progress, e.g. a provider-native copy or the
	 * not-yet-reported remainder of a streamed operation. Credited bytes
	 * advance the percentage but are excluded from the transfer rate.
	 */
	completeFiles(files: number, bytes: number): void {
		this.filesTransferred += files;
		this.creditedBytes += bytes;

		this.updatePercent();

		// Only report a counts message when streaming activity provided a
		// meaningful rate; otherwise just advance the percentage
		const step: IProgressStep = {};
		const rate = this.currentRate();
		if (rate && this.filesTotal > 1) {
			step.message = this.messages.manySmallFiles(Math.min(this.filesTransferred, this.filesTotal), this.filesTotal, rate);
		}
		this.progressScheduler.work(step);
	}

	/**
	 * Reports byte progress for the file that is currently being transferred.
	 */
	report(name: string, fileSize: number, fileBytesTransferred: number, bytesTransferredDelta: number): void {
		this.startTime ??= this.now();
		this.streamedBytes += bytesTransferredDelta;

		this.updatePercent();

		const rate = this.currentRate()!;

		// Small file
		let message: string;
		if (fileSize < ByteSize.MB) {
			if (this.filesTotal === 1) {
				message = name;
			} else {
				message = this.messages.manySmallFiles(Math.min(this.filesTransferred, this.filesTotal), this.filesTotal, rate);
			}
		}

		// Large file
		else {
			message = this.messages.largeFile(name, ByteSize.formatSize(fileBytesTransferred), ByteSize.formatSize(fileSize), rate);
		}

		// Report progress but limit to update only once per second
		this.progressScheduler.work({ message });
	}

	private updatePercent(): void {
		if (typeof this.totalBytes === 'number' && this.totalBytes > 0) {
			// Stay below 100 until `complete()`: bytes alone do not prove
			// that the overall operation committed successfully
			this.percent = Math.min(99, Math.round((this.streamedBytes + this.creditedBytes) * 100 / this.totalBytes));
		}
	}

	private currentRate(): string | undefined {
		if (this.startTime === undefined) {
			return undefined;
		}

		const elapsedMillis = Math.max(1, this.now() - this.startTime);

		return ByteSize.formatSize(this.streamedBytes / (elapsedMillis / 1000));
	}

	/**
	 * Signals that the overall transfer completed successfully and reports
	 * the terminal progress immediately. Callers must only invoke this when
	 * the operation actually committed, never on cancellation or failure.
	 */
	complete(): void {
		const step: IProgressStep = {};

		if (typeof this.totalBytes === 'number' && this.totalBytes > 0) {
			this.percent = 100;
		}

		const rate = this.currentRate();
		if (rate && this.filesTotal > 1) {
			step.message = this.messages.manySmallFiles(this.filesTotal, this.filesTotal, rate);
		}

		this.progressScheduler.work(step);
		this.flush();
	}

	/**
	 * Reports any pending progress immediately.
	 */
	flush(): void {
		this.progressScheduler.flush();
	}

	dispose(): void {
		this.progressScheduler.dispose();
	}
}
