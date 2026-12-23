/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { assertNever } from '../../../../../base/common/assert.js';
import { readableToBuffer, VSBuffer, VSBufferReadable } from '../../../../../base/common/buffer.js';
import { isUndefinedOrNull } from '../../../../../base/common/types.js';

/**
 * Updates an error's message and stack trace with a prefix. In V8 the stack
 * string starts with "ErrorName: message\n  at …", so we rebuild the header
 * after mutating the message.
 */
function prefixError(e: Error, prefix: string): void {
	e.message = prefix + e.message;
	if (e.stack) {
		const nlIdx = e.stack.indexOf('\n');
		e.stack = nlIdx !== -1
			? `${e.name}: ${e.message}${e.stack.slice(nlIdx)}`
			: `${e.name}: ${e.message}`;
	}
}

/**
 * Prepends a path segment to an error as it unwinds through nested extract
 * calls. Each level adds its segment so the final message reads e.g.
 * `.responses[2].content: Cannot read property 'x' of undefined`.
 */
export function rethrowWithPathSegment(e: unknown, segment: string | number): never {
	if (e instanceof Error) {
		const part = typeof segment === 'number' ? `[${segment}]` : `.${segment}`;
		const needsSep = !e.message.startsWith('[') && !e.message.startsWith('.');
		prefixError(e, part + (needsSep ? ': ' : ''));
	}
	throw e;
}

/** IMPORTANT: `Key` comes first. Then we should sort in order of least->most expensive to diff */
const enum TransformKind {
	Key,
	Primitive,
	Array,
	Object,
}

/** Schema entries sorted with key properties first */
export type SchemaEntries = [string, Transform<unknown, unknown>][];

interface TransformBase<TFrom, TTo> {
	readonly kind: TransformKind;
	/** Extracts the full value, or a value for incremental comparison when given a previous baseline. */
	extract(from: TFrom, previous?: TTo): TTo;
}

/** Transform for primitive values (keys and values) that can be compared for equality */
export interface TransformValue<TFrom, TTo> extends TransformBase<TFrom, TTo> {
	readonly kind: TransformKind.Key | TransformKind.Primitive;
	/** Compares two serialized values for equality */
	equals(a: TTo, b: TTo): boolean;
}

/** Transform for arrays with an item schema */
export interface TransformArray<TFrom, TTo> extends TransformBase<TFrom, TTo> {
	readonly kind: TransformKind.Array;
	/** The schema for array items */
	readonly itemSchema: TransformObject<unknown, unknown> | TransformValue<unknown, unknown>;
}

/** Transform for objects with child properties */
export interface TransformObject<TFrom, TTo> extends TransformBase<TFrom, TTo> {
	readonly kind: TransformKind.Object;
	/** Schema entries sorted with Key properties first */
	readonly children: SchemaEntries;
	/** Checks if the object is sealed (won't change). */
	sealed?(obj: TTo, wasSerialized: boolean): boolean;
}

export type Transform<TFrom, TTo> =
	| TransformValue<TFrom, TTo>
	| TransformArray<TFrom, TTo>
	| TransformObject<TFrom, TTo>;

export type Schema<TFrom, TTo> = {
	[K in keyof Required<TTo>]: Transform<TFrom, TTo[K]>
};

/**
 * A primitive that will be tracked and compared first. If this is changed, the entire
 * object is thrown out and re-stored.
 */
export function key<T, R = T>(comparator?: (a: R, b: R) => boolean): TransformValue<T, R> {
	return {
		kind: TransformKind.Key,
		extract: (from: T) => from as unknown as R,
		equals: comparator ?? ((a, b) => a === b),
	};
}

/** A value that will be tracked and replaced if the comparator is not equal. */
export function value<T, R extends string | number | boolean | undefined>(): TransformValue<T, R>;
export function value<T, R>(comparator: (a: R, b: R) => boolean): TransformValue<T, R>;
export function value<T, R>(comparator?: (a: R, b: R) => boolean): TransformValue<T, R> {
	return {
		kind: TransformKind.Primitive,
		extract: (from: T) => {
			let value = from as unknown as R;
			// We map the object to JSON for two reasons (a) reduce issues with references to
			// mutable type that could be held internally in the LogAdapter and (b) to make
			// object comparison work with the data we re-hydrate from disk (e.g. if using
			// objectsEqual, a hydrated URI is not equal to the serialized UriComponents)
			if (!!value && typeof value === 'object') {
				value = deepCloneWithFallback(value);
			}

			return value;
		},
		equals: comparator ?? ((a, b) => a === b),
	};
}

