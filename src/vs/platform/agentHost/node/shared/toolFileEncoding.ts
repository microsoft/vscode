/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import { SequencerByKey } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { getErrorMessage } from '../../../../base/common/errors.js';
import { basename, dirname, join } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { FileOperationResult, IFileService, toFileOperationResult, type IFileContent } from '../../../files/common/files.js';
import { createDecorator } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import { AgentHostFilesEncodingConfigKey, platformRootSchema } from '../../common/agentHostSchema.js';
import { IAgentConfigurationService } from '../agentConfigurationService.js';
import { isAscii, isUtf8 } from '../fileEditText.js';

/** Encodings that agent tools already read and write correctly, or that need byte order marks to be told apart. */
const UNTRANSCODED_ENCODINGS = new Set(['utf8', 'utf8bom', 'utf16le', 'utf16be']);

export const IAgentHostToolFileEncodingService = createDecorator<IAgentHostToolFileEncodingService>('agentHostToolFileEncodingService');

/** An edit tool call's hold on a file, see {@link IAgentHostToolFileEncodingService.acquireForEdit}. */
export interface IToolFileEncodingLease {
	/** Releases the hold. Releasing it again does nothing. */
	release(): Promise<void>;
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
 * A file is only converted when it converts back to exactly the same bytes, an
 * edit of a file that doesn't is refused, and a file keeps UTF-8 when the
 * encoding can't represent the text the tools wrote. A file that changed after
 * it was read isn't written, and a write that fails puts back what was there.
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
	 * no conversion. Throws an error with a message for the user when the file
	 * can't be converted, in which case the edit must not run: the tool would
	 * write UTF-8 into the file.
	 */
	acquireForEdit(owner: string, resource: URI): Promise<IToolFileEncodingLease | undefined>;

	/** Releases every lease of `owner`, such as a chat that ended. */
	releaseOwner(owner: string): Promise<void>;

	/**
	 * Reads `resource` as it is saved once edit tool calls release it, so a
	 * snapshot taken meanwhile, such as an edit's before and after content,
	 * keeps the file's own encoding.
	 */
	readFile(resource: URI): Promise<IFileContent>;

	/**
	 * Decodes a file's content, such as an edit's before and after content,
	 * like the editor does: content that isn't UTF-8 with the configured encoding.
	 */
	decodeText(content: VSBuffer): Promise<string>;
}

interface IHeldFile {
	readonly resource: URI;
	readonly encoding: string;
	/** The file's bytes and the UTF-8 content the tools saw, or `undefined` when the file didn't exist. */
	readonly before: { readonly original: VSBuffer; readonly utf8: VSBuffer } | undefined;
	/** The owners of the leases on the file, one entry per lease. */
	readonly leases: Set<{ readonly owner: string }>;
}

type Iconv = typeof import('@vscode/iconv-lite-umd');

export class AgentHostToolFileEncodingService implements IAgentHostToolFileEncodingService {

	declare readonly _serviceBrand: undefined;

	/** The files edit tool calls hold, by real path, so all chats and all spellings of a path share one hold. */
	private readonly _files = new Map<string, IHeldFile>();
	private readonly _sequencer = new SequencerByKey<string>();
	private _iconv: Promise<Iconv> | undefined;

