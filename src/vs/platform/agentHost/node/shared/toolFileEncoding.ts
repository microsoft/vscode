/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SequencerByKey } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { ResourceMap, ResourceSet } from '../../../../base/common/map.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../files/common/files.js';
import { ILogService } from '../../../log/common/log.js';

/** Encodings that agent tools already read and write correctly, or that need byte order marks to be told apart. */
const UNTRANSCODED_ENCODINGS = new Set(['utf8', 'utf8bom', 'utf16le', 'utf16be']);

/** Files above this size are left alone, like the editor's large-file limits, so a tool call never holds a large file in memory twice. */
const MAX_TRANSCODED_FILE_SIZE = 10 * 1024 * 1024;

interface ITranscodedFile {
	readonly encoding: string;
	/** The file's bytes in its own encoding and the UTF-8 content the tools saw, or `undefined` when the file didn't exist. */
	readonly before: { readonly original: VSBuffer; readonly utf8: VSBuffer } | undefined;
}

interface IFileUse {
	uses: number;
	readonly transcoded: ITranscodedFile | undefined;
}

type Iconv = typeof import('@vscode/iconv-lite-umd');

/**
 * Lets agent tools that only read and write UTF-8 work on text files saved in
 * the encoding the user configured with `files.encoding`, such as Windows-1252.
 *
 * While tools use such a file, it holds its UTF-8 text on disk; when the last of
 * them finishes, the text is written back in the configured encoding. A file is
 * only converted when it isn't valid UTF-8 and converting it back reproduces its
 * bytes exactly, so UTF-8 files and files in another encoding keep their bytes.
 * A file the tools create is saved in the configured encoding, like the editor
 * saves new files. A file keeps UTF-8 when the tools wrote characters the
 * encoding can't represent.
 */
export class ToolFileEncodingTranscoder {

	private readonly _files = new ResourceMap<IFileUse>();
	private readonly _sequencer = new SequencerByKey<string>();
	private _iconv: Promise<Iconv> | undefined;

	constructor(
		/** The configured `files.encoding`, read when a tool starts using a file. */
		private readonly _getEncoding: () => string | undefined,
		@IFileService private readonly _fileService: IFileService,
		@ILogService private readonly _logService: ILogService,
	) { }

	/** Call before a tool reads or writes `resource`, and call {@link release} once it finished, also when it failed. */
	acquire(resource: URI): Promise<void> {
		return this._sequencer.queue(resource.toString(), async () => {
			const use = this._files.get(resource);
			if (use) {
				use.uses++;
				return;
			}
			const transcoded = await this._transcodeToUtf8(resource).catch(error => {
				this._logService.warn(`[ToolFileEncoding] Could not convert ${resource.toString()} to UTF-8: ${error}`);
				return undefined;
			});
			this._files.set(resource, { uses: 1, transcoded });
		});
	}

	release(resource: URI): Promise<void> {
		return this._release(resource, false);
	}

	private _release(resource: URI, all: boolean): Promise<void> {
		return this._sequencer.queue(resource.toString(), async () => {
			const use = this._files.get(resource);
			if (!use || (!all && --use.uses > 0)) {
				return;
			}
			this._files.delete(resource);
			if (use.transcoded) {
				await this._restoreEncoding(resource, use.transcoded).catch(error => {
					this._logService.error(error, `[ToolFileEncoding] Could not convert ${resource.toString()} back to ${use.transcoded?.encoding}`);
				});
			}
		});
	}

	/**
	 * Reads `resource` as it is saved once the tools release it, so a snapshot taken while tools hold a
	 * converted file, such as an edit's before and after content, keeps the file's own encoding.
	 */
	readFile(resource: URI): Promise<{ readonly value: VSBuffer }> {
		return this._sequencer.queue(resource.toString(), async () => {
			const content = await this._fileService.readFile(resource);
			const transcoded = this._files.get(resource)?.transcoded;
			const saved = transcoded && await this._toSavedContent(content.value, transcoded);
			return saved ? { value: saved } : content;
		});
	}

