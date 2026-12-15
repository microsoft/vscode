/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import { SequencerByKey } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { basename, dirname, join } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { FileOperationResult, IFileService, toFileOperationResult, type IFileContent } from '../../../files/common/files.js';
import { createDecorator } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import { AgentHostFilesEncodingConfigKey, platformRootSchema } from '../../common/agentHostSchema.js';
import { IAgentConfigurationService } from '../agentConfigurationService.js';

/** Encodings that agent tools already read and write correctly, or that need byte order marks to be told apart. */
const UNTRANSCODED_ENCODINGS = new Set(['utf8', 'utf8bom', 'utf16le', 'utf16be']);

/** Files above this size are left as they are, like the editor's large-file limits, so a tool call never holds a large file in memory twice. */
const MAX_TRANSCODED_FILE_SIZE = 10 * 1024 * 1024;

/**
 * An etag that matches no file. `IFileService` then rejects a write once the
 * file changed after it was read, unless it already has the new content.
 */
const UNMATCHED_ETAG = 'agent-host-tool-file-encoding';

/** How often a file is read again when it changed while it was written back. */
const MAX_RESTORE_ATTEMPTS = 3;

export const IAgentHostToolFileEncodingService = createDecorator<IAgentHostToolFileEncodingService>('agentHostToolFileEncodingService');

/** An edit tool call's hold on a file, see {@link IAgentHostToolFileEncodingService.acquireForEdit}. */
export interface IToolFileEncodingLease {
	readonly owner: string;
}

/**
 * Lets agent tools that only read and write UTF-8, like the Copilot runtime's
 * file tools, work on text files saved in the encoding configured with
 * `files.encoding`, such as Windows-1252.
 *
 * Reads never change a file: {@link fixReadResult} repairs the text a tool
 * read. An edit needs the file as UTF-8 to match and write text, so while edit
 * tool calls hold a file, it is UTF-8 on disk, and when the last of them,
 * whichever chat it belongs to, finishes, its text is written back in the
 * configured encoding. Files the tools create and ASCII files they add
 * characters to are saved in that encoding too, like the editor saves them.
 *
 * Only files that aren't UTF-8 and convert back to exactly the same bytes are
 * converted, and a file keeps UTF-8 when the encoding can't represent the text
 * the tools wrote. Writes are rejected when the file changed after it was read,
 * so no write replaces content it didn't read.
 */
export interface IAgentHostToolFileEncodingService {
	readonly _serviceBrand: undefined;

	/**
	 * Repairs `text` that a tool read from `resource` as UTF-8, such as a file
	 * in Windows-1252 whose accented characters became U+FFFD, by decoding the
	 * file's lines with the configured encoding. `firstLine` is the 1-based
	 * line the text starts at. Returns `undefined` when there's nothing to repair.
	 */
	fixReadResult(resource: URI, text: string, firstLine?: number): Promise<string | undefined>;

	/**
	 * Call before an edit tool changes `resource`, and release the lease once
	 * it finished, also when it failed. Returns `undefined` when the file needs
	 * no conversion, and throws when it couldn't be converted, in which case
	 * the edit must not run: the tool would write UTF-8 into the file.
	 */
	acquireForEdit(owner: string, resource: URI): Promise<IToolFileEncodingLease | undefined>;

	/** Releases a lease. Releasing it again does nothing. */
	release(lease: IToolFileEncodingLease): Promise<void>;

	/** Releases every lease of `owner`, such as a chat that went idle or ended, and retries write-backs that failed. */
	releaseOwner(owner: string): Promise<void>;

	/**
	 * Reads `resource` as it is saved once edit tool calls release it, so a
	 * snapshot taken meanwhile, such as an edit's before and after content,
	 * keeps the file's own encoding.
	 */
	readFile(resource: URI): Promise<IFileContent>;
}

interface IHeldFile {
	readonly resource: URI;
	readonly encoding: string;
	/** The file's bytes and the UTF-8 content the tools saw, or `undefined` when the file didn't exist. */
	readonly before: { readonly original: VSBuffer; readonly utf8: VSBuffer } | undefined;
	readonly leases: Set<ILease>;
}

interface ILease extends IToolFileEncodingLease {
	readonly key: string;
	released: boolean;
}

type Iconv = typeof import('@vscode/iconv-lite-umd');

export class AgentHostToolFileEncodingService implements IAgentHostToolFileEncodingService {

	declare readonly _serviceBrand: undefined;

	/** The files edit tool calls hold, by real path, so all chats and all spellings of a path share one hold. */
	private readonly _files = new Map<string, IHeldFile>();
	private readonly _sequencer = new SequencerByKey<string>();
	private _iconv: Promise<Iconv> | undefined;

	constructor(
		private readonly _maxFileSize = MAX_TRANSCODED_FILE_SIZE,
		@IFileService private readonly _fileService: IFileService,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@ILogService private readonly _logService: ILogService,
	) { }