/** During incremental writes, a prefix of sealed items with matching keys can reuse the previous baseline. */
export function array<T, R>(schema: TransformObject<T, R> | TransformValue<T, R>, canReuseSealed?: (item: T, previous: R) => boolean): TransformArray<readonly T[], R[]> {
	return {
		kind: TransformKind.Array,
		itemSchema: schema,
		extract: (from, previous) => from?.map((item, i) => {
			try {
				if (previous && i < previous.length && canReuseSealed?.(item, previous[i])) {
					return previous[i];
				}
				// A key change rewrites the entire suffix, including any sealed items in it.
				previous = undefined;
				return schema.extract(item);
			} catch (e) {
				rethrowWithPathSegment(e, i);
			}
		}),
	};
}

export interface ObjectOptions<R> {
	/**
	 * Returns true if the object is sealed and will never change again.
	 * When comparing two sealed objects, only key fields are compared
	 * (to detect replacement), but other fields are not diffed.
	 */
	sealed?: (obj: R, wasSerialized: boolean) => boolean;
}

/** An object schema. */
export function object<T, R extends object>(schema: Schema<T, R>, options?: ObjectOptions<R>): TransformObject<T, R> {
	// Sort entries with key properties first for fast key checking
	const entries = (Object.entries(schema) as [keyof R & string, Transform<T, R[keyof R]>][]).sort(([, a], [, b]) => a.kind - b.kind);
	return {
		kind: TransformKind.Object,
		children: entries as SchemaEntries,
		sealed: options?.sealed,
		extract: (from: T, previous?: R) => {
			if (isUndefinedOrNull(from)) {
				return from as unknown as R;
			}

			const result: Record<string, unknown> = Object.create(null);
			for (const [key, transform] of entries) {
				try {
					result[key] = transform.extract(from, previous?.[key]);
				} catch (e) {
					rethrowWithPathSegment(e, key);
				}
			}
			return result as R;
		},
	};
}

/**
 * Defines a getter on the object to extract a value, compared with the given schema.
 * It should return the value that will get serialized in the resulting log file.
 */
export function t<T, O, R>(getter: (obj: T) => O, schema: Transform<O, R>): Transform<T, R> {
	return {
		...schema,
		extract: (from: T, previous?: R) => schema.extract(getter(from), previous),
	};
}

/** Shortcut for t(fn, value()) */
export function v<T, R extends string | number | boolean | undefined>(getter: (obj: T) => R): TransformValue<T, R>;
export function v<T, R>(getter: (obj: T) => R, comparator: (a: R, b: R) => boolean): TransformValue<T, R>;
export function v<T, R>(getter: (obj: T) => R, comparator?: (a: R, b: R) => boolean): TransformValue<T, R> {
	const inner = value(comparator!);
	return {
		...inner,
		extract: (from: T) => inner.extract(getter(from)),
	};
}


const enum EntryKind {
	/** Initial complete object state, valid only as the first entry */
	Initial = 0,
	/** Property update */
	Set = 1,
	/** Array push/splice. */
	Push = 2,
	/** Delete a property */
	Delete = 3,
}

type ObjectPath = (string | number)[];

type Entry =
	| { kind: EntryKind.Initial; v: unknown }
	/** Update a property of an object, replacing it entirely */
	| { kind: EntryKind.Set; k: ObjectPath; v: unknown }
	/** Delete a property of an object */
	| { kind: EntryKind.Delete; k: ObjectPath }
	/** Pushes 0 or more new entries to an array. If `i` is set, everything after that index is removed */
	| { kind: EntryKind.Push; k: ObjectPath; v?: unknown[]; i?: number };

const LF = VSBuffer.fromString('\n');

export interface ISnapshot<T> {
	readonly entries: VSBuffer[];
	readonly baseline: T;
}

/** Encode an array append without parsing or re-stringifying the already serialized elements. */
export function serializeArrayPush(key: string, elements: readonly string[]): VSBuffer {
	return VSBuffer.fromString(`{"kind":${EntryKind.Push},"k":[${JSON.stringify(key)}],"v":[${elements.join(',')}]}\n`);
}