	constructor(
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
			content = (await this._fileService.readFile(resource)).value;
		} catch {
			return undefined;
		}
		const decoded = isUtf8(content.buffer) || hasNul(content) ? undefined : await this._decode(content, encoding);
		if (decoded === undefined) {
			return undefined;
		}
		return fixLines(text, splitLines(new TextDecoder().decode(content.buffer)), splitLines(decoded), firstLine - 1);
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
			const lease = { owner };
			held.leases.add(lease);
			return { release: () => this._release(key, lease) };
		});
	}

	async releaseOwner(owner: string): Promise<void> {
		await Promise.all([...this._files].flatMap(([key, held]) => [...held.leases].filter(lease => lease.owner === owner).map(lease => this._release(key, lease))));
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

	async decodeText(content: VSBuffer): Promise<string> {
		const encoding = isUtf8(content.buffer) ? undefined : await this._getEncoding();
		return encoding ? (await this._loadIconv()).decode(content.buffer, encoding) : content.toString();
	}

	private _release(key: string, lease: { readonly owner: string }): Promise<void> {
		return this._sequencer.queue(key, async () => {
			const held = this._files.get(key);
			if (!held?.leases.delete(lease) || held.leases.size > 0) {
				return;
			}
			this._files.delete(key);
			await this._writeBack(held);
		});
	}

	/**
	 * Converts the file to UTF-8 when it needs it, returning its previous
	 * content, `undefined` when it doesn't exist yet, or `null` when it needs
	 * no conversion.
	 */
	private async _convertToUtf8(resource: URI, encoding: string): Promise<IHeldFile['before'] | null> {
		let original: VSBuffer;
		try {
			original = (await this._fileService.readFile(resource)).value;
		} catch (error) {
			switch (toFileOperationResult(error)) {
				case FileOperationResult.FILE_NOT_FOUND:
					return undefined;
				case FileOperationResult.FILE_IS_DIRECTORY:
					return null;
			}
			throw new Error(localize('toolFileEncoding.readFailed', "{0} could not be read to convert it from {1}: {2}", resource.fsPath, encoding, getErrorMessage(error)));
		}
		if (hasNul(original)) {
			return null; // Binary
		}
		if (isAscii(original.buffer)) {
			// The same text in both encodings, so only what the tools add needs converting.
			return { original, utf8: original };
		}
		if (isUtf8(original.buffer)) {
			return null;
		}
		const text = await this._decode(original, encoding);
		if (text === undefined) {
			throw new Error(localize('toolFileEncoding.notText', "{0} isn't UTF-8 and isn't valid {1} text either, so it can't be converted for editing.", resource.fsPath, encoding));
		}
		const utf8 = VSBuffer.fromString(text);
		let converted: boolean;
		try {
			converted = await this._replace(resource, original, utf8);
		} catch (error) {
			throw new Error(localize('toolFileEncoding.writeFailed', "{0} could not be converted from {1} for editing: {2}", resource.fsPath, encoding, getErrorMessage(error)));
		}
		if (!converted) {
			throw new Error(localize('toolFileEncoding.changed', "{0} changed while it was converted from {1} for editing.", resource.fsPath, encoding));
		}
		this._logService.trace(`[ToolFileEncoding] Converted ${resource.toString()} from ${encoding} to UTF-8 for an edit`);
		return { original, utf8 };
	}

	/** Writes the file back in its encoding. A file that changed meanwhile, or can't be written, keeps its UTF-8 text. */
	private async _writeBack(held: IHeldFile): Promise<void> {
		let current: VSBuffer;
		try {
			current = (await this._fileService.readFile(held.resource)).value;
		} catch (error) {
			if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
				this._logService.error(error, `[ToolFileEncoding] Could not read ${held.resource.toString()} to write it back in ${held.encoding}`);
			}
			return; // A file the tools deleted, moved or didn't create has nothing to write back.
		}
		try {
			const saved = await this._toSavedContent(current, held);
			if (!saved || saved.equals(current)) {
				return;
			}
			if (await this._replace(held.resource, current, saved)) {
				this._logService.trace(`[ToolFileEncoding] Wrote ${held.resource.toString()} back in ${held.encoding}`);
			} else {
				this._logService.warn(`[ToolFileEncoding] Kept ${held.resource.toString()} in UTF-8: it changed while it was written back in ${held.encoding}`);
			}
		} catch (error) {
			this._logService.error(error, `[ToolFileEncoding] Could not write ${held.resource.toString()} back in ${held.encoding}`);
		}
	}

	/**
	 * Writes `content` when the file still has `expected`, returning whether it
	 * did. There's no atomic compare and write, so this narrows a conflict with
	 * another writer down to the write itself. A write that fails part way
	 * puts `expected` back.
	 */
	private async _replace(resource: URI, expected: VSBuffer, content: VSBuffer): Promise<boolean> {
		try {
			if (!(await this._fileService.readFile(resource)).value.equals(expected)) {
				return false;
			}
		} catch {
			return false;
		}
		try {
			await this._fileService.writeFile(resource, content);
		} catch (error) {
			await this._fileService.writeFile(resource, expected).catch(restoreError => this._logService.error(restoreError, `[ToolFileEncoding] Could not restore ${resource.toString()} after a failed write`));
			throw error;
		}
		return true;
	}

	/** The bytes to save for content the tools left, or `undefined` to keep it as it is. */
	private async _toSavedContent(current: VSBuffer, held: IHeldFile): Promise<VSBuffer | undefined> {
		if (held.before && current.equals(held.before.utf8)) {
			return held.before.original;
		}
		if (hasNul(current) || !isUtf8(current.buffer)) {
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
	 * Decodes content with `encoding`, or `undefined` when it has bytes the
	 * encoding doesn't define or doesn't convert back to the same bytes, so it
	 * likely isn't in that encoding.
	 */
	private async _decode(content: VSBuffer, encoding: string): Promise<string | undefined> {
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
 * Replaces the lines of `text` that a tool read as UTF-8 from a file, with
 * U+FFFD for the characters it couldn't decode, by the same lines decoded
 * correctly. `lossyLines` and `lines` are the file's lines decoded both ways,
 * without line breaks. The text's lines are matched in order from line
 * `start`; a line number before a line tells which line it is. A line that
 * could be one of several lines that decode differently, as after lines left
 * out, is left as it is.
 */
function fixLines(text: string, lossyLines: readonly string[], lines: readonly string[], start: number): string | undefined {
	if (lossyLines.length !== lines.length) {
		return undefined;
	}
	let changed = false;
	let next = Math.max(0, start);
	// Whether the previous line was the file line before `next`, so this one is likely `next`, unlike after lines left out.
	let inOrder = true;
	const fixed = text.split('\n').map(line => {
		const lineBreak = line.endsWith('\r') ? '\r' : '';
		const body = line.slice(0, line.length - lineBreak.length);
		const numbered = /^(?<prefix>\s*(?<number>\d+)(?:\.|:|\||\t| →)\s?)(?<rest>.*)$/.exec(body)?.groups;
		const numberedIndex = numbered ? Number(numbered.number) - 1 : -1;
		const [index, prefix] = numbered && lossyLines[numberedIndex] === numbered.rest
			? [numberedIndex, numbered.prefix]
			: [findLine(body, lossyLines, lines, next, inOrder), ''];
		inOrder = index !== undefined;
		if (index === undefined) {
			return line;
		}
		next = index + 1;
		if (!body.includes('\uFFFD')) {
			return line;
		}
		changed = true;
		return prefix + lines[index] + lineBreak;
	});
	return changed ? fixed.join('\n') : undefined;
}

/** The index of the line `body` is, from `next` on, or `undefined` when that's ambiguous. */
function findLine(body: string, lossyLines: readonly string[], lines: readonly string[], next: number, inOrder: boolean): number | undefined {
	if (inOrder && lossyLines[next] === body) {
		return next;
	}
	if (!body.includes('\uFFFD')) {
		return undefined;
	}
	const matches: number[] = [];
	for (let i = next; i < lossyLines.length; i++) {
		if (lossyLines[i] === body) {
			matches.push(i);
		}
	}
	return matches.length && matches.every(i => lines[i] === lines[matches[0]]) ? matches[0] : undefined;
}

function splitLines(text: string): string[] {
	return text.split('\n').map(line => line.endsWith('\r') ? line.slice(0, -1) : line);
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