	async fixReadResult(resource: URI, text: string, firstLine = 1): Promise<string | undefined> {
		const encoding = await this._getEncoding();
		if (!encoding || !text.includes('\uFFFD')) {
			return undefined;
		}
		let content: VSBuffer;
		try {
			const stat = await this._fileService.stat(resource);
			if (stat.isDirectory || stat.size > this._maxFileSize) {
				return undefined;
			}
			content = (await this._fileService.readFile(resource)).value;
		} catch {
			return undefined;
		}
		const decoded = await this._decode(content, encoding);
		if (decoded === undefined) {
			return undefined;
		}
		return fixLines(text, new TextDecoder().decode(content.buffer).split('\n'), decoded.split('\n'), firstLine - 1);
	}

	async acquireForEdit(owner: string, resource: URI): Promise<IToolFileEncodingLease | undefined> {
		const encoding = await this._getEncoding();
		if (!encoding) {
			return undefined;
		}
		const key = await getRealPath(resource);
		return this._sequencer.queue(key, async () => {
			let held = this._files.get(key);
			if (!held) {
				const before = await this._convertToUtf8(resource, encoding);
				if (before === null) {
					return undefined;
				}
				held = { resource, encoding, before, leases: new Set() };
				this._files.set(key, held);
			}
			const lease: ILease = { owner, key, released: false };
			held.leases.add(lease);
			return lease;
		});
	}

	release(lease: IToolFileEncodingLease): Promise<void> {
		const { key } = lease as ILease;
		return this._sequencer.queue(key, async () => {
			if ((lease as ILease).released) {
				return;
			}
			(lease as ILease).released = true;
			const held = this._files.get(key);
			if (!held) {
				return;
			}
			held.leases.delete(lease as ILease);
			if (held.leases.size === 0) {
				await this._writeBack(key, held);
			}
		});
	}

	async releaseOwner(owner: string): Promise<void> {
		const leases: ILease[] = [];
		const unheld: string[] = [];
		for (const [key, held] of this._files) {
			if (held.leases.size === 0) {
				unheld.push(key);
			}
			for (const lease of held.leases) {
				if (lease.owner === owner) {
					leases.push(lease);
				}
			}
		}
		await Promise.all([
			...leases.map(lease => this.release(lease)),
			...unheld.map(key => this._sequencer.queue(key, async () => {
				const held = this._files.get(key);
				if (held && held.leases.size === 0) {
					await this._writeBack(key, held);
				}
			})),
		]);
	}

	async readFile(resource: URI): Promise<IFileContent> {
		if (this._files.size === 0 && !await this._getEncoding()) {
			return this._fileService.readFile(resource);
		}
		const key = await getRealPath(resource);
		return this._sequencer.queue(key, async () => {
			const content = await this._fileService.readFile(resource);
			const held = this._files.get(key);
			const saved = held && await this._toSavedContent(content.value, held);
			return saved ? { ...content, value: saved } : content;
		});
	}

	/**
	 * Converts the file to UTF-8 when it needs it, returning its previous
	 * content, `undefined` when it doesn't exist yet, or `null` when it is left
	 * as it is.
	 */
	private async _convertToUtf8(resource: URI, encoding: string): Promise<IHeldFile['before'] | null> {
		let content: IFileContent;
		try {
			const stat = await this._fileService.stat(resource);
			if (stat.isDirectory || stat.size > this._maxFileSize) {
				return null;
			}
			content = await this._fileService.readFile(resource);
		} catch (error) {
			if (toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND) {
				return undefined;
			}
			throw error;
		}
		const original = content.value;
		if (hasNul(original)) {
			return null;
		}
		if (isAscii(original)) {
			// The same text in both encodings, so only what the tools add needs converting.
			return { original, utf8: original };
		}
		const text = await this._decode(original, encoding);
		if (text === undefined) {
			return null;
		}
		const utf8 = VSBuffer.fromString(text);
		await this._fileService.writeFile(resource, utf8, { mtime: content.mtime, etag: UNMATCHED_ETAG });
		this._logService.trace(`[ToolFileEncoding] Converted ${resource.toString()} from ${encoding} to UTF-8 for an edit`);
		return { original, utf8 };
	}