/**
 * Per-string cap (in UTF-16 code units, matching `string.length`) applied when
 * {@link stringifyEntryWithFallback} retries after `JSON.stringify` throws
 * `RangeError: Invalid string length` (V8's max string length is ~512 MiB on
 * 64-bit). Any single string longer than this is replaced with a marker on
 * retry. Generous so it triggers only on outliers.
 */
export const PERSIST_ENTRY_MAX_STRING_CHARS = 1 * 1024 * 1024;

/**
 * Total-size budget (sum of `string.length` for tracked strings, in UTF-16
 * code units) for the retry of {@link stringifyEntryWithFallback}. Once the
 * cumulative tracked size during serialization exceeds this, remaining values
 * are replaced with a marker.
 *
 * This is an approximation: JSON escaping, property keys, and non-string
 * payload are not counted, so the actual output may be moderately larger.
 * The cap is sized well under V8's max string length to leave ample headroom
 * for that overhead.
 */
export const PERSIST_ENTRY_MAX_TOTAL_CHARS = 100 * 1024 * 1024;

const TRUNCATION_MARKER_PREFIX = '[VS Code: value truncated for persistence';
const TRUNCATION_MARKER_TOTAL = `${TRUNCATION_MARKER_PREFIX}; entry exceeded size budget]`;

/**
 * Wraps `JSON.stringify(entry)` with a safety net for the V8 max-string-length
 * limit. The common path is a single `JSON.stringify` with zero overhead. If
 * stringification throws `RangeError` (the resulting JSON would exceed V8's
 * ~512 MiB max string length — see microsoft/vscode#308843), retry with a
 * replacer that truncates oversized strings. Extensions sometimes put very
 * large content (browser dumps, command output, …) into chat result metadata;
 * losing the tail of one such value is dramatically better than losing the
 * entire chat session.
 */
export function stringifyEntryWithFallback(entry: unknown): string {
	try {
		return JSON.stringify(entry);
	} catch (e) {
		if (!(e instanceof RangeError)) {
			throw e;
		}
		return JSON.stringify(entry, makeTruncatingReplacer(PERSIST_ENTRY_MAX_STRING_CHARS, PERSIST_ENTRY_MAX_TOTAL_CHARS));
	}
}

/**
 * Deep-clones `value` through JSON with the same V8 max-string-length safety net
 * as {@link stringifyEntryWithFallback}. Exported for testing only.
 */
export function deepCloneWithFallback<T>(value: T): T {
	return JSON.parse(stringifyEntryWithFallback(value)) as T;
}

/**
 * Exported for testing only. Builds the stateful `JSON.stringify` replacer
 * used by {@link stringifyEntryWithFallback} on its retry path.
 *
 * Sizes are tracked in UTF-16 code units (`string.length`); JSON escaping,
 * property keys, and non-string payload are not counted.
 */
export function makeTruncatingReplacer(maxStringChars: number, maxTotalChars: number): (key: string, value: unknown) => unknown {
	let total = 0;
	return (_key, val) => {
		if (typeof val === 'string') {
			let emitted: string;
			if (val.length > maxStringChars) {
				emitted = `${TRUNCATION_MARKER_PREFIX}; original ${val.length} chars]`;
			} else if (total + val.length + 2 > maxTotalChars) {
				emitted = TRUNCATION_MARKER_TOTAL;
			} else {
				total += val.length + 2;
				return val;
			}
			total += emitted.length + 2;
			return emitted;
		}
		return val;
	};
}

/**
 * An implementation of an append-based mutation logger. Given a `Transform`
 * definition of an object, it can recreate it from a file on disk. It is
 * then stateful, and given a `write` call it can update the log in a minimal
 * way.
 */
export class ObjectMutationLog<TFrom, TTo> {
	private _previous: TTo | undefined;
	private _entryCount = 0;
	private _hasPendingWrite = false;
	private _pendingPrevious: TTo | undefined;
	private _pendingEntryCount = 0;

	constructor(
		private readonly _transform: Transform<TFrom, TTo>,
		private readonly _compactAfterEntries = 512,
	) { }