	/**
	 * Writes every converted file back in its encoding, for when tools stopped without being released.
	 * Files that an {@link acquire} still being queued converts are written back after it.
	 */
	async releaseAll(): Promise<void> {
		const resources = new ResourceSet([...this._files.keys(), ...[...this._sequencer.keys()].map(key => URI.parse(key))]);
		await Promise.all([...resources].map(resource => this._release(resource, true)));
	}

	private async _transcodeToUtf8(resource: URI): Promise<ITranscodedFile | undefined> {
		const encoding = this._getEncoding();
		if (!encoding || UNTRANSCODED_ENCODINGS.has(encoding)) {
			return undefined;
		}
		const iconv = await this._loadIconv();
		if (!iconv.encodingExists(encoding)) {
			return undefined;
		}
		const stat = await this._fileService.stat(resource).catch(() => undefined);
		if (!stat) {
			return { encoding, before: undefined };
		}
		if (stat.isDirectory || stat.size > MAX_TRANSCODED_FILE_SIZE) {
			return undefined;
		}
		const original = (await this._fileService.readFile(resource)).value;
		if (isAscii(original)) {
			// The same text in both encodings, so only what the tools add needs converting.
			return { encoding, before: { original, utf8: original } };
		}
		if (original.indexOf(VSBuffer.wrap(new Uint8Array([0]))) !== -1 || isUtf8(original)) {
			return undefined;
		}
		const text = iconv.decode(original.buffer, encoding);
		if (!VSBuffer.wrap(iconv.encode(text, encoding)).equals(original)) {
			return undefined;
		}
		const utf8 = VSBuffer.fromString(text);
		await this._fileService.writeFile(resource, utf8);
		this._logService.trace(`[ToolFileEncoding] Converted ${resource.toString()} from ${encoding} to UTF-8 for a tool`);
		return { encoding, before: { original, utf8 } };
	}

	private async _restoreEncoding(resource: URI, transcoded: ITranscodedFile): Promise<void> {
		let current: VSBuffer;
		try {
			current = (await this._fileService.readFile(resource)).value;
		} catch {
			return; // The tools deleted or moved the file, or didn't create it.
		}
		const saved = await this._toSavedContent(current, transcoded);
		if (saved && !saved.equals(current)) {
			await this._fileService.writeFile(resource, saved);
			this._logService.trace(`[ToolFileEncoding] Converted ${resource.toString()} to ${transcoded.encoding}`);
		}
	}

	/** The bytes to save for content the tools left, or `undefined` to keep it as it is. */
	private async _toSavedContent(current: VSBuffer, transcoded: ITranscodedFile): Promise<VSBuffer | undefined> {
		if (transcoded.before && current.equals(transcoded.before.utf8)) {
			return transcoded.before.original;
		}
		if (current.byteLength > MAX_TRANSCODED_FILE_SIZE || !isUtf8(current)) {
			return undefined;
		}
		const iconv = await this._loadIconv();
		const text = current.toString();
		const encoded = VSBuffer.wrap(iconv.encode(text, transcoded.encoding));
		// The file stays UTF-8 when the encoding can't represent all of its text, so no character is lost.
		if (iconv.decode(encoded.buffer, transcoded.encoding) !== text) {
			this._logService.warn(`[ToolFileEncoding] Keeping UTF-8: ${transcoded.encoding} can't represent all of the text`);
			return undefined;
		}
		return encoded;
	}

	private _loadIconv(): Promise<Iconv> {
		this._iconv ??= import('@vscode/iconv-lite-umd').then(module => module.default);
		return this._iconv;
	}
}

function isAscii(content: VSBuffer): boolean {
	return content.buffer.every(byte => byte < 0x80);
}

function isUtf8(content: VSBuffer): boolean {
	try {
		new TextDecoder('utf-8', { fatal: true }).decode(content.buffer);
		return true;
	} catch {
		return false;
	}
}