	/** Writes the file back in its encoding. A file that can't be written back stays held, so {@link releaseOwner} retries it. */
	private async _writeBack(key: string, held: IHeldFile): Promise<void> {
		for (let attempt = 1; ; attempt++) {
			let current: IFileContent;
			try {
				current = await this._fileService.readFile(held.resource);
			} catch (error) {
				if (toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND) {
					this._files.delete(key); // The tools deleted or moved the file, or didn't create it.
				} else {
					this._logService.error(error, `[ToolFileEncoding] Could not read ${held.resource.toString()} to write it back in ${held.encoding}`);
				}
				return;
			}
			try {
				const saved = await this._toSavedContent(current.value, held);
				if (saved && !saved.equals(current.value)) {
					await this._fileService.writeFile(held.resource, saved, { mtime: current.mtime, etag: UNMATCHED_ETAG });
					this._logService.trace(`[ToolFileEncoding] Wrote ${held.resource.toString()} back in ${held.encoding}`);
				}
				this._files.delete(key);
				return;
			} catch (error) {
				// The file changed after it was read: read it again rather than replace the change.
				if (toFileOperationResult(error) !== FileOperationResult.FILE_MODIFIED_SINCE || attempt === MAX_RESTORE_ATTEMPTS) {
					this._logService.error(error, `[ToolFileEncoding] Could not write ${held.resource.toString()} back in ${held.encoding}`);
					return;
				}
			}
		}
	}

	/** The bytes to save for content the tools left, or `undefined` to keep it as it is. */
	private async _toSavedContent(current: VSBuffer, held: IHeldFile): Promise<VSBuffer | undefined> {
		if (held.before && current.equals(held.before.utf8)) {
			return held.before.original;
		}
		if (hasNul(current) || !isUtf8(current)) {
			return undefined;
		}
		const iconv = await this._loadIconv();
		const text = current.toString();
		const encoded = VSBuffer.wrap(iconv.encode(text, held.encoding));
		// The file keeps UTF-8 when the encoding can't represent all of its text, so no character is lost.
		if (iconv.decode(encoded.buffer, held.encoding) !== text) {
			this._logService.warn(`[ToolFileEncoding] Keeping ${held.resource.toString()} in UTF-8: ${held.encoding} can't represent all of its text`);
			return undefined;
		}
		return encoded;
	}

	/**
	 * Decodes content that isn't UTF-8 with `encoding`, or `undefined` when it
	 * has bytes the encoding doesn't define or doesn't convert back to the same
	 * bytes, so it likely isn't in that encoding.
	 */
	private async _decode(content: VSBuffer, encoding: string): Promise<string | undefined> {
		if (hasNul(content) || isUtf8(content)) {
			return undefined;
		}
		const iconv = await this._loadIconv();
		const text = iconv.decode(content.buffer, encoding);
		return !text.includes('\uFFFD') && VSBuffer.wrap(iconv.encode(text, encoding)).equals(content) ? text : undefined;
	}

	/** The configured encoding when tools need files converted to and from it. */
	private async _getEncoding(): Promise<string | undefined> {
		const encoding = this._configurationService.getRootValue(platformRootSchema, AgentHostFilesEncodingConfigKey);
		if (!encoding || UNTRANSCODED_ENCODINGS.has(encoding)) {
			return undefined;
		}
		return (await this._loadIconv()).encodingExists(encoding) ? encoding : undefined;
	}

	private _loadIconv(): Promise<Iconv> {
		this._iconv ??= import('@vscode/iconv-lite-umd').then(module => module.default);
		return this._iconv;
	}
}

/**
 * Replaces the lines of `text` that match lines of the file decoded as UTF-8,
 * `lossyLines`, with the same lines decoded correctly, `lines`. The text's lines
 * are matched in order from line `start`, so lines left out, such as by
 * truncation, are skipped. A line may have a line number before it.
 */
export function fixLines(text: string, lossyLines: readonly string[], lines: readonly string[], start: number): string | undefined {
	if (lossyLines.length !== lines.length) {
		return undefined;
	}
	let changed = false;
	let next = Math.max(0, start);
	const fixed = text.split('\n').map(line => {
		if (!line.includes('\uFFFD')) {
			if (next < lossyLines.length && getLinePrefix(line, lossyLines[next]) !== undefined) {
				next++;
			}
			return line;
		}
		for (let i = next; i < lossyLines.length; i++) {
			const prefix = getLinePrefix(line, lossyLines[i]);
			if (prefix !== undefined) {
				next = i + 1;
				changed = true;
				return prefix + lines[i];
			}
		}
		return line;
	});
	return changed ? fixed.join('\n') : undefined;
}

/** The line number before `lossyLine` in `line`, `''` without one, or `undefined` when `line` isn't `lossyLine`. */
function getLinePrefix(line: string, lossyLine: string): string | undefined {
	if (line === lossyLine) {
		return '';
	}
	if (!lossyLine || !line.endsWith(lossyLine)) {
		return undefined;
	}
	const prefix = line.slice(0, line.length - lossyLine.length);
	return /^\s*\d+(\.|:|\||\t| →)\s?$/.test(prefix) ? prefix : undefined;
}

/** The real path of a local file, or for a file that doesn't exist, of its folder. */
async function getRealPath(resource: URI): Promise<string> {
	const path = resource.fsPath;
	try {
		return await fs.realpath(path);
	} catch {
		try {
			return join(await fs.realpath(dirname(path)), basename(path));
		} catch {
			return path;
		}
	}
}

function hasNul(content: VSBuffer): boolean {
	return content.buffer.includes(0);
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