	/** Keep only what the next diff needs, without modifying the value being saved or restored. */
	protected getDiffBaseline(value: TTo): TTo {
		return value;
	}

	protected createSnapshot(current: TFrom): ISnapshot<TTo> {
		return this.serializeSnapshot(this._transform.extract(current));
	}

	protected serializeSnapshot(value: TTo): ISnapshot<TTo> {
		const entry: Entry = { kind: EntryKind.Initial, v: value };
		return {
			entries: [VSBuffer.fromString(stringifyEntryWithFallback(entry) + '\n')],
			baseline: this.getDiffBaseline(value)
		};
	}

	/**
	 * Creates an initial log file from the given object.
	 */
	createInitial(current: TFrom): VSBuffer {
		return this._commitSnapshot(this.createSnapshot(current));
	}

	/**
	 * Creates an initial log file from the serialized object.
	 * Unlike {@link write}, this commits the self-contained snapshot immediately.
	 */
	createInitialFromSerialized(value: TTo): VSBuffer {
		return this._commitSnapshot(this.serializeSnapshot(value));
	}

	private _commitSnapshot(snapshot: ISnapshot<TTo>): VSBuffer {
		const data = snapshot.entries.length === 1 ? snapshot.entries[0] : VSBuffer.concat(snapshot.entries);
		this._previous = snapshot.baseline;
		this._entryCount = snapshot.entries.length;
		this._clearPending();
		return data;
	}

	/**
	 * Reads and reconstructs the state from a log file.
	 */
	read(content: VSBuffer): TTo {
		let state: unknown;
		let lineCount = 0;

		let start = 0;
		const len = content.byteLength;
		while (start < len) {
			let end = content.indexOf(LF, start);
			if (end === -1) {
				end = len;
			}

			if (end > start) {
				const line = content.slice(start, end);
				if (line.byteLength > 0) {
					lineCount++;
					const entry = JSON.parse(line.toString()) as Entry;
					switch (entry.kind) {
						case EntryKind.Initial:
							state = entry.v;
							break;
						case EntryKind.Set:
							if (state === undefined) {
								throw new Error('Log file is missing an initial entry');
							}
							this._applySet(state, entry.k, entry.v);
							break;
						case EntryKind.Push:
							if (state === undefined) {
								throw new Error('Log file is missing an initial entry');
							}
							this._applyPush(state, entry.k, entry.v, entry.i);
							break;
						case EntryKind.Delete:
							if (state === undefined) {
								throw new Error('Log file is missing an initial entry');
							}
							this._applySet(state, entry.k, undefined);
							break;
						default:
							assertNever(entry);
					}
				}
			}
			start = end + 1;
		}

		if (lineCount === 0) {
			throw new Error('Empty log file');
		}

		this._previous = this.getDiffBaseline(state as TTo);
		this._entryCount = lineCount;
		this._clearPending();
		return state as TTo;
	}

	/**
	 * Writes updates to the log. Returns the operation type and data to write.
	 * The caller **must** invoke {@link confirmWrite} after the data is
	 * successfully persisted to commit the internal state. Without confirmation,
	 * the next write is computed against the last confirmed state, and will only
	 * produce a full initial entry when no confirmed state exists, preventing
	 * corrupted log files when a write fails.
	 */
	write(current: TFrom): { op: 'append' | 'replace'; data: VSBuffer } {
		const { op, data } = this.writeForStorage(current);
		return { op, data: data instanceof VSBuffer ? data : readableToBuffer(data) };
	}

	/** Like {@link write}, but lets the file service consume large replacements in chunks. */
	writeForStorage(current: TFrom): { op: 'append' | 'replace'; data: VSBuffer | VSBufferReadable } {
		if (!this._previous) {
			return this._replace(current);
		}

		// Generate diff entries
		const currentValue = this._transform.extract(current, this._previous);
		const entries: Entry[] = [];
		const path: ObjectPath = [];
		try {
			this._diff(this._transform, path, this._previous, currentValue, entries);
		} catch (e) {
			if (e instanceof Error) {
				const pathStr = path.map(s => typeof s === 'number' ? `[${s}]` : `.${s}`).join('') || '<root>';
				prefixError(e, `error diffing at ${pathStr}: `);
			}
			throw e;
		}

		if (entries.length === 0) {
			// No changes
			this._clearPending();
			return { op: 'append', data: VSBuffer.fromString('') };
		}

		// A restored log may already exceed the threshold. Don't compact it on an idle save.
		if (this._entryCount > this._compactAfterEntries) {
			return this._replace(current);
		}

		this._hasPendingWrite = true;
		this._pendingEntryCount = this._entryCount + entries.length;
		this._pendingPrevious = this.getDiffBaseline(currentValue);

		// Append entries - build string directly
		let data = '';
		for (const e of entries) {
			data += stringifyEntryWithFallback(e) + '\n';
		}
		return { op: 'append', data: VSBuffer.fromString(data) };
	}

	private _replace(current: TFrom): { op: 'replace'; data: VSBuffer | VSBufferReadable } {
		const { entries, baseline } = this.createSnapshot(current);
		this._hasPendingWrite = true;
		this._pendingPrevious = baseline;
		this._pendingEntryCount = entries.length;
		if (entries.length === 1) {
			return { op: 'replace', data: entries[0] };
		}
		entries.reverse();
		return { op: 'replace', data: { read: () => entries.pop() ?? null } };
	}

	/**
	 * Commits the internal state after a successful write to disk.
	 */
	confirmWrite(): void {
		if (this._hasPendingWrite) {
			this._previous = this._pendingPrevious;
			this._entryCount = this._pendingEntryCount;
			this._clearPending();
		}
	}

	private _clearPending(): void {
		this._hasPendingWrite = false;
		this._pendingPrevious = undefined;
		this._pendingEntryCount = 0;
	}

	private _applySet(state: unknown, path: ObjectPath, value: unknown): void {
		if (path.length === 0) {
			return; // Root replacement handled by caller
		}

		let current = state as Record<string | number, unknown>;
		for (let i = 0; i < path.length - 1; i++) {
			current = current[path[i]] as Record<string | number, unknown>;
		}

		current[path[path.length - 1]] = value;
	}

	private _applyPush(state: unknown, path: ObjectPath, values: unknown[] | undefined, startIndex: number | undefined): void {
		let current = state as Record<string | number, unknown>;
		for (let i = 0; i < path.length - 1; i++) {
			current = current[path[i]] as Record<string | number, unknown>;
		}

		const arrayKey = path[path.length - 1];
		const arr = current[arrayKey] as unknown[] || [];

		if (startIndex !== undefined) {
			arr.length = startIndex;
		}

		if (values && values.length > 0) {
			arr.push(...values);
		}

		current[arrayKey] = arr;
	}

	private _diff<T, R>(
		transform: Transform<T, R>,
		path: ObjectPath,
		prev: R,
		curr: R,
		entries: Entry[]
	): void {
		if (transform.kind === TransformKind.Key || transform.kind === TransformKind.Primitive) {
			// Simple value change - copy path since we're storing it
			if (!transform.equals(prev, curr)) {
				entries.push({ kind: EntryKind.Set, k: path.slice(), v: curr });
			}
		} else if (isUndefinedOrNull(prev) || isUndefinedOrNull(curr)) {
			if (prev !== curr) {
				if (curr === undefined) {
					entries.push({ kind: EntryKind.Delete, k: path.slice() });
				} else if (curr === null) {
					entries.push({ kind: EntryKind.Set, k: path.slice(), v: null });
				} else {
					entries.push({ kind: EntryKind.Set, k: path.slice(), v: curr });
				}
			}
		} else if (transform.kind === TransformKind.Array) {
			this._diffArray(transform, path, prev as unknown[], curr as unknown[], entries);
		} else if (transform.kind === TransformKind.Object) {
			this._diffObject(transform.children, path, prev, curr, entries, transform.sealed as ((obj: unknown, wasSerialized: boolean) => boolean) | undefined);
		} else {
			throw new Error(`Unknown transform kind ${JSON.stringify(transform)}`);
		}
	}

	private _diffObject(
		children: SchemaEntries,
		path: ObjectPath,
		prev: unknown,
		curr: unknown,
		entries: Entry[],
		sealed?: (obj: unknown, wasSerialized: boolean) => boolean,
	): void {
		const prevObj = prev as Record<string, unknown> | undefined;
		const currObj = curr as Record<string, unknown>;

		// First check key fields (sorted to front) - if any key changed, replace the entire object
		let i = 0;
		for (; i < children.length; i++) {
			const [key, transform] = children[i];
			if (transform.kind !== TransformKind.Key) {
				break; // Keys are sorted to front, so we can stop
			}
			if (!transform.equals(prevObj?.[key], currObj[key])) {
				// Key changed, replace entire object
				entries.push({ kind: EntryKind.Set, k: path.slice(), v: curr });
				return;
			}
		}

		// If both objects are sealed, we've already verified keys match above,
		// so we can skip diffing the other properties since sealed objects don't change
		if (sealed && sealed(prev, true) && sealed(curr, false)) {
			return;
		}

		// Diff each property using mutable path
		for (; i < children.length; i++) {
			const [key, transform] = children[i];
			path.push(key);
			this._diff(transform, path, prevObj?.[key], currObj[key], entries);
			path.pop();
		}
	}

	private _diffArray<T, R>(
		transform: TransformArray<T, R>,
		path: ObjectPath,
		prev: unknown[] | undefined,
		curr: unknown[] | undefined,
		entries: Entry[]
	): void {
		const prevArr = prev || [];
		const currArr = curr || [];

		const itemSchema = transform.itemSchema;
		const minLen = Math.min(prevArr.length, currArr.length);

		// If the item schema is an object, we can recurse into it to diff individual
		// properties instead of replacing the entire item. However, we only do this
		// if the key fields match.
		if (itemSchema.kind === TransformKind.Object) {
			const childEntries = itemSchema.children;

			// Diff common elements by recursing into them
			for (let i = 0; i < minLen; i++) {
				const prevItem = prevArr[i];
				const currItem = currArr[i];

				// Check if key fields match - if not, we need to replace from this point
				if (this._hasKeyMismatch(childEntries, prevItem, currItem)) {
					// Key mismatch: replace from this point onward
					const newItems = currArr.slice(i);
					entries.push({ kind: EntryKind.Push, k: path.slice(), v: newItems.length > 0 ? newItems : undefined, i });
					return;
				}

				path.push(i);
				// A sealed array item may have a compact baseline. Replace it in full if it becomes mutable again.
				if (itemSchema.sealed?.(prevItem, true) && !itemSchema.sealed(currItem, false)) {
					entries.push({ kind: EntryKind.Set, k: path.slice(), v: currItem });
				} else {
					this._diffObject(childEntries, path, prevItem, currItem, entries, itemSchema.sealed);
				}
				path.pop();
			}

			// Handle length changes
			if (currArr.length > prevArr.length) {
				entries.push({ kind: EntryKind.Push, k: path.slice(), v: currArr.slice(prevArr.length) });
			} else if (currArr.length < prevArr.length) {
				entries.push({ kind: EntryKind.Push, k: path.slice(), i: currArr.length });
			}
		} else {
			// No children schema, use the original positional comparison
			let firstMismatch = -1;

			for (let i = 0; i < minLen; i++) {
				if (!itemSchema.equals(prevArr[i], currArr[i])) {
					firstMismatch = i;
					break;
				}
			}

			if (firstMismatch === -1) {
				// All common elements match
				if (currArr.length > prevArr.length) {
					// New items appended
					entries.push({ kind: EntryKind.Push, k: path.slice(), v: currArr.slice(prevArr.length) });
				} else if (currArr.length < prevArr.length) {
					// Items removed from end
					entries.push({ kind: EntryKind.Push, k: path.slice(), i: currArr.length });
				}
				// else: same length, all match - no change
			} else {
				// Mismatch found, rewrite from that point
				const newItems = currArr.slice(firstMismatch);
				entries.push({ kind: EntryKind.Push, k: path.slice(), v: newItems.length > 0 ? newItems : undefined, i: firstMismatch });
			}
		}
	}

	private _hasKeyMismatch(children: SchemaEntries, prev: unknown, curr: unknown): boolean {
		const prevObj = prev as Record<string, unknown> | undefined;
		const currObj = curr as Record<string, unknown>;
		for (const [key, transform] of children) {
			if (transform.kind !== TransformKind.Key) {
				break; // Keys are sorted to front, so we can stop
			}
			if (!transform.equals(prevObj?.[key], currObj[key])) {
				return true;
			}
		}
		return false;
	}
}
